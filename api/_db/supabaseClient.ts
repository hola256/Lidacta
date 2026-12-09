import crypto from 'node:crypto';
import { Pool, type PoolClient, type PoolConfig } from 'pg';
import type { DbQueryExecutor, DbQueryResult } from './types.js';

export class DatabaseUnavailableError extends Error {
  public readonly statusCode = 503 as const;
  public readonly code: 'DB_NOT_CONFIGURED' | 'DB_CONNECTION_ERROR';

  constructor(
    code: 'DB_NOT_CONFIGURED' | 'DB_CONNECTION_ERROR',
    message: string
  ) {
    super(message);
    this.name = 'DatabaseUnavailableError';
    this.code = code;
  }
}

export interface SupabasePoolStatus {
  configured: boolean;
  sourceEnv: 'SUPABASE_DB_POOLER_URL' | 'DATABASE_URL' | null;
  sslEnabled: boolean;
  sslRejectUnauthorized: boolean;
  hasCustomCa: boolean;
  serverlessMode: boolean;
  maxPoolSize: number;
}

const URI_SSL_OVERRIDE_PARAMS = [
  'ssl',
  'sslmode',
  'sslrootcert',
  'sslcert',
  'sslkey',
  'sslnegotiation',
] as const;

const PEM_BLOCK_REGEX =
  /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;

function extractValidPemCertificate(candidate: string): string | null {
  const trimmed = candidate.trim();
  const unwrapped =
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
      ? trimmed.slice(1, -1).trim()
      : trimmed;

  const blocks = unwrapped.match(PEM_BLOCK_REGEX);
  if (!blocks || blocks.length === 0) {
    return null;
  }

  const remainder = unwrapped.replace(PEM_BLOCK_REGEX, '').trim();
  if (remainder.length > 0) {
    return null;
  }

  const validatedBlocks: string[] = [];
  for (const rawBlock of blocks) {
    const block = rawBlock.trim();
    try {
      // Valida estructura X.509 real de cada certificado de la cadena
      new crypto.X509Certificate(block);
      validatedBlocks.push(block);
    } catch {
      return null;
    }
  }

  return validatedBlocks.join('\n');
}

function normalizeNewlines(value: string): string {
  return value
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\r\n/g, '\n')
    .trim();
}

function decodeStrictBase64Utf8(raw: string): string | null {
  const compact = raw.replace(/\s+/g, '');
  if (
    compact.length === 0 ||
    compact.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      compact
    )
  ) {
    return null;
  }

  try {
    const bytes = Buffer.from(compact, 'base64');
    if (bytes.length === 0 || bytes.toString('base64') !== compact) {
      return null;
    }
    return bytes.toString('utf8');
  } catch {
    return null;
  }
}

export function normalizeCaCertificate(raw?: string): {
  ca: string | null;
  configured: boolean;
  valid: boolean;
} {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return { ca: null, configured: false, valid: false };
  }

  const normalizedDirect = normalizeNewlines(trimmed);
  const directPem = extractValidPemCertificate(normalizedDirect);
  if (directPem) {
    return { ca: directPem, configured: true, valid: true };
  }

  const decodedText = decodeStrictBase64Utf8(trimmed);
  if (decodedText) {
    const decodedPem = extractValidPemCertificate(normalizeNewlines(decodedText));
    if (decodedPem) {
      return { ca: decodedPem, configured: true, valid: true };
    }
  }

  return { ca: null, configured: true, valid: false };
}

export function sanitizeConnectionStringSslParams(
  connectionString: string
): string {
  try {
    const parsed = new URL(connectionString);
    let modified = false;
    for (const param of URI_SSL_OVERRIDE_PARAMS) {
      if (parsed.searchParams.has(param)) {
        parsed.searchParams.delete(param);
        modified = true;
      }
    }
    return modified ? parsed.toString() : connectionString;
  } catch {
    return connectionString;
  }
}

let cachedPool: Pool | null = null;
let cachedPoolKey: string | null = null;

function resolveConnectionConfig(env: NodeJS.ProcessEnv = process.env): {
  connectionString: string | null;
  sourceEnv: 'SUPABASE_DB_POOLER_URL' | 'DATABASE_URL' | null;
  sslEnabled: boolean;
  sslRejectUnauthorized: boolean;
  sslCa: string | null;
  caCertConfigured: boolean;
  caCertValid: boolean;
  serverlessMode: boolean;
  maxPoolSize: number;
} {
  const poolerUrl = env.SUPABASE_DB_POOLER_URL?.trim();
  const databaseUrl = env.DATABASE_URL?.trim();
  const connectionString = poolerUrl || databaseUrl || null;
  const sourceEnv = poolerUrl
    ? 'SUPABASE_DB_POOLER_URL'
    : databaseUrl
      ? 'DATABASE_URL'
      : null;

  const isLocalHost = Boolean(
    connectionString &&
      (connectionString.includes('localhost') ||
        connectionString.includes('127.0.0.1'))
  );
  const sslEnabled = !isLocalHost;
  const sslRejectUnauthorized = true;
  const caResult = normalizeCaCertificate(env.SUPABASE_DB_CA_CERT);
  const serverlessMode = Boolean(env.VERCEL);
  const maxPoolSize = serverlessMode ? 1 : 5;

  return {
    connectionString,
    sourceEnv,
    sslEnabled,
    sslRejectUnauthorized,
    sslCa: caResult.ca,
    caCertConfigured: caResult.configured,
    caCertValid: caResult.valid,
    serverlessMode,
    maxPoolSize,
  };
}

function buildPoolCacheKey(params: {
  connectionString: string;
  sslEnabled: boolean;
  sslRejectUnauthorized: boolean;
  sslCa: string | null;
  maxPoolSize: number;
}): string {
  const caFingerprint = params.sslCa
    ? crypto.createHash('sha256').update(params.sslCa, 'utf8').digest('hex')
    : 'none';
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        connectionString: params.connectionString,
        sslEnabled: params.sslEnabled,
        sslRejectUnauthorized: params.sslRejectUnauthorized,
        caFingerprint,
        maxPoolSize: params.maxPoolSize,
      }),
      'utf8'
    )
    .digest('hex');
}

/**
 * Informa si la configuracion local hacia Supabase PostgreSQL esta lista,
 * sin exponer credenciales, certificados ni cadenas de conexion.
 */
export function getSupabaseConnectionStatus(
  env: NodeJS.ProcessEnv = process.env
): SupabasePoolStatus {
  const cfg = resolveConnectionConfig(env);
  return {
    configured: Boolean(cfg.connectionString),
    sourceEnv: cfg.sourceEnv,
    sslEnabled: cfg.sslEnabled,
    sslRejectUnauthorized: cfg.sslRejectUnauthorized,
    hasCustomCa: Boolean(cfg.sslCa),
    serverlessMode: cfg.serverlessMode,
    maxPoolSize: cfg.maxPoolSize,
  };
}

export function buildPgPoolConfig(
  env: NodeJS.ProcessEnv = process.env
): PoolConfig {
  const cfg = resolveConnectionConfig(env);
  if (!cfg.connectionString) {
    throw new DatabaseUnavailableError(
      'DB_NOT_CONFIGURED',
      'Supabase PostgreSQL no esta configurado en el servidor (politica fail-closed).'
    );
  }

  const effectiveConnectionString = cfg.sslEnabled
    ? sanitizeConnectionStringSslParams(cfg.connectionString)
    : cfg.connectionString;

  return {
    connectionString: effectiveConnectionString,
    max: cfg.maxPoolSize,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    allowExitOnIdle: true,
    ssl: cfg.sslEnabled
      ? {
          rejectUnauthorized: true,
          ...(cfg.sslCa ? { ca: cfg.sslCa } : {}),
        }
      : false,
  };
}

export function getSupabasePool(env: NodeJS.ProcessEnv = process.env): Pool {
  const cfg = resolveConnectionConfig(env);
  if (!cfg.connectionString) {
    throw new DatabaseUnavailableError(
      'DB_NOT_CONFIGURED',
      'Supabase PostgreSQL no esta configurado en el servidor (politica fail-closed).'
    );
  }

  const effectiveConnectionString = cfg.sslEnabled
    ? sanitizeConnectionStringSslParams(cfg.connectionString)
    : cfg.connectionString;
  const nextPoolKey = buildPoolCacheKey({
    connectionString: effectiveConnectionString,
    sslEnabled: cfg.sslEnabled,
    sslRejectUnauthorized: cfg.sslRejectUnauthorized,
    sslCa: cfg.sslCa,
    maxPoolSize: cfg.maxPoolSize,
  });

  if (cachedPool && cachedPoolKey === nextPoolKey) {
    return cachedPool;
  }

  if (cachedPool) {
    const stalePool = cachedPool;
    stalePool.end().catch(() => undefined);
  }

  cachedPool = new Pool(buildPgPoolConfig(env));
  cachedPoolKey = nextPoolKey;
  return cachedPool;
}

export async function resetSupabasePoolForTests(): Promise<void> {
  if (cachedPool) {
    const poolToClose = cachedPool;
    cachedPool = null;
    cachedPoolKey = null;
    await poolToClose.end().catch(() => undefined);
  }
}

export async function withSupabaseTransaction<T>(
  fn: (client: DbQueryExecutor) => Promise<T>,
  injectedClient?: DbQueryExecutor,
  env: NodeJS.ProcessEnv = process.env
): Promise<T> {
  if (injectedClient) {
    await injectedClient.query('BEGIN');
    try {
      const result = await fn(injectedClient);
      await injectedClient.query('COMMIT');
      return result;
    } catch (error) {
      await injectedClient.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }

  const pool = getSupabasePool(env);
  const connectStartedAt = Date.now();
  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch (err) {
    const elapsedMs = Date.now() - connectStartedAt;
    const cfg = resolveConnectionConfig(env);

    let hostname: string | null = null;
    let port: string | null = null;
    let uriValid = false;
    if (cfg.connectionString) {
      try {
        const parsed = new URL(cfg.connectionString);
        hostname = parsed.hostname || null;
        port = parsed.port || null;
        uriValid =
          parsed.protocol === 'postgresql:' || parsed.protocol === 'postgres:';
      } catch {
        uriValid = false;
      }
    }

    const errRecord =
      err && typeof err === 'object' ? (err as Record<string, unknown>) : {};
    const firstSubError =
      Array.isArray(errRecord.errors) &&
      errRecord.errors.length > 0 &&
      errRecord.errors[0] &&
      typeof errRecord.errors[0] === 'object'
        ? (errRecord.errors[0] as Record<string, unknown>)
        : null;
    const causeRecord =
      errRecord.cause && typeof errRecord.cause === 'object'
        ? (errRecord.cause as Record<string, unknown>)
        : null;

    const pickSafeTag = (val: unknown, maxLen: number): string | null =>
      typeof val === 'string' &&
      val.length > 0 &&
      val.length <= maxLen &&
      !/[:/@\s]/.test(val)
        ? val
        : null;

    const rawCode =
      pickSafeTag(errRecord.code, 64) ||
      pickSafeTag(firstSubError?.code, 64) ||
      pickSafeTag(causeRecord?.code, 64);

    const rawSyscall =
      pickSafeTag(errRecord.syscall, 32) ||
      pickSafeTag(firstSubError?.syscall, 32) ||
      pickSafeTag(causeRecord?.syscall, 32);

    const inMemoryMsg =
      typeof errRecord.message === 'string'
        ? errRecord.message.toLowerCase()
        : '';

    let classification = 'unknown_connection_error';
    if (!uriValid) {
      classification = 'invalid_or_malformed_uri';
    } else if (rawCode === 'ENOTFOUND' || rawCode === 'EAI_AGAIN') {
      classification = 'dns_hostname_error';
    } else if (
      rawCode === 'ECONNREFUSED' ||
      rawCode === 'ETIMEDOUT' ||
      rawCode === 'ECONNRESET' ||
      rawCode === 'ENETUNREACH' ||
      rawCode === 'EHOSTUNREACH'
    ) {
      classification = 'port_or_network_error';
    } else if (
      rawCode === 'SELF_SIGNED_CERT_IN_CHAIN' ||
      rawCode === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
      rawCode === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
      rawCode === 'CERT_HAS_EXPIRED' ||
      rawCode === 'ERR_TLS_CERT_ALTNAME_INVALID' ||
      (rawCode && (rawCode.startsWith('ERR_TLS') || rawCode.startsWith('ERR_SSL'))) ||
      inMemoryMsg.includes('certificate') ||
      inMemoryMsg.includes('self-signed') ||
      inMemoryMsg.includes('ssl') ||
      inMemoryMsg.includes('tls')
    ) {
      classification = 'tls_ssl_error';
    } else if (
      rawCode === '28P01' ||
      rawCode === '28000' ||
      inMemoryMsg.includes('password authentication') ||
      inMemoryMsg.includes('tenant or user not found') ||
      inMemoryMsg.includes('authentication')
    ) {
      classification = 'auth_or_tenant_error';
    } else if (rawCode === '3D000') {
      classification = 'database_not_found';
    } else if (rawCode === 'XX000') {
      classification = 'pooler_or_pg_internal_error';
    } else if (inMemoryMsg.includes('timeout')) {
      classification = 'connection_timeout';
    }

    console.error('[SupabasePool] DB_CONNECTION_ERROR', {
      errorCode: rawCode,
      classification,
      ...(rawSyscall ? { syscall: rawSyscall } : {}),
      hostname,
      port,
      uriValid,
      elapsedMs,
      sslEnabled: cfg.sslEnabled,
      rejectUnauthorized: cfg.sslRejectUnauthorized,
      caCertConfigured: cfg.caCertConfigured,
      caCertValid: cfg.caCertValid,
      sourceEnv: cfg.sourceEnv,
    });

    throw new DatabaseUnavailableError(
      'DB_CONNECTION_ERROR',
      'No fue posible conectar con Supabase PostgreSQL (politica fail-closed).'
    );
  }

  const executor: DbQueryExecutor = {
    async query<Row = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[]
    ): Promise<DbQueryResult<Row>> {
      const res = await client.query(sql, params ? [...params] : undefined);
      return {
        rows: res.rows as Row[],
        rowCount: res.rowCount,
      };
    },
  };

  try {
    await executor.query('BEGIN');
    const result = await fn(executor);
    await executor.query('COMMIT');
    return result;
  } catch (error) {
    await executor.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
