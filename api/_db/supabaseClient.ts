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
  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch {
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
