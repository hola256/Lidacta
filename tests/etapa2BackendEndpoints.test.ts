import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClearSessionCookieHeaders,
  CSRF_COOKIE_NAME,
  LOGIN_LOCKOUT_DURATION_MS,
  PASSWORD_RESET_TTL_MS,
  SESSION_ABSOLUTE_MAX_MS,
  SESSION_COOKIE_NAME,
  SESSION_DURATION_MS,
  SESSION_RENEWAL_INTERVAL_MS,
  sha256Hex,
} from '../api/_db/auth';
import {
  handleV2Auth,
  handleV2Companies,
  handleV2Consents,
  handleV2Invitations,
  handleV2Users,
  type HttpHandlerRequest,
  type HttpHandlerResponse,
} from '../api/_db/httpHandlers';
import { INVITATION_TTL_MS } from '../api/_db/invitations';
import {
  checkArgon2idRuntimeCompatibility,
  hashPasswordArgon2id,
  hashPasswordScryptFallback,
  verifyPasswordHash,
} from '../api/_db/password';
import type {
  AccountClassification,
  DbQueryExecutor,
  DbQueryResult,
  EntityStatus,
  HrConsentStatus,
  InvitationStatus,
  PersonalConsentPurpose,
  PersonalConsentStatus,
  UserRole,
} from '../api/_db/types';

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
  password_hash: string | null;
  position: string | null;
  area: string | null;
  is_profile_completed: boolean;
  birth_date: string | null;
  whatsapp: string | null;
  created_at: string;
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
  created_at: string;
}

interface MemResetToken {
  id: string;
  user_id: string;
  token_hash: string;
  expires_at: string;
  used_at: string | null;
  created_at: string;
}

interface MemAttempt {
  identifier_hash: string;
  failed_count: number;
  first_failed_at: string | null;
  locked_until: string | null;
  updated_at: string;
}

interface MemHrSummary {
  id: string;
  mentorship_id: string;
  user_id: string;
  company_id: string;
  area_key: string | null;
  mentorship_title: string | null;
  action_plan_summary: Record<string, unknown> | null;
  learning_summary: string | null;
  consent_status: HrConsentStatus;
  consent_version: number;
  consented_at: string | null;
  revoked_at: string | null;
  updated_at: string;
}

interface MemPersonalConsent {
  user_id: string;
  purpose: PersonalConsentPurpose;
  status: PersonalConsentStatus;
  consent_version: number;
  legal_notice_version: string;
  granted_at: string | null;
  revoked_at: string | null;
  updated_at: string;
}

/**
 * Simulador transaccional en memoria con serializacion real de transacciones (mutex)
 * para probar concurrencia FOR UPDATE y rollbacks sin conectar Supabase.
 */
class InMemoryDbSimulator {
  public companies = new Map<string, MemCompany>();
  public users = new Map<string, MemUser>();
  public invitations = new Map<string, MemInvitation>();
  public sessions = new Map<string, MemSession>();
  public resetTokens = new Map<string, MemResetToken>();
  public attempts = new Map<string, MemAttempt>();
  public hrSummaries = new Map<string, MemHrSummary>();
  public personalConsents = new Map<string, MemPersonalConsent>();
  public consentEvents: Array<Record<string, unknown>> = [];
  public quotaAuditLogs: Array<Record<string, unknown>> = [];
  public hrAccessAuditLogs: Array<Record<string, unknown>> = [];

  private txTail: Promise<void> = Promise.resolve();
  private releaseCurrentTx: (() => void) | null = null;
  private idSeq = 1;

  private nextUuid(_prefix: string): string {
    this.idSeq += 1;
    return `00000000-0000-4000-8000-${String(this.idSeq).padStart(12, '0')}`;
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
          db.txTail = new Promise<void>((res) => {
            release = res;
          });
          await prev;
          db.releaseCurrentTx = release;
          return { rows: [], rowCount: 0 };
        }
        if (cleanSql === 'COMMIT' || cleanSql === 'ROLLBACK') {
          const rel = db.releaseCurrentTx;
          db.releaseCurrentTx = null;
          rel?.();
          return { rows: [], rowCount: 0 };
        }

        // Companies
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
          db.quotaAuditLogs.push({
            company_id: params[0],
            changed_by_user_id: params[1],
            previous_leader_limit: params[2],
            new_leader_limit: params[3],
            previous_hr_limit: params[4],
            new_hr_limit: params[5],
            reason: params[6],
          });
          return { rows: [], rowCount: 1 };
        }

        // Auth login attempts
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

        // Users lookup for login / reset / directory / seats / deactivation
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
        if (cleanSql.startsWith('SELECT id, company_id, role, email, name, status, account_classification, position, area, is_profile_completed FROM users WHERE id = $1 AND company_id = $2')) {
          const u = db.users.get(String(params[0]));
          const match = u && u.company_id === String(params[1]) ? [{ ...u }] : [];
          return { rows: match as unknown as Row[], rowCount: match.length };
        }
        if (cleanSql.startsWith('SELECT id, company_id, role, email, name, status, account_classification, position, area, is_profile_completed FROM users WHERE company_id = $1')) {
          const rows = Array.from(db.users.values())
            .filter((u) => u.company_id === String(params[0]))
            .map((u) => ({ ...u }));
          return { rows: rows as unknown as Row[], rowCount: rows.length };
        }
        if (cleanSql.startsWith('SELECT id, company_id, role, email, name, status, account_classification FROM users WHERE id = $1 FOR UPDATE')) {
          const u = db.users.get(String(params[0]));
          return { rows: u ? ([{ ...u }] as unknown as Row[]) : [], rowCount: u ? 1 : 0 };
        }
        if (cleanSql.startsWith('SELECT birth_date, whatsapp, company_id FROM users WHERE id = $1')) {
          const u = db.users.get(String(params[0]));
          return {
            rows: u ? ([{ birth_date: u.birth_date, whatsapp: u.whatsapp, company_id: u.company_id }] as unknown as Row[]) : [],
            rowCount: u ? 1 : 0,
          };
        }
        if (cleanSql.startsWith('INSERT INTO users')) {
          const newUser: MemUser = {
            id: String(params[0]),
            company_id: String(params[1]),
            role: params[2] as UserRole,
            email: String(params[3]),
            name: String(params[4]),
            status: 'active',
            account_classification: 'production',
            password_hash: String(params[5]),
            position: null,
            area: null,
            is_profile_completed: false,
            birth_date: null,
            whatsapp: null,
            created_at: String(params[6]),
            updated_at: String(params[6]),
          };
          db.users.set(newUser.id, newUser);
          return { rows: [], rowCount: 1 };
        }
        if (cleanSql.startsWith('UPDATE users SET password_hash = $2')) {
          const u = db.users.get(String(params[0]));
          if (!u || u.status !== 'active') return { rows: [], rowCount: 0 };
          u.password_hash = String(params[1]);
          u.updated_at = String(params[2]);
          return { rows: [{ email: u.email } as unknown as Row], rowCount: 1 };
        }
        if (cleanSql.startsWith("UPDATE users SET status = 'inactive'")) {
          const u = db.users.get(String(params[0]));
          if (u) {
            u.status = 'inactive';
            u.updated_at = String(params[1]);
          }
          return { rows: [], rowCount: u ? 1 : 0 };
        }
        if (cleanSql.startsWith('UPDATE users SET birth_date = CASE')) {
          const u = db.users.get(String(params[0]));
          if (u && u.company_id === String(params[5])) {
            if (params[1]) u.birth_date = params[2] ? String(params[2]) : null;
            if (params[3]) u.whatsapp = params[4] ? String(params[4]) : null;
            u.updated_at = new Date().toISOString();
          }
          return { rows: [], rowCount: 1 };
        }

        // Sessions
        if (cleanSql.startsWith('INSERT INTO auth_sessions')) {
          const id = db.nextUuid('sess');
          const s: MemSession = {
            id,
            user_id: String(params[0]),
            company_id: String(params[1]),
            token_hash: String(params[2]),
            expires_at: String(params[3]),
            absolute_expires_at: String(params[4]),
            revoked_at: null,
            last_seen_at: String(params[5]),
            created_at: String(params[5]),
          };
          db.sessions.set(id, s);
          return { rows: [{ id } as unknown as Row], rowCount: 1 };
        }
        if (cleanSql.includes('FROM auth_sessions s JOIN users u')) {
          const tokenHash = String(params[0]);
          const s = Array.from(db.sessions.values()).find((x) => x.token_hash === tokenHash);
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
        if (cleanSql.startsWith('UPDATE auth_sessions SET expires_at = $2, last_seen_at = $3 WHERE id = $1')) {
          const s = db.sessions.get(String(params[0]));
          if (s) {
            s.expires_at = String(params[1]);
            s.last_seen_at = String(params[2]);
          }
          return { rows: [], rowCount: s ? 1 : 0 };
        }
        if (cleanSql.startsWith('UPDATE auth_sessions SET revoked_at = $2 WHERE token_hash = $1')) {
          let count = 0;
          for (const s of db.sessions.values()) {
            if (s.token_hash === String(params[0]) && s.revoked_at === null) {
              s.revoked_at = String(params[1]);
              count += 1;
            }
          }
          return { rows: [], rowCount: count };
        }
        if (cleanSql.startsWith('UPDATE auth_sessions SET revoked_at = $2 WHERE user_id = $1')) {
          let count = 0;
          for (const s of db.sessions.values()) {
            if (s.user_id === String(params[0]) && s.revoked_at === null) {
              s.revoked_at = String(params[1]);
              count += 1;
            }
          }
          return { rows: [], rowCount: count };
        }

        // Password reset tokens
        if (cleanSql.startsWith('INSERT INTO password_reset_tokens')) {
          const id = db.nextUuid('rst');
          db.resetTokens.set(id, {
            id,
            user_id: String(params[0]),
            token_hash: String(params[1]),
            expires_at: String(params[2]),
            used_at: null,
            created_at: String(params[3]),
          });
          return { rows: [], rowCount: 1 };
        }
        if (cleanSql.startsWith('UPDATE password_reset_tokens SET used_at = $2')) {
          const tokenHash = String(params[0]);
          const nowIso = String(params[1]);
          const t = Array.from(db.resetTokens.values()).find(
            (x) =>
              x.token_hash === tokenHash &&
              x.used_at === null &&
              Date.parse(x.expires_at) > Date.parse(nowIso)
          );
          if (!t) return { rows: [], rowCount: 0 };
          t.used_at = nowIso;
          return { rows: [{ user_id: t.user_id } as unknown as Row], rowCount: 1 };
        }

        // Invitations
        if (cleanSql.startsWith('SELECT id, company_id, email, role, status, expires_at') && cleanSql.includes("status = 'pending'")) {
          const rows = Array.from(db.invitations.values())
            .filter((i) => i.company_id === String(params[0]) && i.status === 'pending')
            .map((i) => ({ ...i }));
          return { rows: rows as unknown as Row[], rowCount: rows.length };
        }
        if (cleanSql.startsWith('SELECT id, company_id, email, role, status, expires_at FROM invitations WHERE company_id = $1')) {
          const rows = Array.from(db.invitations.values())
            .filter((i) => i.company_id === String(params[0]))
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
        if (cleanSql.startsWith("UPDATE invitations SET status = 'expired'")) {
          const inv = db.invitations.get(String(params[0]));
          if (inv) inv.status = 'expired';
          return { rows: [], rowCount: inv ? 1 : 0 };
        }
        if (cleanSql.startsWith('INSERT INTO invitations')) {
          const id = db.nextUuid('inv');
          const inv: MemInvitation = {
            id,
            company_id: String(params[0]),
            email: String(params[1]),
            role: params[2] as UserRole,
            token_hash: String(params[3]),
            status: 'pending',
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
        if (cleanSql.startsWith('SELECT * FROM invitations WHERE token_hash = $1 FOR UPDATE')) {
          const inv = Array.from(db.invitations.values()).find((i) => i.token_hash === String(params[0]));
          return { rows: inv ? ([{ ...inv }] as unknown as Row[]) : [], rowCount: inv ? 1 : 0 };
        }
        if (cleanSql.startsWith('SELECT * FROM invitations WHERE id = $1 FOR UPDATE')) {
          const inv = db.invitations.get(String(params[0]));
          return { rows: inv ? ([{ ...inv }] as unknown as Row[]) : [], rowCount: inv ? 1 : 0 };
        }
        if (cleanSql.startsWith("UPDATE invitations SET status = 'accepted'")) {
          const inv = db.invitations.get(String(params[0]));
          if (!inv || inv.status !== 'pending') return { rows: [], rowCount: 0 };
          inv.status = 'accepted';
          inv.accepted_by_user_id = String(params[1]);
          inv.accepted_at = String(params[2]);
          return { rows: [{ ...inv } as unknown as Row], rowCount: 1 };
        }
        if (cleanSql.startsWith("UPDATE invitations SET status = 'revoked'")) {
          const inv = db.invitations.get(String(params[0]));
          if (!inv) return { rows: [], rowCount: 0 };
          inv.status = 'revoked';
          inv.revoked_at = String(params[1]);
          return { rows: [{ ...inv } as unknown as Row], rowCount: 1 };
        }

        // HR Summaries & Consents
        if (cleanSql.startsWith('SELECT * FROM mentorship_hr_summaries WHERE mentorship_id = $1 FOR UPDATE')) {
          const s = db.hrSummaries.get(String(params[0]));
          return { rows: s ? ([{ ...s }] as unknown as Row[]) : [], rowCount: s ? 1 : 0 };
        }
        if (cleanSql.startsWith('INSERT INTO mentorship_hr_summaries') && cleanSql.includes("'active'")) {
          const mid = String(params[0]);
          const prev = db.hrSummaries.get(mid);
          const next: MemHrSummary = {
            id: prev?.id ?? db.nextUuid('hrs'),
            mentorship_id: mid,
            user_id: String(params[1]),
            company_id: String(params[2]),
            area_key: prev?.area_key ?? null,
            mentorship_title: prev?.mentorship_title ?? null,
            action_plan_summary: prev?.action_plan_summary ?? null,
            learning_summary: prev?.learning_summary ?? null,
            consent_status: 'active',
            consent_version: Number(params[3]),
            consented_at: new Date().toISOString(),
            revoked_at: null,
            updated_at: new Date().toISOString(),
          };
          db.hrSummaries.set(mid, next);
          return { rows: [{ ...next } as unknown as Row], rowCount: 1 };
        }
        if (cleanSql.startsWith('INSERT INTO mentorship_hr_summaries') && cleanSql.includes("'revoked'")) {
          const mid = String(params[0]);
          const prev = db.hrSummaries.get(mid);
          const next: MemHrSummary = {
            id: prev?.id ?? db.nextUuid('hrs'),
            mentorship_id: mid,
            user_id: String(params[1]),
            company_id: String(params[2]),
            area_key: null,
            mentorship_title: null,
            action_plan_summary: null,
            learning_summary: null,
            consent_status: 'revoked',
            consent_version: Number(params[3]),
            consented_at: prev?.consented_at ?? null,
            revoked_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };
          db.hrSummaries.set(mid, next);
          return { rows: [{ ...next } as unknown as Row], rowCount: 1 };
        }
        if (cleanSql.startsWith('UPDATE mentorship_hr_summaries')) {
          const mid = String(params[0]);
          const cur = db.hrSummaries.get(mid);
          if (!cur || cur.consent_status !== 'active' || cur.consent_version !== Number(params[9])) {
            return { rows: [], rowCount: 0 };
          }
          if (params[1]) cur.area_key = params[2] ? String(params[2]) : null;
          if (params[3]) cur.mentorship_title = params[4] ? String(params[4]) : null;
          if (params[5]) cur.action_plan_summary = params[6] ? JSON.parse(String(params[6])) : null;
          if (params[7]) cur.learning_summary = params[8] ? String(params[8]) : null;
          cur.updated_at = new Date().toISOString();
          return { rows: [{ ...cur } as unknown as Row], rowCount: 1 };
        }
        if (cleanSql.includes('FROM mentorship_hr_summaries WHERE user_id = $1 AND company_id = $2')) {
          const rows = Array.from(db.hrSummaries.values())
            .filter((s) => s.user_id === String(params[0]) && s.company_id === String(params[1]))
            .map((s) => ({ ...s }));
          return { rows: rows as unknown as Row[], rowCount: rows.length };
        }
        if (cleanSql.includes("FROM mentorship_hr_summaries WHERE company_id = $1 AND consent_status = 'active'")) {
          const rows = Array.from(db.hrSummaries.values())
            .filter((s) => s.company_id === String(params[0]) && s.consent_status === 'active')
            .map((s) => ({ ...s }));
          return { rows: rows as unknown as Row[], rowCount: rows.length };
        }

        // Personal consents
        if (cleanSql.includes('FROM user_consents WHERE user_id = $1 AND purpose = $2')) {
          const key = `${params[0]}:${params[1]}`;
          const c = db.personalConsents.get(key);
          return { rows: c ? ([{ ...c }] as unknown as Row[]) : [], rowCount: c ? 1 : 0 };
        }
        if (cleanSql.startsWith('INSERT INTO user_consents') && cleanSql.includes("'granted'")) {
          const key = `${params[0]}:${params[1]}`;
          const rec: MemPersonalConsent = {
            user_id: String(params[0]),
            purpose: params[1] as PersonalConsentPurpose,
            status: 'granted',
            consent_version: Number(params[2]),
            legal_notice_version: String(params[3]),
            granted_at: new Date().toISOString(),
            revoked_at: null,
            updated_at: new Date().toISOString(),
          };
          db.personalConsents.set(key, rec);
          return { rows: [{ ...rec } as unknown as Row], rowCount: 1 };
        }
        if (cleanSql.startsWith('INSERT INTO user_consents') && cleanSql.includes("'revoked'")) {
          const key = `${params[0]}:${params[1]}`;
          const prev = db.personalConsents.get(key);
          const rec: MemPersonalConsent = {
            user_id: String(params[0]),
            purpose: params[1] as PersonalConsentPurpose,
            status: 'revoked',
            consent_version: Number(params[2]),
            legal_notice_version: String(params[3]),
            granted_at: prev?.granted_at ?? null,
            revoked_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };
          db.personalConsents.set(key, rec);
          return { rows: [{ ...rec } as unknown as Row], rowCount: 1 };
        }

        if (cleanSql.startsWith('INSERT INTO user_consent_events')) {
          db.consentEvents.push({
            user_id: params[0],
            purpose: params[1],
            action: params[2],
            consent_version: params[3],
          });
          return { rows: [], rowCount: 1 };
        }
        if (cleanSql.startsWith('INSERT INTO hr_access_audit_logs')) {
          db.hrAccessAuditLogs.push({
            actor_user_id: params[0],
            company_id: params[1],
            action: params[2],
          });
          return { rows: [], rowCount: 1 };
        }
        if (cleanSql.includes('hr_welcome_email_events')) {
          return { rows: [], rowCount: 0 };
        }

        throw new Error(`Unhandled SQL in simulator: ${cleanSql}`);
      },
    };
  }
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

function extractCookiesFromSetCookie(
  setCookieHeader: string | string[] | undefined
): { cookieHeader: string; csrfToken: string; sessionCookieRaw: string } {
  const arr = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  const pairs: string[] = [];
  let csrfToken = '';
  let sessionCookieRaw = '';
  for (const item of arr) {
    const firstSegment = item.split(';')[0];
    pairs.push(firstSegment);
    if (firstSegment.startsWith(`${CSRF_COOKIE_NAME}=`)) {
      csrfToken = decodeURIComponent(firstSegment.slice(CSRF_COOKIE_NAME.length + 1));
    }
    if (firstSegment.startsWith(`${SESSION_COOKIE_NAME}=`)) {
      sessionCookieRaw = item;
    }
  }
  return { cookieHeader: pairs.join('; '), csrfToken, sessionCookieRaw };
}

async function seedSyntheticWorld(db: InMemoryDbSimulator, now: Date) {
  db.companies.set('comp_synth_pilot', {
    id: 'comp_synth_pilot',
    name: 'Empresa de Prueba Sintetica',
    status: 'active',
    is_test_company: true,
    leader_seat_limit: 4,
    hr_seat_limit: 3,
  });
  db.companies.set('comp_synth_other', {
    id: 'comp_synth_other',
    name: 'Empresa Ajena Sintetica',
    status: 'active',
    is_test_company: false,
    leader_seat_limit: 2,
    hr_seat_limit: 1,
  });

  const pwHash = await hashPasswordArgon2id('ClaveSegura2026!');
  const nowIso = now.toISOString();

  db.users.set('user_synth_admin', {
    id: 'user_synth_admin',
    company_id: 'comp_synth_pilot',
    role: 'admin',
    email: 'admin.synth@example.test',
    name: 'Admin Sintetico',
    status: 'active',
    account_classification: 'admin_operational',
    password_hash: pwHash,
    position: 'Admin',
    area: 'Plataforma',
    is_profile_completed: true,
    birth_date: null,
    whatsapp: null,
    created_at: nowIso,
    updated_at: nowIso,
  });

  db.users.set('user_synth_hr', {
    id: 'user_synth_hr',
    company_id: 'comp_synth_pilot',
    role: 'hr',
    email: 'hr.synth@example.test',
    name: 'HR Sintetico',
    status: 'active',
    account_classification: 'production',
    password_hash: pwHash,
    position: 'People Partner',
    area: 'RH',
    is_profile_completed: true,
    birth_date: null,
    whatsapp: null,
    created_at: nowIso,
    updated_at: nowIso,
  });

  db.users.set('user_synth_leader', {
    id: 'user_synth_leader',
    company_id: 'comp_synth_pilot',
    role: 'leader',
    email: 'leader.synth@example.test',
    name: 'Lider Sintetico',
    status: 'active',
    account_classification: 'production',
    password_hash: pwHash,
    position: 'Gerente',
    area: 'Operaciones',
    is_profile_completed: true,
    birth_date: '1991-03-14',
    whatsapp: '+525511112222',
    created_at: nowIso,
    updated_at: nowIso,
  });

  db.users.set('user_synth_seed', {
    id: 'user_synth_seed',
    company_id: 'comp_synth_pilot',
    role: 'leader',
    email: 'seed.synth@example.test',
    name: 'Seed Inspector',
    status: 'active',
    account_classification: 'seed',
    password_hash: pwHash,
    position: 'Seed',
    area: 'Demo',
    is_profile_completed: true,
    birth_date: null,
    whatsapp: null,
    created_at: nowIso,
    updated_at: nowIso,
  });

  db.users.set('user_synth_other_leader', {
    id: 'user_synth_other_leader',
    company_id: 'comp_synth_other',
    role: 'leader',
    email: 'other.leader@example.test',
    name: 'Lider Ajeno',
    status: 'active',
    account_classification: 'production',
    password_hash: pwHash,
    position: 'Director',
    area: 'Ventas',
    is_profile_completed: true,
    birth_date: '1988-08-20',
    whatsapp: '+525599998888',
    created_at: nowIso,
    updated_at: nowIso,
  });
}

async function loginAs(
  db: InMemoryDbSimulator,
  email: string,
  password: string,
  now: Date
) {
  const { res, state } = createMockRes();
  await handleV2Auth(
    {
      method: 'POST',
      url: '/api/v2/auth?action=login',
      headers: { host: 'lidacta.test', origin: 'https://lidacta.test' },
      body: { email, password },
    },
    res,
    db.createExecutor(),
    now
  );
  const cookies = extractCookiesFromSetCookie(state.headers['set-cookie']);
  return { state, ...cookies };
}

test('Etapa 2 (1 & 2): Argon2id local, normalizacion trim(), fallback scrypt documentado y login valido/invalido sin exponer hashes', async () => {
  const compat = await checkArgon2idRuntimeCompatibility();
  assert.equal(compat.primaryAlgorithm, 'argon2id');
  assert.equal(compat.available, true);
  assert.equal(compat.documentedFallback, 'crypto.scrypt');

  const argonHash = await hashPasswordArgon2id('  MiClave2026!  ');
  assert.ok(argonHash.startsWith('$argon2id$'));
  assert.equal(await verifyPasswordHash('MiClave2026!', argonHash), true);
  assert.equal(await verifyPasswordHash('Incorrecta2026!', argonHash), false);

  const scryptHash = await hashPasswordScryptFallback('MiClave2026!');
  assert.ok(scryptHash.startsWith('$scrypt$'));
  assert.equal(await verifyPasswordHash('  MiClave2026! ', scryptHash), true);

  const db = new InMemoryDbSimulator();
  const now = new Date('2026-12-02T12:00:00.000Z');
  await seedSyntheticWorld(db, now);

  // Login invalido
  const badLogin = await loginAs(db, 'leader.synth@example.test', 'WrongPass!', now);
  assert.equal(badLogin.state.statusCode, 401);

  // Login valido con espacios laterales (trim)
  const okLogin = await loginAs(db, 'leader.synth@example.test', '  ClaveSegura2026! ', now);
  assert.equal(okLogin.state.statusCode, 200);
  const bodyJson = JSON.stringify(okLogin.state.body);
  assert.equal(bodyJson.includes('password'), false);
  assert.equal(bodyJson.includes('$argon2id$'), false);
  assert.ok(okLogin.sessionCookieRaw.includes('HttpOnly'));
  assert.ok(okLogin.sessionCookieRaw.includes('Secure'));
  assert.ok(okLogin.sessionCookieRaw.includes('SameSite=Lax'));
});

test('Etapa 2 (3 & 4): Sesiones 7d/30d, renovacion, logout, CSRF (Origin + X-CSRF-Token) y revocacion al desactivar usuario', async () => {
  const db = new InMemoryDbSimulator();
  const t0 = new Date('2026-12-02T12:00:00.000Z');
  await seedSyntheticWorld(db, t0);

  const leaderAuth = await loginAs(db, 'leader.synth@example.test', 'ClaveSegura2026!', t0);
  assert.equal(leaderAuth.state.statusCode, 200);

  // Renovacion deslizante tras > 24h sin superar tope absoluto de 30d
  const t2Days = new Date(t0.getTime() + SESSION_RENEWAL_INTERVAL_MS + 3600_000);
  const renewRes = createMockRes();
  await handleV2Auth(
    {
      method: 'GET',
      url: '/api/v2/auth?action=session',
      headers: { host: 'lidacta.test', cookie: leaderAuth.cookieHeader },
    },
    renewRes.res,
    db.createExecutor(),
    t2Days
  );
  assert.equal(renewRes.state.statusCode, 200);
  const renewedExpires = Date.parse(
    (renewRes.state.body as { expiresAt: string }).expiresAt
  );
  assert.equal(renewedExpires, t2Days.getTime() + SESSION_DURATION_MS);

  // Expiracion por inactividad > 7 dias desde ultima renovacion
  const tExpiredWindow = new Date(renewedExpires + 1000);
  const expiredRes = createMockRes();
  await handleV2Auth(
    {
      method: 'GET',
      url: '/api/v2/auth?action=session',
      headers: { host: 'lidacta.test', cookie: leaderAuth.cookieHeader },
    },
    expiredRes.res,
    db.createExecutor(),
    tExpiredWindow
  );
  assert.equal(expiredRes.state.statusCode, 401);

  // Tope absoluto 30 dias
  const leaderAuth2 = await loginAs(db, 'leader.synth@example.test', 'ClaveSegura2026!', t0);
  const tAfter30Days = new Date(t0.getTime() + SESSION_ABSOLUTE_MAX_MS + 1000);
  const absRes = createMockRes();
  await handleV2Auth(
    {
      method: 'GET',
      url: '/api/v2/auth?action=session',
      headers: { host: 'lidacta.test', cookie: leaderAuth2.cookieHeader },
    },
    absRes.res,
    db.createExecutor(),
    tAfter30Days
  );
  assert.equal(absRes.state.statusCode, 401);

  // Proteccion CSRF: rechaza origen cruzado y falta o invalidez de X-CSRF-Token
  const leaderAuth3 = await loginAs(db, 'leader.synth@example.test', 'ClaveSegura2026!', t0);
  const badOriginRes = createMockRes();
  await handleV2Auth(
    {
      method: 'POST',
      url: '/api/v2/auth?action=logout',
      headers: {
        host: 'lidacta.test',
        origin: 'https://evil.attacker',
        cookie: leaderAuth3.cookieHeader,
        'x-csrf-token': leaderAuth3.csrfToken,
      },
    },
    badOriginRes.res,
    db.createExecutor(),
    t0
  );
  assert.equal(badOriginRes.state.statusCode, 403);

  const missingCsrfRes = createMockRes();
  await handleV2Auth(
    {
      method: 'POST',
      url: '/api/v2/auth?action=logout',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: leaderAuth3.cookieHeader,
      },
    },
    missingCsrfRes.res,
    db.createExecutor(),
    t0
  );
  assert.equal(missingCsrfRes.state.statusCode, 403);

  // Logout valido revoca sesion inmediatamente
  const logoutRes = createMockRes();
  await handleV2Auth(
    {
      method: 'POST',
      url: '/api/v2/auth?action=logout',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: leaderAuth3.cookieHeader,
        'x-csrf-token': leaderAuth3.csrfToken,
      },
    },
    logoutRes.res,
    db.createExecutor(),
    t0
  );
  assert.equal(logoutRes.state.statusCode, 200);
  assert.deepEqual(logoutRes.state.headers['set-cookie'], buildClearSessionCookieHeaders());

  const postLogoutSession = createMockRes();
  await handleV2Auth(
    {
      method: 'GET',
      url: '/api/v2/auth?action=session',
      headers: { host: 'lidacta.test', cookie: leaderAuth3.cookieHeader },
    },
    postLogoutSession.res,
    db.createExecutor(),
    t0
  );
  assert.equal(postLogoutSession.state.statusCode, 401);

  // Desactivar usuario revoca todas sus sesiones activas en la misma transaccion
  const leaderActive = await loginAs(db, 'leader.synth@example.test', 'ClaveSegura2026!', t0);
  const adminActive = await loginAs(db, 'admin.synth@example.test', 'ClaveSegura2026!', t0);
  const deactRes = createMockRes();
  await handleV2Users(
    {
      method: 'PATCH',
      url: '/api/v2/users?action=deactivate',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: adminActive.cookieHeader,
        'x-csrf-token': adminActive.csrfToken,
      },
      body: { userId: 'user_synth_leader' },
    },
    deactRes.res,
    db.createExecutor(),
    t0
  );
  assert.equal(deactRes.state.statusCode, 200);

  const afterDeactSession = createMockRes();
  await handleV2Auth(
    {
      method: 'GET',
      url: '/api/v2/auth?action=session',
      headers: { host: 'lidacta.test', cookie: leaderActive.cookieHeader },
    },
    afterDeactSession.res,
    db.createExecutor(),
    t0
  );
  assert.equal(afterDeactSession.state.statusCode, 401);
});

test('Etapa 2 (5 & 6): Bloqueo tras 5 intentos fallidos por 15 min y recuperacion de contrasena con token 30 min', async () => {
  const db = new InMemoryDbSimulator();
  const t0 = new Date('2026-12-02T12:00:00.000Z');
  await seedSyntheticWorld(db, t0);

  // 4 fallos -> 401; 5to fallo -> 429 lockout
  for (let i = 1; i <= 4; i++) {
    const fail = await loginAs(db, 'leader.synth@example.test', 'BadPass!', t0);
    assert.equal(fail.state.statusCode, 401);
  }
  const fifthFail = await loginAs(db, 'leader.synth@example.test', 'BadPass!', t0);
  assert.equal(fifthFail.state.statusCode, 429);

  // Incluso con contrasena correcta durante los 15 minutos, permanece bloqueado
  const blockedValid = await loginAs(db, 'leader.synth@example.test', 'ClaveSegura2026!', t0);
  assert.equal(blockedValid.state.statusCode, 429);

  // Tras 15 minutos + 1s, vuelve a permitir login
  const tAfter15Min = new Date(t0.getTime() + LOGIN_LOCKOUT_DURATION_MS + 1000);
  const okAfterWait = await loginAs(db, 'leader.synth@example.test', 'ClaveSegura2026!', tAfter15Min);
  assert.equal(okAfterWait.state.statusCode, 200);

  // Recuperacion de contrasena: respuesta HTTP generica sin filtrar existencia ni token
  const reqResetRes = createMockRes();
  await handleV2Auth(
    {
      method: 'POST',
      url: '/api/v2/auth?action=request-reset',
      headers: { host: 'lidacta.test', origin: 'https://lidacta.test' },
      body: { email: 'no.existe@example.test' },
    },
    reqResetRes.res,
    db.createExecutor(),
    tAfter15Min
  );
  assert.equal(reqResetRes.state.statusCode, 200);

  // Emitir token controlado directo en simulador para verificar 30 min + uso unico + revocacion
  const { requestPasswordResetTx } = await import('../api/_db/auth');
  const issued = await requestPasswordResetTx(db.createExecutor(), {
    email: 'leader.synth@example.test',
    now: tAfter15Min,
  });
  assert.equal(issued.created, true);
  assert.ok(issued.resetToken);

  // Token expirado (> 30 min) rechazado
  const expiredResetRes = createMockRes();
  await handleV2Auth(
    {
      method: 'POST',
      url: '/api/v2/auth?action=confirm-reset',
      headers: { host: 'lidacta.test', origin: 'https://lidacta.test' },
      body: { token: issued.resetToken, newPassword: 'NuevaClave2026!' },
    },
    expiredResetRes.res,
    db.createExecutor(),
    new Date(tAfter15Min.getTime() + PASSWORD_RESET_TTL_MS + 1000)
  );
  assert.equal(expiredResetRes.state.statusCode, 409);

  // Nuevo token valido dentro de 30 min -> actualiza hash y revoca sesion activa previa
  const issued2 = await requestPasswordResetTx(db.createExecutor(), {
    email: 'leader.synth@example.test',
    now: tAfter15Min,
  });
  const okResetRes = createMockRes();
  await handleV2Auth(
    {
      method: 'POST',
      url: '/api/v2/auth?action=confirm-reset',
      headers: { host: 'lidacta.test', origin: 'https://lidacta.test' },
      body: { token: issued2.resetToken, newPassword: 'NuevaClave2026!' },
    },
    okResetRes.res,
    db.createExecutor(),
    new Date(tAfter15Min.getTime() + 60_000)
  );
  assert.equal(okResetRes.state.statusCode, 200);

  // Sesion anterior queda revocada tras el reset
  const prevSessCheck = createMockRes();
  await handleV2Auth(
    {
      method: 'GET',
      url: '/api/v2/auth?action=session',
      headers: { host: 'lidacta.test', cookie: okAfterWait.cookieHeader },
    },
    prevSessCheck.res,
    db.createExecutor(),
    new Date(tAfter15Min.getTime() + 60_000)
  );
  assert.equal(prevSessCheck.state.statusCode, 401);

  // Reuso del mismo token rechazado (uso unico)
  const reuseRes = createMockRes();
  await handleV2Auth(
    {
      method: 'POST',
      url: '/api/v2/auth?action=confirm-reset',
      headers: { host: 'lidacta.test', origin: 'https://lidacta.test' },
      body: { token: issued2.resetToken, newPassword: 'OtraClave2026!' },
    },
    reuseRes.res,
    db.createExecutor(),
    new Date(tAfter15Min.getTime() + 120_000)
  );
  assert.equal(reuseRes.state.statusCode, 409);

  // Nuevo login funciona con NuevaClave2026!
  const loginNew = await loginAs(
    db,
    'leader.synth@example.test',
    'NuevaClave2026!',
    new Date(tAfter15Min.getTime() + 120_000)
  );
  assert.equal(loginNew.state.statusCode, 200);
});

test('Etapa 2 (7, 8 & 9): Invitaciones 30 dias de un solo uso, reserva/liberacion de cupos, Opcion A y bloqueo concurrente FOR UPDATE', async () => {
  const db = new InMemoryDbSimulator();
  const t0 = new Date('2026-12-02T12:00:00.000Z');
  await seedSyntheticWorld(db, t0);

  // Empresa de Prueba tiene limit 4 lideres y 1 lider production activo (user_synth_leader)
  // + 1 seed (0 cupos) + 1 admin_operational (0 cupos). Quedan 3 lugares de lider disponibles.
  const adminAuth = await loginAs(db, 'admin.synth@example.test', 'ClaveSegura2026!', t0);
  const { createInvitationTx } = await import('../api/_db/invitations');

  // Crear 2 invitaciones normales (ocupan 1 activo + 2 pendientes = 3/4)
  const inv1 = await createInvitationTx(db.createExecutor(), {
    actor: { userId: 'user_synth_admin', companyId: 'comp_synth_pilot', role: 'admin' },
    companyId: 'comp_synth_pilot',
    email: 'piloto2@example.test',
    role: 'leader',
    now: t0,
  });
  // Vigencia exacta de 30 dias
  assert.equal(
    Date.parse(inv1.invitation.expiresAt) - t0.getTime(),
    INVITATION_TTL_MS
  );

  const inv2 = await createInvitationTx(db.createExecutor(), {
    actor: { userId: 'user_synth_admin', companyId: 'comp_synth_pilot', role: 'admin' },
    companyId: 'comp_synth_pilot',
    email: 'piloto3@example.test',
    role: 'leader',
    now: t0,
  });

  // Concurrencia: 2 solicitudes simultaneas compitiendo por el ultimo asiento (4/4) -> solo 1 gana, 1 recibe 409
  const reqC1 = createMockRes();
  const reqC2 = createMockRes();
  await Promise.all([
    handleV2Invitations(
      {
        method: 'POST',
        url: '/api/v2/invitations',
        headers: {
          host: 'lidacta.test',
          origin: 'https://lidacta.test',
          cookie: adminAuth.cookieHeader,
          'x-csrf-token': adminAuth.csrfToken,
        },
        body: { companyId: 'comp_synth_pilot', email: 'race1@example.test', role: 'leader' },
      },
      reqC1.res,
      db.createExecutor(),
      t0
    ),
    handleV2Invitations(
      {
        method: 'POST',
        url: '/api/v2/invitations',
        headers: {
          host: 'lidacta.test',
          origin: 'https://lidacta.test',
          cookie: adminAuth.cookieHeader,
          'x-csrf-token': adminAuth.csrfToken,
        },
        body: { companyId: 'comp_synth_pilot', email: 'race2@example.test', role: 'leader' },
      },
      reqC2.res,
      db.createExecutor(),
      t0
    ),
  ]);

  const statuses = [reqC1.state.statusCode, reqC2.state.statusCode].sort();
  assert.deepEqual(statuses, [201, 409]);

  // Al aceptar inv1 (incluso si el body malicioso enviara otra empresa/rol), la BD asigna comp_synth_pilot + leader
  const acceptRes = createMockRes();
  await handleV2Invitations(
    {
      method: 'POST',
      url: '/api/v2/invitations?action=accept',
      headers: { host: 'lidacta.test', origin: 'https://lidacta.test' },
      body: {
        token: inv1.invitationToken,
        name: 'Piloto Dos',
        password: 'ClavePiloto2!',
        companyId: 'comp_synth_other',
        role: 'admin',
      },
    },
    acceptRes.res,
    db.createExecutor(),
    t0
  );
  assert.equal(acceptRes.state.statusCode, 201);
  const createdUser = (acceptRes.state.body as { user: { companyId: string; role: string } }).user;
  assert.equal(createdUser.companyId, 'comp_synth_pilot');
  assert.equal(createdUser.role, 'leader');

  // Reuso del mismo token rechazado (un solo uso)
  const reuseAccept = createMockRes();
  await handleV2Invitations(
    {
      method: 'POST',
      url: '/api/v2/invitations?action=accept',
      headers: { host: 'lidacta.test', origin: 'https://lidacta.test' },
      body: { token: inv1.invitationToken, name: 'Otro', password: 'ClavePiloto2!' },
    },
    reuseAccept.res,
    db.createExecutor(),
    t0
  );
  assert.equal(reuseAccept.state.statusCode, 409);

  // Admin reduce cupo de lider a 1 (sobrecupo: 2 activos + 2 pendientes) -> Opcion A bloquea aceptar inv2 y conserva inv2 pending
  const reduceRes = createMockRes();
  await handleV2Companies(
    {
      method: 'PATCH',
      url: '/api/v2/companies?action=quotas',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: adminAuth.cookieHeader,
        'x-csrf-token': adminAuth.csrfToken,
      },
      body: { companyId: 'comp_synth_pilot', leaderSeatLimit: 1, hrSeatLimit: 3 },
    },
    reduceRes.res,
    db.createExecutor(),
    t0
  );
  assert.equal(reduceRes.state.statusCode, 200);
  assert.equal(db.quotaAuditLogs.length, 1);

  const blockedAccept = createMockRes();
  await handleV2Invitations(
    {
      method: 'POST',
      url: '/api/v2/invitations?action=accept',
      headers: { host: 'lidacta.test', origin: 'https://lidacta.test' },
      body: { token: inv2.invitationToken, name: 'Piloto Tres', password: 'ClavePiloto3!' },
    },
    blockedAccept.res,
    db.createExecutor(),
    t0
  );
  assert.equal(blockedAccept.state.statusCode, 409);
  assert.equal(db.invitations.get(inv2.invitation.id)?.status, 'pending');

  // Revocar inv2 libera espacio y bloquea aceptacion posterior por revocada
  const revokeRes = createMockRes();
  await handleV2Invitations(
    {
      method: 'DELETE',
      url: `/api/v2/invitations?id=${inv2.invitation.id}`,
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: adminAuth.cookieHeader,
        'x-csrf-token': adminAuth.csrfToken,
      },
    },
    revokeRes.res,
    db.createExecutor(),
    t0
  );
  assert.equal(revokeRes.state.statusCode, 200);
  assert.equal(db.invitations.get(inv2.invitation.id)?.status, 'revoked');

  const acceptRevoked = createMockRes();
  await handleV2Invitations(
    {
      method: 'POST',
      url: '/api/v2/invitations?action=accept',
      headers: { host: 'lidacta.test', origin: 'https://lidacta.test' },
      body: { token: inv2.invitationToken, name: 'Piloto Tres', password: 'ClavePiloto3!' },
    },
    acceptRevoked.res,
    db.createExecutor(),
    t0
  );
  assert.equal(acceptRevoked.state.statusCode, 409);

  // Vencimiento: invitacion de mas de 30 dias rechazada
  const invExp = await createInvitationTx(db.createExecutor(), {
    actor: { userId: 'user_synth_admin', companyId: 'comp_synth_pilot', role: 'admin' },
    companyId: 'comp_synth_pilot',
    email: 'expira@example.test',
    role: 'hr',
    now: t0,
  });
  const acceptExpired = createMockRes();
  await handleV2Invitations(
    {
      method: 'POST',
      url: '/api/v2/invitations?action=accept',
      headers: { host: 'lidacta.test', origin: 'https://lidacta.test' },
      body: { token: invExp.invitationToken, name: 'Expirado', password: 'ClaveExp2026!' },
    },
    acceptExpired.res,
    db.createExecutor(),
    new Date(t0.getTime() + INVITATION_TTL_MS + 1000)
  );
  assert.equal(acceptExpired.state.statusCode, 409);
});

test('Etapa 2 (10 & 11): Permisos por rol (admin, hr, leader) y aislamiento estricto entre empresas', async () => {
  const db = new InMemoryDbSimulator();
  const t0 = new Date('2026-12-02T12:00:00.000Z');
  await seedSyntheticWorld(db, t0);

  const leaderAuth = await loginAs(db, 'leader.synth@example.test', 'ClaveSegura2026!', t0);
  const hrAuth = await loginAs(db, 'hr.synth@example.test', 'ClaveSegura2026!', t0);

  // Lider NO puede modificar cupos ni listar empresas/invitaciones ni ver otros usuarios
  const leaderQuotaRes = createMockRes();
  await handleV2Companies(
    {
      method: 'PATCH',
      url: '/api/v2/companies?action=quotas',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: leaderAuth.cookieHeader,
        'x-csrf-token': leaderAuth.csrfToken,
      },
      body: { companyId: 'comp_synth_pilot', leaderSeatLimit: 99, hrSeatLimit: 99 },
    },
    leaderQuotaRes.res,
    db.createExecutor(),
    t0
  );
  assert.equal(leaderQuotaRes.state.statusCode, 403);

  const leaderUsersRes = createMockRes();
  await handleV2Users(
    {
      method: 'GET',
      url: '/api/v2/users',
      headers: { host: 'lidacta.test', cookie: leaderAuth.cookieHeader },
    },
    leaderUsersRes.res,
    db.createExecutor(),
    t0
  );
  assert.equal(leaderUsersRes.state.statusCode, 200);
  const listedByLeader = (leaderUsersRes.state.body as { users: Array<{ id: string }> }).users;
  assert.deepEqual(listedByLeader.map((u) => u.id), ['user_synth_leader']);

  // RH NO puede modificar cupos (403)
  const hrQuotaPatch = createMockRes();
  await handleV2Companies(
    {
      method: 'PATCH',
      url: '/api/v2/companies?action=quotas',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: hrAuth.cookieHeader,
        'x-csrf-token': hrAuth.csrfToken,
      },
      body: { companyId: 'comp_synth_pilot', leaderSeatLimit: 50, hrSeatLimit: 10 },
    },
    hrQuotaPatch.res,
    db.createExecutor(),
    t0
  );
  assert.equal(hrQuotaPatch.state.statusCode, 403);

  // RH NO puede invitar cuentas admin (403) ni consultar/desactivar usuarios de otra empresa (403)
  const hrCrossCompany = createMockRes();
  await handleV2Users(
    {
      method: 'GET',
      url: '/api/v2/users?companyId=comp_synth_other',
      headers: { host: 'lidacta.test', cookie: hrAuth.cookieHeader },
    },
    hrCrossCompany.res,
    db.createExecutor(),
    t0
  );
  assert.equal(hrCrossCompany.state.statusCode, 403);

  const hrInviteAdmin = createMockRes();
  await handleV2Invitations(
    {
      method: 'POST',
      url: '/api/v2/invitations',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: hrAuth.cookieHeader,
        'x-csrf-token': hrAuth.csrfToken,
      },
      body: { email: 'nuevo.admin@example.test', role: 'admin' },
    },
    hrInviteAdmin.res,
    db.createExecutor(),
    t0
  );
  assert.equal(hrInviteAdmin.state.statusCode, 403);

  const hrDeactivateOther = createMockRes();
  await handleV2Users(
    {
      method: 'PATCH',
      url: '/api/v2/users?action=deactivate',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: hrAuth.cookieHeader,
        'x-csrf-token': hrAuth.csrfToken,
      },
      body: { userId: 'user_synth_other_leader' },
    },
    hrDeactivateOther.res,
    db.createExecutor(),
    t0
  );
  assert.equal(hrDeactivateOther.state.statusCode, 403);
});

test('Etapa 2 (12 & 13): Consentimientos HTTP, versiones, proteccion privada de mentoria y aislamiento de WhatsApp/cumpleanos frente a RH', async () => {
  const db = new InMemoryDbSimulator();
  const t0 = new Date('2026-12-02T12:00:00.000Z');
  await seedSyntheticWorld(db, t0);

  const leaderAuth = await loginAs(db, 'leader.synth@example.test', 'ClaveSegura2026!', t0);
  const otherLeaderAuth = await loginAs(db, 'other.leader@example.test', 'ClaveSegura2026!', t0);
  const hrAuth = await loginAs(db, 'hr.synth@example.test', 'ClaveSegura2026!', t0);
  const adminAuth = await loginAs(db, 'admin.synth@example.test', 'ClaveSegura2026!', t0);

  // Lider otorga consentimiento explicito de mentoria RH -> version 1
  const grantRes = createMockRes();
  await handleV2Consents(
    {
      method: 'POST',
      url: '/api/v2/consents?scope=hr-grant',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: leaderAuth.cookieHeader,
        'x-csrf-token': leaderAuth.csrfToken,
      },
      body: { mentorshipId: 'ment_synth_1' },
    },
    grantRes.res,
    db.createExecutor(),
    t0
  );
  assert.equal(grantRes.state.statusCode, 200);

  // Rechaza campos privados de mentoria con 403
  const privateSyncRes = createMockRes();
  await handleV2Consents(
    {
      method: 'PUT',
      url: '/api/v2/consents?scope=hr-summary',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: leaderAuth.cookieHeader,
        'x-csrf-token': leaderAuth.csrfToken,
      },
      body: {
        mentorshipId: 'ment_synth_1',
        consentVersion: 1,
        payload: { messages: ['conversacion privada'], learningSummary: 'ok' },
      },
    },
    privateSyncRes.res,
    db.createExecutor(),
    t0
  );
  assert.equal(privateSyncRes.state.statusCode, 403);

  // Sync valida con campos explicitos y version 1 coincidente -> 200
  const okSyncRes = createMockRes();
  await handleV2Consents(
    {
      method: 'PUT',
      url: '/api/v2/consents?scope=hr-summary',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: leaderAuth.cookieHeader,
        'x-csrf-token': leaderAuth.csrfToken,
      },
      body: {
        mentorshipId: 'ment_synth_1',
        consentVersion: 1,
        payload: {
          areaKey: 'communication',
          mentorshipTitle: 'Acuerdos claros',
          learningSummary: 'Confirmar expectativas por escrito.',
        },
      },
    },
    okSyncRes.res,
    db.createExecutor(),
    t0
  );
  assert.equal(okSyncRes.state.statusCode, 200);

  // Otro lider (otra empresa) comparte su propia mentoria
  await handleV2Consents(
    {
      method: 'POST',
      url: '/api/v2/consents?scope=hr-grant',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: otherLeaderAuth.cookieHeader,
        'x-csrf-token': otherLeaderAuth.csrfToken,
      },
      body: { mentorshipId: 'ment_other_company' },
    },
    createMockRes().res,
    db.createExecutor(),
    t0
  );

  // RH de comp_synth_pilot ve unicamente ment_synth_1 (no ve ment_other_company ni datos privados)
  const hrList1 = createMockRes();
  await handleV2Consents(
    {
      method: 'GET',
      url: '/api/v2/consents?scope=hr-summaries',
      headers: { host: 'lidacta.test', cookie: hrAuth.cookieHeader },
    },
    hrList1.res,
    db.createExecutor(),
    t0
  );
  assert.equal(hrList1.state.statusCode, 200);
  const summaries1 = (hrList1.state.body as { summaries: Array<{ mentorshipId: string }> }).summaries;
  assert.deepEqual(summaries1.map((s) => s.mentorshipId), ['ment_synth_1']);

  // Lider revoca -> version 2, limpieza inmediata y RH ya no ve el resumen
  const revokeRes = createMockRes();
  await handleV2Consents(
    {
      method: 'POST',
      url: '/api/v2/consents?scope=hr-revoke',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: leaderAuth.cookieHeader,
        'x-csrf-token': leaderAuth.csrfToken,
      },
      body: { mentorshipId: 'ment_synth_1' },
    },
    revokeRes.res,
    db.createExecutor(),
    t0
  );
  assert.equal(revokeRes.state.statusCode, 200);

  const hrList2 = createMockRes();
  await handleV2Consents(
    {
      method: 'GET',
      url: '/api/v2/consents?scope=hr-summaries',
      headers: { host: 'lidacta.test', cookie: hrAuth.cookieHeader },
    },
    hrList2.res,
    db.createExecutor(),
    t0
  );
  const summaries2 = (hrList2.state.body as { summaries: unknown[] }).summaries;
  assert.equal(summaries2.length, 0);

  // Sync antigua (v1) despues de revocar -> 409 Conflict
  const staleAfterRevoke = createMockRes();
  await handleV2Consents(
    {
      method: 'PUT',
      url: '/api/v2/consents?scope=hr-summary',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: leaderAuth.cookieHeader,
        'x-csrf-token': leaderAuth.csrfToken,
      },
      body: {
        mentorshipId: 'ment_synth_1',
        consentVersion: 1,
        payload: { learningSummary: 'Intento tardio' },
      },
    },
    staleAfterRevoke.res,
    db.createExecutor(),
    t0
  );
  assert.equal(staleAfterRevoke.state.statusCode, 409);

  // Proteccion de WhatsApp y fecha de nacimiento: RH siempre recibe 403; admin sin consentimiento 403; con consentimiento especifico 200
  const hrPersonalRes = createMockRes();
  await handleV2Consents(
    {
      method: 'GET',
      url: '/api/v2/consents?scope=personal&userId=user_synth_leader&purpose=whatsapp_contact',
      headers: { host: 'lidacta.test', cookie: hrAuth.cookieHeader },
    },
    hrPersonalRes.res,
    db.createExecutor(),
    t0
  );
  assert.equal(hrPersonalRes.state.statusCode, 403);

  const adminWithoutConsent = createMockRes();
  await handleV2Consents(
    {
      method: 'GET',
      url: '/api/v2/consents?scope=personal&userId=user_synth_leader&purpose=birthday_greetings',
      headers: { host: 'lidacta.test', cookie: adminAuth.cookieHeader },
    },
    adminWithoutConsent.res,
    db.createExecutor(),
    t0
  );
  assert.equal(adminWithoutConsent.state.statusCode, 403);

  // Lider otorga solo whatsapp_contact -> birthday_greetings sigue bloqueado para admin (403)
  await handleV2Consents(
    {
      method: 'POST',
      url: '/api/v2/consents?scope=personal-grant',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: leaderAuth.cookieHeader,
        'x-csrf-token': leaderAuth.csrfToken,
      },
      body: { purpose: 'whatsapp_contact', legalNoticeVersion: 'v1' },
    },
    createMockRes().res,
    db.createExecutor(),
    t0
  );

  const adminWhatsappGranted = createMockRes();
  await handleV2Consents(
    {
      method: 'GET',
      url: '/api/v2/consents?scope=personal&userId=user_synth_leader&purpose=whatsapp_contact',
      headers: { host: 'lidacta.test', cookie: adminAuth.cookieHeader },
    },
    adminWhatsappGranted.res,
    db.createExecutor(),
    t0
  );
  assert.equal(adminWhatsappGranted.state.statusCode, 200);
  assert.equal(
    (adminWhatsappGranted.state.body as { whatsapp: string; birthDate?: string }).whatsapp,
    '+525511112222'
  );
  assert.equal(
    (adminWhatsappGranted.state.body as { birthDate?: string }).birthDate,
    undefined
  );

  const adminBirthdayStillBlocked = createMockRes();
  await handleV2Consents(
    {
      method: 'GET',
      url: '/api/v2/consents?scope=personal&userId=user_synth_leader&purpose=birthday_greetings',
      headers: { host: 'lidacta.test', cookie: adminAuth.cookieHeader },
    },
    adminBirthdayStillBlocked.res,
    db.createExecutor(),
    t0
  );
  assert.equal(adminBirthdayStillBlocked.state.statusCode, 403);
});

test('Etapa 2 P0-1 a P0-5: validaciones estrictas de consentimientos, UUID en invitaciones y cupos sin escrituras indebidas', async () => {
  const db = new InMemoryDbSimulator();
  const t0 = new Date('2026-12-07T12:00:00.000Z');
  await seedSyntheticWorld(db, t0);

  const adminAuth = await loginAs(db, 'admin.synth@example.test', 'ClaveSegura2026!', t0);
  const hrAuth = await loginAs(db, 'hr.synth@example.test', 'ClaveSegura2026!', t0);
  const leaderAuth = await loginAs(db, 'leader.synth@example.test', 'ClaveSegura2026!', t0);

  // Otorgar ambos consentimientos personales al lider para probar separacion estricta P0-1 y P0-2
  for (const purpose of ['whatsapp_contact', 'birthday_greetings'] as const) {
    const g = createMockRes();
    await handleV2Consents(
      {
        method: 'POST',
        url: '/api/v2/consents?scope=personal-grant',
        headers: {
          host: 'lidacta.test',
          origin: 'https://lidacta.test',
          cookie: leaderAuth.cookieHeader,
          'x-csrf-token': leaderAuth.csrfToken,
        },
        body: { purpose, legalNoticeVersion: 'v1' },
      },
      g.res,
      db.createExecutor(),
      t0
    );
    assert.equal(g.state.statusCode, 200);
  }

  const initialWa = db.users.get('user_synth_leader')?.whatsapp;
  const initialBd = db.users.get('user_synth_leader')?.birth_date;

  // P0-1: whatsapp_contact rechaza birthDate (403) y payload vacio (400) sin mutar birth_date
  const waWithBirthDate = createMockRes();
  await handleV2Consents(
    {
      method: 'PUT',
      url: '/api/v2/consents?scope=personal-data',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: leaderAuth.cookieHeader,
        'x-csrf-token': leaderAuth.csrfToken,
      },
      body: {
        purpose: 'whatsapp_contact',
        consentVersion: 1,
        payload: { birthDate: '1995-01-01' },
      },
    },
    waWithBirthDate.res,
    db.createExecutor(),
    t0
  );
  assert.equal(waWithBirthDate.state.statusCode, 403);
  assert.equal((waWithBirthDate.state.body as { error: string }).error, 'FORBIDDEN_PERSONAL_FIELD');
  assert.equal(db.users.get('user_synth_leader')?.birth_date, initialBd);

  const emptyPersonalPayload = createMockRes();
  await handleV2Consents(
    {
      method: 'PUT',
      url: '/api/v2/consents?scope=personal-data',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: leaderAuth.cookieHeader,
        'x-csrf-token': leaderAuth.csrfToken,
      },
      body: {
        purpose: 'whatsapp_contact',
        consentVersion: 1,
        payload: {},
      },
    },
    emptyPersonalPayload.res,
    db.createExecutor(),
    t0
  );
  assert.equal(emptyPersonalPayload.state.statusCode, 400);
  assert.equal((emptyPersonalPayload.state.body as { error: string }).error, 'INVALID_PERSONAL_PAYLOAD');

  // P0-1: whatsapp_contact valido actualiza solo whatsapp
  const validWaUpdate = createMockRes();
  await handleV2Consents(
    {
      method: 'PUT',
      url: '/api/v2/consents?scope=personal-data',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: leaderAuth.cookieHeader,
        'x-csrf-token': leaderAuth.csrfToken,
      },
      body: {
        purpose: 'whatsapp_contact',
        consentVersion: 1,
        payload: { whatsapp: '+525599990000' },
      },
    },
    validWaUpdate.res,
    db.createExecutor(),
    t0
  );
  assert.equal(validWaUpdate.state.statusCode, 200);
  assert.equal(db.users.get('user_synth_leader')?.whatsapp, '+525599990000');
  assert.equal(db.users.get('user_synth_leader')?.birth_date, initialBd);

  // P0-1: birthday_greetings rechaza whatsapp (403)
  const bdWithWhatsapp = createMockRes();
  await handleV2Consents(
    {
      method: 'PUT',
      url: '/api/v2/consents?scope=personal-data',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: leaderAuth.cookieHeader,
        'x-csrf-token': leaderAuth.csrfToken,
      },
      body: {
        purpose: 'birthday_greetings',
        consentVersion: 1,
        payload: { whatsapp: initialWa },
      },
    },
    bdWithWhatsapp.res,
    db.createExecutor(),
    t0
  );
  assert.equal(bdWithWhatsapp.state.statusCode, 403);
  assert.equal((bdWithWhatsapp.state.body as { error: string }).error, 'FORBIDDEN_PERSONAL_FIELD');
  assert.equal(db.users.get('user_synth_leader')?.whatsapp, '+525599990000');

  // P0-2: fechas invalidas o futuras en birthday_greetings -> 400 INVALID_BIRTH_DATE sin mutar BD
  for (const invalidBirthDate of ['12/05/1990', '1990-02-30', '2026-12-08', '']) {
    const badBdRes = createMockRes();
    await handleV2Consents(
      {
        method: 'PUT',
        url: '/api/v2/consents?scope=personal-data',
        headers: {
          host: 'lidacta.test',
          origin: 'https://lidacta.test',
          cookie: leaderAuth.cookieHeader,
          'x-csrf-token': leaderAuth.csrfToken,
        },
        body: {
          purpose: 'birthday_greetings',
          consentVersion: 1,
          payload: { birthDate: invalidBirthDate },
        },
      },
      badBdRes.res,
      db.createExecutor(),
      t0
    );
    assert.equal(badBdRes.state.statusCode, 400);
    assert.equal((badBdRes.state.body as { error: string }).error, 'INVALID_BIRTH_DATE');
    assert.equal(db.users.get('user_synth_leader')?.birth_date, initialBd);
  }

  // P0-2: birthday_greetings valido y null para limpiar fecha
  const validBdRes = createMockRes();
  await handleV2Consents(
    {
      method: 'PUT',
      url: '/api/v2/consents?scope=personal-data',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: leaderAuth.cookieHeader,
        'x-csrf-token': leaderAuth.csrfToken,
      },
      body: {
        purpose: 'birthday_greetings',
        consentVersion: 1,
        payload: { birthDate: '1991-03-15' },
      },
    },
    validBdRes.res,
    db.createExecutor(),
    t0
  );
  assert.equal(validBdRes.state.statusCode, 200);
  assert.equal(db.users.get('user_synth_leader')?.birth_date, '1991-03-15');

  const clearBdRes = createMockRes();
  await handleV2Consents(
    {
      method: 'PUT',
      url: '/api/v2/consents?scope=personal-data',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: leaderAuth.cookieHeader,
        'x-csrf-token': leaderAuth.csrfToken,
      },
      body: {
        purpose: 'birthday_greetings',
        consentVersion: 1,
        payload: { birthDate: null },
      },
    },
    clearBdRes.res,
    db.createExecutor(),
    t0
  );
  assert.equal(clearBdRes.state.statusCode, 200);
  assert.equal(db.users.get('user_synth_leader')?.birth_date, null);

  // P0-3: hr y admin no pueden crear/revocar/sincronizar consentimientos HR ni siquiera para mentorshipId nuevo
  const prevSummaryCount = db.hrSummaries.size;
  const prevConsentEventsCount = db.consentEvents.length;

  for (const authSession of [hrAuth, adminAuth]) {
    const g = createMockRes();
    await handleV2Consents(
      {
        method: 'POST',
        url: '/api/v2/consents?scope=hr-grant',
        headers: {
          host: 'lidacta.test',
          origin: 'https://lidacta.test',
          cookie: authSession.cookieHeader,
          'x-csrf-token': authSession.csrfToken,
        },
        body: { mentorshipId: 'ment_forjada_nuevo' },
      },
      g.res,
      db.createExecutor(),
      t0
    );
    assert.equal(g.state.statusCode, 403);
    assert.equal((g.state.body as { error: string }).error, 'FORBIDDEN_CONSENT_OWNER_ONLY');

    const r = createMockRes();
    await handleV2Consents(
      {
        method: 'POST',
        url: '/api/v2/consents?scope=hr-revoke',
        headers: {
          host: 'lidacta.test',
          origin: 'https://lidacta.test',
          cookie: authSession.cookieHeader,
          'x-csrf-token': authSession.csrfToken,
        },
        body: { mentorshipId: 'ment_forjada_nuevo' },
      },
      r.res,
      db.createExecutor(),
      t0
    );
    assert.equal(r.state.statusCode, 403);
    assert.equal((r.state.body as { error: string }).error, 'FORBIDDEN_CONSENT_OWNER_ONLY');
  }
  assert.equal(db.hrSummaries.size, prevSummaryCount);
  assert.equal(db.consentEvents.length, prevConsentEventsCount);

  // P0-4: DELETE /api/v2/invitations valida UUID (400), UUID valido inexistente (404) y existente (200)
  for (const badInvId of ['', '   ', 'inv_no_uuid', '12345']) {
    const badDel = createMockRes();
    await handleV2Invitations(
      {
        method: 'DELETE',
        url: `/api/v2/invitations?id=${encodeURIComponent(badInvId)}`,
        headers: {
          host: 'lidacta.test',
          origin: 'https://lidacta.test',
          cookie: adminAuth.cookieHeader,
          'x-csrf-token': adminAuth.csrfToken,
        },
      },
      badDel.res,
      db.createExecutor(),
      t0
    );
    assert.equal(badDel.state.statusCode, 400);
    assert.equal((badDel.state.body as { error: string }).error, 'INVALID_INVITATION_ID');
  }

  const notFoundUuid = createMockRes();
  await handleV2Invitations(
    {
      method: 'DELETE',
      url: '/api/v2/invitations?id=00000000-0000-4000-8000-999999999999',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: adminAuth.cookieHeader,
        'x-csrf-token': adminAuth.csrfToken,
      },
    },
    notFoundUuid.res,
    db.createExecutor(),
    t0
  );
  assert.equal(notFoundUuid.state.statusCode, 404);
  assert.equal((notFoundUuid.state.body as { error: string }).error, 'INVITATION_NOT_FOUND');

  // P0-5: PATCH /api/v2/companies rechaza null, "", booleanos, strings, objetos, arreglos, negativos y decimales sin modificar empresa ni auditar
  const beforeCompany = { ...db.companies.get('comp_synth_pilot')! };
  const beforeAuditLen = db.quotaAuditLogs.length;

  const badQuotaBodies: Array<Record<string, unknown>> = [
    { companyId: 'comp_synth_pilot', leaderSeatLimit: null, hrSeatLimit: 2 },
    { companyId: 'comp_synth_pilot', leaderSeatLimit: '', hrSeatLimit: 2 },
    { companyId: 'comp_synth_pilot', leaderSeatLimit: false, hrSeatLimit: 2 },
    { companyId: 'comp_synth_pilot', leaderSeatLimit: '4', hrSeatLimit: 2 },
    { companyId: 'comp_synth_pilot', leaderSeatLimit: {}, hrSeatLimit: [] },
    { companyId: 'comp_synth_pilot', leaderSeatLimit: -1, hrSeatLimit: 2 },
    { companyId: 'comp_synth_pilot', leaderSeatLimit: 2.5, hrSeatLimit: 2 },
    { companyId: 'comp_synth_pilot' },
  ];

  for (const quotaBody of badQuotaBodies) {
    const badQuotaRes = createMockRes();
    await handleV2Companies(
      {
        method: 'PATCH',
        url: '/api/v2/companies',
        headers: {
          host: 'lidacta.test',
          origin: 'https://lidacta.test',
          cookie: adminAuth.cookieHeader,
          'x-csrf-token': adminAuth.csrfToken,
        },
        body: quotaBody,
      },
      badQuotaRes.res,
      db.createExecutor(),
      t0
    );
    assert.equal(badQuotaRes.state.statusCode, 400);
    assert.equal((badQuotaRes.state.body as { error: string }).error, 'INVALID_QUOTA_LIMITS');
  }

  assert.equal(db.companies.get('comp_synth_pilot')?.leader_seat_limit, beforeCompany.leader_seat_limit);
  assert.equal(db.companies.get('comp_synth_pilot')?.hr_seat_limit, beforeCompany.hr_seat_limit);
  assert.equal(db.quotaAuditLogs.length, beforeAuditLen);

  // Caso valido de cupo (0 permitido como entero no negativo) -> 200 y audita
  const okZeroQuotaRes = createMockRes();
  await handleV2Companies(
    {
      method: 'PATCH',
      url: '/api/v2/companies',
      headers: {
        host: 'lidacta.test',
        origin: 'https://lidacta.test',
        cookie: adminAuth.cookieHeader,
        'x-csrf-token': adminAuth.csrfToken,
      },
      body: { companyId: 'comp_synth_pilot', leaderSeatLimit: 0, hrSeatLimit: 2, reason: 'Ajuste valido' },
    },
    okZeroQuotaRes.res,
    db.createExecutor(),
    t0
  );
  assert.equal(okZeroQuotaRes.state.statusCode, 200);
  assert.equal(db.companies.get('comp_synth_pilot')?.leader_seat_limit, 0);
  assert.equal(db.quotaAuditLogs.length, beforeAuditLen + 1);
});

