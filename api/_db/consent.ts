import type {
  ConsentPurpose,
  DbActorContext,
  DbHrSummaryRecord,
  DbPersonalConsentRecord,
  DbQueryExecutor,
  HrConsentStatus,
  PersonalConsentPurpose,
  PersonalConsentStatus,
} from './types.js';

export const ALLOWED_HR_SUMMARY_SYNC_FIELDS = [
  'mentorshipTitle',
  'areaKey',
  'actionPlanSummary',
  'learningSummary',
] as const;

export type AllowedHrSummarySyncField =
  (typeof ALLOWED_HR_SUMMARY_SYNC_FIELDS)[number];

export const ALLOWED_PERSONAL_CONSENT_PURPOSES = [
  'whatsapp_contact',
  'birthday_greetings',
] as const;

export const ALLOWED_PERSONAL_PROFILE_FIELDS = ['birthDate', 'whatsapp'] as const;

export const FORBIDDEN_PRIVATE_MENTORSHIP_FIELDS = new Set<string>([
  'messages',
  'conversation',
  'conversationHistory',
  'history',
  'clarificationAnswers',
  'clarifications',
  'diagnostics',
  'diagnostic',
  'alternatives',
  'practice',
  'practiceFeedback',
  'privateReflections',
  'reflections',
  'finalReport',
  'stage7Report',
  'stages',
  'password',
  'passwordHash',
  'birthDate',
  'whatsapp',
  'consentStatus',
  'consentVersion',
  'consentedAt',
  'revokedAt',
]);

export interface HrSummarySyncPayload {
  mentorshipTitle?: string | null;
  areaKey?: string | null;
  actionPlanSummary?: Record<string, unknown> | null;
  learningSummary?: string | null;
}

export interface PersonalDataSyncPayload {
  birthDate?: string | null;
  whatsapp?: string | null;
}

export class ConsentPolicyError extends Error {
  public readonly statusCode: 400 | 403 | 409;
  public readonly code: string;
  public readonly authoritativeState?: {
    consentStatus: HrConsentStatus | PersonalConsentStatus | 'not_granted';
    consentVersion: number;
  };

  constructor(
    statusCode: 400 | 403 | 409,
    code: string,
    message: string,
    authoritativeState?: {
      consentStatus: HrConsentStatus | PersonalConsentStatus | 'not_granted';
      consentVersion: number;
    }
  ) {
    super(message);
    this.name = 'ConsentPolicyError';
    this.statusCode = statusCode;
    this.code = code;
    this.authoritativeState = authoritativeState;
  }
}

export type VersionDecision =
  | {
      allowed: true;
      statusCode: 200;
      code: 'OK';
      message: string;
      authoritativeStatus: HrConsentStatus | PersonalConsentStatus;
      authoritativeVersion: number;
    }
  | {
      allowed: false;
      statusCode: 409;
      code:
        | 'CONSENT_NOT_GRANTED'
        | 'CONSENT_REVOKED'
        | 'INVALID_CONSENT_VERSION'
        | 'STALE_CONSENT_VERSION'
        | 'AHEAD_CONSENT_VERSION';
      message: string;
      authoritativeStatus: HrConsentStatus | PersonalConsentStatus | 'not_granted';
      authoritativeVersion: number;
    };


/**
 * El lider propietario autenticado es el unico autorizado para otorgar, revocar
 * o sincronizar sus propios consentimientos. Admin y RH reciben 403 Forbidden.
 */
export function assertConsentOwner(
  actor: DbActorContext,
  targetUserId: string,
  targetCompanyId: string
): void {
  if (actor.userId !== targetUserId || actor.companyId !== targetCompanyId) {
    throw new ConsentPolicyError(
      403,
      'FORBIDDEN_CONSENT_OWNER_ONLY',
      'Solo la persona titular autenticada puede gestionar o sincronizar su consentimiento.'
    );
  }
}

export function assertLeaderConsentRole(actor: DbActorContext): void {
  if (actor.role !== 'leader') {
    throw new ConsentPolicyError(
      403,
      'FORBIDDEN_CONSENT_OWNER_ONLY',
      'Solo un perfil de lider autenticado puede gestionar o sincronizar el consentimiento hacia RH.'
    );
  }
}

/**
 * RH nunca tiene acceso a datos personales opcionales (birth_date / whatsapp)
 * ni a su configuracion de consentimiento.
 */
export function assertCanReadPersonalData(
  actor: DbActorContext,
  targetUserId: string,
  purpose: PersonalConsentPurpose,
  consentRecord: Pick<DbPersonalConsentRecord, 'status' | 'purpose'> | null
): void {
  if (actor.role === 'hr') {
    throw new ConsentPolicyError(
      403,
      'FORBIDDEN_HR_PERSONAL_DATA',
      'Los perfiles de Recursos Humanos no tienen acceso a datos personales de contacto ni cumpleanos.'
    );
  }

  if (actor.userId === targetUserId) {
    return;
  }

  if (
    actor.role === 'admin' &&
    consentRecord &&
    consentRecord.purpose === purpose &&
    consentRecord.status === 'granted'
  ) {
    return;
  }

  throw new ConsentPolicyError(
    403,
    'FORBIDDEN_PERSONAL_DATA_CONSENT_REQUIRED',
    'No existe autorizacion vigente para acceder al dato personal solicitado.'
  );
}

/**
 * Valida estrictamente que la sincronizacion hacia mentorship_hr_summaries
 * incluya unicamente los campos explicitos permitidos. Rechaza campos privados
 * o abiertos con 403 Forbidden.
 */
export function sanitizeHrSummarySyncPayload(
  rawPayload: unknown
): HrSummarySyncPayload {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    throw new ConsentPolicyError(
      400,
      'INVALID_SYNC_PAYLOAD',
      'El cuerpo de sincronizacion de resumen RH debe ser un objeto valido.'
    );
  }

  const input = rawPayload as Record<string, unknown>;
  const allowedSet = new Set<string>(ALLOWED_HR_SUMMARY_SYNC_FIELDS);

  for (const key of Object.keys(input)) {
    if (FORBIDDEN_PRIVATE_MENTORSHIP_FIELDS.has(key) || !allowedSet.has(key)) {
      throw new ConsentPolicyError(
        403,
        'FORBIDDEN_SYNC_FIELD',
        `El campo "${key}" no esta autorizado para sincronizacion hacia RH.`
      );
    }
  }

  const sanitized: HrSummarySyncPayload = {};
  if ('mentorshipTitle' in input) {
    sanitized.mentorshipTitle =
      input.mentorshipTitle === null || input.mentorshipTitle === undefined
        ? null
        : String(input.mentorshipTitle);
  }
  if ('areaKey' in input) {
    sanitized.areaKey =
      input.areaKey === null || input.areaKey === undefined
        ? null
        : String(input.areaKey);
  }
  if ('actionPlanSummary' in input) {
    if (
      input.actionPlanSummary !== null &&
      input.actionPlanSummary !== undefined &&
      (typeof input.actionPlanSummary !== 'object' ||
        Array.isArray(input.actionPlanSummary))
    ) {
      throw new ConsentPolicyError(
        400,
        'INVALID_ACTION_PLAN_SUMMARY',
        'actionPlanSummary debe ser un objeto JSON o null.'
      );
    }
    sanitized.actionPlanSummary =
      (input.actionPlanSummary as Record<string, unknown> | null | undefined) ??
      null;
  }
  if ('learningSummary' in input) {
    sanitized.learningSummary =
      input.learningSummary === null || input.learningSummary === undefined
        ? null
        : String(input.learningSummary);
  }

  return sanitized;
}

const STRICT_ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

export function assertValidBirthDate(
  rawValue: unknown,
  now: Date = new Date()
): string | null {
  if (rawValue === null) {
    return null;
  }
  if (typeof rawValue !== 'string' || !STRICT_ISO_DATE_REGEX.test(rawValue)) {
    throw new ConsentPolicyError(
      400,
      'INVALID_BIRTH_DATE',
      'La fecha de nacimiento debe tener formato estricto YYYY-MM-DD.'
    );
  }

  const match = STRICT_ISO_DATE_REGEX.exec(rawValue)!;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) {
    throw new ConsentPolicyError(
      400,
      'INVALID_BIRTH_DATE',
      'La fecha de nacimiento no corresponde a una fecha valida del calendario.'
    );
  }

  const parsed = new Date(Date.UTC(year, month - 1, day));
  parsed.setUTCFullYear(year);
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    throw new ConsentPolicyError(
      400,
      'INVALID_BIRTH_DATE',
      'La fecha de nacimiento no existe en el calendario.'
    );
  }

  const todayIso = now.toISOString().slice(0, 10);
  if (rawValue > todayIso) {
    throw new ConsentPolicyError(
      400,
      'INVALID_BIRTH_DATE',
      'La fecha de nacimiento no puede ser futura.'
    );
  }

  return rawValue;
}

/**
 * Lista explicita de campos permitidos para actualizacion de datos personales opcionales.
 * Cuando se indica `purpose`, restringe estrictamente al campo asociado a ese proposito.
 */
export function sanitizePersonalDataSyncPayload(
  rawPayload: unknown,
  purpose?: PersonalConsentPurpose,
  now: Date = new Date()
): PersonalDataSyncPayload {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    throw new ConsentPolicyError(
      400,
      'INVALID_PERSONAL_PAYLOAD',
      'El cuerpo de datos personales debe ser un objeto valido.'
    );
  }

  const input = rawPayload as Record<string, unknown>;
  const allowedFields: readonly string[] =
    purpose === 'whatsapp_contact'
      ? ['whatsapp']
      : purpose === 'birthday_greetings'
        ? ['birthDate']
        : ALLOWED_PERSONAL_PROFILE_FIELDS;
  const allowedSet = new Set<string>(allowedFields);
  const keys = Object.keys(input);

  for (const key of keys) {
    if (!allowedSet.has(key)) {
      throw new ConsentPolicyError(
        403,
        'FORBIDDEN_PERSONAL_FIELD',
        `El campo "${key}" no esta autorizado en la actualizacion de datos personales.`
      );
    }
  }

  if (keys.length === 0) {
    throw new ConsentPolicyError(
      400,
      'INVALID_PERSONAL_PAYLOAD',
      'Debe incluirse al menos un campo valido para actualizar.'
    );
  }

  const sanitized: PersonalDataSyncPayload = {};
  if ('birthDate' in input && input.birthDate !== undefined) {
    sanitized.birthDate = assertValidBirthDate(input.birthDate, now);
  }
  if ('whatsapp' in input && input.whatsapp !== undefined) {
    if (input.whatsapp !== null && typeof input.whatsapp !== 'string') {
      throw new ConsentPolicyError(
        400,
        'INVALID_PERSONAL_PAYLOAD',
        'El campo whatsapp debe ser texto valido o null.'
      );
    }
    sanitized.whatsapp = input.whatsapp === null ? null : input.whatsapp;
  }

  if (!('birthDate' in sanitized) && !('whatsapp' in sanitized)) {
    throw new ConsentPolicyError(
      400,
      'INVALID_PERSONAL_PAYLOAD',
      'Debe incluirse al menos un campo valido para actualizar.'
    );
  }

  return sanitized;
}

/**
 * Reglas exactas de comparacion de versiones de consentimiento RH:
 * - Revocado -> rechazar siempre (409)
 * - No otorgado -> rechazar siempre (409)
 * - clientVersion < serverVersion -> rechazar por desactualizado (409)
 * - clientVersion > serverVersion -> rechazar por version invalida (409)
 * - status === 'active' && clientVersion === serverVersion -> permitir (200)
 */
export function evaluateHrSummarySyncVersion(
  serverRecord: Pick<DbHrSummaryRecord, 'consentStatus' | 'consentVersion'> | null,
  clientConsentVersion: number
): VersionDecision {
  if (!serverRecord) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'CONSENT_NOT_GRANTED',
      message:
        'No existe consentimiento activo para compartir esta mentoria con RH.',
      authoritativeStatus: 'not_granted',
      authoritativeVersion: 0,
    };
  }

  if (serverRecord.consentStatus === 'revoked') {
    return {
      allowed: false,
      statusCode: 409,
      code: 'CONSENT_REVOKED',
      message:
        'El consentimiento fue revocado; la sincronizacion no puede reactivarlo.',
      authoritativeStatus: 'revoked',
      authoritativeVersion: serverRecord.consentVersion,
    };
  }

  if (!Number.isInteger(clientConsentVersion) || clientConsentVersion < 1) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'INVALID_CONSENT_VERSION',
      message: 'La version de consentimiento del cliente no es valida.',
      authoritativeStatus: serverRecord.consentStatus,
      authoritativeVersion: serverRecord.consentVersion,
    };
  }

  if (clientConsentVersion < serverRecord.consentVersion) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'STALE_CONSENT_VERSION',
      message:
        'La copia del cliente esta desactualizada respecto a la version vigente en el servidor.',
      authoritativeStatus: serverRecord.consentStatus,
      authoritativeVersion: serverRecord.consentVersion,
    };
  }

  if (clientConsentVersion > serverRecord.consentVersion) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'AHEAD_CONSENT_VERSION',
      message:
        'La version de consentimiento enviada por el cliente supera la version emitida por el servidor.',
      authoritativeStatus: serverRecord.consentStatus,
      authoritativeVersion: serverRecord.consentVersion,
    };
  }

  return {
    allowed: true,
    statusCode: 200,
    code: 'OK',
    message: 'Sincronizacion autorizada.',
    authoritativeStatus: serverRecord.consentStatus,
    authoritativeVersion: serverRecord.consentVersion,
  };
}

export function evaluatePersonalConsentSyncVersion(
  serverRecord: Pick<DbPersonalConsentRecord, 'status' | 'consentVersion'> | null,
  clientConsentVersion: number
): VersionDecision {
  if (!serverRecord || serverRecord.status === 'not_requested') {
    return {
      allowed: false,
      statusCode: 409,
      code: 'CONSENT_NOT_GRANTED',
      message: 'El consentimiento personal aun no ha sido otorgado.',
      authoritativeStatus: serverRecord?.status ?? 'not_requested',
      authoritativeVersion: serverRecord?.consentVersion ?? 0,
    };
  }

  if (serverRecord.status === 'revoked') {
    return {
      allowed: false,
      statusCode: 409,
      code: 'CONSENT_REVOKED',
      message:
        'El consentimiento personal fue revocado; la sincronizacion no puede reactivarlo.',
      authoritativeStatus: 'revoked',
      authoritativeVersion: serverRecord.consentVersion,
    };
  }

  if (!Number.isInteger(clientConsentVersion) || clientConsentVersion < 1) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'INVALID_CONSENT_VERSION',
      message: 'La version de consentimiento del cliente no es valida.',
      authoritativeStatus: serverRecord.status,
      authoritativeVersion: serverRecord.consentVersion,
    };
  }

  if (clientConsentVersion < serverRecord.consentVersion) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'STALE_CONSENT_VERSION',
      message: 'Version de consentimiento desactualizada.',
      authoritativeStatus: serverRecord.status,
      authoritativeVersion: serverRecord.consentVersion,
    };
  }

  if (clientConsentVersion > serverRecord.consentVersion) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'AHEAD_CONSENT_VERSION',
      message: 'Version de consentimiento no reconocida por el servidor.',
      authoritativeStatus: serverRecord.status,
      authoritativeVersion: serverRecord.consentVersion,
    };
  }

  return {
    allowed: true,
    statusCode: 200,
    code: 'OK',
    message: 'Sincronizacion personal autorizada.',
    authoritativeStatus: serverRecord.status,
    authoritativeVersion: serverRecord.consentVersion,
  };
}

interface HrSummaryRow {
  mentorship_id: string;
  user_id: string;
  company_id: string;
  area_key: string | null;
  mentorship_title: string | null;
  action_plan_summary: Record<string, unknown> | null;
  learning_summary: string | null;
  consent_status: HrConsentStatus;
  consent_version: number;
  consented_at: string | Date | null;
  revoked_at: string | Date | null;
  updated_at: string | Date;
}

function mapHrSummaryRow(row: HrSummaryRow): DbHrSummaryRecord {
  const toIso = (v: string | Date | null): string | null =>
    v === null ? null : v instanceof Date ? v.toISOString() : String(v);
  return {
    mentorshipId: row.mentorship_id,
    userId: row.user_id,
    companyId: row.company_id,
    areaKey: row.area_key,
    mentorshipTitle: row.mentorship_title,
    actionPlanSummary: row.action_plan_summary,
    learningSummary: row.learning_summary,
    consentStatus: row.consent_status,
    consentVersion: row.consent_version,
    consentedAt: toIso(row.consented_at),
    revokedAt: toIso(row.revoked_at),
    updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
  };
}

async function logConsentEventTx(
  executor: DbQueryExecutor,
  params: {
    userId: string;
    purpose: ConsentPurpose;
    action: 'granted' | 'revoked';
    consentVersion: number;
    legalNoticeVersion?: string | null;
    source: string;
  }
): Promise<void> {
  await executor.query(
    `INSERT INTO user_consent_events (
       user_id,
       purpose,
       action,
       consent_version,
       legal_notice_version,
       source
     ) VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      params.userId,
      params.purpose,
      params.action,
      params.consentVersion,
      params.legalNoticeVersion ?? null,
      params.source,
    ]
  );
}

/**
 * Accion explicita de otorgar consentimiento RH (genera version en servidor).
 */
export async function grantHrSummaryConsentTx(
  executor: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    mentorshipId: string;
    source?: string;
  }
): Promise<DbHrSummaryRecord> {
  assertLeaderConsentRole(params.actor);

  const existingRes = await executor.query<HrSummaryRow>(
    `SELECT * FROM mentorship_hr_summaries WHERE mentorship_id = $1 FOR UPDATE`,
    [params.mentorshipId]
  );
  const existing = existingRes.rows[0];

  if (existing) {
    assertConsentOwner(params.actor, existing.user_id, existing.company_id);
  }

  const nextVersion = existing ? existing.consent_version + 1 : 1;

  const upsertRes = await executor.query<HrSummaryRow>(
    `INSERT INTO mentorship_hr_summaries (
       mentorship_id,
       user_id,
       company_id,
       consent_status,
       consent_version,
       consented_at,
       revoked_at,
       updated_at
     ) VALUES ($1, $2, $3, 'active', $4, NOW(), NULL, NOW())
     ON CONFLICT (mentorship_id) DO UPDATE
       SET consent_status = 'active',
           consent_version = $4,
           consented_at = NOW(),
           revoked_at = NULL,
           updated_at = NOW()
     RETURNING *`,
    [
      params.mentorshipId,
      params.actor.userId,
      params.actor.companyId,
      nextVersion,
    ]
  );

  await logConsentEventTx(executor, {
    userId: params.actor.userId,
    purpose: 'hr_mentorship_sharing',
    action: 'granted',
    consentVersion: nextVersion,
    source: params.source ?? 'explicit_leader_grant',
  });

  return mapHrSummaryRow(upsertRes.rows[0]);
}

/**
 * Accion explicita de revocar consentimiento RH: limpia contenido compartido
 * e incrementa consent_version de forma monotonica.
 */
export async function revokeHrSummaryConsentTx(
  executor: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    mentorshipId: string;
    source?: string;
  }
): Promise<DbHrSummaryRecord> {
  assertLeaderConsentRole(params.actor);

  const existingRes = await executor.query<HrSummaryRow>(
    `SELECT * FROM mentorship_hr_summaries WHERE mentorship_id = $1 FOR UPDATE`,
    [params.mentorshipId]
  );
  const existing = existingRes.rows[0];

  if (existing) {
    assertConsentOwner(params.actor, existing.user_id, existing.company_id);
  }

  const nextVersion = existing ? existing.consent_version + 1 : 1;

  const upsertRes = await executor.query<HrSummaryRow>(
    `INSERT INTO mentorship_hr_summaries (
       mentorship_id,
       user_id,
       company_id,
       area_key,
       mentorship_title,
       action_plan_summary,
       learning_summary,
       consent_status,
       consent_version,
       revoked_at,
       updated_at
     ) VALUES ($1, $2, $3, NULL, NULL, NULL, NULL, 'revoked', $4, NOW(), NOW())
     ON CONFLICT (mentorship_id) DO UPDATE
       SET area_key = NULL,
           mentorship_title = NULL,
           action_plan_summary = NULL,
           learning_summary = NULL,
           consent_status = 'revoked',
           consent_version = $4,
           revoked_at = NOW(),
           updated_at = NOW()
     RETURNING *`,
    [
      params.mentorshipId,
      params.actor.userId,
      params.actor.companyId,
      nextVersion,
    ]
  );

  await logConsentEventTx(executor, {
    userId: params.actor.userId,
    purpose: 'hr_mentorship_sharing',
    action: 'revoked',
    consentVersion: nextVersion,
    source: params.source ?? 'explicit_leader_revoke',
  });

  return mapHrSummaryRow(upsertRes.rows[0]);
}

/**
 * Sincronizacion de contenido autorizado hacia mentorship_hr_summaries.
 * Nunca crea ni reactiva consentimientos; valida titularidad, lista explicita
 * de campos permitidos y version exacta en el servidor.
 */
export async function syncAuthorizedHrSummaryTx(
  executor: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    mentorshipId: string;
    clientConsentVersion: number;
    payload: unknown;
  }
): Promise<DbHrSummaryRecord> {
  assertLeaderConsentRole(params.actor);
  const sanitized = sanitizeHrSummarySyncPayload(params.payload);

  const existingRes = await executor.query<HrSummaryRow>(
    `SELECT * FROM mentorship_hr_summaries WHERE mentorship_id = $1 FOR UPDATE`,
    [params.mentorshipId]
  );
  const existing = existingRes.rows[0]
    ? mapHrSummaryRow(existingRes.rows[0])
    : null;

  if (existing) {
    assertConsentOwner(params.actor, existing.userId, existing.companyId);
  }

  const decision = evaluateHrSummarySyncVersion(
    existing,
    params.clientConsentVersion
  );
  if (!decision.allowed) {
    throw new ConsentPolicyError(decision.statusCode, decision.code, decision.message, {
      consentStatus: decision.authoritativeStatus,
      consentVersion: decision.authoritativeVersion,
    });
  }

  const hasAreaKey = 'areaKey' in sanitized;
  const hasMentorshipTitle = 'mentorshipTitle' in sanitized;
  const hasActionPlanSummary = 'actionPlanSummary' in sanitized;
  const hasLearningSummary = 'learningSummary' in sanitized;

  const updateRes = await executor.query<HrSummaryRow>(
    `UPDATE mentorship_hr_summaries
     SET area_key = CASE WHEN $2::boolean THEN $3 ELSE area_key END,
         mentorship_title = CASE WHEN $4::boolean THEN $5 ELSE mentorship_title END,
         action_plan_summary = CASE WHEN $6::boolean THEN $7::jsonb ELSE action_plan_summary END,
         learning_summary = CASE WHEN $8::boolean THEN $9 ELSE learning_summary END,
         updated_at = NOW()
     WHERE mentorship_id = $1
       AND consent_status = 'active'
       AND consent_version = $10
     RETURNING *`,
    [
      params.mentorshipId,
      hasAreaKey,
      sanitized.areaKey ?? null,
      hasMentorshipTitle,
      sanitized.mentorshipTitle ?? null,
      hasActionPlanSummary,
      sanitized.actionPlanSummary !== undefined &&
      sanitized.actionPlanSummary !== null
        ? JSON.stringify(sanitized.actionPlanSummary)
        : null,
      hasLearningSummary,
      sanitized.learningSummary ?? null,
      params.clientConsentVersion,
    ]
  );

  if (!updateRes.rows[0]) {
    throw new ConsentPolicyError(
      409,
      'CONCURRENT_CONSENT_CONFLICT',
      'El estado del consentimiento cambio durante la sincronizacion.'
    );
  }

  return mapHrSummaryRow(updateRes.rows[0]);
}

interface PersonalConsentRow {
  user_id: string;
  purpose: PersonalConsentPurpose;
  status: PersonalConsentStatus;
  consent_version: number;
  legal_notice_version: string;
  granted_at: string | Date | null;
  revoked_at: string | Date | null;
  updated_at: string | Date;
}

function mapPersonalConsentRow(
  row: PersonalConsentRow
): DbPersonalConsentRecord {
  const toIso = (v: string | Date | null): string | null =>
    v === null ? null : v instanceof Date ? v.toISOString() : String(v);
  return {
    userId: row.user_id,
    purpose: row.purpose,
    status: row.status,
    consentVersion: row.consent_version,
    legalNoticeVersion: row.legal_notice_version,
    grantedAt: toIso(row.granted_at),
    revokedAt: toIso(row.revoked_at),
    updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
  };
}

export async function grantPersonalConsentTx(
  executor: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    targetUserId: string;
    targetCompanyId: string;
    purpose: PersonalConsentPurpose;
    legalNoticeVersion: string;
    source?: string;
  }
): Promise<DbPersonalConsentRecord> {
  assertConsentOwner(params.actor, params.targetUserId, params.targetCompanyId);

  const existingRes = await executor.query<PersonalConsentRow>(
    `SELECT * FROM user_consents WHERE user_id = $1 AND purpose = $2 FOR UPDATE`,
    [params.targetUserId, params.purpose]
  );
  const existing = existingRes.rows[0];
  const nextVersion = existing ? existing.consent_version + 1 : 1;

  const upsertRes = await executor.query<PersonalConsentRow>(
    `INSERT INTO user_consents (
       user_id,
       purpose,
       status,
       consent_version,
       legal_notice_version,
       granted_at,
       revoked_at,
       updated_at
     ) VALUES ($1, $2, 'granted', $3, $4, NOW(), NULL, NOW())
     ON CONFLICT (user_id, purpose) DO UPDATE
       SET status = 'granted',
           consent_version = $3,
           legal_notice_version = $4,
           granted_at = NOW(),
           revoked_at = NULL,
           updated_at = NOW()
     RETURNING *`,
    [params.targetUserId, params.purpose, nextVersion, params.legalNoticeVersion]
  );

  await logConsentEventTx(executor, {
    userId: params.targetUserId,
    purpose: params.purpose,
    action: 'granted',
    consentVersion: nextVersion,
    legalNoticeVersion: params.legalNoticeVersion,
    source: params.source ?? 'explicit_user_grant',
  });

  return mapPersonalConsentRow(upsertRes.rows[0]);
}

export async function revokePersonalConsentTx(
  executor: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    targetUserId: string;
    targetCompanyId: string;
    purpose: PersonalConsentPurpose;
    legalNoticeVersion: string;
    source?: string;
  }
): Promise<DbPersonalConsentRecord> {
  assertConsentOwner(params.actor, params.targetUserId, params.targetCompanyId);

  const existingRes = await executor.query<PersonalConsentRow>(
    `SELECT * FROM user_consents WHERE user_id = $1 AND purpose = $2 FOR UPDATE`,
    [params.targetUserId, params.purpose]
  );
  const existing = existingRes.rows[0];
  const nextVersion = existing ? existing.consent_version + 1 : 1;

  const upsertRes = await executor.query<PersonalConsentRow>(
    `INSERT INTO user_consents (
       user_id,
       purpose,
       status,
       consent_version,
       legal_notice_version,
       revoked_at,
       updated_at
     ) VALUES ($1, $2, 'revoked', $3, $4, NOW(), NOW())
     ON CONFLICT (user_id, purpose) DO UPDATE
       SET status = 'revoked',
           consent_version = $3,
           legal_notice_version = $4,
           revoked_at = NOW(),
           updated_at = NOW()
     RETURNING *`,
    [params.targetUserId, params.purpose, nextVersion, params.legalNoticeVersion]
  );

  await logConsentEventTx(executor, {
    userId: params.targetUserId,
    purpose: params.purpose,
    action: 'revoked',
    consentVersion: nextVersion,
    legalNoticeVersion: params.legalNoticeVersion,
    source: params.source ?? 'explicit_user_revoke',
  });

  return mapPersonalConsentRow(upsertRes.rows[0]);
}

export async function syncAuthorizedPersonalDataTx(
  executor: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    targetUserId: string;
    targetCompanyId: string;
    purpose: PersonalConsentPurpose;
    clientConsentVersion: number;
    payload: unknown;
    now?: Date;
  }
): Promise<void> {
  assertConsentOwner(params.actor, params.targetUserId, params.targetCompanyId);
  if (
    params.purpose !== 'whatsapp_contact' &&
    params.purpose !== 'birthday_greetings'
  ) {
    throw new ConsentPolicyError(
      400,
      'INVALID_PURPOSE',
      'Proposito de consentimiento personal invalido.'
    );
  }

  const sanitized = sanitizePersonalDataSyncPayload(
    params.payload,
    params.purpose,
    params.now ?? new Date()
  );

  const existingRes = await executor.query<PersonalConsentRow>(
    `SELECT * FROM user_consents WHERE user_id = $1 AND purpose = $2 FOR UPDATE`,
    [params.targetUserId, params.purpose]
  );
  const existing = existingRes.rows[0]
    ? mapPersonalConsentRow(existingRes.rows[0])
    : null;

  const decision = evaluatePersonalConsentSyncVersion(
    existing,
    params.clientConsentVersion
  );
  if (!decision.allowed) {
    throw new ConsentPolicyError(decision.statusCode, decision.code, decision.message, {
      consentStatus: decision.authoritativeStatus,
      consentVersion: decision.authoritativeVersion,
    });
  }

  const hasBirthDate =
    params.purpose === 'birthday_greetings' && 'birthDate' in sanitized;
  const hasWhatsapp =
    params.purpose === 'whatsapp_contact' && 'whatsapp' in sanitized;

  await executor.query(
    `UPDATE users
     SET birth_date = CASE WHEN $2::boolean THEN $3::date ELSE birth_date END,
         whatsapp = CASE WHEN $4::boolean THEN $5 ELSE whatsapp END,
         updated_at = NOW()
     WHERE id = $1 AND company_id = $6`,
    [
      params.targetUserId,
      hasBirthDate,
      hasBirthDate ? (sanitized.birthDate ?? null) : null,
      hasWhatsapp,
      hasWhatsapp ? (sanitized.whatsapp ?? null) : null,
      params.targetCompanyId,
    ]
  );
}

