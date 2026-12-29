import { handleRetiredSendRoute } from './_db/notificationSecurity.js';

export const maxDuration = 60;

// Vercel Serverless Function for /api/send — permanently retired (410 GONE)
export default async function handler(
  req: any,
  res: any,
  runtimeEnv?: NodeJS.ProcessEnv
) {
  return handleRetiredSendRoute(req, res, runtimeEnv ?? process.env);
}
