// Vercel Serverless Function for /api/health
import { evaluateKvHealth, type KvRuntimeDeps } from './_db/kvConfig.js';

export const maxDuration = 60; // 60 segundos de timeout

export default async function handler(
  req: any,
  res: any,
  runtimeDeps?: KvRuntimeDeps
) {
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const evaluation = evaluateKvHealth(runtimeDeps?.env ?? process.env);

  return res.status(evaluation.statusCode).json({
    success: evaluation.statusCode === 200,
    status: evaluation.status,
    connected: evaluation.connected,
    dbSource: evaluation.dbSource,
    timestamp: new Date().toISOString(),
    environment: evaluation.environmentLabel,
    ...(evaluation.error ? { error: evaluation.error } : {}),
    storageProviders: evaluation.storageProviders,
  });
}
