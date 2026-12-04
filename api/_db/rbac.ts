import { revokeAllUserSessionsTx } from './auth.js';
import type {
  AccountClassification,
  DbActorContext,
  DbHrSummaryRecord,
  DbQueryExecutor,
  DbUser,
  EntityStatus,
  UserRole,
} from './types.js';

export class RbacPolicyError extends Error {
  public readonly statusCode: 400 | 403 | 404 | 409;
  public readonly code: string;

  constructor(
    statusCode: 400 | 403 | 404 | 409,
    code: string,
    message: string
  ) {
    super(message);
    this.name = 'RbacPolicyError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function requireRole(
  actor: DbActorContext,
  allowedRoles: readonly UserRole[]
): void {
  if (!allowedRoles.includes(actor.role)) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_ROLE',
      'No cuentas con permisos suficientes para esta operacion.'
    );
  }
}

/**
 * Resuelve la empresa objetivo sin confiar en controles de interfaz ni hacer
 * fallback a empresas predeterminadas como comp_nexus.
 * - leader y hr quedan estrictamente confinados a su companyId autenticado.
 * - admin debe especificar explicitamente la empresa cuando consulta un recurso acotado.
 */
export function resolveScopedCompanyId(
  actor: DbActorContext,
  requestedCompanyId?: string | null
): string {
  const cleanRequested = requestedCompanyId?.trim() || null;

  if (actor.role === 'leader' || actor.role === 'hr') {
    if (cleanRequested && cleanRequested !== actor.companyId) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_CROSS_COMPANY',
        'No esta permitido consultar ni modificar informacion de otra empresa.'
      );
    }
    return actor.companyId;
  }

  if (!cleanRequested) {
    throw new RbacPolicyError(
      400,
      'COMPANY_ID_REQUIRED',
      'Debe especificarse explicitamente el companyId objetivo.'
    );
  }

  return cleanRequested;
}

export interface SafeUserDirectoryDto {
  id: string;
  companyId: string;
  role: UserRole;
  email: string;
  name: string;
  status: EntityStatus;
  accountClassification: AccountClassification;
  position: string | null;
  area: string | null;
  isProfileCompleted: boolean;
}

interface UserDirectoryRow {
  id: string;
  company_id: string;
  role: UserRole;
  email: string;
  name: string;
  status: EntityStatus;
  account_classification: AccountClassification;
  position: string | null;
  area: string | null;
  is_profile_completed: boolean;
}

function mapSafeUserDto(row: UserDirectoryRow): SafeUserDirectoryDto {
  return {
    id: row.id,
    companyId: row.company_id,
    role: row.role,
    email: row.email,
    name: row.name,
    status: row.status,
    accountClassification: row.account_classification,
    position: row.position,
    area: row.area,
    isProfileCompleted: row.is_profile_completed,
  };
}

/**
 * Lista usuarios respetando estrictamente aislamiento empresarial y proyeccion
 * segura de columnas (nunca retorna password_hash ni birth_date/whatsapp a RH).
 */
export async function listUsersForActorTx(
  executor: DbQueryExecutor,
  actor: DbActorContext,
  requestedCompanyId?: string | null
): Promise<SafeUserDirectoryDto[]> {
  const companyId = resolveScopedCompanyId(actor, requestedCompanyId);

  if (actor.role === 'leader') {
    const res = await executor.query<UserDirectoryRow>(
      `SELECT id, company_id, role, email, name, status,
              account_classification, position, area, is_profile_completed
       FROM users
       WHERE id = $1 AND company_id = $2`,
      [actor.userId, companyId]
    );
    return res.rows.map(mapSafeUserDto);
  }

  const res = await executor.query<UserDirectoryRow>(
    `SELECT id, company_id, role, email, name, status,
            account_classification, position, area, is_profile_completed
     FROM users
     WHERE company_id = $1
     ORDER BY created_at ASC`,
    [companyId]
  );
  return res.rows.map(mapSafeUserDto);
}

/**
 * Desactiva un usuario y revoca todas sus sesiones activas dentro de una misma transaccion.
 */
export async function deactivateUserAndRevokeSessionsTx(
  executor: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    targetUserId: string;
    now?: Date;
  }
): Promise<DbUser> {
  const now = params.now ?? new Date();
  if (params.actor.role === 'leader') {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_USER_DEACTIVATE',
      'Un lider no puede desactivar cuentas.'
    );
  }

  if (params.actor.userId === params.targetUserId) {
    throw new RbacPolicyError(
      409,
      'CANNOT_DEACTIVATE_SELF',
      'No es posible desactivar la propia cuenta desde esta sesion.'
    );
  }

  const targetRes = await executor.query<{
    id: string;
    company_id: string;
    role: UserRole;
    email: string;
    name: string;
    status: EntityStatus;
    account_classification: AccountClassification;
  }>(
    `SELECT id, company_id, role, email, name, status, account_classification
     FROM users
     WHERE id = $1
     FOR UPDATE`,
    [params.targetUserId]
  );

  const target = targetRes.rows[0];
  if (!target) {
    throw new RbacPolicyError(404, 'USER_NOT_FOUND', 'Usuario no encontrado.');
  }

  if (params.actor.role === 'hr') {
    if (target.company_id !== params.actor.companyId) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_CROSS_COMPANY',
        'RH no puede modificar usuarios de otra empresa.'
      );
    }
    if (target.role === 'admin') {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_HR_MODIFY_ADMIN',
        'RH no puede desactivar cuentas administrativas.'
      );
    }
  }

  await executor.query(
    `UPDATE users
     SET status = 'inactive',
         updated_at = $2
     WHERE id = $1`,
    [params.targetUserId, now.toISOString()]
  );

  await revokeAllUserSessionsTx(executor, params.targetUserId, now);

  return {
    id: target.id,
    companyId: target.company_id,
    role: target.role,
    email: target.email,
    name: target.name,
    status: 'inactive',
    accountClassification: target.account_classification,
    updatedAt: now.toISOString(),
  };
}

interface HrSummaryDbRow {
  id: string;
  mentorship_id: string;
  user_id: string;
  company_id: string;
  area_key: string | null;
  mentorship_title: string | null;
  action_plan_summary: Record<string, unknown> | null;
  learning_summary: string | null;
  consent_status: 'active' | 'revoked';
  consent_version: number;
  consented_at: string | Date | null;
  revoked_at: string | Date | null;
  updated_at: string | Date;
}

/**
 * Consulta resúmenes compartidos con RH.
 * - RH solo ve registros de SU empresa con consent_status = 'active'.
 * - Nunca incluye conversaciones, diagnosticos ni reflexiones privadas.
 * - Registra bitacora en hr_access_audit_logs.
 */
export async function listHrSummariesForActorTx(
  executor: DbQueryExecutor,
  actor: DbActorContext,
  requestedCompanyId?: string | null
): Promise<DbHrSummaryRecord[]> {
  const companyId = resolveScopedCompanyId(actor, requestedCompanyId);

  const toIso = (v: string | Date | null): string | null =>
    v === null ? null : v instanceof Date ? v.toISOString() : String(v);

  if (actor.role === 'leader') {
    const res = await executor.query<HrSummaryDbRow>(
      `SELECT id, mentorship_id, user_id, company_id, area_key, mentorship_title,
              action_plan_summary, learning_summary, consent_status, consent_version,
              consented_at, revoked_at, updated_at
       FROM mentorship_hr_summaries
       WHERE user_id = $1 AND company_id = $2
       ORDER BY updated_at DESC`,
      [actor.userId, companyId]
    );

    return res.rows.map((r) => ({
      id: r.id,
      mentorshipId: r.mentorship_id,
      userId: r.user_id,
      companyId: r.company_id,
      areaKey: r.area_key,
      mentorshipTitle: r.mentorship_title,
      actionPlanSummary: r.action_plan_summary,
      learningSummary: r.learning_summary,
      consentStatus: r.consent_status,
      consentVersion: r.consent_version,
      consentedAt: toIso(r.consented_at),
      revokedAt: toIso(r.revoked_at),
      updatedAt: toIso(r.updated_at) ?? new Date().toISOString(),
    }));
  }

  const res = await executor.query<HrSummaryDbRow>(
    `SELECT id, mentorship_id, user_id, company_id, area_key, mentorship_title,
            action_plan_summary, learning_summary, consent_status, consent_version,
            consented_at, revoked_at, updated_at
     FROM mentorship_hr_summaries
     WHERE company_id = $1 AND consent_status = 'active'
     ORDER BY updated_at DESC`,
    [companyId]
  );

  await executor.query(
    `INSERT INTO hr_access_audit_logs (
       actor_user_id,
       company_id,
       action
     ) VALUES ($1, $2, 'view_summaries')`,
    [actor.userId, actor.companyId]
  );

  return res.rows.map((r) => ({
    id: r.id,
    mentorshipId: r.mentorship_id,
    userId: r.user_id,
    companyId: r.company_id,
    areaKey: r.area_key,
    mentorshipTitle: r.mentorship_title,
    actionPlanSummary: r.action_plan_summary,
    learningSummary: r.learning_summary,
    consentStatus: r.consent_status,
    consentVersion: r.consent_version,
    consentedAt: toIso(r.consented_at),
    revokedAt: toIso(r.revoked_at),
    updatedAt: toIso(r.updated_at) ?? new Date().toISOString(),
  }));
}
