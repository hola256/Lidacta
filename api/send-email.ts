import { Resend } from 'resend';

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
  if (candidateIds.some((id) => typeof id === 'string' && id.trim() === QA_LEADER_ID)) {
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
      (sid) => typeof sid === 'string' && sid.trim().startsWith(QA_SESSION_ID_PREFIX)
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
  if (candidateNames.some((n) => typeof n === 'string' && n.trim() === QA_LEADER_NAME)) {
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
    if (typeof obj.message === 'string' && obj.message.trim()) return obj.message.trim();
    if (typeof obj.error === 'string' && obj.error.trim()) return obj.error.trim();
    if (obj.error && typeof obj.error === 'object') return toSafeErrorString(obj.error, fallback);
    if (typeof obj.name === 'string' && obj.name.trim()) return obj.name.trim();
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

function resolveSendEmailCompanyName(companyName?: unknown, bodyCompanyName?: unknown): string {
  const primary = typeof companyName === 'string' ? companyName.trim() : '';
  if (primary && primary !== 'Empresa Sin especificar' && primary !== 'Empresa no resuelta') {
    return primary;
  }
  const secondary = typeof bodyCompanyName === 'string' ? bodyCompanyName.trim() : '';
  if (secondary && secondary !== 'Empresa Sin especificar' && secondary !== 'Empresa no resuelta') {
    return secondary;
  }
  return 'Empresa';
}

export { resolveSendEmailCompanyName };

// Vercel Serverless Function for /api/send-email
export default async function handler(req: any, res: any) {
  // CORS Configuration
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,DELETE,POST,PUT');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version'
  );

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({
      success: false,
      message: 'Método no permitido. Utiliza POST.',
    });
  }

  try {
    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {}
    }
    body = body || {};

    const qaCheck = isQaRequestPayload(body);
    if (qaCheck.isQa) {
      console.warn(`[API /api/send-email] 🛡️ Envío bloqueado por aislamiento QA (${qaCheck.reason}).`);
      return res.status(403).json({
        success: false,
        blockedByQa: true,
        message: 'Envío bloqueado por aislamiento de sesiones QA: no se envían correos reales.',
        error: 'Envío bloqueado por aislamiento de sesiones QA.',
      });
    }

    const { to, email, subject, html, text, type, name, role, companyName } = body;
    const targetEmail = (to || email || '').trim().toLowerCase();

    if (!targetEmail || !targetEmail.includes('@')) {
      return res.status(400).json({
        success: false,
        message: 'Destinatario de correo inválido o ausente.',
      });
    }

    const resendApiKey = process.env.RESEND_API_KEY;
    const fromEmail = process.env.RESEND_FROM_EMAIL || 'Lidacta <notificaciones@taniapadierna.com>';
    const replyToEmail = process.env.RESEND_REPLY_TO || 'hola@lidacta.com';

    console.log(`[API /api/send-email] 🚀 Despachando correo a ${targetEmail} (Tipo: "${type || 'standard'}", Asunto: "${subject || 'Notificación Lidacta'}")`);
    console.log(`[API /api/send-email] Remitente: ${fromEmail}, Reply-To: ${replyToEmail}`);

    if (!resendApiKey || !resendApiKey.trim()) {
      console.warn('[API /api/send-email] ⚠️ RESEND_API_KEY no configurada. Simulando despacho exitoso en entorno local/test.');
      return res.status(200).json({
        success: true,
        emailId: `sim_${Date.now()}`,
        id: `sim_${Date.now()}`,
        simulated: true,
        message: 'Correo simulado exitosamente (RESEND_API_KEY no configurada en este entorno).',
      });
    }

    const resend = new Resend(resendApiKey.trim());
    const recipientName = name || body.leaderName || 'Líder';
    const compName = resolveSendEmailCompanyName(companyName, body.companyName);
    const challengeTitle = body.challengeTitle || 'Desafío de Liderazgo en Acción';
    const plan = body.actionPlan || {};
    const actionWhat = plan.what || body.actionWhat || 'Conversación 1 a 1 de alineación operativa';
    const actionWhen = plan.when || body.actionWhen || 'Esta semana';
    const actionWithWhom = plan.withWhom || body.actionWithWhom || 'Equipo / Colaborador';
    const actionHow = plan.how || body.actionHow || '';
    const actionCare = plan.careReminders || body.careReminders || 'Escucha activa y foco en hechos observables';
    const lastActiveFormatted = body.lastActiveFormatted || body.lastActiveAt || new Date().toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const leaderPosition = body.leaderPosition || 'Líder Operativo';
    const leaderArea = body.leaderArea || 'Operaciones';
    const leaderWhatsapp = body.leaderWhatsapp || body.whatsapp || 'No registrado';
    const targetLeaderEmail = body.leaderEmail || targetEmail;

    const reportData = body.report || body.finalFeedbackReport || {};
    const detectedStrengths: string[] = Array.isArray(reportData.detectedStrengths) ? reportData.detectedStrengths : [];
    const stageTwoSkills: string[] = Array.isArray(reportData.stageTwoSkills) ? reportData.stageTwoSkills : [];
    const chosenActions: string[] = Array.isArray(reportData.chosenActions) ? reportData.chosenActions : [];
    const stageSixLearnings: string[] = Array.isArray(reportData.stageSixLearnings) ? reportData.stageSixLearnings : [];
    const recommendationsForAutonomy: string[] = Array.isArray(reportData.recommendationsForAutonomy) ? reportData.recommendationsForAutonomy : [];

    let defaultHtml: string;
    let defaultText: string;
    let finalSubject: string;

    // 0. CORREO DEL REPORTE FINAL DE RETROALIMENTACIÓN DE LIDERAZGO Y AUTONOMÍA (ETAPA 7)
    if (type === 'stage7_final_report') {
      finalSubject = subject || `Tu Reporte de Retroalimentación de Liderazgo y Autonomía - Lidacta: ${recipientName}`;

      const renderList = (items: string[], emptyText: string) => {
        if (!items || items.length === 0) {
          return `<p style="font-size: 13px; color: #7A6F85; font-style: italic; margin: 0;">${emptyText}</p>`;
        }
        return `<ul style="margin: 0; padding-left: 20px; font-size: 13px; line-height: 1.6; color: #4A3F55;">
          ${items.map((it) => `<li style="margin-bottom: 6px;">${it}</li>`).join('')}
        </ul>`;
      };

      const renderTextList = (items: string[], emptyText: string) => {
        if (!items || items.length === 0) return `  - ${emptyText}\n`;
        return items.map((it) => `  • ${it}\n`).join('');
      };

      defaultHtml = `<!DOCTYPE html>
<html lang="es">
<head><meta charset="utf-8"><title>${finalSubject}</title></head>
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
        <h2 style="font-size: 20px; color: #2D1B4E; margin: 0 0 12px 0;">¡Felicidades, ${recipientName}!</h2>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 14px 0;">
          Has concluido satisfactoriamente las siete etapas de acompañamiento de liderazgo en Lidacta para tu desafío: <strong>"${challengeTitle}"</strong>.
        </p>
        <p style="font-size: 13px; line-height: 1.6; color: #4A3F55; margin: 0 0 24px 0;">
          A continuación tienes el <strong>Reporte de Retroalimentación de Liderazgo y Autonomía</strong> generado a partir de tu proceso, tus reflexiones y las acciones que llevaste a la práctica:
        </p>

        <!-- 1. Fortalezas detectadas -->
        <div style="background-color: #FFF7EF; border: 1px solid #EADBCE; border-left: 4px solid #F7B538; padding: 18px 20px; border-radius: 10px; margin: 0 0 18px 0;">
          <h4 style="font-size: 13px; font-weight: 800; color: #2D1B4E; margin: 0 0 10px 0; text-transform: uppercase; letter-spacing: 0.5px;">🌟 Fortalezas detectadas en el líder</h4>
          ${renderList(detectedStrengths.slice(0, 4), INSUFFICIENT_STRENGTHS_MESSAGE)}
        </div>

        <!-- 2. Habilidades que necesitas fortalecer y evidencias de progreso -->
        <div style="background-color: #FFF3ED; border: 1px solid #FFD3BF; border-left: 4px solid #BF3A1B; padding: 18px 20px; border-radius: 10px; margin: 0 0 18px 0;">
          <h4 style="font-size: 13px; font-weight: 800; color: #BF3A1B; margin: 0 0 10px 0; text-transform: uppercase; letter-spacing: 0.5px;">🎯 Habilidades que necesitas fortalecer y evidencias de progreso</h4>
          ${renderList(stageTwoSkills, 'Comunicación Asertiva y Firmeza Empática.')}
        </div>

        <!-- 3. Acciones que eligió el líder (Etapa 5) -->
        <div style="background-color: #F8F6F4; border: 1px solid #EADBCE; border-left: 4px solid #2D1B4E; padding: 18px 20px; border-radius: 10px; margin: 0 0 18px 0;">
          <h4 style="font-size: 13px; font-weight: 800; color: #2D1B4E; margin: 0 0 10px 0; text-transform: uppercase; letter-spacing: 0.5px;">⚡ Acciones que eligió el líder (Etapa 5)</h4>
          ${renderList(chosenActions, 'Plan de acción acordado y ejecutado en el entorno real.')}
        </div>

        <!-- 4. Aprendizajes y reflexiones (Etapa 6) -->
        <div style="background-color: #FFF7EF; border: 1px solid #EADBCE; border-left: 4px solid #F7B538; padding: 18px 20px; border-radius: 10px; margin: 0 0 18px 0;">
          <h4 style="font-size: 13px; font-weight: 800; color: #2D1B4E; margin: 0 0 10px 0; text-transform: uppercase; letter-spacing: 0.5px;">💡 Aprendizajes y reflexiones (Etapa 6)</h4>
          ${renderList(stageSixLearnings, 'Identificación de aprendizajes clave y ajustes futuros.')}
        </div>

        <!-- 5. Recomendaciones para el fortalecimiento de la autonomía -->
        <div style="background-color: #2D1B4E; color: #FFF7EF; padding: 20px; border-radius: 12px; margin: 0 0 24px 0;">
          <h4 style="font-size: 13px; font-weight: 800; color: #F7B538; margin: 0 0 10px 0; text-transform: uppercase; letter-spacing: 0.5px;">🚀 Recomendaciones para el fortalecimiento de tu autonomía</h4>
          <ul style="margin: 0; padding-left: 20px; font-size: 13px; line-height: 1.6; color: #FFF7EF;">
            ${(recommendationsForAutonomy.length > 0 ? recommendationsForAutonomy : ['Practicar la retroalimentación continua basada en hechos.', 'Mantener el hábito de analizar el contexto antes de reaccionar.'])
              .map((rec) => `<li style="margin-bottom: 6px;">${rec}</li>`)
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
          <p style="font-size: 12px; color: #BF3A1B; margin: 0 0 2px 0; font-weight: 600;">Desarrollo de Liderazgo en Acción · ${compName}</p>
          <p style="font-size: 11px; color: #4A3F55; margin: 0;">Contacto: <a href="mailto:${replyToEmail}" style="color: #BF3A1B; text-decoration: none;">${replyToEmail}</a></p>
        </div>
      </td>
    </tr>
    <tr>
      <td style="background-color: #FFF7EF; padding: 18px 24px; text-align: center; border-top: 1px solid #EADBCE;">
        <p style="font-size: 11px; color: #4A3F55; margin: 0;">🔒 Documento confidencial de desarrollo de liderazgo · Lidacta © ${new Date().getFullYear()}</p>
      </td>
    </tr>
  </table>
</body>
</html>`;

      defaultText = `¡Felicidades, ${recipientName}!\n\nHas concluido satisfactoriamente las siete etapas de acompañamiento en Lidacta para tu desafío: "${challengeTitle}".\n\nA continuación compartimos tu Reporte de Retroalimentación de Liderazgo y Autonomía:\n\n` +
        `1. FORTALEZAS DETECTADAS EN EL LÍDER:\n${renderTextList(detectedStrengths.slice(0, 4), INSUFFICIENT_STRENGTHS_MESSAGE)}\n` +
        `2. HABILIDADES CLAVE PUESTAS EN JUEGO (ETAPA 2):\n${renderTextList(stageTwoSkills, 'Comunicación Asertiva, Retroalimentación Basada en Hechos.')}\n` +
        `3. ACCIONES QUE ELIGIÓ EL LÍDER (ETAPA 5):\n${renderTextList(chosenActions, 'Plan de acción acordado y ejecutado en el entorno real.')}\n` +
        `4. APRENDIZAJES Y REFLEXIONES (ETAPA 6):\n${renderTextList(stageSixLearnings, 'Identificación de aprendizajes clave y ajustes futuros.')}\n` +
        `5. RECOMENDACIONES PARA EL FORTALECIMIENTO DE TU AUTONOMÍA:\n${renderTextList(recommendationsForAutonomy, 'Practicar la retroalimentación continua basada en hechos.')}\n\n` +
        `"El liderazgo en acción es un proceso continuo. Cada conversación intencional, acuerdo claro y reflexión honesta fortalece tu autonomía e incrementa el impacto positivo en tu equipo."\n\n` +
        `Lidacta · Desarrollo de Liderazgo en Acción · ${compName}\nResponder a: ${replyToEmail}`;

    // 1. CORREO DE ACOMPAÑAMIENTO EN ETAPA 5 (A LAS 48 HORAS)
    } else if (type === 'stage5_48h') {
      finalSubject = subject || 'Apoyo continuo para revisar el primer paso de tu compromiso en Lidacta';
      defaultHtml = `<!DOCTYPE html>
<html lang="es">
<head><meta charset="utf-8"><title>${finalSubject}</title></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #F8F6F4; margin: 0; padding: 24px; color: #2D1B4E;">
  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(45, 27, 78, 0.08); border: 1px solid #EADBCE;">
    <tr>
      <td style="background-color: #2D1B4E; padding: 32px 24px; text-align: center;">
        <h1 style="color: #FFF7EF; font-size: 24px; margin: 0 0 8px 0; font-weight: 800;">LIDACTA</h1>
        <p style="color: #F7B538; font-size: 13px; margin: 0; font-weight: 600; text-transform: uppercase;">Acompañamiento Etapa 5 · Primeras 48 Horas</p>
      </td>
    </tr>
    <tr>
      <td style="padding: 32px 28px;">
        <span style="display: inline-block; padding: 4px 12px; background-color: #FFD3BF; color: #BF3A1B; border-radius: 20px; font-size: 11px; font-weight: 700; text-transform: uppercase; margin-bottom: 12px;">Apoyo Continuo Lidacta</span>
        <h2 style="font-size: 20px; color: #2D1B4E; margin: 0 0 16px 0;">¡Hola ${recipientName}!</h2>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 16px 0;">
          Han transcurrido <strong>48 horas</strong> desde que definiste tu plan de acción en Lidacta para tu desafío: <em>"${challengeTitle}"</em>.
        </p>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 20px 0;">
          Queremos recordarte que cuentas con este espacio para dar ese primer paso con tranquilidad, claridad y enfoque. Revisemos los puntos clave de tu compromiso:
        </p>
        <div style="background-color: #FFF7EF; border: 1px solid #EADBCE; padding: 20px; border-radius: 12px; margin: 0 0 24px 0;">
          <h4 style="font-size: 13px; font-weight: 800; color: #2D1B4E; margin: 0 0 12px 0; text-transform: uppercase;">📋 Ficha de tu Plan de Acción:</h4>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>¿Qué harás?:</strong> ${actionWhat}</p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>¿Cuándo?:</strong> ${actionWhen}</p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>¿Con quién?:</strong> ${actionWithWhom}</p>
          ${actionHow ? `<p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>¿Cómo?:</strong> ${actionHow}</p>` : ''}
          <p style="font-size: 13px; color: #4A3F55; margin: 0;">• <strong>Aspecto clave a cuidar:</strong> ${actionCare}</p>
        </div>
        <div style="background-color: #F8F6F4; border-left: 4px solid #F7B538; padding: 14px 18px; border-radius: 8px; margin: 0 0 24px 0;">
          <p style="font-size: 13px; line-height: 1.6; color: #2D1B4E; margin: 0; font-style: italic;">
            "Recuerda que el liderazgo efectivo se forja en las conversaciones reales del día a día. No busques una conversación perfecta; busca una conversación intencional, abierta y basada en hechos observables."
          </p>
        </div>
        <p style="font-size: 13px; line-height: 1.6; color: #4A3F55; margin: 0 0 24px 0;">
          En cuanto lleves a cabo tu acción o si necesitas ajustar algún detalle antes de ejecutarla, ingresa a Lidacta para avanzar con tu mentor.
        </p>
        <div style="border-top: 1px solid #EADBCE; padding-top: 16px; margin-top: 20px;">
          <p style="font-size: 14px; font-weight: 800; color: #2D1B4E; margin: 0 0 4px 0;">Lidacta</p>
          <p style="font-size: 12px; color: #BF3A1B; margin: 0; font-weight: 600;">Desarrollo de Liderazgo en Acción</p>
        </div>
      </td>
    </tr>
    <tr>
      <td style="background-color: #FFF7EF; padding: 20px 24px; text-align: center; border-top: 1px solid #EADBCE;">
        <p style="font-size: 11px; color: #4A3F55; margin: 0;">🔒 Tu proceso es 100% confidencial · Lidacta © ${new Date().getFullYear()}</p>
      </td>
    </tr>
  </table>
</body>
</html>`;
      defaultText = `¡Hola ${recipientName}!\n\nHan transcurrido 48 horas desde que definiste tu plan de acción en Lidacta para tu desafío: "${challengeTitle}".\n\nEste es un recordatorio de apoyo continuo para acompañarte a dar ese primer paso con tranquilidad y enfoque:\n\n• ¿Qué harás?: ${actionWhat}\n• ¿Cuándo?: ${actionWhen}\n• ¿Con quién?: ${actionWithWhom}\n${actionHow ? `• ¿Cómo?: ${actionHow}\n` : ''}• Qué vas a cuidar: ${actionCare}\n\nRecuerda: El liderazgo se forja en las conversaciones reales del día a día. No busques la perfección, busca una conversación intencional y basada en hechos observables.\n\nEn cuanto ejecutes tu acción, regresa a Lidacta para registrar qué ocurrió en la Etapa 6.\n\nAtentamente,\nEl Equipo de Lidacta\nResponder a: ${replyToEmail}`;

    // 2. CORREO DE SEGUIMIENTO EN ETAPA 5 (A LOS 5 DÍAS)
    } else if (type === 'stage5_5d') {
      finalSubject = subject || 'Seguimiento de tu plan de acción en Lidacta: consolidando avances hacia la Etapa 6';
      defaultHtml = `<!DOCTYPE html>
<html lang="es">
<head><meta charset="utf-8"><title>${finalSubject}</title></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #F8F6F4; margin: 0; padding: 24px; color: #2D1B4E;">
  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(45, 27, 78, 0.08); border: 1px solid #EADBCE;">
    <tr>
      <td style="background-color: #2D1B4E; padding: 32px 24px; text-align: center;">
        <h1 style="color: #FFF7EF; font-size: 24px; margin: 0 0 8px 0; font-weight: 800;">LIDACTA</h1>
        <p style="color: #F7B538; font-size: 13px; margin: 0; font-weight: 600; text-transform: uppercase;">Acompañamiento Etapa 5 · Consolidación Día 5</p>
      </td>
    </tr>
    <tr>
      <td style="padding: 32px 28px;">
        <span style="display: inline-block; padding: 4px 12px; background-color: #C9BDF2; color: #2D1B4E; border-radius: 20px; font-size: 11px; font-weight: 700; text-transform: uppercase; margin-bottom: 12px;">Consolidación de Avances</span>
        <h2 style="font-size: 20px; color: #2D1B4E; margin: 0 0 16px 0;">¡Hola ${recipientName}!</h2>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 16px 0;">
          Han transcurrido <strong>5 días</strong> desde que estableciste tu plan de acción en Lidacta para tu desafío: <em>"${challengeTitle}"</em>.
        </p>
        <div style="background-color: #FFF7EF; border: 1px solid #EADBCE; padding: 18px; border-radius: 12px; margin: 0 0 20px 0;">
          <p style="font-size: 13px; font-weight: 800; color: #2D1B4E; margin: 0 0 8px 0;">📌 Tu Compromiso Registrado:</p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 6px 0;">• <strong>Acción:</strong> ${actionWhat}</p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 6px 0;">• <strong>Programada para:</strong> ${actionWhen}</p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 6px 0;">• <strong>Con:</strong> ${actionWithWhom}</p>
          ${actionHow ? `<p style="font-size: 13px; color: #4A3F55; margin: 0 0 6px 0;">• <strong>Cómo:</strong> ${actionHow}</p>` : ''}
          <p style="font-size: 13px; color: #4A3F55; margin: 0;">• <strong>A cuidar:</strong> ${actionCare}</p>
        </div>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 16px 0;">
          Es un excelente momento para hacer una pausa previa: ¿pudiste llevar a cabo la acción acordada?, ¿qué funcionó y qué respuestas observaste en tu colaborador o equipo?
        </p>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 24px 0;">
          Te invitamos a ingresar a Lidacta para concluir tu plan de acción y avanzar a la <strong>Etapa 6 (Aprender y reflexionar tras la acción)</strong>, donde extraerás reflexiones esenciales que fortalecerán tu autonomía como líder.
        </p>
        <div style="border-top: 1px solid #EADBCE; padding-top: 16px; margin-top: 20px;">
          <p style="font-size: 14px; font-weight: 800; color: #2D1B4E; margin: 0 0 4px 0;">Lidacta</p>
          <p style="font-size: 12px; color: #BF3A1B; margin: 0; font-weight: 600;">Desarrollo de Liderazgo en Acción</p>
        </div>
      </td>
    </tr>
    <tr>
      <td style="background-color: #FFF7EF; padding: 20px 24px; text-align: center; border-top: 1px solid #EADBCE;">
        <p style="font-size: 11px; color: #4A3F55; margin: 0;">🔒 Tu proceso es 100% confidencial · Lidacta © ${new Date().getFullYear()}</p>
      </td>
    </tr>
  </table>
</body>
</html>`;
      defaultText = `¡Hola ${recipientName}!\n\nHan transcurrido 5 días desde que estableciste tu plan de acción en Lidacta para tu desafío: "${challengeTitle}".\n\nTu compromiso:\n• Acción: ${actionWhat}\n• Programada: ${actionWhen}\n• Con: ${actionWithWhom}\n\nEs un excelente momento para hacer una pausa de seguimiento previo: ¿pudiste llevar a cabo la acción acordada? ¿Qué respuestas observaste en tu equipo?\n\nTe invitamos a ingresar a Lidacta para concluir la Etapa 5 y pasar a la Etapa 6 (Aprender y reflexionar tras la acción) para consolidar tus aprendizajes clave.\n\nAtentamente,\nEl Equipo de Lidacta\nResponder a: ${replyToEmail}`;

    // 3. ALERTA DE INACTIVIDAD PARA LA ADMINISTRADORA (A PARTIR DEL DÍA 8)
    } else if (type === 'stage5_inactivity_admin') {
      finalSubject = subject || `🚨 Alerta de Inactividad (Día 8): ${recipientName} (${compName}) sin avances en Etapa 5`;
      defaultHtml = `<!DOCTYPE html>
<html lang="es">
<head><meta charset="utf-8"><title>${finalSubject}</title></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #F8F6F4; margin: 0; padding: 24px; color: #2D1B4E;">
  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(45, 27, 78, 0.08); border: 2px solid #BF3A1B;">
    <tr>
      <td style="background-color: #2D1B4E; padding: 32px 24px; text-align: center;">
        <h1 style="color: #FFF7EF; font-size: 24px; margin: 0 0 8px 0; font-weight: 800;">LIDACTA</h1>
        <p style="color: #F7B538; font-size: 13px; margin: 0; font-weight: 700; text-transform: uppercase;">Alerta de Monitoreo Directivo · Día 8</p>
      </td>
    </tr>
    <tr>
      <td style="padding: 32px 28px;">
        <span style="display: inline-block; padding: 4px 12px; background-color: #FDE8E8; color: #9B1C1C; border-radius: 20px; font-size: 11px; font-weight: 800; text-transform: uppercase; margin-bottom: 12px;">🚨 Alerta de Inactividad</span>
        <h2 style="font-size: 20px; color: #2D1B4E; margin: 0 0 16px 0;">Estimada Tania:</h2>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 16px 0;">
          El sistema de monitoreo de Lidacta ha detectado que han transcurrido <strong>8 días calendario</strong> desde que el siguiente líder finalizó su compromiso en la <strong>Etapa 5</strong> sin que haya ingresado a la plataforma ni registrado avances hacia la Etapa 6:
        </p>

        <!-- Ficha de Datos del Líder -->
        <div style="background-color: #FFF7EF; border: 1px solid #EADBCE; padding: 20px; border-radius: 12px; margin: 0 0 20px 0;">
          <h4 style="font-size: 13px; font-weight: 800; color: #2D1B4E; margin: 0 0 12px 0; text-transform: uppercase; border-bottom: 1px solid #EADBCE; padding-bottom: 6px;">📋 Datos del Líder e Inactividad:</h4>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>Nombre del Líder:</strong> <span style="color: #2D1B4E; font-weight: 700;">${recipientName}</span></p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>Empresa:</strong> <span style="color: #2D1B4E; font-weight: 700;">${compName}</span></p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>Puesto / Área:</strong> ${leaderPosition} (Área: ${leaderArea})</p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>Fecha del último acceso:</strong> <span style="color: #BF3A1B; font-weight: 700;">${lastActiveFormatted}</span></p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>Etapa actual:</strong> <span style="background-color: #FFD3BF; color: #BF3A1B; padding: 2px 8px; border-radius: 6px; font-weight: 700;">Etapa 5 (Compromiso y Plan de Acción)</span></p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0;">• <strong>Desafío en curso:</strong> "${challengeTitle}"</p>
        </div>

        <!-- Resumen Breve de su Compromiso No Finalizado -->
        <div style="background-color: #F8F6F4; border-left: 4px solid #BF3A1B; padding: 16px; border-radius: 8px; margin: 0 0 20px 0;">
          <h4 style="font-size: 13px; font-weight: 800; color: #BF3A1B; margin: 0 0 8px 0; text-transform: uppercase;">⚠️ Resumen Breve de su Compromiso No Finalizado:</h4>
          <p style="font-size: 13px; color: #2D1B4E; margin: 0 0 6px 0;">• <strong>Acción comprometida:</strong> ${actionWhat}</p>
          <p style="font-size: 13px; color: #2D1B4E; margin: 0 0 6px 0;">• <strong>Fecha prevista:</strong> ${actionWhen}</p>
          <p style="font-size: 13px; color: #2D1B4E; margin: 0 0 6px 0;">• <strong>Con quién:</strong> ${actionWithWhom}</p>
          <p style="font-size: 13px; color: #2D1B4E; margin: 0 0 6px 0;">• <strong>Cómo:</strong> ${actionHow || 'No especificado'}</p>
          <p style="font-size: 13px; color: #2D1B4E; margin: 0;">• <strong>Aspectos a cuidar:</strong> ${actionCare}</p>
        </div>

        <!-- Contacto Directo -->
        <div style="background-color: #FFF7EF; border: 1px solid #EADBCE; padding: 16px; border-radius: 12px; margin: 0 0 24px 0;">
          <p style="font-size: 13px; font-weight: 700; color: #2D1B4E; margin: 0 0 6px 0;">📞 Datos de Contacto Directo:</p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 4px 0;">• <strong>Correo electrónico:</strong> <a href="mailto:${targetLeaderEmail}" style="color: #BF3A1B; text-decoration: underline;">${targetLeaderEmail}</a></p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0;">• <strong>WhatsApp:</strong> ${leaderWhatsapp}</p>
        </div>

        <p style="font-size: 13px; line-height: 1.6; color: #4A3F55; margin: 0 0 20px 0;">
          <strong>Recomendación de intervención:</strong> Te sugerimos contactar al líder para apoyarlo a resolver posibles dudas, indagar si enfrentó algún obstáculo no previsto e invitarlo a retomar su proceso en la Etapa 6 de Lidacta.
        </p>

        <div style="border-top: 1px solid #EADBCE; padding-top: 16px; margin-top: 20px;">
          <p style="font-size: 14px; font-weight: 800; color: #2D1B4E; margin: 0 0 4px 0;">Lidacta</p>
          <p style="font-size: 12px; color: #BF3A1B; margin: 0; font-weight: 600;">Sistema Automatizado de Monitoreo de Acompañamiento</p>
        </div>
      </td>
    </tr>
    <tr>
      <td style="background-color: #FFF7EF; padding: 18px 24px; text-align: center; border-top: 1px solid #EADBCE;">
        <p style="font-size: 11px; color: #4A3F55; margin: 0;">Alerta interna generada automáticamente para la administración · hola@lidacta.com</p>
      </td>
    </tr>
  </table>
</body>
</html>`;
      defaultText = `Estimada Tania:\n\nSe ha detectado inactividad de 8 días calendario tras finalizar la Etapa 5 en Lidacta.\n\n• Nombre del Líder: ${recipientName}\n• Empresa: ${compName}\n• Puesto / Área: ${leaderPosition} (${leaderArea})\n• Fecha del último acceso: ${lastActiveFormatted}\n• Etapa actual: Etapa 5 (Compromiso y Plan de Acción)\n• Desafío en curso: "${challengeTitle}"\n\nResumen breve de su compromiso no finalizado:\n• Acción comprometida: ${actionWhat}\n• Fecha prevista: ${actionWhen}\n• Con quién: ${actionWithWhom}\n• Cómo: ${actionHow || 'No especificado'}\n• Aspectos a cuidar: ${actionCare}\n\nContacto del líder:\n• Email: ${targetLeaderEmail}\n• WhatsApp: ${leaderWhatsapp}\n\nTe sugerimos contactar al líder vía correo o WhatsApp para verificar cómo le fue con su acción, resolver posibles dudas y animarlo a ingresar a Lidacta para concluir su reflexión en la Etapa 6.\n\nAtentamente,\nSistema Automatizado de Monitoreo Lidacta`;

    // 4. ALERTA DE LÍMITE TERAPÉUTICO (A LA ADMINISTRADORA: hola@lidacta.com)
    } else if (type === 'therapeutic_alert') {
      finalSubject = subject || '[ALERTA LIDACTA] Detección de Caso con Naturaleza Terapéutica';
      const stageNameText = body.stageName || (body.currentStage ? `Etapa ${body.currentStage}` : 'Etapa 1');
      const dateTimeText = body.dateTimeFormatted || body.timestamp || new Date().toLocaleString('es-MX', {
        day: '2-digit',
        month: 'long',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
      const contextSummary = body.contextSummary || body.reason || body.summary || 'El líder ha abordado temas de índole terapéutica, diagnósticos psicológicos o crisis emocionales personales que exceden el alcance del desarrollo de liderazgo laboral.';

      defaultHtml = `<!DOCTYPE html>
<html lang="es">
<head><meta charset="utf-8"><title>${finalSubject}</title></head>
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

        <!-- Ficha de Datos del Caso -->
        <div style="background-color: #FFF7EF; border: 1px solid #EADBCE; padding: 20px; border-radius: 12px; margin: 0 0 20px 0;">
          <h4 style="font-size: 13px; font-weight: 800; color: #2D1B4E; margin: 0 0 12px 0; text-transform: uppercase; border-bottom: 1px solid #EADBCE; padding-bottom: 6px;">📋 Datos del Caso Detectado:</h4>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>Nombre del Líder:</strong> <span style="color: #2D1B4E; font-weight: 700;">${recipientName}</span></p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>Empresa:</strong> <span style="color: #2D1B4E; font-weight: 700;">${compName}</span></p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>Fecha/Hora:</strong> <span style="color: #2D1B4E; font-weight: 700;">${dateTimeText}</span></p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>Etapa actual:</strong> <span style="background-color: #FFD3BF; color: #BF3A1B; padding: 2px 8px; border-radius: 6px; font-weight: 700;">${stageNameText}</span></p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0;">• <strong>Correo del Líder:</strong> <a href="mailto:${targetLeaderEmail}" style="color: #BF3A1B;">${targetLeaderEmail}</a></p>
        </div>

        <!-- Resumen Contextual Breve -->
        <div style="background-color: #F8F6F4; border-left: 4px solid #842029; padding: 16px; border-radius: 8px; margin: 0 0 20px 0;">
          <h4 style="font-size: 13px; font-weight: 800; color: #842029; margin: 0 0 8px 0; text-transform: uppercase;">⚠️ Resumen Contextual de la Situación Detectada:</h4>
          <p style="font-size: 13px; color: #2D1B4E; margin: 0; line-height: 1.6; font-style: italic;">
            "${contextSummary}"
          </p>
        </div>

        <!-- Acción Realizada en Chat -->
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

    // 5. BIENVENIDA RECURSOS HUMANOS / LÍDER
    } else {
      finalSubject = subject || `¡Te damos la bienvenida a Lidacta, ${recipientName}!`;
      const normalizedRole = (role || '')
        .toString()
        .toLowerCase()
        .trim()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');

      const isHR =
        normalizedRole.includes('hr') ||
        normalizedRole.includes('rh') ||
        normalizedRole.includes('recursos');

      if (isHR) {
        defaultHtml = `<!DOCTYPE html>
<html lang="es">
<head><meta charset="utf-8"><title>${finalSubject}</title></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #F8F6F4; margin: 0; padding: 24px; color: #2D1B4E;">
  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(45, 27, 78, 0.08); border: 1px solid #EADBCE;">
    <tr>
      <td style="background-color: #2D1B4E; padding: 32px 24px; text-align: center;">
        <h1 style="color: #FFF7EF; font-size: 24px; margin: 0 0 8px 0; font-weight: 800;">LIDACTA</h1>
        <p style="color: #F7B538; font-size: 13px; margin: 0; font-weight: 600; text-transform: uppercase;">Desarrollo de Liderazgo en Acción</p>
      </td>
    </tr>
    <tr>
      <td style="padding: 32px 28px;">
        <h2 style="font-size: 20px; color: #2D1B4E; margin: 0 0 16px 0;">Hola, ${recipientName}:</h2>
        <h3 style="font-size: 16px; color: #BF3A1B; margin: 0 0 16px 0; font-weight: 700;">¡Nos alegra darte la bienvenida a Lidacta!</h3>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 16px 0;">
          Gracias por confiar en este espacio para impulsar el desarrollo de tus líderes.
        </p>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 16px 0;">
          Sabemos que desarrollar habilidades de liderazgo va más allá de ofrecer capacitación. También implica acompañar a las personas en los retos cotidianos que enfrentan al dirigir, gestionar y trabajar con sus equipos.
        </p>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 16px 0;">
          Lidacta busca contribuir a ese proceso, ofreciendo a tus líderes un espacio de acompañamiento para analizar situaciones reales de gestión de personas, explorar alternativas y encontrar nuevas formas de actuar.
        </p>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 16px 0;">
          Desde tu perfil de Recursos Humanos podrás consultar indicadores de uso y progreso de tus líderes, que te permitirán dar seguimiento a su participación y conocer cómo avanzan en su experiencia dentro de la plataforma.
        </p>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 20px 0;">
          Te invitamos a explorar Lidacta, familiarizarte con sus indicadores y descubrir cómo esta herramienta puede complementar tus iniciativas de desarrollo de liderazgo.
        </p>
        <p style="font-size: 14px; font-weight: 700; color: #2D1B4E; margin: 0 0 20px 0;">
          ¡Gracias por ser parte de este proyecto!
        </p>
        <div style="border-top: 1px solid #EADBCE; padding-top: 16px; margin-top: 20px;">
          <p style="font-size: 14px; font-weight: 800; color: #2D1B4E; margin: 0 0 4px 0;">Lidacta</p>
          <p style="font-size: 12px; color: #BF3A1B; margin: 0; font-weight: 600;">Desarrollo de Liderazgo en Acción</p>
        </div>
      </td>
    </tr>
    <tr>
      <td style="background-color: #FFF7EF; padding: 20px 24px; text-align: center; border-top: 1px solid #EADBCE;">
        <p style="font-size: 11px; color: #4A3F55; margin: 0;">Lidacta © ${new Date().getFullYear()} · Desarrollo de Liderazgo en Acción</p>
      </td>
    </tr>
  </table>
</body>
</html>`;
        defaultText = `Hola, ${recipientName}:\n\n¡Nos alegra darte la bienvenida a Lidacta!\n\nGracias por confiar en este espacio para impulsar el desarrollo de tus líderes.\n\nSabemos que desarrollar habilidades de liderazgo va más allá de ofrecer capacitación. También implica acompañar a las personas en los retos cotidianos que enfrentan al dirigir, gestionar y trabajar con sus equipos.\n\nLidacta busca contribuir a ese proceso, ofreciendo a tus líderes un espacio de acompañamiento para analizar situaciones reales de gestión de personas, explorar alternativas y encontrar nuevas formas de actuar.\n\nDesde tu perfil de Recursos Humanos podrás consultar indicadores de uso y progreso de tus líderes, que te permitirán dar seguimiento a su participación y conocer cómo avanzan en su experiencia dentro de la plataforma.\n\nTe invitamos a explorar Lidacta, familiarizarte con sus indicadores y descubrir cómo esta herramienta puede complementar tus iniciativas de desarrollo de liderazgo.\n\n¡Gracias por ser parte de este proyecto!\n\nLidacta\nDesarrollo de Liderazgo en Acción`;
      } else {
        defaultHtml = `<!DOCTYPE html>
<html lang="es">
<head><meta charset="utf-8"><title>${finalSubject}</title></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #F8F6F4; margin: 0; padding: 24px; color: #2D1B4E;">
  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(45, 27, 78, 0.08); border: 1px solid #EADBCE;">
    <tr>
      <td style="background-color: #2D1B4E; padding: 32px 24px; text-align: center;">
        <h1 style="color: #FFF7EF; font-size: 24px; margin: 0 0 8px 0; font-weight: 800;">LIDACTA</h1>
        <p style="color: #F7B538; font-size: 13px; margin: 0; font-weight: 600; text-transform: uppercase;">Desarrollo de Liderazgo en Acción</p>
      </td>
    </tr>
    <tr>
      <td style="padding: 32px 28px;">
        <h2 style="font-size: 20px; color: #2D1B4E; margin: 0 0 16px 0;">¡Hola ${recipientName}!</h2>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 16px 0;">
          Te damos una cálida bienvenida a <strong>Lidacta</strong>. Tu cuenta ha sido creada exitosamente.
        </p>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 20px 0;">
          Lidacta es tu espacio seguro, confidencial y práctico en el que tendrás un mentor para acompañarte y ayudarte a resolver los retos relacionados con el manejo de personas. Podrás también encontrar herramientas y establecer acciones que fortalezcan tu autonomía como líder.
        </p>
      </td>
    </tr>
    <tr>
      <td style="background-color: #FFF7EF; padding: 20px 24px; text-align: center; border-top: 1px solid #EADBCE;">
        <p style="font-size: 11px; color: #4A3F55; margin: 0;">Lidacta © ${new Date().getFullYear()} · Desarrollo de Liderazgo Operativo</p>
      </td>
    </tr>
  </table>
</body>
</html>`;
        defaultText = `¡Hola ${recipientName}!\n\nTe damos una cálida bienvenida a Lidacta: Desarrollo de Liderazgo en Acción.\n\nLidacta es tu espacio seguro, confidencial y práctico en el que tendrás un mentor para acompañarte y ayudarte a resolver los retos relacionados con el manejo de personas. Podrás también encontrar herramientas y establecer acciones que fortalezcan tu autonomía como líder.\n\nAtentamente,\nEl Equipo de Lidacta\nResponder a: ${replyToEmail}`;
      }
    }

    const finalHtml = html || defaultHtml;
    const finalText = text || defaultText;

    const resendResult = await resend.emails.send({
      from: fromEmail,
      to: [targetEmail],
      replyTo: replyToEmail,
      subject: finalSubject,
      html: finalHtml,
      text: finalText,
    });

    console.log('[API /api/send-email] 📥 Respuesta Resend:', JSON.stringify(resendResult, null, 2));

    if (resendResult.error) {
      const resendErrorText = toSafeErrorString(resendResult.error, 'Error al enviar correo con Resend');
      console.error('[API /api/send-email] ❌ Resend respondió con error:', resendResult.error);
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
    const safeErrorText = toSafeErrorString(error, 'Error interno del servidor');
    console.error('[API /api/send-email] ❌ Excepción:', error);
    return res.status(500).json({
      success: false,
      error: safeErrorText,
      message: safeErrorText,
    });
  }
}
