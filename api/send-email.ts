import { Resend } from 'resend';
import {
  applyLegacySafeCorsHeaders,
  authorizeAndResolveSendEmailRequest,
  escapeHtml,
  parseLegacyJsonBody,
  sanitizeEmailStringArray,
  sanitizeEmailTextField,
  sendLegacySecurityError,
  type LegacyHttpRequest,
  type LegacyHttpResponse,
} from './_db/emailSecurity.js';
import { buildStage5EmailContent } from './_db/stage5EmailTemplates.js';
import type { DbQueryExecutor } from './_db/types.js';

// Self-contained constants & QA isolation guard to avoid ERR_MODULE_NOT_FOUND in Vercel Node ESM runtime
const INSUFFICIENT_STRENGTHS_MESSAGE =
  'No se cuenta con evidencia suficiente en este proceso para identificar fortalezas observables específicas.';

const QA_LEADER_ID = 'user_qa_leader';
const QA_LEADER_EMAIL = 'laura.qa@prueba-lidacta.local';
const QA_EMAIL_DOMAIN = '@prueba-lidacta.local';
const QA_SESSION_ID_PREFIX = 'ment_qa_';
const QA_LEADER_NAME = 'Laura Méndez (Líder QA)';

function isQaRequestPayload(payload: any): { isQa: boolean; reason?: string } {
  if (!payload || typeof payload !== 'object') {
    return { isQa: false };
  }

  if (payload.isTestSession === true || payload.isTestSession === 'true') {
    return { isQa: true, reason: 'isTestSession' };
  }

  const candidateIds = [
    payload.leaderId,
    payload.userId,
    payload.mentorRequestDetails?.leaderId,
  ];
  if (
    candidateIds.some(
      (id) => typeof id === 'string' && id.trim() === QA_LEADER_ID
    )
  ) {
    return { isQa: true, reason: 'QA_TEST_LEADER_ID' };
  }

  const candidateSessionIds = [
    payload.sessionId,
    payload.mentorshipId,
    payload.caseId,
    payload.mentorRequestDetails?.sessionId,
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
    payload.leaderEmail,
    payload.email,
    payload.to,
    payload.mentorRequestDetails?.leaderEmail,
  ];
  for (const rawEmail of candidateEmails) {
    if (typeof rawEmail === 'string') {
      const normalized = rawEmail.trim().toLowerCase();
      if (normalized === QA_LEADER_EMAIL || normalized.endsWith(QA_EMAIL_DOMAIN)) {
        return { isQa: true, reason: 'qa_email' };
      }
    }
  }

  const candidateNames = [
    payload.leaderName,
    payload.name,
    payload.mentorRequestDetails?.leaderName,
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

function toSafeErrorString(err: unknown, fallback: string): string {
  if (!err) return fallback;
  if (typeof err === 'string') {
    const trimmed = err.trim();
    return trimmed && trimmed !== '[object Object]' ? trimmed : fallback;
  }
  if (typeof err === 'object') {
    const obj = err as Record<string, any>;
    if (typeof obj.message === 'string' && obj.message.trim()) {
      return obj.message.trim();
    }
    if (typeof obj.error === 'string' && obj.error.trim()) {
      return obj.error.trim();
    }
    if (obj.error && typeof obj.error === 'object') {
      return toSafeErrorString(obj.error, fallback);
    }
    if (typeof obj.name === 'string' && obj.name.trim()) {
      return obj.name.trim();
    }
    try {
      const serialized = JSON.stringify(err);
      return serialized && serialized !== '{}' ? serialized : fallback;
    } catch {
      return fallback;
    }
  }
  return String(err);
}

export const maxDuration = 60; // 60 segundos de timeout

function resolveSendEmailCompanyName(
  companyName?: unknown,
  bodyCompanyName?: unknown
): string {
  const primary = typeof companyName === 'string' ? companyName.trim() : '';
  if (
    primary &&
    primary !== 'Empresa Sin especificar' &&
    primary !== 'Empresa no resuelta'
  ) {
    return primary;
  }
  const secondary =
    typeof bodyCompanyName === 'string' ? bodyCompanyName.trim() : '';
  if (
    secondary &&
    secondary !== 'Empresa Sin especificar' &&
    secondary !== 'Empresa no resuelta'
  ) {
    return secondary;
  }
  return 'Empresa';
}

export { resolveSendEmailCompanyName };

export interface SendEmailHandlerRuntimeDeps {
  dbOverride?: DbQueryExecutor;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}

// Vercel Serverless Function for /api/send-email
export default async function handler(
  req: LegacyHttpRequest,
  res: LegacyHttpResponse,
  runtimeDeps?: SendEmailHandlerRuntimeDeps
) {
  const env = runtimeDeps?.env ?? process.env;
  const now = runtimeDeps?.now ?? new Date();

  applyLegacySafeCorsHeaders(req, res, 'POST,OPTIONS', env);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({
      success: false,
      error: 'METHOD_NOT_ALLOWED',
      message: 'Método no permitido. Utiliza POST.',
    });
  }

  try {
    const body = parseLegacyJsonBody(req.body);

    const qaCheck = isQaRequestPayload(body);
    if (qaCheck.isQa) {
      console.warn(
        `[API /api/send-email] 🛡️ Envío bloqueado por aislamiento QA (${qaCheck.reason}).`
      );
      return res.status(403).json({
        success: false,
        blockedByQa: true,
        message:
          'Envío bloqueado por aislamiento de sesiones QA: no se envían correos reales.',
        error: 'Envío bloqueado por aislamiento de sesiones QA.',
      });
    }

    const validated = await authorizeAndResolveSendEmailRequest({
      req,
      rawBody: body,
      dbOverride: runtimeDeps?.dbOverride,
      env,
      now,
    });

    const targetEmail = validated.targetRecipientEmail;
    const type = validated.emailType;
    const recipientName = sanitizeEmailTextField(
      validated.targetLeaderName || 'Líder',
      150
    );
    const compName = resolveSendEmailCompanyName(validated.targetCompanyName);
    const targetLeaderEmail = validated.targetLeaderEmail;
    const leaderPosition = sanitizeEmailTextField(
      body.leaderPosition ?? validated.targetLeaderPosition ?? 'Líder Operativo',
      150
    );
    const leaderArea = sanitizeEmailTextField(
      body.leaderArea ?? validated.targetLeaderArea ?? 'Operaciones',
      150
    );
    const leaderWhatsapp = sanitizeEmailTextField(
      body.leaderWhatsapp ??
        body.whatsapp ??
        validated.targetLeaderWhatsapp ??
        'No registrado',
      60
    );

    const resendApiKey = env.RESEND_API_KEY;
    const fromEmail =
      process.env.RESEND_FROM_EMAIL || 'Lidacta <notificaciones@taniapadierna.com>';
    const effectiveFromEmail =
      env.RESEND_FROM_EMAIL || fromEmail;
    const replyToEmail = env.RESEND_REPLY_TO || 'hola@lidacta.com';
    const isProductionEnv =
      env.NODE_ENV === 'production' || env.VERCEL_ENV === 'production';

    if (!resendApiKey || !resendApiKey.trim()) {
      if (isProductionEnv) {
        return res.status(503).json({
          success: false,
          simulated: false,
          realSent: false,
          error: 'EMAIL_SERVICE_UNAVAILABLE',
          message:
            'El servicio de correo transaccional no está disponible en producción (RESEND_API_KEY no configurada).',
        });
      }

      console.warn(
        '[API /api/send-email] ⚠️ RESEND_API_KEY no configurada. Simulando despacho exitoso en entorno no productivo.'
      );
      return res.status(200).json({
        success: true,
        emailId: `sim_${now.getTime()}`,
        id: `sim_${now.getTime()}`,
        simulated: true,
        realSent: false,
        message:
          'Correo simulado exitosamente en entorno no productivo (RESEND_API_KEY no configurada).',
      });
    }

    const challengeTitle = sanitizeEmailTextField(
      body.challengeTitle || 'Desafío de Liderazgo en Acción',
      300
    );
    const plan =
      body.actionPlan &&
      typeof body.actionPlan === 'object' &&
      !Array.isArray(body.actionPlan)
        ? (body.actionPlan as Record<string, unknown>)
        : {};
    const actionWhat = sanitizeEmailTextField(
      plan.what ?? body.actionWhat ?? 'Conversación 1 a 1 de alineación operativa',
      500
    );
    const actionWhen = sanitizeEmailTextField(
      plan.when ?? body.actionWhen ?? 'Esta semana',
      250
    );
    const actionWithWhom = sanitizeEmailTextField(
      plan.withWhom ?? body.actionWithWhom ?? 'Equipo / Colaborador',
      250
    );
    const actionHow = sanitizeEmailTextField(
      plan.how ?? body.actionHow ?? '',
      500
    );
    const actionCare = sanitizeEmailTextField(
      plan.careReminders ??
        body.careReminders ??
        'Escucha activa y foco en hechos observables',
      500
    );
    const lastActiveFormatted = sanitizeEmailTextField(
      body.lastActiveFormatted ||
        body.lastActiveAt ||
        now.toLocaleDateString('es-MX', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        }),
      120
    );

    const rawReportData = body.report || body.finalFeedbackReport || {};
    const reportData =
      rawReportData &&
      typeof rawReportData === 'object' &&
      !Array.isArray(rawReportData)
        ? (rawReportData as Record<string, unknown>)
        : {};
    const detectedStrengths = sanitizeEmailStringArray(
      reportData.detectedStrengths,
      10,
      500
    );
    const stageTwoSkills = sanitizeEmailStringArray(
      reportData.stageTwoSkills,
      10,
      500
    );
    const chosenActions = sanitizeEmailStringArray(
      reportData.chosenActions,
      10,
      500
    );
    const stageSixLearnings = sanitizeEmailStringArray(
      reportData.stageSixLearnings,
      10,
      500
    );
    const recommendationsForAutonomy = sanitizeEmailStringArray(
      reportData.recommendationsForAutonomy,
      10,
      500
    );

    let defaultHtml: string;
    let defaultText: string;
    let finalSubject: string;

    // 0. CORREO DEL REPORTE FINAL DE RETROALIMENTACIÓN DE LIDERAZGO Y AUTONOMÍA (ETAPA 7)
    if (type === 'stage7_final_report') {
      finalSubject = `Tu Reporte de Retroalimentación de Liderazgo y Autonomía - Lidacta: ${recipientName}`;

      const renderList = (items: string[], emptyText: string) => {
        if (!items || items.length === 0) {
          return `<p style="font-size: 13px; color: #7A6F85; font-style: italic; margin: 0;">${escapeHtml(emptyText)}</p>`;
        }
        return `<ul style="margin: 0; padding-left: 20px; font-size: 13px; line-height: 1.6; color: #4A3F55;">
          ${items.map((it) => `<li style="margin-bottom: 6px;">${escapeHtml(it)}</li>`).join('')}
        </ul>`;
      };

      const renderTextList = (items: string[], emptyText: string) => {
        if (!items || items.length === 0) return `  - ${emptyText}\n`;
        return items.map((it) => `  • ${it}\n`).join('');
      };

      const safeRecommendations =
        recommendationsForAutonomy.length > 0
          ? recommendationsForAutonomy
          : [
              'Practicar la retroalimentación continua basada en hechos.',
              'Mantener el hábito de analizar el contexto antes de reaccionar.',
            ];

      defaultHtml = `<!DOCTYPE html>
<html lang="es">
<head><meta charset="utf-8"><title>${escapeHtml(finalSubject)}</title></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #F8F6F4; margin: 0; padding: 24px; color: #2D1B4E;">
  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 640px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(45, 27, 78, 0.08); border: 1px solid #EADBCE;">
    <tr>
      <td style="background-color: #2D1B4E; padding: 32px 24px; text-align: center;">
        <h1 style="color: #FFF7EF; font-size: 24px; margin: 0 0 8px 0; font-weight: 800; letter-spacing: 0.5px;">LIDACTA</h1>
        <p style="color: #F7B538; font-size: 13px; margin: 0; font-weight: 700; text-transform: uppercase; letter-spacing: 1px;">Reporte de Cierre · Etapa 7: Cierre y Retroalimentación</p>
      </td>
    </tr>
    <tr>
      <td style="padding: 32px 28px;">
        <span style="display: inline-block; padding: 4px 12px; background-color: #E2F7E1; color: #246B2A; border-radius: 20px; font-size: 11px; font-weight: 800; text-transform: uppercase; margin-bottom: 12px;">✓ Proceso Concluido Exitosamente</span>
        <h2 style="font-size: 20px; color: #2D1B4E; margin: 0 0 12px 0;">¡Felicidades, ${escapeHtml(recipientName)}!</h2>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 14px 0;">
          Has concluido satisfactoriamente las siete etapas de acompañamiento de liderazgo en Lidacta para tu desafío: <strong>"${escapeHtml(challengeTitle)}"</strong>.
        </p>
        <p style="font-size: 13px; line-height: 1.6; color: #4A3F55; margin: 0 0 24px 0;">
          A continuación tienes el <strong>Reporte de Retroalimentación de Liderazgo y Autonomía</strong> generado a partir de tu proceso, tus reflexiones y las acciones que llevaste a la práctica:
        </p>

        <div style="background-color: #FFF7EF; border: 1px solid #EADBCE; border-left: 4px solid #F7B538; padding: 18px 20px; border-radius: 10px; margin: 0 0 18px 0;">
          <h4 style="font-size: 13px; font-weight: 800; color: #2D1B4E; margin: 0 0 10px 0; text-transform: uppercase; letter-spacing: 0.5px;">🌟 Fortalezas detectadas en el líder</h4>
          ${renderList(detectedStrengths.slice(0, 4), INSUFFICIENT_STRENGTHS_MESSAGE)}
        </div>

        <div style="background-color: #FFF3ED; border: 1px solid #FFD3BF; border-left: 4px solid #BF3A1B; padding: 18px 20px; border-radius: 10px; margin: 0 0 18px 0;">
          <h4 style="font-size: 13px; font-weight: 800; color: #BF3A1B; margin: 0 0 10px 0; text-transform: uppercase; letter-spacing: 0.5px;">🎯 Habilidades que necesitas fortalecer y evidencias de progreso</h4>
          ${renderList(stageTwoSkills, 'Comunicación Asertiva y Firmeza Empática.')}
        </div>

        <div style="background-color: #F8F6F4; border: 1px solid #EADBCE; border-left: 4px solid #2D1B4E; padding: 18px 20px; border-radius: 10px; margin: 0 0 18px 0;">
          <h4 style="font-size: 13px; font-weight: 800; color: #2D1B4E; margin: 0 0 10px 0; text-transform: uppercase; letter-spacing: 0.5px;">⚡ Acciones que eligió el líder (Etapa 5)</h4>
          ${renderList(chosenActions, 'Plan de acción acordado y ejecutado en el entorno real.')}
        </div>

        <div style="background-color: #FFF7EF; border: 1px solid #EADBCE; border-left: 4px solid #F7B538; padding: 18px 20px; border-radius: 10px; margin: 0 0 18px 0;">
          <h4 style="font-size: 13px; font-weight: 800; color: #2D1B4E; margin: 0 0 10px 0; text-transform: uppercase; letter-spacing: 0.5px;">💡 Aprendizajes y reflexiones (Etapa 6)</h4>
          ${renderList(stageSixLearnings, 'Identificación de aprendizajes clave y ajustes futuros.')}
        </div>

        <div style="background-color: #2D1B4E; color: #FFF7EF; padding: 20px; border-radius: 12px; margin: 0 0 24px 0;">
          <h4 style="font-size: 13px; font-weight: 800; color: #F7B538; margin: 0 0 10px 0; text-transform: uppercase; letter-spacing: 0.5px;">🚀 Recomendaciones para el fortalecimiento de tu autonomía</h4>
          <ul style="margin: 0; padding-left: 20px; font-size: 13px; line-height: 1.6; color: #FFF7EF;">
            ${safeRecommendations
              .map((rec) => `<li style="margin-bottom: 6px;">${escapeHtml(rec)}</li>`)
              .join('')}
          </ul>
        </div>

        <div style="background-color: #F8F6F4; border-left: 4px solid #F7B538; padding: 14px 18px; border-radius: 8px; margin: 0 0 24px 0;">
          <p style="font-size: 13px; line-height: 1.6; color: #2D1B4E; margin: 0; font-style: italic;">
            "El liderazgo en acción es un proceso continuo. Cada conversación intencional, acuerdo claro y reflexión honesta fortalece tu autonomía e incrementa el impacto positivo en tu equipo."
          </p>
        </div>

        <div style="border-top: 1px solid #EADBCE; padding-top: 16px; margin-top: 20px;">
          <p style="font-size: 14px; font-weight: 800; color: #2D1B4E; margin: 0 0 4px 0;">Lidacta</p>
          <p style="font-size: 12px; color: #BF3A1B; margin: 0 0 2px 0; font-weight: 600;">Desarrollo de Liderazgo en Acción · ${escapeHtml(compName)}</p>
          <p style="font-size: 11px; color: #4A3F55; margin: 0;">Contacto: <a href="mailto:${escapeHtml(replyToEmail)}" style="color: #BF3A1B; text-decoration: none;">${escapeHtml(replyToEmail)}</a></p>
        </div>
      </td>
    </tr>
    <tr>
      <td style="background-color: #FFF7EF; padding: 18px 24px; text-align: center; border-top: 1px solid #EADBCE;">
        <p style="font-size: 11px; color: #4A3F55; margin: 0;">🔒 Documento confidencial de desarrollo de liderazgo · Lidacta © ${now.getFullYear()}</p>
      </td>
    </tr>
  </table>
</body>
</html>`;

      defaultText =
        `¡Felicidades, ${recipientName}!\n\nHas concluido satisfactoriamente las siete etapas de acompañamiento en Lidacta para tu desafío: "${challengeTitle}".\n\nA continuación compartimos tu Reporte de Retroalimentación de Liderazgo y Autonomía:\n\n` +
        `1. FORTALEZAS DETECTADAS EN EL LÍDER:\n${renderTextList(detectedStrengths.slice(0, 4), INSUFFICIENT_STRENGTHS_MESSAGE)}\n` +
        `2. HABILIDADES CLAVE PUESTAS EN JUEGO (ETAPA 2):\n${renderTextList(stageTwoSkills, 'Comunicación Asertiva, Retroalimentación Basada en Hechos.')}\n` +
        `3. ACCIONES QUE ELIGIÓ EL LÍDER (ETAPA 5):\n${renderTextList(chosenActions, 'Plan de acción acordado y ejecutado en el entorno real.')}\n` +
        `4. APRENDIZAJES Y REFLEXIONES (ETAPA 6):\n${renderTextList(stageSixLearnings, 'Identificación de aprendizajes clave y ajustes futuros.')}\n` +
        `5. RECOMENDACIONES PARA EL FORTALECIMIENTO DE TU AUTONOMÍA:\n${renderTextList(recommendationsForAutonomy, 'Practicar la retroalimentación continua basada en hechos.')}\n\n` +
        `"El liderazgo en acción es un proceso continuo. Cada conversación intencional, acuerdo claro y reflexión honesta fortalece tu autonomía e incrementa el impacto positivo en tu equipo."\n\n` +
        `Lidacta · Desarrollo de Liderazgo en Acción · ${compName}\nResponder a: ${replyToEmail}`;

    // 1. CORREO DE ACOMPAÑAMIENTO EN ETAPA 5 (A LAS 48 HORAS), 2. 5 DÍAS, 3. ALERTA DÍA 8
    } else if (
      type === 'stage5_48h' ||
      type === 'stage5_5d' ||
      type === 'stage5_inactivity_admin'
    ) {
      const renderedStage5 = buildStage5EmailContent({
        type,
        recipientName,
        companyName: compName,
        leaderEmail: targetLeaderEmail,
        leaderPosition,
        leaderArea,
        leaderWhatsapp,
        challengeTitle,
        actionPlan: {
          what: actionWhat,
          when: actionWhen,
          withWhom: actionWithWhom,
          how: actionHow,
          careReminders: actionCare,
        },
        lastActiveFormatted,
        replyToEmail,
        now,
      });
      finalSubject = renderedStage5.subject;
      defaultHtml = renderedStage5.html;
      defaultText = renderedStage5.text;

    // 4. ALERTA DE LÍMITE TERAPÉUTICO (A LA ADMINISTRADORA: hola@lidacta.com)
    } else {
      finalSubject = '[ALERTA LIDACTA] Detección de Caso con Naturaleza Terapéutica';
      const stageNameText = sanitizeEmailTextField(
        body.stageName ||
          (body.currentStage ? `Etapa ${body.currentStage}` : 'Etapa 1'),
        100
      );
      const dateTimeText = sanitizeEmailTextField(
        body.dateTimeFormatted ||
          body.timestamp ||
          now.toLocaleString('es-MX', {
            day: '2-digit',
            month: 'long',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          }),
        120
      );
      const contextSummary = sanitizeEmailTextField(
        body.contextSummary ||
          body.reason ||
          body.summary ||
          'El líder ha abordado temas de índole terapéutica, diagnósticos psicológicos o crisis emocionales personales que exceden el alcance del desarrollo de liderazgo laboral.',
        2000
      );

      defaultHtml = `<!DOCTYPE html>
<html lang="es">
<head><meta charset="utf-8"><title>${escapeHtml(finalSubject)}</title></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #F8F6F4; margin: 0; padding: 24px; color: #2D1B4E;">
  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(45, 27, 78, 0.08); border: 2px solid #842029;">
    <tr>
      <td style="background-color: #2D1B4E; padding: 32px 24px; text-align: center;">
        <h1 style="color: #FFF7EF; font-size: 24px; margin: 0 0 8px 0; font-weight: 800;">LIDACTA</h1>
        <p style="color: #F7B538; font-size: 13px; margin: 0; font-weight: 700; text-transform: uppercase;">Alerta de Límite Terapéutico · Monitoreo Ético</p>
      </td>
    </tr>
    <tr>
      <td style="padding: 32px 28px;">
        <span style="display: inline-block; padding: 4px 12px; background-color: #F8D7DA; color: #842029; border-radius: 20px; font-size: 11px; font-weight: 800; text-transform: uppercase; margin-bottom: 12px;">🚨 Límite Terapéutico Detectado</span>
        <h2 style="font-size: 20px; color: #2D1B4E; margin: 0 0 16px 0;">Estimada Tania:</h2>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 16px 0;">
          El sistema de supervisión de Lidacta ha detectado una consulta o intervención de un líder que aborda temas de <strong>naturaleza terapéutica, diagnósticos psicológicos o crisis emocionales personales</strong>, excediendo los límites metodológicos de mentoría laboral:
        </p>

        <div style="background-color: #FFF7EF; border: 1px solid #EADBCE; padding: 20px; border-radius: 12px; margin: 0 0 20px 0;">
          <h4 style="font-size: 13px; font-weight: 800; color: #2D1B4E; margin: 0 0 12px 0; text-transform: uppercase; border-bottom: 1px solid #EADBCE; padding-bottom: 6px;">📋 Datos del Caso Detectado:</h4>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>Nombre del Líder:</strong> <span style="color: #2D1B4E; font-weight: 700;">${escapeHtml(recipientName)}</span></p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>Empresa:</strong> <span style="color: #2D1B4E; font-weight: 700;">${escapeHtml(compName)}</span></p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>Fecha/Hora:</strong> <span style="color: #2D1B4E; font-weight: 700;">${escapeHtml(dateTimeText)}</span></p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>Etapa actual:</strong> <span style="background-color: #FFD3BF; color: #BF3A1B; padding: 2px 8px; border-radius: 6px; font-weight: 700;">${escapeHtml(stageNameText)}</span></p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0;">• <strong>Correo del Líder:</strong> <a href="mailto:${escapeHtml(targetLeaderEmail)}" style="color: #BF3A1B;">${escapeHtml(targetLeaderEmail)}</a></p>
        </div>

        <div style="background-color: #F8F6F4; border-left: 4px solid #842029; padding: 16px; border-radius: 8px; margin: 0 0 20px 0;">
          <h4 style="font-size: 13px; font-weight: 800; color: #842029; margin: 0 0 8px 0; text-transform: uppercase;">⚠️ Resumen Contextual de la Situación Detectada:</h4>
          <p style="font-size: 13px; color: #2D1B4E; margin: 0; line-height: 1.6; font-style: italic;">
            "${escapeHtml(contextSummary)}"
          </p>
        </div>

        <div style="background-color: #E2F7E1; border: 1px solid #A3D9A5; padding: 14px 18px; border-radius: 10px; margin: 0 0 20px 0;">
          <p style="font-size: 12px; color: #1E4620; margin: 0; line-height: 1.5;">
            <strong>✓ Protocolo de Contención Aplicado:</strong> Lidacta respondió con calidez y respeto, derivando amablemente al líder hacia profesionales de la salud mental o al área de Recursos Humanos/PAE, manteniendo el flujo sin bloquear la interfaz.
          </p>
        </div>

        <div style="border-top: 1px solid #EADBCE; padding-top: 16px; margin-top: 20px;">
          <p style="font-size: 14px; font-weight: 800; color: #2D1B4E; margin: 0 0 4px 0;">Lidacta</p>
          <p style="font-size: 12px; color: #BF3A1B; margin: 0; font-weight: 600;">Protocolo Ético de Supervisión y Límites de Rol</p>
        </div>
      </td>
    </tr>
    <tr>
      <td style="background-color: #FFF7EF; padding: 18px 24px; text-align: center; border-top: 1px solid #EADBCE;">
        <p style="font-size: 11px; color: #4A3F55; margin: 0;">Alerta confidencial para la administradora · hola@lidacta.com</p>
      </td>
    </tr>
  </table>
</body>
</html>`;
      defaultText = `[ALERTA LIDACTA] Detección de Caso con Naturaleza Terapéutica\n\nEstimada Tania:\n\nEl sistema de Lidacta ha detectado una consulta o intervención con naturaleza terapéutica, diagnósticos psicológicos o crisis emocionales personales.\n\n📋 DATOS DEL CASO:\n• Nombre del Líder: ${recipientName}\n• Empresa: ${compName}\n• Fecha/Hora: ${dateTimeText}\n• Etapa actual: ${stageNameText}\n• Correo del Líder: ${targetLeaderEmail}\n\n⚠️ RESUMEN CONTEXTUAL DE LA SITUACIÓN DETECTADA:\n"${contextSummary}"\n\n✓ Protocolo aplicado: Lidacta respondió amablemente orientando al líder hacia un profesional de la salud mental adecuado o al programa de bienestar de su empresa, continuando el flujo sin bloquear la interfaz.\n\nAtentamente,\nSistema de Supervisión Ética Lidacta`;
    }

    const resend = new Resend(resendApiKey.trim());
    const resendResult = await resend.emails.send({
      from: effectiveFromEmail,
      to: [targetEmail],
      replyTo: replyToEmail,
      subject: finalSubject,
      html: defaultHtml,
      text: defaultText,
    });

    if (resendResult.error) {
      const resendErrorText = toSafeErrorString(
        resendResult.error,
        'Error al enviar correo con Resend'
      );
      console.error(
        '[API /api/send-email] ❌ Resend respondió con error:',
        resendResult.error
      );
      return res.status(500).json({
        success: false,
        error: resendErrorText,
        details: resendResult.error,
        message: `Fallo al enviar correo a ${targetEmail}: ${resendErrorText}`,
      });
    }

    return res.status(200).json({
      success: true,
      emailId: resendResult.data?.id,
      id: resendResult.data?.id,
      realSent: true,
      message: 'Correo enviado exitosamente vía Resend API',
    });
  } catch (error: any) {
    if (sendLegacySecurityError(res, error)) {
      return;
    }
    const safeErrorText = toSafeErrorString(error, 'Error interno del servidor');
    console.error('[API /api/send-email] ❌ Excepción:', error);
    return res.status(500).json({
      success: false,
      error: safeErrorText,
      message: safeErrorText,
    });
  }
}
