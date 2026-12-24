import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CSRF_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  sha256Hex,
} from '../api/_db/auth';
import {
  handleV2Mentorships,
  type HttpHandlerRequest,
  type HttpHandlerResponse,
} from '../api/_db/httpHandlers';
import {
  appendMentorshipMessagesTx,
  getMentorshipByIdTx,
  listMentorshipsForActorTx,
  migrateLocalMentorshipTx,
  updateMentorshipTx,
} from '../api/_db/mentorships';
import { resolveV2RouteName } from '../api/v2';
import type {
  AccountClassification,
  DbActorContext,
  DbQueryExecutor,
  DbQueryResult,
  EntityStatus,
  UserRole,
} from '../api/_db/types';

interface SimCompany {
  id: string;
  name: string;
  status: EntityStatus;
  is_test_company: boolean;
}

interface SimUser {
  id: string;
  company_id: string;
  role: UserRole;
  email: string;
  name: string;
  area: string | null;
  status: EntityStatus;
  account_classification: AccountClassification;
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
}

interface SimMentorshipRow {
  id: string;
  leader_id: string;
  company_id: string;
  leader_name: string;
  company_name: string;
  leader_area: string | null;
  title: string;
  initial_challenge: string;
  theme: string;
  priority: 'alta' | 'media' | 'baja';
  current_stage: number;
  stage_ready_to_advance: number | null;
  status: 'active' | 'in_action' | 'completed';
  is_test_session: boolean;
  test_scenario_label: string | null;
  origin_source: 'v2_server' | 'migrated_localstorage';
  clarification_answers: unknown;
  identified_skills: unknown;
  risks_and_impact: string | null;
  leader_contribution: string | null;
  detected_patterns: string | null;
  leader_alternatives: unknown;
  suggested_alternatives: unknown;
  chosen_alternative: string | null;
  wants_practice: boolean | null;
  practice_feedback: string | null;
  stage5_entered_at: string | null;
  action_plan: unknown;
  action_plan_completed: boolean;
  action_plan_completed_at: string | null;
  action_plan_execution_status:
    | 'pending_verification'
    | 'executed'
    | 'not_executed'
    | null;
  stage6_execution_verified: boolean;
  learnings: unknown;
  final_feedback_report: unknown;
  final_report_email_sent: boolean;
  final_report_email_sent_at: string | null;
  final_report_email_id: string | null;
  final_report_email_status: 'sent' | 'failed' | null;
  final_report_email_error: string | null;
  started_at: string;
  last_active_at: string;
  completed_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

interface SimMessageRow {
  id: string;
  mentorship_id: string;
  leader_id: string;
  company_id: string;
  seq_no: number;
  sender: 'lidacta' | 'leader';
  stage: number;
  text: string;
  is_leader_voice_quote: boolean;
  is_error: boolean;
  created_at: string;
}

interface SimStageHistoryRow {
  id: string;
  mentorship_id: string;
  leader_id: string;
  company_id: string;
  stage: number;
  stage_name: string;
  entered_at: string;
  completed_at: string | null;
  duration_minutes: number | null;
  created_at: string;
  updated_at: string;
}

interface SimSkillRow {
  id: string;
  mentorship_id: string;
  leader_id: string;
  company_id: string;
  skill: string;
  cluster: string;
  status: 'vigente' | 'precisada' | 'sustituida' | 'descartada';
  initial_stage: number;
  last_updated_stage: number;
  evidence_history: unknown;
  reconsideration_history: unknown;
  created_at: string;
  updated_at: string;
}

interface SimStage5TrackerRow {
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

interface SimSnapshot {
  mentorships: Map<string, SimMentorshipRow>;
  messages: Map<string, SimMessageRow>;
  stageHistory: Map<string, SimStageHistoryRow>;
  skills: Map<string, SimSkillRow>;
  stage5Trackers: Map<string, SimStage5TrackerRow>;
  stage5EmailEvents: Array<Record<string, unknown>>;
  seqCounter: number;
}

function cloneJson<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

function maxIso(a: string, b: string): string {
  return new Date(a).getTime() >= new Date(b).getTime() ? a : b;
}

function minIso(a: string, b: string): string {
  return new Date(a).getTime() <= new Date(b).getTime() ? a : b;
}

/**
 * Simulador transaccional PostgreSQL en memoria con savepoints para ROLLBACK,
 * serialización real de transacciones (mutex tipo FOR UPDATE) y conteo de consultas.
 */
class MentorshipPgSimulator {
  public companies = new Map<string, SimCompany>();
  public users = new Map<string, SimUser>();
  public sessions = new Map<string, SimSession>();
  public mentorships = new Map<string, SimMentorshipRow>();
  public messages = new Map<string, SimMessageRow>();
  public stageHistory = new Map<string, SimStageHistoryRow>();
  public skills = new Map<string, SimSkillRow>();
  public stage5Trackers = new Map<string, SimStage5TrackerRow>();
  public stage5EmailEvents: Array<Record<string, unknown>> = [];
  public executedQueries: string[] = [];

  private txTail: Promise<void> = Promise.resolve();
  private releaseTx: (() => void) | null = null;
  private snapshot: SimSnapshot | null = null;
  private seqCounter = 1;

  private takeSnapshot(): SimSnapshot {
    return {
      mentorships: new Map(
        Array.from(this.mentorships.entries()).map(([k, v]) => [k, cloneJson(v)])
      ),
      messages: new Map(
        Array.from(this.messages.entries()).map(([k, v]) => [k, cloneJson(v)])
      ),
      stageHistory: new Map(
        Array.from(this.stageHistory.entries()).map(([k, v]) => [k, cloneJson(v)])
      ),
      skills: new Map(
        Array.from(this.skills.entries()).map(([k, v]) => [k, cloneJson(v)])
      ),
      stage5Trackers: new Map(
        Array.from(this.stage5Trackers.entries()).map(([k, v]) => [k, cloneJson(v)])
      ),
      stage5EmailEvents: cloneJson(this.stage5EmailEvents),
      seqCounter: this.seqCounter,
    };
  }

  private restoreSnapshot(snap: SimSnapshot): void {
    this.mentorships = snap.mentorships;
    this.messages = snap.messages;
    this.stageHistory = snap.stageHistory;
    this.skills = snap.skills;
    this.stage5Trackers = snap.stage5Trackers;
    this.stage5EmailEvents = snap.stage5EmailEvents;
    this.seqCounter = snap.seqCounter;
  }

  public addSession(params: {
    userId: string;
    token: string;
    now: Date;
  }): { cookieHeader: string; csrfToken: string } {
    const user = this.users.get(params.userId);
    if (!user) {
      throw new Error(`Usuario no existe en simulador: ${params.userId}`);
    }
    const id = `sess_${this.seqCounter++}`;
    const expiresAt = new Date(params.now.getTime() + 8 * 60 * 60 * 1000).toISOString();
    const absExpires = new Date(params.now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
    this.sessions.set(id, {
      id,
      user_id: user.id,
      company_id: user.company_id,
      token_hash: sha256Hex(params.token),
      expires_at: expiresAt,
      absolute_expires_at: absExpires,
      revoked_at: null,
      last_seen_at: params.now.toISOString(),
    });
    const csrfToken = `csrf_tok_${params.userId}_1234567890abcdef`;
    return {
      cookieHeader: `${SESSION_COOKIE_NAME}=${params.token}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
      csrfToken,
    };
  }

  public createExecutor(): DbQueryExecutor {
    const db = this;
    return {
      async query<Row = Record<string, unknown>>(
        sql: string,
        params: readonly unknown[] = []
      ): Promise<DbQueryResult<Row>> {
        const cleanSql = sql.replace(/\s+/g, ' ').trim();
        db.executedQueries.push(cleanSql);

        if (cleanSql === 'BEGIN') {
          let release!: () => void;
          const prev = db.txTail;
          db.txTail = new Promise<void>((res) => {
            release = res;
          });
          await prev;
          db.releaseTx = release;
          db.snapshot = db.takeSnapshot();
          return { rows: [], rowCount: 0 };
        }
        if (cleanSql === 'COMMIT') {
          db.snapshot = null;
          const rel = db.releaseTx;
          db.releaseTx = null;
          rel?.();
          return { rows: [], rowCount: 0 };
        }
        if (cleanSql === 'ROLLBACK') {
          if (db.snapshot) {
            db.restoreSnapshot(db.snapshot);
            db.snapshot = null;
          }
          const rel = db.releaseTx;
          db.releaseTx = null;
          rel?.();
          return { rows: [], rowCount: 0 };
        }

        // Auth session validation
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
        if (cleanSql.startsWith('UPDATE auth_sessions SET last_seen_at')) {
          const s = db.sessions.get(String(params[0]));
          if (s) s.last_seen_at = String(params[1]);
          return { rows: [], rowCount: s ? 1 : 0 };
        }
        if (cleanSql.startsWith('UPDATE auth_sessions SET expires_at')) {
          const s = db.sessions.get(String(params[0]));
          if (s) {
            s.expires_at = String(params[1]);
            s.last_seen_at = String(params[2]);
          }
          return { rows: [], rowCount: s ? 1 : 0 };
        }

        // Users + companies lookup (mentorships.ts & stage5Followups.ts)
        if (
          cleanSql.includes('FROM users u JOIN companies c ON c.id = u.company_id WHERE u.id = $1')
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
                name: u.name,
                area: u.area,
                status: u.status,
                account_classification: u.account_classification,
                company_name: c.name,
                is_test_company: c.is_test_company,
                company_status: c.status,
              } as unknown as Row,
            ],
            rowCount: 1,
          };
        }

        // Mentorships queries
        if (
          cleanSql.startsWith('SELECT id, leader_id, company_id FROM mentorships WHERE id = $1')
        ) {
          const m = db.mentorships.get(String(params[0]));
          return {
            rows: m
              ? ([
                  {
                    id: m.id,
                    leader_id: m.leader_id,
                    company_id: m.company_id,
                  },
                ] as unknown as Row[])
              : [],
            rowCount: m ? 1 : 0,
          };
        }
        if (cleanSql.startsWith('SELECT * FROM mentorships WHERE id = $1')) {
          const m = db.mentorships.get(String(params[0]));
          return {
            rows: m ? ([cloneJson(m)] as unknown as Row[]) : [],
            rowCount: m ? 1 : 0,
          };
        }
        if (cleanSql.startsWith('SELECT * FROM mentorships WHERE ')) {
          let rows = Array.from(db.mentorships.values());
          if (
            cleanSql.includes(
              'leader_id = $1 AND company_id = $2 AND is_test_session = FALSE AND status = $3'
            )
          ) {
            rows = rows.filter(
              (r) =>
                r.leader_id === String(params[0]) &&
                r.company_id === String(params[1]) &&
                r.is_test_session === false &&
                r.status === String(params[2])
            );
          } else if (
            cleanSql.includes(
              'leader_id = $1 AND company_id = $2 AND is_test_session = FALSE'
            )
          ) {
            rows = rows.filter(
              (r) =>
                r.leader_id === String(params[0]) &&
                r.company_id === String(params[1]) &&
                r.is_test_session === false
            );
          } else if (
            cleanSql.includes(
              'company_id = $1 AND (is_test_session = FALSE OR leader_id = $4) AND leader_id = $2 AND status = $3'
            )
          ) {
            rows = rows.filter(
              (r) =>
                r.company_id === String(params[0]) &&
                (r.is_test_session === false || r.leader_id === String(params[3])) &&
                r.leader_id === String(params[1]) &&
                r.status === String(params[2])
            );
          } else if (
            cleanSql.includes(
              'company_id = $1 AND (is_test_session = FALSE OR leader_id = $3) AND leader_id = $2'
            )
          ) {
            rows = rows.filter(
              (r) =>
                r.company_id === String(params[0]) &&
                (r.is_test_session === false || r.leader_id === String(params[2])) &&
                r.leader_id === String(params[1])
            );
          } else if (
            cleanSql.includes(
              'company_id = $1 AND (is_test_session = FALSE OR leader_id = $3) AND status = $2'
            )
          ) {
            rows = rows.filter(
              (r) =>
                r.company_id === String(params[0]) &&
                (r.is_test_session === false || r.leader_id === String(params[2])) &&
                r.status === String(params[1])
            );
          } else if (
            cleanSql.includes(
              'company_id = $1 AND (is_test_session = FALSE OR leader_id = $2)'
            )
          ) {
            rows = rows.filter(
              (r) =>
                r.company_id === String(params[0]) &&
                (r.is_test_session === false || r.leader_id === String(params[1]))
            );
          } else if (
            cleanSql.includes(
              'company_id = $1 AND is_test_session = FALSE AND leader_id = $2 AND status = $3'
            )
          ) {
            rows = rows.filter(
              (r) =>
                r.company_id === String(params[0]) &&
                r.is_test_session === false &&
                r.leader_id === String(params[1]) &&
                r.status === String(params[2])
            );
          } else if (
            cleanSql.includes(
              'company_id = $1 AND is_test_session = FALSE AND leader_id = $2'
            )
          ) {
            rows = rows.filter(
              (r) =>
                r.company_id === String(params[0]) &&
                r.is_test_session === false &&
                r.leader_id === String(params[1])
            );
          } else if (
            cleanSql.includes(
              'company_id = $1 AND is_test_session = FALSE AND status = $2'
            )
          ) {
            rows = rows.filter(
              (r) =>
                r.company_id === String(params[0]) &&
                r.is_test_session === false &&
                r.status === String(params[1])
            );
          } else if (
            cleanSql.includes('company_id = $1 AND is_test_session = FALSE')
          ) {
            rows = rows.filter(
              (r) =>
                r.company_id === String(params[0]) &&
                r.is_test_session === false
            );
          } else if (cleanSql.includes('leader_id = $1 AND company_id = $2 AND status = $3')) {
            rows = rows.filter(
              (r) =>
                r.leader_id === String(params[0]) &&
                r.company_id === String(params[1]) &&
                r.status === String(params[2])
            );
          } else if (cleanSql.includes('leader_id = $1 AND company_id = $2')) {
            rows = rows.filter(
              (r) =>
                r.leader_id === String(params[0]) &&
                r.company_id === String(params[1])
            );
          } else if (cleanSql.includes('company_id = $1 AND leader_id = $2 AND status = $3')) {
            rows = rows.filter(
              (r) =>
                r.company_id === String(params[0]) &&
                r.leader_id === String(params[1]) &&
                r.status === String(params[2])
            );
          } else if (cleanSql.includes('company_id = $1 AND leader_id = $2')) {
            rows = rows.filter(
              (r) =>
                r.company_id === String(params[0]) &&
                r.leader_id === String(params[1])
            );
          } else if (cleanSql.includes('company_id = $1 AND status = $2')) {
            rows = rows.filter(
              (r) =>
                r.company_id === String(params[0]) &&
                r.status === String(params[1])
            );
          } else if (cleanSql.includes('WHERE company_id = $1')) {
            rows = rows.filter((r) => r.company_id === String(params[0]));
          }
          rows.sort(
            (a, b) =>
              new Date(b.last_active_at).getTime() -
              new Date(a.last_active_at).getTime()
          );
          return {
            rows: rows.map((r) => cloneJson(r)) as unknown as Row[],
            rowCount: rows.length,
          };
        }

        if (cleanSql.startsWith('INSERT INTO mentorships (')) {
          const id = String(params[0]);
          const isMigration = cleanSql.includes("'migrated_localstorage'");
          if (isMigration) {
            if (db.mentorships.has(id)) {
              return { rows: [], rowCount: 0 };
            }
            const row: SimMentorshipRow = {
              id,
              leader_id: String(params[1]),
              company_id: String(params[2]),
              leader_name: String(params[3]),
              company_name: String(params[4]),
              leader_area: params[5] ? String(params[5]) : null,
              title: String(params[6]),
              initial_challenge: String(params[7]),
              theme: String(params[8]),
              priority: params[9] as SimMentorshipRow['priority'],
              current_stage: Number(params[10]),
              stage_ready_to_advance:
                params[11] !== null && params[11] !== undefined
                  ? Number(params[11])
                  : null,
              status: params[12] as SimMentorshipRow['status'],
              is_test_session: false,
              test_scenario_label: null,
              origin_source: 'migrated_localstorage',
              clarification_answers: JSON.parse(String(params[13])),
              identified_skills: JSON.parse(String(params[14])),
              risks_and_impact: params[15] ? String(params[15]) : null,
              leader_contribution: params[16] ? String(params[16]) : null,
              detected_patterns: params[17] ? String(params[17]) : null,
              leader_alternatives: JSON.parse(String(params[18])),
              suggested_alternatives: JSON.parse(String(params[19])),
              chosen_alternative: params[20] ? String(params[20]) : null,
              wants_practice:
                params[21] !== null && params[21] !== undefined
                  ? Boolean(params[21])
                  : null,
              practice_feedback: params[22] ? String(params[22]) : null,
              stage5_entered_at: params[23] ? String(params[23]) : null,
              action_plan: params[24] ? JSON.parse(String(params[24])) : null,
              action_plan_completed: Boolean(params[25]),
              action_plan_completed_at: params[26] ? String(params[26]) : null,
              action_plan_execution_status:
                (params[27] as SimMentorshipRow['action_plan_execution_status']) ??
                null,
              stage6_execution_verified: Boolean(params[28]),
              learnings: params[29] ? JSON.parse(String(params[29])) : null,
              final_feedback_report: params[30]
                ? JSON.parse(String(params[30]))
                : null,
              final_report_email_sent: Boolean(params[31]),
              final_report_email_sent_at: params[32] ? String(params[32]) : null,
              final_report_email_id: params[33] ? String(params[33]) : null,
              final_report_email_status:
                (params[34] as SimMentorshipRow['final_report_email_status']) ?? null,
              final_report_email_error: params[35] ? String(params[35]) : null,
              started_at: String(params[36]),
              last_active_at: String(params[37]),
              completed_at: params[38] ? String(params[38]) : null,
              version: 1,
              created_at: String(params[36]),
              updated_at: String(params[39]),
            };
            db.mentorships.set(id, row);
            return {
              rows: [cloneJson(row) as unknown as Row],
              rowCount: 1,
            };
          } else {
            if (db.mentorships.has(id)) {
              throw new Error(`UNIQUE constraint violation: mentorships.id=${id}`);
            }
            const row: SimMentorshipRow = {
              id,
              leader_id: String(params[1]),
              company_id: String(params[2]),
              leader_name: String(params[3]),
              company_name: String(params[4]),
              leader_area: params[5] ? String(params[5]) : null,
              title: String(params[6]),
              initial_challenge: String(params[7]),
              theme: String(params[8]),
              priority: params[9] as SimMentorshipRow['priority'],
              current_stage: Number(params[10]),
              stage_ready_to_advance:
                params[11] !== null && params[11] !== undefined
                  ? Number(params[11])
                  : null,
              status: params[12] as SimMentorshipRow['status'],
              is_test_session: Boolean(params[16]),
              test_scenario_label: params[17] ? String(params[17]) : null,
              origin_source: 'v2_server',
              clarification_answers: [],
              identified_skills: params[19] ? JSON.parse(String(params[19])) : [],
              risks_and_impact: null,
              leader_contribution: null,
              detected_patterns: null,
              leader_alternatives: [],
              suggested_alternatives: [],
              chosen_alternative: params[20] ? String(params[20]) : null,
              wants_practice: null,
              practice_feedback: null,
              stage5_entered_at: null,
              action_plan: params[21] ? JSON.parse(String(params[21])) : null,
              action_plan_completed: Boolean(params[22]),
              action_plan_completed_at: params[23] ? String(params[23]) : null,
              action_plan_execution_status:
                (params[24] as SimMentorshipRow['action_plan_execution_status']) ??
                null,
              stage6_execution_verified: false,
              learnings: params[25] ? JSON.parse(String(params[25])) : null,
              final_feedback_report: null,
              final_report_email_sent: false,
              final_report_email_sent_at: null,
              final_report_email_id: null,
              final_report_email_status: null,
              final_report_email_error: null,
              started_at: String(params[13]),
              last_active_at: String(params[14]),
              completed_at: params[15] ? String(params[15]) : null,
              version: 1,
              created_at: String(params[18]),
              updated_at: String(params[18]),
            };
            db.mentorships.set(id, row);
            return {
              rows: [cloneJson(row) as unknown as Row],
              rowCount: 1,
            };
          }
        }

        if (
          cleanSql.startsWith('UPDATE mentorships SET last_active_at = GREATEST')
        ) {
          const id = String(params[0]);
          const row = db.mentorships.get(id);
          if (!row) return { rows: [], rowCount: 0 };
          row.last_active_at = maxIso(row.last_active_at, String(params[1]));
          row.version += 1;
          row.updated_at = String(params[2]);
          return {
            rows: [{ version: row.version } as unknown as Row],
            rowCount: 1,
          };
        }

        if (cleanSql.startsWith('UPDATE mentorships SET leader_area = $2')) {
          const id = String(params[0]);
          const row = db.mentorships.get(id);
          if (!row) return { rows: [], rowCount: 0 };
          row.leader_area = params[1] ? String(params[1]) : null;
          row.title = String(params[2]);
          row.theme = String(params[3]);
          row.priority = params[4] as SimMentorshipRow['priority'];
          row.current_stage = Number(params[5]);
          row.stage_ready_to_advance =
            params[6] !== null && params[6] !== undefined
              ? Number(params[6])
              : null;
          row.status = params[7] as SimMentorshipRow['status'];
          row.clarification_answers = JSON.parse(String(params[8]));
          row.identified_skills = JSON.parse(String(params[9]));
          row.risks_and_impact = params[10] ? String(params[10]) : null;
          row.leader_contribution = params[11] ? String(params[11]) : null;
          row.detected_patterns = params[12] ? String(params[12]) : null;
          row.leader_alternatives = JSON.parse(String(params[13]));
          row.suggested_alternatives = JSON.parse(String(params[14]));
          row.chosen_alternative = params[15] ? String(params[15]) : null;
          row.wants_practice =
            params[16] !== null && params[16] !== undefined
              ? Boolean(params[16])
              : null;
          row.practice_feedback = params[17] ? String(params[17]) : null;
          row.stage5_entered_at = params[18] ? String(params[18]) : null;
          row.action_plan = params[19] ? JSON.parse(String(params[19])) : null;
          row.action_plan_completed = Boolean(params[20]);
          row.action_plan_completed_at = params[21] ? String(params[21]) : null;
          row.action_plan_execution_status =
            (params[22] as SimMentorshipRow['action_plan_execution_status']) ??
            null;
          row.stage6_execution_verified = Boolean(params[23]);
          row.learnings = params[24] ? JSON.parse(String(params[24])) : null;
          row.final_feedback_report = params[25]
            ? JSON.parse(String(params[25]))
            : null;
          row.final_report_email_sent = Boolean(params[26]);
          row.final_report_email_sent_at = params[27] ? String(params[27]) : null;
          row.final_report_email_id = params[28] ? String(params[28]) : null;
          row.final_report_email_status =
            (params[29] as SimMentorshipRow['final_report_email_status']) ?? null;
          row.final_report_email_error = params[30] ? String(params[30]) : null;
          row.last_active_at = maxIso(row.last_active_at, String(params[31]));
          row.completed_at = params[32] ? String(params[32]) : null;
          row.version += 1;
          row.updated_at = String(params[33]);
          if (params.length > 34) {
            row.test_scenario_label = params[34] ? String(params[34]) : null;
          }
          if (
            params.length > 37 &&
            (row.leader_id !== String(params[35]) ||
              row.company_id !== String(params[36]) ||
              row.is_test_session !== Boolean(params[37]))
          ) {
            return { rows: [], rowCount: 0 };
          }
          return {
            rows: [cloneJson(row) as unknown as Row],
            rowCount: 1,
          };
        }

        if (cleanSql.startsWith('DELETE FROM mentorships WHERE ')) {
          const id = String(params[0]);
          const leaderId = String(params[1]);
          const companyId = String(params[2]);
          const row = db.mentorships.get(id);
          if (
            !row ||
            row.leader_id !== leaderId ||
            row.company_id !== companyId ||
            row.is_test_session !== true
          ) {
            return { rows: [], rowCount: 0 };
          }
          db.mentorships.delete(id);
          for (const [k, m] of db.messages.entries()) {
            if (m.mentorship_id === id) db.messages.delete(k);
          }
          for (const [k, h] of db.stageHistory.entries()) {
            if (h.mentorship_id === id) db.stageHistory.delete(k);
          }
          for (const [k, s] of db.skills.entries()) {
            if (s.mentorship_id === id) db.skills.delete(k);
          }
          return { rows: [{ id } as unknown as Row], rowCount: 1 };
        }

        // Messages queries
        if (
          cleanSql.includes('FROM mentorship_messages WHERE mentorship_id = ANY($1::text[])')
        ) {
          const ids = new Set((params[0] as string[]).map(String));
          const rows = Array.from(db.messages.values())
            .filter((m) => ids.has(m.mentorship_id))
            .sort((a, b) =>
              a.mentorship_id === b.mentorship_id
                ? a.seq_no - b.seq_no
                : a.mentorship_id.localeCompare(b.mentorship_id)
            );
          return {
            rows: rows.map((r) => cloneJson(r)) as unknown as Row[],
            rowCount: rows.length,
          };
        }
        if (
          cleanSql.includes('FROM mentorship_messages WHERE mentorship_id = $1 ORDER BY seq_no ASC')
        ) {
          const mid = String(params[0]);
          const rows = Array.from(db.messages.values())
            .filter((m) => m.mentorship_id === mid)
            .sort((a, b) => a.seq_no - b.seq_no);
          return {
            rows: rows.map((r) => cloneJson(r)) as unknown as Row[],
            rowCount: rows.length,
          };
        }
        if (cleanSql.startsWith('SELECT id, mentorship_id FROM mentorship_messages WHERE id = ANY')) {
          const ids = new Set((params[0] as string[]).map(String));
          const rows = Array.from(db.messages.values())
            .filter((m) => ids.has(m.id))
            .map((m) => ({ id: m.id, mentorship_id: m.mentorship_id }));
          return { rows: rows as unknown as Row[], rowCount: rows.length };
        }
        if (cleanSql.startsWith('SELECT mentorship_id FROM mentorship_messages WHERE id = $1')) {
          const m = db.messages.get(String(params[0]));
          return {
            rows: m ? ([{ mentorship_id: m.mentorship_id }] as unknown as Row[]) : [],
            rowCount: m ? 1 : 0,
          };
        }
        if (
          cleanSql.startsWith('SELECT COALESCE(MAX(seq_no), 0) AS max_seq FROM mentorship_messages')
        ) {
          const mid = String(params[0]);
          let maxSeq = 0;
          for (const m of db.messages.values()) {
            if (m.mentorship_id === mid && m.seq_no > maxSeq) maxSeq = m.seq_no;
          }
          return { rows: [{ max_seq: maxSeq } as unknown as Row], rowCount: 1 };
        }
        if (cleanSql.startsWith('INSERT INTO mentorship_messages (')) {
          const id = String(params[0]);
          const mentorshipId = String(params[1]);
          const seqNo = Number(params[4]);
          if (db.messages.has(id)) {
            throw new Error(`UNIQUE violation on mentorship_messages.id=${id}`);
          }
          for (const m of db.messages.values()) {
            if (m.mentorship_id === mentorshipId && m.seq_no === seqNo) {
              throw new Error(
                `UNIQUE violation on mentorship_messages(mentorship_id=${mentorshipId}, seq_no=${seqNo})`
              );
            }
          }
          const row: SimMessageRow = {
            id,
            mentorship_id: mentorshipId,
            leader_id: String(params[2]),
            company_id: String(params[3]),
            seq_no: seqNo,
            sender: params[5] as 'lidacta' | 'leader',
            stage: Number(params[6]),
            text: String(params[7]),
            is_leader_voice_quote: Boolean(params[8]),
            is_error: Boolean(params[9]),
            created_at: String(params[10]),
          };
          db.messages.set(id, row);
          return {
            rows: [cloneJson(row) as unknown as Row],
            rowCount: 1,
          };
        }

        // Stage history queries
        if (
          cleanSql.includes(
            'FROM mentorship_stage_history WHERE mentorship_id = ANY($1::text[])'
          )
        ) {
          const ids = new Set((params[0] as string[]).map(String));
          const rows = Array.from(db.stageHistory.values())
            .filter((h) => ids.has(h.mentorship_id))
            .sort((a, b) =>
              a.mentorship_id === b.mentorship_id
                ? a.stage - b.stage
                : a.mentorship_id.localeCompare(b.mentorship_id)
            );
          return {
            rows: rows.map((r) => cloneJson(r)) as unknown as Row[],
            rowCount: rows.length,
          };
        }
        if (cleanSql.startsWith('INSERT INTO mentorship_stage_history (')) {
          const mentorshipId = String(params[0]);
          const stage = Number(params[3]);
          const key = `${mentorshipId}:${stage}`;
          const prev = db.stageHistory.get(key);
          const next: SimStageHistoryRow = {
            id: prev?.id ?? `hist_${db.seqCounter++}`,
            mentorship_id: mentorshipId,
            leader_id: String(params[1]),
            company_id: String(params[2]),
            stage,
            stage_name: String(params[4]),
            entered_at: prev
              ? minIso(prev.entered_at, String(params[5]))
              : String(params[5]),
            completed_at:
              (params[6] ? String(params[6]) : null) ??
              prev?.completed_at ??
              null,
            duration_minutes:
              (params[7] !== null && params[7] !== undefined
                ? Number(params[7])
                : null) ??
              prev?.duration_minutes ??
              null,
            created_at: prev?.created_at ?? String(params[8]),
            updated_at: String(params[8]),
          };
          db.stageHistory.set(key, next);
          return { rows: [], rowCount: 1 };
        }

        // Skills queries
        if (
          cleanSql.includes('FROM mentorship_skills WHERE mentorship_id = ANY($1::text[])')
        ) {
          const ids = new Set((params[0] as string[]).map(String));
          const rows = Array.from(db.skills.values())
            .filter((s) => ids.has(s.mentorship_id))
            .sort((a, b) => {
              if (a.mentorship_id !== b.mentorship_id) {
                return a.mentorship_id.localeCompare(b.mentorship_id);
              }
              const timeCmp =
                new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
              return timeCmp !== 0 ? timeCmp : a.skill.localeCompare(b.skill);
            });
          return {
            rows: rows.map((r) => cloneJson(r)) as unknown as Row[],
            rowCount: rows.length,
          };
        }
        if (cleanSql.startsWith('INSERT INTO mentorship_skills (')) {
          const mentorshipId = String(params[0]);
          const skill = String(params[3]);
          const cluster = String(params[4]);
          const key = `${mentorshipId}::${cluster}::${skill}`;
          const prev = db.skills.get(key);
          const next: SimSkillRow = {
            id: prev?.id ?? `sk_${db.seqCounter++}`,
            mentorship_id: mentorshipId,
            leader_id: String(params[1]),
            company_id: String(params[2]),
            skill,
            cluster,
            status: params[5] as SimSkillRow['status'],
            initial_stage: prev ? prev.initial_stage : Number(params[6]),
            last_updated_stage: prev
              ? Math.max(prev.last_updated_stage, Number(params[7]))
              : Number(params[7]),
            evidence_history: JSON.parse(String(params[8])),
            reconsideration_history: JSON.parse(String(params[9])),
            created_at: prev?.created_at ?? String(params[10]),
            updated_at: String(params[11]),
          };
          db.skills.set(key, next);
          return { rows: [], rowCount: 1 };
        }

        // Stage 5 trackers (syncStage5MentorshipTrackerTx)
        if (
          cleanSql.startsWith(
            'SELECT mentorship_id, leader_id, company_id FROM stage5_mentorship_trackers WHERE mentorship_id = $1'
          )
        ) {
          const t = db.stage5Trackers.get(String(params[0]));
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
        if (cleanSql.startsWith('INSERT INTO stage5_mentorship_trackers (')) {
          const mentorshipId = String(params[0]);
          const prev = db.stage5Trackers.get(mentorshipId);
          const incomingStage = Number(params[3]);
          const incomingTitle = String(params[4]);
          const incomingPlan = JSON.parse(String(params[5])) as Record<
            string,
            unknown
          >;
          const incomingStage5Entered = String(params[6]);
          const incomingLastActive = String(params[7]);
          const incomingPlanCompleted = Boolean(params[8]);
          const incomingPlanCompletedAt = params[9] ? String(params[9]) : null;
          const incomingCompletedStage5At = params[10]
            ? String(params[10])
            : null;
          const nowIso = String(params[11]);

          if (!prev) {
            const created: SimStage5TrackerRow = {
              mentorship_id: mentorshipId,
              leader_id: String(params[1]),
              company_id: String(params[2]),
              current_stage: incomingStage,
              challenge_title: incomingTitle,
              action_plan: incomingPlan,
              stage5_entered_at: incomingStage5Entered,
              last_active_at: incomingLastActive,
              action_plan_completed: incomingPlanCompleted,
              action_plan_completed_at: incomingPlanCompletedAt,
              completed_stage5_at: incomingCompletedStage5At,
              is_test_session: false,
              created_at: nowIso,
              updated_at: nowIso,
            };
            db.stage5Trackers.set(mentorshipId, created);
            return {
              rows: [cloneJson(created) as unknown as Row],
              rowCount: 1,
            };
          }

          const isNewerOrEqual =
            new Date(incomingLastActive).getTime() >=
            new Date(prev.last_active_at).getTime();

          const updated: SimStage5TrackerRow = {
            ...prev,
            current_stage: Math.max(prev.current_stage, incomingStage),
            challenge_title:
              incomingTitle.trim().length > 0 && isNewerOrEqual
                ? incomingTitle
                : prev.challenge_title,
            action_plan:
              Object.keys(incomingPlan).length > 0 && isNewerOrEqual
                ? { ...prev.action_plan, ...incomingPlan }
                : prev.action_plan,
            stage5_entered_at: minIso(
              prev.stage5_entered_at,
              incomingStage5Entered
            ),
            last_active_at: maxIso(prev.last_active_at, incomingLastActive),
            action_plan_completed:
              prev.action_plan_completed || incomingPlanCompleted,
            action_plan_completed_at:
              prev.action_plan_completed_at ?? incomingPlanCompletedAt,
            completed_stage5_at:
              prev.completed_stage5_at ?? incomingCompletedStage5At,
            updated_at: nowIso,
          };
          db.stage5Trackers.set(mentorshipId, updated);
          return {
            rows: [cloneJson(updated) as unknown as Row],
            rowCount: 1,
          };
        }

        throw new Error(`Unhandled SQL in MentorshipPgSimulator: ${cleanSql}`);
      },
    };
  }
}

interface MockResponseState {
  statusCode: number;
  body: Record<string, unknown>;
  headers: Record<string, string | string[]>;
}

function createMockRes(): { res: HttpHandlerResponse; state: MockResponseState } {
  const state: MockResponseState = {
    statusCode: 200,
    body: {},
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

function createReq(params: {
  method: string;
  url: string;
  query?: Record<string, string>;
  session?: { cookieHeader: string; csrfToken: string };
  body?: unknown;
}): HttpHandlerRequest {
  return {
    method: params.method,
    url: params.url,
    query: params.query ?? {},
    headers: {
      host: 'localhost:3000',
      origin: 'http://localhost:3000',
      ...(params.session
        ? {
            cookie: params.session.cookieHeader,
            'x-csrf-token': params.session.csrfToken,
          }
        : {}),
    },
    body: params.body,
  };
}

function setupFixture(now = new Date('2026-12-23T18:00:00.000Z')) {
  const db = new MentorshipPgSimulator();
  const executor = db.createExecutor();

  db.companies.set('comp_prod_a', {
    id: 'comp_prod_a',
    name: 'Empresa Prod A',
    status: 'active',
    is_test_company: false,
  });
  db.companies.set('comp_prod_b', {
    id: 'comp_prod_b',
    name: 'Empresa Prod B',
    status: 'active',
    is_test_company: false,
  });
  db.companies.set('comp_qa_unlisted', {
    id: 'comp_qa_unlisted',
    name: 'Empresa QA',
    status: 'active',
    is_test_company: true,
  });

  db.users.set('leader_a1', {
    id: 'leader_a1',
    company_id: 'comp_prod_a',
    role: 'leader',
    email: 'leader.a1@empresa-a.com',
    name: 'Líder A1',
    area: 'Operaciones',
    status: 'active',
    account_classification: 'production',
  });
  db.users.set('leader_a2', {
    id: 'leader_a2',
    company_id: 'comp_prod_a',
    role: 'leader',
    email: 'leader.a2@empresa-a.com',
    name: 'Líder A2',
    area: 'Ventas',
    status: 'active',
    account_classification: 'production',
  });
  db.users.set('leader_b1', {
    id: 'leader_b1',
    company_id: 'comp_prod_b',
    role: 'leader',
    email: 'leader.b1@empresa-b.com',
    name: 'Líder B1',
    area: 'Tecnología',
    status: 'active',
    account_classification: 'production',
  });
  db.users.set('leader_qa1', {
    id: 'leader_qa1',
    company_id: 'comp_qa_unlisted',
    role: 'leader',
    email: 'rodrigo.qa@empresa-qa.com',
    name: 'Líder QA',
    area: 'Producto',
    status: 'active',
    account_classification: 'production',
  });
  db.users.set('admin_1', {
    id: 'admin_1',
    company_id: 'comp_prod_a',
    role: 'admin',
    email: 'admin@lidacta.com',
    name: 'Admin Plataforma',
    area: null,
    status: 'active',
    account_classification: 'admin_operational',
  });
  db.users.set('hr_a1', {
    id: 'hr_a1',
    company_id: 'comp_prod_a',
    role: 'hr',
    email: 'hr@empresa-a.com',
    name: 'RH Empresa A',
    area: 'Talento',
    status: 'active',
    account_classification: 'production',
  });

  const sessions = {
    leaderA1: db.addSession({ userId: 'leader_a1', token: 'tok_leader_a1', now }),
    leaderA2: db.addSession({ userId: 'leader_a2', token: 'tok_leader_a2', now }),
    leaderB1: db.addSession({ userId: 'leader_b1', token: 'tok_leader_b1', now }),
    leaderQa1: db.addSession({ userId: 'leader_qa1', token: 'tok_leader_qa1', now }),
    admin1: db.addSession({ userId: 'admin_1', token: 'tok_admin_1', now }),
    hrA1: db.addSession({ userId: 'hr_a1', token: 'tok_hr_a1', now }),
  };

  const actors: Record<string, DbActorContext> = {
    leaderA1: {
      userId: 'leader_a1',
      companyId: 'comp_prod_a',
      role: 'leader',
      email: 'leader.a1@empresa-a.com',
      name: 'Líder A1',
      accountClassification: 'production',
    },
    leaderA2: {
      userId: 'leader_a2',
      companyId: 'comp_prod_a',
      role: 'leader',
      email: 'leader.a2@empresa-a.com',
      name: 'Líder A2',
      accountClassification: 'production',
    },
    leaderB1: {
      userId: 'leader_b1',
      companyId: 'comp_prod_b',
      role: 'leader',
      email: 'leader.b1@empresa-b.com',
      name: 'Líder B1',
      accountClassification: 'production',
    },
    admin1: {
      userId: 'admin_1',
      companyId: 'comp_prod_a',
      role: 'admin',
      email: 'admin@lidacta.com',
      name: 'Admin Plataforma',
      accountClassification: 'admin_operational',
    },
    hrA1: {
      userId: 'hr_a1',
      companyId: 'comp_prod_a',
      role: 'hr',
      email: 'hr@empresa-a.com',
      name: 'RH Empresa A',
      accountClassification: 'production',
    },
  };

  return { db, executor, sessions, actors, now };
}

function buildLocalMentorshipPayload(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ment_1797556876639',
    leaderId: 'leader_a1',
    companyId: 'comp_prod_a',
    leaderName: 'Líder A1',
    companyName: 'Empresa Prod A',
    leaderArea: 'Operaciones',
    title: 'Me siento desmotivado y mi equipo lo está notando',
    initialChallenge: 'Últimamente he sentido desgaste y falta de energía frente al equipo.',
    theme: 'Liderazgo y Energía del Equipo',
    priority: 'alta',
    currentStage: 5,
    stageReadyToAdvance: null,
    status: 'in_action',
    isTestSession: false,
    clarificationAnswers: ['Falta de foco semanal', 'Sobrecarga operativa'],
    identifiedSkills: ['Escucha Activa', 'Delegación Efectiva'],
    risksAndImpact: 'Desalineación en entregas del trimestre.',
    leaderContribution: 'Centralizar demasiadas aprobaciones diarias.',
    detectedPatterns: 'Evitar conversaciones de expectativa temprana.',
    leaderAlternatives: ['Delegar seguimiento diario'],
    suggestedAlternatives: ['Establecer acuerdos semanales claros'],
    chosenAlternative: 'Delegar seguimiento diario con check-ins breves',
    wantsPractice: true,
    practiceFeedback: 'Buena apertura y tono asertivo.',
    stage5EnteredAt: '2026-12-20T10:00:00.000Z',
    actionPlan: {
      goal: 'Recuperar ritmo sostenible con el equipo',
      actions: [{ id: 'act_1', text: 'Reunión 1:1 semanal', done: true }],
      isCompleted: true,
      completedAt: '2026-12-22T15:30:00.000Z',
    },
    actionPlanCompleted: true,
    actionPlanCompletedAt: '2026-12-22T15:30:00.000Z',
    actionPlanExecutionStatus: 'pending_verification',
    stage6ExecutionVerified: false,
    startedAt: '2026-12-18T09:00:00.000Z',
    lastActiveAt: '2026-12-22T16:00:00.000Z',
    stageHistory: [
      {
        stage: 1,
        stageName: 'Explorar',
        enteredAt: '2026-12-18T09:00:00.000Z',
        completedAt: '2026-12-18T09:20:00.000Z',
        durationMinutes: 20,
      },
      {
        stage: 2,
        stageName: 'Enfocar',
        enteredAt: '2026-12-18T09:20:00.000Z',
        completedAt: '2026-12-19T10:00:00.000Z',
        durationMinutes: 40,
      },
      {
        stage: 5,
        stageName: 'Plan de Acción',
        enteredAt: '2026-12-20T10:00:00.000Z',
      },
    ],
    skillEntries: [
      {
        skill: 'Escucha Activa',
        cluster: 'Comunicación',
        status: 'vigente',
        initialStage: 2,
        lastUpdatedStage: 4,
        evidenceHistory: [
          {
            stage: 2,
            snippet: 'Escuché sin interrumpir las preocupaciones del equipo.',
          },
        ],
        reconsiderationHistory: [],
        createdAt: '2026-12-18T09:25:00.000Z',
        updatedAt: '2026-12-19T12:00:00.000Z',
      },
    ],
    messages: [
      {
        id: 'msg_1',
        sender: 'leader',
        stage: 1,
        text: 'SECRETO_PRIVADO_1: Me siento agotado con mi equipo.',
        timestamp: '2026-12-18T09:01:00.000Z',
      },
      {
        id: 'msg_2',
        sender: 'lidacta',
        stage: 1,
        text: 'SECRETO_PRIVADO_2: Exploremos qué está detonando esa carga.',
        timestamp: '2026-12-18T09:02:00.000Z',
      },
      {
        id: 'msg_3',
        sender: 'leader',
        stage: 2,
        text: 'SECRETO_PRIVADO_3: Siento que si no reviso todo falla.',
        isLeaderVoiceQuote: true,
        timestamp: '2026-12-18T09:25:00.000Z',
      },
    ],
    ...overrides,
  };
}

// ============================================================================
// GRUPO A: PERMISOS Y PRIVACIDAD
// ============================================================================

test('A1: Router api/v2.ts resuelve mentorships por rewrite y path directo', () => {
  assert.equal(
    resolveV2RouteName({
      url: '/api/v2?__v2Route=mentorships',
      query: { __v2Route: 'mentorships' },
    }),
    'mentorships'
  );
  assert.equal(
    resolveV2RouteName({ url: '/api/v2/mentorships?companyId=comp_prod_a' }),
    'mentorships'
  );
});

test('A2: Leader solo puede consultar y modificar sus propias mentorías (aislamiento intra-empresa y cross-empresa)', async () => {
  const { executor, sessions, now } = setupFixture();

  // Leader A1 crea mentoría
  const createRes = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.leaderA1,
      body: {
        id: 'ment_owner_a1',
        title: 'Delegación en equipo comercial',
        initialChallenge: 'Todo pasa por mí antes de enviarse al cliente.',
        theme: 'Delegación',
        priority: 'media',
        messages: [
          {
            id: 'm_a1_1',
            sender: 'leader',
            stage: 1,
            text: 'No confío en soltar aprobaciones.',
            timestamp: '2026-12-23T17:00:00.000Z',
          },
        ],
      },
    }),
    createRes.res,
    executor,
    now
  );
  assert.equal(createRes.state.statusCode, 201);

  // Leader A1 consulta listado y detalle con mensajes completos
  const listA1 = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships',
      session: sessions.leaderA1,
    }),
    listA1.res,
    executor,
    now
  );
  assert.equal(listA1.state.statusCode, 200);
  const mentorshipsA1 = listA1.state.body.mentorships as Array<{
    id: string;
    messages: Array<{ text: string }>;
  }>;
  assert.equal(mentorshipsA1.length, 1);
  assert.equal(mentorshipsA1[0].messages.length, 1);
  assert.equal(mentorshipsA1[0].messages[0].text, 'No confío en soltar aprobaciones.');

  // Leader A2 (misma empresa) no ve mentoría de A1 en listado y recibe 403 en filtros/detalle/mutaciones
  const listA2 = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships',
      session: sessions.leaderA2,
    }),
    listA2.res,
    executor,
    now
  );
  assert.equal(listA2.state.statusCode, 200);
  assert.equal((listA2.state.body.mentorships as unknown[]).length, 0);

  const listA2SpoofLeader = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships?leaderId=leader_a1',
      query: { leaderId: 'leader_a1' },
      session: sessions.leaderA2,
    }),
    listA2SpoofLeader.res,
    executor,
    now
  );
  assert.equal(listA2SpoofLeader.state.statusCode, 403);

  const detailA2 = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships?id=ment_owner_a1',
      query: { id: 'ment_owner_a1' },
      session: sessions.leaderA2,
    }),
    detailA2.res,
    executor,
    now
  );
  assert.equal(detailA2.state.statusCode, 403);

  const patchA2 = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'PATCH',
      url: '/api/v2/mentorships?id=ment_owner_a1',
      query: { id: 'ment_owner_a1' },
      session: sessions.leaderA2,
      body: { title: 'Intento de alteración' },
    }),
    patchA2.res,
    executor,
    now
  );
  assert.equal(patchA2.state.statusCode, 403);

  const appendA2 = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=append_messages&id=ment_owner_a1',
      query: { action: 'append_messages', id: 'ment_owner_a1' },
      session: sessions.leaderA2,
      body: {
        messages: [
          { id: 'm_hack', sender: 'leader', stage: 1, text: 'Inyectado' },
        ],
      },
    }),
    appendA2.res,
    executor,
    now
  );
  assert.equal(appendA2.state.statusCode, 403);

  // Leader B1 (otra empresa) tampoco puede consultar ni modificar mentoría de A1
  const detailB1 = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships?id=ment_owner_a1',
      query: { id: 'ment_owner_a1' },
      session: sessions.leaderB1,
    }),
    detailB1.res,
    executor,
    now
  );
  assert.equal(detailB1.state.statusCode, 403);
});

test('A3: Admin solo consulta dentro de una empresa explícita, no puede mutar y nunca recibe mensajes privados aunque pida includeMessages=true', async () => {
  const { db, executor, sessions, actors, now } = setupFixture();

  // Sembrar mentorías con mensajes privados en comp_prod_a y comp_prod_b
  const migA = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.leaderA1,
      body: { mentorship: buildLocalMentorshipPayload() },
    }),
    migA.res,
    executor,
    now
  );
  assert.equal(migA.state.statusCode, 201);

  const createB = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.leaderB1,
      body: {
        id: 'ment_b1_priv',
        title: 'Mentoría Empresa B',
        initialChallenge: 'Reto B',
        theme: 'Visión',
        messages: [
          { id: 'msg_b_priv', sender: 'leader', stage: 1, text: 'MENSAJE_EMPRESA_B' },
        ],
      },
    }),
    createB.res,
    executor,
    now
  );
  assert.equal(createB.state.statusCode, 201);

  // 1) Admin sin companyId recibe 400 en listado y detalle
  const adminListNoComp = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships',
      session: sessions.admin1,
    }),
    adminListNoComp.res,
    executor,
    now
  );
  assert.equal(adminListNoComp.state.statusCode, 400);
  assert.equal(adminListNoComp.state.body.error, 'COMPANY_ID_REQUIRED');

  const adminDetailNoComp = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships?id=ment_1797556876639',
      query: { id: 'ment_1797556876639' },
      session: sessions.admin1,
    }),
    adminDetailNoComp.res,
    executor,
    now
  );
  assert.equal(adminDetailNoComp.state.statusCode, 400);
  assert.equal(adminDetailNoComp.state.body.error, 'COMPANY_ID_REQUIRED');

  // 2) Admin con companyId incorrecta en detalle recibe 403 cross-company
  const adminCrossDetail = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships?id=ment_b1_priv&companyId=comp_prod_a',
      query: { id: 'ment_b1_priv', companyId: 'comp_prod_a' },
      session: sessions.admin1,
    }),
    adminCrossDetail.res,
    executor,
    now
  );
  assert.equal(adminCrossDetail.state.statusCode, 403);
  assert.equal(adminCrossDetail.state.body.error, 'FORBIDDEN_CROSS_COMPANY');

  // 3) Admin pide includeMessages=true / includeMessages=1 en listado y detalle: nunca recibe mensajes ni consulta mentorship_messages
  db.executedQueries.length = 0;

  const adminListWithInclude = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships?companyId=comp_prod_a&includeMessages=true',
      query: { companyId: 'comp_prod_a', includeMessages: 'true' },
      session: sessions.admin1,
    }),
    adminListWithInclude.res,
    executor,
    now
  );
  assert.equal(adminListWithInclude.state.statusCode, 200);
  const adminMentorships = adminListWithInclude.state.body.mentorships as Array<{
    id: string;
    companyId: string;
    messages: unknown[];
  }>;
  assert.equal(adminMentorships.length, 1);
  assert.equal(adminMentorships[0].companyId, 'comp_prod_a');
  assert.deepEqual(adminMentorships[0].messages, []);

  const adminDetailWithInclude = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships?id=ment_1797556876639&companyId=comp_prod_a&includeMessages=true',
      query: {
        id: 'ment_1797556876639',
        companyId: 'comp_prod_a',
        includeMessages: 'true',
      },
      session: sessions.admin1,
    }),
    adminDetailWithInclude.res,
    executor,
    now
  );
  assert.equal(adminDetailWithInclude.state.statusCode, 200);
  const adminDetailMentorship = adminDetailWithInclude.state.body.mentorship as {
    id: string;
    messages: unknown[];
  };
  assert.deepEqual(adminDetailMentorship.messages, []);

  // También por invocación directa al repositorio
  const directList = await listMentorshipsForActorTx(executor, {
    actor: actors.admin1,
    requestedCompanyId: 'comp_prod_a',
    includeMessages: true,
  });
  const directDetail = await getMentorshipByIdTx(executor, {
    actor: actors.admin1,
    mentorshipId: 'ment_1797556876639',
    requestedCompanyId: 'comp_prod_a',
    includeMessages: true,
  });
  assert.deepEqual(directList[0].messages, []);
  assert.deepEqual(directDetail.messages, []);

  // Ninguna consulta SQL tocó mentorship_messages y ningún texto privado se serializó
  const messageQueriesByAdmin = db.executedQueries.filter((q) =>
    q.includes('FROM mentorship_messages')
  );
  assert.equal(messageQueriesByAdmin.length, 0);
  const serializedAdminOutputs = JSON.stringify([
    adminListWithInclude.state.body,
    adminDetailWithInclude.state.body,
    directList,
    directDetail,
  ]);
  assert.equal(serializedAdminOutputs.includes('SECRETO_PRIVADO_1'), false);
  assert.equal(serializedAdminOutputs.includes('SECRETO_PRIVADO_2'), false);
  assert.equal(serializedAdminOutputs.includes('SECRETO_PRIVADO_3'), false);

  // El líder propietario sí mantiene acceso íntegro a sus mensajes
  const leaderDetail = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships?id=ment_1797556876639',
      query: { id: 'ment_1797556876639' },
      session: sessions.leaderA1,
    }),
    leaderDetail.res,
    executor,
    now
  );
  assert.equal(leaderDetail.state.statusCode, 200);
  assert.equal(
    ((leaderDetail.state.body.mentorship as { messages: unknown[] }).messages).length,
    3
  );

  // 4) Admin no puede crear, migrar, modificar ni agregar mensajes (403 FORBIDDEN_ROLE)
  const adminMutations: Array<HttpHandlerRequest> = [
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.admin1,
      body: {
        leaderId: 'leader_a1',
        companyId: 'comp_prod_a',
        title: 'Admin crea',
        initialChallenge: 'Intento admin',
        theme: 'Prueba',
      },
    }),
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.admin1,
      body: {
        mentorship: buildLocalMentorshipPayload({ id: 'ment_admin_mig' }),
      },
    }),
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=append_messages&id=ment_1797556876639',
      query: { action: 'append_messages', id: 'ment_1797556876639' },
      session: sessions.admin1,
      body: {
        messages: [{ id: 'm_adm', sender: 'lidacta', stage: 5, text: 'Admin escribe' }],
      },
    }),
    createReq({
      method: 'PATCH',
      url: '/api/v2/mentorships?id=ment_1797556876639',
      query: { id: 'ment_1797556876639' },
      session: sessions.admin1,
      body: { companyId: 'comp_prod_a', currentStage: 6 },
    }),
  ];

  const mentorshipCountBefore = db.mentorships.size;
  const msgCountBefore = db.messages.size;
  for (const req of adminMutations) {
    const r = createMockRes();
    await handleV2Mentorships(req, r.res, executor, now);
    assert.equal(r.state.statusCode, 403);
    assert.equal(r.state.body.error, 'FORBIDDEN_ROLE');
  }
  assert.equal(db.mentorships.size, mentorshipCountBefore);
  assert.equal(db.messages.size, msgCountBefore);
});

test('A4: RH recibe 403 FORBIDDEN_ROLE en todas las operaciones de mentorías', async () => {
  const { executor, sessions, now } = setupFixture();

  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.leaderA1,
      body: {
        id: 'ment_rh_target',
        title: 'Mentoría privada',
        initialChallenge: 'Reto privado',
        theme: 'Liderazgo',
      },
    }),
    createMockRes().res,
    executor,
    now
  );

  const rhRequests: HttpHandlerRequest[] = [
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships?companyId=comp_prod_a',
      query: { companyId: 'comp_prod_a' },
      session: sessions.hrA1,
    }),
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships?id=ment_rh_target&companyId=comp_prod_a',
      query: { id: 'ment_rh_target', companyId: 'comp_prod_a' },
      session: sessions.hrA1,
    }),
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.hrA1,
      body: { title: 'RH', initialChallenge: 'RH', theme: 'RH' },
    }),
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.hrA1,
      body: { mentorship: buildLocalMentorshipPayload({ id: 'ment_rh_mig' }) },
    }),
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=append_messages&id=ment_rh_target',
      query: { action: 'append_messages', id: 'ment_rh_target' },
      session: sessions.hrA1,
      body: { messages: [{ id: 'm_rh', sender: 'leader', stage: 1, text: 'RH' }] },
    }),
    createReq({
      method: 'PATCH',
      url: '/api/v2/mentorships?id=ment_rh_target',
      query: { id: 'ment_rh_target' },
      session: sessions.hrA1,
      body: { title: 'RH' },
    }),
  ];

  for (const req of rhRequests) {
    const r = createMockRes();
    await handleV2Mentorships(req, r.res, executor, now);
    assert.equal(r.state.statusCode, 403);
    assert.equal(r.state.body.error, 'FORBIDDEN_ROLE');
  }
});

// ============================================================================
// GRUPO B: MIGRACIÓN E IDEMPOTENCIA
// ============================================================================

test('B1: Migración local conserva ID y estructura; repetir migración es idempotente sin duplicar', async () => {
  const { db, executor, sessions, now } = setupFixture();
  const payload = buildLocalMentorshipPayload();

  const first = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.leaderA1,
      body: { mentorship: payload },
    }),
    first.res,
    executor,
    now
  );
  assert.equal(first.state.statusCode, 201);
  assert.equal(first.state.body.outcome, 'migrated');
  assert.equal(first.state.body.migrated, true);
  assert.equal(first.state.body.alreadyExisted, false);
  const migratedDto = first.state.body.mentorship as {
    id: string;
    originSource: string;
    currentStage: number;
    actionPlanCompleted: boolean;
    actionPlanCompletedAt: string;
    messages: Array<{ id: string; text: string; isLeaderVoiceQuote?: boolean }>;
    stageHistory: Array<{ stage: number }>;
    skillEntries: Array<{ skill: string; status: string }>;
  };
  assert.equal(migratedDto.id, 'ment_1797556876639');
  assert.equal(migratedDto.originSource, 'migrated_localstorage');
  assert.equal(migratedDto.currentStage, 5);
  assert.equal(migratedDto.actionPlanCompleted, true);
  assert.equal(migratedDto.actionPlanCompletedAt, '2026-12-22T15:30:00.000Z');
  assert.deepEqual(
    migratedDto.messages.map((m) => m.id),
    ['msg_1', 'msg_2', 'msg_3']
  );
  assert.equal(migratedDto.messages[2].isLeaderVoiceQuote, true);
  assert.deepEqual(
    migratedDto.stageHistory.map((h) => h.stage),
    [1, 2, 5]
  );
  assert.equal(migratedDto.skillEntries[0].skill, 'Escucha Activa');

  // Segunda migración idéntica: no duplica y devuelve already_exists
  const second = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.leaderA1,
      body: { mentorship: payload },
    }),
    second.res,
    executor,
    now
  );
  assert.equal(second.state.statusCode, 200);
  assert.equal(second.state.body.outcome, 'already_exists');
  assert.equal(second.state.body.migrated, false);
  assert.equal(second.state.body.alreadyExisted, true);
  assert.equal(db.mentorships.size, 1);
  assert.equal(db.messages.size, 3);
  assert.equal(db.stageHistory.size, 3);
  assert.equal(db.skills.size, 1);
});

test('B2: Un ID existente con otro propietario o empresa se rechaza de forma segura', async () => {
  const { db, executor, sessions, now } = setupFixture();

  const first = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.leaderA1,
      body: { mentorship: buildLocalMentorshipPayload() },
    }),
    first.res,
    executor,
    now
  );
  assert.equal(first.state.statusCode, 201);

  // Leader A2 (misma empresa) intenta migrar el mismo ID
  const conflictSameCompany = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.leaderA2,
      body: {
        mentorship: buildLocalMentorshipPayload({
          leaderId: 'leader_a2',
          companyId: 'comp_prod_a',
        }),
      },
    }),
    conflictSameCompany.res,
    executor,
    now
  );
  assert.equal(conflictSameCompany.state.statusCode, 403);
  assert.equal(conflictSameCompany.state.body.error, 'FORBIDDEN_IDENTITY_MISMATCH');
  assert.equal(conflictSameCompany.state.body.outcome, 'rejected_forbidden');

  // Leader B1 (otra empresa) intenta migrar el mismo ID
  const conflictOtherCompany = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.leaderB1,
      body: {
        mentorship: buildLocalMentorshipPayload({
          leaderId: 'leader_b1',
          companyId: 'comp_prod_b',
        }),
      },
    }),
    conflictOtherCompany.res,
    executor,
    now
  );
  assert.equal(conflictOtherCompany.state.statusCode, 403);
  assert.equal(conflictOtherCompany.state.body.error, 'FORBIDDEN_CROSS_COMPANY');

  // La mentoría original permanece intacta
  assert.equal(db.mentorships.get('ment_1797556876639')?.leader_id, 'leader_a1');
});

test('B3: Divergencias en mensajes, historial o habilidades generan 409 MIGRATION_DATA_DIVERGENCE sin sobrescribir', async () => {
  const { db, executor, sessions, now } = setupFixture();

  const initialRes = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.leaderA1,
      body: { mentorship: buildLocalMentorshipPayload() },
    }),
    initialRes.res,
    executor,
    now
  );
  assert.equal(initialRes.state.statusCode, 201);

  // 1) Divergencia en mensajes (texto alterado)
  const msgDivRes = createMockRes();
  const basePayload = buildLocalMentorshipPayload();
  const alteredMessages = [...basePayload.messages];
  alteredMessages[0] = { ...alteredMessages[0], text: 'TEXTO_ALTERADO' };
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.leaderA1,
      body: { mentorship: buildLocalMentorshipPayload({ messages: alteredMessages }) },
    }),
    msgDivRes.res,
    executor,
    now
  );
  assert.equal(msgDivRes.state.statusCode, 409);
  assert.equal(msgDivRes.state.body.outcome, 'conflict_divergence');
  assert.equal(msgDivRes.state.body.error, 'MIGRATION_DATA_DIVERGENCE');
  assert.equal(db.messages.get('msg_1')?.text, 'SECRETO_PRIVADO_1: Me siento agotado con mi equipo.');

  // 2) Divergencia en historial de etapas
  const histDivRes = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.leaderA1,
      body: {
        mentorship: buildLocalMentorshipPayload({
          stageHistory: basePayload.stageHistory.slice(0, 2),
        }),
      },
    }),
    histDivRes.res,
    executor,
    now
  );
  assert.equal(histDivRes.state.statusCode, 409);
  assert.equal(histDivRes.state.body.error, 'MIGRATION_DATA_DIVERGENCE');
  assert.equal(db.stageHistory.size, 3);

  // 3) Divergencia en habilidades
  const skillDivRes = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.leaderA1,
      body: {
        mentorship: buildLocalMentorshipPayload({
          skillEntries: [
            {
              ...basePayload.skillEntries[0],
              status: 'precisada',
            },
          ],
        }),
      },
    }),
    skillDivRes.res,
    executor,
    now
  );
  assert.equal(skillDivRes.state.statusCode, 409);
  assert.equal(skillDivRes.state.body.error, 'MIGRATION_DATA_DIVERGENCE');
  assert.equal(
    db.skills.get('ment_1797556876639::Comunicación::Escucha Activa')?.status,
    'vigente'
  );
});

test('B4: Validación unificada de actionPlanCompleted (contradicciones, tipo inválido y fecha faltante en migración)', async () => {
  const { executor, sessions, actors, now } = setupFixture();

  // Contradicción actionPlanCompleted: false vs actionPlan.isCompleted: true en migrate_local
  const inconsistentMig = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.leaderA1,
      body: {
        mentorship: buildLocalMentorshipPayload({
          id: 'ment_bad_ap_1',
          actionPlanCompleted: false,
          actionPlan: { isCompleted: true, completedAt: '2026-12-22T15:30:00.000Z' },
        }),
      },
    }),
    inconsistentMig.res,
    executor,
    now
  );
  assert.equal(inconsistentMig.state.statusCode, 400);
  assert.equal(inconsistentMig.state.body.error, 'INCONSISTENT_ACTION_PLAN_COMPLETED');

  // Migración con actionPlanCompleted: true pero sin fecha de finalización -> 400 MISSING_ACTION_PLAN_COMPLETED_AT
  const missingDateMig = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.leaderA1,
      body: {
        mentorship: buildLocalMentorshipPayload({
          id: 'ment_bad_ap_2',
          actionPlanCompleted: true,
          actionPlanCompletedAt: null,
          actionPlan: { goal: 'Sin fecha', isCompleted: true },
        }),
      },
    }),
    missingDateMig.res,
    executor,
    now
  );
  assert.equal(missingDateMig.state.statusCode, 400);
  assert.equal(missingDateMig.state.body.error, 'MISSING_ACTION_PLAN_COMPLETED_AT');

  // Tipo no booleano en actionPlanCompleted
  await assert.rejects(
    () =>
      migrateLocalMentorshipTx(executor, {
        actor: actors.leaderA1,
        rawMentorship: buildLocalMentorshipPayload({
          id: 'ment_bad_ap_3',
          actionPlanCompleted: 'yes',
        }),
        now,
      }),
    (err: { code?: string; statusCode?: number }) =>
      err.statusCode === 400 && err.code === 'INVALID_ACTION_PLAN_COMPLETED'
  );

  // Migración válida deduciendo actionPlanCompleted desde actionPlan.isCompleted y completedAt
  const validInferred = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.leaderA1,
      body: {
        mentorship: buildLocalMentorshipPayload({
          id: 'ment_valid_ap',
          actionPlanCompleted: undefined,
          actionPlanCompletedAt: undefined,
          actionPlan: {
            goal: 'Plan completo',
            isCompleted: true,
            completedAt: '2026-12-21T11:00:00.000Z',
          },
        }),
      },
    }),
    validInferred.res,
    executor,
    now
  );
  assert.equal(validInferred.state.statusCode, 201);
  const dto = validInferred.state.body.mentorship as {
    actionPlanCompleted: boolean;
    actionPlanCompletedAt: string;
  };
  assert.equal(dto.actionPlanCompleted, true);
  assert.equal(dto.actionPlanCompletedAt, '2026-12-21T11:00:00.000Z');

  // Contradicción también rechazada en updateMentorshipTx (PATCH)
  const badPatch = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'PATCH',
      url: '/api/v2/mentorships?id=ment_valid_ap',
      query: { id: 'ment_valid_ap' },
      session: sessions.leaderA1,
      body: {
        actionPlanCompleted: false,
        actionPlan: { isCompleted: true },
      },
    }),
    badPatch.res,
    executor,
    now
  );
  assert.equal(badPatch.state.statusCode, 400);
  assert.equal(badPatch.state.body.error, 'INCONSISTENT_ACTION_PLAN_COMPLETED');
});

// ============================================================================
// GRUPO C: INTEGRIDAD, CONCURRENCIA Y TRACKER ETAPA 5
// ============================================================================

test('C1: Orden de mensajes, idempotencia de append_messages y conflictos 409 de expectedVersion', async () => {
  const { db, executor, sessions, now } = setupFixture();

  const createRes = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.leaderA1,
      body: {
        id: 'ment_seq_ver',
        title: 'Orden y concurrencia',
        initialChallenge: 'Validar seq_no y versión',
        theme: 'Calidad',
        messages: [
          { id: 'm1', sender: 'leader', stage: 1, text: 'Uno', timestamp: '2026-12-23T10:00:00.000Z' },
        ],
      },
    }),
    createRes.res,
    executor,
    now
  );
  assert.equal(createRes.state.statusCode, 201);
  assert.equal((createRes.state.body.mentorship as { version: number }).version, 1);

  // Append con expectedVersion=1 -> version=2
  const append1 = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=append_messages&id=ment_seq_ver',
      query: { action: 'append_messages', id: 'ment_seq_ver' },
      session: sessions.leaderA1,
      body: {
        expectedVersion: 1,
        messages: [
          { id: 'm2', sender: 'lidacta', stage: 1, text: 'Dos' },
          { id: 'm3', sender: 'leader', stage: 1, text: 'Tres' },
        ],
      },
    }),
    append1.res,
    executor,
    now
  );
  assert.equal(append1.state.statusCode, 200);
  assert.equal(append1.state.body.version, 2);
  assert.deepEqual(
    (append1.state.body.allMessages as Array<{ id: string; seqNo: number }>).map((m) => [
      m.id,
      m.seqNo,
    ]),
    [
      ['m1', 1],
      ['m2', 2],
      ['m3', 3],
    ]
  );

  // Reintento idempotente con m2, m3 y nuevo m4 -> no duplica m2/m3 e inserta m4 en seq_no=4
  const appendRetry = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=append_messages&id=ment_seq_ver',
      query: { action: 'append_messages', id: 'ment_seq_ver' },
      session: sessions.leaderA1,
      body: {
        expectedVersion: 2,
        messages: [
          { id: 'm2', sender: 'lidacta', stage: 1, text: 'Dos' },
          { id: 'm4', sender: 'lidacta', stage: 2, text: 'Cuatro' },
        ],
      },
    }),
    appendRetry.res,
    executor,
    now
  );
  assert.equal(appendRetry.state.statusCode, 200);
  assert.equal(appendRetry.state.body.version, 3);
  assert.equal((appendRetry.state.body.appendedMessages as unknown[]).length, 1);
  assert.deepEqual(
    (appendRetry.state.body.allMessages as Array<{ id: string; seqNo: number }>).map((m) => [
      m.id,
      m.seqNo,
    ]),
    [
      ['m1', 1],
      ['m2', 2],
      ['m3', 3],
      ['m4', 4],
    ]
  );

  // Conflicto 409 por expectedVersion obsoleta en append_messages y PATCH
  const staleAppend = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=append_messages&id=ment_seq_ver',
      query: { action: 'append_messages', id: 'ment_seq_ver' },
      session: sessions.leaderA1,
      body: {
        expectedVersion: 2,
        messages: [{ id: 'm_stale', sender: 'leader', stage: 2, text: 'Stale' }],
      },
    }),
    staleAppend.res,
    executor,
    now
  );
  assert.equal(staleAppend.state.statusCode, 409);
  assert.equal(staleAppend.state.body.error, 'VERSION_CONFLICT');
  assert.equal(db.messages.has('m_stale'), false);

  const stalePatch = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'PATCH',
      url: '/api/v2/mentorships?id=ment_seq_ver',
      query: { id: 'ment_seq_ver' },
      session: sessions.leaderA1,
      body: { expectedVersion: 2, title: 'No debe aplicarse' },
    }),
    stalePatch.res,
    executor,
    now
  );
  assert.equal(stalePatch.state.statusCode, 409);
  assert.equal(stalePatch.state.body.error, 'VERSION_CONFLICT');
  assert.equal(db.mentorships.get('ment_seq_ver')?.title, 'Orden y concurrencia');
});

test('C2: Concurrencia real en append_messages (serialización con expectedVersion y sin expectedVersion)', async () => {
  const { db, executor, sessions, actors, now } = setupFixture();

  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.leaderA1,
      body: {
        id: 'ment_conc',
        title: 'Concurrencia',
        initialChallenge: 'Pruebas simultáneas',
        theme: 'Concurrencia',
      },
    }),
    createMockRes().res,
    executor,
    now
  );

  // Dos operaciones concurrentes con expectedVersion=1: solo una gana, la otra devuelve 409 VERSION_CONFLICT
  const res1 = createMockRes();
  const res2 = createMockRes();
  await Promise.all([
    handleV2Mentorships(
      createReq({
        method: 'POST',
        url: '/api/v2/mentorships?action=append_messages&id=ment_conc',
        query: { action: 'append_messages', id: 'ment_conc' },
        session: sessions.leaderA1,
        body: {
          expectedVersion: 1,
          messages: [{ id: 'c_a', sender: 'leader', stage: 1, text: 'Rama A' }],
        },
      }),
      res1.res,
      executor,
      now
    ),
    handleV2Mentorships(
      createReq({
        method: 'POST',
        url: '/api/v2/mentorships?action=append_messages&id=ment_conc',
        query: { action: 'append_messages', id: 'ment_conc' },
        session: sessions.leaderA1,
        body: {
          expectedVersion: 1,
          messages: [{ id: 'c_b', sender: 'leader', stage: 1, text: 'Rama B' }],
        },
      }),
      res2.res,
      executor,
      now
    ),
  ]);

  const statuses = [res1.state.statusCode, res2.state.statusCode].sort();
  assert.deepEqual(statuses, [200, 409]);

  // Dos appends concurrentes sin expectedVersion: ambos se serializan con seq_no consecutivos sin colisión
  const rA = createMockRes();
  const rB = createMockRes();
  await Promise.all([
    handleV2Mentorships(
      createReq({
        method: 'POST',
        url: '/api/v2/mentorships?action=append_messages&id=ment_conc',
        query: { action: 'append_messages', id: 'ment_conc' },
        session: sessions.leaderA1,
        body: { messages: [{ id: 'c_seq_1', sender: 'lidacta', stage: 1, text: 'S1' }] },
      }),
      rA.res,
      executor,
      now
    ),
    handleV2Mentorships(
      createReq({
        method: 'POST',
        url: '/api/v2/mentorships?action=append_messages&id=ment_conc',
        query: { action: 'append_messages', id: 'ment_conc' },
        session: sessions.leaderA1,
        body: { messages: [{ id: 'c_seq_2', sender: 'leader', stage: 1, text: 'S2' }] },
      }),
      rB.res,
      executor,
      now
    ),
  ]);
  assert.equal(rA.state.statusCode, 200);
  assert.equal(rB.state.statusCode, 200);

  const loaded = await getMentorshipByIdTx(executor, {
    actor: actors.leaderA1,
    mentorshipId: 'ment_conc',
  });
  assert.deepEqual(
    loaded.messages.map((m) => m.seqNo),
    [1, 2, 3]
  );
  assert.equal(db.mentorships.get('ment_conc')?.version, 4);
});

test('C3: Atomicidad ante fallos parciales (ROLLBACK completo sin dejar registros huérfanos)', async () => {
  const { db, executor, sessions, actors, now } = setupFixture();

  // Crear mentoría previa dueña del mensaje 'msg_shared_conflict'
  const baseRes = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.leaderA1,
      body: {
        id: 'ment_existing_msg_owner',
        title: 'Dueña original',
        initialChallenge: 'Base',
        theme: 'Base',
        messages: [
          { id: 'msg_shared_conflict', sender: 'leader', stage: 1, text: 'Original' },
        ],
      },
    }),
    baseRes.res,
    executor,
    now
  );
  assert.equal(baseRes.state.statusCode, 201);

  // Migración falla en el segundo mensaje por MESSAGE_ID_CONFLICT: debe revertirse también la fila padre y el primer mensaje
  const failedMig = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.leaderA1,
      body: {
        mentorship: buildLocalMentorshipPayload({
          id: 'ment_should_rollback',
          messages: [
            {
              id: 'msg_atomic_first',
              sender: 'leader',
              stage: 1,
              text: 'Primero válido',
              timestamp: '2026-12-23T17:00:00.000Z',
            },
            {
              id: 'msg_shared_conflict',
              sender: 'lidacta',
              stage: 1,
              text: 'Conflicto en segundo mensaje',
              timestamp: '2026-12-23T17:01:00.000Z',
            },
          ],
        }),
      },
    }),
    failedMig.res,
    executor,
    now
  );
  assert.equal(failedMig.state.statusCode, 409);
  assert.equal(failedMig.state.body.error, 'MESSAGE_ID_CONFLICT');
  assert.equal(db.mentorships.has('ment_should_rollback'), false);
  assert.equal(db.messages.has('msg_atomic_first'), false);

  // En updateMentorshipTx: un fallo en skillEntries tras validar campos hace ROLLBACK de mentorships y stage_history
  await assert.rejects(
    () =>
      updateMentorshipTx(executor, {
        actor: actors.leaderA1,
        mentorshipId: 'ment_existing_msg_owner',
        rawBody: {
          title: 'Título que no debe persistir',
          stageHistory: [
            { stage: 2, stageName: 'Enfocar', enteredAt: '2026-12-23T18:00:00.000Z' },
          ],
          skillEntries: [
            {
              skill: 'Escucha',
              cluster: 'Comunicación',
              status: 'vigente',
              initialStage: 1, // inválido para mentorship_skills (solo 2, 3 o 4)
              lastUpdatedStage: 2,
            },
          ],
        },
        now,
      }),
    (err: { code?: string }) => err.code === 'INVALID_SKILL_STAGE'
  );
  assert.equal(db.mentorships.get('ment_existing_msg_owner')?.title, 'Dueña original');
  assert.equal(db.stageHistory.has('ment_existing_msg_owner:2'), false);
});

test('C4: Sincronización de Etapa 5 conserva tracker sin disparar correos ni tocar stage5_followup_email_events y respeta filtro QA', async () => {
  const { db, executor, sessions, now } = setupFixture();

  // Pre-poblar tracker y evento de correo histórico para verificar preservación monotónica y cero nuevos correos
  db.stage5Trackers.set('ment_1797556876639', {
    mentorship_id: 'ment_1797556876639',
    leader_id: 'leader_a1',
    company_id: 'comp_prod_a',
    current_stage: 5,
    challenge_title: 'Título previo',
    action_plan: { goal: 'Previo' },
    stage5_entered_at: '2026-12-19T08:00:00.000Z', // anterior al payload local (2026-12-20): debe conservarse por LEAST
    last_active_at: '2026-12-20T09:00:00.000Z',
    action_plan_completed: false,
    action_plan_completed_at: null,
    completed_stage5_at: null,
    is_test_session: false,
    created_at: '2026-12-19T08:00:00.000Z',
    updated_at: '2026-12-20T09:00:00.000Z',
  });
  db.stage5EmailEvents.push({
    id: 'evt_existing_1',
    mentorship_id: 'ment_1797556876639',
    event_type: 'day_3',
    status: 'sent',
  });

  // 1) Migrar mentoría en Etapa 5 (producción): sincroniza tracker sin insertar ni alterar eventos de correo
  const migProd = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.leaderA1,
      body: { mentorship: buildLocalMentorshipPayload() },
    }),
    migProd.res,
    executor,
    now,
    { env: { STAGE5_ALLOWED_TEST_COMPANY_IDS: '' } }
  );
  assert.equal(migProd.state.statusCode, 201);
  assert.deepEqual(migProd.state.body.stage5Sync, { synced: true });

  const tracker = db.stage5Trackers.get('ment_1797556876639');
  assert.ok(tracker);
  assert.equal(tracker.stage5_entered_at, '2026-12-19T08:00:00.000Z');
  assert.equal(tracker.last_active_at, '2026-12-22T16:00:00.000Z');
  assert.equal(tracker.action_plan_completed, true);
  assert.equal(tracker.action_plan_completed_at, '2026-12-22T15:30:00.000Z');

  // Cero correos ni cambios sobre stage5_followup_email_events
  assert.equal(db.stage5EmailEvents.length, 1);
  assert.equal(db.stage5EmailEvents[0].id, 'evt_existing_1');
  const emailEventQueries = db.executedQueries.filter((q) =>
    q.includes('stage5_followup_email_events')
  );
  assert.equal(emailEventQueries.length, 0);

  // 2) Empresa de prueba no autorizada (is_test_company = true): migra mentoría pero omite tracker con skippedQa: true
  const migQa = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.leaderQa1,
      body: {
        mentorship: buildLocalMentorshipPayload({
          id: 'ment_testcomp_stage5',
          leaderId: 'leader_qa1',
          companyId: 'comp_qa_unlisted',
          leaderName: 'Líder QA',
          companyName: 'Empresa QA',
          messages: [
            {
              id: 'qa_msg_1',
              sender: 'leader',
              stage: 1,
              text: 'Mensaje QA 1',
              timestamp: '2026-12-18T09:01:00.000Z',
            },
            {
              id: 'qa_msg_2',
              sender: 'lidacta',
              stage: 1,
              text: 'Mensaje QA 2',
              timestamp: '2026-12-18T09:02:00.000Z',
            },
          ],
        }),
      },
    }),
    migQa.res,
    executor,
    now,
    { env: { STAGE5_ALLOWED_TEST_COMPANY_IDS: '' } }
  );
  assert.equal(migQa.state.statusCode, 201);
  assert.deepEqual(migQa.state.body.stage5Sync, { synced: false, skippedQa: true });
  assert.equal(db.stage5Trackers.has('ment_testcomp_stage5'), false);

  // 3) Actualizar mentoría QA pasando a Etapa 6 con empresa permitida explícitamente en STAGE5_ALLOWED_TEST_COMPANY_IDS -> sí sincroniza
  const patchQaAllowed = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'PATCH',
      url: '/api/v2/mentorships?id=ment_testcomp_stage5',
      query: { id: 'ment_testcomp_stage5' },
      session: sessions.leaderQa1,
      body: {
        currentStage: 6,
        expectedVersion: 1,
        lastActiveAt: '2026-12-23T17:30:00.000Z',
      },
    }),
    patchQaAllowed.res,
    executor,
    now,
    { env: { STAGE5_ALLOWED_TEST_COMPANY_IDS: 'comp_qa_unlisted' } }
  );
  assert.equal(patchQaAllowed.state.statusCode, 200);
  assert.equal(db.stage5Trackers.get('ment_testcomp_stage5')?.current_stage, 6);
  assert.equal(db.stage5EmailEvents.length, 1);
});

// ============================================================================
// GRUPO D: SESIONES QA DEL INSPECTOR (ADMIN EN EMPRESA1 QA) Y AISLAMIENTO REAL
// ============================================================================

function setupEmpresa1QaFixture(now = new Date('2026-12-23T18:00:00.000Z')) {
  const base = setupFixture(now);
  const { db } = base;

  db.companies.set('company_empresa1_qa', {
    id: 'company_empresa1_qa',
    name: 'Empresa1 QA',
    status: 'active',
    is_test_company: true,
  });

  db.users.set('user_admin_tania_staging', {
    id: 'user_admin_tania_staging',
    company_id: 'company_empresa1_qa',
    role: 'admin',
    email: 'hola@taniapadierna.com',
    name: 'Tania Padierna',
    area: null,
    status: 'active',
    account_classification: 'admin_operational',
  });

  db.users.set('user_d058a0af-d086-47e7-a142-94075691d165', {
    id: 'user_d058a0af-d086-47e7-a142-94075691d165',
    company_id: 'company_empresa1_qa',
    role: 'leader',
    email: 'rodrigo.villa@empresa1qa.com',
    name: 'Rodrigo Villa',
    area: 'Operaciones',
    status: 'active',
    account_classification: 'production',
  });

  db.users.set('user_a68249b9-60cd-45b8-a5f8-de0ed5782933', {
    id: 'user_a68249b9-60cd-45b8-a5f8-de0ed5782933',
    company_id: 'company_empresa1_qa',
    role: 'hr',
    email: 'fernanda.linares@empresa1qa.com',
    name: 'Fernanda Linares',
    area: 'Talento',
    status: 'active',
    account_classification: 'production',
  });

  // Otro administrador en otra empresa con is_test_company=true (NO autorizada para este flujo)
  db.users.set('admin_other_test_company', {
    id: 'admin_other_test_company',
    company_id: 'comp_qa_unlisted',
    role: 'admin',
    email: 'admin.otro@qa.local',
    name: 'Admin Otra Empresa QA',
    area: null,
    status: 'active',
    account_classification: 'admin_operational',
  });

  const qaSessions = {
    ...base.sessions,
    adminTania: db.addSession({
      userId: 'user_admin_tania_staging',
      token: 'tok_admin_tania',
      now,
    }),
    rodrigoLeader: db.addSession({
      userId: 'user_d058a0af-d086-47e7-a142-94075691d165',
      token: 'tok_rodrigo_leader',
      now,
    }),
    fernandaHr: db.addSession({
      userId: 'user_a68249b9-60cd-45b8-a5f8-de0ed5782933',
      token: 'tok_fernanda_hr',
      now,
    }),
    adminOtherQaCompany: db.addSession({
      userId: 'admin_other_test_company',
      token: 'tok_admin_other_qa',
      now,
    }),
  };

  return {
    ...base,
    sessions: qaSessions,
  };
}

test('D1 & D2 & D3 & D4: Admin de Empresa1 QA crea, consulta con mensajes, actualiza, agrega mensajes y elimina individualmente su sesión QA, manteniendo ocultos mensajes reales de Rodrigo', async () => {
  const { db, executor, sessions, now } = setupEmpresa1QaFixture();

  // Sembrar mentoría real de Rodrigo en Empresa1 QA (con mensajes privados)
  const rodrigoCreate = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.rodrigoLeader,
      body: {
        id: 'ment_rodrigo_real_staging',
        title: 'Mentoría real de Rodrigo',
        initialChallenge: 'Alineación de prioridades con gerentes.',
        theme: 'Alineación',
        messages: [
          {
            id: 'msg_rod_priv_1',
            sender: 'leader',
            stage: 1,
            text: 'CONVERSACION_PRIVADA_RODRIGO',
            timestamp: '2026-12-23T17:00:00.000Z',
          },
        ],
      },
    }),
    rodrigoCreate.res,
    executor,
    now
  );
  assert.equal(rodrigoCreate.state.statusCode, 201);
  assert.equal(db.mentorships.get('ment_rodrigo_real_staging')?.is_test_session, false);

  // 1) Admin crea sesión QA sin enviar leaderId/companyId -> servidor fija actor.id y actor.companyId
  const createQa = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.adminTania,
      body: {
        id: 'ment_qa_inspector_e2',
        leaderName: 'Laura (Perfil QA Inspector)',
        title: 'Sesión QA Etapa 2',
        initialChallenge: 'Validar flujo diagnóstico en etapa 2.',
        theme: 'Delegación',
        currentStage: 2,
        isTestSession: true,
        testScenarioLabel: 'Inspector QA - Etapa 2',
        messages: [
          {
            id: 'qa_msg_init_1',
            sender: 'leader',
            stage: 2,
            text: 'Mensaje inicial QA del Inspector',
            timestamp: '2026-12-23T17:05:00.000Z',
          },
        ],
      },
    }),
    createQa.res,
    executor,
    now
  );
  assert.equal(createQa.state.statusCode, 201);
  const createdQa = createQa.state.body.mentorship as {
    id: string;
    leaderId: string;
    companyId: string;
    isTestSession: boolean;
    testScenarioLabel: string;
    messages: Array<{ text: string }>;
  };
  assert.equal(createdQa.id, 'ment_qa_inspector_e2');
  assert.equal(createdQa.leaderId, 'user_admin_tania_staging');
  assert.equal(createdQa.companyId, 'company_empresa1_qa');
  assert.equal(createdQa.isTestSession, true);
  assert.equal(createdQa.testScenarioLabel, 'Inspector QA - Etapa 2');
  assert.equal(createdQa.messages.length, 1);
  assert.equal(createdQa.messages[0].text, 'Mensaje inicial QA del Inspector');

  // Admin sin isTestSession=true o sin testScenarioLabel válido es rechazado
  const adminCreateRealAttempt = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.adminTania,
      body: {
        id: 'ment_admin_real_blocked',
        title: 'Intento real por admin',
        initialChallenge: 'No debe permitirse',
        isTestSession: false,
      },
    }),
    adminCreateRealAttempt.res,
    executor,
    now
  );
  assert.equal(adminCreateRealAttempt.state.statusCode, 403);

  const adminMissingLabel = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.adminTania,
      body: {
        id: 'ment_qa_no_label',
        title: 'QA sin etiqueta',
        initialChallenge: 'Debe fallar validación',
        isTestSession: true,
        testScenarioLabel: '   ',
      },
    }),
    adminMissingLabel.res,
    executor,
    now
  );
  assert.equal(adminMissingLabel.state.statusCode, 400);
  assert.equal(adminMissingLabel.state.body.error, 'TEST_SCENARIO_LABEL_REQUIRED');

  // 2) Admin consulta listado y detalle de Empresa1 QA: ve mensajes SOLO en su sesión QA, NUNCA en la real de Rodrigo
  db.executedQueries.length = 0;
  const adminList = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships?companyId=company_empresa1_qa&includeMessages=true',
      query: { companyId: 'company_empresa1_qa', includeMessages: 'true' },
      session: sessions.adminTania,
    }),
    adminList.res,
    executor,
    now
  );
  assert.equal(adminList.state.statusCode, 200);
  const listed = adminList.state.body.mentorships as Array<{
    id: string;
    isTestSession: boolean;
    messages: Array<{ text: string }>;
  }>;
  assert.equal(listed.length, 2);
  const listedQa = listed.find((m) => m.id === 'ment_qa_inspector_e2')!;
  const listedReal = listed.find((m) => m.id === 'ment_rodrigo_real_staging')!;
  assert.equal(listedQa.messages.length, 1);
  assert.equal(listedQa.messages[0].text, 'Mensaje inicial QA del Inspector');
  assert.deepEqual(listedReal.messages, []);
  assert.equal(JSON.stringify(adminList.state.body).includes('CONVERSACION_PRIVADA_RODRIGO'), false);

  const adminDetailQa = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships?id=ment_qa_inspector_e2&companyId=company_empresa1_qa',
      query: { id: 'ment_qa_inspector_e2', companyId: 'company_empresa1_qa' },
      session: sessions.adminTania,
    }),
    adminDetailQa.res,
    executor,
    now
  );
  assert.equal(adminDetailQa.state.statusCode, 200);
  assert.equal(
    ((adminDetailQa.state.body.mentorship as { messages: unknown[] }).messages).length,
    1
  );

  // Detalle de mentoría real de Rodrigo para admin siempre sin consultar mentorship_messages
  db.executedQueries.length = 0;
  const adminDetailReal = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships?id=ment_rodrigo_real_staging&companyId=company_empresa1_qa&includeMessages=true',
      query: {
        id: 'ment_rodrigo_real_staging',
        companyId: 'company_empresa1_qa',
        includeMessages: 'true',
      },
      session: sessions.adminTania,
    }),
    adminDetailReal.res,
    executor,
    now
  );
  assert.equal(adminDetailReal.state.statusCode, 200);
  assert.deepEqual(
    (adminDetailReal.state.body.mentorship as { messages: unknown[] }).messages,
    []
  );
  assert.equal(
    db.executedQueries.some((q) => q.includes('FROM mentorship_messages')),
    false
  );

  // 3) Admin agrega mensajes y actualiza su sesión QA
  const appendQa = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=append_messages&id=ment_qa_inspector_e2',
      query: { action: 'append_messages', id: 'ment_qa_inspector_e2' },
      session: sessions.adminTania,
      body: {
        expectedVersion: 1,
        messages: [
          {
            id: 'qa_msg_2',
            sender: 'lidacta',
            stage: 2,
            text: 'Respuesta Lidacta QA',
            timestamp: '2026-12-23T17:06:00.000Z',
          },
        ],
      },
    }),
    appendQa.res,
    executor,
    now
  );
  assert.equal(appendQa.state.statusCode, 200);
  assert.equal(appendQa.state.body.version, 2);
  assert.equal((appendQa.state.body.allMessages as unknown[]).length, 2);

  const patchQa = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'PATCH',
      url: '/api/v2/mentorships?id=ment_qa_inspector_e2',
      query: { id: 'ment_qa_inspector_e2' },
      session: sessions.adminTania,
      body: {
        expectedVersion: 2,
        currentStage: 3,
        testScenarioLabel: 'Inspector QA - Etapa 3 Actualizada',
        skillEntries: [
          {
            skill: 'Delegación Efectiva',
            cluster: 'Ejecución',
            status: 'vigente',
            initialStage: 2,
            lastUpdatedStage: 3,
            evidenceHistory: [
              {
                stage: 2,
                text: 'Evidencia QA',
                timestamp: '2026-12-23T17:05:00.000Z',
              },
            ],
          },
        ],
      },
    }),
    patchQa.res,
    executor,
    now
  );
  assert.equal(patchQa.state.statusCode, 200);
  const patchedQa = patchQa.state.body.mentorship as {
    version: number;
    currentStage: number;
    testScenarioLabel: string;
    skillEntries: unknown[];
  };
  assert.equal(patchedQa.version, 3);
  assert.equal(patchedQa.currentStage, 3);
  assert.equal(patchedQa.testScenarioLabel, 'Inspector QA - Etapa 3 Actualizada');
  assert.equal(patchedQa.skillEntries.length, 1);

  // 4) Eliminación individual permitida; eliminación masiva rechazada
  const bulkDel = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'DELETE',
      url: '/api/v2/mentorships?scope=qa_test_sessions',
      query: { scope: 'qa_test_sessions' },
      session: sessions.adminTania,
    }),
    bulkDel.res,
    executor,
    now
  );
  assert.equal(bulkDel.state.statusCode, 400);
  assert.equal(bulkDel.state.body.error, 'BULK_DELETE_NOT_ALLOWED');

  const singleDel = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'DELETE',
      url: '/api/v2/mentorships?id=ment_qa_inspector_e2',
      query: { id: 'ment_qa_inspector_e2' },
      session: sessions.adminTania,
    }),
    singleDel.res,
    executor,
    now
  );
  assert.equal(singleDel.state.statusCode, 200);
  assert.equal(singleDel.state.body.deleted, true);
  assert.equal(singleDel.state.body.mentorshipId, 'ment_qa_inspector_e2');
  assert.equal(db.mentorships.has('ment_qa_inspector_e2'), false);
  assert.equal(db.messages.has('qa_msg_init_1'), false);
  assert.equal(db.messages.has('qa_msg_2'), false);
  assert.equal(db.mentorships.has('ment_rodrigo_real_staging'), true);
});

test('D5 & D6 & D7: Admin no puede suplantar el ID de Rodrigo, mutar/eliminar mentorías reales ni cambiar is_test_session/propietario por PATCH', async () => {
  const { db, executor, sessions, now } = setupEmpresa1QaFixture();

  // Sembrar mentoría real de Rodrigo y sesión QA de Tania
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.rodrigoLeader,
      body: {
        id: 'ment_1797556876639',
        title: 'Mentoría real protegida',
        initialChallenge: 'Reto real de Rodrigo.',
      },
    }),
    createMockRes().res,
    executor,
    now
  );

  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.adminTania,
      body: {
        id: 'ment_qa_inmutable',
        title: 'Sesión QA inmutable',
        initialChallenge: 'Validar inmutabilidad.',
        isTestSession: true,
        testScenarioLabel: 'Inspector Inmutable',
      },
    }),
    createMockRes().res,
    executor,
    now
  );

  // 5) Admin no puede crear sesión QA usando el ID de Rodrigo ni comp_nexus
  const spoofRodrigo = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.adminTania,
      body: {
        id: 'ment_qa_spoof_rodrigo',
        leaderId: 'user_d058a0af-d086-47e7-a142-94075691d165',
        companyId: 'company_empresa1_qa',
        title: 'Intento con ID de Rodrigo',
        initialChallenge: 'Debe fallar.',
        isTestSession: true,
        testScenarioLabel: 'Spoof Rodrigo',
      },
    }),
    spoofRodrigo.res,
    executor,
    now
  );
  assert.equal(spoofRodrigo.state.statusCode, 403);
  assert.equal(spoofRodrigo.state.body.error, 'FORBIDDEN_IDENTITY_MISMATCH');
  assert.equal(db.mentorships.has('ment_qa_spoof_rodrigo'), false);

  // 6) Admin no puede modificar, agregar mensajes ni eliminar mentoría real de Rodrigo
  const patchReal = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'PATCH',
      url: '/api/v2/mentorships?id=ment_1797556876639',
      query: { id: 'ment_1797556876639' },
      session: sessions.adminTania,
      body: { title: 'Alterado por admin' },
    }),
    patchReal.res,
    executor,
    now
  );
  assert.equal(patchReal.state.statusCode, 403);
  assert.equal(patchReal.state.body.error, 'FORBIDDEN_REAL_MENTORSHIP_MUTATION');

  const appendReal = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=append_messages&id=ment_1797556876639',
      query: { action: 'append_messages', id: 'ment_1797556876639' },
      session: sessions.adminTania,
      body: {
        messages: [{ id: 'm_bad', sender: 'lidacta', stage: 1, text: 'No' }],
      },
    }),
    appendReal.res,
    executor,
    now
  );
  assert.equal(appendReal.state.statusCode, 403);
  assert.equal(appendReal.state.body.error, 'FORBIDDEN_REAL_MENTORSHIP_MUTATION');

  const deleteReal = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'DELETE',
      url: '/api/v2/mentorships?id=ment_1797556876639',
      query: { id: 'ment_1797556876639' },
      session: sessions.adminTania,
    }),
    deleteReal.res,
    executor,
    now
  );
  assert.equal(deleteReal.state.statusCode, 403);
  assert.equal(deleteReal.state.body.error, 'FORBIDDEN_REAL_MENTORSHIP_MUTATION');
  assert.equal(db.mentorships.has('ment_1797556876639'), true);

  // 7) Admin no puede cambiar is_test_session, leaderId ni companyId mediante PATCH
  const flipQaToReal = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'PATCH',
      url: '/api/v2/mentorships?id=ment_qa_inmutable',
      query: { id: 'ment_qa_inmutable' },
      session: sessions.adminTania,
      body: { isTestSession: false },
    }),
    flipQaToReal.res,
    executor,
    now
  );
  assert.equal(flipQaToReal.state.statusCode, 403);
  assert.equal(
    flipQaToReal.state.body.error,
    'FORBIDDEN_SESSION_CLASSIFICATION_CHANGE'
  );
  assert.equal(db.mentorships.get('ment_qa_inmutable')?.is_test_session, true);

  const flipRealToQa = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'PATCH',
      url: '/api/v2/mentorships?id=ment_1797556876639',
      query: { id: 'ment_1797556876639' },
      session: sessions.rodrigoLeader,
      body: { isTestSession: true },
    }),
    flipRealToQa.res,
    executor,
    now
  );
  assert.equal(flipRealToQa.state.statusCode, 403);
  assert.equal(db.mentorships.get('ment_1797556876639')?.is_test_session, false);

  const reassignLeader = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'PATCH',
      url: '/api/v2/mentorships?id=ment_qa_inmutable',
      query: { id: 'ment_qa_inmutable' },
      session: sessions.adminTania,
      body: { leaderId: 'user_d058a0af-d086-47e7-a142-94075691d165' },
    }),
    reassignLeader.res,
    executor,
    now
  );
  assert.equal(reassignLeader.state.statusCode, 403);
  assert.equal(reassignLeader.state.body.error, 'FORBIDDEN_IDENTITY_MISMATCH');

  const reassignCompany = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'PATCH',
      url: '/api/v2/mentorships?id=ment_qa_inmutable',
      query: { id: 'ment_qa_inmutable' },
      session: sessions.adminTania,
      body: { companyId: 'comp_prod_a' },
    }),
    reassignCompany.res,
    executor,
    now
  );
  assert.equal(reassignCompany.state.statusCode, 403);
  assert.equal(reassignCompany.state.body.error, 'FORBIDDEN_CROSS_COMPANY');
});

test('D8 & D9 & D10 & D11: Líder production aislado de QA, RH bloqueado, cero trackers/correos en Etapa 5+ QA y bloqueo a admins de otras empresas', async () => {
  const { db, executor, sessions, now } = setupEmpresa1QaFixture();

  // Crear sesión QA en Etapa 5 y avanzar a Etapa 6 con STAGE5_ALLOWED_TEST_COMPANY_IDS activo: NO debe crear tracker ni correo
  const createQaStage5 = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.adminTania,
      body: {
        id: 'ment_qa_stage5_isolated',
        title: 'QA Etapa 5 sin tracker',
        initialChallenge: 'Validar cero efectos secundarios.',
        currentStage: 5,
        status: 'in_action',
        isTestSession: true,
        testScenarioLabel: 'QA Etapa 5 Sin Trackers',
      },
    }),
    createQaStage5.res,
    executor,
    now,
    { env: { STAGE5_ALLOWED_TEST_COMPANY_IDS: 'company_empresa1_qa' } }
  );
  assert.equal(createQaStage5.state.statusCode, 201);

  const advanceQaStage6 = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'PATCH',
      url: '/api/v2/mentorships?id=ment_qa_stage5_isolated',
      query: { id: 'ment_qa_stage5_isolated' },
      session: sessions.adminTania,
      body: {
        expectedVersion: 1,
        currentStage: 6,
        actionPlan: { goal: 'Plan QA', actions: [], isCompleted: true },
        actionPlanCompleted: true,
      },
    }),
    advanceQaStage6.res,
    executor,
    now,
    { env: { STAGE5_ALLOWED_TEST_COMPANY_IDS: 'company_empresa1_qa' } }
  );
  assert.equal(advanceQaStage6.state.statusCode, 200);

  // 10) Cero trackers de Etapa 5 y cero eventos de correo
  assert.equal(db.stage5Trackers.has('ment_qa_stage5_isolated'), false);
  assert.equal(db.stage5EmailEvents.length, 0);
  assert.equal(
    db.executedQueries.some((q) => q.includes('stage5_followup_email_events')),
    false
  );

  // 8) Líder production (Rodrigo) no ve sesiones QA en listado ni puede consultar/modificar/eliminar
  const rodrigoList = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships',
      session: sessions.rodrigoLeader,
    }),
    rodrigoList.res,
    executor,
    now
  );
  assert.equal(rodrigoList.state.statusCode, 200);
  assert.deepEqual(rodrigoList.state.body.mentorships, []);

  for (const req of [
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships?id=ment_qa_stage5_isolated',
      query: { id: 'ment_qa_stage5_isolated' },
      session: sessions.rodrigoLeader,
    }),
    createReq({
      method: 'PATCH',
      url: '/api/v2/mentorships?id=ment_qa_stage5_isolated',
      query: { id: 'ment_qa_stage5_isolated' },
      session: sessions.rodrigoLeader,
      body: { title: 'Rodrigo toca QA' },
    }),
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=append_messages&id=ment_qa_stage5_isolated',
      query: { action: 'append_messages', id: 'ment_qa_stage5_isolated' },
      session: sessions.rodrigoLeader,
      body: { messages: [{ id: 'm_r', sender: 'leader', stage: 6, text: 'X' }] },
    }),
    createReq({
      method: 'DELETE',
      url: '/api/v2/mentorships?id=ment_qa_stage5_isolated',
      query: { id: 'ment_qa_stage5_isolated' },
      session: sessions.rodrigoLeader,
    }),
  ]) {
    const r = createMockRes();
    await handleV2Mentorships(req, r.res, executor, now);
    assert.equal(r.state.statusCode, 403);
  }

  // 9) RH (Fernanda) bloqueado con 403 en todas las operaciones (incluyendo DELETE)
  for (const req of [
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships?companyId=company_empresa1_qa',
      query: { companyId: 'company_empresa1_qa' },
      session: sessions.fernandaHr,
    }),
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.fernandaHr,
      body: {
        id: 'ment_hr_qa_block',
        title: 'HR',
        initialChallenge: 'HR',
        isTestSession: true,
        testScenarioLabel: 'HR',
      },
    }),
    createReq({
      method: 'PATCH',
      url: '/api/v2/mentorships?id=ment_qa_stage5_isolated',
      query: { id: 'ment_qa_stage5_isolated' },
      session: sessions.fernandaHr,
      body: { title: 'HR patch' },
    }),
    createReq({
      method: 'DELETE',
      url: '/api/v2/mentorships?id=ment_qa_stage5_isolated',
      query: { id: 'ment_qa_stage5_isolated' },
      session: sessions.fernandaHr,
    }),
  ]) {
    const r = createMockRes();
    await handleV2Mentorships(req, r.res, executor, now);
    assert.equal(r.state.statusCode, 403);
    assert.equal(r.state.body.error, 'FORBIDDEN_ROLE');
  }

  // 11) Administradores de otras empresas (comp_prod_a y comp_qa_unlisted) no pueden usar este mecanismo QA
  for (const otherAdminSession of [
    sessions.admin1,
    sessions.adminOtherQaCompany,
  ]) {
    const createDenied = createMockRes();
    await handleV2Mentorships(
      createReq({
        method: 'POST',
        url: '/api/v2/mentorships',
        session: otherAdminSession,
        body: {
          id: 'ment_qa_other_admin',
          title: 'QA no autorizado',
          initialChallenge: 'Otra empresa',
          isTestSession: true,
          testScenarioLabel: 'Otra empresa',
        },
      }),
      createDenied.res,
      executor,
      now
    );
    assert.equal(createDenied.state.statusCode, 403);
    assert.equal(createDenied.state.body.error, 'FORBIDDEN_ROLE');

    const patchDenied = createMockRes();
    await handleV2Mentorships(
      createReq({
        method: 'PATCH',
        url: '/api/v2/mentorships?id=ment_qa_stage5_isolated',
        query: { id: 'ment_qa_stage5_isolated' },
        session: otherAdminSession,
        body: { title: 'Otro admin altera' },
      }),
      patchDenied.res,
      executor,
      now
    );
    assert.equal(patchDenied.state.statusCode, 403);
    assert.equal(patchDenied.state.body.error, 'FORBIDDEN_ROLE');

    const delDenied = createMockRes();
    await handleV2Mentorships(
      createReq({
        method: 'DELETE',
        url: '/api/v2/mentorships?id=ment_qa_stage5_isolated',
        query: { id: 'ment_qa_stage5_isolated' },
        session: otherAdminSession,
      }),
      delDenied.res,
      executor,
      now
    );
    assert.equal(delDenied.state.statusCode, 403);
    assert.equal(delDenied.state.body.error, 'FORBIDDEN_ROLE');
  }

  // Además otro admin no ve ni obtiene detalle de la sesión QA ajena de company_empresa1_qa
  const otherAdminCrossList = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships?companyId=company_empresa1_qa&includeMessages=true',
      query: { companyId: 'company_empresa1_qa', includeMessages: 'true' },
      session: sessions.adminOtherQaCompany,
    }),
    otherAdminCrossList.res,
    executor,
    now
  );
  assert.equal(otherAdminCrossList.state.statusCode, 200);
  assert.deepEqual(otherAdminCrossList.state.body.mentorships, []);

  const otherAdminCrossGet = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships?id=ment_qa_stage5_isolated&companyId=company_empresa1_qa',
      query: { id: 'ment_qa_stage5_isolated', companyId: 'company_empresa1_qa' },
      session: sessions.adminOtherQaCompany,
    }),
    otherAdminCrossGet.res,
    executor,
    now
  );
  assert.equal(otherAdminCrossGet.state.statusCode, 403);
});

// ============================================================================
// GRUPO E: BRECHAS PRIORITARIAS ETAPA 3 (TRANSITION_STAGE, RODRIGO, DIVERGENCIAS, WRAPPERS/CSRF, CONCURRENCIA)
// ============================================================================

test('E1: POST /api/v2/mentorships?action=transition_stage valida transición, versión, aislamiento, RH y CSRF', async () => {
  const { db, executor, sessions, now } = setupFixture();

  const createRes = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.leaderA1,
      body: {
        id: 'ment_e1_transition',
        title: 'Transición de etapa directa',
        initialChallenge: 'Validar action=transition_stage',
        theme: 'Alineación',
      },
    }),
    createRes.res,
    executor,
    now
  );
  assert.equal(createRes.state.statusCode, 201);
  assert.equal((createRes.state.body.mentorship as { version: number }).version, 1);

  // 1) Transición válida: etapa 1 -> etapa 2 y version 1 -> 2
  const validRes = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=transition_stage&id=ment_e1_transition',
      query: { action: 'transition_stage', id: 'ment_e1_transition' },
      session: sessions.leaderA1,
      body: {
        currentStage: 2,
        stageReadyToAdvance: null,
        expectedVersion: 1,
        stageHistory: [
          {
            stage: 1,
            stageName: 'Explorar',
            enteredAt: '2026-12-23T18:00:00.000Z',
            completedAt: '2026-12-23T18:05:00.000Z',
          },
          {
            stage: 2,
            stageName: 'Enfocar',
            enteredAt: '2026-12-23T18:05:00.000Z',
          },
        ],
      },
    }),
    validRes.res,
    executor,
    now
  );
  assert.equal(validRes.state.statusCode, 200);
  const transitioned = validRes.state.body.mentorship as {
    currentStage: number;
    version: number;
  };
  assert.equal(transitioned.currentStage, 2);
  assert.equal(transitioned.version, 2);
  assert.equal(db.mentorships.get('ment_e1_transition')?.current_stage, 2);
  assert.equal(db.mentorships.get('ment_e1_transition')?.version, 2);

  // 2) expectedVersion obsoleto -> 409 VERSION_CONFLICT sin mutar datos
  const conflictRes = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=transition_stage&id=ment_e1_transition',
      query: { action: 'transition_stage', id: 'ment_e1_transition' },
      session: sessions.leaderA1,
      body: {
        currentStage: 3,
        expectedVersion: 1,
      },
    }),
    conflictRes.res,
    executor,
    now
  );
  assert.equal(conflictRes.state.statusCode, 409);
  assert.equal(conflictRes.state.body.error, 'VERSION_CONFLICT');
  assert.equal(db.mentorships.get('ment_e1_transition')?.current_stage, 2);
  assert.equal(db.mentorships.get('ment_e1_transition')?.version, 2);

  // 3) Otro líder de la misma empresa, líder de otra empresa y RH bloqueados con 403
  const otherSameCompany = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=transition_stage&id=ment_e1_transition',
      query: { action: 'transition_stage', id: 'ment_e1_transition' },
      session: sessions.leaderA2,
      body: { currentStage: 3, expectedVersion: 2 },
    }),
    otherSameCompany.res,
    executor,
    now
  );
  assert.equal(otherSameCompany.state.statusCode, 403);
  assert.equal(otherSameCompany.state.body.error, 'FORBIDDEN_IDENTITY_MISMATCH');

  const otherCompanyLeader = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=transition_stage&id=ment_e1_transition',
      query: { action: 'transition_stage', id: 'ment_e1_transition' },
      session: sessions.leaderB1,
      body: { currentStage: 3, expectedVersion: 2 },
    }),
    otherCompanyLeader.res,
    executor,
    now
  );
  assert.equal(otherCompanyLeader.state.statusCode, 403);
  assert.equal(otherCompanyLeader.state.body.error, 'FORBIDDEN_CROSS_COMPANY');

  const hrRes = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=transition_stage&id=ment_e1_transition',
      query: { action: 'transition_stage', id: 'ment_e1_transition' },
      session: sessions.hrA1,
      body: { currentStage: 3, expectedVersion: 2 },
    }),
    hrRes.res,
    executor,
    now
  );
  assert.equal(hrRes.state.statusCode, 403);
  assert.equal(hrRes.state.body.error, 'FORBIDDEN_ROLE');

  // 4) Protección CSRF: ausente e inválido -> 403 sin mutar
  const missingCsrfReq = createReq({
    method: 'POST',
    url: '/api/v2/mentorships?action=transition_stage&id=ment_e1_transition',
    query: { action: 'transition_stage', id: 'ment_e1_transition' },
    session: sessions.leaderA1,
    body: { currentStage: 3, expectedVersion: 2 },
  });
  delete missingCsrfReq.headers!['x-csrf-token'];
  const missingCsrfRes = createMockRes();
  await handleV2Mentorships(missingCsrfReq, missingCsrfRes.res, executor, now);
  assert.equal(missingCsrfRes.state.statusCode, 403);
  assert.equal(missingCsrfRes.state.body.error, 'CSRF_TOKEN_MISSING');

  const invalidCsrfReq = createReq({
    method: 'POST',
    url: '/api/v2/mentorships?action=transition_stage&id=ment_e1_transition',
    query: { action: 'transition_stage', id: 'ment_e1_transition' },
    session: sessions.leaderA1,
    body: { currentStage: 3, expectedVersion: 2 },
  });
  invalidCsrfReq.headers!['x-csrf-token'] = 'csrf_invalido_123456';
  const invalidCsrfRes = createMockRes();
  await handleV2Mentorships(invalidCsrfReq, invalidCsrfRes.res, executor, now);
  assert.equal(invalidCsrfRes.state.statusCode, 403);
  assert.equal(invalidCsrfRes.state.body.error, 'CSRF_TOKEN_INVALID');

  assert.equal(db.mentorships.get('ment_e1_transition')?.current_stage, 2);
  assert.equal(db.mentorships.get('ment_e1_transition')?.version, 2);
});

test('E2: migrate_local escenario real de Rodrigo (production en company_empresa1_qa con is_test_company=true) fuera y dentro de allowlist Etapa 5 sin correos', async () => {
  const rodrigoId = 'user_d058a0af-d086-47e7-a142-94075691d165';

  // Caso A: company_empresa1_qa FUERA de STAGE5_ALLOWED_TEST_COMPANY_IDS
  {
    const { db, executor, sessions, now } = setupEmpresa1QaFixture();
    const res = createMockRes();
    await handleV2Mentorships(
      createReq({
        method: 'POST',
        url: '/api/v2/mentorships?action=migrate_local',
        query: { action: 'migrate_local' },
        session: sessions.rodrigoLeader,
        body: {
          mentorship: buildLocalMentorshipPayload({
            id: 'ment_rodrigo_outside_allowlist',
            leaderId: rodrigoId,
            companyId: 'company_empresa1_qa',
            leaderName: 'Rodrigo Villa',
            companyName: 'Empresa1 QA',
            isTestSession: false,
          }),
        },
      }),
      res.res,
      executor,
      now,
      { env: { STAGE5_ALLOWED_TEST_COMPANY_IDS: '' } }
    );

    assert.equal(res.state.statusCode, 201);
    assert.equal(res.state.body.outcome, 'migrated');
    const dto = res.state.body.mentorship as {
      leaderId: string;
      companyId: string;
      isTestSession: boolean;
      originSource: string;
    };
    assert.equal(dto.leaderId, rodrigoId);
    assert.equal(dto.companyId, 'company_empresa1_qa');
    assert.equal(dto.isTestSession, false);
    assert.equal(dto.originSource, 'migrated_localstorage');
    assert.deepEqual(res.state.body.stage5Sync, {
      synced: false,
      skippedQa: true,
    });
    assert.equal(db.stage5Trackers.has('ment_rodrigo_outside_allowlist'), false);
    assert.equal(db.stage5EmailEvents.length, 0);
    assert.equal(
      db.executedQueries.filter((q) => q.includes('stage5_followup_email_events'))
        .length,
      0
    );
  }

  // Caso B: company_empresa1_qa DENTRO de STAGE5_ALLOWED_TEST_COMPANY_IDS
  {
    const { db, executor, sessions, now } = setupEmpresa1QaFixture();
    const res = createMockRes();
    await handleV2Mentorships(
      createReq({
        method: 'POST',
        url: '/api/v2/mentorships?action=migrate_local',
        query: { action: 'migrate_local' },
        session: sessions.rodrigoLeader,
        body: {
          mentorship: buildLocalMentorshipPayload({
            id: 'ment_rodrigo_inside_allowlist',
            leaderId: rodrigoId,
            companyId: 'company_empresa1_qa',
            leaderName: 'Rodrigo Villa',
            companyName: 'Empresa1 QA',
            isTestSession: false,
          }),
        },
      }),
      res.res,
      executor,
      now,
      { env: { STAGE5_ALLOWED_TEST_COMPANY_IDS: 'company_empresa1_qa' } }
    );

    assert.equal(res.state.statusCode, 201);
    assert.equal(res.state.body.outcome, 'migrated');
    const dto = res.state.body.mentorship as {
      leaderId: string;
      companyId: string;
      isTestSession: boolean;
    };
    assert.equal(dto.leaderId, rodrigoId);
    assert.equal(dto.companyId, 'company_empresa1_qa');
    assert.equal(dto.isTestSession, false);
    assert.deepEqual(res.state.body.stage5Sync, { synced: true });
    const tracker = db.stage5Trackers.get('ment_rodrigo_inside_allowlist');
    assert.ok(tracker);
    assert.equal(tracker.leader_id, rodrigoId);
    assert.equal(tracker.company_id, 'company_empresa1_qa');
    assert.equal(tracker.current_stage, 5);
    assert.equal(db.stage5EmailEvents.length, 0);
    assert.equal(
      db.executedQueries.filter((q) => q.includes('stage5_followup_email_events'))
        .length,
      0
    );
  }
});

test('E3: detectLocalMigrationDivergences detecta title, currentStage, status, actionPlan, actionPlanCompleted, learnings, finalFeedbackReport y timestamps de mensajes con 409 sin sobrescribir', async () => {
  const { db, executor, sessions, now } = setupFixture();
  const basePayload = buildLocalMentorshipPayload({
    id: 'ment_e3_divergences',
    learnings: { keyTakeaway: 'Delegar con seguimiento semanal' },
    finalFeedbackReport: { summary: 'Avance sólido en escucha activa' },
  });

  const seed = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.leaderA1,
      body: { mentorship: basePayload },
    }),
    seed.res,
    executor,
    now
  );
  assert.equal(seed.state.statusCode, 201);

  const originalRow = structuredClone(db.mentorships.get('ment_e3_divergences')!);
  const originalMsg1Timestamp = db.messages.get('msg_1')!.timestamp;

  const divergenceCases: Array<{
    name: string;
    expectedCode: string;
    payload: Record<string, unknown>;
  }> = [
    {
      name: 'title',
      expectedCode: 'title_mismatch',
      payload: buildLocalMentorshipPayload({
        ...basePayload,
        title: 'Título alterado en respaldo',
      }),
    },
    {
      name: 'currentStage',
      expectedCode: 'current_stage_mismatch',
      payload: buildLocalMentorshipPayload({
        ...basePayload,
        currentStage: 4,
      }),
    },
    {
      name: 'status',
      expectedCode: 'status_mismatch',
      payload: buildLocalMentorshipPayload({
        ...basePayload,
        status: 'active',
      }),
    },
    {
      name: 'actionPlan',
      expectedCode: 'action_plan_mismatch',
      payload: buildLocalMentorshipPayload({
        ...basePayload,
        actionPlan: {
          goal: 'Objetivo diferente',
          actions: [{ id: 'act_1', text: 'Otra acción', done: false }],
          isCompleted: true,
          completedAt: '2026-12-22T15:30:00.000Z',
        },
      }),
    },
    {
      name: 'actionPlanCompleted',
      expectedCode: 'action_plan_completed_mismatch',
      payload: buildLocalMentorshipPayload({
        ...basePayload,
        actionPlanCompleted: false,
        actionPlanCompletedAt: null,
        actionPlan: {
          goal: 'Recuperar ritmo sostenible con el equipo',
          actions: [{ id: 'act_1', text: 'Reunión 1:1 semanal', done: true }],
          isCompleted: false,
          completedAt: null,
        },
      }),
    },
    {
      name: 'learnings',
      expectedCode: 'learnings_mismatch',
      payload: buildLocalMentorshipPayload({
        ...basePayload,
        learnings: { keyTakeaway: 'Aprendizaje distinto' },
      }),
    },
    {
      name: 'finalFeedbackReport',
      expectedCode: 'final_feedback_report_mismatch',
      payload: buildLocalMentorshipPayload({
        ...basePayload,
        finalFeedbackReport: { summary: 'Reporte diferente' },
      }),
    },
    {
      name: 'message timestamp',
      expectedCode: 'messages_content_mismatch',
      payload: buildLocalMentorshipPayload({
        ...basePayload,
        messages: (basePayload.messages as Array<Record<string, unknown>>).map(
          (m, idx) =>
            idx === 0 ? { ...m, timestamp: '2026-12-18T09:01:30.000Z' } : m
        ),
      }),
    },
  ];

  for (const tc of divergenceCases) {
    const res = createMockRes();
    await handleV2Mentorships(
      createReq({
        method: 'POST',
        url: '/api/v2/mentorships?action=migrate_local',
        query: { action: 'migrate_local' },
        session: sessions.leaderA1,
        body: { mentorship: tc.payload },
      }),
      res.res,
      executor,
      now
    );
    assert.equal(res.state.statusCode, 409, `Caso ${tc.name} debe devolver 409`);
    assert.equal(
      res.state.body.error,
      'MIGRATION_DATA_DIVERGENCE',
      `Caso ${tc.name} debe devolver MIGRATION_DATA_DIVERGENCE`
    );
    const details = res.state.body.details as { divergences: string[] };
    assert.ok(
      details.divergences.includes(tc.expectedCode),
      `Caso ${tc.name} debe reportar ${tc.expectedCode}; obtuvo ${JSON.stringify(details.divergences)}`
    );
  }

  // Verificar que ningún dato fue sobrescrito
  const afterRow = db.mentorships.get('ment_e3_divergences')!;
  assert.equal(afterRow.title, originalRow.title);
  assert.equal(afterRow.current_stage, originalRow.current_stage);
  assert.equal(afterRow.status, originalRow.status);
  assert.equal(afterRow.action_plan_completed, originalRow.action_plan_completed);
  assert.deepEqual(afterRow.action_plan, originalRow.action_plan);
  assert.deepEqual(afterRow.learnings, originalRow.learnings);
  assert.deepEqual(afterRow.final_feedback_report, originalRow.final_feedback_report);
  assert.equal(db.messages.get('msg_1')!.timestamp, originalMsg1Timestamp);

  // Mismo instante con offset +00:00 (sin falso positivo) -> 200 already_exists
  const sameInstantRes = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.leaderA1,
      body: {
        mentorship: buildLocalMentorshipPayload({
          ...basePayload,
          messages: (basePayload.messages as Array<Record<string, unknown>>).map(
            (m, idx) =>
              idx === 0 ? { ...m, timestamp: '2026-12-18T09:01:00+00:00' } : m
          ),
        }),
      },
    }),
    sameInstantRes.res,
    executor,
    now
  );
  assert.equal(sameInstantRes.state.statusCode, 200);
  assert.equal(sameInstantRes.state.body.outcome, 'already_exists');
});

test('E4: migrate_local acepta wrappers body.mentorship y body.session y rechaza CSRF ausente o inválido', async () => {
  const { db, executor, sessions, now } = setupFixture();

  // Wrapper body.mentorship
  const resMentorshipWrapper = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.leaderA1,
      body: {
        mentorship: buildLocalMentorshipPayload({
          id: 'ment_e4_wrapper_mentorship',
          messages: [
            {
              id: 'e4_m1',
              sender: 'leader',
              stage: 1,
              text: 'Mensaje wrapper mentorship',
              timestamp: '2026-12-18T09:01:00.000Z',
            },
          ],
        }),
      },
    }),
    resMentorshipWrapper.res,
    executor,
    now
  );
  assert.equal(resMentorshipWrapper.state.statusCode, 201);
  assert.equal(resMentorshipWrapper.state.body.outcome, 'migrated');
  assert.ok(db.mentorships.has('ment_e4_wrapper_mentorship'));

  // Wrapper body.session
  const resSessionWrapper = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships?action=migrate_local',
      query: { action: 'migrate_local' },
      session: sessions.leaderA1,
      body: {
        session: buildLocalMentorshipPayload({
          id: 'ment_e4_wrapper_session',
          messages: [
            {
              id: 'e4_s1',
              sender: 'leader',
              stage: 1,
              text: 'Mensaje wrapper session',
              timestamp: '2026-12-18T09:01:00.000Z',
            },
          ],
        }),
      },
    }),
    resSessionWrapper.res,
    executor,
    now
  );
  assert.equal(resSessionWrapper.state.statusCode, 201);
  assert.equal(resSessionWrapper.state.body.outcome, 'migrated');
  assert.ok(db.mentorships.has('ment_e4_wrapper_session'));

  // CSRF ausente -> 403 CSRF_TOKEN_MISSING sin insertar
  const missingReq = createReq({
    method: 'POST',
    url: '/api/v2/mentorships?action=migrate_local',
    query: { action: 'migrate_local' },
    session: sessions.leaderA1,
    body: {
      mentorship: buildLocalMentorshipPayload({ id: 'ment_e4_csrf_missing' }),
    },
  });
  delete missingReq.headers!['x-csrf-token'];
  const missingRes = createMockRes();
  await handleV2Mentorships(missingReq, missingRes.res, executor, now);
  assert.equal(missingRes.state.statusCode, 403);
  assert.equal(missingRes.state.body.error, 'CSRF_TOKEN_MISSING');
  assert.equal(db.mentorships.has('ment_e4_csrf_missing'), false);

  // CSRF inválido -> 403 CSRF_TOKEN_INVALID sin insertar
  const invalidReq = createReq({
    method: 'POST',
    url: '/api/v2/mentorships?action=migrate_local',
    query: { action: 'migrate_local' },
    session: sessions.leaderA1,
    body: {
      session: buildLocalMentorshipPayload({ id: 'ment_e4_csrf_invalid' }),
    },
  });
  invalidReq.headers!['x-csrf-token'] = 'csrf_invalido_migrate';
  const invalidRes = createMockRes();
  await handleV2Mentorships(invalidReq, invalidRes.res, executor, now);
  assert.equal(invalidRes.state.statusCode, 403);
  assert.equal(invalidRes.state.body.error, 'CSRF_TOKEN_INVALID');
  assert.equal(db.mentorships.has('ment_e4_csrf_invalid'), false);
});

test('E5: Dos solicitudes concurrentes migrate_local con el mismo ID y payload no duplican registros', async () => {
  const { db, executor, sessions, now } = setupFixture();
  const payload = buildLocalMentorshipPayload({
    id: 'ment_e5_concurrent',
  });

  const res1 = createMockRes();
  const res2 = createMockRes();
  await Promise.all([
    handleV2Mentorships(
      createReq({
        method: 'POST',
        url: '/api/v2/mentorships?action=migrate_local',
        query: { action: 'migrate_local' },
        session: sessions.leaderA1,
        body: { mentorship: payload },
      }),
      res1.res,
      executor,
      now
    ),
    handleV2Mentorships(
      createReq({
        method: 'POST',
        url: '/api/v2/mentorships?action=migrate_local',
        query: { action: 'migrate_local' },
        session: sessions.leaderA1,
        body: { mentorship: payload },
      }),
      res2.res,
      executor,
      now
    ),
  ]);

  const statuses = [res1.state.statusCode, res2.state.statusCode].sort();
  assert.deepEqual(statuses, [200, 201]);

  const outcomes = [
    res1.state.body.outcome as string,
    res2.state.body.outcome as string,
  ].sort();
  assert.deepEqual(outcomes, ['already_exists', 'migrated']);

  assert.equal(db.mentorships.size, 1);
  assert.equal(db.messages.size, 3);
  assert.equal(db.stageHistory.size, 3);
  assert.equal(db.skills.size, 1);
});

// ============================================================================
// GRUPO F: BLOQUE 2D — PERSISTENCIA INICIAL DE DATOS DE SESIONES QA EN POST
// ============================================================================

function buildFullQaFixturePayload(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ment_qa_full_initial_2d',
    title: 'Sesión QA Etapa 6 completa',
    initialChallenge: 'Delegar aprobaciones sin frenar al equipo',
    theme: 'Delegación y Autonomía',
    priority: 'media',
    currentStage: 6,
    status: 'in_action',
    isTestSession: true,
    testScenarioLabel: 'Etapa 6 QA (Completa)',
    startedAt: '2026-12-24T10:00:00.000Z',
    lastActiveAt: '2026-12-24T10:30:00.000Z',
    chosenAlternative: 'Acordar criterios explícitos y revisar por hitos semanales',
    identifiedSkills: ['Delegación Efectiva', 'Escucha Activa'],
    skillEntries: [
      {
        skill: 'Delegación Efectiva',
        cluster: 'Gestión de Equipos',
        status: 'vigente',
        initialStage: 2,
        lastUpdatedStage: 4,
        evidenceHistory: [
          { stage: 2, snippet: 'Centralizo decisiones operativas por urgencia.' },
        ],
        reconsiderationHistory: [],
        createdAt: '2026-12-24T10:05:00.000Z',
        updatedAt: '2026-12-24T10:20:00.000Z',
      },
    ],
    actionPlan: {
      what: 'Delegar seguimiento del tablero semanal',
      isCompleted: true,
      completedAt: '2026-12-24T10:25:00.000Z',
    },
    actionPlanCompleted: true,
    actionPlanCompletedAt: '2026-12-24T10:25:00.000Z',
    actionPlanExecutionStatus: 'pending_verification',
    learnings: {
      whatHappened: 'El equipo respondió con iniciativa propia.',
      insights: 'Aclarar criterios antes de delegar reduce retrabajo.',
      sharedReflectionToHR: 'La autonomía crece con expectativas explícitas.',
    },
    stageHistory: [
      {
        stage: 1,
        stageName: 'Explorar',
        enteredAt: '2026-12-24T10:00:00.000Z',
        completedAt: '2026-12-24T10:10:00.000Z',
      },
      {
        stage: 6,
        stageName: 'Ejecución',
        enteredAt: '2026-12-24T10:26:00.000Z',
      },
    ],
    messages: [
      {
        id: 'qa_2d_msg_1',
        sender: 'leader',
        stage: 1,
        text: 'Mensaje inicial QA',
        timestamp: '2026-12-24T10:01:00.000Z',
      },
    ],
    ...overrides,
  };
}

test('F1: POST QA persiste y recupera atómicamente los 7 campos iniciales del fixture sin depender de PATCH', async () => {
  const { db, executor, sessions, now } = setupEmpresa1QaFixture();
  const payload = buildFullQaFixturePayload();

  const createRes = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.adminTania,
      body: payload,
    }),
    createRes.res,
    executor,
    now
  );

  assert.equal(createRes.state.statusCode, 201);
  const created = createRes.state.body.mentorship as {
    id: string;
    leaderId: string;
    companyId: string;
    isTestSession: boolean;
    version: number;
    chosenAlternative: string;
    identifiedSkills: string[];
    skillEntries: Array<{ skill: string; cluster: string }>;
    actionPlan: { what: string; isCompleted: boolean };
    actionPlanCompleted: boolean;
    actionPlanCompletedAt: string;
    actionPlanExecutionStatus: string;
    learnings: { insights: string };
  };
  assert.equal(created.leaderId, 'user_admin_tania_staging');
  assert.equal(created.companyId, 'company_empresa1_qa');
  assert.equal(created.isTestSession, true);
  assert.equal(created.version, 1);
  assert.equal(created.chosenAlternative, payload.chosenAlternative);
  assert.deepEqual(created.identifiedSkills, ['Delegación Efectiva', 'Escucha Activa']);
  assert.equal(created.skillEntries.length, 1);
  assert.equal(created.skillEntries[0].skill, 'Delegación Efectiva');
  assert.equal(created.actionPlan.what, 'Delegar seguimiento del tablero semanal');
  assert.equal(created.actionPlanCompleted, true);
  assert.equal(created.actionPlanCompletedAt, '2026-12-24T10:25:00.000Z');
  assert.equal(created.actionPlanExecutionStatus, 'pending_verification');
  assert.equal(
    created.learnings.insights,
    'Aclarar criterios antes de delegar reduce retrabajo.'
  );

  // Recuperación por GET detalle y listado tras recarga (sin PATCH intermedio)
  const getRes = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships?id=ment_qa_full_initial_2d&companyId=company_empresa1_qa&includeMessages=true',
      query: {
        id: 'ment_qa_full_initial_2d',
        companyId: 'company_empresa1_qa',
        includeMessages: 'true',
      },
      session: sessions.adminTania,
    }),
    getRes.res,
    executor,
    now
  );
  assert.equal(getRes.state.statusCode, 200);
  const fetched = getRes.state.body.mentorship as typeof created;
  assert.equal(fetched.chosenAlternative, payload.chosenAlternative);
  assert.deepEqual(fetched.identifiedSkills, ['Delegación Efectiva', 'Escucha Activa']);
  assert.equal(fetched.skillEntries.length, 1);
  assert.equal(fetched.actionPlan.what, 'Delegar seguimiento del tablero semanal');
  assert.equal(fetched.actionPlanCompleted, true);
  assert.equal(fetched.actionPlanExecutionStatus, 'pending_verification');
  assert.equal(
    fetched.learnings.insights,
    'Aclarar criterios antes de delegar reduce retrabajo.'
  );

  // Sin tracker de Etapa 5 ni correos en sesión QA
  assert.equal(db.stage5Trackers.size, 0);
  assert.equal(db.stage5EmailEvents.length, 0);
});

test('F2: POST QA rechaza estructuras inválidas y revierte completamente ante fallo en mensajes', async () => {
  const { db, executor, sessions, now } = setupEmpresa1QaFixture();

  const invalidCases: Array<{ name: string; overrides: Record<string, unknown>; expectedError: string }> = [
    {
      name: 'actionPlan no objeto',
      overrides: { id: 'ment_qa_inv_1', actionPlan: ['no_objeto'] },
      expectedError: 'INVALID_OBJECT_FIELD',
    },
    {
      name: 'actionPlanCompleted no booleano',
      overrides: { id: 'ment_qa_inv_2', actionPlanCompleted: 'true' },
      expectedError: 'INVALID_ACTION_PLAN_COMPLETED',
    },
    {
      name: 'actionPlanCompleted contradictorio',
      overrides: {
        id: 'ment_qa_inv_3',
        actionPlanCompleted: false,
        actionPlan: { what: 'X', isCompleted: true },
      },
      expectedError: 'INCONSISTENT_ACTION_PLAN_COMPLETED',
    },
    {
      name: 'actionPlanExecutionStatus inválido',
      overrides: { id: 'ment_qa_inv_4', actionPlanExecutionStatus: 'unknown' },
      expectedError: 'INVALID_EXECUTION_STATUS',
    },
    {
      name: 'learnings no objeto',
      overrides: { id: 'ment_qa_inv_5', learnings: 'texto_invalido' },
      expectedError: 'INVALID_OBJECT_FIELD',
    },
    {
      name: 'identifiedSkills no arreglo',
      overrides: { id: 'ment_qa_inv_6', identifiedSkills: 'Escucha Activa' },
      expectedError: 'INVALID_ARRAY_FIELD',
    },
    {
      name: 'identifiedSkills exceso de elementos',
      overrides: {
        id: 'ment_qa_inv_7',
        identifiedSkills: Array.from({ length: 51 }, (_, i) => `Skill ${i}`),
      },
      expectedError: 'INVALID_IDENTIFIED_SKILLS',
    },
    {
      name: 'skillEntries malformado',
      overrides: { id: 'ment_qa_inv_8', skillEntries: [{ bad: true }] },
      expectedError: 'SKILL_NAME_REQUIRED',
    },
    {
      name: 'chosenAlternative no texto',
      overrides: { id: 'ment_qa_inv_9', chosenAlternative: 12345 },
      expectedError: 'INVALID_CHOSEN_ALTERNATIVE',
    },
    {
      name: 'chosenAlternative excede límite',
      overrides: { id: 'ment_qa_inv_10', chosenAlternative: 'a'.repeat(2001) },
      expectedError: 'INVALID_CHOSEN_ALTERNATIVE',
    },
    {
      name: 'actionPlan excede 64KB',
      overrides: {
        id: 'ment_qa_inv_11',
        actionPlan: { what: 'x'.repeat(66000) },
      },
      expectedError: 'PAYLOAD_TOO_LARGE',
    },
    {
      name: 'learnings excede 64KB',
      overrides: {
        id: 'ment_qa_inv_12',
        learnings: { insights: 'x'.repeat(66000) },
      },
      expectedError: 'PAYLOAD_TOO_LARGE',
    },
  ];

  for (const tc of invalidCases) {
    const res = createMockRes();
    await handleV2Mentorships(
      createReq({
        method: 'POST',
        url: '/api/v2/mentorships',
        session: sessions.adminTania,
        body: buildFullQaFixturePayload(tc.overrides),
      }),
      res.res,
      executor,
      now
    );
    assert.equal(res.state.statusCode, 400, `Caso ${tc.name} debe responder 400`);
    assert.equal(
      res.state.body.error,
      tc.expectedError,
      `Caso ${tc.name} debe devolver ${tc.expectedError}`
    );
  }
  assert.equal(db.mentorships.size, 0);
  assert.equal(db.skills.size, 0);

  // Atomicidad: crear una primera sesión QA con mensaje "qa_2d_conflict_msg"
  const seed = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.adminTania,
      body: buildFullQaFixturePayload({
        id: 'ment_qa_seed_atomic',
        messages: [
          {
            id: 'qa_2d_conflict_msg',
            sender: 'leader',
            stage: 1,
            text: 'Mensaje existente',
            timestamp: '2026-12-24T10:01:00.000Z',
          },
        ],
      }),
    }),
    seed.res,
    executor,
    now
  );
  assert.equal(seed.state.statusCode, 201);

  // Segunda creación QA reutilizando ID de mensaje -> 409 y rollback completo (sin fila padre ni skills huérfanas)
  const failRes = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.adminTania,
      body: buildFullQaFixturePayload({
        id: 'ment_qa_atomic_rollback',
        messages: [
          {
            id: 'qa_2d_conflict_msg',
            sender: 'leader',
            stage: 1,
            text: 'Conflicto de ID',
            timestamp: '2026-12-24T10:02:00.000Z',
          },
        ],
      }),
    }),
    failRes.res,
    executor,
    now
  );
  assert.equal(failRes.state.statusCode, 409);
  assert.equal(failRes.state.body.error, 'MESSAGE_ID_CONFLICT');
  assert.equal(db.mentorships.has('ment_qa_atomic_rollback'), false);
  assert.equal(db.mentorships.size, 1);
  assert.equal(db.skills.size, 1);
  assert.equal(db.messages.size, 1);
});

test('F3 & F4: Rechaza spoofing de propietario/empresa, mantiene aislamiento QA y no cambia el flujo de mentorías reales', async () => {
  const { db, executor, sessions, now } = setupEmpresa1QaFixture();
  const rodrigoId = 'user_d058a0af-d086-47e7-a142-94075691d165';

  // F3: Intentar asignar leaderId de Rodrigo u otra empresa al crear QA con los 7 campos -> 403
  const spoofLeader = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.adminTania,
      body: buildFullQaFixturePayload({
        id: 'ment_qa_spoof_leader',
        leaderId: rodrigoId,
      }),
    }),
    spoofLeader.res,
    executor,
    now
  );
  assert.equal(spoofLeader.state.statusCode, 403);
  assert.equal(spoofLeader.state.body.error, 'FORBIDDEN_IDENTITY_MISMATCH');

  const spoofCompany = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.adminTania,
      body: buildFullQaFixturePayload({
        id: 'ment_qa_spoof_company',
        companyId: 'comp_prod_a',
      }),
    }),
    spoofCompany.res,
    executor,
    now
  );
  assert.equal(spoofCompany.state.statusCode, 403);
  assert.equal(spoofCompany.state.body.error, 'FORBIDDEN_CROSS_COMPANY');

  // Crear sesión QA válida y verificar aislamiento frente a Rodrigo y Fernanda (RH)
  const validQa = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.adminTania,
      body: buildFullQaFixturePayload({ id: 'ment_qa_isolated_2d' }),
    }),
    validQa.res,
    executor,
    now
  );
  assert.equal(validQa.state.statusCode, 201);

  const rodrigoList = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships?includeMessages=true',
      query: { includeMessages: 'true' },
      session: sessions.rodrigoLeader,
    }),
    rodrigoList.res,
    executor,
    now
  );
  assert.equal(rodrigoList.state.statusCode, 200);
  assert.deepEqual(rodrigoList.state.body.mentorships, []);

  const hrList = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'GET',
      url: '/api/v2/mentorships?companyId=company_empresa1_qa',
      query: { companyId: 'company_empresa1_qa' },
      session: sessions.fernandaHr,
    }),
    hrList.res,
    executor,
    now
  );
  assert.equal(hrList.state.statusCode, 403);

  // F4: Flujo real (leader, isTestSession=false) NO persiste los 7 campos QA en POST inicial
  const realCreate = createMockRes();
  await handleV2Mentorships(
    createReq({
      method: 'POST',
      url: '/api/v2/mentorships',
      session: sessions.leaderA1,
      body: buildFullQaFixturePayload({
        id: 'ment_real_unchanged_2d',
        isTestSession: false,
        testScenarioLabel: undefined,
        messages: [
          {
            id: 'real_2d_msg_1',
            sender: 'leader',
            stage: 1,
            text: 'Mensaje real',
            timestamp: '2026-12-24T10:01:00.000Z',
          },
        ],
      }),
    }),
    realCreate.res,
    executor,
    now
  );
  assert.equal(realCreate.state.statusCode, 201);
  const realDto = realCreate.state.body.mentorship as {
    isTestSession: boolean;
    chosenAlternative: string | null;
    identifiedSkills: string[];
    skillEntries: unknown[];
    actionPlan: unknown;
    actionPlanCompleted: boolean;
    actionPlanExecutionStatus: string | null;
    learnings: unknown;
  };
  assert.equal(realDto.isTestSession, false);
  assert.equal(realDto.chosenAlternative ?? null, null);
  assert.deepEqual(realDto.identifiedSkills, []);
  assert.deepEqual(realDto.skillEntries, []);
  assert.equal(realDto.actionPlan ?? null, null);
  assert.equal(realDto.actionPlanCompleted, false);
  assert.equal(realDto.actionPlanExecutionStatus ?? null, null);
  assert.equal(realDto.learnings ?? null, null);
  assert.equal(
    Array.from(db.skills.values()).filter((s) => s.mentorship_id === 'ment_real_unchanged_2d')
      .length,
    0
  );
});


