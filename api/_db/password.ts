import crypto from 'node:crypto';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';

export const ARGON2ID_PARAMS = {
  algorithm: 2 as const, // Algorithm.Argon2id (2)
  memoryCost: 19_456, // 19 MiB (OWASP minimum recommended for Argon2id, safe for serverless)
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const;

export const MIN_PASSWORD_LENGTH = 6;

export class PasswordPolicyError extends Error {
  public readonly statusCode = 400 as const;
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'PasswordPolicyError';
    this.code = code;
  }
}

/**
 * Conserva la normalizacion trim() del diseno previo de Lidacta.
 */
export function normalizePassword(rawPassword: string): string {
  if (typeof rawPassword !== 'string') {
    throw new PasswordPolicyError(
      'INVALID_PASSWORD_TYPE',
      'La contrasena debe ser texto valido.'
    );
  }
  return rawPassword.trim();
}

export function assertPasswordMeetsPolicy(rawPassword: string): string {
  const normalized = normalizePassword(rawPassword);
  if (normalized.length < MIN_PASSWORD_LENGTH) {
    throw new PasswordPolicyError(
      'PASSWORD_TOO_SHORT',
      `La contrasena debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres.`
    );
  }
  return normalized;
}

/**
 * Algoritmo principal: Argon2id via @node-rs/argon2.
 * Nunca retorna ni registra el texto plano.
 */
export async function hashPasswordArgon2id(rawPassword: string): Promise<string> {
  const normalized = assertPasswordMeetsPolicy(rawPassword);
  return argon2Hash(normalized, {
    algorithm: ARGON2ID_PARAMS.algorithm,
    memoryCost: ARGON2ID_PARAMS.memoryCost,
    timeCost: ARGON2ID_PARAMS.timeCost,
    parallelism: ARGON2ID_PARAMS.parallelism,
    outputLen: ARGON2ID_PARAMS.outputLen,
  });
}

/**
 * Alternativa documentada exclusivamente en caso de incompatibilidad nativa
 * de Argon2id en el runtime serverless de Vercel.
 */
export async function hashPasswordScryptFallback(
  rawPassword: string
): Promise<string> {
  const normalized = assertPasswordMeetsPolicy(rawPassword);
  const saltHex = crypto.randomBytes(16).toString('hex');
  const costN = 16_384;
  const r = 8;
  const p = 1;
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(
      normalized,
      saltHex,
      64,
      { N: costN, r, p },
      (err, derivedKey) => {
        if (err) reject(err);
        else resolve(derivedKey);
      }
    );
  });
  return `$scrypt$n=${costN},r=${r},p=${p}$${saltHex}$${derived.toString('hex')}`;
}

async function verifyScryptHash(
  normalizedPassword: string,
  storedHash: string
): Promise<boolean> {
  const parts = storedHash.split('$');
  // Expected: ['', 'scrypt', 'n=16384,r=8,p=1', '<saltHex>', '<hashHex>']
  if (parts.length !== 5 || parts[1] !== 'scrypt') {
    return false;
  }
  const paramMap = new Map<string, number>();
  for (const segment of parts[2].split(',')) {
    const [k, v] = segment.split('=');
    const num = Number(v);
    if (k && Number.isInteger(num) && num > 0) {
      paramMap.set(k, num);
    }
  }
  const costN = paramMap.get('n') ?? 16_384;
  const r = paramMap.get('r') ?? 8;
  const p = paramMap.get('p') ?? 1;
  const saltHex = parts[3];
  const expectedHex = parts[4];
  if (!saltHex || !expectedHex) return false;

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(
      normalizedPassword,
      saltHex,
      expectedBuf.length,
      { N: costN, r, p },
      (err, derivedKey) => {
        if (err) reject(err);
        else resolve(derivedKey);
      }
    );
  });

  if (derived.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(derived, expectedBuf);
}

/**
 * Verifica una contrasena en tiempo constante soportando Argon2id (principal)
 * y scrypt (respaldo documentado), aplicando trim().
 */
export async function verifyPasswordHash(
  rawPassword: string,
  storedHash: string | null | undefined
): Promise<boolean> {
  if (typeof rawPassword !== 'string' || !storedHash) {
    return false;
  }
  const normalized = rawPassword.trim();
  if (!normalized) {
    return false;
  }

  if (storedHash.startsWith('$argon2id$') || storedHash.startsWith('$argon2')) {
    try {
      return await argon2Verify(storedHash, normalized);
    } catch {
      return false;
    }
  }

  if (storedHash.startsWith('$scrypt$')) {
    try {
      return await verifyScryptHash(normalized, storedHash);
    } catch {
      return false;
    }
  }

  return false;
}

export async function checkArgon2idRuntimeCompatibility(): Promise<{
  primaryAlgorithm: 'argon2id';
  available: boolean;
  documentedFallback: 'crypto.scrypt';
  params: typeof ARGON2ID_PARAMS;
}> {
  try {
    const probe = await argon2Hash('compat_probe_check', {
      algorithm: ARGON2ID_PARAMS.algorithm,
      memoryCost: ARGON2ID_PARAMS.memoryCost,
      timeCost: ARGON2ID_PARAMS.timeCost,
      parallelism: ARGON2ID_PARAMS.parallelism,
      outputLen: ARGON2ID_PARAMS.outputLen,
    });
    const ok = await argon2Verify(probe, 'compat_probe_check');
    return {
      primaryAlgorithm: 'argon2id',
      available: ok && probe.startsWith('$argon2id$'),
      documentedFallback: 'crypto.scrypt',
      params: ARGON2ID_PARAMS,
    };
  } catch {
    return {
      primaryAlgorithm: 'argon2id',
      available: false,
      documentedFallback: 'crypto.scrypt',
      params: ARGON2ID_PARAMS,
    };
  }
}
