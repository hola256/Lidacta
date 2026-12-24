import type {
  ActionPlanExecutionStatus,
  FinalFeedbackReport,
  LeadershipSkillEntry,
  MentorshipActionPlan,
  MentorshipLearnings,
  MentorshipMessage,
  MentorshipSession,
  StageHistoryItem,
  StageNumber,
  UserRole,
} from '../types/lidacta';
import { readCsrfCookie } from './authService';
import { safeString } from '../utils/safeError';

export type MentorshipOriginSource = 'v2_server' | 'migrated_localstorage' | 'seed';

export interface MentorshipMessageDto {
  id: string;
  mentorshipId?: string;
  caseId?: string;
  seqNo?: number;
  sender: 'leader' | 'lidacta';
  stage: StageNumber;
  text: string;
  timestamp: string;
  isLeaderVoiceQuote?: boolean;
  isError?: boolean;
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
  priority?: 'alta' | 'media' | 'baja';
  currentStage: StageNumber;
  stageReadyToAdvance?: StageNumber | null;
  status: 'active' | 'in_action' | 'completed';
  isTestSession: boolean;
  testScenarioLabel?: string;
  originSource?: MentorshipOriginSource;
  clarificationAnswers?: string[];
  identifiedSkills?: string[];
  skillEntries?: LeadershipSkillEntry[];
  risksAndImpact?: string;
  leaderContribution?: string;
  detectedPatterns?: string;
  leaderAlternatives?: string[];
  suggestedAlternatives?: string[];
  chosenAlternative?: string;
  wantsPractice?: boolean;
  practiceFeedback?: string;
  stage5EnteredAt?: string;
  actionPlan?: Record<string, unknown>;
  actionPlanCompleted?: boolean;
  actionPlanCompletedAt?: string;
  actionPlanExecutionStatus?: ActionPlanExecutionStatus;
  stage6ExecutionVerified?: boolean;
  learnings?: Record<string, unknown>;
  finalFeedbackReport?: Record<string, unknown>;
  finalReportEmailSent?: boolean;
  finalReportEmailSentAt?: string;
  finalReportEmailId?: string;
  finalReportEmailStatus?: 'sent' | 'failed' | 'simulated';
  finalReportEmailError?: string;
  startedAt: string;
  lastActiveAt: string;
  completedAt?: string;
  version?: number;
  createdAt?: string;
  updatedAt?: string;
  stageHistory?: StageHistoryItem[];
  messages?: MentorshipMessageDto[];
}

export interface HydratedMentorshipSession extends MentorshipSession {
  version?: number;
  originSource?: MentorshipOriginSource;
  actionPlanCompleted?: boolean;
  actionPlanCompletedAt?: string;
}

export interface MentorshipListQuery {
  companyId?: string;
  leaderId?: string;
  status?: 'active' | 'in_action' | 'completed';
  includeMessages?: boolean;
  signal?: AbortSignal;
}

export interface MentorshipDetailQuery {
  mentorshipId: string;
  companyId?: string;
  includeMessages?: boolean;
  signal?: AbortSignal;
}

export interface MentorshipServiceResult<T = unknown> {
  success: boolean;
  statusCode: number;
  cancelled?: boolean;
  data?: T;
  error?: string;
  message?: string;
}

export interface MentorshipHydrationPlan {
  shouldFetch: boolean;
  reason?: 'hr_blocked' | 'missing_company_id' | 'unauthenticated';
  query?: Omit<MentorshipListQuery, 'signal'>;
}

export interface OutgoingMentorshipMessage {
  id: string;
  sender: 'leader' | 'lidacta';
  stage: StageNumber;
  text: string;
  timestamp: string;
  isLeaderVoiceQuote?: boolean;
  isError?: boolean;
}

export interface CreateMentorshipPayload {
  id: string;
  title: string;
  initialChallenge: string;
  theme?: string;
  priority?: 'alta' | 'media' | 'baja';
  currentStage?: StageNumber;
  stageReadyToAdvance?: StageNumber | null;
  status?: 'active' | 'in_action' | 'completed';
  leaderName?: string;
  companyName?: string;
  leaderArea?: string;
  isTestSession?: boolean;
  testScenarioLabel?: string;
  identifiedSkills?: string[];
  skillEntries?: LeadershipSkillEntry[];
  chosenAlternative?: string | null;
  actionPlan?: MentorshipActionPlan | null;
  actionPlanCompleted?: boolean;
  actionPlanCompletedAt?: string | null;
  actionPlanExecutionStatus?: ActionPlanExecutionStatus | null;
  learnings?: MentorshipLearnings | null;
  startedAt?: string;
  lastActiveAt?: string;
  completedAt?: string;
  stageHistory?: StageHistoryItem[];
  messages?: MentorshipMessage[];
  csrfToken?: string | null;
  signal?: AbortSignal;
}

export interface AppendMessagesPayload {
  mentorshipId: string;
  messages: MentorshipMessage[];
  expectedVersion?: number;
  lastActiveAt?: string;
  csrfToken?: string | null;
  signal?: AbortSignal;
}

export interface UpdateMentorshipFields {
  leaderArea?: string;
  title?: string;
  theme?: string;
  priority?: 'alta' | 'media' | 'baja';
  currentStage?: StageNumber;
  stageReadyToAdvance?: StageNumber | null;
  status?: 'active' | 'in_action' | 'completed';
  testScenarioLabel?: string;
  clarificationAnswers?: string[];
  identifiedSkills?: string[];
  skillEntries?: LeadershipSkillEntry[];
  risksAndImpact?: string;
  leaderContribution?: string;
  detectedPatterns?: string;
  leaderAlternatives?: string[];
  suggestedAlternatives?: string[];
  chosenAlternative?: string;
  wantsPractice?: boolean | null;
  practiceFeedback?: string;
  stage5EnteredAt?: string;
  actionPlan?: MentorshipActionPlan | null;
  actionPlanCompleted?: boolean;
  actionPlanCompletedAt?: string | null;
  actionPlanExecutionStatus?: ActionPlanExecutionStatus | null;
  stage6ExecutionVerified?: boolean;
  learnings?: MentorshipLearnings | null;
  finalFeedbackReport?: FinalFeedbackReport | null;
  finalReportEmailSent?: boolean;
  finalReportEmailSentAt?: string | null;
  finalReportEmailId?: string | null;
  finalReportEmailStatus?: 'sent' | 'failed' | 'simulated' | null;
  finalReportEmailError?: string | null;
  stageHistory?: StageHistoryItem[];
  messagesToAppend?: MentorshipMessage[];
  completedAt?: string;
  lastActiveAt?: string;
}

export interface UpdateMentorshipPayload extends UpdateMentorshipFields {
  mentorshipId: string;
  expectedVersion?: number;
  csrfToken?: string | null;
  signal?: AbortSignal;
}

export interface TransitionStagePayload extends UpdateMentorshipFields {
  mentorshipId: string;
  expectedVersion?: number;
  csrfToken?: string | null;
  signal?: AbortSignal;
}

export interface DeleteQaMentorshipPayload {
  mentorshipId: string;
  companyId?: string;
  csrfToken?: string | null;
  signal?: AbortSignal;
}

/**
 * Obtiene la versión optimista actual de una mentoría hidratada desde PostgreSQL.
 */
export function getMentorshipVersion(
  session: MentorshipSession | null | undefined
): number | undefined {
  if (!session || typeof session !== 'object') return undefined;
  const v = (session as HydratedMentorshipSession).version;
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : undefined;
}

/**
 * Elimina de forma defensiva campos inmutables o propiedad/empresa para que sea
 * exclusivamente el backend quien determine y valide propietario, empresa y clasificación.
 */
function stripImmutableOwnershipFields(
  input: Record<string, unknown>
): Record<string, unknown> {
  const sanitized = { ...input };
  delete sanitized.leaderId;
  delete sanitized.leader_id;
  delete sanitized.companyId;
  delete sanitized.company_id;
  delete sanitized.isTestSession;
  delete sanitized.is_test_session;
  delete sanitized.csrfToken;
  delete sanitized.signal;
  delete sanitized.mentorshipId;
  return sanitized;
}

/**
 * Normaliza y deduplica mensajes salientes conservando orden, IDs y contenido.
 */
export function serializeMessagesForWrite(
  messages: MentorshipMessage[]
): OutgoingMentorshipMessage[] {
  const seen = new Set<string>();
  const result: OutgoingMentorshipMessage[] = [];
  for (const msg of messages || []) {
    if (!msg || typeof msg.id !== 'string' || !msg.id.trim()) continue;
    const id = msg.id.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    if (msg.sender !== 'leader' && msg.sender !== 'lidacta') continue;
    if (typeof msg.text !== 'string' || msg.text.length === 0) continue;
    result.push({
      id,
      sender: msg.sender,
      stage: msg.stage,
      text: msg.text,
      timestamp: msg.timestamp || new Date().toISOString(),
      isLeaderVoiceQuote: Boolean(msg.isLeaderVoiceQuote),
      isError: Boolean((msg as MentorshipMessage & { isError?: boolean }).isError),
    });
  }
  return result;
}

function getApiBaseUrl(): string {
  if (typeof window !== 'undefined' && window.location) {
    return '';
  }
  try {
    if (typeof process !== 'undefined' && process?.env?.API_BASE_URL) {
      return process.env.API_BASE_URL;
    }
  } catch {}
  return 'http://localhost:3000';
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { name?: string };
  return candidate.name === 'AbortError';
}

/**
 * Resuelve el token CSRF reutilizando el mecanismo central de authService
 * (referencia en memoria emitida por /api/v2/auth o cookie lidacta_csrf).
 * Preparado para futuras operaciones de escritura sin duplicar lógica de autenticación.
 */
export function resolveMentorshipCsrfToken(explicitCsrfToken?: string | null): string | null {
  const trimmed = typeof explicitCsrfToken === 'string' ? explicitCsrfToken.trim() : '';
  if (trimmed) return trimmed;
  return readCsrfCookie();
}

/**
 * Construye encabezados estándar para futuras mutaciones autenticadas en /api/v2/mentorships.
 */
export function buildMentorshipWriteHeaders(
  explicitCsrfToken?: string | null
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  const csrfToken = resolveMentorshipCsrfToken(explicitCsrfToken);
  if (csrfToken) {
    headers['X-CSRF-Token'] = csrfToken;
  }
  return headers;
}

function normalizeMessageDto(
  msg: MentorshipMessageDto,
  mentorshipId: string
): MentorshipMessage {
  return {
    id: msg.id,
    sender: msg.sender,
    text: typeof msg.text === 'string' ? msg.text : '',
    timestamp: msg.timestamp,
    stage: msg.stage,
    caseId: mentorshipId,
    mentorshipId,
    ...(msg.isLeaderVoiceQuote ? { isLeaderVoiceQuote: true } : {}),
    ...(msg.isError ? { isError: true } : {}),
  } as MentorshipMessage;
}

/**
 * Normaliza un DTO devuelto por PostgreSQL (/api/v2/mentorships) al modelo MentorshipSession
 * preservando versión optimista, origen y metadatos de aislamiento QA.
 */
export function normalizeMentorshipDtoToSession(
  dto: MentorshipRecordDto
): HydratedMentorshipSession {
  const rawActionPlan =
    dto.actionPlan && typeof dto.actionPlan === 'object' && !Array.isArray(dto.actionPlan)
      ? (dto.actionPlan as Partial<MentorshipActionPlan>)
      : undefined;
  const rawLearnings =
    dto.learnings && typeof dto.learnings === 'object' && !Array.isArray(dto.learnings)
      ? (dto.learnings as Partial<MentorshipLearnings>)
      : undefined;
  const rawReport =
    dto.finalFeedbackReport &&
    typeof dto.finalFeedbackReport === 'object' &&
    !Array.isArray(dto.finalFeedbackReport)
      ? (dto.finalFeedbackReport as unknown as FinalFeedbackReport)
      : undefined;

  const isShared = Boolean(
    rawActionPlan?.shareWithHR ??
      rawActionPlan?.shareActionPlanWithHR ??
      rawActionPlan?.actionPlanShared
  );
  const sharedReflection = (
    rawLearnings?.sharedLearningWithHR ??
    rawLearnings?.sharedReflectionToHR ??
    ''
  ).trim();

  const messages: MentorshipMessage[] = Array.isArray(dto.messages)
    ? dto.messages
        .filter(
          (msg) =>
            msg &&
            typeof msg.id === 'string' &&
            (!msg.caseId || msg.caseId === dto.id) &&
            (!msg.mentorshipId || msg.mentorshipId === dto.id)
        )
        .map((msg) => normalizeMessageDto(msg, dto.id))
    : [];

  const stageHistory: StageHistoryItem[] = Array.isArray(dto.stageHistory)
    ? dto.stageHistory.map((item) => ({
        stage: item.stage,
        stageName: item.stageName,
        enteredAt: item.enteredAt,
        ...(item.completedAt ? { completedAt: item.completedAt } : {}),
        ...(item.durationMinutes !== undefined ? { durationMinutes: item.durationMinutes } : {}),
      }))
    : [];

  const actionPlan: MentorshipActionPlan | undefined = rawActionPlan
    ? {
        what: typeof rawActionPlan.what === 'string' ? rawActionPlan.what : '',
        when: typeof rawActionPlan.when === 'string' ? rawActionPlan.when : '',
        withWhom: typeof rawActionPlan.withWhom === 'string' ? rawActionPlan.withWhom : '',
        how: typeof rawActionPlan.how === 'string' ? rawActionPlan.how : '',
        careReminders:
          typeof rawActionPlan.careReminders === 'string' ? rawActionPlan.careReminders : '',
        ...(rawActionPlan.isCompleted !== undefined || dto.actionPlanCompleted !== undefined
          ? { isCompleted: Boolean(dto.actionPlanCompleted ?? rawActionPlan.isCompleted) }
          : {}),
        ...(dto.actionPlanCompletedAt || rawActionPlan.completedAt
          ? { completedAt: dto.actionPlanCompletedAt ?? rawActionPlan.completedAt }
          : {}),
        ...(rawActionPlan.isCommitmentConfirmed !== undefined
          ? { isCommitmentConfirmed: Boolean(rawActionPlan.isCommitmentConfirmed) }
          : {}),
        ...(rawActionPlan.cleanedAutoGeneratedV1 !== undefined
          ? { cleanedAutoGeneratedV1: Boolean(rawActionPlan.cleanedAutoGeneratedV1) }
          : {}),
        ...(dto.stage5EnteredAt || rawActionPlan.stage5EnteredAt
          ? { stage5EnteredAt: dto.stage5EnteredAt ?? rawActionPlan.stage5EnteredAt }
          : {}),
        ...(rawActionPlan.email48hSent !== undefined
          ? { email48hSent: Boolean(rawActionPlan.email48hSent) }
          : {}),
        ...(rawActionPlan.email48hSentAt ? { email48hSentAt: rawActionPlan.email48hSentAt } : {}),
        ...(rawActionPlan.email5dSent !== undefined
          ? { email5dSent: Boolean(rawActionPlan.email5dSent) }
          : {}),
        ...(rawActionPlan.email5dSentAt ? { email5dSentAt: rawActionPlan.email5dSentAt } : {}),
        ...(rawActionPlan.adminInactivityAlertSent !== undefined
          ? { adminInactivityAlertSent: Boolean(rawActionPlan.adminInactivityAlertSent) }
          : {}),
        ...(rawActionPlan.adminInactivityAlertSentAt
          ? { adminInactivityAlertSentAt: rawActionPlan.adminInactivityAlertSentAt }
          : {}),
        shareWithHR: isShared,
        shareActionPlanWithHR: isShared,
        actionPlanShared: isShared,
      }
    : undefined;

  const learnings: MentorshipLearnings | undefined = rawLearnings
    ? {
        whatHappened: typeof rawLearnings.whatHappened === 'string' ? rawLearnings.whatHappened : '',
        whatWorked: typeof rawLearnings.whatWorked === 'string' ? rawLearnings.whatWorked : '',
        whatDidnt: typeof rawLearnings.whatDidnt === 'string' ? rawLearnings.whatDidnt : '',
        insights: typeof rawLearnings.insights === 'string' ? rawLearnings.insights : '',
        futureAdjustments:
          typeof rawLearnings.futureAdjustments === 'string' ? rawLearnings.futureAdjustments : '',
        ...(sharedReflection
          ? {
              sharedLearningWithHR: sharedReflection,
              sharedReflectionToHR: sharedReflection,
            }
          : {}),
      }
    : undefined;

  return {
    id: dto.id,
    leaderId: dto.leaderId,
    leaderName: dto.leaderName,
    companyId: dto.companyId,
    companyName: dto.companyName,
    ...(dto.leaderArea ? { leaderArea: dto.leaderArea } : {}),
    title: dto.title,
    initialChallenge: dto.initialChallenge,
    currentStage: dto.currentStage,
    stageHistory,
    messages,
    stageReadyToAdvance: dto.stageReadyToAdvance ?? null,
    theme: dto.theme,
    status: dto.status,
    ...(dto.priority ? { priority: dto.priority } : {}),
    startedAt: dto.startedAt,
    lastActiveAt: dto.lastActiveAt,
    ...(dto.completedAt ? { completedAt: dto.completedAt } : {}),
    isTestSession: Boolean(dto.isTestSession),
    ...(dto.testScenarioLabel ? { testScenarioLabel: dto.testScenarioLabel } : {}),
    ...(dto.stage5EnteredAt ? { stage5EnteredAt: dto.stage5EnteredAt } : {}),
    ...(dto.actionPlanExecutionStatus
      ? { actionPlanExecutionStatus: dto.actionPlanExecutionStatus }
      : {}),
    ...(dto.stage6ExecutionVerified !== undefined
      ? { stage6ExecutionVerified: Boolean(dto.stage6ExecutionVerified) }
      : {}),
    ...(dto.finalReportEmailSent !== undefined
      ? { finalReportEmailSent: Boolean(dto.finalReportEmailSent) }
      : {}),
    ...(dto.finalReportEmailSentAt ? { finalReportEmailSentAt: dto.finalReportEmailSentAt } : {}),
    ...(dto.finalReportEmailId ? { finalReportEmailId: dto.finalReportEmailId } : {}),
    ...(dto.finalReportEmailStatus ? { finalReportEmailStatus: dto.finalReportEmailStatus } : {}),
    ...(dto.finalReportEmailError ? { finalReportEmailError: dto.finalReportEmailError } : {}),
    shareActionPlanWithHR: isShared,
    actionPlanShared: isShared,
    ...(sharedReflection
      ? {
          sharedReflectionToHR: sharedReflection,
          sharedLearningWithHR: sharedReflection,
        }
      : {}),
    clarificationAnswers: Array.isArray(dto.clarificationAnswers)
      ? dto.clarificationAnswers.map(String)
      : [],
    identifiedSkills: Array.isArray(dto.identifiedSkills) ? dto.identifiedSkills.map(String) : [],
    skillEntries: Array.isArray(dto.skillEntries) ? dto.skillEntries : [],
    ...(dto.risksAndImpact ? { risksAndImpact: dto.risksAndImpact } : {}),
    ...(dto.leaderContribution ? { leaderContribution: dto.leaderContribution } : {}),
    ...(dto.detectedPatterns ? { detectedPatterns: dto.detectedPatterns } : {}),
    leaderAlternatives: Array.isArray(dto.leaderAlternatives)
      ? dto.leaderAlternatives.map(String)
      : [],
    suggestedAlternatives: Array.isArray(dto.suggestedAlternatives)
      ? dto.suggestedAlternatives.map(String)
      : [],
    ...(dto.chosenAlternative ? { chosenAlternative: dto.chosenAlternative } : {}),
    ...(dto.wantsPractice !== undefined ? { wantsPractice: Boolean(dto.wantsPractice) } : {}),
    ...(dto.practiceFeedback ? { practiceFeedback: dto.practiceFeedback } : {}),
    ...(actionPlan ? { actionPlan } : {}),
    ...(learnings ? { learnings } : {}),
    ...(rawReport ? { finalFeedbackReport: rawReport } : {}),
    ...(typeof dto.version === 'number' ? { version: dto.version } : {}),
    ...(dto.originSource ? { originSource: dto.originSource } : {}),
    ...(dto.actionPlanCompleted !== undefined
      ? { actionPlanCompleted: Boolean(dto.actionPlanCompleted) }
      : {}),
    ...(dto.actionPlanCompletedAt ? { actionPlanCompletedAt: dto.actionPlanCompletedAt } : {}),
  };
}

/**
 * Determina los parámetros GET de hidratación según el rol autenticado:
 * - leader: recupera sus mentorías reales con mensajes (aislado por el backend).
 * - admin: requiere companyId explícito; el backend entrega mensajes solo para sus
 *   sesiones QA propias y mantiene messages: [] en mentorías reales.
 * - hr: permanece bloqueado sin disparar consultas innecesarias.
 */
export function resolveMentorshipHydrationPlan(
  user: { id: string; role: UserRole; companyId: string } | null | undefined,
  explicitCompanyId?: string
): MentorshipHydrationPlan {
  if (!user || !user.id) {
    return { shouldFetch: false, reason: 'unauthenticated' };
  }
  if (user.role === 'hr') {
    return { shouldFetch: false, reason: 'hr_blocked' };
  }
  if (user.role === 'leader') {
    return {
      shouldFetch: true,
      query: { includeMessages: true },
    };
  }
  const targetCompanyId = (explicitCompanyId || user.companyId || '').trim();
  if (!targetCompanyId) {
    return { shouldFetch: false, reason: 'missing_company_id' };
  }
  return {
    shouldFetch: true,
    query: {
      companyId: targetCompanyId,
      includeMessages: true,
    },
  };
}

/**
 * Selecciona el activeMentorshipId seguro después de hidratar desde PostgreSQL.
 */
export function selectActiveMentorshipIdForSession(
  mentorships: MentorshipSession[],
  user: { id: string; role: UserRole } | null | undefined,
  currentActiveId: string | null
): string | null {
  if (!user || mentorships.length === 0) return null;

  if (user.role === 'leader') {
    const ownedReal = mentorships.filter((m) => m.leaderId === user.id && !m.isTestSession);
    if (ownedReal.length === 0) return null;
    if (currentActiveId && ownedReal.some((m) => m.id === currentActiveId)) {
      return currentActiveId;
    }
    const activeNonCompleted = ownedReal.find((m) => m.status !== 'completed');
    return (activeNonCompleted || ownedReal[0]).id;
  }

  if (user.role === 'admin') {
    if (currentActiveId && mentorships.some((m) => m.id === currentActiveId)) {
      return currentActiveId;
    }
    return null;
  }

  return null;
}

function buildQueryString(params: Record<string, string | boolean | undefined>): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '') continue;
    qs.set(key, String(value));
  }
  const encoded = qs.toString();
  return encoded ? `?${encoded}` : '';
}

export const mentorshipService = {
  /**
   * Consulta el listado autorizado de mentorías desde PostgreSQL (/api/v2/mentorships).
   */
  async listMentorships(
    query: MentorshipListQuery = {}
  ): Promise<
    MentorshipServiceResult<{
      mentorships: HydratedMentorshipSession[];
      raw: MentorshipRecordDto[];
    }>
  > {
    const queryString = buildQueryString({
      companyId: query.companyId?.trim(),
      leaderId: query.leaderId?.trim(),
      status: query.status,
      includeMessages: query.includeMessages,
    });

    try {
      const response = await fetch(`${getApiBaseUrl()}/api/v2/mentorships${queryString}`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
        },
        signal: query.signal,
      });

      const json = await response.json().catch(() => ({}));
      if (!response.ok || json?.success !== true || !Array.isArray(json.mentorships)) {
        const errorCode = safeString(json?.error, `HTTP_${response.status}`);
        return {
          success: false,
          statusCode: response.status,
          error: errorCode,
          message: safeString(
            json?.message || json?.error,
            `No se pudieron obtener las mentorías (HTTP ${response.status}).`
          ),
        };
      }

      const raw = json.mentorships as MentorshipRecordDto[];
      const mentorships = raw.map(normalizeMentorshipDtoToSession);
      return {
        success: true,
        statusCode: response.status,
        data: { mentorships, raw },
      };
    } catch (err: unknown) {
      if (isAbortError(err)) {
        return {
          success: false,
          statusCode: 0,
          cancelled: true,
          error: 'ABORTED',
          message: 'La consulta de mentorías fue cancelada.',
        };
      }
      return {
        success: false,
        statusCode: 0,
        error: 'NETWORK_ERROR',
        message: safeString(
          err instanceof Error ? err.message : undefined,
          'No se pudo conectar con el servidor de mentorías.'
        ),
      };
    }
  },

  /**
   * Consulta el detalle autorizado de una mentoría individual desde PostgreSQL.
   */
  async getMentorshipById(
    query: MentorshipDetailQuery
  ): Promise<
    MentorshipServiceResult<{
      mentorship: HydratedMentorshipSession;
      raw: MentorshipRecordDto;
    }>
  > {
    const cleanId = (query.mentorshipId || '').trim();
    if (!cleanId) {
      return {
        success: false,
        statusCode: 400,
        error: 'MENTORSHIP_ID_REQUIRED',
        message: 'El identificador de mentoría es obligatorio.',
      };
    }

    const queryString = buildQueryString({
      id: cleanId,
      companyId: query.companyId?.trim(),
      includeMessages: query.includeMessages,
    });

    try {
      const response = await fetch(`${getApiBaseUrl()}/api/v2/mentorships${queryString}`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
        },
        signal: query.signal,
      });

      const json = await response.json().catch(() => ({}));
      if (
        !response.ok ||
        json?.success !== true ||
        !json.mentorship ||
        typeof json.mentorship !== 'object'
      ) {
        const errorCode = safeString(json?.error, `HTTP_${response.status}`);
        return {
          success: false,
          statusCode: response.status,
          error: errorCode,
          message: safeString(
            json?.message || json?.error,
            `No se pudo obtener la mentoría solicitada (HTTP ${response.status}).`
          ),
        };
      }

      const raw = json.mentorship as MentorshipRecordDto;
      const mentorship = normalizeMentorshipDtoToSession(raw);
      return {
        success: true,
        statusCode: response.status,
        data: { mentorship, raw },
      };
    } catch (err: unknown) {
      if (isAbortError(err)) {
        return {
          success: false,
          statusCode: 0,
          cancelled: true,
          error: 'ABORTED',
          message: 'La consulta de la mentoría fue cancelada.',
        };
      }
      return {
        success: false,
        statusCode: 0,
        error: 'NETWORK_ERROR',
        message: safeString(
          err instanceof Error ? err.message : undefined,
          'No se pudo conectar con el servidor de mentorías.'
        ),
      };
    }
  },

  /**
   * Crea una mentoría (real para líder o QA para administrador autorizado) en PostgreSQL.
   * No envía leaderId ni companyId; el backend asigna propietario y empresa desde la sesión.
   */
  async createMentorship(
    input: CreateMentorshipPayload
  ): Promise<
    MentorshipServiceResult<{
      mentorship: HydratedMentorshipSession;
      raw: MentorshipRecordDto;
    }>
  > {
    const cleanId = (input.id || '').trim();
    if (!cleanId) {
      return {
        success: false,
        statusCode: 400,
        error: 'MENTORSHIP_ID_REQUIRED',
        message: 'El identificador de la mentoría es obligatorio.',
      };
    }

    const body: Record<string, unknown> = {
      id: cleanId,
      title: input.title,
      initialChallenge: input.initialChallenge,
      ...(input.theme !== undefined ? { theme: input.theme } : {}),
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      ...(input.currentStage !== undefined ? { currentStage: input.currentStage } : {}),
      ...(input.stageReadyToAdvance !== undefined
        ? { stageReadyToAdvance: input.stageReadyToAdvance }
        : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.leaderName !== undefined ? { leaderName: input.leaderName } : {}),
      ...(input.companyName !== undefined ? { companyName: input.companyName } : {}),
      ...(input.leaderArea !== undefined ? { leaderArea: input.leaderArea } : {}),
      ...(input.startedAt !== undefined ? { startedAt: input.startedAt } : {}),
      ...(input.lastActiveAt !== undefined ? { lastActiveAt: input.lastActiveAt } : {}),
      ...(input.completedAt !== undefined ? { completedAt: input.completedAt } : {}),
      ...(Array.isArray(input.stageHistory) ? { stageHistory: input.stageHistory } : {}),
      ...(Array.isArray(input.messages)
        ? { messages: serializeMessagesForWrite(input.messages) }
        : {}),
      ...(input.isTestSession === true
        ? {
            isTestSession: true,
            ...(input.testScenarioLabel !== undefined
              ? { testScenarioLabel: input.testScenarioLabel }
              : {}),
            ...(input.identifiedSkills !== undefined
              ? { identifiedSkills: input.identifiedSkills }
              : {}),
            ...(input.skillEntries !== undefined
              ? { skillEntries: input.skillEntries }
              : {}),
            ...(input.chosenAlternative !== undefined
              ? { chosenAlternative: input.chosenAlternative }
              : {}),
            ...(input.actionPlan !== undefined
              ? { actionPlan: input.actionPlan }
              : {}),
            ...(input.actionPlanCompleted !== undefined
              ? { actionPlanCompleted: input.actionPlanCompleted }
              : {}),
            ...(input.actionPlanCompletedAt !== undefined
              ? { actionPlanCompletedAt: input.actionPlanCompletedAt }
              : {}),
            ...(input.actionPlanExecutionStatus !== undefined
              ? { actionPlanExecutionStatus: input.actionPlanExecutionStatus }
              : {}),
            ...(input.learnings !== undefined
              ? { learnings: input.learnings }
              : {}),
          }
        : {}),
    };

    try {
      const response = await fetch(`${getApiBaseUrl()}/api/v2/mentorships`, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: buildMentorshipWriteHeaders(input.csrfToken),
        body: JSON.stringify(body),
        signal: input.signal,
      });

      const json = await response.json().catch(() => ({}));
      if (
        !response.ok ||
        json?.success !== true ||
        !json.mentorship ||
        typeof json.mentorship !== 'object'
      ) {
        const errorCode = safeString(json?.error, `HTTP_${response.status}`);
        return {
          success: false,
          statusCode: response.status,
          error: errorCode,
          message: safeString(
            json?.message || json?.error,
            `No se pudo crear la mentoría en el servidor (HTTP ${response.status}).`
          ),
        };
      }

      const raw = json.mentorship as MentorshipRecordDto;
      const mentorship = normalizeMentorshipDtoToSession(raw);
      return {
        success: true,
        statusCode: response.status,
        data: { mentorship, raw },
      };
    } catch (err: unknown) {
      if (isAbortError(err)) {
        return {
          success: false,
          statusCode: 0,
          cancelled: true,
          error: 'ABORTED',
          message: 'La creación de la mentoría fue cancelada.',
        };
      }
      return {
        success: false,
        statusCode: 0,
        error: 'NETWORK_ERROR',
        message: safeString(
          err instanceof Error ? err.message : undefined,
          'No se pudo conectar con el servidor para crear la mentoría.'
        ),
      };
    }
  },

  /**
   * Agrega mensajes de forma idempotente (POST ?action=append_messages) respetando expectedVersion.
   */
  async appendMessages(
    input: AppendMessagesPayload
  ): Promise<
    MentorshipServiceResult<{
      mentorshipId: string;
      version: number;
      appendedMessages: MentorshipMessage[];
      allMessages: MentorshipMessage[];
    }>
  > {
    const cleanId = (input.mentorshipId || '').trim();
    if (!cleanId) {
      return {
        success: false,
        statusCode: 400,
        error: 'MENTORSHIP_ID_REQUIRED',
        message: 'El identificador de la mentoría es obligatorio.',
      };
    }

    const outgoingMessages = serializeMessagesForWrite(input.messages);
    if (outgoingMessages.length === 0) {
      return {
        success: false,
        statusCode: 400,
        error: 'MESSAGES_REQUIRED',
        message: 'No hay mensajes válidos para guardar.',
      };
    }

    const queryString = buildQueryString({
      action: 'append_messages',
      id: cleanId,
    });

    const body: Record<string, unknown> = {
      mentorshipId: cleanId,
      messages: outgoingMessages,
      ...(typeof input.expectedVersion === 'number'
        ? { expectedVersion: input.expectedVersion }
        : {}),
      ...(input.lastActiveAt ? { lastActiveAt: input.lastActiveAt } : {}),
    };

    try {
      const response = await fetch(`${getApiBaseUrl()}/api/v2/mentorships${queryString}`, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: buildMentorshipWriteHeaders(input.csrfToken),
        body: JSON.stringify(body),
        signal: input.signal,
      });

      const json = await response.json().catch(() => ({}));
      if (
        !response.ok ||
        json?.success !== true ||
        !Array.isArray(json.allMessages) ||
        typeof json.version !== 'number'
      ) {
        const errorCode = safeString(json?.error, `HTTP_${response.status}`);
        return {
          success: false,
          statusCode: response.status,
          error: errorCode,
          message: safeString(
            json?.message || json?.error,
            `No se pudieron guardar los mensajes (HTTP ${response.status}).`
          ),
        };
      }

      const appendedMessages = (
        Array.isArray(json.appendedMessages) ? json.appendedMessages : []
      ).map((msg: MentorshipMessageDto) => normalizeMessageDto(msg, cleanId));
      const allMessages = (json.allMessages as MentorshipMessageDto[]).map((msg) =>
        normalizeMessageDto(msg, cleanId)
      );

      return {
        success: true,
        statusCode: response.status,
        data: {
          mentorshipId: cleanId,
          version: Number(json.version),
          appendedMessages,
          allMessages,
        },
      };
    } catch (err: unknown) {
      if (isAbortError(err)) {
        return {
          success: false,
          statusCode: 0,
          cancelled: true,
          error: 'ABORTED',
          message: 'El guardado de mensajes fue cancelado.',
        };
      }
      return {
        success: false,
        statusCode: 0,
        error: 'NETWORK_ERROR',
        message: safeString(
          err instanceof Error ? err.message : undefined,
          'No se pudo conectar con el servidor para guardar los mensajes.'
        ),
      };
    }
  },

  /**
   * Actualiza parcialmente una mentoría existente (PATCH /api/v2/mentorships?id=<id>)
   * preservando campos no enviados y validando expectedVersion.
   */
  async updateMentorship(
    input: UpdateMentorshipPayload
  ): Promise<
    MentorshipServiceResult<{
      mentorship: HydratedMentorshipSession;
      raw: MentorshipRecordDto;
    }>
  > {
    const cleanId = (input.mentorshipId || '').trim();
    if (!cleanId) {
      return {
        success: false,
        statusCode: 400,
        error: 'MENTORSHIP_ID_REQUIRED',
        message: 'El identificador de la mentoría es obligatorio.',
      };
    }

    const sanitized = stripImmutableOwnershipFields(
      input as unknown as Record<string, unknown>
    );
    if (Array.isArray(input.messagesToAppend)) {
      sanitized.messagesToAppend = serializeMessagesForWrite(input.messagesToAppend);
    }
    const body: Record<string, unknown> = {
      mentorshipId: cleanId,
      ...sanitized,
      ...(typeof input.expectedVersion === 'number'
        ? { expectedVersion: input.expectedVersion }
        : {}),
    };

    const queryString = buildQueryString({ id: cleanId });

    try {
      const response = await fetch(`${getApiBaseUrl()}/api/v2/mentorships${queryString}`, {
        method: 'PATCH',
        credentials: 'include',
        cache: 'no-store',
        headers: buildMentorshipWriteHeaders(input.csrfToken),
        body: JSON.stringify(body),
        signal: input.signal,
      });

      const json = await response.json().catch(() => ({}));
      if (
        !response.ok ||
        json?.success !== true ||
        !json.mentorship ||
        typeof json.mentorship !== 'object'
      ) {
        const errorCode = safeString(json?.error, `HTTP_${response.status}`);
        return {
          success: false,
          statusCode: response.status,
          error: errorCode,
          message: safeString(
            json?.message || json?.error,
            `No se pudo actualizar la mentoría (HTTP ${response.status}).`
          ),
        };
      }

      const raw = json.mentorship as MentorshipRecordDto;
      const mentorship = normalizeMentorshipDtoToSession(raw);
      return {
        success: true,
        statusCode: response.status,
        data: { mentorship, raw },
      };
    } catch (err: unknown) {
      if (isAbortError(err)) {
        return {
          success: false,
          statusCode: 0,
          cancelled: true,
          error: 'ABORTED',
          message: 'La actualización de la mentoría fue cancelada.',
        };
      }
      return {
        success: false,
        statusCode: 0,
        error: 'NETWORK_ERROR',
        message: safeString(
          err instanceof Error ? err.message : undefined,
          'No se pudo conectar con el servidor para actualizar la mentoría.'
        ),
      };
    }
  },

  /**
   * Ejecuta una transición de etapa (POST ?action=transition_stage&id=<id>)
   * respetando expectedVersion y devolviendo la mentoría confirmada.
   */
  async transitionStage(
    input: TransitionStagePayload
  ): Promise<
    MentorshipServiceResult<{
      mentorship: HydratedMentorshipSession;
      raw: MentorshipRecordDto;
    }>
  > {
    const cleanId = (input.mentorshipId || '').trim();
    if (!cleanId) {
      return {
        success: false,
        statusCode: 400,
        error: 'MENTORSHIP_ID_REQUIRED',
        message: 'El identificador de la mentoría es obligatorio.',
      };
    }

    const sanitized = stripImmutableOwnershipFields(
      input as unknown as Record<string, unknown>
    );
    if (Array.isArray(input.messagesToAppend)) {
      sanitized.messagesToAppend = serializeMessagesForWrite(input.messagesToAppend);
    }
    const body: Record<string, unknown> = {
      mentorshipId: cleanId,
      ...sanitized,
      ...(typeof input.expectedVersion === 'number'
        ? { expectedVersion: input.expectedVersion }
        : {}),
    };

    const queryString = buildQueryString({
      action: 'transition_stage',
      id: cleanId,
    });

    try {
      const response = await fetch(`${getApiBaseUrl()}/api/v2/mentorships${queryString}`, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: buildMentorshipWriteHeaders(input.csrfToken),
        body: JSON.stringify(body),
        signal: input.signal,
      });

      const json = await response.json().catch(() => ({}));
      if (
        !response.ok ||
        json?.success !== true ||
        !json.mentorship ||
        typeof json.mentorship !== 'object'
      ) {
        const errorCode = safeString(json?.error, `HTTP_${response.status}`);
        return {
          success: false,
          statusCode: response.status,
          error: errorCode,
          message: safeString(
            json?.message || json?.error,
            `No se pudo completar la transición de etapa (HTTP ${response.status}).`
          ),
        };
      }

      const raw = json.mentorship as MentorshipRecordDto;
      const mentorship = normalizeMentorshipDtoToSession(raw);
      return {
        success: true,
        statusCode: response.status,
        data: { mentorship, raw },
      };
    } catch (err: unknown) {
      if (isAbortError(err)) {
        return {
          success: false,
          statusCode: 0,
          cancelled: true,
          error: 'ABORTED',
          message: 'La transición de etapa fue cancelada.',
        };
      }
      return {
        success: false,
        statusCode: 0,
        error: 'NETWORK_ERROR',
        message: safeString(
          err instanceof Error ? err.message : undefined,
          'No se pudo conectar con el servidor para cambiar de etapa.'
        ),
      };
    }
  },

  /**
   * Elimina individualmente una sesión QA propia del administrador autorizado.
   * Nunca envía parámetros masivos (scope / all).
   */
  async deleteQaMentorship(
    input: DeleteQaMentorshipPayload
  ): Promise<
    MentorshipServiceResult<{
      deleted: true;
      mentorshipId: string;
    }>
  > {
    const cleanId = (input.mentorshipId || '').trim();
    if (!cleanId) {
      return {
        success: false,
        statusCode: 400,
        error: 'MENTORSHIP_ID_REQUIRED',
        message: 'El identificador de la sesión QA es obligatorio.',
      };
    }

    const queryString = buildQueryString({
      id: cleanId,
      companyId: input.companyId?.trim(),
    });

    try {
      const response = await fetch(`${getApiBaseUrl()}/api/v2/mentorships${queryString}`, {
        method: 'DELETE',
        credentials: 'include',
        cache: 'no-store',
        headers: buildMentorshipWriteHeaders(input.csrfToken),
        signal: input.signal,
      });

      const json = await response.json().catch(() => ({}));
      if (!response.ok || json?.success !== true || json?.deleted !== true) {
        const errorCode = safeString(json?.error, `HTTP_${response.status}`);
        return {
          success: false,
          statusCode: response.status,
          error: errorCode,
          message: safeString(
            json?.message || json?.error,
            `No se pudo eliminar la sesión QA (HTTP ${response.status}).`
          ),
        };
      }

      return {
        success: true,
        statusCode: response.status,
        data: {
          deleted: true,
          mentorshipId: cleanId,
        },
      };
    } catch (err: unknown) {
      if (isAbortError(err)) {
        return {
          success: false,
          statusCode: 0,
          cancelled: true,
          error: 'ABORTED',
          message: 'La eliminación de la sesión QA fue cancelada.',
        };
      }
      return {
        success: false,
        statusCode: 0,
        error: 'NETWORK_ERROR',
        message: safeString(
          err instanceof Error ? err.message : undefined,
          'No se pudo conectar con el servidor para eliminar la sesión QA.'
        ),
      };
    }
  },
};
