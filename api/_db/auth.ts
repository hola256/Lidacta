import crypto from 'node:crypto';
import {
  assertPasswordMeetsPolicy,
  hashPasswordArgon2id,
  verifyPasswordHash,
} from './password.js';
import type {
  AccountClassification,
  DbActorContext,
  DbQueryExecutor,
  EntityStatus,
  UserRole,
} from './types.js';

export const SESSION_COOKIE_NAME = 'lidacta_session';
export const CSRF_COOKIE_NAME = 'lidacta_csrf';

export const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000; // 7 dias renovables
export const SESSION_ABSOLUTE_MAX_MS = 30 * 24 * 60 * 60 * 1000; // 30 dias tope absoluto
export const SESSION_RENEWAL_INTERVAL_MS = 24 * 60 * 60 * 1000; // renueva ventana si >24h desde ultimo uso

export const LOGIN_MAX_FAILED_ATTEMPTS = 5;
export const LOGIN_ATTEMPT_WINDOW_MS = 15 * 60 * 1000; // 15 minutos
export const LOGIN_LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutos

export const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000; // 30 minutos

export class AuthPolicyError extends Error {
  public readonly statusCode: 400 | 401 | 403 | 404 | 409 | 429;
  public readonly code: string;
  public readonly retryAfterSeconds?: number;

  constructor(
    statusCode: 400 | 401 | 403 | 404 | 409 | 429,
    code: string,
    message: string,
    retryAfterSeconds?: number
  ) {
    super(message);
    this.name = 'AuthPolicyError';
    this.statusCode = statusCode;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface AuthenticatedSession {
  sessionId: string;
  actor: DbActorContext;
  userEmail: string;
  userName: string;
  companyName?: string;
  position?: string | null;
  area?: string | null;
  directReports?: number | null;
  avatarUrl?: string | null;
  isProfileCompleted?: boolean;
  accountClassification: AccountClassification;
  expiresAt: string;
  absoluteExpiresAt: string;
  renewed: boolean;
}

export interface HttpLikeRequest {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
}

export function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function normalizeEmail(email: string): string {
  return String(email || '').trim().toLowerCase();
}

export function getHeaderValue(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string
): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      if (Array.isArray(v)) return v[0];
      return v;
    }
  }
  return undefined;
}

export function parseCookies(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

export function buildSessionCookieHeaders(params: {
  sessionToken: string;
  csrfToken: string;
  expiresAt: Date;
  now?: Date;
}): string[] {
  const now = params.now ?? new Date();
  const maxAgeSeconds = Math.max(
    0,
    Math.floor((params.expiresAt.getTime() - now.getTime()) / 1000)
  );
  const expiresUtc = params.expiresAt.toUTCString();

  return [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(params.sessionToken)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}; Expires=${expiresUtc}`,
    `${CSRF_COOKIE_NAME}=${encodeURIComponent(params.csrfToken)}; Path=/; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}; Expires=${expiresUtc}`,
  ];
}

export function buildClearSessionCookieHeaders(): string[] {
  const epoch = new Date(0).toUTCString();
  return [
    `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0; Expires=${epoch}`,
    `${CSRF_COOKIE_NAME}=; Path=/; Secure; SameSite=Lax; Max-Age=0; Expires=${epoch}`,
  ];
}

export function getAllowedOrigins(
  req: HttpLikeRequest,
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const allowed = new Set<string>();
  const configuredOrigin = env.APP_ORIGIN?.trim();
  if (configuredOrigin) {
    for (const part of configuredOrigin.split(',')) {
      const trimmed = part.trim().replace(/\/+$/, '');
      if (trimmed) allowed.add(trimmed);
    }
  }

  const forwardedHost = getHeaderValue(req.headers, 'x-forwarded-host');
  const host = forwardedHost || getHeaderValue(req.headers, 'host');
  const protoHeader = getHeaderValue(req.headers, 'x-forwarded-proto');
  if (host) {
    const cleanHost = host.split(',')[0].trim();
    const proto =
      protoHeader?.split(',')[0].trim() ||
      (cleanHost.startsWith('localhost') || cleanHost.startsWith('127.0.0.1')
        ? 'http'
        : 'https');
    allowed.add(`${proto}://${cleanHost}`);
  }

  return Array.from(allowed);
}

/**
 * Validacion estricta de Origin/Referer contra origen permitido.
 */
export function verifyRequestOrigin(
  req: HttpLikeRequest,
  env: NodeJS.ProcessEnv = process.env
): string {
  const allowed = getAllowedOrigins(req, env);
  const originHeader = getHeaderValue(req.headers, 'origin')?.trim();
  const refererHeader = getHeaderValue(req.headers, 'referer')?.trim();

  let requestOrigin: string | null = null;
  if (originHeader && originHeader !== 'null') {
    try {
      requestOrigin = new URL(originHeader).origin;
    } catch {
      requestOrigin = null;
    }
  } else if (refererHeader) {
    try {
      requestOrigin = new URL(refererHeader).origin;
    } catch {
      requestOrigin = null;
    }
  }

  if (!requestOrigin || allowed.length === 0 || !allowed.includes(requestOrigin)) {
    throw new AuthPolicyError(
      403,
      'CSRF_ORIGIN_FORBIDDEN',
      'Origen de peticion no autorizado.'
    );
  }

  return requestOrigin;
}

/**
 * Proteccion CSRF completa para mutaciones: valida Origin y X-CSRF-Token
 * en comparacion en tiempo constante contra la cookie CSRF de sesion.
 */
export function verifyCsrfProtection(
  req: HttpLikeRequest,
  env: NodeJS.ProcessEnv = process.env
): void {
  verifyRequestOrigin(req, env);

  const cookies = parseCookies(getHeaderValue(req.headers, 'cookie'));
  const cookieCsrf = cookies[CSRF_COOKIE_NAME];
  const headerCsrf = getHeaderValue(req.headers, 'x-csrf-token')?.trim();

  if (!cookieCsrf || !headerCsrf) {
    throw new AuthPolicyError(
      403,
      'CSRF_TOKEN_MISSING',
      'Falta el token CSRF requerido para esta operacion.'
    );
  }

  const a = Buffer.from(cookieCsrf, 'utf8');
  const b = Buffer.from(headerCsrf, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new AuthPolicyError(
      403,
      'CSRF_TOKEN_INVALID',
      'Token CSRF invalido.'
    );
  }
}

interface LoginAttemptRow {
  identifier_hash: string;
  failed_count: number;
  first_failed_at: string | Date | null;
  locked_until: string | Date | null;
}

interface LoginUserRow {
  id: string;
  company_id: string;
  role: UserRole;
  email: string;
  name: string;
  status: EntityStatus;
  account_classification: AccountClassification;
  password_hash: string | null;
  position?: string | null;
  area?: string | null;
  direct_reports?: number | null;
  avatar_url?: string | null;
  is_profile_completed?: boolean;
  company_name?: string;
  company_status: EntityStatus;
}

interface SessionJoinRow {
  session_id: string;
  user_id: string;
  company_id: string;
  expires_at: string | Date;
  absolute_expires_at: string | Date;
  revoked_at: string | Date | null;
  last_seen_at: string | Date;
  role: UserRole;
  email: string;
  name: string;
  account_classification: AccountClassification;
  position?: string | null;
  area?: string | null;
  direct_reports?: number | null;
  avatar_url?: string | null;
  is_profile_completed?: boolean;
  company_name?: string;
  user_status: EntityStatus;
  company_status: EntityStatus;
}

function toDate(val: string | Date | null | undefined): Date | null {
  if (!val) return null;
  return val instanceof Date ? val : new Date(val);
}

async function recordFailedLoginAttemptTx(
  executor: DbQueryExecutor,
  identifierHash: string,
  now: Date
): Promise<{ lockedUntil: Date | null; failedCount: number }> {
  const existingRes = await executor.query<LoginAttemptRow>(
    `SELECT identifier_hash, failed_count, first_failed_at, locked_until
     FROM auth_login_attempts
     WHERE identifier_hash = $1
     FOR UPDATE`,
    [identifierHash]
  );

  const existing = existingRes.rows[0];
  const windowStart = existing ? toDate(existing.first_failed_at) : null;
  const windowExpired =
    !windowStart || now.getTime() - windowStart.getTime() > LOGIN_ATTEMPT_WINDOW_MS;

  const nextFailedCount = windowExpired ? 1 : existing.failed_count + 1;
  const nextFirstFailedAt = windowExpired ? now : windowStart;
  const nextLockedUntil =
    nextFailedCount >= LOGIN_MAX_FAILED_ATTEMPTS
      ? new Date(now.getTime() + LOGIN_LOCKOUT_DURATION_MS)
      : null;

  await executor.query(
    `INSERT INTO auth_login_attempts (
       identifier_hash,
       failed_count,
       first_failed_at,
       locked_until,
       updated_at
     ) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (identifier_hash) DO UPDATE
       SET failed_count = $2,
           first_failed_at = $3,
           locked_until = $4,
           updated_at = $5`,
    [
      identifierHash,
      nextFailedCount,
      nextFirstFailedAt.toISOString(),
      nextLockedUntil ? nextLockedUntil.toISOString() : null,
      now.toISOString(),
    ]
  );

  return { lockedUntil: nextLockedUntil, failedCount: nextFailedCount };
}

/**
 * Inicio de sesion en servidor con Argon2id, bloqueo tras 5 intentos fallidos
 * durante 15 minutos, y creacion de sesion revocable de 7 dias / tope 30 dias.
 */
export async function loginWithPasswordTx(
  executor: DbQueryExecutor,
  params: {
    email: string;
    password: string;
    now?: Date;
  }
): Promise<{
  session: AuthenticatedSession;
  sessionToken: string;
  csrfToken: string;
}> {
  const now = params.now ?? new Date();
  const normalizedEmail = normalizeEmail(params.email);
  if (!normalizedEmail || typeof params.password !== 'string') {
    throw new AuthPolicyError(
      400,
      'INVALID_LOGIN_INPUT',
      'Correo y contrasena requeridos.'
    );
  }

  const identifierHash = sha256Hex(normalizedEmail);

  const lockRes = await executor.query<LoginAttemptRow>(
    `SELECT identifier_hash, failed_count, first_failed_at, locked_until
     FROM auth_login_attempts
     WHERE identifier_hash = $1`,
    [identifierHash]
  );
  const lockRow = lockRes.rows[0];
  const lockedUntil = lockRow ? toDate(lockRow.locked_until) : null;
  if (lockedUntil && lockedUntil.getTime() > now.getTime()) {
    const retryAfterSeconds = Math.ceil(
      (lockedUntil.getTime() - now.getTime()) / 1000
    );
    throw new AuthPolicyError(
      429,
      'LOGIN_RATE_LIMITED',
      'Demasiados intentos fallidos. Intenta de nuevo mas tarde.',
      retryAfterSeconds
    );
  }

  const userRes = await executor.query<LoginUserRow>(
    `SELECT u.id, u.company_id, u.role, u.email, u.name, u.status,
            u.account_classification, u.password_hash,
            u.position, u.area, u.direct_reports, u.avatar_url, u.is_profile_completed,
            c.name AS company_name, c.status AS company_status
     FROM users u
     JOIN companies c ON c.id = u.company_id
     WHERE LOWER(TRIM(u.email)) = $1`,
    [normalizedEmail]
  );

  const user = userRes.rows[0];
  const passwordValid = await verifyPasswordHash(
    params.password,
    user?.password_hash
  );

  if (!user || !passwordValid) {
    const attemptState = await recordFailedLoginAttemptTx(
      executor,
      identifierHash,
      now
    );
    if (attemptState.lockedUntil) {
      throw new AuthPolicyError(
        429,
        'LOGIN_RATE_LIMITED',
        'Cuenta bloqueada temporalmente por intentos fallidos durante 15 minutos.',
        Math.ceil(LOGIN_LOCKOUT_DURATION_MS / 1000)
      );
    }
    throw new AuthPolicyError(
      401,
      'INVALID_CREDENTIALS',
      'Credenciales invalidas.'
    );
  }

  if (user.status !== 'active' || user.company_status !== 'active') {
    throw new AuthPolicyError(
      403,
      'ACCOUNT_INACTIVE',
      'La cuenta o empresa se encuentra inactiva.'
    );
  }

  // Limpiar contador tras autenticacion exitosa
  await executor.query(
    `DELETE FROM auth_login_attempts WHERE identifier_hash = $1`,
    [identifierHash]
  );

  const sessionToken = generateOpaqueToken(32);
  const csrfToken = generateOpaqueToken(24);
  const tokenHash = sha256Hex(sessionToken);
  const expiresAt = new Date(now.getTime() + SESSION_DURATION_MS);
  const absoluteExpiresAt = new Date(now.getTime() + SESSION_ABSOLUTE_MAX_MS);

  const insertRes = await executor.query<{ id: string }>(
    `INSERT INTO auth_sessions (
       user_id,
       company_id,
       token_hash,
       expires_at,
       absolute_expires_at,
       last_seen_at,
       created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $6)
     RETURNING id`,
    [
      user.id,
      user.company_id,
      tokenHash,
      expiresAt.toISOString(),
      absoluteExpiresAt.toISOString(),
      now.toISOString(),
    ]
  );

  return {
    session: {
      sessionId: insertRes.rows[0]?.id ?? 'session_created',
      actor: {
        userId: user.id,
        companyId: user.company_id,
        role: user.role,
      },
      userEmail: user.email,
      userName: user.name,
      companyName: user.company_name,
      position: user.position ?? null,
      area: user.area ?? null,
      directReports: user.direct_reports ?? null,
      avatarUrl: user.avatar_url ?? null,
      isProfileCompleted:
        typeof user.is_profile_completed === 'boolean'
          ? user.is_profile_completed
          : undefined,
      accountClassification: user.account_classification,
      expiresAt: expiresAt.toISOString(),
      absoluteExpiresAt: absoluteExpiresAt.toISOString(),
      renewed: false,
    },
    sessionToken,
    csrfToken,
  };
}

/**
 * Valida cookie de sesion contra auth_sessions + users + companies.
 * Aplica expiracion de 7 dias, tope absoluto de 30 dias, renovacion deslizante
 * y rechazo inmediato si la sesion fue revocada o el usuario/empresa desactivados.
 */
export async function authenticateSessionTx(
  executor: DbQueryExecutor,
  params: {
    sessionToken: string;
    now?: Date;
  }
): Promise<AuthenticatedSession> {
  const now = params.now ?? new Date();
  if (!params.sessionToken) {
    throw new AuthPolicyError(401, 'SESSION_MISSING', 'Sesion no autenticada.');
  }

  const tokenHash = sha256Hex(params.sessionToken);
  const res = await executor.query<SessionJoinRow>(
    `SELECT s.id AS session_id, s.user_id, s.company_id, s.expires_at,
            s.absolute_expires_at, s.revoked_at, s.last_seen_at,
            u.role, u.email, u.name, u.account_classification,
            u.position, u.area, u.direct_reports, u.avatar_url, u.is_profile_completed,
            c.name AS company_name, u.status AS user_status, c.status AS company_status
     FROM auth_sessions s
     JOIN users u ON u.id = s.user_id AND u.company_id = s.company_id
     JOIN companies c ON c.id = u.company_id
     WHERE s.token_hash = $1`,
    [tokenHash]
  );

  const row = res.rows[0];
  if (!row) {
    throw new AuthPolicyError(401, 'SESSION_NOT_FOUND', 'Sesion invalida.');
  }
  if (row.revoked_at !== null) {
    throw new AuthPolicyError(401, 'SESSION_REVOKED', 'La sesion fue revocada.');
  }

  const expiresAt = toDate(row.expires_at)!;
  const absoluteExpiresAt = toDate(row.absolute_expires_at)!;
  const lastSeenAt = toDate(row.last_seen_at) ?? now;

  if (
    expiresAt.getTime() <= now.getTime() ||
    absoluteExpiresAt.getTime() <= now.getTime()
  ) {
    throw new AuthPolicyError(401, 'SESSION_EXPIRED', 'La sesion ha expirado.');
  }

  if (row.user_status !== 'active' || row.company_status !== 'active') {
    await executor.query(
      `UPDATE auth_sessions
       SET revoked_at = $2
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [row.user_id, now.toISOString()]
    );
    throw new AuthPolicyError(
      401,
      'USER_OR_COMPANY_INACTIVE',
      'La cuenta o empresa se encuentra inactiva.'
    );
  }

  const shouldRenew =
    now.getTime() - lastSeenAt.getTime() >= SESSION_RENEWAL_INTERVAL_MS;
  let effectiveExpiresAt = expiresAt;
  let renewed = false;

  if (shouldRenew) {
    const candidateMs = Math.min(
      now.getTime() + SESSION_DURATION_MS,
      absoluteExpiresAt.getTime()
    );
    effectiveExpiresAt = new Date(candidateMs);
    renewed = effectiveExpiresAt.getTime() > expiresAt.getTime();

    await executor.query(
      `UPDATE auth_sessions
       SET expires_at = $2,
           last_seen_at = $3
       WHERE id = $1`,
      [row.session_id, effectiveExpiresAt.toISOString(), now.toISOString()]
    );
  }

  return {
    sessionId: row.session_id,
    actor: {
      userId: row.user_id,
      companyId: row.company_id,
      role: row.role,
    },
    userEmail: row.email,
    userName: row.name,
    companyName: row.company_name,
    position: row.position ?? null,
    area: row.area ?? null,
    directReports: row.direct_reports ?? null,
    avatarUrl: row.avatar_url ?? null,
    isProfileCompleted:
      typeof row.is_profile_completed === 'boolean'
        ? row.is_profile_completed
        : undefined,
    accountClassification: row.account_classification,
    expiresAt: effectiveExpiresAt.toISOString(),
    absoluteExpiresAt: absoluteExpiresAt.toISOString(),
    renewed,
  };
}

export async function logoutSessionTx(
  executor: DbQueryExecutor,
  sessionToken: string,
  now: Date = new Date()
): Promise<void> {
  if (!sessionToken) return;
  const tokenHash = sha256Hex(sessionToken);
  await executor.query(
    `UPDATE auth_sessions
     SET revoked_at = $2
     WHERE token_hash = $1 AND revoked_at IS NULL`,
    [tokenHash, now.toISOString()]
  );
}

export async function revokeAllUserSessionsTx(
  executor: DbQueryExecutor,
  userId: string,
  now: Date = new Date()
): Promise<void> {
  await executor.query(
    `UPDATE auth_sessions
     SET revoked_at = $2
     WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId, now.toISOString()]
  );
}

interface ResetUserLookupRow {
  id: string;
  email: string;
  status: EntityStatus;
  company_status: EntityStatus;
}

/**
 * Genera token unico de recuperacion de acceso con vigencia de 30 minutos.
 * El endpoint HTTP responde siempre mensaje generico sin filtrar si el correo existe.
 */
export async function requestPasswordResetTx(
  executor: DbQueryExecutor,
  params: {
    email: string;
    now?: Date;
  }
): Promise<{ created: boolean; resetToken?: string; expiresAt?: string }> {
  const now = params.now ?? new Date();
  const normalizedEmail = normalizeEmail(params.email);
  if (!normalizedEmail) {
    return { created: false };
  }

  const userRes = await executor.query<ResetUserLookupRow>(
    `SELECT u.id, u.email, u.status, c.status AS company_status
     FROM users u
     JOIN companies c ON c.id = u.company_id
     WHERE LOWER(TRIM(u.email)) = $1`,
    [normalizedEmail]
  );

  const user = userRes.rows[0];
  if (!user || user.status !== 'active' || user.company_status !== 'active') {
    return { created: false };
  }

  const resetToken = generateOpaqueToken(32);
  const tokenHash = sha256Hex(resetToken);
  const expiresAt = new Date(now.getTime() + PASSWORD_RESET_TTL_MS);

  await executor.query(
    `INSERT INTO password_reset_tokens (
       user_id,
       token_hash,
       expires_at,
       created_at
     ) VALUES ($1, $2, $3, $4)`,
    [user.id, tokenHash, expiresAt.toISOString(), now.toISOString()]
  );

  return {
    created: true,
    resetToken,
    expiresAt: expiresAt.toISOString(),
  };
}

interface ClaimedResetRow {
  user_id: string;
}

/**
 * Valida token de recuperacion (uso unico y <= 30 min), actualiza password_hash con Argon2id,
 * revoca todas las sesiones activas y limpia bloqueos previos.
 */
export async function confirmPasswordResetTx(
  executor: DbQueryExecutor,
  params: {
    resetToken: string;
    newPassword: string;
    now?: Date;
  }
): Promise<{ userId: string }> {
  const now = params.now ?? new Date();
  if (!params.resetToken) {
    throw new AuthPolicyError(
      400,
      'RESET_TOKEN_MISSING',
      'Token de recuperacion requerido.'
    );
  }

  const normalizedPassword = assertPasswordMeetsPolicy(params.newPassword);
  const tokenHash = sha256Hex(params.resetToken);

  const claimRes = await executor.query<ClaimedResetRow>(
    `UPDATE password_reset_tokens
     SET used_at = $2
     WHERE token_hash = $1
       AND used_at IS NULL
       AND expires_at > $2
     RETURNING user_id`,
    [tokenHash, now.toISOString()]
  );

  const claimed = claimRes.rows[0];
  if (!claimed) {
    throw new AuthPolicyError(
      409,
      'RESET_TOKEN_INVALID_OR_EXPIRED',
      'El enlace de recuperacion es invalido, ya fue utilizado o expiro.'
    );
  }

  const passwordHash = await hashPasswordArgon2id(normalizedPassword);

  const userRes = await executor.query<{ email: string }>(
    `UPDATE users
     SET password_hash = $2,
         updated_at = $3
     WHERE id = $1 AND status = 'active'
     RETURNING email`,
    [claimed.user_id, passwordHash, now.toISOString()]
  );

  const updatedUser = userRes.rows[0];
  if (!updatedUser) {
    throw new AuthPolicyError(
      403,
      'ACCOUNT_INACTIVE',
      'La cuenta no esta activa.'
    );
  }

  await revokeAllUserSessionsTx(executor, claimed.user_id, now);
  await executor.query(
    `DELETE FROM auth_login_attempts WHERE identifier_hash = $1`,
    [sha256Hex(normalizeEmail(updatedUser.email))]
  );

  return { userId: claimed.user_id };
}
