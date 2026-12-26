import { FinalFeedbackReport } from '../types/lidacta';
import { readCsrfCookie } from './authService';
import { extractErrorMessage } from '../utils/safeError';

export function extractEmailApiError(
  data: any,
  status: number | undefined,
  fallback: string
): string {
  if (data && typeof data === 'object') {
    if (data.error !== undefined && data.error !== null) {
      const fromError = extractErrorMessage(data.error, '');
      if (fromError) return fromError;
    }
    if (data.message !== undefined && data.message !== null) {
      const fromMessage = extractErrorMessage(data.message, '');
      if (fromMessage) return fromMessage;
    }
  } else if (typeof data === 'string') {
    const fromText = extractErrorMessage(data, '');
    if (fromText) return fromText;
  }
  if (typeof status === 'number' && status >= 400) {
    return `${fallback} (HTTP ${status})`;
  }
  return fallback;
}

export interface EmailServiceResult {
  success: boolean;
  message?: string;
  emailId?: string;
  error?: string;
  realSent?: boolean;
  simulated?: boolean;
}

function getApiBaseUrl(): string {
  if (typeof window !== 'undefined' && window.location) {
    return '';
  }
  try {
    if (typeof process !== 'undefined' && process?.env && process.env.API_BASE_URL) {
      return process.env.API_BASE_URL;
    }
  } catch {}
  return 'http://localhost:3000';
}

function buildAuthenticatedEmailHeaders(
  explicitCsrfToken?: string | null
): Record<string, string> {
  const trimmed =
    typeof explicitCsrfToken === 'string' ? explicitCsrfToken.trim() : '';
  const csrfToken = trimmed || readCsrfCookie();
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
  };
}

/**
 * Servicio Centralizado de Correos Transaccionales Lidacta (Resend).
 * Opera únicamente mediante flujos tipados autenticados con sesión V2 y protección CSRF.
 */
export class EmailService {
  private static instance: EmailService;

  public static getInstance(): EmailService {
    if (!EmailService.instance) {
      EmailService.instance = new EmailService();
    }
    return EmailService.instance;
  }

  /**
   * Envía correo de acompañamiento de Etapa 5 (48 horas) al Líder.
   */
  async sendStage5FollowUp48h(params: {
    leaderId?: string;
    leaderEmail: string;
    leaderName: string;
    companyId?: string;
    companyName?: string;
    mentorshipId?: string;
    challengeTitle?: string;
    stage5EnteredAt?: string;
    actionPlan?: any;
  }): Promise<EmailServiceResult> {
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/send-email`, {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthenticatedEmailHeaders(),
        body: JSON.stringify({
          type: 'stage5_48h',
          leaderId: params.leaderId,
          leaderEmail: params.leaderEmail,
          leaderName: params.leaderName,
          companyId: params.companyId,
          companyName: params.companyName,
          mentorshipId: params.mentorshipId,
          challengeTitle: params.challengeTitle,
          stage5EnteredAt: params.stage5EnteredAt,
          actionPlan: params.actionPlan,
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (response.ok && data.success) {
        const isSimulated = Boolean(data.simulated);
        return {
          success: true,
          emailId: data.emailId || data.id,
          realSent: isSimulated ? false : (data.realSent ?? true),
          simulated: isSimulated,
          message: data.message || 'Correo de apoyo 48h enviado exitosamente.',
        };
      }
      return {
        success: false,
        error: extractEmailApiError(
          data,
          response.status,
          'Error al despachar correo 48h'
        ),
      };
    } catch (error) {
      console.error('Error despachando correo 48h:', error);
      return {
        success: false,
        error: extractErrorMessage(error, 'Error de red en correo 48h'),
      };
    }
  }

  /**
   * Envía correo de seguimiento de Etapa 5 (5 días) al Líder.
   */
  async sendStage5FollowUp5d(params: {
    leaderId?: string;
    leaderEmail: string;
    leaderName: string;
    companyId?: string;
    companyName?: string;
    mentorshipId?: string;
    challengeTitle?: string;
    stage5EnteredAt?: string;
    actionPlan?: any;
  }): Promise<EmailServiceResult> {
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/send-email`, {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthenticatedEmailHeaders(),
        body: JSON.stringify({
          type: 'stage5_5d',
          leaderId: params.leaderId,
          leaderEmail: params.leaderEmail,
          leaderName: params.leaderName,
          companyId: params.companyId,
          companyName: params.companyName,
          mentorshipId: params.mentorshipId,
          challengeTitle: params.challengeTitle,
          stage5EnteredAt: params.stage5EnteredAt,
          actionPlan: params.actionPlan,
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (response.ok && data.success) {
        const isSimulated = Boolean(data.simulated);
        return {
          success: true,
          emailId: data.emailId || data.id,
          realSent: isSimulated ? false : (data.realSent ?? true),
          simulated: isSimulated,
          message: data.message || 'Correo de seguimiento 5d enviado exitosamente.',
        };
      }
      return {
        success: false,
        error: extractEmailApiError(
          data,
          response.status,
          'Error al despachar correo 5d'
        ),
      };
    } catch (error) {
      console.error('Error despachando correo 5d:', error);
      return {
        success: false,
        error: extractErrorMessage(error, 'Error de red en correo 5d'),
      };
    }
  }

  /**
   * Envía alerta de inactividad (Día 8) a la Administradora (hola@lidacta.com).
   */
  async sendStage5InactivityAlertToAdmin(params: {
    leaderId?: string;
    leaderEmail: string;
    leaderName: string;
    companyId?: string;
    companyName?: string;
    mentorshipId?: string;
    challengeTitle?: string;
    leaderPosition?: string;
    leaderArea?: string;
    leaderWhatsapp?: string;
    lastActiveAt?: string;
    lastActiveFormatted?: string;
    stage5EnteredAt?: string;
    actionPlan?: any;
  }): Promise<EmailServiceResult> {
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/send-email`, {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthenticatedEmailHeaders(),
        body: JSON.stringify({
          type: 'stage5_inactivity_admin',
          leaderId: params.leaderId,
          leaderEmail: params.leaderEmail,
          leaderName: params.leaderName,
          companyId: params.companyId,
          companyName: params.companyName,
          mentorshipId: params.mentorshipId,
          challengeTitle: params.challengeTitle,
          leaderPosition: params.leaderPosition,
          leaderArea: params.leaderArea,
          leaderWhatsapp: params.leaderWhatsapp,
          lastActiveAt: params.lastActiveAt,
          lastActiveFormatted: params.lastActiveFormatted,
          stage5EnteredAt: params.stage5EnteredAt,
          actionPlan: params.actionPlan,
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (response.ok && data.success) {
        const isSimulated = Boolean(data.simulated);
        return {
          success: true,
          emailId: data.emailId || data.id,
          realSent: isSimulated ? false : (data.realSent ?? true),
          simulated: isSimulated,
          message:
            data.message ||
            'Alerta de inactividad Día 8 enviada a Administradora.',
        };
      }
      return {
        success: false,
        error: extractEmailApiError(
          data,
          response.status,
          'Error al enviar alerta Día 8'
        ),
      };
    } catch (error) {
      console.error('Error despachando alerta Día 8 a Administradora:', error);
      return {
        success: false,
        error: extractErrorMessage(error, 'Error de red en alerta Día 8'),
      };
    }
  }

  /**
   * Envía alerta de límite terapéutico a la Administradora (hola@lidacta.com).
   */
  async sendTherapeuticAlert(params: {
    leaderId?: string;
    leaderEmail?: string;
    leaderName: string;
    companyId?: string;
    companyName?: string;
    currentStage?: number;
    stageName?: string;
    dateTimeFormatted?: string;
    contextSummary: string;
  }): Promise<EmailServiceResult> {
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/send-email`, {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthenticatedEmailHeaders(),
        body: JSON.stringify({
          type: 'therapeutic_alert',
          leaderId: params.leaderId,
          leaderEmail: params.leaderEmail,
          leaderName: params.leaderName,
          companyId: params.companyId,
          companyName: params.companyName || 'Empresa',
          currentStage: params.currentStage || 1,
          stageName: params.stageName || 'Etapa 1',
          dateTimeFormatted: params.dateTimeFormatted,
          contextSummary: params.contextSummary,
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (response.ok && data.success) {
        const isSimulated = Boolean(data.simulated);
        return {
          success: true,
          emailId: data.emailId || data.id,
          realSent: isSimulated ? false : (data.realSent ?? true),
          simulated: isSimulated,
          message:
            data.message ||
            'Alerta de límite terapéutico enviada a Administradora.',
        };
      }
      return {
        success: false,
        error: extractEmailApiError(
          data,
          response.status,
          'Error al enviar alerta terapéutica'
        ),
      };
    } catch (error) {
      console.error('Error despachando alerta terapéutica a Administradora:', error);
      return {
        success: false,
        error: extractErrorMessage(error, 'Error de red en alerta terapéutica'),
      };
    }
  }

  /**
   * Envía el Reporte de Retroalimentación de Liderazgo y Autonomía (Etapa 7) al Líder vía Resend.
   */
  async sendFinalFeedbackReport(params: {
    leaderId?: string;
    leaderEmail: string;
    leaderName: string;
    companyId?: string;
    companyName?: string;
    mentorshipId?: string;
    challengeTitle?: string;
    report: FinalFeedbackReport;
    csrfToken?: string | null;
  }): Promise<EmailServiceResult> {
    const cleanEmail = (params.leaderEmail || '').trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      return {
        success: false,
        error: 'Correo electrónico de destinatario no válido o ausente.',
      };
    }

    try {
      const response = await fetch(`${getApiBaseUrl()}/api/send-email`, {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthenticatedEmailHeaders(params.csrfToken),
        body: JSON.stringify({
          type: 'stage7_final_report',
          leaderId: params.leaderId,
          leaderEmail: cleanEmail,
          leaderName: params.leaderName,
          companyId: params.companyId,
          companyName: params.companyName,
          mentorshipId: params.mentorshipId,
          challengeTitle: params.challengeTitle,
          report: params.report,
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (response.ok && data.success) {
        const isSimulated = Boolean(data.simulated);
        return {
          success: true,
          emailId: data.emailId || data.id,
          realSent: isSimulated ? false : (data.realSent ?? true),
          simulated: isSimulated,
          message:
            data.message ||
            'Reporte final de Etapa 7 enviado exitosamente vía Resend.',
        };
      }

      const readableError = extractEmailApiError(
        data,
        response.status,
        'Error al despachar el reporte final por correo'
      );
      console.error('Error despachando reporte final Etapa 7:', readableError);
      return {
        success: false,
        error: readableError,
      };
    } catch (error) {
      console.error('Error de red al entregar reporte final Etapa 7:', error);
      return {
        success: false,
        error: extractErrorMessage(error, 'Error de red al entregar reporte final'),
      };
    }
  }
}

export const emailService = EmailService.getInstance();
