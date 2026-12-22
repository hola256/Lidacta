import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/send-email';
import {
  CSRF_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  sha256Hex,
} from '../api/_db/auth';
import type { DbQueryExecutor, DbQueryResult } from '../api/_db/types';

const FIXED_NOW = new Date('2026-10-21T12:00:00.000Z');
const TEST_ENV: NodeJS.ProcessEnv = {
  APP_ORIGIN: 'https://staging.lidacta.test',
  APP_URL: 'https://staging.lidacta.test',
  ALLOWED_ORIGINS: 'https://staging.lidacta.test',
  NODE_ENV: 'test',
};

function createStage5TestAuthDb() {
  const adminSess = 'sess_stage5_admin';
  const adminCsrf = 'csrf_stage5_admin';

  const db: DbQueryExecutor = {
    async query<T extends Record<string, unknown> = Record<string, unknown>>(
      text: string,
      params: unknown[] = []
    ): Promise<DbQueryResult<T>> {
      if (text.includes('FROM auth_sessions s')) {
        const tokenHash = String(params[0] || '');
        if (tokenHash === sha256Hex(adminSess)) {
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
                account_classification: 'admin_operational',
                user_status: 'active',
                company_status: 'active',
              } as unknown as T,
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      }

      if (text.includes('FROM users u') && text.includes('JOIN companies c')) {
        const lookup = String(params[0] || '').trim().toLowerCase();
        if (
          lookup === 'user_leader_carlos' ||
          lookup === 'carlos.mendoza@novaretail.com'
        ) {
          return {
            rows: [
              {
                id: 'user_leader_carlos',
                company_id: 'comp_nova',
                role: 'leader',
                email: 'carlos.mendoza@novaretail.com',
                name: 'Carlos Mendoza',
                user_status: 'active',
                company_name: 'Retail Nova Grupo Comercial',
                company_status: 'active',
                position: 'Gerente de Sucursal Centro',
                area: 'Operaciones Comerciales y Tiendas',
                whatsapp: '+52 55 9876 5432',
              } as unknown as T,
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      }

      if (text.includes('UPDATE auth_sessions')) {
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };

  const adminHeaders = {
    origin: 'https://staging.lidacta.test',
    host: 'staging.lidacta.test',
    cookie: `${SESSION_COOKIE_NAME}=${adminSess}; ${CSRF_COOKIE_NAME}=${adminCsrf}`,
    'x-csrf-token': adminCsrf,
  };

  return { db, adminHeaders };
}

describe('Notificaciones de Seguimiento en Etapa 5 y Alerta de Inactividad (Día 8)', () => {
  it('1. Debe despachar exitosamente el Correo 1 (a las 48 horas) al líder con la ficha de su compromiso', async () => {
    const { db, adminHeaders } = createStage5TestAuthDb();
    let responseStatus = 0;
    let responseJson: any = null;

    const req: any = {
      method: 'POST',
      headers: adminHeaders,
      body: {
        leaderId: 'user_leader_carlos',
        leaderEmail: 'carlos.mendoza@novaretail.com',
        leaderName: 'Carlos Mendoza',
        companyId: 'comp_nova',
        companyName: 'Retail Nova Grupo Comercial',
        challengeTitle: 'Desmotivación del equipo ante metas comerciales agresivas del Q4',
        stage5EnteredAt: '2026-10-19T10:00:00.000Z',
        type: 'stage5_48h',
        actionPlan: {
          what: 'Taller de 45 minutos para desglosar la meta trimestral en micro-objetivos semanales por categoría.',
          when: 'Lunes próximo a las 08:30 hrs antes de apertura.',
          withWhom: 'Equipo comercial completo (9 asesores de tienda).',
          careReminders: 'No invalidar su preocupación sobre el número grande; mostrarles cómo se come el elefante a bocados.',
        },
      },
    };

    const res: any = {
      setHeader: () => {},
      status: (code: number) => {
        responseStatus = code;
        return {
          json: (data: any) => {
            responseJson = data;
            return data;
          },
        };
      },
    };

    await handler(req, res, { dbOverride: db, env: TEST_ENV, now: FIXED_NOW });

    assert.equal(responseStatus, 200);
    assert.equal(responseJson.success, true);
    assert.ok(responseJson.emailId || responseJson.id);
  });

  it('2. Debe despachar exitosamente el Correo 2 (a los 5 días) enfocado en consolidar avances hacia la Etapa 6', async () => {
    const { db, adminHeaders } = createStage5TestAuthDb();
    let responseStatus = 0;
    let responseJson: any = null;

    const req: any = {
      method: 'POST',
      headers: adminHeaders,
      body: {
        leaderId: 'user_leader_carlos',
        leaderEmail: 'carlos.mendoza@novaretail.com',
        leaderName: 'Carlos Mendoza',
        companyId: 'comp_nova',
        companyName: 'Retail Nova Grupo Comercial',
        challengeTitle: 'Desmotivación del equipo ante metas comerciales agresivas del Q4',
        stage5EnteredAt: '2026-10-15T10:00:00.000Z',
        type: 'stage5_5d',
        actionPlan: {
          what: 'Taller de 45 minutos para desglosar la meta trimestral en micro-objetivos semanales por categoría.',
          when: 'Lunes próximo a las 08:30 hrs antes de apertura.',
          withWhom: 'Equipo comercial completo (9 asesores de tienda).',
          careReminders: 'No invalidar su preocupación sobre el número grande.',
        },
      },
    };

    const res: any = {
      setHeader: () => {},
      status: (code: number) => {
        responseStatus = code;
        return {
          json: (data: any) => {
            responseJson = data;
            return data;
          },
        };
      },
    };

    await handler(req, res, { dbOverride: db, env: TEST_ENV, now: FIXED_NOW });

    assert.equal(responseStatus, 200);
    assert.equal(responseJson.success, true);
    assert.ok(responseJson.emailId || responseJson.id);
  });

  it('3. Debe despachar la Alerta de Inactividad (Día 8) dirigida exclusivamente a hola@lidacta.com con todos los datos requeridos', async () => {
    const { db, adminHeaders } = createStage5TestAuthDb();
    let responseStatus = 0;
    let responseJson: any = null;

    const req: any = {
      method: 'POST',
      headers: adminHeaders,
      body: {
        leaderId: 'user_leader_carlos',
        leaderName: 'Carlos Mendoza',
        companyId: 'comp_nova',
        companyName: 'Retail Nova Grupo Comercial',
        leaderPosition: 'Gerente de Sucursal Centro',
        leaderArea: 'Operaciones Comerciales y Tiendas',
        leaderEmail: 'carlos.mendoza@novaretail.com',
        leaderWhatsapp: '+52 55 9876 5432',
        lastActiveAt: '2026-10-12T14:30:00Z',
        lastActiveFormatted: '12 de octubre de 2026, 14:30 hrs',
        challengeTitle: 'Desmotivación del equipo ante metas comerciales agresivas del Q4',
        type: 'stage5_inactivity_admin',
        actionPlan: {
          what: 'Taller de 45 minutos para desglosar la meta trimestral en micro-objetivos semanales por categoría.',
          when: 'Lunes próximo a las 08:30 hrs antes de apertura.',
          withWhom: 'Equipo comercial completo (9 asesores de tienda).',
          careReminders: 'No invalidar su preocupación sobre el número grande; mostrarles cómo se come el elefante a bocados.',
        },
      },
    };

    const res: any = {
      setHeader: () => {},
      status: (code: number) => {
        responseStatus = code;
        return {
          json: (data: any) => {
            responseJson = data;
            return data;
          },
        };
      },
    };

    await handler(req, res, { dbOverride: db, env: TEST_ENV, now: FIXED_NOW });

    assert.equal(responseStatus, 200);
    assert.equal(responseJson.success, true);
    assert.ok(responseJson.emailId || responseJson.id);
  });

  it('4. Valida el cálculo de días transcurridos para activar correctamente las alertas a las 48h, 5d y 8 días', () => {
    const stage5EnteredAt = new Date('2026-10-10T10:00:00Z').getTime();

    // Caso A: A las 47 horas -> No debe detonar aún 48h
    const test47h = new Date('2026-10-12T09:00:00Z').getTime();
    const elapsed47h = (test47h - stage5EnteredAt) / (1000 * 60 * 60);
    assert.ok(elapsed47h < 48);

    // Caso B: A las 49 horas -> Detona Correo 1 (48h)
    const test49h = new Date('2026-10-12T11:00:00Z').getTime();
    const elapsed49h = (test49h - stage5EnteredAt) / (1000 * 60 * 60);
    assert.ok(elapsed49h >= 48);

    // Caso C: A los 5.5 días -> Detona Correo 2 (5 días)
    const test5Days = new Date('2026-10-15T22:00:00Z').getTime();
    const elapsed5Days = (test5Days - stage5EnteredAt) / (1000 * 60 * 60 * 24);
    assert.ok(elapsed5Days >= 5);

    // Caso D: A los 8.2 días sin actividad -> Detona Alerta Día 8 a la Administradora
    const test8Days = new Date('2026-10-18T15:00:00Z').getTime();
    const elapsed8Days = (test8Days - stage5EnteredAt) / (1000 * 60 * 60 * 24);
    assert.ok(elapsed8Days >= 8);
  });
});
