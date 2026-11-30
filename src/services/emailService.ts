import { UserProfile, FinalFeedbackReport } from '../types/lidacta';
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

export interface EmailServiceOptions {
  to: string;
  subject: string;
  html?: string;
  text?: string;
  replyTo?: string;
  type?: string;
  userId?: string;
  name?: string;
  role?: string;
  companyName?: string;
  inviteUrl?: string;
}

export interface EmailServiceResult {
  success: boolean;
  message?: string;
  emailId?: string;
  error?: string;
  realSent?: boolean;
  simulated?: boolean;
}

function getEnvVar(key: string, defaultValue: string): string {
  try {
    if (typeof process !== 'undefined' && process?.env && process.env[key]) {
      return process.env[key]!;
    }
  } catch {}
  return defaultValue;
}

export const DEFAULT_FROM = getEnvVar('RESEND_FROM_EMAIL', 'Lidacta <notificaciones@taniapadierna.com>');
export const DEFAULT_REPLY_TO = getEnvVar('RESEND_REPLY_TO', 'hola@lidacta.com');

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

/**
 * Servicio Centralizado de Correos Transaccionales Lidacta (Resend).
 * Maneja fallbacks seguros y captura de errores sin interrumpir la creación de usuarios.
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
   * Envía un correo de bienvenida oficial con await y try/catch que registra fallos sin detener el registro.
   */
  async sendWelcomeEmail(user: Partial<UserProfile>): Promise<EmailServiceResult> {
    if (!user.email) {
      return { success: false, error: 'El usuario no tiene correo electrónico válido.' };
    }

    try {
      const response = await fetch(`${getApiBaseUrl()}/api/send-email`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          to: user.email,
          email: user.email,
          name: user.name || 'Líder Lidacta',
          role: user.role || 'leader',
          companyName: user.companyName || 'Industrias Nexus Automotriz',
          type: 'welcome',
          subject: `¡Te damos la bienvenida a Lidacta, ${user.name || 'Líder'}!`,
          replyTo: 'hola@lidacta.com',
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (response.ok && data.success) {
        return {
          success: true,
          emailId: data.emailId || data.id,
          realSent: data.realSent ?? true,
          message: data.message || 'Correo de bienvenida enviado exitosamente.',
        };
      }

      const readableError = extractEmailApiError(
        data,
        response.status,
        'Error al despachar correo de bienvenida'
      );
      console.error('Resend delivery failed:', readableError);
      return {
        success: false,
        error: readableError,
      };
    } catch (error) {
      console.error('Resend delivery failed:', error);
      return {
        success: false,
        error: extractErrorMessage(error, 'Error de red al entregar correo'),
      };
    }
  }

  /**
   * Despacho genérico de correo transaccional.
   */
  async sendEmail(options: EmailServiceOptions): Promise<EmailServiceResult> {
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/send-email`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          ...options,
          from: DEFAULT_FROM,
          replyTo: 'hola@lidacta.com',
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (response.ok && data.success) {
        return {
          success: true,
          emailId: data.emailId || data.id,
          realSent: data.realSent ?? true,
          message: data.message,
        };
      }

      const readableError = extractEmailApiError(
        data,
        response.status,
        'Error al despachar el correo'
      );
      console.error('Resend delivery failed:', readableError);
      return {
        success: false,
        error: readableError,
      };
    } catch (error) {
      console.error('Resend delivery failed:', error);
      return {
        success: false,
        error: extractErrorMessage(error, 'Error de red al entregar correo'),
      };
    }
  }

  /**
   * Envía correo de acompañamiento de Etapa 5 (48 horas) al Líder.
   */
  async sendStage5FollowUp48h(params: {
    leaderEmail: string;
    leaderName: string;
    companyName?: string;
    challengeTitle?: string;
    actionPlan?: any;
  }): Promise<EmailServiceResult> {
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/send-email`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          to: params.leaderEmail,
          email: params.leaderEmail,
          name: params.leaderName,
          companyName: params.companyName,
          challengeTitle: params.challengeTitle,
          actionPlan: params.actionPlan,
          type: 'stage5_48h',
          subject: 'Apoyo continuo para revisar el primer paso de tu compromiso en Lidacta',
          replyTo: 'hola@lidacta.com',
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (response.ok && data.success) {
        return {
          success: true,
          emailId: data.emailId || data.id,
          realSent: data.realSent ?? true,
          message: data.message || 'Correo de apoyo 48h enviado exitosamente.',
        };
      }
      return {
        success: false,
        error: extractEmailApiError(data, response.status, 'Error al despachar correo 48h'),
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
   * Envía correo de acompañamiento de Etapa 5 (5 días) al Líder.
   */
  async sendStage5FollowUp5d(params: {
    leaderEmail: string;
    leaderName: string;
    companyName?: string;
    challengeTitle?: string;
    actionPlan?: any;
  }): Promise<EmailServiceResult> {
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/send-email`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          to: params.leaderEmail,
          email: params.leaderEmail,
          name: params.leaderName,
          companyName: params.companyName,
          challengeTitle: params.challengeTitle,
          actionPlan: params.actionPlan,
          type: 'stage5_5d',
          subject: 'Seguimiento de tu plan de acción en Lidacta: consolidando avances hacia la Etapa 6',
          replyTo: 'hola@lidacta.com',
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (response.ok && data.success) {
        return {
          success: true,
          emailId: data.emailId || data.id,
          realSent: data.realSent ?? true,
          message: data.message || 'Correo de seguimiento 5d enviado exitosamente.',
        };
      }
      return {
        success: false,
        error: extractEmailApiError(data, response.status, 'Error al despachar correo 5d'),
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
    leaderEmail: string;
    leaderName: string;
    companyName?: string;
    challengeTitle?: string;
    leaderPosition?: string;
    leaderArea?: string;
    leaderWhatsapp?: string;
    lastActiveAt?: string;
    lastActiveFormatted?: string;
    actionPlan?: any;
  }): Promise<EmailServiceResult> {
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/send-email`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          to: 'hola@lidacta.com',
          email: 'hola@lidacta.com',
          leaderEmail: params.leaderEmail,
          leaderName: params.leaderName,
          companyName: params.companyName,
          challengeTitle: params.challengeTitle,
          leaderPosition: params.leaderPosition,
          leaderArea: params.leaderArea,
          leaderWhatsapp: params.leaderWhatsapp,
          lastActiveAt: params.lastActiveAt,
          lastActiveFormatted: params.lastActiveFormatted,
          actionPlan: params.actionPlan,
          type: 'stage5_inactivity_admin',
          subject: `🚨 Alerta de Inactividad (Día 8): ${params.leaderName} (${params.companyName || 'Empresa'}) sin avances en Etapa 5`,
          replyTo: params.leaderEmail || 'hola@lidacta.com',
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (response.ok && data.success) {
        return {
          success: true,
          emailId: data.emailId || data.id,
          realSent: data.realSent ?? true,
          message: data.message || 'Alerta de inactividad Día 8 enviada a Administradora.',
        };
      }
      return {
        success: false,
        error: extractEmailApiError(data, response.status, 'Error al enviar alerta Día 8'),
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
    leaderEmail?: string;
    leaderName: string;
    companyName?: string;
    currentStage?: number;
    stageName?: string;
    dateTimeFormatted?: string;
    contextSummary: string;
  }): Promise<EmailServiceResult> {
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/send-email`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          to: 'hola@lidacta.com',
          email: 'hola@lidacta.com',
          leaderEmail: params.leaderEmail,
          leaderName: params.leaderName,
          companyName: params.companyName || 'Industrias Nexus Automotriz',
          currentStage: params.currentStage || 1,
          stageName: params.stageName || 'Etapa 1',
          dateTimeFormatted: params.dateTimeFormatted,
          contextSummary: params.contextSummary,
          type: 'therapeutic_alert',
          subject: '[ALERTA LIDACTA] Detección de Caso con Naturaleza Terapéutica',
          replyTo: params.leaderEmail || 'hola@lidacta.com',
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (response.ok && data.success) {
        return {
          success: true,
          emailId: data.emailId || data.id,
          realSent: data.realSent ?? true,
          message: data.message || 'Alerta de límite terapéutico enviada a Administradora.',
        };
      }
      return {
        success: false,
        error: extractEmailApiError(data, response.status, 'Error al enviar alerta terapéutica'),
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
    leaderEmail: string;
    leaderName: string;
    companyName?: string;
    challengeTitle?: string;
    report: FinalFeedbackReport;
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
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          to: cleanEmail,
          email: cleanEmail,
          leaderEmail: cleanEmail,
          name: params.leaderName,
          leaderName: params.leaderName,
          companyName: params.companyName,
          challengeTitle: params.challengeTitle,
          report: params.report,
          type: 'stage7_final_report',
          subject: `Tu Reporte de Retroalimentación de Liderazgo y Autonomía - Lidacta: ${params.leaderName}`,
          replyTo: 'hola@lidacta.com',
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
          message: data.message || 'Reporte final de Etapa 7 enviado exitosamente vía Resend.',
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
