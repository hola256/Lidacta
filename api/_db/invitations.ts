import crypto from 'node:crypto';
import { generateOpaqueToken, normalizeEmail, sha256Hex } from './auth.js';
import { hashPasswordArgon2id } from './password.js';
import {
  canAcceptPendingInvitation,
  canCreateInvitationOrActivateUser,
  getLockedCompanySeatUsageTx,
  QuotaPolicyError,
} from './quotas.js';
import type {
  AccountClassification,
  DbActorContext,
  DbCompany,
  DbInvitation,
  DbQueryExecutor,
  DbUser,
  UserRole,
} from './types.js';

export const INVITATION_TTL_DAYS = 30;
export const INVITATION_TTL_MS = INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class InvitationPolicyError extends Error {
  public readonly statusCode: 400 | 403 | 404 | 409;
  public readonly code: string;

  constructor(
    statusCode: 400 | 403 | 404 | 409,
    code: string,
    message: string
  ) {
    super(message);
    this.name = 'InvitationPolicyError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

interface InvitationDbRow {
  id: string;
  company_id: string;
  email: string;
  role: UserRole;
  status: DbInvitation['status'];
  expires_at: string | Date;
  invited_by_user_id: string | null;
  accepted_by_user_id: string | null;
  accepted_at: string | Date | null;
  revoked_at: string | Date | null;
  created_at: string | Date;
}

function mapInvitationRow(row: InvitationDbRow): DbInvitation {
  const toIso = (v: string | Date | null): string | null =>
    v === null ? null : v instanceof Date ? v.toISOString() : String(v);
  return {
    id: row.id,
    companyId: row.company_id,
    email: row.email,
    role: row.role,
    status: row.status,
    expiresAt: toIso(row.expires_at) ?? new Date().toISOString(),
    invitedByUserId: row.invited_by_user_id,
    acceptedByUserId: row.accepted_by_user_id,
    acceptedAt: toIso(row.accepted_at),
    revokedAt: toIso(row.revoked_at),
    createdAt: toIso(row.created_at) ?? undefined,
  };
}

interface SeatSnapshotRows {
  company: DbCompany;
  users: DbUser[];
  invitations: DbInvitation[];
}

async function loadCompanySeatInputsLockedTx(
  executor: DbQueryExecutor,
  companyId: string,
  now: Date
): Promise<SeatSnapshotRows> {
  const { company } = await getLockedCompanySeatUsageTx(executor, companyId, now);

  const usersRes = await executor.query<{
    id: string;
    company_id: string;
    role: UserRole;
    email: string;
    name: string;
    status: 'active' | 'inactive';
    account_classification: AccountClassification;
  }>(
    `SELECT id, company_id, role, email, name, status, account_classification
     FROM users
     WHERE company_id = $1`,
    [companyId]
  );

  const invRes = await executor.query<InvitationDbRow>(
    `SELECT id, company_id, email, role, status, expires_at,
            invited_by_user_id, accepted_by_user_id, accepted_at, revoked_at, created_at
     FROM invitations
     WHERE company_id = $1 AND status = 'pending'`,
    [companyId]
  );

  return {
    company,
    users: usersRes.rows.map((u) => ({
      id: u.id,
      companyId: u.company_id,
      role: u.role,
      email: u.email,
      name: u.name,
      status: u.status,
      accountClassification: u.account_classification,
    })),
    invitations: invRes.rows.map(mapInvitationRow),
  };
}

/**
 * Crea una invitacion individual de un solo uso con vigencia de 30 dias,
 * reservando cupo transaccionalmente mediante FOR UPDATE sobre la empresa.
 */
export async function createInvitationTx(
  executor: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    companyId?: string;
    email: string;
    role: UserRole;
    now?: Date;
  }
): Promise<{ invitation: DbInvitation; invitationToken: string }> {
  const now = params.now ?? new Date();
  if (params.actor.role === 'leader') {
    throw new InvitationPolicyError(
      403,
      'FORBIDDEN_INVITE_CREATE',
      'Un lider no puede emitir invitaciones.'
    );
  }

  let targetCompanyId: string;
  if (params.actor.role === 'hr') {
    if (params.companyId && params.companyId !== params.actor.companyId) {
      throw new InvitationPolicyError(
        403,
        'FORBIDDEN_CROSS_COMPANY_INVITE',
        'RH solo puede invitar usuarios dentro de su propia empresa.'
      );
    }
    if (params.role === 'admin') {
      throw new InvitationPolicyError(
        403,
        'FORBIDDEN_HR_INVITE_ADMIN',
        'RH no puede invitar cuentas de Administrador General.'
      );
    }
    targetCompanyId = params.actor.companyId;
  } else {
    if (!params.companyId || !params.companyId.trim()) {
      throw new InvitationPolicyError(
        400,
        'COMPANY_ID_REQUIRED',
        'Debe especificarse la empresa de la invitacion.'
      );
    }
    targetCompanyId = params.companyId.trim();
  }

  const normalizedEmail = normalizeEmail(params.email);
  if (!normalizedEmail || !normalizedEmail.includes('@')) {
    throw new InvitationPolicyError(
      400,
      'INVALID_INVITATION_EMAIL',
      'Correo electronico invalido.'
    );
  }

  if (params.role !== 'admin' && params.role !== 'hr' && params.role !== 'leader') {
    throw new InvitationPolicyError(400, 'INVALID_ROLE', 'Rol invalido.');
  }

  const { company, users, invitations } = await loadCompanySeatInputsLockedTx(
    executor,
    targetCompanyId,
    now
  );

  const decision = canCreateInvitationOrActivateUser(
    company,
    users,
    invitations,
    params.role,
    'production',
    now
  );
  if (!decision.allowed) {
    throw new QuotaPolicyError(decision.statusCode, decision.code, decision.message);
  }

  const existingUserRes = await executor.query<{ id: string }>(
    `SELECT id FROM users WHERE LOWER(TRIM(email)) = $1`,
    [normalizedEmail]
  );
  if (existingUserRes.rows[0]) {
    throw new InvitationPolicyError(
      409,
      'EMAIL_ALREADY_REGISTERED',
      'Ya existe un usuario registrado con ese correo electronico.'
    );
  }

  const existingPendingRes = await executor.query<InvitationDbRow>(
    `SELECT * FROM invitations
     WHERE LOWER(TRIM(email)) = $1 AND status = 'pending'
     FOR UPDATE`,
    [normalizedEmail]
  );
  const existingPending = existingPendingRes.rows[0];
  if (existingPending) {
    const expMs = new Date(existingPending.expires_at).getTime();
    if (expMs > now.getTime()) {
      throw new InvitationPolicyError(
        409,
        'PENDING_INVITATION_EXISTS',
        'Ya existe una invitacion pendiente vigente para ese correo.'
      );
    }
    await executor.query(
      `UPDATE invitations SET status = 'expired' WHERE id = $1`,
      [existingPending.id]
    );
  }

  const invitationToken = generateOpaqueToken(32);
  const tokenHash = sha256Hex(invitationToken);
  const expiresAt = new Date(now.getTime() + INVITATION_TTL_MS);

  const insertRes = await executor.query<InvitationDbRow>(
    `INSERT INTO invitations (
       company_id,
       email,
       role,
       token_hash,
       status,
       invited_by_user_id,
       expires_at,
       created_at
     ) VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7)
     RETURNING *`,
    [
      targetCompanyId,
      normalizedEmail,
      params.role,
      tokenHash,
      params.actor.userId,
      expiresAt.toISOString(),
      now.toISOString(),
    ]
  );

  return {
    invitation: mapInvitationRow(insertRes.rows[0]),
    invitationToken,
  };
}

/**
 * Acepta una invitacion individual de un solo uso.
 * - Empresa y rol se toman exclusivamente de la invitacion en servidor.
 * - Aplica Opcion A transaccionalmente: si hay sobrecupo, bloquea con 409
 *   conservando la invitacion en estado pending.
 */
export async function acceptInvitationTx(
  executor: DbQueryExecutor,
  params: {
    token: string;
    name: string;
    password: string;
    now?: Date;
  }
): Promise<{
  user: DbUser;
  invitation: DbInvitation;
}> {
  const now = params.now ?? new Date();
  if (!params.token || !params.token.trim()) {
    throw new InvitationPolicyError(
      400,
      'INVITATION_TOKEN_MISSING',
      'El codigo de invitacion es obligatorio.'
    );
  }
  const cleanName = String(params.name || '').trim();
  if (!cleanName) {
    throw new InvitationPolicyError(
      400,
      'NAME_REQUIRED',
      'El nombre de la persona usuaria es obligatorio.'
    );
  }

  const tokenHash = sha256Hex(params.token.trim());
  const invRes = await executor.query<InvitationDbRow>(
    `SELECT * FROM invitations WHERE token_hash = $1 FOR UPDATE`,
    [tokenHash]
  );
  const invRow = invRes.rows[0];
  if (!invRow) {
    throw new InvitationPolicyError(
      404,
      'INVITATION_NOT_FOUND',
      'Invitacion invalida o inexistente.'
    );
  }

  if (invRow.status === 'revoked') {
    throw new InvitationPolicyError(
      409,
      'INVITATION_REVOKED',
      'La invitacion fue revocada y no puede utilizarse.'
    );
  }
  if (invRow.status === 'accepted') {
    throw new InvitationPolicyError(
      409,
      'INVITATION_ALREADY_USED',
      'Esta invitacion ya fue utilizada.'
    );
  }

  const mappedInv = mapInvitationRow(invRow);
  const expiresMs = Date.parse(mappedInv.expiresAt);
  if (invRow.status === 'expired' || Number.isNaN(expiresMs) || expiresMs <= now.getTime()) {
    throw new InvitationPolicyError(
      409,
      'INVITATION_EXPIRED',
      'La invitacion ha vencido.'
    );
  }

  const { company, users, invitations } = await loadCompanySeatInputsLockedTx(
    executor,
    mappedInv.companyId,
    now
  );

  // Regla Opcion A: si hay sobrecupo o limite alcanzado, rechaza 409 sin eliminar ni mutar la invitacion
  const decision = canAcceptPendingInvitation(
    company,
    users,
    invitations,
    mappedInv,
    now
  );
  if (!decision.allowed) {
    throw new QuotaPolicyError(decision.statusCode, decision.code, decision.message);
  }

  const normalizedEmail = normalizeEmail(mappedInv.email);
  const dupRes = await executor.query<{ id: string }>(
    `SELECT id FROM users WHERE LOWER(TRIM(email)) = $1`,
    [normalizedEmail]
  );
  if (dupRes.rows[0]) {
    throw new InvitationPolicyError(
      409,
      'EMAIL_ALREADY_REGISTERED',
      'Ya existe una cuenta registrada para este correo.'
    );
  }

  const passwordHash = await hashPasswordArgon2id(params.password);
  const newUserId = `user_${crypto.randomUUID()}`;

  await executor.query(
    `INSERT INTO users (
       id,
       company_id,
       role,
       email,
       name,
       status,
       account_classification,
       password_hash,
       is_profile_completed,
       created_at,
       updated_at
     ) VALUES ($1, $2, $3, $4, $5, 'active', 'production', $6, FALSE, $7, $7)`,
    [
      newUserId,
      mappedInv.companyId,
      mappedInv.role,
      normalizedEmail,
      cleanName,
      passwordHash,
      now.toISOString(),
    ]
  );

  const acceptRes = await executor.query<InvitationDbRow>(
    `UPDATE invitations
     SET status = 'accepted',
         accepted_by_user_id = $2,
         accepted_at = $3
     WHERE id = $1 AND status = 'pending'
     RETURNING *`,
    [mappedInv.id, newUserId, now.toISOString()]
  );

  if (!acceptRes.rows[0]) {
    throw new InvitationPolicyError(
      409,
      'INVITATION_ALREADY_USED',
      'La invitacion ya fue reclamada concurrentemente.'
    );
  }

  return {
    user: {
      id: newUserId,
      companyId: mappedInv.companyId,
      role: mappedInv.role,
      email: normalizedEmail,
      name: cleanName,
      status: 'active',
      accountClassification: 'production',
      isProfileCompleted: false,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    },
    invitation: mapInvitationRow(acceptRes.rows[0]),
  };
}

/**
 * Revoca una invitacion pendiente liberando el cupo reservado.
 */
export async function revokeInvitationTx(
  executor: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    invitationId: string;
    now?: Date;
  }
): Promise<DbInvitation> {
  const now = params.now ?? new Date();
  if (params.actor.role === 'leader') {
    throw new InvitationPolicyError(
      403,
      'FORBIDDEN_INVITE_REVOKE',
      'Un lider no puede revocar invitaciones.'
    );
  }

  const cleanInvitationId = String(params.invitationId || '').trim();
  if (!cleanInvitationId || !UUID_REGEX.test(cleanInvitationId)) {
    throw new InvitationPolicyError(
      400,
      'INVALID_INVITATION_ID',
      'El identificador de la invitacion es obligatorio y debe tener formato UUID valido.'
    );
  }

  const invRes = await executor.query<InvitationDbRow>(
    `SELECT * FROM invitations WHERE id = $1 FOR UPDATE`,
    [cleanInvitationId]
  );
  const inv = invRes.rows[0];
  if (!inv) {
    throw new InvitationPolicyError(
      404,
      'INVITATION_NOT_FOUND',
      'Invitacion no encontrada.'
    );
  }

  if (params.actor.role === 'hr' && inv.company_id !== params.actor.companyId) {
    throw new InvitationPolicyError(
      403,
      'FORBIDDEN_CROSS_COMPANY_INVITE',
      'RH solo puede revocar invitaciones de su propia empresa.'
    );
  }

  if (inv.status !== 'pending') {
    throw new InvitationPolicyError(
      409,
      'INVITATION_NOT_PENDING',
      'Solo se pueden revocar invitaciones en estado pendiente.'
    );
  }

  const updated = await executor.query<InvitationDbRow>(
    `UPDATE invitations
     SET status = 'revoked',
         revoked_at = $2
     WHERE id = $1
     RETURNING *`,
    [cleanInvitationId, now.toISOString()]
  );

  return mapInvitationRow(updated.rows[0]);
}
