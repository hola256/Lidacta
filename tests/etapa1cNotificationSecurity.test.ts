import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {
  CSRF_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  sha256Hex,
} from '../api/_db/auth';
import notificationsHandler, {
  resetMemoryNotifications,
  resolveNotificationRouteKind,
} from '../api/notifications';
import type {
  MentorRequestDbRow,
  StoredNotificationRecord,
} from '../api/_db/notificationSecurity';
import { app } from '../server';
import {
  shouldPollNotifications,
  filterVisibleNotificationsForUi,
} from '../src/context/LidactaContext';
import type {
  AccountClassification,
  DbQueryExecutor,
  DbQueryResult,
  EntityStatus,
  UserRole,
} from '../api/_db/types';
import type { NotificationItem, UserProfile } from '../src/types/lidacta';

interface MockResponseState {
  statusCode: number;
  headers: Record<string, string | string[]>;
  body: any;
  ended: boolean;
}

function createMockRes() {
  const state: MockResponseState = {
    statusCode: 200,
    headers: {},
    body: null,
    ended: false,
  };
  const res = {
    status(code: number) {
      state.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      state.body = payload;
      return res;
    },
    setHeader(name: string, value: string | string[]) {
      state.headers[name.toLowerCase()] = value;
    },
    end() {
      state.ended = true;
      return res;
    },
  };
  return { res, state };
}

interface SimUserRow {
  id: string;
  company_id: string;
  role: UserRole;
  email: string;
  name: string;
  account_classification: AccountClassification;
  user_status: EntityStatus;
  company_status: EntityStatus;
}

interface SimSessionRow {
  session_id: string;
  user_id: string;
  company_id: string;
  token_hash: string;
  expires_at: string;
  absolute_expires_at: string;
  revoked_at: string | null;
  last_seen_at: string;
}

const FIXED_NOW = new Date('2026-10-15T12:00:00.000Z');
const TEST_ENV: NodeJS.ProcessEnv = {
  APP_URL: 'https://staging.lidacta.test',
  ALLOWED_ORIGINS: 'https://staging.lidacta.test',
};

function createInMemoryAuthDb(initialUsers: SimUserRow[]) {
  const sessions: SimSessionRow[] = [];
  const tokenMap = new Map<string, { sessionToken: string; csrfToken: string }>();

  for (const u of initialUsers) {
    const sessionToken = `sess_tok_${u.id}`;
    const csrfToken = `csrf_tok_${u.id}`;
    sessions.push({
      session_id: `sid_${u.id}`,
      user_id: u.id,
      company_id: u.company_id,
      token_hash: sha256Hex(sessionToken),
      expires_at: new Date(FIXED_NOW.getTime() + 7 * 86400 * 1000).toISOString(),
      absolute_expires_at: new Date(FIXED_NOW.getTime() + 30 * 86400 * 1000).toISOString(),
      revoked_at: null,
      last_seen_at: FIXED_NOW.toISOString(),
    });
    tokenMap.set(u.id, { sessionToken, csrfToken });
  }

  const db: DbQueryExecutor = {
    async query<T extends Record<string, unknown> = Record<string, unknown>>(
      text: string,
      params: unknown[] = []
    ): Promise<DbQueryResult<T>> {
      if (text.includes('FROM auth_sessions s')) {
        const tokenHash = String(params[0] || '');
        const sess = sessions.find((s) => s.token_hash === tokenHash);
        if (!sess) return { rows: [], rowCount: 0 };
        const user = initialUsers.find(
          (u) => u.id === sess.user_id && u.company_id === sess.company_id
        );
        if (!user) return { rows: [], rowCount: 0 };
        return {
          rows: [
            {
              session_id: sess.session_id,
              user_id: sess.user_id,
              company_id: sess.company_id,
              expires_at: sess.expires_at,
              absolute_expires_at: sess.absolute_expires_at,
              revoked_at: sess.revoked_at,
              last_seen_at: sess.last_seen_at,
              role: user.role,
              email: user.email,
              name: user.name,
              account_classification: user.account_classification,
              user_status: user.user_status,
              company_status: user.company_status,
            } as unknown as T,
          ],
          rowCount: 1,
        };
      }
      if (text.includes('FROM users u') && text.includes('INNER JOIN companies c')) {
        const adminRows = initialUsers
          .filter(
            (u) =>
              u.role === 'admin' &&
              u.user_status === 'active' &&
              u.company_status === 'active' &&
              u.account_classification === 'admin_operational'
          )
          .map(
            (u) =>
              ({
                id: u.id,
                name: u.name,
                email: u.email,
                whatsapp: '+52 442 330 68 72',
                company_id: u.company_id,
                account_classification: u.account_classification,
                is_test_company: false,
              }) as unknown as T
          );
        return { rows: adminRows, rowCount: adminRows.length };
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
      return { rows: [], rowCount: 0 };
    },
  };

  const dbCallLog: string[] = [];
  const mentorRequests: MentorRequestDbRow[] = SEED_NOTIFICATIONS.filter(
    (n) => n.type === 'mentor_request'
  ).map((n) => ({
    id: n.id,
    leader_id: String(n.mentorRequestDetails?.leaderId || ''),
    company_id: String(n.companyId || ''),
    recipient_user_id: String(n.recipientUserId || 'user_admin_tania'),
    leader_name: String(n.mentorRequestDetails?.leaderName || 'Líder'),
    leader_email: String(n.mentorRequestDetails?.leaderEmail || ''),
    leader_whatsapp: n.mentorRequestDetails?.leaderWhatsapp || null,
    leader_position: String(
      n.mentorRequestDetails?.leaderPosition || 'Líder de Equipo'
    ),
    company_name: String(n.mentorRequestDetails?.companyName || 'Empresa'),
    current_stage: Number(n.mentorRequestDetails?.currentStage || 1),
    stage_name: String(
      n.mentorRequestDetails?.stageName ||
        `Etapa ${n.mentorRequestDetails?.currentStage || 1}`
    ),
    case_title: String(n.mentorRequestDetails?.caseTitle || n.title),
    reason_text: String(n.mentorRequestDetails?.reasonText || n.message),
    is_voice_audio: Boolean(n.mentorRequestDetails?.isVoiceAudio),
    status: String(n.mentorRequestDetails?.status || 'pendiente'),
    admin_notes: n.mentorRequestDetails?.adminNotes ?? null,
    is_read: Boolean(n.read),
    email_from: n.emailSimulated?.from ?? null,
    email_to: String(n.emailSimulated?.to || 'hola@lidacta.com, hola@taniapadierna.com'),
    email_reply_to: n.emailSimulated?.replyTo ?? null,
    email_subject: String(n.emailSimulated?.subject || n.title),
    email_body_text: String(n.emailSimulated?.bodyText || n.message),
    email_status: n.emailSimulated?.realEmailSent ? 'sent' : 'skipped',
    email_sent: Boolean(n.emailSimulated?.realEmailSent),
    email_sent_at: n.emailSimulated?.realEmailSent ? String(n.timestamp) : null,
    email_provider_id: n.emailSimulated?.realEmailId ?? null,
    email_error: null,
    whatsapp_url_generated: Boolean(n.mentorRequestDetails?.whatsappSent),
    created_at: String(n.timestamp),
    updated_at: String(n.timestamp),
  }));

  function headersFor(
    userId: string,
    opts?: { includeCsrf?: boolean; csrfOverride?: string; origin?: string }
  ): Record<string, string> {
    const creds = tokenMap.get(userId);
    if (!creds) throw new Error(`Missing test credentials for ${userId}`);
    const includeCsrf = opts?.includeCsrf ?? true;
    const headers: Record<string, string> = {
      cookie: includeCsrf
        ? `${SESSION_COOKIE_NAME}=${creds.sessionToken}; ${CSRF_COOKIE_NAME}=${creds.csrfToken}`
        : `${SESSION_COOKIE_NAME}=${creds.sessionToken}`,
      origin: opts?.origin ?? 'https://staging.lidacta.test',
      host: 'staging.lidacta.test',
    };
    if (includeCsrf) {
      headers['x-csrf-token'] = opts?.csrfOverride ?? creds.csrfToken;
    }
    return headers;
  }

  function revokeSession(userId: string) {
    const target = sessions.find((s) => s.user_id === userId);
    if (target) target.revoked_at = FIXED_NOW.toISOString();
  }

  return { db, headersFor, revokeSession, mentorRequests, dbCallLog };
}

const TEST_USERS: SimUserRow[] = [
  {
    id: 'user_admin_tania',
    company_id: 'comp_lidacta_hq',
    role: 'admin',
    email: 'hola@lidacta.com',
    name: 'Tania Padierna',
    account_classification: 'admin_operational',
    user_status: 'active',
    company_status: 'active',
  },
  {
    id: 'user_hr_nova',
    company_id: 'comp_nova',
    role: 'hr',
    email: 'rh@nova-retail.com',
    name: 'Sofia RH Nova',
    account_classification: 'customer',
    user_status: 'active',
    company_status: 'active',
  },
  {
    id: 'user_leader_nova',
    company_id: 'comp_nova',
    role: 'leader',
    email: 'carlos@nova-retail.com',
    name: 'Carlos Líder Nova',
    account_classification: 'customer',
    user_status: 'active',
    company_status: 'active',
  },
  {
    id: 'user_leader_nova_2',
    company_id: 'comp_nova',
    role: 'leader',
    email: 'elena@nova-retail.com',
    name: 'Elena Líder Nova',
    account_classification: 'customer',
    user_status: 'active',
    company_status: 'active',
  },
  {
    id: 'user_leader_nexus',
    company_id: 'comp_nexus',
    role: 'leader',
    email: 'roberto@nexus-auto.com',
    name: 'Roberto Líder Nexus',
    account_classification: 'customer',
    user_status: 'active',
    company_status: 'active',
  },
];

const SEED_NOTIFICATIONS: StoredNotificationRecord[] = [
  {
    id: 'notif_mentor_nexus_1',
    recipientRole: 'admin',
    recipientUserId: 'user_admin_tania',
    companyId: 'comp_nexus',
    title: 'Solicitud de Asesoría 1:1 Recibida',
    message: 'Roberto solicitó acompañamiento en Etapa 5.',
    type: 'mentor_request',
    timestamp: '2026-10-10T10:00:00.000Z',
    read: false,
    emailSimulated: {
      to: 'hola@lidacta.com',
      subject: 'Privado Admin Nexus',
      bodyText: 'Contenido sensible de mentoría Nexus',
    },
    mentorRequestDetails: {
      leaderId: 'user_leader_nexus',
      leaderName: 'Roberto Líder Nexus',
      leaderEmail: 'roberto@nexus-auto.com',
      companyName: 'Industrias Nexus',
      reasonText: 'Conflicto confidencial Nexus',
      currentStage: 5,
      status: 'pendiente',
    },
  },
  {
    id: 'notif_mentor_nova_1',
    recipientRole: 'admin',
    recipientUserId: 'user_admin_tania',
    companyId: 'comp_nova',
    title: 'Solicitud de Asesoría 1:1 Nova',
    message: 'Carlos solicitó acompañamiento en Etapa 3.',
    type: 'mentor_request',
    timestamp: '2026-10-11T10:00:00.000Z',
    read: false,
    emailSimulated: {
      to: 'hola@lidacta.com',
      subject: 'Privado Admin Nova',
      bodyText: 'Contenido sensible de mentoría Nova',
    },
    mentorRequestDetails: {
      leaderId: 'user_leader_nova',
      leaderName: 'Carlos Líder Nova',
      leaderEmail: 'carlos@nova-retail.com',
      companyName: 'Nova Retail',
      reasonText: 'Motivo confidencial de Carlos',
      currentStage: 3,
      status: 'pendiente',
    },
  },
  {
    id: 'notif_hr_nova_1',
    recipientRole: 'hr',
    recipientUserId: 'user_hr_nova',
    companyId: 'comp_nova',
    title: 'Avance Nova Retail',
    message: 'Resumen corporativo de Nova Retail.',
    type: 'info',
    timestamp: '2026-10-12T10:00:00.000Z',
    read: false,
  },
  {
    id: 'notif_hr_nexus_1',
    recipientRole: 'hr',
    recipientUserId: 'user_hr_nexus',
    companyId: 'comp_nexus',
    title: 'Avance Nexus',
    message: 'Resumen corporativo de Nexus.',
    type: 'info',
    timestamp: '2026-10-12T11:00:00.000Z',
    read: false,
  },
  {
    id: 'notif_leader_nova_carlos',
    recipientRole: 'leader',
    recipientUserId: 'user_leader_nova',
    companyId: 'comp_nova',
    title: 'Recordatorio para Carlos',
    message: 'Tienes una actividad pendiente en Etapa 3.',
    type: 'info',
    timestamp: '2026-10-13T09:00:00.000Z',
    read: false,
  },
  {
    id: 'notif_leader_nova_elena',
    recipientRole: 'leader',
    recipientUserId: 'user_leader_nova_2',
    companyId: 'comp_nova',
    title: 'Recordatorio privado para Elena',
    message: 'Mensaje privado solo para Elena.',
    type: 'info',
    timestamp: '2026-10-13T10:00:00.000Z',
    read: false,
  },
];

describe('Etapa 1C — Cierre de seguridad de notificaciones y solicitudes de mentoría', () => {
  beforeEach(() => {
    resetMemoryNotifications(SEED_NOTIFICATIONS);
  });

  it('Resuelve rutas directas y rewrites __notifRoute de Vercel correctamente', () => {
    assert.equal(resolveNotificationRouteKind({ url: '/api/notifications' }), 'notifications');
    assert.equal(
      resolveNotificationRouteKind({
        url: '/api/notifications?__notifRoute=status',
        query: { __notifRoute: 'status' },
      }),
      'status'
    );
    assert.equal(
      resolveNotificationRouteKind({
        url: '/api/notifications?__notifRoute=mentor_request',
        query: { __notifRoute: 'mentor_request' },
      }),
      'mentor_request'
    );
    assert.equal(
      resolveNotificationRouteKind({ url: '/api/notifications/status' }),
      'status'
    );
    assert.equal(
      resolveNotificationRouteKind({ url: '/api/mentor/request' }),
      'mentor_request'
    );
  });

  it('Rechaza tráfico anónimo (401) y métodos HTTP no permitidos (405) en Serverless y Express', async () => {
    const { db } = createInMemoryAuthDb(TEST_USERS);

    // 1. Serverless handler checks
    for (const reqCase of [
      { method: 'GET', url: '/api/notifications' },
      { method: 'POST', url: '/api/notifications', body: { notificationId: 'notif_mentor_nova_1', status: 'contactado' } },
      { method: 'POST', url: '/api/notifications/status', query: { __notifRoute: 'status' }, body: { notificationId: 'notif_mentor_nova_1', status: 'contactado' } },
      { method: 'POST', url: '/api/mentor/request', query: { __notifRoute: 'mentor_request' }, body: { reasonText: 'Ayuda' } },
    ]) {
      const { res, state } = createMockRes();
      await notificationsHandler(
        { ...reqCase, headers: { origin: 'https://staging.lidacta.test', host: 'staging.lidacta.test' } },
        res,
        { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
      );
      assert.equal(state.statusCode, 401, `${reqCase.method} ${reqCase.url} debe rechazar anónimo`);
      assert.equal(state.body?.error, 'SESSION_MISSING');
    }

    for (const methodCase of [
      { method: 'GET', url: '/api/notifications/status', query: { __notifRoute: 'status' } },
      { method: 'GET', url: '/api/mentor/request', query: { __notifRoute: 'mentor_request' } },
      { method: 'DELETE', url: '/api/notifications' },
    ]) {
      const { res, state } = createMockRes();
      await notificationsHandler(
        { ...methodCase, headers: { origin: 'https://staging.lidacta.test', host: 'staging.lidacta.test' } },
        res,
        { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
      );
      assert.equal(state.statusCode, 405, `${methodCase.method} ${methodCase.url} debe devolver 405`);
      assert.equal(state.body?.error, 'METHOD_NOT_ALLOWED');
    }

    // 2. Express server routes isolated on ephemeral port
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const anonGet = await fetch(`${baseUrl}/api/notifications`);
      assert.equal(anonGet.status, 401);
      assert.notEqual(anonGet.headers.get('access-control-allow-origin'), '*');

      const anonStatusPost = await fetch(`${baseUrl}/api/notifications/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notificationId: 'notif_1', status: 'contactado' }),
      });
      assert.equal(anonStatusPost.status, 401);

      const anonMentorPost = await fetch(`${baseUrl}/api/mentor/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reasonText: 'Ayuda urgente' }),
      });
      assert.equal(anonMentorPost.status, 401);

      const getStatus = await fetch(`${baseUrl}/api/notifications/status`);
      assert.equal(getStatus.status, 405);

      const getMentor = await fetch(`${baseUrl}/api/mentor/request`);
      assert.equal(getMentor.status, 405);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });

  it('Rechaza sesiones revocadas (401), Origin no permitido (403) y CSRF faltante/inválido (403)', async () => {
    const { db, headersFor, revokeSession } = createInMemoryAuthDb(TEST_USERS);

    // Origin no permitido: GET no refleja CORS ni *, y POST responde 403
    const evilOriginGet = createMockRes();
    await notificationsHandler(
      {
        method: 'GET',
        url: '/api/notifications',
        headers: headersFor('user_admin_tania', { origin: 'https://evil.example.com' }),
      },
      evilOriginGet.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(evilOriginGet.state.headers['access-control-allow-origin'], undefined);

    const evilOriginPost = createMockRes();
    await notificationsHandler(
      {
        method: 'POST',
        url: '/api/notifications/status',
        query: { __notifRoute: 'status' },
        headers: headersFor('user_admin_tania', { origin: 'https://evil.example.com' }),
        body: { notificationId: 'notif_mentor_nova_1', status: 'contactado' },
      },
      evilOriginPost.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(evilOriginPost.state.statusCode, 403);
    assert.notEqual(evilOriginPost.state.headers['access-control-allow-origin'], '*');

    // CSRF faltante en POST /api/notifications/status
    const missingCsrfStatus = createMockRes();
    await notificationsHandler(
      {
        method: 'POST',
        url: '/api/notifications/status',
        query: { __notifRoute: 'status' },
        headers: headersFor('user_admin_tania', { includeCsrf: false }),
        body: { notificationId: 'notif_mentor_nova_1', status: 'contactado' },
      },
      missingCsrfStatus.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(missingCsrfStatus.state.statusCode, 403);

    // CSRF inválido en POST /api/mentor/request
    const badCsrfMentor = createMockRes();
    await notificationsHandler(
      {
        method: 'POST',
        url: '/api/mentor/request',
        query: { __notifRoute: 'mentor_request' },
        headers: headersFor('user_leader_nova', { csrfOverride: 'wrong_csrf' }),
        body: { reasonText: 'Necesito apoyo' },
      },
      badCsrfMentor.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(badCsrfMentor.state.statusCode, 403);

    // Sesión revocada
    revokeSession('user_hr_nova');
    const revokedRes = createMockRes();
    await notificationsHandler(
      {
        method: 'GET',
        url: '/api/notifications',
        headers: headersFor('user_hr_nova'),
      },
      revokedRes.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(revokedRes.state.statusCode, 401);
  });

  it('Aplica visibilidad estricta por rol y aislamiento multi-tenant en GET /api/notifications (Decisión 2)', async () => {
    const { db, headersFor } = createInMemoryAuthDb(TEST_USERS);

    // 1. Admin ve mentor_request + emailSimulated + mentorRequestDetails
    const adminRes = createMockRes();
    await notificationsHandler(
      {
        method: 'GET',
        url: '/api/notifications',
        headers: headersFor('user_admin_tania'),
      },
      adminRes.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(adminRes.state.statusCode, 200);
    const adminIds = (adminRes.state.body.notifications as StoredNotificationRecord[]).map((n) => n.id);
    assert.deepEqual(adminIds, ['notif_mentor_nova_1', 'notif_mentor_nexus_1']);
    assert.ok(adminRes.state.body.notifications[0].emailSimulated);
    assert.ok(adminRes.state.body.notifications[0].mentorRequestDetails);

    // 2. HR de Nova NO ve mentor_request ni notificaciones de Nexus ni emailSimulated
    const hrNovaRes = createMockRes();
    await notificationsHandler(
      {
        method: 'GET',
        url: '/api/notifications',
        headers: headersFor('user_hr_nova'),
      },
      hrNovaRes.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(hrNovaRes.state.statusCode, 200);
    assert.deepEqual(
      hrNovaRes.state.body.notifications.map((n: any) => n.id),
      ['notif_hr_nova_1']
    );
    assert.equal(hrNovaRes.state.body.notifications[0].emailSimulated, undefined);
    assert.equal(hrNovaRes.state.body.notifications[0].mentorRequestDetails, undefined);

    // HR de Nova intenta consultar otra empresa -> 403
    const hrCrossCompany = createMockRes();
    await notificationsHandler(
      {
        method: 'GET',
        url: '/api/notifications?companyId=comp_nexus',
        query: { companyId: 'comp_nexus' },
        headers: headersFor('user_hr_nova'),
      },
      hrCrossCompany.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(hrCrossCompany.state.statusCode, 403);
    assert.equal(hrCrossCompany.state.body?.error, 'FORBIDDEN_CROSS_COMPANY');

    // 3. Leader Carlos de Nova solo ve sus propias notificaciones (no Elena, no HR, no mentor_request)
    const leaderCarlosRes = createMockRes();
    await notificationsHandler(
      {
        method: 'GET',
        url: '/api/notifications',
        headers: headersFor('user_leader_nova'),
      },
      leaderCarlosRes.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(leaderCarlosRes.state.statusCode, 200);
    assert.deepEqual(
      leaderCarlosRes.state.body.notifications.map((n: any) => n.id),
      ['notif_leader_nova_carlos']
    );

    // Leader intenta consultar otra empresa -> 403
    const leaderCrossCompany = createMockRes();
    await notificationsHandler(
      {
        method: 'GET',
        url: '/api/notifications?companyId=comp_nexus',
        query: { companyId: 'comp_nexus' },
        headers: headersFor('user_leader_nova'),
      },
      leaderCrossCompany.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(leaderCrossCompany.state.statusCode, 403);
  });

  it('Cierra creación genérica en POST /api/notifications y permite solo actualización de estatus por admin (Decisión 1)', async () => {
    const { db, headersFor } = createInMemoryAuthDb(TEST_USERS);

    // Creación genérica bloqueada incluso para admin
    const genericAdminPost = createMockRes();
    await notificationsHandler(
      {
        method: 'POST',
        url: '/api/notifications',
        headers: headersFor('user_admin_tania'),
        body: {
          recipientRole: 'hr',
          recipientUserId: 'user_hr_nova',
          companyId: 'comp_nova',
          title: 'Inyectada',
          message: 'No permitida',
          type: 'info',
        },
      },
      genericAdminPost.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(genericAdminPost.state.statusCode, 403);
    assert.equal(genericAdminPost.state.body?.error, 'NOTIFICATION_CREATION_DISABLED');

    // HR y Leader rechazados en status update
    for (const actorId of ['user_hr_nova', 'user_leader_nova']) {
      const roleRes = createMockRes();
      await notificationsHandler(
        {
          method: 'POST',
          url: '/api/notifications/status',
          query: { __notifRoute: 'status' },
          headers: headersFor(actorId),
          body: { notificationId: 'notif_mentor_nova_1', status: 'contactado' },
        },
        roleRes.res,
        { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
      );
      assert.equal(roleRes.state.statusCode, 403);
      assert.equal(roleRes.state.body?.error, 'FORBIDDEN_ROLE');
    }

    // Admin intenta inyectar campos privilegiados o arbitrarios en actualización -> 403
    const injectedFieldRes = createMockRes();
    await notificationsHandler(
      {
        method: 'POST',
        url: '/api/notifications/status',
        query: { __notifRoute: 'status' },
        headers: headersFor('user_admin_tania'),
        body: {
          notificationId: 'notif_mentor_nova_1',
          status: 'contactado',
          recipientRole: 'hr',
        },
      },
      injectedFieldRes.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(injectedFieldRes.state.statusCode, 403);
    assert.equal(injectedFieldRes.state.body?.error, 'FORBIDDEN_PRIVILEGED_FIELD');

    const arbitraryFieldRes = createMockRes();
    await notificationsHandler(
      {
        method: 'POST',
        url: '/api/notifications/status',
        query: { __notifRoute: 'status' },
        headers: headersFor('user_admin_tania'),
        body: {
          notificationId: 'notif_mentor_nova_1',
          status: 'contactado',
          unexpectedKey: true,
        },
      },
      arbitraryFieldRes.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(arbitraryFieldRes.state.statusCode, 403);
    assert.equal(arbitraryFieldRes.state.body?.error, 'FORBIDDEN_ARBITRARY_FIELD');

    // Admin actualiza válidamente estatus y notas
    const validStatusRes = createMockRes();
    await notificationsHandler(
      {
        method: 'POST',
        url: '/api/notifications/status',
        query: { __notifRoute: 'status' },
        headers: headersFor('user_admin_tania'),
        body: {
          notificationId: 'notif_mentor_nova_1',
          status: 'atendido',
          notes: 'Sesión completada el martes',
        },
      },
      validStatusRes.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(validStatusRes.state.statusCode, 200);
    assert.equal(validStatusRes.state.body?.success, true);
    assert.equal(validStatusRes.state.body?.notification?.mentorRequestDetails?.status, 'atendido');
    assert.equal(
      validStatusRes.state.body?.notification?.mentorRequestDetails?.adminNotes,
      'Sesión completada el martes'
    );

    // Al cambiar estatus sin enviar notes, se preservan las notas existentes en PostgreSQL
    const keepNotesRes = createMockRes();
    await notificationsHandler(
      {
        method: 'POST',
        url: '/api/notifications/status',
        query: { __notifRoute: 'status' },
        headers: headersFor('user_admin_tania'),
        body: {
          notificationId: 'notif_mentor_nova_1',
          status: 'contactado',
        },
      },
      keepNotesRes.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(keepNotesRes.state.statusCode, 200);
    assert.equal(
      keepNotesRes.state.body?.notification?.mentorRequestDetails?.status,
      'contactado'
    );
    assert.equal(
      keepNotesRes.state.body?.notification?.mentorRequestDetails?.adminNotes,
      'Sesión completada el martes'
    );
  });

  it('Protege POST /api/mentor/request contra roles no permitidos, spoofing, campos privilegiados y QA (Decisión 3)', async () => {
    const { db, headersFor, mentorRequests, dbCallLog } =
      createInMemoryAuthDb(TEST_USERS);

    // Admin y HR no pueden crear solicitudes de mentoría
    for (const actorId of ['user_admin_tania', 'user_hr_nova']) {
      const roleRes = createMockRes();
      await notificationsHandler(
        {
          method: 'POST',
          url: '/api/mentor/request',
          query: { __notifRoute: 'mentor_request' },
          headers: headersFor(actorId),
          body: { reasonText: 'Intento no autorizado' },
        },
        roleRes.res,
        { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
      );
      assert.equal(roleRes.state.statusCode, 403);
      assert.equal(roleRes.state.body?.error, 'FORBIDDEN_ROLE');
    }

    // Leader intenta suplantar leaderId / leaderEmail / companyId
    const spoofIdRes = createMockRes();
    await notificationsHandler(
      {
        method: 'POST',
        url: '/api/mentor/request',
        query: { __notifRoute: 'mentor_request' },
        headers: headersFor('user_leader_nova'),
        body: {
          leaderId: 'user_leader_nova_2',
          reasonText: 'Suplantación de ID',
        },
      },
      spoofIdRes.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(spoofIdRes.state.statusCode, 403);
    assert.equal(spoofIdRes.state.body?.error, 'FORBIDDEN_IDENTITY_MISMATCH');

    const spoofEmailRes = createMockRes();
    await notificationsHandler(
      {
        method: 'POST',
        url: '/api/mentor/request',
        query: { __notifRoute: 'mentor_request' },
        headers: headersFor('user_leader_nova'),
        body: {
          leaderEmail: 'otra.persona@nova-retail.com',
          reasonText: 'Suplantación de correo',
        },
      },
      spoofEmailRes.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(spoofEmailRes.state.statusCode, 403);
    assert.equal(spoofEmailRes.state.body?.error, 'FORBIDDEN_IDENTITY_MISMATCH');

    const spoofCompanyRes = createMockRes();
    await notificationsHandler(
      {
        method: 'POST',
        url: '/api/mentor/request',
        query: { __notifRoute: 'mentor_request' },
        headers: headersFor('user_leader_nova'),
        body: {
          companyId: 'comp_nexus',
          reasonText: 'Cross-company spoof',
        },
      },
      spoofCompanyRes.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(spoofCompanyRes.state.statusCode, 403);
    assert.equal(spoofCompanyRes.state.body?.error, 'FORBIDDEN_CROSS_COMPANY');

    // Campos privilegiados como adminEmail / adminWhatsapp rechazados
    const privilegedFieldRes = createMockRes();
    await notificationsHandler(
      {
        method: 'POST',
        url: '/api/mentor/request',
        query: { __notifRoute: 'mentor_request' },
        headers: headersFor('user_leader_nova'),
        body: {
          reasonText: 'Redirigir correo admin',
          adminEmail: 'attacker@evil.example.com',
        },
      },
      privilegedFieldRes.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(privilegedFieldRes.state.statusCode, 403);
    assert.equal(privilegedFieldRes.state.body?.error, 'FORBIDDEN_PRIVILEGED_FIELD');

    // Payload QA bloqueado
    const qaRes = createMockRes();
    await notificationsHandler(
      {
        method: 'POST',
        url: '/api/mentor/request',
        query: { __notifRoute: 'mentor_request' },
        headers: headersFor('user_leader_nova'),
        body: {
          isTestSession: true,
          reasonText: 'Prueba QA',
        },
      },
      qaRes.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(qaRes.state.statusCode, 403);
    assert.equal(qaRes.state.body?.blockedByQa, true);

    // Flujo válido de leader autenticado: crea notificación admin con datos de sesión y oculta emailSimulated al leader
    const okRes = createMockRes();
    await notificationsHandler(
      {
        method: 'POST',
        url: '/api/mentor/request',
        query: { __notifRoute: 'mentor_request' },
        headers: headersFor('user_leader_nova'),
        body: {
          leaderName: 'Carlos Líder Nova',
          companyName: 'Nova Retail',
          currentStage: 4,
          caseTitle: 'Conversación difícil de desempeño',
          reasonText: 'Necesito preparar la reunión de mañana',
          isVoiceAudio: false,
        },
      },
      okRes.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(okRes.state.statusCode, 200);
    assert.equal(okRes.state.body?.success, true);
    assert.equal(okRes.state.body?.notification?.companyId, 'comp_nova');
    assert.equal(okRes.state.body?.notification?.recipientRole, 'admin');
    assert.equal(okRes.state.body?.notification?.emailSimulated, undefined);

    // Admin sí puede consultar la notificación recién creada con sus detalles completos
    const adminCheck = createMockRes();
    await notificationsHandler(
      {
        method: 'GET',
        url: '/api/notifications?companyId=comp_nova',
        query: { companyId: 'comp_nova' },
        headers: headersFor('user_admin_tania'),
      },
      adminCheck.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(adminCheck.state.statusCode, 200);
    const created = (adminCheck.state.body.notifications as StoredNotificationRecord[]).find(
      (n) => n.id === okRes.state.body.requestId
    );
    assert.ok(created);
    assert.equal(created.mentorRequestDetails?.leaderId, 'user_leader_nova');
    assert.equal(created.mentorRequestDetails?.leaderEmail, 'carlos@nova-retail.com');
    assert.equal(
      created.emailSimulated?.to,
      'hola@lidacta.com, hola@taniapadierna.com'
    );

    // Persistencia previa al envío/actualización de correo y recuperación tras reiniciar memoria
    const insertIdx = dbCallLog.indexOf('INSERT');
    const updateEmailIdx = dbCallLog.indexOf('UPDATE_EMAIL');
    assert.ok(insertIdx !== -1 && updateEmailIdx > insertIdx);
    const storedRow = mentorRequests.find(
      (r) => r.id === okRes.state.body.requestId
    );
    assert.ok(storedRow);
    assert.equal(storedRow?.email_status, 'skipped');
    assert.equal(storedRow?.email_sent, false);

    resetMemoryNotifications([]);
    const afterResetCheck = createMockRes();
    await notificationsHandler(
      {
        method: 'GET',
        url: '/api/notifications?companyId=comp_nova',
        query: { companyId: 'comp_nova' },
        headers: headersFor('user_admin_tania'),
      },
      afterResetCheck.res,
      { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
    );
    assert.equal(afterResetCheck.state.statusCode, 200);
    assert.ok(
      (afterResetCheck.state.body.notifications as StoredNotificationRecord[]).some(
        (n) => n.id === okRes.state.body.requestId
      )
    );

    // Resiliencia ante fallo de Resend: la solicitud permanece guardada con email_status='failed'
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ message: 'Resend outage simulated' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    try {
      const failEmailCallStart = dbCallLog.length;
      const resendFailRes = createMockRes();
      await notificationsHandler(
        {
          method: 'POST',
          url: '/api/mentor/request',
          query: { __notifRoute: 'mentor_request' },
          headers: headersFor('user_leader_nova'),
          body: {
            leaderId: 'user_leader_nova',
            companyId: 'comp_nova',
            currentStage: 4,
            caseTitle: 'Revisión tras error de correo',
            reasonText: 'La solicitud debe conservarse aunque falle Resend.',
            isVoiceAudio: false,
          },
        },
        resendFailRes.res,
        {
          dbOverride: db,
          env: { ...TEST_ENV, RESEND_API_KEY: 're_test_simulated_failure' },
          now: FIXED_NOW,
        }
      );
      assert.equal(resendFailRes.state.statusCode, 200);
      assert.equal(resendFailRes.state.body.success, true);
      assert.equal(resendFailRes.state.body.realEmailSent, false);
      const failId = String(resendFailRes.state.body.requestId);
      const failOps = dbCallLog.slice(failEmailCallStart);
      assert.ok(
        failOps.indexOf('INSERT') !== -1 &&
          failOps.indexOf('UPDATE_EMAIL') > failOps.indexOf('INSERT')
      );
      const failedRow = mentorRequests.find((r) => r.id === failId);
      assert.ok(failedRow);
      assert.equal(failedRow?.email_status, 'failed');
      assert.equal(failedRow?.email_sent, false);
      assert.equal(failedRow?.email_sent_at, null);
      assert.equal(failedRow?.email_provider_id, null);
      assert.ok(failedRow?.email_error && failedRow.email_error.length > 0);

      resetMemoryNotifications([]);
      const recoverFailedCheck = createMockRes();
      await notificationsHandler(
        {
          method: 'GET',
          url: '/api/notifications?companyId=comp_nova',
          query: { companyId: 'comp_nova' },
          headers: headersFor('user_admin_tania'),
        },
        recoverFailedCheck.res,
        { dbOverride: db, env: TEST_ENV, now: FIXED_NOW }
      );
      assert.equal(recoverFailedCheck.state.statusCode, 200);
      assert.ok(
        (
          recoverFailedCheck.state.body
            .notifications as StoredNotificationRecord[]
        ).some((n) => n.id === failId)
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('Aplica guardas de frontend para polling, filtrado por rol/empresa y ausencia de falsos éxitos', () => {
    const sampleUser = (overrides: Partial<UserProfile>): UserProfile => ({
      id: 'u1',
      name: 'User',
      email: 'u@test.com',
      role: 'leader',
      companyId: 'comp_nova',
      companyName: 'Nova',
      position: 'Líder',
      status: 'active',
      ...overrides,
    });

    assert.equal(
      shouldPollNotifications({ isAuthenticated: false, isCheckingSession: false, sessionUser: null }),
      false
    );
    assert.equal(
      shouldPollNotifications({
        isAuthenticated: true,
        isCheckingSession: true,
        sessionUser: sampleUser({ id: 'user_hr_nova', role: 'hr' }),
      }),
      false
    );
    assert.equal(
      shouldPollNotifications({
        isAuthenticated: true,
        isCheckingSession: false,
        sessionUser: sampleUser({ id: 'user_hr_nova', role: 'hr' }),
      }),
      true
    );

    const uiNotifs = SEED_NOTIFICATIONS as unknown as NotificationItem[];
    assert.deepEqual(
      filterVisibleNotificationsForUi(uiNotifs, sampleUser({ id: 'user_hr_nova', role: 'hr', companyId: 'comp_nova' })).map((n) => n.id),
      ['notif_hr_nova_1']
    );
    assert.deepEqual(
      filterVisibleNotificationsForUi(uiNotifs, sampleUser({ id: 'user_leader_nova', role: 'leader', companyId: 'comp_nova' })).map((n) => n.id),
      ['notif_leader_nova_carlos']
    );
    assert.deepEqual(
      filterVisibleNotificationsForUi(uiNotifs, sampleUser({ id: 'user_admin_tania', role: 'admin', companyId: 'comp_lidacta_hq' })).map((n) => n.id),
      ['notif_mentor_nexus_1', 'notif_mentor_nova_1']
    );

    const contextSource = fs.readFileSync(
      path.join(process.cwd(), 'src/context/LidactaContext.tsx'),
      'utf8'
    );
    assert.match(contextSource, /shouldPollNotifications\(/);
    assert.match(contextSource, /fetch\('\/api\/notifications',\s*\{\s*credentials:\s*'include'/);
    assert.doesNotMatch(contextSource, /fallbackNotification/);
    assert.doesNotMatch(contextSource, /adminEmail:\s*adminUser\.email/);
    assert.doesNotMatch(contextSource, /adminWhatsapp:\s*adminUser\.whatsapp/);

    const modalSource = fs.readFileSync(
      path.join(process.cwd(), 'src/components/RequestMentorModal.tsx'),
      'utf8'
    );
    assert.match(modalSource, /if\s*\(!result\.success\)/);
    assert.match(modalSource, /sessionUser\.role\s*!==\s*'leader'\s*\|\|\s*isImpersonating/);
  });
});
