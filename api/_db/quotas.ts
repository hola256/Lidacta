import type {
  AccountClassification,
  CompanySeatUsageReport,
  DbCompany,
  DbCompanyQuotaAuditLog,
  DbInvitation,
  DbQueryExecutor,
  DbUser,
  SeatOperationDecision,
  SeatRoleMetrics,
  UserRole,
} from './types.js';

export class QuotaPolicyError extends Error {
  public readonly statusCode: 400 | 403 | 404 | 409;
  public readonly code: string;

  constructor(statusCode: 400 | 403 | 404 | 409, code: string, message: string) {
    super(message);
    this.name = 'QuotaPolicyError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function isCommercialAccountClassification(
  classification: AccountClassification
): boolean {
  return classification === 'production';
}

/**
 * Unicamente usuarios `production`, activos y con rol `leader` o `hr`
 * consumen cupos comerciales.
 * Perfiles `seed`, `qa`, `fictitious`, `admin_operational` e inactivos = 0 cupos.
 */
export function doesUserConsumeCommercialSeat(
  user: Pick<DbUser, 'accountClassification' | 'status' | 'role'>
): 'leader' | 'hr' | null {
  if (user.status !== 'active') return null;
  if (!isCommercialAccountClassification(user.accountClassification)) {
    return null;
  }
  if (user.role === 'leader' || user.role === 'hr') {
    return user.role;
  }
  return null;
}

/**
 * Las invitaciones pendientes y vigentes (`expiresAt > now`) reservan cupo
 * para el rol invitado (`leader` o `hr`). Vencidas, revocadas y aceptadas no reservan.
 */
export function doesInvitationReserveSeat(
  invitation: Pick<DbInvitation, 'status' | 'role' | 'expiresAt'>,
  now: Date = new Date()
): 'leader' | 'hr' | null {
  if (invitation.status !== 'pending') return null;
  const expiresMs = Date.parse(invitation.expiresAt);
  if (Number.isNaN(expiresMs) || expiresMs <= now.getTime()) {
    return null;
  }
  if (invitation.role === 'leader' || invitation.role === 'hr') {
    return invitation.role;
  }
  return null;
}

function buildRoleMetrics(
  limit: number,
  activeProductionCount: number,
  pendingInvitationCount: number
): SeatRoleMetrics {
  const occupied = activeProductionCount + pendingInvitationCount;
  return {
    limit,
    activeProductionCount,
    pendingInvitationCount,
    occupied,
    available: Math.max(0, limit - occupied),
    overLimit: occupied > limit,
  };
}

/**
 * Calcula la ocupacion comercial de una empresa conservando intactas
 * las asociaciones existentes de usuarios seed/qa/fictitious/admin.
 */
export function computeCompanySeatUsage(
  company: Pick<DbCompany, 'id' | 'name' | 'leaderSeatLimit' | 'hrSeatLimit'>,
  users: readonly DbUser[],
  invitations: readonly DbInvitation[],
  now: Date = new Date()
): CompanySeatUsageReport {
  let activeLeader = 0;
  let activeHr = 0;
  let pendingLeader = 0;
  let pendingHr = 0;
  let excludedNonCommercialUsers = 0;
  let excludedAdminUsers = 0;
  let excludedInactiveUsers = 0;

  for (const user of users) {
    if (user.companyId !== company.id) continue;

    if (user.status !== 'active') {
      excludedInactiveUsers += 1;
      continue;
    }

    if (user.role === 'admin' || user.accountClassification === 'admin_operational') {
      excludedAdminUsers += 1;
      continue;
    }

    if (!isCommercialAccountClassification(user.accountClassification)) {
      excludedNonCommercialUsers += 1;
      continue;
    }

    const seatRole = doesUserConsumeCommercialSeat(user);
    if (seatRole === 'leader') activeLeader += 1;
    else if (seatRole === 'hr') activeHr += 1;
  }

  for (const invitation of invitations) {
    if (invitation.companyId !== company.id) continue;
    const reservedRole = doesInvitationReserveSeat(invitation, now);
    if (reservedRole === 'leader') pendingLeader += 1;
    else if (reservedRole === 'hr') pendingHr += 1;
  }

  return {
    companyId: company.id,
    companyName: company.name,
    leader: buildRoleMetrics(company.leaderSeatLimit, activeLeader, pendingLeader),
    hr: buildRoleMetrics(company.hrSeatLimit, activeHr, pendingHr),
    excludedNonCommercialUsers,
    excludedAdminUsers,
    excludedInactiveUsers,
  };
}

/**
 * Evalua si se puede emitir una nueva invitacion o activar un usuario comercial.
 */
export function canCreateInvitationOrActivateUser(
  company: DbCompany,
  users: readonly DbUser[],
  invitations: readonly DbInvitation[],
  targetRole: UserRole,
  targetClassification: AccountClassification = 'production',
  now: Date = new Date()
): SeatOperationDecision {
  if (company.status !== 'active') {
    return {
      allowed: false,
      statusCode: 409,
      code: 'COMPANY_INACTIVE',
      message: 'La empresa se encuentra inactiva y no admite nuevas altas.',
    };
  }

  if (
    targetRole === 'admin' ||
    !isCommercialAccountClassification(targetClassification)
  ) {
    return {
      allowed: true,
      statusCode: 200,
      code: 'ROLE_DOES_NOT_CONSUME_SEAT',
      message: 'El perfil indicado no consume cupo comercial.',
    };
  }

  const usage = computeCompanySeatUsage(company, users, invitations, now);
  const metrics = targetRole === 'leader' ? usage.leader : usage.hr;

  if (metrics.overLimit || metrics.occupied >= metrics.limit) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'SEAT_LIMIT_REACHED',
      message: `No hay cupos disponibles para el rol ${targetRole} en ${company.name} (${metrics.occupied}/${metrics.limit}).`,
    };
  }

  return {
    allowed: true,
    statusCode: 200,
    code: 'OK',
    message: 'Cupo disponible.',
  };
}

/**
 * Regla Opcion A para invitaciones pendientes ante recorte de cupo:
 * si existe sobrecupo (occupied > limit) o activos >= limit al momento de aceptar,
 * se bloquea la aceptacion con 409 Conflict sin eliminar ni mutar la invitacion.
 */
export function canAcceptPendingInvitation(
  company: DbCompany,
  users: readonly DbUser[],
  allCompanyInvitations: readonly DbInvitation[],
  invitationToAccept: DbInvitation,
  now: Date = new Date()
): SeatOperationDecision {
  if (company.status !== 'active') {
    return {
      allowed: false,
      statusCode: 409,
      code: 'COMPANY_INACTIVE',
      message: 'La empresa se encuentra inactiva.',
    };
  }

  if (invitationToAccept.companyId !== company.id) {
    throw new QuotaPolicyError(
      409,
      'INVITATION_COMPANY_MISMATCH',
      'La invitacion no pertenece a la empresa verificada.'
    );
  }

  const reservedRole = doesInvitationReserveSeat(invitationToAccept, now);
  if (!reservedRole) {
    if (invitationToAccept.role === 'admin') {
      return {
        allowed: true,
        statusCode: 200,
        code: 'ROLE_DOES_NOT_CONSUME_SEAT',
        message: 'Rol administrativo no consume cupo.',
      };
    }
    throw new QuotaPolicyError(
      409,
      'INVITATION_NOT_ACCEPTABLE',
      'La invitacion no esta vigente ni pendiente de aceptacion.'
    );
  }

  const usage = computeCompanySeatUsage(
    company,
    users,
    allCompanyInvitations,
    now
  );
  const metrics = reservedRole === 'leader' ? usage.leader : usage.hr;

  if (metrics.overLimit || metrics.activeProductionCount >= metrics.limit) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'OVER_LIMIT_ACCEPT_BLOCKED',
      message:
        'Existe sobrecupo o limite alcanzado en la empresa; la invitacion permanece pendiente hasta liberar capacidad o ampliar el cupo.',
    };
  }

  return {
    allowed: true,
    statusCode: 200,
    code: 'OK',
    message: 'Aceptacion autorizada dentro del cupo.',
  };
}

export function assertQuotaValuesValid(
  leaderSeatLimit: unknown,
  hrSeatLimit: unknown
): void {
  if (
    typeof leaderSeatLimit !== 'number' ||
    !Number.isInteger(leaderSeatLimit) ||
    leaderSeatLimit < 0 ||
    typeof hrSeatLimit !== 'number' ||
    !Number.isInteger(hrSeatLimit) ||
    hrSeatLimit < 0
  ) {
    throw new QuotaPolicyError(
      400,
      'INVALID_QUOTA_LIMITS',
      'Los limites de cupos deben ser enteros iguales o mayores a 0.'
    );
  }
}

interface CompanyRow {
  id: string;
  name: string;
  status: 'active' | 'inactive';
  is_test_company: boolean;
  leader_seat_limit: number;
  hr_seat_limit: number;
}

interface UserSeatRow {
  id: string;
  company_id: string;
  role: UserRole;
  email: string;
  name: string;
  status: 'active' | 'inactive';
  account_classification: AccountClassification;
}

interface InvitationSeatRow {
  id: string;
  company_id: string;
  email: string;
  role: UserRole;
  status: DbInvitation['status'];
  expires_at: string | Date;
}

/**
 * Bloquea la fila de empresa con FOR UPDATE dentro de una transaccion activa
 * y calcula la ocupacion comercial real sin race conditions.
 */
export async function getLockedCompanySeatUsageTx(
  executor: DbQueryExecutor,
  companyId: string,
  now: Date = new Date()
): Promise<{ company: DbCompany; usage: CompanySeatUsageReport }> {
  const companyRes = await executor.query<CompanyRow>(
    `SELECT id, name, status, is_test_company, leader_seat_limit, hr_seat_limit
     FROM companies
     WHERE id = $1
     FOR UPDATE`,
    [companyId]
  );

  const row = companyRes.rows[0];
  if (!row) {
    throw new QuotaPolicyError(
      404,
      'COMPANY_NOT_FOUND',
      'Empresa no encontrada en la base de datos.'
    );
  }

  const company: DbCompany = {
    id: row.id,
    name: row.name,
    status: row.status,
    isTestCompany: row.is_test_company,
    leaderSeatLimit: row.leader_seat_limit,
    hrSeatLimit: row.hr_seat_limit,
  };

  const usersRes = await executor.query<UserSeatRow>(
    `SELECT id, company_id, role, email, name, status, account_classification
     FROM users
     WHERE company_id = $1`,
    [companyId]
  );

  const invitationsRes = await executor.query<InvitationSeatRow>(
    `SELECT id, company_id, email, role, status, expires_at
     FROM invitations
     WHERE company_id = $1 AND status = 'pending'`,
    [companyId]
  );

  const mappedUsers: DbUser[] = usersRes.rows.map((u) => ({
    id: u.id,
    companyId: u.company_id,
    role: u.role,
    email: u.email,
    name: u.name,
    status: u.status,
    accountClassification: u.account_classification,
  }));

  const mappedInvitations: DbInvitation[] = invitationsRes.rows.map((inv) => ({
    id: inv.id,
    companyId: inv.company_id,
    email: inv.email,
    role: inv.role,
    status: inv.status,
    expiresAt:
      inv.expires_at instanceof Date
        ? inv.expires_at.toISOString()
        : String(inv.expires_at),
  }));

  return {
    company,
    usage: computeCompanySeatUsage(company, mappedUsers, mappedInvitations, now),
  };
}

/**
 * Actualiza los cupos de una empresa desde panel Admin sin desactivar usuarios existentes,
 * registrando el cambio en company_quota_audit_logs dentro de la misma transaccion.
 */
export async function updateCompanyQuotasWithAuditTx(
  executor: DbQueryExecutor,
  params: {
    companyId: string;
    actorUserId: string;
    actorRole: UserRole;
    newLeaderSeatLimit: number;
    newHrSeatLimit: number;
    reason?: string;
    now?: Date;
  }
): Promise<{
  company: DbCompany;
  usage: CompanySeatUsageReport;
  auditLog: DbCompanyQuotaAuditLog;
}> {
  if (params.actorRole !== 'admin') {
    throw new QuotaPolicyError(
      403,
      'FORBIDDEN_QUOTA_ADMIN_ONLY',
      'Solo un Administrador General puede modificar cupos por empresa.'
    );
  }

  assertQuotaValuesValid(params.newLeaderSeatLimit, params.newHrSeatLimit);

  const { company: lockedCompany } = await getLockedCompanySeatUsageTx(
    executor,
    params.companyId,
    params.now
  );

  await executor.query(
    `UPDATE companies
     SET leader_seat_limit = $2,
         hr_seat_limit = $3,
         updated_at = NOW()
     WHERE id = $1`,
    [params.companyId, params.newLeaderSeatLimit, params.newHrSeatLimit]
  );

  await executor.query(
    `INSERT INTO company_quota_audit_logs (
       company_id,
       changed_by_user_id,
       previous_leader_limit,
       new_leader_limit,
       previous_hr_limit,
       new_hr_limit,
       reason
     ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      params.companyId,
      params.actorUserId,
      lockedCompany.leaderSeatLimit,
      params.newLeaderSeatLimit,
      lockedCompany.hrSeatLimit,
      params.newHrSeatLimit,
      params.reason ?? null,
    ]
  );

  const refreshed = await getLockedCompanySeatUsageTx(
    executor,
    params.companyId,
    params.now
  );

  return {
    company: refreshed.company,
    usage: refreshed.usage,
    auditLog: {
      companyId: params.companyId,
      changedByUserId: params.actorUserId,
      previousLeaderLimit: lockedCompany.leaderSeatLimit,
      newLeaderLimit: params.newLeaderSeatLimit,
      previousHrLimit: lockedCompany.hrSeatLimit,
      newHrLimit: params.newHrSeatLimit,
      reason: params.reason ?? null,
    },
  };
}
