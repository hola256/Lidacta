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
  serverlessMode: boolean;
  maxPoolSize: number;
}

let cachedPool: Pool | null = null;
let cachedConnectionString: string | null = null;

function resolveConnectionConfig(env: NodeJS.ProcessEnv = process.env): {
  connectionString: string | null;
  sourceEnv: 'SUPABASE_DB_POOLER_URL' | 'DATABASE_URL' | null;
  sslEnabled: boolean;
  sslRejectUnauthorized: boolean;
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
  const sslRejectUnauthorized =
    env.SUPABASE_DB_SSL_REJECT_UNAUTHORIZED !== 'false';
  const serverlessMode = Boolean(env.VERCEL);
  const maxPoolSize = serverlessMode ? 1 : 5;

  return {
    connectionString,
    sourceEnv,
    sslEnabled,
    sslRejectUnauthorized,
    serverlessMode,
    maxPoolSize,
  };
}

/**
 * Informa si la configuracion local hacia Supabase PostgreSQL esta lista,
 * sin exponer credenciales ni cadenas de conexion.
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

  return {
    connectionString: cfg.connectionString,
    max: cfg.maxPoolSize,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    allowExitOnIdle: true,
    ssl: cfg.sslEnabled
      ? { rejectUnauthorized: cfg.sslRejectUnauthorized }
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

  if (cachedPool && cachedConnectionString === cfg.connectionString) {
    return cachedPool;
  }

  cachedPool = new Pool(buildPgPoolConfig(env));
  cachedConnectionString = cfg.connectionString;
  return cachedPool;
}

export async function resetSupabasePoolForTests(): Promise<void> {
  if (cachedPool) {
    const poolToClose = cachedPool;
    cachedPool = null;
    cachedConnectionString = null;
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
