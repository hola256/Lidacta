import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertCanReadPersonalData,
  assertConsentOwner,
  assertValidBirthDate,
  ConsentPolicyError,
  evaluateHrSummarySyncVersion,
  evaluatePersonalConsentSyncVersion,
  grantHrSummaryConsentTx,
  revokeHrSummaryConsentTx,
  sanitizeHrSummarySyncPayload,
  sanitizePersonalDataSyncPayload,
  syncAuthorizedHrSummaryTx,
  syncAuthorizedPersonalDataTx,
} from '../api/_db/consent';
import {
  DatabaseUnavailableError,
  getSupabaseConnectionStatus,
  withSupabaseTransaction,
} from '../api/_db/supabaseClient';
import type {
  DbActorContext,
  DbQueryExecutor,
  DbQueryResult,
  HrConsentStatus,
} from '../api/_db/types';

const leaderActor: DbActorContext = {
  userId: 'user_synth_leader',
  companyId: 'comp_synth_1',
  role: 'leader',
};

const hrActor: DbActorContext = {
  userId: 'user_synth_hr',
  companyId: 'comp_synth_1',
  role: 'hr',
};

const adminActor: DbActorContext = {
  userId: 'user_synth_admin',
  companyId: 'comp_synth_1',
  role: 'admin',
};

test('Etapa 1 Consentimiento Versiones: aplica exactamente las reglas aprobadas (409 / 200)', () => {
  // 1. Sin otorgamiento previo -> 409 (sync nunca crea consentimiento)
  const missing = evaluateHrSummarySyncVersion(null, 1);
  assert.equal(missing.allowed, false);
  assert.equal(missing.statusCode, 409);
  assert.equal(missing.code, 'CONSENT_NOT_GRANTED');

  // 2. Consentimiento revocado -> 409 siempre (sync nunca reactiva)
  const revoked = evaluateHrSummarySyncVersion(
    { consentStatus: 'revoked', consentVersion: 2 },
    2
  );
  assert.equal(revoked.allowed, false);
  assert.equal(revoked.statusCode, 409);
  assert.equal(revoked.code, 'CONSENT_REVOKED');

  // 3. Version cliente menor a servidor -> 409 por desactualizado
  const stale = evaluateHrSummarySyncVersion(
    { consentStatus: 'active', consentVersion: 3 },
    2
  );
  assert.equal(stale.allowed, false);
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.code, 'STALE_CONSENT_VERSION');

  // 4. Version cliente mayor a servidor -> 409 por version invalida/adelantada
  const ahead = evaluateHrSummarySyncVersion(
    { consentStatus: 'active', consentVersion: 3 },
    4
  );
  assert.equal(ahead.allowed, false);
  assert.equal(ahead.statusCode, 409);
  assert.equal(ahead.code, 'AHEAD_CONSENT_VERSION');

  // 5. Ambas versiones coinciden y consentimiento activo -> 200 permitido
  const matching = evaluateHrSummarySyncVersion(
    { consentStatus: 'active', consentVersion: 3 },
    3
  );
  assert.equal(matching.allowed, true);
  assert.equal(matching.statusCode, 200);
  assert.equal(matching.code, 'OK');
});

test('Etapa 1 Consentimiento Lista Explicita: rechaza campos privados o abiertos con 403 Forbidden', () => {
  const valid = sanitizeHrSummarySyncPayload({
    mentorshipTitle: 'Comunicacion efectiva',
    areaKey: 'communication',
    actionPlanSummary: { what: 'Conversar acuerdos', isCompleted: false },
    learningSummary: 'Escuchar antes de concluir.',
  });
  assert.equal(valid.areaKey, 'communication');

  const forbiddenFields = [
    { messages: [{ text: 'privado' }] },
    { conversation: 'chat privado' },
    { diagnostics: { level: 'high' } },
    { privateReflections: 'nota personal' },
    { finalReport: 'reporte privado' },
    { consentStatus: 'active' },
    { consentVersion: 99 },
    { customOpenField: 'no permitido' },
  ];

  for (const payload of forbiddenFields) {
    assert.throws(
      () => sanitizeHrSummarySyncPayload(payload),
      (err: unknown) => err instanceof ConsentPolicyError && err.statusCode === 403
    );
  }

  // Campos personales solo permiten birthDate y whatsapp
  const validPersonal = sanitizePersonalDataSyncPayload({
    birthDate: '1990-05-12',
    whatsapp: '+525500000000',
  });
  assert.equal(validPersonal.birthDate, '1990-05-12');

  assert.throws(
    () => sanitizePersonalDataSyncPayload({ actionPlanSummary: {}, extra: true }),
    (err: unknown) => err instanceof ConsentPolicyError && err.statusCode === 403
  );
});

test('Etapa 1 Autorizacion y Privacidad: 403 si no es titular y aislamiento de RH frente a datos personales', () => {
  assert.throws(
    () => assertConsentOwner(hrActor, leaderActor.userId, leaderActor.companyId),
    (err: unknown) => err instanceof ConsentPolicyError && err.statusCode === 403
  );
  assert.throws(
    () => assertConsentOwner(adminActor, leaderActor.userId, leaderActor.companyId),
    (err: unknown) => err instanceof ConsentPolicyError && err.statusCode === 403
  );

  // RH nunca puede leer WhatsApp ni cumpleanos aunque el consentimiento este otorgado
  assert.throws(
    () =>
      assertCanReadPersonalData(hrActor, leaderActor.userId, 'whatsapp_contact', {
        purpose: 'whatsapp_contact',
        status: 'granted',
      }),
    (err: unknown) => err instanceof ConsentPolicyError && err.statusCode === 403
  );

  // Admin solo accede si existe consentimiento especifico 'granted' para ese proposito exacto
  assert.throws(
    () =>
      assertCanReadPersonalData(adminActor, leaderActor.userId, 'birthday_greetings', {
        purpose: 'whatsapp_contact',
        status: 'granted',
      }),
    (err: unknown) => err instanceof ConsentPolicyError && err.statusCode === 403
  );
  assert.doesNotThrow(() =>
    assertCanReadPersonalData(adminActor, leaderActor.userId, 'birthday_greetings', {
      purpose: 'birthday_greetings',
      status: 'granted',
    })
  );

  // Independencia de consentimientos personales
  assert.equal(
    evaluatePersonalConsentSyncVersion(
      { status: 'revoked', consentVersion: 2 },
      2
    ).statusCode,
    409
  );
  assert.equal(
    evaluatePersonalConsentSyncVersion(
      { status: 'granted', consentVersion: 2 },
      2
    ).statusCode,
    200
  );
});

test('Etapa 1 Flujo Transaccional Consentimiento RH: grant -> sync -> revoke -> bloqueo de sync antigua -> re-grant explicito', async () => {
  interface MemSummary {
    mentorship_id: string;
    user_id: string;
    company_id: string;
    area_key: string | null;
    mentorship_title: string | null;
    action_plan_summary: Record<string, unknown> | null;
    learning_summary: string | null;
    consent_status: HrConsentStatus;
    consent_version: number;
    consented_at: string | null;
    revoked_at: string | null;
    updated_at: string;
  }

  let stored: MemSummary | null = null;
  const events: Array<{ action: unknown; version: unknown }> = [];

  const mockDb: DbQueryExecutor = {
    async query<Row = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[]
    ): Promise<DbQueryResult<Row>> {
      if (sql.includes('SELECT * FROM mentorship_hr_summaries')) {
        return { rows: stored ? [stored as unknown as Row] : [], rowCount: stored ? 1 : 0 };
      }
      if (sql.includes('INSERT INTO mentorship_hr_summaries') && sql.includes("'active'")) {
        const version = Number(params?.[3]);
        stored = {
          mentorship_id: String(params?.[0]),
          user_id: String(params?.[1]),
          company_id: String(params?.[2]),
          area_key: stored?.area_key ?? null,
          mentorship_title: stored?.mentorship_title ?? null,
          action_plan_summary: stored?.action_plan_summary ?? null,
          learning_summary: stored?.learning_summary ?? null,
          consent_status: 'active',
          consent_version: version,
          consented_at: '2026-12-02T12:00:00.000Z',
          revoked_at: null,
          updated_at: '2026-12-02T12:00:00.000Z',
        };
        return { rows: [stored as unknown as Row], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO mentorship_hr_summaries') && sql.includes("'revoked'")) {
        const version = Number(params?.[3]);
        stored = {
          mentorship_id: String(params?.[0]),
          user_id: String(params?.[1]),
          company_id: String(params?.[2]),
          area_key: null,
          mentorship_title: null,
          action_plan_summary: null,
          learning_summary: null,
          consent_status: 'revoked',
          consent_version: version,
          consented_at: stored?.consented_at ?? null,
          revoked_at: '2026-12-02T12:05:00.000Z',
          updated_at: '2026-12-02T12:05:00.000Z',
        };
        return { rows: [stored as unknown as Row], rowCount: 1 };
      }
      if (sql.includes('UPDATE mentorship_hr_summaries') && stored) {
        stored = {
          ...stored,
          area_key: params?.[1] ? (params?.[2] as string | null) : stored.area_key,
          mentorship_title: params?.[3] ? (params?.[4] as string | null) : stored.mentorship_title,
          action_plan_summary: params?.[5]
            ? (params?.[6] ? JSON.parse(String(params[6])) : null)
            : stored.action_plan_summary,
          learning_summary: params?.[7] ? (params?.[8] as string | null) : stored.learning_summary,
          updated_at: '2026-12-02T12:01:00.000Z',
        };
        return { rows: [stored as unknown as Row], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO user_consent_events')) {
        events.push({ action: params?.[2], version: params?.[3] });
      }
      return { rows: [], rowCount: 1 };
    },
  };

  // Sync sin grant previo -> 409
  await assert.rejects(
    () =>
      syncAuthorizedHrSummaryTx(mockDb, {
        actor: leaderActor,
        mentorshipId: 'm_synth_1',
        clientConsentVersion: 1,
        payload: { learningSummary: 'Intento sin permiso' },
      }),
    (err: unknown) => err instanceof ConsentPolicyError && err.statusCode === 409
  );

  // Grant explicito -> version 1
  const granted = await grantHrSummaryConsentTx(mockDb, {
    actor: leaderActor,
    mentorshipId: 'm_synth_1',
  });
  assert.equal(granted.consentStatus, 'active');
  assert.equal(granted.consentVersion, 1);

  // Sync con version 1 coincidente -> permitida y permite limpiar un campo a null
  const synced = await syncAuthorizedHrSummaryTx(mockDb, {
    actor: leaderActor,
    mentorshipId: 'm_synth_1',
    clientConsentVersion: 1,
    payload: {
      areaKey: 'trust',
      learningSummary: 'Aprendizaje compartido',
    },
  });
  assert.equal(synced.learningSummary, 'Aprendizaje compartido');

  const clearedField = await syncAuthorizedHrSummaryTx(mockDb, {
    actor: leaderActor,
    mentorshipId: 'm_synth_1',
    clientConsentVersion: 1,
    payload: { learningSummary: null },
  });
  assert.equal(clearedField.learningSummary, null);

  // Revocacion explicita -> version 2 y limpieza total
  const revoked = await revokeHrSummaryConsentTx(mockDb, {
    actor: leaderActor,
    mentorshipId: 'm_synth_1',
  });
  assert.equal(revoked.consentStatus, 'revoked');
  assert.equal(revoked.consentVersion, 2);
  assert.equal(revoked.areaKey, null);

  // Sync antigua (version 1 o version 2 ya revocada) -> 409 y no reactiva
  await assert.rejects(
    () =>
      syncAuthorizedHrSummaryTx(mockDb, {
        actor: leaderActor,
        mentorshipId: 'm_synth_1',
        clientConsentVersion: 1,
        payload: { learningSummary: 'Reintento viejo' },
      }),
    (err: unknown) => err instanceof ConsentPolicyError && err.statusCode === 409
  );
  await assert.rejects(
    () =>
      syncAuthorizedHrSummaryTx(mockDb, {
        actor: leaderActor,
        mentorshipId: 'm_synth_1',
        clientConsentVersion: 2,
        payload: { learningSummary: 'Reintento sobre revocado' },
      }),
    (err: unknown) => err instanceof ConsentPolicyError && err.statusCode === 409
  );

  // Nuevo grant explicito -> version 3 emitido por servidor
  const regranted = await grantHrSummaryConsentTx(mockDb, {
    actor: leaderActor,
    mentorshipId: 'm_synth_1',
  });
  assert.equal(regranted.consentStatus, 'active');
  assert.equal(regranted.consentVersion, 3);
  assert.equal(events.length, 3);
});

test('Etapa 1 Supabase Client: fail-closed 503 sin credenciales y sin exposicion de secretos', async () => {
  const unconfiguredStatus = getSupabaseConnectionStatus({});
  assert.equal(unconfiguredStatus.configured, false);
  assert.equal(unconfiguredStatus.sourceEnv, null);

  await assert.rejects(
    () => withSupabaseTransaction(async () => 'ok', undefined, {}),
    (err: unknown) =>
      err instanceof DatabaseUnavailableError && err.statusCode === 503
  );

  const serverlessStatus = getSupabaseConnectionStatus({
    SUPABASE_DB_POOLER_URL: 'postgres://user:secret@aws-0-us.pooler.supabase.com:6543/postgres',
    VERCEL: '1',
  });
  assert.equal(serverlessStatus.configured, true);
  assert.equal(serverlessStatus.sourceEnv, 'SUPABASE_DB_POOLER_URL');
  assert.equal(serverlessStatus.sslEnabled, true);
  assert.equal(serverlessStatus.sslRejectUnauthorized, true);
  assert.equal(serverlessStatus.serverlessMode, true);
  assert.equal(serverlessStatus.maxPoolSize, 1);
  // Verificar que el objeto de estado no contiene la URL ni credenciales
  assert.equal(JSON.stringify(serverlessStatus).includes('secret'), false);
});

test('Etapa 2 P0-1, P0-2 y P0-3: separacion estricta por proposito, validacion de birthDate y rol leader exclusivo en consentimientos RH', async () => {
  const fixedNow = new Date('2026-12-07T12:00:00.000Z');

  // P0-1: whatsapp_contact solo permite whatsapp; birthday_greetings solo permite birthDate; {} da 400
  const onlyWa = sanitizePersonalDataSyncPayload({ whatsapp: '+525512345678' }, 'whatsapp_contact', fixedNow);
  assert.equal(onlyWa.whatsapp, '+525512345678');
  assert.equal(onlyWa.birthDate, undefined);

  assert.throws(
    () => sanitizePersonalDataSyncPayload({ birthDate: '1990-05-12' }, 'whatsapp_contact', fixedNow),
    (err: unknown) => err instanceof ConsentPolicyError && err.statusCode === 403 && err.code === 'FORBIDDEN_PERSONAL_FIELD'
  );
  assert.throws(
    () => sanitizePersonalDataSyncPayload({ whatsapp: '+525512345678', birthDate: '1990-05-12' }, 'whatsapp_contact', fixedNow),
    (err: unknown) => err instanceof ConsentPolicyError && err.statusCode === 403 && err.code === 'FORBIDDEN_PERSONAL_FIELD'
  );

  const onlyBd = sanitizePersonalDataSyncPayload({ birthDate: '1990-05-12' }, 'birthday_greetings', fixedNow);
  assert.equal(onlyBd.birthDate, '1990-05-12');
  assert.equal(onlyBd.whatsapp, undefined);

  assert.throws(
    () => sanitizePersonalDataSyncPayload({ whatsapp: '+525512345678' }, 'birthday_greetings', fixedNow),
    (err: unknown) => err instanceof ConsentPolicyError && err.statusCode === 403 && err.code === 'FORBIDDEN_PERSONAL_FIELD'
  );
  assert.throws(
    () => sanitizePersonalDataSyncPayload({}, 'whatsapp_contact', fixedNow),
    (err: unknown) => err instanceof ConsentPolicyError && err.statusCode === 400 && err.code === 'INVALID_PERSONAL_PAYLOAD'
  );

  // P0-2: formato estricto YYYY-MM-DD, existencia en calendario, rechazo de fechas futuras y soporte de null
  assert.equal(assertValidBirthDate('1990-05-12', fixedNow), '1990-05-12');
  assert.equal(assertValidBirthDate('2000-02-29', fixedNow), '2000-02-29'); // bisiesto valido
  assert.equal(assertValidBirthDate(null, fixedNow), null);

  for (const badDate of ['', '31/12/1990', '1990-2-5', '1990-02-30', '2025-02-29', '2026-04-31', '2026-12-08', 'abc', 19900512]) {
    assert.throws(
      () => assertValidBirthDate(badDate, fixedNow),
      (err: unknown) => err instanceof ConsentPolicyError && err.statusCode === 400 && err.code === 'INVALID_BIRTH_DATE'
    );
  }

  // Verificar que syncAuthorizedPersonalDataTx no ejecuta UPDATE cuando falla P0-1 o P0-2
  const executedWrites: string[] = [];
  const guardDb: DbQueryExecutor = {
    async query<Row = Record<string, unknown>>(sql: string): Promise<DbQueryResult<Row>> {
      const clean = sql.replace(/\s+/g, ' ').trim();
      if (clean.startsWith('INSERT') || clean.startsWith('UPDATE') || clean.startsWith('DELETE')) {
        executedWrites.push(clean);
      }
      if (clean.includes('FROM user_consents')) {
        return {
          rows: [
            {
              user_id: leaderActor.userId,
              purpose: 'whatsapp_contact',
              status: 'granted',
              consent_version: 1,
              legal_notice_version: 'v1',
              granted_at: fixedNow,
              revoked_at: null,
              updated_at: fixedNow,
            } as unknown as Row,
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    },
  };

  await assert.rejects(
    () =>
      syncAuthorizedPersonalDataTx(guardDb, {
        actor: leaderActor,
        targetUserId: leaderActor.userId,
        targetCompanyId: leaderActor.companyId,
        purpose: 'whatsapp_contact',
        clientConsentVersion: 1,
        payload: { birthDate: '1990-05-12' },
        now: fixedNow,
      }),
    (err: unknown) => err instanceof ConsentPolicyError && err.statusCode === 403 && err.code === 'FORBIDDEN_PERSONAL_FIELD'
  );
  await assert.rejects(
    () =>
      syncAuthorizedPersonalDataTx(guardDb, {
        actor: leaderActor,
        targetUserId: leaderActor.userId,
        targetCompanyId: leaderActor.companyId,
        purpose: 'birthday_greetings',
        clientConsentVersion: 1,
        payload: { birthDate: '1990-02-30' },
        now: fixedNow,
      }),
    (err: unknown) => err instanceof ConsentPolicyError && err.statusCode === 400 && err.code === 'INVALID_BIRTH_DATE'
  );
  assert.equal(executedWrites.length, 0);

  // P0-3: hrActor y adminActor rechazados en grant/revoke/sync HR sin escribir nada en BD
  for (const nonLeader of [hrActor, adminActor]) {
    await assert.rejects(
      () =>
        grantHrSummaryConsentTx(guardDb, {
          actor: nonLeader,
          mentorshipId: 'm_nuevo_sin_registro',
        }),
      (err: unknown) => err instanceof ConsentPolicyError && err.statusCode === 403 && err.code === 'FORBIDDEN_CONSENT_OWNER_ONLY'
    );
    await assert.rejects(
      () =>
        revokeHrSummaryConsentTx(guardDb, {
          actor: nonLeader,
          mentorshipId: 'm_nuevo_sin_registro',
        }),
      (err: unknown) => err instanceof ConsentPolicyError && err.statusCode === 403 && err.code === 'FORBIDDEN_CONSENT_OWNER_ONLY'
    );
    await assert.rejects(
      () =>
        syncAuthorizedHrSummaryTx(guardDb, {
          actor: nonLeader,
          mentorshipId: 'm_nuevo_sin_registro',
          clientConsentVersion: 1,
          payload: { learningSummary: 'Intento no autorizado' },
        }),
      (err: unknown) => err instanceof ConsentPolicyError && err.statusCode === 403 && err.code === 'FORBIDDEN_CONSENT_OWNER_ONLY'
    );
  }
  assert.equal(executedWrites.length, 0);
});

