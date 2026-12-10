import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type {
  HttpHandlerRequest,
  HttpHandlerResponse,
} from '../api/_db/httpHandlers';
import {
  DIAGNOSTIC_TOKEN_ENV_VAR,
  handleStagingArgon2Check,
  MIN_DIAGNOSTIC_TOKEN_LENGTH,
} from '../api/staging-argon2-check';

const nodeRequire = createRequire(import.meta.url);

function isArgon2ModuleLoadedInProcess(): boolean {
  return Object.keys(nodeRequire.cache).some((modulePath) =>
    modulePath.includes('@node-rs/argon2') || modulePath.includes('@node-rs\\argon2')
  );
}

interface MockResponseState {
  statusCode: number;
  body: Record<string, unknown> | null;
  headers: Record<string, string | string[]>;
}

function createMockRes(): { res: HttpHandlerResponse; state: MockResponseState } {
  const state: MockResponseState = {
    statusCode: 200,
    body: null,
    headers: {},
  };

  const res: HttpHandlerResponse = {
    status(code: number) {
      state.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      state.body = payload as Record<string, unknown>;
      return res;
    },
    setHeader(name: string, value: string | string[]) {
      state.headers[name.toLowerCase()] = value;
    },
    end() {
      return res;
    },
  };

  return { res, state };
}

const VALID_TEST_TOKEN = 'synth_diag_token_staging_only_9876543210';

function buildStagingPreviewEnv(
  overrides: Record<string, string | undefined> = {}
): NodeJS.ProcessEnv {
  return {
    VERCEL: '1',
    VERCEL_ENV: 'preview',
    VERCEL_GIT_COMMIT_REF: 'staging',
    [DIAGNOSTIC_TOKEN_ENV_VAR]: VALID_TEST_TOKEN,
    ...overrides,
  };
}

test('Staging Argon2id diagnostic: bloqueado estrictamente fuera de Vercel Preview (staging) sin cargar @node-rs/argon2', async () => {
  assert.equal(
    isArgon2ModuleLoadedInProcess(),
    false,
    '@node-rs/argon2 no debe cargarse al importar api/staging-argon2-check.ts'
  );

  const blockedCases: Array<{ name: string; env: NodeJS.ProcessEnv }> = [
    {
      name: 'Production (main)',
      env: {
        VERCEL: '1',
        VERCEL_ENV: 'production',
        VERCEL_GIT_COMMIT_REF: 'main',
        [DIAGNOSTIC_TOKEN_ENV_VAR]: VALID_TEST_TOKEN,
      },
    },
    {
      name: 'Production con ref staging manipulada',
      env: {
        VERCEL: '1',
        VERCEL_ENV: 'production',
        VERCEL_GIT_COMMIT_REF: 'staging',
        [DIAGNOSTIC_TOKEN_ENV_VAR]: VALID_TEST_TOKEN,
      },
    },
    {
      name: 'Preview de otra rama distinta a staging',
      env: {
        VERCEL: '1',
        VERCEL_ENV: 'preview',
        VERCEL_GIT_COMMIT_REF: 'feature/otra-rama',
        [DIAGNOSTIC_TOKEN_ENV_VAR]: VALID_TEST_TOKEN,
      },
    },
    {
      name: 'Preview de main',
      env: {
        VERCEL: '1',
        VERCEL_ENV: 'preview',
        VERCEL_GIT_COMMIT_REF: 'main',
        [DIAGNOSTIC_TOKEN_ENV_VAR]: VALID_TEST_TOKEN,
      },
    },
    {
      name: 'Vercel sin VERCEL_ENV definida (fail-closed)',
      env: {
        VERCEL: '1',
        VERCEL_ENV: '   ',
        VERCEL_GIT_COMMIT_REF: 'staging',
        [DIAGNOSTIC_TOKEN_ENV_VAR]: VALID_TEST_TOKEN,
      },
    },
    {
      name: 'Entorno local sin VERCEL=1 y sin VERCEL_ENV=preview',
      env: {
        VERCEL_GIT_COMMIT_REF: 'staging',
        [DIAGNOSTIC_TOKEN_ENV_VAR]: VALID_TEST_TOKEN,
      },
    },
    {
      name: 'Entorno local con VERCEL_ENV=development',
      env: {
        VERCEL: '1',
        VERCEL_ENV: 'development',
        VERCEL_GIT_COMMIT_REF: 'staging',
        [DIAGNOSTIC_TOKEN_ENV_VAR]: VALID_TEST_TOKEN,
      },
    },
  ];

  for (const testCase of blockedCases) {
    const { res, state } = createMockRes();
    const req: HttpHandlerRequest = {
      method: 'GET',
      url: '/api/staging-argon2-check',
      headers: {
        authorization: `Bearer ${VALID_TEST_TOKEN}`,
      },
    };

    // Sin deps.checkCompatibility para comprobar que ni siquiera se carga ./_db/password.js ni @node-rs/argon2
    await handleStagingArgon2Check(req, res, {
      env: testCase.env,
    });

    assert.equal(state.statusCode, 403, `${testCase.name} debe responder 403`);
    assert.equal(state.body?.success, false, `${testCase.name} debe responder success=false`);
    assert.equal(
      state.body?.error,
      'STAGING_PREVIEW_ONLY',
      `${testCase.name} debe bloquear con STAGING_PREVIEW_ONLY`
    );
    assert.equal(state.headers['cache-control'], 'no-store, max-age=0');
    assert.equal(
      isArgon2ModuleLoadedInProcess(),
      false,
      `@node-rs/argon2 no debe haberse cargado tras bloqueo en ${testCase.name}`
    );
  }
});

test('Staging Argon2id diagnostic: exige token temporal dedicado (fail-closed, sin query string) y sin cargar @node-rs/argon2', async () => {
  // 1. Falta variable de entorno
  {
    const { res, state } = createMockRes();
    await handleStagingArgon2Check(
      {
        method: 'GET',
        headers: { authorization: `Bearer ${VALID_TEST_TOKEN}` },
      },
      res,
      { env: buildStagingPreviewEnv({ [DIAGNOSTIC_TOKEN_ENV_VAR]: undefined }) }
    );
    assert.equal(state.statusCode, 503);
    assert.equal(state.body?.error, 'DIAGNOSTIC_TOKEN_NOT_CONFIGURED');
    assert.equal(isArgon2ModuleLoadedInProcess(), false);
  }

  // 2. Token demasiado corto en entorno
  {
    const { res, state } = createMockRes();
    await handleStagingArgon2Check(
      {
        method: 'GET',
        headers: { authorization: 'Bearer corto' },
      },
      res,
      {
        env: buildStagingPreviewEnv({
          [DIAGNOSTIC_TOKEN_ENV_VAR]: 'x'.repeat(MIN_DIAGNOSTIC_TOKEN_LENGTH - 1),
        }),
      }
    );
    assert.equal(state.statusCode, 503);
    assert.equal(state.body?.error, 'DIAGNOSTIC_TOKEN_NOT_CONFIGURED');
    assert.equal(isArgon2ModuleLoadedInProcess(), false);
  }

  // 3. Peticion sin token en cabecera (incluso si se envia en query string)
  {
    const { res, state } = createMockRes();
    await handleStagingArgon2Check(
      {
        method: 'GET',
        url: `/api/staging-argon2-check?token=${VALID_TEST_TOKEN}`,
        query: { token: VALID_TEST_TOKEN },
        headers: {},
      },
      res,
      { env: buildStagingPreviewEnv() }
    );
    assert.equal(state.statusCode, 401);
    assert.equal(state.body?.error, 'DIAGNOSTIC_TOKEN_REQUIRED');
    assert.equal(JSON.stringify(state.body).includes(VALID_TEST_TOKEN), false);
    assert.equal(isArgon2ModuleLoadedInProcess(), false);
  }

  // 4. Token en URL rechazado incluso si tambien se envia en cabecera
  {
    const { res, state } = createMockRes();
    await handleStagingArgon2Check(
      {
        method: 'GET',
        url: `/api/staging-argon2-check?token=${VALID_TEST_TOKEN}`,
        query: { token: VALID_TEST_TOKEN },
        headers: { authorization: `Bearer ${VALID_TEST_TOKEN}` },
      },
      res,
      { env: buildStagingPreviewEnv() }
    );
    assert.equal(state.statusCode, 400);
    assert.equal(state.body?.error, 'QUERY_TOKEN_FORBIDDEN');
    assert.equal(JSON.stringify(state.body).includes(VALID_TEST_TOKEN), false);
    assert.equal(isArgon2ModuleLoadedInProcess(), false);
  }

  // 5. Token invalido en cabecera
  {
    const { res, state } = createMockRes();
    await handleStagingArgon2Check(
      {
        method: 'GET',
        headers: { authorization: 'Bearer wrong_token_value_1234567890' },
      },
      res,
      { env: buildStagingPreviewEnv() }
    );
    assert.equal(state.statusCode, 403);
    assert.equal(state.body?.error, 'DIAGNOSTIC_TOKEN_INVALID');
    assert.equal(isArgon2ModuleLoadedInProcess(), false);
  }

  // 6. Metodo distinto a GET bloqueado
  {
    const { res, state } = createMockRes();
    await handleStagingArgon2Check(
      {
        method: 'POST',
        headers: { authorization: `Bearer ${VALID_TEST_TOKEN}` },
      },
      res,
      { env: buildStagingPreviewEnv() }
    );
    assert.equal(state.statusCode, 405);
    assert.equal(state.body?.error, 'METHOD_NOT_ALLOWED');
    assert.equal(isArgon2ModuleLoadedInProcess(), false);
  }
});

test('Staging Argon2id diagnostic: ejecuta prueba en memoria sin red ni secretos en Vercel Preview staging', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error('No debe hacer llamadas de red');
  }) as typeof fetch;

  try {
    const fixedNow = new Date('2026-12-10T13:20:00.000Z');
    const { res, state } = createMockRes();

    await handleStagingArgon2Check(
      {
        method: 'GET',
        url: '/api/staging-argon2-check',
        headers: {
          authorization: `Bearer ${VALID_TEST_TOKEN}`,
        },
      },
      res,
      {
        env: buildStagingPreviewEnv(),
        now: fixedNow,
      }
    );

    assert.equal(state.statusCode, 200);
    assert.equal(state.body?.success, true);
    assert.equal(state.body?.environment, 'staging');
    assert.equal(state.body?.timestamp, fixedNow.toISOString());

    const argon2id = state.body?.argon2id as Record<string, unknown>;
    assert.equal(argon2id.primaryAlgorithm, 'argon2id');
    assert.equal(typeof argon2id.available, 'boolean');
    assert.equal(argon2id.documentedFallback, 'crypto.scrypt');
    assert.ok(argon2id.params && typeof argon2id.params === 'object');
    assert.equal(isArgon2ModuleLoadedInProcess(), true);

    // Cabecera alternativa x-staging-diagnostic-token tambien aceptada
    const alt = createMockRes();
    await handleStagingArgon2Check(
      {
        method: 'GET',
        headers: {
          'x-staging-diagnostic-token': VALID_TEST_TOKEN,
        },
      },
      alt.res,
      {
        env: buildStagingPreviewEnv(),
        now: fixedNow,
      }
    );
    assert.equal(alt.state.statusCode, 200);

    // Confirmar ausencia absoluta de hashes, contraseñas o tokens en la respuesta
    const serialized = JSON.stringify(state.body);
    assert.equal(serialized.includes('$argon2id$'), false);
    assert.equal(serialized.includes('$scrypt$'), false);
    assert.equal(serialized.includes('compat_probe_check'), false);
    assert.equal(serialized.includes(VALID_TEST_TOKEN), false);
    assert.equal(state.headers['cache-control'], 'no-store, max-age=0');
    assert.equal(state.headers['x-robots-tag'], 'noindex, nofollow');
    assert.equal(state.headers['access-control-allow-origin'], undefined);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
