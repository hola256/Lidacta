import crypto from 'node:crypto';
import { resolveKvEnvironmentMode } from './_db/kvConfig.js';
import type { checkArgon2idRuntimeCompatibility as CheckArgon2idCompatibilityFn } from './_db/password.js';
import type { HttpHandlerRequest, HttpHandlerResponse } from './_db/httpHandlers.js';

export const maxDuration = 15;

export const DIAGNOSTIC_TOKEN_ENV_VAR = 'STAGING_ARGON2_DIAGNOSTIC_TOKEN';
export const MIN_DIAGNOSTIC_TOKEN_LENGTH = 24;

export interface StagingArgon2DiagnosticDeps {
  env?: NodeJS.ProcessEnv;
  checkCompatibility?: typeof CheckArgon2idCompatibilityFn;
  now?: Date;
}

function getHeader(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string
): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const [key, val] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      return Array.isArray(val) ? val[0] : val;
    }
  }
  return undefined;
}

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function constantTimeTokenMatch(provided: string, expected: string): boolean {
  const providedDigest = sha256Buffer(provided);
  const expectedDigest = sha256Buffer(expected);
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

function extractHeaderToken(req: HttpHandlerRequest): string | null {
  const authHeader = getHeader(req.headers, 'authorization')?.trim();
  if (authHeader) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match && match[1]?.trim()) {
      return match[1].trim();
    }
  }

  const customToken = getHeader(req.headers, 'x-staging-diagnostic-token')?.trim();
  if (customToken) {
    return customToken;
  }

  return null;
}

function hasForbiddenTokenInUrl(req: HttpHandlerRequest): boolean {
  const forbiddenKeys = ['token', 'diagnostictoken', 'diagnostic_token', 'access_token'];
  if (req.query) {
    for (const key of Object.keys(req.query)) {
      if (forbiddenKeys.includes(key.toLowerCase())) {
        return true;
      }
    }
  }
  if (req.url) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      for (const key of parsed.searchParams.keys()) {
        if (forbiddenKeys.includes(key.toLowerCase())) {
          return true;
        }
      }
    } catch {
      return false;
    }
  }
  return false;
}

function isStrictStagingPreviewRuntime(env: NodeJS.ProcessEnv): boolean {
  const isVercel = env.VERCEL?.trim() === '1';
  const vercelEnv = env.VERCEL_ENV?.trim().toLowerCase();
  const gitRef = env.VERCEL_GIT_COMMIT_REF?.trim();
  const kvMode = resolveKvEnvironmentMode(env);

  return (
    isVercel &&
    vercelEnv === 'preview' &&
    gitRef === 'staging' &&
    kvMode === 'staging'
  );
}

function applyDiagnosticSecurityHeaders(res: HttpHandlerResponse): void {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Authorization, X-Staging-Diagnostic-Token, Accept'
  );
}

export async function handleStagingArgon2Check(
  req: HttpHandlerRequest,
  res: HttpHandlerResponse,
  deps?: StagingArgon2DiagnosticDeps
): Promise<void> {
  applyDiagnosticSecurityHeaders(res);

  const env = deps?.env ?? process.env;

  // 1. Bloqueo estricto fuera de Vercel Preview en rama staging
  //    (se ejecuta ANTES de cargar ./_db/password.js y @node-rs/argon2)
  if (!isStrictStagingPreviewRuntime(env)) {
    res.status(403).json({
      success: false,
      error: 'STAGING_PREVIEW_ONLY',
      message:
        'Endpoint temporal de diagnostico bloqueado fuera de Vercel Preview (staging).',
    });
    return;
  }

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  if (req.method !== 'GET') {
    res.status(405).json({
      success: false,
      error: 'METHOD_NOT_ALLOWED',
      message: 'Metodo HTTP no permitido.',
    });
    return;
  }

  // 2. Proteccion fail-closed con token temporal dedicado (nunca reutiliza credenciales existentes)
  const expectedToken = env[DIAGNOSTIC_TOKEN_ENV_VAR]?.trim() || '';
  if (expectedToken.length < MIN_DIAGNOSTIC_TOKEN_LENGTH) {
    res.status(503).json({
      success: false,
      error: 'DIAGNOSTIC_TOKEN_NOT_CONFIGURED',
      message: `Falta configurar ${DIAGNOSTIC_TOKEN_ENV_VAR} (minimo ${MIN_DIAGNOSTIC_TOKEN_LENGTH} caracteres) en Vercel Preview (staging).`,
    });
    return;
  }

  // Nunca aceptar tokens en query string
  const providedToken = extractHeaderToken(req);
  if (!providedToken) {
    res.status(401).json({
      success: false,
      error: 'DIAGNOSTIC_TOKEN_REQUIRED',
      message:
        'Se requiere token temporal en cabecera Authorization: Bearer o X-Staging-Diagnostic-Token.',
    });
    return;
  }

  if (hasForbiddenTokenInUrl(req)) {
    res.status(400).json({
      success: false,
      error: 'QUERY_TOKEN_FORBIDDEN',
      message: 'No envies el token en la URL; usa exclusivamente cabeceras.',
    });
    return;
  }

  if (!constantTimeTokenMatch(providedToken, expectedToken)) {
    res.status(403).json({
      success: false,
      error: 'DIAGNOSTIC_TOKEN_INVALID',
      message: 'Token de diagnostico invalido.',
    });
    return;
  }

  // 3. Carga diferida y prueba en memoria reutilizando checkArgon2idRuntimeCompatibility()
  //    Solo se importa ./_db/password.js (@node-rs/argon2) tras validar entorno y token.
  try {
    const timestamp = (deps?.now ?? new Date()).toISOString();
    let checkFn = deps?.checkCompatibility;

    if (!checkFn) {
      try {
        const passwordModule = await import('./_db/password.js');
        checkFn = passwordModule.checkArgon2idRuntimeCompatibility;
      } catch {
        res.status(200).json({
          success: true,
          environment: 'staging',
          runtime: {
            nodeVersion: process.version,
            platform: process.platform,
            arch: process.arch,
          },
          argon2id: {
            primaryAlgorithm: 'argon2id',
            available: false,
            documentedFallback: 'crypto.scrypt',
            params: null,
            moduleLoadFailed: true,
          },
          timestamp,
        });
        return;
      }
    }

    const compatibility = await checkFn();

    res.status(200).json({
      success: true,
      environment: 'staging',
      runtime: {
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
      },
      argon2id: {
        primaryAlgorithm: compatibility.primaryAlgorithm,
        available: compatibility.available,
        documentedFallback: compatibility.documentedFallback,
        params: compatibility.params,
      },
      timestamp,
    });
  } catch {
    res.status(500).json({
      success: false,
      error: 'ARGON2_DIAGNOSTIC_ERROR',
      message: 'Error inesperado al ejecutar la verificacion en memoria de Argon2id.',
    });
  }
}

export default async function handler(
  req: HttpHandlerRequest,
  res: HttpHandlerResponse
): Promise<void> {
  return handleStagingArgon2Check(req, res);
}
