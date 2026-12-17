import { revokeAllUserSessionsTx } from './auth.js';
import {
  enqueueWelcomeEmailTx,
  WELCOME_EVENT_TYPES_BY_ROLE,
  type HrWelcomeEmailEventRecord,
} from './hrWelcomeEmail.js';
import {
  canCreateInvitationOrActivateUser,
  getLockedCompanySeatUsageTx,
  QuotaPolicyError,
} from './quotas.js';
import type {
  AccountClassification,
  DbActorContext,
  DbHrSummaryRecord,
  DbInvitation,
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
  companyName?: string;
  role: UserRole;
  email: string;
  name: string;
  status: EntityStatus;
  accountClassification: AccountClassification;
  position: string | null;
  area: string | null;
  directReports?: number | null;
  avatarUrl?: string | null;
  isProfileCompleted: boolean;
  birthDate?: string | null;
  whatsapp?: string | null;
}

interface UserDirectoryRow {
  id: string;
  company_id: string;
  company_name?: string;
  role: UserRole;
  email: string;
  name: string;
  status: EntityStatus;
  account_classification: AccountClassification;
  position: string | null;
  area: string | null;
  direct_reports?: number | null;
  avatar_url?: string | null;
  is_profile_completed: boolean;
  birth_date?: string | Date | null;
  whatsapp?: string | null;
}

function toBirthDateIso(val: string | Date | null | undefined): string | null | undefined {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (val instanceof Date) return val.toISOString().split('T')[0];
  return String(val).slice(0, 10);
}

function mapSafeUserDto(
  row: UserDirectoryRow,
  actorUserId?: string
): SafeUserDirectoryDto {
  const isSelf = Boolean(actorUserId && row.id === actorUserId);
  const dto: SafeUserDirectoryDto = {
    id: row.id,
    companyId: row.company_id,
    role: row.role,
    email: row.email,
    name: row.name,
    status: row.status,
    accountClassification: row.account_classification,
    position: row.position,
    area: row.area,
    isProfileCompleted: Boolean(row.is_profile_completed),
  };

  if (row.company_name !== undefined) {
    dto.companyName = row.company_name;
  }
  if (row.direct_reports !== undefined) {
    dto.directReports = row.direct_reports;
  }
  if (row.avatar_url !== undefined) {
    dto.avatarUrl = row.avatar_url;
  }
  // Never expose birth_date or whatsapp of other users in directory listing
  if (isSelf) {
    if (row.birth_date !== undefined) {
      dto.birthDate = toBirthDateIso(row.birth_date) ?? null;
    }
    if (row.whatsapp !== undefined) {
      dto.whatsapp = row.whatsapp;
    }
  }

  return dto;
}

/**
 * Lista usuarios respetando estrictamente aislamiento empresarial y proyeccion
 * segura de columnas (nunca retorna password_hash ni birth_date/whatsapp a RH).
 */
export async function listUsersForActorTx(
  executor: DbQueryExecutor,
  actor: DbActorContext,
  requestedCompanyId?: string | null,
  options?: { includeDetails?: boolean }
): Promise<SafeUserDirectoryDto[]> {
  const cleanRequested = requestedCompanyId?.trim() || null;

  if (options?.includeDetails || (actor.role === 'admin' && !cleanRequested)) {
    if (actor.role === 'leader') {
      const res = await executor.query<UserDirectoryRow>(
        `SELECT u.id, u.company_id, c.name AS company_name, u.role, u.email, u.name, u.status,
                u.account_classification, u.position, u.area, u.direct_reports, u.avatar_url,
                u.is_profile_completed, u.birth_date, u.whatsapp
         FROM users u
         JOIN companies c ON c.id = u.company_id
         WHERE u.id = $1 AND u.company_id = $2`,
        [actor.userId, actor.companyId]
      );
      return res.rows.map((r) => mapSafeUserDto(r, actor.userId));
    }

    if (actor.role === 'hr') {
      const companyId = resolveScopedCompanyId(actor, cleanRequested);
      const res = await executor.query<UserDirectoryRow>(
        `SELECT u.id, u.company_id, c.name AS company_name, u.role, u.email, u.name, u.status,
                u.account_classification, u.position, u.area, u.direct_reports, u.avatar_url,
                u.is_profile_completed,
                CASE WHEN u.id = $2 THEN u.birth_date ELSE NULL END AS birth_date,
                CASE WHEN u.id = $2 THEN u.whatsapp ELSE NULL END AS whatsapp
         FROM users u
         JOIN companies c ON c.id = u.company_id
         WHERE u.company_id = $1
         ORDER BY u.created_at ASC`,
        [companyId, actor.userId]
      );
      return res.rows.map((r) => mapSafeUserDto(r, actor.userId));
    }

    if (cleanRequested) {
      const res = await executor.query<UserDirectoryRow>(
        `SELECT u.id, u.company_id, c.name AS company_name, u.role, u.email, u.name, u.status,
                u.account_classification, u.position, u.area, u.direct_reports, u.avatar_url,
                u.is_profile_completed,
                CASE WHEN u.id = $2 THEN u.birth_date ELSE NULL END AS birth_date,
                CASE WHEN u.id = $2 THEN u.whatsapp ELSE NULL END AS whatsapp
         FROM users u
         JOIN companies c ON c.id = u.company_id
         WHERE u.company_id = $1
         ORDER BY u.created_at ASC`,
        [cleanRequested, actor.userId]
      );
      return res.rows.map((r) => mapSafeUserDto(r, actor.userId));
    }

    const res = await executor.query<UserDirectoryRow>(
      `SELECT u.id, u.company_id, c.name AS company_name, u.role, u.email, u.name, u.status,
              u.account_classification, u.position, u.area, u.direct_reports, u.avatar_url,
              u.is_profile_completed,
              CASE WHEN u.id = $1 THEN u.birth_date ELSE NULL END AS birth_date,
              CASE WHEN u.id = $1 THEN u.whatsapp ELSE NULL END AS whatsapp
       FROM users u
       JOIN companies c ON c.id = u.company_id
       ORDER BY u.created_at ASC`,
      [actor.userId]
    );
    return res.rows.map((r) => mapSafeUserDto(r, actor.userId));
  }

  const companyId = resolveScopedCompanyId(actor, requestedCompanyId);

  if (actor.role === 'leader') {
    const res = await executor.query<UserDirectoryRow>(
      `SELECT id, company_id, role, email, name, status,
              account_classification, position, area, is_profile_completed
       FROM users
       WHERE id = $1 AND company_id = $2`,
      [actor.userId, companyId]
    );
    return res.rows.map((r) => mapSafeUserDto(r, actor.userId));
  }

  const res = await executor.query<UserDirectoryRow>(
    `SELECT id, company_id, role, email, name, status,
            account_classification, position, area, is_profile_completed
     FROM users
     WHERE company_id = $1
     ORDER BY created_at ASC`,
    [companyId]
  );
  return res.rows.map((r) => mapSafeUserDto(r, actor.userId));
}

function parseStrictPastBirthDate(raw: unknown, now: Date): string | null {
  if (raw === null || raw === '') return null;
  if (typeof raw !== 'string') {
    throw new RbacPolicyError(
      400,
      'INVALID_BIRTH_DATE',
      'La fecha de nacimiento debe tener formato YYYY-MM-DD.'
    );
  }
  const trimmed = raw.trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    throw new RbacPolicyError(
      400,
      'INVALID_BIRTH_DATE',
      'La fecha de nacimiento debe tener formato YYYY-MM-DD.'
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    throw new RbacPolicyError(
      400,
      'INVALID_BIRTH_DATE',
      'La fecha de nacimiento no es una fecha valida.'
    );
  }
  if (trimmed > now.toISOString().split('T')[0]) {
    throw new RbacPolicyError(
      400,
      'INVALID_BIRTH_DATE',
      'La fecha de nacimiento no puede ser futura.'
    );
  }
  return trimmed;
}

export async function updateUserProfileTx(
  executor: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    targetUserId: string;
    markProfileCompleted?: boolean;
    enqueueHrWelcomeIfFirstCompletion?: boolean;
    onHrWelcomeEmailEnqueued?: (event: HrWelcomeEmailEventRecord) => void;
    updates: {
      name?: unknown;
      position?: unknown;
      area?: unknown;
      directReports?: unknown;
      avatarUrl?: unknown;
      birthDate?: unknown;
      whatsapp?: unknown;
      status?: unknown;
      role?: unknown;
      companyId?: unknown;
    };
    now?: Date;
  }
): Promise<SafeUserDirectoryDto> {
  const now = params.now ?? new Date();
  const cleanTargetId = String(params.targetUserId || '').trim();
  if (!cleanTargetId) {
    throw new RbacPolicyError(
      400,
      'USER_ID_REQUIRED',
      'ID de usuario obligatorio para actualizar.'
    );
  }

  const isSelf = cleanTargetId === params.actor.userId;
  if (params.actor.role === 'leader' && !isSelf) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_OTHER_USER_UPDATE',
      'Un lider solo puede actualizar su propio perfil.'
    );
  }

  const targetRes = await executor.query<UserDirectoryRow>(
    `SELECT u.id, u.company_id, c.name AS company_name, u.role, u.email, u.name, u.status,
            u.account_classification, u.position, u.area, u.direct_reports, u.avatar_url,
            u.is_profile_completed, u.birth_date, u.whatsapp
     FROM users u
     JOIN companies c ON c.id = u.company_id
     WHERE u.id = $1
     FOR UPDATE`,
    [cleanTargetId]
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
    if (target.role === 'admin' && !isSelf) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_HR_MODIFY_ADMIN',
        'RH no puede modificar cuentas administrativas.'
      );
    }
  }

  if (
    params.updates.role !== undefined &&
    params.updates.role !== target.role
  ) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_ROLE_CHANGE',
      'El rol no puede modificarse mediante edicion de perfil.'
    );
  }

  if (
    params.updates.companyId !== undefined &&
    params.updates.companyId !== target.company_id
  ) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_COMPANY_CHANGE',
      'La empresa asociada no puede modificarse desde este formulario.'
    );
  }

  const nextName =
    params.updates.name !== undefined
      ? String(params.updates.name || '').trim()
      : target.name;
  if (!nextName) {
    throw new RbacPolicyError(
      400,
      'NAME_REQUIRED',
      'El nombre completo es obligatorio.'
    );
  }

  const nextPosition =
    params.updates.position !== undefined
      ? String(params.updates.position || '').trim() || null
      : target.position;
  const nextArea =
    params.updates.area !== undefined
      ? String(params.updates.area || '').trim() || null
      : target.area;

  let nextDirectReports = target.direct_reports ?? null;
  if (params.updates.directReports !== undefined) {
    if (params.updates.directReports === null || params.updates.directReports === '') {
      nextDirectReports = null;
    } else {
      const parsed = Number(params.updates.directReports);
      if (!Number.isInteger(parsed) || parsed < 0) {
        throw new RbacPolicyError(
          400,
          'INVALID_DIRECT_REPORTS',
          'Personas a cargo debe ser un numero entero igual o mayor a 0.'
        );
      }
      nextDirectReports = parsed;
    }
  }

  const nextAvatarUrl =
    params.updates.avatarUrl !== undefined
      ? String(params.updates.avatarUrl || '').trim() || null
      : target.avatar_url ?? null;

  let nextStatus = target.status;
  if (
    params.updates.status !== undefined &&
    params.updates.status !== target.status
  ) {
    if (params.actor.role === 'leader') {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_STATUS_CHANGE',
        'No tienes permiso para cambiar el estado de la cuenta.'
      );
    }
    if (params.updates.status !== 'active' && params.updates.status !== 'inactive') {
      throw new RbacPolicyError(
        400,
        'INVALID_STATUS',
        'Estado de usuario invalido.'
      );
    }
    if (isSelf && params.updates.status === 'inactive') {
      throw new RbacPolicyError(
        409,
        'CANNOT_DEACTIVATE_SELF',
        'No es posible desactivar la propia cuenta desde esta sesion.'
      );
    }
    if (params.updates.status === 'active' && target.status === 'inactive') {
      const { company } = await getLockedCompanySeatUsageTx(
        executor,
        target.company_id,
        now
      );
      const usersRes = await executor.query<{
        id: string;
        company_id: string;
        role: UserRole;
        email: string;
        name: string;
        status: EntityStatus;
        account_classification: AccountClassification;
      }>(
        `SELECT id, company_id, role, email, name, status, account_classification
         FROM users WHERE company_id = $1`,
        [target.company_id]
      );
      const invRes = await executor.query<{
        id: string;
        company_id: string;
        email: string;
        role: UserRole;
        status: DbInvitation['status'];
        expires_at: string | Date;
      }>(
        `SELECT id, company_id, email, role, status, expires_at
         FROM invitations WHERE company_id = $1 AND status = 'pending'`,
        [target.company_id]
      );
      const decision = canCreateInvitationOrActivateUser(
        company,
        usersRes.rows.map((u) => ({
          id: u.id,
          companyId: u.company_id,
          role: u.role,
          email: u.email,
          name: u.name,
          status: u.status,
          accountClassification: u.account_classification,
        })),
        invRes.rows.map((inv) => ({
          id: inv.id,
          companyId: inv.company_id,
          email: inv.email,
          role: inv.role,
          status: inv.status,
          expiresAt:
            inv.expires_at instanceof Date
              ? inv.expires_at.toISOString()
              : String(inv.expires_at),
        })),
        target.role,
        target.account_classification,
        now
      );
      if (!decision.allowed) {
        throw new QuotaPolicyError(
          decision.statusCode,
          decision.code,
          decision.message
        );
      }
    }
    nextStatus = params.updates.status;
  }

  let nextBirthDate = toBirthDateIso(target.birth_date) ?? null;
  let nextWhatsapp = target.whatsapp ?? null;
  // Personal fields (birth_date / whatsapp) can only be edited by the owner (self) or admin explicitly
  if (isSelf || params.actor.role === 'admin') {
    if (params.updates.birthDate !== undefined) {
      nextBirthDate = parseStrictPastBirthDate(params.updates.birthDate, now);
    }
    if (params.updates.whatsapp !== undefined) {
      const cleanWa =
        params.updates.whatsapp === null
          ? null
          : String(params.updates.whatsapp).trim() || null;
      nextWhatsapp = cleanWa;
    }
  }

  const wasProfileCompleted = Boolean(target.is_profile_completed);
  const nextCompleted = params.markProfileCompleted
    ? true
    : wasProfileCompleted;

  await executor.query(
    `UPDATE users
     SET name = $2,
         position = $3,
         area = $4,
         direct_reports = $5,
         avatar_url = $6,
         is_profile_completed = $7,
         status = $8,
         birth_date = $9,
         whatsapp = $10,
         updated_at = $11
     WHERE id = $1`,
    [
      cleanTargetId,
      nextName,
      nextPosition,
      nextArea,
      nextDirectReports,
      nextAvatarUrl,
      nextCompleted,
      nextStatus,
      nextBirthDate,
      nextWhatsapp,
      now.toISOString(),
    ]
  );

  if (
    params.enqueueHrWelcomeIfFirstCompletion &&
    params.markProfileCompleted &&
    !wasProfileCompleted &&
    nextCompleted &&
    (target.role === 'hr' || target.role === 'leader') &&
    nextStatus === 'active'
  ) {
    const enqueuedEvent = await enqueueWelcomeEmailTx(executor, {
      userId: target.id,
      companyId: target.company_id,
      eventType: WELCOME_EVENT_TYPES_BY_ROLE[target.role],
      now,
    });
    if (enqueuedEvent) {
      params.onHrWelcomeEmailEnqueued?.(enqueuedEvent);
    }
  }

  if (nextStatus === 'inactive') {
    await revokeAllUserSessionsTx(executor, cleanTargetId, now);
  }

  return mapSafeUserDto(
    {
      ...target,
      name: nextName,
      position: nextPosition,
      area: nextArea,
      direct_reports: nextDirectReports,
      avatar_url: nextAvatarUrl,
      is_profile_completed: nextCompleted,
      status: nextStatus,
      birth_date: nextBirthDate,
      whatsapp: nextWhatsapp,
    },
    params.actor.userId
  );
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
