import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canAcceptPendingInvitation,
  canCreateInvitationOrActivateUser,
  computeCompanySeatUsage,
  doesInvitationReserveSeat,
  doesUserConsumeCommercialSeat,
  QuotaPolicyError,
  updateCompanyQuotasWithAuditTx,
} from '../api/_db/quotas';
import type {
  DbCompany,
  DbInvitation,
  DbQueryExecutor,
  DbQueryResult,
  DbUser,
} from '../api/_db/types';

const NOW = new Date('2026-12-02T12:00:00.000Z');
const FUTURE = '2026-12-09T12:00:00.000Z';
const PAST = '2026-11-25T12:00:00.000Z';

function makeCompany(overrides: Partial<DbCompany> = {}): DbCompany {
  return {
    id: 'comp_synth_pilot',
    name: 'Empresa Piloto Sintetica',
    status: 'active',
    isTestCompany: true,
    leaderSeatLimit: 4,
    hrSeatLimit: 3,
    ...overrides,
  };
}

function makeUser(overrides: Partial<DbUser> = {}): DbUser {
  return {
    id: 'user_synth_1',
    companyId: 'comp_synth_pilot',
    role: 'leader',
    email: 'synth1@example.test',
    name: 'Usuario Sintetico',
    status: 'active',
    accountClassification: 'production',
    ...overrides,
  };
}

function makeInvitation(overrides: Partial<DbInvitation> = {}): DbInvitation {
  return {
    id: 'inv_synth_1',
    companyId: 'comp_synth_pilot',
    email: 'invite1@example.test',
    role: 'leader',
    status: 'pending',
    expiresAt: FUTURE,
    ...overrides,
  };
}

test('Etapa 1 Clasificacion: solo production + active + leader/hr consumen cupo comercial', () => {
  assert.equal(
    doesUserConsumeCommercialSeat(
      makeUser({ accountClassification: 'production', status: 'active', role: 'leader' })
    ),
    'leader'
  );
  assert.equal(
    doesUserConsumeCommercialSeat(
      makeUser({ accountClassification: 'production', status: 'active', role: 'hr' })
    ),
    'hr'
  );
  // Cuentas que NO consumen cupo comercial
  assert.equal(
    doesUserConsumeCommercialSeat(
      makeUser({ accountClassification: 'seed', role: 'leader' })
    ),
    null
  );
  assert.equal(
    doesUserConsumeCommercialSeat(
      makeUser({ accountClassification: 'qa', role: 'leader' })
    ),
    null
  );
  assert.equal(
    doesUserConsumeCommercialSeat(
      makeUser({ accountClassification: 'fictitious', role: 'hr' })
    ),
    null
  );
  assert.equal(
    doesUserConsumeCommercialSeat(
      makeUser({ accountClassification: 'admin_operational', role: 'admin' })
    ),
    null
  );
  assert.equal(
    doesUserConsumeCommercialSeat(
      makeUser({ accountClassification: 'production', role: 'admin' })
    ),
    null
  );
  assert.equal(
    doesUserConsumeCommercialSeat(
      makeUser({ accountClassification: 'production', status: 'inactive', role: 'leader' })
    ),
    null
  );
});

test('Etapa 1 Cupos: empresas 0/0 con perfiles seed/qa/admin asociados conservan asociaciones sin sobrecupo', () => {
  const zeroQuotaCompany = makeCompany({
    id: 'comp_synth_zero',
    name: 'Empresa Sintetica 0/0',
    isTestCompany: false,
    leaderSeatLimit: 0,
    hrSeatLimit: 0,
  });

  const users: DbUser[] = [
    makeUser({
      id: 'user_synth_admin',
      companyId: 'comp_synth_zero',
      role: 'admin',
      accountClassification: 'admin_operational',
    }),
    makeUser({
      id: 'user_synth_seed_leader',
      companyId: 'comp_synth_zero',
      role: 'leader',
      accountClassification: 'seed',
    }),
    makeUser({
      id: 'user_synth_seed_hr',
      companyId: 'comp_synth_zero',
      role: 'hr',
      accountClassification: 'seed',
    }),
    makeUser({
      id: 'user_synth_qa_leader',
      companyId: 'comp_synth_zero',
      role: 'leader',
      accountClassification: 'qa',
    }),
    makeUser({
      id: 'user_synth_fict_hr',
      companyId: 'comp_synth_zero',
      role: 'hr',
      accountClassification: 'fictitious',
    }),
  ];

  const usage = computeCompanySeatUsage(zeroQuotaCompany, users, [], NOW);

  assert.equal(usage.leader.occupied, 0);
  assert.equal(usage.leader.overLimit, false);
  assert.equal(usage.hr.occupied, 0);
  assert.equal(usage.hr.overLimit, false);
  assert.equal(usage.excludedNonCommercialUsers, 4);
  assert.equal(usage.excludedAdminUsers, 1);
  // Las asociaciones originales de companyId no se modifican
  assert.ok(users.every((u) => u.companyId === 'comp_synth_zero'));
});

test('Etapa 1 Cupos: piloto de Empresa de Prueba (4/3) contabiliza usuarios reales e invitaciones vigentes', () => {
  const pilotCompany = makeCompany({
    id: 'comp_synth_prueba',
    name: 'Empresa de Prueba Sintetica',
    leaderSeatLimit: 4,
    hrSeatLimit: 3,
  });

  const users: DbUser[] = [
    // 2 lideres reales del piloto -> consumen 2 cupos
    makeUser({ id: 'p_l1', companyId: 'comp_synth_prueba', role: 'leader', accountClassification: 'production' }),
    makeUser({ id: 'p_l2', companyId: 'comp_synth_prueba', role: 'leader', accountClassification: 'production' }),
    // 1 HR real del piloto -> consume 1 cupo HR
    makeUser({ id: 'p_h1', companyId: 'comp_synth_prueba', role: 'hr', accountClassification: 'production' }),
    // 1 QA y 1 seed en la misma empresa -> 0 cupos
    makeUser({ id: 'p_qa', companyId: 'comp_synth_prueba', role: 'leader', accountClassification: 'qa' }),
    makeUser({ id: 'p_seed', companyId: 'comp_synth_prueba', role: 'hr', accountClassification: 'seed' }),
    // 1 usuario inactivo -> 0 cupos
    makeUser({ id: 'p_inact', companyId: 'comp_synth_prueba', role: 'leader', status: 'inactive', accountClassification: 'production' }),
  ];

  const invitations: DbInvitation[] = [
    // 2 invitaciones lider vigentes -> reservan 2 cupos (total 4/4)
    makeInvitation({ id: 'inv_l1', companyId: 'comp_synth_prueba', role: 'leader', status: 'pending', expiresAt: FUTURE }),
    makeInvitation({ id: 'inv_l2', companyId: 'comp_synth_prueba', role: 'leader', status: 'pending', expiresAt: FUTURE }),
    // 1 vencida, 1 revocada, 1 aceptada -> 0 reserva
    makeInvitation({ id: 'inv_exp', companyId: 'comp_synth_prueba', role: 'leader', status: 'pending', expiresAt: PAST }),
    makeInvitation({ id: 'inv_rev', companyId: 'comp_synth_prueba', role: 'hr', status: 'revoked', expiresAt: FUTURE }),
    makeInvitation({ id: 'inv_acc', companyId: 'comp_synth_prueba', role: 'hr', status: 'accepted', expiresAt: FUTURE }),
  ];

  assert.equal(doesInvitationReserveSeat(invitations[2], NOW), null);
  assert.equal(doesInvitationReserveSeat(invitations[3], NOW), null);
  assert.equal(doesInvitationReserveSeat(invitations[4], NOW), null);

  const usage = computeCompanySeatUsage(pilotCompany, users, invitations, NOW);
  assert.equal(usage.leader.activeProductionCount, 2);
  assert.equal(usage.leader.pendingInvitationCount, 2);
  assert.equal(usage.leader.occupied, 4);
  assert.equal(usage.leader.available, 0);
  assert.equal(usage.hr.occupied, 1);
  assert.equal(usage.hr.available, 2);

  // Al llegar a 4/4 lideres, bloquear nueva invitacion lider con 409, pero permitir HR (1/3) y admin
  const leaderDecision = canCreateInvitationOrActivateUser(pilotCompany, users, invitations, 'leader', 'production', NOW);
  assert.equal(leaderDecision.allowed, false);
  assert.equal(leaderDecision.statusCode, 409);

  const hrDecision = canCreateInvitationOrActivateUser(pilotCompany, users, invitations, 'hr', 'production', NOW);
  assert.equal(hrDecision.allowed, true);

  const adminDecision = canCreateInvitationOrActivateUser(pilotCompany, users, invitations, 'admin', 'admin_operational', NOW);
  assert.equal(adminDecision.allowed, true);
  assert.equal(adminDecision.code, 'ROLE_DOES_NOT_CONSUME_SEAT');
});

test('Etapa 1 Opcion A: recorte de cupo marca sobrecupo sin desactivar usuarios y bloquea aceptar invitacion pendiente con 409', () => {
  // Limite original 3 -> 2 activos + 1 invitacion pendiente; luego se recorta a 1
  const reducedCompany = makeCompany({
    id: 'comp_synth_reduced',
    leaderSeatLimit: 1,
    hrSeatLimit: 1,
  });

  const users: DbUser[] = [
    makeUser({ id: 'u1', companyId: 'comp_synth_reduced', role: 'leader', accountClassification: 'production' }),
    makeUser({ id: 'u2', companyId: 'comp_synth_reduced', role: 'leader', accountClassification: 'production' }),
  ];

  const pendingInvite = makeInvitation({
    id: 'inv_pending_1',
    companyId: 'comp_synth_reduced',
    role: 'leader',
    status: 'pending',
    expiresAt: FUTURE,
  });

  const usage = computeCompanySeatUsage(reducedCompany, users, [pendingInvite], NOW);
  assert.equal(usage.leader.overLimit, true);
  assert.equal(usage.leader.occupied, 3);

  // Opcion A: bloquear aceptacion de invitacion pendiente conservando su estado intacto
  const acceptDecision = canAcceptPendingInvitation(
    reducedCompany,
    users,
    [pendingInvite],
    pendingInvite,
    NOW
  );
  assert.equal(acceptDecision.allowed, false);
  assert.equal(acceptDecision.statusCode, 409);
  assert.equal(acceptDecision.code, 'OVER_LIMIT_ACCEPT_BLOCKED');
  assert.equal(pendingInvite.status, 'pending');

  // Caso 2 de Opcion A: 0 activos, 2 pendientes, limite recortado a 1 -> sobrecupo (2 > 1), bloqueado
  const zeroActiveCompany = makeCompany({ id: 'comp_synth_cut2', leaderSeatLimit: 1 });
  const twoPending = [
    makeInvitation({ id: 'p1', companyId: 'comp_synth_cut2', role: 'leader', status: 'pending', expiresAt: FUTURE }),
    makeInvitation({ id: 'p2', companyId: 'comp_synth_cut2', role: 'leader', status: 'pending', expiresAt: FUTURE }),
  ];
  const acceptCut2 = canAcceptPendingInvitation(zeroActiveCompany, [], twoPending, twoPending[0], NOW);
  assert.equal(acceptCut2.allowed, false);
  assert.equal(acceptCut2.statusCode, 409);

  // Caso valido: 1 activo, 1 pendiente, limite = 2 -> dentro de capacidad, debe permitir aceptar
  const validCompany = makeCompany({ id: 'comp_synth_valid', leaderSeatLimit: 2 });
  const oneActive = [makeUser({ id: 'va1', companyId: 'comp_synth_valid', role: 'leader' })];
  const onePending = [makeInvitation({ id: 'vp1', companyId: 'comp_synth_valid', role: 'leader', status: 'pending', expiresAt: FUTURE })];
  const acceptValid = canAcceptPendingInvitation(validCompany, oneActive, onePending, onePending[0], NOW);
  assert.equal(acceptValid.allowed, true);
  assert.equal(acceptValid.statusCode, 200);
});

test('Etapa 1 Auditoria SQL de cupos: bloquea FOR UPDATE, registra bitacora y exige rol admin', async () => {
  const executedQueries: Array<{ sql: string; params?: readonly unknown[] }> = [];
  let companyLimitLeader = 4;
  let companyLimitHr = 3;

  const mockDb: DbQueryExecutor = {
    async query<Row = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[]
    ): Promise<DbQueryResult<Row>> {
      executedQueries.push({ sql, params });
      if (sql.includes('FROM companies') && sql.includes('FOR UPDATE')) {
        return {
          rows: [
            {
              id: 'comp_synth_pilot',
              name: 'Empresa Piloto Sintetica',
              status: 'active',
              is_test_company: true,
              leader_seat_limit: companyLimitLeader,
              hr_seat_limit: companyLimitHr,
            } as unknown as Row,
          ],
          rowCount: 1,
        };
      }
      if (sql.includes('FROM users')) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('FROM invitations')) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('UPDATE companies')) {
        companyLimitLeader = Number(params?.[1]);
        companyLimitHr = Number(params?.[2]);
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
  };

  await assert.rejects(
    () =>
      updateCompanyQuotasWithAuditTx(mockDb, {
        companyId: 'comp_synth_pilot',
        actorUserId: 'user_synth_hr',
        actorRole: 'hr',
        newLeaderSeatLimit: 15,
        newHrSeatLimit: 5,
      }),
    (err: unknown) => err instanceof QuotaPolicyError && err.statusCode === 403
  );

  const result = await updateCompanyQuotasWithAuditTx(mockDb, {
    companyId: 'comp_synth_pilot',
    actorUserId: 'user_synth_admin',
    actorRole: 'admin',
    newLeaderSeatLimit: 15,
    newHrSeatLimit: 5,
    reason: 'Ampliacion piloto',
    now: NOW,
  });

  assert.equal(result.company.leaderSeatLimit, 15);
  assert.equal(result.company.hrSeatLimit, 5);
  assert.equal(result.auditLog.previousLeaderLimit, 4);
  assert.equal(result.auditLog.newLeaderLimit, 15);
  assert.ok(executedQueries.some((q) => q.sql.includes('FOR UPDATE')));
  assert.ok(executedQueries.some((q) => q.sql.includes('INSERT INTO company_quota_audit_logs')));
});
