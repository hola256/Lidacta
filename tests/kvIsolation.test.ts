import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import usersHandler, { DEFAULT_USERS } from '../api/users.js';
import registerHandler from '../api/register.js';
import completeProfileHandler from '../api/user/complete-profile.js';
import healthHandler from '../api/health.js';
import {
  buildStagingSeedUsers,
  KvPolicyError,
  resolveKvCredentials,
  resolveKvEnvironmentMode,
} from '../api/_db/kvConfig.js';

interface RecordedFetchCall {
  url: string;
  method: string;
  authorization: string;
  body?: string;
}

function createMockRes() {
  const state: {
    statusCode: number;
    body: any;
    headers: Record<string, string>;
    ended: boolean;
  } = {
    statusCode: 200,
    body: undefined,
    headers: {},
    ended: false,
  };

  const res = {
    setHeader(name: string, value: string) {
      state.headers[name.toLowerCase()] = value;
    },
    status(code: number) {
      state.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      state.body = payload;
      return res;
    },
    end() {
      state.ended = true;
      return res;
    },
  };

  return { res, state };
}

function makeFakeFetch(
  handler: (url: string, init?: RequestInit) => Promise<{
    ok: boolean;
    status: number;
    jsonBody?: unknown;
  }>
) {
  const calls: RecordedFetchCall[] = [];
  const fetchFn: typeof fetch = async (input: any, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input?.url || input);
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    calls.push({
      url,
      method: (init?.method || 'GET').toUpperCase(),
      authorization: headers.get('authorization') || '',
      body: typeof init?.body === 'string' ? init.body : undefined,
    });

    const result = await handler(url, init);
    return {
      ok: result.ok,
      status: result.status,
      async json() {
        return result.jsonBody;
      },
    } as Response;
  };

  return { fetchFn, calls };
}

const SYNTHETIC_PROD_ENV: NodeJS.ProcessEnv = {
  VERCEL: '1',
  VERCEL_ENV: 'production',
  VERCEL_GIT_COMMIT_REF: 'main',
  KV_REST_API_URL: 'https://prod-kv.invalid',
  KV_REST_API_TOKEN: 'synth-prod-token',
  STAGING_KV_REST_API_URL: 'https://staging-kv.invalid',
  STAGING_KV_REST_API_TOKEN: 'synth-staging-token',
};

const SYNTHETIC_STAGING_ENV_WITH_OLD_PROD: NodeJS.ProcessEnv = {
  VERCEL: '1',
  VERCEL_ENV: 'preview',
  VERCEL_GIT_COMMIT_REF: 'staging',
  KV_REST_API_URL: 'https://prod-kv.invalid',
  KV_REST_API_TOKEN: 'synth-prod-token',
  UPSTASH_REDIS_REST_URL: 'https://prod-upstash.invalid',
  UPSTASH_REDIS_REST_TOKEN: 'synth-prod-upstash-token',
  SUPABASE_URL: 'https://prod-sb.invalid',
  SUPABASE_SERVICE_ROLE_KEY: 'synth-sb-service-key',
  STAGING_KV_REST_API_URL: 'https://staging-kv.invalid',
  STAGING_KV_REST_API_TOKEN: 'synth-staging-token',
};

const SYNTHETIC_SAMPLE_USERS = [
  {
    id: 'user_synth_1',
    name: 'Lider Sintetico',
    email: 'lider.sintetico@ejemplo.invalid',
    role: 'leader',
    companyId: 'comp_nexus',
    companyName: 'Industrias Nexus Automotriz',
    position: 'Lider de Turno',
    isProfileCompleted: true,
    isProfileComplete: true,
    createdAt: '2026-10-01',
    status: 'active',
  },
];

test('1. No regresion en Production: usa exclusivamente KV_REST_API_* y conserva fallback UPSTASH_REDIS_REST_*', async () => {
  assert.equal(resolveKvEnvironmentMode(SYNTHETIC_PROD_ENV), 'production');
  const resolved = resolveKvCredentials(SYNTHETIC_PROD_ENV);
  assert.equal(resolved.url, 'https://prod-kv.invalid');
  assert.equal(resolved.token, 'synth-prod-token');
  assert.equal(resolved.strictIsolation, false);

  const upstashFallbackEnv: NodeJS.ProcessEnv = {
    VERCEL: '1',
    VERCEL_ENV: 'production',
    VERCEL_GIT_COMMIT_REF: 'main',
    UPSTASH_REDIS_REST_URL: 'https://prod-upstash.invalid',
    UPSTASH_REDIS_REST_TOKEN: 'synth-prod-upstash-token',
    STAGING_KV_REST_API_URL: 'https://staging-kv.invalid',
    STAGING_KV_REST_API_TOKEN: 'synth-staging-token',
  };
  const resolvedFallback = resolveKvCredentials(upstashFallbackEnv);
  assert.equal(resolvedFallback.url, 'https://prod-upstash.invalid');
  assert.equal(resolvedFallback.token, 'synth-prod-upstash-token');
  assert.equal(resolvedFallback.source, 'upstash_redis');

  const { fetchFn, calls } = makeFakeFetch(async (url) => {
    assert.ok(url.startsWith('https://prod-kv.invalid/'));
    return {
      ok: true,
      status: 200,
      jsonBody: { result: JSON.stringify(SYNTHETIC_SAMPLE_USERS) },
    };
  });

  const { res, state } = createMockRes();
  await usersHandler(
    { method: 'GET', url: '/api/users', headers: {} },
    res,
    { env: SYNTHETIC_PROD_ENV, fetchFn }
  );

  assert.equal(state.statusCode, 200);
  assert.equal(state.body.success, true);
  assert.equal(state.body.dbSource, 'Vercel KV (Upstash)');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://prod-kv.invalid/get/lidacta_users');
  assert.equal(calls[0].authorization, 'Bearer synth-prod-token');

  const healthMock = createMockRes();
  await healthHandler(
    { method: 'GET', headers: {} },
    healthMock.res,
    { env: SYNTHETIC_PROD_ENV }
  );
  assert.equal(healthMock.state.statusCode, 200);
  assert.equal(healthMock.state.body.success, true);
  assert.equal(healthMock.state.body.status, 'ok');
  assert.equal(healthMock.state.body.connected, true);
  assert.equal(healthMock.state.body.dbSource, 'Vercel KV (Redis)');
  assert.equal(healthMock.state.body.environment, 'vercel_production');
  assert.deepEqual(healthMock.state.body.storageProviders, {
    kv: true,
    upstash: false,
    stagingKv: false,
    supabase: false,
    postgres: false,
  });
});

test('2. Aislamiento de Staging: falla fail-closed 503 STAGING_KV_NOT_CONFIGURED sin tocar Production ni fallbacks cuando faltan credenciales', async () => {
  const missingCases: NodeJS.ProcessEnv[] = [
    {
      VERCEL: '1',
      VERCEL_ENV: 'preview',
      VERCEL_GIT_COMMIT_REF: 'staging',
      KV_REST_API_URL: 'https://prod-kv.invalid',
      KV_REST_API_TOKEN: 'synth-prod-token',
      UPSTASH_REDIS_REST_URL: 'https://prod-upstash.invalid',
      UPSTASH_REDIS_REST_TOKEN: 'synth-prod-upstash-token',
      SUPABASE_URL: 'https://prod-sb.invalid',
      SUPABASE_SERVICE_ROLE_KEY: 'synth-sb-key',
      RESEND_API_KEY: 're_synth_key',
    },
    {
      VERCEL: '1',
      VERCEL_ENV: 'preview',
      VERCEL_GIT_COMMIT_REF: 'staging',
      KV_REST_API_URL: 'https://prod-kv.invalid',
      KV_REST_API_TOKEN: 'synth-prod-token',
      STAGING_KV_REST_API_URL: 'https://staging-kv.invalid',
      RESEND_API_KEY: 're_synth_key',
    },
    {
      VERCEL: '1',
      VERCEL_ENV: 'preview',
      VERCEL_GIT_COMMIT_REF: 'staging',
      KV_REST_API_URL: 'https://prod-kv.invalid',
      KV_REST_API_TOKEN: 'synth-prod-token',
      STAGING_KV_REST_API_TOKEN: 'synth-staging-token',
      RESEND_API_KEY: 're_synth_key',
    },
  ];

  for (const envCase of missingCases) {
    assert.throws(
      () => resolveKvCredentials(envCase),
      (err: unknown) =>
        err instanceof KvPolicyError &&
        err.statusCode === 503 &&
        err.code === 'STAGING_KV_NOT_CONFIGURED'
    );

    const { fetchFn, calls } = makeFakeFetch(async () => ({
      ok: true,
      status: 200,
    }));

    const usersMock = createMockRes();
    await usersHandler(
      { method: 'GET', url: '/api/users', headers: {} },
      usersMock.res,
      { env: envCase, fetchFn }
    );
    assert.equal(usersMock.state.statusCode, 503);
    assert.equal(usersMock.state.body.success, false);
    assert.equal(usersMock.state.body.error, 'STAGING_KV_NOT_CONFIGURED');
    assert.equal(usersMock.state.body.users, undefined);

    const regMock = createMockRes();
    await registerHandler(
      {
        method: 'POST',
        url: '/api/register',
        headers: {},
        body: {
          name: 'Usuario Staging',
          email: 'usuario.staging@ejemplo.invalid',
          companyId: 'comp_nexus',
        },
      },
      regMock.res,
      { env: envCase, fetchFn }
    );
    assert.equal(regMock.state.statusCode, 503);
    assert.equal(regMock.state.body.success, false);
    assert.equal(regMock.state.body.error, 'STAGING_KV_NOT_CONFIGURED');

    const profileMock = createMockRes();
    await completeProfileHandler(
      {
        method: 'POST',
        url: '/api/user/complete-profile',
        headers: {},
        body: {
          email: 'usuario.staging@ejemplo.invalid',
          companyId: 'comp_nexus',
          area: 'Operaciones',
          position: 'Lider',
        },
      },
      profileMock.res,
      { env: envCase, fetchFn }
    );
    assert.equal(profileMock.state.statusCode, 503);
    assert.equal(profileMock.state.body.success, false);
    assert.equal(profileMock.state.body.error, 'STAGING_KV_NOT_CONFIGURED');

    const healthMock = createMockRes();
    await healthHandler(
      { method: 'GET', headers: {} },
      healthMock.res,
      { env: envCase }
    );
    assert.equal(healthMock.state.statusCode, 503);
    assert.equal(healthMock.state.body.success, false);
    assert.equal(healthMock.state.body.connected, false);
    assert.equal(healthMock.state.body.error, 'STAGING_KV_NOT_CONFIGURED');
    assert.equal(healthMock.state.body.storageProviders.kv, false);

    assert.equal(calls.length, 0);
  }
});

test('3. Aislamiento de Staging con credenciales antiguas presentes: todas las lecturas y escrituras van solo a STAGING_KV_*', async () => {
  const env = {
    ...SYNTHETIC_STAGING_ENV_WITH_OLD_PROD,
    RESEND_API_KEY: 're_synth_key',
  };

  let storedPayload: unknown[] = [...SYNTHETIC_SAMPLE_USERS];
  const { fetchFn, calls } = makeFakeFetch(async (url, init) => {
    assert.ok(
      url.startsWith('https://staging-kv.invalid/'),
      `URL inesperada fuera de Staging KV: ${url}`
    );
    if (url.endsWith('/get/lidacta_users')) {
      return {
        ok: true,
        status: 200,
        jsonBody: { result: JSON.stringify(storedPayload) },
      };
    }
    if (url.endsWith('/set/lidacta_users')) {
      storedPayload = JSON.parse(String(init?.body || '[]'));
      return {
        ok: true,
        status: 200,
        jsonBody: { result: 'OK' },
      };
    }
    throw new Error(`Endpoint inesperado: ${url}`);
  });

  // GET /api/users
  const getMock = createMockRes();
  await usersHandler(
    { method: 'GET', url: '/api/users', headers: {} },
    getMock.res,
    { env, fetchFn }
  );
  assert.equal(getMock.state.statusCode, 200);
  assert.equal(getMock.state.body.dbSource, 'Upstash Redis (Staging)');

  // POST /api/user/complete-profile (update)
  const profileMock = createMockRes();
  await completeProfileHandler(
    {
      method: 'POST',
      url: '/api/user/complete-profile',
      headers: {},
      body: {
        userId: 'user_synth_1',
        email: 'lider.sintetico@ejemplo.invalid',
        companyId: 'comp_nexus',
        area: 'Manufactura',
        position: 'Gerente',
        whatsapp: '+525500000000',
      },
    },
    profileMock.res,
    { env, fetchFn }
  );
  assert.equal(profileMock.state.statusCode, 200);
  assert.equal(profileMock.state.body.success, true);

  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.ok(call.url.startsWith('https://staging-kv.invalid/'));
    assert.equal(call.authorization, 'Bearer synth-staging-token');
    assert.ok(!call.url.includes('prod-kv.invalid'));
    assert.ok(!call.url.includes('prod-upstash.invalid'));
    assert.ok(!call.url.includes('prod-sb.invalid'));
  }

  // Staging con Redis vacio ({ result: null }) y STAGING_ADMIN_PASSWORD: usa semilla ficticia sin server_users_db.json
  const stagingWithAdminPwdEnv: NodeJS.ProcessEnv = {
    ...env,
    STAGING_ADMIN_PASSWORD: 'Synth_Staging_Admin_Only_#2026',
  };
  const emptyKv = makeFakeFetch(async () => ({
    ok: true,
    status: 200,
    jsonBody: { result: null },
  }));
  const emptyUsersMock = createMockRes();
  await usersHandler(
    { method: 'GET', url: '/api/users', headers: {} },
    emptyUsersMock.res,
    { env: stagingWithAdminPwdEnv, fetchFn: emptyKv.fetchFn }
  );
  assert.equal(emptyUsersMock.state.statusCode, 200);
  assert.equal(emptyUsersMock.state.body.dbSource, 'Semilla Inicial Staging');
  const emails: string[] = emptyUsersMock.state.body.users.map(
    (u: { email: string }) => u.email
  );
  assert.ok(
    !emails.includes('proyectos.coaching@gmail.com'),
    'Staging no debe cargar usuarios historicos de server_users_db.json'
  );
  assert.ok(
    !emails.includes('hola@lidacta.com'),
    'Staging no debe inyectar hola@lidacta.com'
  );

  // Health en Staging reporta stagingKv sin exponer Production KV
  const healthMock = createMockRes();
  await healthHandler({ method: 'GET', headers: {} }, healthMock.res, { env });
  assert.equal(healthMock.state.statusCode, 200);
  assert.equal(healthMock.state.body.environment, 'vercel_preview_staging');
  assert.equal(healthMock.state.body.storageProviders.stagingKv, true);
  assert.equal(healthMock.state.body.storageProviders.kv, false);
  assert.equal(healthMock.state.body.storageProviders.upstash, false);
});

test('4. Preview en ramas distintas de staging falla siempre con 503 PREVIEW_KV_NOT_CONFIGURED sin conectarse a ninguna base', async () => {
  const otherBranchCases = ['feature/nueva-ui', 'fix/algo', 'main', ''];

  for (const branch of otherBranchCases) {
    const previewOtherEnv: NodeJS.ProcessEnv = {
      ...SYNTHETIC_STAGING_ENV_WITH_OLD_PROD,
      VERCEL_ENV: 'preview',
      VERCEL_GIT_COMMIT_REF: branch,
      RESEND_API_KEY: 're_synth_key',
    };

    assert.equal(resolveKvEnvironmentMode(previewOtherEnv), 'preview_other');

    const { fetchFn, calls } = makeFakeFetch(async () => ({
      ok: true,
      status: 200,
    }));

    const usersMock = createMockRes();
    await usersHandler(
      { method: 'GET', url: '/api/users', headers: {} },
      usersMock.res,
      { env: previewOtherEnv, fetchFn }
    );
    assert.equal(usersMock.state.statusCode, 503);
    assert.equal(usersMock.state.body.success, false);
    assert.equal(usersMock.state.body.error, 'PREVIEW_KV_NOT_CONFIGURED');

    const regMock = createMockRes();
    await registerHandler(
      {
        method: 'POST',
        url: '/api/register',
        headers: {},
        body: {
          name: 'Usuario Preview',
          email: 'preview@ejemplo.invalid',
          companyId: 'comp_nexus',
        },
      },
      regMock.res,
      { env: previewOtherEnv, fetchFn }
    );
    assert.equal(regMock.state.statusCode, 503);
    assert.equal(regMock.state.body.error, 'PREVIEW_KV_NOT_CONFIGURED');

    const profileMock = createMockRes();
    await completeProfileHandler(
      {
        method: 'POST',
        url: '/api/user/complete-profile',
        headers: {},
        body: {
          email: 'preview@ejemplo.invalid',
          companyId: 'comp_nexus',
        },
      },
      profileMock.res,
      { env: previewOtherEnv, fetchFn }
    );
    assert.equal(profileMock.state.statusCode, 503);
    assert.equal(profileMock.state.body.error, 'PREVIEW_KV_NOT_CONFIGURED');

    const healthMock = createMockRes();
    await healthHandler(
      { method: 'GET', headers: {} },
      healthMock.res,
      { env: previewOtherEnv }
    );
    assert.equal(healthMock.state.statusCode, 503);
    assert.equal(healthMock.state.body.error, 'PREVIEW_KV_NOT_CONFIGURED');
    assert.equal(healthMock.state.body.storageProviders.stagingKv, false);
    assert.equal(healthMock.state.body.storageProviders.kv, false);

    assert.equal(calls.length, 0);
  }
});

test('5. Diferenciacion de errores 401, 403, conexion y persistencia en Staging (sin convertirlos en 200 ni en STAGING_KV_NOT_CONFIGURED)', async () => {
  const env = {
    ...SYNTHETIC_STAGING_ENV_WITH_OLD_PROD,
    RESEND_API_KEY: 're_synth_key',
  };

  // 401 en lectura -> 502 KV_AUTH_ERROR
  const auth401 = makeFakeFetch(async () => ({ ok: false, status: 401 }));
  const r401 = createMockRes();
  await usersHandler(
    { method: 'GET', url: '/api/users', headers: {} },
    r401.res,
    { env, fetchFn: auth401.fetchFn }
  );
  assert.equal(r401.state.statusCode, 502);
  assert.equal(r401.state.body.error, 'KV_AUTH_ERROR');
  assert.equal(r401.state.body.success, false);

  // 403 en lectura -> 502 KV_AUTH_ERROR
  const auth403 = makeFakeFetch(async () => ({ ok: false, status: 403 }));
  const r403 = createMockRes();
  await registerHandler(
    {
      method: 'POST',
      url: '/api/register',
      headers: {},
      body: {
        name: 'Prueba Auth',
        email: 'auth403@ejemplo.invalid',
        companyId: 'comp_nexus',
      },
    },
    r403.res,
    { env, fetchFn: auth403.fetchFn }
  );
  assert.equal(r403.state.statusCode, 502);
  assert.equal(r403.state.body.error, 'KV_AUTH_ERROR');
  assert.equal(r403.state.body.success, false);

  // Error de red/conexion -> 503 KV_CONNECTION_ERROR
  const connErr = makeFakeFetch(async () => {
    throw new Error('ECONNREFUSED synthetic');
  });
  const rConn = createMockRes();
  await completeProfileHandler(
    {
      method: 'POST',
      url: '/api/user/complete-profile',
      headers: {},
      body: {
        email: 'conn@ejemplo.invalid',
        companyId: 'comp_nexus',
      },
    },
    rConn.res,
    { env, fetchFn: connErr.fetchFn }
  );
  assert.equal(rConn.state.statusCode, 503);
  assert.equal(rConn.state.body.error, 'KV_CONNECTION_ERROR');
  assert.equal(rConn.state.body.success, false);

  // Error 500 de persistencia en escritura (/set) en los 3 endpoints (incluidos ambos flujos de complete-profile)
  const makeWriteFailureFetch = () =>
    makeFakeFetch(async (url) => {
      if (url.endsWith('/get/lidacta_users')) {
        return {
          ok: true,
          status: 200,
          jsonBody: { result: JSON.stringify(SYNTHETIC_SAMPLE_USERS) },
        };
      }
      return { ok: false, status: 500 };
    });

  // 5a. api/users PUT
  const wUsers = makeWriteFailureFetch();
  const resUsers = createMockRes();
  await usersHandler(
    {
      method: 'PUT',
      url: '/api/users/user_synth_1',
      headers: {},
      body: { position: 'Director' },
    },
    resUsers.res,
    { env, fetchFn: wUsers.fetchFn }
  );
  assert.equal(resUsers.state.statusCode, 502);
  assert.equal(resUsers.state.body.error, 'KV_PERSISTENCE_ERROR');
  assert.equal(resUsers.state.body.success, false);

  // 5b. api/register POST (no debe continuar hacia Resend ni devolver 200)
  const wReg = makeWriteFailureFetch();
  const resReg = createMockRes();
  await registerHandler(
    {
      method: 'POST',
      url: '/api/register',
      headers: {},
      body: {
        name: 'Nuevo Registro',
        email: 'nuevo.persist@ejemplo.invalid',
        companyId: 'comp_nexus',
      },
    },
    resReg.res,
    { env, fetchFn: wReg.fetchFn }
  );
  assert.equal(resReg.state.statusCode, 502);
  assert.equal(resReg.state.body.error, 'KV_PERSISTENCE_ERROR');
  assert.equal(resReg.state.body.success, false);

  // 5c. api/user/complete-profile POST (flujo update usuario existente)
  const wProfUpdate = makeWriteFailureFetch();
  const resProfUpdate = createMockRes();
  await completeProfileHandler(
    {
      method: 'POST',
      url: '/api/user/complete-profile',
      headers: {},
      body: {
        userId: 'user_synth_1',
        email: 'lider.sintetico@ejemplo.invalid',
        companyId: 'comp_nexus',
        area: 'Calidad',
        position: 'Gerente',
      },
    },
    resProfUpdate.res,
    { env, fetchFn: wProfUpdate.fetchFn }
  );
  assert.equal(resProfUpdate.state.statusCode, 502);
  assert.equal(resProfUpdate.state.body.error, 'KV_PERSISTENCE_ERROR');
  assert.equal(resProfUpdate.state.body.success, false);

  // 5d. api/user/complete-profile POST (flujo creacion usuario nuevo donde antes habia catch {})
  const wProfCreate = makeWriteFailureFetch();
  const resProfCreate = createMockRes();
  await completeProfileHandler(
    {
      method: 'POST',
      url: '/api/user/complete-profile',
      headers: {},
      body: {
        name: 'Perfil Nuevo',
        email: 'perfil.nuevo@ejemplo.invalid',
        companyId: 'comp_nexus',
        area: 'Calidad',
        position: 'Lider',
      },
    },
    resProfCreate.res,
    { env, fetchFn: wProfCreate.fetchFn }
  );
  assert.equal(resProfCreate.state.statusCode, 502);
  assert.equal(resProfCreate.state.body.error, 'KV_PERSISTENCE_ERROR');
  assert.equal(resProfCreate.state.body.success, false);
});

test('6. Seguridad frontend: src/ no referencia secretos ni variables KV/Staging KV', () => {
  const srcRoot = path.resolve(process.cwd(), 'src');
  const forbiddenPatterns = [
    'STAGING_KV_',
    'KV_REST_API_',
    'UPSTASH_REDIS_REST_',
    'VITE_KV_',
    'VITE_STAGING_KV_',
    'VITE_UPSTASH_',
  ];

  const walk = (dir: string): string[] => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...walk(fullPath));
      } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) {
        files.push(fullPath);
      }
    }
    return files;
  };

  for (const file of walk(srcRoot)) {
    const content = fs.readFileSync(file, 'utf-8');
    for (const pattern of forbiddenPatterns) {
      assert.ok(
        !content.includes(pattern),
        `Se detecto referencia prohibida ${pattern} en frontend: ${file}`
      );
    }
  }
});

test('7. Semilla exclusiva de Staging con STAGING_ADMIN_PASSWORD: solo identidades ficticias, sin Tania ni server_users_db.json', async () => {
  const stagingEnv: NodeJS.ProcessEnv = {
    ...SYNTHETIC_STAGING_ENV_WITH_OLD_PROD,
    STAGING_ADMIN_PASSWORD: 'Synth_Staging_Admin_Secret_99',
    RESEND_API_KEY: 're_synth_key',
  };

  const seed = buildStagingSeedUsers(stagingEnv);
  assert.equal(seed.length, 5);

  const admin = seed.find((u) => u.role === 'admin');
  assert.ok(admin, 'Debe existir un administrador ficticio de Staging');
  assert.equal(admin!.id, 'user_staging_admin');
  assert.equal(admin!.email, 'admin.staging@prueba-lidacta.local');
  assert.equal(admin!.password, 'Synth_Staging_Admin_Secret_99');

  // Ningun dato personal ni historico de Production/server_users_db.json
  const serializedSeed = JSON.stringify(seed).toLowerCase();
  assert.ok(!serializedSeed.includes('tania'));
  assert.ok(!serializedSeed.includes('padierna'));
  assert.ok(!serializedSeed.includes('hola@lidacta.com'));
  assert.ok(!serializedSeed.includes('taniapadierna.com'));
  assert.ok(!serializedSeed.includes('55 1234 5678'));
  assert.ok(!serializedSeed.includes('roberto.gomez@nexus-auto.com'));
  assert.ok(!serializedSeed.includes('proyectos.coaching@gmail.com'));
  assert.ok(!serializedSeed.includes('admin_auth_secured_2026'));

  // Primera lectura desde Staging KV vacio + primera escritura persiste solo semilla ficticia + nuevo usuario
  let writtenUsers: any[] | null = null;
  const { fetchFn, calls } = makeFakeFetch(async (url, init) => {
    if (url.endsWith('/get/lidacta_users')) {
      return {
        ok: true,
        status: 200,
        jsonBody: {
          result: writtenUsers ? JSON.stringify(writtenUsers) : null,
        },
      };
    }
    if (url.endsWith('/set/lidacta_users')) {
      writtenUsers = JSON.parse(String(init?.body || '[]'));
      return { ok: true, status: 200, jsonBody: { result: 'OK' } };
    }
    throw new Error(`URL inesperada: ${url}`);
  });

  const createMock = createMockRes();
  await usersHandler(
    {
      method: 'POST',
      url: '/api/users',
      headers: {},
      body: {
        name: 'Lider QA Extra',
        email: 'lider.extra@prueba-lidacta.local',
        companyId: 'comp_nexus',
      },
    },
    createMock.res,
    { env: stagingEnv, fetchFn }
  );

  assert.equal(createMock.state.statusCode, 200);
  assert.equal(createMock.state.body.success, true);
  assert.ok(writtenUsers && writtenUsers.length === 6);
  const writtenSerialized = JSON.stringify(writtenUsers).toLowerCase();
  assert.ok(!writtenSerialized.includes('hola@lidacta.com'));
  assert.ok(!writtenSerialized.includes('tania'));
  assert.ok(!writtenSerialized.includes('proyectos.coaching@gmail.com'));
  assert.ok(calls.every((c) => c.url.startsWith('https://staging-kv.invalid/')));
});

test('8. Semilla de Staging sin STAGING_ADMIN_PASSWORD falla fail-closed (503) y no realiza escrituras', async () => {
  const missingAdminPwdCases: NodeJS.ProcessEnv[] = [
    {
      ...SYNTHETIC_STAGING_ENV_WITH_OLD_PROD,
      RESEND_API_KEY: 're_synth_key',
    },
    {
      ...SYNTHETIC_STAGING_ENV_WITH_OLD_PROD,
      STAGING_ADMIN_PASSWORD: '   ',
      RESEND_API_KEY: 're_synth_key',
    },
  ];

  for (const envCase of missingAdminPwdCases) {
    assert.throws(
      () => buildStagingSeedUsers(envCase),
      (err: unknown) =>
        err instanceof KvPolicyError &&
        err.statusCode === 503 &&
        err.code === 'STAGING_ADMIN_PASSWORD_NOT_CONFIGURED'
    );

    const { fetchFn, calls } = makeFakeFetch(async (url) => {
      if (url.endsWith('/get/lidacta_users')) {
        return { ok: true, status: 200, jsonBody: { result: null } };
      }
      throw new Error(`No debe ejecutar escritura en ${url}`);
    });

    const usersMock = createMockRes();
    await usersHandler(
      { method: 'GET', url: '/api/users', headers: {} },
      usersMock.res,
      { env: envCase, fetchFn }
    );
    assert.equal(usersMock.state.statusCode, 503);
    assert.equal(usersMock.state.body.success, false);
    assert.equal(
      usersMock.state.body.error,
      'STAGING_ADMIN_PASSWORD_NOT_CONFIGURED'
    );
    assert.equal(usersMock.state.body.users, undefined);

    const regMock = createMockRes();
    await registerHandler(
      {
        method: 'POST',
        url: '/api/register',
        headers: {},
        body: {
          name: 'Usuario Sin Admin Pwd',
          email: 'sin.admin.pwd@prueba-lidacta.local',
          companyId: 'comp_nexus',
        },
      },
      regMock.res,
      { env: envCase, fetchFn }
    );
    assert.equal(regMock.state.statusCode, 503);
    assert.equal(regMock.state.body.success, false);
    assert.equal(
      regMock.state.body.error,
      'STAGING_ADMIN_PASSWORD_NOT_CONFIGURED'
    );

    const profileMock = createMockRes();
    await completeProfileHandler(
      {
        method: 'POST',
        url: '/api/user/complete-profile',
        headers: {},
        body: {
          email: 'sin.admin.pwd@prueba-lidacta.local',
          companyId: 'comp_nexus',
        },
      },
      profileMock.res,
      { env: envCase, fetchFn }
    );
    assert.equal(profileMock.state.statusCode, 503);
    assert.equal(profileMock.state.body.success, false);
    assert.equal(
      profileMock.state.body.error,
      'STAGING_ADMIN_PASSWORD_NOT_CONFIGURED'
    );

    // Solo llamadas GET a Staging KV (0 POST /set, 0 Supabase, 0 Production KV)
    assert.ok(calls.every((c) => c.method === 'GET'));
    assert.ok(calls.every((c) => c.url.startsWith('https://staging-kv.invalid/')));
  }
});

test('9. Production conserva exactamente DEFAULT_USERS y el administrador inicial original sin requerir STAGING_ADMIN_PASSWORD', async () => {
  assert.equal(DEFAULT_USERS[0].id, 'user_admin_tania');
  assert.equal(DEFAULT_USERS[0].email, 'hola@lidacta.com');
  assert.equal(DEFAULT_USERS.length, 5);

  // Simular Production con KV respondiendo lista sin admin (verifica que Production conserva la inyeccion original de DEFAULT_USERS[0])
  const prodWithoutAdminUsers = SYNTHETIC_SAMPLE_USERS;
  const { fetchFn, calls } = makeFakeFetch(async (url) => {
    assert.ok(url.startsWith('https://prod-kv.invalid/'));
    return {
      ok: true,
      status: 200,
      jsonBody: { result: JSON.stringify(prodWithoutAdminUsers) },
    };
  });

  const prodRes = createMockRes();
  await usersHandler(
    { method: 'GET', url: '/api/users', headers: {} },
    prodRes.res,
    { env: SYNTHETIC_PROD_ENV, fetchFn }
  );

  assert.equal(prodRes.state.statusCode, 200);
  assert.equal(prodRes.state.body.success, true);
  assert.equal(prodRes.state.body.users[0].id, 'user_admin_tania');
  assert.equal(prodRes.state.body.users[0].email, 'hola@lidacta.com');
  assert.equal(calls.length, 1);
});

test('10. /api/health en Production: prioridad original de dbSource, storageProviders y SUPABASE_DB_POOLER_URL', async () => {
  const baseProd: NodeJS.ProcessEnv = {
    VERCEL: '1',
    VERCEL_ENV: 'production',
    VERCEL_GIT_COMMIT_REF: 'main',
    STAGING_KV_REST_API_URL: 'https://staging-kv.invalid',
    STAGING_KV_REST_API_TOKEN: 'synth-staging-token',
  };

  // 10a. KV + Upstash + Supabase + SUPABASE_DB_POOLER_URL -> KV mantiene prioridad 1
  const allProviders = createMockRes();
  await healthHandler({ method: 'GET', headers: {} }, allProviders.res, {
    env: {
      ...baseProd,
      KV_REST_API_URL: 'https://prod-kv.invalid',
      KV_REST_API_TOKEN: 'synth-prod-token',
      UPSTASH_REDIS_REST_URL: 'https://prod-upstash.invalid',
      UPSTASH_REDIS_REST_TOKEN: 'synth-upstash-token',
      SUPABASE_URL: 'https://prod-sb.invalid',
      SUPABASE_SERVICE_ROLE_KEY: 'synth-sb-key',
      SUPABASE_DB_POOLER_URL: 'postgresql://user:pass@pooler.invalid:6543/db',
    },
  });
  assert.equal(allProviders.state.statusCode, 200);
  assert.equal(allProviders.state.body.success, true);
  assert.equal(allProviders.state.body.status, 'ok');
  assert.equal(allProviders.state.body.connected, true);
  assert.equal(allProviders.state.body.dbSource, 'Vercel KV (Redis)');
  assert.deepEqual(allProviders.state.body.storageProviders, {
    kv: true,
    upstash: true,
    stagingKv: false,
    supabase: true,
    postgres: true,
  });

  // 10b. Upstash + Supabase + SUPABASE_DB_POOLER_URL (sin KV) -> Upstash mantiene prioridad 2
  const upstashPriority = createMockRes();
  await healthHandler({ method: 'GET', headers: {} }, upstashPriority.res, {
    env: {
      ...baseProd,
      UPSTASH_REDIS_REST_URL: 'https://prod-upstash.invalid',
      UPSTASH_REDIS_REST_TOKEN: 'synth-upstash-token',
      SUPABASE_URL: 'https://prod-sb.invalid',
      SUPABASE_KEY: 'synth-sb-key',
      SUPABASE_DB_POOLER_URL: 'postgresql://user:pass@pooler.invalid:6543/db',
    },
  });
  assert.equal(upstashPriority.state.statusCode, 200);
  assert.equal(upstashPriority.state.body.success, true);
  assert.equal(upstashPriority.state.body.status, 'ok');
  assert.equal(upstashPriority.state.body.connected, true);
  assert.equal(upstashPriority.state.body.dbSource, 'Upstash Redis');
  assert.deepEqual(upstashPriority.state.body.storageProviders, {
    kv: false,
    upstash: true,
    stagingKv: false,
    supabase: true,
    postgres: true,
  });

  // 10c. Supabase REST + SUPABASE_DB_POOLER_URL (sin KV/Upstash) -> Supabase Cloud mantiene prioridad 3
  const supabasePriority = createMockRes();
  await healthHandler({ method: 'GET', headers: {} }, supabasePriority.res, {
    env: {
      ...baseProd,
      SUPABASE_URL: 'https://prod-sb.invalid',
      SUPABASE_SERVICE_ROLE_KEY: 'synth-sb-key',
      SUPABASE_DB_POOLER_URL: 'postgresql://user:pass@pooler.invalid:6543/db',
    },
  });
  assert.equal(supabasePriority.state.statusCode, 200);
  assert.equal(supabasePriority.state.body.success, true);
  assert.equal(supabasePriority.state.body.status, 'ok');
  assert.equal(supabasePriority.state.body.connected, true);
  assert.equal(supabasePriority.state.body.dbSource, 'Supabase Cloud');
  assert.deepEqual(supabasePriority.state.body.storageProviders, {
    kv: false,
    upstash: false,
    stagingKv: false,
    supabase: true,
    postgres: true,
  });

  // 10d. Solo SUPABASE_DB_POOLER_URL -> postgres: true y dbSource: Vercel Postgres
  const poolerOnly = createMockRes();
  await healthHandler({ method: 'GET', headers: {} }, poolerOnly.res, {
    env: {
      ...baseProd,
      SUPABASE_DB_POOLER_URL: 'postgresql://user:pass@pooler.invalid:6543/db',
    },
  });
  assert.equal(poolerOnly.state.statusCode, 200);
  assert.equal(poolerOnly.state.body.success, true);
  assert.equal(poolerOnly.state.body.status, 'ok');
  assert.equal(poolerOnly.state.body.connected, true);
  assert.equal(poolerOnly.state.body.dbSource, 'Vercel Postgres');
  assert.deepEqual(poolerOnly.state.body.storageProviders, {
    kv: false,
    upstash: false,
    stagingKv: false,
    supabase: false,
    postgres: true,
  });

  // 10e. Sin proveedores -> Modo Vista Previa (Memoria Local)
  const noneConfigured = createMockRes();
  await healthHandler({ method: 'GET', headers: {} }, noneConfigured.res, {
    env: baseProd,
  });
  assert.equal(noneConfigured.state.statusCode, 200);
  assert.equal(noneConfigured.state.body.success, true);
  assert.equal(noneConfigured.state.body.status, 'ok');
  assert.equal(noneConfigured.state.body.connected, true);
  assert.equal(
    noneConfigured.state.body.dbSource,
    'Modo Vista Previa (Memoria Local)'
  );
  assert.deepEqual(noneConfigured.state.body.storageProviders, {
    kv: false,
    upstash: false,
    stagingKv: false,
    supabase: false,
    postgres: false,
  });
});

test('11. VERCEL === "1" sin VERCEL_ENV falla fail-closed (503) sin clasificarse como local ni inferir Production', async () => {
  const missingVercelEnvCases: NodeJS.ProcessEnv[] = [
    {
      VERCEL: '1',
      KV_REST_API_URL: 'https://prod-kv.invalid',
      KV_REST_API_TOKEN: 'synth-prod-token',
      STAGING_KV_REST_API_URL: 'https://staging-kv.invalid',
      STAGING_KV_REST_API_TOKEN: 'synth-staging-token',
      RESEND_API_KEY: 're_synth_key',
    },
    {
      VERCEL: '1',
      VERCEL_ENV: '   ',
      VERCEL_GIT_COMMIT_REF: 'staging',
      STAGING_KV_REST_API_URL: 'https://staging-kv.invalid',
      STAGING_KV_REST_API_TOKEN: 'synth-staging-token',
      STAGING_ADMIN_PASSWORD: 'Synth_Staging_Admin_Only_#2026',
      RESEND_API_KEY: 're_synth_key',
    },
    {
      VERCEL: '1',
      VERCEL_GIT_COMMIT_REF: 'main',
      KV_REST_API_URL: 'https://prod-kv.invalid',
      KV_REST_API_TOKEN: 'synth-prod-token',
      RESEND_API_KEY: 're_synth_key',
    },
  ];

  for (const envCase of missingVercelEnvCases) {
    const mode = resolveKvEnvironmentMode(envCase);
    assert.equal(mode, 'vercel_env_missing');
    assert.notEqual(mode, 'local');
    assert.notEqual(mode, 'production');

    assert.throws(
      () => resolveKvCredentials(envCase),
      (err: unknown) =>
        err instanceof KvPolicyError &&
        err.statusCode === 503 &&
        err.code === 'VERCEL_ENV_NOT_CONFIGURED'
    );

    const healthMock = createMockRes();
    await healthHandler(
      { method: 'GET', headers: {} },
      healthMock.res,
      { env: envCase }
    );
    assert.equal(healthMock.state.statusCode, 503);
    assert.equal(healthMock.state.body.success, false);
    assert.equal(healthMock.state.body.status, 'error');
    assert.equal(healthMock.state.body.connected, false);
    assert.equal(healthMock.state.body.error, 'VERCEL_ENV_NOT_CONFIGURED');
    assert.equal(healthMock.state.body.environment, 'vercel_env_missing');
    assert.equal(healthMock.state.body.storageProviders.kv, false);
    assert.equal(healthMock.state.body.storageProviders.upstash, false);
    assert.equal(healthMock.state.body.storageProviders.stagingKv, false);
    assert.equal(healthMock.state.body.storageProviders.supabase, false);

    const { fetchFn, calls } = makeFakeFetch(async () => ({
      ok: true,
      status: 200,
    }));

    const usersMock = createMockRes();
    await usersHandler(
      { method: 'GET', url: '/api/users', headers: {} },
      usersMock.res,
      { env: envCase, fetchFn }
    );
    assert.equal(usersMock.state.statusCode, 503);
    assert.equal(usersMock.state.body.success, false);
    assert.equal(usersMock.state.body.error, 'VERCEL_ENV_NOT_CONFIGURED');
    assert.equal(usersMock.state.body.users, undefined);

    const regMock = createMockRes();
    await registerHandler(
      {
        method: 'POST',
        url: '/api/register',
        headers: {},
        body: {
          name: 'Usuario Sin VercelEnv',
          email: 'sin.vercel.env@prueba-lidacta.local',
          companyId: 'comp_nexus',
        },
      },
      regMock.res,
      { env: envCase, fetchFn }
    );
    assert.equal(regMock.state.statusCode, 503);
    assert.equal(regMock.state.body.success, false);
    assert.equal(regMock.state.body.error, 'VERCEL_ENV_NOT_CONFIGURED');

    const profileMock = createMockRes();
    await completeProfileHandler(
      {
        method: 'POST',
        url: '/api/user/complete-profile',
        headers: {},
        body: {
          email: 'sin.vercel.env@prueba-lidacta.local',
          companyId: 'comp_nexus',
        },
      },
      profileMock.res,
      { env: envCase, fetchFn }
    );
    assert.equal(profileMock.state.statusCode, 503);
    assert.equal(profileMock.state.body.success, false);
    assert.equal(profileMock.state.body.error, 'VERCEL_ENV_NOT_CONFIGURED');

    assert.equal(calls.length, 0);
  }
});
