import crypto from 'node:crypto';
import { Resend } from 'resend';
import { getHeaderValue, normalizeEmail } from './auth.js';
import { RbacPolicyError } from './rbac.js';
import {
  buildStage5EmailContent,
  formatStage5LastActiveMx,
  sanitizeEmailTextField,
  STAGE5_ADMIN_OFFICIAL_EMAIL as ADMIN_OFFICIAL_EMAIL,
  type Stage5EmailEventType,
  type Stage5TemplateActionPlan,
} from './stage5EmailTemplates.js';
import { withSupabaseTransaction } from './supabaseClient.js';
import type {
  AccountClassification,
  DbActorContext,
  DbQueryExecutor,
  EntityStatus,
  UserRole,
} from './types.js';

export const STAGE5_MAX_ATTEMPTS = 5;
export const STAGE5_SENDING_LEASE_MS = 5 * 60 * 1000;
export const STAGE5_48H_MS = 48 * 60 * 60 * 1000;
export const STAGE5_5D_MS = 120 * 60 * 60 * 1000;
export const STAGE5_DAY8_MS = 8 * 24 * 60 * 60 * 1000;

const QA_LEADER_ID = 'user_qa_leader';
const QA_LEADER_EMAIL = 'laura.qa@prueba-lidacta.local';
const QA_EMAIL_DOMAIN = '@prueba-lidacta.local';
const QA_SESSION_ID_PREFIX = 'ment_qa_';
const QA_LEADER_NAME = 'Laura Méndez (Líder QA)';

export type Stage5EventStatus = 'pending' | 'sending' | 'sent' | 'failed';

export interface Stage5EmailSenderClient {
  emails: {
    send: (
      payload: {
        from: string;
        to: string[];
        replyTo?: string;
        subject: string;
        html: string;
        text: string;
      },
      options?: {
        idempotencyKey?: string;
      }
    ) => Promise<{
      data?: { id?: string } | null;
      error?: { name?: string; message?: string; statusCode?: number | null } | null;
    }>;
  };
}

export interface Stage5TrackerRecord {
  mentorshipId: string;
  leaderId: string;
  companyId: string;
  currentStage: number;
  challengeTitle: string;
  actionPlan: Stage5TemplateActionPlan;
  stage5EnteredAt: string;
  lastActiveAt: string;
  actionPlanCompleted: boolean;
  actionPlanCompletedAt: string | null;
  completedStage5At: string | null;
  isTestSession: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Stage5PayloadSnapshot {
  mentorshipId: string;
  leaderId: string;
  leaderName: string;
  leaderEmail: string;
  leaderPosition: string;
  leaderArea: string;
  leaderWhatsapp: string;
  companyId: string;
  companyName: string;
  challengeTitle: string;
  actionPlan: Stage5TemplateActionPlan;
  stage5EnteredAt: string;
  lastActiveAt: string;
  lastActiveFormatted: string;
  recipientEmail: string;
}

export interface Stage5EventRecord {
  id: string;
  mentorshipId: string;
  leaderId: string;
  companyId: string;
  eventType: Stage5EmailEventType;
  status: Stage5EventStatus;
  attempts: number;
  claimToken: string | null;
  leaseExpiresAt: string | null;
  payloadSnapshot: Stage5PayloadSnapshot;
  providerEmailId: string | null;
  sentAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Stage5CronProcessSummary {
  processedTrackers: number;
  eligibleEvents: number;
  sent48h: number;
  sent5d: number;
  sentAdminAlert: number;
  skippedAlreadyClaimedOrSent: number;
  failed: number;
  exhaustedFailed: number;
}

export class Stage5CronAuthError extends Error {
  public readonly statusCode: 401 | 500;
  public readonly code: string;

  constructor(statusCode: 401 | 500, code: string, message: string) {
    super(message);
    this.name = 'Stage5CronAuthError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class Stage5ValidationError extends Error {
  public readonly statusCode: 400 | 403 | 404;
  public readonly code: string;

  constructor(statusCode: 400 | 403 | 404, code: string, message: string) {
    super(message);
    this.name = 'Stage5ValidationError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function toIso(value: string | Date | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function safeJsonObject(value: unknown): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function sanitizeActionPlan(raw: unknown): Stage5TemplateActionPlan {
  const obj = safeJsonObject(raw);
  const what = sanitizeEmailTextField(obj.what, 500);
  const when = sanitizeEmailTextField(obj.when, 250);
  const withWhom = sanitizeEmailTextField(obj.withWhom, 250);
  const how = sanitizeEmailTextField(obj.how, 500);
  const careReminders = sanitizeEmailTextField(obj.careReminders, 500);
  const result: Stage5TemplateActionPlan = {};
  if (what) result.what = what;
  if (when) result.when = when;
  if (withWhom) result.withWhom = withWhom;
  if (how) result.how = how;
  if (careReminders) result.careReminders = careReminders;
  return result;
}

function sanitizeErrorCode(code: unknown, fallback: string): string {
  if (typeof code !== 'string') return fallback;
  const cleaned = code.trim().replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64);
  return cleaned || fallback;
}

function sanitizeErrorMessage(message: unknown, fallback: string): string {
  if (typeof message !== 'string') return fallback;
  const cleaned = message.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 300);
  return cleaned || fallback;
}

function constantTimeTokenMatch(provided: string, expected: string): boolean {
  const aHash = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const bHash = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(aHash, bHash) && provided.length === expected.length;
}

export function verifyCronSecretAuthorization(
  headers: Record<string, string | string[] | undefined> | undefined,
  env: NodeJS.ProcessEnv = process.env
): void {
  const expectedSecret = env.CRON_SECRET?.trim() || '';
  if (!expectedSecret) {
    throw new Stage5CronAuthError(
      500,
      'CRON_SECRET_NOT_CONFIGURED',
      'El secreto CRON_SECRET no está configurado en el servidor.'
    );
  }

  const authHeader = getHeaderValue(headers, 'authorization')?.trim() || '';
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    throw new Stage5CronAuthError(
      401,
      'UNAUTHORIZED_CRON',
      'Autorización CRON inválida o ausente.'
    );
  }

  const providedToken = authHeader.slice(7).trim();
  if (!providedToken || !constantTimeTokenMatch(providedToken, expectedSecret)) {
    throw new Stage5CronAuthError(
      401,
      'UNAUTHORIZED_CRON',
      'Credencial CRON inválida.'
    );
  }
}

export function getAllowedStage5TestCompanyIds(
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const raw = env?.STAGE5_ALLOWED_TEST_COMPANY_IDS;
  if (typeof raw !== 'string' || !raw.trim()) {
    return [];
  }
  const uniqueIds = new Set<string>();
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed) {
      uniqueIds.add(trimmed);
    }
  }
  return Array.from(uniqueIds);
}

export function isQaStage5Payload(payload: Record<string, unknown>): boolean {
  if (payload.isTestSession === true || payload.isTestSession === 'true') {
    return true;
  }

  const mentorshipId =
    typeof payload.mentorshipId === 'string'
      ? payload.mentorshipId.trim()
      : typeof payload.caseId === 'string'
      ? payload.caseId.trim()
      : '';
  if (mentorshipId.startsWith(QA_SESSION_ID_PREFIX)) {
    return true;
  }

  const leaderId =
    typeof payload.leaderId === 'string' ? payload.leaderId.trim() : '';
  if (leaderId === QA_LEADER_ID) {
    return true;
  }

  const leaderEmail = normalizeEmail(
    typeof payload.leaderEmail === 'string' ? payload.leaderEmail : ''
  );
  if (
    leaderEmail &&
    (leaderEmail === QA_LEADER_EMAIL || leaderEmail.endsWith(QA_EMAIL_DOMAIN))
  ) {
    return true;
  }

  const leaderName =
    typeof payload.leaderName === 'string' ? payload.leaderName.trim() : '';
  if (leaderName === QA_LEADER_NAME) {
    return true;
  }

  return false;
}

function parseTimestampClamped(
  raw: unknown,
  fallbackNow: Date,
  fieldCode: string
): Date {
  if (raw === undefined || raw === null || raw === '') {
    return fallbackNow;
  }
  const parsed = new Date(String(raw));
  if (!Number.isFinite(parsed.getTime())) {
    throw new Stage5ValidationError(
      400,
      fieldCode,
      `La fecha proporcionada (${fieldCode}) no es válida.`
    );
  }
  return parsed.getTime() > fallbackNow.getTime() ? fallbackNow : parsed;
}

interface TrackerDbRow {
  mentorship_id: string;
  leader_id: string;
  company_id: string;
  current_stage: number;
  challenge_title: string;
  action_plan: unknown;
  stage5_entered_at: string | Date;
  last_active_at: string | Date;
  action_plan_completed: boolean;
  action_plan_completed_at: string | Date | null;
  completed_stage5_at: string | Date | null;
  is_test_session: boolean;
  created_at: string | Date;
  updated_at: string | Date;
}

interface CandidateJoinDbRow extends TrackerDbRow {
  leader_email: string;
  leader_name: string;
  leader_role: UserRole;
  leader_status: EntityStatus;
  leader_classification: AccountClassification;
  leader_position: string | null;
  leader_area: string | null;
  leader_whatsapp: string | null;
  company_name: string;
  company_status: EntityStatus;
  company_is_test: boolean;
}

interface EventDbRow {
  id: string;
  mentorship_id: string;
  leader_id: string;
  company_id: string;
  event_type: Stage5EmailEventType;
  status: Stage5EventStatus;
  attempts: number;
  claim_token: string | null;
  lease_expires_at: string | Date | null;
  payload_snapshot: unknown;
  provider_email_id: string | null;
  sent_at: string | Date | null;
  last_error_code: string | null;
  last_error_message: string | null;
  created_at: string | Date;
  updated_at: string | Date;
}

function mapTrackerRow(row: TrackerDbRow): Stage5TrackerRecord {
  return {
    mentorshipId: row.mentorship_id,
    leaderId: row.leader_id,
    companyId: row.company_id,
    currentStage: Number(row.current_stage),
    challengeTitle: row.challenge_title,
    actionPlan: sanitizeActionPlan(row.action_plan),
    stage5EnteredAt: toIso(row.stage5_entered_at)!,
    lastActiveAt: toIso(row.last_active_at)!,
    actionPlanCompleted: Boolean(row.action_plan_completed),
    actionPlanCompletedAt: toIso(row.action_plan_completed_at),
    completedStage5At: toIso(row.completed_stage5_at),
    isTestSession: Boolean(row.is_test_session),
    createdAt: toIso(row.created_at)!,
    updatedAt: toIso(row.updated_at)!,
  };
}

function mapEventRow(row: EventDbRow): Stage5EventRecord {
  const rawSnap = safeJsonObject(row.payload_snapshot);
  return {
    id: row.id,
    mentorshipId: row.mentorship_id,
    leaderId: row.leader_id,
    companyId: row.company_id,
    eventType: row.event_type,
    status: row.status,
    attempts: Number(row.attempts ?? 0),
    claimToken: row.claim_token ?? null,
    leaseExpiresAt: toIso(row.lease_expires_at),
    payloadSnapshot: {
      mentorshipId: String(rawSnap.mentorshipId || row.mentorship_id),
      leaderId: String(rawSnap.leaderId || row.leader_id),
      leaderName: String(rawSnap.leaderName || 'Líder'),
      leaderEmail: String(rawSnap.leaderEmail || ''),
      leaderPosition: String(rawSnap.leaderPosition || 'Líder Operativo'),
      leaderArea: String(rawSnap.leaderArea || 'Operaciones'),
      leaderWhatsapp: String(rawSnap.leaderWhatsapp || 'No registrado'),
      companyId: String(rawSnap.companyId || row.company_id),
      companyName: String(rawSnap.companyName || 'Empresa'),
      challengeTitle: String(rawSnap.challengeTitle || 'Desafío de Liderazgo'),
      actionPlan: sanitizeActionPlan(rawSnap.actionPlan),
      stage5EnteredAt: String(rawSnap.stage5EnteredAt || ''),
      lastActiveAt: String(rawSnap.lastActiveAt || ''),
      lastActiveFormatted: String(rawSnap.lastActiveFormatted || ''),
      recipientEmail: String(rawSnap.recipientEmail || ''),
    },
    providerEmailId: row.provider_email_id ?? null,
    sentAt: toIso(row.sent_at),
    lastErrorCode: row.last_error_code ?? null,
    lastErrorMessage: row.last_error_message ?? null,
    createdAt: toIso(row.created_at)!,
    updatedAt: toIso(row.updated_at)!,
  };
}

export async function syncStage5MentorshipTrackerTx(
  tx: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    rawBody: Record<string, unknown>;
    env?: NodeJS.ProcessEnv;
    now?: Date;
  }
): Promise<{ synced: boolean; skippedQa?: boolean; tracker?: Stage5TrackerRecord }> {
  const { actor, rawBody } = params;
  const now = params.now ?? new Date();
  const allowedTestCompanyIds = new Set(
    getAllowedStage5TestCompanyIds(params.env)
  );

  if (actor.role === 'hr') {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_ROLE',
      'Recursos Humanos no está autorizado para sincronizar seguimientos privados de Etapa 5.'
    );
  }

  if (isQaStage5Payload(rawBody)) {
    return { synced: false, skippedQa: true };
  }

  const mentorshipId = sanitizeEmailTextField(
    rawBody.mentorshipId ?? rawBody.caseId,
    120
  );
  if (!mentorshipId) {
    throw new Stage5ValidationError(
      400,
      'MENTORSHIP_ID_REQUIRED',
      'El identificador mentorshipId es obligatorio.'
    );
  }

  const requestedLeaderId = sanitizeEmailTextField(rawBody.leaderId, 120);
  const requestedCompanyId = sanitizeEmailTextField(rawBody.companyId, 120);

  if (actor.role === 'leader') {
    if (requestedLeaderId && requestedLeaderId !== actor.userId) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_IDENTITY_MISMATCH',
        'Un líder solo puede sincronizar sus propias mentorías.'
      );
    }
    if (requestedCompanyId && requestedCompanyId !== actor.companyId) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_CROSS_COMPANY',
        'No está permitido sincronizar mentorías de otra empresa.'
      );
    }
  }

  const targetLeaderId =
    actor.role === 'admin' && requestedLeaderId
      ? requestedLeaderId
      : actor.userId;

  const userRes = await tx.query<{
    id: string;
    company_id: string;
    role: UserRole;
    email: string;
    status: EntityStatus;
    account_classification: AccountClassification;
    is_test_company: boolean;
    company_status: EntityStatus;
  }>(
    `SELECT u.id, u.company_id, u.role, u.email, u.status,
            u.account_classification, c.is_test_company, c.status AS company_status
     FROM users u
     JOIN companies c ON c.id = u.company_id
     WHERE u.id = $1`,
    [targetLeaderId]
  );

  const userRow = userRes.rows[0];
  if (!userRow) {
    throw new Stage5ValidationError(
      404,
      'LEADER_NOT_FOUND',
      'El líder de la mentoría no existe en la base central.'
    );
  }

  if (
    actor.role === 'admin' &&
    requestedCompanyId &&
    requestedCompanyId !== userRow.company_id
  ) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_CROSS_COMPANY',
      'La empresa indicada no coincide con la del líder.'
    );
  }

  if (
    userRow.role !== 'leader' ||
    userRow.status !== 'active' ||
    userRow.company_status !== 'active' ||
    userRow.account_classification !== 'production' ||
    (userRow.is_test_company && !allowedTestCompanyIds.has(userRow.company_id)) ||
    normalizeEmail(userRow.email).endsWith(QA_EMAIL_DOMAIN)
  ) {
    return { synced: false, skippedQa: true };
  }

  const existingTrackerRes = await tx.query<{
    mentorship_id: string;
    leader_id: string;
    company_id: string;
  }>(
    `SELECT mentorship_id, leader_id, company_id
     FROM stage5_mentorship_trackers
     WHERE mentorship_id = $1
     FOR UPDATE`,
    [mentorshipId]
  );

  const existingTracker = existingTrackerRes.rows[0];
  if (existingTracker) {
    if (actor.role === 'leader') {
      if (
        existingTracker.leader_id !== actor.userId ||
        existingTracker.company_id !== actor.companyId
      ) {
        throw new RbacPolicyError(
          403,
          'FORBIDDEN_IDENTITY_MISMATCH',
          'No está permitido consultar ni modificar una mentoría perteneciente a otro líder o empresa.'
        );
      }
    } else if (actor.role === 'admin') {
      if (
        existingTracker.leader_id !== userRow.id ||
        existingTracker.company_id !== userRow.company_id ||
        (requestedLeaderId && existingTracker.leader_id !== requestedLeaderId) ||
        (requestedCompanyId && existingTracker.company_id !== requestedCompanyId)
      ) {
        throw new RbacPolicyError(
          403,
          'FORBIDDEN_IDENTITY_MISMATCH',
          'Los identificadores de líder o empresa no coinciden con la mentoría registrada.'
        );
      }
    }
  }

  const rawStage = Number(rawBody.currentStage);
  if (!Number.isInteger(rawStage) || rawStage < 1 || rawStage > 7) {
    throw new Stage5ValidationError(
      400,
      'INVALID_STAGE',
      'La etapa currentStage debe ser un entero entre 1 y 7.'
    );
  }

  const sanitizedChallengeTitle = sanitizeEmailTextField(
    rawBody.challengeTitle,
    300
  );
  const challengeTitle =
    sanitizedChallengeTitle || 'Desafío de Liderazgo en Acción';
  const actionPlan = sanitizeActionPlan(rawBody.actionPlan);
  const stage5EnteredAt = parseTimestampClamped(
    rawBody.stage5EnteredAt,
    now,
    'INVALID_STAGE5_ENTERED_AT'
  );
  const lastActiveAt = parseTimestampClamped(
    rawBody.lastActiveAt,
    now,
    'INVALID_LAST_ACTIVE_AT'
  );

  const actionPlanCompleted =
    rawBody.actionPlanCompleted === true ||
    rawBody.isCompleted === true ||
    (safeJsonObject(rawBody.actionPlan).isCompleted === true);
  const actionPlanCompletedAt = actionPlanCompleted
    ? parseTimestampClamped(
        rawBody.actionPlanCompletedAt ??
          safeJsonObject(rawBody.actionPlan).completedAt,
        now,
        'INVALID_ACTION_PLAN_COMPLETED_AT'
      )
    : null;

  const hasExitedStage5 = rawStage > 5;
  const completedStage5At = hasExitedStage5
    ? parseTimestampClamped(
        rawBody.completedStage5At,
        now,
        'INVALID_COMPLETED_STAGE5_AT'
      )
    : null;

  const upsertRes = await tx.query<TrackerDbRow>(
    `INSERT INTO stage5_mentorship_trackers (
       mentorship_id,
       leader_id,
       company_id,
       current_stage,
       challenge_title,
       action_plan,
       stage5_entered_at,
       last_active_at,
       action_plan_completed,
       action_plan_completed_at,
       completed_stage5_at,
       is_test_session,
       created_at,
       updated_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, FALSE, $12, $12
     )
     ON CONFLICT (mentorship_id) DO UPDATE SET
       current_stage = GREATEST(stage5_mentorship_trackers.current_stage, EXCLUDED.current_stage),
       challenge_title = CASE
         WHEN char_length(trim(EXCLUDED.challenge_title)) > 0
           AND EXCLUDED.last_active_at >= stage5_mentorship_trackers.last_active_at
         THEN EXCLUDED.challenge_title
         ELSE stage5_mentorship_trackers.challenge_title
       END,
       action_plan = CASE
         WHEN EXCLUDED.action_plan <> '{}'::jsonb
           AND EXCLUDED.last_active_at >= stage5_mentorship_trackers.last_active_at
         THEN stage5_mentorship_trackers.action_plan || EXCLUDED.action_plan
         ELSE stage5_mentorship_trackers.action_plan
       END,
       stage5_entered_at = LEAST(stage5_mentorship_trackers.stage5_entered_at, EXCLUDED.stage5_entered_at),
       last_active_at = GREATEST(stage5_mentorship_trackers.last_active_at, EXCLUDED.last_active_at),
       action_plan_completed = stage5_mentorship_trackers.action_plan_completed OR EXCLUDED.action_plan_completed,
       action_plan_completed_at = COALESCE(
         stage5_mentorship_trackers.action_plan_completed_at,
         EXCLUDED.action_plan_completed_at
       ),
       completed_stage5_at = COALESCE(
         stage5_mentorship_trackers.completed_stage5_at,
         EXCLUDED.completed_stage5_at
       ),
       updated_at = $12
     RETURNING *`,
    [
      mentorshipId,
      userRow.id,
      userRow.company_id,
      rawStage,
      challengeTitle,
      JSON.stringify(actionPlan),
      stage5EnteredAt.toISOString(),
      lastActiveAt.toISOString(),
      actionPlanCompleted,
      actionPlanCompletedAt ? actionPlanCompletedAt.toISOString() : null,
      completedStage5At ? completedStage5At.toISOString() : null,
      now.toISOString(),
    ]
  );

  return {
    synced: true,
    tracker: mapTrackerRow(upsertRes.rows[0]),
  };
}

export function evaluateStage5DueEventTypes(
  tracker: Pick<
    Stage5TrackerRecord,
    | 'currentStage'
    | 'stage5EnteredAt'
    | 'lastActiveAt'
    | 'actionPlanCompleted'
    | 'completedStage5At'
    | 'isTestSession'
  >,
  now: Date
): Stage5EmailEventType[] {
  if (tracker.isTestSession) return [];
  if (tracker.currentStage !== 5 || tracker.completedStage5At !== null) {
    return [];
  }

  const enteredMs = new Date(tracker.stage5EnteredAt).getTime();
  const lastActiveMs = new Date(tracker.lastActiveAt).getTime();
  if (!Number.isFinite(enteredMs) || !Number.isFinite(lastActiveMs)) {
    return [];
  }

  const due: Stage5EmailEventType[] = [];
  if (now.getTime() - enteredMs >= STAGE5_48H_MS) {
    due.push('stage5_48h');
  }
  if (now.getTime() - enteredMs >= STAGE5_5D_MS) {
    due.push('stage5_5d');
  }

  // Regla estricta del Dia 8:
  // 1) Continua en Etapa 5, 2) no finalizo Etapa 5,
  // 3) no reporto conclusion del plan, 4) >= 8 dias desde ultima actividad real.
  if (
    !tracker.actionPlanCompleted &&
    now.getTime() - lastActiveMs >= STAGE5_DAY8_MS
  ) {
    due.push('stage5_inactivity_admin');
  }

  return due;
}

function buildPayloadSnapshot(
  row: CandidateJoinDbRow,
  eventType: Stage5EmailEventType,
  now: Date
): Stage5PayloadSnapshot {
  const leaderEmail = normalizeEmail(row.leader_email);
  const lastActiveIso = toIso(row.last_active_at) || now.toISOString();
  return {
    mentorshipId: row.mentorship_id,
    leaderId: row.leader_id,
    leaderName: row.leader_name,
    leaderEmail,
    leaderPosition: row.leader_position || 'Líder Operativo',
    leaderArea: row.leader_area || 'Operaciones',
    leaderWhatsapp: row.leader_whatsapp || 'No registrado',
    companyId: row.company_id,
    companyName: row.company_name,
    challengeTitle: row.challenge_title,
    actionPlan: sanitizeActionPlan(row.action_plan),
    stage5EnteredAt: toIso(row.stage5_entered_at) || now.toISOString(),
    lastActiveAt: lastActiveIso,
    lastActiveFormatted: formatStage5LastActiveMx(lastActiveIso, now),
    recipientEmail:
      eventType === 'stage5_inactivity_admin'
        ? ADMIN_OFFICIAL_EMAIL
        : leaderEmail,
  };
}

async function claimStage5FollowupEventTx(
  tx: DbQueryExecutor,
  params: {
    row: CandidateJoinDbRow;
    eventType: Stage5EmailEventType;
    now: Date;
  }
): Promise<{ claimed: Stage5EventRecord | null }> {
  const { row, eventType, now } = params;
  const snapshot = buildPayloadSnapshot(row, eventType, now);
  const nowIso = now.toISOString();
  const leaseExpiresIso = new Date(
    now.getTime() + STAGE5_SENDING_LEASE_MS
  ).toISOString();
  const claimToken = crypto.randomUUID();

  await tx.query(
    `INSERT INTO stage5_followup_email_events (
       mentorship_id,
       leader_id,
       company_id,
       event_type,
       status,
       attempts,
       payload_snapshot,
       created_at,
       updated_at
     ) VALUES ($1, $2, $3, $4, 'pending', 0, $5::jsonb, $6, $6)
     ON CONFLICT (mentorship_id, event_type) DO NOTHING`,
    [
      row.mentorship_id,
      row.leader_id,
      row.company_id,
      eventType,
      JSON.stringify(snapshot),
      nowIso,
    ]
  );

  const claimRes = await tx.query<EventDbRow>(
    `UPDATE stage5_followup_email_events
     SET status = 'sending',
         attempts = attempts + 1,
         claim_token = $3,
         lease_expires_at = $4,
         updated_at = $5
     WHERE mentorship_id = $1
       AND event_type = $2
       AND attempts < $6
       AND (
         status IN ('pending', 'failed')
         OR (
           status = 'sending'
           AND (lease_expires_at IS NULL OR lease_expires_at <= $5)
         )
       )
     RETURNING *`,
    [
      row.mentorship_id,
      eventType,
      claimToken,
      leaseExpiresIso,
      nowIso,
      STAGE5_MAX_ATTEMPTS,
    ]
  );

  const claimedRow = claimRes.rows[0];
  return { claimed: claimedRow ? mapEventRow(claimedRow) : null };
}

async function markStage5EventSentTx(
  tx: DbQueryExecutor,
  params: {
    eventId: string;
    claimToken: string;
    providerEmailId: string;
    now: Date;
  }
): Promise<boolean> {
  const nowIso = params.now.toISOString();
  const res = await tx.query<EventDbRow>(
    `UPDATE stage5_followup_email_events
     SET status = 'sent',
         provider_email_id = $3,
         sent_at = $4,
         claim_token = NULL,
         lease_expires_at = NULL,
         last_error_code = NULL,
         last_error_message = NULL,
         updated_at = $4
     WHERE id = $1
       AND claim_token = $2
       AND status = 'sending'
     RETURNING *`,
    [params.eventId, params.claimToken, params.providerEmailId, nowIso]
  );
  return res.rows.length > 0;
}

async function markStage5EventFailedTx(
  tx: DbQueryExecutor,
  params: {
    eventId: string;
    claimToken: string;
    errorCode: string;
    errorMessage: string;
    now: Date;
  }
): Promise<boolean> {
  const nowIso = params.now.toISOString();
  const safeErrorCode = sanitizeErrorCode(params.errorCode, 'SEND_FAILED');
  const safeErrorMessage = sanitizeErrorMessage(
    params.errorMessage,
    'Error al enviar seguimiento Etapa 5.'
  );
  const res = await tx.query<EventDbRow>(
    `UPDATE stage5_followup_email_events
     SET status = 'failed',
         claim_token = NULL,
         lease_expires_at = NULL,
         last_error_code = $3,
         last_error_message = $4,
         updated_at = $5
     WHERE id = $1
       AND claim_token = $2
       AND status = 'sending'
     RETURNING *`,
    [
      params.eventId,
      params.claimToken,
      safeErrorCode,
      safeErrorMessage,
      nowIso,
    ]
  );

  const updatedRow = res.rows[0];
  if (updatedRow) {
    const attempts = Number(updatedRow.attempts ?? 0);
    const exhausted = attempts >= STAGE5_MAX_ATTEMPTS;
    console.error('[Stage5Outbox] Event delivery failed', {
      eventId: updatedRow.id,
      mentorshipId: updatedRow.mentorship_id,
      eventType: updatedRow.event_type,
      attempts,
      maxAttempts: STAGE5_MAX_ATTEMPTS,
      exhausted,
      errorCode: safeErrorCode,
      errorMessage: safeErrorMessage,
    });
  }

  return res.rows.length > 0;
}

async function listEligibleStage5TrackersTx(
  tx: DbQueryExecutor,
  allowedTestCompanyIds: string[] = []
): Promise<CandidateJoinDbRow[]> {
  const hasAllowedTestCompanies = allowedTestCompanyIds.length > 0;
  const testCompanyClause = hasAllowedTestCompanies
    ? 'AND (c.is_test_company = FALSE OR c.id = ANY($2::text[]))'
    : 'AND c.is_test_company = FALSE';
  const queryParams: unknown[] = hasAllowedTestCompanies
    ? [QA_LEADER_ID, allowedTestCompanyIds]
    : [QA_LEADER_ID];

  const res = await tx.query<CandidateJoinDbRow>(
    `SELECT t.*,
            u.email AS leader_email,
            u.name AS leader_name,
            u.role AS leader_role,
            u.status AS leader_status,
            u.account_classification AS leader_classification,
            u.position AS leader_position,
            u.area AS leader_area,
            u.whatsapp AS leader_whatsapp,
            c.name AS company_name,
            c.status AS company_status,
            c.is_test_company AS company_is_test
     FROM stage5_mentorship_trackers t
     JOIN users u ON u.id = t.leader_id AND u.company_id = t.company_id
     JOIN companies c ON c.id = t.company_id
     WHERE t.current_stage = 5
       AND t.completed_stage5_at IS NULL
       AND t.is_test_session = FALSE
       AND t.mentorship_id NOT LIKE 'ment_qa_%'
       AND u.role = 'leader'
       AND u.status = 'active'
       AND u.account_classification = 'production'
       AND u.id <> $1
       AND LOWER(u.email) NOT LIKE '%@prueba-lidacta.local'
       AND c.status = 'active'
       ${testCompanyClause}
     ORDER BY t.stage5_entered_at ASC`,
    queryParams
  );
  return res.rows;
}

async function listExhaustedStage5EventsTx(
  tx: DbQueryExecutor
): Promise<
  Array<{
    id: string;
    mentorship_id: string;
    event_type: Stage5EmailEventType;
    attempts: number;
    last_error_code: string | null;
  }>
> {
  const res = await tx.query<{
    id: string;
    mentorship_id: string;
    event_type: Stage5EmailEventType;
    attempts: number;
    last_error_code: string | null;
  }>(
    `SELECT e.id, e.mentorship_id, e.event_type, e.attempts, e.last_error_code
     FROM stage5_followup_email_events e
     JOIN stage5_mentorship_trackers t
       ON t.mentorship_id = e.mentorship_id
      AND t.leader_id = e.leader_id
      AND t.company_id = e.company_id
     WHERE e.status = 'failed'
       AND e.attempts >= $1
       AND t.is_test_session = FALSE
       AND t.mentorship_id NOT LIKE 'ment_qa_%'`,
    [STAGE5_MAX_ATTEMPTS]
  );
  return res.rows;
}

export async function processStage5Followups(params?: {
  dbOverride?: DbQueryExecutor;
  resendClient?: Stage5EmailSenderClient;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}): Promise<Stage5CronProcessSummary> {
  const env = params?.env ?? process.env;
  const now = params?.now ?? new Date();
  const allowedTestCompanyIds = getAllowedStage5TestCompanyIds(env);

  const candidateRows = await withSupabaseTransaction(
    (tx) => listEligibleStage5TrackersTx(tx, allowedTestCompanyIds),
    params?.dbOverride,
    env
  );

  const summary: Stage5CronProcessSummary = {
    processedTrackers: candidateRows.length,
    eligibleEvents: 0,
    sent48h: 0,
    sent5d: 0,
    sentAdminAlert: 0,
    skippedAlreadyClaimedOrSent: 0,
    failed: 0,
    exhaustedFailed: 0,
  };

  if (candidateRows.length === 0) {
    const exhaustedRows = await withSupabaseTransaction(
      (tx) => listExhaustedStage5EventsTx(tx),
      params?.dbOverride,
      env
    );
    summary.exhaustedFailed = exhaustedRows.length;
    if (exhaustedRows.length > 0) {
      console.error('[Stage5Outbox] Exhausted failed events detected', {
        count: exhaustedRows.length,
        events: exhaustedRows.map((ev) => ({
          eventId: ev.id,
          mentorshipId: ev.mentorship_id,
          eventType: ev.event_type,
          attempts: ev.attempts,
          errorCode: ev.last_error_code,
        })),
      });
    }
    return summary;
  }

  const fromEmail =
    env.RESEND_FROM_EMAIL?.trim() || 'Lidacta <notificaciones@taniapadierna.com>';
  const replyToEmail = env.RESEND_REPLY_TO?.trim() || ADMIN_OFFICIAL_EMAIL;
  const resendApiKey = env.RESEND_API_KEY?.trim() || '';

  const emailClient: Stage5EmailSenderClient | null =
    params?.resendClient ?? (resendApiKey ? (new Resend(resendApiKey) as unknown as Stage5EmailSenderClient) : null);

  for (const row of candidateRows) {
    const tracker = mapTrackerRow(row);
    const dueTypes = evaluateStage5DueEventTypes(tracker, now);

    for (const eventType of dueTypes) {
      summary.eligibleEvents++;

      const { claimed } = await withSupabaseTransaction(
        (tx) => claimStage5FollowupEventTx(tx, { row, eventType, now }),
        params?.dbOverride,
        env
      );

      if (!claimed || !claimed.claimToken) {
        summary.skippedAlreadyClaimedOrSent++;
        continue;
      }

      if (!emailClient) {
        summary.failed++;
        await withSupabaseTransaction(
          (tx) =>
            markStage5EventFailedTx(tx, {
              eventId: claimed.id,
              claimToken: claimed.claimToken!,
              errorCode: 'RESEND_API_KEY_NOT_CONFIGURED',
              errorMessage:
                'RESEND_API_KEY no está configurada; no se envió el correo.',
              now,
            }),
          params?.dbOverride,
          env
        );
        continue;
      }

      const snap = claimed.payloadSnapshot;
      const recipientEmail =
        eventType === 'stage5_inactivity_admin'
          ? ADMIN_OFFICIAL_EMAIL
          : normalizeEmail(snap.recipientEmail || snap.leaderEmail);

      if (!recipientEmail || recipientEmail.endsWith(QA_EMAIL_DOMAIN)) {
        summary.failed++;
        await withSupabaseTransaction(
          (tx) =>
            markStage5EventFailedTx(tx, {
              eventId: claimed.id,
              claimToken: claimed.claimToken!,
              errorCode: 'INVALID_OR_QA_RECIPIENT',
              errorMessage: 'Destinatario inválido o excluido por aislamiento QA.',
              now,
            }),
          params?.dbOverride,
          env
        );
        continue;
      }

      const rendered = buildStage5EmailContent({
        type: eventType,
        recipientName: snap.leaderName,
        companyName: snap.companyName,
        leaderEmail: snap.leaderEmail,
        leaderPosition: snap.leaderPosition,
        leaderArea: snap.leaderArea,
        leaderWhatsapp: snap.leaderWhatsapp,
        challengeTitle: snap.challengeTitle,
        actionPlan: snap.actionPlan,
        lastActiveFormatted: snap.lastActiveFormatted,
        replyToEmail,
        now,
      });

      try {
        const resendRes = await emailClient.emails.send(
          {
            from: fromEmail,
            to: [recipientEmail],
            replyTo: replyToEmail,
            subject: rendered.subject,
            html: rendered.html,
            text: rendered.text,
          },
          {
            idempotencyKey: `stage5:${claimed.id}`,
          }
        );

        const emailId =
          typeof resendRes?.data?.id === 'string' && resendRes.data.id.trim()
            ? resendRes.data.id.trim()
            : undefined;

        if (emailId && !resendRes?.error) {
          const markedSent = await withSupabaseTransaction(
            (tx) =>
              markStage5EventSentTx(tx, {
                eventId: claimed.id,
                claimToken: claimed.claimToken!,
                providerEmailId: emailId,
                now,
              }),
            params?.dbOverride,
            env
          );
          if (markedSent) {
            if (eventType === 'stage5_48h') summary.sent48h++;
            else if (eventType === 'stage5_5d') summary.sent5d++;
            else summary.sentAdminAlert++;
          }
          continue;
        }

        const providerCode = resendRes?.error?.name
          ? String(resendRes.error.name)
          : resendRes?.error?.statusCode
          ? `RESEND_HTTP_${resendRes.error.statusCode}`
          : 'RESEND_SEND_FAILED';
        const providerMsg =
          resendRes?.error?.message || 'Resend no devolvió un ID de envío.';

        summary.failed++;
        await withSupabaseTransaction(
          (tx) =>
            markStage5EventFailedTx(tx, {
              eventId: claimed.id,
              claimToken: claimed.claimToken!,
              errorCode: providerCode,
              errorMessage: providerMsg,
              now,
            }),
          params?.dbOverride,
          env
        );
      } catch (err: unknown) {
        const errMessage =
          err instanceof Error ? err.message : 'Error inesperado al invocar Resend.';
        summary.failed++;
        await withSupabaseTransaction(
          (tx) =>
            markStage5EventFailedTx(tx, {
              eventId: claimed.id,
              claimToken: claimed.claimToken!,
              errorCode: 'RESEND_EXCEPTION',
              errorMessage: errMessage,
              now,
            }),
          params?.dbOverride,
          env
        );
      }
    }
  }

  const exhaustedRows = await withSupabaseTransaction(
    (tx) => listExhaustedStage5EventsTx(tx),
    params?.dbOverride,
    env
  );
  summary.exhaustedFailed = exhaustedRows.length;
  if (exhaustedRows.length > 0) {
    console.error('[Stage5Outbox] Exhausted failed events detected', {
      count: exhaustedRows.length,
      events: exhaustedRows.map((ev) => ({
        eventId: ev.id,
        mentorshipId: ev.mentorship_id,
        eventType: ev.event_type,
        attempts: ev.attempts,
        errorCode: ev.last_error_code,
      })),
    });
  }

  return summary;
}
