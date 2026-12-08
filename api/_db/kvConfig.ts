export type KvEnvironmentMode =
  | 'production'
  | 'staging'
  | 'preview_other'
  | 'vercel_env_missing'
  | 'local';

export type KvErrorCode =
  | 'STAGING_KV_NOT_CONFIGURED'
  | 'PREVIEW_KV_NOT_CONFIGURED'
  | 'VERCEL_ENV_NOT_CONFIGURED'
  | 'STAGING_ADMIN_PASSWORD_NOT_CONFIGURED'
  | 'KV_AUTH_ERROR'
  | 'KV_CONNECTION_ERROR'
  | 'KV_PERSISTENCE_ERROR';

export class KvPolicyError extends Error {
  public readonly statusCode: 502 | 503;
  public readonly code: KvErrorCode;

  constructor(statusCode: 502 | 503, code: KvErrorCode, message: string) {
    super(message);
    this.name = 'KvPolicyError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface KvRuntimeDeps {
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
}

export interface ResolvedKvCredentials {
  mode: KvEnvironmentMode;
  strictIsolation: boolean;
  url: string | null;
  token: string | null;
  source: 'staging_kv' | 'vercel_kv' | 'upstash_redis' | 'none';
}

export function resolveKvEnvironmentMode(
  env: NodeJS.ProcessEnv = process.env
): KvEnvironmentMode {
  const vercelEnv = env.VERCEL_ENV?.trim().toLowerCase();
  const gitRef = env.VERCEL_GIT_COMMIT_REF?.trim();
  const isVercel = env.VERCEL?.trim() === '1';

  if (vercelEnv === 'production') {
    return 'production';
  }

  if (vercelEnv === 'preview') {
    return gitRef === 'staging' ? 'staging' : 'preview_other';
  }

  if (isVercel && vercelEnv !== 'development') {
    // VERCEL === '1' sin VERCEL_ENV valida: nunca clasificar como local ni inferir Production
    return 'vercel_env_missing';
  }

  if (gitRef === 'staging') {
    return 'staging';
  }

  return 'local';
}

export function isStrictlyIsolatedKvMode(mode: KvEnvironmentMode): boolean {
  return (
    mode === 'staging' ||
    mode === 'preview_other' ||
    mode === 'vercel_env_missing'
  );
}

export function resolveKvCredentials(
  env: NodeJS.ProcessEnv = process.env
): ResolvedKvCredentials {
  const mode = resolveKvEnvironmentMode(env);

  if (mode === 'vercel_env_missing') {
    throw new KvPolicyError(
      503,
      'VERCEL_ENV_NOT_CONFIGURED',
      'Entorno Vercel sin VERCEL_ENV definida (fail-closed: se bloquean credenciales y persistencia local).'
    );
  }

  if (mode === 'preview_other') {
    throw new KvPolicyError(
      503,
      'PREVIEW_KV_NOT_CONFIGURED',
      'Rama Preview sin credenciales KV propias autorizadas (aislamiento fail-closed).'
    );
  }

  if (mode === 'staging') {
    // Aislamiento estricto: en staging jamas se leen KV_REST_API_* ni UPSTASH_REDIS_REST_*
    const stagingUrl = env.STAGING_KV_REST_API_URL?.trim();
    const stagingToken = env.STAGING_KV_REST_API_TOKEN?.trim();

    if (!stagingUrl || !stagingToken) {
      throw new KvPolicyError(
        503,
        'STAGING_KV_NOT_CONFIGURED',
        'Credenciales STAGING_KV_REST_API_URL y STAGING_KV_REST_API_TOKEN requeridas en staging (fail-closed).'
      );
    }

    return {
      mode,
      strictIsolation: true,
      url: stagingUrl,
      token: stagingToken,
      source: 'staging_kv',
    };
  }

  if (mode === 'production') {
    // Production conserva exactamente las variables y fallbacks actuales
    const kvUrl = env.KV_REST_API_URL?.trim();
    const upstashUrl = env.UPSTASH_REDIS_REST_URL?.trim();
    const kvToken = env.KV_REST_API_TOKEN?.trim();
    const upstashToken = env.UPSTASH_REDIS_REST_TOKEN?.trim();

    const url = kvUrl || upstashUrl || null;
    const token = kvToken || upstashToken || null;

    let source: ResolvedKvCredentials['source'] = 'none';
    if (url && token) {
      source = kvUrl && kvToken ? 'vercel_kv' : 'upstash_redis';
    }

    return {
      mode,
      strictIsolation: false,
      url,
      token,
      source,
    };
  }

  // Modo local (desarrollo): solo utiliza Staging KV si se configura explicitamente; nunca Production KV
  const localStagingUrl = env.STAGING_KV_REST_API_URL?.trim();
  const localStagingToken = env.STAGING_KV_REST_API_TOKEN?.trim();

  if (localStagingUrl && localStagingToken) {
    return {
      mode,
      strictIsolation: false,
      url: localStagingUrl,
      token: localStagingToken,
      source: 'staging_kv',
    };
  }

  return {
    mode,
    strictIsolation: false,
    url: null,
    token: null,
    source: 'none',
  };
}

export async function readUsersFromKv<T>(
  deps?: KvRuntimeDeps
): Promise<T[] | null> {
  const env = deps?.env ?? process.env;
  const fetchImpl = deps?.fetchFn ?? fetch;
  const creds = resolveKvCredentials(env);

  if (!creds.url || !creds.token) {
    return null;
  }

  const baseUrl = creds.url.replace(/\/+$/, '');
  let res: Response;

  try {
    res = await fetchImpl(`${baseUrl}/get/lidacta_users`, {
      headers: { Authorization: `Bearer ${creds.token}` },
      cache: 'no-store',
    });
  } catch (err) {
    if (creds.strictIsolation) {
      throw new KvPolicyError(
        503,
        'KV_CONNECTION_ERROR',
        'No fue posible conectar con Upstash Redis de Staging.'
      );
    }
    console.warn('[Vercel KV] Error reading users:', err);
    return null;
  }

  if (!res.ok) {
    if (creds.strictIsolation) {
      if (res.status === 401 || res.status === 403) {
        throw new KvPolicyError(
          502,
          'KV_AUTH_ERROR',
          'Autenticacion rechazada por Upstash Redis de Staging.'
        );
      }
      throw new KvPolicyError(
        502,
        'KV_PERSISTENCE_ERROR',
        `Error HTTP ${res.status} al leer usuarios desde Upstash Redis de Staging.`
      );
    }
    return null;
  }

  let data: any;
  try {
    data = await res.json();
  } catch (err) {
    if (creds.strictIsolation) {
      throw new KvPolicyError(
        502,
        'KV_PERSISTENCE_ERROR',
        'Respuesta JSON invalida desde Upstash Redis de Staging.'
      );
    }
    console.warn('[Vercel KV] Error reading users:', err);
    return null;
  }

  if (data && data.result) {
    let parsed: unknown;
    try {
      parsed =
        typeof data.result === 'string' ? JSON.parse(data.result) : data.result;
    } catch (err) {
      if (creds.strictIsolation) {
        throw new KvPolicyError(
          502,
          'KV_PERSISTENCE_ERROR',
          'Formato corrupto en lidacta_users dentro de Upstash Redis de Staging.'
        );
      }
      console.warn('[Vercel KV] Error reading users:', err);
      return null;
    }

    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed as T[];
    }
  }

  return null;
}

export async function writeUsersToKv<T>(
  users: T[],
  deps?: KvRuntimeDeps
): Promise<boolean> {
  const env = deps?.env ?? process.env;
  const fetchImpl = deps?.fetchFn ?? fetch;
  const creds = resolveKvCredentials(env);

  if (!creds.url || !creds.token) {
    return false;
  }

  const baseUrl = creds.url.replace(/\/+$/, '');
  let res: Response;

  try {
    res = await fetchImpl(`${baseUrl}/set/lidacta_users`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(users),
    });
  } catch (err) {
    if (creds.strictIsolation) {
      throw new KvPolicyError(
        503,
        'KV_CONNECTION_ERROR',
        'No fue posible conectar con Upstash Redis de Staging al guardar.'
      );
    }
    console.warn('[Vercel KV] Error writing users:', err);
    return false;
  }

  if (!res.ok) {
    if (creds.strictIsolation) {
      if (res.status === 401 || res.status === 403) {
        throw new KvPolicyError(
          502,
          'KV_AUTH_ERROR',
          'Autenticacion rechazada por Upstash Redis de Staging al guardar.'
        );
      }
      throw new KvPolicyError(
        502,
        'KV_PERSISTENCE_ERROR',
        `Error HTTP ${res.status} al persistir usuarios en Upstash Redis de Staging.`
      );
    }
    return false;
  }

  return true;
}

export interface KvHealthEvaluation {
  statusCode: 200 | 503;
  mode: KvEnvironmentMode;
  environmentLabel: string;
  connected: boolean;
  status: 'ok' | 'error';
  dbSource: string;
  error?: KvErrorCode;
  storageProviders: {
    kv: boolean;
    upstash: boolean;
    stagingKv: boolean;
    supabase: boolean;
    postgres: boolean;
  };
}

export function evaluateKvHealth(
  env: NodeJS.ProcessEnv = process.env
): KvHealthEvaluation {
  const mode = resolveKvEnvironmentMode(env);
  const hasSupabase = Boolean(
    env.SUPABASE_URL &&
      (env.SUPABASE_KEY || env.SUPABASE_SERVICE_ROLE_KEY)
  );
  const hasPostgres = Boolean(
    env.SUPABASE_DB_POOLER_URL || env.POSTGRES_URL || env.DATABASE_URL
  );

  if (mode === 'vercel_env_missing') {
    return {
      statusCode: 503,
      mode,
      environmentLabel: 'vercel_env_missing',
      connected: false,
      status: 'error',
      dbSource: 'No configurado (fail-closed: VERCEL_ENV_NOT_CONFIGURED)',
      error: 'VERCEL_ENV_NOT_CONFIGURED',
      storageProviders: {
        kv: false,
        upstash: false,
        stagingKv: false,
        supabase: false,
        postgres: hasPostgres,
      },
    };
  }

  if (mode === 'preview_other') {
    return {
      statusCode: 503,
      mode,
      environmentLabel: 'vercel_preview',
      connected: false,
      status: 'error',
      dbSource: 'No configurado (fail-closed: PREVIEW_KV_NOT_CONFIGURED)',
      error: 'PREVIEW_KV_NOT_CONFIGURED',
      storageProviders: {
        kv: false,
        upstash: false,
        stagingKv: false,
        supabase: false,
        postgres: hasPostgres,
      },
    };
  }

  if (mode === 'staging') {
    const hasStagingKv = Boolean(
      env.STAGING_KV_REST_API_URL?.trim() &&
        env.STAGING_KV_REST_API_TOKEN?.trim()
    );
    if (!hasStagingKv) {
      return {
        statusCode: 503,
        mode,
        environmentLabel: 'vercel_preview_staging',
        connected: false,
        status: 'error',
        dbSource: 'No configurado (fail-closed: STAGING_KV_NOT_CONFIGURED)',
        error: 'STAGING_KV_NOT_CONFIGURED',
        storageProviders: {
          kv: false,
          upstash: false,
          stagingKv: false,
          supabase: false,
          postgres: hasPostgres,
        },
      };
    }

    return {
      statusCode: 200,
      mode,
      environmentLabel: 'vercel_preview_staging',
      connected: true,
      status: 'ok',
      dbSource: 'Upstash Redis (Staging)',
      storageProviders: {
        kv: false,
        upstash: false,
        stagingKv: true,
        supabase: false,
        postgres: hasPostgres,
      },
    };
  }

  if (mode === 'production') {
    const hasKv = Boolean(
      env.KV_REST_API_URL && env.KV_REST_API_TOKEN
    );
    const hasUpstash = Boolean(
      env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN
    );

    let source = 'Modo Vista Previa (Memoria Local)';
    if (hasKv) source = 'Vercel KV (Redis)';
    else if (hasUpstash) source = 'Upstash Redis';
    else if (hasSupabase) source = 'Supabase Cloud';
    else if (hasPostgres) source = 'Vercel Postgres';

    return {
      statusCode: 200,
      mode,
      environmentLabel: 'vercel_production',
      connected: true,
      status: 'ok',
      dbSource: source,
      storageProviders: {
        kv: hasKv,
        upstash: hasUpstash,
        stagingKv: false,
        supabase: hasSupabase,
        postgres: hasPostgres,
      },
    };
  }

  // Modo local (desarrollo)
  const hasStagingKv = Boolean(
    env.STAGING_KV_REST_API_URL?.trim() &&
      env.STAGING_KV_REST_API_TOKEN?.trim()
  );
  let source = 'Modo Vista Previa (Memoria Local)';
  if (hasStagingKv) source = 'Upstash Redis (Staging)';
  else if (hasSupabase) source = 'Supabase Cloud';
  else if (hasPostgres) source = 'Vercel Postgres';

  return {
    statusCode: 200,
    mode,
    environmentLabel: env.VERCEL ? 'vercel_local' : 'development',
    connected: true,
    status: 'ok',
    dbSource: source,
    storageProviders: {
      kv: false,
      upstash: false,
      stagingKv: hasStagingKv,
      supabase: hasSupabase,
      postgres: hasPostgres,
    },
  };
}

export interface StagingSeedUser {
  id: string;
  name: string;
  email: string;
  role: 'leader' | 'hr' | 'admin';
  companyId: string;
  companyName: string;
  position: string;
  area?: string;
  birthDate?: string;
  directReports?: number;
  whatsapp?: string;
  avatarUrl?: string;
  isProfileCompleted?: boolean;
  isProfileComplete?: boolean;
  createdAt: string;
  password?: string;
  status?: 'active' | 'inactive';
}

/**
 * Construye la semilla exclusiva de Staging con identidades 100% ficticias.
 * Exige STAGING_ADMIN_PASSWORD de forma estricta (fail-closed, sin contraseñas por defecto).
 */
export function buildStagingSeedUsers(
  env: NodeJS.ProcessEnv = process.env
): StagingSeedUser[] {
  const stagingAdminPassword = env.STAGING_ADMIN_PASSWORD?.trim();
  if (!stagingAdminPassword) {
    throw new KvPolicyError(
      503,
      'STAGING_ADMIN_PASSWORD_NOT_CONFIGURED',
      'Variable STAGING_ADMIN_PASSWORD requerida para inicializar la semilla de staging (fail-closed).'
    );
  }

  return [
    {
      id: 'user_staging_admin',
      name: 'Admin Staging QA',
      email: 'admin.staging@prueba-lidacta.local',
      password: stagingAdminPassword,
      role: 'admin',
      companyId: 'comp_staging_platform',
      companyName: 'Lidacta Staging QA',
      position: 'Administracion de Pruebas',
      area: 'Control de Calidad',
      whatsapp: '+52 55 0000 0001',
      isProfileCompleted: true,
      isProfileComplete: true,
      createdAt: '2026-01-01',
      status: 'active',
    },
    {
      id: 'user_staging_leader_nexus',
      name: 'Lider Prueba Nexus',
      email: 'lider.nexus.staging@prueba-lidacta.local',
      role: 'leader',
      companyId: 'comp_nexus',
      companyName: 'Industrias Nexus Automotriz',
      position: 'Lider de Linea QA',
      area: 'Operaciones QA',
      birthDate: '1990-01-15',
      directReports: 10,
      whatsapp: '+52 55 0000 0002',
      isProfileCompleted: true,
      isProfileComplete: true,
      createdAt: '2026-09-10',
      status: 'active',
    },
    {
      id: 'user_staging_leader_nova',
      name: 'Lider Prueba Nova',
      email: 'lider.nova.staging@prueba-lidacta.local',
      role: 'leader',
      companyId: 'comp_nova',
      companyName: 'Retail Nova Grupo Comercial',
      position: 'Gerente Sucursal QA',
      area: 'Operaciones Comerciales QA',
      birthDate: '1991-02-20',
      directReports: 6,
      whatsapp: '+52 55 0000 0003',
      isProfileCompleted: true,
      isProfileComplete: true,
      createdAt: '2026-09-15',
      status: 'active',
    },
    {
      id: 'user_staging_hr_nexus',
      name: 'RH Prueba Nexus',
      email: 'rh.nexus.staging@prueba-lidacta.local',
      role: 'hr',
      companyId: 'comp_nexus',
      companyName: 'Industrias Nexus Automotriz',
      position: 'Responsable RH QA',
      area: 'Talento y Cultura QA',
      birthDate: '1988-03-10',
      whatsapp: '+52 55 0000 0004',
      isProfileCompleted: true,
      isProfileComplete: true,
      createdAt: '2026-08-20',
      status: 'active',
    },
    {
      id: 'user_staging_hr_nova',
      name: 'RH Prueba Nova',
      email: 'rh.nova.staging@prueba-lidacta.local',
      role: 'hr',
      companyId: 'comp_nova',
      companyName: 'Retail Nova Grupo Comercial',
      position: 'Especialista DO QA',
      area: 'Recursos Humanos QA',
      birthDate: '1989-04-25',
      whatsapp: '+52 55 0000 0005',
      isProfileCompleted: true,
      isProfileComplete: true,
      createdAt: '2026-08-25',
      status: 'active',
    },
  ];
}
