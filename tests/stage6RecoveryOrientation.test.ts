import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import respondHandler, { generateContextualCoachReply } from '../api/mentor/respond';
import { generateDeterministicCoaching } from '../server';
import {
  splitStage6ReturnGuidance,
  STAGE6_RETURN_GUIDANCE_EXACT_TEXT,
  STAGE6_RETURN_GUIDANCE_BUTTON_LABEL,
} from '../src/components/LeaderView';

const EXACT_GUIDANCE_TEXT =
  'Cuando termines de ejecutar tu Plan de Acción, regresa a esta etapa y selecciona el botón «Ya ejecuté mi Plan de Acción». Así podrás reflexionar sobre tus aprendizajes con Lidacta y avanzar hacia tu reporte de retroalimentación antes de cerrar tu proceso.';

function createMockRes() {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: null as any,
    setHeader(k: string, v: string) {
      this.headers[k] = v;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    },
    end() {
      return this;
    },
  };
  return res;
}

async function invokeProdCapturePrompt(reqBody: any) {
  const originalFetch = globalThis.fetch;
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'dummy-stage6-recovery-prod-key';
  let capturedBody: any = null;

  globalThis.fetch = (async (_input: any, init?: any) => {
    capturedBody = JSON.parse(String(init?.body || '{}'));
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    replyText: 'Entendido, sigamos revisando tus obstáculos en esta etapa.',
                    readyToAdvance: false,
                    advancePrompt: null,
                    identifiedSkills: [],
                    detectedTheme: 'Acompañamiento sobre Plan Pendiente',
                    isTherapeuticCase: false,
                  }),
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as any;

  try {
    const res = createMockRes();
    await respondHandler({ method: 'POST', body: reqBody }, res);
    return { res, capturedBody };
  } finally {
    globalThis.fetch = originalFetch;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
}

async function invokeDevCapturePrompt(reqBody: any) {
  const originalFetch = globalThis.fetch;
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'dummy-stage6-recovery-dev-key';
  let capturedBody: any = null;

  const modUrl = new URL(`../server.ts?s6rec=${Date.now()}-${Math.random()}`, import.meta.url).href;
  const { app } = await import(modUrl);

  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input?.url || '';
    if (url.startsWith('http://127.0.0.1:')) return originalFetch(input, init);
    capturedBody = JSON.parse(String(init?.body || '{}'));
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    replyText: 'Entendido, sigamos revisando tus obstáculos en esta etapa.',
                    readyToAdvance: false,
                    advancePrompt: null,
                    identifiedSkills: [],
                    detectedTheme: 'Acompañamiento sobre Plan Pendiente',
                    isTherapeuticCase: false,
                  }),
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as any;

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as any;

  try {
    const resp = await originalFetch(`http://127.0.0.1:${address.port}/api/mentor/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify(reqBody),
    });
    const body = await resp.json();
    return { statusCode: resp.status, body, capturedBody };
  } finally {
    globalThis.fetch = originalFetch;
    (server as any).closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
}

const fullExploredHistory = [
  { id: 'h1', sender: 'leader', stage: 6, text: 'No, todavía no he ejecutado mi Plan de Acción.' },
  {
    id: 'h2',
    sender: 'lidacta',
    stage: 6,
    text: 'Gracias por compartirlo con honestidad. ¿Qué obstáculos o circunstancias se presentaron que impidieron llevarlo a cabo?',
  },
  {
    id: 'h3',
    sender: 'leader',
    stage: 6,
    text: 'Tuvimos auditoría externa toda la semana y mi colaborador estuvo incapacitado.',
  },
  {
    id: 'h4',
    sender: 'lidacta',
    stage: 6,
    text: 'Entiendo esa carga operativa. Pensando en retomar tu compromiso de forma realista, ¿qué siguiente paso concreto y fecha te funcionan?',
  },
];

const sessionNotExecuted = {
  id: 'case_s6_recovery_parity',
  actionPlanExecutionStatus: 'not_executed',
  actionPlan: {
    what: 'Conversar 1 a 1 con Ana sobre sus prioridades semanales',
    when: 'Lunes 10:00 AM',
    withWhom: 'Ana López',
  },
};

describe('Etapa 6 — Orientación de regreso tras acordar siguiente paso en plan no ejecutado', () => {
  it('1. Paridad exacta de stage6LocalRule entre producción y desarrollo (sin alterar System Prompt global) y control anti-repetición ante texto literal, paráfrasis e incidental', async () => {
    const baseReq = {
      caseId: 'case_s6_recovery_parity',
      stage: 6,
      leaderProfile: { name: 'Sofía Mendoza', position: 'Gerente de Operaciones' },
      companyContext: { name: 'Manufactura Norte' },
      conversationHistory: fullExploredHistory,
      userMessage: 'Voy a agendar la conversación 1 a 1 con Ana el jueves a las 10:00.',
      sessionData: sessionNotExecuted,
    };

    const prod = await invokeProdCapturePrompt(baseReq);
    const dev = await invokeDevCapturePrompt(baseReq);

    assert.equal(prod.res.statusCode, 200);
    assert.equal(dev.statusCode, 200);

    const prodSys = prod.capturedBody?.systemInstruction?.parts?.[0]?.text || '';
    const devSys = dev.capturedBody?.systemInstruction?.parts?.[0]?.text || '';
    const prodPrompt =
      prod.capturedBody?.contents?.[prod.capturedBody.contents.length - 1]?.parts?.[0]?.text || '';
    const devPrompt =
      dev.capturedBody?.contents?.[dev.capturedBody.contents.length - 1]?.parts?.[0]?.text || '';

    assert.ok(!prodSys.includes(EXACT_GUIDANCE_TEXT));
    assert.ok(!devSys.includes(EXACT_GUIDANCE_TEXT));

    assert.ok(prodPrompt.includes(EXACT_GUIDANCE_TEXT));
    assert.ok(devPrompt.includes(EXACT_GUIDANCE_TEXT));
    assert.match(prodPrompt, /PROHIBIDO incluir este cierre inmediatamente después de que el líder responde «No»/);
    assert.match(devPrompt, /PROHIBIDO incluir este cierre inmediatamente después de que el líder responde «No»/);

    // Mención incidental del botón (corrección de error) NO debe marcar la orientación como ya entregada
    const reqWithIncidentalMention = {
      ...baseReq,
      conversationHistory: [
        ...fullExploredHistory,
        {
          id: 'h_incidental',
          sender: 'lidacta',
          stage: 6,
          text: 'Si presionaste «Ya ejecuté mi Plan de Acción» por error, no pasa nada; seguimos revisando tu siguiente paso.',
        },
      ],
    };
    const prodIncidental = await invokeProdCapturePrompt(reqWithIncidentalMention);
    const devIncidental = await invokeDevCapturePrompt(reqWithIncidentalMention);
    const prodIncRule =
      (prodIncidental.capturedBody?.contents?.[prodIncidental.capturedBody.contents.length - 1]?.parts?.[0]?.text || '')
        .split('REGLA LOCAL DE ETAPA 6')[1] || '';
    const devIncRule =
      (devIncidental.capturedBody?.contents?.[devIncidental.capturedBody.contents.length - 1]?.parts?.[0]?.text || '')
        .split('REGLA LOCAL DE ETAPA 6')[1] || '';

    assert.ok(prodIncRule.includes(EXACT_GUIDANCE_TEXT));
    assert.ok(devIncRule.includes(EXACT_GUIDANCE_TEXT));

    // Cuando ya se entregó el mensaje literal en un turno previo de Etapa 6, la regla local prohíbe repetirlo
    const reqAfterExactGuidance = {
      ...baseReq,
      conversationHistory: [
        ...fullExploredHistory,
        { id: 'h5', sender: 'leader', stage: 6, text: baseReq.userMessage },
        { id: 'h6', sender: 'lidacta', stage: 6, text: `Me parece un paso claro.\n\n${EXACT_GUIDANCE_TEXT}` },
      ],
      userMessage: 'Perfecto, gracias por recordármelo.',
    };

    const prodRepeat = await invokeProdCapturePrompt(reqAfterExactGuidance);
    const devRepeat = await invokeDevCapturePrompt(reqAfterExactGuidance);
    const prodRepeatRule =
      (prodRepeat.capturedBody?.contents?.[prodRepeat.capturedBody.contents.length - 1]?.parts?.[0]?.text || '')
        .split('REGLA LOCAL DE ETAPA 6')[1] || '';
    const devRepeatRule =
      (devRepeat.capturedBody?.contents?.[devRepeat.capturedBody.contents.length - 1]?.parts?.[0]?.text || '')
        .split('REGLA LOCAL DE ETAPA 6')[1] || '';

    assert.ok(!prodRepeatRule.includes(EXACT_GUIDANCE_TEXT));
    assert.ok(!devRepeatRule.includes(EXACT_GUIDANCE_TEXT));
    assert.match(prodRepeatRule, /PROHIBIDO volver a repetirla/);
    assert.match(devRepeatRule, /PROHIBIDO volver a repetirla/);

    // Paráfrasis fiel de la orientación también debe bloquear repetición
    const reqAfterParaphrase = {
      ...baseReq,
      conversationHistory: [
        ...fullExploredHistory,
        { id: 'h5', sender: 'leader', stage: 6, text: baseReq.userMessage },
        {
          id: 'h6_para',
          sender: 'lidacta',
          stage: 6,
          text: 'Excelente paso. Cuando hayas ejecutado tu Plan de Acción, vuelve a esta etapa y presiona el botón «Ya ejecuté mi Plan de Acción» para reflexionar sobre tus aprendizajes.',
        },
      ],
      userMessage: 'Gracias, así lo haré.',
    };
    const prodPara = await invokeProdCapturePrompt(reqAfterParaphrase);
    const devPara = await invokeDevCapturePrompt(reqAfterParaphrase);
    const prodParaRule =
      (prodPara.capturedBody?.contents?.[prodPara.capturedBody.contents.length - 1]?.parts?.[0]?.text || '')
        .split('REGLA LOCAL DE ETAPA 6')[1] || '';
    const devParaRule =
      (devPara.capturedBody?.contents?.[devPara.capturedBody.contents.length - 1]?.parts?.[0]?.text || '')
        .split('REGLA LOCAL DE ETAPA 6')[1] || '';

    assert.ok(!prodParaRule.includes(EXACT_GUIDANCE_TEXT));
    assert.ok(!devParaRule.includes(EXACT_GUIDANCE_TEXT));
    assert.match(prodParaRule, /PROHIBIDO volver a repetirla/);
    assert.match(devParaRule, /PROHIBIDO volver a repetirla/);
  });

  it('2. NO aparece en el primer turno de «No», al corregir «Sí» por error ni cuando solo existe la pregunta inicial sin haber trabajado obstáculos', () => {
    const noMsg = 'No, todavía no he ejecutado mi Plan de Acción.';
    const prodNo = generateContextualCoachReply(6, 'Carlos', noMsg, [], sessionNotExecuted);
    const devNo = generateDeterministicCoaching({
      stage: 6,
      leaderProfile: { name: 'Carlos Ruiz' },
      companyContext: { name: 'Planta Norte' },
      userMessage: noMsg,
      conversationHistory: [],
      sessionData: sessionNotExecuted,
    });

    assert.ok(!prodNo.replyText.includes(EXACT_GUIDANCE_TEXT));
    assert.ok(!devNo.replyText.includes(EXACT_GUIDANCE_TEXT));
    assert.match(prodNo.replyText, /obstáculos|circunstancias|siguiente paso/i);
    assert.match(devNo.replyText, /obstáculos|circunstancias|siguiente paso/i);

    const correctionMsg = 'Me equivoqué al presionar Sí, todavía no he ejecutado mi Plan de Acción.';
    const sessionExecutedWrong = { ...sessionNotExecuted, actionPlanExecutionStatus: 'executed' };
    const prodCorr = generateContextualCoachReply(6, 'Carlos', correctionMsg, [], sessionExecutedWrong);
    const devCorr = generateDeterministicCoaching({
      stage: 6,
      leaderProfile: { name: 'Carlos Ruiz' },
      companyContext: { name: 'Planta Norte' },
      userMessage: correctionMsg,
      conversationHistory: [],
      sessionData: sessionExecutedWrong,
    });

    assert.equal((prodCorr as any).correctedExecutionStatus, 'not_executed');
    assert.equal((devCorr as any).correctedExecutionStatus, 'not_executed');
    assert.ok(!prodCorr.replyText.includes(EXACT_GUIDANCE_TEXT));
    assert.ok(!devCorr.replyText.includes(EXACT_GUIDANCE_TEXT));

    // Solo la pregunta inicial de Lidacta (sin que el líder haya compartido obstáculos ni Lidacta los haya trabajado)
    const onlyInitialQuestionHistory = [
      { id: 'h0', sender: 'lidacta', stage: 6, text: '¿Ya ejecutaste tu Plan de Acción?' },
      { id: 'h1', sender: 'leader', stage: 6, text: noMsg },
      {
        id: 'h2',
        sender: 'lidacta',
        stage: 6,
        text: '¿Qué obstáculos o circunstancias se presentaron que impidieron llevarlo a cabo?',
      },
    ];
    const prematureCommit = 'Mañana hablaré con Ana para acordar cómo retomar la primera acción.';
    const prodPremature = generateContextualCoachReply(
      6,
      'Sofía',
      prematureCommit,
      onlyInitialQuestionHistory,
      sessionNotExecuted
    );
    const devPremature = generateDeterministicCoaching({
      stage: 6,
      leaderProfile: { name: 'Sofía Mendoza' },
      companyContext: { name: 'Manufactura Norte' },
      userMessage: prematureCommit,
      conversationHistory: onlyInitialQuestionHistory,
      sessionData: sessionNotExecuted,
    });
    assert.ok(!prodPremature.replyText.includes(EXACT_GUIDANCE_TEXT));
    assert.ok(!devPremature.replyText.includes(EXACT_GUIDANCE_TEXT));

    // El líder compartió obstáculo pero Lidacta aún no lo ha trabajado en respuesta previa
    const leaderSharedWithoutLidactaWork = [
      ...onlyInitialQuestionHistory,
      { id: 'h3', sender: 'leader', stage: 6, text: 'Tuvimos auditoría externa toda la semana.' },
    ];
    const prodNoWorkYet = generateContextualCoachReply(
      6,
      'Sofía',
      prematureCommit,
      leaderSharedWithoutLidactaWork,
      sessionNotExecuted
    );
    const devNoWorkYet = generateDeterministicCoaching({
      stage: 6,
      leaderProfile: { name: 'Sofía Mendoza' },
      companyContext: { name: 'Manufactura Norte' },
      userMessage: prematureCommit,
      conversationHistory: leaderSharedWithoutLidactaWork,
      sessionData: sessionNotExecuted,
    });
    assert.ok(!prodNoWorkYet.replyText.includes(EXACT_GUIDANCE_TEXT));
    assert.ok(!devNoWorkYet.replyText.includes(EXACT_GUIDANCE_TEXT));
  });

  it('3. NEGATIVOS tras explorar obstáculos: excluye intentos pasados fallidos, intenciones vagas, dudas indirectas y preguntas', () => {
    const negativeMessages = [
      // Relatos de intentos pasados fallidos / cancelaciones
      'Agendé para el jueves pero no pude hacerlo por la auditoría',
      'Quedamos en hablar el martes pero se canceló',
      // Intenciones vagas / indefinidas
      'Voy a retomar la conversación con calma',
      'Voy a intentar tener la reunión',
      // Dudas directas e indirectas / tentatividad
      'No estoy seguro si voy a hablar con Ana mañana',
      'Tal vez voy a agendar la reunión esta semana',
      'Todavía no sé cuándo voy a poder hablar con Luis porque seguimos con mucha presión.',
      // Negación y pregunta
      'No voy a poder reunirme con Luis mañana porque sale de viaje.',
      '¿Qué me sugieres hacer primero para retomar la reunión mañana?',
      // Continúa explorando obstáculos
      'Esta semana tuvimos auditoría de calidad y mi colaborador estuvo incapacitado.',
    ];

    for (const msg of negativeMessages) {
      const prodOut = generateContextualCoachReply(
        6,
        'Carlos',
        msg,
        fullExploredHistory,
        sessionNotExecuted
      );
      const devOut = generateDeterministicCoaching({
        stage: 6,
        leaderProfile: { name: 'Carlos Ruiz' },
        companyContext: { name: 'Planta Norte' },
        userMessage: msg,
        conversationHistory: fullExploredHistory,
        sessionData: sessionNotExecuted,
      });
      assert.ok(!prodOut.replyText.includes(EXACT_GUIDANCE_TEXT), `Prod no debió emitir cierre para: ${msg}`);
      assert.ok(!devOut.replyText.includes(EXACT_GUIDANCE_TEXT), `Dev no debió emitir cierre para: ${msg}`);
    }
  });

  it('4. Detección de ejecución parcial sin falsos positivos por "parte", y exclusión en executed / pending_verification', () => {
    // Caso negativo de ejecución parcial: "sobre esta parte del proyecto" NO debe clasificarse como avance parcial
    const incidentalParteCommitment = 'El jueves voy a hablar con Ana sobre esta parte del proyecto';
    const prodParte = generateContextualCoachReply(
      6,
      'Sofía',
      incidentalParteCommitment,
      fullExploredHistory,
      sessionNotExecuted
    );
    const devParte = generateDeterministicCoaching({
      stage: 6,
      leaderProfile: { name: 'Sofía Mendoza' },
      companyContext: { name: 'Manufactura Norte' },
      userMessage: incidentalParteCommitment,
      conversationHistory: fullExploredHistory,
      sessionData: sessionNotExecuted,
    });
    assert.ok(!prodParte.replyText.includes('¿qué parte concreta ya se llevó a cabo'));
    assert.ok(!devParte.replyText.includes('¿qué parte concreta ya se realizó'));
    assert.ok(prodParte.replyText.includes(EXACT_GUIDANCE_TEXT));
    assert.ok(devParte.replyText.includes(EXACT_GUIDANCE_TEXT));

    // Tampoco "comparte" ni "departamento" deben disparar ejecución parcial
    for (const nonPartialObstacle of [
      'El departamento estuvo saturado con la auditoría.',
      'Todavía no me comparte Ana su disponibilidad de esta semana.',
    ]) {
      const prodNonPartial = generateContextualCoachReply(
        6,
        'Sofía',
        nonPartialObstacle,
        fullExploredHistory,
        sessionNotExecuted
      );
      const devNonPartial = generateDeterministicCoaching({
        stage: 6,
        leaderProfile: { name: 'Sofía Mendoza' },
        companyContext: { name: 'Manufactura Norte' },
        userMessage: nonPartialObstacle,
        conversationHistory: fullExploredHistory,
        sessionData: sessionNotExecuted,
      });
      assert.ok(!prodNonPartial.replyText.includes('¿qué parte concreta ya se llevó a cabo'));
      assert.ok(!devNonPartial.replyText.includes('¿qué parte concreta ya se realizó'));
      assert.ok(!prodNonPartial.replyText.includes(EXACT_GUIDANCE_TEXT));
      assert.ok(!devNonPartial.replyText.includes(EXACT_GUIDANCE_TEXT));
    }

    // Ejecución realmente parcial SÍ se detecta y NO emite orientación de plan pendiente
    const realPartial = 'Solo alcancé a hacer una parte; todavía falta acordar fechas.';
    const prodPartial = generateContextualCoachReply(
      6,
      'Carlos',
      realPartial,
      fullExploredHistory,
      sessionNotExecuted
    );
    const devPartial = generateDeterministicCoaching({
      stage: 6,
      leaderProfile: { name: 'Carlos Ruiz' },
      companyContext: { name: 'Planta Norte' },
      userMessage: realPartial,
      conversationHistory: fullExploredHistory,
      sessionData: sessionNotExecuted,
    });
    assert.match(prodPartial.replyText, /parte concreta|pendiente/i);
    assert.match(devPartial.replyText, /parte concreta|pendiente/i);
    assert.ok(!prodPartial.replyText.includes(EXACT_GUIDANCE_TEXT));
    assert.ok(!devPartial.replyText.includes(EXACT_GUIDANCE_TEXT));

    // Si el líder ya ejecutó su plan o sigue en pending_verification, NO debe aparecer
    const executedHistory = [
      { sender: 'leader', stage: 6, text: 'Sí, ya ejecuté mi Plan de Acción.' },
      { sender: 'lidacta', stage: 6, text: '¿Qué ocurrió concretamente al llevarlo a la práctica?' },
    ];
    const prodExec = generateContextualCoachReply(
      6,
      'Carlos',
      'Mañana hablaré con Ana para acordar cómo retomar la primera acción',
      executedHistory,
      { actionPlanExecutionStatus: 'executed', actionPlan: { what: 'Conversar con Luis' } }
    );
    const devExec = generateDeterministicCoaching({
      stage: 6,
      leaderProfile: { name: 'Carlos Ruiz' },
      companyContext: { name: 'Planta Norte' },
      userMessage: 'Mañana hablaré con Ana para acordar cómo retomar la primera acción',
      conversationHistory: executedHistory,
      sessionData: { actionPlanExecutionStatus: 'executed', actionPlan: { what: 'Conversar con Luis' } },
    });
    assert.ok(!prodExec.replyText.includes(EXACT_GUIDANCE_TEXT));
    assert.ok(!devExec.replyText.includes(EXACT_GUIDANCE_TEXT));

    const prodPending = generateContextualCoachReply(
      6,
      'Carlos',
      'Mañana hablaré con Ana en la junta.',
      executedHistory,
      { actionPlanExecutionStatus: 'pending_verification', actionPlan: { what: 'Conversar con Luis' } }
    );
    const devPending = generateDeterministicCoaching({
      stage: 6,
      leaderProfile: { name: 'Carlos Ruiz' },
      companyContext: { name: 'Planta Norte' },
      userMessage: 'Mañana hablaré con Ana en la junta.',
      conversationHistory: executedHistory,
      sessionData: { actionPlanExecutionStatus: 'pending_verification', actionPlan: { what: 'Conversar con Luis' } },
    });
    assert.ok(!prodPending.replyText.includes(EXACT_GUIDANCE_TEXT));
    assert.ok(!devPending.replyText.includes(EXACT_GUIDANCE_TEXT));
  });

  it('5. POSITIVOS y no repetición: SÍ aparece exactamente una vez tras explorar obstáculos y confirmar compromiso concreto (prod y dev)', () => {
    const positiveCommitments = [
      'Mañana hablaré con Ana para acordar cómo retomar la primera acción',
      'El lunes voy a reunirme con mi equipo para retomar el plan',
      'El miércoles le enviaré a Ana la propuesta y acordaremos cuándo iniciar',
      'Voy a retomar la conversación 1 a 1 con Ana el próximo jueves a las 10:00.',
    ];

    for (const committedMsg of positiveCommitments) {
      const prodStep = generateContextualCoachReply(
        6,
        'Sofía',
        committedMsg,
        fullExploredHistory,
        sessionNotExecuted
      );
      const devStep = generateDeterministicCoaching({
        stage: 6,
        leaderProfile: { name: 'Sofía Mendoza' },
        companyContext: { name: 'Manufactura Norte' },
        userMessage: committedMsg,
        conversationHistory: fullExploredHistory,
        sessionData: sessionNotExecuted,
      });

      assert.ok(
        prodStep.replyText.includes(EXACT_GUIDANCE_TEXT),
        `Prod debió emitir cierre para: ${committedMsg}`
      );
      assert.ok(
        devStep.replyText.includes(EXACT_GUIDANCE_TEXT),
        `Dev debió emitir cierre para: ${committedMsg}`
      );
      assert.equal(prodStep.readyToAdvance, false);
      assert.equal(devStep.readyToAdvance, false);

      // Segundo turno posterior en el mismo proceso: NO debe repetirse
      const historyAfterGuidance = [
        ...fullExploredHistory,
        { sender: 'leader', stage: 6, text: committedMsg },
        { sender: 'lidacta', stage: 6, text: prodStep.replyText },
      ];
      const followUpMsg = 'De acuerdo, el viernes también confirmaré el seguimiento con Ana.';
      const prodFollowUp = generateContextualCoachReply(
        6,
        'Sofía',
        followUpMsg,
        historyAfterGuidance,
        sessionNotExecuted
      );
      const devFollowUp = generateDeterministicCoaching({
        stage: 6,
        leaderProfile: { name: 'Sofía Mendoza' },
        companyContext: { name: 'Manufactura Norte' },
        userMessage: followUpMsg,
        conversationHistory: historyAfterGuidance,
        sessionData: sessionNotExecuted,
      });

      assert.ok(!prodFollowUp.replyText.includes(EXACT_GUIDANCE_TEXT));
      assert.ok(!devFollowUp.replyText.includes(EXACT_GUIDANCE_TEXT));
    }

    // Tampoco se repite si la entrega previa en historial fue una paráfrasis
    const historyAfterParaphrase = [
      ...fullExploredHistory,
      {
        sender: 'lidacta',
        stage: 6,
        text: 'Cuando concluyas de ejecutar tu Plan de Acción, vuelve a esta etapa y presiona «Ya ejecuté mi Plan de Acción» para avanzar hacia tu reporte de retroalimentación.',
      },
    ];
    const prodAfterPara = generateContextualCoachReply(
      6,
      'Sofía',
      positiveCommitments[0],
      historyAfterParaphrase,
      sessionNotExecuted
    );
    const devAfterPara = generateDeterministicCoaching({
      stage: 6,
      leaderProfile: { name: 'Sofía Mendoza' },
      companyContext: { name: 'Manufactura Norte' },
      userMessage: positiveCommitments[0],
      conversationHistory: historyAfterParaphrase,
      sessionData: sessionNotExecuted,
    });
    assert.ok(!prodAfterPara.replyText.includes(EXACT_GUIDANCE_TEXT));
    assert.ok(!devAfterPara.replyText.includes(EXACT_GUIDANCE_TEXT));
  });

  it('6) Separa el recuadro visual de orientación en Etapa 6 sin duplicar ni afectar otras etapas o mensajes', () => {
    assert.equal(STAGE6_RETURN_GUIDANCE_EXACT_TEXT, EXACT_GUIDANCE_TEXT);
    assert.equal(STAGE6_RETURN_GUIDANCE_BUTTON_LABEL, '«Ya ejecuté mi Plan de Acción»');

    // 1 y 3) Separación limpia y conservación intacta del resto del mensaje conversacional
    const beforeText =
      'Perfecto, queda claro tu siguiente paso para retomar la conversación el martes a las 10:00 AM con tu agenda preparada.';
    const fullReply = `${beforeText}\n\n${EXACT_GUIDANCE_TEXT}`;
    const separated = splitStage6ReturnGuidance({
      text: fullReply,
      sender: 'lidacta',
      stage: 6,
    });

    assert.equal(separated.guidanceText, EXACT_GUIDANCE_TEXT);
    assert.equal(separated.mainText, beforeText);
    // 2) No duplicación en la burbuja principal
    assert.ok(!separated.mainText.includes(EXACT_GUIDANCE_TEXT));
    assert.ok(!separated.mainText.includes('regresa a esta etapa y selecciona el botón'));

    // También limpia comillas envolventes y conserva texto previo y posterior si existe
    const afterText = 'Quedo atenta a cuando regreses para revisar cómo te fue.';
    const quotedReply = `${beforeText}\n\n"${EXACT_GUIDANCE_TEXT}"\n\n${afterText}`;
    const separatedQuoted = splitStage6ReturnGuidance({
      text: quotedReply,
      sender: 'lidacta',
      stage: 6,
    });
    assert.equal(separatedQuoted.guidanceText, EXACT_GUIDANCE_TEXT);
    assert.equal(separatedQuoted.mainText, `${beforeText}\n\n${afterText}`);
    assert.ok(!separatedQuoted.mainText.includes(EXACT_GUIDANCE_TEXT));

    // 4) Mensajes de otras etapas (1–5 y 7) y mensajes del líder NO se ven afectados
    for (const otherStage of [1, 2, 3, 4, 5, 7] as const) {
      const otherStageResult = splitStage6ReturnGuidance({
        text: fullReply,
        sender: 'lidacta',
        stage: otherStage,
      });
      assert.equal(otherStageResult.guidanceText, null);
      assert.equal(otherStageResult.mainText, fullReply);
    }

    const leaderResult = splitStage6ReturnGuidance({
      text: fullReply,
      sender: 'leader',
      stage: 6,
    });
    assert.equal(leaderResult.guidanceText, null);
    assert.equal(leaderResult.mainText, fullReply);

    // 5) Mensajes de Etapa 6 sin la orientación mantienen su presentación original
    const stage6WithoutGuidanceMessages = [
      'Antes de reflexionar sobre los resultados de tu aplicación, necesito confirmar: ¿Ya ejecutaste tu Plan de Acción?',
      'Entiendo que la urgencia operativa interrumpió tu semana. ¿Qué te impidió exactamente concretar esa conversación?',
      'Si presionaste «Ya ejecuté mi Plan de Acción» por error, puedes continuar aquí explorando qué ocurrió antes de retomar.',
    ];
    for (const msgText of stage6WithoutGuidanceMessages) {
      const res = splitStage6ReturnGuidance({
        text: msgText,
        sender: 'lidacta',
        stage: 6,
      });
      assert.equal(res.guidanceText, null);
      assert.equal(res.mainText, msgText);
    }

    // Verificación estructural del recuadro independiente en LeaderView.tsx
    const leaderViewSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/LeaderView.tsx'),
      'utf8'
    );
    assert.ok(leaderViewSource.includes('data-testid="stage6-return-guidance-box"'));
    assert.ok(leaderViewSource.includes('PARA CONTINUAR TU PROCESO'));
    assert.ok(leaderViewSource.includes('<Compass '));
    assert.ok(leaderViewSource.includes('{STAGE6_RETURN_GUIDANCE_BUTTON_LABEL}'));
    assert.ok(leaderViewSource.includes('toggleVoicePlayback(msg.text, msg.id)'));
  });
});
