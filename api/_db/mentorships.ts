import { RbacPolicyError, resolveScopedCompanyId } from './rbac.js';
import { syncStage5MentorshipTrackerTx } from './stage5Followups.js';
import type {
  AccountClassification,
  DbActorContext,
  DbQueryExecutor,
  EntityStatus,
  UserRole,
} from './types.js';

export type MentorshipStage = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type MentorshipStatus = 'active' | 'in_action' | 'completed';
export type MentorshipPriority = 'alta' | 'media' | 'baja';
export type MentorshipOriginSource =
  | 'v2_server'
  | 'migrated_localstorage'
  | 'seed';
export type MentorshipMessageSender = 'leader' | 'lidacta';
export type SkillStatus = 'vigente' | 'precisada' | 'sustituida' | 'descartada';
export type ActionPlanExecutionStatus =
  | 'pending_verification'
  | 'executed'
  | 'not_executed';
export type FinalReportEmailStatus = 'sent' | 'failed' | 'simulated';

const DEMO_SEED_MENTORSHIP_IDS = new Set([
  'ment_roberto_1',
  'ment_roberto_2',
  'ment_carlos_1',
]);
const QA_SESSION_ID_PREFIX = 'ment_qa_';
const QA_LEADER_ID = 'user_qa_leader';
const QA_LEADER_EMAIL = 'laura.qa@prueba-lidacta.local';
const QA_EMAIL_DOMAIN = '@prueba-lidacta.local';
const AUTHORIZED_QA_INSPECTOR_COMPANY_ID = 'company_empresa1_qa';
const MAX_TEST_SCENARIO_LABEL_LENGTH = 200;
const ALLOWED_PRIORITIES = new Set<MentorshipPriority>(['alta', 'media', 'baja']);
const ALLOWED_STATUSES = new Set<MentorshipStatus>([
  'active',
  'in_action',
  'completed',
]);
const ALLOWED_SKILL_STATUSES = new Set<SkillStatus>([
  'vigente',
  'precisada',
  'sustituida',
  'descartada',
]);
const ALLOWED_EXECUTION_STATUSES = new Set<ActionPlanExecutionStatus>([
  'pending_verification',
  'executed',
  'not_executed',
]);
const ALLOWED_FINAL_REPORT_EMAIL_STATUSES = new Set<FinalReportEmailStatus>([
  'sent',
  'failed',
  'simulated',
]);

export class MentorshipValidationError extends Error {
  public readonly statusCode: 400 | 409;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    statusCode: 400 | 409,
    code: string,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'MentorshipValidationError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export interface MentorshipMessageDto {
  id: string;
  mentorshipId: string;
  caseId: string;
  seqNo: number;
  sender: MentorshipMessageSender;
  stage: MentorshipStage;
  text: string;
  timestamp: string;
  isLeaderVoiceQuote?: boolean;
  isError?: boolean;
}

export interface MentorshipStageHistoryDto {
  stage: MentorshipStage;
  stageName: string;
  enteredAt: string;
  completedAt?: string;
  durationMinutes?: number;
}

export interface MentorshipSkillDto {
  id?: string;
  skill: string;
  cluster: string;
  status: SkillStatus;
  initialStage: 2 | 3 | 4;
  lastUpdatedStage: 2 | 3 | 4;
  evidenceHistory: Record<string, unknown>[];
  reconsiderationHistory: Record<string, unknown>[];
  createdAt: string;
  updatedAt: string;
}

export interface MentorshipRecordDto {
  id: string;
  leaderId: string;
  companyId: string;
  leaderName: string;
  companyName: string;
  leaderArea?: string;
  title: string;
  initialChallenge: string;
  theme: string;
  priority: MentorshipPriority;
  currentStage: MentorshipStage;
  stageReadyToAdvance: MentorshipStage | null;
  status: MentorshipStatus;
  isTestSession: boolean;
  testScenarioLabel?: string;
  originSource: MentorshipOriginSource;
  clarificationAnswers: string[];
  identifiedSkills: string[];
  skillEntries: MentorshipSkillDto[];
  risksAndImpact?: string;
  leaderContribution?: string;
  detectedPatterns?: string;
  leaderAlternatives: string[];
  suggestedAlternatives: string[];
  chosenAlternative?: string;
  wantsPractice?: boolean;
  practiceFeedback?: string;
  stage5EnteredAt?: string;
  actionPlan?: Record<string, unknown>;
  actionPlanCompleted: boolean;
  actionPlanCompletedAt?: string;
  actionPlanExecutionStatus?: ActionPlanExecutionStatus;
  stage6ExecutionVerified: boolean;
  learnings?: Record<string, unknown>;
  finalFeedbackReport?: Record<string, unknown>;
  finalReportEmailSent: boolean;
  finalReportEmailSentAt?: string;
  finalReportEmailId?: string;
  finalReportEmailStatus?: FinalReportEmailStatus;
  finalReportEmailError?: string;
  startedAt: string;
  lastActiveAt: string;
  completedAt?: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  stageHistory: MentorshipStageHistoryDto[];
  messages: MentorshipMessageDto[];
}

interface MentorshipDbRow {
  id: string;
  leader_id: string;
  company_id: string;
  leader_name: string;
  company_name: string;
  leader_area: string | null;
  title: string;
  initial_challenge: string;
  theme: string;
  priority: MentorshipPriority;
  current_stage: number;
  stage_ready_to_advance: number | null;
  status: MentorshipStatus;
  is_test_session: boolean;
  test_scenario_label: string | null;
  origin_source: MentorshipOriginSource;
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
  stage5_entered_at: string | Date | null;
  action_plan: unknown;
  action_plan_completed: boolean;
  action_plan_completed_at: string | Date | null;
  action_plan_execution_status: ActionPlanExecutionStatus | null;
  stage6_execution_verified: boolean;
  learnings: unknown;
  final_feedback_report: unknown;
  final_report_email_sent: boolean;
  final_report_email_sent_at: string | Date | null;
  final_report_email_id: string | null;
  final_report_email_status: FinalReportEmailStatus | null;
  final_report_email_error: string | null;
  started_at: string | Date;
  last_active_at: string | Date;
  completed_at: string | Date | null;
  version: number;
  created_at: string | Date;
  updated_at: string | Date;
}

interface MentorshipMessageDbRow {
  id: string;
  mentorship_id: string;
  leader_id: string;
  company_id: string;
  seq_no: number;
  sender: MentorshipMessageSender;
  stage: number;
  text: string;
  is_leader_voice_quote: boolean;
  is_error: boolean;
  created_at: string | Date;
}

interface MentorshipStageHistoryDbRow {
  id: string;
  mentorship_id: string;
  leader_id: string;
  company_id: string;
  stage: number;
  stage_name: string;
  entered_at: string | Date;
  completed_at: string | Date | null;
  duration_minutes: string | number | null;
  created_at: string | Date;
  updated_at: string | Date;
}

interface MentorshipSkillDbRow {
  id: string;
  mentorship_id: string;
  leader_id: string;
  company_id: string;
  skill: string;
  cluster: string;
  status: SkillStatus;
  initial_stage: number;
  last_updated_stage: number;
  evidence_history: unknown;
  reconsideration_history: unknown;
  created_at: string | Date;
  updated_at: string | Date;
}

interface VerifiedLeaderOwnerRow {
  id: string;
  company_id: string;
  role: UserRole;
  email: string;
  name: string;
  area: string | null;
  status: EntityStatus;
  account_classification: AccountClassification;
  company_name: string;
  company_status: EntityStatus;
  is_test_company: boolean;
}

function toIso(value: string | Date | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  return value instanceof Date ? value.toISOString() : String(value);
}

function parseIsoTimestamp(
  raw: unknown,
  fieldName: string,
  required: true
): string;
function parseIsoTimestamp(
  raw: unknown,
  fieldName: string,
  required: false
): string | null;
function parseIsoTimestamp(
  raw: unknown,
  fieldName: string,
  required: boolean
): string | null {
  if (raw === undefined || raw === null || raw === '') {
    if (required) {
      throw new MentorshipValidationError(
        400,
        'INVALID_TIMESTAMP',
        `El campo de fecha "${fieldName}" es obligatorio y debe ser una fecha ISO válida.`,
        { field: fieldName }
      );
    }
    return null;
  }

  if (typeof raw !== 'string' && !(raw instanceof Date)) {
    throw new MentorshipValidationError(
      400,
      'INVALID_TIMESTAMP',
      `El campo de fecha "${fieldName}" tiene un formato inválido.`,
      { field: fieldName }
    );
  }

  const parsed = raw instanceof Date ? raw : new Date(raw);
  if (!Number.isFinite(parsed.getTime())) {
    throw new MentorshipValidationError(
      400,
      'INVALID_TIMESTAMP',
      `El campo de fecha "${fieldName}" no es una fecha válida.`,
      { field: fieldName }
    );
  }
  return parsed.toISOString();
}

function requireNonEmptyString(
  raw: unknown,
  code: string,
  message: string,
  preserveWhitespace = false
): string {
  if (typeof raw !== 'string') {
    throw new MentorshipValidationError(400, code, message);
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new MentorshipValidationError(400, code, message);
  }
  return preserveWhitespace ? raw : trimmed;
}

function optionalNullableString(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new MentorshipValidationError(
      400,
      'INVALID_STRING_FIELD',
      'Se esperaba un valor de texto válido.'
    );
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseStageNumber(
  raw: unknown,
  fieldName: string
): MentorshipStage {
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > 7) {
    throw new MentorshipValidationError(
      400,
      'INVALID_STAGE',
      `El campo "${fieldName}" debe ser un entero entre 1 y 7.`,
      { field: fieldName, value: raw }
    );
  }
  return num as MentorshipStage;
}

function parseStringArrayStrict(
  raw: unknown,
  fieldName: string
): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new MentorshipValidationError(
      400,
      'INVALID_ARRAY_FIELD',
      `El campo "${fieldName}" debe ser un arreglo.`,
      { field: fieldName }
    );
  }
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (typeof raw[i] !== 'string') {
      throw new MentorshipValidationError(
        400,
        'INVALID_ARRAY_ITEM',
        `El elemento ${i} de "${fieldName}" debe ser texto.`,
        { field: fieldName, index: i }
      );
    }
    out.push(raw[i]);
  }
  return out;
}

function parseNullableJsonObject(
  raw: unknown,
  fieldName: string
): Record<string, unknown> | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  throw new MentorshipValidationError(
    400,
    'INVALID_OBJECT_FIELD',
    `El campo "${fieldName}" debe ser un objeto JSON válido.`,
    { field: fieldName }
  );
}

function parseJsonArrayFromRow(val: unknown): unknown[] {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function parseJsonObjectFromRow(
  val: unknown
): Record<string, unknown> | undefined {
  if (!val) return undefined;
  if (typeof val === 'object' && !Array.isArray(val)) {
    return val as Record<string, unknown>;
  }
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function isExcludedDemoOrQaSession(params: {
  id: string;
  leaderId?: string;
  leaderEmail?: string;
  isTestSession?: unknown;
}): boolean {
  if (params.isTestSession === true || params.isTestSession === 'true') {
    return true;
  }
  if (DEMO_SEED_MENTORSHIP_IDS.has(params.id)) {
    return true;
  }
  if (params.id.startsWith(QA_SESSION_ID_PREFIX)) {
    return true;
  }
  if (params.leaderId === QA_LEADER_ID) {
    return true;
  }
  const email = (params.leaderEmail || '').trim().toLowerCase();
  if (email === QA_LEADER_EMAIL || email.endsWith(QA_EMAIL_DOMAIN)) {
    return true;
  }
  return false;
}

export interface ValidatedMessageInput {
  id: string;
  sender: MentorshipMessageSender;
  stage: MentorshipStage;
  text: string;
  timestamp: string;
  isLeaderVoiceQuote: boolean;
  isError: boolean;
}

function validateMessageList(
  rawMessages: unknown,
  fallbackNow: Date,
  requireTimestamps: boolean
): ValidatedMessageInput[] {
  if (!Array.isArray(rawMessages)) {
    throw new MentorshipValidationError(
      400,
      'INVALID_MESSAGES_LIST',
      'El campo "messages" debe ser un arreglo de mensajes.'
    );
  }

  const seenIds = new Set<string>();
  const validated: ValidatedMessageInput[] = [];

  for (let i = 0; i < rawMessages.length; i++) {
    const item = rawMessages[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new MentorshipValidationError(
        400,
        'MALFORMED_MESSAGE',
        `El mensaje en la posición ${i} tiene una estructura inválida.`,
        { index: i }
      );
    }

    const m = item as Record<string, unknown>;
    const id = requireNonEmptyString(
      m.id,
      'MESSAGE_ID_REQUIRED',
      `El mensaje en la posición ${i} no tiene un identificador válido.`
    );
    if (seenIds.has(id)) {
      throw new MentorshipValidationError(
        400,
        'DUPLICATE_MESSAGE_ID',
        `Existen mensajes duplicados con el identificador "${id}".`,
        { messageId: id, index: i }
      );
    }
    seenIds.add(id);

    if (m.sender !== 'leader' && m.sender !== 'lidacta') {
      throw new MentorshipValidationError(
        400,
        'INVALID_MESSAGE_SENDER',
        `El mensaje "${id}" tiene un remitente inválido (debe ser "leader" o "lidacta").`,
        { messageId: id, index: i }
      );
    }

    const stage = parseStageNumber(m.stage, `messages[${i}].stage`);

    // Mantener intacto el texto de conversación y rechazar explícitamente vacíos
    if (typeof m.text !== 'string' || m.text.length === 0) {
      throw new MentorshipValidationError(
        400,
        'EMPTY_OR_INVALID_MESSAGE_TEXT',
        `El mensaje "${id}" (posición ${i}) tiene texto vacío o inválido y no puede descartarse silenciosamente.`,
        { messageId: id, index: i }
      );
    }

    const rawTimestamp = m.timestamp ?? m.createdAt;
    const timestamp = requireTimestamps
      ? parseIsoTimestamp(rawTimestamp, `messages[${i}].timestamp`, true)
      : parseIsoTimestamp(rawTimestamp, `messages[${i}].timestamp`, false) ??
        fallbackNow.toISOString();

    validated.push({
      id,
      sender: m.sender,
      stage,
      text: m.text,
      timestamp,
      isLeaderVoiceQuote: Boolean(m.isLeaderVoiceQuote),
      isError: Boolean(m.isError) || id.includes('_err'),
    });
  }

  return validated;
}

export interface ValidatedStageHistoryInput {
  stage: MentorshipStage;
  stageName: string;
  enteredAt: string;
  completedAt: string | null;
  durationMinutes: number | null;
}

function validateStageHistoryList(
  rawHistory: unknown,
  requireArray: boolean
): ValidatedStageHistoryInput[] {
  if (rawHistory === undefined || rawHistory === null) {
    if (requireArray) {
      throw new MentorshipValidationError(
        400,
        'STAGE_HISTORY_REQUIRED',
        'El historial de etapas ("stageHistory") es obligatorio.'
      );
    }
    return [];
  }

  if (!Array.isArray(rawHistory)) {
    throw new MentorshipValidationError(
      400,
      'INVALID_STAGE_HISTORY',
      'El campo "stageHistory" debe ser un arreglo.'
    );
  }

  const seenStages = new Set<number>();
  const validated: ValidatedStageHistoryInput[] = [];

  for (let i = 0; i < rawHistory.length; i++) {
    const item = rawHistory[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new MentorshipValidationError(
        400,
        'MALFORMED_STAGE_HISTORY_ENTRY',
        `La entrada de historial en la posición ${i} tiene una estructura inválida.`,
        { index: i }
      );
    }
    const h = item as Record<string, unknown>;
    const stage = parseStageNumber(h.stage, `stageHistory[${i}].stage`);
    if (seenStages.has(stage)) {
      throw new MentorshipValidationError(
        400,
        'DUPLICATE_STAGE_HISTORY_ENTRY',
        `El historial de etapas contiene más de un registro para la Etapa ${stage}.`,
        { stage, index: i }
      );
    }
    seenStages.add(stage);

    const stageName = requireNonEmptyString(
      h.stageName,
      'STAGE_NAME_REQUIRED',
      `Falta el nombre de etapa ("stageName") en stageHistory[${i}].`
    );
    const enteredAt = parseIsoTimestamp(
      h.enteredAt,
      `stageHistory[${i}].enteredAt`,
      true
    );
    const completedAt = parseIsoTimestamp(
      h.completedAt,
      `stageHistory[${i}].completedAt`,
      false
    );

    let durationMinutes: number | null = null;
    if (h.durationMinutes !== undefined && h.durationMinutes !== null) {
      const parsedDuration = Number(h.durationMinutes);
      if (!Number.isFinite(parsedDuration) || parsedDuration < 0) {
        throw new MentorshipValidationError(
          400,
          'INVALID_STAGE_DURATION',
          `La duración de stageHistory[${i}] debe ser un número mayor o igual a 0.`,
          { index: i, stage }
        );
      }
      durationMinutes = Math.round(parsedDuration * 100) / 100;
    }

    validated.push({
      stage,
      stageName,
      enteredAt,
      completedAt,
      durationMinutes,
    });
  }

  return validated;
}

export interface ValidatedSkillEntryInput {
  skill: string;
  cluster: string;
  status: SkillStatus;
  initialStage: 2 | 3 | 4;
  lastUpdatedStage: 2 | 3 | 4;
  evidenceHistory: unknown[];
  reconsiderationHistory: unknown[];
  createdAt: string;
  updatedAt: string;
}

function validateSkillStageNumber(
  raw: unknown,
  fieldName: string,
  skillName: string,
  index: number
): 2 | 3 | 4 {
  const num = Number(raw);
  if (num !== 2 && num !== 3 && num !== 4) {
    throw new MentorshipValidationError(
      400,
      'INVALID_SKILL_STAGE',
      `La habilidad "${skillName}" (posición ${index}) tiene un valor inválido en "${fieldName}": debe ser 2, 3 o 4.`,
      { field: fieldName, skill: skillName, index, value: raw }
    );
  }
  return num as 2 | 3 | 4;
}

function validateSkillEntriesList(
  rawSkills: unknown,
  fallbackNow: Date
): ValidatedSkillEntryInput[] {
  if (rawSkills === undefined || rawSkills === null) return [];
  if (!Array.isArray(rawSkills)) {
    throw new MentorshipValidationError(
      400,
      'INVALID_SKILL_ENTRIES',
      'El campo "skillEntries" debe ser un arreglo.'
    );
  }

  const seenClusterSkill = new Set<string>();
  const validated: ValidatedSkillEntryInput[] = [];

  for (let i = 0; i < rawSkills.length; i++) {
    const item = rawSkills[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new MentorshipValidationError(
        400,
        'MALFORMED_SKILL_ENTRY',
        `La habilidad en la posición ${i} tiene una estructura inválida.`,
        { index: i }
      );
    }

    const s = item as Record<string, unknown>;
    const skill = requireNonEmptyString(
      s.skill,
      'SKILL_NAME_REQUIRED',
      `Falta el nombre de habilidad en skillEntries[${i}].`
    );
    const cluster = requireNonEmptyString(
      s.cluster,
      'SKILL_CLUSTER_REQUIRED',
      `Falta el cluster de la habilidad "${skill}" (skillEntries[${i}]).`
    );

    const uniqueKey = `${cluster}\u0000${skill}`;
    if (seenClusterSkill.has(uniqueKey)) {
      throw new MentorshipValidationError(
        400,
        'DUPLICATE_SKILL_ENTRY',
        `Existe una habilidad duplicada para el par ("${cluster}", "${skill}").`,
        { cluster, skill, index: i }
      );
    }
    seenClusterSkill.add(uniqueKey);

    const rawStatus = typeof s.status === 'string' ? s.status : 'vigente';
    if (!ALLOWED_SKILL_STATUSES.has(rawStatus as SkillStatus)) {
      throw new MentorshipValidationError(
        400,
        'INVALID_SKILL_STATUS',
        `La habilidad "${skill}" tiene un estado inválido ("${rawStatus}").`,
        { skill, status: rawStatus, index: i }
      );
    }

    const initialStage = validateSkillStageNumber(
      s.initialStage,
      'initialStage',
      skill,
      i
    );
    const lastUpdatedStage = validateSkillStageNumber(
      s.lastUpdatedStage,
      'lastUpdatedStage',
      skill,
      i
    );

    if (!Array.isArray(s.evidenceHistory)) {
      throw new MentorshipValidationError(
        400,
        'INVALID_SKILL_EVIDENCE_HISTORY',
        `El campo "evidenceHistory" de la habilidad "${skill}" debe ser un arreglo.`,
        { skill, index: i }
      );
    }

    const reconsiderationHistory =
      s.reconsiderationHistory === undefined || s.reconsiderationHistory === null
        ? []
        : Array.isArray(s.reconsiderationHistory)
          ? s.reconsiderationHistory
          : (() => {
              throw new MentorshipValidationError(
                400,
                'INVALID_SKILL_RECONSIDERATION_HISTORY',
                `El campo "reconsiderationHistory" de la habilidad "${skill}" debe ser un arreglo.`,
                { skill, index: i }
              );
            })();

    const createdAt =
      parseIsoTimestamp(s.createdAt, `skillEntries[${i}].createdAt`, false) ??
      fallbackNow.toISOString();
    const updatedAt =
      parseIsoTimestamp(s.updatedAt, `skillEntries[${i}].updatedAt`, false) ??
      createdAt;

    validated.push({
      skill,
      cluster,
      status: rawStatus as SkillStatus,
      initialStage,
      lastUpdatedStage,
      evidenceHistory: s.evidenceHistory,
      reconsiderationHistory,
      createdAt,
      updatedAt,
    });
  }

  return validated;
}

function mapMessageRow(row: MentorshipMessageDbRow): MentorshipMessageDto {
  return {
    id: row.id,
    mentorshipId: row.mentorship_id,
    caseId: row.mentorship_id,
    seqNo: Number(row.seq_no),
    sender: row.sender,
    stage: Number(row.stage) as MentorshipStage,
    text: row.text,
    timestamp: toIso(row.created_at)!,
    ...(row.is_leader_voice_quote ? { isLeaderVoiceQuote: true } : {}),
    ...(row.is_error ? { isError: true } : {}),
  };
}

function mapStageHistoryRow(
  row: MentorshipStageHistoryDbRow
): MentorshipStageHistoryDto {
  return {
    stage: Number(row.stage) as MentorshipStage,
    stageName: row.stage_name,
    enteredAt: toIso(row.entered_at)!,
    ...(row.completed_at ? { completedAt: toIso(row.completed_at) } : {}),
    ...(row.duration_minutes !== null && row.duration_minutes !== undefined
      ? { durationMinutes: Number(row.duration_minutes) }
      : {}),
  };
}

function mapSkillRow(row: MentorshipSkillDbRow): MentorshipSkillDto {
  return {
    id: row.id,
    skill: row.skill,
    cluster: row.cluster,
    status: row.status,
    initialStage: Number(row.initial_stage) as 2 | 3 | 4,
    lastUpdatedStage: Number(row.last_updated_stage) as 2 | 3 | 4,
    evidenceHistory: parseJsonArrayFromRow(row.evidence_history) as Record<
      string,
      unknown
    >[],
    reconsiderationHistory: parseJsonArrayFromRow(
      row.reconsideration_history
    ) as Record<string, unknown>[],
    createdAt: toIso(row.created_at)!,
    updatedAt: toIso(row.updated_at)!,
  };
}

function mapMentorshipRow(
  row: MentorshipDbRow,
  messages: MentorshipMessageDto[],
  stageHistory: MentorshipStageHistoryDto[],
  skillEntries: MentorshipSkillDto[]
): MentorshipRecordDto {
  const clarificationAnswers = parseJsonArrayFromRow(
    row.clarification_answers
  ).map((v) => String(v));
  const identifiedSkills = parseJsonArrayFromRow(row.identified_skills).map(
    (v) => String(v)
  );
  const leaderAlternatives = parseJsonArrayFromRow(
    row.leader_alternatives
  ).map((v) => String(v));
  const suggestedAlternatives = parseJsonArrayFromRow(
    row.suggested_alternatives
  ).map((v) => String(v));

  return {
    id: row.id,
    leaderId: row.leader_id,
    companyId: row.company_id,
    leaderName: row.leader_name,
    companyName: row.company_name,
    ...(row.leader_area ? { leaderArea: row.leader_area } : {}),
    title: row.title,
    initialChallenge: row.initial_challenge,
    theme: row.theme,
    priority: row.priority,
    currentStage: Number(row.current_stage) as MentorshipStage,
    stageReadyToAdvance:
      row.stage_ready_to_advance !== null &&
      row.stage_ready_to_advance !== undefined
        ? (Number(row.stage_ready_to_advance) as MentorshipStage)
        : null,
    status: row.status,
    isTestSession: Boolean(row.is_test_session),
    ...(row.test_scenario_label
      ? { testScenarioLabel: row.test_scenario_label }
      : {}),
    originSource: row.origin_source,
    clarificationAnswers,
    identifiedSkills,
    skillEntries,
    ...(row.risks_and_impact ? { risksAndImpact: row.risks_and_impact } : {}),
    ...(row.leader_contribution
      ? { leaderContribution: row.leader_contribution }
      : {}),
    ...(row.detected_patterns
      ? { detectedPatterns: row.detected_patterns }
      : {}),
    leaderAlternatives,
    suggestedAlternatives,
    ...(row.chosen_alternative
      ? { chosenAlternative: row.chosen_alternative }
      : {}),
    ...(row.wants_practice !== null && row.wants_practice !== undefined
      ? { wantsPractice: Boolean(row.wants_practice) }
      : {}),
    ...(row.practice_feedback
      ? { practiceFeedback: row.practice_feedback }
      : {}),
    ...(row.stage5_entered_at
      ? { stage5EnteredAt: toIso(row.stage5_entered_at) }
      : {}),
    ...(parseJsonObjectFromRow(row.action_plan)
      ? { actionPlan: parseJsonObjectFromRow(row.action_plan) }
      : {}),
    actionPlanCompleted: Boolean(row.action_plan_completed),
    ...(row.action_plan_completed_at
      ? { actionPlanCompletedAt: toIso(row.action_plan_completed_at) }
      : {}),
    ...(row.action_plan_execution_status
      ? { actionPlanExecutionStatus: row.action_plan_execution_status }
      : {}),
    stage6ExecutionVerified: Boolean(row.stage6_execution_verified),
    ...(parseJsonObjectFromRow(row.learnings)
      ? { learnings: parseJsonObjectFromRow(row.learnings) }
      : {}),
    ...(parseJsonObjectFromRow(row.final_feedback_report)
      ? {
          finalFeedbackReport: parseJsonObjectFromRow(row.final_feedback_report),
        }
      : {}),
    finalReportEmailSent: Boolean(row.final_report_email_sent),
    ...(row.final_report_email_sent_at
      ? { finalReportEmailSentAt: toIso(row.final_report_email_sent_at) }
      : {}),
    ...(row.final_report_email_id
      ? { finalReportEmailId: row.final_report_email_id }
      : {}),
    ...(row.final_report_email_status
      ? { finalReportEmailStatus: row.final_report_email_status }
      : {}),
    ...(row.final_report_email_error
      ? { finalReportEmailError: row.final_report_email_error }
      : {}),
    startedAt: toIso(row.started_at)!,
    lastActiveAt: toIso(row.last_active_at)!,
    ...(row.completed_at ? { completedAt: toIso(row.completed_at) } : {}),
    version: Number(row.version),
    createdAt: toIso(row.created_at)!,
    updatedAt: toIso(row.updated_at)!,
    stageHistory,
    messages,
  };
}

function assertNotHrActor(actor: DbActorContext): void {
  if (actor.role === 'hr') {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_ROLE',
      'Recursos Humanos no está autorizado para acceder a mentorías ni conversaciones privadas.'
    );
  }
}

function assertLeaderMutationActor(actor: DbActorContext): void {
  assertNotHrActor(actor);
  if (actor.role !== 'leader') {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_ROLE',
      'Solo el líder propietario autenticado puede crear, migrar o modificar sus mentorías privadas.'
    );
  }
}

function assertMentorshipOwnership(
  actor: DbActorContext,
  owner: { leader_id: string; company_id: string },
  requestedCompanyId?: string | null,
  expectedOwner?: { leaderId?: string; companyId?: string }
): void {
  assertNotHrActor(actor);

  if (actor.role === 'leader') {
    if (owner.company_id !== actor.companyId) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_CROSS_COMPANY',
        'No está permitido consultar ni modificar una mentoría de otra empresa.'
      );
    }
    if (owner.leader_id !== actor.userId) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_IDENTITY_MISMATCH',
        'Un líder solo puede consultar y modificar sus propias mentorías.'
      );
    }
  } else {
    // Admin (solo lectura acotada): exige coincidencia exacta con la empresa autorizada
    const cleanCompany = requestedCompanyId?.trim();
    if (!cleanCompany) {
      throw new RbacPolicyError(
        400,
        'COMPANY_ID_REQUIRED',
        'Debe especificarse explícitamente el companyId autorizado para consultar la mentoría.'
      );
    }
    if (cleanCompany !== owner.company_id) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_CROSS_COMPANY',
        'La mentoría no pertenece a la empresa autorizada.'
      );
    }
  }

  if (expectedOwner?.companyId && owner.company_id !== expectedOwner.companyId) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_CROSS_COMPANY',
      'La mentoría registrada pertenece a una empresa diferente.'
    );
  }
  if (expectedOwner?.leaderId && owner.leader_id !== expectedOwner.leaderId) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_IDENTITY_MISMATCH',
      'La mentoría registrada pertenece a un líder diferente.'
    );
  }
}

function parseValidTestScenarioLabel(raw: unknown): string {
  const clean = requireNonEmptyString(
    raw,
    'TEST_SCENARIO_LABEL_REQUIRED',
    'El campo "testScenarioLabel" es obligatorio y debe ser un texto válido para sesiones QA.'
  );
  if (clean.length > MAX_TEST_SCENARIO_LABEL_LENGTH) {
    throw new MentorshipValidationError(
      400,
      'INVALID_TEST_SCENARIO_LABEL',
      `El campo "testScenarioLabel" no puede exceder ${MAX_TEST_SCENARIO_LABEL_LENGTH} caracteres.`
    );
  }
  return clean;
}

async function resolveVerifiedQaAdminOwnerTx(
  tx: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    requestedLeaderId?: unknown;
    requestedCompanyId?: unknown;
  }
): Promise<VerifiedLeaderOwnerRow> {
  assertNotHrActor(params.actor);

  if (params.actor.role !== 'admin') {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_ROLE',
      'Solo un administrador autorizado puede operar sesiones QA del Inspector.'
    );
  }

  const userRes = await tx.query<VerifiedLeaderOwnerRow>(
    `SELECT u.id, u.company_id, u.role, u.email, u.name, u.area, u.status,
            u.account_classification, c.name AS company_name, c.status AS company_status,
            c.is_test_company
     FROM users u
     JOIN companies c ON c.id = u.company_id
     WHERE u.id = $1`,
    [params.actor.userId]
  );

  const owner = userRes.rows[0];
  if (!owner) {
    throw new RbacPolicyError(
      404,
      'ACTOR_NOT_FOUND',
      'El usuario administrador no existe en la base de datos.'
    );
  }

  if (owner.role !== 'admin') {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_ROLE',
      'La cuenta autenticada no corresponde a un administrador.'
    );
  }

  if (owner.company_id !== params.actor.companyId) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_CROSS_COMPANY',
      'La empresa de tu cuenta no coincide con la sesión autenticada.'
    );
  }

  if (
    owner.company_id !== AUTHORIZED_QA_INSPECTOR_COMPANY_ID ||
    owner.is_test_company !== true ||
    owner.account_classification !== 'admin_operational'
  ) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_ROLE',
      'Solo el administrador operacional de Empresa1 QA está autorizado para operar sesiones QA.'
    );
  }

  if (owner.status !== 'active' || owner.company_status !== 'active') {
    throw new RbacPolicyError(
      403,
      'INACTIVE_OWNER_OR_COMPANY',
      'El administrador o Empresa1 QA no se encuentran activos.'
    );
  }

  const reqCompanyId =
    typeof params.requestedCompanyId === 'string' &&
    params.requestedCompanyId.trim()
      ? params.requestedCompanyId.trim()
      : undefined;
  if (reqCompanyId && reqCompanyId !== owner.company_id) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_CROSS_COMPANY',
      'No puedes operar sesiones QA fuera de Empresa1 QA.'
    );
  }

  const reqLeaderId =
    typeof params.requestedLeaderId === 'string' &&
    params.requestedLeaderId.trim()
      ? params.requestedLeaderId.trim()
      : undefined;
  if (reqLeaderId && reqLeaderId !== owner.id) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_IDENTITY_MISMATCH',
      'No puedes crear o asignar sesiones QA usando el identificador de otro usuario.'
    );
  }

  return owner;
}

async function isVerifiedQaAdminActorTx(
  tx: DbQueryExecutor,
  actor: DbActorContext
): Promise<boolean> {
  if (
    actor.role !== 'admin' ||
    actor.companyId !== AUTHORIZED_QA_INSPECTOR_COMPANY_ID
  ) {
    return false;
  }

  const userRes = await tx.query<VerifiedLeaderOwnerRow>(
    `SELECT u.id, u.company_id, u.role, u.email, u.name, u.area, u.status,
            u.account_classification, c.name AS company_name, c.status AS company_status,
            c.is_test_company
     FROM users u
     JOIN companies c ON c.id = u.company_id
     WHERE u.id = $1`,
    [actor.userId]
  );

  const owner = userRes.rows[0];
  return Boolean(
    owner &&
      owner.role === 'admin' &&
      owner.status === 'active' &&
      owner.account_classification === 'admin_operational' &&
      owner.company_id === AUTHORIZED_QA_INSPECTOR_COMPANY_ID &&
      owner.company_id === actor.companyId &&
      owner.company_status === 'active' &&
      owner.is_test_company === true
  );
}

async function resolveVerifiedLeaderOwnerTx(
  tx: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    requestedLeaderId?: unknown;
    requestedCompanyId?: unknown;
  }
): Promise<VerifiedLeaderOwnerRow> {
  assertLeaderMutationActor(params.actor);

  const reqLeaderId =
    typeof params.requestedLeaderId === 'string' &&
    params.requestedLeaderId.trim()
      ? params.requestedLeaderId.trim()
      : undefined;
  const reqCompanyId =
    typeof params.requestedCompanyId === 'string' &&
    params.requestedCompanyId.trim()
      ? params.requestedCompanyId.trim()
      : undefined;

  if (reqLeaderId && reqLeaderId !== params.actor.userId) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_IDENTITY_MISMATCH',
      'No puedes crear o migrar una mentoría en nombre de otro líder.'
    );
  }
  if (reqCompanyId && reqCompanyId !== params.actor.companyId) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_CROSS_COMPANY',
      'No puedes crear o migrar una mentoría para otra empresa.'
    );
  }

  const targetLeaderId = params.actor.userId;

  const userRes = await tx.query<VerifiedLeaderOwnerRow>(
    `SELECT u.id, u.company_id, u.role, u.email, u.name, u.area, u.status,
            u.account_classification, c.name AS company_name, c.status AS company_status,
            c.is_test_company
     FROM users u
     JOIN companies c ON c.id = u.company_id
     WHERE u.id = $1`,
    [targetLeaderId]
  );

  const owner = userRes.rows[0];
  if (!owner) {
    throw new RbacPolicyError(
      404,
      'LEADER_NOT_FOUND',
      'El usuario propietario no existe en la base de datos.'
    );
  }

  if (reqCompanyId && reqCompanyId !== owner.company_id) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_CROSS_COMPANY',
      'La empresa indicada no corresponde con la empresa del usuario.'
    );
  }

  if (params.actor.role === 'leader' && owner.company_id !== params.actor.companyId) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_CROSS_COMPANY',
      'La empresa de tu cuenta no coincide con la sesión autenticada.'
    );
  }

  if (owner.role !== 'leader') {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_OWNER_ROLE',
      'Solo las cuentas con rol de líder pueden ser propietarias de mentorías.'
    );
  }

  if (owner.status !== 'active' || owner.company_status !== 'active') {
    throw new RbacPolicyError(
      403,
      'INACTIVE_OWNER_OR_COMPANY',
      'El usuario o su empresa no se encuentran activos.'
    );
  }

  return owner;
}

async function hydrateMentorshipsTx(
  tx: DbQueryExecutor,
  rows: MentorshipDbRow[],
  options?: {
    includeMessages?: boolean;
    messageEligibleIds?: ReadonlySet<string>;
  }
): Promise<MentorshipRecordDto[]> {
  if (rows.length === 0) return [];

  const includeMessages = options?.includeMessages !== false;
  const ids = rows.map((r) => r.id);
  const messageIds = !includeMessages
    ? []
    : options?.messageEligibleIds
      ? ids.filter((id) => options.messageEligibleIds!.has(id))
      : ids;

  const [messagesRes, historyRes, skillsRes] = await Promise.all([
    messageIds.length > 0
      ? tx.query<MentorshipMessageDbRow>(
          `SELECT id, mentorship_id, leader_id, company_id, seq_no, sender,
                  stage, text, is_leader_voice_quote, is_error, created_at
           FROM mentorship_messages
           WHERE mentorship_id = ANY($1::text[])
           ORDER BY mentorship_id ASC, seq_no ASC`,
          [messageIds]
        )
      : Promise.resolve({ rows: [] as MentorshipMessageDbRow[], rowCount: 0 }),
    tx.query<MentorshipStageHistoryDbRow>(
      `SELECT id, mentorship_id, leader_id, company_id, stage, stage_name,
              entered_at, completed_at, duration_minutes, created_at, updated_at
       FROM mentorship_stage_history
       WHERE mentorship_id = ANY($1::text[])
       ORDER BY mentorship_id ASC, stage ASC`,
      [ids]
    ),
    tx.query<MentorshipSkillDbRow>(
      `SELECT id, mentorship_id, leader_id, company_id, skill, cluster, status,
              initial_stage, last_updated_stage, evidence_history,
              reconsideration_history, created_at, updated_at
       FROM mentorship_skills
       WHERE mentorship_id = ANY($1::text[])
       ORDER BY mentorship_id ASC, created_at ASC, skill ASC`,
      [ids]
    ),
  ]);

  const msgMap = new Map<string, MentorshipMessageDto[]>();
  for (const row of messagesRes.rows) {
    const list = msgMap.get(row.mentorship_id) ?? [];
    list.push(mapMessageRow(row));
    msgMap.set(row.mentorship_id, list);
  }

  const histMap = new Map<string, MentorshipStageHistoryDto[]>();
  for (const row of historyRes.rows) {
    const list = histMap.get(row.mentorship_id) ?? [];
    list.push(mapStageHistoryRow(row));
    histMap.set(row.mentorship_id, list);
  }

  const skillMap = new Map<string, MentorshipSkillDto[]>();
  for (const row of skillsRes.rows) {
    const list = skillMap.get(row.mentorship_id) ?? [];
    list.push(mapSkillRow(row));
    skillMap.set(row.mentorship_id, list);
  }

  return rows.map((row) =>
    mapMentorshipRow(
      row,
      msgMap.get(row.id) ?? [],
      histMap.get(row.id) ?? [],
      skillMap.get(row.id) ?? []
    )
  );
}

async function upsertStageHistoryEntriesTx(
  tx: DbQueryExecutor,
  params: {
    mentorshipId: string;
    leaderId: string;
    companyId: string;
    entries: ValidatedStageHistoryInput[];
    now: Date;
  }
): Promise<void> {
  const nowIso = params.now.toISOString();
  for (const entry of params.entries) {
    await tx.query(
      `INSERT INTO mentorship_stage_history (
         mentorship_id, leader_id, company_id, stage, stage_name,
         entered_at, completed_at, duration_minutes, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)
       ON CONFLICT (mentorship_id, stage) DO UPDATE SET
         stage_name = EXCLUDED.stage_name,
         entered_at = LEAST(mentorship_stage_history.entered_at, EXCLUDED.entered_at),
         completed_at = COALESCE(EXCLUDED.completed_at, mentorship_stage_history.completed_at),
         duration_minutes = COALESCE(EXCLUDED.duration_minutes, mentorship_stage_history.duration_minutes),
         updated_at = $9`,
      [
        params.mentorshipId,
        params.leaderId,
        params.companyId,
        entry.stage,
        entry.stageName,
        entry.enteredAt,
        entry.completedAt,
        entry.durationMinutes,
        nowIso,
      ]
    );
  }
}

async function upsertSkillEntriesTx(
  tx: DbQueryExecutor,
  params: {
    mentorshipId: string;
    leaderId: string;
    companyId: string;
    entries: ValidatedSkillEntryInput[];
  }
): Promise<void> {
  for (const entry of params.entries) {
    await tx.query(
      `INSERT INTO mentorship_skills (
         mentorship_id, leader_id, company_id, skill, cluster, status,
         initial_stage, last_updated_stage, evidence_history,
         reconsideration_history, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12)
       ON CONFLICT (mentorship_id, cluster, skill) DO UPDATE SET
         status = EXCLUDED.status,
         last_updated_stage = GREATEST(mentorship_skills.last_updated_stage, EXCLUDED.last_updated_stage),
         evidence_history = EXCLUDED.evidence_history,
         reconsideration_history = EXCLUDED.reconsideration_history,
         updated_at = EXCLUDED.updated_at`,
      [
        params.mentorshipId,
        params.leaderId,
        params.companyId,
        entry.skill,
        entry.cluster,
        entry.status,
        entry.initialStage,
        entry.lastUpdatedStage,
        JSON.stringify(entry.evidenceHistory),
        JSON.stringify(entry.reconsiderationHistory),
        entry.createdAt,
        entry.updatedAt,
      ]
    );
  }
}

async function appendMessagesUnderParentLockTx(
  tx: DbQueryExecutor,
  params: {
    mentorshipId: string;
    leaderId: string;
    companyId: string;
    messages: ValidatedMessageInput[];
  }
): Promise<MentorshipMessageDto[]> {
  if (params.messages.length === 0) return [];

  const candidateIds = params.messages.map((m) => m.id);
  const existingIdsRes = await tx.query<{ id: string; mentorship_id: string }>(
    `SELECT id, mentorship_id
     FROM mentorship_messages
     WHERE id = ANY($1::text[])`,
    [candidateIds]
  );

  const existingSameMentorship = new Set<string>();
  for (const row of existingIdsRes.rows) {
    if (row.mentorship_id !== params.mentorshipId) {
      throw new MentorshipValidationError(
        409,
        'MESSAGE_ID_CONFLICT',
        `El identificador de mensaje "${row.id}" ya pertenece a otra mentoría.`,
        { messageId: row.id }
      );
    }
    existingSameMentorship.add(row.id);
  }

  const maxSeqRes = await tx.query<{ max_seq: string | number }>(
    `SELECT COALESCE(MAX(seq_no), 0) AS max_seq
     FROM mentorship_messages
     WHERE mentorship_id = $1`,
    [params.mentorshipId]
  );
  let nextSeq = Number(maxSeqRes.rows[0]?.max_seq ?? 0) + 1;

  const inserted: MentorshipMessageDto[] = [];
  for (const msg of params.messages) {
    if (existingSameMentorship.has(msg.id)) {
      continue;
    }

    const res = await tx.query<MentorshipMessageDbRow>(
      `INSERT INTO mentorship_messages (
         id, mentorship_id, leader_id, company_id, seq_no, sender, stage,
         text, is_leader_voice_quote, is_error, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING id, mentorship_id, leader_id, company_id, seq_no, sender, stage,
                 text, is_leader_voice_quote, is_error, created_at`,
      [
        msg.id,
        params.mentorshipId,
        params.leaderId,
        params.companyId,
        nextSeq,
        msg.sender,
        msg.stage,
        msg.text,
        msg.isLeaderVoiceQuote,
        msg.isError,
        msg.timestamp,
      ]
    );
    nextSeq += 1;
    if (res.rows[0]) {
      inserted.push(mapMessageRow(res.rows[0]));
    }
  }

  return inserted;
}

async function syncStage5TrackerFromMentorshipTx(
  tx: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    mentorship: MentorshipRecordDto;
    env?: NodeJS.ProcessEnv;
    now: Date;
  }
): Promise<{ synced: boolean; skippedQa?: boolean }> {
  if (params.mentorship.currentStage < 5 || params.mentorship.isTestSession) {
    return {
      synced: false,
      ...(params.mentorship.isTestSession ? { skippedQa: true } : {}),
    };
  }

  const stage5History = params.mentorship.stageHistory.find(
    (h) => h.stage === 5
  );
  const stage6History = params.mentorship.stageHistory.find(
    (h) => h.stage === 6
  );

  const stage5EnteredAt =
    params.mentorship.stage5EnteredAt ??
    stage5History?.enteredAt ??
    (typeof params.mentorship.actionPlan?.stage5EnteredAt === 'string'
      ? params.mentorship.actionPlan.stage5EnteredAt
      : undefined) ??
    params.mentorship.lastActiveAt;

  const completedStage5At =
    params.mentorship.currentStage > 5
      ? stage5History?.completedAt ??
        stage6History?.enteredAt ??
        params.mentorship.lastActiveAt
      : undefined;

  const syncRes = await syncStage5MentorshipTrackerTx(tx, {
    actor: params.actor,
    rawBody: {
      mentorshipId: params.mentorship.id,
      leaderId: params.mentorship.leaderId,
      companyId: params.mentorship.companyId,
      currentStage: params.mentorship.currentStage,
      challengeTitle: params.mentorship.title,
      actionPlan: params.mentorship.actionPlan ?? {},
      stage5EnteredAt,
      lastActiveAt: params.mentorship.lastActiveAt,
      actionPlanCompleted: params.mentorship.actionPlanCompleted,
      actionPlanCompletedAt: params.mentorship.actionPlanCompletedAt,
      completedStage5At,
      isTestSession: params.mentorship.isTestSession,
    },
    env: params.env,
    now: params.now,
  });

  return {
    synced: syncRes.synced,
    ...(syncRes.skippedQa ? { skippedQa: true } : {}),
  };
}

function resolveActionPlanCompletionState(params: {
  explicitCompleted: unknown;
  actionPlan: Record<string, unknown> | null;
  explicitCompletedAt: unknown;
  fallbackCompleted?: boolean;
  fallbackCompletedAt?: string | null;
  requireCompletedAtWhenCompleted: boolean;
  now: Date;
}): {
  actionPlanCompleted: boolean;
  actionPlanCompletedAt: string | null;
} {
  let explicitFlag: boolean | undefined;
  if (
    params.explicitCompleted !== undefined &&
    params.explicitCompleted !== null
  ) {
    if (typeof params.explicitCompleted !== 'boolean') {
      throw new MentorshipValidationError(
        400,
        'INVALID_ACTION_PLAN_COMPLETED',
        'El campo "actionPlanCompleted" debe ser booleano.'
      );
    }
    explicitFlag = params.explicitCompleted;
  }

  let planFlag: boolean | undefined;
  if (
    params.actionPlan &&
    params.actionPlan.isCompleted !== undefined &&
    params.actionPlan.isCompleted !== null
  ) {
    if (typeof params.actionPlan.isCompleted !== 'boolean') {
      throw new MentorshipValidationError(
        400,
        'INVALID_ACTION_PLAN_COMPLETED',
        'El campo "actionPlan.isCompleted" debe ser booleano.'
      );
    }
    planFlag = params.actionPlan.isCompleted;
  }

  if (
    explicitFlag !== undefined &&
    planFlag !== undefined &&
    explicitFlag !== planFlag
  ) {
    throw new MentorshipValidationError(
      400,
      'INCONSISTENT_ACTION_PLAN_COMPLETED',
      'Los campos "actionPlanCompleted" y "actionPlan.isCompleted" tienen valores contradictorios.'
    );
  }

  const actionPlanCompleted =
    explicitFlag ?? planFlag ?? Boolean(params.fallbackCompleted);

  const rawCompletedAt =
    params.explicitCompletedAt !== undefined
      ? params.explicitCompletedAt
      : params.actionPlan && params.actionPlan.completedAt !== undefined
        ? params.actionPlan.completedAt
        : undefined;

  let actionPlanCompletedAt =
    rawCompletedAt !== undefined
      ? parseIsoTimestamp(rawCompletedAt, 'actionPlanCompletedAt', false)
      : (params.fallbackCompletedAt ?? null);

  if (actionPlanCompleted) {
    if (!actionPlanCompletedAt) {
      if (params.requireCompletedAtWhenCompleted) {
        throw new MentorshipValidationError(
          400,
          'MISSING_ACTION_PLAN_COMPLETED_AT',
          'Un Plan de Acción marcado como completado debe incluir su fecha "completedAt".'
        );
      }
      actionPlanCompletedAt = params.now.toISOString();
    }
  } else {
    actionPlanCompletedAt = null;
  }

  return {
    actionPlanCompleted,
    actionPlanCompletedAt,
  };
}

function stableJsonSerialize(val: unknown): string {
  if (val === null || typeof val !== 'object') {
    return JSON.stringify(val);
  }
  if (Array.isArray(val)) {
    return `[${val.map((item) => stableJsonSerialize(item)).join(',')}]`;
  }
  const obj = val as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableJsonSerialize(obj[k])}`)
    .join(',')}}`;
}

function isoDatesEqual(a?: string | null, b?: string | null): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return new Date(a).getTime() === new Date(b).getTime();
}

function detectLocalMigrationDivergences(params: {
  existing: MentorshipRecordDto;
  incomingTitle: string;
  incomingCurrentStage: MentorshipStage;
  incomingStatus: MentorshipStatus;
  incomingActionPlan: Record<string, unknown> | null;
  incomingActionPlanCompleted: boolean;
  incomingLearnings: Record<string, unknown> | null;
  incomingFinalFeedbackReport: Record<string, unknown> | null;
  incomingMessages: ValidatedMessageInput[];
  incomingStageHistory: ValidatedStageHistoryInput[];
  incomingSkills: ValidatedSkillEntryInput[];
}): string[] {
  const reasons: string[] = [];

  if (params.existing.title !== params.incomingTitle) {
    reasons.push('title_mismatch');
  }
  if (params.existing.currentStage !== params.incomingCurrentStage) {
    reasons.push('current_stage_mismatch');
  }
  if (params.existing.status !== params.incomingStatus) {
    reasons.push('status_mismatch');
  }
  if (
    stableJsonSerialize(params.existing.actionPlan ?? null) !==
    stableJsonSerialize(params.incomingActionPlan ?? null)
  ) {
    reasons.push('action_plan_mismatch');
  }
  if (
    Boolean(params.existing.actionPlanCompleted) !==
    Boolean(params.incomingActionPlanCompleted)
  ) {
    reasons.push('action_plan_completed_mismatch');
  }
  if (
    stableJsonSerialize(params.existing.learnings ?? null) !==
    stableJsonSerialize(params.incomingLearnings ?? null)
  ) {
    reasons.push('learnings_mismatch');
  }
  if (
    stableJsonSerialize(params.existing.finalFeedbackReport ?? null) !==
    stableJsonSerialize(params.incomingFinalFeedbackReport ?? null)
  ) {
    reasons.push('final_feedback_report_mismatch');
  }

  if (params.existing.messages.length !== params.incomingMessages.length) {
    reasons.push('messages_count_mismatch');
  } else {
    for (let i = 0; i < params.incomingMessages.length; i++) {
      const ex = params.existing.messages[i];
      const inc = params.incomingMessages[i];
      if (
        ex.id !== inc.id ||
        ex.sender !== inc.sender ||
        ex.stage !== inc.stage ||
        ex.text !== inc.text ||
        !isoDatesEqual(ex.timestamp, inc.timestamp) ||
        Boolean(ex.isLeaderVoiceQuote) !== Boolean(inc.isLeaderVoiceQuote) ||
        Boolean(ex.isError) !== Boolean(inc.isError)
      ) {
        reasons.push('messages_content_mismatch');
        break;
      }
    }
  }

  if (
    params.existing.stageHistory.length !== params.incomingStageHistory.length
  ) {
    reasons.push('stage_history_count_mismatch');
  } else {
    const exStages = [...params.existing.stageHistory].sort(
      (a, b) => a.stage - b.stage
    );
    const incStages = [...params.incomingStageHistory].sort(
      (a, b) => a.stage - b.stage
    );
    for (let i = 0; i < incStages.length; i++) {
      const ex = exStages[i];
      const inc = incStages[i];
      if (
        ex.stage !== inc.stage ||
        ex.stageName !== inc.stageName ||
        !isoDatesEqual(ex.enteredAt, inc.enteredAt) ||
        !isoDatesEqual(ex.completedAt ?? null, inc.completedAt)
      ) {
        reasons.push('stage_history_content_mismatch');
        break;
      }
    }
  }

  if (params.existing.skillEntries.length !== params.incomingSkills.length) {
    reasons.push('skills_count_mismatch');
  } else {
    const exByKey = new Map<string, MentorshipSkillDto>();
    for (const sk of params.existing.skillEntries) {
      exByKey.set(`${sk.cluster}\u0000${sk.skill}`, sk);
    }
    for (const inc of params.incomingSkills) {
      const ex = exByKey.get(`${inc.cluster}\u0000${inc.skill}`);
      if (
        !ex ||
        ex.status !== inc.status ||
        ex.initialStage !== inc.initialStage ||
        ex.lastUpdatedStage !== inc.lastUpdatedStage ||
        stableJsonSerialize(ex.evidenceHistory) !==
          stableJsonSerialize(inc.evidenceHistory) ||
        stableJsonSerialize(ex.reconsiderationHistory) !==
          stableJsonSerialize(inc.reconsiderationHistory)
      ) {
        reasons.push('skills_content_mismatch');
        break;
      }
    }
  }

  return reasons;
}

export async function listMentorshipsForActorTx(
  tx: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    requestedCompanyId?: string | null;
    requestedLeaderId?: string | null;
    status?: string | null;
    includeMessages?: boolean;
  }
): Promise<MentorshipRecordDto[]> {
  assertNotHrActor(params.actor);

  const cleanStatus = params.status?.trim() || null;
  if (cleanStatus && !ALLOWED_STATUSES.has(cleanStatus as MentorshipStatus)) {
    throw new MentorshipValidationError(
      400,
      'INVALID_STATUS',
      'El filtro de estado debe ser "active", "in_action" o "completed".'
    );
  }

  let rowsRes;
  let messageEligibleIds: Set<string> | undefined;
  let effectiveIncludeMessages = params.includeMessages !== false;

  if (params.actor.role === 'leader') {
    const cleanLeader = params.requestedLeaderId?.trim();
    if (cleanLeader && cleanLeader !== params.actor.userId) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_IDENTITY_MISMATCH',
        'Un líder solo puede consultar sus propias mentorías.'
      );
    }
    const cleanCompany = params.requestedCompanyId?.trim();
    if (cleanCompany && cleanCompany !== params.actor.companyId) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_CROSS_COMPANY',
        'No está permitido consultar mentorías de otra empresa.'
      );
    }

    rowsRes = cleanStatus
      ? await tx.query<MentorshipDbRow>(
          `SELECT *
           FROM mentorships
           WHERE leader_id = $1 AND company_id = $2 AND is_test_session = FALSE AND status = $3
           ORDER BY last_active_at DESC`,
          [params.actor.userId, params.actor.companyId, cleanStatus]
        )
      : await tx.query<MentorshipDbRow>(
          `SELECT *
           FROM mentorships
           WHERE leader_id = $1 AND company_id = $2 AND is_test_session = FALSE
           ORDER BY last_active_at DESC`,
          [params.actor.userId, params.actor.companyId]
        );
  } else {
    const companyId = resolveScopedCompanyId(
      params.actor,
      params.requestedCompanyId
    );
    const cleanLeader = params.requestedLeaderId?.trim() || null;
    const isQaAdmin = await isVerifiedQaAdminActorTx(tx, params.actor);
    const canAccessOwnQaSessions =
      isQaAdmin && companyId === AUTHORIZED_QA_INSPECTOR_COMPANY_ID;

    if (canAccessOwnQaSessions) {
      if (cleanLeader && cleanStatus) {
        rowsRes = await tx.query<MentorshipDbRow>(
          `SELECT *
           FROM mentorships
           WHERE company_id = $1 AND (is_test_session = FALSE OR leader_id = $4) AND leader_id = $2 AND status = $3
           ORDER BY last_active_at DESC`,
          [companyId, cleanLeader, cleanStatus, params.actor.userId]
        );
      } else if (cleanLeader) {
        rowsRes = await tx.query<MentorshipDbRow>(
          `SELECT *
           FROM mentorships
           WHERE company_id = $1 AND (is_test_session = FALSE OR leader_id = $3) AND leader_id = $2
           ORDER BY last_active_at DESC`,
          [companyId, cleanLeader, params.actor.userId]
        );
      } else if (cleanStatus) {
        rowsRes = await tx.query<MentorshipDbRow>(
          `SELECT *
           FROM mentorships
           WHERE company_id = $1 AND (is_test_session = FALSE OR leader_id = $3) AND status = $2
           ORDER BY last_active_at DESC`,
          [companyId, cleanStatus, params.actor.userId]
        );
      } else {
        rowsRes = await tx.query<MentorshipDbRow>(
          `SELECT *
           FROM mentorships
           WHERE company_id = $1 AND (is_test_session = FALSE OR leader_id = $2)
           ORDER BY last_active_at DESC`,
          [companyId, params.actor.userId]
        );
      }

      // Admin solo recibe mensajes para sus propias sesiones QA; nunca para mentorías reales
      messageEligibleIds = new Set(
        effectiveIncludeMessages
          ? rowsRes.rows
              .filter(
                (r) =>
                  r.is_test_session === true &&
                  r.leader_id === params.actor.userId &&
                  r.company_id === AUTHORIZED_QA_INSPECTOR_COMPANY_ID
              )
              .map((r) => r.id)
          : []
      );
    } else {
      if (cleanLeader && cleanStatus) {
        rowsRes = await tx.query<MentorshipDbRow>(
          `SELECT *
           FROM mentorships
           WHERE company_id = $1 AND is_test_session = FALSE AND leader_id = $2 AND status = $3
           ORDER BY last_active_at DESC`,
          [companyId, cleanLeader, cleanStatus]
        );
      } else if (cleanLeader) {
        rowsRes = await tx.query<MentorshipDbRow>(
          `SELECT *
           FROM mentorships
           WHERE company_id = $1 AND is_test_session = FALSE AND leader_id = $2
           ORDER BY last_active_at DESC`,
          [companyId, cleanLeader]
        );
      } else if (cleanStatus) {
        rowsRes = await tx.query<MentorshipDbRow>(
          `SELECT *
           FROM mentorships
           WHERE company_id = $1 AND is_test_session = FALSE AND status = $2
           ORDER BY last_active_at DESC`,
          [companyId, cleanStatus]
        );
      } else {
        rowsRes = await tx.query<MentorshipDbRow>(
          `SELECT *
           FROM mentorships
           WHERE company_id = $1 AND is_test_session = FALSE
           ORDER BY last_active_at DESC`,
          [companyId]
        );
      }

      effectiveIncludeMessages = false;
      messageEligibleIds = new Set<string>();
    }
  }

  return hydrateMentorshipsTx(tx, rowsRes.rows, {
    includeMessages: effectiveIncludeMessages,
    messageEligibleIds,
  });
}

export async function getMentorshipByIdTx(
  tx: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    mentorshipId: string;
    requestedCompanyId?: string | null;
    includeMessages?: boolean;
  }
): Promise<MentorshipRecordDto> {
  assertNotHrActor(params.actor);

  const scopedCompanyId = resolveScopedCompanyId(
    params.actor,
    params.requestedCompanyId
  );

  const cleanId = requireNonEmptyString(
    params.mentorshipId,
    'MENTORSHIP_ID_REQUIRED',
    'El identificador de mentoría es obligatorio.'
  );

  const res = await tx.query<MentorshipDbRow>(
    `SELECT *
     FROM mentorships
     WHERE id = $1`,
    [cleanId]
  );

  const row = res.rows[0];
  if (!row) {
    throw new RbacPolicyError(
      404,
      'MENTORSHIP_NOT_FOUND',
      'La mentoría solicitada no existe.'
    );
  }

  assertMentorshipOwnership(params.actor, row, scopedCompanyId);

  if (params.actor.role === 'leader') {
    if (row.is_test_session) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_QA_SESSION_ACCESS',
        'Un líder no está autorizado para consultar sesiones QA del Inspector.'
      );
    }

    const hydrated = await hydrateMentorshipsTx(tx, [row], {
      includeMessages: params.includeMessages !== false,
    });
    return hydrated[0];
  }

  // Admin: mentorías reales siempre con messages: []; sesiones QA únicamente propias en Empresa1 QA
  if (!row.is_test_session) {
    const hydrated = await hydrateMentorshipsTx(tx, [row], {
      includeMessages: false,
      messageEligibleIds: new Set<string>(),
    });
    return hydrated[0];
  }

  await resolveVerifiedQaAdminOwnerTx(tx, {
    actor: params.actor,
    requestedCompanyId: scopedCompanyId,
  });

  if (row.leader_id !== params.actor.userId) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_IDENTITY_MISMATCH',
      'El administrador solo puede consultar sus propias sesiones QA.'
    );
  }

  const hydrated = await hydrateMentorshipsTx(tx, [row], {
    includeMessages: params.includeMessages !== false,
    messageEligibleIds:
      params.includeMessages !== false ? new Set([row.id]) : new Set<string>(),
  });
  return hydrated[0];
}

export async function createMentorshipTx(
  tx: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    rawBody: Record<string, unknown>;
    env?: NodeJS.ProcessEnv;
    now?: Date;
  }
): Promise<MentorshipRecordDto> {
  assertNotHrActor(params.actor);
  const now = params.now ?? new Date();
  const body = params.rawBody;

  let owner: VerifiedLeaderOwnerRow;
  let isTestSession = false;
  let testScenarioLabel: string | null = null;
  let mentorshipId: string;

  if (params.actor.role === 'admin') {
    owner = await resolveVerifiedQaAdminOwnerTx(tx, {
      actor: params.actor,
      requestedLeaderId: body.leaderId,
      requestedCompanyId: body.companyId,
    });

    if (body.isTestSession !== true) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_REAL_MENTORSHIP_CREATION',
        'Un administrador únicamente puede crear sesiones QA con isTestSession=true; no está permitido crear mentorías reales.'
      );
    }

    mentorshipId = requireNonEmptyString(
      body.id ?? body.mentorshipId,
      'MENTORSHIP_ID_REQUIRED',
      'El identificador de la mentoría es obligatorio.'
    );

    if (DEMO_SEED_MENTORSHIP_IDS.has(mentorshipId)) {
      throw new MentorshipValidationError(
        400,
        'QA_OR_DEMO_SESSION_EXCLUDED',
        'Los identificadores de demostración están bloqueados.'
      );
    }

    testScenarioLabel = parseValidTestScenarioLabel(body.testScenarioLabel);
    isTestSession = true;
  } else {
    owner = await resolveVerifiedLeaderOwnerTx(tx, {
      actor: params.actor,
      requestedLeaderId: body.leaderId,
      requestedCompanyId: body.companyId,
    });

    mentorshipId = requireNonEmptyString(
      body.id ?? body.mentorshipId,
      'MENTORSHIP_ID_REQUIRED',
      'El identificador de la mentoría es obligatorio.'
    );

    if (
      isExcludedDemoOrQaSession({
        id: mentorshipId,
        leaderId: owner.id,
        leaderEmail: owner.email,
        isTestSession: body.isTestSession,
      })
    ) {
      throw new MentorshipValidationError(
        400,
        'QA_OR_DEMO_SESSION_EXCLUDED',
        'Las sesiones QA o de demostración no deben persistirse como mentorías productivas.'
      );
    }
  }

  const title = requireNonEmptyString(
    body.title,
    'TITLE_REQUIRED',
    'El título de la mentoría es obligatorio.'
  );
  const initialChallenge = requireNonEmptyString(
    body.initialChallenge,
    'INITIAL_CHALLENGE_REQUIRED',
    'El desafío inicial de la mentoría es obligatorio.'
  );
  const theme =
    optionalNullableString(body.theme) ?? 'Alineación y Comunicación';

  const rawPriority =
    typeof body.priority === 'string' && body.priority.trim()
      ? body.priority.trim()
      : 'media';
  if (!ALLOWED_PRIORITIES.has(rawPriority as MentorshipPriority)) {
    throw new MentorshipValidationError(
      400,
      'INVALID_PRIORITY',
      'La prioridad debe ser "alta", "media" o "baja".'
    );
  }
  const priority = rawPriority as MentorshipPriority;

  const currentStage =
    body.currentStage !== undefined
      ? parseStageNumber(body.currentStage, 'currentStage')
      : 1;
  const stageReadyToAdvance =
    body.stageReadyToAdvance !== undefined && body.stageReadyToAdvance !== null
      ? parseStageNumber(body.stageReadyToAdvance, 'stageReadyToAdvance')
      : null;

  const rawStatus =
    typeof body.status === 'string' && body.status.trim()
      ? body.status.trim()
      : currentStage >= 7
        ? 'completed'
        : currentStage >= 5
          ? 'in_action'
          : 'active';
  if (!ALLOWED_STATUSES.has(rawStatus as MentorshipStatus)) {
    throw new MentorshipValidationError(
      400,
      'INVALID_STATUS',
      'El estado de la mentoría es inválido.'
    );
  }
  const status = rawStatus as MentorshipStatus;

  const startedAt =
    parseIsoTimestamp(body.startedAt, 'startedAt', false) ?? now.toISOString();
  const lastActiveAt =
    parseIsoTimestamp(body.lastActiveAt, 'lastActiveAt', false) ?? startedAt;
  const completedAt =
    status === 'completed'
      ? parseIsoTimestamp(body.completedAt, 'completedAt', false) ??
        lastActiveAt
      : null;

  const initialMessages =
    body.messages !== undefined
      ? validateMessageList(body.messages, now, false)
      : [];
  const stageHistory =
    body.stageHistory !== undefined
      ? validateStageHistoryList(body.stageHistory, false)
      : [
          {
            stage: currentStage,
            stageName:
              optionalNullableString(body.stageName) ??
              'Detectar qué sucede con profundidad',
            enteredAt: startedAt,
            completedAt: null,
            durationMinutes: null,
          },
        ];

  let initialIdentifiedSkills: string[] = [];
  let initialChosenAlternative: string | null = null;
  let initialActionPlan: Record<string, unknown> | null = null;
  let initialActionPlanCompleted = false;
  let initialActionPlanCompletedAt: string | null = null;
  let initialActionPlanExecutionStatus: ActionPlanExecutionStatus | null = null;
  let initialLearnings: Record<string, unknown> | null = null;
  let initialSkillEntries: ValidatedSkillEntryInput[] = [];

  if (isTestSession) {
    initialIdentifiedSkills = parseStringArrayStrict(
      body.identifiedSkills,
      'identifiedSkills'
    );
    if (initialIdentifiedSkills.length > 50) {
      throw new MentorshipValidationError(
        400,
        'INVALID_IDENTIFIED_SKILLS',
        'El campo "identifiedSkills" no puede contener más de 50 elementos.'
      );
    }
    for (let i = 0; i < initialIdentifiedSkills.length; i++) {
      if (initialIdentifiedSkills[i].length > 200) {
        throw new MentorshipValidationError(
          400,
          'INVALID_ARRAY_ITEM',
          `El elemento ${i} de "identifiedSkills" excede el máximo de 200 caracteres.`,
          { field: 'identifiedSkills', index: i }
        );
      }
    }

    if (body.chosenAlternative !== undefined && body.chosenAlternative !== null) {
      if (typeof body.chosenAlternative !== 'string') {
        throw new MentorshipValidationError(
          400,
          'INVALID_CHOSEN_ALTERNATIVE',
          'El campo "chosenAlternative" debe ser texto.'
        );
      }
      if (body.chosenAlternative.length > 2000) {
        throw new MentorshipValidationError(
          400,
          'INVALID_CHOSEN_ALTERNATIVE',
          'El campo "chosenAlternative" excede el máximo de 2000 caracteres.'
        );
      }
      initialChosenAlternative = body.chosenAlternative.trim() || null;
    }

    initialActionPlan = parseNullableJsonObject(body.actionPlan, 'actionPlan');
    if (
      initialActionPlan &&
      JSON.stringify(initialActionPlan).length > 65536
    ) {
      throw new MentorshipValidationError(
        400,
        'PAYLOAD_TOO_LARGE',
        'El campo "actionPlan" excede el tamaño máximo permitido.'
      );
    }

    const resolvedCompletion = resolveActionPlanCompletionState({
      explicitCompleted: body.actionPlanCompleted,
      actionPlan: initialActionPlan,
      explicitCompletedAt: body.actionPlanCompletedAt,
      fallbackCompleted: false,
      fallbackCompletedAt: null,
      requireCompletedAtWhenCompleted: false,
      now,
    });
    initialActionPlanCompleted = resolvedCompletion.actionPlanCompleted;
    initialActionPlanCompletedAt = resolvedCompletion.actionPlanCompletedAt;

    if (
      body.actionPlanExecutionStatus !== undefined &&
      body.actionPlanExecutionStatus !== null
    ) {
      if (
        typeof body.actionPlanExecutionStatus !== 'string' ||
        !ALLOWED_EXECUTION_STATUSES.has(
          body.actionPlanExecutionStatus as ActionPlanExecutionStatus
        )
      ) {
        throw new MentorshipValidationError(
          400,
          'INVALID_EXECUTION_STATUS',
          'El estado de ejecución del Plan de Acción es inválido.'
        );
      }
      initialActionPlanExecutionStatus =
        body.actionPlanExecutionStatus as ActionPlanExecutionStatus;
    }

    initialLearnings = parseNullableJsonObject(body.learnings, 'learnings');
    if (initialLearnings && JSON.stringify(initialLearnings).length > 65536) {
      throw new MentorshipValidationError(
        400,
        'PAYLOAD_TOO_LARGE',
        'El campo "learnings" excede el tamaño máximo permitido.'
      );
    }

    initialSkillEntries = validateSkillEntriesList(body.skillEntries, now);
    if (initialSkillEntries.length > 50) {
      throw new MentorshipValidationError(
        400,
        'INVALID_SKILL_ENTRIES',
        'El campo "skillEntries" no puede contener más de 50 elementos.'
      );
    }
  }

  const conflictCheck = await tx.query<{
    id: string;
    leader_id: string;
    company_id: string;
  }>(
    `SELECT id, leader_id, company_id
     FROM mentorships
     WHERE id = $1`,
    [mentorshipId]
  );
  if (conflictCheck.rows[0]) {
    assertMentorshipOwnership(
      params.actor,
      conflictCheck.rows[0],
      owner.company_id
    );
    throw new MentorshipValidationError(
      409,
      'MENTORSHIP_ALREADY_EXISTS',
      `La mentoría "${mentorshipId}" ya se encuentra registrada.`
    );
  }

  const nowIso = now.toISOString();
  const leaderName =
    optionalNullableString(body.leaderName) ?? owner.name;
  const companyName =
    optionalNullableString(body.companyName) ?? owner.company_name;
  const leaderArea =
    optionalNullableString(body.leaderArea) ?? owner.area ?? null;

  const insertRes = await tx.query<MentorshipDbRow>(
    `INSERT INTO mentorships (
       id, leader_id, company_id, leader_name, company_name, leader_area,
       title, initial_challenge, theme, priority, current_stage,
       stage_ready_to_advance, status, origin_source,
       started_at, last_active_at, completed_at,
       is_test_session, test_scenario_label,
       identified_skills, chosen_alternative, action_plan,
       action_plan_completed, action_plan_completed_at,
       action_plan_execution_status, learnings,
       version, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9, $10, $11,
       $12, $13, 'v2_server',
       $14, $15, $16,
       $17, $18,
       $20::jsonb, $21, $22::jsonb,
       $23, $24,
       $25, $26::jsonb,
       1, $19, $19
     )
     RETURNING *`,
    [
      mentorshipId,
      owner.id,
      owner.company_id,
      leaderName,
      companyName,
      leaderArea,
      title,
      initialChallenge,
      theme,
      priority,
      currentStage,
      stageReadyToAdvance,
      status,
      startedAt,
      lastActiveAt,
      completedAt,
      isTestSession,
      testScenarioLabel,
      nowIso,
      JSON.stringify(initialIdentifiedSkills),
      initialChosenAlternative,
      initialActionPlan ? JSON.stringify(initialActionPlan) : null,
      initialActionPlanCompleted,
      initialActionPlanCompleted ? initialActionPlanCompletedAt : null,
      initialActionPlanExecutionStatus,
      initialLearnings ? JSON.stringify(initialLearnings) : null,
    ]
  );

  await upsertStageHistoryEntriesTx(tx, {
    mentorshipId,
    leaderId: owner.id,
    companyId: owner.company_id,
    entries: stageHistory,
    now,
  });

  if (initialSkillEntries.length > 0) {
    await upsertSkillEntriesTx(tx, {
      mentorshipId,
      leaderId: owner.id,
      companyId: owner.company_id,
      entries: initialSkillEntries,
    });
  }

  if (initialMessages.length > 0) {
    await appendMessagesUnderParentLockTx(tx, {
      mentorshipId,
      leaderId: owner.id,
      companyId: owner.company_id,
      messages: initialMessages,
    });
  }

  const hydrated = await hydrateMentorshipsTx(tx, [insertRes.rows[0]], {
    includeMessages: true,
  });
  const created = hydrated[0];

  if (!created.isTestSession && created.currentStage >= 5) {
    await syncStage5TrackerFromMentorshipTx(tx, {
      actor: params.actor,
      mentorship: created,
      env: params.env,
      now,
    });
  }

  return created;
}

export async function appendMentorshipMessagesTx(
  tx: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    mentorshipId: string;
    messages: unknown;
    expectedVersion?: unknown;
    lastActiveAt?: unknown;
    now?: Date;
  }
): Promise<{
  mentorshipId: string;
  version: number;
  appendedMessages: MentorshipMessageDto[];
  allMessages: MentorshipMessageDto[];
}> {
  assertNotHrActor(params.actor);
  if (params.actor.role === 'admin') {
    await resolveVerifiedQaAdminOwnerTx(tx, { actor: params.actor });
  }
  const now = params.now ?? new Date();
  const mentorshipId = requireNonEmptyString(
    params.mentorshipId,
    'MENTORSHIP_ID_REQUIRED',
    'El identificador de mentoría es obligatorio.'
  );

  const validatedMessages = validateMessageList(params.messages, now, false);
  if (validatedMessages.length === 0) {
    throw new MentorshipValidationError(
      400,
      'MESSAGES_REQUIRED',
      'Debes enviar al menos un mensaje válido para guardar.'
    );
  }

  // Bloqueo exclusivo sobre la fila padre para serializar secuencias seq_no concurrentes
  const lockRes = await tx.query<MentorshipDbRow>(
    `SELECT *
     FROM mentorships
     WHERE id = $1
     FOR UPDATE`,
    [mentorshipId]
  );
  const existing = lockRes.rows[0];
  if (!existing) {
    throw new RbacPolicyError(
      404,
      'MENTORSHIP_NOT_FOUND',
      'La mentoría indicada no existe.'
    );
  }

  if (params.actor.role === 'admin') {
    if (!existing.is_test_session) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_REAL_MENTORSHIP_MUTATION',
        'Un administrador no puede agregar mensajes ni modificar mentorías reales.'
      );
    }
    if (existing.company_id !== params.actor.companyId) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_CROSS_COMPANY',
        'La sesión QA no pertenece a la empresa autorizada.'
      );
    }
    if (existing.leader_id !== params.actor.userId) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_IDENTITY_MISMATCH',
        'Solo puedes agregar mensajes a tus propias sesiones QA.'
      );
    }
  } else {
    assertMentorshipOwnership(params.actor, existing);
    if (existing.is_test_session) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_QA_SESSION_ACCESS',
        'Un líder no puede modificar sesiones QA del Inspector.'
      );
    }
  }

  if (
    params.expectedVersion !== undefined &&
    params.expectedVersion !== null
  ) {
    const expected = Number(params.expectedVersion);
    if (!Number.isInteger(expected) || expected !== Number(existing.version)) {
      throw new MentorshipValidationError(
        409,
        'VERSION_CONFLICT',
        'La mentoría fue actualizada por otra operación; recarga antes de reintentar.',
        {
          expectedVersion: expected,
          currentVersion: Number(existing.version),
        }
      );
    }
  }

  const appendedMessages = await appendMessagesUnderParentLockTx(tx, {
    mentorshipId,
    leaderId: existing.leader_id,
    companyId: existing.company_id,
    messages: validatedMessages,
  });

  const lastMessageIso =
    validatedMessages[validatedMessages.length - 1]?.timestamp;
  const nextLastActive =
    parseIsoTimestamp(params.lastActiveAt, 'lastActiveAt', false) ??
    lastMessageIso ??
    now.toISOString();

  let nextVersion = Number(existing.version);
  if (appendedMessages.length > 0) {
    const updRes = await tx.query<{ version: number }>(
      `UPDATE mentorships
       SET last_active_at = GREATEST(last_active_at, $2::timestamptz),
           version = version + 1,
           updated_at = $3
       WHERE id = $1
       RETURNING version`,
      [mentorshipId, nextLastActive, now.toISOString()]
    );
    nextVersion = Number(updRes.rows[0].version);
  }

  const allRes = await tx.query<MentorshipMessageDbRow>(
    `SELECT id, mentorship_id, leader_id, company_id, seq_no, sender, stage,
            text, is_leader_voice_quote, is_error, created_at
     FROM mentorship_messages
     WHERE mentorship_id = $1
     ORDER BY seq_no ASC`,
    [mentorshipId]
  );

  return {
    mentorshipId,
    version: nextVersion,
    appendedMessages,
    allMessages: allRes.rows.map(mapMessageRow),
  };
}

export async function updateMentorshipTx(
  tx: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    mentorshipId: string;
    rawBody: Record<string, unknown>;
    env?: NodeJS.ProcessEnv;
    now?: Date;
  }
): Promise<MentorshipRecordDto> {
  assertNotHrActor(params.actor);
  if (params.actor.role === 'admin') {
    await resolveVerifiedQaAdminOwnerTx(tx, { actor: params.actor });
  }
  const now = params.now ?? new Date();
  const body = params.rawBody;
  const mentorshipId = requireNonEmptyString(
    params.mentorshipId,
    'MENTORSHIP_ID_REQUIRED',
    'El identificador de mentoría es obligatorio.'
  );

  // Bloqueo exclusivo de la fila padre para garantizar consistencia transaccional y seq_no seguro
  const lockRes = await tx.query<MentorshipDbRow>(
    `SELECT *
     FROM mentorships
     WHERE id = $1
     FOR UPDATE`,
    [mentorshipId]
  );
  const existing = lockRes.rows[0];
  if (!existing) {
    throw new RbacPolicyError(
      404,
      'MENTORSHIP_NOT_FOUND',
      'La mentoría indicada no existe.'
    );
  }

  if (params.actor.role === 'admin') {
    if (!existing.is_test_session) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_REAL_MENTORSHIP_MUTATION',
        'Un administrador no está autorizado para modificar mentorías reales.'
      );
    }
    if (existing.company_id !== params.actor.companyId) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_CROSS_COMPANY',
        'La sesión QA no pertenece a la empresa autorizada.'
      );
    }
    if (existing.leader_id !== params.actor.userId) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_IDENTITY_MISMATCH',
        'Solo puedes modificar tus propias sesiones QA.'
      );
    }
    if (
      typeof body.companyId === 'string' &&
      body.companyId.trim() &&
      body.companyId.trim() !== existing.company_id
    ) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_CROSS_COMPANY',
        'No es posible reasignar la empresa de una sesión QA.'
      );
    }
  } else {
    assertMentorshipOwnership(
      params.actor,
      existing,
      typeof body.companyId === 'string' ? body.companyId : undefined
    );
    if (existing.is_test_session) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_QA_SESSION_ACCESS',
        'Un líder no está autorizado para modificar sesiones QA del Inspector.'
      );
    }
  }

  if (
    typeof body.leaderId === 'string' &&
    body.leaderId.trim() &&
    body.leaderId.trim() !== existing.leader_id
  ) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_IDENTITY_MISMATCH',
      'No es posible reasignar el propietario de una mentoría.'
    );
  }

  if (
    body.isTestSession !== undefined &&
    body.isTestSession !== Boolean(existing.is_test_session)
  ) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_SESSION_CLASSIFICATION_CHANGE',
      'La clasificación is_test_session es inmutable después de la creación.'
    );
  }

  if (body.expectedVersion !== undefined && body.expectedVersion !== null) {
    const expected = Number(body.expectedVersion);
    if (!Number.isInteger(expected) || expected !== Number(existing.version)) {
      throw new MentorshipValidationError(
        409,
        'VERSION_CONFLICT',
        'La mentoría fue modificada concurrentemente. Actualiza la sesión e inténtalo de nuevo.',
        {
          expectedVersion: expected,
          currentVersion: Number(existing.version),
        }
      );
    }
  }

  let nextTestScenarioLabel = existing.test_scenario_label;
  if (existing.is_test_session) {
    if (body.testScenarioLabel !== undefined) {
      nextTestScenarioLabel = parseValidTestScenarioLabel(
        body.testScenarioLabel
      );
    }
  } else {
    if (
      body.testScenarioLabel !== undefined &&
      body.testScenarioLabel !== null
    ) {
      throw new MentorshipValidationError(
        400,
        'INVALID_TEST_SCENARIO_LABEL',
        'Una mentoría real no puede recibir "testScenarioLabel".'
      );
    }
    nextTestScenarioLabel = null;
  }

  const nextTitle =
    body.title !== undefined
      ? requireNonEmptyString(
          body.title,
          'TITLE_REQUIRED',
          'El título no puede quedar vacío.'
        )
      : existing.title;

  const nextTheme =
    body.theme !== undefined
      ? requireNonEmptyString(
          body.theme,
          'THEME_REQUIRED',
          'El tema no puede quedar vacío.'
        )
      : existing.theme;

  let nextPriority = existing.priority;
  if (body.priority !== undefined) {
    if (!ALLOWED_PRIORITIES.has(body.priority as MentorshipPriority)) {
      throw new MentorshipValidationError(
        400,
        'INVALID_PRIORITY',
        'La prioridad debe ser "alta", "media" o "baja".'
      );
    }
    nextPriority = body.priority as MentorshipPriority;
  }

  const nextLeaderArea =
    body.leaderArea !== undefined
      ? optionalNullableString(body.leaderArea)
      : existing.leader_area;

  const nextStage =
    body.currentStage !== undefined
      ? parseStageNumber(body.currentStage, 'currentStage')
      : (Number(existing.current_stage) as MentorshipStage);

  const nextStageReadyToAdvance =
    body.stageReadyToAdvance !== undefined
      ? body.stageReadyToAdvance === null
        ? null
        : parseStageNumber(body.stageReadyToAdvance, 'stageReadyToAdvance')
      : existing.stage_ready_to_advance !== null
        ? (Number(existing.stage_ready_to_advance) as MentorshipStage)
        : null;

  let nextStatus = existing.status;
  if (body.status !== undefined) {
    if (!ALLOWED_STATUSES.has(body.status as MentorshipStatus)) {
      throw new MentorshipValidationError(
        400,
        'INVALID_STATUS',
        'El estado debe ser "active", "in_action" o "completed".'
      );
    }
    nextStatus = body.status as MentorshipStatus;
  }

  const nextClarificationAnswers =
    body.clarificationAnswers !== undefined
      ? parseStringArrayStrict(body.clarificationAnswers, 'clarificationAnswers')
      : parseJsonArrayFromRow(existing.clarification_answers).map(String);

  const nextIdentifiedSkills =
    body.identifiedSkills !== undefined
      ? parseStringArrayStrict(body.identifiedSkills, 'identifiedSkills')
      : parseJsonArrayFromRow(existing.identified_skills).map(String);

  const nextRisksAndImpact =
    body.risksAndImpact !== undefined
      ? optionalNullableString(body.risksAndImpact)
      : existing.risks_and_impact;
  const nextLeaderContribution =
    body.leaderContribution !== undefined
      ? optionalNullableString(body.leaderContribution)
      : existing.leader_contribution;
  const nextDetectedPatterns =
    body.detectedPatterns !== undefined
      ? optionalNullableString(body.detectedPatterns)
      : existing.detected_patterns;

  const nextLeaderAlternatives =
    body.leaderAlternatives !== undefined
      ? parseStringArrayStrict(body.leaderAlternatives, 'leaderAlternatives')
      : parseJsonArrayFromRow(existing.leader_alternatives).map(String);

  const nextSuggestedAlternatives =
    body.suggestedAlternatives !== undefined
      ? parseStringArrayStrict(
          body.suggestedAlternatives,
          'suggestedAlternatives'
        )
      : parseJsonArrayFromRow(existing.suggested_alternatives).map(String);

  const nextChosenAlternative =
    body.chosenAlternative !== undefined
      ? optionalNullableString(body.chosenAlternative)
      : existing.chosen_alternative;

  const nextWantsPractice =
    body.wantsPractice !== undefined
      ? body.wantsPractice === null
        ? null
        : Boolean(body.wantsPractice)
      : existing.wants_practice;

  const nextPracticeFeedback =
    body.practiceFeedback !== undefined
      ? optionalNullableString(body.practiceFeedback)
      : existing.practice_feedback;

  const nextActionPlan =
    body.actionPlan !== undefined
      ? parseNullableJsonObject(body.actionPlan, 'actionPlan')
      : parseJsonObjectFromRow(existing.action_plan) ?? null;

  const {
    actionPlanCompleted: nextActionPlanCompleted,
    actionPlanCompletedAt: nextActionPlanCompletedAt,
  } = resolveActionPlanCompletionState({
    explicitCompleted: body.actionPlanCompleted,
    actionPlan: nextActionPlan,
    explicitCompletedAt: body.actionPlanCompletedAt,
    fallbackCompleted: Boolean(existing.action_plan_completed),
    fallbackCompletedAt: toIso(existing.action_plan_completed_at) ?? null,
    requireCompletedAtWhenCompleted: false,
    now,
  });

  const nextStage5EnteredAt =
    body.stage5EnteredAt !== undefined
      ? parseIsoTimestamp(body.stage5EnteredAt, 'stage5EnteredAt', false)
      : nextStage >= 5 && !existing.stage5_entered_at
        ? now.toISOString()
        : toIso(existing.stage5_entered_at) ?? null;

  let nextExecutionStatus = existing.action_plan_execution_status;
  if (body.actionPlanExecutionStatus !== undefined) {
    if (body.actionPlanExecutionStatus === null) {
      nextExecutionStatus = null;
    } else if (
      ALLOWED_EXECUTION_STATUSES.has(
        body.actionPlanExecutionStatus as ActionPlanExecutionStatus
      )
    ) {
      nextExecutionStatus =
        body.actionPlanExecutionStatus as ActionPlanExecutionStatus;
    } else {
      throw new MentorshipValidationError(
        400,
        'INVALID_EXECUTION_STATUS',
        'El estado de ejecución del Plan de Acción es inválido.'
      );
    }
  }

  const nextStage6Verified =
    body.stage6ExecutionVerified !== undefined
      ? Boolean(body.stage6ExecutionVerified)
      : Boolean(existing.stage6_execution_verified);

  const nextLearnings =
    body.learnings !== undefined
      ? parseNullableJsonObject(body.learnings, 'learnings')
      : parseJsonObjectFromRow(existing.learnings) ?? null;

  const nextFinalFeedbackReport =
    body.finalFeedbackReport !== undefined
      ? parseNullableJsonObject(body.finalFeedbackReport, 'finalFeedbackReport')
      : parseJsonObjectFromRow(existing.final_feedback_report) ?? null;

  const nextFinalReportEmailSent =
    body.finalReportEmailSent !== undefined
      ? Boolean(body.finalReportEmailSent)
      : Boolean(existing.final_report_email_sent);

  const nextFinalReportEmailSentAt =
    body.finalReportEmailSentAt !== undefined
      ? parseIsoTimestamp(
          body.finalReportEmailSentAt,
          'finalReportEmailSentAt',
          false
        )
      : toIso(existing.final_report_email_sent_at) ?? null;

  const nextFinalReportEmailId =
    body.finalReportEmailId !== undefined
      ? optionalNullableString(body.finalReportEmailId)
      : existing.final_report_email_id;

  let nextFinalReportEmailStatus = existing.final_report_email_status;
  if (body.finalReportEmailStatus !== undefined) {
    if (body.finalReportEmailStatus === null) {
      nextFinalReportEmailStatus = null;
    } else if (
      ALLOWED_FINAL_REPORT_EMAIL_STATUSES.has(
        body.finalReportEmailStatus as FinalReportEmailStatus
      )
    ) {
      nextFinalReportEmailStatus =
        body.finalReportEmailStatus as FinalReportEmailStatus;
    } else {
      throw new MentorshipValidationError(
        400,
        'INVALID_FINAL_REPORT_EMAIL_STATUS',
        'El estado de envío del reporte final es inválido.'
      );
    }
  }

  const nextFinalReportEmailError =
    body.finalReportEmailError !== undefined
      ? optionalNullableString(body.finalReportEmailError)
      : existing.final_report_email_error;

  const nextLastActiveAt =
    parseIsoTimestamp(body.lastActiveAt, 'lastActiveAt', false) ??
    now.toISOString();

  let nextCompletedAt =
    body.completedAt !== undefined
      ? parseIsoTimestamp(body.completedAt, 'completedAt', false)
      : toIso(existing.completed_at) ?? null;
  if (nextStatus === 'completed' && !nextCompletedAt) {
    nextCompletedAt = nextLastActiveAt;
  }

  const stageHistoryEntries =
    body.stageHistory !== undefined
      ? validateStageHistoryList(body.stageHistory, false)
      : [];
  const skillEntries =
    body.skillEntries !== undefined
      ? validateSkillEntriesList(body.skillEntries, now)
      : [];
  const messagesToAppend =
    body.messagesToAppend !== undefined
      ? validateMessageList(body.messagesToAppend, now, false)
      : [];

  const updatedRes = await tx.query<MentorshipDbRow>(
    `UPDATE mentorships
     SET leader_area = $2,
         title = $3,
         theme = $4,
         priority = $5,
         current_stage = $6,
         stage_ready_to_advance = $7,
         status = $8,
         clarification_answers = $9::jsonb,
         identified_skills = $10::jsonb,
         risks_and_impact = $11,
         leader_contribution = $12,
         detected_patterns = $13,
         leader_alternatives = $14::jsonb,
         suggested_alternatives = $15::jsonb,
         chosen_alternative = $16,
         wants_practice = $17,
         practice_feedback = $18,
         stage5_entered_at = $19,
         action_plan = $20::jsonb,
         action_plan_completed = $21,
         action_plan_completed_at = $22,
         action_plan_execution_status = $23,
         stage6_execution_verified = $24,
         learnings = $25::jsonb,
         final_feedback_report = $26::jsonb,
         final_report_email_sent = $27,
         final_report_email_sent_at = $28,
         final_report_email_id = $29,
         final_report_email_status = $30,
         final_report_email_error = $31,
         last_active_at = GREATEST(last_active_at, $32::timestamptz),
         completed_at = $33,
         version = version + 1,
         updated_at = $34,
         test_scenario_label = $35
     WHERE id = $1
       AND leader_id = $36
       AND company_id = $37
       AND is_test_session = $38
     RETURNING *`,
    [
      mentorshipId,
      nextLeaderArea,
      nextTitle,
      nextTheme,
      nextPriority,
      nextStage,
      nextStageReadyToAdvance,
      nextStatus,
      JSON.stringify(nextClarificationAnswers),
      JSON.stringify(nextIdentifiedSkills),
      nextRisksAndImpact,
      nextLeaderContribution,
      nextDetectedPatterns,
      JSON.stringify(nextLeaderAlternatives),
      JSON.stringify(nextSuggestedAlternatives),
      nextChosenAlternative,
      nextWantsPractice,
      nextPracticeFeedback,
      nextStage5EnteredAt,
      nextActionPlan ? JSON.stringify(nextActionPlan) : null,
      nextActionPlanCompleted,
      nextActionPlanCompletedAt,
      nextExecutionStatus,
      nextStage6Verified,
      nextLearnings ? JSON.stringify(nextLearnings) : null,
      nextFinalFeedbackReport ? JSON.stringify(nextFinalFeedbackReport) : null,
      nextFinalReportEmailSent,
      nextFinalReportEmailSentAt,
      nextFinalReportEmailId,
      nextFinalReportEmailStatus,
      nextFinalReportEmailError,
      nextLastActiveAt,
      nextCompletedAt,
      now.toISOString(),
      nextTestScenarioLabel,
      existing.leader_id,
      existing.company_id,
      existing.is_test_session,
    ]
  );

  if (stageHistoryEntries.length > 0) {
    await upsertStageHistoryEntriesTx(tx, {
      mentorshipId,
      leaderId: existing.leader_id,
      companyId: existing.company_id,
      entries: stageHistoryEntries,
      now,
    });
  }

  if (skillEntries.length > 0) {
    await upsertSkillEntriesTx(tx, {
      mentorshipId,
      leaderId: existing.leader_id,
      companyId: existing.company_id,
      entries: skillEntries,
    });
  }

  if (messagesToAppend.length > 0) {
    await appendMessagesUnderParentLockTx(tx, {
      mentorshipId,
      leaderId: existing.leader_id,
      companyId: existing.company_id,
      messages: messagesToAppend,
    });
  }

  const hydrated = await hydrateMentorshipsTx(tx, [updatedRes.rows[0]], {
    includeMessages: true,
  });
  const updatedMentorship = hydrated[0];

  if (!updatedMentorship.isTestSession && updatedMentorship.currentStage >= 5) {
    await syncStage5TrackerFromMentorshipTx(tx, {
      actor: params.actor,
      mentorship: updatedMentorship,
      env: params.env,
      now,
    });
  }

  return updatedMentorship;
}

export async function deleteQaMentorshipTx(
  tx: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    mentorshipId: string;
    requestedCompanyId?: string | null;
  }
): Promise<{ deleted: true; mentorshipId: string }> {
  assertNotHrActor(params.actor);

  if (params.actor.role !== 'admin') {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_ROLE',
      'Solo un administrador QA autorizado puede eliminar sesiones de prueba individuales.'
    );
  }

  const owner = await resolveVerifiedQaAdminOwnerTx(tx, {
    actor: params.actor,
    requestedCompanyId: params.requestedCompanyId,
  });

  const mentorshipId = requireNonEmptyString(
    params.mentorshipId,
    'MENTORSHIP_ID_REQUIRED',
    'El identificador de la sesión QA a eliminar es obligatorio.'
  );

  const lockRes = await tx.query<MentorshipDbRow>(
    `SELECT *
     FROM mentorships
     WHERE id = $1
     FOR UPDATE`,
    [mentorshipId]
  );
  const existing = lockRes.rows[0];
  if (!existing) {
    throw new RbacPolicyError(
      404,
      'MENTORSHIP_NOT_FOUND',
      'La sesión QA indicada no existe.'
    );
  }

  if (!existing.is_test_session) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_REAL_MENTORSHIP_MUTATION',
      'No está permitido eliminar mentorías reales.'
    );
  }

  if (existing.company_id !== owner.company_id) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_CROSS_COMPANY',
      'La sesión QA no pertenece a la empresa autorizada.'
    );
  }

  if (existing.leader_id !== owner.id) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_IDENTITY_MISMATCH',
      'Solo puedes eliminar tus propias sesiones QA.'
    );
  }

  const delRes = await tx.query<{ id: string }>(
    `DELETE FROM mentorships
     WHERE id = $1
       AND leader_id = $2
       AND company_id = $3
       AND is_test_session = TRUE
     RETURNING id`,
    [mentorshipId, owner.id, owner.company_id]
  );

  if (delRes.rows.length === 0) {
    throw new RbacPolicyError(
      404,
      'MENTORSHIP_NOT_FOUND',
      'La sesión QA indicada no pudo eliminarse o ya no existe.'
    );
  }

  return { deleted: true, mentorshipId };
}

export interface MigrateLocalMentorshipResult {
  outcome: 'migrated' | 'already_exists';
  migrated: boolean;
  alreadyExisted: boolean;
  mentorship: MentorshipRecordDto;
  counts: {
    messages: number;
    stageHistory: number;
    skills: number;
  };
  stage5Sync: {
    synced: boolean;
    skippedQa?: boolean;
  };
}

export async function migrateLocalMentorshipTx(
  tx: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    rawMentorship: Record<string, unknown>;
    env?: NodeJS.ProcessEnv;
    now?: Date;
  }
): Promise<MigrateLocalMentorshipResult> {
  const now = params.now ?? new Date();
  const raw = params.rawMentorship;

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new MentorshipValidationError(
      400,
      'INVALID_MENTORSHIP_PAYLOAD',
      'Debes proporcionar el objeto completo de la mentoría local para migrar.'
    );
  }

  const mentorshipId = requireNonEmptyString(
    raw.id ?? raw.mentorshipId,
    'MENTORSHIP_ID_REQUIRED',
    'El identificador original de la mentoría ("id") es obligatorio.'
  );

  // 1. Validar propietario autenticado y pertenencia empresarial sin confiar en el cliente
  const owner = await resolveVerifiedLeaderOwnerTx(tx, {
    actor: params.actor,
    requestedLeaderId: raw.leaderId,
    requestedCompanyId: raw.companyId,
  });

  if (
    isExcludedDemoOrQaSession({
      id: mentorshipId,
      leaderId: owner.id,
      leaderEmail: owner.email,
      isTestSession: raw.isTestSession,
    })
  ) {
    throw new MentorshipValidationError(
      400,
      'DEMO_OR_QA_SESSION_EXCLUDED',
      'Las sesiones de demostración o de prueba QA no son elegibles para migración.'
    );
  }

  // 2. Validar íntegramente estructura, mensajes, historial de etapas y habilidades antes de escribir
  const title = requireNonEmptyString(
    raw.title,
    'TITLE_REQUIRED',
    'El título de la mentoría es obligatorio.'
  );
  const initialChallenge = requireNonEmptyString(
    raw.initialChallenge,
    'INITIAL_CHALLENGE_REQUIRED',
    'El desafío inicial ("initialChallenge") es obligatorio.'
  );
  const theme =
    optionalNullableString(raw.theme) ?? 'Alineación y Comunicación';

  const rawPriority =
    typeof raw.priority === 'string' && raw.priority.trim()
      ? raw.priority.trim()
      : 'media';
  if (!ALLOWED_PRIORITIES.has(rawPriority as MentorshipPriority)) {
    throw new MentorshipValidationError(
      400,
      'INVALID_PRIORITY',
      'La prioridad de la mentoría debe ser "alta", "media" o "baja".'
    );
  }
  const priority = rawPriority as MentorshipPriority;

  const currentStage = parseStageNumber(raw.currentStage, 'currentStage');
  const stageReadyToAdvance =
    raw.stageReadyToAdvance !== undefined && raw.stageReadyToAdvance !== null
      ? parseStageNumber(raw.stageReadyToAdvance, 'stageReadyToAdvance')
      : null;

  const rawStatus =
    typeof raw.status === 'string' && raw.status.trim()
      ? raw.status.trim()
      : null;
  if (!rawStatus || !ALLOWED_STATUSES.has(rawStatus as MentorshipStatus)) {
    throw new MentorshipValidationError(
      400,
      'INVALID_STATUS',
      'El estado de la mentoría ("status") es obligatorio y debe ser "active", "in_action" o "completed".'
    );
  }
  const status = rawStatus as MentorshipStatus;

  const startedAt = parseIsoTimestamp(raw.startedAt, 'startedAt', true);
  const lastActiveAt = parseIsoTimestamp(raw.lastActiveAt, 'lastActiveAt', true);
  const completedAt = parseIsoTimestamp(raw.completedAt, 'completedAt', false);
  if (status === 'completed' && !completedAt) {
    throw new MentorshipValidationError(
      400,
      'MISSING_COMPLETED_AT',
      'Una mentoría en estado "completed" debe conservar su fecha "completedAt".'
    );
  }

  const messages = validateMessageList(raw.messages, now, true);
  const stageHistory = validateStageHistoryList(raw.stageHistory, true);
  const skillEntries = validateSkillEntriesList(raw.skillEntries, now);

  const clarificationAnswers = parseStringArrayStrict(
    raw.clarificationAnswers,
    'clarificationAnswers'
  );
  const identifiedSkills = parseStringArrayStrict(
    raw.identifiedSkills,
    'identifiedSkills'
  );
  const leaderAlternatives = parseStringArrayStrict(
    raw.leaderAlternatives,
    'leaderAlternatives'
  );
  const suggestedAlternatives = parseStringArrayStrict(
    raw.suggestedAlternatives,
    'suggestedAlternatives'
  );

  const actionPlan = parseNullableJsonObject(raw.actionPlan, 'actionPlan');
  const { actionPlanCompleted, actionPlanCompletedAt } =
    resolveActionPlanCompletionState({
      explicitCompleted: raw.actionPlanCompleted,
      actionPlan,
      explicitCompletedAt: raw.actionPlanCompletedAt,
      fallbackCompleted: false,
      fallbackCompletedAt: null,
      requireCompletedAtWhenCompleted: true,
      now,
    });

  const stage5History = stageHistory.find((h) => h.stage === 5);
  const stage5EnteredAt =
    parseIsoTimestamp(
      raw.stage5EnteredAt ?? (actionPlan ? actionPlan.stage5EnteredAt : undefined),
      'stage5EnteredAt',
      false
    ) ??
    stage5History?.enteredAt ??
    null;

  let executionStatus: ActionPlanExecutionStatus | null = null;
  if (
    raw.actionPlanExecutionStatus !== undefined &&
    raw.actionPlanExecutionStatus !== null
  ) {
    if (
      !ALLOWED_EXECUTION_STATUSES.has(
        raw.actionPlanExecutionStatus as ActionPlanExecutionStatus
      )
    ) {
      throw new MentorshipValidationError(
        400,
        'INVALID_EXECUTION_STATUS',
        'El campo "actionPlanExecutionStatus" tiene un valor inválido.'
      );
    }
    executionStatus = raw.actionPlanExecutionStatus as ActionPlanExecutionStatus;
  }

  const learnings = parseNullableJsonObject(raw.learnings, 'learnings');
  const finalFeedbackReport = parseNullableJsonObject(
    raw.finalFeedbackReport,
    'finalFeedbackReport'
  );

  let finalReportEmailStatus: FinalReportEmailStatus | null = null;
  if (
    raw.finalReportEmailStatus !== undefined &&
    raw.finalReportEmailStatus !== null
  ) {
    if (
      !ALLOWED_FINAL_REPORT_EMAIL_STATUSES.has(
        raw.finalReportEmailStatus as FinalReportEmailStatus
      )
    ) {
      throw new MentorshipValidationError(
        400,
        'INVALID_FINAL_REPORT_EMAIL_STATUS',
        'El campo "finalReportEmailStatus" tiene un valor inválido.'
      );
    }
    finalReportEmailStatus =
      raw.finalReportEmailStatus as FinalReportEmailStatus;
  }

  // 3. Verificación idempotente, propiedad exacta y divergencias antes de insertar
  const existingRes = await tx.query<MentorshipDbRow>(
    `SELECT *
     FROM mentorships
     WHERE id = $1
     FOR UPDATE`,
    [mentorshipId]
  );

  if (existingRes.rows[0]) {
    const existing = existingRes.rows[0];
    assertMentorshipOwnership(params.actor, existing, owner.company_id, {
      leaderId: owner.id,
      companyId: owner.company_id,
    });

    const hydratedExisting = await hydrateMentorshipsTx(tx, [existing], {
      includeMessages: true,
    });
    const existingDto = hydratedExisting[0];

    const divergences = detectLocalMigrationDivergences({
      existing: existingDto,
      incomingTitle: title,
      incomingCurrentStage: currentStage,
      incomingStatus: status,
      incomingActionPlan: actionPlan,
      incomingActionPlanCompleted: actionPlanCompleted,
      incomingLearnings: learnings,
      incomingFinalFeedbackReport: finalFeedbackReport,
      incomingMessages: messages,
      incomingStageHistory: stageHistory,
      incomingSkills: skillEntries,
    });
    if (divergences.length > 0) {
      throw new MentorshipValidationError(
        409,
        'MIGRATION_DATA_DIVERGENCE',
        'La mentoría ya existe en la base de datos con diferencias respecto al respaldo local; se detuvo la migración sin sobrescribir datos para permitir su investigación.',
        {
          mentorshipId,
          divergences,
          serverCounts: {
            messages: existingDto.messages.length,
            stageHistory: existingDto.stageHistory.length,
            skills: existingDto.skillEntries.length,
          },
          incomingCounts: {
            messages: messages.length,
            stageHistory: stageHistory.length,
            skills: skillEntries.length,
          },
        }
      );
    }

    return {
      outcome: 'already_exists',
      migrated: false,
      alreadyExisted: true,
      mentorship: existingDto,
      counts: {
        messages: existingDto.messages.length,
        stageHistory: existingDto.stageHistory.length,
        skills: existingDto.skillEntries.length,
      },
      stage5Sync: { synced: false },
    };
  }

  const nowIso = now.toISOString();
  const leaderName = optionalNullableString(raw.leaderName) ?? owner.name;
  const companyName =
    optionalNullableString(raw.companyName) ?? owner.company_name;
  const leaderArea =
    optionalNullableString(raw.leaderArea) ?? owner.area ?? null;

  const insertRes = await tx.query<MentorshipDbRow>(
    `INSERT INTO mentorships (
       id, leader_id, company_id, leader_name, company_name, leader_area,
       title, initial_challenge, theme, priority, current_stage,
       stage_ready_to_advance, status, is_test_session, test_scenario_label,
       origin_source, clarification_answers, identified_skills,
       risks_and_impact, leader_contribution, detected_patterns,
       leader_alternatives, suggested_alternatives, chosen_alternative,
       wants_practice, practice_feedback, stage5_entered_at, action_plan,
       action_plan_completed, action_plan_completed_at,
       action_plan_execution_status, stage6_execution_verified, learnings,
       final_feedback_report, final_report_email_sent,
       final_report_email_sent_at, final_report_email_id,
       final_report_email_status, final_report_email_error,
       started_at, last_active_at, completed_at, version, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9, $10, $11,
       $12, $13, FALSE, NULL,
       'migrated_localstorage', $14::jsonb, $15::jsonb,
       $16, $17, $18,
       $19::jsonb, $20::jsonb, $21,
       $22, $23, $24, $25::jsonb,
       $26, $27,
       $28, $29, $30::jsonb,
       $31::jsonb, $32,
       $33, $34,
       $35, $36,
       $37, $38, $39, 1, $37, $40
     )
     ON CONFLICT (id) DO NOTHING
     RETURNING *`,
    [
      mentorshipId,
      owner.id,
      owner.company_id,
      leaderName,
      companyName,
      leaderArea,
      title,
      initialChallenge,
      theme,
      priority,
      currentStage,
      stageReadyToAdvance,
      status,
      JSON.stringify(clarificationAnswers),
      JSON.stringify(identifiedSkills),
      optionalNullableString(raw.risksAndImpact),
      optionalNullableString(raw.leaderContribution),
      optionalNullableString(raw.detectedPatterns),
      JSON.stringify(leaderAlternatives),
      JSON.stringify(suggestedAlternatives),
      optionalNullableString(raw.chosenAlternative),
      raw.wantsPractice === undefined || raw.wantsPractice === null
        ? null
        : Boolean(raw.wantsPractice),
      optionalNullableString(raw.practiceFeedback),
      stage5EnteredAt,
      actionPlan ? JSON.stringify(actionPlan) : null,
      actionPlanCompleted,
      actionPlanCompleted ? actionPlanCompletedAt : null,
      executionStatus,
      Boolean(raw.stage6ExecutionVerified),
      learnings ? JSON.stringify(learnings) : null,
      finalFeedbackReport ? JSON.stringify(finalFeedbackReport) : null,
      Boolean(raw.finalReportEmailSent),
      parseIsoTimestamp(
        raw.finalReportEmailSentAt,
        'finalReportEmailSentAt',
        false
      ),
      optionalNullableString(raw.finalReportEmailId),
      finalReportEmailStatus,
      optionalNullableString(raw.finalReportEmailError),
      startedAt,
      lastActiveAt,
      completedAt,
      nowIso,
    ]
  );

  // Manejo defensivo ante carrera simultánea: validar propiedad exacta y divergencias
  if (!insertRes.rows[0]) {
    const racedRes = await tx.query<MentorshipDbRow>(
      `SELECT *
       FROM mentorships
       WHERE id = $1`,
      [mentorshipId]
    );
    const racedRow = racedRes.rows[0];
    if (!racedRow) {
      throw new Error('CONCURRENT_MIGRATION_LOOKUP_FAILED');
    }
    assertMentorshipOwnership(params.actor, racedRow, owner.company_id, {
      leaderId: owner.id,
      companyId: owner.company_id,
    });
    const hydratedRaced = await hydrateMentorshipsTx(tx, [racedRow], {
      includeMessages: true,
    });
    const existingDto = hydratedRaced[0];
    const divergences = detectLocalMigrationDivergences({
      existing: existingDto,
      incomingTitle: title,
      incomingCurrentStage: currentStage,
      incomingStatus: status,
      incomingActionPlan: actionPlan,
      incomingActionPlanCompleted: actionPlanCompleted,
      incomingLearnings: learnings,
      incomingFinalFeedbackReport: finalFeedbackReport,
      incomingMessages: messages,
      incomingStageHistory: stageHistory,
      incomingSkills: skillEntries,
    });
    if (divergences.length > 0) {
      throw new MentorshipValidationError(
        409,
        'MIGRATION_DATA_DIVERGENCE',
        'La mentoría ya existe en la base de datos con diferencias respecto al respaldo local; se detuvo la migración sin sobrescribir datos para permitir su investigación.',
        {
          mentorshipId,
          divergences,
          serverCounts: {
            messages: existingDto.messages.length,
            stageHistory: existingDto.stageHistory.length,
            skills: existingDto.skillEntries.length,
          },
          incomingCounts: {
            messages: messages.length,
            stageHistory: stageHistory.length,
            skills: skillEntries.length,
          },
        }
      );
    }
    return {
      outcome: 'already_exists',
      migrated: false,
      alreadyExisted: true,
      mentorship: existingDto,
      counts: {
        messages: existingDto.messages.length,
        stageHistory: existingDto.stageHistory.length,
        skills: existingDto.skillEntries.length,
      },
      stage5Sync: { synced: false },
    };
  }

  // 4. Insertar mensajes respetando estrictamente el orden original (seq_no = 1..N)
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const conflictMsg = await tx.query<{ mentorship_id: string }>(
      `SELECT mentorship_id
       FROM mentorship_messages
       WHERE id = $1`,
      [msg.id]
    );
    if (conflictMsg.rows[0]) {
      throw new MentorshipValidationError(
        409,
        'MESSAGE_ID_CONFLICT',
        `El mensaje "${msg.id}" ya existe en otra mentoría; se revierte la migración para evitar corrupción de datos.`,
        { messageId: msg.id, index: i }
      );
    }

    await tx.query(
      `INSERT INTO mentorship_messages (
         id, mentorship_id, leader_id, company_id, seq_no, sender, stage,
         text, is_leader_voice_quote, is_error, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        msg.id,
        mentorshipId,
        owner.id,
        owner.company_id,
        i + 1,
        msg.sender,
        msg.stage,
        msg.text,
        msg.isLeaderVoiceQuote,
        msg.isError,
        msg.timestamp,
      ]
    );
  }

  // 5. Insertar historial de etapas (max 1 registro por etapa)
  await upsertStageHistoryEntriesTx(tx, {
    mentorshipId,
    leaderId: owner.id,
    companyId: owner.company_id,
    entries: stageHistory,
    now,
  });

  // 6. Insertar habilidades con trazabilidad de evidencias y reconsideraciones
  await upsertSkillEntriesTx(tx, {
    mentorshipId,
    leaderId: owner.id,
    companyId: owner.company_id,
    entries: skillEntries,
  });

  const hydrated = await hydrateMentorshipsTx(tx, [insertRes.rows[0]], {
    includeMessages: true,
  });
  const migratedDto = hydrated[0];

  // 7. Sincronizar relación con stage5_mentorship_trackers SIN enviar correos ni disparar eventos
  let stage5Sync: { synced: boolean; skippedQa?: boolean } = { synced: false };
  if (migratedDto.currentStage >= 5) {
    stage5Sync = await syncStage5TrackerFromMentorshipTx(tx, {
      actor: params.actor,
      mentorship: migratedDto,
      env: params.env,
      now,
    });
  }

  return {
    outcome: 'migrated',
    migrated: true,
    alreadyExisted: false,
    mentorship: migratedDto,
    counts: {
      messages: migratedDto.messages.length,
      stageHistory: migratedDto.stageHistory.length,
      skills: migratedDto.skillEntries.length,
    },
    stage5Sync,
  };
}
