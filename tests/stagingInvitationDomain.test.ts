import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import express, { type Request, type Response } from 'express';
import {
  buildV2InvitationUrl,
  handleV2Invitations,
  resolveInvitationBaseUrl,
} from '../api/_db/httpHandlers';
import type { InvitationEmailSenderClient } from '../api/_db/invitations';
import { CSRF_COOKIE_NAME, SESSION_COOKIE_NAME, sha256Hex } from '../api/_db/auth';
import type { DbQueryExecutor, DbQueryResult } from '../api/_db/types';
import { v2AdminService } from '../src/services/v2AdminService';

function createInvitationTestDb() {
  let createdInserts = 0;
  const sessionToken = 'sess_staging_invite_admin';
  const csrfToken = 'csrf_staging_invite_admin';
  const nowIso = new Date().toISOString();

  const executor: DbQueryExecutor = {
    async query<T extends Record<string, unknown> = Record<string, unknown>>(
      text: string,
      params: unknown[] = []
    ): Promise<DbQueryResult<T>> {
      const q = text.replace(/\s+/g, ' ').trim();

      if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') {
        return { rows: [], rowCount: 0 };
      }

      if (q.includes('FROM auth_sessions s JOIN users u')) {
        if (String(params[0]) !== sha256Hex(sessionToken)) {
          return { rows: [], rowCount: 0 };
        }
        return {
          rows: [
            {
              session_id: 'sess_1',
              user_id: 'admin_1',
              company_id: 'comp_lidacta',
              expires_at: new Date(Date.now() + 3600_000).toISOString(),
              absolute_expires_at: new Date(Date.now() + 86400_000).toISOString(),
              revoked_at: null,
              last_seen_at: nowIso,
              role: 'admin',
              email: 'admin@lidacta.com',
              name: 'Admin Lidacta',
              account_classification: 'internal_test',
              position: 'Administradora',
              area: 'Dirección',
              direct_reports: 0,
              avatar_url: null,
              is_profile_completed: true,
              company_name: 'Lidacta',
              user_status: 'active',
              company_status: 'active',
            } as unknown as T,
          ],
          rowCount: 1,
        };
      }

      if (q.startsWith('UPDATE auth_sessions')) {
        return { rows: [], rowCount: 1 };
      }

      if (q.includes('FROM companies') && q.includes('FOR UPDATE')) {
        return {
          rows: [
            {
              id: String(params[0]),
              name: 'Empresa1 QA',
              status: 'active',
              is_test_company: true,
              leader_seat_limit: 5,
              hr_seat_limit: 2,
            } as unknown as T,
          ],
          rowCount: 1,
        };
      }

      if (q.includes('FROM users') && q.includes('WHERE company_id = $1')) {
        return { rows: [], rowCount: 0 };
      }

      if (q.includes('FROM invitations') && q.includes('WHERE company_id = $1')) {
        return { rows: [], rowCount: 0 };
      }

      if (q.startsWith('SELECT id FROM users WHERE LOWER(TRIM(email))')) {
        return { rows: [], rowCount: 0 };
      }

      if (q.startsWith('SELECT * FROM invitations WHERE LOWER(TRIM(email))')) {
        return { rows: [], rowCount: 0 };
      }

      if (q.startsWith('INSERT INTO invitations')) {
        createdInserts += 1;
        return {
          rows: [
            {
              id: `inv_test_${createdInserts}`,
              company_id: String(params[0]),
              email: String(params[1]),
              role: String(params[2]),
              status: 'pending',
              expires_at: String(params[5]),
              invited_by_user_id: String(params[4]),
              created_at: String(params[6]),
              accepted_at: null,
              revoked_at: null,
            } as unknown as T,
          ],
          rowCount: 1,
        };
      }

      if (q.startsWith('INSERT INTO audit_logs')) {
        return { rows: [], rowCount: 1 };
      }

      throw new Error(`Unexpected SQL in stagingInvitationDomain test: ${q}`);
    },
  };

  return {
    executor,
    sessionToken,
    csrfToken,
    getInsertCount: () => createdInserts,
  };
}

async function withMockedInvitationServer(
  db: DbQueryExecutor,
  run: (baseUrl: string) => Promise<void>,
  options?: { resendClient?: InvitationEmailSenderClient }
) {
  const app = express();
  app.use(express.json());
  app.all('/api/v2/invitations', async (req: Request, res: Response) => {
    await handleV2Invitations(
      {
        method: req.method,
        url: req.originalUrl,
        query: req.query as Record<string, string | string[] | undefined>,
        headers: req.headers as Record<string, string | string[] | undefined>,
        body: req.body,
      },
      {
        status: (code: number) => {
          res.status(code);
          return {
            json: (payload: unknown) => res.json(payload),
            end: () => res.end(),
          };
        },
        setHeader: (name: string, value: string | string[]) => {
          res.setHeader(name, value);
        },
      },
      db,
      new Date(),
      options?.resendClient ? { resendClient: options.resendClient } : undefined
    );
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    await run(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function withEnv(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<void> | void
) {
  const previous: Record<string, string | undefined> = {};
  for (const key of Object.keys(overrides)) {
    previous[key] = process.env[key];
    if (overrides[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = overrides[key];
    }
  }

  const restore = () => {
    for (const key of Object.keys(overrides)) {
      if (previous[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = previous[key];
      }
    }
  };

  try {
    const res = fn();
    if (res && typeof (res as Promise<void>).then === 'function') {
      return (res as Promise<void>).finally(restore);
    }
    restore();
    return res;
  } catch (err) {
    restore();
    throw err;
  }
}

test('1. Preview + rama staging utiliza STAGING_PUBLIC_URL normalizado sin barras duplicadas y propaga invitationUrl', async () => {
  const db = createInvitationTestDb();
  const originalFetch = globalThis.fetch;
  const prevApiBaseUrl = process.env.API_BASE_URL;
  const prevDoc = (globalThis as any).document;

  await withMockedInvitationServer(db.executor, async (baseUrl) => {
    process.env.API_BASE_URL = baseUrl;
    (globalThis as any).document = {
      cookie: `${CSRF_COOKIE_NAME}=${db.csrfToken}`,
    };
    globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers || {});
      headers.set('Origin', baseUrl);
      headers.set(
        'Cookie',
        `${SESSION_COOKIE_NAME}=${db.sessionToken}; ${CSRF_COOKIE_NAME}=${db.csrfToken}`
      );
      return originalFetch(input, { ...init, headers });
    };

    try {
      await withEnv(
        {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'staging',
          STAGING_PUBLIC_URL: 'https://lidacta-git-staging-hola-6114.vercel.app///',
        },
        async () => {
          const res = await v2AdminService.createInvitation({
            companyId: 'company_empresa1_qa',
            email: 'nuevo.lider@empresa1qa.com',
            role: 'leader',
          });
          assert.equal(res.success, true);
          assert.equal(res.statusCode, 201);
          assert.ok(res.data?.invitationToken);
          assert.equal(
            res.data?.invitationPath,
            `/?inviteToken=${encodeURIComponent(res.data!.invitationToken!)}`
          );
          assert.equal(
            res.data?.invitationUrl,
            `https://lidacta-git-staging-hola-6114.vercel.app/?inviteToken=${encodeURIComponent(
              res.data!.invitationToken!
            )}`
          );
          assert.equal(res.data?.invitationUrl?.includes('.app//?'), false);
          assert.equal(db.getInsertCount(), 1);
        }
      );
    } finally {
      globalThis.fetch = originalFetch;
      if (prevApiBaseUrl !== undefined) process.env.API_BASE_URL = prevApiBaseUrl;
      else delete process.env.API_BASE_URL;
      (globalThis as any).document = prevDoc;
    }
  });
});

test('2. Preview + otra rama no utiliza el dominio de Staging', () => {
  const url = buildV2InvitationUrl('/?inviteToken=tok_other_branch', {
    VERCEL_ENV: 'preview',
    VERCEL_GIT_COMMIT_REF: 'feature/otra-rama',
    STAGING_PUBLIC_URL: 'https://lidacta-git-staging-hola-6114.vercel.app',
  });
  assert.equal(url, undefined);
});

test('3. Producción conserva su dominio propio y nunca fuerza STAGING_PUBLIC_URL', async () => {
  const db = createInvitationTestDb();
  const originalFetch = globalThis.fetch;
  const prevApiBaseUrl = process.env.API_BASE_URL;
  const prevDoc = (globalThis as any).document;

  await withMockedInvitationServer(db.executor, async (baseUrl) => {
    process.env.API_BASE_URL = baseUrl;
    (globalThis as any).document = {
      cookie: `${CSRF_COOKIE_NAME}=${db.csrfToken}`,
    };
    globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers || {});
      headers.set('Origin', baseUrl);
      headers.set(
        'Cookie',
        `${SESSION_COOKIE_NAME}=${db.sessionToken}; ${CSRF_COOKIE_NAME}=${db.csrfToken}`
      );
      return originalFetch(input, { ...init, headers });
    };

    try {
      await withEnv(
        {
          VERCEL_ENV: 'production',
          VERCEL_GIT_COMMIT_REF: 'main',
          STAGING_PUBLIC_URL: 'https://lidacta-git-staging-hola-6114.vercel.app',
        },
        async () => {
          const res = await v2AdminService.createInvitation({
            companyId: 'company_empresa1_qa',
            email: 'prod.lider@empresa.com',
            role: 'leader',
          });
          assert.equal(res.success, true);
          assert.equal(res.data?.invitationUrl, undefined);
          assert.ok(res.data?.invitationPath?.startsWith('/?inviteToken='));
        }
      );
    } finally {
      globalThis.fetch = originalFetch;
      if (prevApiBaseUrl !== undefined) process.env.API_BASE_URL = prevApiBaseUrl;
      else delete process.env.API_BASE_URL;
      (globalThis as any).document = prevDoc;
    }
  });
});

test('4. Desarrollo local conserva su comportamiento actual (sin invitationUrl fijo)', () => {
  const base = resolveInvitationBaseUrl({
    NODE_ENV: 'development',
  });
  assert.equal(base, undefined);

  const url = buildV2InvitationUrl('/?inviteToken=tok_local', {});
  assert.equal(url, undefined);
});

test('5. Staging sin STAGING_PUBLIC_URL devuelve error controlado y no inserta invitación ni genera enlace temporal', async () => {
  const db = createInvitationTestDb();
  const originalFetch = globalThis.fetch;
  const prevApiBaseUrl = process.env.API_BASE_URL;
  const prevDoc = (globalThis as any).document;

  await withMockedInvitationServer(db.executor, async (baseUrl) => {
    process.env.API_BASE_URL = baseUrl;
    (globalThis as any).document = {
      cookie: `${CSRF_COOKIE_NAME}=${db.csrfToken}`,
    };
    globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers || {});
      headers.set('Origin', baseUrl);
      headers.set(
        'Cookie',
        `${SESSION_COOKIE_NAME}=${db.sessionToken}; ${CSRF_COOKIE_NAME}=${db.csrfToken}`
      );
      return originalFetch(input, { ...init, headers });
    };

    try {
      await withEnv(
        {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'staging',
          STAGING_PUBLIC_URL: undefined,
        },
        async () => {
          const res = await v2AdminService.createInvitation({
            companyId: 'company_empresa1_qa',
            email: 'sin.url@empresa1qa.com',
            role: 'leader',
          });
          assert.equal(res.success, false);
          assert.equal(res.statusCode, 500);
          assert.equal(res.error, 'STAGING_PUBLIC_URL_NOT_CONFIGURED');
          assert.equal(res.data, undefined);
          assert.equal(db.getInsertCount(), 0);
        }
      );
    } finally {
      globalThis.fetch = originalFetch;
      if (prevApiBaseUrl !== undefined) process.env.API_BASE_URL = prevApiBaseUrl;
      else delete process.env.API_BASE_URL;
      (globalThis as any).document = prevDoc;
    }
  });
});

test('6. URL de Staging inválida se rechaza de forma controlada sin crear invitación', async () => {
  const db = createInvitationTestDb();
  const originalFetch = globalThis.fetch;
  const prevApiBaseUrl = process.env.API_BASE_URL;
  const prevDoc = (globalThis as any).document;

  assert.throws(
    () =>
      resolveInvitationBaseUrl({
        VERCEL_ENV: 'preview',
        VERCEL_GIT_COMMIT_REF: 'staging',
        STAGING_PUBLIC_URL: 'ftp://invalida.example.com',
      }),
    /STAGING_PUBLIC_URL debe ser una URL base válida/
  );

  await withMockedInvitationServer(db.executor, async (baseUrl) => {
    process.env.API_BASE_URL = baseUrl;
    (globalThis as any).document = {
      cookie: `${CSRF_COOKIE_NAME}=${db.csrfToken}`,
    };
    globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers || {});
      headers.set('Origin', baseUrl);
      headers.set(
        'Cookie',
        `${SESSION_COOKIE_NAME}=${db.sessionToken}; ${CSRF_COOKIE_NAME}=${db.csrfToken}`
      );
      return originalFetch(input, { ...init, headers });
    };

    try {
      await withEnv(
        {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'staging',
          STAGING_PUBLIC_URL: 'no-es-una-url',
        },
        async () => {
          const res = await v2AdminService.createInvitation({
            companyId: 'company_empresa1_qa',
            email: 'url.invalida@empresa1qa.com',
            role: 'hr',
          });
          assert.equal(res.success, false);
          assert.equal(res.statusCode, 500);
          assert.equal(res.error, 'STAGING_PUBLIC_URL_INVALID');
          assert.equal(db.getInsertCount(), 0);
        }
      );
    } finally {
      globalThis.fetch = originalFetch;
      if (prevApiBaseUrl !== undefined) process.env.API_BASE_URL = prevApiBaseUrl;
      else delete process.env.API_BASE_URL;
      (globalThis as any).document = prevDoc;
    }
  });
});

test('7. AddUserModal y contexto propagan invitationUrl y estado emailSent/emailError distinguiendo éxito y fallo', () => {
  const modalsSrc = fs.readFileSync('src/components/UserManagementModals.tsx', 'utf-8');
  const contextSrc = fs.readFileSync('src/context/LidactaContext.tsx', 'utf-8');
  const serviceSrc = fs.readFileSync('src/services/v2AdminService.ts', 'utf-8');

  assert.ok(serviceSrc.includes('invitationUrl?: string;'));
  assert.ok(serviceSrc.includes('emailSent: json.emailSent === true'));
  assert.ok(contextSrc.includes('emailSent,'));
  assert.ok(contextSrc.includes('emailErrorCode,'));
  assert.ok(contextSrc.includes('invitationUrl,'));
  assert.ok(
    modalsSrc.includes('res.invitationUrl || (invitePath ? `${origin}${invitePath}` : \'\')')
  );
  assert.ok(modalsSrc.includes('createdInvite.emailSent ?'));
  assert.ok(modalsSrc.includes('Correo de invitación enviado correctamente'));
  assert.ok(
    modalsSrc.includes(
      'No fue posible enviar el correo automático a {createdInvite.email}; el enlace sigue disponible abajo para copiarlo.'
    )
  );
  assert.ok(modalsSrc.includes('value={createdInvite.inviteUrl}'));
  assert.ok(modalsSrc.includes('navigator.clipboard.writeText(createdInvite.inviteUrl)'));
});

test('8. Invitación creada y correo enviado correctamente en Staging con Resend (vigencia 30 días, enlace estable, sin filtrar secretos)', async () => {
  const db = createInvitationTestDb();
  const originalFetch = globalThis.fetch;
  const prevApiBaseUrl = process.env.API_BASE_URL;
  const prevDoc = (globalThis as any).document;
  const sentPayloads: Array<{
    from: string;
    to: string[];
    replyTo?: string;
    subject: string;
    html: string;
    text: string;
  }> = [];

  const mockResend: InvitationEmailSenderClient = {
    emails: {
      async send(payload) {
        sentPayloads.push(payload);
        return { data: { id: 're_invite_staging_123' }, error: null };
      },
    },
  };

  await withMockedInvitationServer(
    db.executor,
    async (baseUrl) => {
      process.env.API_BASE_URL = baseUrl;
      (globalThis as any).document = {
        cookie: `${CSRF_COOKIE_NAME}=${db.csrfToken}`,
      };
      globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers || {});
        headers.set('Origin', baseUrl);
        headers.set(
          'Cookie',
          `${SESSION_COOKIE_NAME}=${db.sessionToken}; ${CSRF_COOKIE_NAME}=${db.csrfToken}`
        );
        return originalFetch(input, { ...init, headers });
      };

      try {
        await withEnv(
          {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: 'staging',
            STAGING_PUBLIC_URL: 'https://lidacta-git-staging-hola-6114.vercel.app',
            RESEND_API_KEY: 're_test_secret_key_never_leak',
            RESEND_FROM_EMAIL: undefined,
            RESEND_REPLY_TO: undefined,
          },
          async () => {
            const res = await v2AdminService.createInvitation({
              companyId: 'company_empresa1_qa',
              email: 'QA.Invitada@Empresa1QA.com',
              role: 'hr',
            });

            assert.equal(res.success, true);
            assert.equal(res.statusCode, 201);
            assert.equal(res.data?.emailSent, true);
            assert.equal(res.data?.emailId, 're_invite_staging_123');
            assert.equal(res.data?.emailError, undefined);
            assert.ok(
              res.data?.invitationUrl?.startsWith(
                'https://lidacta-git-staging-hola-6114.vercel.app/?inviteToken='
              )
            );
            assert.equal(db.getInsertCount(), 1);
            assert.equal(sentPayloads.length, 1);

            const mail = sentPayloads[0];
            assert.deepEqual(mail.to, ['qa.invitada@empresa1qa.com']);
            assert.equal(mail.from, 'Lidacta <notificaciones@taniapadierna.com>');
            assert.equal(mail.replyTo, 'hola@lidacta.com');
            assert.ok(mail.subject.includes('Lidacta'));
            assert.ok(mail.html.includes(res.data!.invitationUrl!));
            assert.ok(mail.text.includes(res.data!.invitationUrl!));
            assert.ok(mail.html.includes('30 días'));
            assert.ok(mail.text.includes('30 días'));
          }
        );
      } finally {
        globalThis.fetch = originalFetch;
        if (prevApiBaseUrl !== undefined) process.env.API_BASE_URL = prevApiBaseUrl;
        else delete process.env.API_BASE_URL;
        (globalThis as any).document = prevDoc;
      }
    },
    { resendClient: mockResend }
  );
});

test('9. Invitación creada sin RESEND_API_KEY devuelve emailSent=false, conserva la invitación y mantiene enlace copiable', async () => {
  const db = createInvitationTestDb();
  const originalFetch = globalThis.fetch;
  const prevApiBaseUrl = process.env.API_BASE_URL;
  const prevDoc = (globalThis as any).document;

  await withMockedInvitationServer(db.executor, async (baseUrl) => {
    process.env.API_BASE_URL = baseUrl;
    (globalThis as any).document = {
      cookie: `${CSRF_COOKIE_NAME}=${db.csrfToken}`,
    };
    globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers || {});
      headers.set('Origin', baseUrl);
      headers.set(
        'Cookie',
        `${SESSION_COOKIE_NAME}=${db.sessionToken}; ${CSRF_COOKIE_NAME}=${db.csrfToken}`
      );
      return originalFetch(input, { ...init, headers });
    };

    try {
      await withEnv(
        {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'staging',
          STAGING_PUBLIC_URL: 'https://lidacta-git-staging-hola-6114.vercel.app',
          RESEND_API_KEY: undefined,
        },
        async () => {
          const res = await v2AdminService.createInvitation({
            companyId: 'company_empresa1_qa',
            email: 'sin.key@empresa1qa.com',
            role: 'leader',
          });

          assert.equal(res.success, true);
          assert.equal(res.statusCode, 201);
          assert.equal(res.data?.emailSent, false);
          assert.equal(res.data?.emailId, undefined);
          assert.equal(res.data?.emailErrorCode, 'RESEND_API_KEY_NOT_CONFIGURED');
          assert.ok(res.data?.emailError);
          assert.ok(
            res.data?.invitationUrl?.startsWith(
              'https://lidacta-git-staging-hola-6114.vercel.app/?inviteToken='
            )
          );
          assert.ok(res.data?.invitationToken);
          assert.equal(db.getInsertCount(), 1);
        }
      );
    } finally {
      globalThis.fetch = originalFetch;
      if (prevApiBaseUrl !== undefined) process.env.API_BASE_URL = prevApiBaseUrl;
      else delete process.env.API_BASE_URL;
      (globalThis as any).document = prevDoc;
    }
  });
});

test('10. Invitación creada cuando Resend devuelve error devuelve emailSent=false sin revertir invitación ni filtrar secretos', async () => {
  const db = createInvitationTestDb();
  const originalFetch = globalThis.fetch;
  const prevApiBaseUrl = process.env.API_BASE_URL;
  const prevDoc = (globalThis as any).document;
  const secretKey = 're_secret_should_not_appear';
  const loggedLines: string[] = [];
  const origConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    loggedLines.push(args.map((a) => String(a)).join(' '));
  };

  const failingResend: InvitationEmailSenderClient = {
    emails: {
      async send() {
        return {
          data: null,
          error: { message: `Invalid key ${secretKey}` },
        };
      },
    },
  };

  await withMockedInvitationServer(
    db.executor,
    async (baseUrl) => {
      process.env.API_BASE_URL = baseUrl;
      (globalThis as any).document = {
        cookie: `${CSRF_COOKIE_NAME}=${db.csrfToken}`,
      };
      globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers || {});
        headers.set('Origin', baseUrl);
        headers.set(
          'Cookie',
          `${SESSION_COOKIE_NAME}=${db.sessionToken}; ${CSRF_COOKIE_NAME}=${db.csrfToken}`
        );
        return originalFetch(input, { ...init, headers });
      };

      try {
        await withEnv(
          {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: 'staging',
            STAGING_PUBLIC_URL: 'https://lidacta-git-staging-hola-6114.vercel.app',
            RESEND_API_KEY: secretKey,
          },
          async () => {
            const res = await v2AdminService.createInvitation({
              companyId: 'company_empresa1_qa',
              email: 'resend.error@empresa1qa.com',
              role: 'leader',
            });

            assert.equal(res.success, true);
            assert.equal(res.statusCode, 201);
            assert.equal(res.data?.emailSent, false);
            assert.equal(res.data?.emailId, undefined);
            assert.equal(res.data?.emailErrorCode, 'RESEND_SEND_FAILED');
            assert.ok(res.data?.emailError);
            assert.equal(res.data?.emailError?.includes(secretKey), false);
            assert.equal(
              res.data?.emailError?.includes(res.data!.invitationToken!),
              false
            );
            assert.ok(
              res.data?.invitationUrl?.startsWith(
                'https://lidacta-git-staging-hola-6114.vercel.app/?inviteToken='
              )
            );
            assert.equal(db.getInsertCount(), 1);
            for (const line of loggedLines) {
              assert.equal(line.includes(secretKey), false);
              assert.equal(line.includes(res.data!.invitationToken!), false);
            }
          }
        );
      } finally {
        console.error = origConsoleError;
        globalThis.fetch = originalFetch;
        if (prevApiBaseUrl !== undefined) process.env.API_BASE_URL = prevApiBaseUrl;
        else delete process.env.API_BASE_URL;
        (globalThis as any).document = prevDoc;
      }
    },
    { resendClient: failingResend }
  );
});

