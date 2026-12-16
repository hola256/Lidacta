import {
  applyLegacySafeCorsHeaders,
  type LegacyHttpRequest,
  type LegacyHttpResponse,
} from './_db/legacyUserSecurity.js';

// Vercel Serverless Function for /api/admin & /api/admin/profile — permanently retired (410 GONE)
export const maxDuration = 60;

export const RETIRED_ADMIN_ENDPOINT_RESPONSE = {
  statusCode: 410 as const,
  error: 'ENDPOINT_GONE',
  code: 'ENDPOINT_GONE',
  message:
    'El endpoint /api/admin fue retirado permanentemente por seguridad.',
} as const;

export default async function handler(
  req: LegacyHttpRequest,
  res: LegacyHttpResponse,
  runtimeEnv?: NodeJS.ProcessEnv
) {
  applyLegacySafeCorsHeaders(req, res, 'OPTIONS', runtimeEnv ?? process.env);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  return res.status(RETIRED_ADMIN_ENDPOINT_RESPONSE.statusCode).json({
    success: false,
    error: RETIRED_ADMIN_ENDPOINT_RESPONSE.error,
    code: RETIRED_ADMIN_ENDPOINT_RESPONSE.code,
    message: RETIRED_ADMIN_ENDPOINT_RESPONSE.message,
  });
}
