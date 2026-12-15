import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import express, { type Request, type Response } from 'express';
import { app as realServerApp } from '../server';
import { routeV2Request } from '../api/v2';
import { hashPasswordArgon2id } from '../api/_db/password';
import { resetSupabasePoolForTests } from '../api/_db/supabaseClient';
import { CSRF_COOKIE_NAME, SESSION_COOKIE_NAME, sha256Hex } from '../api/_db/auth';
import type {
  AccountClassification,
  DbQueryExecutor,
  DbQueryResult,
  EntityStatus,
  InvitationStatus,
  UserRole,
} from '../api/_db/types';
import { authService, clearClientSessionStorage } from '../src/services/authService';
import { userService, clearLocalUsersCache } from '../src/services/userService';
import { v2AdminService } from '../src/services/v2AdminService';

interface SimCompany {
  id: string;
  name: string;
  status: EntityStatus;
  is_test_company: boolean;
  leader_seat_limit: number;
  hr_seat_limit: number;
  industry: string | null;
  values: string | null;
  philosophy: string | null;
  culture: string | null;
  work_rhythm: string | null;
  expected_competencies: string[];
  web_links: Array<{ title: string; url: string }>;
  attachments: Array<{ name: string; size: string; type: string; date: string }>;
  created_at: string;
  updated_at: string;
}

interface SimUser {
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
  direct_reports: number | null;
  avatar_url: string | null;
  is_profile_completed: boolean;
  birth_date: string | null;
  whatsapp: string | null;
  created_at: string;
  updated_at: string;
}

interface SimInvitation {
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

interface SimSession {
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

interface SimResetToken {
  id: string;
  user_id: string;
  token_hash: string;
  expires_at: string;
  used_at: string | null;
  created_at: string;
}

class Frente1SqlSimulator {
  public companies = new Map<string, SimCompany>();
  public users = new Map<string, SimUser>();
  public invitations = new Map<string, SimInvitation>();
  public sessions = new Map<string, SimSession>();
  public resetTokens = new Map<string, SimResetToken>();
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
  public quotaAuditLogs: Array<Record<string, unknown>> = [];
  private seq = 10;

  private nextUuid(): string {
    this.seq += 1;
    return `00000000-0000-4000-8000-${String(this.seq).padStart(12, '0')}`;
  }

  public createExecutor(): DbQueryExecutor {
    const db = this;
    return {
      async query<Row = Record<string, unknown>>(
        sql: string,
        params: readonly unknown[] = []
      ): Promise<DbQueryResult<Row>> {
        const q = sql.replace(/\s+/g, ' ').trim();

        if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') {
          return { rows: [], rowCount: 0 };
        }

        // 1. Companies catalog / create / context / quotas
        if (
          q.startsWith(
            'SELECT id, name, status, is_test_company, leader_seat_limit, hr_seat_limit, industry'
          )
        ) {
          if (q.includes('WHERE id = $1')) {
            const c = db.companies.get(String(params[0]));
            return { rows: c ? ([{ ...c }] as unknown as Row[]) : [], rowCount: c ? 1 : 0 };
          }
          const rows = Array.from(db.companies.values())
            .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.name.localeCompare(b.name))
            .map((c) => ({ ...c }));
          return { rows: rows as unknown as Row[], rowCount: rows.length };
        }

        if (q === 'SELECT id FROM companies WHERE id = $1') {
          const c = db.companies.get(String(params[0]));
          return { rows: c ? ([{ id: c.id }] as unknown as Row[]) : [], rowCount: c ? 1 : 0 };
        }

        if (q.startsWith('INSERT INTO companies (')) {
          const company: SimCompany = {
            id: String(params[0]),
            name: String(params[1]),
            status: 'active',
            is_test_company: Boolean(params[2]),
            leader_seat_limit: Number(params[3]),
            hr_seat_limit: Number(params[4]),
            industry: params[5] ? String(params[5]) : null,
            values: params[6] ? String(params[6]) : null,
            philosophy: params[7] ? String(params[7]) : null,
            culture: params[8] ? String(params[8]) : null,
            work_rhythm: params[9] ? String(params[9]) : null,
            expected_competencies: JSON.parse(String(params[10] || '[]')),
            web_links: JSON.parse(String(params[11] || '[]')),
            attachments: JSON.parse(String(params[12] || '[]')),
            created_at: String(params[13]),
            updated_at: String(params[13]),
          };
          db.companies.set(company.id, company);
          return { rows: [{ ...company }] as unknown as Row[], rowCount: 1 };
        }

        if (q.startsWith('UPDATE companies SET name = $2')) {
          const c = db.companies.get(String(params[0]));
          if (!c) return { rows: [], rowCount: 0 };
          c.name = String(params[1]);
          c.status = params[2] as EntityStatus;
          c.industry = params[3] ? String(params[3]) : null;
          c.values = params[4] ? String(params[4]) : null;
          c.philosophy = params[5] ? String(params[5]) : null;
          c.culture = params[6] ? String(params[6]) : null;
          c.work_rhythm = params[7] ? String(params[7]) : null;
          c.expected_competencies = JSON.parse(String(params[8] || '[]'));
          c.web_links = JSON.parse(String(params[9] || '[]'));
          c.attachments = JSON.parse(String(params[10] || '[]'));
          c.updated_at = String(params[11]);
          return { rows: [{ ...c }] as unknown as Row[], rowCount: 1 };
        }

        if (
          q.startsWith(
            'SELECT id, name, status, is_test_company, leader_seat_limit, hr_seat_limit FROM companies'
          )
        ) {
          const c = db.companies.get(String(params[0]));
          return { rows: c ? ([{ ...c }] as unknown as Row[]) : [], rowCount: c ? 1 : 0 };
        }

        if (q.startsWith('UPDATE companies SET leader_seat_limit')) {
          const c = db.companies.get(String(params[0]));
          if (c) {
            c.leader_seat_limit = Number(params[1]);
            c.hr_seat_limit = Number(params[2]);
          }
          return { rows: [], rowCount: c ? 1 : 0 };
        }

        if (q.startsWith('INSERT INTO company_quota_audit_logs')) {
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

        // 2. Auth attempts
        if (
          q.startsWith(
            'SELECT identifier_hash, failed_count, first_failed_at, locked_until FROM auth_login_attempts'
          )
        ) {
          const a = db.attempts.get(String(params[0]));
          return { rows: a ? ([{ ...a }] as unknown as Row[]) : [], rowCount: a ? 1 : 0 };
        }
        if (q.startsWith('INSERT INTO auth_login_attempts')) {
          db.attempts.set(String(params[0]), {
            identifier_hash: String(params[0]),
            failed_count: Number(params[1]),
            first_failed_at: params[2] ? String(params[2]) : null,
            locked_until: params[3] ? String(params[3]) : null,
            updated_at: String(params[4]),
          });
          return { rows: [], rowCount: 1 };
        }
        if (q.startsWith('DELETE FROM auth_login_attempts')) {
          db.attempts.delete(String(params[0]));
          return { rows: [], rowCount: 1 };
        }

        // 3. Users lookup / directory / mutations
        if (
          q.includes('FROM users u JOIN companies c ON c.id = u.company_id WHERE LOWER(TRIM(u.email)) = $1')
        ) {
          const email = String(params[0]).trim().toLowerCase();
          const u = Array.from(db.users.values()).find(
            (x) => x.email.trim().toLowerCase() === email
          );
          if (!u) return { rows: [], rowCount: 0 };
          const c = db.companies.get(u.company_id);
          return {
            rows: [
              {
                ...u,
                company_name: c?.name ?? '',
                company_status: c?.status ?? 'inactive',
              } as unknown as Row,
            ],
            rowCount: 1,
          };
        }

        if (q.startsWith('SELECT id FROM users WHERE LOWER(TRIM(email)) = $1')) {
          const email = String(params[0]).trim().toLowerCase();
          const u = Array.from(db.users.values()).find(
            (x) => x.email.trim().toLowerCase() === email
          );
          return { rows: u ? ([{ id: u.id }] as unknown as Row[]) : [], rowCount: u ? 1 : 0 };
        }

        if (
          q.startsWith(
            'SELECT u.id, u.company_id, c.name AS company_name, u.role, u.email, u.name, u.status'
          )
        ) {
          if (q.includes('WHERE u.id = $1 FOR UPDATE')) {
            const u = db.users.get(String(params[0]));
            if (!u) return { rows: [], rowCount: 0 };
            const c = db.companies.get(u.company_id);
            return {
              rows: [{ ...u, company_name: c?.name ?? '' } as unknown as Row],
              rowCount: 1,
            };
          }

          if (q.includes('WHERE u.id = $1 AND u.company_id = $2')) {
            const u = db.users.get(String(params[0]));
            if (!u || u.company_id !== String(params[1])) return { rows: [], rowCount: 0 };
            const c = db.companies.get(u.company_id);
            return {
              rows: [{ ...u, company_name: c?.name ?? '' } as unknown as Row],
              rowCount: 1,
            };
          }

          if (q.includes('WHERE u.company_id = $1')) {
            const targetCompanyId = String(params[0]);
            const actorUserId = String(params[1]);
            const rows = Array.from(db.users.values())
              .filter((u) => u.company_id === targetCompanyId)
              .map((u) => {
                const c = db.companies.get(u.company_id);
                return {
                  ...u,
                  company_name: c?.name ?? '',
                  birth_date: u.id === actorUserId ? u.birth_date : null,
                  whatsapp: u.id === actorUserId ? u.whatsapp : null,
                };
              });
            return { rows: rows as unknown as Row[], rowCount: rows.length };
          }

          const actorUserId = String(params[0]);
          const rows = Array.from(db.users.values()).map((u) => {
            const c = db.companies.get(u.company_id);
            return {
              ...u,
              company_name: c?.name ?? '',
              birth_date: u.id === actorUserId ? u.birth_date : null,
              whatsapp: u.id === actorUserId ? u.whatsapp : null,
            };
          });
          return { rows: rows as unknown as Row[], rowCount: rows.length };
        }

        if (
          q.startsWith(
            'SELECT id, company_id, role, email, name, status, account_classification FROM users WHERE company_id = $1'
          )
        ) {
          const rows = Array.from(db.users.values())
            .filter((u) => u.company_id === String(params[0]))
            .map((u) => ({ ...u }));
          return { rows: rows as unknown as Row[], rowCount: rows.length };
        }

        if (
          q.startsWith(
            'SELECT id, company_id, role, email, name, status, account_classification FROM users WHERE id = $1 FOR UPDATE'
          )
        ) {
          const u = db.users.get(String(params[0]));
          return { rows: u ? ([{ ...u }] as unknown as Row[]) : [], rowCount: u ? 1 : 0 };
        }

        if (q.startsWith('INSERT INTO users')) {
          const user: SimUser = {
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
            direct_reports: null,
            avatar_url: null,
            is_profile_completed: false,
            birth_date: null,
            whatsapp: null,
            created_at: String(params[6]),
            updated_at: String(params[6]),
          };
          db.users.set(user.id, user);
          return { rows: [], rowCount: 1 };
        }

        if (q.startsWith('UPDATE users SET name = $2')) {
          const u = db.users.get(String(params[0]));
          if (!u) return { rows: [], rowCount: 0 };
          u.name = String(params[1]);
          u.position = params[2] ? String(params[2]) : null;
          u.area = params[3] ? String(params[3]) : null;
          u.direct_reports = params[4] !== null && params[4] !== undefined ? Number(params[4]) : null;
          u.avatar_url = params[5] ? String(params[5]) : null;
          u.is_profile_completed = Boolean(params[6]);
          u.status = params[7] as EntityStatus;
          u.birth_date = params[8] ? String(params[8]) : null;
          u.whatsapp = params[9] ? String(params[9]) : null;
          u.updated_at = String(params[10]);
          return { rows: [], rowCount: 1 };
        }

        if (q.startsWith('UPDATE users SET password_hash = $2')) {
          const u = db.users.get(String(params[0]));
          if (!u || u.status !== 'active') return { rows: [], rowCount: 0 };
          u.password_hash = String(params[1]);
          u.updated_at = String(params[2]);
          return { rows: [{ email: u.email } as unknown as Row], rowCount: 1 };
        }

        if (q.startsWith("UPDATE users SET status = 'inactive'")) {
          const u = db.users.get(String(params[0]));
          if (u) {
            u.status = 'inactive';
            u.updated_at = String(params[1]);
          }
          return { rows: [], rowCount: u ? 1 : 0 };
        }

        // 4. Sessions
        if (q.startsWith('INSERT INTO auth_sessions')) {
          const id = db.nextUuid();
          db.sessions.set(id, {
            id,
            user_id: String(params[0]),
            company_id: String(params[1]),
            token_hash: String(params[2]),
            expires_at: String(params[3]),
            absolute_expires_at: String(params[4]),
            revoked_at: null,
            last_seen_at: String(params[5]),
            created_at: String(params[5]),
          });
          return { rows: [{ id } as unknown as Row], rowCount: 1 };
        }

        if (q.includes('FROM auth_sessions s JOIN users u')) {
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
                position: u.position,
                area: u.area,
                direct_reports: u.direct_reports,
                avatar_url: u.avatar_url,
                is_profile_completed: u.is_profile_completed,
                company_name: c.name,
                user_status: u.status,
                company_status: c.status,
              } as unknown as Row,
            ],
            rowCount: 1,
          };
        }

        if (q.startsWith('UPDATE auth_sessions SET expires_at = $2')) {
          const s = db.sessions.get(String(params[0]));
          if (s) {
            s.expires_at = String(params[1]);
            s.last_seen_at = String(params[2]);
          }
          return { rows: [], rowCount: s ? 1 : 0 };
        }

        if (q.startsWith('UPDATE auth_sessions SET revoked_at = $2 WHERE token_hash = $1')) {
          let count = 0;
          for (const s of db.sessions.values()) {
            if (s.token_hash === String(params[0]) && s.revoked_at === null) {
              s.revoked_at = String(params[1]);
              count += 1;
            }
          }
          return { rows: [], rowCount: count };
        }

        if (q.startsWith('UPDATE auth_sessions SET revoked_at = $2 WHERE user_id = $1')) {
          let count = 0;
          for (const s of db.sessions.values()) {
            if (s.user_id === String(params[0]) && s.revoked_at === null) {
              s.revoked_at = String(params[1]);
              count += 1;
            }
          }
          return { rows: [], rowCount: count };
        }

        // 5. Reset tokens
        if (q.startsWith('INSERT INTO password_reset_tokens')) {
          const id = db.nextUuid();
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

        if (q.startsWith('UPDATE password_reset_tokens SET used_at = $2')) {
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

        // 6. Invitations
        if (
          q.startsWith('SELECT id, company_id, email, role, status, expires_at') &&
          q.includes("status = 'pending'")
        ) {
          const rows = Array.from(db.invitations.values())
            .filter((i) => i.company_id === String(params[0]) && i.status === 'pending')
            .map((i) => ({ ...i }));
          return { rows: rows as unknown as Row[], rowCount: rows.length };
        }

        if (
          q.startsWith('SELECT id, company_id, email, role, status, expires_at FROM invitations WHERE company_id = $1')
        ) {
          const rows = Array.from(db.invitations.values())
            .filter((i) => i.company_id === String(params[0]))
            .sort((a, b) => b.created_at.localeCompare(a.created_at))
            .map((i) => ({ ...i }));
          return { rows: rows as unknown as Row[], rowCount: rows.length };
        }

        if (q.startsWith("SELECT * FROM invitations WHERE LOWER(TRIM(email)) = $1 AND status = 'pending'")) {
          const email = String(params[0]).trim().toLowerCase();
          const inv = Array.from(db.invitations.values()).find(
            (i) => i.email.trim().toLowerCase() === email && i.status === 'pending'
          );
          return { rows: inv ? ([{ ...inv }] as unknown as Row[]) : [], rowCount: inv ? 1 : 0 };
        }

        if (q.startsWith("UPDATE invitations SET status = 'expired'")) {
          const inv = db.invitations.get(String(params[0]));
          if (inv) inv.status = 'expired';
          return { rows: [], rowCount: inv ? 1 : 0 };
        }

        if (q.startsWith('INSERT INTO invitations')) {
          const id = db.nextUuid();
          const inv: SimInvitation = {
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
          return { rows: [{ ...inv }] as unknown as Row[], rowCount: 1 };
        }

        if (q.startsWith('SELECT * FROM invitations WHERE token_hash = $1 FOR UPDATE')) {
          const inv = Array.from(db.invitations.values()).find(
            (i) => i.token_hash === String(params[0])
          );
          return { rows: inv ? ([{ ...inv }] as unknown as Row[]) : [], rowCount: inv ? 1 : 0 };
        }

        if (q.startsWith('SELECT * FROM invitations WHERE id = $1 FOR UPDATE')) {
          const inv = db.invitations.get(String(params[0]));
          return { rows: inv ? ([{ ...inv }] as unknown as Row[]) : [], rowCount: inv ? 1 : 0 };
        }

        if (q.startsWith("UPDATE invitations SET status = 'accepted'")) {
          const inv = db.invitations.get(String(params[0]));
          if (!inv || inv.status !== 'pending') return { rows: [], rowCount: 0 };
          inv.status = 'accepted';
          inv.accepted_by_user_id = String(params[1]);
          inv.accepted_at = String(params[2]);
          return { rows: [{ ...inv }] as unknown as Row[], rowCount: 1 };
        }

        if (q.startsWith("UPDATE invitations SET status = 'revoked'")) {
          const inv = db.invitations.get(String(params[0]));
          if (!inv) return { rows: [], rowCount: 0 };
          inv.status = 'revoked';
          inv.revoked_at = String(params[1]);
          return { rows: [{ ...inv }] as unknown as Row[], rowCount: 1 };
        }

        throw new Error(`Unhandled SQL in Frente1SqlSimulator: ${q}`);
      },
    };
  }
}

class BrowserCookieBridge {
  public cookies = new Map<string, string>();

  public syncDocumentCookie() {
    const csrf = this.cookies.get(CSRF_COOKIE_NAME);
    (globalThis as any).document = {
      cookie: csrf ? `${CSRF_COOKIE_NAME}=${encodeURIComponent(csrf)}` : '',
    };
  }

  public applySetCookieHeaders(setCookieHeaders: string[]) {
    for (const raw of setCookieHeaders) {
      const firstPart = raw.split(';')[0] || '';
      const eq = firstPart.indexOf('=');
      if (eq === -1) continue;
      const name = firstPart.slice(0, eq).trim();
      const val = firstPart.slice(eq + 1).trim();
      if (!val || raw.toLowerCase().includes('max-age=0')) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, decodeURIComponent(val));
      }
    }
    this.syncDocumentCookie();
  }

  public toCookieHeader(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join('; ');
  }

  public clearAll() {
    this.cookies.clear();
    this.syncDocumentCookie();
  }
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

async function startHttpServer(
  expressApp: express.Express
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = http.createServer(expressApp);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to resolve ephemeral HTTP server address');
  }
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

test('Frente 1 — Servidor Express real fail-closed sin DB y cierres de seguridad legacy intactos', async () => {
  const prevPooler = process.env.SUPABASE_DB_POOLER_URL;
  const prevDbUrl = process.env.DATABASE_URL;
  delete process.env.SUPABASE_DB_POOLER_URL;
  delete process.env.DATABASE_URL;
  await resetSupabasePoolForTests();

  const { baseUrl, close } = await startHttpServer(realServerApp);
  try {
    const v2Routes = [
      { method: 'GET', path: '/api/v2/auth?action=session' },
      { method: 'GET', path: '/api/v2/companies?scope=catalog' },
      { method: 'GET', path: '/api/v2/users?view=directory' },
      { method: 'GET', path: '/api/v2/invitations?companyId=comp_lidacta' },
      { method: 'GET', path: '/api/v2/consents?scope=hr-summaries' },
    ];

    for (const r of v2Routes) {
      const res = await fetch(`${baseUrl}${r.path}`, { method: r.method });
      const json = (await res.json()) as Record<string, unknown>;
      assert.equal(res.status, 503, `${r.path} must fail closed with 503 when DB is unconfigured`);
      assert.equal(json.error, 'DB_NOT_CONFIGURED');
    }

    const unknownRes = await fetch(`${baseUrl}/api/v2/unknown-route`);
    assert.equal(unknownRes.status, 404);
    const unknownJson = (await unknownRes.json()) as Record<string, unknown>;
    assert.equal(unknownJson.error, 'V2_ROUTE_NOT_FOUND');

    const regRes = await fetch(`${baseUrl}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'attacker@example.com' }),
    });
    assert.equal(regRes.status, 403);

    const delRes = await fetch(`${baseUrl}/api/users/user_any`, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 403);

    const sendRes = await fetch(`${baseUrl}/api/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(sendRes.status, 410);

    const welcomeRes = await fetch(`${baseUrl}/api/mail/send-welcome`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(welcomeRes.status, 410);
  } finally {
    await close();
    if (prevPooler !== undefined) process.env.SUPABASE_DB_POOLER_URL = prevPooler;
    if (prevDbUrl !== undefined) process.env.DATABASE_URL = prevDbUrl;
  }
});

test('Frente 1 — Integración HTTP real Express + routeV2Request + servicios frontend (Auth, Empresas, Cupos, Invitaciones, RBAC, Desactivación, Reset)', async () => {
  const sim = new Frente1SqlSimulator();
  const nowIso = '2026-11-01T10:00:00.000Z';

  const adminPass = 'AdminPass!2026';
  const hrPass = 'HrPass!2026';
  const adminHash = await hashPasswordArgon2id(adminPass);
  const hrHash = await hashPasswordArgon2id(hrPass);

  sim.companies.set('comp_lidacta', {
    id: 'comp_lidacta',
    name: 'Lidacta',
    status: 'active',
    is_test_company: false,
    leader_seat_limit: 5,
    hr_seat_limit: 2,
    industry: 'Consultoría',
    values: 'Integridad',
    philosophy: 'Liderazgo consciente',
    culture: 'Cercana',
    work_rhythm: 'Ágil',
    expected_competencies: ['Escucha Activa'],
    web_links: [],
    attachments: [],
    created_at: nowIso,
    updated_at: nowIso,
  });

  sim.companies.set('comp_nova', {
    id: 'comp_nova',
    name: 'Nova Retail',
    status: 'active',
    is_test_company: false,
    leader_seat_limit: 3,
    hr_seat_limit: 2,
    industry: 'Retail',
    values: 'Servicio',
    philosophy: 'Cercanía',
    culture: 'Dinámica',
    work_rhythm: 'Operativo',
    expected_competencies: ['Delegación'],
    web_links: [],
    attachments: [],
    created_at: nowIso,
    updated_at: nowIso,
  });

  sim.users.set('user_admin_1', {
    id: 'user_admin_1',
    company_id: 'comp_lidacta',
    role: 'admin',
    email: 'admin@lidacta.com',
    name: 'Tania Admin',
    status: 'active',
    account_classification: 'production',
    password_hash: adminHash,
    position: 'Directora',
    area: 'Dirección',
    direct_reports: 4,
    avatar_url: null,
    is_profile_completed: true,
    birth_date: '1988-05-12',
    whatsapp: '+525500000001',
    created_at: nowIso,
    updated_at: nowIso,
  });

  sim.users.set('user_hr_nova', {
    id: 'user_hr_nova',
    company_id: 'comp_nova',
    role: 'hr',
    email: 'rh@nova.com',
    name: 'Elena RH',
    status: 'active',
    account_classification: 'production',
    password_hash: hrHash,
    position: 'People Partner',
    area: 'Talento',
    direct_reports: 2,
    avatar_url: null,
    is_profile_completed: true,
    birth_date: '1991-03-20',
    whatsapp: '+525500000002',
    created_at: nowIso,
    updated_at: nowIso,
  });

  const testApp = express();
  testApp.use(express.json({ limit: '1mb' }));
  testApp.all(['/api/v2', '/api/v2/:route'], async (req: Request, res: Response) => {
    const routeParam = typeof req.params?.route === 'string' ? req.params.route : undefined;
    return routeV2Request(
      {
        method: req.method,
        url: req.originalUrl || req.url,
        query: {
          ...(req.query as Record<string, string | string[] | undefined>),
          ...(routeParam ? { __v2Route: routeParam } : {}),
        },
        headers: req.headers as Record<string, string | string[] | undefined>,
        body: req.body,
      },
      res,
      sim.createExecutor()
    );
  });

  const { baseUrl, close } = await startHttpServer(testApp);
  const originalFetch = globalThis.fetch;
  const originalApiBaseUrl = process.env.API_BASE_URL;
  const originalAppUrl = process.env.APP_URL;
  const originalAllowedOrigins = process.env.ALLOWED_ORIGINS;
  const originalDocument = (globalThis as any).document;
  const originalLocalStorage = (globalThis as any).localStorage;

  const cookieBridge = new BrowserCookieBridge();
  (globalThis as any).localStorage = createMemoryStorage();
  process.env.API_BASE_URL = baseUrl;
  process.env.APP_URL = baseUrl;
  process.env.ALLOWED_ORIGINS = baseUrl;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const resolvedUrl = rawUrl.startsWith('/') ? `${baseUrl}${rawUrl}` : rawUrl;
    const headers = new Headers(init?.headers || {});
    if (!headers.has('Origin')) {
      headers.set('Origin', baseUrl);
    }
    const cookieHeader = cookieBridge.toCookieHeader();
    if (cookieHeader) {
      headers.set('Cookie', cookieHeader);
    }
    const response = await originalFetch(resolvedUrl, {
      ...init,
      headers,
    });
    const getSetCookie = (response.headers as any).getSetCookie;
    if (typeof getSetCookie === 'function') {
      const setCookies: string[] = getSetCookie.call(response.headers);
      if (setCookies.length > 0) {
        cookieBridge.applySetCookieHeaders(setCookies);
      }
    }
    return response;
  }) as typeof fetch;

  try {
    // 1. Unauthenticated session check fails closed
    const anonSession = await authService.fetchSession();
    assert.equal(anonSession.authenticated, false);
    assert.equal(anonSession.statusCode, 401);

    // 2. Admin login + session verification
    const adminLogin = await authService.login('admin@lidacta.com', adminPass);
    assert.equal(adminLogin.success, true);
    assert.equal(adminLogin.user?.role, 'admin');
    assert.equal(adminLogin.user?.companyName, 'Lidacta');
    assert.ok(cookieBridge.cookies.has(SESSION_COOKIE_NAME));
    assert.ok(cookieBridge.cookies.has(CSRF_COOKIE_NAME));

    const adminSession = await authService.fetchSession();
    assert.equal(adminSession.authenticated, true);
    assert.equal(adminSession.user?.id, 'user_admin_1');
    assert.equal(adminSession.user?.position, 'Directora');

    // 3. Create new company via v2AdminService + update context
    const createdCompanyRes = await v2AdminService.createCompany({
      id: 'comp_acme',
      name: 'Acme Liderazgo',
      leaderSeatLimit: 1,
      hrSeatLimit: 1,
      industry: 'Tecnología',
      values: 'Transparencia',
      expectedCompetencies: ['Comunicación Clara'],
    });
    assert.equal(createdCompanyRes.success, true);
    assert.equal(createdCompanyRes.statusCode, 201);
    assert.equal(createdCompanyRes.data?.company.id, 'comp_acme');

    const updatedContextRes = await v2AdminService.updateCompanyContext('comp_acme', {
      culture: 'Orientada a retroalimentación continua',
      workRhythm: 'Sprints quincenales',
      webLinks: [{ title: 'Manual Cultura', url: 'https://acme.example.com/cultura' }],
      attachments: [{ name: 'guia.pdf', size: '120 KB', type: 'application/pdf', date: '2026-11-01' }],
    });
    assert.equal(updatedContextRes.success, true);
    assert.equal(
      updatedContextRes.data?.company.culture,
      'Orientada a retroalimentación continua'
    );
    assert.equal(updatedContextRes.data?.company.webLinks?.length, 1);

    const companiesCatalog = await v2AdminService.getCompanies();
    assert.equal(companiesCatalog.success, true);
    assert.equal(companiesCatalog.data?.companies.length, 3);

    // 4. Quotas + Invitations reservation, revocation & enforcement
    const usage0 = await v2AdminService.getCompanySeatUsage('comp_acme');
    assert.equal(usage0.success, true);
    assert.equal(usage0.data?.usage.leader.available, 1);

    const invite1 = await v2AdminService.createInvitation({
      companyId: 'comp_acme',
      email: 'lider1@acme.com',
      role: 'leader',
    });
    assert.equal(invite1.success, true);
    assert.ok(invite1.data?.invitationToken);
    assert.ok(invite1.data?.invitationPath?.includes('?inviteToken='));

    // Second invite blocked by quota (limit = 1)
    const inviteBlocked = await v2AdminService.createInvitation({
      companyId: 'comp_acme',
      email: 'lider2@acme.com',
      role: 'leader',
    });
    assert.equal(inviteBlocked.success, false);
    assert.equal(inviteBlocked.statusCode, 409);

    // Revoke first invite -> releases seat
    const revokeRes = await v2AdminService.revokeInvitation(invite1.data!.invitation.id);
    assert.equal(revokeRes.success, true);
    assert.equal(revokeRes.data?.invitation.status, 'revoked');

    // Increase quota to 2 and issue a fresh invitation
    const quotaUpdateRes = await v2AdminService.updateCompanyQuotas({
      companyId: 'comp_acme',
      leaderSeatLimit: 2,
      hrSeatLimit: 1,
      reason: 'Expansión piloto',
    });
    assert.equal(quotaUpdateRes.success, true);
    assert.equal(quotaUpdateRes.data?.company.leaderSeatLimit, 2);

    const invite2 = await v2AdminService.createInvitation({
      companyId: 'comp_acme',
      email: 'lider1@acme.com',
      role: 'leader',
    });
    assert.equal(invite2.success, true);
    const inviteToken = invite2.data!.invitationToken!;

    // Admin directory shows all companies + companyName
    const adminDirRes = await userService.getUsers();
    assert.equal(adminDirRes.success, true);
    assert.equal(adminDirRes.users.length, 2);
    assert.ok(adminDirRes.users.every((u) => Boolean(u.companyName)));

    // 5. Logout Admin, accept invitation as new Leader, login, complete profile
    await authService.logout();
    cookieBridge.clearAll();
    clearClientSessionStorage();
    clearLocalUsersCache();

    const shortAcceptRes = await v2AdminService.acceptInvitation({
      token: inviteToken,
      name: 'Sofía Líder Acme',
      password: 'Short7!',
    });
    assert.equal(shortAcceptRes.success, false);
    assert.equal(shortAcceptRes.statusCode, 400);
    assert.equal(shortAcceptRes.error, 'PASSWORD_TOO_SHORT');

    const newLeaderPass = 'Valid8!!';
    const acceptRes = await v2AdminService.acceptInvitation({
      token: inviteToken,
      name: 'Sofía Líder Acme',
      password: newLeaderPass,
    });
    assert.equal(acceptRes.success, true);
    assert.equal(acceptRes.statusCode, 201);
    const newLeaderId = acceptRes.data!.user.id;

    // Single-use token cannot be reused
    const reuseRes = await v2AdminService.acceptInvitation({
      token: inviteToken,
      name: 'Intruso',
      password: newLeaderPass,
    });
    assert.equal(reuseRes.success, false);

    // Leader login + complete profile
    const leaderLogin = await authService.login('lider1@acme.com', newLeaderPass);
    assert.equal(leaderLogin.success, true);
    assert.equal(leaderLogin.user?.role, 'leader');
    assert.equal(leaderLogin.user?.companyId, 'comp_acme');
    assert.equal(leaderLogin.user?.isProfileCompleted, false);

    const completeRes = await userService.completeProfile({
      companyName: 'Acme Liderazgo',
      position: 'Gerente de Operaciones',
      area: 'Operaciones',
      directReports: 8,
      birthDate: '1992-07-14',
      whatsapp: '+525599998888',
    });
    assert.equal(completeRes.success, true);
    assert.equal(completeRes.user?.isProfileCompleted, true);
    assert.equal(completeRes.user?.position, 'Gerente de Operaciones');

    // Leader RBAC checks
    const leaderDir = await userService.getUsers();
    assert.equal(leaderDir.success, true);
    assert.equal(leaderDir.users.length, 1);
    assert.equal(leaderDir.users[0].id, newLeaderId);
    assert.equal(leaderDir.users[0].birthDate, '1992-07-14');

    const leaderCrossUpdate = await userService.updateUser('user_hr_nova', {
      name: 'Hack',
    });
    assert.equal(leaderCrossUpdate.success, false);
    assert.equal(leaderCrossUpdate.statusCode, 403);

    const leaderSelfRoleEscalation = await userService.updateUser(newLeaderId, {
      role: 'admin',
    });
    assert.equal(leaderSelfRoleEscalation.success, false);
    assert.equal(leaderSelfRoleEscalation.statusCode, 403);

    const leaderCreateCompany = await v2AdminService.createCompany({
      name: 'Unauthorized Co',
    });
    assert.equal(leaderCreateCompany.success, false);
    assert.equal(leaderCreateCompany.statusCode, 403);

    // 6. Password reset flow revokes existing Leader session
    const reqReset = await authService.requestPasswordReset('lider1@acme.com');
    assert.equal(reqReset.success, true);

    // Simulate token captured by mailer and confirm reset
    const rawResetToken = 'reset_tok_integration_verified_2026';
    sim.resetTokens.set('rst_test_manual', {
      id: 'rst_test_manual',
      user_id: newLeaderId,
      token_hash: sha256Hex(rawResetToken),
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      used_at: null,
      created_at: new Date().toISOString(),
    });
    const shortResetRes = await authService.confirmPasswordReset(rawResetToken, 'Reset7!');
    assert.equal(shortResetRes.success, false);
    assert.equal(shortResetRes.statusCode, 400);
    assert.equal(shortResetRes.code, 'PASSWORD_TOO_SHORT');

    const rotatedLeaderPass = 'Valid8#2';
    const confirmReset = await authService.confirmPasswordReset(rawResetToken, rotatedLeaderPass);
    assert.equal(confirmReset.success, true);

    const loginAfterReset = await authService.login('lider1@acme.com', rotatedLeaderPass);
    assert.equal(loginAfterReset.success, true);
    const leaderSessionCookie = cookieBridge.cookies.get(SESSION_COOKIE_NAME)!;
    assert.ok(leaderSessionCookie);

    // 7. HR isolation check (Nova HR only sees Nova, masks personal PII of others, cannot read Acme)
    cookieBridge.clearAll();
    const hrLogin = await authService.login('rh@nova.com', hrPass);
    assert.equal(hrLogin.success, true);
    assert.equal(hrLogin.user?.role, 'hr');

    const hrDir = await userService.getUsers();
    assert.equal(hrDir.success, true);
    assert.equal(hrDir.users.length, 1);
    assert.equal(hrDir.users[0].companyId, 'comp_nova');

    const hrCrossInvites = await v2AdminService.getInvitations('comp_acme');
    assert.equal(hrCrossInvites.success, false);
    assert.equal(hrCrossInvites.statusCode, 403);

    // 8. Admin updates & deactivates Leader -> revokes Leader session and frees seat
    cookieBridge.clearAll();
    await authService.login('admin@lidacta.com', adminPass);

    const adminUpdateLeader = await userService.updateUser(newLeaderId, {
      area: 'Operaciones Regionales',
    });
    assert.equal(adminUpdateLeader.success, true);
    assert.equal(adminUpdateLeader.user?.area, 'Operaciones Regionales');

    const deactivateRes = await userService.deactivateUserV2(newLeaderId);
    assert.equal(deactivateRes.success, true);
    assert.equal(deactivateRes.user?.status, 'inactive');

    // Seat usage back to 2 available after deactivation
    const usageAfterDeactivate = await v2AdminService.getCompanySeatUsage('comp_acme');
    assert.equal(usageAfterDeactivate.success, true);
    assert.equal(usageAfterDeactivate.data?.usage.leader.activeProductionCount, 0);
    assert.equal(usageAfterDeactivate.data?.usage.leader.available, 2);

    // Previous Leader session cookie is now rejected (revoked + user inactive)
    cookieBridge.cookies.set(SESSION_COOKIE_NAME, leaderSessionCookie);
    const revokedLeaderCheck = await authService.fetchSession();
    assert.equal(revokedLeaderCheck.authenticated, false);
    assert.equal(revokedLeaderCheck.statusCode, 401);
  } finally {
    await close();
    globalThis.fetch = originalFetch;
    if (originalApiBaseUrl !== undefined) process.env.API_BASE_URL = originalApiBaseUrl;
    else delete process.env.API_BASE_URL;
    if (originalAppUrl !== undefined) process.env.APP_URL = originalAppUrl;
    else delete process.env.APP_URL;
    if (originalAllowedOrigins !== undefined) process.env.ALLOWED_ORIGINS = originalAllowedOrigins;
    else delete process.env.ALLOWED_ORIGINS;
    (globalThis as any).document = originalDocument;
    (globalThis as any).localStorage = originalLocalStorage;
  }
});

test('Frente 1 UI — retira invitaciones legacy bloqueadas y NewUserModal de interfaces activas manteniendo onboarding V2', () => {
  const appSrc = fs.readFileSync('src/App.tsx', 'utf-8');
  const adminViewSrc = fs.readFileSync('src/components/AdminView.tsx', 'utf-8');
  const modalsSrc = fs.readFileSync('src/components/UserManagementModals.tsx', 'utf-8');
  const welcomeModalSrc = fs.readFileSync('src/components/WelcomeModal.tsx', 'utf-8');
  const navbarSrc = fs.readFileSync('src/components/Navbar.tsx', 'utf-8');

  assert.equal(appSrc.includes('<NewUserModal'), false);
  assert.equal(appSrc.includes('<WelcomeModal'), false);
  assert.equal(navbarSrc.includes('setShowNewUserModal'), false);

  assert.equal(adminViewSrc.includes('sendProfileInvite('), false);
  assert.equal(adminViewSrc.includes('handleSendInviteToUser'), false);
  assert.equal(modalsSrc.includes('onSendInvite'), false);
  assert.equal(welcomeModalSrc.includes('sendProfileInvite('), false);

  // Flujos V2 vigentes conservados
  assert.ok(appSrc.includes('<CompleteProfileView />'));
  assert.ok(modalsSrc.includes('createInvitationV2'));
});

