import { Resend } from 'resend';
import { getHeaderValue, normalizeEmail } from './auth.js';
import { withSupabaseTransaction } from './supabaseClient.js';
import type { DbQueryExecutor, EntityStatus, UserRole } from './types.js';

export const HR_WELCOME_EVENT_TYPE = 'hr_welcome_profile_completed' as const;
export const LEADER_WELCOME_EVENT_TYPE = 'leader_welcome_profile_completed' as const;
export const ADMIN_WELCOME_EVENT_TYPE = 'admin_welcome_activated' as const;

export type WelcomeEmailEventType =
  | typeof HR_WELCOME_EVENT_TYPE
  | typeof LEADER_WELCOME_EVENT_TYPE
  | typeof ADMIN_WELCOME_EVENT_TYPE;

export const WELCOME_EVENT_TYPES_BY_ROLE: Record<UserRole, WelcomeEmailEventType> = {
  hr: HR_WELCOME_EVENT_TYPE,
  leader: LEADER_WELCOME_EVENT_TYPE,
  admin: ADMIN_WELCOME_EVENT_TYPE,
};

export const HR_WELCOME_MAX_ATTEMPTS = 5;
export const HR_WELCOME_SENDING_LEASE_MS = 5 * 60 * 1000;
export const HR_WELCOME_SENDING_IDEMPOTENCY_WINDOW_MS = 24 * 60 * 60 * 1000;

export type HrWelcomeEmailStatus = 'pending' | 'sending' | 'sent' | 'failed';

export interface HrWelcomeEmailEventRecord {
  id: string;
  userId: string;
  companyId: string;
  eventType: WelcomeEmailEventType;
  status: HrWelcomeEmailStatus;
  attempts: number;
  providerEmailId: string | null;
  sentAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

interface HrWelcomeEmailEventDbRow {
  id: string;
  user_id: string;
  company_id: string;
  event_type: WelcomeEmailEventType;
  status: HrWelcomeEmailStatus;
  attempts: number;
  provider_email_id: string | null;
  sent_at: string | Date | null;
  last_error_code: string | null;
  last_error_message: string | null;
  created_at: string | Date;
  updated_at: string | Date;
}

interface HrRecipientDbRow {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  status: EntityStatus;
  company_name: string | null;
}

export interface HrWelcomeEmailSenderClient {
  emails: {
    send: (
      payload: {
        from: string;
        to: string[];
        replyTo?: string;
        subject: string;
        html: string;
        text: string;
      },
      options?: {
        idempotencyKey?: string;
      }
    ) => Promise<{
      data?: { id?: string } | null;
      error?: { name?: string; message?: string; statusCode?: number | null } | null;
    }>;
  };
}

export interface HrWelcomeEmailDispatchResult {
  attempted: boolean;
  sent: boolean;
  requiresManualReview?: boolean;
  status?: HrWelcomeEmailStatus;
  eventId?: string;
  attempts?: number;
  providerEmailId?: string;
  errorCode?: string;
  errorMessage?: string;
}

class StagingAccessUrlError extends Error {
  public readonly code:
    | 'STAGING_PUBLIC_URL_NOT_CONFIGURED'
    | 'STAGING_PUBLIC_URL_INVALID';

  constructor(
    code: 'STAGING_PUBLIC_URL_NOT_CONFIGURED' | 'STAGING_PUBLIC_URL_INVALID',
    message: string
  ) {
    super(message);
    this.name = 'StagingAccessUrlError';
    this.code = code;
  }
}

function toIso(value: string | Date | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function mapEventRow(row: HrWelcomeEmailEventDbRow): HrWelcomeEmailEventRecord {
  return {
    id: row.id,
    userId: row.user_id,
    companyId: row.company_id,
    eventType: row.event_type,
    status: row.status,
    attempts: Number(row.attempts ?? 0),
    providerEmailId: row.provider_email_id ?? null,
    sentAt: toIso(row.sent_at),
    lastErrorCode: row.last_error_code ?? null,
    lastErrorMessage: row.last_error_message ?? null,
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
  };
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isDisallowedStudioHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === 'aistudio.google.com' ||
    lower.endsWith('.aistudio.google.com') ||
    lower.endsWith('.scf.usercontent.goog') ||
    lower.endsWith('.usercontent.goog')
  );
}

function extractValidPublicOrigin(rawUrl: string | undefined): string | undefined {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return undefined;
    }
    if (!parsed.hostname || isDisallowedStudioHost(parsed.hostname)) {
      return undefined;
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
      return undefined;
    }
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return undefined;
  }
}

/**
 * Resuelve la URL pública de acceso a Lidacta para el correo de bienvenida RH.
 * - En Vercel Preview rama `staging`, exige y usa `STAGING_PUBLIC_URL`.
 * - En otros entornos, reutiliza Origin / Host de la solicitud o APP_URL/APP_ORIGIN,
 *   rechazando dominios de Google AI Studio.
 */
export function resolveHrWelcomeAccessUrl(
  headers?: Record<string, string | string[] | undefined>,
  env: NodeJS.ProcessEnv = process.env
): string {
  const isStagingPreview =
    env.VERCEL_ENV?.trim().toLowerCase() === 'preview' &&
    env.VERCEL_GIT_COMMIT_REF?.trim() === 'staging';

  if (isStagingPreview) {
    const raw = env.STAGING_PUBLIC_URL?.trim() || '';
    if (!raw) {
      throw new StagingAccessUrlError(
        'STAGING_PUBLIC_URL_NOT_CONFIGURED',
        'STAGING_PUBLIC_URL no está configurada en Vercel Preview staging.'
      );
    }
    const validStaging = extractValidPublicOrigin(raw);
    if (!validStaging) {
      throw new StagingAccessUrlError(
        'STAGING_PUBLIC_URL_INVALID',
        'STAGING_PUBLIC_URL no es una URL pública válida.'
      );
    }
    return `${validStaging}/`;
  }

  const envStaging = extractValidPublicOrigin(env.STAGING_PUBLIC_URL);
  if (envStaging) {
    return `${envStaging}/`;
  }

  const originHeader = extractValidPublicOrigin(
    getHeaderValue(headers, 'origin')
  );
  if (originHeader) {
    return `${originHeader}/`;
  }

  const forwardedHost = getHeaderValue(headers, 'x-forwarded-host');
  const host = forwardedHost || getHeaderValue(headers, 'host');
  const protoHeader = getHeaderValue(headers, 'x-forwarded-proto');
  if (host) {
    const cleanHost = host.split(',')[0].trim();
    if (cleanHost) {
      const proto =
        protoHeader?.split(',')[0].trim() ||
        (cleanHost.startsWith('localhost') || cleanHost.startsWith('127.0.0.1')
          ? 'http'
          : 'https');
      const hostOrigin = extractValidPublicOrigin(`${proto}://${cleanHost}`);
      if (hostOrigin) {
        return `${hostOrigin}/`;
      }
    }
  }

  const envAppUrl =
    extractValidPublicOrigin(env.APP_URL) ||
    extractValidPublicOrigin(env.APP_ORIGIN?.split(',')[0]);
  if (envAppUrl) {
    return `${envAppUrl}/`;
  }

  return 'https://app.lidacta.com/';
}

interface RoleWelcomeCopy {
  roleLabel: string;
  subjectSuffix: string;
  introActionText: string;
  bodyParagraph: string;
  highlightTitle: string;
  highlightBody: string;
}

function getRoleWelcomeCopy(role: UserRole): RoleWelcomeCopy {
  if (role === 'leader') {
    return {
      roleLabel: 'Líder de Equipo',
      subjectSuffix: '',
      introActionText: 'completado con éxito',
      bodyParagraph:
        'Lidacta es tu espacio seguro, confidencial y práctico en el que tendrás un mentor para acompañarte y ayudarte a resolver los retos cotidianos relacionados con el manejo de personas. Podrás analizar situaciones reales de tu equipo, practicar antes de actuar y establecer acciones concretas que fortalezcan tu autonomía como líder.',
      highlightTitle: '🔒 Confidencialidad Absoluta Garantizada',
      highlightBody:
        'El contenido de tus conversaciones, simulaciones y casos es estrictamente privado. Recursos Humanos únicamente recibe métricas agregadas de participación y resúmenes ejecutivos generales solo si tú decides autorizarlo.',
    };
  }

  if (role === 'hr') {
    return {
      roleLabel: 'Gestión de Talento Humano (RH)',
      subjectSuffix: ' — Espacio de Gestión de Talento',
      introActionText: 'completado con éxito',
      bodyParagraph:
        'Lidacta es tu espacio de Gestión de Talento para impulsar el desarrollo de tus líderes, invitar y administrar integrantes de tu organización conforme a los cupos asignados, y dar seguimiento a su participación y progreso mediante indicadores agregados.',
      highlightTitle: '🔒 Privacidad y Resguardo de Conversaciones',
      highlightBody:
        'En todo momento, el contenido individual de las conversaciones y diagnósticos de cada líder se mantiene privado. Desde tu panel podrás consultar métricas agregadas y resúmenes ejecutivos autorizados dentro de tu empresa, sin exponer sesiones privadas.',
    };
  }

  return {
    roleLabel: 'Administrador',
    subjectSuffix: ' — Panel de Administración',
    introActionText: 'activada con éxito',
    bodyParagraph:
      'Desde el panel de administración podrás configurar el contexto organizacional de cada empresa, gestionar compañías, usuarios, cupos e invitaciones, y dar seguimiento general al acompañamiento y alertas operativas de la plataforma.',
    highlightTitle: '⚙️ Control Organizacional y Gobernanza',
    highlightBody:
      'Cuentas con herramientas para administrar empresas, accesos y cupos en Lidacta, manteniendo la trazabilidad administrativa y el respeto a los consentimientos y resguardos de privacidad de los participantes.',
  };
}

export function buildWelcomeEmailContent(params: {
  role: UserRole;
  recipientName: string;
  companyName?: string | null;
  appAccessUrl: string;
  replyToEmail: string;
  now?: Date;
}): {
  subject: string;
  html: string;
  text: string;
} {
  const cleanName = params.recipientName.trim();
  const displayGreetingName = cleanName || 'Usuario';
  const subjectNamePart = cleanName ? `, ${cleanName}` : '';
  const companyLabel = params.companyName?.trim() || 'tu organización';
  const copy = getRoleWelcomeCopy(params.role);
  const year = (params.now ?? new Date()).getFullYear();

  const subject = `¡Te damos la bienvenida a Lidacta${subjectNamePart}!${copy.subjectSuffix}`;

  const text = [
    `¡Hola ${displayGreetingName}!`,
    ``,
    `Te damos una cálida bienvenida a Lidacta: Desarrollo de Liderazgo en Acción.`,
    ``,
    `Tu cuenta asociada a ${companyLabel} con el rol de ${copy.roleLabel} ha sido ${copy.introActionText}.`,
    ``,
    `${copy.bodyParagraph}`,
    ``,
    `${copy.highlightTitle}`,
    `${copy.highlightBody}`,
    ``,
    `Acceder a Lidacta:`,
    `${params.appAccessUrl}`,
    ``,
    `Si tienes alguna pregunta, puedes responder directamente a este correo o escribir a ${params.replyToEmail}.`,
    ``,
    `Atentamente,`,
    `El Equipo de Lidacta`,
    ``,
    `Lidacta © ${year} · Desarrollo de Liderazgo Operativo`,
  ].join('\n');

  const safeGreetingName = escapeHtml(displayGreetingName);
  const safeCompany = escapeHtml(companyLabel);
  const safeRoleLabel = escapeHtml(copy.roleLabel);
  const safeIntroAction = escapeHtml(copy.introActionText);
  const safeBodyParagraph = escapeHtml(copy.bodyParagraph);
  const safeHighlightTitle = escapeHtml(copy.highlightTitle);
  const safeHighlightBody = escapeHtml(copy.highlightBody);
  const safeUrl = escapeHtml(params.appAccessUrl);
  const safeReplyTo = escapeHtml(params.replyToEmail);
  const safeSubject = escapeHtml(subject);

  const html = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <title>${safeSubject}</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #F8F6F4; margin: 0; padding: 24px; color: #2D1B4E;">
  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(45, 27, 78, 0.08); border: 1px solid #EADBCE;">
    <tr>
      <td style="background-color: #2D1B4E; padding: 32px 24px; text-align: center;">
        <h1 style="color: #FFF7EF; font-size: 24px; margin: 0 0 8px 0; font-weight: 800; letter-spacing: -0.5px;">LIDACTA</h1>
        <p style="color: #F7B538; font-size: 13px; margin: 0; font-weight: 600; text-transform: uppercase; letter-spacing: 1px;">Desarrollo de Liderazgo en Acción</p>
      </td>
    </tr>
    <tr>
      <td style="padding: 32px 28px;">
        <h2 style="font-size: 20px; color: #2D1B4E; margin: 0 0 16px 0; font-weight: 700;">¡Hola ${safeGreetingName}!</h2>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 16px 0;">
          Te damos una cálida bienvenida a <strong>Lidacta</strong>. Tu cuenta asociada a <strong>${safeCompany}</strong> con el rol de <strong>${safeRoleLabel}</strong> ha sido ${safeIntroAction}.
        </p>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 20px 0;">
          ${safeBodyParagraph}
        </p>
        <div style="background-color: #FFF7EF; border-left: 4px solid #F7B538; padding: 16px; border-radius: 8px; margin: 0 0 24px 0;">
          <p style="font-size: 13px; font-weight: 700; color: #2D1B4E; margin: 0 0 6px 0;">${safeHighlightTitle}</p>
          <p style="font-size: 12px; line-height: 1.5; color: #4A3F55; margin: 0;">
            ${safeHighlightBody}
          </p>
        </div>
        <div style="text-align: center; margin: 30px 0 20px 0;">
          <a href="${safeUrl}" style="background-color: #BF3A1B; color: #ffffff; padding: 14px 28px; font-size: 14px; font-weight: 700; text-decoration: none; border-radius: 12px; display: inline-block; box-shadow: 0 4px 12px rgba(191, 58, 27, 0.3);">
            Acceder a Lidacta →
          </a>
        </div>
        <p style="font-size: 12px; line-height: 1.5; color: #4A3F55; text-align: center; margin: 0 0 8px 0; word-break: break-all;">
          Si el botón no funciona, copia y pega este enlace en tu navegador:<br />
          <a href="${safeUrl}" style="color: #BF3A1B; text-decoration: underline;">${safeUrl}</a>
        </p>
        <p style="font-size: 12px; line-height: 1.5; color: #4A3F55; text-align: center; margin: 0;">
          ¿Tienes alguna pregunta? Responde a este correo o escribe a <a href="mailto:${safeReplyTo}" style="color: #BF3A1B; text-decoration: none;">${safeReplyTo}</a>.
        </p>
      </td>
    </tr>
    <tr>
      <td style="background-color: #FFF7EF; padding: 20px 24px; text-align: center; border-top: 1px solid #EADBCE;">
        <p style="font-size: 11px; color: #4A3F55; margin: 0;">Lidacta © ${year} · Desarrollo de Liderazgo Operativo</p>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, html, text };
}

export function buildHrWelcomeEmailContent(params: {
  recipientName: string;
  companyName?: string | null;
  appAccessUrl: string;
  replyToEmail: string;
  now?: Date;
}): {
  subject: string;
  html: string;
  text: string;
} {
  return buildWelcomeEmailContent({
    role: 'hr',
    ...params,
  });
}

function sanitizeErrorCode(rawCode: unknown, fallback = 'RESEND_SEND_FAILED'): string {
  if (typeof rawCode !== 'string') return fallback;
  const cleaned = rawCode
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

function sanitizeErrorMessage(rawMessage: unknown, fallback: string): string {
  if (typeof rawMessage !== 'string') return fallback;
  const stripped = rawMessage
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]')
    .replace(/re_[A-Za-z0-9_]{8,}/g, '[redacted-key]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
  return stripped || fallback;
}

/**
 * Inserta de forma idempotente un evento `pending` en la outbox dentro de la
 * misma transacción del disparador correspondiente al rol (`hr`, `leader`, `admin`).
 */
export async function enqueueWelcomeEmailTx(
  executor: DbQueryExecutor,
  params: {
    userId: string;
    companyId: string;
    eventType: WelcomeEmailEventType;
    now?: Date;
  }
): Promise<HrWelcomeEmailEventRecord | null> {
  const nowIso = (params.now ?? new Date()).toISOString();
  const res = await executor.query<HrWelcomeEmailEventDbRow>(
    `INSERT INTO hr_welcome_email_events (
       user_id,
       company_id,
       event_type,
       status,
       attempts,
       created_at,
       updated_at
     )
     VALUES ($1, $2, $3, 'pending', 0, $4, $4)
     ON CONFLICT (user_id, event_type) DO NOTHING
     RETURNING id, user_id, company_id, event_type, status, attempts,
               provider_email_id, sent_at, last_error_code, last_error_message,
               created_at, updated_at`,
    [params.userId, params.companyId, params.eventType, nowIso]
  );

  const row = res.rows[0];
  return row ? mapEventRow(row) : null;
}

export async function enqueueHrWelcomeEmailTx(
  executor: DbQueryExecutor,
  params: {
    userId: string;
    companyId: string;
    now?: Date;
  }
): Promise<HrWelcomeEmailEventRecord | null> {
  return enqueueWelcomeEmailTx(executor, {
    ...params,
    eventType: HR_WELCOME_EVENT_TYPE,
  });
}

function isSendingOlderThanIdempotencyWindow(
  event: HrWelcomeEmailEventRecord,
  nowDate: Date,
  sendingMaxRecoveryAgeMs: number
): boolean {
  if (event.status !== 'sending') return false;
  const updatedMs = Date.parse(event.updatedAt);
  if (!Number.isFinite(updatedMs)) return true;
  return updatedMs < nowDate.getTime() - sendingMaxRecoveryAgeMs;
}

export async function claimHrWelcomeEmailEventTx(
  executor: DbQueryExecutor,
  params: {
    eventId: string;
    now?: Date;
    maxAttempts?: number;
    sendingLeaseMs?: number;
    sendingMaxRecoveryAgeMs?: number;
  }
): Promise<{
  event: HrWelcomeEmailEventRecord;
  recipient: HrRecipientDbRow | null;
} | null> {
  const nowDate = params.now ?? new Date();
  const nowIso = nowDate.toISOString();
  const maxAttempts = params.maxAttempts ?? HR_WELCOME_MAX_ATTEMPTS;
  const sendingLeaseMs = params.sendingLeaseMs ?? HR_WELCOME_SENDING_LEASE_MS;
  const sendingMaxRecoveryAgeMs =
    params.sendingMaxRecoveryAgeMs ?? HR_WELCOME_SENDING_IDEMPOTENCY_WINDOW_MS;
  const staleSendingCutoffIso = new Date(
    nowDate.getTime() - sendingLeaseMs
  ).toISOString();
  const sendingRecoveryFloorIso = new Date(
    nowDate.getTime() - sendingMaxRecoveryAgeMs
  ).toISOString();

  const claimRes = await executor.query<HrWelcomeEmailEventDbRow>(
    `UPDATE hr_welcome_email_events
     SET status = 'sending',
         attempts = attempts + 1,
         updated_at = $2
     WHERE id = $1
       AND attempts < $3
       AND (
         status IN ('pending', 'failed')
         OR (
           status = 'sending'
           AND updated_at <= $4
           AND updated_at >= $5
         )
       )
     RETURNING id, user_id, company_id, event_type, status, attempts,
               provider_email_id, sent_at, last_error_code, last_error_message,
               created_at, updated_at`,
    [
      params.eventId,
      nowIso,
      maxAttempts,
      staleSendingCutoffIso,
      sendingRecoveryFloorIso,
    ]
  );

  const claimedRow = claimRes.rows[0];
  if (!claimedRow) {
    return null;
  }

  const recipientRes = await executor.query<HrRecipientDbRow>(
    `SELECT u.id, u.email, u.name, u.role, u.status, c.name AS company_name
     FROM users u
     JOIN companies c ON c.id = u.company_id
     WHERE u.id = $1`,
    [claimedRow.user_id]
  );

  return {
    event: mapEventRow(claimedRow),
    recipient: recipientRes.rows[0] ?? null,
  };
}

export async function markHrWelcomeEmailSentTx(
  executor: DbQueryExecutor,
  params: {
    eventId: string;
    providerEmailId: string;
    expectedAttempts: number;
    now?: Date;
  }
): Promise<HrWelcomeEmailEventRecord | null> {
  const nowIso = (params.now ?? new Date()).toISOString();
  const res = await executor.query<HrWelcomeEmailEventDbRow>(
    `UPDATE hr_welcome_email_events
     SET status = 'sent',
         provider_email_id = $2,
         sent_at = $3,
         last_error_code = NULL,
         last_error_message = NULL,
         updated_at = $3
     WHERE id = $1
       AND status = 'sending'
       AND attempts = $4
     RETURNING id, user_id, company_id, event_type, status, attempts,
               provider_email_id, sent_at, last_error_code, last_error_message,
               created_at, updated_at`,
    [params.eventId, params.providerEmailId, nowIso, params.expectedAttempts]
  );

  return res.rows[0] ? mapEventRow(res.rows[0]) : null;
}

export async function markHrWelcomeEmailFailedTx(
  executor: DbQueryExecutor,
  params: {
    eventId: string;
    errorCode: string;
    errorMessage: string;
    expectedAttempts: number;
    now?: Date;
  }
): Promise<HrWelcomeEmailEventRecord | null> {
  const nowIso = (params.now ?? new Date()).toISOString();
  const safeCode = sanitizeErrorCode(params.errorCode);
  const safeMsg = sanitizeErrorMessage(
    params.errorMessage,
    'No fue posible completar el envío del correo de bienvenida.'
  );
  const res = await executor.query<HrWelcomeEmailEventDbRow>(
    `UPDATE hr_welcome_email_events
     SET status = 'failed',
         last_error_code = $2,
         last_error_message = $3,
         updated_at = $4
     WHERE id = $1
       AND status = 'sending'
       AND attempts = $5
     RETURNING id, user_id, company_id, event_type, status, attempts,
               provider_email_id, sent_at, last_error_code, last_error_message,
               created_at, updated_at`,
    [params.eventId, safeCode, safeMsg, nowIso, params.expectedAttempts]
  );

  return res.rows[0] ? mapEventRow(res.rows[0]) : null;
}

/**
 * Ejecuta el despacho fuera de la transacción de actualización de perfil:
 * 1) Reclama atómicamente el evento (`pending`/`failed` -> `sending`).
 * 2) Envía vía Resend con `idempotencyKey` estable por evento.
 * 3) Persiste el resultado (`sent` o `failed`) sin lanzar excepciones hacia el flujo HTTP.
 */
export async function dispatchHrWelcomeEmail(params: {
  eventId: string;
  requestHeaders?: Record<string, string | string[] | undefined>;
  dbOverride?: DbQueryExecutor;
  env?: NodeJS.ProcessEnv;
  resendClient?: HrWelcomeEmailSenderClient;
  now?: Date;
  maxAttempts?: number;
  sendingLeaseMs?: number;
  sendingMaxRecoveryAgeMs?: number;
}): Promise<HrWelcomeEmailDispatchResult> {
  const env = params.env ?? process.env;
  const now = params.now ?? new Date();
  const maxAttempts = params.maxAttempts ?? HR_WELCOME_MAX_ATTEMPTS;
  const sendingLeaseMs = params.sendingLeaseMs ?? HR_WELCOME_SENDING_LEASE_MS;
  const sendingMaxRecoveryAgeMs =
    params.sendingMaxRecoveryAgeMs ?? HR_WELCOME_SENDING_IDEMPOTENCY_WINDOW_MS;

  const claimOutcome = await withSupabaseTransaction(async (tx) => {
    const claimed = await claimHrWelcomeEmailEventTx(tx, {
      eventId: params.eventId,
      now,
      maxAttempts,
      sendingLeaseMs,
      sendingMaxRecoveryAgeMs,
    });
    if (claimed) {
      return { claimed, existing: null as HrWelcomeEmailEventRecord | null };
    }

    const existingRes = await tx.query<HrWelcomeEmailEventDbRow>(
      `SELECT id, user_id, company_id, event_type, status, attempts,
              provider_email_id, sent_at, last_error_code, last_error_message,
              created_at, updated_at
       FROM hr_welcome_email_events
       WHERE id = $1`,
      [params.eventId]
    );
    return {
      claimed: null,
      existing: existingRes.rows[0] ? mapEventRow(existingRes.rows[0]) : null,
    };
  }, params.dbOverride, env);

  if (!claimOutcome.claimed) {
    const existing = claimOutcome.existing;
    if (!existing) {
      return {
        attempted: false,
        sent: false,
        eventId: params.eventId,
        errorCode: 'HR_WELCOME_EVENT_NOT_FOUND',
        errorMessage: 'No existe un evento de bienvenida RH con el identificador especificado.',
      };
    }
    if (existing.status === 'sent') {
      return {
        attempted: false,
        sent: true,
        status: 'sent',
        eventId: params.eventId,
        attempts: existing.attempts,
        providerEmailId: existing.providerEmailId ?? undefined,
      };
    }
    if (existing.attempts >= maxAttempts) {
      return {
        attempted: false,
        sent: false,
        status: existing.status,
        eventId: params.eventId,
        attempts: existing.attempts,
        errorCode: 'HR_WELCOME_MAX_ATTEMPTS_EXCEEDED',
        errorMessage:
          'Se alcanzó el límite máximo de intentos de envío para este correo de bienvenida RH.',
      };
    }
    if (existing.status === 'sending') {
      if (
        isSendingOlderThanIdempotencyWindow(
          existing,
          now,
          sendingMaxRecoveryAgeMs
        )
      ) {
        return {
          attempted: false,
          sent: false,
          requiresManualReview: true,
          status: 'sending',
          eventId: params.eventId,
          attempts: existing.attempts,
          errorCode: 'HR_WELCOME_MANUAL_REVIEW_REQUIRED',
          errorMessage:
            'El evento lleva más de 24 horas en estado sending y requiere revisión administrativa antes de reintentar para evitar envíos duplicados.',
        };
      }
      return {
        attempted: false,
        sent: false,
        status: 'sending',
        eventId: params.eventId,
        attempts: existing.attempts,
        errorCode: 'HR_WELCOME_DISPATCH_IN_PROGRESS',
        errorMessage:
          'El correo de bienvenida RH tiene un envío en curso cuyo lease aún no ha expirado.',
      };
    }
    return {
      attempted: false,
      sent: false,
      status: existing.status,
      eventId: params.eventId,
      attempts: existing.attempts,
    };
  }

  const { event, recipient } = claimOutcome.claimed;
  const finalizeNow = () => (params.now ? now : new Date());

  const failEvent = async (
    errorCode: string,
    errorMessage: string
  ): Promise<HrWelcomeEmailDispatchResult> => {
    const safeCode = sanitizeErrorCode(errorCode);
    const safeMessage = sanitizeErrorMessage(
      errorMessage,
      'No fue posible enviar el correo de bienvenida RH.'
    );
    const updated = await withSupabaseTransaction(
      (tx) =>
        markHrWelcomeEmailFailedTx(tx, {
          eventId: event.id,
          errorCode: safeCode,
          errorMessage: safeMessage,
          expectedAttempts: event.attempts,
          now: finalizeNow(),
        }),
      params.dbOverride,
      env
    );
    return {
      attempted: true,
      sent: false,
      status: updated?.status ?? 'failed',
      eventId: event.id,
      attempts: updated?.attempts ?? event.attempts,
      errorCode: safeCode,
      errorMessage: safeMessage,
    };
  };

  const isSupportedRole =
    recipient !== null &&
    (recipient.role === 'hr' ||
      recipient.role === 'leader' ||
      recipient.role === 'admin');

  if (
    !recipient ||
    !isSupportedRole ||
    recipient.status !== 'active' ||
    !recipient.email?.trim()
  ) {
    console.warn(
      `[Welcome Email] Evento ${event.id} omitido: destinatario no elegible o inactivo.`
    );
    return failEvent(
      'RECIPIENT_NOT_ELIGIBLE',
      'El usuario destinatario no es una cuenta activa elegible para correo de bienvenida.'
    );
  }

  if (WELCOME_EVENT_TYPES_BY_ROLE[recipient.role] !== event.eventType) {
    console.warn(
      `[Welcome Email] Evento ${event.id} omitido: event_type (${event.eventType}) no coincide con el rol (${recipient.role}).`
    );
    return failEvent(
      'RECIPIENT_NOT_ELIGIBLE',
      'El tipo de evento de bienvenida no corresponde al rol actual del usuario.'
    );
  }

  const toEmail = normalizeEmail(recipient.email);
  if (!toEmail || !toEmail.includes('@')) {
    return failEvent(
      'RECIPIENT_EMAIL_INVALID',
      'El correo del usuario autenticado no es válido.'
    );
  }

  let appAccessUrl: string;
  try {
    appAccessUrl = resolveHrWelcomeAccessUrl(params.requestHeaders, env);
  } catch (err) {
    const urlErrCode =
      err instanceof StagingAccessUrlError
        ? err.code
        : 'ACCESS_URL_RESOLUTION_FAILED';
    const urlErrMessage =
      err instanceof Error
        ? err.message
        : 'No fue posible resolver la URL pública de acceso.';
    console.warn(
      `[Welcome Email] Evento ${event.id} falló al resolver URL pública (${urlErrCode}).`
    );
    return failEvent(urlErrCode, urlErrMessage);
  }

  const resendApiKey = env.RESEND_API_KEY?.trim();
  if (!resendApiKey && !params.resendClient) {
    console.warn(
      `[Welcome Email] RESEND_API_KEY no configurada; evento ${event.id} registrado como failed para reintento.`
    );
    return failEvent(
      'RESEND_API_KEY_NOT_CONFIGURED',
      'RESEND_API_KEY no está configurada en este entorno.'
    );
  }

  const fromEmail =
    env.RESEND_FROM_EMAIL?.trim() || 'Lidacta <notificaciones@taniapadierna.com>';
  const replyToEmail = env.RESEND_REPLY_TO?.trim() || 'hola@lidacta.com';
  const content = buildWelcomeEmailContent({
    role: recipient.role,
    recipientName: recipient.name,
    companyName: recipient.company_name,
    appAccessUrl,
    replyToEmail,
    now,
  });

  try {
    const client =
      params.resendClient ??
      (new Resend(resendApiKey!) as unknown as HrWelcomeEmailSenderClient);

    const resendRes = await client.emails.send(
      {
        from: fromEmail,
        to: [toEmail],
        replyTo: replyToEmail,
        subject: content.subject,
        html: content.html,
        text: content.text,
      },
      {
        idempotencyKey: `hr-welcome:${event.id}`,
      }
    );

    const emailId =
      typeof resendRes?.data?.id === 'string' && resendRes.data.id.trim()
        ? resendRes.data.id.trim()
        : undefined;

    if (emailId && !resendRes?.error) {
      const sentRecord = await withSupabaseTransaction(
        (tx) =>
          markHrWelcomeEmailSentTx(tx, {
            eventId: event.id,
            providerEmailId: emailId,
            expectedAttempts: event.attempts,
            now: finalizeNow(),
          }),
        params.dbOverride,
        env
      );

      return {
        attempted: true,
        sent: true,
        status: sentRecord?.status ?? 'sent',
        eventId: event.id,
        attempts: sentRecord?.attempts ?? event.attempts,
        providerEmailId: emailId,
      };
    }

    const providerCode = sanitizeErrorCode(
      resendRes?.error?.name ??
        (resendRes?.error?.statusCode
          ? `RESEND_HTTP_${resendRes.error.statusCode}`
          : undefined),
      'RESEND_SEND_FAILED'
    );
    const providerMessage = sanitizeErrorMessage(
      resendRes?.error?.message,
      'El proveedor de correo no confirmó el envío.'
    );
    console.error(
      `[HR Welcome Email] Resend rechazó el envío del evento ${event.id} (${providerCode}).`
    );
    return failEvent(providerCode, providerMessage);
  } catch (err) {
    const thrownCode = sanitizeErrorCode(
      err && typeof err === 'object' && 'code' in err
        ? (err as { code?: unknown }).code
        : err && typeof err === 'object' && 'name' in err
          ? (err as { name?: unknown }).name
          : undefined,
      'RESEND_SEND_FAILED'
    );
    const thrownMessage = sanitizeErrorMessage(
      err instanceof Error ? err.message : undefined,
      'Error inesperado al invocar el proveedor de correo.'
    );
    console.error(
      `[HR Welcome Email] Error inesperado enviando evento ${event.id} (${thrownCode}).`
    );
    return failEvent(thrownCode, thrownMessage);
  }
}

/**
 * Reintenta un evento existente de bienvenida RH para un usuario dado.
 * - Si ya está `sent`, no vuelve a enviarlo.
 * - Si alcanzó el máximo de intentos, bloquea el reenvío.
 * - Si está `pending`, `failed` o `sending` con lease vencido, reutiliza la
 *   misma fila de outbox incrementando `attempts` y conservando `idempotencyKey`.
 */
export async function retryHrWelcomeEmailForUser(params: {
  userId: string;
  requestHeaders?: Record<string, string | string[] | undefined>;
  dbOverride?: DbQueryExecutor;
  env?: NodeJS.ProcessEnv;
  resendClient?: HrWelcomeEmailSenderClient;
  now?: Date;
  maxAttempts?: number;
  sendingLeaseMs?: number;
  sendingMaxRecoveryAgeMs?: number;
}): Promise<HrWelcomeEmailDispatchResult> {
  const env = params.env ?? process.env;
  const now = params.now ?? new Date();
  const maxAttempts = params.maxAttempts ?? HR_WELCOME_MAX_ATTEMPTS;
  const sendingMaxRecoveryAgeMs =
    params.sendingMaxRecoveryAgeMs ?? HR_WELCOME_SENDING_IDEMPOTENCY_WINDOW_MS;
  const existing = await withSupabaseTransaction(async (tx) => {
    const res = await tx.query<HrWelcomeEmailEventDbRow>(
      `SELECT id, user_id, company_id, event_type, status, attempts,
              provider_email_id, sent_at, last_error_code, last_error_message,
              created_at, updated_at
       FROM hr_welcome_email_events
       WHERE user_id = $1
         AND event_type IN ($2, $3, $4)
       ORDER BY updated_at DESC
       LIMIT 1`,
      [
        params.userId,
        HR_WELCOME_EVENT_TYPE,
        LEADER_WELCOME_EVENT_TYPE,
        ADMIN_WELCOME_EVENT_TYPE,
      ]
    );
    return res.rows[0] ? mapEventRow(res.rows[0]) : null;
  }, params.dbOverride, env);

  if (!existing) {
    return {
      attempted: false,
      sent: false,
      errorCode: 'HR_WELCOME_EVENT_NOT_FOUND',
      errorMessage: 'No existe un evento de bienvenida elegible para este usuario.',
    };
  }

  if (existing.status === 'sent') {
    return {
      attempted: false,
      sent: true,
      status: 'sent',
      eventId: existing.id,
      attempts: existing.attempts,
      providerEmailId: existing.providerEmailId ?? undefined,
    };
  }

  if (
    isSendingOlderThanIdempotencyWindow(existing, now, sendingMaxRecoveryAgeMs)
  ) {
    return {
      attempted: false,
      sent: false,
      requiresManualReview: true,
      status: 'sending',
      eventId: existing.id,
      attempts: existing.attempts,
      errorCode: 'HR_WELCOME_MANUAL_REVIEW_REQUIRED',
      errorMessage:
        'El evento lleva más de 24 horas en estado sending y requiere revisión administrativa antes de reintentar para evitar envíos duplicados.',
    };
  }

  if (existing.attempts >= maxAttempts) {
    return {
      attempted: false,
      sent: false,
      status: existing.status,
      eventId: existing.id,
      attempts: existing.attempts,
      errorCode: 'HR_WELCOME_MAX_ATTEMPTS_EXCEEDED',
      errorMessage:
        'Se alcanzó el límite máximo de intentos de envío para este correo de bienvenida RH.',
    };
  }

  return dispatchHrWelcomeEmail({
    eventId: existing.id,
    requestHeaders: params.requestHeaders,
    dbOverride: params.dbOverride,
    env,
    resendClient: params.resendClient,
    now,
    maxAttempts,
    sendingLeaseMs: params.sendingLeaseMs,
    sendingMaxRecoveryAgeMs,
  });
}
