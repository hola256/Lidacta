import {
  handleProtectedNotificationsRoute,
  type StoredNotificationRecord,
} from '../_db/notificationSecurity.js';
import type { DbQueryExecutor } from '../_db/types.js';

// Vercel Serverless Function directa para POST /api/mentor/request
export const maxDuration = 60; // 60 segundos de timeout

export interface MentorRequestHandlerRuntimeDeps {
  dbOverride?: DbQueryExecutor;
  env?: NodeJS.ProcessEnv;
  now?: Date;
  adminProfile?: { name?: string; email?: string; whatsapp?: string };
}

export default async function handler(
  req: any,
  res: any,
  runtimeDeps?: MentorRequestHandlerRuntimeDeps
) {
  let localNotifications: StoredNotificationRecord[] = [];

  return handleProtectedNotificationsRoute({
    req,
    res,
    routeKind: 'mentor_request',
    getNotifications: () => localNotifications,
    setNotifications: (next) => {
      localNotifications = next;
    },
    adminProfile: runtimeDeps?.adminProfile,
    dbOverride: runtimeDeps?.dbOverride,
    env: runtimeDeps?.env,
    now: runtimeDeps?.now,
  });
}
