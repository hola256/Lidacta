export const STAGE5_ADMIN_OFFICIAL_EMAIL = 'hola@lidacta.com';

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

export type Stage5EmailEventType =
  | 'stage5_48h'
  | 'stage5_5d'
  | 'stage5_inactivity_admin';

export interface Stage5TemplateActionPlan {
  what?: string;
  when?: string;
  withWhom?: string;
  how?: string;
  careReminders?: string;
}

export interface Stage5EmailTemplateParams {
  type: Stage5EmailEventType;
  recipientName: string;
  companyName: string;
  leaderEmail: string;
  leaderPosition?: string;
  leaderArea?: string;
  leaderWhatsapp?: string;
  challengeTitle?: string;
  actionPlan?: Stage5TemplateActionPlan | null;
  lastActiveFormatted?: string;
  replyToEmail?: string;
  now?: Date;
}

export interface RenderedStage5EmailContent {
  subject: string;
  html: string;
  text: string;
}

export function formatStage5LastActiveMx(
  lastActiveAt: string | Date | undefined,
  fallbackNow: Date = new Date()
): string {
  const dateObj = lastActiveAt ? new Date(lastActiveAt) : fallbackNow;
  const validDate = Number.isFinite(dateObj.getTime()) ? dateObj : fallbackNow;
  const datePart = validDate.toLocaleDateString('es-MX', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    timeZone: 'America/Mexico_City',
  });
  const timePart = validDate.toLocaleTimeString('es-MX', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'America/Mexico_City',
  });
  return `${datePart}, ${timePart} hrs`;
}

export function buildStage5EmailContent(
  params: Stage5EmailTemplateParams
): RenderedStage5EmailContent {
  const now = params.now ?? new Date();
  const replyToEmail = sanitizeEmailTextField(
    params.replyToEmail || 'hola@lidacta.com',
    150
  );
  const recipientName = sanitizeEmailTextField(
    params.recipientName || 'Líder',
    150
  );
  const compName = sanitizeEmailTextField(
    params.companyName || 'Empresa',
    150
  );
  const targetLeaderEmail = sanitizeEmailTextField(params.leaderEmail || '', 200);
  const leaderPosition = sanitizeEmailTextField(
    params.leaderPosition || 'Líder Operativo',
    150
  );
  const leaderArea = sanitizeEmailTextField(
    params.leaderArea || 'Operaciones',
    150
  );
  const leaderWhatsapp = sanitizeEmailTextField(
    params.leaderWhatsapp || 'No registrado',
    60
  );
  const challengeTitle = sanitizeEmailTextField(
    params.challengeTitle || 'Desafío de Liderazgo en Acción',
    300
  );

  const plan = params.actionPlan || {};
  const actionWhat = sanitizeEmailTextField(
    plan.what || 'Conversación 1 a 1 de alineación operativa',
    500
  );
  const actionWhen = sanitizeEmailTextField(
    plan.when || 'Esta semana',
    250
  );
  const actionWithWhom = sanitizeEmailTextField(
    plan.withWhom || 'Equipo / Colaborador',
    250
  );
  const actionHow = sanitizeEmailTextField(plan.how || '', 500);
  const actionCare = sanitizeEmailTextField(
    plan.careReminders || 'Escucha activa y foco en hechos observables',
    500
  );

  if (params.type === 'stage5_48h') {
    const subject =
      'Apoyo continuo para revisar el primer paso de tu compromiso en Lidacta';
    const html = `<!DOCTYPE html>
<html lang="es">
<head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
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
        <h2 style="font-size: 20px; color: #2D1B4E; margin: 0 0 16px 0;">¡Hola ${escapeHtml(recipientName)}!</h2>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 16px 0;">
          Han transcurrido <strong>48 horas</strong> desde que definiste tu plan de acción en Lidacta para tu desafío: <em>"${escapeHtml(challengeTitle)}"</em>.
        </p>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 20px 0;">
          Queremos recordarte que cuentas con este espacio para dar ese primer paso con tranquilidad, claridad y enfoque. Revisemos los puntos clave de tu compromiso:
        </p>
        <div style="background-color: #FFF7EF; border: 1px solid #EADBCE; padding: 20px; border-radius: 12px; margin: 0 0 24px 0;">
          <h4 style="font-size: 13px; font-weight: 800; color: #2D1B4E; margin: 0 0 12px 0; text-transform: uppercase;">📋 Ficha de tu Plan de Acción:</h4>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>¿Qué harás?:</strong> ${escapeHtml(actionWhat)}</p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>¿Cuándo?:</strong> ${escapeHtml(actionWhen)}</p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>¿Con quién?:</strong> ${escapeHtml(actionWithWhom)}</p>
          ${actionHow ? `<p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>¿Cómo?:</strong> ${escapeHtml(actionHow)}</p>` : ''}
          <p style="font-size: 13px; color: #4A3F55; margin: 0;">• <strong>Aspecto clave a cuidar:</strong> ${escapeHtml(actionCare)}</p>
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
        <p style="font-size: 11px; color: #4A3F55; margin: 0;">🔒 Tu proceso es 100% confidencial · Lidacta © ${now.getFullYear()}</p>
      </td>
    </tr>
  </table>
</body>
</html>`;
    const text = `¡Hola ${recipientName}!\n\nHan transcurrido 48 horas desde que definiste tu plan de acción en Lidacta para tu desafío: "${challengeTitle}".\n\nEste es un recordatorio de apoyo continuo para acompañarte a dar ese primer paso con tranquilidad y enfoque:\n\n• ¿Qué harás?: ${actionWhat}\n• ¿Cuándo?: ${actionWhen}\n• ¿Con quién?: ${actionWithWhom}\n${actionHow ? `• ¿Cómo?: ${actionHow}\n` : ''}• Qué vas a cuidar: ${actionCare}\n\nRecuerda: El liderazgo se forja en las conversaciones reales del día a día. No busques la perfección, busca una conversación intencional y basada en hechos observables.\n\nEn cuanto ejecutes tu acción, regresa a Lidacta para registrar qué ocurrió en la Etapa 6.\n\nAtentamente,\nEl Equipo de Lidacta\nResponder a: ${replyToEmail}`;
    return { subject, html, text };
  }

  if (params.type === 'stage5_5d') {
    const subject =
      'Seguimiento de tu plan de acción en Lidacta: consolidando avances hacia la Etapa 6';
    const html = `<!DOCTYPE html>
<html lang="es">
<head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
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
        <h2 style="font-size: 20px; color: #2D1B4E; margin: 0 0 16px 0;">¡Hola ${escapeHtml(recipientName)}!</h2>
        <p style="font-size: 14px; line-height: 1.6; color: #4A3F55; margin: 0 0 16px 0;">
          Han transcurrido <strong>5 días</strong> desde que estableciste tu plan de acción en Lidacta para tu desafío: <em>"${escapeHtml(challengeTitle)}"</em>.
        </p>
        <div style="background-color: #FFF7EF; border: 1px solid #EADBCE; padding: 18px; border-radius: 12px; margin: 0 0 20px 0;">
          <p style="font-size: 13px; font-weight: 800; color: #2D1B4E; margin: 0 0 8px 0;">📌 Tu Compromiso Registrado:</p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 6px 0;">• <strong>Acción:</strong> ${escapeHtml(actionWhat)}</p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 6px 0;">• <strong>Programada para:</strong> ${escapeHtml(actionWhen)}</p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 6px 0;">• <strong>Con:</strong> ${escapeHtml(actionWithWhom)}</p>
          ${actionHow ? `<p style="font-size: 13px; color: #4A3F55; margin: 0 0 6px 0;">• <strong>Cómo:</strong> ${escapeHtml(actionHow)}</p>` : ''}
          <p style="font-size: 13px; color: #4A3F55; margin: 0;">• <strong>A cuidar:</strong> ${escapeHtml(actionCare)}</p>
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
        <p style="font-size: 11px; color: #4A3F55; margin: 0;">🔒 Tu proceso es 100% confidencial · Lidacta © ${now.getFullYear()}</p>
      </td>
    </tr>
  </table>
</body>
</html>`;
    const text = `¡Hola ${recipientName}!\n\nHan transcurrido 5 días desde que estableciste tu plan de acción en Lidacta para tu desafío: "${challengeTitle}".\n\nTu compromiso:\n• Acción: ${actionWhat}\n• Programada: ${actionWhen}\n• Con: ${actionWithWhom}\n\nEs un excelente momento para hacer una pausa de seguimiento previo: ¿pudiste llevar a cabo la acción acordada? ¿Qué respuestas observaste en tu equipo?\n\nTe invitamos a ingresar a Lidacta para concluir la Etapa 5 y pasar a la Etapa 6 (Aprender y reflexionar tras la acción) para consolidar tus aprendizajes clave.\n\nAtentamente,\nEl Equipo de Lidacta\nResponder a: ${replyToEmail}`;
    return { subject, html, text };
  }

  // stage5_inactivity_admin
  const lastActiveFormatted = sanitizeEmailTextField(
    params.lastActiveFormatted || formatStage5LastActiveMx(undefined, now),
    120
  );
  const subject = `🚨 Alerta de Inactividad (Día 8): ${recipientName} (${compName}) sin avances en Etapa 5`;
  const html = `<!DOCTYPE html>
<html lang="es">
<head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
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

        <div style="background-color: #FFF7EF; border: 1px solid #EADBCE; padding: 20px; border-radius: 12px; margin: 0 0 20px 0;">
          <h4 style="font-size: 13px; font-weight: 800; color: #2D1B4E; margin: 0 0 12px 0; text-transform: uppercase; border-bottom: 1px solid #EADBCE; padding-bottom: 6px;">📋 Datos del Líder e Inactividad:</h4>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>Nombre del Líder:</strong> <span style="color: #2D1B4E; font-weight: 700;">${escapeHtml(recipientName)}</span></p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>Empresa:</strong> <span style="color: #2D1B4E; font-weight: 700;">${escapeHtml(compName)}</span></p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>Puesto / Área:</strong> ${escapeHtml(leaderPosition)} (Área: ${escapeHtml(leaderArea)})</p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>Fecha del último acceso:</strong> <span style="color: #BF3A1B; font-weight: 700;">${escapeHtml(lastActiveFormatted)}</span></p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 8px 0;">• <strong>Etapa actual:</strong> <span style="background-color: #FFD3BF; color: #BF3A1B; padding: 2px 8px; border-radius: 6px; font-weight: 700;">Etapa 5 (Compromiso y Plan de Acción)</span></p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0;">• <strong>Desafío en curso:</strong> "${escapeHtml(challengeTitle)}"</p>
        </div>

        <div style="background-color: #F8F6F4; border-left: 4px solid #BF3A1B; padding: 16px; border-radius: 8px; margin: 0 0 20px 0;">
          <h4 style="font-size: 13px; font-weight: 800; color: #BF3A1B; margin: 0 0 8px 0; text-transform: uppercase;">⚠️ Resumen Breve de su Compromiso No Finalizado:</h4>
          <p style="font-size: 13px; color: #2D1B4E; margin: 0 0 6px 0;">• <strong>Acción comprometida:</strong> ${escapeHtml(actionWhat)}</p>
          <p style="font-size: 13px; color: #2D1B4E; margin: 0 0 6px 0;">• <strong>Fecha prevista:</strong> ${escapeHtml(actionWhen)}</p>
          <p style="font-size: 13px; color: #2D1B4E; margin: 0 0 6px 0;">• <strong>Con quién:</strong> ${escapeHtml(actionWithWhom)}</p>
          <p style="font-size: 13px; color: #2D1B4E; margin: 0 0 6px 0;">• <strong>Cómo:</strong> ${escapeHtml(actionHow || 'No especificado')}</p>
          <p style="font-size: 13px; color: #2D1B4E; margin: 0;">• <strong>Aspectos a cuidar:</strong> ${escapeHtml(actionCare)}</p>
        </div>

        <div style="background-color: #FFF7EF; border: 1px solid #EADBCE; padding: 16px; border-radius: 12px; margin: 0 0 24px 0;">
          <p style="font-size: 13px; font-weight: 700; color: #2D1B4E; margin: 0 0 6px 0;">📞 Datos de Contacto Directo:</p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0 0 4px 0;">• <strong>Correo electrónico:</strong> <a href="mailto:${escapeHtml(targetLeaderEmail)}" style="color: #BF3A1B; text-decoration: underline;">${escapeHtml(targetLeaderEmail)}</a></p>
          <p style="font-size: 13px; color: #4A3F55; margin: 0;">• <strong>WhatsApp:</strong> ${escapeHtml(leaderWhatsapp)}</p>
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
  const text = `Estimada Tania:\n\nSe ha detectado inactividad de 8 días calendario tras finalizar la Etapa 5 en Lidacta.\n\n• Nombre del Líder: ${recipientName}\n• Empresa: ${compName}\n• Puesto / Área: ${leaderPosition} (${leaderArea})\n• Fecha del último acceso: ${lastActiveFormatted}\n• Etapa actual: Etapa 5 (Compromiso y Plan de Acción)\n• Desafío en curso: "${challengeTitle}"\n\nResumen breve de su compromiso no finalizado:\n• Acción comprometida: ${actionWhat}\n• Fecha prevista: ${actionWhen}\n• Con quién: ${actionWithWhom}\n• Cómo: ${actionHow || 'No especificado'}\n• Aspectos a cuidar: ${actionCare}\n\nContacto del líder:\n• Email: ${targetLeaderEmail}\n• WhatsApp: ${leaderWhatsapp}\n\nTe sugerimos contactar al líder vía correo o WhatsApp para verificar cómo le fue con su acción, resolver posibles dudas y animarlo a ingresar a Lidacta para concluir su reflexión en la Etapa 6.\n\nAtentamente,\nSistema Automatizado de Monitoreo Lidacta`;
  return { subject, html, text };
}
