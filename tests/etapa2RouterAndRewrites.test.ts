import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  CSRF_COOKIE_NAME,
  SESSION_COOKIE_NAME,
} from '../api/_db/auth';
import type {
  HttpHandlerRequest,
  HttpHandlerResponse,
} from '../api/_db/httpHandlers';
import { hashPasswordArgon2id } from '../api/_db/password';
import type {
  AccountClassification,
  DbQueryExecutor,
  DbQueryResult,
  EntityStatus,
  InvitationStatus,
  PersonalConsentPurpose,
  PersonalConsentStatus,
  UserRole,
} from '../api/_db/types';
import { resolveV2RouteName, routeV2Request } from '../api/v2';
import legacyUsersHandler from '../api/users';
import { userService } from '../src/services/userService';

const ROOT_DIR = process.cwd();

function collectServerlessFunctionFiles(apiDir: string): string[] {
  const results: string[] = [];

  function walk(currentDir: string) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('_')) continue;
        walk(fullPath);
      } else if (entry.isFile()) {
        if (entry.name.startsWith('_')) continue;
        if (/\.(ts|js|mts|cts|mjs|cjs)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
          results.push(path.relative(ROOT_DIR, fullPath).replace(/\\/g, '/'));
        }
      }
    }
  }

  walk(apiDir);
  return results.sort();
}

interface MockResponseState {
  statusCode: number;
  body: unknown;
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
      state.body = payload;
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

function extractCookies(setCookieHeader: string | string[] | undefined): {
  cookieHeader: string;
  csrfToken: string;
} {
  const arr = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  const pairs: string[] = [];
  let csrfToken = '';
  for (const item of arr) {
    const first = item.split(';')[0];
    pairs.push(first);
    if (first.startsWith(`${CSRF_COOKIE_NAME}=`)) {
      csrfToken = decodeURIComponent(first.slice(CSRF_COOKIE_NAME.length + 1));
    }
  }
  return { cookieHeader: pairs.join('; '), csrfToken };
}

class RouterTestDb {
  public companies = new Map<
    string,
    {
      id: string;
      name: string;
      status: EntityStatus;
      is_test_company: boolean;
      leader_seat_limit: number;
      hr_seat_limit: number;
    }
  >();
  public users = new Map<
    string,
    {
      id: string;
      company_id: string;
      role: UserRole;
      email: string;
      name: string;
      status: EntityStatus;
      account_classification: AccountClassification;
      password_hash: string;
      position: string | null;
      area: string | null;
      is_profile_completed: boolean;
      birth_date: string | null;
      whatsapp: string | null;
    }
  >();
  public invitations = new Map<
    string,
    {
      id: string;
      company_id: string;
      email: string;
      role: UserRole;
      token_hash: string;
      status: InvitationStatus;
      invited_by_user_id: string | null;
      accepted_by_user_id: string | null;
      expires_at: string;
      accepted_at: string | null;
      revoked_at: string | null;
      created_at: string;
    }
  >();
  public sessions = new Map<
    string,
    {
      id: string;
      user_id: string;
      company_id: string;
      token_hash: string;
      expires_at: string;
      absolute_expires_at: string;
      revoked_at: string | null;
      last_seen_at: string;
    }
  >();
  public attempts = new Map<
    string,
    {
      identifier_hash: string;
      failed_count: number;
      first_failed_at: string | null;
      locked_until: string | null;
      updated_at: string;
    }
  >();
  public personalConsents = new Map<
    string,
    {
      user_id: string;
      purpose: PersonalConsentPurpose;
      status: PersonalConsentStatus;
      consent_version: number;
      legal_notice_version: string;
      granted_at: string | null;
      revoked_at: string | null;
      updated_at: string;
    }
  >();
  public quotaAuditLogs: Array<Record<string, unknown>> = [];
  public seq = 1;

  public createExecutor(): DbQueryExecutor {
    const db = this;
    return {
      async query<Row = Record<string, unknown>>(
        sql: string,
        params: readonly unknown[] = []
      ): Promise<DbQueryResult<Row>> {
        const cleanSql = sql.replace(/\s+/g, ' ').trim();

        if (cleanSql === 'BEGIN' || cleanSql === 'COMMIT' || cleanSql === 'ROLLBACK') {
          return { rows: [], rowCount: 0 };
        }

        if (cleanSql.startsWith('SELECT id, name, status, is_test_company, leader_seat_limit, hr_seat_limit FROM companies')) {
          const c = db.companies.get(String(params[0]));
          return { rows: c ? ([{ ...c }] as unknown as Row[]) : [], rowCount: c ? 1 : 0 };
        }
        if (cleanSql.startsWith('UPDATE companies SET leader_seat_limit')) {
          const c = db.companies.get(String(params[0]));
          if (c) {
            c.leader_seat_limit = Number(params[1]);
            c.hr_seat_limit = Number(params[2]);
          }
          return { rows: [], rowCount: c ? 1 : 0 };
        }
        if (cleanSql.startsWith('INSERT INTO company_quota_audit_logs')) {
          db.quotaAuditLogs.push({ company_id: params[0], new_leader_limit: params[3] });
          return { rows: [], rowCount: 1 };
        }

        if (cleanSql.startsWith('SELECT identifier_hash, failed_count, first_failed_at, locked_until FROM auth_login_attempts')) {
          const a = db.attempts.get(String(params[0]));
          return { rows: a ? ([{ ...a }] as unknown as Row[]) : [], rowCount: a ? 1 : 0 };
        }
        if (cleanSql.startsWith('INSERT INTO auth_login_attempts')) {
          db.attempts.set(String(params[0]), {
            identifier_hash: String(params[0]),
            failed_count: Number(params[1]),
            first_failed_at: params[2] ? String(params[2]) : null,
            locked_until: params[3] ? String(params[3]) : null,
            updated_at: String(params[4]),
          });
          return { rows: [], rowCount: 1 };
        }
        if (cleanSql.startsWith('DELETE FROM auth_login_attempts')) {
          db.attempts.delete(String(params[0]));
          return { rows: [], rowCount: 1 };
        }

        if (cleanSql.includes('FROM users u JOIN companies c ON c.id = u.company_id WHERE LOWER(TRIM(u.email)) = $1')) {
          const email = String(params[0]).trim().toLowerCase();
          const u = Array.from(db.users.values()).find((x) => x.email.trim().toLowerCase() === email);
          if (!u) return { rows: [], rowCount: 0 };
          const c = db.companies.get(u.company_id);
          return {
            rows: [{ ...u, company_status: c?.status ?? 'inactive' } as unknown as Row],
            rowCount: 1,
          };
        }
        if (cleanSql.startsWith('SELECT id FROM users WHERE LOWER(TRIM(email)) = $1')) {
          const email = String(params[0]).trim().toLowerCase();
          const u = Array.from(db.users.values()).find((x) => x.email.trim().toLowerCase() === email);
          return { rows: u ? ([{ id: u.id }] as unknown as Row[]) : [], rowCount: u ? 1 : 0 };
        }
        if (cleanSql.startsWith('SELECT id, company_id, role, email, name, status, account_classification FROM users WHERE company_id = $1')) {
          const rows = Array.from(db.users.values())
            .filter((u) => u.company_id === String(params[0]))
            .map((u) => ({ ...u }));
          return { rows: rows as unknown as Row[], rowCount: rows.length };
        }
        if (cleanSql.startsWith('SELECT id, company_id, role, email, name, status, account_classification, position, area, is_profile_completed FROM users WHERE company_id = $1')) {
          const rows = Array.from(db.users.values())
            .filter((u) => u.company_id === String(params[0]))
            .map((u) => ({ ...u }));
          return { rows: rows as unknown as Row[], rowCount: rows.length };
        }
        if (cleanSql.startsWith('SELECT birth_date, whatsapp, company_id FROM users WHERE id = $1')) {
          const u = db.users.get(String(params[0]));
          return {
            rows: u ? ([{ birth_date: u.birth_date, whatsapp: u.whatsapp, company_id: u.company_id }] as unknown as Row[]) : [],
            rowCount: u ? 1 : 0,
          };
        }

        if (cleanSql.startsWith('INSERT INTO auth_sessions')) {
          const id = `sess_${db.seq++}`;
          db.sessions.set(id, {
            id,
            user_id: String(params[0]),
            company_id: String(params[1]),
            token_hash: String(params[2]),
            expires_at: String(params[3]),
            absolute_expires_at: String(params[4]),
            revoked_at: null,
            last_seen_at: String(params[5]),
          });
          return { rows: [{ id } as unknown as Row], rowCount: 1 };
        }
        if (cleanSql.includes('FROM auth_sessions s JOIN users u')) {
          const s = Array.from(db.sessions.values()).find((x) => x.token_hash === String(params[0]));
          if (!s) return { rows: [], rowCount: 0 };
          const u = db.users.get(s.user_id);
          const c = u ? db.companies.get(u.company_id) : undefined;
          if (!u || !c || u.company_id !== s.company_id) return { rows: [], rowCount: 0 };
          return {
            rows: [
              {
                session_id: s.id,
                user_id: s.user_id,
                company_id: s.company_id,
                expires_at: s.expires_at,
                absolute_expires_at: s.absolute_expires_at,
                revoked_at: s.revoked_at,
                last_seen_at: s.last_seen_at,
                role: u.role,
                email: u.email,
                name: u.name,
                account_classification: u.account_classification,
                user_status: u.status,
                company_status: c.status,
              } as unknown as Row,
            ],
            rowCount: 1,
          };
        }

        if (cleanSql.startsWith('SELECT id, company_id, email, role, status, expires_at') && cleanSql.includes("status = 'pending'")) {
          const rows = Array.from(db.invitations.values())
            .filter((i) => i.company_id === String(params[0]) && i.status === 'pending')
            .map((i) => ({ ...i }));
          return { rows: rows as unknown as Row[], rowCount: rows.length };
        }
        if (cleanSql.startsWith("SELECT * FROM invitations WHERE LOWER(TRIM(email)) = $1 AND status = 'pending'")) {
          const email = String(params[0]).trim().toLowerCase();
          const inv = Array.from(db.invitations.values()).find(
            (i) => i.email.trim().toLowerCase() === email && i.status === 'pending'
          );
          return { rows: inv ? ([{ ...inv }] as unknown as Row[]) : [], rowCount: inv ? 1 : 0 };
        }
        if (cleanSql.startsWith('INSERT INTO invitations')) {
          const id = `inv_${db.seq++}`;
          const inv = {
            id,
            company_id: String(params[0]),
            email: String(params[1]),
            role: params[2] as UserRole,
            token_hash: String(params[3]),
            status: 'pending' as const,
            invited_by_user_id: params[4] ? String(params[4]) : null,
            accepted_by_user_id: null,
            expires_at: String(params[5]),
            accepted_at: null,
            revoked_at: null,
            created_at: String(params[6]),
          };
          db.invitations.set(id, inv);
          return { rows: [{ ...inv } as unknown as Row], rowCount: 1 };
        }

        if (cleanSql.includes('FROM user_consents WHERE user_id = $1 AND purpose = $2')) {
          const c = db.personalConsents.get(`${params[0]}:${params[1]}`);
          return { rows: c ? ([{ ...c }] as unknown as Row[]) : [], rowCount: c ? 1 : 0 };
        }

        throw new Error(`Unhandled SQL in router test DB: ${cleanSql}`);
      },
    };
  }
}

test('Bloque 1: el inventario de Serverless Functions en /api no excede 12 (temporalmente 11 con diagnostico Argon2id en staging)', () => {
  const functions = collectServerlessFunctionFiles(path.join(ROOT_DIR, 'api'));
  assert.equal(functions.length, 11);
  assert.ok(functions.length <= 12);
  assert.deepEqual(functions, [
    'api/admin.ts',
    'api/health.ts',
    'api/mentor/respond.ts',
    'api/notifications.ts',
    'api/register.ts',
    'api/send-email.ts',
    'api/send.ts',
    'api/staging-argon2-check.ts',
    'api/user/complete-profile.ts',
    'api/users.ts',
    'api/v2.ts',
  ]);

  const removedPaths = [
    'api/v2/auth.ts',
    'api/v2/companies.ts',
    'api/v2/consents.ts',
    'api/v2/invitations.ts',
    'api/v2/users.ts',
    'api/users/[id].ts',
    'api/users/delete.ts',
    'api/users/update.ts',
  ];
  for (const rel of removedPaths) {
    assert.equal(fs.existsSync(path.join(ROOT_DIR, rel)), false, `${rel} debe haber sido retirado`);
  }
});

test('Bloque 1 y 2: vercel.json, vite-env.d.ts y tsconfig.json mantienen rewrites ordenados y corrigen TS2688', () => {
  const vercelRaw = fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8');
  const vercelCfg = JSON.parse(vercelRaw) as {
    rewrites: Array<{ source: string; destination: string }>;
  };

  assert.deepEqual(vercelCfg.rewrites, [
    { source: '/api/users/delete', destination: '/api/users' },
    { source: '/api/users/update', destination: '/api/users' },
    { source: '/api/users/:id', destination: '/api/users?id=:id' },
    { source: '/api/v2/:route', destination: '/api/v2?__v2Route=:route' },
    { source: '/api/(.*)', destination: '/api/$1' },
    { source: '/(.*)', destination: '/index.html' },
  ]);

  const viteEnv = fs.readFileSync(path.join(ROOT_DIR, 'src', 'vite-env.d.ts'), 'utf8');
  assert.match(viteEnv, /\/\/\/\s*<reference types="vite\/client"\s*\/>/);

  const tsconfig = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'tsconfig.json'), 'utf8')
  ) as { compilerOptions: Record<string, unknown> };
  assert.equal('types' in tsconfig.compilerOptions, false);
});

test('Bloque 1: api/v2.ts resuelve rutas via rewrite (__v2Route) y path directo, y rechaza desconocidas con 404', async () => {
  for (const route of ['auth', 'companies', 'users', 'invitations', 'consents'] as const) {
    assert.equal(
      resolveV2RouteName({
        url: `/api/v2?__v2Route=${route}&companyId=comp_1`,
        query: { __v2Route: route, companyId: 'comp_1' },
      }),
      route
    );
    assert.equal(
      resolveV2RouteName({
        url: `/api/v2/${route}?companyId=comp_1`,
      }),
      route
    );
  }

  assert.equal(
    resolveV2RouteName({
      url: '/api/v2?__v2Route=unknown',
      query: { __v2Route: 'unknown' },
    }),
    null
  );

  const { res, state } = createMockRes();
  await routeV2Request(
    {
      method: 'GET',
      url: '/api/v2?__v2Route=inexistente',
      query: { __v2Route: 'inexistente' },
      headers: {},
    },
    res
  );
  assert.equal(state.statusCode, 404);
  assert.equal((state.body as { error: string }).error, 'V2_ROUTE_NOT_FOUND');
});

test('Bloque 1 y 3: el entrypoint unico api/v2.ts conserva login Argon2id, cookies, CSRF, cupos, RBAC, invitaciones y consentimientos en las 5 rutas', async () => {
  const db = new RouterTestDb();
  const executor = db.createExecutor();
  const now = new Date('2026-12-02T12:00:00.000Z');
  const pwHash = await hashPasswordArgon2id('ClaveRouter2026!');

  db.companies.set('comp_router_a', {
    id: 'comp_router_a',
    name: 'Empresa Router A',
    status: 'active',
    is_test_company: true,
    leader_seat_limit: 2,
    hr_seat_limit: 1,
  });
  db.companies.set('comp_router_b', {
    id: 'comp_router_b',
    name: 'Empresa Router B',
    status: 'active',
    is_test_company: false,
    leader_seat_limit: 2,
    hr_seat_limit: 1,
  });
  db.users.set('user_router_admin', {
    id: 'user_router_admin',
    company_id: 'comp_router_a',
    role: 'admin',
    email: 'admin.router@example.test',
    name: 'Admin Router',
    status: 'active',
    account_classification: 'admin_operational',
    password_hash: pwHash,
    position: 'Admin',
    area: 'Plataforma',
    is_profile_completed: true,
    birth_date: null,
    whatsapp: null,
  });
  db.users.set('user_router_leader', {
    id: 'user_router_leader',
    company_id: 'comp_router_a',
    role: 'leader',
    email: 'leader.router@example.test',
    name: 'Lider Router',
    status: 'active',
    account_classification: 'production',
    password_hash: pwHash,
    position: 'Gerente',
    area: 'Operaciones',
    is_profile_completed: true,
    birth_date: '1990-05-10',
    whatsapp: '+5215500000000',
  });

  // 1) /api/v2/auth via Vercel rewrite (?__v2Route=auth&action=login)
  const loginRes = createMockRes();
  await routeV2Request(
    {
      method: 'POST',
      url: '/api/v2?__v2Route=auth&action=login',
      query: { __v2Route: 'auth', action: 'login' },
      headers: { origin: 'http://localhost:3000', host: 'localhost:3000' },
      body: { email: 'admin.router@example.test', password: 'ClaveRouter2026!' },
    },
    loginRes.res,
    executor,
    now
  );
  assert.equal(loginRes.state.statusCode, 200);
  const { cookieHeader: adminCookies, csrfToken: adminCsrf } = extractCookies(
    loginRes.state.headers['set-cookie']
  );
  assert.ok(adminCookies.includes(`${SESSION_COOKIE_NAME}=`));
  assert.ok(adminCsrf.length >= 16);

  // Check GET ?__v2Route=auth&action=session
  const sessionRes = createMockRes();
  await routeV2Request(
    {
      method: 'GET',
      url: '/api/v2?__v2Route=auth&action=session',
      query: { __v2Route: 'auth', action: 'session' },
      headers: { cookie: adminCookies, host: 'localhost:3000' },
    },
    sessionRes.res,
    executor,
    now
  );
  assert.equal(sessionRes.state.statusCode, 200);
  assert.equal((sessionRes.state.body as { authenticated: boolean }).authenticated, true);

  // 2) /api/v2/companies: rejects mutating PATCH without CSRF, allows with valid CSRF
  const noCsrfCompanies = createMockRes();
  await routeV2Request(
    {
      method: 'PATCH',
      url: '/api/v2?__v2Route=companies&companyId=comp_router_a',
      query: { __v2Route: 'companies', companyId: 'comp_router_a' },
      headers: { cookie: adminCookies, origin: 'http://localhost:3000', host: 'localhost:3000' },
      body: { leaderSeatLimit: 4, hrSeatLimit: 2, reason: 'Ampliacion piloto' },
    },
    noCsrfCompanies.res,
    executor,
    now
  );
  assert.equal(noCsrfCompanies.state.statusCode, 403);

  const okCompanies = createMockRes();
  await routeV2Request(
    {
      method: 'PATCH',
      url: '/api/v2?__v2Route=companies&companyId=comp_router_a',
      query: { __v2Route: 'companies', companyId: 'comp_router_a' },
      headers: {
        cookie: adminCookies,
        'x-csrf-token': adminCsrf,
        origin: 'http://localhost:3000',
        host: 'localhost:3000',
      },
      body: { leaderSeatLimit: 4, hrSeatLimit: 2, reason: 'Ampliacion piloto' },
    },
    okCompanies.res,
    executor,
    now
  );
  assert.equal(okCompanies.state.statusCode, 200);
  assert.equal(
    (okCompanies.state.body as { company: { leaderSeatLimit: number } }).company
      .leaderSeatLimit,
    4
  );

  // 3) /api/v2/users: enforces authentication and lists company users safely (no password_hash leaked)
  const unauthUsers = createMockRes();
  await routeV2Request(
    {
      method: 'GET',
      url: '/api/v2?__v2Route=users&companyId=comp_router_a',
      query: { __v2Route: 'users', companyId: 'comp_router_a' },
      headers: {},
    },
    unauthUsers.res,
    executor,
    now
  );
  assert.equal(unauthUsers.state.statusCode, 401);

  const okUsers = createMockRes();
  await routeV2Request(
    {
      method: 'GET',
      url: '/api/v2?__v2Route=users&companyId=comp_router_a',
      query: { __v2Route: 'users', companyId: 'comp_router_a' },
      headers: { cookie: adminCookies, host: 'localhost:3000' },
    },
    okUsers.res,
    executor,
    now
  );
  assert.equal(okUsers.state.statusCode, 200);
  const listedUsers = (okUsers.state.body as { users: Array<Record<string, unknown>> }).users;
  assert.equal(listedUsers.length, 2);
  for (const u of listedUsers) {
    assert.equal('password_hash' in u, false);
    assert.equal('password' in u, false);
  }

  // 4) /api/v2/invitations: creates invitation reserving seat with CSRF protection
  const inviteRes = createMockRes();
  await routeV2Request(
    {
      method: 'POST',
      url: '/api/v2?__v2Route=invitations',
      query: { __v2Route: 'invitations' },
      headers: {
        cookie: adminCookies,
        'x-csrf-token': adminCsrf,
        origin: 'http://localhost:3000',
        host: 'localhost:3000',
      },
      body: {
        companyId: 'comp_router_a',
        email: 'nuevo.lider@example.test',
        role: 'leader',
      },
    },
    inviteRes.res,
    executor,
    now
  );
  assert.equal(inviteRes.state.statusCode, 201);
  assert.equal(
    (inviteRes.state.body as { invitation: { email: string } }).invitation.email,
    'nuevo.lider@example.test'
  );

  // 5) /api/v2/consents: leader logs in and checks personal consent state without losing privacy control
  const leaderLogin = createMockRes();
  await routeV2Request(
    {
      method: 'POST',
      url: '/api/v2?__v2Route=auth&action=login',
      query: { __v2Route: 'auth', action: 'login' },
      headers: { origin: 'http://localhost:3000', host: 'localhost:3000' },
      body: { email: 'leader.router@example.test', password: 'ClaveRouter2026!' },
    },
    leaderLogin.res,
    executor,
    now
  );
  assert.equal(leaderLogin.state.statusCode, 200);
  const { cookieHeader: leaderCookies } = extractCookies(leaderLogin.state.headers['set-cookie']);

  const consentRes = createMockRes();
  await routeV2Request(
    {
      method: 'GET',
      url: '/api/v2?__v2Route=consents&scope=personal&purpose=whatsapp_contact',
      query: { __v2Route: 'consents', scope: 'personal', purpose: 'whatsapp_contact' },
      headers: { cookie: leaderCookies, host: 'localhost:3000' },
    },
    consentRes.res,
    executor,
    now
  );
  assert.equal(consentRes.state.statusCode, 200);
  assert.equal(
    (consentRes.state.body as { consent: { status: string } }).consent.status,
    'not_requested'
  );
});

test('Bloque 1 y 3: api/users.ts mantiene comportamiento identico con rewrites de /api/users/:id, /update y /delete sin alterar datos locales', async () => {
  const dbFilePath = path.join(ROOT_DIR, 'server_users_db.json');
  const beforeHash = crypto
    .createHash('sha256')
    .update(fs.readFileSync(dbFilePath))
    .digest('hex');

  const reqWithRes = async (req: HttpHandlerRequest) => {
    const mock = createMockRes();
    await legacyUsersHandler(req, mock.res);
    return mock.state;
  };

  // Rewrite /api/users/:id -> /api/users?id=:id (PUT with synthetic nonexistent id reaches lookup -> 404)
  const putByIdQuery = await reqWithRes({
    method: 'PUT',
    url: '/api/users?id=nonexistent_synth_999',
    query: { id: 'nonexistent_synth_999' },
    headers: {},
    body: { name: 'Test Nombre' },
  });
  assert.equal(putByIdQuery.statusCode, 404);
  assert.match(String((putByIdQuery.body as { message: string }).message), /Usuario no encontrado/i);

  // Rewrite /api/users/:id -> /api/users?id=:id (DELETE with synthetic nonexistent id reaches lookup -> 404)
  const deleteByIdQuery = await reqWithRes({
    method: 'DELETE',
    url: '/api/users?id=nonexistent_synth_999',
    query: { id: 'nonexistent_synth_999' },
    headers: {},
    body: {},
  });
  assert.equal(deleteByIdQuery.statusCode, 404);
  assert.match(String((deleteByIdQuery.body as { message: string }).message), /Usuario no encontrado/i);

  // Rewrite /api/users/update -> /api/users (POST action='update' without existing match -> 404)
  const postUpdate = await reqWithRes({
    method: 'POST',
    url: '/api/users/update',
    headers: {},
    body: { action: 'update', userId: 'nonexistent_synth_999', updates: { name: 'X' } },
  });
  assert.equal(postUpdate.statusCode, 404);

  // Rewrite /api/users/delete -> /api/users (POST action='delete' without existing match -> 404)
  const postDelete = await reqWithRes({
    method: 'POST',
    url: '/api/users/delete',
    headers: {},
    body: { action: 'delete', userId: 'nonexistent_synth_999' },
  });
  assert.equal(postDelete.statusCode, 404);

  // Missing ID -> 400
  const missingId = await reqWithRes({
    method: 'PUT',
    url: '/api/users',
    headers: {},
    body: { name: 'Sin ID' },
  });
  assert.equal(missingId.statusCode, 400);

  const afterHash = crypto
    .createHash('sha256')
    .update(fs.readFileSync(dbFilePath))
    .digest('hex');
  assert.equal(afterHash, beforeHash, 'server_users_db.json no debe modificarse durante la prueba');
});

test('userService.deleteUser tercer fallback envia POST /api/users/delete con { action: "delete", userId } y api/users.ts lo reconoce tras rewrite', async () => {
  const dbFilePath = path.join(ROOT_DIR, 'server_users_db.json');
  const dataFilePath = path.join(ROOT_DIR, 'data', 'users.json');
  const beforeDbHash = crypto.createHash('sha256').update(fs.readFileSync(dbFilePath)).digest('hex');
  const beforeDataHash = crypto.createHash('sha256').update(fs.readFileSync(dataFilePath)).digest('hex');

  const capturedCalls: Array<{ url: string; method: string; body: unknown }> = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = (init?.method || 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body ?? null;
    capturedCalls.push({ url, method, body });

    if (capturedCalls.length <= 2) {
      return new Response(JSON.stringify({ success: false }), {
        status: 405,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Tercera llamada: simular rewrite de Vercel (/api/users/delete -> /api/users) ejecutando api/users.ts
    const mock = createMockRes();
    await legacyUsersHandler(
      {
        method,
        url: '/api/users',
        headers: {},
        body,
      },
      mock.res
    );

    return new Response(JSON.stringify(mock.state.body), {
      status: mock.state.statusCode,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    await userService.deleteUser('nonexistent_synth_999');
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(capturedCalls.length, 3);
  assert.equal(capturedCalls[0].method, 'DELETE');
  assert.ok(capturedCalls[0].url.endsWith('/api/users/nonexistent_synth_999'));

  assert.equal(capturedCalls[1].method, 'POST');
  assert.ok(capturedCalls[1].url.endsWith('/api/users'));
  assert.deepEqual(capturedCalls[1].body, { action: 'delete', userId: 'nonexistent_synth_999' });

  assert.equal(capturedCalls[2].method, 'POST');
  assert.ok(capturedCalls[2].url.endsWith('/api/users/delete'));
  assert.deepEqual(capturedCalls[2].body, { action: 'delete', userId: 'nonexistent_synth_999' });

  // Verificación directa en api/users.ts con URL post-rewrite (/api/users) y el payload exacto del 3er fallback
  const rewrittenMock = createMockRes();
  await legacyUsersHandler(
    {
      method: 'POST',
      url: '/api/users',
      headers: {},
      body: capturedCalls[2].body,
    },
    rewrittenMock.res
  );
  assert.equal(rewrittenMock.state.statusCode, 404);
  assert.match(
    String((rewrittenMock.state.body as { message: string }).message),
    /Usuario no encontrado/i
  );

  const afterDbHash = crypto.createHash('sha256').update(fs.readFileSync(dbFilePath)).digest('hex');
  const afterDataHash = crypto.createHash('sha256').update(fs.readFileSync(dataFilePath)).digest('hex');
  assert.equal(afterDbHash, beforeDbHash, 'server_users_db.json no debe modificarse');
  assert.equal(afterDataHash, beforeDataHash, 'data/users.json no debe modificarse');
});
