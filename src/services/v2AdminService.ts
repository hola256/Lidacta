import type {
  CompanyContext,
  CompanySeatUsageReportDto,
  InvitationItem,
  UserProfile,
} from '../types/lidacta';
import { readCsrfCookie } from './authService';
import { safeString } from '../utils/safeError';

function getApiBaseUrl(): string {
  if (typeof window !== 'undefined' && window.location) {
    return '';
  }
  try {
    if (typeof process !== 'undefined' && process?.env?.API_BASE_URL) {
      return process.env.API_BASE_URL;
    }
  } catch {}
  return 'http://localhost:3000';
}

function buildJsonHeaders(includeCsrf: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (includeCsrf) {
    const csrf = readCsrfCookie();
    if (csrf) {
      headers['X-CSRF-Token'] = csrf;
    }
  }
  return headers;
}

export interface V2ServiceResult<T = unknown> {
  success: boolean;
  statusCode: number;
  data?: T;
  error?: string;
  message?: string;
}

export const v2AdminService = {
  async getCompanies(): Promise<V2ServiceResult<{ companies: CompanyContext[] }>> {
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/v2/companies?scope=catalog`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json?.success || !Array.isArray(json.companies)) {
        const errorDetail = safeString(
          json?.error || json?.message,
          `Error del servidor (HTTP ${response.status})`
        );
        return {
          success: false,
          statusCode: response.status,
          error: errorDetail,
          message: safeString(json?.message || json?.error, 'No se pudieron obtener las empresas.'),
        };
      }
      return {
        success: true,
        statusCode: response.status,
        data: { companies: json.companies as CompanyContext[] },
      };
    } catch (err: any) {
      return {
        success: false,
        statusCode: 0,
        error: 'NETWORK_ERROR',
        message: safeString(err?.message, 'No se pudo conectar con el servidor de empresas.'),
      };
    }
  },

  async createCompany(payload: {
    id?: string;
    name: string;
    leaderSeatLimit?: number;
    hrSeatLimit?: number;
    isTestCompany?: boolean;
    industry?: string;
    values?: string;
    philosophy?: string;
    culture?: string;
    workRhythm?: string;
    expectedCompetencies?: string[];
    webLinks?: { title: string; url: string }[];
    attachments?: { name: string; size: string; type: string; date: string }[];
  }): Promise<V2ServiceResult<{ company: CompanyContext }>> {
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/v2/companies`, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: buildJsonHeaders(true),
        body: JSON.stringify(payload),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json?.success || !json?.company) {
        const errorDetail = safeString(
          json?.error || json?.message,
          `Error del servidor (HTTP ${response.status})`
        );
        return {
          success: false,
          statusCode: response.status,
          error: errorDetail,
          message: safeString(json?.message || json?.error, 'No se pudo crear la empresa.'),
        };
      }
      return {
        success: true,
        statusCode: response.status,
        data: { company: json.company as CompanyContext },
      };
    } catch (err: any) {
      return {
        success: false,
        statusCode: 0,
        error: 'NETWORK_ERROR',
        message: safeString(err?.message, 'No se pudo conectar con el servidor para crear la empresa.'),
      };
    }
  },

  async updateCompanyContext(
    companyId: string,
    updates: Partial<CompanyContext>
  ): Promise<V2ServiceResult<{ company: CompanyContext }>> {
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/v2/companies?action=context`, {
        method: 'PATCH',
        credentials: 'include',
        cache: 'no-store',
        headers: buildJsonHeaders(true),
        body: JSON.stringify({ companyId, ...updates }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json?.success || !json?.company) {
        const errorDetail = safeString(
          json?.error || json?.message,
          `Error del servidor (HTTP ${response.status})`
        );
        return {
          success: false,
          statusCode: response.status,
          error: errorDetail,
          message: safeString(json?.message || json?.error, 'No se pudo actualizar el contexto empresarial.'),
        };
      }
      return {
        success: true,
        statusCode: response.status,
        data: { company: json.company as CompanyContext },
      };
    } catch (err: any) {
      return {
        success: false,
        statusCode: 0,
        error: 'NETWORK_ERROR',
        message: safeString(err?.message, 'No se pudo conectar con el servidor para actualizar la empresa.'),
      };
    }
  },

  async getCompanySeatUsage(
    companyId: string
  ): Promise<V2ServiceResult<CompanySeatUsageReportDto>> {
    try {
      const response = await fetch(
        `${getApiBaseUrl()}/api/v2/companies?companyId=${encodeURIComponent(companyId)}`,
        {
          method: 'GET',
          credentials: 'include',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        }
      );
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json?.success || !json?.company || !json?.usage) {
        const errorDetail = safeString(
          json?.error || json?.message,
          `Error del servidor (HTTP ${response.status})`
        );
        return {
          success: false,
          statusCode: response.status,
          error: errorDetail,
          message: safeString(json?.message || json?.error, 'No se pudieron consultar los cupos.'),
        };
      }
      return {
        success: true,
        statusCode: response.status,
        data: {
          company: json.company,
          usage: json.usage,
        } as CompanySeatUsageReportDto,
      };
    } catch (err: any) {
      return {
        success: false,
        statusCode: 0,
        error: 'NETWORK_ERROR',
        message: safeString(err?.message, 'No se pudo conectar con el servidor de cupos.'),
      };
    }
  },

  async updateCompanyQuotas(payload: {
    companyId: string;
    leaderSeatLimit: number;
    hrSeatLimit: number;
    reason?: string;
  }): Promise<V2ServiceResult<CompanySeatUsageReportDto>> {
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/v2/companies?action=quotas`, {
        method: 'PATCH',
        credentials: 'include',
        cache: 'no-store',
        headers: buildJsonHeaders(true),
        body: JSON.stringify(payload),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json?.success || !json?.company || !json?.usage) {
        const errorDetail = safeString(
          json?.error || json?.message,
          `Error del servidor (HTTP ${response.status})`
        );
        return {
          success: false,
          statusCode: response.status,
          error: errorDetail,
          message: safeString(json?.message || json?.error, 'No se pudieron actualizar los cupos.'),
        };
      }
      return {
        success: true,
        statusCode: response.status,
        data: {
          company: json.company,
          usage: json.usage,
        } as CompanySeatUsageReportDto,
      };
    } catch (err: any) {
      return {
        success: false,
        statusCode: 0,
        error: 'NETWORK_ERROR',
        message: safeString(err?.message, 'No se pudo conectar con el servidor de cupos.'),
      };
    }
  },

  async getInvitations(
    companyId: string
  ): Promise<V2ServiceResult<{ invitations: InvitationItem[] }>> {
    try {
      const response = await fetch(
        `${getApiBaseUrl()}/api/v2/invitations?companyId=${encodeURIComponent(companyId)}`,
        {
          method: 'GET',
          credentials: 'include',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        }
      );
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json?.success || !Array.isArray(json.invitations)) {
        const errorDetail = safeString(
          json?.error || json?.message,
          `Error del servidor (HTTP ${response.status})`
        );
        return {
          success: false,
          statusCode: response.status,
          error: errorDetail,
          message: safeString(json?.message || json?.error, 'No se pudieron consultar las invitaciones.'),
        };
      }
      return {
        success: true,
        statusCode: response.status,
        data: { invitations: json.invitations as InvitationItem[] },
      };
    } catch (err: any) {
      return {
        success: false,
        statusCode: 0,
        error: 'NETWORK_ERROR',
        message: safeString(err?.message, 'No se pudo conectar con el servidor de invitaciones.'),
      };
    }
  },

  async createInvitation(payload: {
    companyId: string;
    email: string;
    role: 'leader' | 'hr';
  }): Promise<
    V2ServiceResult<{
      invitation: InvitationItem;
      invitationToken?: string;
      invitationPath?: string;
      invitationUrl?: string;
      emailSent: boolean;
      emailId?: string;
      emailErrorCode?: string;
      emailError?: string;
    }>
  > {
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/v2/invitations`, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: buildJsonHeaders(true),
        body: JSON.stringify(payload),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json?.success || !json?.invitation) {
        const errorDetail = safeString(
          json?.error || json?.message,
          `Error del servidor (HTTP ${response.status})`
        );
        return {
          success: false,
          statusCode: response.status,
          error: errorDetail,
          message: safeString(json?.message || json?.error, 'No se pudo generar la invitación.'),
        };
      }
      return {
        success: true,
        statusCode: response.status,
        data: {
          invitation: json.invitation as InvitationItem,
          invitationToken: typeof json.invitationToken === 'string' ? json.invitationToken : undefined,
          invitationPath: typeof json.invitationPath === 'string' ? json.invitationPath : undefined,
          invitationUrl:
            typeof json.invitationUrl === 'string' && json.invitationUrl.trim()
              ? json.invitationUrl.trim()
              : undefined,
          emailSent: json.emailSent === true,
          emailId:
            typeof json.emailId === 'string' && json.emailId.trim()
              ? json.emailId.trim()
              : undefined,
          emailErrorCode:
            typeof json.emailErrorCode === 'string' && json.emailErrorCode.trim()
              ? json.emailErrorCode.trim()
              : undefined,
          emailError:
            typeof json.emailError === 'string' && json.emailError.trim()
              ? json.emailError.trim()
              : undefined,
        },
      };
    } catch (err: any) {
      return {
        success: false,
        statusCode: 0,
        error: 'NETWORK_ERROR',
        message: safeString(err?.message, 'No se pudo conectar con el servidor para crear la invitación.'),
      };
    }
  },

  async revokeInvitation(invitationId: string): Promise<V2ServiceResult<{ invitation: InvitationItem }>> {
    try {
      const response = await fetch(
        `${getApiBaseUrl()}/api/v2/invitations?id=${encodeURIComponent(invitationId)}`,
        {
          method: 'DELETE',
          credentials: 'include',
          cache: 'no-store',
          headers: buildJsonHeaders(true),
        }
      );
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json?.success || !json?.invitation) {
        const errorDetail = safeString(
          json?.error || json?.message,
          `Error del servidor (HTTP ${response.status})`
        );
        return {
          success: false,
          statusCode: response.status,
          error: errorDetail,
          message: safeString(json?.message || json?.error, 'No se pudo revocar la invitación.'),
        };
      }
      return {
        success: true,
        statusCode: response.status,
        data: { invitation: json.invitation as InvitationItem },
      };
    } catch (err: any) {
      return {
        success: false,
        statusCode: 0,
        error: 'NETWORK_ERROR',
        message: safeString(err?.message, 'No se pudo conectar con el servidor para revocar la invitación.'),
      };
    }
  },

  async acceptInvitation(payload: {
    token: string;
    name: string;
    password: string;
  }): Promise<V2ServiceResult<{ user: UserProfile; invitation: InvitationItem }>> {
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/v2/invitations?action=accept`, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: buildJsonHeaders(false),
        body: JSON.stringify(payload),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json?.success || !json?.user) {
        const errorDetail = safeString(
          json?.error || json?.message,
          `Error del servidor (HTTP ${response.status})`
        );
        return {
          success: false,
          statusCode: response.status,
          error: errorDetail,
          message: safeString(json?.message || json?.error, 'No se pudo aceptar la invitación.'),
        };
      }
      return {
        success: true,
        statusCode: response.status,
        data: {
          user: json.user as UserProfile,
          invitation: json.invitation as InvitationItem,
        },
      };
    } catch (err: any) {
      return {
        success: false,
        statusCode: 0,
        error: 'NETWORK_ERROR',
        message: safeString(err?.message, 'No se pudo conectar con el servidor para aceptar la invitación.'),
      };
    }
  },
};
