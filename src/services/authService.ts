import type { CompanyContext, UserProfile } from '../types/lidacta';
import { normalizeRole } from '../utils/roleUtils';

export interface V2AuthUser {
  id: string;
  companyId: string;
  companyName?: string;
  role: string;
  email: string;
  name: string;
  position?: string;
  area?: string;
  directReports?: number;
  avatarUrl?: string;
  isProfileCompleted?: boolean;
  accountClassification?: string;
}

export interface V2AuthRequestOptions {
  signal?: AbortSignal;
}

export interface V2AuthResult {
  success: boolean;
  authenticated: boolean;
  cancelled?: boolean;
  statusCode: number;
  user?: V2AuthUser;
  csrfToken?: string | null;
  expiresAt?: string;
  code?: string;
  message?: string;
  retryAfterSeconds?: number;
}

const LEGACY_PASSWORD_STORAGE_KEYS = [
  'lidacta_remembered_user',
  'lidacta_v2_remembered_user',
  'lidacta_v2_session_user',
];

const SESSION_STATE_STORAGE_KEYS = [
  'lidacta_v2_current_user_id',
  'lidacta_v2_session_user',
  'lidacta_v2_impersonated_user',
];

export function readCsrfCookie(cookieSource?: string): string | null {
  const raw =
    cookieSource !== undefined
      ? cookieSource
      : typeof document !== 'undefined'
        ? document.cookie
        : '';
  if (!raw) return null;

  for (const part of raw.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex === -1) continue;
    const name = part.slice(0, eqIndex).trim();
    if (name === 'lidacta_csrf') {
      const value = part.slice(eqIndex + 1).trim();
      try {
        return decodeURIComponent(value) || null;
      } catch {
        return value || null;
      }
    }
  }
  return null;
}

export function scrubLegacyPasswordStorage(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      for (const key of LEGACY_PASSWORD_STORAGE_KEYS) {
        localStorage.removeItem(key);
      }
    }
  } catch {}
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem('lidacta_remembered_user');
      sessionStorage.removeItem('lidacta_v2_remembered_user');
    }
  } catch {}
}

export function clearClientSessionStorage(): void {
  scrubLegacyPasswordStorage();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('lidacta_v2_current_user_id');
    }
  } catch {}
  try {
    if (typeof sessionStorage !== 'undefined') {
      for (const key of SESSION_STATE_STORAGE_KEYS) {
        sessionStorage.removeItem(key);
      }
    }
  } catch {}
}

export function mapV2AuthErrorMessage(params: {
  statusCode: number;
  errorCode?: string;
  serverMessage?: string;
  retryAfterSeconds?: number;
}): string {
  const { statusCode, errorCode, serverMessage, retryAfterSeconds } = params;

  if (statusCode === 429 || errorCode === 'LOGIN_RATE_LIMITED') {
    if (retryAfterSeconds && retryAfterSeconds > 0) {
      const minutes = Math.ceil(retryAfterSeconds / 60);
      return `Demasiados intentos de inicio de sesión. Por seguridad, intenta nuevamente en ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}.`;
    }
    return (
      serverMessage ||
      'Demasiados intentos de inicio de sesión. Intenta nuevamente más tarde.'
    );
  }

  if (statusCode === 401) {
    if (errorCode === 'INVALID_CREDENTIALS') {
      return 'Correo o contraseña incorrectos. Verifica tus credenciales e intenta nuevamente.';
    }
    if (
      errorCode === 'SESSION_MISSING' ||
      errorCode === 'SESSION_NOT_FOUND' ||
      errorCode === 'SESSION_INVALID' ||
      errorCode === 'SESSION_EXPIRED' ||
      errorCode === 'SESSION_REVOKED'
    ) {
      return serverMessage || 'Tu sesión ha expirado. Inicia sesión nuevamente.';
    }
    return serverMessage || 'No autorizado. Verifica tus credenciales.';
  }

  if (statusCode === 403) {
    if (errorCode === 'USER_OR_COMPANY_INACTIVE' || errorCode === 'ACCOUNT_INACTIVE') {
      return (
        serverMessage ||
        'Tu cuenta o empresa se encuentra inactiva. Contacta a la administración de Lidacta.'
      );
    }
    if (errorCode === 'CSRF_ORIGIN_FORBIDDEN' || errorCode === 'CSRF_TOKEN_INVALID') {
      return 'La solicitud de seguridad no pudo validarse. Recarga la página e intenta nuevamente.';
    }
    return serverMessage || 'Acceso denegado para esta cuenta.';
  }

  if (statusCode === 400) {
    return (
      serverMessage ||
      'Por favor ingresa un correo electrónico válido y tu contraseña.'
    );
  }

  if (statusCode === 503 || errorCode === 'DB_NOT_CONFIGURED' || errorCode === 'DB_CONNECTION_ERROR') {
    return 'El servicio de autenticación no está disponible temporalmente. Intenta nuevamente en unos momentos.';
  }

  if (statusCode >= 500) {
    return 'Ocurrió un error en el servidor al validar tu acceso. Intenta nuevamente.';
  }

  return serverMessage || 'No se pudo iniciar sesión. Intenta nuevamente.';
}

export function normalizeV2AuthUserToProfile(
  authUser: V2AuthUser,
  companies: CompanyContext[] = []
): UserProfile {
  const normalizedRole = normalizeRole(authUser.role);
  const matchedCompany = companies.find((c) => c.id === authUser.companyId);

  const defaultPosition =
    normalizedRole === 'admin'
      ? 'Administradora de Plataforma'
      : normalizedRole === 'hr'
        ? 'Recursos Humanos'
        : 'Líder';

  const companyName =
    authUser.companyName ||
    matchedCompany?.name ||
    (normalizedRole === 'admin' ? 'Lidacta' : '');

  const isCompleted =
    typeof authUser.isProfileCompleted === 'boolean'
      ? authUser.isProfileCompleted
      : normalizedRole === 'admin';

  return {
    id: authUser.id,
    name: authUser.name || 'Usuario Lidacta',
    email: authUser.email,
    role: normalizedRole,
    companyId: authUser.companyId,
    companyName,
    position: authUser.position || defaultPosition,
    area: authUser.area,
    directReports: authUser.directReports,
    avatarUrl: authUser.avatarUrl,
    status: 'active',
    accountClassification: authUser.accountClassification,
    isProfileCompleted: isCompleted,
    isProfileComplete: isCompleted,
    createdAt: new Date().toISOString().split('T')[0],
  };
}

export const UNAUTHENTICATED_USER_PLACEHOLDER: UserProfile = {
  id: '',
  name: '',
  email: '',
  role: 'leader',
  companyId: '',
  companyName: '',
  position: '',
  status: 'inactive',
  createdAt: '',
};

export function resolveAuthoritativeCurrentUser(params: {
  isAuthenticated: boolean;
  isImpersonating: boolean;
  impersonatedUser: UserProfile | null;
  sessionUser: UserProfile | null;
  allUsers: UserProfile[];
  currentUserId: string;
  fallbackAdmin?: UserProfile;
}): UserProfile {
  const {
    isAuthenticated,
    isImpersonating,
    impersonatedUser,
    sessionUser,
    allUsers,
  } = params;

  if (!isAuthenticated || !sessionUser || !sessionUser.id) {
    return UNAUTHENTICATED_USER_PLACEHOLDER;
  }

  if (isImpersonating && impersonatedUser) {
    const live = allUsers.find(
      (u) =>
        u.id === impersonatedUser.id ||
        (impersonatedUser.email &&
          u.email.toLowerCase() === impersonatedUser.email.toLowerCase())
    );
    if (!live) {
      const { password: _ignoredImpPassword, ...safeImp } = impersonatedUser;
      return safeImp;
    }
    const { password: _ignoredLivePassword, ...liveWithoutPassword } = live;
    const { password: _ignoredImpPassword, ...impWithoutPassword } = impersonatedUser;
    return { ...impWithoutPassword, ...liveWithoutPassword };
  }

  const live = allUsers.find(
    (u) =>
      u.id === sessionUser.id ||
      (sessionUser.email &&
        u.email.toLowerCase() === sessionUser.email.toLowerCase())
  );

  if (!live) {
    return sessionUser;
  }

  const { password: _ignoredPassword, ...liveWithoutPassword } = live;
  // Strict priority for verified backend auth identity fields so legacy allUsers/admin profile never overwrites them
  return {
    ...liveWithoutPassword,
    ...sessionUser,
    id: sessionUser.id,
    email: sessionUser.email,
    name: sessionUser.name,
    role: sessionUser.role,
    companyId: sessionUser.companyId,
    companyName: sessionUser.companyName || liveWithoutPassword.companyName || '',
    accountClassification:
      sessionUser.accountClassification || liveWithoutPassword.accountClassification,
    status: sessionUser.status || 'active',
  };
}

async function safeParseJson(response: Response): Promise<Record<string, any> | null> {
  try {
    const parsed = await response.json();
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, any>) : null;
  } catch {
    return null;
  }
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) {
    return true;
  }
  if (!error || typeof error !== 'object') {
    return false;
  }
  const err = error as { name?: unknown; code?: unknown };
  return err.name === 'AbortError' || err.code === 'ABORT_ERR';
}

export const authService = {
  async login(
    email: string,
    password: string,
    options?: V2AuthRequestOptions
  ): Promise<V2AuthResult> {
    if (options?.signal?.aborted) {
      return {
        success: false,
        authenticated: false,
        cancelled: true,
        statusCode: 0,
        code: 'REQUEST_CANCELLED',
        message: 'Solicitud de inicio de sesión cancelada.',
      };
    }

    try {
      const response = await fetch('/api/v2/auth?action=login', {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        signal: options?.signal,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          password,
        }),
      });

      const data = await safeParseJson(response);
      const retryHeader = response.headers.get('Retry-After');
      const retryAfterSeconds = retryHeader ? parseInt(retryHeader, 10) : undefined;

      if (!response.ok || !data?.success || !data?.authenticated || !data?.user) {
        const errorCode = typeof data?.error === 'string' ? data.error : undefined;
        return {
          success: false,
          authenticated: false,
          cancelled: false,
          statusCode: response.status,
          code: errorCode,
          retryAfterSeconds: Number.isFinite(retryAfterSeconds) ? retryAfterSeconds : undefined,
          message: mapV2AuthErrorMessage({
            statusCode: response.status,
            errorCode,
            serverMessage: typeof data?.message === 'string' ? data.message : undefined,
            retryAfterSeconds: Number.isFinite(retryAfterSeconds) ? retryAfterSeconds : undefined,
          }),
        };
      }

      return {
        success: true,
        authenticated: true,
        cancelled: false,
        statusCode: response.status,
        user: data.user as V2AuthUser,
        csrfToken:
          (typeof data.csrfToken === 'string' && data.csrfToken) ||
          readCsrfCookie() ||
          null,
        expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : undefined,
      };
    } catch (err) {
      if (isAbortError(err, options?.signal)) {
        return {
          success: false,
          authenticated: false,
          cancelled: true,
          statusCode: 0,
          code: 'REQUEST_CANCELLED',
          message: 'Solicitud de inicio de sesión cancelada.',
        };
      }

      return {
        success: false,
        authenticated: false,
        cancelled: false,
        statusCode: 0,
        code: 'NETWORK_ERROR',
        message:
          'No pudimos conectar con el servicio de autenticación. Verifica tu conexión e intenta nuevamente.',
      };
    }
  },

  async fetchSession(options?: V2AuthRequestOptions): Promise<V2AuthResult> {
    if (options?.signal?.aborted) {
      return {
        success: false,
        authenticated: false,
        cancelled: true,
        statusCode: 0,
        code: 'REQUEST_CANCELLED',
        message: 'Verificación de sesión cancelada.',
      };
    }

    try {
      const response = await fetch('/api/v2/auth?action=session', {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        signal: options?.signal,
        headers: {
          Accept: 'application/json',
        },
      });

      const data = await safeParseJson(response);

      if (!response.ok || !data?.success || !data?.authenticated || !data?.user) {
        const errorCode = typeof data?.error === 'string' ? data.error : undefined;
        return {
          success: false,
          authenticated: false,
          cancelled: false,
          statusCode: response.status,
          code: errorCode,
          message: mapV2AuthErrorMessage({
            statusCode: response.status,
            errorCode,
            serverMessage: typeof data?.message === 'string' ? data.message : undefined,
          }),
        };
      }

      return {
        success: true,
        authenticated: true,
        cancelled: false,
        statusCode: response.status,
        user: data.user as V2AuthUser,
        csrfToken:
          (typeof data.csrfToken === 'string' && data.csrfToken) ||
          readCsrfCookie() ||
          null,
        expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : undefined,
      };
    } catch (err) {
      if (isAbortError(err, options?.signal)) {
        return {
          success: false,
          authenticated: false,
          cancelled: true,
          statusCode: 0,
          code: 'REQUEST_CANCELLED',
          message: 'Verificación de sesión cancelada.',
        };
      }

      return {
        success: false,
        authenticated: false,
        cancelled: false,
        statusCode: 0,
        code: 'NETWORK_ERROR',
        message: 'No se pudo verificar la sesión actual con el servidor.',
      };
    }
  },

  async logout(csrfToken?: string | null): Promise<{ success: boolean; statusCode: number }> {
    const resolvedCsrf = csrfToken || readCsrfCookie() || '';
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (resolvedCsrf) {
      headers['X-CSRF-Token'] = resolvedCsrf;
    }

    try {
      const response = await fetch('/api/v2/auth?action=logout', {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers,
      });
      return { success: response.ok, statusCode: response.status };
    } catch {
      return { success: false, statusCode: 0 };
    }
  },

  async requestPasswordReset(
    email: string
  ): Promise<{ success: boolean; statusCode: number; message: string; code?: string }> {
    try {
      const response = await fetch('/api/v2/auth?action=request-reset', {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ email: email.trim().toLowerCase() }),
      });

      const data = await safeParseJson(response);
      if (!response.ok || !data?.success) {
        return {
          success: false,
          statusCode: response.status,
          code: typeof data?.error === 'string' ? data.error : undefined,
          message:
            (typeof data?.message === 'string' && data.message) ||
            'No se pudo procesar la solicitud de recuperación.',
        };
      }

      return {
        success: true,
        statusCode: response.status,
        message:
          (typeof data.message === 'string' && data.message) ||
          'Si el correo corresponde a una cuenta activa, se generará un enlace de recuperación.',
      };
    } catch {
      return {
        success: false,
        statusCode: 0,
        code: 'NETWORK_ERROR',
        message: 'No pudimos conectar con el servidor. Verifica tu conexión e intenta nuevamente.',
      };
    }
  },

  async confirmPasswordReset(
    token: string,
    newPassword: string
  ): Promise<{ success: boolean; statusCode: number; message: string; code?: string }> {
    try {
      const response = await fetch('/api/v2/auth?action=confirm-reset', {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          token: token.trim(),
          newPassword,
        }),
      });

      const data = await safeParseJson(response);
      if (!response.ok || !data?.success) {
        return {
          success: false,
          statusCode: response.status,
          code: typeof data?.error === 'string' ? data.error : undefined,
          message:
            (typeof data?.message === 'string' && data.message) ||
            'El enlace o token de recuperación no es válido o ya expiró.',
        };
      }

      return {
        success: true,
        statusCode: response.status,
        message:
          (typeof data.message === 'string' && data.message) ||
          'Contraseña actualizada correctamente. Ya puedes iniciar sesión.',
      };
    } catch {
      return {
        success: false,
        statusCode: 0,
        code: 'NETWORK_ERROR',
        message: 'No pudimos conectar con el servidor. Verifica tu conexión e intenta nuevamente.',
      };
    }
  },
};

export type AuthOperationIntent = 'hydrate' | 'login' | 'logout';

export interface AuthSessionCommitPayload {
  user: V2AuthUser;
  csrfToken: string | null;
  expiresAt?: string;
}

export interface AuthControllerLoginResult {
  success: boolean;
  cancelled?: boolean;
  code?: string;
  message?: string;
  user?: V2AuthUser;
  csrfToken?: string | null;
}

export interface AuthConcurrencyControllerDeps {
  fetchSession: (options?: V2AuthRequestOptions) => Promise<V2AuthResult>;
  login: (
    email: string,
    password: string,
    options?: V2AuthRequestOptions
  ) => Promise<V2AuthResult>;
  logout: (csrfToken?: string | null) => Promise<{ success: boolean; statusCode: number }>;
  onAuthenticated: (
    payload: AuthSessionCommitPayload,
    source: 'hydrate' | 'login'
  ) => void;
  onUnauthenticated: (source: 'hydrate' | 'logout') => void;
  onHydrationSettled?: () => void;
}

export interface AuthConcurrencyController {
  hydrate: () => Promise<V2AuthResult>;
  cancelHydration: () => void;
  login: (email: string, password: string) => Promise<AuthControllerLoginResult>;
  logout: (explicitCsrfToken?: string | null) => Promise<{ success: boolean; statusCode: number }>;
  getGeneration: () => number;
  hasPendingLogout: () => boolean;
  hasPendingLogin: () => boolean;
}

export function createAuthConcurrencyController(
  deps: AuthConcurrencyControllerDeps
): AuthConcurrencyController {
  let generation = 0;
  let latestIntent: AuthOperationIntent | null = null;
  let activeHydrateAbort: AbortController | null = null;
  let activeLoginAbort: AbortController | null = null;
  let pendingLogoutPromise: Promise<{ success: boolean; statusCode: number }> | null = null;
  let pendingLoginPromise: Promise<AuthControllerLoginResult> | null = null;
  let currentCsrfToken: string | null = null;

  const getLatestIntent = (): AuthOperationIntent | null => latestIntent;
  const getPendingLogout = (): Promise<{ success: boolean; statusCode: number }> | null =>
    pendingLogoutPromise;

  const abortInFlightReadsAndLogins = () => {
    if (activeHydrateAbort) {
      activeHydrateAbort.abort();
      activeHydrateAbort = null;
    }
    if (activeLoginAbort) {
      activeLoginAbort.abort();
      activeLoginAbort = null;
    }
  };

  const createController = (): AbortController | null =>
    typeof AbortController !== 'undefined' ? new AbortController() : null;

  const enqueueLogout = (
    tokenToRevoke: string | null
  ): Promise<{ success: boolean; statusCode: number }> => {
    const prevLogout = pendingLogoutPromise;
    let trackedPromise!: Promise<{ success: boolean; statusCode: number }>;
    trackedPromise = (async () => {
      if (prevLogout) {
        try {
          await prevLogout;
        } catch {
          // Prior logout error must not block subsequent revocation
        }
      }
      try {
        return await deps.logout(tokenToRevoke);
      } catch {
        return { success: false, statusCode: 0 };
      } finally {
        if (pendingLogoutPromise === trackedPromise) {
          pendingLogoutPromise = null;
        }
      }
    })();

    pendingLogoutPromise = trackedPromise;
    return trackedPromise;
  };

  return {
    getGeneration: () => generation,
    hasPendingLogout: () => pendingLogoutPromise !== null,
    hasPendingLogin: () => pendingLoginPromise !== null,

    cancelHydration: () => {
      if (activeHydrateAbort) {
        activeHydrateAbort.abort();
        activeHydrateAbort = null;
      }
      if (getLatestIntent() === 'hydrate') {
        generation += 1;
      }
    },

    async hydrate(): Promise<V2AuthResult> {
      const requestGeneration = ++generation;
      latestIntent = 'hydrate';

      if (activeHydrateAbort) {
        activeHydrateAbort.abort();
      }
      const abortController = createController();
      activeHydrateAbort = abortController;

      try {
        const res = await deps.fetchSession(
          abortController ? { signal: abortController.signal } : undefined
        );

        if (activeHydrateAbort === abortController) {
          activeHydrateAbort = null;
        }

        if (generation !== requestGeneration || res.cancelled || res.code === 'REQUEST_CANCELLED') {
          return {
            ...res,
            success: false,
            authenticated: false,
            cancelled: true,
            code: 'REQUEST_CANCELLED',
          };
        }

        if (res.success && res.authenticated && res.user) {
          currentCsrfToken = res.csrfToken || null;
          deps.onAuthenticated(
            {
              user: res.user,
              csrfToken: currentCsrfToken,
              expiresAt: res.expiresAt,
            },
            'hydrate'
          );
        } else {
          currentCsrfToken = null;
          deps.onUnauthenticated('hydrate');
        }

        return res;
      } finally {
        if (activeHydrateAbort === abortController) {
          activeHydrateAbort = null;
        }
        if (generation === requestGeneration) {
          deps.onHydrationSettled?.();
        }
      }
    },

    async login(email: string, password: string): Promise<AuthControllerLoginResult> {
      const cleanEmail = email.trim().toLowerCase();
      const cleanPassword = (password || '').trim();

      if (!cleanEmail || !cleanPassword) {
        return {
          success: false,
          cancelled: false,
          code: 'INVALID_LOGIN_INPUT',
          message: 'Por favor ingresa tu correo electrónico y contraseña.',
        };
      }

      const requestGeneration = ++generation;
      latestIntent = 'login';
      abortInFlightReadsAndLogins();

      const prevLogin = pendingLoginPromise;
      let loginExecutionPromise!: Promise<AuthControllerLoginResult>;
      loginExecutionPromise = (async () => {
        try {
          if (prevLogin) {
            try {
              await prevLogin;
            } catch {
              // Prior login rejection must not stall a newer login
            }
          }

          if (generation !== requestGeneration) {
            return {
              success: false,
              cancelled: true,
              code: 'REQUEST_CANCELLED',
              message: 'Solicitud de inicio de sesión cancelada.',
            };
          }

          // Wait for any active logout or compensatory revocation queued by an earlier invalidated login
          while (getPendingLogout()) {
            const priorLogout = getPendingLogout();
            if (priorLogout) {
              try {
                await priorLogout;
              } catch {
                // Logout transport error must not block a subsequent login if generation is still current
              }
            }
            if (generation !== requestGeneration) {
              return {
                success: false,
                cancelled: true,
                code: 'REQUEST_CANCELLED',
                message: 'Solicitud de inicio de sesión cancelada.',
              };
            }
          }

          const abortController = createController();
          activeLoginAbort = abortController;

          let result: V2AuthResult;
          try {
            result = await deps.login(
              cleanEmail,
              cleanPassword,
              abortController ? { signal: abortController.signal } : undefined
            );
          } catch (err) {
            if (isAbortError(err, abortController?.signal)) {
              return {
                success: false,
                cancelled: true,
                code: 'REQUEST_CANCELLED',
                message: 'Solicitud de inicio de sesión cancelada.',
              };
            }
            return {
              success: false,
              cancelled: false,
              code: 'NETWORK_ERROR',
              message:
                'No pudimos conectar con el servicio de autenticación. Verifica tu conexión e intenta nuevamente.',
            };
          } finally {
            if (activeLoginAbort === abortController) {
              activeLoginAbort = null;
            }
          }

          if (generation !== requestGeneration) {
            // Only revoke on server if user logged out and no newer login replaced this request;
            // register through enqueueLogout so any later login waits for this revocation before its POST.
            if (result.authenticated && getLatestIntent() === 'logout') {
              void enqueueLogout(result.csrfToken ?? null);
            }
            return {
              success: false,
              cancelled: true,
              code: 'REQUEST_CANCELLED',
              message: 'Solicitud de inicio de sesión cancelada.',
            };
          }

          if (result.cancelled || result.code === 'REQUEST_CANCELLED') {
            return {
              success: false,
              cancelled: true,
              code: 'REQUEST_CANCELLED',
              message: result.message || 'Solicitud de inicio de sesión cancelada.',
            };
          }

          if (!result.success || !result.authenticated || !result.user) {
            return {
              success: false,
              cancelled: false,
              code: result.code,
              message:
                result.message ||
                'No se pudo iniciar sesión. Verifica tus credenciales.',
            };
          }

          currentCsrfToken = result.csrfToken || null;
          deps.onAuthenticated(
            {
              user: result.user,
              csrfToken: currentCsrfToken,
              expiresAt: result.expiresAt,
            },
            'login'
          );

          return {
            success: true,
            cancelled: false,
            user: result.user,
            csrfToken: currentCsrfToken,
          };
        } finally {
          if (pendingLoginPromise === loginExecutionPromise) {
            pendingLoginPromise = null;
          }
        }
      })();

      pendingLoginPromise = loginExecutionPromise;
      return loginExecutionPromise;
    },

    async logout(
      explicitCsrfToken?: string | null
    ): Promise<{ success: boolean; statusCode: number }> {
      ++generation;
      latestIntent = 'logout';
      abortInFlightReadsAndLogins();

      const tokenToRevoke = explicitCsrfToken ?? currentCsrfToken;
      currentCsrfToken = null;
      deps.onUnauthenticated('logout');

      return enqueueLogout(tokenToRevoke);
    },
  };
}
