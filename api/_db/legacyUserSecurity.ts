import {
  authenticateSessionTx,
  AuthPolicyError,
  type AuthenticatedSession,
  CSRF_COOKIE_NAME,
  getAllowedOrigins,
  getHeaderValue,
  normalizeEmail,
  parseCookies,
  SESSION_COOKIE_NAME,
  verifyCsrfProtection,
} from './auth.js';
import {
  RbacPolicyError,
  resolveScopedCompanyId,
} from './rbac.js';
import {
  DatabaseUnavailableError,
  withSupabaseTransaction,
} from './supabaseClient.js';
import type {
  AccountClassification,
  DbActorContext,
  DbQueryExecutor,
  EntityStatus,
  UserRole,
} from './types.js';

export interface LegacyHttpRequest {
  method?: string;
  url?: string;
  query?: Record<string, unknown>;
  headers?: Record<string, string | string[] | undefined>;
  body?: unknown;
  params?: Record<string, string | undefined>;
}

export interface LegacyHttpResponse {
  status(code: number): LegacyHttpResponse;
  json(payload: unknown): unknown;
  setHeader(name: string, value: string | string[]): void;
  end(): unknown;
}

export interface LegacyUserRecord {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  companyId: string;
  companyName: string;
  position: string;
  area?: string;
  birthDate?: string;
  directReports?: number;
  whatsapp?: string;
  avatarUrl?: string;
  isProfileCompleted?: boolean;
  isProfileComplete?: boolean;
  createdAt: string;
  updatedAt?: string;
  password?: string;
  password_hash?: string;
  status?: EntityStatus;
  accountClassification?: AccountClassification | string;
}

export interface SafeLegacyUserDto {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  companyId: string;
  companyName: string;
  position: string;
  area?: string;
  birthDate?: string;
  directReports?: number;
  whatsapp?: string;
  avatarUrl?: string;
  isProfileCompleted: boolean;
  isProfileComplete: boolean;
  createdAt: string;
  updatedAt?: string;
  status: EntityStatus;
  accountClassification?: AccountClassification | string;
}

export const LEGACY_BLOCKED_RESPONSES = {
  LEGACY_INVITE_DISABLED: {
    statusCode: 403 as const,
    error: 'LEGACY_INVITE_DISABLED',
    message:
      'Las invitaciones legacy están deshabilitadas por seguridad. Utiliza el flujo oficial de Invitaciones V2.',
  },
  LEGACY_USER_DELETE_DISABLED: {
    statusCode: 403 as const,
    error: 'LEGACY_USER_DELETE_DISABLED',
    message:
      'La eliminación directa legacy está deshabilitada. Utiliza la desactivación autenticada V2.',
  },
  LEGACY_POST_UPDATE_DISABLED: {
    statusCode: 405 as const,
    error: 'LEGACY_POST_UPDATE_DISABLED',
    message:
      'La actualización mediante POST está deshabilitada. Utiliza PUT /api/users/:id autenticado.',
  },
  DIRECT_USER_CREATION_DISABLED: {
    statusCode: 403 as const,
    error: 'DIRECT_USER_CREATION_DISABLED',
    message:
      'La creación directa de usuarios está deshabilitada. El registro en Lidacta funciona exclusivamente mediante invitación.',
  },
} as const;

export function applyLegacySafeCorsHeaders(
  req: LegacyHttpRequest,
  res: LegacyHttpResponse,
  methods: string,
  env: NodeJS.ProcessEnv = process.env
): void {
  const originHeader = getHeaderValue(req.headers, 'origin')?.trim();
  const allowedOrigins = getAllowedOrigins(req, env);

  if (originHeader && allowedOrigins.includes(originHeader)) {
    res.setHeader('Access-Control-Allow-Origin', originHeader);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', methods);
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Accept, X-CSRF-Token'
  );
  res.setHeader(
    'Cache-Control',
    'no-store, no-cache, must-revalidate, proxy-revalidate'
  );
}

export function parseLegacyJsonBody(rawBody: unknown): Record<string, unknown> {
  if (!rawBody) return {};
  if (typeof rawBody === 'string') {
    try {
      const parsed = JSON.parse(rawBody);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
      return {};
    } catch {
      return {};
    }
  }
  if (typeof rawBody === 'object' && !Array.isArray(rawBody)) {
    return rawBody as Record<string, unknown>;
  }
  return {};
}

export function sendLegacySecurityError(
  res: LegacyHttpResponse,
  error: unknown
): boolean {
  if (
    error instanceof AuthPolicyError ||
    error instanceof RbacPolicyError ||
    error instanceof DatabaseUnavailableError
  ) {
    res.status(error.statusCode).json({
      success: false,
      error: error.code,
      message: error.message,
    });
    return true;
  }
  return false;
}

export async function requireLegacyAuthenticatedActor(params: {
  req: LegacyHttpRequest;
  requireCsrf: boolean;
  dbOverride?: DbQueryExecutor;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}): Promise<{
  actor: DbActorContext;
  session: AuthenticatedSession;
  csrfToken: string;
}> {
  const env = params.env ?? process.env;
  const now = params.now ?? new Date();
  const cookies = parseCookies(getHeaderValue(params.req.headers, 'cookie'));
  const sessionToken = cookies[SESSION_COOKIE_NAME] || '';

  if (!sessionToken) {
    throw new AuthPolicyError(
      401,
      'SESSION_MISSING',
      'Sesión no autenticada. Inicia sesión para continuar.'
    );
  }

  if (params.requireCsrf) {
    verifyCsrfProtection(params.req, env);
  }

  const session = await withSupabaseTransaction(
    (tx) =>
      authenticateSessionTx(tx, {
        sessionToken,
        now,
      }),
    params.dbOverride,
    env
  );

  return {
    actor: session.actor,
    session,
    csrfToken: cookies[CSRF_COOKIE_NAME] || '',
  };
}

/**
 * Construye una proyeccion segura sin credenciales ni secretos y aplicando
 * principio de minimo privilegio sobre datos personales (birthDate y whatsapp).
 */
export function toSafeLegacyUserDto(
  user: LegacyUserRecord,
  viewer: DbActorContext
): SafeLegacyUserDto {
  const isSelf = user.id === viewer.userId;
  const canViewWhatsapp = isSelf || viewer.role === 'admin';
  const canViewBirthDate = isSelf;
  const profileCompleted = Boolean(
    user.isProfileCompleted ?? user.isProfileComplete
  );

  const dto: SafeLegacyUserDto = {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    companyId: user.companyId,
    companyName: user.companyName,
    position: user.position,
    area: user.area,
    directReports: user.directReports,
    avatarUrl: user.avatarUrl,
    isProfileCompleted: profileCompleted,
    isProfileComplete: profileCompleted,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    status: user.status === 'inactive' ? 'inactive' : 'active',
  };

  if (user.accountClassification) {
    dto.accountClassification = user.accountClassification;
  }
  if (canViewWhatsapp && user.whatsapp !== undefined) {
    dto.whatsapp = user.whatsapp;
  }
  if (canViewBirthDate && user.birthDate !== undefined) {
    dto.birthDate = user.birthDate;
  }

  return dto;
}

export function filterAndSanitizeUsersForActor(
  users: readonly LegacyUserRecord[],
  actor: DbActorContext,
  requestedCompanyId?: string | null
): SafeLegacyUserDto[] {
  const cleanRequestedCompany = requestedCompanyId?.trim() || null;

  if (actor.role === 'leader') {
    if (cleanRequestedCompany && cleanRequestedCompany !== actor.companyId) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_CROSS_COMPANY',
        'No está permitido consultar información de otra empresa.'
      );
    }
    return users
      .filter(
        (u) =>
          u.id === actor.userId &&
          (!u.companyId || u.companyId === actor.companyId)
      )
      .map((u) => toSafeLegacyUserDto(u, actor));
  }

  if (actor.role === 'hr') {
    const scopedCompanyId = resolveScopedCompanyId(
      actor,
      cleanRequestedCompany
    );
    return users
      .filter(
        (u) => u.companyId === scopedCompanyId && u.role !== 'admin'
      )
      .map((u) => toSafeLegacyUserDto(u, actor));
  }

  // Admin autorizado: puede consultar todo el directorio o filtrar por empresa
  const filtered = cleanRequestedCompany
    ? users.filter((u) => u.companyId === cleanRequestedCompany)
    : users;
  return filtered.map((u) => toSafeLegacyUserDto(u, actor));
}

const ALWAYS_FORBIDDEN_UPDATE_KEYS = new Set([
  'password',
  'password_hash',
  'passwordHash',
  'token',
  'token_hash',
  'tokenHash',
  'resetToken',
  'secret',
  'salt',
  'accountClassification',
  'account_classification',
  'action',
  'updates',
]);

const KNOWN_PUT_BODY_KEYS = new Set([
  'id',
  'userId',
  'name',
  'email',
  'role',
  'companyId',
  'companyName',
  'position',
  'area',
  'birthDate',
  'directReports',
  'whatsapp',
  'avatarUrl',
  'status',
  'isProfileCompleted',
  'isProfileComplete',
]);

export interface CompanyResolutionResult {
  valid: boolean;
  companyId?: string;
  companyName?: string;
  error?: string;
}

export function validateAndBuildLegacyPutUpdate(params: {
  actor: DbActorContext;
  target: LegacyUserRecord;
  rawBody: Record<string, unknown>;
  existingUsers: readonly LegacyUserRecord[];
  resolveCompany: (input: {
    companyId?: unknown;
    companyName?: unknown;
    existingUsers?: any[];
  }) => { valid: true; companyId: string; companyName: string } | { valid: false; error: string };
  now?: Date;
}): LegacyUserRecord {
  const { actor, target, rawBody, existingUsers, resolveCompany } = params;
  const nowIso = (params.now ?? new Date()).toISOString();
  const isSelf = actor.userId === target.id;

  // 1. Autorización sobre el recurso objetivo (propiedad / empresa / rol)
  if (actor.role === 'leader') {
    if (!isSelf) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_OTHER_USER_UPDATE',
        'Un líder solo puede actualizar su propio perfil.'
      );
    }
  } else if (actor.role === 'hr') {
    if (target.companyId !== actor.companyId) {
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
        'RH no puede modificar cuentas administrativas.'
      );
    }
  }

  // 2. Rechazo explícito de llaves prohibidas, credenciales o campos arbitrarios
  for (const [key, value] of Object.entries(rawBody)) {
    if (value === undefined) continue;
    if (ALWAYS_FORBIDDEN_UPDATE_KEYS.has(key)) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_PRIVILEGED_FIELD',
        `No está permitido modificar el campo privilegiado "${key}".`
      );
    }
    if (!KNOWN_PUT_BODY_KEYS.has(key)) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_ARBITRARY_FIELD',
        `El campo "${key}" no está autorizado para actualización de perfil.`
      );
    }
  }

  if (
    rawBody.id !== undefined &&
    String(rawBody.id).trim() !== '' &&
    String(rawBody.id).trim() !== target.id
  ) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_IDENTITY_CHANGE',
      'No está permitido modificar el identificador de usuario.'
    );
  }

  if (
    rawBody.userId !== undefined &&
    String(rawBody.userId).trim() !== '' &&
    String(rawBody.userId).trim() !== target.id
  ) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_IDENTITY_CHANGE',
      'El userId enviado no coincide con el recurso objetivo.'
    );
  }

  // Identidad (email) no modificable en actualización ordinaria de perfil
  if (rawBody.email !== undefined) {
    const incomingEmail = normalizeEmail(String(rawBody.email));
    if (incomingEmail !== normalizeEmail(target.email)) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_IDENTITY_CHANGE',
        'No está permitido modificar el correo electrónico mediante actualización de perfil.'
      );
    }
  }

  // Validación estricta de role
  let nextRole: UserRole = target.role;
  if (rawBody.role !== undefined) {
    const requestedRole = String(rawBody.role).trim() as UserRole;
    if (requestedRole !== target.role) {
      if (actor.role !== 'admin' || isSelf) {
        throw new RbacPolicyError(
          403,
          'FORBIDDEN_ROLE_CHANGE',
          'No tienes permisos para cambiar el rol de esta cuenta.'
        );
      }
      if (
        target.role === 'admin' ||
        (requestedRole !== 'leader' && requestedRole !== 'hr')
      ) {
        throw new RbacPolicyError(
          403,
          'FORBIDDEN_ADMIN_ROLE_ESCALATION',
          'No está permitido asignar o remover privilegios de administrador desde este endpoint.'
        );
      }
      nextRole = requestedRole;
    }
  }

  // Validación estricta de companyId / empresa
  let nextCompanyId = target.companyId;
  let nextCompanyName = target.companyName;
  if (rawBody.companyId !== undefined) {
    const requestedCompanyId = String(rawBody.companyId).trim();
    if (!requestedCompanyId) {
      throw new RbacPolicyError(
        400,
        'INVALID_COMPANY_ID',
        'El identificador de empresa (companyId) no puede estar vacío.'
      );
    }
    if (requestedCompanyId !== target.companyId) {
      if (actor.role !== 'admin' || isSelf) {
        throw new RbacPolicyError(
          403,
          'FORBIDDEN_CROSS_COMPANY',
          'No está permitido cambiar la empresa asignada mediante actualización de perfil.'
        );
      }
      const companyResolution = resolveCompany({
        companyId: requestedCompanyId,
        companyName:
          rawBody.companyName !== undefined
            ? rawBody.companyName
            : target.companyName,
        existingUsers: [...existingUsers],
      });
      if (!companyResolution.valid) {
        throw new RbacPolicyError(
          400,
          'INVALID_COMPANY',
          companyResolution.error
        );
      }
      nextCompanyId = companyResolution.companyId;
      nextCompanyName = companyResolution.companyName;
    }
  }

  if (rawBody.companyName !== undefined && nextCompanyId === target.companyId) {
    const cleanCompanyName = String(rawBody.companyName).trim();
    if (
      cleanCompanyName &&
      cleanCompanyName !== 'Empresa Sin especificar' &&
      cleanCompanyName !== 'Empresa no resuelta'
    ) {
      if (actor.role === 'hr' && !isSelf) {
        // RH no renombre empresas ajenas/administrativas arbitrariamente sobre terceros
      } else {
        nextCompanyName = cleanCompanyName;
      }
    }
  }

  // Validación estricta de status
  let nextStatus: EntityStatus =
    target.status === 'inactive' ? 'inactive' : 'active';
  if (rawBody.status !== undefined) {
    const requestedStatus: EntityStatus =
      rawBody.status === 'inactive' ? 'inactive' : 'active';
    if (requestedStatus !== nextStatus) {
      if (actor.role === 'leader') {
        throw new RbacPolicyError(
          403,
          'FORBIDDEN_STATUS_CHANGE',
          'Un líder no puede modificar el estado de su cuenta.'
        );
      }
      if (isSelf && requestedStatus === 'inactive') {
        throw new RbacPolicyError(
          409,
          'CANNOT_DEACTIVATE_SELF',
          'No es posible desactivar la propia cuenta desde esta sesión.'
        );
      }
      nextStatus = requestedStatus;
    }
  }

  // Datos personales de terceros protegidos (birthDate solo propio; whatsapp solo propio o admin)
  let nextBirthDate = target.birthDate;
  if (rawBody.birthDate !== undefined) {
    const cleanBirthDate = String(rawBody.birthDate).trim();
    if (!isSelf && cleanBirthDate !== (target.birthDate || '')) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_PERSONAL_DATA_WRITE',
        'No está permitido modificar la fecha de nacimiento de otro usuario.'
      );
    }
    if (isSelf) {
      nextBirthDate = cleanBirthDate;
    }
  }

  let nextWhatsapp = target.whatsapp;
  if (rawBody.whatsapp !== undefined) {
    const cleanWhatsapp = String(rawBody.whatsapp).trim();
    if (!isSelf && actor.role !== 'admin') {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_PERSONAL_DATA_WRITE',
        'RH no puede modificar datos personales de contacto de terceros.'
      );
    }
    nextWhatsapp = cleanWhatsapp;
  }

  const nextName =
    rawBody.name !== undefined ? String(rawBody.name).trim() : target.name;
  if (!nextName) {
    throw new RbacPolicyError(400, 'INVALID_NAME', 'El nombre completo es obligatorio.');
  }

  const nextPosition =
    rawBody.position !== undefined
      ? String(rawBody.position).trim()
      : target.position;
  const nextArea =
    rawBody.area !== undefined ? String(rawBody.area).trim() : target.area;
  const nextDirectReports =
    rawBody.directReports !== undefined
      ? Math.max(0, Number(rawBody.directReports) || 0)
      : target.directReports;
  const nextAvatarUrl =
    rawBody.avatarUrl !== undefined && isSelf
      ? String(rawBody.avatarUrl).trim()
      : target.avatarUrl;
  const nextProfileCompleted =
    rawBody.isProfileCompleted !== undefined ||
    rawBody.isProfileComplete !== undefined
      ? Boolean(rawBody.isProfileCompleted ?? rawBody.isProfileComplete)
      : Boolean(target.isProfileCompleted ?? target.isProfileComplete);

  // Construcción explícita por allowlist (sin spread de rawBody)
  const updatedRecord: LegacyUserRecord = {
    id: target.id,
    name: nextName,
    email: target.email,
    role: nextRole,
    companyId: nextCompanyId,
    companyName: nextCompanyName,
    position: nextPosition,
    area: nextArea,
    birthDate: nextBirthDate,
    directReports: nextDirectReports,
    whatsapp: nextWhatsapp,
    avatarUrl: nextAvatarUrl,
    isProfileCompleted: nextProfileCompleted,
    isProfileComplete: nextProfileCompleted,
    createdAt: target.createdAt,
    updatedAt: nowIso,
    status: nextStatus,
  };

  if (target.accountClassification !== undefined) {
    updatedRecord.accountClassification = target.accountClassification;
  }
  if (target.password !== undefined) {
    updatedRecord.password = target.password;
  }

  return updatedRecord;
}

const KNOWN_COMPLETE_PROFILE_KEYS = new Set([
  'userId',
  'email',
  'name',
  'role',
  'companyId',
  'companyName',
  'empresa',
  'company',
  'area',
  'departamento',
  'areaDepartamento',
  'position',
  'puesto',
  'cargo',
  'birthDate',
  'fechaNacimiento',
  'dateOfBirth',
  'directReports',
  'personasACargo',
  'reports',
  'whatsapp',
  'telefono',
  'phone',
  'isProfileCompleted',
  'isProfileComplete',
]);

export function validateAndBuildCompleteProfileUpdate(params: {
  session: AuthenticatedSession;
  target: LegacyUserRecord;
  rawBody: Record<string, unknown>;
  sanitizedName: string;
  sanitizedArea: string;
  sanitizedPosition: string;
  sanitizedBirthDate: string;
  sanitizedDirectReports: number;
  sanitizedWhatsapp: string;
  incomingCompanyName: string;
  now?: Date;
}): LegacyUserRecord {
  const { session, target, rawBody } = params;
  const actor = session.actor;
  const nowIso = (params.now ?? new Date()).toISOString();

  // 1. La identidad proviene exclusivamente de la sesión verificada (nunca del body)
  if (target.id !== actor.userId || target.companyId !== actor.companyId) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_OTHER_USER_UPDATE',
      'Solo puedes completar o actualizar tu propio perfil autenticado.'
    );
  }

  if (
    rawBody.userId !== undefined &&
    String(rawBody.userId).trim() !== '' &&
    String(rawBody.userId).trim() !== actor.userId
  ) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_IDENTITY_MISMATCH',
      'El userId indicado no corresponde a la sesión autenticada.'
    );
  }

  if (
    rawBody.email !== undefined &&
    String(rawBody.email).trim() !== '' &&
    normalizeEmail(String(rawBody.email)) !== normalizeEmail(session.userEmail)
  ) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_IDENTITY_MISMATCH',
      'El correo indicado no corresponde a la sesión autenticada.'
    );
  }

  // 2. Rechazar campos privilegiados o arbitrarios
  for (const [key, value] of Object.entries(rawBody)) {
    if (value === undefined) continue;
    if (
      ALWAYS_FORBIDDEN_UPDATE_KEYS.has(key) ||
      key === 'status' ||
      key === 'id'
    ) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_PRIVILEGED_FIELD',
        `No está permitido modificar "${key}" desde complete-profile.`
      );
    }
    if (!KNOWN_COMPLETE_PROFILE_KEYS.has(key)) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_ARBITRARY_FIELD',
        `El campo "${key}" no está permitido en complete-profile.`
      );
    }
  }

  if (
    rawBody.role !== undefined &&
    String(rawBody.role).trim() !== '' &&
    String(rawBody.role).trim() !== target.role
  ) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_ROLE_CHANGE',
      'No está permitido modificar el rol desde complete-profile.'
    );
  }

  if (rawBody.companyId !== undefined) {
    const incomingCompanyId = String(rawBody.companyId).trim();
    if (incomingCompanyId && incomingCompanyId !== target.companyId) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_CROSS_COMPANY',
        'No está permitido cambiar el companyId desde complete-profile.'
      );
    }
  }

  const nextCompanyName =
    params.incomingCompanyName &&
    params.incomingCompanyName !== 'Empresa Sin especificar' &&
    params.incomingCompanyName !== 'Empresa no resuelta'
      ? params.incomingCompanyName
      : target.companyName;

  const updatedRecord: LegacyUserRecord = {
    id: target.id,
    name:
      params.sanitizedName && params.sanitizedName !== 'Usuario Lidacta'
        ? params.sanitizedName
        : target.name,
    email: target.email,
    role: target.role,
    companyId: target.companyId,
    companyName: nextCompanyName,
    position: params.sanitizedPosition || target.position,
    area: params.sanitizedArea || target.area,
    birthDate: params.sanitizedBirthDate || target.birthDate,
    directReports: params.sanitizedDirectReports,
    whatsapp: params.sanitizedWhatsapp || target.whatsapp,
    avatarUrl: target.avatarUrl,
    status: target.status === 'inactive' ? 'inactive' : 'active',
    isProfileCompleted: true,
    isProfileComplete: true,
    createdAt: target.createdAt,
    updatedAt: nowIso,
  };

  if (target.accountClassification !== undefined) {
    updatedRecord.accountClassification = target.accountClassification;
  }
  if (target.password !== undefined) {
    updatedRecord.password = target.password;
  }

  return updatedRecord;
}
