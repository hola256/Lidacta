import type { CompanyContext, UserProfile } from '../types/lidacta.js';

export type CompanyResolutionStatus = 'resolved' | 'unresolved';

export interface CompanyResolutionResult {
  status: CompanyResolutionStatus;
  company: CompanyContext | null;
  preservedCompanyId: string;
  preservedCompanyName: string;
  displayName: string;
  reason?: string;
}

export interface MinimalUnresolvedCompanyContext {
  id: string;
  name: string;
  isUnresolved: true;
}

/**
 * Resolves a company strictly by companyId from the available companies catalog.
 * NEVER falls back to companies[0], 'comp_nexus', or 'comp_nova'.
 * When the companyId is missing from companies, preserves the original companyId
 * and companyName and reports status: 'unresolved'.
 */
export function resolveCompanyContext(params: {
  companyId?: string | null;
  companyName?: string | null;
  companies?: CompanyContext[] | null;
}): CompanyResolutionResult {
  const rawId = typeof params.companyId === 'string' ? params.companyId.trim() : '';
  const rawName = typeof params.companyName === 'string' ? params.companyName.trim() : '';
  const list = Array.isArray(params.companies) ? params.companies : [];

  if (rawId) {
    const matched = list.find((c) => Boolean(c) && c.id === rawId) || null;
    if (matched) {
      return {
        status: 'resolved',
        company: matched,
        preservedCompanyId: matched.id,
        preservedCompanyName: matched.name,
        displayName: matched.name,
      };
    }

    return {
      status: 'unresolved',
      company: null,
      preservedCompanyId: rawId,
      preservedCompanyName: rawName,
      displayName: rawName || `Empresa no resuelta (${rawId})`,
      reason: `La empresa "${rawId}" no existe en el catálogo local actual.`,
    };
  }

  return {
    status: 'unresolved',
    company: null,
    preservedCompanyId: '',
    preservedCompanyName: rawName,
    displayName: rawName || 'Empresa no resuelta',
    reason: 'No se proporcionó un companyId válido.',
  };
}

/**
 * Builds the companyContext payload for /api/mentor/respond without ever leaking
 * another company's context (e.g., Nexus / companies[0]).
 * - If resolved: passes the full resolved CompanyContext untouched.
 * - If unresolved: returns a minimal neutral object preserving only the user/session's
 *   own id and name (without fake industry/values/culture), or undefined if neither exists.
 */
export function buildSafeMentorCompanyContext(params: {
  companyId?: string | null;
  companyName?: string | null;
  companies?: CompanyContext[] | null;
}): CompanyContext | MinimalUnresolvedCompanyContext | undefined {
  const resolution = resolveCompanyContext(params);
  if (resolution.status === 'resolved' && resolution.company) {
    return resolution.company;
  }

  if (resolution.preservedCompanyId || resolution.preservedCompanyName) {
    return {
      id: resolution.preservedCompanyId,
      name: resolution.preservedCompanyName || 'Empresa pendiente de contexto',
      isUnresolved: true,
    };
  }

  return undefined;
}

/**
 * Resolves the company fields when saving an edited user in EditUserModal.
 * - If selectedCompanyId resolves in companies -> uses the catalog company's id and name.
 * - If selectedCompanyId matches the user's original companyId and is unresolved locally ->
 *   preserves user.companyId and user.companyName intact without substituting companies[0].
 * - Otherwise -> returns invalid so the caller blocks silent reassignment.
 */
export function resolveEditableUserCompany(params: {
  selectedCompanyId?: string | null;
  originalUser: Pick<UserProfile, 'companyId' | 'companyName'>;
  companies?: CompanyContext[] | null;
}):
  | { valid: true; companyId: string; companyName: string; isPreservedUnresolved: boolean }
  | { valid: false; errorMessage: string } {
  const selectedId = typeof params.selectedCompanyId === 'string' ? params.selectedCompanyId.trim() : '';
  const origId = typeof params.originalUser?.companyId === 'string' ? params.originalUser.companyId.trim() : '';
  const origName = typeof params.originalUser?.companyName === 'string' ? params.originalUser.companyName.trim() : '';

  const resolution = resolveCompanyContext({
    companyId: selectedId,
    companyName: selectedId === origId ? origName : undefined,
    companies: params.companies,
  });

  if (resolution.status === 'resolved' && resolution.company) {
    return {
      valid: true,
      companyId: resolution.company.id,
      companyName: resolution.company.name,
      isPreservedUnresolved: false,
    };
  }

  if (selectedId && origId && selectedId === origId) {
    return {
      valid: true,
      companyId: origId,
      companyName: origName,
      isPreservedUnresolved: true,
    };
  }

  return {
    valid: false,
    errorMessage: 'No se pudo resolver la empresa seleccionada sin recurrir a un fallback inseguro.',
  };
}

/**
 * Strict validation for creating or registering a user with a company.
 * Accepts known catalog companies or custom companies with both non-empty id and name.
 * Rejects missing, placeholder ('other' / 'comp_custom'), or unresolvable ids without a name.
 */
export function resolveStrictCompanyInput(params: {
  companyId?: string | null;
  companyName?: string | null;
  companies?: CompanyContext[] | null;
}):
  | { valid: true; companyId: string; companyName: string }
  | { valid: false; errorMessage: string } {
  const rawId = typeof params.companyId === 'string' ? params.companyId.trim() : '';
  const rawName = typeof params.companyName === 'string' ? params.companyName.trim() : '';

  if (!rawId || rawId === 'other' || rawId === 'comp_custom') {
    return {
      valid: false,
      errorMessage: 'El identificador de empresa (companyId) es obligatorio y debe ser válido.',
    };
  }

  const resolution = resolveCompanyContext({
    companyId: rawId,
    companyName: rawName,
    companies: params.companies,
  });

  if (resolution.status === 'resolved' && resolution.company) {
    return {
      valid: true,
      companyId: resolution.company.id,
      companyName: rawName && rawName !== 'Empresa Sin especificar' ? rawName : resolution.company.name,
    };
  }

  if (rawName && rawName !== 'Empresa Sin especificar' && rawName !== 'Empresa no resuelta') {
    return {
      valid: true,
      companyId: rawId,
      companyName: rawName,
    };
  }

  return {
    valid: false,
    errorMessage: `La empresa "${rawId}" no existe en el catálogo local y requiere un nombre de empresa válido.`,
  };
}

/**
 * Strict validation for completing a user profile.
 * Requires a valid non-empty companyId (not 'other' / 'comp_custom') and either
 * a matching catalog company or a valid non-placeholder companyName.
 */
export function resolveProfileCompletionCompany(params: {
  companyId?: string | null;
  companyName?: string | null;
  companies?: CompanyContext[] | null;
}):
  | { valid: true; companyId: string; companyName: string }
  | { valid: false; errorMessage: string } {
  const rawId = typeof params.companyId === 'string' ? params.companyId.trim() : '';
  const rawName = typeof params.companyName === 'string' ? params.companyName.trim() : '';

  if (!rawId || rawId === 'other' || rawId === 'comp_custom') {
    return {
      valid: false,
      errorMessage: 'No se puede completar el perfil sin un identificador de empresa (companyId) válido.',
    };
  }

  const resolution = resolveCompanyContext({
    companyId: rawId,
    companyName: rawName,
    companies: params.companies,
  });

  if (resolution.status === 'resolved' && resolution.company) {
    return {
      valid: true,
      companyId: resolution.company.id,
      companyName: rawName && rawName !== 'Empresa Sin especificar' ? rawName : resolution.company.name,
    };
  }

  if (rawName && rawName !== 'Empresa Sin especificar' && rawName !== 'Empresa no resuelta') {
    return {
      valid: true,
      companyId: rawId,
      companyName: rawName,
    };
  }

  return {
    valid: false,
    errorMessage: 'No se puede completar el perfil sin una empresa válida asignada.',
  };
}
