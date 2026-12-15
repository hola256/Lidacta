import crypto from 'node:crypto';
import { requireRole, RbacPolicyError } from './rbac.js';
import type {
  DbActorContext,
  DbCompany,
  DbQueryExecutor,
  EntityStatus,
} from './types.js';

interface CompanyFullRow {
  id: string;
  name: string;
  status: EntityStatus;
  is_test_company: boolean;
  leader_seat_limit: number;
  hr_seat_limit: number;
  industry: string | null;
  values: string | null;
  philosophy: string | null;
  culture: string | null;
  work_rhythm: string | null;
  expected_competencies: unknown;
  web_links: unknown;
  attachments: unknown;
  created_at: string | Date;
  updated_at: string | Date;
}

function toIsoString(val: string | Date | null | undefined): string | undefined {
  if (!val) return undefined;
  return val instanceof Date ? val.toISOString() : String(val);
}

function normalizeJsonArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function normalizeCompetencies(raw: unknown): string[] {
  return normalizeJsonArray(raw)
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean);
}

function mapCompanyRow(
  row: CompanyFullRow,
  includeCommercialQuotas: boolean
): DbCompany {
  const base: DbCompany = {
    id: row.id,
    name: row.name,
    status: row.status,
    isTestCompany: Boolean(row.is_test_company),
    leaderSeatLimit: includeCommercialQuotas ? Number(row.leader_seat_limit ?? 0) : 0,
    hrSeatLimit: includeCommercialQuotas ? Number(row.hr_seat_limit ?? 0) : 0,
    industry: row.industry ?? '',
    values: row.values ?? '',
    philosophy: row.philosophy ?? '',
    culture: row.culture ?? '',
    workRhythm: row.work_rhythm ?? '',
    expectedCompetencies: normalizeCompetencies(row.expected_competencies),
    webLinks: normalizeJsonArray(row.web_links),
    attachments: normalizeJsonArray(row.attachments),
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };

  return base;
}

/**
 * Lista empresas con aislamiento por rol:
 * - admin: todas las empresas + cupos comerciales
 * - hr: solo su empresa + cupos comerciales de su empresa
 * - leader: solo su empresa (sin metricas comerciales de cupos)
 */
export async function listCompaniesForActorTx(
  executor: DbQueryExecutor,
  actor: DbActorContext
): Promise<DbCompany[]> {
  if (actor.role === 'admin') {
    const res = await executor.query<CompanyFullRow>(
      `SELECT id, name, status, is_test_company, leader_seat_limit, hr_seat_limit,
              industry, "values", philosophy, culture, work_rhythm,
              expected_competencies, web_links, attachments, created_at, updated_at
       FROM companies
       ORDER BY created_at ASC, name ASC`
    );
    return res.rows.map((row) => mapCompanyRow(row, true));
  }

  const res = await executor.query<CompanyFullRow>(
    `SELECT id, name, status, is_test_company, leader_seat_limit, hr_seat_limit,
            industry, "values", philosophy, culture, work_rhythm,
            expected_competencies, web_links, attachments, created_at, updated_at
     FROM companies
     WHERE id = $1`,
    [actor.companyId]
  );

  const includeCommercial = actor.role === 'hr';
  return res.rows.map((row) => mapCompanyRow(row, includeCommercial));
}

export async function createCompanyTx(
  executor: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    id?: string;
    name: string;
    leaderSeatLimit?: number;
    hrSeatLimit?: number;
    isTestCompany?: boolean;
    industry?: string;
    values?: string;
    philosophy?: string;
    culture?: string;
    workRhythm?: string;
    expectedCompetencies?: string[];
    webLinks?: unknown[];
    attachments?: unknown[];
    now?: Date;
  }
): Promise<DbCompany> {
  requireRole(params.actor, ['admin']);
  const now = params.now ?? new Date();
  const cleanName = String(params.name || '').trim();
  if (!cleanName) {
    throw new RbacPolicyError(
      400,
      'COMPANY_NAME_REQUIRED',
      'El nombre de la empresa es obligatorio.'
    );
  }

  let companyId = params.id ? String(params.id).trim() : '';
  if (companyId) {
    if (!/^[a-zA-Z0-9_-]{3,80}$/.test(companyId)) {
      throw new RbacPolicyError(
        400,
        'INVALID_COMPANY_ID',
        'El identificador de la empresa solo puede contener letras, numeros, guiones y guion bajo.'
      );
    }
  } else {
    companyId = `comp_${crypto.randomUUID().slice(0, 8)}`;
  }

  const leaderSeatLimit =
    params.leaderSeatLimit === undefined ? 0 : Number(params.leaderSeatLimit);
  const hrSeatLimit =
    params.hrSeatLimit === undefined ? 0 : Number(params.hrSeatLimit);
  if (
    !Number.isInteger(leaderSeatLimit) ||
    leaderSeatLimit < 0 ||
    !Number.isInteger(hrSeatLimit) ||
    hrSeatLimit < 0
  ) {
    throw new RbacPolicyError(
      400,
      'INVALID_QUOTA_LIMITS',
      'Los limites de cupos deben ser enteros iguales o mayores a 0.'
    );
  }

  const dupRes = await executor.query<{ id: string }>(
    `SELECT id FROM companies WHERE id = $1`,
    [companyId]
  );
  if (dupRes.rows[0]) {
    throw new RbacPolicyError(
      409,
      'COMPANY_ALREADY_EXISTS',
      'Ya existe una empresa registrada con ese identificador.'
    );
  }

  const competencies = Array.isArray(params.expectedCompetencies)
    ? params.expectedCompetencies.map((c) => String(c || '').trim()).filter(Boolean)
    : [];
  const webLinks = Array.isArray(params.webLinks) ? params.webLinks : [];
  const attachments = Array.isArray(params.attachments) ? params.attachments : [];

  const insertRes = await executor.query<CompanyFullRow>(
    `INSERT INTO companies (
       id, name, status, is_test_company, leader_seat_limit, hr_seat_limit,
       industry, "values", philosophy, culture, work_rhythm,
       expected_competencies, web_links, attachments, created_at, updated_at
     ) VALUES ($1, $2, 'active', $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13::jsonb, $14, $14)
     RETURNING id, name, status, is_test_company, leader_seat_limit, hr_seat_limit,
               industry, "values", philosophy, culture, work_rhythm,
               expected_competencies, web_links, attachments, created_at, updated_at`,
    [
      companyId,
      cleanName,
      Boolean(params.isTestCompany),
      leaderSeatLimit,
      hrSeatLimit,
      params.industry ? String(params.industry).trim() : null,
      params.values ? String(params.values).trim() : null,
      params.philosophy ? String(params.philosophy).trim() : null,
      params.culture ? String(params.culture).trim() : null,
      params.workRhythm ? String(params.workRhythm).trim() : null,
      JSON.stringify(competencies),
      JSON.stringify(webLinks),
      JSON.stringify(attachments),
      now.toISOString(),
    ]
  );

  return mapCompanyRow(insertRes.rows[0], true);
}

export async function updateCompanyContextTx(
  executor: DbQueryExecutor,
  params: {
    actor: DbActorContext;
    companyId: string;
    name?: string;
    status?: EntityStatus;
    industry?: string;
    values?: string;
    philosophy?: string;
    culture?: string;
    workRhythm?: string;
    expectedCompetencies?: string[];
    webLinks?: unknown[];
    attachments?: unknown[];
    now?: Date;
  }
): Promise<DbCompany> {
  requireRole(params.actor, ['admin']);
  const now = params.now ?? new Date();
  const targetId = String(params.companyId || '').trim();
  if (!targetId) {
    throw new RbacPolicyError(
      400,
      'COMPANY_ID_REQUIRED',
      'Debe especificarse el companyId a actualizar.'
    );
  }

  const currentRes = await executor.query<CompanyFullRow>(
    `SELECT id, name, status, is_test_company, leader_seat_limit, hr_seat_limit,
            industry, "values", philosophy, culture, work_rhythm,
            expected_competencies, web_links, attachments, created_at, updated_at
     FROM companies
     WHERE id = $1
     FOR UPDATE`,
    [targetId]
  );
  const current = currentRes.rows[0];
  if (!current) {
    throw new RbacPolicyError(
      404,
      'COMPANY_NOT_FOUND',
      'Empresa no encontrada en la base de datos.'
    );
  }

  const nextName =
    params.name !== undefined ? String(params.name).trim() : current.name;
  if (!nextName) {
    throw new RbacPolicyError(
      400,
      'COMPANY_NAME_REQUIRED',
      'El nombre de la empresa no puede estar vacio.'
    );
  }

  let nextStatus = current.status;
  if (params.status !== undefined) {
    if (params.status !== 'active' && params.status !== 'inactive') {
      throw new RbacPolicyError(
        400,
        'INVALID_COMPANY_STATUS',
        'Estado de empresa invalido.'
      );
    }
    nextStatus = params.status;
  }

  const nextIndustry =
    params.industry !== undefined ? String(params.industry).trim() : current.industry;
  const nextValues =
    params.values !== undefined ? String(params.values).trim() : current.values;
  const nextPhilosophy =
    params.philosophy !== undefined ? String(params.philosophy).trim() : current.philosophy;
  const nextCulture =
    params.culture !== undefined ? String(params.culture).trim() : current.culture;
  const nextWorkRhythm =
    params.workRhythm !== undefined ? String(params.workRhythm).trim() : current.work_rhythm;
  const nextCompetencies =
    params.expectedCompetencies !== undefined
      ? params.expectedCompetencies.map((c) => String(c || '').trim()).filter(Boolean)
      : normalizeCompetencies(current.expected_competencies);
  const nextWebLinks =
    params.webLinks !== undefined
      ? Array.isArray(params.webLinks)
        ? params.webLinks
        : []
      : normalizeJsonArray(current.web_links);
  const nextAttachments =
    params.attachments !== undefined
      ? Array.isArray(params.attachments)
        ? params.attachments
        : []
      : normalizeJsonArray(current.attachments);

  const updatedRes = await executor.query<CompanyFullRow>(
    `UPDATE companies
     SET name = $2,
         status = $3,
         industry = $4,
         "values" = $5,
         philosophy = $6,
         culture = $7,
         work_rhythm = $8,
         expected_competencies = $9::jsonb,
         web_links = $10::jsonb,
         attachments = $11::jsonb,
         updated_at = $12
     WHERE id = $1
     RETURNING id, name, status, is_test_company, leader_seat_limit, hr_seat_limit,
               industry, "values", philosophy, culture, work_rhythm,
               expected_competencies, web_links, attachments, created_at, updated_at`,
    [
      targetId,
      nextName,
      nextStatus,
      nextIndustry,
      nextValues,
      nextPhilosophy,
      nextCulture,
      nextWorkRhythm,
      JSON.stringify(nextCompetencies),
      JSON.stringify(nextWebLinks),
      JSON.stringify(nextAttachments),
      now.toISOString(),
    ]
  );

  return mapCompanyRow(updatedRes.rows[0], true);
}
