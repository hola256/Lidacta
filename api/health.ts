// Vercel Serverless Function for /api/health
import { evaluateKvHealth, type KvRuntimeDeps } from './_db/kvConfig.js';
import {
  applyLegacySafeCorsHeaders,
  type LegacyHttpRequest,
  type LegacyHttpResponse,
} from './_db/legacyUserSecurity.js';

export const maxDuration = 60; // 60 segundos de timeout

export default async function handler(
  req: LegacyHttpRequest,
  res: LegacyHttpResponse,
  runtimeDeps?: KvRuntimeDeps
) {
  const env = runtimeDeps?.env ?? process.env;
  applyLegacySafeCorsHeaders(req, res, 'GET,OPTIONS', env);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method && req.method !== 'GET') {
    return res.status(405).json({
      success: false,
      error: 'METHOD_NOT_ALLOWED',
      message: 'Método HTTP no permitido.',
    });
  }

  const evaluation = evaluateKvHealth(env);

  return res.status(evaluation.statusCode).json({
    success: evaluation.statusCode === 200,
    status: evaluation.status,
    timestamp: new Date().toISOString(),
  });
}
