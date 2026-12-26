import {
  authenticateSessionTx,
  AuthPolicyError,
  getHeaderValue,
  normalizeEmail,
  parseCookies,
  SESSION_COOKIE_NAME,
  verifyCsrfProtection,
  type AuthenticatedSession,
} from './auth.js';
import {
  applyLegacySafeCorsHeaders,
  parseLegacyJsonBody,
  sendLegacySecurityError,
  type LegacyHttpRequest,
  type LegacyHttpResponse,
} from './legacyUserSecurity.js';
import { RbacPolicyError } from './rbac.js';
import { withSupabaseTransaction } from './supabaseClient.js';
import type {
  DbActorContext,
  DbQueryExecutor,
  EntityStatus,
  UserRole,
} from './types.js';

export const ADMIN_OFFICIAL_EMAIL = 'hola@lidacta.com';

export const ALLOWED_TRANSACTIONAL_EMAIL_TYPES = [
  'therapeutic_alert',
  'stage7_final_report',
  'stage5_48h',
  'stage5_5d',
  'stage5_inactivity_admin',
] as const;

export type AllowedTransactionalEmailType =
  (typeof ALLOWED_TRANSACTIONAL_EMAIL_TYPES)[number];

const ALLOWED_EMAIL_TYPE_SET = new Set<string>(
  ALLOWED_TRANSACTIONAL_EMAIL_TYPES
);

export const RETIRED_WELCOME_ENDPOINT_RESPONSE = {
  statusCode: 410 as const,
  error: 'ENDPOINT_GONE',
  code: 'ENDPOINT_GONE',
  message:
    'El endpoint /api/mail/send-welcome fue retirado permanentemente por seguridad.',
} as const;

export function handleRetiredSendWelcomeRoute(
  req: LegacyHttpRequest,
  res: LegacyHttpResponse,
  env: NodeJS.ProcessEnv = process.env
): unknown {
  applyLegacySafeCorsHeaders(req, res, 'OPTIONS', env);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  return res.status(RETIRED_WELCOME_ENDPOINT_RESPONSE.statusCode).json({
    success: false,
    error: RETIRED_WELCOME_ENDPOINT_RESPONSE.error,
    code: RETIRED_WELCOME_ENDPOINT_RESPONSE.code,
    message: RETIRED_WELCOME_ENDPOINT_RESPONSE.message,
  });
}

const FORBIDDEN_ARBITRARY_EMAIL_KEYS = new Set([
  'html',
  'text',
  'subject',
  'from',
  'replyTo',
  'reply_to',
  'cc',
  'bcc',
  'attachments',
  'headers',
]);

const ALLOWED_EMAIL_BODY_KEYS = new Set([
  'type',
  'to',
  'email',
  'leaderId',
  'userId',
  'leaderEmail',
  'leaderName',
  'name',
  'companyId',
  'companyName',
  'mentorshipId',
  'caseId',
  'sessionId',
  'challengeTitle',
  'actionPlan',
  'actionWhat',
  'actionWhen',
  'actionWithWhom',
  'actionHow',
  'careReminders',
  'report',
  'finalFeedbackReport',
  'currentStage',
  'stageName',
  'dateTimeFormatted',
  'timestamp',
  'contextSummary',
  'reason',
  'summary',
  'leaderPosition',
  'leaderArea',
  'leaderWhatsapp',
  'whatsapp',
  'lastActiveAt',
  'lastActiveFormatted',
  'stage5EnteredAt',
  'isTestSession',
]);

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeEmailTextField(
  value: unknown,
  maxLength = 2000
): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .trim()
    .slice(0, maxLength);
}

export function sanitizeEmailStringArray(
  items: unknown,
  maxItems = 20,
  maxItemLength = 600
): string[] {
  if (!Array.isArray(items)) return [];
  const result: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const clean = sanitizeEmailTextField(item, maxItemLength);
    if (clean) {
      result.push(clean);
      if (result.length >= maxItems) break;
    }
  }
  return result;
}

interface TargetUserDbRow {
  id: string;
  company_id: string;
  role: UserRole;
  email: string;
  name: string;
  user_status: EntityStatus;
  company_name: string;
  company_status: EntityStatus;
  position?: string | null;
  area?: string | null;
  whatsapp?: string | null;
}

interface CompanyLookupRow {
  id: string;
  name: string;
  status: EntityStatus;
}

export interface ValidatedEmailDispatchContext {
  actor: DbActorContext;
  session: AuthenticatedSession;
  emailType: AllowedTransactionalEmailType;
  targetRecipientEmail: string;
  targetLeaderId?: string;
  targetLeaderEmail: string;
  targetLeaderName: string;
  targetCompanyId: string;
  targetCompanyName: string;
  targetLeaderPosition: string;
  targetLeaderArea: string;
  targetLeaderWhatsapp: string;
  rawBody: Record<string, unknown>;
}

function getOptionalString(
  rawBody: Record<string, unknown>,
  key: string
): string {
  const val = rawBody[key];
  return typeof val === 'string' ? val.trim() : '';
}

function validateStageTimingIfProvided(params: {
  emailType: 'stage5_48h' | 'stage5_5d' | 'stage5_inactivity_admin';
  rawBody: Record<string, unknown>;
  now: Date;
}): void {
  const { emailType, rawBody, now } = params;
  const stage5EnteredAtRaw = getOptionalString(rawBody, 'stage5EnteredAt');
  const lastActiveAtRaw = getOptionalString(rawBody, 'lastActiveAt');

  if (emailType === 'stage5_48h' || emailType === 'stage5_5d') {
    if (stage5EnteredAtRaw) {
      const enteredMs = new Date(stage5EnteredAtRaw).getTime();
      if (!Number.isFinite(enteredMs)) {
        throw new RbacPolicyError(
          400,
          'INVALID_STAGE5_TIMESTAMP',
          'La fecha stage5EnteredAt no es válida.'
        );
      }
      const elapsedHours = (now.getTime() - enteredMs) / (1000 * 60 * 60);
      const minHours = emailType === 'stage5_48h' ? 48 : 120;
      if (elapsedHours < minHours) {
        throw new RbacPolicyError(
          400,
          'STAGE5_TIMING_NOT_MET',
          `Aún no se cumple el criterio mínimo de ${minHours} horas en Etapa 5.`
        );
      }
    }
    return;
  }

  // stage5_inactivity_admin (Día 8 = 192 horas)
  const candidates = [lastActiveAtRaw, stage5EnteredAtRaw].filter(Boolean);
  if (candidates.length > 0) {
    let metEightDays = false;
    for (const rawTs of candidates) {
      const tsMs = new Date(rawTs).getTime();
      if (!Number.isFinite(tsMs)) {
        throw new RbacPolicyError(
          400,
          'INVALID_STAGE5_TIMESTAMP',
          'La fecha de referencia de inactividad no es válida.'
        );
      }
      const elapsedDays = (now.getTime() - tsMs) / (1000 * 60 * 60 * 24);
      if (elapsedDays >= 8) {
        metEightDays = true;
      }
    }
    if (!metEightDays) {
      throw new RbacPolicyError(
        400,
        'STAGE5_INACTIVITY_NOT_MET',
        'Aún no se cumplen los 8 días requeridos de inactividad en Etapa 5.'
      );
    }
  }
}

async function lookupTargetLeaderInDbTx(
  tx: DbQueryExecutor,
  params: {
    leaderId?: string;
    leaderEmail?: string;
  }
): Promise<TargetUserDbRow> {
  const cleanId = (params.leaderId || '').trim();
  const cleanEmail = normalizeEmail(params.leaderEmail || '');

  if (!cleanId && !cleanEmail) {
    throw new RbacPolicyError(
      400,
      'TARGET_LEADER_REQUIRED',
      'Debes indicar un líder válido registrado para este correo.'
    );
  }

  const res = cleanId
    ? await tx.query<TargetUserDbRow>(
        `SELECT u.id, u.company_id, u.role, u.email, u.name,
                u.status AS user_status, u.position, u.area, u.whatsapp,
                c.name AS company_name, c.status AS company_status
         FROM users u
         JOIN companies c ON c.id = u.company_id
         WHERE u.id = $1`,
        [cleanId]
      )
    : await tx.query<TargetUserDbRow>(
        `SELECT u.id, u.company_id, u.role, u.email, u.name,
                u.status AS user_status, u.position, u.area, u.whatsapp,
                c.name AS company_name, c.status AS company_status
         FROM users u
         JOIN companies c ON c.id = u.company_id
         WHERE LOWER(u.email) = $1`,
        [cleanEmail]
      );

  const row = res.rows[0];
  if (!row) {
    throw new RbacPolicyError(
      404,
      'TARGET_USER_NOT_FOUND',
      'El usuario destinatario no existe en la fuente central V2.'
    );
  }

  if (row.user_status !== 'active') {
    throw new RbacPolicyError(
      403,
      'TARGET_USER_INACTIVE',
      'El usuario destinatario no se encuentra activo.'
    );
  }

  if (row.company_status !== 'active') {
    throw new RbacPolicyError(
      403,
      'TARGET_COMPANY_INACTIVE',
      'La empresa asociada al usuario destinatario no se encuentra activa.'
    );
  }

  if (row.role !== 'leader') {
    throw new RbacPolicyError(
      403,
      'TARGET_NOT_LEADER',
      'Este flujo transaccional únicamente aplica a usuarios con rol de líder.'
    );
  }

  return row;
}

async function lookupCompanyNameTx(
  tx: DbQueryExecutor,
  companyId: string
): Promise<string> {
  const res = await tx.query<CompanyLookupRow>(
    `SELECT id, name, status FROM companies WHERE id = $1`,
    [companyId]
  );
  const row = res.rows[0];
  if (!row) {
    throw new RbacPolicyError(
      403,
      'TARGET_COMPANY_NOT_FOUND',
      'La empresa autenticada no fue encontrada.'
    );
  }
  if (row.status !== 'active') {
    throw new RbacPolicyError(
      403,
      'TARGET_COMPANY_INACTIVE',
      'La empresa autenticada no se encuentra activa.'
    );
  }
  return row.name;
}

export function validateRawEmailBodyStructure(
  rawBody: Record<string, unknown>
): AllowedTransactionalEmailType {
  for (const [key, value] of Object.entries(rawBody)) {
    if (value === undefined) continue;
    if (FORBIDDEN_ARBITRARY_EMAIL_KEYS.has(key)) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_ARBITRARY_EMAIL_FIELD',
        `El envío personalizado mediante "${key}" está deshabilitado por seguridad.`
      );
    }
    if (!ALLOWED_EMAIL_BODY_KEYS.has(key)) {
      throw new RbacPolicyError(
        403,
        'FORBIDDEN_ARBITRARY_FIELD',
        `El campo "${key}" no está permitido en el envío de correo.`
      );
    }
  }

  const rawType = getOptionalString(rawBody, 'type');
  if (rawType === 'welcome') {
    throw new RbacPolicyError(
      403,
      'WELCOME_EMAIL_DISABLED',
      'El envío de correos de bienvenida mediante /api/send-email fue retirado.'
    );
  }

  if (!rawType || !ALLOWED_EMAIL_TYPE_SET.has(rawType)) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_EMAIL_TYPE',
      'El tipo de correo solicitado no está autorizado.'
    );
  }

  return rawType as AllowedTransactionalEmailType;
}

export async function authorizeAndResolveSendEmailRequest(params: {
  req: LegacyHttpRequest;
  rawBody: Record<string, unknown>;
  dbOverride?: DbQueryExecutor;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}): Promise<ValidatedEmailDispatchContext> {
  const env = params.env ?? process.env;
  const now = params.now ?? new Date();
  const rawBody = params.rawBody;

  const cookies = parseCookies(getHeaderValue(params.req.headers, 'cookie'));
  const sessionToken = cookies[SESSION_COOKIE_NAME] || '';
  if (!sessionToken) {
    throw new AuthPolicyError(
      401,
      'SESSION_MISSING',
      'Sesión no autenticada. Inicia sesión para continuar.'
    );
  }

  verifyCsrfProtection(params.req, env);

  // Cerrar campos arbitrarios y allowlist antes de consultar BD
  const emailType = validateRawEmailBodyStructure(rawBody);

  return withSupabaseTransaction(
    async (tx) => {
      const session = await authenticateSessionTx(tx, {
        sessionToken,
        now,
      });
      const actor = session.actor;

      // RH no puede ejecutar ninguno de los 5 tipos de correo de este endpoint
      if (actor.role === 'hr') {
        throw new RbacPolicyError(
          403,
          'FORBIDDEN_ROLE',
          'Recursos Humanos no está autorizado para despachar correos desde este endpoint.'
        );
      }

      if (
        (emailType === 'stage5_48h' ||
          emailType === 'stage5_5d' ||
          emailType === 'stage5_inactivity_admin') &&
        actor.role !== 'admin'
      ) {
        throw new RbacPolicyError(
          403,
          'FORBIDDEN_ROLE',
          'Los correos de seguimiento e inactividad de Etapa 5 son exclusivos del Administrador.'
        );
      }

      const incomingTo = normalizeEmail(getOptionalString(rawBody, 'to'));
      const incomingEmail = normalizeEmail(getOptionalString(rawBody, 'email'));
      const incomingLeaderId =
        getOptionalString(rawBody, 'leaderId') ||
        getOptionalString(rawBody, 'userId');
      const incomingLeaderEmail = normalizeEmail(
        getOptionalString(rawBody, 'leaderEmail')
      );
      const incomingCompanyId = getOptionalString(rawBody, 'companyId');
      const incomingCompanyName = getOptionalString(rawBody, 'companyName');

      // 1. ALERTA TERAPÉUTICA (leader o admin -> siempre a hola@lidacta.com)
      if (emailType === 'therapeutic_alert') {
        if (
          (incomingTo && incomingTo !== ADMIN_OFFICIAL_EMAIL) ||
          (incomingEmail && incomingEmail !== ADMIN_OFFICIAL_EMAIL)
        ) {
          throw new RbacPolicyError(
            403,
            'FORBIDDEN_ARBITRARY_RECIPIENT',
            'El destinatario de una alerta terapéutica está fijado exclusivamente en hola@lidacta.com.'
          );
        }

        const contextSummary = sanitizeEmailTextField(
          rawBody.contextSummary ?? rawBody.reason ?? rawBody.summary,
          2000
        );
        if (!contextSummary) {
          throw new RbacPolicyError(
            400,
            'THERAPEUTIC_SUMMARY_REQUIRED',
            'El resumen contextual de la alerta terapéutica es obligatorio.'
          );
        }

        if (actor.role === 'leader') {
          if (incomingLeaderId && incomingLeaderId !== actor.userId) {
            throw new RbacPolicyError(
              403,
              'FORBIDDEN_IDENTITY_MISMATCH',
              'No puedes enviar alertas terapéuticas en nombre de otro líder.'
            );
          }
          if (
            incomingLeaderEmail &&
            incomingLeaderEmail !== normalizeEmail(session.userEmail)
          ) {
            throw new RbacPolicyError(
              403,
              'FORBIDDEN_IDENTITY_MISMATCH',
              'El correo del líder no coincide con la sesión autenticada.'
            );
          }
          if (incomingCompanyId && incomingCompanyId !== actor.companyId) {
            throw new RbacPolicyError(
              403,
              'FORBIDDEN_CROSS_COMPANY',
              'No puedes enviar alertas terapéuticas en nombre de otra empresa.'
            );
          }

          const dbCompanyName = await lookupCompanyNameTx(tx, actor.companyId);
          if (
            incomingCompanyName &&
            incomingCompanyName.toLowerCase() !== dbCompanyName.toLowerCase()
          ) {
            throw new RbacPolicyError(
              403,
              'FORBIDDEN_COMPANY_MISMATCH',
              'El nombre de la empresa no coincide con la sesión autenticada.'
            );
          }

          return {
            actor,
            session,
            emailType,
            targetRecipientEmail: ADMIN_OFFICIAL_EMAIL,
            targetLeaderId: actor.userId,
            targetLeaderEmail: normalizeEmail(session.userEmail),
            targetLeaderName: session.userName,
            targetCompanyId: actor.companyId,
            targetCompanyName: dbCompanyName,
            targetLeaderPosition: 'Líder Operativo',
            targetLeaderArea: 'Operaciones',
            targetLeaderWhatsapp: 'No registrado',
            rawBody,
          };
        }

        // Actor admin en therapeutic_alert: destinatario siempre forzado a hola@lidacta.com
        if (incomingLeaderId) {
          const targetRow = await lookupTargetLeaderInDbTx(tx, {
            leaderId: incomingLeaderId,
          });
          if (
            incomingLeaderEmail &&
            incomingLeaderEmail !== normalizeEmail(targetRow.email)
          ) {
            throw new RbacPolicyError(
              403,
              'FORBIDDEN_IDENTITY_MISMATCH',
              'El correo del líder no coincide con el usuario en Supabase V2.'
            );
          }
          if (incomingCompanyId && incomingCompanyId !== targetRow.company_id) {
            throw new RbacPolicyError(
              403,
              'FORBIDDEN_CROSS_COMPANY',
              'La empresa indicada no corresponde al líder autorizado.'
            );
          }
          if (
            incomingCompanyName &&
            incomingCompanyName.toLowerCase() !==
              targetRow.company_name.toLowerCase()
          ) {
            throw new RbacPolicyError(
              403,
              'FORBIDDEN_COMPANY_MISMATCH',
              'El nombre de empresa no corresponde al líder autorizado.'
            );
          }

          return {
            actor,
            session,
            emailType,
            targetRecipientEmail: ADMIN_OFFICIAL_EMAIL,
            targetLeaderId: targetRow.id,
            targetLeaderEmail: normalizeEmail(targetRow.email),
            targetLeaderName: targetRow.name,
            targetCompanyId: targetRow.company_id,
            targetCompanyName: targetRow.company_name,
            targetLeaderPosition: targetRow.position || 'Líder Operativo',
            targetLeaderArea: targetRow.area || 'Operaciones',
            targetLeaderWhatsapp: targetRow.whatsapp || 'No registrado',
            rawBody,
          };
        }

        // Simulación administrativa sin leaderId explícito: solo permitido a hola@lidacta.com
        const adminFallbackCompany = sanitizeEmailTextField(
          incomingCompanyName || 'Empresa',
          120
        );
        return {
          actor,
          session,
          emailType,
          targetRecipientEmail: ADMIN_OFFICIAL_EMAIL,
          targetLeaderEmail:
            incomingLeaderEmail || normalizeEmail(session.userEmail),
          targetLeaderName: sanitizeEmailTextField(
            getOptionalString(rawBody, 'leaderName') ||
              getOptionalString(rawBody, 'name') ||
              session.userName,
            120
          ),
          targetCompanyId: incomingCompanyId || actor.companyId,
          targetCompanyName: adminFallbackCompany || 'Empresa',
          targetLeaderPosition: 'Líder Operativo',
          targetLeaderArea: 'Operaciones',
          targetLeaderWhatsapp: 'No registrado',
          rawBody,
        };
      }

      // 2. REPORTE FINAL DE ETAPA 7 (leader propio proceso o admin)
      if (emailType === 'stage7_final_report') {
        const rawReport = rawBody.report ?? rawBody.finalFeedbackReport;
        if (
          !rawReport ||
          typeof rawReport !== 'object' ||
          Array.isArray(rawReport)
        ) {
          throw new RbacPolicyError(
            400,
            'INVALID_REPORT_PAYLOAD',
            'El reporte final estructurado de Etapa 7 es obligatorio.'
          );
        }

        const reportObj = rawReport as Record<string, unknown>;
        const hasAnyReportContent =
          sanitizeEmailStringArray(reportObj.detectedStrengths).length > 0 ||
          sanitizeEmailStringArray(reportObj.stageTwoSkills).length > 0 ||
          sanitizeEmailStringArray(reportObj.chosenActions).length > 0 ||
          sanitizeEmailStringArray(reportObj.stageSixLearnings).length > 0 ||
          sanitizeEmailStringArray(reportObj.recommendationsForAutonomy).length >
            0;
        if (!hasAnyReportContent) {
          throw new RbacPolicyError(
            400,
            'INVALID_REPORT_PAYLOAD',
            'El reporte final de Etapa 7 debe contener al menos una sección válida.'
          );
        }

        if (actor.role === 'leader') {
          const authEmail = normalizeEmail(session.userEmail);
          if (incomingLeaderId && incomingLeaderId !== actor.userId) {
            throw new RbacPolicyError(
              403,
              'FORBIDDEN_IDENTITY_MISMATCH',
              'Un líder solo puede solicitar el reporte de su propio proceso.'
            );
          }
          if (
            (incomingTo && incomingTo !== authEmail) ||
            (incomingEmail && incomingEmail !== authEmail) ||
            (incomingLeaderEmail && incomingLeaderEmail !== authEmail)
          ) {
            throw new RbacPolicyError(
              403,
              'FORBIDDEN_RECIPIENT_MISMATCH',
              'Solo puedes recibir el reporte en tu propio correo autenticado.'
            );
          }
          if (incomingCompanyId && incomingCompanyId !== actor.companyId) {
            throw new RbacPolicyError(
              403,
              'FORBIDDEN_CROSS_COMPANY',
              'No está permitido enviar reportes en nombre de otra empresa.'
            );
          }

          const dbCompanyName = await lookupCompanyNameTx(tx, actor.companyId);
          if (
            incomingCompanyName &&
            incomingCompanyName.toLowerCase() !== dbCompanyName.toLowerCase()
          ) {
            throw new RbacPolicyError(
              403,
              'FORBIDDEN_COMPANY_MISMATCH',
              'La empresa indicada no coincide con tu empresa autenticada.'
            );
          }

          return {
            actor,
            session,
            emailType,
            targetRecipientEmail: authEmail,
            targetLeaderId: actor.userId,
            targetLeaderEmail: authEmail,
            targetLeaderName: session.userName,
            targetCompanyId: actor.companyId,
            targetCompanyName: dbCompanyName,
            targetLeaderPosition: 'Líder Operativo',
            targetLeaderArea: 'Operaciones',
            targetLeaderWhatsapp: 'No registrado',
            rawBody,
          };
        }

        // Actor admin en stage7_final_report: validar usuario líder activo y empresa en Supabase V2
        const targetRow = await lookupTargetLeaderInDbTx(tx, {
          leaderId: incomingLeaderId,
          leaderEmail: incomingLeaderEmail || incomingTo || incomingEmail,
        });

        const officialEmail = normalizeEmail(targetRow.email);
        if (
          (incomingTo && incomingTo !== officialEmail) ||
          (incomingEmail && incomingEmail !== officialEmail) ||
          (incomingLeaderEmail && incomingLeaderEmail !== officialEmail)
        ) {
          throw new RbacPolicyError(
            403,
            'FORBIDDEN_RECIPIENT_MISMATCH',
            'El destinatario no coincide con el correo registrado del líder en Supabase V2.'
          );
        }
        if (incomingCompanyId && incomingCompanyId !== targetRow.company_id) {
          throw new RbacPolicyError(
            403,
            'FORBIDDEN_CROSS_COMPANY',
            'La empresa indicada no corresponde al líder del proceso.'
          );
        }
        if (
          incomingCompanyName &&
          incomingCompanyName.toLowerCase() !==
            targetRow.company_name.toLowerCase()
        ) {
          throw new RbacPolicyError(
            403,
            'FORBIDDEN_COMPANY_MISMATCH',
            'El nombre de empresa no coincide con el registro del líder en Supabase V2.'
          );
        }

        return {
          actor,
          session,
          emailType,
          targetRecipientEmail: officialEmail,
          targetLeaderId: targetRow.id,
          targetLeaderEmail: officialEmail,
          targetLeaderName: targetRow.name,
          targetCompanyId: targetRow.company_id,
          targetCompanyName: targetRow.company_name,
          targetLeaderPosition: targetRow.position || 'Líder Operativo',
          targetLeaderArea: targetRow.area || 'Operaciones',
          targetLeaderWhatsapp: targetRow.whatsapp || 'No registrado',
          rawBody,
        };
      }

      // 3. SEGUIMIENTO ETAPA 5 (stage5_48h, stage5_5d, stage5_inactivity_admin) - exclusivo Admin
      if (emailType === 'stage5_inactivity_admin') {
        if (
          (incomingTo && incomingTo !== ADMIN_OFFICIAL_EMAIL) ||
          (incomingEmail && incomingEmail !== ADMIN_OFFICIAL_EMAIL)
        ) {
          throw new RbacPolicyError(
            403,
            'FORBIDDEN_ARBITRARY_RECIPIENT',
            'La alerta de inactividad Día 8 debe enviarse exclusivamente a hola@lidacta.com.'
          );
        }
      }

      validateStageTimingIfProvided({ emailType, rawBody, now });

      const lookupEmailForStage5 =
        emailType === 'stage5_inactivity_admin'
          ? incomingLeaderEmail
          : incomingLeaderEmail || incomingTo || incomingEmail;

      const targetRow = await lookupTargetLeaderInDbTx(tx, {
        leaderId: incomingLeaderId,
        leaderEmail: lookupEmailForStage5,
      });

      const officialEmail = normalizeEmail(targetRow.email);
      if (emailType === 'stage5_48h' || emailType === 'stage5_5d') {
        if (
          (incomingTo && incomingTo !== officialEmail) ||
          (incomingEmail && incomingEmail !== officialEmail) ||
          (incomingLeaderEmail && incomingLeaderEmail !== officialEmail)
        ) {
          throw new RbacPolicyError(
            403,
            'FORBIDDEN_RECIPIENT_MISMATCH',
            'El destinatario no coincide con el correo del líder en Supabase V2.'
          );
        }
      } else if (
        incomingLeaderEmail &&
        incomingLeaderEmail !== officialEmail
      ) {
        throw new RbacPolicyError(
          403,
          'FORBIDDEN_IDENTITY_MISMATCH',
          'El correo del líder no coincide con el usuario en Supabase V2.'
        );
      }

      if (incomingCompanyId && incomingCompanyId !== targetRow.company_id) {
        throw new RbacPolicyError(
          403,
          'FORBIDDEN_CROSS_COMPANY',
          'La empresa indicada no corresponde al líder de la sesión.'
        );
      }
      if (
        incomingCompanyName &&
        incomingCompanyName.toLowerCase() !==
          targetRow.company_name.toLowerCase()
      ) {
        throw new RbacPolicyError(
          403,
          'FORBIDDEN_COMPANY_MISMATCH',
          'El nombre de empresa no coincide con el registro de Supabase V2.'
        );
      }

      return {
        actor,
        session,
        emailType,
        targetRecipientEmail:
          emailType === 'stage5_inactivity_admin'
            ? ADMIN_OFFICIAL_EMAIL
            : officialEmail,
        targetLeaderId: targetRow.id,
        targetLeaderEmail: officialEmail,
        targetLeaderName: targetRow.name,
        targetCompanyId: targetRow.company_id,
        targetCompanyName: targetRow.company_name,
        targetLeaderPosition: targetRow.position || 'Líder Operativo',
        targetLeaderArea: targetRow.area || 'Operaciones',
        targetLeaderWhatsapp: targetRow.whatsapp || 'No registrado',
        rawBody,
      };
    },
    params.dbOverride,
    env
  );
}

export {
  applyLegacySafeCorsHeaders,
  parseLegacyJsonBody,
  sendLegacySecurityError,
  type LegacyHttpRequest,
  type LegacyHttpResponse,
};
