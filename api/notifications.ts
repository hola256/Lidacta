import {
  handleProtectedNotificationsRoute,
  type StoredNotificationRecord,
} from './_db/notificationSecurity.js';
import type { DbQueryExecutor } from './_db/types.js';

// Vercel Serverless Function for /api/notifications, /api/notifications/status, and /api/mentor/request
export const maxDuration = 60; // 60 segundos de timeout

const DEFAULT_NOTIFICATIONS: StoredNotificationRecord[] = [];

let memoryNotifications: StoredNotificationRecord[] = [];

export interface NotificationsHandlerRuntimeDeps {
  dbOverride?: DbQueryExecutor;
  env?: NodeJS.ProcessEnv;
  now?: Date;
  adminProfile?: { name?: string; email?: string; whatsapp?: string };
}

export function resolveNotificationRouteKind(
  req: any
): 'notifications' | 'status' | 'mentor_request' {
  const rawQueryRoute = req?.query?.__notifRoute;
  const queryRoute = Array.isArray(rawQueryRoute)
    ? rawQueryRoute[0]
    : rawQueryRoute;

  if (queryRoute === 'status') return 'status';
  if (queryRoute === 'mentor_request') return 'mentor_request';

  const urlPath = String(req?.url || '')
    .split('?')[0]
    .toLowerCase();
  if (urlPath.endsWith('/notifications/status')) return 'status';
  if (urlPath.endsWith('/mentor/request')) return 'mentor_request';
  return 'notifications';
}

export function resetMemoryNotifications(
  seed: StoredNotificationRecord[] = DEFAULT_NOTIFICATIONS
): void {
  memoryNotifications = seed.map((item) => ({ ...item }));
}

export default async function handler(
  req: any,
  res: any,
  runtimeDeps?: NotificationsHandlerRuntimeDeps
) {
  return handleProtectedNotificationsRoute({
    req,
    res,
    routeKind: resolveNotificationRouteKind(req),
    getNotifications: () => memoryNotifications,
    setNotifications: (next) => {
      memoryNotifications = next;
    },
    adminProfile: runtimeDeps?.adminProfile,
    dbOverride: runtimeDeps?.dbOverride,
    env: runtimeDeps?.env,
    now: runtimeDeps?.now,
  });
}
