import {
  authenticateSessionTx,
  AuthPolicyError,
  buildClearSessionCookieHeaders,
  buildSessionCookieHeaders,
  CSRF_COOKIE_NAME,
  getAllowedOrigins,
  getHeaderValue,
  loginWithPasswordTx,
  logoutSessionTx,
  parseCookies,
  requestPasswordResetTx,
  confirmPasswordResetTx,
  SESSION_COOKIE_NAME,
  verifyCsrfProtection,
  verifyRequestOrigin,
} from './auth.js';
import {
  assertCanReadPersonalData,
  assertConsentOwner,
  ConsentPolicyError,
  grantHrSummaryConsentTx,
  grantPersonalConsentTx,
  revokeHrSummaryConsentTx,
  revokePersonalConsentTx,
  syncAuthorizedHrSummaryTx,
  syncAuthorizedPersonalDataTx,
} from './consent.js';
import {
  acceptInvitationTx,
  createInvitationTx,
  InvitationPolicyError,
  revokeInvitationTx,
  sendV2InvitationEmail,
  type InvitationEmailSenderClient,
} from './invitations.js';
import {
  dispatchHrWelcomeEmail,
  retryHrWelcomeEmailForUser,
  type HrWelcomeEmailEventRecord,
  type HrWelcomeEmailSenderClient,
} from './hrWelcomeEmail.js';
import {
  createCompanyTx,
  listCompaniesForActorTx,
  updateCompanyContextTx,
} from './companies.js';
import { PasswordPolicyError } from './password.js';
import {
  assertQuotaValuesValid,
  getLockedCompanySeatUsageTx,
  QuotaPolicyError,
  updateCompanyQuotasWithAuditTx,
} from './quotas.js';
import {
  deactivateUserAndRevokeSessionsTx,
  listHrSummariesForActorTx,
  listUsersForActorTx,
  RbacPolicyError,
  requireRole,
  resolveScopedCompanyId,
  updateUserProfileTx,
} from './rbac.js';
import {
  DatabaseUnavailableError,
  withSupabaseTransaction,
} from './supabaseClient.js';
import {
  processStage5Followups,
  Stage5CronAuthError,
  Stage5ValidationError,
  syncStage5MentorshipTrackerTx,
  verifyCronSecretAuthorization,
  type Stage5EmailSenderClient,
} from './stage5Followups.js';
import {
  appendMentorshipMessagesTx,
  createMentorshipTx,
  deleteQaMentorshipTx,
  getMentorshipByIdTx,
  listMentorshipsForActorTx,
  MentorshipValidationError,
  migrateLocalMentorshipTx,
  updateMentorshipTx,
} from './mentorships.js';
import type {
  DbPersonalConsentRecord,
  DbQueryExecutor,
  PersonalConsentPurpose,
  PersonalConsentStatus,
  UserRole,
} from './types.js';

export interface HttpHandlerRequest {
  method?: string;
  url?: string;
  query?: Record<string, string | string[] | undefined>;
  headers?: Record<string, string | string[] | undefined>;
  body?: unknown;
}

export interface HttpHandlerResponse {
  status(code: number): HttpHandlerResponse;
  json(payload: unknown): unknown;
  setHeader(name: string, value: string | string[]): void;
  end(): unknown;
}

function getQueryParam(
  req: HttpHandlerRequest,
  key: string
): string | undefined {
  if (req.query && key in req.query) {
    const val = req.query[key];
    return Array.isArray(val) ? val[0] : val;
  }
  if (req.url) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      return parsed.searchParams.get(key) ?? undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function applySafeCorsHeaders(
  req: HttpHandlerRequest,
  res: HttpHandlerResponse,
  methods: string
): void {
  const originHeader = getHeaderValue(req.headers, 'origin')?.trim();
  const allowedOrigins = getAllowedOrigins(req);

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
  res.setHeader('Cache-Control', 'no-store');
}

function parseJsonBody(rawBody: unknown): Record<string, unknown> {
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

export class InvitationEnvironmentError extends Error {
  public readonly statusCode = 500 as const;
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'InvitationEnvironmentError';
    this.code = code;
  }
}

export function resolveInvitationBaseUrl(
  env: NodeJS.ProcessEnv = process.env
): string | undefined {
  const isStagingPreview =
    env.VERCEL_ENV?.trim().toLowerCase() === 'preview' &&
    env.VERCEL_GIT_COMMIT_REF?.trim() === 'staging';

  if (!isStagingPreview) {
    return undefined;
  }

  const raw = env.STAGING_PUBLIC_URL?.trim() || '';
  if (!raw) {
    throw new InvitationEnvironmentError(
      'STAGING_PUBLIC_URL_NOT_CONFIGURED',
      'No se puede generar el enlace de invitación en Staging porque STAGING_PUBLIC_URL no está configurada.'
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new InvitationEnvironmentError(
      'STAGING_PUBLIC_URL_INVALID',
      'No se puede generar el enlace de invitación en Staging porque STAGING_PUBLIC_URL no es una URL válida.'
    );
  }

  if (
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new InvitationEnvironmentError(
      'STAGING_PUBLIC_URL_INVALID',
      'No se puede generar el enlace de invitación en Staging porque STAGING_PUBLIC_URL debe ser una URL base válida.'
    );
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${normalizedPath}`;
}

export function buildV2InvitationUrl(
  invitationPath: string,
  env: NodeJS.ProcessEnv = process.env
): string | undefined {
  const baseUrl = resolveInvitationBaseUrl(env);
  if (!baseUrl) return undefined;
  const normalizedPath = invitationPath.startsWith('/')
    ? invitationPath
    : `/${invitationPath}`;
  return `${baseUrl}${normalizedPath}`;
}

function extractValidHttpOrigin(rawUrl: string | undefined): string | undefined {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    if (!parsed.hostname) return undefined;
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return undefined;
  }
}

export function resolveInvitationEmailActivationUrl(
  req: HttpHandlerRequest,
  invitationPath: string,
  stagingInvitationUrl?: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  if (stagingInvitationUrl) {
    return stagingInvitationUrl;
  }

  const normalizedPath = invitationPath.startsWith('/')
    ? invitationPath
    : `/${invitationPath}`;

  const originHeader = extractValidHttpOrigin(
    getHeaderValue(req.headers, 'origin')
  );
  if (originHeader) {
    return `${originHeader}${normalizedPath}`;
  }

  const forwardedHost = getHeaderValue(req.headers, 'x-forwarded-host');
  const host = forwardedHost || getHeaderValue(req.headers, 'host');
  const protoHeader = getHeaderValue(req.headers, 'x-forwarded-proto');
  if (host) {
    const cleanHost = host.split(',')[0].trim();
    if (cleanHost) {
      const proto =
        protoHeader?.split(',')[0].trim() ||
        (cleanHost.startsWith('localhost') || cleanHost.startsWith('127.0.0.1')
          ? 'http'
          : 'https');
      return `${proto}://${cleanHost}${normalizedPath}`;
    }
  }

  const envOrigin =
    extractValidHttpOrigin(env.APP_URL) ||
    extractValidHttpOrigin(env.APP_ORIGIN?.split(',')[0]);
  if (envOrigin) {
    return `${envOrigin}${normalizedPath}`;
  }

  return normalizedPath;
}

function sendErrorResponse(res: HttpHandlerResponse, error: unknown): void {
  if (
    error instanceof AuthPolicyError ||
    error instanceof QuotaPolicyError ||
    error instanceof ConsentPolicyError ||
    error instanceof InvitationPolicyError ||
    error instanceof InvitationEnvironmentError ||
    error instanceof RbacPolicyError ||
    error instanceof PasswordPolicyError ||
    error instanceof DatabaseUnavailableError ||
    error instanceof Stage5CronAuthError ||
    error instanceof Stage5ValidationError ||
    error instanceof MentorshipValidationError
  ) {
    const payload: Record<string, unknown> = {
      success: false,
      error: error.code,
      message: error.message,
    };
    if (error instanceof ConsentPolicyError && error.authoritativeState) {
      payload.authoritativeState = error.authoritativeState;
    }
    if (error instanceof MentorshipValidationError && error.details) {
      payload.details = error.details;
    }
    if (error instanceof AuthPolicyError && error.retryAfterSeconds) {
      res.setHeader('Retry-After', String(error.retryAfterSeconds));
    }
    res.status(error.statusCode).json(payload);
    return;
  }

  res.status(500).json({
    success: false,
    error: 'INTERNAL_SERVER_ERROR',
    message: 'Error interno al procesar la solicitud.',
  });
}

async function authenticateFromRequestTx(
  executor: DbQueryExecutor,
  req: HttpHandlerRequest,
  now: Date
) {
  const cookies = parseCookies(getHeaderValue(req.headers, 'cookie'));
  const sessionToken = cookies[SESSION_COOKIE_NAME] || '';
  const session = await authenticateSessionTx(executor, {
    sessionToken,
    now,
  });
  return { session, sessionToken, csrfToken: cookies[CSRF_COOKIE_NAME] || '' };
}

export async function handleV2Auth(
  req: HttpHandlerRequest,
  res: HttpHandlerResponse,
  dbOverride?: DbQueryExecutor,
  now: Date = new Date()
): Promise<void> {
  applySafeCorsHeaders(req, res, 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  try {
    const action = getQueryParam(req, 'action') || 'session';
    const body = parseJsonBody(req.body);

    if (req.method === 'GET' && action === 'session') {
      const authState = await withSupabaseTransaction(
        (tx) => authenticateFromRequestTx(tx, req, now),
        dbOverride
      );
      if (authState.session.renewed && authState.sessionToken) {
        res.setHeader(
          'Set-Cookie',
          buildSessionCookieHeaders({
            sessionToken: authState.sessionToken,
            csrfToken: authState.csrfToken,
            expiresAt: new Date(authState.session.expiresAt),
            now,
          })
        );
      }
      res.status(200).json({
        success: true,
        authenticated: true,
        user: {
          id: authState.session.actor.userId,
          companyId: authState.session.actor.companyId,
          companyName: authState.session.companyName,
          role: authState.session.actor.role,
          email: authState.session.userEmail,
          name: authState.session.userName,
          position: authState.session.position ?? undefined,
          area: authState.session.area ?? undefined,
          directReports: authState.session.directReports ?? undefined,
          avatarUrl: authState.session.avatarUrl ?? undefined,
          isProfileCompleted: authState.session.isProfileCompleted,
          accountClassification: authState.session.accountClassification,
        },
        csrfToken: authState.csrfToken || null,
        expiresAt: authState.session.expiresAt,
      });
      return;
    }

    if (req.method === 'POST' && action === 'login') {
      verifyRequestOrigin(req);
      const result = await withSupabaseTransaction(
        (tx) =>
          loginWithPasswordTx(tx, {
            email: String(body.email || ''),
            password: String(body.password || ''),
            now,
          }),
        dbOverride
      );

      res.setHeader(
        'Set-Cookie',
        buildSessionCookieHeaders({
          sessionToken: result.sessionToken,
          csrfToken: result.csrfToken,
          expiresAt: new Date(result.session.expiresAt),
          now,
        })
      );

      res.status(200).json({
        success: true,
        authenticated: true,
        user: {
          id: result.session.actor.userId,
          companyId: result.session.actor.companyId,
          companyName: result.session.companyName,
          role: result.session.actor.role,
          email: result.session.userEmail,
          name: result.session.userName,
          position: result.session.position ?? undefined,
          area: result.session.area ?? undefined,
          directReports: result.session.directReports ?? undefined,
          avatarUrl: result.session.avatarUrl ?? undefined,
          isProfileCompleted: result.session.isProfileCompleted,
          accountClassification: result.session.accountClassification,
        },
        csrfToken: result.csrfToken,
        expiresAt: result.session.expiresAt,
      });
      return;
    }

    if (req.method === 'POST' && action === 'logout') {
      verifyCsrfProtection(req);
      const cookies = parseCookies(getHeaderValue(req.headers, 'cookie'));
      const sessionToken = cookies[SESSION_COOKIE_NAME] || '';
      await withSupabaseTransaction(
        (tx) => logoutSessionTx(tx, sessionToken, now),
        dbOverride
      );
      res.setHeader('Set-Cookie', buildClearSessionCookieHeaders());
      res.status(200).json({ success: true });
      return;
    }

    if (req.method === 'POST' && action === 'request-reset') {
      verifyRequestOrigin(req);
      await withSupabaseTransaction(
        (tx) =>
          requestPasswordResetTx(tx, {
            email: String(body.email || ''),
            now,
          }),
        dbOverride
      );
      // Nunca revelar si el correo existe ni exponer el token en la respuesta HTTP
      res.status(200).json({
        success: true,
        message:
          'Si el correo corresponde a una cuenta activa, se generara un enlace de recuperacion.',
      });
      return;
    }

    if (req.method === 'POST' && action === 'confirm-reset') {
      verifyRequestOrigin(req);
      await withSupabaseTransaction(
        (tx) =>
          confirmPasswordResetTx(tx, {
            resetToken: String(body.token || ''),
            newPassword: String(body.newPassword || ''),
            now,
          }),
        dbOverride
      );
      res.setHeader('Set-Cookie', buildClearSessionCookieHeaders());
      res.status(200).json({
        success: true,
        message: 'Contrasena actualizada y sesiones anteriores revocadas.',
      });
      return;
    }

    res.status(405).json({ success: false, error: 'METHOD_NOT_ALLOWED' });
  } catch (error) {
    sendErrorResponse(res, error);
  }
}

export async function handleV2Companies(
  req: HttpHandlerRequest,
  res: HttpHandlerResponse,
  dbOverride?: DbQueryExecutor,
  now: Date = new Date()
): Promise<void> {
  applySafeCorsHeaders(req, res, 'GET,POST,PATCH,OPTIONS');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  try {
    const body = parseJsonBody(req.body);
    const scope = getQueryParam(req, 'scope');
    const action = getQueryParam(req, 'action');
    const requestedCompanyId =
      getQueryParam(req, 'companyId') ??
      (typeof body.companyId === 'string' ? body.companyId : undefined);

    if (req.method === 'GET') {
      if (requestedCompanyId && scope !== 'catalog') {
        const data = await withSupabaseTransaction(async (tx) => {
          const { session } = await authenticateFromRequestTx(tx, req, now);
          requireRole(session.actor, ['admin', 'hr']);
          const companyId = resolveScopedCompanyId(
            session.actor,
            requestedCompanyId
          );
          return getLockedCompanySeatUsageTx(tx, companyId, now);
        }, dbOverride);

        res.status(200).json({ success: true, ...data });
        return;
      }

      const companies = await withSupabaseTransaction(async (tx) => {
        const { session } = await authenticateFromRequestTx(tx, req, now);
        requireRole(session.actor, ['admin', 'hr', 'leader']);
        return listCompaniesForActorTx(tx, session.actor);
      }, dbOverride);

      res.status(200).json({ success: true, companies });
      return;
    }

    if (req.method === 'POST') {
      verifyCsrfProtection(req);
      const company = await withSupabaseTransaction(async (tx) => {
        const { session } = await authenticateFromRequestTx(tx, req, now);
        return createCompanyTx(tx, {
          actor: session.actor,
          id: typeof body.id === 'string' ? body.id : undefined,
          name: String(body.name || ''),
          leaderSeatLimit:
            body.leaderSeatLimit !== undefined
              ? Number(body.leaderSeatLimit)
              : undefined,
          hrSeatLimit:
            body.hrSeatLimit !== undefined ? Number(body.hrSeatLimit) : undefined,
          isTestCompany: Boolean(body.isTestCompany),
          industry: typeof body.industry === 'string' ? body.industry : undefined,
          values: typeof body.values === 'string' ? body.values : undefined,
          philosophy:
            typeof body.philosophy === 'string' ? body.philosophy : undefined,
          culture: typeof body.culture === 'string' ? body.culture : undefined,
          workRhythm:
            typeof body.workRhythm === 'string' ? body.workRhythm : undefined,
          expectedCompetencies: Array.isArray(body.expectedCompetencies)
            ? body.expectedCompetencies.map((c) => String(c))
            : undefined,
          webLinks: Array.isArray(body.webLinks) ? body.webLinks : undefined,
          attachments: Array.isArray(body.attachments)
            ? body.attachments
            : undefined,
          now,
        });
      }, dbOverride);

      res.status(201).json({ success: true, company });
      return;
    }

    if (req.method === 'PATCH') {
      verifyCsrfProtection(req);
      if (action === 'context') {
        const company = await withSupabaseTransaction(async (tx) => {
          const { session } = await authenticateFromRequestTx(tx, req, now);
          requireRole(session.actor, ['admin']);
          const companyId = resolveScopedCompanyId(
            session.actor,
            requestedCompanyId
          );
          return updateCompanyContextTx(tx, {
            actor: session.actor,
            companyId,
            name: typeof body.name === 'string' ? body.name : undefined,
            status:
              body.status === 'active' || body.status === 'inactive'
                ? body.status
                : undefined,
            industry:
              typeof body.industry === 'string' ? body.industry : undefined,
            values: typeof body.values === 'string' ? body.values : undefined,
            philosophy:
              typeof body.philosophy === 'string' ? body.philosophy : undefined,
            culture: typeof body.culture === 'string' ? body.culture : undefined,
            workRhythm:
              typeof body.workRhythm === 'string' ? body.workRhythm : undefined,
            expectedCompetencies: Array.isArray(body.expectedCompetencies)
              ? body.expectedCompetencies.map((c) => String(c))
              : undefined,
            webLinks: Array.isArray(body.webLinks) ? body.webLinks : undefined,
            attachments: Array.isArray(body.attachments)
              ? body.attachments
              : undefined,
            now,
          });
        }, dbOverride);

        res.status(200).json({ success: true, company });
        return;
      }

      const data = await withSupabaseTransaction(async (tx) => {
        const { session } = await authenticateFromRequestTx(tx, req, now);
        requireRole(session.actor, ['admin']);
        const companyId = resolveScopedCompanyId(
          session.actor,
          requestedCompanyId
        );
        assertQuotaValuesValid(body.leaderSeatLimit, body.hrSeatLimit);
        return updateCompanyQuotasWithAuditTx(tx, {
          companyId,
          actorUserId: session.actor.userId,
          actorRole: session.actor.role,
          newLeaderSeatLimit: body.leaderSeatLimit as number,
          newHrSeatLimit: body.hrSeatLimit as number,
          reason: typeof body.reason === 'string' ? body.reason : undefined,
          now,
        });
      }, dbOverride);

      res.status(200).json({ success: true, ...data });
      return;
    }

    res.status(405).json({ success: false, error: 'METHOD_NOT_ALLOWED' });
  } catch (error) {
    sendErrorResponse(res, error);
  }
}

export async function handleV2Users(
  req: HttpHandlerRequest,
  res: HttpHandlerResponse,
  dbOverride?: DbQueryExecutor,
  now: Date = new Date(),
  deps?: {
    env?: NodeJS.ProcessEnv;
    resendClient?: HrWelcomeEmailSenderClient;
  }
): Promise<void> {
  applySafeCorsHeaders(req, res, 'GET,POST,PUT,PATCH,OPTIONS');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  try {
    const body = parseJsonBody(req.body);
    const action = getQueryParam(req, 'action');

    if (req.method === 'GET') {
      const requestedCompanyId = getQueryParam(req, 'companyId');
      const includeDetails = getQueryParam(req, 'view') === 'directory';
      const users = await withSupabaseTransaction(async (tx) => {
        const { session } = await authenticateFromRequestTx(tx, req, now);
        return listUsersForActorTx(tx, session.actor, requestedCompanyId, {
          includeDetails,
        });
      }, dbOverride, deps?.env);

      res.status(200).json({ success: true, users });
      return;
    }

    if (
      (req.method === 'POST' || req.method === 'PATCH') &&
      action === 'complete-profile'
    ) {
      verifyCsrfProtection(req);
      const updatedUser = await withSupabaseTransaction(async (tx) => {
        const { session } = await authenticateFromRequestTx(tx, req, now);
        return updateUserProfileTx(tx, {
          actor: session.actor,
          targetUserId: session.actor.userId,
          markProfileCompleted: true,
          updates: {
            name: body.name,
            position: body.position,
            area: body.area,
            directReports: body.directReports ?? body.personasACargo,
            avatarUrl: body.avatarUrl,
            birthDate: body.birthDate ?? body.fechaNacimiento,
            whatsapp: body.whatsapp,
          },
          now,
        });
      }, dbOverride, deps?.env);

      res.status(200).json({ success: true, user: updatedUser });
      return;
    }

    if (req.method === 'POST' && action === 'retry-hr-welcome') {
      verifyCsrfProtection(req, deps?.env);
      await withSupabaseTransaction(async (tx) => {
        const { session } = await authenticateFromRequestTx(tx, req, now);
        requireRole(session.actor, ['admin']);
      }, dbOverride, deps?.env);

      const rawUserId =
        typeof body.userId === 'string'
          ? body.userId
          : getQueryParam(req, 'userId') ?? getQueryParam(req, 'id') ?? '';
      const targetUserId = rawUserId.trim();
      if (!targetUserId) {
        res.status(400).json({
          success: false,
          error: 'USER_ID_REQUIRED',
          message:
            'Debes indicar el ID del usuario para reintentar su correo de bienvenida.',
        });
        return;
      }

      const retryResult = await retryHrWelcomeEmailForUser({
        userId: targetUserId,
        requestHeaders: req.headers,
        dbOverride,
        env: deps?.env,
        resendClient: deps?.resendClient,
        now,
      });

      if (retryResult.errorCode === 'HR_WELCOME_EVENT_NOT_FOUND') {
        res.status(404).json({
          success: false,
          error: retryResult.errorCode,
          message: retryResult.errorMessage,
        });
        return;
      }

      if (
        retryResult.errorCode === 'HR_WELCOME_MAX_ATTEMPTS_EXCEEDED' ||
        retryResult.errorCode === 'HR_WELCOME_DISPATCH_IN_PROGRESS' ||
        retryResult.errorCode === 'HR_WELCOME_MANUAL_REVIEW_REQUIRED'
      ) {
        res.status(409).json({
          success: false,
          error: retryResult.errorCode,
          message: retryResult.errorMessage,
          ...(retryResult.requiresManualReview
            ? { requiresManualReview: true }
            : {}),
          result: retryResult,
        });
        return;
      }

      res.status(200).json({
        success: true,
        result: retryResult,
      });
      return;
    }

    if (
      req.method === 'PUT' ||
      (req.method === 'PATCH' && action === 'update-profile')
    ) {
      verifyCsrfProtection(req);
      const updatedUser = await withSupabaseTransaction(async (tx) => {
        const { session } = await authenticateFromRequestTx(tx, req, now);
        const targetUserId =
          getQueryParam(req, 'id') ??
          (typeof body.userId === 'string' && body.userId.trim()
            ? body.userId.trim()
            : session.actor.userId);
        return updateUserProfileTx(tx, {
          actor: session.actor,
          targetUserId,
          markProfileCompleted: Boolean(
            body.isProfileCompleted ?? body.isProfileComplete
          ),
          updates: {
            name: body.name,
            position: body.position,
            area: body.area,
            directReports: body.directReports ?? body.personasACargo,
            avatarUrl: body.avatarUrl,
            birthDate: body.birthDate ?? body.fechaNacimiento,
            whatsapp: body.whatsapp,
            status: body.status,
            role: body.role,
            companyId: body.companyId,
          },
          now,
        });
      }, dbOverride);

      res.status(200).json({ success: true, user: updatedUser });
      return;
    }

    if (req.method === 'PATCH') {
      verifyCsrfProtection(req);
      if (action !== 'deactivate') {
        res.status(400).json({ success: false, error: 'INVALID_ACTION' });
        return;
      }

      const targetUserId = String(body.userId || '');
      const updatedUser = await withSupabaseTransaction(async (tx) => {
        const { session } = await authenticateFromRequestTx(tx, req, now);
        return deactivateUserAndRevokeSessionsTx(tx, {
          actor: session.actor,
          targetUserId,
          now,
        });
      }, dbOverride);

      res.status(200).json({ success: true, user: updatedUser });
      return;
    }

    res.status(405).json({ success: false, error: 'METHOD_NOT_ALLOWED' });
  } catch (error) {
    sendErrorResponse(res, error);
  }
}

export async function handleV2Invitations(
  req: HttpHandlerRequest,
  res: HttpHandlerResponse,
  dbOverride?: DbQueryExecutor,
  now: Date = new Date(),
  deps?: {
    env?: NodeJS.ProcessEnv;
    resendClient?: InvitationEmailSenderClient | HrWelcomeEmailSenderClient;
    welcomeResendClient?: HrWelcomeEmailSenderClient;
  }
): Promise<void> {
  applySafeCorsHeaders(req, res, 'GET,POST,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  try {
    const action = getQueryParam(req, 'action');
    const body = parseJsonBody(req.body);

    if (req.method === 'GET') {
      const requestedCompanyId = getQueryParam(req, 'companyId');
      const invitations = await withSupabaseTransaction(async (tx) => {
        const { session } = await authenticateFromRequestTx(tx, req, now);
        requireRole(session.actor, ['admin', 'hr']);
        const companyId = resolveScopedCompanyId(
          session.actor,
          requestedCompanyId
        );
        const rowsRes = await tx.query<{
          id: string;
          company_id: string;
          email: string;
          role: UserRole;
          status: string;
          expires_at: string | Date;
        }>(
          `SELECT id, company_id, email, role, status, expires_at
           FROM invitations
           WHERE company_id = $1
           ORDER BY created_at DESC`,
          [companyId]
        );
        return rowsRes.rows.map((r) => ({
          id: r.id,
          companyId: r.company_id,
          email: r.email,
          role: r.role,
          status: r.status,
          expiresAt:
            r.expires_at instanceof Date
              ? r.expires_at.toISOString()
              : String(r.expires_at),
        }));
      }, dbOverride);

      res.status(200).json({ success: true, invitations });
      return;
    }

    if (req.method === 'POST' && action === 'accept') {
      verifyRequestOrigin(req);
      const outboxCapture: { event: HrWelcomeEmailEventRecord | null } = {
        event: null,
      };
      const accepted = await withSupabaseTransaction(
        (tx) =>
          acceptInvitationTx(tx, {
            token: String(body.token || ''),
            name: String(body.name || ''),
            password: String(body.password || ''),
            enqueueWelcomeEmail: true,
            onWelcomeEmailEnqueued: (event) => {
              outboxCapture.event = event;
            },
            now,
          }),
        dbOverride,
        deps?.env
      );

      if (outboxCapture.event) {
        const eventToDispatch = outboxCapture.event;
        try {
          await dispatchHrWelcomeEmail({
            eventId: eventToDispatch.id,
            requestHeaders: req.headers,
            dbOverride,
            env: deps?.env,
            resendClient:
              deps?.welcomeResendClient ??
              (deps?.resendClient as HrWelcomeEmailSenderClient | undefined),
            now,
          });
        } catch (dispatchErr) {
          console.error(
            `[V2 Invitations] Error inesperado despachando bienvenida para evento ${eventToDispatch.id}:`,
            dispatchErr instanceof Error ? dispatchErr.message : 'UNKNOWN_ERROR'
          );
        }
      }

      res.status(201).json({
        success: true,
        user: accepted.user,
        invitation: accepted.invitation,
      });
      return;
    }

    if (req.method === 'POST') {
      verifyCsrfProtection(req);
      const activeEnv = deps?.env ?? process.env;
      const created = await withSupabaseTransaction(async (tx) => {
        const { session } = await authenticateFromRequestTx(tx, req, now);
        resolveInvitationBaseUrl(activeEnv);
        return createInvitationTx(tx, {
          actor: session.actor,
          companyId:
            typeof body.companyId === 'string' ? body.companyId : undefined,
          email: String(body.email || ''),
          role: body.role as UserRole,
          now,
        });
      }, dbOverride);

      const invitationPath = `/?inviteToken=${encodeURIComponent(created.invitationToken)}`;
      const invitationUrl = buildV2InvitationUrl(invitationPath, activeEnv);
      const activationUrl = resolveInvitationEmailActivationUrl(
        req,
        invitationPath,
        invitationUrl,
        activeEnv
      );

      const emailResult = await sendV2InvitationEmail({
        invitationId: created.invitation.id,
        toEmail: created.invitation.email,
        role: created.invitation.role,
        companyName: created.companyName,
        activationUrl,
        env: activeEnv,
        resendClient: deps?.resendClient as
          | InvitationEmailSenderClient
          | undefined,
      });

      res.status(201).json({
        success: true,
        invitation: created.invitation,
        invitationToken: created.invitationToken,
        invitationPath,
        ...(invitationUrl ? { invitationUrl } : {}),
        emailSent: emailResult.emailSent,
        ...(emailResult.emailId ? { emailId: emailResult.emailId } : {}),
        ...(emailResult.emailErrorCode
          ? { emailErrorCode: emailResult.emailErrorCode }
          : {}),
        ...(emailResult.emailError ? { emailError: emailResult.emailError } : {}),
      });
      return;
    }

    if (req.method === 'DELETE') {
      verifyCsrfProtection(req);
      const invitationId =
        getQueryParam(req, 'id') ??
        (typeof body.invitationId === 'string' ? body.invitationId : '');
      const revoked = await withSupabaseTransaction(async (tx) => {
        const { session } = await authenticateFromRequestTx(tx, req, now);
        return revokeInvitationTx(tx, {
          actor: session.actor,
          invitationId,
          now,
        });
      }, dbOverride);

      res.status(200).json({ success: true, invitation: revoked });
      return;
    }

    res.status(405).json({ success: false, error: 'METHOD_NOT_ALLOWED' });
  } catch (error) {
    sendErrorResponse(res, error);
  }
}

export async function handleV2Consents(
  req: HttpHandlerRequest,
  res: HttpHandlerResponse,
  dbOverride?: DbQueryExecutor,
  now: Date = new Date()
): Promise<void> {
  applySafeCorsHeaders(req, res, 'GET,POST,PUT,OPTIONS');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  try {
    const scope = getQueryParam(req, 'scope');
    const body = parseJsonBody(req.body);

    if (req.method === 'GET' && scope === 'hr-summaries') {
      const requestedCompanyId = getQueryParam(req, 'companyId');
      const summaries = await withSupabaseTransaction(async (tx) => {
        const { session } = await authenticateFromRequestTx(tx, req, now);
        return listHrSummariesForActorTx(tx, session.actor, requestedCompanyId);
      }, dbOverride);
      res.status(200).json({ success: true, summaries });
      return;
    }

    if (req.method === 'GET' && scope === 'personal') {
      const targetUserIdParam = getQueryParam(req, 'userId');
      const purpose = getQueryParam(req, 'purpose') as
        | PersonalConsentPurpose
        | undefined;
      if (
        purpose !== 'whatsapp_contact' &&
        purpose !== 'birthday_greetings'
      ) {
        res.status(400).json({ success: false, error: 'INVALID_PURPOSE' });
        return;
      }

      const personalData = await withSupabaseTransaction(async (tx) => {
        const { session } = await authenticateFromRequestTx(tx, req, now);
        const targetUserId = targetUserIdParam || session.actor.userId;

        const consentRes = await tx.query<{
          purpose: PersonalConsentPurpose;
          status: PersonalConsentStatus;
          consent_version: number;
          legal_notice_version: string;
          granted_at: string | Date | null;
          revoked_at: string | Date | null;
          updated_at: string | Date;
        }>(
          `SELECT purpose, status, consent_version, legal_notice_version,
                  granted_at, revoked_at, updated_at
           FROM user_consents
           WHERE user_id = $1 AND purpose = $2`,
          [targetUserId, purpose]
        );
        const row = consentRes.rows[0];
        const consentRecord: Pick<
          DbPersonalConsentRecord,
          'purpose' | 'status' | 'consentVersion'
        > | null = row
          ? {
              purpose: row.purpose,
              status: row.status,
              consentVersion: row.consent_version,
            }
          : null;

        assertCanReadPersonalData(
          session.actor,
          targetUserId,
          purpose,
          consentRecord
        );

        const userRes = await tx.query<{
          birth_date: string | Date | null;
          whatsapp: string | null;
          company_id: string;
        }>(
          `SELECT birth_date, whatsapp, company_id
           FROM users
           WHERE id = $1`,
          [targetUserId]
        );
        const uRow = userRes.rows[0];
        if (!uRow) {
          throw new RbacPolicyError(
            404,
            'USER_NOT_FOUND',
            'Usuario no encontrado.'
          );
        }

        if (session.actor.role === 'admin' && session.actor.userId !== targetUserId) {
          await tx.query(
            `INSERT INTO hr_access_audit_logs (
               actor_user_id,
               company_id,
               action
             ) VALUES ($1, $2, 'view_personal_consent_status')`,
            [session.actor.userId, session.actor.companyId]
          );
        }

        return {
          purpose,
          consent: consentRecord ?? {
            purpose,
            status: 'not_requested',
            consentVersion: 0,
          },
          birthDate:
            purpose === 'birthday_greetings' ? (uRow.birth_date ?? null) : undefined,
          whatsapp:
            purpose === 'whatsapp_contact' ? (uRow.whatsapp ?? null) : undefined,
        };
      }, dbOverride);

      res.status(200).json({ success: true, ...personalData });
      return;
    }

    if (req.method === 'POST') {
      verifyCsrfProtection(req);

      if (scope === 'hr-grant' || scope === 'hr-revoke') {
        const mentorshipId = String(body.mentorshipId || '').trim();
        if (!mentorshipId) {
          res.status(400).json({ success: false, error: 'MENTORSHIP_ID_REQUIRED' });
          return;
        }
        const record = await withSupabaseTransaction(async (tx) => {
          const { session } = await authenticateFromRequestTx(tx, req, now);
          if (typeof body.userId === 'string' || typeof body.companyId === 'string') {
            assertConsentOwner(
              session.actor,
              String(body.userId || session.actor.userId),
              String(body.companyId || session.actor.companyId)
            );
          }
          return scope === 'hr-grant'
            ? grantHrSummaryConsentTx(tx, { actor: session.actor, mentorshipId })
            : revokeHrSummaryConsentTx(tx, { actor: session.actor, mentorshipId });
        }, dbOverride);

        res.status(200).json({ success: true, summary: record });
        return;
      }

      if (scope === 'personal-grant' || scope === 'personal-revoke') {
        const purpose = body.purpose as PersonalConsentPurpose;
        if (
          purpose !== 'whatsapp_contact' &&
          purpose !== 'birthday_greetings'
        ) {
          res.status(400).json({ success: false, error: 'INVALID_PURPOSE' });
          return;
        }
        const legalNoticeVersion = String(body.legalNoticeVersion || 'v1');
        const consent = await withSupabaseTransaction(async (tx) => {
          const { session } = await authenticateFromRequestTx(tx, req, now);
          const targetUserId = String(body.userId || session.actor.userId);
          const targetCompanyId = String(
            body.companyId || session.actor.companyId
          );
          return scope === 'personal-grant'
            ? grantPersonalConsentTx(tx, {
                actor: session.actor,
                targetUserId,
                targetCompanyId,
                purpose,
                legalNoticeVersion,
              })
            : revokePersonalConsentTx(tx, {
                actor: session.actor,
                targetUserId,
                targetCompanyId,
                purpose,
                legalNoticeVersion,
              });
        }, dbOverride);

        res.status(200).json({ success: true, consent });
        return;
      }
    }

    if (req.method === 'PUT') {
      verifyCsrfProtection(req);

      if (scope === 'hr-summary') {
        const mentorshipId = String(body.mentorshipId || '').trim();
        const clientConsentVersion = Number(body.consentVersion);
        if (!mentorshipId) {
          res.status(400).json({ success: false, error: 'MENTORSHIP_ID_REQUIRED' });
          return;
        }
        const record = await withSupabaseTransaction(async (tx) => {
          const { session } = await authenticateFromRequestTx(tx, req, now);
          if (typeof body.userId === 'string' || typeof body.companyId === 'string') {
            assertConsentOwner(
              session.actor,
              String(body.userId || session.actor.userId),
              String(body.companyId || session.actor.companyId)
            );
          }
          return syncAuthorizedHrSummaryTx(tx, {
            actor: session.actor,
            mentorshipId,
            clientConsentVersion,
            payload: body.payload,
          });
        }, dbOverride);

        res.status(200).json({ success: true, summary: record });
        return;
      }

      if (scope === 'personal-data') {
        const purpose = body.purpose as PersonalConsentPurpose;
        if (
          purpose !== 'whatsapp_contact' &&
          purpose !== 'birthday_greetings'
        ) {
          res.status(400).json({ success: false, error: 'INVALID_PURPOSE' });
          return;
        }
        const clientConsentVersion = Number(body.consentVersion);
        await withSupabaseTransaction(async (tx) => {
          const { session } = await authenticateFromRequestTx(tx, req, now);
          const targetUserId = String(body.userId || session.actor.userId);
          const targetCompanyId = String(
            body.companyId || session.actor.companyId
          );
          await syncAuthorizedPersonalDataTx(tx, {
            actor: session.actor,
            targetUserId,
            targetCompanyId,
            purpose,
            clientConsentVersion,
            payload: body.payload,
            now,
          });
        }, dbOverride);

        res.status(200).json({ success: true });
        return;
      }
    }

    res.status(405).json({ success: false, error: 'METHOD_NOT_ALLOWED' });
  } catch (error) {
    sendErrorResponse(res, error);
  }
}

export async function handleV2CronStage5Followups(
  req: HttpHandlerRequest,
  res: HttpHandlerResponse,
  dbOverride?: DbQueryExecutor,
  now: Date = new Date(),
  options?: {
    env?: NodeJS.ProcessEnv;
    resendClient?: Stage5EmailSenderClient;
  }
): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method !== 'GET') {
      res.status(405).json({
        success: false,
        error: 'METHOD_NOT_ALLOWED',
        message: 'El endpoint CRON únicamente acepta solicitudes GET.',
      });
      return;
    }

    const env = options?.env ?? process.env;
    verifyCronSecretAuthorization(req.headers, env);

    const summary = await processStage5Followups({
      dbOverride,
      resendClient: options?.resendClient,
      env,
      now,
    });

    res.status(200).json({
      success: true,
      ...summary,
    });
  } catch (error) {
    sendErrorResponse(res, error);
  }
}

export async function handleV2Stage5Followups(
  req: HttpHandlerRequest,
  res: HttpHandlerResponse,
  dbOverride?: DbQueryExecutor,
  now: Date = new Date(),
  options?: {
    env?: NodeJS.ProcessEnv;
    resendClient?: Stage5EmailSenderClient;
  }
): Promise<void> {
  applySafeCorsHeaders(req, res, 'POST,OPTIONS');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  try {
    if (req.method !== 'POST') {
      res.status(405).json({
        success: false,
        error: 'METHOD_NOT_ALLOWED',
        message: 'Método no permitido. Utiliza POST.',
      });
      return;
    }

    verifyCsrfProtection(req);
    const body = parseJsonBody(req.body);
    const action =
      (typeof body.action === 'string' && body.action.trim()) ||
      getQueryParam(req, 'action') ||
      'sync';

    const env = options?.env ?? process.env;

    if (action === 'sync') {
      const result = await withSupabaseTransaction(
        async (tx) => {
          const { session } = await authenticateFromRequestTx(tx, req, now);
          return syncStage5MentorshipTrackerTx(tx, {
            actor: session.actor,
            rawBody: body,
            env,
            now,
          });
        },
        dbOverride,
        env
      );

      res.status(200).json({
        success: true,
        ...result,
      });
      return;
    }

    if (action === 'run') {
      const actorSession = await withSupabaseTransaction(
        async (tx) => {
          const { session } = await authenticateFromRequestTx(tx, req, now);
          requireRole(session.actor, ['admin']);
          return session;
        },
        dbOverride,
        env
      );

      const summary = await processStage5Followups({
        dbOverride,
        resendClient: options?.resendClient,
        env,
        now,
      });

      res.status(200).json({
        success: true,
        triggeredBy: actorSession.actor.userId,
        ...summary,
      });
      return;
    }

    res.status(400).json({
      success: false,
      error: 'UNSUPPORTED_STAGE5_ACTION',
      message: 'Acción no válida para stage5-followups (usa "sync" o "run").',
    });
  } catch (error) {
    sendErrorResponse(res, error);
  }
}

function sendMigrateLocalErrorResponse(
  res: HttpHandlerResponse,
  error: unknown
): void {
  if (error instanceof MentorshipValidationError || error instanceof Stage5ValidationError) {
    const outcome =
      error.code === 'MIGRATION_DATA_DIVERGENCE'
        ? 'conflict_divergence'
        : 'rejected_validation';
    res.status(error.statusCode).json({
      success: false,
      outcome,
      error: error.code,
      message: error.message,
      ...(error instanceof MentorshipValidationError && error.details
        ? { details: error.details }
        : {}),
    });
    return;
  }

  if (error instanceof AuthPolicyError) {
    if (error.retryAfterSeconds) {
      res.setHeader('Retry-After', String(error.retryAfterSeconds));
    }
    res.status(error.statusCode).json({
      success: false,
      outcome: 'rejected_forbidden',
      error: error.code,
      message: error.message,
    });
    return;
  }

  if (error instanceof RbacPolicyError) {
    const outcome =
      error.statusCode === 403 ? 'rejected_forbidden' : 'rejected_validation';
    res.status(error.statusCode).json({
      success: false,
      outcome,
      error: error.code,
      message: error.message,
    });
    return;
  }

  if (error instanceof DatabaseUnavailableError) {
    res.status(error.statusCode).json({
      success: false,
      outcome: 'persistence_error',
      error: error.code,
      message: error.message,
    });
    return;
  }

  res.status(500).json({
    success: false,
    outcome: 'persistence_error',
    error: 'INTERNAL_SERVER_ERROR',
    message: 'Error de persistencia al migrar la mentoría local.',
  });
}

export async function handleV2Mentorships(
  req: HttpHandlerRequest,
  res: HttpHandlerResponse,
  dbOverride?: DbQueryExecutor,
  now: Date = new Date(),
  options?: {
    env?: NodeJS.ProcessEnv;
  }
): Promise<void> {
  applySafeCorsHeaders(req, res, 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const body = parseJsonBody(req.body);
  const action =
    getQueryParam(req, 'action')?.trim() ||
    (typeof body.action === 'string' && body.action.trim()) ||
    '';
  const env = options?.env ?? process.env;

  try {
    if (req.method === 'GET') {
      const mentorshipId =
        getQueryParam(req, 'id')?.trim() ||
        getQueryParam(req, 'mentorshipId')?.trim();
      const requestedCompanyId = getQueryParam(req, 'companyId');
      const requestedLeaderId = getQueryParam(req, 'leaderId');
      const status = getQueryParam(req, 'status');
      const includeMessagesParam = getQueryParam(req, 'includeMessages');
      const includeMessages =
        includeMessagesParam === undefined
          ? true
          : includeMessagesParam !== 'false' && includeMessagesParam !== '0';

      if (mentorshipId) {
        const mentorship = await withSupabaseTransaction(
          async (tx) => {
            const { session } = await authenticateFromRequestTx(tx, req, now);
            return getMentorshipByIdTx(tx, {
              actor: session.actor,
              mentorshipId,
              requestedCompanyId,
              includeMessages,
            });
          },
          dbOverride,
          env
        );

        res.status(200).json({ success: true, mentorship });
        return;
      }

      const mentorships = await withSupabaseTransaction(
        async (tx) => {
          const { session } = await authenticateFromRequestTx(tx, req, now);
          return listMentorshipsForActorTx(tx, {
            actor: session.actor,
            requestedCompanyId,
            requestedLeaderId,
            status,
            includeMessages,
          });
        },
        dbOverride,
        env
      );

      res.status(200).json({ success: true, mentorships });
      return;
    }

    if (req.method === 'POST') {
      verifyCsrfProtection(req, env);

      if (action === 'migrate_local') {
        const candidatePayload =
          body.mentorship &&
          typeof body.mentorship === 'object' &&
          !Array.isArray(body.mentorship)
            ? (body.mentorship as Record<string, unknown>)
            : body.session &&
                typeof body.session === 'object' &&
                !Array.isArray(body.session)
              ? (body.session as Record<string, unknown>)
              : body;

        const result = await withSupabaseTransaction(
          async (tx) => {
            const { session } = await authenticateFromRequestTx(tx, req, now);
            return migrateLocalMentorshipTx(tx, {
              actor: session.actor,
              rawMentorship: candidatePayload,
              env,
              now,
            });
          },
          dbOverride,
          env
        );

        res.status(result.outcome === 'migrated' ? 201 : 200).json({
          success: true,
          ...result,
        });
        return;
      }

      if (action === 'append_messages' || action === 'messages') {
        const mentorshipId =
          getQueryParam(req, 'id')?.trim() ||
          getQueryParam(req, 'mentorshipId')?.trim() ||
          (typeof body.mentorshipId === 'string'
            ? body.mentorshipId.trim()
            : typeof body.id === 'string'
              ? body.id.trim()
              : '');

        const result = await withSupabaseTransaction(
          async (tx) => {
            const { session } = await authenticateFromRequestTx(tx, req, now);
            return appendMentorshipMessagesTx(tx, {
              actor: session.actor,
              mentorshipId,
              messages: body.messages,
              expectedVersion: body.expectedVersion,
              lastActiveAt: body.lastActiveAt,
              now,
            });
          },
          dbOverride,
          env
        );

        res.status(200).json({ success: true, ...result });
        return;
      }

      if (action === 'transition_stage') {
        const mentorshipId =
          getQueryParam(req, 'id')?.trim() ||
          getQueryParam(req, 'mentorshipId')?.trim() ||
          (typeof body.mentorshipId === 'string'
            ? body.mentorshipId.trim()
            : typeof body.id === 'string'
              ? body.id.trim()
              : '');

        const mentorship = await withSupabaseTransaction(
          async (tx) => {
            const { session } = await authenticateFromRequestTx(tx, req, now);
            return updateMentorshipTx(tx, {
              actor: session.actor,
              mentorshipId,
              rawBody: body,
              env,
              now,
            });
          },
          dbOverride,
          env
        );

        res.status(200).json({ success: true, mentorship });
        return;
      }

      if (!action || action === 'create') {
        const mentorship = await withSupabaseTransaction(
          async (tx) => {
            const { session } = await authenticateFromRequestTx(tx, req, now);
            return createMentorshipTx(tx, {
              actor: session.actor,
              rawBody: body,
              env,
              now,
            });
          },
          dbOverride,
          env
        );

        res.status(201).json({ success: true, mentorship });
        return;
      }

      res.status(400).json({
        success: false,
        error: 'UNSUPPORTED_MENTORSHIP_ACTION',
        message: 'Acción no válida para /api/v2/mentorships.',
      });
      return;
    }

    if (req.method === 'PATCH' || req.method === 'PUT') {
      verifyCsrfProtection(req, env);

      const mentorshipId =
        getQueryParam(req, 'id')?.trim() ||
        getQueryParam(req, 'mentorshipId')?.trim() ||
        (typeof body.mentorshipId === 'string'
          ? body.mentorshipId.trim()
          : typeof body.id === 'string'
            ? body.id.trim()
            : '');

      if (action === 'append_messages' || action === 'messages') {
        const result = await withSupabaseTransaction(
          async (tx) => {
            const { session } = await authenticateFromRequestTx(tx, req, now);
            return appendMentorshipMessagesTx(tx, {
              actor: session.actor,
              mentorshipId,
              messages: body.messages,
              expectedVersion: body.expectedVersion,
              lastActiveAt: body.lastActiveAt,
              now,
            });
          },
          dbOverride,
          env
        );

        res.status(200).json({ success: true, ...result });
        return;
      }

      const mentorship = await withSupabaseTransaction(
        async (tx) => {
          const { session } = await authenticateFromRequestTx(tx, req, now);
          return updateMentorshipTx(tx, {
            actor: session.actor,
            mentorshipId,
            rawBody: body,
            env,
            now,
          });
        },
        dbOverride,
        env
      );

      res.status(200).json({ success: true, mentorship });
      return;
    }

    if (req.method === 'DELETE') {
      verifyCsrfProtection(req, env);

      const scope =
        getQueryParam(req, 'scope')?.trim() ||
        (typeof body.scope === 'string' ? body.scope.trim() : '');
      const allFlag = getQueryParam(req, 'all') ?? body.all;
      if (scope || allFlag === true || allFlag === 'true') {
        res.status(400).json({
          success: false,
          error: 'BULK_DELETE_NOT_ALLOWED',
          message:
            'Solo se permite la eliminación individual de sesiones QA mediante su identificador.',
        });
        return;
      }

      const mentorshipId =
        getQueryParam(req, 'id')?.trim() ||
        getQueryParam(req, 'mentorshipId')?.trim() ||
        (typeof body.mentorshipId === 'string'
          ? body.mentorshipId.trim()
          : typeof body.id === 'string'
            ? body.id.trim()
            : '');
      const requestedCompanyId =
        getQueryParam(req, 'companyId') ??
        (typeof body.companyId === 'string' ? body.companyId : undefined);

      const result = await withSupabaseTransaction(
        async (tx) => {
          const { session } = await authenticateFromRequestTx(tx, req, now);
          return deleteQaMentorshipTx(tx, {
            actor: session.actor,
            mentorshipId,
            requestedCompanyId,
          });
        },
        dbOverride,
        env
      );

      res.status(200).json({ success: true, ...result });
      return;
    }

    res.status(405).json({ success: false, error: 'METHOD_NOT_ALLOWED' });
  } catch (error) {
    if (req.method === 'POST' && action === 'migrate_local') {
      sendMigrateLocalErrorResponse(res, error);
      return;
    }
    sendErrorResponse(res, error);
  }
}

