import { Resend } from 'resend';
import { normalizeEmail, type AuthenticatedSession } from './auth.js';
import {
  applyLegacySafeCorsHeaders,
  parseLegacyJsonBody,
  requireLegacyAuthenticatedActor,
  sendLegacySecurityError,
  type LegacyHttpRequest,
  type LegacyHttpResponse,
} from './legacyUserSecurity.js';
import { RbacPolicyError } from './rbac.js';
import { escapeHtml } from './stage5EmailTemplates.js';
import { withSupabaseTransaction } from './supabaseClient.js';
import type { DbActorContext, DbQueryExecutor, UserRole } from './types.js';

export const MENTOR_REQUEST_ADMIN_EMAILS = [
  'hola@lidacta.com',
  'hola@taniapadierna.com',
] as const;

export interface ResolvedOperationalAdmin {
  id: string;
  name: string;
  email: string;
  whatsapp: string | null;
  companyId: string;
  accountClassification: string;
  isTestCompany: boolean;
}

interface OperationalAdminDbRow extends Record<string, unknown> {
  id: string;
  name: string;
  email: string;
  whatsapp: string | null;
  company_id: string;
  account_classification: string;
  is_test_company: boolean | null;
}

function isProductionRuntime(env: NodeJS.ProcessEnv): boolean {
  const vercelEnv = (env.VERCEL_ENV || '').trim().toLowerCase();
  if (vercelEnv) {
    return vercelEnv === 'production';
  }
  return false;
}

/**
 * Resuelve de forma inequívoca la cuenta administrativa operativa activa desde PostgreSQL
 * considerando entorno, empresa activa (is_test_company) y account_classification.
 * Nunca utiliza IDs fijos ni selecciona arbitrariamente al primer resultado.
 */
export class AdminRecipientResolutionError extends Error {
  public readonly statusCode = 500;
  public readonly code:
    | 'ADMIN_RECIPIENT_NOT_FOUND'
    | 'ADMIN_RECIPIENT_AMBIGUOUS';

  constructor(
    code: 'ADMIN_RECIPIENT_NOT_FOUND' | 'ADMIN_RECIPIENT_AMBIGUOUS',
    message: string
  ) {
    super(message);
    this.name = 'AdminRecipientResolutionError';
    this.code = code;
  }
}

export async function resolveOperationalAdminTx(
  executor: DbQueryExecutor,
  env: NodeJS.ProcessEnv = process.env
): Promise<ResolvedOperationalAdmin> {
  const res = await executor.query<OperationalAdminDbRow>(
    `SELECT u.id, u.name, u.email, u.whatsapp, u.company_id, u.account_classification, c.is_test_company
     FROM users u
     INNER JOIN companies c ON c.id = u.company_id
     WHERE u.role = 'admin'
       AND u.status = 'active'
       AND c.status = 'active'
       AND u.account_classification = 'admin_operational'
     ORDER BY u.id ASC`
  );

  let candidates: ResolvedOperationalAdmin[] = res.rows
    .map((row) => ({
      id: String(row.id || '').trim(),
      name: String(row.name || '').trim(),
      email: normalizeEmail(String(row.email || '')),
      whatsapp:
        typeof row.whatsapp === 'string' && row.whatsapp.trim()
          ? row.whatsapp.trim()
          : null,
      companyId: String(row.company_id || '').trim(),
      accountClassification: String(row.account_classification || '').trim(),
      isTestCompany: Boolean(row.is_test_company),
    }))
    .filter((c) => c.id.length > 0);

  if (candidates.length === 0) {
    throw new AdminRecipientResolutionError(
      'ADMIN_RECIPIENT_NOT_FOUND',
      'No se encontró una cuenta administrativa operativa activa para asignar la solicitud de mentoría.'
    );
  }

  if (candidates.length > 1) {
    const prod = isProductionRuntime(env);
    if (prod) {
      const nonTestCandidates = candidates.filter((c) => !c.isTestCompany);
      if (nonTestCandidates.length > 0) {
        candidates = nonTestCandidates;
      }
    } else {
      const testCandidates = candidates.filter((c) => c.isTestCompany);
      if (testCandidates.length > 0) {
        candidates = testCandidates;
      }
    }
  }

  if (candidates.length > 1) {
    const officialEmailSet = new Set<string>(MENTOR_REQUEST_ADMIN_EMAILS);
    const officialMatches = candidates.filter((c) =>
      officialEmailSet.has(c.email)
    );
    if (officialMatches.length > 0) {
      candidates = officialMatches;
    }
  }

  if (candidates.length !== 1) {
    throw new AdminRecipientResolutionError(
      'ADMIN_RECIPIENT_AMBIGUOUS',
      `No fue posible determinar de forma inequívoca la cuenta administrativa operativa activa (candidatos: ${candidates.length}).`
    );
  }

  return candidates[0];
}

export const QA_LEADER_ID = 'user_qa_leader';
export const QA_LEADER_EMAIL = 'laura.qa@prueba-lidacta.local';
export const QA_EMAIL_DOMAIN = '@prueba-lidacta.local';
export const QA_SESSION_ID_PREFIX = 'ment_qa_';
export const QA_LEADER_NAME = 'Laura Méndez (Líder QA)';
export const QA_MENTOR_REQUEST_BLOCKED_MESSAGE =
  'La solicitud de Asesoría 1:1 no está disponible en sesiones de prueba.';

export type MentorRequestStatus = 'pendiente' | 'contactado' | 'atendido';

export interface StoredNotificationEmailSimulated {
  from?: string;
  to: string;
  replyTo?: string;
  subject: string;
  bodyText: string;
  realEmailSent?: boolean;
  realEmailId?: string;
}

export interface StoredMentorRequestDetails {
  leaderId?: string;
  leaderName?: string;
  leaderEmail?: string;
  leaderWhatsapp?: string;
  leaderPosition?: string;
  companyName?: string;
  currentStage?: number;
  stage?: number;
  stageName?: string;
  caseTitle?: string;
  reasonText?: string;
  isVoiceAudio?: boolean;
  status: MentorRequestStatus | string;
  whatsappSent?: boolean;
  emailSent?: boolean;
  adminNotes?: string;
}

export interface StoredNotificationRecord {
  id: string;
  recipientRole: UserRole | string;
  recipientUserId?: string;
  companyId?: string;
  title: string;
  message: string;
  type: string;
  timestamp?: string;
  createdAt?: string;
  read: boolean;
  emailSimulated?: StoredNotificationEmailSimulated;
  mentorRequestDetails?: StoredMentorRequestDetails;
}

export interface SafeNotificationDto {
  id: string;
  recipientRole: UserRole | string;
  recipientUserId?: string;
  companyId?: string;
  title: string;
  message: string;
  type: string;
  timestamp: string;
  read: boolean;
  emailSimulated?: StoredNotificationEmailSimulated;
  mentorRequestDetails?: StoredMentorRequestDetails;
}

export const NOTIFICATION_POLICY_RESPONSES = {
  NOTIFICATION_CREATION_DISABLED: {
    statusCode: 403 as const,
    error: 'NOTIFICATION_CREATION_DISABLED',
    message:
      'La creación directa de notificaciones está deshabilitada. Utiliza el flujo autorizado correspondiente.',
  },
  METHOD_NOT_ALLOWED: {
    statusCode: 405 as const,
    error: 'METHOD_NOT_ALLOWED',
    message: 'Método HTTP no permitido para este recurso de notificaciones.',
  },
} as const;

export function isQaNotificationPayload(payload: unknown): {
  isQa: boolean;
  reason?: string;
} {
  if (!payload || typeof payload !== 'object') {
    return { isQa: false };
  }

  const record = payload as Record<string, any>;

  if (record.isTestSession === true || record.isTestSession === 'true') {
    return { isQa: true, reason: 'isTestSession' };
  }

  const candidateIds = [
    record.leaderId,
    record.userId,
    record.mentorRequestDetails?.leaderId,
  ];
  if (
    candidateIds.some(
      (id) => typeof id === 'string' && id.trim() === QA_LEADER_ID
    )
  ) {
    return { isQa: true, reason: 'QA_TEST_LEADER_ID' };
  }

  const candidateSessionIds = [
    record.sessionId,
    record.mentorshipId,
    record.caseId,
    record.mentorRequestDetails?.sessionId,
  ];
  if (
    candidateSessionIds.some(
      (sid) =>
        typeof sid === 'string' && sid.trim().startsWith(QA_SESSION_ID_PREFIX)
    )
  ) {
    return { isQa: true, reason: 'ment_qa_sessionId' };
  }

  const candidateEmails = [
    record.leaderEmail,
    record.email,
    record.to,
    record.mentorRequestDetails?.leaderEmail,
  ];
  for (const rawEmail of candidateEmails) {
    if (typeof rawEmail === 'string') {
      const normalized = rawEmail.trim().toLowerCase();
      if (
        normalized === QA_LEADER_EMAIL ||
        normalized.endsWith(QA_EMAIL_DOMAIN)
      ) {
        return { isQa: true, reason: 'qa_email' };
      }
    }
  }

  const candidateNames = [
    record.leaderName,
    record.name,
    record.mentorRequestDetails?.leaderName,
  ];
  if (
    candidateNames.some(
      (n) => typeof n === 'string' && n.trim() === QA_LEADER_NAME
    )
  ) {
    return { isQa: true, reason: 'qa_leader_name' };
  }

  return { isQa: false };
}

export function getNotificationTimestamp(
  item: Pick<StoredNotificationRecord, 'timestamp' | 'createdAt'>
): string {
  return item.timestamp || item.createdAt || new Date().toISOString();
}

export function toSafeNotificationDto(
  item: StoredNotificationRecord,
  actor: DbActorContext
): SafeNotificationDto {
  const dto: SafeNotificationDto = {
    id: item.id,
    recipientRole: item.recipientRole,
    recipientUserId: item.recipientUserId,
    companyId: item.companyId,
    title: item.title,
    message: item.message,
    type: item.type,
    timestamp: getNotificationTimestamp(item),
    read: Boolean(item.read),
  };

  if (actor.role === 'admin') {
    if (item.emailSimulated) {
      dto.emailSimulated = { ...item.emailSimulated };
    }
    if (item.mentorRequestDetails) {
      dto.mentorRequestDetails = { ...item.mentorRequestDetails };
    }
  }

  return dto;
}

export function filterAndSanitizeNotificationsForActor(
  notifications: readonly StoredNotificationRecord[],
  actor: DbActorContext,
  requestedCompanyId?: string | null
): SafeNotificationDto[] {
  const cleanRequestedCompany = requestedCompanyId?.trim() || null;

  if (actor.role === 'admin') {
    return notifications
      .filter((n) => {
        const isAdminVisible =
          n.recipientRole === 'admin' || n.recipientUserId === actor.userId;
        if (!isAdminVisible) return false;
        if (cleanRequestedCompany && n.companyId !== cleanRequestedCompany) {
          return false;
        }
        return true;
      })
      .map((n) => toSafeNotificationDto(n, actor));
  }

  if (cleanRequestedCompany && cleanRequestedCompany !== actor.companyId) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_CROSS_COMPANY',
      'No está permitido consultar notificaciones de otra empresa.'
    );
  }

  if (actor.role === 'hr') {
    return notifications
      .filter((n) => {
        if (n.type === 'mentor_request' || n.recipientRole === 'admin') {
          return false;
        }
        const belongsToCompany = n.companyId === actor.companyId;
        const isTargetedToHr = n.recipientRole === 'hr' && belongsToCompany;
        const isTargetedToSelf =
          n.recipientUserId === actor.userId &&
          (!n.companyId || belongsToCompany);
        return isTargetedToHr || isTargetedToSelf;
      })
      .map((n) => toSafeNotificationDto(n, actor));
  }

  // Leader: exclusivamente sus propias notificaciones autorizadas (nunca mentor_request, admin ni hr)
  return notifications
    .filter((n) => {
      if (
        n.type === 'mentor_request' ||
        n.recipientRole === 'admin' ||
        n.recipientRole === 'hr'
      ) {
        return false;
      }
      if (n.recipientUserId !== actor.userId) {
        return false;
      }
      if (n.companyId && n.companyId !== actor.companyId) {
        return false;
      }
      return true;
    })
    .map((n) => toSafeNotificationDto(n, actor));
}

const VALID_MENTOR_STATUSES = new Set<MentorRequestStatus>([
  'pendiente',
  'contactado',
  'atendido',
]);

const FORBIDDEN_STATUS_PRIVILEGED_KEYS = new Set([
  'role',
  'recipientRole',
  'recipientUserId',
  'companyId',
  'type',
  'title',
  'message',
  'emailSimulated',
  'mentorRequestDetails',
  'password',
  'password_hash',
  'passwordHash',
  'token',
  'secret',
  'updates',
]);

const ALLOWED_STATUS_UPDATE_KEYS = new Set([
  'notificationId',
  'status',
  'notes',
]);

export function applyValidatedNotificationStatusUpdate(params: {
  actor: DbActorContext;
  notifications: StoredNotificationRecord[];
  rawBody: Record<string, unknown>;
  isExplicitStatusRoute: boolean;
}): {
  updated: StoredNotificationRecord;
  notifications: StoredNotificationRecord[];
} {
  const { actor, notifications, rawBody, isExplicitStatusRoute } = params;

  if (actor.role !== 'admin') {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_ROLE',
      'Solo el administrador puede gestionar el estatus de solicitudes de mentoría.'
    );
  }

  for (const [key, value] of Object.entries(rawBody)) {
    if (value === undefined) continue;
    if (FORBIDDEN_STATUS_PRIVILEGED_KEYS.has(key)) {
      if (
        !isExplicitStatusRoute &&
        (key === 'title' ||
          key === 'message' ||
          key === 'recipientRole' ||
          key === 'recipientUserId' ||
          key === 'companyId')
      ) {
        throw new RbacPolicyError(
          403,
          NOTIFICATION_POLICY_RESPONSES.NOTIFICATION_CREATION_DISABLED.error,
          NOTIFICATION_POLICY_RESPONSES.NOTIFICATION_CREATION_DISABLED.message
        );
      }
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_PRIVILEGED_FIELD',
        `No está permitido modificar o inyectar el campo "${key}".`
      );
    }
    if (!ALLOWED_STATUS_UPDATE_KEYS.has(key)) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_ARBITRARY_FIELD',
        `El campo "${key}" no está permitido en la actualización de estatus.`
      );
    }
  }

  const notificationId =
    typeof rawBody.notificationId === 'string'
      ? rawBody.notificationId.trim()
      : '';
  if (!notificationId) {
    throw new RbacPolicyError(
      400,
      'NOTIFICATION_ID_REQUIRED',
      'El identificador notificationId es obligatorio.'
    );
  }

  const requestedStatus =
    typeof rawBody.status === 'string' ? rawBody.status.trim() : '';
  if (!VALID_MENTOR_STATUSES.has(requestedStatus as MentorRequestStatus)) {
    throw new RbacPolicyError(
      400,
      'INVALID_NOTIFICATION_STATUS',
      'El estatus debe ser "pendiente", "contactado" o "atendido".'
    );
  }

  const targetIndex = notifications.findIndex((n) => n.id === notificationId);
  if (targetIndex === -1) {
    throw new RbacPolicyError(
      404,
      'NOTIFICATION_NOT_FOUND',
      'Solicitud de notificación no encontrada.'
    );
  }

  const target = notifications[targetIndex];
  if (
    target.type !== 'mentor_request' ||
    target.recipientRole !== 'admin' ||
    !target.mentorRequestDetails
  ) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_NOTIFICATION_TYPE',
      'Solo es posible actualizar el estatus de solicitudes de mentoría administrativas.'
    );
  }

  const nextNotes =
    rawBody.notes !== undefined
      ? String(rawBody.notes ?? '').slice(0, 2000)
      : target.mentorRequestDetails.adminNotes;

  const updated: StoredNotificationRecord = {
    ...target,
    mentorRequestDetails: {
      ...target.mentorRequestDetails,
      status: requestedStatus as MentorRequestStatus,
      adminNotes: nextNotes,
    },
  };

  const nextNotifications = notifications.map((item, idx) =>
    idx === targetIndex ? updated : item
  );

  return {
    updated,
    notifications: nextNotifications,
  };
}

const FORBIDDEN_MENTOR_REQUEST_KEYS = new Set([
  'role',
  'recipientRole',
  'recipientUserId',
  'status',
  'emailSimulated',
  'adminEmail',
  'adminWhatsapp',
  'password',
  'password_hash',
  'passwordHash',
  'token',
  'secret',
  'updates',
  'adminNotes',
]);

const ALLOWED_MENTOR_REQUEST_KEYS = new Set([
  'leaderId',
  'userId',
  'leaderName',
  'leaderEmail',
  'email',
  'leaderWhatsapp',
  'leaderPosition',
  'companyId',
  'companyName',
  'currentStage',
  'caseTitle',
  'reasonText',
  'isVoiceAudio',
  'isTestSession',
]);

const STAGE_NAMES_MAP: Record<number, string> = {
  1: 'Detectar qué sucede',
  2: 'Analizar perspectivas & Habilidades',
  3: 'Diseñar alternativas',
  4: 'Practicar antes de actuar',
  5: 'Actuar (Plan de Acción)',
  6: 'Aprender y reflexionar',
  7: 'Cierre & Retroalimentación',
};

export async function createAuthenticatedMentorRequestNotification(params: {
  actor: DbActorContext;
  session: AuthenticatedSession;
  rawBody: Record<string, unknown>;
  adminProfile?: { name?: string; email?: string; whatsapp?: string };
  dbOverride?: DbQueryExecutor;
  resendClient?: Pick<Resend, 'emails'>;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}): Promise<{
  requestId: string;
  whatsappUrl: string;
  notification: StoredNotificationRecord;
  realEmailSent: boolean;
  realEmailId?: string;
  realEmailError?: string;
}> {
  const { actor, session, rawBody } = params;
  const env = params.env ?? process.env;
  const now = params.now ?? new Date();

  if (actor.role !== 'leader') {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_ROLE',
      'Solo líderes autenticados pueden enviar solicitudes de asesoría 1:1.'
    );
  }

  for (const [key, value] of Object.entries(rawBody)) {
    if (value === undefined) continue;
    if (FORBIDDEN_MENTOR_REQUEST_KEYS.has(key)) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_PRIVILEGED_FIELD',
        `No está permitido enviar el campo privilegiado "${key}".`
      );
    }
    if (!ALLOWED_MENTOR_REQUEST_KEYS.has(key)) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_ARBITRARY_FIELD',
        `El campo "${key}" no está permitido en la solicitud de mentoría.`
      );
    }
  }

  const incomingLeaderId =
    rawBody.leaderId !== undefined
      ? String(rawBody.leaderId).trim()
      : rawBody.userId !== undefined
      ? String(rawBody.userId).trim()
      : '';
  if (incomingLeaderId && incomingLeaderId !== actor.userId) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_IDENTITY_MISMATCH',
      'El identificador del líder no coincide con la sesión autenticada.'
    );
  }

  const incomingEmail =
    rawBody.leaderEmail !== undefined
      ? String(rawBody.leaderEmail).trim()
      : rawBody.email !== undefined
      ? String(rawBody.email).trim()
      : '';
  if (
    incomingEmail &&
    normalizeEmail(incomingEmail) !== normalizeEmail(session.userEmail)
  ) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_IDENTITY_MISMATCH',
      'El correo del líder no coincide con la sesión autenticada.'
    );
  }

  const incomingCompanyId =
    rawBody.companyId !== undefined ? String(rawBody.companyId).trim() : '';
  if (incomingCompanyId && incomingCompanyId !== actor.companyId) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_CROSS_COMPANY',
      'No está permitido enviar solicitudes en nombre de otra empresa.'
    );
  }

  const reasonText =
    typeof rawBody.reasonText === 'string' ? rawBody.reasonText.trim() : '';
  if (!reasonText) {
    throw new RbacPolicyError(
      400,
      'REASON_TEXT_REQUIRED',
      'El motivo de la solicitud de mentoría es obligatorio.'
    );
  }

  // Identidad, correo y empresa derivados estrictamente de la sesión verificada
  const leaderId = actor.userId;
  const leaderEmail = session.userEmail;
  const companyId = actor.companyId;
  const leaderName =
    (typeof rawBody.leaderName === 'string' && rawBody.leaderName.trim()) ||
    session.userName ||
    'Líder';
  const leaderPosition =
    (typeof rawBody.leaderPosition === 'string' &&
      rawBody.leaderPosition.trim()) ||
    'Líder de Equipo';
  const leaderWhatsapp =
    typeof rawBody.leaderWhatsapp === 'string'
      ? rawBody.leaderWhatsapp.trim()
      : '';
  const companyName =
    (typeof rawBody.companyName === 'string' && rawBody.companyName.trim()) ||
    'Empresa';
  const parsedStage = Number(rawBody.currentStage);
  const currentStage =
    Number.isFinite(parsedStage) && parsedStage >= 1 && parsedStage <= 7
      ? Math.trunc(parsedStage)
      : 1;
  const stageName = STAGE_NAMES_MAP[currentStage] || `Etapa ${currentStage}`;
  const caseTitle =
    (typeof rawBody.caseTitle === 'string' && rawBody.caseTitle.trim()) ||
    'Acompañamiento en curso';
  const isVoiceAudio = Boolean(rawBody.isVoiceAudio);

  const resolvedAdmin = await withSupabaseTransaction(
    (tx) => resolveOperationalAdminTx(tx, env),
    params.dbOverride
  );

  const targetAdminEmails = [...MENTOR_REQUEST_ADMIN_EMAILS];
  const targetAdminEmailLabel = targetAdminEmails.join(', ');
  const targetAdminUserId = resolvedAdmin.id;
  const targetAdminName = resolvedAdmin.name || 'Tania Padierna';
  const targetAdminWhatsapp = resolvedAdmin.whatsapp || '';

  const timestamp = now.toISOString();
  const requestId = `req_mentor_${now.getTime()}`;

  const cleanPhone = targetAdminWhatsapp.replace(/\D/g, '');
  const waText = encodeURIComponent(
    `🚨 *LIDACTA: Solicitud de Asesoría 1:1*\n\n` +
      `*Líder:* ${leaderName}\n` +
      `*Puesto:* ${leaderPosition}\n` +
      `*Empresa:* ${companyName}\n` +
      `*Etapa actual:* Etapa ${currentStage} (${stageName})\n` +
      `*Reto/Caso:* ${caseTitle}\n` +
      `*Motivo:* "${reasonText}"\n` +
      `${isVoiceAudio ? '🎙️ [Nota de voz incluida]\n' : ''}` +
      `*Contacto Líder:* ${leaderEmail} | ${leaderWhatsapp || 'No registrado'}\n` +
      `*Fecha:* ${now.toLocaleString('es-MX')}`
  );
  const whatsappUrl = cleanPhone
    ? `https://wa.me/${cleanPhone}?text=${waText}`
    : '';

  const formattedDateTime = now.toLocaleString('es-MX', {
    timeZone: 'America/Mexico_City',
    dateStyle: 'full',
    timeStyle: 'medium',
  });

  const emailSubject = `🚨 [URGENTE] Solicitud de Asesoría 1:1: ${leaderName} (${companyName} · Etapa ${currentStage})`;
  const emailTextBody =
    `Estimada ${targetAdminName},\n\n` +
    `El líder ${leaderName} (${leaderPosition}) de la empresa "${companyName}" ha solicitado hablar directamente con un mentor humano en Lidacta.\n\n` +
    `• Reto actual: ${caseTitle}\n` +
    `• Etapa en curso: Etapa ${currentStage} (${stageName})\n` +
    `• Formato de solicitud: ${
      isVoiceAudio
        ? 'Nota de voz dictada / grabada'
        : 'Texto redactado por el líder'
    }\n\n` +
    `Motivo expresado por el líder:\n"${reasonText}"\n\n` +
    `Datos de contacto directo:\n` +
    `• Email: ${leaderEmail}\n` +
    `• WhatsApp del líder: ${leaderWhatsapp || 'Sin número registrado'}\n` +
    `• Fecha y hora: ${formattedDateTime}\n\n` +
    `Acción recomendada:\n` +
    `Puedes contactar al líder directamente por WhatsApp o agendar una sesión 1 a 1 de desbloqueo.\n\n` +
    (whatsappUrl
      ? `Enlace directo de WhatsApp:\n${whatsappUrl}\n\n`
      : 'Enlace directo de WhatsApp:\nNo disponible (teléfono administrativo no registrado).\n\n') +
    `Atentamente,\nSistema de Notificaciones Lidacta`;

  const fromEmail =
    env.RESEND_FROM_EMAIL || 'Lidacta <notificaciones@taniapadierna.com>';
  const replyToEmail = env.RESEND_REPLY_TO || 'hola@lidacta.com';
  const currentResendKey = env.RESEND_API_KEY?.trim();

  let realEmailSent = false;
  let realEmailId: string | undefined;
  let realEmailError: string | undefined;

  if (currentResendKey || params.resendClient) {
    const emailHtmlBody = `
<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(emailSubject)}</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #F8F6F4; margin: 0; padding: 24px; color: #2D1B4E;">
  <table width="100%" cellpadding="0" cellspacing="0" style="max-width: 600px; margin: 0 auto; background: #FFFFFF; border-radius: 20px; overflow: hidden; border: 1px solid rgba(73, 52, 71, 0.15);">
    <tr>
      <td style="background-color: #2D1B4E; padding: 28px 32px;">
        <span style="font-size: 24px; font-weight: 800; color: #FFFFFF;">Lidacta</span>
        <span style="font-size: 11px; font-weight: 700; color: #F7B538; text-transform: uppercase; margin-left: 10px;">Asesoría 1:1</span>
      </td>
    </tr>
    <tr>
      <td style="padding: 32px;">
        <p style="font-size: 15px; margin: 0 0 16px 0;">Hola <strong>${escapeHtml(targetAdminName)}</strong>,</p>
        <p style="font-size: 14px; margin: 0 0 18px 0;"><strong>${escapeHtml(leaderName)}</strong> (${escapeHtml(leaderPosition)} · ${escapeHtml(companyName)}) solicitó una sesión de Asesoría 1:1 en Etapa ${currentStage} (${escapeHtml(stageName)}).</p>
        <p style="font-size: 14px; margin: 0 0 18px 0;"><strong>Caso:</strong> ${escapeHtml(caseTitle)}</p>
        <p style="font-size: 14px; font-style: italic; margin: 0 0 18px 0;">"${escapeHtml(reasonText)}"</p>
        <p style="font-size: 12px; color: #4A3F55; margin: 0;">Contacto: ${escapeHtml(leaderEmail)} | ${escapeHtml(leaderWhatsapp || 'No registrado')}</p>
      </td>
    </tr>
  </table>
</body>
</html>`;

    try {
      const dynamicResend =
        params.resendClient ?? new Resend(currentResendKey as string);
      const resendRes = await dynamicResend.emails.send({
        from: fromEmail,
        to: targetAdminEmails,
        replyTo: replyToEmail,
        subject: emailSubject,
        html: emailHtmlBody,
        text: emailTextBody,
      });

      if (resendRes.data?.id) {
        realEmailSent = true;
        realEmailId = resendRes.data.id;
      } else if (resendRes.error) {
        realEmailError = resendRes.error.message;
      }
    } catch (err: any) {
      realEmailError = err?.message || 'Error sending via Resend';
    }
  } else {
    realEmailError =
      'Servicio de correo automático no disponible en este entorno (RESEND_API_KEY no configurada).';
  }

  const notification: StoredNotificationRecord = {
    id: requestId,
    recipientRole: 'admin',
    recipientUserId: targetAdminUserId,
    companyId,
    title: `🚨 Solicitud de Asesoría 1:1: ${leaderName} (Etapa ${currentStage})`,
    message: `${leaderName} (${companyName}) ha solicitado hablar con ${targetAdminName} para el caso "${caseTitle}". Motivo: "${reasonText}"`,
    type: 'mentor_request',
    timestamp,
    read: false,
    emailSimulated: {
      from: fromEmail,
      to: targetAdminEmailLabel,
      replyTo: replyToEmail,
      subject: emailSubject,
      bodyText: emailTextBody,
      realEmailSent,
      realEmailId,
    },
    mentorRequestDetails: {
      leaderId,
      leaderName,
      leaderEmail,
      leaderWhatsapp,
      leaderPosition,
      companyName,
      currentStage,
      stageName,
      caseTitle,
      reasonText,
      isVoiceAudio,
      status: 'pendiente',
      whatsappSent: Boolean(whatsappUrl),
      emailSent: realEmailSent,
    },
  };

  return {
    requestId,
    whatsappUrl,
    notification,
    realEmailSent,
    realEmailId,
    realEmailError,
  };
}

export interface NotificationRouteExecutionContext {
  req: LegacyHttpRequest;
  res: LegacyHttpResponse;
  routeKind: 'notifications' | 'status' | 'mentor_request';
  getNotifications: () => StoredNotificationRecord[];
  setNotifications: (next: StoredNotificationRecord[]) => void;
  adminProfile?: { name?: string; email?: string; whatsapp?: string };
  dbOverride?: DbQueryExecutor;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}

function getQueryCompanyId(req: LegacyHttpRequest): string | undefined {
  if (req.query && 'companyId' in req.query) {
    const val = req.query.companyId;
    if (Array.isArray(val)) return typeof val[0] === 'string' ? val[0] : undefined;
    return typeof val === 'string' ? val : undefined;
  }
  if (req.url) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      return parsed.searchParams.get('companyId') ?? undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export async function handleProtectedNotificationsRoute(
  ctx: NotificationRouteExecutionContext
): Promise<unknown> {
  const { req, res, routeKind } = ctx;
  const env = ctx.env ?? process.env;
  const allowedMethods = routeKind === 'notifications' ? 'GET,POST,OPTIONS' : 'POST,OPTIONS';
  applyLegacySafeCorsHeaders(req, res, allowedMethods, env);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  try {
    if (routeKind === 'status' && req.method !== 'POST') {
      const err = NOTIFICATION_POLICY_RESPONSES.METHOD_NOT_ALLOWED;
      return res.status(err.statusCode).json({
        success: false,
        error: err.error,
        message: err.message,
      });
    }

    if (routeKind === 'mentor_request' && req.method !== 'POST') {
      const err = NOTIFICATION_POLICY_RESPONSES.METHOD_NOT_ALLOWED;
      return res.status(err.statusCode).json({
        success: false,
        error: err.error,
        message: err.message,
      });
    }

    if (req.method !== 'GET' && req.method !== 'POST') {
      const err = NOTIFICATION_POLICY_RESPONSES.METHOD_NOT_ALLOWED;
      return res.status(err.statusCode).json({
        success: false,
        error: err.error,
        message: err.message,
      });
    }

    const body = req.method === 'POST' ? parseLegacyJsonBody(req.body) : {};
    if (req.method === 'POST') {
      const qaCheck = isQaNotificationPayload(body);
      if (qaCheck.isQa) {
        return res.status(403).json({
          success: false,
          blockedByQa: true,
          error: QA_MENTOR_REQUEST_BLOCKED_MESSAGE,
          message:
            'Solicitud bloqueada por aislamiento de sesiones QA: no se envían correos reales ni se registran notificaciones.',
        });
      }
    }

    const { actor, session } = await requireLegacyAuthenticatedActor({
      req,
      requireCsrf: req.method === 'POST',
      dbOverride: ctx.dbOverride,
      env,
      now: ctx.now,
    });

    if (routeKind === 'notifications' && req.method === 'GET') {
      const requestedCompanyId = getQueryCompanyId(req);
      const visible = filterAndSanitizeNotificationsForActor(
        ctx.getNotifications(),
        actor,
        requestedCompanyId
      );
      return res.status(200).json({
        success: true,
        notifications: visible,
      });
    }

    if (routeKind === 'mentor_request') {
      const result = await createAuthenticatedMentorRequestNotification({
        actor,
        session,
        rawBody: body,
        adminProfile: ctx.adminProfile,
        dbOverride: ctx.dbOverride,
        env,
        now: ctx.now,
      });

      const current = ctx.getNotifications();
      ctx.setNotifications([result.notification, ...current]);

      return res.status(200).json({
        success: true,
        message: 'Solicitud de mentoría registrada y despachada con éxito.',
        requestId: result.requestId,
        whatsappUrl: result.whatsappUrl,
        notification: toSafeNotificationDto(result.notification, actor),
        realEmailSent: result.realEmailSent,
        realEmailId: result.realEmailId,
        realEmailError: result.realEmailError,
      });
    }

    // POST /api/notifications o POST /api/notifications/status:
    // Decisión 1: cerrar creación genérica y permitir únicamente actualización de estatus por admin
    if (routeKind === 'notifications') {
      const hasStatusPayload =
        body.notificationId !== undefined || body.status !== undefined;
      const hasCreationPayload =
        body.title !== undefined || body.message !== undefined;
      if (!hasStatusPayload || hasCreationPayload) {
        const disabled =
          NOTIFICATION_POLICY_RESPONSES.NOTIFICATION_CREATION_DISABLED;
        return res.status(disabled.statusCode).json({
          success: false,
          error: disabled.error,
          message: disabled.message,
        });
      }
    }

    const { updated, notifications: nextNotifications } =
      applyValidatedNotificationStatusUpdate({
        actor,
        notifications: ctx.getNotifications(),
        rawBody: body,
        isExplicitStatusRoute: routeKind === 'status',
      });

    ctx.setNotifications(nextNotifications);

    return res.status(200).json({
      success: true,
      notification: toSafeNotificationDto(updated, actor),
      notifications: filterAndSanitizeNotificationsForActor(
        nextNotifications,
        actor
      ),
    });
  } catch (error) {
    if (sendLegacySecurityError(res, error)) {
      return;
    }
    if (error instanceof AdminRecipientResolutionError) {
      return res.status(error.statusCode).json({
        success: false,
        error: error.code,
        message: error.message,
      });
    }
    const errMessage =
      error instanceof Error ? error.message : 'Error en notificaciones.';
    return res.status(500).json({
      success: false,
      error: 'INTERNAL_SERVER_ERROR',
      message: errMessage,
    });
  }
}

export const RETIRED_SEND_ENDPOINT_RESPONSE = {
  statusCode: 410 as const,
  error: 'ENDPOINT_GONE',
  code: 'ENDPOINT_GONE',
  message:
    'El endpoint /api/send fue retirado permanentemente. Las solicitudes de Asesoría 1:1 deben realizarse exclusivamente mediante POST /api/mentor/request con sesión autenticada.',
} as const;

export function handleRetiredSendRoute(
  req: LegacyHttpRequest,
  res: LegacyHttpResponse,
  env: NodeJS.ProcessEnv = process.env
): unknown {
  applyLegacySafeCorsHeaders(req, res, 'OPTIONS', env);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  return res.status(RETIRED_SEND_ENDPOINT_RESPONSE.statusCode).json({
    success: false,
    error: RETIRED_SEND_ENDPOINT_RESPONSE.error,
    code: RETIRED_SEND_ENDPOINT_RESPONSE.code,
    message: RETIRED_SEND_ENDPOINT_RESPONSE.message,
  });
}
