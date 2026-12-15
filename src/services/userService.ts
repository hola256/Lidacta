import { UserProfile } from '../types/lidacta';
import { readCsrfCookie } from './authService';
import { safeString } from '../utils/safeError';

export interface UserServiceResponse {
  success: boolean;
  statusCode?: number;
  users: UserProfile[];
  user?: UserProfile;
  deletedId?: string;
  message?: string;
  error?: string;
}

export interface DbHealthStatus {
  connected: boolean;
  latencyMs: number;
  lastChecked: Date;
  usersCount: number;
  dbSource: string;
}

export interface CreateUserPayload {
  name: string;
  email: string;
  role: 'leader' | 'hr' | 'admin';
  companyId: string;
  companyName: string;
  position: string;
  area?: string;
  birthDate?: string;
  fechaNacimiento?: string;
  directReports?: number;
  personasACargo?: number;
  whatsapp?: string;
  status?: 'active' | 'inactive';
  password?: string;
  isProfileCompleted?: boolean;
  isProfileComplete?: boolean;
}

export interface CompleteProfilePayload {
  userId?: string;
  email?: string;
  name?: string;
  role?: string;
  companyId?: string;
  companyName: string;
  position?: string;
  area?: string;
  birthDate: string;
  fechaNacimiento?: string;
  directReports?: number;
  personasACargo?: number;
  whatsapp: string;
}

const LOCAL_USERS_KEY = 'lidacta_users_cache_v3';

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

function getLocalCachedUsers(): UserProfile[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(LOCAL_USERS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {}
  return [];
}

function saveLocalCachedUsers(users: UserProfile[]) {
  try {
    if (typeof localStorage === 'undefined') return;
    const sanitized = users.map((u) => {
      const { password: _ignored, ...safeUser } = u as UserProfile & { password?: string };
      return safeUser as UserProfile;
    });
    localStorage.setItem(LOCAL_USERS_KEY, JSON.stringify(sanitized));
  } catch {}
}

export function clearLocalUsersCache() {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(LOCAL_USERS_KEY);
  } catch {}
}

function buildAuthenticatedJsonHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  const csrfToken = readCsrfCookie();
  if (csrfToken) {
    headers['X-CSRF-Token'] = csrfToken;
  }
  return headers;
}

class UserService {
  private static instance: UserService;

  private constructor() {}

  public static getInstance(): UserService {
    if (!UserService.instance) {
      UserService.instance = new UserService();
    }
    return UserService.instance;
  }

  /**
   * Fetch live canonical users from the authenticated central database endpoint.
   * Never fabricates success when server rejects (401/403) or is unreachable.
   */
  async getUsers(): Promise<UserServiceResponse> {
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/v2/users?view=directory`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          Pragma: 'no-cache',
        },
      });

      const data = await response.json().catch(() => ({}));

      if (response.ok && data.success && Array.isArray(data.users)) {
        saveLocalCachedUsers(data.users);
        return {
          success: true,
          statusCode: response.status,
          users: data.users as UserProfile[],
          message:
            data.message ||
            'Usuarios obtenidos correctamente de la Base de Datos Central.',
        };
      }

      if (response.status === 401 || response.status === 403) {
        clearLocalUsersCache();
      }

      const errorDetail = safeString(
        data?.error || data?.message,
        `Error del servidor (HTTP ${response.status})`
      );
      const messageDetail = safeString(
        data?.message || data?.error,
        'No se pudieron obtener usuarios del servidor central.'
      );

      return {
        success: false,
        statusCode: response.status,
        users: [],
        error: errorDetail,
        message: messageDetail,
      };
    } catch (err: any) {
      const networkError = safeString(err?.message, 'Error de conexión');
      return {
        success: false,
        users: [],
        error: networkError,
        message: 'No se pudo conectar con la Base de Datos Central.',
      };
    }
  }

  /**
   * Legacy user creation client method (calls /api/register only, no /api/users fallback).
   */
  async createUser(payload: CreateUserPayload): Promise<UserServiceResponse> {
    const cached = getLocalCachedUsers();

    try {
      const response = await fetch(`${getApiBaseUrl()}/api/register`, {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthenticatedJsonHeaders(),
        body: JSON.stringify(payload),
      });

      const data = await response.json().catch(() => ({}));

      if (response.ok && data.success) {
        const finalUsers = (data.users as UserProfile[]) || cached;
        saveLocalCachedUsers(finalUsers);
        return {
          success: true,
          statusCode: response.status,
          user: data.user,
          users: finalUsers,
          message: safeString(data.message, 'Usuario registrado exitosamente.'),
        };
      }

      const rawError = data?.error || data?.message;
      const errorDetail = safeString(
        rawError,
        `Error en el servidor al registrar el usuario (HTTP ${response.status})`
      );
      return {
        success: false,
        statusCode: response.status,
        error: errorDetail,
        message: safeString(data?.message || rawError, errorDetail),
        users: cached,
      };
    } catch (err: any) {
      const networkError = safeString(
        err?.message,
        'No se pudo conectar con el servidor para registrar el usuario.'
      );
      return {
        success: false,
        error: networkError,
        message: networkError,
        users: cached,
      };
    }
  }

  /**
   * Update user details via authenticated PUT /api/users/:id only (no legacy POST fallbacks).
   */
  async updateUser(
    userId: string,
    updates: Partial<UserProfile>
  ): Promise<UserServiceResponse> {
    const cached = getLocalCachedUsers();

    try {
      const response = await fetch(
        `${getApiBaseUrl()}/api/v2/users?id=${encodeURIComponent(userId)}`,
        {
          method: 'PUT',
          credentials: 'include',
          headers: buildAuthenticatedJsonHeaders(),
          body: JSON.stringify(updates),
        }
      );

      const data = await response.json().catch(() => ({}));

      if (response.ok && data.success) {
        const finalUsers = Array.isArray(data.users)
          ? (data.users as UserProfile[])
          : data.user
          ? cached.map((u) => (u.id === userId ? (data.user as UserProfile) : u))
          : cached;
        saveLocalCachedUsers(finalUsers);
        return {
          success: true,
          statusCode: response.status,
          user: data.user as UserProfile | undefined,
          users: finalUsers,
          message: safeString(
            data.message,
            'Perfil actualizado correctamente en la Base de Datos Central'
          ),
        };
      }

      const rawError = data?.error || data?.message;
      const errorDetail = safeString(
        rawError,
        `El servidor rechazó la actualización (HTTP ${response.status})`
      );
      return {
        success: false,
        statusCode: response.status,
        error: errorDetail,
        message: safeString(data?.message || rawError, errorDetail),
        users: cached,
      };
    } catch (err: any) {
      const networkError = safeString(err?.message, 'Error de conexión');
      return {
        success: false,
        error: networkError,
        message: 'No se pudo conectar con el servidor para actualizar el perfil.',
        users: cached,
      };
    }
  }

  /**
   * Call DELETE /api/users/:id with session credentials & CSRF (no legacy POST fallbacks or fake success).
   */
  async deleteUser(userId: string): Promise<UserServiceResponse> {
    const cached = getLocalCachedUsers();

    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      const csrfToken = readCsrfCookie();
      if (csrfToken) {
        headers['X-CSRF-Token'] = csrfToken;
      }

      const response = await fetch(
        `${getApiBaseUrl()}/api/users/${encodeURIComponent(userId)}`,
        {
          method: 'DELETE',
          credentials: 'include',
          headers,
        }
      );

      const data = await response.json().catch(() => ({}));
      if (response.ok && data.success) {
        const finalUsers = Array.isArray(data.users)
          ? (data.users as UserProfile[])
          : cached.filter((u) => u.id !== userId);
        saveLocalCachedUsers(finalUsers);
        return {
          success: true,
          statusCode: response.status,
          deletedId: data.deletedId || userId,
          users: finalUsers,
          message: safeString(
            data.message,
            'Usuario eliminado correctamente de la Base de Datos Central'
          ),
        };
      }

      const rawError = data?.error || data?.message;
      const errorDetail = safeString(
        rawError,
        `El servidor rechazó la operación (HTTP ${response.status})`
      );
      return {
        success: false,
        statusCode: response.status,
        error: errorDetail,
        message: safeString(data?.message || rawError, errorDetail),
        users: cached,
      };
    } catch (err: any) {
      const networkError = safeString(err?.message, 'Error de conexión');
      return {
        success: false,
        error: networkError,
        message: 'No se pudo conectar con el servidor para eliminar el usuario.',
        users: cached,
      };
    }
  }

  /**
   * Deactivate user and revoke sessions via PATCH /api/v2/users?action=deactivate.
   */
  async deactivateUserV2(userId: string): Promise<UserServiceResponse> {
    const cached = getLocalCachedUsers();

    try {
      const response = await fetch(
        `${getApiBaseUrl()}/api/v2/users?action=deactivate`,
        {
          method: 'PATCH',
          credentials: 'include',
          headers: buildAuthenticatedJsonHeaders(),
          body: JSON.stringify({ userId }),
        }
      );

      const data = await response.json().catch(() => ({}));
      if (response.ok && data.success) {
        const updatedUser = data.user as UserProfile | undefined;
        const finalUsers = updatedUser
          ? cached.map((u) => (u.id === userId ? { ...u, ...updatedUser, status: 'inactive' as const } : u))
          : cached.map((u) => (u.id === userId ? { ...u, status: 'inactive' as const } : u));
        saveLocalCachedUsers(finalUsers);
        return {
          success: true,
          statusCode: response.status,
          user: updatedUser,
          deletedId: userId,
          users: finalUsers,
          message: safeString(
            data.message,
            'Usuario desactivado y sesiones revocadas en la Base de Datos Central.'
          ),
        };
      }

      const rawError = data?.error || data?.message;
      const errorDetail = safeString(
        rawError,
        `El servidor rechazó la desactivación (HTTP ${response.status})`
      );
      return {
        success: false,
        statusCode: response.status,
        error: errorDetail,
        message: safeString(data?.message || rawError, errorDetail),
        users: cached,
      };
    } catch (err: any) {
      const networkError = safeString(err?.message, 'Error de conexión');
      return {
        success: false,
        error: networkError,
        message: 'No se pudo conectar con el servidor para desactivar el usuario.',
        users: cached,
      };
    }
  }

  /**
   * Complete authenticated user's own profile via POST /api/v2/users?action=complete-profile.
   * Persists local flags strictly after server confirmation.
   */
  async completeProfile(
    payload: CompleteProfilePayload
  ): Promise<UserServiceResponse> {
    const cached = getLocalCachedUsers();

    try {
      const response = await fetch(
        `${getApiBaseUrl()}/api/v2/users?action=complete-profile`,
        {
          method: 'POST',
          credentials: 'include',
          headers: buildAuthenticatedJsonHeaders(),
          body: JSON.stringify(payload),
        }
      );

      const data = await response.json().catch(() => ({}));

      if (response.ok && data.success) {
        const finalUser = data.user as UserProfile | undefined;
        const finalUsers = Array.isArray(data.users)
          ? (data.users as UserProfile[])
          : cached;
        saveLocalCachedUsers(finalUsers);
        try {
          if (typeof localStorage !== 'undefined' && finalUser?.id) {
            localStorage.setItem(
              `lidacta_profile_completed_${finalUser.id}`,
              'true'
            );
            if (finalUser.email) {
              localStorage.setItem(
                `lidacta_profile_completed_${finalUser.email.toLowerCase()}`,
                'true'
              );
            }
          }
        } catch {}
        return {
          success: true,
          statusCode: response.status,
          user: finalUser,
          users: finalUsers,
          message: safeString(
            data.message,
            'Perfil completado y guardado permanentemente en la Base de Datos Central.'
          ),
        };
      }

      const rawError = data?.error || data?.message;
      const errorDetail = safeString(
        rawError,
        `No se pudo completar el perfil (HTTP ${response.status})`
      );
      return {
        success: false,
        statusCode: response.status,
        error: errorDetail,
        message: safeString(data?.message || rawError, errorDetail),
        users: cached,
      };
    } catch (err: any) {
      const networkError = safeString(err?.message, 'Error de conexión');
      return {
        success: false,
        error: networkError,
        message: 'No se pudo conectar con el servidor para completar el perfil.',
        users: cached,
      };
    }
  }

  /**
   * Check real health, connectivity, and latency of the database backend.
   */
  async checkDbHealth(): Promise<DbHealthStatus> {
    const startTime = performance.now();
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/health`, {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });

      const latencyMs = Math.round(performance.now() - startTime);

      if (response.ok) {
        const data = await response.json();
        return {
          connected: true,
          latencyMs,
          lastChecked: new Date(),
          usersCount: data.usersCount || 0,
          dbSource:
            data.dbSource ||
            data.databaseFile ||
            'Base de Datos Central (users.json)',
        };
      }

      return {
        connected: false,
        latencyMs,
        lastChecked: new Date(),
        usersCount: getLocalCachedUsers().length,
        dbSource: 'Almacenamiento Local Resiliente',
      };
    } catch {
      return {
        connected: false,
        latencyMs: Math.round(performance.now() - startTime),
        lastChecked: new Date(),
        usersCount: getLocalCachedUsers().length,
        dbSource: 'Almacenamiento Local',
      };
    }
  }
}

export const userService = UserService.getInstance();
