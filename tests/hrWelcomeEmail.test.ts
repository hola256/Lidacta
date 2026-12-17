import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CSRF_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  sha256Hex,
} from '../api/_db/auth.js';
import {
  ADMIN_WELCOME_EVENT_TYPE,
  buildWelcomeEmailContent,
  dispatchHrWelcomeEmail,
  enqueueWelcomeEmailTx,
  HR_WELCOME_EVENT_TYPE,
  HR_WELCOME_MAX_ATTEMPTS,
  HR_WELCOME_SENDING_IDEMPOTENCY_WINDOW_MS,
  HR_WELCOME_SENDING_LEASE_MS,
  LEADER_WELCOME_EVENT_TYPE,
  retryHrWelcomeEmailForUser,
  WELCOME_EVENT_TYPES_BY_ROLE,
  type HrWelcomeEmailSenderClient,
  type HrWelcomeEmailStatus,
  type WelcomeEmailEventType,
} from '../api/_db/hrWelcomeEmail.js';
import {
  handleV2Invitations,
  handleV2Users,
  type HttpHandlerRequest,
  type HttpHandlerResponse,
} from '../api/_db/httpHandlers.js';
import type {
  AccountClassification,
  DbQueryExecutor,
  DbQueryResult,
  EntityStatus,
  InvitationStatus,
  UserRole,
} from '../api/_db/types.js';

interface MemCompany {
  id: string;
  name: string;
  status: EntityStatus;
  is_test_company: boolean;
  leader_seat_limit: number;
  hr_seat_limit: number;
}

interface MemUser {
  id: string;
  company_id: string;
  role: UserRole;
  email: string;
  name: string;
  status: EntityStatus;
  account_classification: AccountClassification;
  password_hash?: string | null;
  position: string | null;
  area: string | null;
  direct_reports: number | null;
  avatar_url: string | null;
  is_profile_completed: boolean;
  birth_date: string | null;
  whatsapp: string | null;
  created_at?: string;
  updated_at: string;
}

interface MemInvitation {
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

interface MemSession {
  id: string;
  user_id: string;
  company_id: string;
  token_hash: string;
  expires_at: string;
  absolute_expires_at: string;
  revoked_at: string | null;
  last_seen_at: string;
}

interface MemOutboxEvent {
  id: string;
  user_id: string;
  company_id: string;
  event_type: WelcomeEmailEventType;
  status: HrWelcomeEmailStatus;
  attempts: number;
  provider_email_id: string | null;
  sent_at: string | null;
  last_error_code: string | null;
  last_error_message: string | null;
  created_at: string;
  updated_at: string;
}

class InMemoryHrWelcomeDb {
  public companies = new Map<string, MemCompany>();
  public users = new Map<string, MemUser>();
  public invitations = new Map<string, MemInvitation>();
  public sessions = new Map<string, MemSession>();
  public outboxEvents = new Map<string, MemOutboxEvent>();

  private txTail: Promise<void> = Promise.resolve();
  private releaseCurrentTx: (() => void) | null = null;
  private idSeq = 0;

  private nextUuid(): string {
    this.idSeq += 1;
    return `11111111-1111-4000-8000-${String(this.idSeq).padStart(12, '0')}`;
  }

  public createExecutor(): DbQueryExecutor {
    const db = this;
    return {
      async query<Row = Record<string, unknown>>(
        sql: string,
        params: readonly unknown[] = []
      ): Promise<DbQueryResult<Row>> {
        const cleanSql = sql.replace(/\s+/g, ' ').trim();

        if (cleanSql === 'BEGIN') {
          let release!: () => void;
          const prev = db.txTail;
          db.txTail = new Promise<void>((resolve) => {
            release = resolve;
          });
          await prev;
          db.releaseCurrentTx = release;
          return { rows: [], rowCount: 0 };
        }

        if (cleanSql === 'COMMIT' || cleanSql === 'ROLLBACK') {
          const release = db.releaseCurrentTx;
          db.releaseCurrentTx = null;
          release?.();
          return { rows: [], rowCount: 0 };
        }

        if (cleanSql.includes('FROM auth_sessions s JOIN users u')) {
          const tokenHash = String(params[0]);
          const s = Array.from(db.sessions.values()).find(
            (x) => x.token_hash === tokenHash
          );
          if (!s) return { rows: [], rowCount: 0 };
          const u = db.users.get(s.user_id);
          const c = u ? db.companies.get(u.company_id) : undefined;
          if (!u || !c || u.company_id !== s.company_id) {
            return { rows: [], rowCount: 0 };
          }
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

        if (
          cleanSql.startsWith(
            'UPDATE auth_sessions SET expires_at = $2, last_seen_at = $3 WHERE id = $1'
          )
        ) {
          const s = db.sessions.get(String(params[0]));
          if (s) {
            s.expires_at = String(params[1]);
            s.last_seen_at = String(params[2]);
          }
          return { rows: [], rowCount: s ? 1 : 0 };
        }

        if (
          cleanSql.includes(
            'FROM users u JOIN companies c ON c.id = u.company_id WHERE u.id = $1 FOR UPDATE'
          )
        ) {
          const u = db.users.get(String(params[0]));
          if (!u) return { rows: [], rowCount: 0 };
          const c = db.companies.get(u.company_id);
          return {
            rows: [
              {
                ...u,
                company_name: c?.name ?? null,
              } as unknown as Row,
            ],
            rowCount: 1,
          };
        }

        if (cleanSql === 'SELECT * FROM invitations WHERE token_hash = $1 FOR UPDATE') {
          const tokenHash = String(params[0]);
          const inv = Array.from(db.invitations.values()).find(
            (i) => i.token_hash === tokenHash
          );
          return {
            rows: inv ? ([{ ...inv }] as unknown as Row[]) : [],
            rowCount: inv ? 1 : 0,
          };
        }

        if (
          cleanSql.includes(
            'SELECT id, name, status, is_test_company, leader_seat_limit, hr_seat_limit FROM companies WHERE id = $1 FOR UPDATE'
          )
        ) {
          const c = db.companies.get(String(params[0]));
          return {
            rows: c ? ([{ ...c }] as unknown as Row[]) : [],
            rowCount: c ? 1 : 0,
          };
        }

        if (
          cleanSql.includes(
            'SELECT id, company_id, role, email, name, status, account_classification FROM users WHERE company_id = $1'
          )
        ) {
          const companyId = String(params[0]);
          const rows = Array.from(db.users.values()).filter(
            (u) => u.company_id === companyId
          );
          return { rows: rows as unknown as Row[], rowCount: rows.length };
        }

        if (
          cleanSql.includes("FROM invitations WHERE company_id = $1 AND status = 'pending'")
        ) {
          const companyId = String(params[0]);
          const rows = Array.from(db.invitations.values()).filter(
            (inv) => inv.company_id === companyId && inv.status === 'pending'
          );
          return { rows: rows as unknown as Row[], rowCount: rows.length };
        }

        if (cleanSql === 'SELECT id FROM users WHERE LOWER(TRIM(email)) = $1') {
          const email = String(params[0]).trim().toLowerCase();
          const u = Array.from(db.users.values()).find(
            (x) => x.email.trim().toLowerCase() === email
          );
          return {
            rows: u ? ([{ id: u.id }] as unknown as Row[]) : [],
            rowCount: u ? 1 : 0,
          };
        }

        if (cleanSql.startsWith('INSERT INTO users (')) {
          const id = String(params[0]);
          const companyId = String(params[1]);
          const role = params[2] as UserRole;
          const email = String(params[3]);
          const name = String(params[4]);
          const passwordHash = String(params[5]);
          const nowIso = String(params[6]);
          const created: MemUser = {
            id,
            company_id: companyId,
            role,
            email,
            name,
            status: 'active',
            account_classification: 'production',
            password_hash: passwordHash,
            position: null,
            area: null,
            direct_reports: null,
            avatar_url: null,
            is_profile_completed: false,
            birth_date: null,
            whatsapp: null,
            created_at: nowIso,
            updated_at: nowIso,
          };
          db.users.set(id, created);
          return { rows: [], rowCount: 1 };
        }

        if (
          cleanSql.startsWith(
            "UPDATE invitations SET status = 'accepted', accepted_by_user_id = $2, accepted_at = $3 WHERE id = $1 AND status = 'pending' RETURNING *"
          )
        ) {
          const inv = db.invitations.get(String(params[0]));
          if (!inv || inv.status !== 'pending') {
            return { rows: [], rowCount: 0 };
          }
          inv.status = 'accepted';
          inv.accepted_by_user_id = String(params[1]);
          inv.accepted_at = String(params[2]);
          return { rows: [{ ...inv }] as unknown as Row[], rowCount: 1 };
        }

        if (cleanSql.startsWith('UPDATE users SET name = $2')) {
          const u = db.users.get(String(params[0]));
          if (!u) return { rows: [], rowCount: 0 };
          u.name = String(params[1]);
          u.position = params[2] !== null ? String(params[2]) : null;
          u.area = params[3] !== null ? String(params[3]) : null;
          u.direct_reports = params[4] !== null ? Number(params[4]) : null;
          u.avatar_url = params[5] !== null ? String(params[5]) : null;
          u.is_profile_completed = Boolean(params[6]);
          u.status = params[7] as EntityStatus;
          u.birth_date = params[8] !== null ? String(params[8]) : null;
          u.whatsapp = params[9] !== null ? String(params[9]) : null;
          u.updated_at = String(params[10]);
          return { rows: [], rowCount: 1 };
        }

        if (cleanSql.startsWith('INSERT INTO hr_welcome_email_events')) {
          const userId = String(params[0]);
          const companyId = String(params[1]);
          const eventType = params[2] as WelcomeEmailEventType;
          const nowIso = String(params[3]);

          const duplicate = Array.from(db.outboxEvents.values()).find(
            (ev) => ev.user_id === userId && ev.event_type === eventType
          );
          if (duplicate) {
            return { rows: [], rowCount: 0 };
          }

          const created: MemOutboxEvent = {
            id: db.nextUuid(),
            user_id: userId,
            company_id: companyId,
            event_type: eventType,
            status: 'pending',
            attempts: 0,
            provider_email_id: null,
            sent_at: null,
            last_error_code: null,
            last_error_message: null,
            created_at: nowIso,
            updated_at: nowIso,
          };
          db.outboxEvents.set(created.id, created);
          return { rows: [{ ...created } as unknown as Row], rowCount: 1 };
        }

        if (
          cleanSql.startsWith(
            "UPDATE hr_welcome_email_events SET status = 'sending', attempts = attempts + 1"
          )
        ) {
          const eventId = String(params[0]);
          const nowIso = String(params[1]);
          const maxAttempts = Number(params[2]);
          const staleSendingCutoffIso = String(params[3]);
          const sendingRecoveryFloorIso = String(params[4]);
          const ev = db.outboxEvents.get(eventId);
          if (!ev || ev.attempts >= maxAttempts) {
            return { rows: [], rowCount: 0 };
          }
          const isClaimable =
            ev.status === 'pending' ||
            ev.status === 'failed' ||
            (ev.status === 'sending' &&
              ev.updated_at <= staleSendingCutoffIso &&
              ev.updated_at >= sendingRecoveryFloorIso);
          if (!isClaimable) {
            return { rows: [], rowCount: 0 };
          }
          ev.status = 'sending';
          ev.attempts += 1;
          ev.updated_at = nowIso;
          return { rows: [{ ...ev } as unknown as Row], rowCount: 1 };
        }

        if (
          cleanSql.includes(
            'SELECT u.id, u.email, u.name, u.role, u.status, c.name AS company_name FROM users u JOIN companies c ON c.id = u.company_id WHERE u.id = $1'
          )
        ) {
          const u = db.users.get(String(params[0]));
          if (!u) return { rows: [], rowCount: 0 };
          const c = db.companies.get(u.company_id);
          return {
            rows: [
              {
                id: u.id,
                email: u.email,
                name: u.name,
                role: u.role,
                status: u.status,
                company_name: c?.name ?? null,
              } as unknown as Row,
            ],
            rowCount: 1,
          };
        }

        if (
          cleanSql.startsWith(
            "UPDATE hr_welcome_email_events SET status = 'sent'"
          )
        ) {
          const eventId = String(params[0]);
          const providerEmailId = String(params[1]);
          const nowIso = String(params[2]);
          const expectedAttempts = Number(params[3]);
          const ev = db.outboxEvents.get(eventId);
          if (!ev || ev.status !== 'sending' || ev.attempts !== expectedAttempts) {
            return { rows: [], rowCount: 0 };
          }
          ev.status = 'sent';
          ev.provider_email_id = providerEmailId;
          ev.sent_at = nowIso;
          ev.last_error_code = null;
          ev.last_error_message = null;
          ev.updated_at = nowIso;
          return { rows: [{ ...ev } as unknown as Row], rowCount: 1 };
        }

        if (
          cleanSql.startsWith(
            "UPDATE hr_welcome_email_events SET status = 'failed'"
          )
        ) {
          const eventId = String(params[0]);
          const errorCode = String(params[1]);
          const errorMessage = String(params[2]);
          const nowIso = String(params[3]);
          const expectedAttempts = Number(params[4]);
          const ev = db.outboxEvents.get(eventId);
          if (!ev || ev.status !== 'sending' || ev.attempts !== expectedAttempts) {
            return { rows: [], rowCount: 0 };
          }
          ev.status = 'failed';
          ev.last_error_code = errorCode;
          ev.last_error_message = errorMessage;
          ev.updated_at = nowIso;
          return { rows: [{ ...ev } as unknown as Row], rowCount: 1 };
        }

        if (cleanSql.includes('FROM hr_welcome_email_events WHERE id = $1')) {
          const ev = db.outboxEvents.get(String(params[0]));
          return {
            rows: ev ? ([{ ...ev }] as unknown as Row[]) : [],
            rowCount: ev ? 1 : 0,
          };
        }

        if (
          cleanSql.includes(
            'FROM hr_welcome_email_events WHERE user_id = $1 AND event_type IN ($2, $3, $4)'
          )
        ) {
          const userId = String(params[0]);
          const allowedTypes = new Set([
            String(params[1]),
            String(params[2]),
            String(params[3]),
          ]);
          const matches = Array.from(db.outboxEvents.values())
            .filter(
              (row) => row.user_id === userId && allowedTypes.has(row.event_type)
            )
            .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
          const ev = matches[0];
          return {
            rows: ev ? ([{ ...ev }] as unknown as Row[]) : [],
            rowCount: ev ? 1 : 0,
          };
        }

        if (
          cleanSql.includes(
            'FROM hr_welcome_email_events WHERE user_id = $1 AND event_type = $2'
          )
        ) {
          const userId = String(params[0]);
          const eventType = String(params[1]);
          const ev = Array.from(db.outboxEvents.values()).find(
            (row) => row.user_id === userId && row.event_type === eventType
          );
          return {
            rows: ev ? ([{ ...ev }] as unknown as Row[]) : [],
            rowCount: ev ? 1 : 0,
          };
        }

        throw new Error(`Unsupported SQL in test simulator: ${cleanSql}`);
      },
    };
  }
}

interface CapturedEmailCall {
  payload: {
    from: string;
    to: string[];
    replyTo?: string;
    subject: string;
    html: string;
    text: string;
  };
  options?: {
    idempotencyKey?: string;
  };
}

function createMockResend(
  handler?: (
    call: CapturedEmailCall,
    callIndex: number
  ) => Promise<{
    data?: { id?: string } | null;
    error?: { name?: string; message?: string; statusCode?: number | null } | null;
  }>
): {
  client: HrWelcomeEmailSenderClient;
  calls: CapturedEmailCall[];
} {
  const calls: CapturedEmailCall[] = [];
  const client: HrWelcomeEmailSenderClient = {
    emails: {
      async send(payload, options) {
        const call: CapturedEmailCall = { payload, options };
        calls.push(call);
        if (handler) {
          return handler(call, calls.length);
        }
        return { data: { id: `re_msg_${calls.length}` }, error: null };
      },
    },
  };
  return { client, calls };
}

function createResponseRecorder() {
  let statusCode = 0;
  let jsonBody: unknown = null;
  const headers = new Map<string, string | string[]>();
  const res: HttpHandlerResponse = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      jsonBody = payload;
      return res;
    },
    setHeader(name: string, value: string | string[]) {
      headers.set(name.toLowerCase(), value);
    },
    end() {
      return res;
    },
  };
  return {
    res,
    getStatus: () => statusCode,
    getJson: () => jsonBody as Record<string, unknown>,
    getHeaders: () => headers,
  };
}

function seedFixture(options: {
  role: UserRole;
  email: string;
  isProfileCompleted?: boolean;
  name?: string;
}) {
  const db = new InMemoryHrWelcomeDb();
  const now = new Date('2026-12-16T18:00:00.000Z');
  const companyId = 'comp_qa_1';
  const userId = 'usr_target_1';
  const sessionToken = 'tok_session_secret_abc';
  const csrfToken = 'csrf_secret_xyz';

  db.companies.set(companyId, {
    id: companyId,
    name: 'Empresa1 QA',
    status: 'active',
    is_test_company: false,
    leader_seat_limit: 10,
    hr_seat_limit: 5,
  });

  db.users.set(userId, {
    id: userId,
    company_id: companyId,
    role: options.role,
    email: options.email,
    name: options.name ?? 'Laura Talento',
    status: 'active',
    account_classification: 'production',
    position: null,
    area: null,
    direct_reports: null,
    avatar_url: null,
    is_profile_completed: options.isProfileCompleted ?? false,
    birth_date: null,
    whatsapp: null,
    updated_at: now.toISOString(),
  });

  db.sessions.set('sess_1', {
    id: 'sess_1',
    user_id: userId,
    company_id: companyId,
    token_hash: sha256Hex(sessionToken),
    expires_at: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
    absolute_expires_at: new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString(),
    revoked_at: null,
    last_seen_at: now.toISOString(),
  });

  const makeCompleteProfileRequest = (
    bodyOverrides: Record<string, unknown> = {}
  ): HttpHandlerRequest => ({
    method: 'PATCH',
    url: '/api/v2/users?action=complete-profile',
    headers: {
      origin: 'https://lidacta-git-staging-hola-6114.vercel.app',
      host: 'lidacta-git-staging-hola-6114.vercel.app',
      cookie: `${SESSION_COOKIE_NAME}=${sessionToken}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
      'x-csrf-token': csrfToken,
    },
    body: {
      name: options.name ?? 'Laura Talento',
      position: 'Gerente de Talento Humano',
      area: 'Recursos Humanos',
      directReports: 4,
      birthDate: '1990-05-14',
      whatsapp: '+525511223344',
      ...bodyOverrides,
    },
  });

  const stagingEnv: NodeJS.ProcessEnv = {
    VERCEL_ENV: 'preview',
    VERCEL_GIT_COMMIT_REF: 'staging',
    STAGING_PUBLIC_URL: 'https://lidacta-git-staging-hola-6114.vercel.app',
    RESEND_API_KEY: 're_test_mock_key_123456',
    RESEND_FROM_EMAIL: 'Lidacta <notificaciones@taniapadierna.com>',
    RESEND_REPLY_TO: 'hola@lidacta.com',
  };

  return {
    db,
    executor: db.createExecutor(),
    now,
    userId,
    companyId,
    makeCompleteProfileRequest,
    stagingEnv,
  };
}

function seedInvitationFixture(options: {
  role: UserRole;
  email: string;
  name?: string;
}) {
  const fixture = seedFixture({
    role: 'admin',
    email: 'existing.admin@empresa1.com',
    isProfileCompleted: true,
    name: 'Admin Existente',
  });
  const rawToken = `inv_tok_${options.role}_secret_123456`;
  const invitationId = `inv_${options.role}_1`;

  fixture.db.invitations.set(invitationId, {
    id: invitationId,
    company_id: fixture.companyId,
    email: options.email,
    role: options.role,
    token_hash: sha256Hex(rawToken),
    status: 'pending',
    invited_by_user_id: fixture.userId,
    accepted_by_user_id: null,
    expires_at: new Date(fixture.now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    accepted_at: null,
    revoked_at: null,
    created_at: fixture.now.toISOString(),
  });

  const makeAcceptRequest = (
    bodyOverrides: Record<string, unknown> = {}
  ): HttpHandlerRequest => ({
    method: 'POST',
    url: '/api/v2/invitations?action=accept',
    headers: {
      origin: 'https://lidacta-git-staging-hola-6114.vercel.app',
      host: 'lidacta-git-staging-hola-6114.vercel.app',
    },
    body: {
      token: rawToken,
      name: options.name ?? 'Usuario Invitado',
      password: 'StrongPassword#2026!',
      ...bodyOverrides,
    },
  });

  return {
    ...fixture,
    invitationId,
    rawToken,
    makeAcceptRequest,
  };
}

function addSessionForUser(
  fixture: ReturnType<typeof seedFixture>,
  userId: string,
  sessionKey: string
) {
  const sessionToken = `tok_${sessionKey}`;
  const csrfToken = `csrf_${sessionKey}`;
  fixture.db.sessions.set(sessionKey, {
    id: sessionKey,
    user_id: userId,
    company_id: fixture.companyId,
    token_hash: sha256Hex(sessionToken),
    expires_at: new Date(fixture.now.getTime() + 60 * 60 * 1000).toISOString(),
    absolute_expires_at: new Date(fixture.now.getTime() + 24 * 60 * 60 * 1000).toISOString(),
    revoked_at: null,
    last_seen_at: fixture.now.toISOString(),
  });
  return { sessionToken, csrfToken };
}

function addAdminActorToFixture(
  fixture: ReturnType<typeof seedFixture>,
  actorRole: UserRole = 'admin'
) {
  const actorId = `usr_actor_${actorRole}`;
  const sessionToken = `tok_${actorRole}_session`;
  const csrfToken = `csrf_${actorRole}_token`;
  fixture.db.users.set(actorId, {
    id: actorId,
    company_id: fixture.companyId,
    role: actorRole,
    email: `${actorRole}@empresa1.com`,
    name: `Usuario ${actorRole}`,
    status: 'active',
    account_classification: 'production',
    position: null,
    area: null,
    direct_reports: null,
    avatar_url: null,
    is_profile_completed: true,
    birth_date: null,
    whatsapp: null,
    updated_at: fixture.now.toISOString(),
  });
  fixture.db.sessions.set(`sess_${actorRole}`, {
    id: `sess_${actorRole}`,
    user_id: actorId,
    company_id: fixture.companyId,
    token_hash: sha256Hex(sessionToken),
    expires_at: new Date(fixture.now.getTime() + 60 * 60 * 1000).toISOString(),
    absolute_expires_at: new Date(fixture.now.getTime() + 24 * 60 * 60 * 1000).toISOString(),
    revoked_at: null,
    last_seen_at: fixture.now.toISOString(),
  });

  const makeRetryRequest = (
    overrides: {
      userId?: string;
      body?: Record<string, unknown>;
      omitCsrf?: boolean;
      omitSession?: boolean;
    } = {}
  ): HttpHandlerRequest => ({
    method: 'POST',
    url: '/api/v2/users?action=retry-hr-welcome',
    headers: {
      origin: 'https://lidacta-git-staging-hola-6114.vercel.app',
      host: 'lidacta-git-staging-hola-6114.vercel.app',
      ...(overrides.omitSession
        ? {
            cookie: `${CSRF_COOKIE_NAME}=${csrfToken}`,
          }
        : {
            cookie: `${SESSION_COOKIE_NAME}=${sessionToken}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
          }),
      ...(overrides.omitCsrf ? {} : { 'x-csrf-token': csrfToken }),
    },
    body: {
      userId: overrides.userId ?? fixture.userId,
      ...(overrides.body ?? {}),
    },
  });

  return { actorId, makeRetryRequest };
}

function assertProductionVisualDesign(html: string) {
  assert.ok(html.includes('background-color: #F8F6F4'), 'Outer background must be #F8F6F4');
  assert.ok(html.includes('max-width: 600px'), 'Card must be max-width 600px');
  assert.ok(html.includes('border-radius: 16px'), 'Card must keep border-radius 16px');
  assert.ok(html.includes('border: 1px solid #EADBCE'), 'Card must keep border #EADBCE');
  assert.ok(html.includes('background-color: #2D1B4E'), 'Header must use #2D1B4E');
  assert.ok(html.includes('LIDACTA'), 'Header must include LIDACTA');
  assert.ok(
    html.includes('Desarrollo de Liderazgo en Acción'),
    'Header must include subtitle'
  );
  assert.ok(html.includes('#F7B538'), 'Accent gold #F7B538 must be preserved');
  assert.ok(html.includes('#FFF7EF'), 'Warm cream #FFF7EF must be preserved');
  assert.ok(html.includes('background-color: #BF3A1B'), 'CTA button must use #BF3A1B');
  assert.ok(html.includes('Acceder a Lidacta →'), 'CTA text must match Production');
  assert.ok(!html.includes('inviteToken'));
  assert.ok(!html.includes('aistudio.google.com'));
  assert.ok(!html.includes('ais-dev-'));
}

test('1. All three roles (leader, hr, admin) generate welcome event and send via Resend immediately upon invitation acceptance without completing profile', async () => {
  const cases: Array<{
    role: UserRole;
    email: string;
    name: string;
    expectedEventType: WelcomeEmailEventType;
    expectedRoleLabel: RegExp;
    expectedBodyCue: RegExp;
    expectedHighlightCue: RegExp;
  }> = [
    {
      role: 'leader',
      email: 'lider.accept@empresa1.com',
      name: 'Carlos Líder',
      expectedEventType: LEADER_WELCOME_EVENT_TYPE,
      expectedRoleLabel: /Líder de Equipo/,
      expectedBodyCue: /espacio seguro, confidencial y práctico/i,
      expectedHighlightCue: /Confidencialidad Absoluta Garantizada/,
    },
    {
      role: 'hr',
      email: 'rh.accept@empresa1.com',
      name: 'Laura Talento',
      expectedEventType: HR_WELCOME_EVENT_TYPE,
      expectedRoleLabel: /Gestión de Talento Humano \(RH\)/,
      expectedBodyCue: /impulsar el desarrollo de tus líderes/i,
      expectedHighlightCue: /Privacidad y Resguardo de Conversaciones/,
    },
    {
      role: 'admin',
      email: 'admin.accept@empresa1.com',
      name: 'Sofía Administradora',
      expectedEventType: ADMIN_WELCOME_EVENT_TYPE,
      expectedRoleLabel: /Administrador/,
      expectedBodyCue: /panel de administración/i,
      expectedHighlightCue: /Control Organizacional y Gobernanza/,
    },
  ];

  for (const c of cases) {
    const fixture = seedInvitationFixture({
      role: c.role,
      email: c.email,
      name: c.name,
    });
    const resend = createMockResend();
    const rec = createResponseRecorder();

    await handleV2Invitations(
      fixture.makeAcceptRequest(),
      rec.res,
      fixture.executor,
      fixture.now,
      { env: fixture.stagingEnv, resendClient: resend.client }
    );

    assert.equal(rec.getStatus(), 201, `${c.role} accept must return 201`);
    const json = rec.getJson();
    assert.equal(json.success, true);
    const createdUser = json.user as {
      id: string;
      role: UserRole;
      email: string;
      isProfileCompleted: boolean;
    };
    assert.equal(createdUser.role, c.role);
    assert.equal(createdUser.email, c.email);
    assert.equal(
      createdUser.isProfileCompleted,
      false,
      `${c.role} welcome email must not depend on profile completion`
    );

    assert.equal(fixture.db.outboxEvents.size, 1);
    assert.equal(resend.calls.length, 1);

    const [ev] = Array.from(fixture.db.outboxEvents.values());
    assert.equal(ev.event_type, c.expectedEventType);
    assert.equal(ev.user_id, createdUser.id);
    assert.equal(ev.status, 'sent');
    assert.equal(ev.attempts, 1);
    assert.equal(ev.provider_email_id, 're_msg_1');
    assert.ok(ev.sent_at !== null);

    const call = resend.calls[0];
    assert.deepEqual(call.payload.to, [c.email]);
    assert.equal(call.payload.from, 'Lidacta <notificaciones@taniapadierna.com>');
    assert.equal(call.payload.replyTo, 'hola@lidacta.com');
    assertProductionVisualDesign(call.payload.html);
    assert.match(call.payload.html, /activada con éxito/);
    assert.match(call.payload.html, c.expectedRoleLabel);
    assert.match(call.payload.html, c.expectedBodyCue);
    assert.match(call.payload.html, c.expectedHighlightCue);
    assert.match(call.payload.html, /Empresa1 QA/);
    assert.ok(
      call.payload.html.includes('https://lidacta-git-staging-hola-6114.vercel.app/')
    );
    assert.match(call.payload.text, /activada con éxito/);
    assert.match(call.payload.text, c.expectedRoleLabel);
    assert.match(call.payload.text, c.expectedBodyCue);
    assert.match(call.payload.text, c.expectedHighlightCue);
    assert.ok(
      call.payload.text.includes('https://lidacta-git-staging-hola-6114.vercel.app/')
    );
    assert.equal(call.options?.idempotencyKey, `hr-welcome:${ev.id}`);
  }
});

test('2. Completing profile afterward does NOT generate a duplicate welcome email for any role (leader, hr, admin)', async () => {
  for (const role of ['leader', 'hr', 'admin'] as const) {
    const fixture = seedInvitationFixture({
      role,
      email: `fullflow.${role}@empresa1.com`,
      name: `Usuario ${role}`,
    });
    const resend = createMockResend();
    const acceptRec = createResponseRecorder();

    await handleV2Invitations(
      fixture.makeAcceptRequest(),
      acceptRec.res,
      fixture.executor,
      fixture.now,
      { env: fixture.stagingEnv, resendClient: resend.client }
    );
    assert.equal(acceptRec.getStatus(), 201);
    const createdUser = acceptRec.getJson().user as { id: string };
    assert.equal(fixture.db.outboxEvents.size, 1);
    assert.equal(resend.calls.length, 1);

    const { sessionToken, csrfToken } = addSessionForUser(
      fixture,
      createdUser.id,
      `sess_new_${role}`
    );

    const completeRec = createResponseRecorder();
    await handleV2Users(
      {
        method: 'PATCH',
        url: '/api/v2/users?action=complete-profile',
        headers: {
          origin: 'https://lidacta-git-staging-hola-6114.vercel.app',
          host: 'lidacta-git-staging-hola-6114.vercel.app',
          cookie: `${SESSION_COOKIE_NAME}=${sessionToken}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
          'x-csrf-token': csrfToken,
        },
        body: {
          name: `Usuario ${role}`,
          position: 'Dirección',
          area: 'Operaciones',
          directReports: 3,
          birthDate: '1990-05-14',
          whatsapp: '+525511223344',
        },
      },
      completeRec.res,
      fixture.executor,
      new Date(fixture.now.getTime() + 60_000),
      { env: fixture.stagingEnv, resendClient: resend.client }
    );

    assert.equal(completeRec.getStatus(), 200);
    assert.equal(
      (completeRec.getJson().user as { isProfileCompleted: boolean }).isProfileCompleted,
      true
    );
    assert.equal(
      fixture.db.outboxEvents.size,
      1,
      `${role} complete-profile must not create a second outbox event`
    );
    assert.equal(
      resend.calls.length,
      1,
      `${role} complete-profile must not send a second email`
    );
  }
});

test('3. Direct complete-profile without invitation acceptance does NOT trigger welcome email for leader, hr, or admin', async () => {
  for (const role of ['leader', 'hr', 'admin'] as const) {
    const fixture = seedFixture({
      role,
      email: `direct.${role}@empresa1.com`,
      isProfileCompleted: false,
    });
    const resend = createMockResend();
    const recorder = createResponseRecorder();

    await handleV2Users(
      fixture.makeCompleteProfileRequest(),
      recorder.res,
      fixture.executor,
      fixture.now,
      { env: fixture.stagingEnv, resendClient: resend.client }
    );

    assert.equal(recorder.getStatus(), 200);
    assert.equal(
      (recorder.getJson().user as { isProfileCompleted: boolean }).isProfileCompleted,
      true
    );
    assert.equal(fixture.db.outboxEvents.size, 0);
    assert.equal(resend.calls.length, 0);
  }
});

test('4. Reusing or racing invitation acceptance never produces duplicate accounts or duplicate welcome emails', async () => {
  for (const role of ['leader', 'hr', 'admin'] as const) {
    const fixture = seedInvitationFixture({
      role,
      email: `race.${role}@empresa1.com`,
      name: `Concurrent ${role}`,
    });
    const resend = createMockResend(async (_call, index) => {
      await new Promise((r) => setTimeout(r, 15));
      return { data: { id: `re_concurrent_${role}_${index}` }, error: null };
    });

    const rec1 = createResponseRecorder();
    const rec2 = createResponseRecorder();
    await Promise.all([
      handleV2Invitations(
        fixture.makeAcceptRequest(),
        rec1.res,
        fixture.executor,
        fixture.now,
        { env: fixture.stagingEnv, resendClient: resend.client }
      ),
      handleV2Invitations(
        fixture.makeAcceptRequest(),
        rec2.res,
        fixture.executor,
        fixture.now,
        { env: fixture.stagingEnv, resendClient: resend.client }
      ),
    ]);

    const statuses = [rec1.getStatus(), rec2.getStatus()].sort();
    assert.deepEqual(statuses, [201, 409]);
    assert.equal(fixture.db.outboxEvents.size, 1);
    assert.equal(resend.calls.length, 1);

    const [ev] = Array.from(fixture.db.outboxEvents.values());
    assert.equal(ev.status, 'sent');
    assert.equal(ev.attempts, 1);

    // Direct duplicate enqueue attempt for the same user/event must be ignored
    const duplicateInsert = await enqueueWelcomeEmailTx(fixture.executor, {
      userId: ev.user_id,
      companyId: ev.company_id,
      eventType: WELCOME_EVENT_TYPES_BY_ROLE[role],
      now: fixture.now,
    });
    assert.equal(duplicateInsert, null);

    // Direct duplicate dispatch attempt on the same event must never send twice
    const extraDispatch = await dispatchHrWelcomeEmail({
      eventId: ev.id,
      dbOverride: fixture.executor,
      env: fixture.stagingEnv,
      resendClient: resend.client,
      now: fixture.now,
    });
    assert.equal(extraDispatch.attempted, false);
    assert.equal(extraDispatch.sent, true);
    assert.equal(resend.calls.length, 1);
  }
});

test('5a. Resend error during invitation acceptance does NOT revert account creation and persists failed outbox status safely', async () => {
  for (const role of ['leader', 'hr', 'admin'] as const) {
    const fixture = seedInvitationFixture({
      role,
      email: `fail.${role}@empresa1.com`,
      name: `Fail ${role}`,
    });
    const resend = createMockResend(async () => ({
      data: null,
      error: {
        name: 'rate_limit_exceeded',
        message: `Too many requests for key re_secret_999999999 from fail.${role}@empresa1.com`,
        statusCode: 429,
      },
    }));
    const recorder = createResponseRecorder();

    await handleV2Invitations(
      fixture.makeAcceptRequest(),
      recorder.res,
      fixture.executor,
      fixture.now,
      { env: fixture.stagingEnv, resendClient: resend.client }
    );

    assert.equal(recorder.getStatus(), 201);
    const createdUserId = (recorder.getJson().user as { id: string }).id;
    assert.equal(fixture.db.users.get(createdUserId)?.status, 'active');
    assert.equal(fixture.db.invitations.get(fixture.invitationId)?.status, 'accepted');

    const events = Array.from(fixture.db.outboxEvents.values());
    assert.equal(events.length, 1);
    assert.equal(events[0].event_type, WELCOME_EVENT_TYPES_BY_ROLE[role]);
    assert.equal(events[0].status, 'failed');
    assert.equal(events[0].attempts, 1);
    assert.equal(events[0].provider_email_id, null);
    assert.equal(events[0].sent_at, null);
    assert.equal(events[0].last_error_code, 'RATE_LIMIT_EXCEEDED');
    assert.ok(events[0].last_error_message);
    assert.ok(!events[0].last_error_message!.includes('re_secret_999999999'));
    assert.ok(!events[0].last_error_message!.includes(`fail.${role}@empresa1.com`));
  }
});

test('5b. Missing RESEND_API_KEY during invitation acceptance does NOT block 201 Created and persists failed outbox record', async () => {
  for (const role of ['leader', 'hr', 'admin'] as const) {
    const fixture = seedInvitationFixture({
      role,
      email: `nokey.${role}@empresa1.com`,
      name: `NoKey ${role}`,
    });
    const recorder = createResponseRecorder();

    const envWithoutKey: NodeJS.ProcessEnv = {
      ...fixture.stagingEnv,
      RESEND_API_KEY: '',
    };

    await handleV2Invitations(
      fixture.makeAcceptRequest(),
      recorder.res,
      fixture.executor,
      fixture.now,
      { env: envWithoutKey }
    );

    assert.equal(recorder.getStatus(), 201);
    const createdUserId = (recorder.getJson().user as { id: string }).id;
    assert.equal(fixture.db.users.get(createdUserId)?.status, 'active');
    assert.equal(fixture.db.invitations.get(fixture.invitationId)?.status, 'accepted');

    const events = Array.from(fixture.db.outboxEvents.values());
    assert.equal(events.length, 1);
    assert.equal(events[0].status, 'failed');
    assert.equal(events[0].attempts, 1);
    assert.equal(events[0].last_error_code, 'RESEND_API_KEY_NOT_CONFIGURED');
  }
});

test('6. Recipient email always comes from persisted PostgreSQL user/invitation record, ignoring spoofed body email', async () => {
  const fixture = seedInvitationFixture({
    role: 'hr',
    email: 'RH.Oficial@Empresa1.com',
    name: 'Laura Talento',
  });
  const resend = createMockResend();
  const recorder = createResponseRecorder();

  await handleV2Invitations(
    fixture.makeAcceptRequest({
      email: 'spoofed.attacker@evil.example',
      to: 'spoofed2@evil.example',
    }),
    recorder.res,
    fixture.executor,
    fixture.now,
    { env: fixture.stagingEnv, resendClient: resend.client }
  );

  assert.equal(recorder.getStatus(), 201);
  assert.equal(resend.calls.length, 1);
  assert.deepEqual(resend.calls[0].payload.to, ['rh.oficial@empresa1.com']);
});

test('7. Authorized admin retries failed welcome events for leader, hr, and admin via POST ?action=retry-hr-welcome preserving idempotencyKey and ignoring spoofed email', async () => {
  for (const role of ['leader', 'hr', 'admin'] as const) {
    const fixture = seedInvitationFixture({
      role,
      email: `retry.${role}@empresa1.com`,
      name: `Retry ${role}`,
    });
    const { makeRetryRequest } = addAdminActorToFixture(fixture, 'admin');

    let failFirst = true;
    const resend = createMockResend(async () => {
      if (failFirst) {
        failFirst = false;
        return {
          data: null,
          error: {
            name: 'application_error',
            message: 'Transient error',
            statusCode: 500,
          },
        };
      }
      return { data: { id: `re_admin_retry_${role}` }, error: null };
    });

    const acceptRec = createResponseRecorder();
    await handleV2Invitations(
      fixture.makeAcceptRequest(),
      acceptRec.res,
      fixture.executor,
      fixture.now,
      { env: fixture.stagingEnv, resendClient: resend.client }
    );
    assert.equal(acceptRec.getStatus(), 201);
    const createdUserId = (acceptRec.getJson().user as { id: string }).id;
    const [event] = Array.from(fixture.db.outboxEvents.values());
    assert.equal(event.event_type, WELCOME_EVENT_TYPES_BY_ROLE[role]);
    assert.equal(event.status, 'failed');

    const retryRec = createResponseRecorder();
    await handleV2Users(
      makeRetryRequest({
        userId: createdUserId,
        body: {
          email: 'attacker@evil.example',
          to: ['attacker@evil.example'],
          subject: 'Spoofed subject',
        },
      }),
      retryRec.res,
      fixture.executor,
      new Date(fixture.now.getTime() + 60_000),
      { env: fixture.stagingEnv, resendClient: resend.client }
    );

    assert.equal(retryRec.getStatus(), 200);
    const body = retryRec.getJson();
    assert.equal(body.success, true);
    assert.equal((body.result as { sent: boolean }).sent, true);
    assert.equal(resend.calls.length, 2);
    assert.deepEqual(resend.calls[1].payload.to, [`retry.${role}@empresa1.com`]);
    assert.equal(
      resend.calls[1].options?.idempotencyKey,
      `hr-welcome:${event.id}`
    );
    assert.equal(fixture.db.outboxEvents.get(event.id)?.status, 'sent');
    assert.equal(fixture.db.outboxEvents.get(event.id)?.attempts, 2);

    // Event already sent must never be sent again by admin retry
    const repeatRec = createResponseRecorder();
    await handleV2Users(
      makeRetryRequest({ userId: createdUserId }),
      repeatRec.res,
      fixture.executor,
      new Date(fixture.now.getTime() + 120_000),
      { env: fixture.stagingEnv, resendClient: resend.client }
    );
    assert.equal(repeatRec.getStatus(), 200);
    assert.equal(
      (repeatRec.getJson().result as { attempted: boolean }).attempted,
      false
    );
    assert.equal(resend.calls.length, 2);
  }
});

test('8. Unauthorized users (leader, hr, unauthenticated, or missing CSRF) cannot trigger admin retry', async () => {
  const fixture = seedFixture({
    role: 'hr',
    email: 'rh.authcheck@empresa1.com',
    isProfileCompleted: true,
  });
  const eventId = '11111111-1111-4000-8000-000000000099';
  fixture.db.outboxEvents.set(eventId, {
    id: eventId,
    user_id: fixture.userId,
    company_id: fixture.companyId,
    event_type: HR_WELCOME_EVENT_TYPE,
    status: 'failed',
    attempts: 1,
    provider_email_id: null,
    sent_at: null,
    last_error_code: 'RESEND_SEND_FAILED',
    last_error_message: 'Error previo',
    created_at: fixture.now.toISOString(),
    updated_at: fixture.now.toISOString(),
  });

  const resend = createMockResend();
  const leaderActor = addAdminActorToFixture(fixture, 'leader');
  const hrActor = addAdminActorToFixture(fixture, 'hr');
  const adminActor = addAdminActorToFixture(fixture, 'admin');

  const leaderRec = createResponseRecorder();
  await handleV2Users(
    leaderActor.makeRetryRequest(),
    leaderRec.res,
    fixture.executor,
    fixture.now,
    { env: fixture.stagingEnv, resendClient: resend.client }
  );
  assert.equal(leaderRec.getStatus(), 403);

  const hrRec = createResponseRecorder();
  await handleV2Users(
    hrActor.makeRetryRequest(),
    hrRec.res,
    fixture.executor,
    fixture.now,
    { env: fixture.stagingEnv, resendClient: resend.client }
  );
  assert.equal(hrRec.getStatus(), 403);

  const noCsrfRec = createResponseRecorder();
  await handleV2Users(
    adminActor.makeRetryRequest({ omitCsrf: true }),
    noCsrfRec.res,
    fixture.executor,
    fixture.now,
    { env: fixture.stagingEnv, resendClient: resend.client }
  );
  assert.equal(noCsrfRec.getStatus(), 403);

  const noSessionRec = createResponseRecorder();
  await handleV2Users(
    adminActor.makeRetryRequest({ omitSession: true }),
    noSessionRec.res,
    fixture.executor,
    fixture.now,
    { env: fixture.stagingEnv, resendClient: resend.client }
  );
  assert.equal(noSessionRec.getStatus(), 401);

  assert.equal(resend.calls.length, 0);
  assert.equal(fixture.db.outboxEvents.get(eventId)?.attempts, 1);
});

test('9. Recent sending event cannot be claimed, while expired sending lease can be recovered atomically by one concurrent caller', async () => {
  const fixture = seedFixture({
    role: 'leader',
    email: 'leader.stale@empresa1.com',
    isProfileCompleted: false,
  });
  const { makeRetryRequest } = addAdminActorToFixture(fixture, 'admin');
  const eventId = '11111111-1111-4000-8000-000000000101';
  const startedAt = fixture.now.toISOString();

  fixture.db.outboxEvents.set(eventId, {
    id: eventId,
    user_id: fixture.userId,
    company_id: fixture.companyId,
    event_type: LEADER_WELCOME_EVENT_TYPE,
    status: 'sending',
    attempts: 1,
    provider_email_id: null,
    sent_at: null,
    last_error_code: null,
    last_error_message: null,
    created_at: startedAt,
    updated_at: startedAt,
  });

  const resend = createMockResend(async () => {
    await new Promise((r) => setTimeout(r, 15));
    return { data: { id: 're_recovered_1' }, error: null };
  });

  const tooEarlyNow = new Date(fixture.now.getTime() + 2 * 60 * 1000);
  const earlyRec = createResponseRecorder();
  await handleV2Users(
    makeRetryRequest(),
    earlyRec.res,
    fixture.executor,
    tooEarlyNow,
    { env: fixture.stagingEnv, resendClient: resend.client }
  );
  assert.equal(earlyRec.getStatus(), 409);
  assert.equal(earlyRec.getJson().error, 'HR_WELCOME_DISPATCH_IN_PROGRESS');
  assert.equal(resend.calls.length, 0);

  const expiredNow = new Date(
    fixture.now.getTime() + HR_WELCOME_SENDING_LEASE_MS + 60_000
  );
  const raceRec1 = createResponseRecorder();
  const raceRec2 = createResponseRecorder();
  await Promise.all([
    handleV2Users(
      makeRetryRequest(),
      raceRec1.res,
      fixture.executor,
      expiredNow,
      { env: fixture.stagingEnv, resendClient: resend.client }
    ),
    handleV2Users(
      makeRetryRequest(),
      raceRec2.res,
      fixture.executor,
      expiredNow,
      { env: fixture.stagingEnv, resendClient: resend.client }
    ),
  ]);

  const statuses = [raceRec1.getStatus(), raceRec2.getStatus()].sort();
  assert.deepEqual(statuses, [200, 409]);
  assert.equal(resend.calls.length, 1);
  assert.equal(
    resend.calls[0].options?.idempotencyKey,
    `hr-welcome:${eventId}`
  );
  assert.equal(fixture.db.outboxEvents.get(eventId)?.status, 'sent');
  assert.equal(fixture.db.outboxEvents.get(eventId)?.attempts, 2);
});

test('10. Max retry attempts limit blocks further retries without calling Resend', async () => {
  const fixture = seedFixture({
    role: 'admin',
    email: 'admin.maxattempts@empresa1.com',
    isProfileCompleted: false,
  });
  const { makeRetryRequest } = addAdminActorToFixture(fixture, 'admin');
  const eventId = '11111111-1111-4000-8000-000000000102';

  fixture.db.outboxEvents.set(eventId, {
    id: eventId,
    user_id: fixture.userId,
    company_id: fixture.companyId,
    event_type: ADMIN_WELCOME_EVENT_TYPE,
    status: 'failed',
    attempts: HR_WELCOME_MAX_ATTEMPTS,
    provider_email_id: null,
    sent_at: null,
    last_error_code: 'RESEND_SEND_FAILED',
    last_error_message: 'Error persistente',
    created_at: fixture.now.toISOString(),
    updated_at: fixture.now.toISOString(),
  });

  const resend = createMockResend();
  const rec = createResponseRecorder();
  await handleV2Users(
    makeRetryRequest(),
    rec.res,
    fixture.executor,
    fixture.now,
    { env: fixture.stagingEnv, resendClient: resend.client }
  );

  assert.equal(rec.getStatus(), 409);
  assert.equal(rec.getJson().error, 'HR_WELCOME_MAX_ATTEMPTS_EXCEEDED');
  assert.equal(resend.calls.length, 0);
  assert.equal(
    fixture.db.outboxEvents.get(eventId)?.attempts,
    HR_WELCOME_MAX_ATTEMPTS
  );
});

test('11. Sending event older than 24h is blocked for manual admin review and never claimed or resent, while <=24h recovers normally', async () => {
  const fixture = seedFixture({
    role: 'hr',
    email: 'rh.over24h@empresa1.com',
    isProfileCompleted: false,
  });
  const { makeRetryRequest } = addAdminActorToFixture(fixture, 'admin');
  const eventId = '11111111-1111-4000-8000-000000000103';
  const startedAt = fixture.now.toISOString();

  fixture.db.outboxEvents.set(eventId, {
    id: eventId,
    user_id: fixture.userId,
    company_id: fixture.companyId,
    event_type: HR_WELCOME_EVENT_TYPE,
    status: 'sending',
    attempts: 1,
    provider_email_id: null,
    sent_at: null,
    last_error_code: null,
    last_error_message: null,
    created_at: startedAt,
    updated_at: startedAt,
  });

  const resend = createMockResend();
  const over24hNow = new Date(
    fixture.now.getTime() + HR_WELCOME_SENDING_IDEMPOTENCY_WINDOW_MS + 1000
  );

  const adminSess = fixture.db.sessions.get('sess_admin')!;
  adminSess.expires_at = new Date(over24hNow.getTime() + 60 * 60 * 1000).toISOString();
  adminSess.absolute_expires_at = new Date(over24hNow.getTime() + 24 * 60 * 60 * 1000).toISOString();

  const blockedRec = createResponseRecorder();
  await handleV2Users(
    makeRetryRequest(),
    blockedRec.res,
    fixture.executor,
    over24hNow,
    { env: fixture.stagingEnv, resendClient: resend.client }
  );

  assert.equal(blockedRec.getStatus(), 409);
  const blockedJson = blockedRec.getJson();
  assert.equal(blockedJson.error, 'HR_WELCOME_MANUAL_REVIEW_REQUIRED');
  assert.equal(blockedJson.requiresManualReview, true);
  assert.equal(
    (blockedJson.result as { requiresManualReview?: boolean; attempted: boolean })
      .requiresManualReview,
    true
  );
  assert.equal(
    (blockedJson.result as { attempted: boolean }).attempted,
    false
  );
  assert.equal(resend.calls.length, 0);
  assert.equal(fixture.db.outboxEvents.get(eventId)?.status, 'sending');
  assert.equal(fixture.db.outboxEvents.get(eventId)?.attempts, 1);

  const directBlocked = await dispatchHrWelcomeEmail({
    eventId,
    dbOverride: fixture.executor,
    env: fixture.stagingEnv,
    resendClient: resend.client,
    now: over24hNow,
  });
  assert.equal(directBlocked.attempted, false);
  assert.equal(directBlocked.requiresManualReview, true);
  assert.equal(directBlocked.errorCode, 'HR_WELCOME_MANUAL_REVIEW_REQUIRED');
  assert.equal(resend.calls.length, 0);
  assert.equal(fixture.db.outboxEvents.get(eventId)?.attempts, 1);

  const within24hNow = new Date(
    fixture.now.getTime() + HR_WELCOME_SENDING_IDEMPOTENCY_WINDOW_MS - 60_000
  );
  const okRec = createResponseRecorder();
  await handleV2Users(
    makeRetryRequest(),
    okRec.res,
    fixture.executor,
    within24hNow,
    { env: fixture.stagingEnv, resendClient: resend.client }
  );
  assert.equal(okRec.getStatus(), 200);
  assert.equal(resend.calls.length, 1);
  assert.equal(
    resend.calls[0].options?.idempotencyKey,
    `hr-welcome:${eventId}`
  );
  assert.equal(fixture.db.outboxEvents.get(eventId)?.status, 'sent');
  assert.equal(fixture.db.outboxEvents.get(eventId)?.attempts, 2);
});

test('12. buildWelcomeEmailContent escapes XSS payloads across all 3 roles and never uses legacy or fallback URLs', () => {
  const maliciousName = `<script>alert("xss")</script> & 'Ana'`;
  const maliciousCompany = `Acme <img src=x onerror=alert(1)> "Corp"`;
  const stagingUrl = 'https://lidacta-git-staging-hola-6114.vercel.app/';

  for (const role of ['leader', 'hr', 'admin'] as const) {
    const content = buildWelcomeEmailContent({
      role,
      recipientName: maliciousName,
      companyName: maliciousCompany,
      appAccessUrl: stagingUrl,
      replyToEmail: 'hola@lidacta.com',
      now: new Date('2026-12-17T00:00:00.000Z'),
    });

    assertProductionVisualDesign(content.html);
    assert.ok(!content.html.includes('<script>'), `${role} HTML must escape <script>`);
    assert.ok(!content.html.includes('<img '), `${role} HTML must escape <img`);
    assert.ok(
      content.html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; &#39;Ana&#39;'),
      `${role} HTML must escape recipientName`
    );
    assert.ok(
      content.html.includes('Acme &lt;img src=x onerror=alert(1)&gt; &quot;Corp&quot;'),
      `${role} HTML must escape companyName`
    );
    assert.ok(!content.html.includes('app.lidacta.com'), `${role} must not use production URL`);
    assert.ok(!content.text.includes('app.lidacta.com'), `${role} text must not use production URL`);
    assert.ok(content.html.includes(stagingUrl));
    assert.ok(content.text.includes(stagingUrl));
    assert.ok(content.html.includes('Lidacta © 2026'));
    assert.ok(content.text.includes('Lidacta © 2026'));
  }
});
