import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { INITIAL_COMPANIES } from '../src/data/mockData.js';
import {
  resolveStrictCompanyInput,
  resolveProfileCompletionCompany,
} from '../src/utils/companyContext.js';
import { resolveRegisterCompany } from '../api/register.js';
import { resolveUsersEndpointCompany } from '../api/users.js';
import { resolveCompleteProfileCompany } from '../api/user/complete-profile.js';

const BLOQUE_EXISTING_USER = {
  id: 'user_1794335154742',
  name: 'Usuario Bloque',
  email: 'contacto@bloque.example',
  role: 'leader' as const,
  companyId: 'comp_1794335154082',
  companyName: 'Bloque',
  position: 'Líder',
  createdAt: '2026-01-01T00:00:00.000Z',
};

describe('Acción correctiva 2B — Backend & Registration Company Protection', () => {
  it('1. acepta empresas válidas del catálogo (comp_nexus y comp_nova) en frontend y backend', () => {
    const nexusFrontend = resolveStrictCompanyInput({
      companyId: 'comp_nexus',
      companyName: 'Industrias Nexus Automotriz',
      companies: INITIAL_COMPANIES,
    });
    assert.deepEqual(nexusFrontend, {
      valid: true,
      companyId: 'comp_nexus',
      companyName: 'Industrias Nexus Automotriz',
    });

    const novaFrontend = resolveStrictCompanyInput({
      companyId: 'comp_nova',
      companyName: 'Retail Nova Grupo Comercial',
      companies: INITIAL_COMPANIES,
    });
    assert.deepEqual(novaFrontend, {
      valid: true,
      companyId: 'comp_nova',
      companyName: 'Retail Nova Grupo Comercial',
    });

    assert.deepEqual(
      resolveRegisterCompany({ companyId: 'comp_nova', companyName: 'Retail Nova Grupo Comercial' }),
      { valid: true, companyId: 'comp_nova', companyName: 'Retail Nova Grupo Comercial' }
    );
    assert.deepEqual(
      resolveUsersEndpointCompany({ companyId: 'comp_nexus', companyName: 'Industrias Nexus Automotriz' }),
      { valid: true, companyId: 'comp_nexus', companyName: 'Industrias Nexus Automotriz' }
    );
    assert.deepEqual(
      resolveCompleteProfileCompany({ companyId: 'comp_nova', companyName: 'Retail Nova Grupo Comercial' }),
      { valid: true, companyId: 'comp_nova', companyName: 'Retail Nova Grupo Comercial' }
    );
  });

  it('2. acepta empresa personalizada válida cuando se envían companyId y companyName reales', () => {
    const customInput = {
      companyId: 'comp_acme_17990001',
      companyName: 'Manufacturas Acme del Bajío',
    };

    assert.deepEqual(
      resolveStrictCompanyInput({ ...customInput, companies: INITIAL_COMPANIES }),
      { valid: true, companyId: customInput.companyId, companyName: customInput.companyName }
    );
    assert.deepEqual(
      resolveProfileCompletionCompany({ ...customInput, companies: INITIAL_COMPANIES }),
      { valid: true, companyId: customInput.companyId, companyName: customInput.companyName }
    );
    assert.deepEqual(
      resolveRegisterCompany(customInput),
      { valid: true, companyId: customInput.companyId, companyName: customInput.companyName }
    );
    assert.deepEqual(
      resolveUsersEndpointCompany(customInput),
      { valid: true, companyId: customInput.companyId, companyName: customInput.companyName }
    );
    assert.deepEqual(
      resolveCompleteProfileCompany(customInput),
      { valid: true, companyId: customInput.companyId, companyName: customInput.companyName }
    );
  });

  it('3. rechaza cuando companyId está ausente, vacío o es placeholder (other / comp_custom)', () => {
    const invalidIds = [undefined, null, '', '   ', 'other', 'comp_custom'];

    for (const badId of invalidIds) {
      const fCreate = resolveStrictCompanyInput({
        companyId: badId as any,
        companyName: 'Empresa Test',
        companies: INITIAL_COMPANIES,
      });
      assert.equal(fCreate.valid, false);

      const fProfile = resolveProfileCompletionCompany({
        companyId: badId as any,
        companyName: 'Empresa Test',
        companies: INITIAL_COMPANIES,
      });
      assert.equal(fProfile.valid, false);

      const regRes = resolveRegisterCompany({
        companyId: badId,
        companyName: 'Empresa Test',
      });
      assert.equal(regRes.valid, false);

      const usersRes = resolveUsersEndpointCompany({
        companyId: badId,
        companyName: 'Empresa Test',
      });
      assert.equal(usersRes.valid, false);

      const completeRes = resolveCompleteProfileCompany({
        companyId: badId,
        companyName: 'Empresa Test',
        existingUser: null,
      });
      assert.equal(completeRes.valid, false);
    }
  });

  it('4. rechaza companyId desconocido cuando no viene acompañado de un nombre válido ni existe en catálogo/usuarios', () => {
    const unknownIds = ['comp_desconocida_999', 'comp_fantasma_abc'];

    for (const unknownId of unknownIds) {
      assert.equal(
        resolveStrictCompanyInput({
          companyId: unknownId,
          companyName: '',
          companies: INITIAL_COMPANIES,
        }).valid,
        false
      );
      assert.equal(
        resolveRegisterCompany({
          companyId: unknownId,
          companyName: 'Empresa Sin especificar',
          existingUsers: [BLOQUE_EXISTING_USER],
        }).valid,
        false
      );
      assert.equal(
        resolveUsersEndpointCompany({
          companyId: unknownId,
          companyName: '',
          existingUsers: [BLOQUE_EXISTING_USER],
        }).valid,
        false
      );
      assert.equal(
        resolveCompleteProfileCompany({
          companyId: unknownId,
          companyName: 'Empresa no resuelta',
          existingUser: null,
          existingUsers: [BLOQUE_EXISTING_USER],
        }).valid,
        false
      );
    }
  });

  it('5. cuando companyName está ausente pero companyId es válido (catálogo o usuario existente como Bloque), conserva la empresa sin inventar Nexus', () => {
    // Catálogo comp_nova sin companyName -> Retail Nova Grupo Comercial (nunca Nexus)
    const novaCatalog = resolveStrictCompanyInput({
      companyId: 'comp_nova',
      companyName: '',
      companies: INITIAL_COMPANIES,
    });
    assert.deepEqual(novaCatalog, {
      valid: true,
      companyId: 'comp_nova',
      companyName: 'Retail Nova Grupo Comercial',
    });

    const novaRegister = resolveRegisterCompany({
      companyId: 'comp_nova',
      companyName: '',
    });
    assert.deepEqual(novaRegister, {
      valid: true,
      companyId: 'comp_nova',
      companyName: 'Retail Nova Grupo Comercial',
    });

    // Usuario real de Bloque (user_1794335154742 / comp_1794335154082) sin companyName en la petición
    const bloqueUsers = resolveUsersEndpointCompany({
      companyId: 'comp_1794335154082',
      companyName: '',
      existingUsers: [BLOQUE_EXISTING_USER],
    });
    assert.deepEqual(bloqueUsers, {
      valid: true,
      companyId: 'comp_1794335154082',
      companyName: 'Bloque',
    });

    const bloqueProfile = resolveCompleteProfileCompany({
      companyId: '',
      companyName: '',
      existingUser: BLOQUE_EXISTING_USER,
      existingUsers: [BLOQUE_EXISTING_USER],
    });
    assert.deepEqual(bloqueProfile, {
      valid: true,
      companyId: 'comp_1794335154082',
      companyName: 'Bloque',
    });

    // Asegura que INITIAL_COMPANIES no fue modificado para inventar Bloque
    assert.equal(
      INITIAL_COMPANIES.some((c) => c.id === 'comp_1794335154082'),
      false
    );
  });

  it('6. rechaza creación de usuario con companyId vacío en endpoints reales sin modificar server_users_db.json', async () => {
    const dbPath = path.join(process.cwd(), 'server_users_db.json');
    const beforeSnapshot = fs.existsSync(dbPath) ? fs.readFileSync(dbPath, 'utf-8') : null;

    const postUsersRes = await fetch('http://localhost:3000/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Test Usuario Sin Empresa',
        email: `test.sin.empresa.${Date.now()}@lidacta.invalid`,
        role: 'leader',
        companyId: '',
        companyName: '',
      }),
    });
    assert.equal(postUsersRes.status, 400);
    const postUsersBody = await postUsersRes.json();
    assert.equal(postUsersBody.success, false);

    const putUserRes = await fetch('http://localhost:3000/api/users/user_leader_carlos', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        companyId: '',
      }),
    });
    assert.equal(putUserRes.status, 400);
    const putUserBody = await putUserRes.json();
    assert.equal(putUserBody.success, false);

    if (beforeSnapshot !== null) {
      const afterSnapshot = fs.readFileSync(dbPath, 'utf-8');
      assert.equal(afterSnapshot, beforeSnapshot, 'server_users_db.json no debe mutar ante rechazos');
    }
  });

  it('7. rechaza completar perfil sin empresa válida en endpoint real sin modificar server_users_db.json', async () => {
    const dbPath = path.join(process.cwd(), 'server_users_db.json');
    const beforeSnapshot = fs.existsSync(dbPath) ? fs.readFileSync(dbPath, 'utf-8') : null;

    const missingIdRes = await fetch('http://localhost:3000/api/user/complete-profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: `user_nonexistent_${Date.now()}`,
        email: `nonexistent.${Date.now()}@lidacta.invalid`,
        name: 'Perfil Inválido',
        role: 'leader',
        companyId: '',
        companyName: '',
        whatsapp: '+525511223344',
      }),
    });
    assert.equal(missingIdRes.status, 400);
    const missingIdBody = await missingIdRes.json();
    assert.equal(missingIdBody.success, false);

    const unknownIdRes = await fetch('http://localhost:3000/api/user/complete-profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: `user_unknown_comp_${Date.now()}`,
        email: `unknowncomp.${Date.now()}@lidacta.invalid`,
        name: 'Perfil Empresa Desconocida',
        role: 'leader',
        companyId: 'comp_desconocida_sin_nombre',
        companyName: '',
        whatsapp: '+525511223344',
      }),
    });
    assert.equal(unknownIdRes.status, 400);
    const unknownIdBody = await unknownIdRes.json();
    assert.equal(unknownIdBody.success, false);

    if (beforeSnapshot !== null) {
      const afterSnapshot = fs.readFileSync(dbPath, 'utf-8');
      assert.equal(afterSnapshot, beforeSnapshot, 'server_users_db.json no debe mutar ante rechazos');
    }
  });

  it('verifica estáticamente que no queden fallbacks silenciosos en api/*, server.ts ni createNewUser/completeUserProfile', () => {
    const backendFiles = [
      'api/register.ts',
      'api/users.ts',
      'api/user/complete-profile.ts',
    ];

    for (const file of backendFiles) {
      const src = fs.readFileSync(file, 'utf-8');
      assert.equal(/\|\|\s*'comp_nexus'/.test(src), false, `${file} no debe usar || 'comp_nexus'`);
      assert.equal(/\|\|\s*'comp_custom'/.test(src), false, `${file} no debe usar || 'comp_custom'`);
      assert.equal(
        /\|\|\s*'Industrias Nexus Automotriz'/.test(src),
        false,
        `${file} no debe usar || 'Industrias Nexus Automotriz'`
      );
      assert.equal(
        /\|\|\s*'Empresa Sin especificar'/.test(src),
        false,
        `${file} no debe usar || 'Empresa Sin especificar'`
      );
    }

    const serverSrc = fs.readFileSync('server.ts', 'utf-8');
    // El único uso aceptado de '|| Industrias Nexus Automotriz' está en el System Prompt protegido (línea ~1481)
    const nexusOrMatches = serverSrc.match(/\|\|\s*'Industrias Nexus Automotriz'/g) || [];
    assert.equal(nexusOrMatches.length, 1, 'server.ts solo debe conservar la línea original del System Prompt');
    assert.equal(/\|\|\s*'comp_nexus'/.test(serverSrc), false, "server.ts no debe usar || 'comp_nexus'");
    assert.equal(/\|\|\s*'comp_custom'/.test(serverSrc), false, "server.ts no debe usar || 'comp_custom'");
    assert.equal(
      /\|\|\s*'Empresa Sin especificar'/.test(serverSrc),
      false,
      "server.ts no debe usar || 'Empresa Sin especificar'"
    );

    const contextSrc = fs.readFileSync('src/context/LidactaContext.tsx', 'utf-8');
    assert.ok(contextSrc.includes('resolveStrictCompanyInput('));
    assert.ok(contextSrc.includes('resolveProfileCompletionCompany('));
    assert.equal(/companyId:\s*resolvedCompanyId\s*\|\|\s*''/.test(contextSrc), false);
  });
});
