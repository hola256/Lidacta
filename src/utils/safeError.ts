/**
 * Utility to guarantee safe String conversion for any value rendered in JSX,
 * strictly preventing 'Minified React error #31' (Objects are not valid as a React child).
 */
export function safeString(val: unknown, fallback = ''): string {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed || trimmed === '[object Object]') return fallback;
    return val;
  }
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (typeof val === 'object') {
    const obj = val as Record<string, any>;
    if (typeof obj.message === 'string' && obj.message.trim() && obj.message.trim() !== '[object Object]') {
      return obj.message.trim();
    }
    if (typeof obj.error === 'string' && obj.error.trim() && obj.error.trim() !== '[object Object]') {
      return obj.error.trim();
    }
    if (typeof obj.details === 'string' && obj.details.trim() && obj.details.trim() !== '[object Object]') {
      return obj.details.trim();
    }
    if (obj.message && typeof obj.message === 'object') {
      const nested = safeString(obj.message, '');
      if (nested) return nested;
    }
    if (obj.error && typeof obj.error === 'object') {
      const nested = safeString(obj.error, '');
      if (nested) return nested;
    }
    if (obj.details && typeof obj.details === 'object') {
      const nested = safeString(obj.details, '');
      if (nested) return nested;
    }
    if (typeof obj.code === 'string' && obj.code.trim()) {
      return obj.code.trim();
    }
    try {
      const serialized = JSON.stringify(val);
      return serialized && serialized !== '{}' && serialized !== '[]' ? serialized : fallback;
    } catch {
      return fallback;
    }
  }
  const str = String(val);
  return str === '[object Object]' ? fallback : str;
}

export function extractErrorMessage(err: unknown, fallback = 'Ha ocurrido un error inesperado al procesar la solicitud.'): string {
  if (!err) return fallback;
  const str = safeString(err, fallback).trim();
  return str && str !== '{}' && str !== '[object Object]' ? str : fallback;
}
