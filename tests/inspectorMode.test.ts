import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import { DEFAULT_ADMIN_PROFILE, INITIAL_USERS } from '../src/data/mockData.js';
import {
  isHumanResourcesRole,
  isAdminRole,
  isLeaderRole,
  getRoleDisplayName,
} from '../src/utils/roleUtils.js';
import {
  INSPECTOR_SEED_LEADER_ID,
  INSPECTOR_SEED_HR_ID,
  resolveInspectorRoleTarget,
  executeSafeInspectorRoleImpersonation,
} from '../src/context/LidactaContext.js';
import {
  QA_TEST_LEADER_ID,
  QA_TEST_LEADER_PROFILE,
  buildTestSessionForStage,
} from '../src/utils/testSessionFixtures.js';
import type { StageNumber, UserProfile } from '../src/types/lidacta.js';

describe('Inspector Mode & Role Impersonation Logic', () => {
  it('should restrict role impersonation exclusively to Administrator sessions', () => {
    const testCanImpersonate = (user: { role: string; email: string }) => {
      return user.role === 'admin' || user.email.toLowerCase() === 'hola@lidacta.com';
    };

    // Administrator (new official email)
    assert.strictEqual(
      testCanImpersonate({ role: 'admin', email: 'hola@lidacta.com' }),
      true,
      'Admin (hola@lidacta.com) should be allowed to use inspector mode'
    );

    // Previous admin email must no longer grant admin/inspector access
    assert.strictEqual(
      testCanImpersonate({ role: 'leader', email: 'hola@taniapadierna.com' }),
      false,
      'Previous email (hola@taniapadierna.com) should NOT be allowed to use inspector mode'
    );

    // Regular Leader
    assert.strictEqual(
      testCanImpersonate({ role: 'leader', email: 'roberto.gomez@nexus-auto.com' }),
      false,
      'Leader should NOT be allowed to use inspector mode'
    );

    // Regular HR
    assert.strictEqual(
      testCanImpersonate({ role: 'hr', email: 'sofia.valenzuela@nexus-auto.com' }),
      false,
      'HR should NOT be allowed to use inspector mode'
    );
  });

  it('should compute currentUser correctly when impersonation is active', () => {
    const adminUser = DEFAULT_ADMIN_PROFILE;
    const leaderUser = INITIAL_USERS.find((u) => u.role === 'leader')!;
    const hrUser = INITIAL_USERS.find((u) => u.role === 'hr')!;

    assert.ok(leaderUser, 'Leader user must exist in mock data');
    assert.ok(hrUser, 'HR user must exist in mock data');

    // Simulator for LidactaContext currentUser useMemo
    const computeCurrentUser = (
      sessionUser: typeof adminUser,
      impersonatedUser: typeof leaderUser | null
    ) => {
      const isImpersonating = Boolean(
        sessionUser &&
          (sessionUser.role === 'admin' || sessionUser.email.toLowerCase() === 'hola@lidacta.com') &&
          impersonatedUser
      );

      if (isImpersonating && impersonatedUser) {
        return impersonatedUser;
      }
      return sessionUser;
    };

    // State 1: Normal Admin session without impersonation
    const normalState = computeCurrentUser(adminUser, null);
    assert.strictEqual(normalState.id, adminUser.id);
    assert.strictEqual(isAdminRole(normalState.role), true);
    assert.strictEqual(isLeaderRole(normalState.role), false);

    // State 2: Admin impersonating Leader
    const leaderState = computeCurrentUser(adminUser, leaderUser);
    assert.strictEqual(leaderState.id, leaderUser.id);
    assert.strictEqual(isLeaderRole(leaderState.role), true);
    assert.strictEqual(isAdminRole(leaderState.role), false);
    assert.strictEqual(getRoleDisplayName(leaderState.role), 'Líder');

    // State 3: Admin impersonating HR
    const hrState = computeCurrentUser(adminUser, hrUser);
    assert.strictEqual(hrState.id, hrUser.id);
    assert.strictEqual(isHumanResourcesRole(hrState.role), true);
    assert.strictEqual(isAdminRole(hrState.role), false);
    assert.strictEqual(getRoleDisplayName(hrState.role), 'Recursos Humanos');

    // State 4: Stop impersonation returns to Admin
    const revertedState = computeCurrentUser(adminUser, null);
    assert.strictEqual(revertedState.id, adminUser.id);
    assert.strictEqual(isAdminRole(revertedState.role), true);
  });

  it('should verify that Inspector controls are integrated in AdminView, App, and InspectorBanner', () => {
    // 1. InspectorBanner component exists and contains return button and indicators
    const bannerSource = fs.readFileSync('src/components/InspectorBanner.tsx', 'utf-8');
    assert.ok(bannerSource.includes('Modo Inspector'));
    assert.ok(bannerSource.includes('Volver a Administradora'));
    assert.ok(bannerSource.includes('Probar Modal Bienvenida'));
    assert.ok(bannerSource.includes('stopImpersonation'));
    assert.ok(bannerSource.includes('roleSwitchError'));

    // 2. App.tsx renders InspectorBanner
    const appSource = fs.readFileSync('src/App.tsx', 'utf-8');
    assert.ok(appSource.includes('<InspectorBanner />'));

    // 3. AdminView.tsx has the button and modal for simulation
    const adminSource = fs.readFileSync('src/components/AdminView.tsx', 'utf-8');
    assert.ok(adminSource.includes('Simular Vista / Roles'));
    assert.ok(adminSource.includes('isInspectorModalOpen'));
    assert.ok(adminSource.includes('inspectorRoleError'));
    assert.ok(adminSource.includes('impersonateRole'));
    assert.ok(adminSource.includes('impersonateUser'));

    // 4. LoginView.tsx remains clean with no public test buttons
    const loginSource = fs.readFileSync('src/components/LoginView.tsx', 'utf-8');
    assert.strictEqual(loginSource.includes('Acceso Rápido de Prueba'), false);
    assert.strictEqual(loginSource.includes('Ingresar como Administradora'), false);
  });

  describe('Safe Inspector Role Selection (Implementation 1)', () => {
    const bloqueLeader: UserProfile = {
      id: 'user_1794335154742',
      name: 'Líder Bloque',
      email: 'lider@bloque.example',
      role: 'leader',
      companyId: 'comp_1794335154082',
      companyName: 'Bloque',
      position: 'Líder',
      status: 'active',
    };

    const customTestHr: UserProfile = {
      id: 'user_1793402877896',
      name: 'Nuevo Usuario Administrador',
      email: 'rh.prueba@example.com',
      role: 'hr',
      companyId: 'comp_nexus',
      companyName: 'Industrias Nexus Automotriz',
      position: 'RH',
      status: 'active',
    };

    it('1. Con user_leader_roberto activo, Cargar Vista de Líder funciona como antes', () => {
      const toasts: Array<{ message: string; type?: string }> = [];
      let impersonated: UserProfile | null = null;

      const res = executeSafeInspectorRoleImpersonation({
        role: 'leader',
        sessionUser: DEFAULT_ADMIN_PROFILE,
        allUsers: INITIAL_USERS,
        impersonateUser: (u) => {
          impersonated = u;
        },
        showToast: (message, type) => toasts.push({ message, type }),
      });

      assert.strictEqual(res.success, true);
      assert.strictEqual(impersonated?.id, INSPECTOR_SEED_LEADER_ID);
      assert.strictEqual(toasts.length, 0);
    });

    it('2. Si Roberto no existe, no se selecciona ningún otro líder', () => {
      const usersWithoutRoberto = INITIAL_USERS.filter((u) => u.id !== INSPECTOR_SEED_LEADER_ID);
      const resolution = resolveInspectorRoleTarget({
        role: 'leader',
        allUsers: usersWithoutRoberto,
      });

      assert.strictEqual(resolution.user, null);
      assert.ok(resolution.errorMessage?.includes('perfil semilla de líder'));
    });

    it('3. Si el único líder disponible es user_1794335154742 (Bloque), el Inspector NO lo selecciona', () => {
      const toasts: Array<{ message: string; type?: string }> = [];
      let impersonated: UserProfile | null = null;

      const res = executeSafeInspectorRoleImpersonation({
        role: 'leader',
        sessionUser: DEFAULT_ADMIN_PROFILE,
        allUsers: [DEFAULT_ADMIN_PROFILE, bloqueLeader],
        impersonateUser: (u) => {
          impersonated = u;
        },
        showToast: (message, type) => toasts.push({ message, type }),
      });

      assert.strictEqual(res.success, false);
      assert.strictEqual(impersonated, null);
      assert.strictEqual(toasts.length, 1);
      assert.strictEqual(toasts[0].type, 'error');
      assert.ok(toasts[0].message.includes('no está disponible'));
    });

    it('4. Con user_hr_sofia activa, Cargar Vista de RH funciona como antes', () => {
      const toasts: Array<{ message: string; type?: string }> = [];
      let impersonated: UserProfile | null = null;

      const res = executeSafeInspectorRoleImpersonation({
        role: 'hr',
        sessionUser: DEFAULT_ADMIN_PROFILE,
        allUsers: INITIAL_USERS,
        impersonateUser: (u) => {
          impersonated = u;
        },
        showToast: (message, type) => toasts.push({ message, type }),
      });

      assert.strictEqual(res.success, true);
      assert.strictEqual(impersonated?.id, INSPECTOR_SEED_HR_ID);
      assert.strictEqual(toasts.length, 0);
    });

    it('5. Si Sofía no existe, no se selecciona ningún otro perfil RH (ni user_hr_mariana ni user_1793402877896)', () => {
      const usersWithoutSofia = [
        ...INITIAL_USERS.filter((u) => u.id !== INSPECTOR_SEED_HR_ID),
        customTestHr,
      ];
      const toasts: Array<{ message: string; type?: string }> = [];
      let impersonated: UserProfile | null = null;

      const res = executeSafeInspectorRoleImpersonation({
        role: 'hr',
        sessionUser: DEFAULT_ADMIN_PROFILE,
        allUsers: usersWithoutSofia,
        impersonateUser: (u) => {
          impersonated = u;
        },
        showToast: (message, type) => toasts.push({ message, type }),
      });

      assert.strictEqual(res.success, false);
      assert.strictEqual(impersonated, null);
      assert.strictEqual(toasts.length, 1);
      assert.strictEqual(toasts[0].type, 'error');
      assert.ok(toasts[0].message.includes('perfil semilla de RH'));
    });

    it('6. Si el usuario semilla está inactivo, la simulación no se carga', () => {
      const usersWithInactiveSeeds = INITIAL_USERS.map((u) =>
        u.id === INSPECTOR_SEED_LEADER_ID || u.id === INSPECTOR_SEED_HR_ID
          ? { ...u, status: 'inactive' as const }
          : u
      );

      let impersonated: UserProfile | null = null;
      const toasts: Array<{ message: string; type?: string }> = [];

      const leaderRes = executeSafeInspectorRoleImpersonation({
        role: 'leader',
        sessionUser: DEFAULT_ADMIN_PROFILE,
        allUsers: usersWithInactiveSeeds,
        impersonateUser: (u) => {
          impersonated = u;
        },
        showToast: (message, type) => toasts.push({ message, type }),
      });

      const hrRes = executeSafeInspectorRoleImpersonation({
        role: 'hr',
        sessionUser: DEFAULT_ADMIN_PROFILE,
        allUsers: usersWithInactiveSeeds,
        impersonateUser: (u) => {
          impersonated = u;
        },
        showToast: (message, type) => toasts.push({ message, type }),
      });

      assert.strictEqual(leaderRes.success, false);
      assert.strictEqual(hrRes.success, false);
      assert.strictEqual(impersonated, null);
      assert.strictEqual(toasts.length, 2);
      assert.ok(toasts.every((t) => t.type === 'error' && t.message.includes('inactiva')));
    });

    it('7. Si falla la selección, el contexto actual permanece intacto', () => {
      const currentSession = DEFAULT_ADMIN_PROFILE;
      const existingImpersonated = INITIAL_USERS.find((u) => u.id === INSPECTOR_SEED_HR_ID)!;
      let activeImpersonated: UserProfile | null = existingImpersonated;
      let activeSession: UserProfile = currentSession;

      const res = executeSafeInspectorRoleImpersonation({
        role: 'leader',
        sessionUser: activeSession,
        allUsers: [currentSession, existingImpersonated, bloqueLeader],
        impersonateUser: (u) => {
          activeImpersonated = u;
        },
        showToast: () => {},
      });

      assert.strictEqual(res.success, false);
      assert.strictEqual(activeSession.id, DEFAULT_ADMIN_PROFILE.id);
      assert.strictEqual(activeImpersonated?.id, INSPECTOR_SEED_HR_ID);
    });

    it('8. impersonateUser(user) continúa funcionando sin cambios para selección manual', () => {
      const contextSrc = fs.readFileSync('src/context/LidactaContext.tsx', 'utf-8');
      assert.ok(
        contextSrc.includes('const impersonateUser = (userOrId: string | UserProfile) => {')
      );
      assert.ok(
        contextSrc.includes('target = allUsers.find((u) => u.id === userOrId || u.email.toLowerCase() === userOrId.toLowerCase());')
      );
      assert.ok(
        contextSrc.includes('setImpersonatedUser(target);')
      );
      assert.ok(
        !contextSrc.includes('INITIAL_USERS.find((u) => isHumanResourcesRole(u.role))')
      );
      assert.ok(
        !contextSrc.includes("allUsers.find((u) => u.role === 'leader') ||")
      );
    });

    it('9. El generador QA de las siete etapas continúa funcionando', () => {
      const stages: StageNumber[] = [1, 2, 3, 4, 5, 6, 7];
      for (const stage of stages) {
        const session = buildTestSessionForStage(stage, 'pending_verification', QA_TEST_LEADER_PROFILE);
        assert.strictEqual(session.leaderId, QA_TEST_LEADER_ID);
        assert.strictEqual(session.isTestSession, true);
        assert.strictEqual(session.currentStage, stage);
      }
    });
  });
});

