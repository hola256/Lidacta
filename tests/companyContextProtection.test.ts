import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import { INITIAL_COMPANIES } from '../src/data/mockData.js';
import {
  resolveCompanyContext,
  buildSafeMentorCompanyContext,
  resolveEditableUserCompany,
} from '../src/utils/companyContext.js';
import type { UserProfile } from '../src/types/lidacta.js';

describe('Company Context Protection & Silent Fallback Removal', () => {
  it('resolves known companies from INITIAL_COMPANIES intact without alteration', () => {
    const nexusRes = resolveCompanyContext({
      companyId: 'comp_nexus',
      companyName: 'Industrias Nexus Automotriz',
      companies: INITIAL_COMPANIES,
    });
    assert.strictEqual(nexusRes.status, 'resolved');
    assert.ok(nexusRes.company);
    assert.strictEqual(nexusRes.company?.id, 'comp_nexus');
    assert.strictEqual(nexusRes.company?.name, 'Industrias Nexus Automotriz');
    assert.strictEqual(nexusRes.preservedCompanyId, 'comp_nexus');
    assert.strictEqual(nexusRes.displayName, 'Industrias Nexus Automotriz');

    const novaRes = resolveCompanyContext({
      companyId: 'comp_nova',
      companies: INITIAL_COMPANIES,
    });
    assert.strictEqual(novaRes.status, 'resolved');
    assert.ok(novaRes.company);
    assert.strictEqual(novaRes.company?.id, 'comp_nova');
    assert.strictEqual(novaRes.company?.name, 'Retail Nova Grupo Comercial');

    const mentorCtx = buildSafeMentorCompanyContext({
      companyId: 'comp_nova',
      companies: INITIAL_COMPANIES,
    });
    assert.strictEqual(mentorCtx?.id, 'comp_nova');
    assert.strictEqual((mentorCtx as any)?.industry, 'Comercial, Retail y Experiencia al Cliente');
  });

  it('returns controlled unresolved state for unknown companyId and preserves original identifiers', () => {
    const res = resolveCompanyContext({
      companyId: 'comp_desconocida_999',
      companyName: 'Empresa Externa',
      companies: INITIAL_COMPANIES,
    });

    assert.strictEqual(res.status, 'unresolved');
    assert.strictEqual(res.company, null);
    assert.strictEqual(res.preservedCompanyId, 'comp_desconocida_999');
    assert.strictEqual(res.preservedCompanyName, 'Empresa Externa');
    assert.strictEqual(res.displayName, 'Empresa Externa');
    assert.notStrictEqual(res.preservedCompanyId, 'comp_nexus');
    assert.notStrictEqual(res.displayName, 'Industrias Nexus Automotriz');

    const resWithoutName = resolveCompanyContext({
      companyId: 'comp_sin_nombre_123',
      companies: INITIAL_COMPANIES,
    });
    assert.strictEqual(resWithoutName.status, 'unresolved');
    assert.strictEqual(resWithoutName.company, null);
    assert.strictEqual(resWithoutName.preservedCompanyId, 'comp_sin_nombre_123');
    assert.ok(resWithoutName.displayName.includes('comp_sin_nombre_123'));
  });

  it('protects Bloque (user_1794335154742 / comp_1794335154082) when absent from INITIAL_COMPANIES', () => {
    const bloqueUser: Pick<UserProfile, 'id' | 'companyId' | 'companyName'> = {
      id: 'user_1794335154742',
      companyId: 'comp_1794335154082',
      companyName: 'Bloque',
    };

    // Confirm Bloque is NOT invented in INITIAL_COMPANIES
    assert.strictEqual(
      INITIAL_COMPANIES.some((c) => c.id === 'comp_1794335154082'),
      false,
      'INITIAL_COMPANIES must not invent Bloque catalog data'
    );

    const resolution = resolveCompanyContext({
      companyId: bloqueUser.companyId,
      companyName: bloqueUser.companyName,
      companies: INITIAL_COMPANIES,
    });

    assert.strictEqual(resolution.status, 'unresolved');
    assert.strictEqual(resolution.company, null);
    assert.strictEqual(resolution.preservedCompanyId, 'comp_1794335154082');
    assert.strictEqual(resolution.preservedCompanyName, 'Bloque');
    assert.strictEqual(resolution.displayName, 'Bloque');

    // Mentor context payload must NEVER leak Nexus industry/values/culture
    const mentorPayload = buildSafeMentorCompanyContext({
      companyId: bloqueUser.companyId,
      companyName: bloqueUser.companyName,
      companies: INITIAL_COMPANIES,
    }) as Record<string, unknown>;

    assert.ok(mentorPayload);
    assert.strictEqual(mentorPayload.id, 'comp_1794335154082');
    assert.strictEqual(mentorPayload.name, 'Bloque');
    assert.strictEqual(mentorPayload.isUnresolved, true);
    assert.strictEqual(mentorPayload.industry, undefined);
    assert.strictEqual(mentorPayload.values, undefined);
    assert.strictEqual(mentorPayload.culture, undefined);

    // EditUserModal preservation must retain Bloque's companyId and companyName
    const editableSave = resolveEditableUserCompany({
      selectedCompanyId: bloqueUser.companyId,
      originalUser: bloqueUser,
      companies: INITIAL_COMPANIES,
    });
    assert.strictEqual(editableSave.valid, true);
    if (editableSave.valid) {
      assert.strictEqual(editableSave.companyId, 'comp_1794335154082');
      assert.strictEqual(editableSave.companyName, 'Bloque');
      assert.strictEqual(editableSave.isPreservedUnresolved, true);
    }
  });

  it('handles browser without local company context (empty companies list) without fallback to Nexus', () => {
    const emptyCatalogRes = resolveCompanyContext({
      companyId: 'comp_1794335154082',
      companyName: 'Bloque',
      companies: [],
    });
    assert.strictEqual(emptyCatalogRes.status, 'unresolved');
    assert.strictEqual(emptyCatalogRes.company, null);
    assert.strictEqual(emptyCatalogRes.preservedCompanyId, 'comp_1794335154082');
    assert.strictEqual(emptyCatalogRes.displayName, 'Bloque');

    const emptyMissingBoth = resolveCompanyContext({
      companyId: '',
      companyName: '',
      companies: [],
    });
    assert.strictEqual(emptyMissingBoth.status, 'unresolved');
    assert.strictEqual(emptyMissingBoth.company, null);
    assert.strictEqual(emptyMissingBoth.preservedCompanyId, '');

    const mentorMissingBoth = buildSafeMentorCompanyContext({
      companyId: '',
      companyName: '',
      companies: [],
    });
    assert.strictEqual(mentorMissingBoth, undefined);
  });

  it('rejects unresolvable company reassignment in resolveEditableUserCompany instead of falling back', () => {
    const res = resolveEditableUserCompany({
      selectedCompanyId: 'comp_inexistente',
      originalUser: { companyId: 'comp_1794335154082', companyName: 'Bloque' },
      companies: INITIAL_COMPANIES,
    });
    assert.strictEqual(res.valid, false);
  });

  it('verifies no silent companies[0] or hardcoded comp_nexus fallback remains in resolution paths', () => {
    const filesToCheck = [
      'src/context/LidactaContext.tsx',
      'src/components/HRView.tsx',
      'src/components/AdminView.tsx',
      'src/components/UserManagementModals.tsx',
      'src/components/NewUserModal.tsx',
      'src/components/LoginView.tsx',
      'src/services/userService.ts',
    ];

    for (const file of filesToCheck) {
      const content = fs.readFileSync(file, 'utf-8');
      assert.strictEqual(
        /\|\|\s*companies\[0\]/.test(content),
        false,
        `${file} must not contain '|| companies[0]' fallback`
      );
      assert.strictEqual(
        /\|\|\s*'comp_nexus'/.test(content),
        false,
        `${file} must not contain \"|| 'comp_nexus'\" fallback`
      );
      assert.strictEqual(
        /\|\|\s*'comp_custom'/.test(content),
        false,
        `${file} must not contain \"|| 'comp_custom'\" fallback`
      );
    }

    const contextSrc = fs.readFileSync('src/context/LidactaContext.tsx', 'utf-8');
    assert.ok(contextSrc.includes('buildSafeMentorCompanyContext('));
    assert.ok(contextSrc.includes('resolveCompanyContext('));

    const hrSrc = fs.readFileSync('src/components/HRView.tsx', 'utf-8');
    assert.ok(hrSrc.includes('resolveCompanyContext('));
    assert.ok(hrSrc.includes("companyResolution.status === 'unresolved'"));

    const modalsSrc = fs.readFileSync('src/components/UserManagementModals.tsx', 'utf-8');
    assert.ok(modalsSrc.includes('resolveEditableUserCompany('));
    assert.ok(modalsSrc.includes('isUnresolvedOriginal'));
  });
});
