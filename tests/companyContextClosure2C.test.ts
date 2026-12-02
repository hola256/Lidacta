import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildProfileInvitePayload } from '../src/context/LidactaContext.js';
import sendEmailHandler, { resolveSendEmailCompanyName } from '../api/send-email.js';
import {
  applyServerUserUpdate,
  resolveServerInviteTargetUser,
  buildProfileInviteEmailContent,
} from '../server.js';

describe('Acción correctiva 2C — Cierre de inconsistencias residuales de contexto empresarial', () => {
  it('1. sendProfileInvite incluye companyId en el payload manteniendo companyName y compatibilidad con AdminView y WelcomeModal', () => {
    const adminNovaPayload = buildProfileInvitePayload(
      {
        id: 'user_nova_1',
        email: 'lider@novaretail.com',
        name: 'Carlos Mendoza',
        companyId: 'comp_nova',
        companyName: 'Retail Nova Grupo Comercial',
        role: 'leader',
      },
      'https://lidacta.com/complete-profile'
    );

    assert.deepEqual(adminNovaPayload, {
      action: 'invite',
      userId: 'user_nova_1',
      email: 'lider@novaretail.com',
      to: 'lider@novaretail.com',
      name: 'Carlos Mendoza',
      companyId: 'comp_nova',
      companyName: 'Retail Nova Grupo Comercial',
      role: 'leader',
      inviteUrl: 'https://lidacta.com/complete-profile',
    });

    const welcomeModalPayload = buildProfileInvitePayload(
      {
        id: 'user_custom_1',
        email: 'hr@custom.example',
        name: 'Ana Ruiz',
        companyName: 'Empresa Personalizada S.A.',
        role: 'hr',
      },
      'https://lidacta.com/complete-profile'
    );

    assert.equal(welcomeModalPayload.action, 'invite');
    assert.equal(welcomeModalPayload.companyId, undefined);
    assert.equal(welcomeModalPayload.companyName, 'Empresa Personalizada S.A.');
    assert.equal(welcomeModalPayload.role, 'hr');
    assert.equal(welcomeModalPayload.to, 'hr@custom.example');

    const adminViewSrc = fs.readFileSync('src/components/AdminView.tsx', 'utf-8');
    const welcomeModalSrc = fs.readFileSync('src/components/WelcomeModal.tsx', 'utf-8');
    assert.ok(adminViewSrc.includes('companyId: u.companyId'));
    assert.ok(adminViewSrc.includes('sendProfileInvite('));
    assert.ok(welcomeModalSrc.includes('sendProfileInvite('));
  });

  it('2. api/send-email.ts utiliza texto neutral ("Empresa") cuando falta companyName sin sustituir por Nexus', async () => {
    assert.equal(resolveSendEmailCompanyName(undefined, undefined), 'Empresa');
    assert.equal(resolveSendEmailCompanyName('', '   '), 'Empresa');
    assert.equal(resolveSendEmailCompanyName('Empresa Sin especificar', 'Empresa no resuelta'), 'Empresa');
    assert.equal(resolveSendEmailCompanyName('Bloque', ''), 'Bloque');
    assert.equal(resolveSendEmailCompanyName('', 'Retail Nova Grupo Comercial'), 'Retail Nova Grupo Comercial');

    const sendEmailSrc = fs.readFileSync('api/send-email.ts', 'utf-8');
    assert.equal(
      sendEmailSrc.includes('Industrias Nexus Automotriz'),
      false,
      'api/send-email.ts no debe contener respaldo a Industrias Nexus Automotriz'
    );

    // Verifica ejecución simulada segura sin enviar correo real cuando companyName no se envía
    const prevKey = process.env.RESEND_API_KEY;
    delete process.env.RESEND_API_KEY;
    try {
      let status = 0;
      let jsonBody: any = null;
      const req: any = {
        method: 'POST',
        body: {
          to: 'lider@empresa.example',
          name: 'Líder Test',
          type: 'stage7_final_report',
          challengeTitle: 'Alineación de turno',
        },
      };
      const res: any = {
        setHeader: () => {},
        status: (code: number) => {
          status = code;
          return {
            json: (data: any) => {
              jsonBody = data;
              return data;
            },
          };
        },
      };
      await sendEmailHandler(req, res);
      assert.equal(status, 200);
      assert.equal(jsonBody.success, true);
      assert.equal(jsonBody.simulated, true);
    } finally {
      if (prevKey !== undefined) {
        process.env.RESEND_API_KEY = prevKey;
      }
    }
  });

  it('3. POST /api/users/update acepta companyId válido (catálogo o personalizada) y resuelve empresa correcta', () => {
    const currentUser = {
      id: 'user_test_1',
      name: 'Usuario Test',
      email: 'test@empresa.example',
      role: 'leader' as const,
      companyId: 'comp_nexus',
      companyName: 'Industrias Nexus Automotriz',
      position: 'Supervisor',
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    const catalogUpdate = applyServerUserUpdate({
      current: currentUser,
      updates: { companyId: 'comp_nova', companyName: '' },
      existingUsers: [currentUser],
    });
    assert.equal(catalogUpdate.valid, true);
    if (catalogUpdate.valid) {
      assert.equal(catalogUpdate.updatedUser.companyId, 'comp_nova');
      assert.equal(catalogUpdate.updatedUser.companyName, 'Retail Nova Grupo Comercial');
    }

    const customUpdate = applyServerUserUpdate({
      current: currentUser,
      updates: { companyId: 'comp_acme_99', companyName: 'Grupo Industrial Acme' },
      existingUsers: [currentUser],
    });
    assert.equal(customUpdate.valid, true);
    if (customUpdate.valid) {
      assert.equal(customUpdate.updatedUser.companyId, 'comp_acme_99');
      assert.equal(customUpdate.updatedUser.companyName, 'Grupo Industrial Acme');
    }
  });

  it('4. POST /api/users/update rechaza companyId vacío o inválido con HTTP 400 y sin persistir cambios', async () => {
    const currentUser = {
      id: 'user_leader_carlos',
      name: 'Carlos Mendoza',
      email: 'carlos@novaretail.com',
      role: 'leader' as const,
      companyId: 'comp_nova',
      companyName: 'Retail Nova Grupo Comercial',
      position: 'Gerente',
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    for (const badId of ['', '   ', 'other', 'comp_custom', 'comp_inexistente_xyz']) {
      const result = applyServerUserUpdate({
        current: currentUser,
        updates: { companyId: badId, companyName: '' },
        existingUsers: [currentUser],
      });
      assert.equal(result.valid, false);
    }

    const dbPath = path.join(process.cwd(), 'server_users_db.json');
    const beforeSnapshot = fs.existsSync(dbPath) ? fs.readFileSync(dbPath, 'utf-8') : null;

    const emptyIdRes = await fetch('http://localhost:3000/api/users/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: 'user_leader_carlos',
        updates: { companyId: '' },
      }),
    });
    assert.equal(emptyIdRes.status, 400);
    const emptyIdBody = await emptyIdRes.json();
    assert.equal(emptyIdBody.success, false);

    const customIdRes = await fetch('http://localhost:3000/api/users/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: 'user_leader_carlos',
        updates: { companyId: 'comp_custom' },
      }),
    });
    assert.equal(customIdRes.status, 400);
    const customIdBody = await customIdRes.json();
    assert.equal(customIdBody.success, false);

    if (beforeSnapshot !== null) {
      const afterSnapshot = fs.readFileSync(dbPath, 'utf-8');
      assert.equal(afterSnapshot, beforeSnapshot, 'server_users_db.json no debe mutar ante rechazos');
    }
  });

  it('5. POST /api/users/update sin companyId conserva la empresa original (incluyendo Bloque)', () => {
    const bloqueUser = {
      id: 'user_1794335154742',
      name: 'Usuario Bloque',
      email: 'bloque@bloque.example',
      role: 'leader' as const,
      companyId: 'comp_1794335154082',
      companyName: 'Bloque',
      position: 'Líder',
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    const result = applyServerUserUpdate({
      current: bloqueUser,
      updates: { position: 'Director Operativo' },
      existingUsers: [bloqueUser],
    });
    assert.equal(result.valid, true);
    if (result.valid) {
      assert.equal(result.updatedUser.companyId, 'comp_1794335154082');
      assert.equal(result.updatedUser.companyName, 'Bloque');
      assert.equal(result.updatedUser.position, 'Director Operativo');
    }

    const placeholderNameResult = applyServerUserUpdate({
      current: bloqueUser,
      updates: { companyName: 'Empresa Sin especificar' },
      existingUsers: [bloqueUser],
    });
    assert.equal(placeholderNameResult.valid, true);
    if (placeholderNameResult.valid) {
      assert.equal(placeholderNameResult.updatedUser.companyId, 'comp_1794335154082');
      assert.equal(placeholderNameResult.updatedUser.companyName, 'Bloque');
    }
  });

  it('6. Invitación en server.ts para usuario existente con companyName vacío usa "tu organización" sin sustituir por Nexus', () => {
    const existingEmptyCompanyUser = {
      id: 'user_empty_company_1',
      name: 'Lucía Fernández',
      email: 'lucia@organizacion.example',
      role: 'hr' as const,
      companyId: 'comp_1794335154082',
      companyName: '',
      position: 'Directora RH',
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    const resolvedTarget = resolveServerInviteTargetUser({
      body: {
        userId: 'user_empty_company_1',
        email: 'lucia@organizacion.example',
      },
      existingUsers: [existingEmptyCompanyUser],
    });

    assert.equal(resolvedTarget.email, 'lucia@organizacion.example');
    assert.equal(resolvedTarget.role, 'hr');
    assert.equal(resolvedTarget.companyId, 'comp_1794335154082');
    assert.equal(resolvedTarget.companyName, 'tu organización');

    const emailContent = buildProfileInviteEmailContent(
      { ...existingEmptyCompanyUser, companyName: '   ' },
      'https://lidacta.com'
    );

    assert.equal(emailContent.displayCompanyName, 'tu organización');
    assert.ok(emailContent.text.includes('tu organización'));
    assert.ok(emailContent.html.includes('tu organización'));
    assert.equal(emailContent.text.includes('Industrias Nexus Automotriz'), false);
    assert.equal(emailContent.html.includes('Industrias Nexus Automotriz'), false);
  });
});
