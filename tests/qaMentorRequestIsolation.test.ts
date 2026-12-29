import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { app } from '../server';
import vercelSendHandler from '../api/send';
import vercelSendEmailHandler from '../api/send-email';
import vercelNotificationsHandler, {
  resetMemoryNotifications,
} from '../api/notifications';
import {
  CSRF_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  sha256Hex,
} from '../api/_db/auth';
import type { MentorRequestDbRow } from '../api/_db/notificationSecurity';
import type {
  DbQueryExecutor,
  DbQueryResult,
} from '../api/_db/types';
import {
  QA_TEST_LEADER_ID,
  QA_TEST_LEADER_PROFILE,
  buildTestSessionForStage,
} from '../src/utils/testSessionFixtures';
import {
  QA_MENTOR_REQUEST_BLOCKED_MESSAGE,
  evaluateMentorRequestFrontendGuard,
  isQaMentorContext,
  isQaRequestPayload,
} from '../src/utils/qaIsolation';

function createMockRes() {
  let statusCode = 0;
  let jsonBody: any = null;
  const headers: Record<string, string | string[]> = {};
  const res: any = {
    setHeader: (name: string, value: string | string[]) => {
      headers[name.toLowerCase()] = value;
    },
    status: (code: number) => {
      statusCode = code;
      return {
        json: (data: any) => {
          jsonBody = data;
          return data;
        },
        end: () => {},
      };
    },
    json: (data: any) => {
      statusCode = statusCode || 200;
      jsonBody = data;
      return data;
    },
  };
  return {
    res,
    headers,
    getStatus: () => statusCode,
    getJson: () => jsonBody,
  };
}

const FIXED_NOW = new Date('2026-10-15T12:00:00.000Z');
const TEST_ENV_NO_RESEND: NodeJS.ProcessEnv = {
  APP_URL: 'https://staging.lidacta.test',
  ALLOWED_ORIGINS: 'https://staging.lidacta.test',
};

function createLeaderAdminTestDb() {
  const leaderSession = 'sess_qa_iso_leader';
  const leaderCsrf = 'csrf_qa_iso_leader';
  const adminSession = 'sess_qa_iso_admin';
  const adminCsrf = 'csrf_qa_iso_admin';
  const mentorRequests: MentorRequestDbRow[] = [];
  const dbCallLog: string[] = [];

  const db: DbQueryExecutor = {
    async query<T extends Record<string, unknown> = Record<string, unknown>>(
      text: string,
      params: unknown[] = []
    ): Promise<DbQueryResult<T>> {
      if (text.includes('FROM auth_sessions s')) {
        const tokenHash = String(params[0] || '');
        if (tokenHash === sha256Hex(leaderSession)) {
          return {
            rows: [
              {
                session_id: 'sid_leader_sofia',
                user_id: 'user_real_sofia',
                company_id: 'comp_nexus',
                expires_at: new Date(FIXED_NOW.getTime() + 86400 * 1000).toISOString(),
                absolute_expires_at: new Date(FIXED_NOW.getTime() + 7 * 86400 * 1000).toISOString(),
                revoked_at: null,
                last_seen_at: FIXED_NOW.toISOString(),
                role: 'leader',
                email: 'sofia.ramirez@empresa-real.com',
                name: 'Sofía Ramírez',
                account_classification: 'customer',
                user_status: 'active',
                company_status: 'active',
              } as unknown as T,
            ],
            rowCount: 1,
          };
        }
        if (tokenHash === sha256Hex(adminSession)) {
          return {
            rows: [
              {
                session_id: 'sid_admin_tania',
                user_id: 'user_admin_tania',
                company_id: 'comp_lidacta_hq',
                expires_at: new Date(FIXED_NOW.getTime() + 86400 * 1000).toISOString(),
                absolute_expires_at: new Date(FIXED_NOW.getTime() + 7 * 86400 * 1000).toISOString(),
                revoked_at: null,
                last_seen_at: FIXED_NOW.toISOString(),
                role: 'admin',
                email: 'hola@lidacta.com',
                name: 'Tania Padierna',
                account_classification: 'internal',
                user_status: 'active',
                company_status: 'active',
              } as unknown as T,
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      }
      if (text.includes('FROM users u') && text.includes('INNER JOIN companies c')) {
        return {
          rows: [
            {
              id: 'user_admin_tania',
              name: 'Tania Padierna',
              email: 'hola@lidacta.com',
              whatsapp: '+52 442 330 68 72',
              company_id: 'comp_lidacta_hq',
              account_classification: 'admin_operational',
              is_test_company: false,
            } as unknown as T,
          ],
          rowCount: 1,
        };
      }
      if (text.includes('UPDATE auth_sessions')) {
        return { rows: [], rowCount: 1 };
      }
      if (text.includes('INSERT INTO public.mentor_requests')) {
        dbCallLog.push('INSERT');
        const row: MentorRequestDbRow = {
          id: String(params[0]),
          leader_id: String(params[1]),
          company_id: String(params[2]),
          recipient_user_id: String(params[3]),
          leader_name: String(params[4]),
          leader_email: String(params[5]),
          leader_whatsapp: params[6] === null ? null : String(params[6]),
          leader_position: String(params[7]),
          company_name: String(params[8]),
          current_stage: Number(params[9]),
          stage_name: String(params[10]),
          case_title: String(params[11]),
          reason_text: String(params[12]),
          is_voice_audio: Boolean(params[13]),
          status: 'pendiente',
          admin_notes: null,
          is_read: false,
          email_from: String(params[14]),
          email_to: String(params[15]),
          email_reply_to: String(params[16]),
          email_subject: String(params[17]),
          email_body_text: String(params[18]),
          email_status: 'pending',
          email_sent: false,
          email_sent_at: null,
          email_provider_id: null,
          email_error: null,
          whatsapp_url_generated: Boolean(params[19]),
          created_at: String(params[20]),
          updated_at: String(params[20]),
        };
        mentorRequests.push(row);
        return { rows: [{ ...row } as unknown as T], rowCount: 1 };
      }
      if (
        text.includes('UPDATE public.mentor_requests') &&
        text.includes('SET email_status')
      ) {
        dbCallLog.push('UPDATE_EMAIL');
        const target = mentorRequests.find((r) => r.id === String(params[6]));
        if (!target) return { rows: [], rowCount: 0 };
        target.email_status = String(params[0]);
        target.email_sent = Boolean(params[1]);
        target.email_sent_at = params[2] === null ? null : String(params[2]);
        target.email_provider_id = params[3] === null ? null : String(params[3]);
        target.email_error = params[4] === null ? null : String(params[4]);
        target.updated_at = String(params[5]);
        assert.equal(target.email_sent === true, target.email_status === 'sent');
        if (target.email_sent) {
          assert.ok(target.email_sent_at && target.email_provider_id);
        }
        return { rows: [{ ...target } as unknown as T], rowCount: 1 };
      }
      if (
        text.includes('UPDATE public.mentor_requests') &&
        text.includes('SET status')
      ) {
        dbCallLog.push('UPDATE_STATUS');
        const target = mentorRequests.find((r) => r.id === String(params[4]));
        if (!target) return { rows: [], rowCount: 0 };
        target.status = String(params[0]);
        if (Boolean(params[1])) {
          target.admin_notes = params[2] === null ? null : String(params[2]);
        }
        target.updated_at = String(params[3]);
        return { rows: [{ ...target } as unknown as T], rowCount: 1 };
      }
      if (text.includes('FROM public.mentor_requests')) {
        dbCallLog.push('SELECT');
        const filtered =
          text.includes('WHERE mr.company_id = $1') ||
          text.includes('WHERE company_id = $1')
            ? mentorRequests.filter((r) => r.company_id === String(params[0]))
            : [...mentorRequests];
        filtered.sort(
          (a, b) =>
            new Date(String(b.created_at)).getTime() -
            new Date(String(a.created_at)).getTime()
        );
        return {
          rows: filtered.map((r) => ({ ...r } as unknown as T)),
          rowCount: filtered.length,
        };
      }
      if (text.includes('FROM companies WHERE id = $1')) {
        const companyId = String(params[0] || '');
        if (companyId === 'comp_nexus') {
          return {
            rows: [
              {
                id: 'comp_nexus',
                name: 'Industrias Nexus Automotriz',
                status: 'active',
              } as unknown as T,
            ],
            rowCount: 1,
          };
        }
        if (companyId === 'comp_lidacta_hq') {
          return {
            rows: [
              {
                id: 'comp_lidacta_hq',
                name: 'Lidacta',
                status: 'active',
              } as unknown as T,
            ],
            rowCount: 1,
          };
        }
      }
      return { rows: [], rowCount: 0 };
    },
  };

  return {
    db,
    mentorRequests,
    dbCallLog,
    leaderHeaders: {
      cookie: `${SESSION_COOKIE_NAME}=${leaderSession}; ${CSRF_COOKIE_NAME}=${leaderCsrf}`,
      'x-csrf-token': leaderCsrf,
      origin: 'https://staging.lidacta.test',
      host: 'staging.lidacta.test',
    },
    adminHeaders: {
      cookie: `${SESSION_COOKIE_NAME}=${adminSession}; ${CSRF_COOKIE_NAME}=${adminCsrf}`,
      'x-csrf-token': adminCsrf,
      origin: 'https://staging.lidacta.test',
      host: 'staging.lidacta.test',
    },
  };
}

describe('Corrección B1 + Etapa 1D: Aislamiento de Asesoría 1:1 en Sesiones QA y cierre de /api/send', () => {
  let server: http.Server;
  let baseUrl = '';
  let originalResendKey: string | undefined;
  let originalFetch: typeof globalThis.fetch;
  let resendOutboundCalls = 0;

  before(async () => {
    originalResendKey = process.env.RESEND_API_KEY;
    originalFetch = globalThis.fetch;

    globalThis.fetch = (async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.includes('resend.com')) {
        resendOutboundCalls += 1;
        return new Response(JSON.stringify({ id: `mock_resend_${resendOutboundCalls}` }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return originalFetch(input, init);
    }) as typeof globalThis.fetch;

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr !== 'string') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  beforeEach(() => {
    resetMemoryNotifications([]);
  });

  after(async () => {
    globalThis.fetch = originalFetch;
    if (originalResendKey === undefined) {
      delete process.env.RESEND_API_KEY;
    } else {
      process.env.RESEND_API_KEY = originalResendKey;
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('1. Frontend (RequestMentorModal y helpers): bloquea sesiones QA por formulario y nota de voz y usa exclusivamente requestHumanMentor sin /api/send', () => {
    const qaSession = buildTestSessionForStage(3);
    const realSession = {
      id: 'ment_real_100',
      isTestSession: false,
    };
    const realUser = {
      id: 'user_real_carlos',
      email: 'carlos.mendoza@novaretail.com',
      name: 'Carlos Mendoza',
    };

    assert.equal(isQaMentorContext({ activeMentorship: qaSession, currentUser: realUser }), true);
    assert.equal(isQaMentorContext({ activeMentorship: realSession, currentUser: QA_TEST_LEADER_PROFILE }), true);
    assert.equal(
      isQaMentorContext({
        activeMentorship: realSession,
        currentUser: { id: QA_TEST_LEADER_ID, email: 'otro@empresa.com' },
      }),
      true
    );
    assert.equal(isQaMentorContext({ activeMentorship: realSession, currentUser: realUser }), false);

    const qaGuard = evaluateMentorRequestFrontendGuard({
      activeMentorship: qaSession,
      currentUser: QA_TEST_LEADER_PROFILE,
    });
    assert.equal(qaGuard.allowed, false);
    assert.equal(qaGuard.blockedMessage, QA_MENTOR_REQUEST_BLOCKED_MESSAGE);

    const realGuard = evaluateMentorRequestFrontendGuard({
      activeMentorship: realSession,
      currentUser: realUser,
    });
    assert.equal(realGuard.allowed, true);

    const modalSrc = fs.readFileSync('src/components/RequestMentorModal.tsx', 'utf-8');
    const submitIdx = modalSrc.indexOf('const handleSubmit');
    const voiceIdx = modalSrc.indexOf('const handleVoiceSendDirect');

    assert.equal(modalSrc.includes('/api/send'), false, 'RequestMentorModal.tsx no debe invocar /api/send');
    assert.equal(modalSrc.includes('dispatchRealEmail'), false, 'dispatchRealEmail debe haberse eliminado');
    assert.ok(submitIdx > -1 && voiceIdx > -1);
    assert.ok(
      modalSrc.slice(submitIdx, submitIdx + 350).includes('if (isQaSession)'),
      'handleSubmit debe bloquear QA al inicio antes de cualquier envío'
    );
    assert.ok(
      modalSrc.slice(voiceIdx, voiceIdx + 350).includes('if (isQaSession)'),
      'handleVoiceSendDirect debe bloquear QA al inicio antes de cualquier envío'
    );
    assert.ok(modalSrc.includes('QA_TEST_LEADER_ID'));
    assert.ok(modalSrc.includes('activeMentorship?.isTestSession === true'));
    assert.ok(modalSrc.includes('qa-mentor-request-blocked'));
  });

  it('2. Backend Express: retira /api/send (410) y bloquea formulario QA en /api/mentor/request sin enviar correo ni exponer notificaciones anónimas', async () => {
    process.env.RESEND_API_KEY = 're_test_qa_must_not_send';
    const callsBefore = resendOutboundCalls;

    const qaFormPayload = {
      leaderId: QA_TEST_LEADER_ID,
      sessionId: 'ment_qa_s4_12345',
      isTestSession: true,
      leaderName: QA_TEST_LEADER_PROFILE.name,
      leaderEmail: QA_TEST_LEADER_PROFILE.email,
      leaderPosition: QA_TEST_LEADER_PROFILE.position,
      companyName: QA_TEST_LEADER_PROFILE.companyName,
      currentStage: 4,
      caseTitle: 'Caso de prueba QA',
      reasonText: 'Solicitud de prueba por formulario en sesión QA',
      message: 'Solicitud de prueba por formulario en sesión QA',
      isVoiceAudio: false,
    };

    const sendRes = await originalFetch(`${baseUrl}/api/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(qaFormPayload),
    });
    const sendJson: any = await sendRes.json();

    assert.equal(sendRes.status, 410);
    assert.equal(sendJson.success, false);
    assert.equal(sendJson.error, 'ENDPOINT_GONE');

    const mentorReqRes = await originalFetch(`${baseUrl}/api/mentor/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(qaFormPayload),
    });
    const mentorReqJson: any = await mentorReqRes.json();

    assert.equal(mentorReqRes.status, 403);
    assert.equal(mentorReqJson.success, false);
    assert.equal(mentorReqJson.blockedByQa, true);
    assert.equal(resendOutboundCalls, callsBefore, 'No debe invocarse Resend para formulario QA');

    const anonNotifRes = await originalFetch(`${baseUrl}/api/notifications`);
    assert.equal(anonNotifRes.status, 401);
  });

  it('3. Backend Express: bloquea nota de voz QA en /api/mentor/request y mantiene /api/send retirado (410)', async () => {
    process.env.RESEND_API_KEY = 're_test_qa_must_not_send';
    const callsBefore = resendOutboundCalls;

    const qaVoicePayload = {
      leaderName: QA_TEST_LEADER_PROFILE.name,
      leaderEmail: QA_TEST_LEADER_PROFILE.email,
      companyName: 'Industrias Nexus Automotriz',
      currentStage: 5,
      caseTitle: 'Caso de prueba QA',
      transcript: 'Nota de voz de prueba en sesión QA',
      reasonText: '[Nota de Voz] Nota de voz de prueba en sesión QA',
      isVoiceAudio: true,
    };

    const sendRes = await originalFetch(`${baseUrl}/api/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(qaVoicePayload),
    });
    assert.equal(sendRes.status, 410);

    const mentorReqRes = await originalFetch(`${baseUrl}/api/mentor/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(qaVoicePayload),
    });
    const mentorReqJson: any = await mentorReqRes.json();

    assert.equal(mentorReqRes.status, 403);
    assert.equal(mentorReqJson.success, false);
    assert.equal(mentorReqJson.blockedByQa, true);
    assert.equal(resendOutboundCalls, callsBefore, 'No debe invocarse Resend para nota de voz QA');
  });

  it('4. Handlers Serverless: api/send.ts responde 410 sin Resend, y api/send-email.ts y api/notifications.ts bloquean QA', async () => {
    process.env.RESEND_API_KEY = 're_test_qa_must_not_send';
    const callsBefore = resendOutboundCalls;

    // A) api/send.ts retirado (410) incluso con datos reales o QA
    const retiredSendMock = createMockRes();
    await vercelSendHandler(
      {
        method: 'POST',
        headers: { origin: 'https://staging.lidacta.test' },
        body: {
          leaderId: 'user_real_carlos',
          leaderName: 'Carlos Mendoza',
          reasonText: 'Ya no debe enviarse aquí',
        },
      },
      retiredSendMock.res,
      TEST_ENV_NO_RESEND
    );
    assert.equal(retiredSendMock.getStatus(), 410);
    assert.equal(retiredSendMock.getJson().success, false);
    assert.notEqual(retiredSendMock.headers['access-control-allow-origin'], '*');
    assert.equal(resendOutboundCalls, callsBefore);

    // B) api/send-email.ts bloquea QA
    const qaEmailMock = createMockRes();
    await vercelSendEmailHandler(
      {
        method: 'POST',
        body: {
          to: QA_TEST_LEADER_PROFILE.email,
          name: QA_TEST_LEADER_PROFILE.name,
          type: 'stage7_final_report',
          isTestSession: true,
        },
      },
      qaEmailMock.res
    );
    assert.equal(qaEmailMock.getStatus(), 403);
    assert.equal(qaEmailMock.getJson().blockedByQa, true);
    assert.equal(resendOutboundCalls, callsBefore);

    // C) api/notifications.ts bloquea POST QA
    const qaNotifMock = createMockRes();
    await vercelNotificationsHandler(
      {
        method: 'POST',
        body: {
          title: 'Solicitud QA',
          message: 'No debe guardarse',
          type: 'mentor_request',
          mentorRequestDetails: { leaderId: QA_TEST_LEADER_ID },
        },
      },
      qaNotifMock.res
    );
    assert.equal(qaNotifMock.getStatus(), 403);
    assert.equal(qaNotifMock.getJson().blockedByQa, true);

    // D) Usuario real autenticado V2 sigue funcionando en api/send-email.ts (sin RESEND_API_KEY) y welcome queda bloqueado
    delete process.env.RESEND_API_KEY;
    const { db, leaderHeaders } = createLeaderAdminTestDb();

    const blockedWelcomeMock = createMockRes();
    await vercelSendEmailHandler(
      {
        method: 'POST',
        headers: leaderHeaders,
        body: {
          to: 'sofia.ramirez@empresa-real.com',
          name: 'Sofía Ramírez',
          type: 'welcome',
        },
      },
      blockedWelcomeMock.res,
      { dbOverride: db, env: TEST_ENV_NO_RESEND, now: FIXED_NOW }
    );
    assert.equal(blockedWelcomeMock.getStatus(), 403);
    assert.equal(blockedWelcomeMock.getJson().error, 'WELCOME_EMAIL_DISABLED');

    const realEmailMock = createMockRes();
    await vercelSendEmailHandler(
      {
        method: 'POST',
        headers: leaderHeaders,
        body: {
          to: 'sofia.ramirez@empresa-real.com',
          leaderId: 'user_real_sofia',
          name: 'Sofía Ramírez',
          companyId: 'comp_nexus',
          companyName: 'Industrias Nexus Automotriz',
          challengeTitle: 'Seguimiento de liderazgo operativo',
          type: 'stage7_final_report',
          report: {
            detectedStrengths: ['Escucha activa y retroalimentación clara'],
            stageTwoSkills: ['Comunicación estructurada'],
            chosenActions: ['Sostener sesión semanal de acuerdos'],
            stageSixLearnings: ['Reducción de fricción en turno'],
            recommendationsForAutonomy: ['Consolidar revisión quincenal'],
          },
        },
      },
      realEmailMock.res,
      { dbOverride: db, env: TEST_ENV_NO_RESEND, now: FIXED_NOW }
    );
    assert.equal(realEmailMock.getStatus(), 200);
    assert.equal(realEmailMock.getJson().success, true);
    assert.equal(realEmailMock.getJson().simulated, true);
  });

  it('5. Flujo unificado autenticado V2: solicitud real usa solo POST /api/mentor/request con 1 envío de correo y 1 notificación', async () => {
    const callsBefore = resendOutboundCalls;
    const { db, mentorRequests, dbCallLog, leaderHeaders, adminHeaders } =
      createLeaderAdminTestDb();

    const realPayload = {
      leaderId: 'user_real_sofia',
      leaderName: 'Sofía Ramírez',
      leaderEmail: 'sofia.ramirez@empresa-real.com',
      leaderPosition: 'Gerente de Operaciones',
      companyId: 'comp_nexus',
      companyName: 'Industrias Nexus Automotriz',
      currentStage: 4,
      caseTitle: 'Delegación efectiva en turno vespertino',
      reasonText: 'Quiero revisar cómo manejar objeciones de mi coordinador.',
      isVoiceAudio: false,
    };

    const mentorReqMock = createMockRes();
    await vercelNotificationsHandler(
      {
        method: 'POST',
        url: '/api/mentor/request',
        query: { __notifRoute: 'mentor_request' },
        headers: leaderHeaders,
        body: realPayload,
      },
      mentorReqMock.res,
      {
        dbOverride: db,
        env: { ...TEST_ENV_NO_RESEND, RESEND_API_KEY: 're_test_real_flow' },
        now: FIXED_NOW,
      }
    );

    assert.equal(mentorReqMock.getStatus(), 200);
    assert.equal(mentorReqMock.getJson().success, true);
    assert.equal(mentorReqMock.getJson().realEmailSent, true);
    assert.equal(resendOutboundCalls, callsBefore + 1);
    assert.ok(dbCallLog.indexOf('INSERT') !== -1);
    assert.ok(dbCallLog.indexOf('UPDATE_EMAIL') > dbCallLog.indexOf('INSERT'));
    assert.equal(mentorRequests.length, 1);
    assert.equal(mentorRequests[0].email_status, 'sent');
    assert.equal(mentorRequests[0].email_sent, true);
    assert.ok(mentorRequests[0].email_provider_id);

    resetMemoryNotifications([]);
    const adminListMock = createMockRes();
    await vercelNotificationsHandler(
      {
        method: 'GET',
        url: '/api/notifications',
        headers: adminHeaders,
      },
      adminListMock.res,
      { dbOverride: db, env: TEST_ENV_NO_RESEND, now: FIXED_NOW }
    );
    assert.equal(adminListMock.getStatus(), 200);
    assert.equal(adminListMock.getJson().notifications.length, 1);
    assert.equal(
      adminListMock.getJson().notifications[0].mentorRequestDetails.leaderId,
      'user_real_sofia'
    );
    assert.equal(
      adminListMock.getJson().notifications[0].emailSimulated?.to,
      'hola@lidacta.com, hola@taniapadierna.com'
    );

    assert.equal(
      isQaRequestPayload({
        leaderId: 'user_laura_real',
        leaderName: 'Laura Méndez',
        leaderEmail: 'laura.mendez@empresa.com',
        sessionId: 'ment_real_456',
      }).isQa,
      false
    );
  });
});
