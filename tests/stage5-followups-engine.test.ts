import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CSRF_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  sha256Hex,
} from '../api/_db/auth.js';
import {
  handleV2CronStage5Followups,
  handleV2Stage5Followups,
  type HttpHandlerRequest,
  type HttpHandlerResponse,
} from '../api/_db/httpHandlers.js';
import { ADMIN_OFFICIAL_EMAIL } from '../api/_db/emailSecurity.js';
import {
  evaluateStage5DueEventTypes,
  getAllowedStage5TestCompanyIds,
  processStage5Followups,
  STAGE5_48H_MS,
  STAGE5_5D_MS,
  STAGE5_DAY8_MS,
  STAGE5_MAX_ATTEMPTS,
  STAGE5_SENDING_LEASE_MS,
  type Stage5EmailSenderClient,
} from '../api/_db/stage5Followups.js';
import type { Stage5EmailEventType } from '../api/_db/stage5EmailTemplates.js';
import type {
  AccountClassification,
  DbQueryExecutor,
  DbQueryResult,
  EntityStatus,
  UserRole,
} from '../api/_db/types.js';

interface MemCompany {
  id: string;
  name: string;
  status: EntityStatus;
  is_test_company: boolean;
}

interface MemUser {
  id: string;
  company_id: string;
  role: UserRole;
  email: string;
  name: string;
  status: EntityStatus;
  account_classification: AccountClassification;
  position: string | null;
  area: string | null;
  whatsapp: string | null;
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

interface MemTracker {
  mentorship_id: string;
  leader_id: string;
  company_id: string;
  current_stage: number;
  challenge_title: string;
  action_plan: Record<string, unknown>;
  stage5_entered_at: string;
  last_active_at: string;
  action_plan_completed: boolean;
  action_plan_completed_at: string | null;
  completed_stage5_at: string | null;
  is_test_session: boolean;
  created_at: string;
  updated_at: string;
}

interface MemStage5Event {
  id: string;
  mentorship_id: string;
  leader_id: string;
  company_id: string;
  event_type: Stage5EmailEventType;
  status: 'pending' | 'sending' | 'sent' | 'failed';
  attempts: number;
  claim_token: string | null;
  lease_expires_at: string | null;
  payload_snapshot: Record<string, unknown>;
  provider_email_id: string | null;
  sent_at: string | null;
  last_error_code: string | null;
  last_error_message: string | null;
  created_at: string;
  updated_at: string;
}

class InMemoryStage5Db {
  public companies = new Map<string, MemCompany>();
  public users = new Map<string, MemUser>();
  public sessions = new Map<string, MemSession>();
  public trackers = new Map<string, MemTracker>();
  public events = new Map<string, MemStage5Event>();

  private txTail: Promise<void> = Promise.resolve();
  private releaseCurrentTx: (() => void) | null = null;
  private idSeq = 0;

  private nextUuid(): string {
    this.idSeq += 1;
    return `55555555-5555-4000-8000-${String(this.idSeq).padStart(12, '0')}`;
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
            'SELECT u.id, u.company_id, u.role, u.email, u.status, u.account_classification, c.is_test_company, c.status AS company_status FROM users u JOIN companies c ON c.id = u.company_id WHERE u.id = $1'
          )
        ) {
          const u = db.users.get(String(params[0]));
          if (!u) return { rows: [], rowCount: 0 };
          const c = db.companies.get(u.company_id);
          if (!c) return { rows: [], rowCount: 0 };
          return {
            rows: [
              {
                id: u.id,
                company_id: u.company_id,
                role: u.role,
                email: u.email,
                status: u.status,
                account_classification: u.account_classification,
                is_test_company: c.is_test_company,
                company_status: c.status,
              } as unknown as Row,
            ],
            rowCount: 1,
          };
        }

        if (
          cleanSql.startsWith(
            'SELECT mentorship_id, leader_id, company_id FROM stage5_mentorship_trackers WHERE mentorship_id = $1 FOR UPDATE'
          )
        ) {
          const t = db.trackers.get(String(params[0]));
          return {
            rows: t
              ? ([
                  {
                    mentorship_id: t.mentorship_id,
                    leader_id: t.leader_id,
                    company_id: t.company_id,
                  },
                ] as unknown as Row[])
              : [],
            rowCount: t ? 1 : 0,
          };
        }

        if (cleanSql.startsWith('INSERT INTO stage5_mentorship_trackers')) {
          const mentorshipId = String(params[0]);
          const leaderId = String(params[1]);
          const companyId = String(params[2]);
          const currentStage = Number(params[3]);
          const challengeTitle = String(params[4]);
          const actionPlan = JSON.parse(String(params[5] || '{}')) as Record<
            string,
            unknown
          >;
          const stage5EnteredAt = String(params[6]);
          const lastActiveAt = String(params[7]);
          const actionPlanCompleted = Boolean(params[8]);
          const actionPlanCompletedAt =
            params[9] === null || params[9] === undefined
              ? null
              : String(params[9]);
          const completedStage5At =
            params[10] === null || params[10] === undefined
              ? null
              : String(params[10]);
          const nowIso = String(params[11]);

          const existing = db.trackers.get(mentorshipId);
          if (!existing) {
            const created: MemTracker = {
              mentorship_id: mentorshipId,
              leader_id: leaderId,
              company_id: companyId,
              current_stage: currentStage,
              challenge_title: challengeTitle,
              action_plan: actionPlan,
              stage5_entered_at: stage5EnteredAt,
              last_active_at: lastActiveAt,
              action_plan_completed: actionPlanCompleted,
              action_plan_completed_at: actionPlanCompletedAt,
              completed_stage5_at: completedStage5At,
              is_test_session: false,
              created_at: nowIso,
              updated_at: nowIso,
            };
            db.trackers.set(mentorshipId, created);
            return { rows: [{ ...created } as unknown as Row], rowCount: 1 };
          }

          const incomingLastMs = new Date(lastActiveAt).getTime();
          const existingLastMs = new Date(existing.last_active_at).getTime();
          const isIncomingNewerOrEqual = incomingLastMs >= existingLastMs;

          const updated: MemTracker = {
            ...existing,
            current_stage: Math.max(existing.current_stage, currentStage),
            challenge_title:
              challengeTitle.trim().length > 0 && isIncomingNewerOrEqual
                ? challengeTitle
                : existing.challenge_title,
            action_plan:
              Object.keys(actionPlan).length > 0 && isIncomingNewerOrEqual
                ? { ...existing.action_plan, ...actionPlan }
                : existing.action_plan,
            stage5_entered_at:
              new Date(stage5EnteredAt).getTime() <
              new Date(existing.stage5_entered_at).getTime()
                ? stage5EnteredAt
                : existing.stage5_entered_at,
            last_active_at:
              incomingLastMs > existingLastMs
                ? lastActiveAt
                : existing.last_active_at,
            action_plan_completed:
              existing.action_plan_completed || actionPlanCompleted,
            action_plan_completed_at:
              existing.action_plan_completed_at ?? actionPlanCompletedAt,
            completed_stage5_at:
              existing.completed_stage5_at ?? completedStage5At,
            updated_at: nowIso,
          };
          db.trackers.set(mentorshipId, updated);
          return { rows: [{ ...updated } as unknown as Row], rowCount: 1 };
        }

        if (cleanSql.includes('FROM stage5_mentorship_trackers t JOIN users u')) {
          const qaLeaderId = String(params[0]);
          const allowedTestCompanyIds =
            cleanSql.includes('c.id = ANY($2::text[])') && Array.isArray(params[1])
              ? new Set(params[1].map((id) => String(id)))
              : new Set<string>();
          const rows = Array.from(db.trackers.values())
            .filter((t) => {
              const u = db.users.get(t.leader_id);
              const c = db.companies.get(t.company_id);
              if (!u || !c || u.company_id !== t.company_id) return false;
              return (
                t.current_stage === 5 &&
                t.completed_stage5_at === null &&
                t.is_test_session === false &&
                !t.mentorship_id.startsWith('ment_qa_') &&
                u.role === 'leader' &&
                u.status === 'active' &&
                u.account_classification === 'production' &&
                u.id !== qaLeaderId &&
                !u.email.toLowerCase().endsWith('@prueba-lidacta.local') &&
                c.status === 'active' &&
                (!c.is_test_company || allowedTestCompanyIds.has(c.id))
              );
            })
            .sort(
              (a, b) =>
                new Date(a.stage5_entered_at).getTime() -
                new Date(b.stage5_entered_at).getTime()
            )
            .map((t) => {
              const u = db.users.get(t.leader_id)!;
              const c = db.companies.get(t.company_id)!;
              return {
                ...t,
                leader_email: u.email,
                leader_name: u.name,
                leader_role: u.role,
                leader_status: u.status,
                leader_classification: u.account_classification,
                leader_position: u.position,
                leader_area: u.area,
                leader_whatsapp: u.whatsapp,
                company_name: c.name,
                company_status: c.status,
                company_is_test: c.is_test_company,
              };
            });
          return { rows: rows as unknown as Row[], rowCount: rows.length };
        }

        if (
          cleanSql.includes(
            'FROM stage5_followup_email_events e JOIN stage5_mentorship_trackers t'
          )
        ) {
          const minAttempts = Number(params[0]);
          const rows = Array.from(db.events.values())
            .filter((ev) => {
              const t = db.trackers.get(ev.mentorship_id);
              if (!t) return false;
              return (
                ev.status === 'failed' &&
                ev.attempts >= minAttempts &&
                t.leader_id === ev.leader_id &&
                t.company_id === ev.company_id &&
                t.is_test_session === false &&
                !t.mentorship_id.startsWith('ment_qa_')
              );
            })
            .map((ev) => ({
              id: ev.id,
              mentorship_id: ev.mentorship_id,
              event_type: ev.event_type,
              attempts: ev.attempts,
              last_error_code: ev.last_error_code,
            }));
          return { rows: rows as unknown as Row[], rowCount: rows.length };
        }

        if (cleanSql.startsWith('INSERT INTO stage5_followup_email_events')) {
          const mentorshipId = String(params[0]);
          const leaderId = String(params[1]);
          const companyId = String(params[2]);
          const eventType = String(params[3]) as Stage5EmailEventType;
          const payloadSnapshot = JSON.parse(
            String(params[4] || '{}')
          ) as Record<string, unknown>;
          const nowIso = String(params[5]);

          const exists = Array.from(db.events.values()).some(
            (ev) =>
              ev.mentorship_id === mentorshipId && ev.event_type === eventType
          );
          if (exists) {
            return { rows: [], rowCount: 0 };
          }
          const created: MemStage5Event = {
            id: db.nextUuid(),
            mentorship_id: mentorshipId,
            leader_id: leaderId,
            company_id: companyId,
            event_type: eventType,
            status: 'pending',
            attempts: 0,
            claim_token: null,
            lease_expires_at: null,
            payload_snapshot: payloadSnapshot,
            provider_email_id: null,
            sent_at: null,
            last_error_code: null,
            last_error_message: null,
            created_at: nowIso,
            updated_at: nowIso,
          };
          db.events.set(created.id, created);
          return { rows: [{ ...created } as unknown as Row], rowCount: 1 };
        }

        if (
          cleanSql.startsWith(
            "UPDATE stage5_followup_email_events SET status = 'sending'"
          )
        ) {
          const mentorshipId = String(params[0]);
          const eventType = String(params[1]) as Stage5EmailEventType;
          const claimToken = String(params[2]);
          const leaseExpiresAt = String(params[3]);
          const nowIso = String(params[4]);
          const maxAttempts = Number(params[5]);

          const ev = Array.from(db.events.values()).find(
            (item) =>
              item.mentorship_id === mentorshipId &&
              item.event_type === eventType
          );
          if (!ev || ev.attempts >= maxAttempts) {
            return { rows: [], rowCount: 0 };
          }
          const canClaim =
            ev.status === 'pending' ||
            ev.status === 'failed' ||
            (ev.status === 'sending' &&
              (ev.lease_expires_at === null ||
                new Date(ev.lease_expires_at).getTime() <=
                  new Date(nowIso).getTime()));
          if (!canClaim) {
            return { rows: [], rowCount: 0 };
          }

          ev.status = 'sending';
          ev.attempts += 1;
          ev.claim_token = claimToken;
          ev.lease_expires_at = leaseExpiresAt;
          ev.updated_at = nowIso;
          return { rows: [{ ...ev } as unknown as Row], rowCount: 1 };
        }

        if (
          cleanSql.startsWith(
            "UPDATE stage5_followup_email_events SET status = 'sent'"
          )
        ) {
          const eventId = String(params[0]);
          const claimToken = String(params[1]);
          const providerEmailId = String(params[2]);
          const nowIso = String(params[3]);

          const ev = db.events.get(eventId);
          if (
            !ev ||
            ev.claim_token !== claimToken ||
            ev.status !== 'sending'
          ) {
            return { rows: [], rowCount: 0 };
          }
          ev.status = 'sent';
          ev.provider_email_id = providerEmailId;
          ev.sent_at = nowIso;
          ev.claim_token = null;
          ev.lease_expires_at = null;
          ev.last_error_code = null;
          ev.last_error_message = null;
          ev.updated_at = nowIso;
          return { rows: [{ ...ev } as unknown as Row], rowCount: 1 };
        }

        if (
          cleanSql.startsWith(
            "UPDATE stage5_followup_email_events SET status = 'failed'"
          )
        ) {
          const eventId = String(params[0]);
          const claimToken = String(params[1]);
          const errorCode = String(params[2]);
          const errorMessage = String(params[3]);
          const nowIso = String(params[4]);

          const ev = db.events.get(eventId);
          if (
            !ev ||
            ev.claim_token !== claimToken ||
            ev.status !== 'sending'
          ) {
            return { rows: [], rowCount: 0 };
          }
          ev.status = 'failed';
          ev.claim_token = null;
          ev.lease_expires_at = null;
          ev.last_error_code = errorCode;
          ev.last_error_message = errorMessage;
          ev.updated_at = nowIso;
          return { rows: [{ ...ev } as unknown as Row], rowCount: 1 };
        }

        throw new Error(`SQL no soportado en mock Stage5: ${cleanSql}`);
      },
    };
  }
}

function createMockRes(): {
  res: HttpHandlerResponse;
  state: { statusCode: number; body: Record<string, unknown>; headers: Record<string, string | string[]> };
} {
  const state = {
    statusCode: 200,
    body: {} as Record<string, unknown>,
    headers: {} as Record<string, string | string[]>,
  };
  const res: HttpHandlerResponse = {
    status(code: number) {
      state.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      state.body = payload as Record<string, unknown>;
    },
    setHeader(name: string, value: string | string[]) {
      state.headers[name.toLowerCase()] = value;
    },
    end() {},
  };
  return { res, state };
}

function createSessionReq(params: {
  method?: string;
  body?: unknown;
  sessionToken?: string;
  csrfToken?: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
}): HttpHandlerRequest {
  const csrf = params.csrfToken ?? 'csrf_stage5_valid';
  const cookies: string[] = [];
  if (params.sessionToken) {
    cookies.push(`${SESSION_COOKIE_NAME}=${params.sessionToken}`);
  }
  if (csrf) {
    cookies.push(`${CSRF_COOKIE_NAME}=${csrf}`);
  }
  return {
    method: params.method ?? 'POST',
    body: params.body ?? {},
    query: params.query ?? {},
    headers: {
      origin: 'https://staging.lidacta.com',
      host: 'staging.lidacta.com',
      ...(cookies.length > 0 ? { cookie: cookies.join('; ') } : {}),
      ...(csrf ? { 'x-csrf-token': csrf } : {}),
      ...(params.headers ?? {}),
    },
  };
}

function seedFixture(now: Date) {
  const db = new InMemoryStage5Db();
  const baseIso = now.toISOString();

  db.companies.set('comp_acme', {
    id: 'comp_acme',
    name: 'Acme Industrial',
    status: 'active',
    is_test_company: false,
  });
  db.companies.set('comp_other', {
    id: 'comp_other',
    name: 'Beta Logística',
    status: 'active',
    is_test_company: false,
  });
  db.companies.set('comp_qa_test', {
    id: 'comp_qa_test',
    name: 'Empresa QA Sandbox',
    status: 'active',
    is_test_company: true,
  });

  db.users.set('user_admin', {
    id: 'user_admin',
    company_id: 'comp_acme',
    role: 'admin',
    email: 'hola@lidacta.com',
    name: 'Tania Padierna',
    status: 'active',
    account_classification: 'production',
    position: 'Directora',
    area: 'Dirección',
    whatsapp: '+52 55 0000 0001',
  });

  db.users.set('user_hr_acme', {
    id: 'user_hr_acme',
    company_id: 'comp_acme',
    role: 'hr',
    email: 'rh@acme.example',
    name: 'Mariana RH',
    status: 'active',
    account_classification: 'production',
    position: 'Directora RH',
    area: 'Talento',
    whatsapp: '+52 55 0000 0002',
  });

  db.users.set('user_leader_1', {
    id: 'user_leader_1',
    company_id: 'comp_acme',
    role: 'leader',
    email: 'carlos.lider@acme.example',
    name: 'Carlos Mendoza',
    status: 'active',
    account_classification: 'production',
    position: 'Gerente de Planta',
    area: 'Operaciones',
    whatsapp: '+52 55 1111 2222',
  });

  db.users.set('user_leader_2', {
    id: 'user_leader_2',
    company_id: 'comp_other',
    role: 'leader',
    email: 'ana.lider@beta.example',
    name: 'Ana Torres',
    status: 'active',
    account_classification: 'production',
    position: 'Jefa de Turno',
    area: 'Logística',
    whatsapp: '+52 55 3333 4444',
  });

  db.users.set('user_qa_leader', {
    id: 'user_qa_leader',
    company_id: 'comp_qa_test',
    role: 'leader',
    email: 'laura.qa@prueba-lidacta.local',
    name: 'Laura Méndez (Líder QA)',
    status: 'active',
    account_classification: 'internal_test',
    position: 'Líder QA',
    area: 'QA',
    whatsapp: null,
  });

  const addSession = (token: string, userId: string, companyId: string) => {
    db.sessions.set(`sess_${userId}`, {
      id: `sess_${userId}`,
      user_id: userId,
      company_id: companyId,
      token_hash: sha256Hex(token),
      expires_at: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
      absolute_expires_at: new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString(),
      revoked_at: null,
      last_seen_at: baseIso,
    });
  };

  addSession('tok_admin', 'user_admin', 'comp_acme');
  addSession('tok_hr', 'user_hr_acme', 'comp_acme');
  addSession('tok_leader_1', 'user_leader_1', 'comp_acme');
  addSession('tok_leader_2', 'user_leader_2', 'comp_other');

  return { db, executor: db.createExecutor() };
}

test('Stage 5 Cron endpoint: exige GET y CRON_SECRET con constant-time auth', async () => {
  const now = new Date('2026-12-17T16:00:00.000Z');
  const { executor } = seedFixture(now);
  const env = { CRON_SECRET: 'super_secret_cron_staging_token' } as unknown as NodeJS.ProcessEnv;

  // 1. POST rechazado con 405
  {
    const { res, state } = createMockRes();
    await handleV2CronStage5Followups(
      { method: 'POST', headers: { authorization: 'Bearer super_secret_cron_staging_token' } },
      res,
      executor,
      now,
      { env }
    );
    assert.equal(state.statusCode, 405);
    assert.equal(state.body.error, 'METHOD_NOT_ALLOWED');
  }

  // 2. Sin CRON_SECRET configurado -> 500 fail-closed
  {
    const { res, state } = createMockRes();
    await handleV2CronStage5Followups(
      { method: 'GET', headers: { authorization: 'Bearer anything' } },
      res,
      executor,
      now,
      { env: {} as NodeJS.ProcessEnv }
    );
    assert.equal(state.statusCode, 500);
    assert.equal(state.body.error, 'CRON_SECRET_NOT_CONFIGURED');
  }

  // 3. Sin header Authorization o token incorrecto -> 401
  for (const authHeader of [undefined, 'Basic abc', 'Bearer wrong_secret']) {
    const { res, state } = createMockRes();
    await handleV2CronStage5Followups(
      { method: 'GET', headers: authHeader ? { authorization: authHeader } : {} },
      res,
      executor,
      now,
      { env }
    );
    assert.equal(state.statusCode, 401);
    assert.equal(state.body.error, 'UNAUTHORIZED_CRON');
  }

  // 4. Token válido -> 200
  {
    const { res, state } = createMockRes();
    await handleV2CronStage5Followups(
      { method: 'GET', headers: { authorization: 'Bearer super_secret_cron_staging_token' } },
      res,
      executor,
      now,
      { env }
    );
    assert.equal(state.statusCode, 200);
    assert.equal(state.body.success, true);
    assert.equal(state.body.processedTrackers, 0);
  }
});

test('Stage 5 API RBAC & CSRF: hr bloqueado, líder solo su propio caso en sync, admin exclusivo en run', async () => {
  const now = new Date('2026-12-17T16:00:00.000Z');
  const { db, executor } = seedFixture(now);

  // 1. CSRF faltante -> 403
  {
    const { res, state } = createMockRes();
    const req = createSessionReq({
      sessionToken: 'tok_leader_1',
      csrfToken: '',
      body: { action: 'sync', mentorshipId: 'ment_1', currentStage: 5 },
    });
    await handleV2Stage5Followups(req, res, executor, now);
    assert.equal(state.statusCode, 403);
  }

  // 2. HR bloqueado en sync y run -> 403
  for (const action of ['sync', 'run']) {
    const { res, state } = createMockRes();
    const req = createSessionReq({
      sessionToken: 'tok_hr',
      body: { action, mentorshipId: 'ment_1', currentStage: 5 },
    });
    await handleV2Stage5Followups(req, res, executor, now);
    assert.equal(state.statusCode, 403);
    assert.equal(state.body.error, 'FORBIDDEN_ROLE');
  }

  // 3. Líder intentando spoofing de otro leaderId -> 403
  {
    const { res, state } = createMockRes();
    const req = createSessionReq({
      sessionToken: 'tok_leader_1',
      body: {
        action: 'sync',
        mentorshipId: 'ment_cross',
        leaderId: 'user_leader_2',
        companyId: 'comp_other',
        currentStage: 5,
      },
    });
    await handleV2Stage5Followups(req, res, executor, now);
    assert.equal(state.statusCode, 403);
  }

  // 4. Líder intentando disparar action: 'run' -> 403
  {
    const { res, state } = createMockRes();
    const req = createSessionReq({
      sessionToken: 'tok_leader_1',
      body: { action: 'run' },
    });
    await handleV2Stage5Followups(req, res, executor, now);
    assert.equal(state.statusCode, 403);
  }

  // 5. Líder sincronizando su propio caso -> 200 y persistido en PostgreSQL
  {
    const { res, state } = createMockRes();
    const req = createSessionReq({
      sessionToken: 'tok_leader_1',
      body: {
        action: 'sync',
        mentorshipId: 'ment_acme_1',
        leaderId: 'user_leader_1',
        companyId: 'comp_acme',
        currentStage: 5,
        challengeTitle: 'Conversación de desempeño',
        stage5EnteredAt: '2026-12-10T10:00:00.000Z',
        lastActiveAt: '2026-12-16T10:00:00.000Z',
        actionPlan: { what: 'Dar feedback claro 1:1', when: 'Jueves 10:00' },
      },
    });
    await handleV2Stage5Followups(req, res, executor, now);
    assert.equal(state.statusCode, 200);
    assert.equal(state.body.synced, true);
    assert.equal(db.trackers.size, 1);
  }

  // 6. Admin puede ejecutar action: 'run' -> 200
  {
    const sentPayloads: Array<{ to: string[]; idempotencyKey?: string }> = [];
    const mockResend: Stage5EmailSenderClient = {
      emails: {
        async send(payload, opts) {
          sentPayloads.push({ to: payload.to, idempotencyKey: opts?.idempotencyKey });
          return { data: { id: `re_${sentPayloads.length}` }, error: null };
        },
      },
    };
    const { res, state } = createMockRes();
    const req = createSessionReq({
      sessionToken: 'tok_admin',
      body: { action: 'run' },
    });
    await handleV2Stage5Followups(req, res, executor, now, {
      resendClient: mockResend,
    });
    assert.equal(state.statusCode, 200);
    assert.equal(state.body.success, true);
    // Han pasado 7 días desde stage5EnteredAt (48h y 5d vencen), pero solo 1 día desde lastActiveAt (Día 8 NO debe dispararse!)
    assert.equal(state.body.sent48h, 1);
    assert.equal(state.body.sent5d, 1);
    assert.equal(state.body.sentAdminAlert, 0);
    assert.equal(state.body.exhaustedFailed, 0);
    assert.equal(sentPayloads.length, 2);
  }
});

test('Integridad de sync: admin sincroniza otros líderes, líder no accede mentorías ajenas y challengeTitle normaliza', async () => {
  const now = new Date('2026-12-20T12:00:00.000Z');
  const { db, executor } = seedFixture(now);

  // 1. Admin puede sincronizar un caso autorizado perteneciente a user_leader_2 (con challengeTitle en blanco -> fallback)
  {
    const { res, state } = createMockRes();
    const req = createSessionReq({
      sessionToken: 'tok_admin',
      body: {
        action: 'sync',
        mentorshipId: 'ment_beta_owned_by_leader2',
        leaderId: 'user_leader_2',
        companyId: 'comp_other',
        currentStage: 5,
        challengeTitle: '   \n\t  ',
        stage5EnteredAt: '2026-12-18T10:00:00.000Z',
        lastActiveAt: '2026-12-19T10:00:00.000Z',
      },
    });
    await handleV2Stage5Followups(req, res, executor, now);
    assert.equal(state.statusCode, 200);
    assert.equal(state.body.synced, true);
    const saved = db.trackers.get('ment_beta_owned_by_leader2')!;
    assert.equal(saved.leader_id, 'user_leader_2');
    assert.equal(saved.company_id, 'comp_other');
    assert.equal(saved.challenge_title, 'Desafío de Liderazgo en Acción');
  }

  // 2. Admin enviando leaderId distinto al dueño real de esa mentoría -> 403
  {
    const { res, state } = createMockRes();
    const req = createSessionReq({
      sessionToken: 'tok_admin',
      body: {
        action: 'sync',
        mentorshipId: 'ment_beta_owned_by_leader2',
        leaderId: 'user_leader_1',
        companyId: 'comp_acme',
        currentStage: 6,
      },
    });
    await handleV2Stage5Followups(req, res, executor, now);
    assert.equal(state.statusCode, 403);
    assert.equal(state.body.error, 'FORBIDDEN_IDENTITY_MISMATCH');
  }

  // 3. Líder 1 intentando consultar/modificar la mentoría existente de Líder 2 (sin pasar leaderId en payload) -> 403
  {
    const { res, state } = createMockRes();
    const req = createSessionReq({
      sessionToken: 'tok_leader_1',
      body: {
        action: 'sync',
        mentorshipId: 'ment_beta_owned_by_leader2',
        currentStage: 6,
        lastActiveAt: '2026-12-20T12:00:00.000Z',
      },
    });
    await handleV2Stage5Followups(req, res, executor, now);
    assert.equal(state.statusCode, 403);
    assert.equal(state.body.error, 'FORBIDDEN_IDENTITY_MISMATCH');
    assert.equal(state.body.tracker, undefined);
    // Verifica que la mentoría de Líder 2 no sufrió mutación
    const unchanged = db.trackers.get('ment_beta_owned_by_leader2')!;
    assert.equal(unchanged.current_stage, 5);
    assert.equal(unchanged.last_active_at, '2026-12-19T10:00:00.000Z');
  }
});

test('Regla estricta del Día 8 y umbrales 48h / 5d', () => {
  const now = new Date('2026-12-20T12:00:00.000Z');
  const dayMs = 24 * 60 * 60 * 1000;
  const hourMs = 60 * 60 * 1000;

  // 1. 47h desde ingreso -> nada vence
  assert.deepEqual(
    evaluateStage5DueEventTypes(
      {
        currentStage: 5,
        stage5EnteredAt: new Date(now.getTime() - 47 * hourMs).toISOString(),
        lastActiveAt: new Date(now.getTime() - 47 * hourMs).toISOString(),
        actionPlanCompleted: false,
        completedStage5At: null,
        isTestSession: false,
      },
      now
    ),
    []
  );

  // 2. 48h exactas desde ingreso -> solo stage5_48h
  assert.deepEqual(
    evaluateStage5DueEventTypes(
      {
        currentStage: 5,
        stage5EnteredAt: new Date(now.getTime() - 48 * hourMs).toISOString(),
        lastActiveAt: new Date(now.getTime() - 48 * hourMs).toISOString(),
        actionPlanCompleted: false,
        completedStage5At: null,
        isTestSession: false,
      },
      now
    ),
    ['stage5_48h']
  );

  // 3. 10 días desde stage5EnteredAt, PERO líder tuvo actividad hace 2 días -> 48h y 5d sí, Día 8 NO
  assert.deepEqual(
    evaluateStage5DueEventTypes(
      {
        currentStage: 5,
        stage5EnteredAt: new Date(now.getTime() - 10 * dayMs).toISOString(),
        lastActiveAt: new Date(now.getTime() - 2 * dayMs).toISOString(),
        actionPlanCompleted: false,
        completedStage5At: null,
        isTestSession: false,
      },
      now
    ),
    ['stage5_48h', 'stage5_5d']
  );

  // 4. 9 días sin actividad, PERO ya reportó conclusión del plan -> Día 8 NO
  assert.deepEqual(
    evaluateStage5DueEventTypes(
      {
        currentStage: 5,
        stage5EnteredAt: new Date(now.getTime() - 10 * dayMs).toISOString(),
        lastActiveAt: new Date(now.getTime() - 9 * dayMs).toISOString(),
        actionPlanCompleted: true,
        completedStage5At: null,
        isTestSession: false,
      },
      now
    ),
    ['stage5_48h', 'stage5_5d']
  );

  // 5. 9 días sin actividad, PERO ya salió de Etapa 5 (Etapa 6 / completedStage5At) -> nada en Etapa 5
  assert.deepEqual(
    evaluateStage5DueEventTypes(
      {
        currentStage: 6,
        stage5EnteredAt: new Date(now.getTime() - 10 * dayMs).toISOString(),
        lastActiveAt: new Date(now.getTime() - 9 * dayMs).toISOString(),
        actionPlanCompleted: false,
        completedStage5At: new Date(now.getTime() - 1 * dayMs).toISOString(),
        isTestSession: false,
      },
      now
    ),
    []
  );

  // 6. Todas las 4 condiciones de Día 8 cumplidas -> dispara stage5_48h, stage5_5d y stage5_inactivity_admin
  assert.deepEqual(
    evaluateStage5DueEventTypes(
      {
        currentStage: 5,
        stage5EnteredAt: new Date(now.getTime() - 9 * dayMs).toISOString(),
        lastActiveAt: new Date(now.getTime() - 8 * dayMs).toISOString(),
        actionPlanCompleted: false,
        completedStage5At: null,
        isTestSession: false,
      },
      now
    ),
    ['stage5_48h', 'stage5_5d', 'stage5_inactivity_admin']
  );
});

test('Sincronización monotónica protege last_active_at reciente y etapa avanzada contra payloads atrasados', async () => {
  const now = new Date('2026-12-20T12:00:00.000Z');
  const { db, executor } = seedFixture(now);

  // Primer sync: entró hace 9 días, pero estuvo activo hace 1 día
  await handleV2Stage5Followups(
    createSessionReq({
      sessionToken: 'tok_leader_1',
      body: {
        action: 'sync',
        mentorshipId: 'ment_mono',
        leaderId: 'user_leader_1',
        companyId: 'comp_acme',
        currentStage: 5,
        stage5EnteredAt: '2026-12-11T12:00:00.000Z',
        lastActiveAt: '2026-12-19T12:00:00.000Z',
      },
    }),
    createMockRes().res,
    executor,
    now
  );

  // Segundo sync atrasado intenta enviar lastActiveAt de hace 9 días -> no debe retroceder
  await handleV2Stage5Followups(
    createSessionReq({
      sessionToken: 'tok_leader_1',
      body: {
        action: 'sync',
        mentorshipId: 'ment_mono',
        leaderId: 'user_leader_1',
        companyId: 'comp_acme',
        currentStage: 5,
        stage5EnteredAt: '2026-12-12T12:00:00.000Z',
        lastActiveAt: '2026-12-11T12:00:00.000Z',
      },
    }),
    createMockRes().res,
    executor,
    now
  );

  const tracker = db.trackers.get('ment_mono')!;
  assert.equal(tracker.stage5_entered_at, '2026-12-11T12:00:00.000Z');
  assert.equal(tracker.last_active_at, '2026-12-19T12:00:00.000Z');
});

test('Exclusión estricta QA: ment_qa_, isTestSession, user_qa_leader, @prueba-lidacta.local e is_test_company nunca envían correos', async () => {
  const now = new Date('2026-12-20T12:00:00.000Z');
  const { db, executor } = seedFixture(now);

  // Sync con isTestSession=true o ment_qa_ debe ignorarse
  for (const body of [
    { action: 'sync', mentorshipId: 'ment_qa_123', currentStage: 5, isTestSession: false },
    { action: 'sync', mentorshipId: 'ment_norm', currentStage: 5, isTestSession: true },
    {
      action: 'sync',
      mentorshipId: 'ment_qa_user',
      leaderId: 'user_qa_leader',
      companyId: 'comp_qa_test',
      currentStage: 5,
    },
  ]) {
    const { res, state } = createMockRes();
    await handleV2Stage5Followups(
      createSessionReq({ sessionToken: 'tok_admin', body }),
      res,
      executor,
      now
    );
    assert.equal(state.statusCode, 200);
    assert.equal(state.body.skippedQa, true);
  }

  // Incluso si un registro QA llegara a existir en tabla, listEligibleStage5TrackersTx lo excluye
  db.trackers.set('ment_qa_direct', {
    mentorship_id: 'ment_qa_direct',
    leader_id: 'user_qa_leader',
    company_id: 'comp_qa_test',
    current_stage: 5,
    challenge_title: 'Caso QA',
    action_plan: {},
    stage5_entered_at: '2026-12-01T00:00:00.000Z',
    last_active_at: '2026-12-01T00:00:00.000Z',
    action_plan_completed: false,
    action_plan_completed_at: null,
    completed_stage5_at: null,
    is_test_session: false,
    created_at: now.toISOString(),
    updated_at: now.toISOString(),
  });

  let sendCalls = 0;
  const summary = await processStage5Followups({
    dbOverride: executor,
    now,
    resendClient: {
      emails: {
        async send() {
          sendCalls++;
          return { data: { id: 're_never' }, error: null };
        },
      },
    },
  });

  assert.equal(summary.processedTrackers, 0);
  assert.equal(sendCalls, 0);
});

test('Outbox idempotencia, concurrencia, lease expiry, fencing y tope de reintentos', async () => {
  const now = new Date('2026-12-20T12:00:00.000Z');
  const { db, executor } = seedFixture(now);

  // Tracker elegible a los 3 correos (9 días sin actividad)
  db.trackers.set('ment_due_all', {
    mentorship_id: 'ment_due_all',
    leader_id: 'user_leader_1',
    company_id: 'comp_acme',
    current_stage: 5,
    challenge_title: 'Delegación efectiva',
    action_plan: {
      what: 'Delegar seguimiento semanal',
      when: 'Lunes 9:00',
      withWhom: 'Supervisores',
      how: 'Checklist compartido',
      careReminders: 'Claridad de expectativas',
    },
    stage5_entered_at: '2026-12-10T12:00:00.000Z',
    last_active_at: '2026-12-11T12:00:00.000Z',
    action_plan_completed: false,
    action_plan_completed_at: null,
    completed_stage5_at: null,
    is_test_session: false,
    created_at: '2026-12-10T12:00:00.000Z',
    updated_at: '2026-12-11T12:00:00.000Z',
  });

  const sentLog: Array<{ to: string[]; subject: string; idempotencyKey?: string }> = [];
  const slowResend: Stage5EmailSenderClient = {
    emails: {
      async send(payload, opts) {
        await new Promise((r) => setTimeout(r, 20));
        sentLog.push({
          to: payload.to,
          subject: payload.subject,
          idempotencyKey: opts?.idempotencyKey,
        });
        return { data: { id: `resend_${sentLog.length}` }, error: null };
      },
    },
  };

  // 1. Dos ejecuciones simultáneas de Cron -> exactamente 3 envíos totales (48h, 5d, Día 8), cero duplicados
  const [runA, runB] = await Promise.all([
    processStage5Followups({ dbOverride: executor, resendClient: slowResend, now }),
    processStage5Followups({ dbOverride: executor, resendClient: slowResend, now }),
  ]);

  assert.equal(runA.sent48h + runB.sent48h, 1);
  assert.equal(runA.sent5d + runB.sent5d, 1);
  assert.equal(runA.sentAdminAlert + runB.sentAdminAlert, 1);
  assert.equal(sentLog.length, 3);
  assert.deepEqual(
    sentLog.map((s) => s.to[0]).sort(),
    ['carlos.lider@acme.example', 'carlos.lider@acme.example', ADMIN_OFFICIAL_EMAIL].sort()
  );
  for (const s of sentLog) {
    assert.ok(s.idempotencyKey?.startsWith('stage5:'));
  }

  // 2. Tercera ejecución inmediata -> 0 correos enviados
  const runC = await processStage5Followups({
    dbOverride: executor,
    resendClient: slowResend,
    now: new Date(now.getTime() + 60 * 60 * 1000),
  });
  assert.equal(runC.sent48h + runC.sent5d + runC.sentAdminAlert, 0);
  assert.equal(sentLog.length, 3);

  // 3. Recuperación de lease expirado con mismo event.id e idempotencyKey + tope de 5 intentos
  db.trackers.set('ment_lease', {
    mentorship_id: 'ment_lease',
    leader_id: 'user_leader_2',
    company_id: 'comp_other',
    current_stage: 5,
    challenge_title: 'Retroalimentación oportuna',
    action_plan: { what: 'Sesión 1:1' },
    stage5_entered_at: '2026-12-17T12:00:00.000Z', // Solo 48h vencido
    last_active_at: '2026-12-19T12:00:00.000Z',
    action_plan_completed: false,
    action_plan_completed_at: null,
    completed_stage5_at: null,
    is_test_session: false,
    created_at: '2026-12-17T12:00:00.000Z',
    updated_at: '2026-12-19T12:00:00.000Z',
  });

  // Simular fallo 1 -> deja en failed con attempts=1
  const failResend: Stage5EmailSenderClient = {
    emails: {
      async send() {
        return { data: null, error: { name: 'rate_limit', message: '429' } };
      },
    },
  };
  const failRun = await processStage5Followups({
    dbOverride: executor,
    resendClient: failResend,
    now,
  });
  assert.equal(failRun.failed, 1);

  const failedEvent = Array.from(db.events.values()).find(
    (e) => e.mentorship_id === 'ment_lease' && e.event_type === 'stage5_48h'
  )!;
  const originalEventId = failedEvent.id;

  // Simular trabajador colgado en 'sending' con lease vigente -> otro proceso lo omite
  failedEvent.status = 'sending';
  failedEvent.claim_token = 'worker_dead_token';
  failedEvent.lease_expires_at = new Date(
    now.getTime() + STAGE5_SENDING_LEASE_MS
  ).toISOString();

  const duringLease = await processStage5Followups({
    dbOverride: executor,
    resendClient: slowResend,
    now: new Date(now.getTime() + 60 * 1000),
  });
  assert.equal(duringLease.sent48h, 0);
  assert.equal(duringLease.skippedAlreadyClaimedOrSent, 4);
  assert.equal(failedEvent.attempts, 1);

  // Lease expirado -> reclama el MISMO event.id y MISMO idempotencyKey y envía 1 vez
  const afterLease = await processStage5Followups({
    dbOverride: executor,
    resendClient: slowResend,
    now: new Date(now.getTime() + STAGE5_SENDING_LEASE_MS + 1000),
  });
  assert.equal(afterLease.sent48h, 1);
  assert.equal(failedEvent.attempts, 2);
  assert.equal(failedEvent.status, 'sent');
  assert.equal(failedEvent.claim_token, null);
  assert.equal(sentLog[sentLog.length - 1].idempotencyKey, `stage5:${originalEventId}`);

  // Tope STAGE5_MAX_ATTEMPTS: si un evento falló 5 veces, no vuelve a intentarse
  db.trackers.set('ment_maxed', {
    mentorship_id: 'ment_maxed',
    leader_id: 'user_leader_2',
    company_id: 'comp_other',
    current_stage: 5,
    challenge_title: 'Caso con límite',
    action_plan: { what: 'Conversación' },
    stage5_entered_at: '2026-12-17T12:00:00.000Z',
    last_active_at: '2026-12-19T12:00:00.000Z',
    action_plan_completed: false,
    action_plan_completed_at: null,
    completed_stage5_at: null,
    is_test_session: false,
    created_at: '2026-12-17T12:00:00.000Z',
    updated_at: '2026-12-19T12:00:00.000Z',
  });
  for (let i = 0; i < STAGE5_MAX_ATTEMPTS + 2; i++) {
    await processStage5Followups({
      dbOverride: executor,
      resendClient: failResend,
      now,
    });
  }
  const maxedEvent = Array.from(db.events.values()).find(
    (e) => e.mentorship_id === 'ment_maxed'
  )!;
  assert.equal(maxedEvent.attempts, STAGE5_MAX_ATTEMPTS);
  assert.equal(maxedEvent.status, 'failed');

  // Corrida posterior: aunque no se reintenta (failed = 0), tanto Cron como Admin run reportan exhaustedFailed = 1
  const cronSummary = await processStage5Followups({
    dbOverride: executor,
    resendClient: slowResend,
    now,
  });
  assert.equal(cronSummary.failed, 0);
  assert.equal(cronSummary.exhaustedFailed, 1);
  assert.equal(maxedEvent.attempts, STAGE5_MAX_ATTEMPTS);

  const { res: adminRes, state: adminState } = createMockRes();
  await handleV2Stage5Followups(
    createSessionReq({ sessionToken: 'tok_admin', body: { action: 'run' } }),
    adminRes,
    executor,
    now,
    { resendClient: slowResend }
  );
  assert.equal(adminState.statusCode, 200);
  assert.equal(adminState.body.exhaustedFailed, 1);
});

test('Allowlist STAGE5_ALLOWED_TEST_COMPANY_IDS: parseo seguro y bloqueo estricto cuando falta o está vacía', async () => {
  assert.deepEqual(getAllowedStage5TestCompanyIds({}), []);
  assert.deepEqual(
    getAllowedStage5TestCompanyIds({ STAGE5_ALLOWED_TEST_COMPANY_IDS: '  , , ' }),
    []
  );
  assert.deepEqual(
    getAllowedStage5TestCompanyIds({
      STAGE5_ALLOWED_TEST_COMPANY_IDS: ' comp_empresa1_qa , comp_otra , comp_empresa1_qa , ',
    }),
    ['comp_empresa1_qa', 'comp_otra']
  );

  const now = new Date('2026-12-20T12:00:00.000Z');
  const { db, executor } = seedFixture(now);

  db.companies.set('comp_empresa1_qa', {
    id: 'comp_empresa1_qa',
    name: 'Empresa1 QA',
    status: 'active',
    is_test_company: true,
  });
  db.users.set('user_rodrigo_villa', {
    id: 'user_rodrigo_villa',
    company_id: 'comp_empresa1_qa',
    role: 'leader',
    email: 'rodrigo.villa@empresa1.example',
    name: 'Rodrigo Villa',
    status: 'active',
    account_classification: 'production',
    position: 'Gerente',
    area: 'Operaciones',
    whatsapp: '+52 55 1111 2222',
  });
  const addSession = (token: string, userId: string, companyId: string) => {
    db.sessions.set(`sess_${userId}`, {
      id: `sess_${userId}`,
      user_id: userId,
      company_id: companyId,
      token_hash: sha256Hex(token),
      expires_at: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
      absolute_expires_at: new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString(),
      revoked_at: null,
      last_seen_at: now.toISOString(),
    });
  };
  addSession('tok_rodrigo', 'user_rodrigo_villa', 'comp_empresa1_qa');

  // Sin variable o con variable vacía: empresa de prueba sigue bloqueada en sync y cron
  for (const env of [{}, { STAGE5_ALLOWED_TEST_COMPANY_IDS: '  ,  ' }]) {
    const { res, state } = createMockRes();
    await handleV2Stage5Followups(
      createSessionReq({
        sessionToken: 'tok_rodrigo',
        body: {
          action: 'sync',
          mentorshipId: 'ment_rodrigo_blocked',
          leaderId: 'user_rodrigo_villa',
          companyId: 'comp_empresa1_qa',
          currentStage: 5,
          stage5EnteredAt: '2026-12-17T10:00:00.000Z',
          lastActiveAt: '2026-12-17T10:00:00.000Z',
          actionPlan: { what: 'Plan prueba', when: 'Mañana' },
        },
      }),
      res,
      executor,
      now,
      { env }
    );
    assert.equal(state.statusCode, 200);
    assert.equal(state.body.synced, false);
    assert.equal(state.body.skippedQa, true);
  }
  assert.equal(db.trackers.size, 0);

  // Aunque existiera un tracker en BD, sin allowlist el procesador tampoco selecciona ni envía correos
  db.trackers.set('ment_rodrigo_direct', {
    mentorship_id: 'ment_rodrigo_direct',
    leader_id: 'user_rodrigo_villa',
    company_id: 'comp_empresa1_qa',
    current_stage: 5,
    challenge_title: 'Caso Empresa1 QA',
    action_plan: { what: 'Acción' },
    stage5_entered_at: '2026-12-10T00:00:00.000Z',
    last_active_at: '2026-12-10T00:00:00.000Z',
    action_plan_completed: false,
    action_plan_completed_at: null,
    completed_stage5_at: null,
    is_test_session: false,
    created_at: now.toISOString(),
    updated_at: now.toISOString(),
  });

  let sendCalls = 0;
  const summaryWithoutEnv = await processStage5Followups({
    dbOverride: executor,
    env: {},
    now,
    resendClient: {
      emails: {
        async send() {
          sendCalls++;
          return { data: { id: 're_never' }, error: null };
        },
      },
    },
  });
  assert.equal(summaryWithoutEnv.processedTrackers, 0);
  assert.equal(sendCalls, 0);
});

test('Allowlist STAGE5_ALLOWED_TEST_COMPANY_IDS: habilita Empresa1 QA (Rodrigo y futuros líderes) conservando exclusiones QA y reglas 48h/5d/Día 8', async () => {
  const now = new Date('2026-12-20T12:00:00.000Z');
  const { db, executor } = seedFixture(now);
  const stagingEnv: NodeJS.ProcessEnv = {
    STAGE5_ALLOWED_TEST_COMPANY_IDS: '  comp_empresa1_qa , ',
  };
  const addSession = (token: string, userId: string, companyId: string) => {
    db.sessions.set(`sess_${userId}`, {
      id: `sess_${userId}`,
      user_id: userId,
      company_id: companyId,
      token_hash: sha256Hex(token),
      expires_at: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
      absolute_expires_at: new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString(),
      revoked_at: null,
      last_seen_at: now.toISOString(),
    });
  };

  db.companies.set('comp_empresa1_qa', {
    id: 'comp_empresa1_qa',
    name: 'Empresa1 QA',
    status: 'active',
    is_test_company: true,
  });

  // 1) Rodrigo Villa (líder elegible)
  db.users.set('user_rodrigo_villa', {
    id: 'user_rodrigo_villa',
    company_id: 'comp_empresa1_qa',
    role: 'leader',
    email: 'rodrigo.villa@empresa1.example',
    name: 'Rodrigo Villa',
    status: 'active',
    account_classification: 'production',
    position: 'Gerente',
    area: 'Operaciones',
    whatsapp: '+52 55 1111 2222',
  });
  addSession('tok_rodrigo', 'user_rodrigo_villa', 'comp_empresa1_qa');

  // 2) Futuro líder elegible incorporado a Empresa1 QA
  db.users.set('user_futuro_empresa1', {
    id: 'user_futuro_empresa1',
    company_id: 'comp_empresa1_qa',
    role: 'leader',
    email: 'nuevo.lider@empresa1.example',
    name: 'Sofía Nueva',
    status: 'active',
    account_classification: 'production',
    position: 'Supervisora',
    area: 'Calidad',
    whatsapp: '+52 55 3333 4444',
  });
  addSession('tok_futuro', 'user_futuro_empresa1', 'comp_empresa1_qa');

  // 3) Usuarios no elegibles dentro de Empresa1 QA (deben seguir bloqueados)
  db.users.set('user_empresa1_qa_class', {
    id: 'user_empresa1_qa_class',
    company_id: 'comp_empresa1_qa',
    role: 'leader',
    email: 'qa.interno@empresa1.example',
    name: 'Líder QA Clasificación',
    status: 'active',
    account_classification: 'qa',
    position: 'QA',
    area: 'QA',
    whatsapp: null,
  });
  addSession('tok_empresa1_qa_class', 'user_empresa1_qa_class', 'comp_empresa1_qa');

  db.users.set('user_empresa1_local_domain', {
    id: 'user_empresa1_local_domain',
    company_id: 'comp_empresa1_qa',
    role: 'leader',
    email: 'tecnico@prueba-lidacta.local',
    name: 'Técnico Local',
    status: 'active',
    account_classification: 'production',
    position: 'Líder',
    area: 'QA',
    whatsapp: null,
  });
  addSession('tok_empresa1_local_domain', 'user_empresa1_local_domain', 'comp_empresa1_qa');

  db.users.set('user_empresa1_inactive', {
    id: 'user_empresa1_inactive',
    company_id: 'comp_empresa1_qa',
    role: 'leader',
    email: 'inactivo@empresa1.example',
    name: 'Líder Inactivo',
    status: 'inactive',
    account_classification: 'production',
    position: 'Líder',
    area: 'Operaciones',
    whatsapp: null,
  });
  addSession('tok_empresa1_inactive', 'user_empresa1_inactive', 'comp_empresa1_qa');

  // 4) Líder de OTRA empresa de prueba NO incluida en la allowlist (comp_qa_test)
  db.users.set('user_other_test_company', {
    id: 'user_other_test_company',
    company_id: 'comp_qa_test',
    role: 'leader',
    email: 'otro.test@otra.example',
    name: 'Líder Otra Test',
    status: 'active',
    account_classification: 'production',
    position: 'Líder',
    area: 'Ventas',
    whatsapp: null,
  });
  addSession('tok_other_test_company', 'user_other_test_company', 'comp_qa_test');

  // Rodrigo Villa (solo 48h transcurridas desde stage5EnteredAt, sin llegar a 5d/Día 8)
  const entered52hAgo = new Date(now.getTime() - (STAGE5_48H_MS + 4 * 60 * 60 * 1000)).toISOString();
  const { res: rRes, state: rState } = createMockRes();
  await handleV2Stage5Followups(
    createSessionReq({
      sessionToken: 'tok_rodrigo',
      body: {
        action: 'sync',
        mentorshipId: 'ment_rodrigo_1',
        leaderId: 'user_rodrigo_villa',
        companyId: 'comp_empresa1_qa',
        currentStage: 5,
        challengeTitle: 'Delegación efectiva',
        stage5EnteredAt: entered52hAgo,
        lastActiveAt: entered52hAgo,
        actionPlan: { what: 'Reunión 1:1', when: 'Lunes' },
      },
    }),
    rRes,
    executor,
    now,
    { env: stagingEnv }
  );
  assert.equal(rState.statusCode, 200);
  assert.equal(rState.body.synced, true);
  assert.ok(db.trackers.has('ment_rodrigo_1'));

  // Futuro líder de Empresa1 QA (>= 8 días inactivo y sin concluir plan -> 48h, 5d y Día 8)
  const entered9dAgo = new Date(now.getTime() - (STAGE5_DAY8_MS + 24 * 60 * 60 * 1000)).toISOString();
  const { res: fRes, state: fState } = createMockRes();
  await handleV2Stage5Followups(
    createSessionReq({
      sessionToken: 'tok_futuro',
      body: {
        action: 'sync',
        mentorshipId: 'ment_futuro_1',
        leaderId: 'user_futuro_empresa1',
        companyId: 'comp_empresa1_qa',
        currentStage: 5,
        challengeTitle: 'Feedback oportuno',
        stage5EnteredAt: entered9dAgo,
        lastActiveAt: entered9dAgo,
        actionPlan: { what: 'Sesión de feedback', when: 'Viernes' },
        actionPlanCompleted: false,
      },
    }),
    fRes,
    executor,
    now,
    { env: stagingEnv }
  );
  assert.equal(fState.statusCode, 200);
  assert.equal(fState.body.synced, true);
  assert.ok(db.trackers.has('ment_futuro_1'));

  // Todas las exclusiones QA deben seguir bloqueadas incluso con Empresa1 QA autorizada
  const blockedSyncCases = [
    {
      token: 'tok_rodrigo',
      body: {
        action: 'sync',
        mentorshipId: 'ment_rodrigo_test_flag',
        leaderId: 'user_rodrigo_villa',
        companyId: 'comp_empresa1_qa',
        currentStage: 5,
        isTestSession: true,
      },
    },
    {
      token: 'tok_rodrigo',
      body: {
        action: 'sync',
        mentorshipId: 'ment_qa_rodrigo',
        leaderId: 'user_rodrigo_villa',
        companyId: 'comp_empresa1_qa',
        currentStage: 5,
      },
    },
    {
      token: 'tok_admin',
      body: {
        action: 'sync',
        mentorshipId: 'ment_qa_admin_user',
        leaderId: 'user_qa_leader',
        companyId: 'comp_qa_test',
        currentStage: 5,
      },
    },
    {
      token: 'tok_empresa1_qa_class',
      body: {
        action: 'sync',
        mentorshipId: 'ment_qa_class',
        leaderId: 'user_empresa1_qa_class',
        companyId: 'comp_empresa1_qa',
        currentStage: 5,
      },
    },
    {
      token: 'tok_empresa1_local_domain',
      body: {
        action: 'sync',
        mentorshipId: 'ment_local_domain',
        leaderId: 'user_empresa1_local_domain',
        companyId: 'comp_empresa1_qa',
        currentStage: 5,
      },
    },
    {
      token: 'tok_admin',
      body: {
        action: 'sync',
        mentorshipId: 'ment_inactive_user',
        leaderId: 'user_empresa1_inactive',
        companyId: 'comp_empresa1_qa',
        currentStage: 5,
      },
    },
    {
      token: 'tok_other_test_company',
      body: {
        action: 'sync',
        mentorshipId: 'ment_other_test_comp',
        leaderId: 'user_other_test_company',
        companyId: 'comp_qa_test',
        currentStage: 5,
      },
    },
  ];

  for (const item of blockedSyncCases) {
    const { res, state } = createMockRes();
    await handleV2Stage5Followups(
      createSessionReq({ sessionToken: item.token, body: item.body }),
      res,
      executor,
      now,
      { env: stagingEnv }
    );
    assert.equal(state.statusCode, 200, `Expected 200 for ${item.body.mentorshipId}`);
    assert.equal(state.body.synced, false);
    assert.equal(state.body.skippedQa, true);
  }

  // Registro directo en BD para verificar que el cron también excluye QA/inactivos/otra empresa de prueba
  for (const blockedTracker of [
    {
      mentorship_id: 'ment_other_test_direct',
      leader_id: 'user_other_test_company',
      company_id: 'comp_qa_test',
      is_test_session: false,
    },
    {
      mentorship_id: 'ment_qa_empresa1_direct',
      leader_id: 'user_rodrigo_villa',
      company_id: 'comp_empresa1_qa',
      is_test_session: false,
    },
    {
      mentorship_id: 'ment_empresa1_is_test_direct',
      leader_id: 'user_rodrigo_villa',
      company_id: 'comp_empresa1_qa',
      is_test_session: true,
    },
    {
      mentorship_id: 'ment_empresa1_qa_class_direct',
      leader_id: 'user_empresa1_qa_class',
      company_id: 'comp_empresa1_qa',
      is_test_session: false,
    },
    {
      mentorship_id: 'ment_empresa1_local_domain_direct',
      leader_id: 'user_empresa1_local_domain',
      company_id: 'comp_empresa1_qa',
      is_test_session: false,
    },
    {
      mentorship_id: 'ment_empresa1_inactive_direct',
      leader_id: 'user_empresa1_inactive',
      company_id: 'comp_empresa1_qa',
      is_test_session: false,
    },
  ]) {
    db.trackers.set(blockedTracker.mentorship_id, {
      mentorship_id: blockedTracker.mentorship_id,
      leader_id: blockedTracker.leader_id,
      company_id: blockedTracker.company_id,
      current_stage: 5,
      challenge_title: 'Caso excluido',
      action_plan: { what: 'Bloqueado' },
      stage5_entered_at: entered9dAgo,
      last_active_at: entered9dAgo,
      action_plan_completed: false,
      action_plan_completed_at: null,
      completed_stage5_at: null,
      is_test_session: blockedTracker.is_test_session,
      created_at: now.toISOString(),
      updated_at: now.toISOString(),
    });
  }

  // Verificación de umbrales exactos de 48h, 5d y Día 8
  assert.deepEqual(
    evaluateStage5DueEventTypes(
      {
        currentStage: 5,
        stage5EnteredAt: new Date(now.getTime() - STAGE5_48H_MS).toISOString(),
        lastActiveAt: new Date(now.getTime() - STAGE5_48H_MS).toISOString(),
        actionPlanCompleted: false,
        completedStage5At: null,
        isTestSession: false,
      },
      now
    ),
    ['stage5_48h']
  );
  assert.deepEqual(
    evaluateStage5DueEventTypes(
      {
        currentStage: 5,
        stage5EnteredAt: new Date(now.getTime() - STAGE5_5D_MS).toISOString(),
        lastActiveAt: new Date(now.getTime() - STAGE5_5D_MS).toISOString(),
        actionPlanCompleted: false,
        completedStage5At: null,
        isTestSession: false,
      },
      now
    ),
    ['stage5_48h', 'stage5_5d']
  );
  assert.deepEqual(
    evaluateStage5DueEventTypes(
      {
        currentStage: 5,
        stage5EnteredAt: new Date(now.getTime() - STAGE5_DAY8_MS).toISOString(),
        lastActiveAt: new Date(now.getTime() - STAGE5_DAY8_MS).toISOString(),
        actionPlanCompleted: true,
        completedStage5At: null,
        isTestSession: false,
      },
      now
    ),
    ['stage5_48h', 'stage5_5d']
  );

  // Ejecutar cron con STAGE5_ALLOWED_TEST_COMPANY_IDS=comp_empresa1_qa
  const sentEmails: Array<{ to: string[]; subject: string }> = [];
  const cronSummary = await processStage5Followups({
    dbOverride: executor,
    env: stagingEnv,
    now,
    resendClient: {
      emails: {
        async send(payload) {
          sentEmails.push({ to: payload.to, subject: payload.subject });
          return { data: { id: `re_allow_${sentEmails.length}` }, error: null };
        },
      },
    },
  });

  // Solo los 2 trackers de Empresa1 QA son procesados:
  // - Rodrigo (52h): 48h (1 correo)
  // - Sofía (9d): 48h + 5d + Día 8 admin (3 correos)
  assert.equal(cronSummary.processedTrackers, 2);
  assert.equal(cronSummary.eligibleEvents, 4);
  assert.equal(cronSummary.sent48h, 2);
  assert.equal(cronSummary.sent5d, 1);
  assert.equal(cronSummary.sentAdminAlert, 1);
  assert.equal(cronSummary.failed, 0);
  assert.deepEqual(
    sentEmails.map((e) => e.to[0]),
    [
      'nuevo.lider@empresa1.example',
      'nuevo.lider@empresa1.example',
      ADMIN_OFFICIAL_EMAIL,
      'rodrigo.villa@empresa1.example',
    ]
  );
});

