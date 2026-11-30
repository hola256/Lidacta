import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import respondHandler, {
  buildFeedbackLanguageLocalRule as prodBuildFeedbackLanguageLocalRule,
  buildStage4PracticeFallbackReply as prodBuildStage4PracticeFallbackReply,
  generateContextualCoachReply,
} from '../api/mentor/respond';
import { generateDeterministicCoaching } from '../server';
import {
  buildFeedbackLanguageLocalRule,
  buildStage4LocalContextRule,
  buildStage4PracticeFallbackReply,
} from '../src/utils/skillsConsolidator';
import { INITIAL_MENTORSHIPS, INITIAL_RECOMMENDED_RESOURCES } from '../src/data/mockData';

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

async function invokeProdCapturePrompt(reqBody: any, geminiPayload: Record<string, unknown>) {
  const originalFetch = globalThis.fetch;
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'dummy-block2-prod-key';
  let capturedBody: any = null;

  globalThis.fetch = (async (_input: any, init?: any) => {
    capturedBody = JSON.parse(String(init?.body || '{}'));
    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(geminiPayload) }] } }],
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

async function invokeDevCapturePrompt(reqBody: any, geminiPayload: Record<string, unknown>) {
  const originalFetch = globalThis.fetch;
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'dummy-block2-dev-key';
  let capturedBody: any = null;

  const modUrl = new URL(`../server.ts?b2=${Date.now()}-${Math.random()}`, import.meta.url).href;
  const { app } = await import(modUrl);

  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input?.url || '';
    if (url.startsWith('http://127.0.0.1:')) return originalFetch(input, init);
    capturedBody = JSON.parse(String(init?.body || '{}'));
    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(geminiPayload) }] } }],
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

describe('Bloque 2 — Precisión en el lenguaje de retroalimentación y alineación', () => {
  it('1. Paridad exacta de buildFeedbackLanguageLocalRule y reglas locales en skillsConsolidator, api/mentor/respond.ts y server.ts (sin alterar System Prompt global)', async () => {
    const consolidatorRule = buildFeedbackLanguageLocalRule();
    const prodRule = prodBuildFeedbackLanguageLocalRule();

    assert.equal(prodRule, consolidatorRule);
    assert.match(consolidatorRule, /Precisión descriptiva \(hechos vs\. emoción vs\. interpretación\)/);
    assert.match(
      consolidatorRule,
      /Uso contextualizado de «reclamo», «reproche», «regaño», «confrontación» y «llamado de atención»/
    );
    assert.match(consolidatorRule, /frente a un reclamo más ansioso/i);
    assert.match(consolidatorRule, /frente a una respuesta con mayor ansiedad y resistencia/i);
    assert.match(consolidatorRule, /conversación de retroalimentación/i);
    assert.match(consolidatorRule, /diálogo de alineación/i);
    assert.match(consolidatorRule, /abordar los hechos con claridad y respeto/i);
    assert.match(consolidatorRule, /definir acuerdos claros/i);

    const stage4Rule = buildStage4LocalContextRule({
      existingSkills: ['Comunicación Asertiva y Firmeza Empática'],
      isPracticeMode: true,
    });
    assert.match(stage4Rule, /ansiedad, resistencia, frustración, inconformidad, preocupación/);
    assert.match(stage4Rule, /sin atribuir intenciones ni etiquetarlas automáticamente/);

    const reqBody = {
      caseId: 'case_b2_parity_st4',
      stage: 4,
      isPracticeMode: true,
      leaderProfile: { name: 'Ana Morales', position: 'Coordinadora de Calidad' },
      companyContext: { name: 'Manufactura Centro' },
      conversationHistory: [
        {
          sender: 'leader',
          stage: 3,
          text: 'Quiero ensayar una conversación de alineación con un colaborador resistente al cambio.',
        },
      ],
      userMessage: 'Hola Jorge, quiero revisar contigo cómo nos fue con el nuevo registro.',
      sessionData: {
        id: 'case_b2_parity_st4',
        skillEntries: [],
        identifiedSkills: ['Comunicación Asertiva y Firmeza Empática'],
      },
    };

    const mockReply = {
      replyText:
        '[En personaje]: "Entiendo, Ana, pero siento que el nuevo registro nos retrasa." [Retroalimentación de Lidacta]: Observaste su resistencia al cambio; valida su inquietud y define acuerdos claros.',
      readyToAdvance: false,
      advancePrompt: null,
      identifiedSkills: [],
    };

    const prod = await invokeProdCapturePrompt(reqBody, mockReply);
    const dev = await invokeDevCapturePrompt(reqBody, mockReply);

    assert.equal(prod.res.statusCode, 200);
    assert.equal(dev.statusCode, 200);

    const prodSys = prod.capturedBody?.systemInstruction?.parts?.[0]?.text || '';
    const devSys = dev.capturedBody?.systemInstruction?.parts?.[0]?.text || '';
    const prodPrompt =
      prod.capturedBody?.contents?.[prod.capturedBody.contents.length - 1]?.parts?.[0]?.text || '';
    const devPrompt =
      dev.capturedBody?.contents?.[dev.capturedBody.contents.length - 1]?.parts?.[0]?.text || '';

    // Reglas locales presentes únicamente en el prompt local, no en el System Prompt global
    assert.ok(!prodSys.includes('Precisión descriptiva (hechos vs. emoción vs. interpretación)'));
    assert.ok(!devSys.includes('Precisión descriptiva (hechos vs. emoción vs. interpretación)'));
    assert.ok(prodPrompt.includes(prodRule));
    assert.ok(devPrompt.includes(consolidatorRule));
    assert.ok(prodPrompt.includes(stage4Rule));
    assert.ok(devPrompt.includes(stage4Rule));
  });

  it('2. Escenario 1: Reclamo explícito — utilizar la palabra «reclamo» es adecuado cuando el contexto lo justifica', () => {
    const userMsg =
      'Hola Luis, te escucho. Sé que ayer me reclamaste directamente porque no avisamos del ajuste de turno.';
    const hist = [
      {
        sender: 'leader',
        stage: 1,
        text: 'Ayer un supervisor me expresó un reclamo directo en piso porque cambiamos el rol sin previo aviso.',
      },
    ];

    const shared = buildStage4PracticeFallbackReply({
      leaderName: 'Carlos',
      userMessage: userMsg,
      conversationHistory: hist,
      isPracticeMode: true,
    });
    const prodMirror = prodBuildStage4PracticeFallbackReply({
      leaderName: 'Carlos',
      userMessage: userMsg,
      conversationHistory: hist,
      isPracticeMode: true,
    });
    const prodOut = generateContextualCoachReply(4, 'Carlos', userMsg, hist, {
      isPracticeMode: true,
    });
    const devOut = generateDeterministicCoaching({
      stage: 4,
      leaderProfile: { name: 'Carlos Ruiz', position: 'Jefe de Turno' },
      companyContext: { name: 'Planta Norte' },
      userMessage: userMsg,
      conversationHistory: hist,
      isPracticeMode: true,
    });

    assert.equal(shared.scenarioType, 'explicit_claim');
    assert.deepEqual(prodMirror, shared);
    assert.equal(prodOut.replyText, shared.replyText);
    assert.equal(devOut.replyText, shared.replyText);
    assert.match(prodOut.replyText, /reclamo explícito/i);
    assert.ok(!/confrontaci[oó]n|rega[ñn]o|reproche/i.test(prodOut.replyText));
  });

  it('3. Escenario 2: Persona ansiosa o resistente sin reclamo explícito (y con negación explícita "sin reclamo") — no etiqueta como reclamo ni confrontación', () => {
    const userMsg =
      'Hola Sofía, platiquemos con calma; noté que estás muy ansiosa y preocupada con la nueva carga, aunque hablamos sin reclamos.';
    const hist = [
      {
        sender: 'leader',
        stage: 2,
        text: 'Sofía se siente abrumada y nerviosa con las nuevas métricas; no hubo reclamo ni discusión, solo ansiedad.',
      },
    ];

    const shared = buildStage4PracticeFallbackReply({
      leaderName: 'Laura',
      userMessage: userMsg,
      conversationHistory: hist,
      isPracticeMode: true,
    });
    const prodOut = generateContextualCoachReply(4, 'Laura', userMsg, hist, {
      isPracticeMode: true,
    });
    const devOut = generateDeterministicCoaching({
      stage: 4,
      leaderProfile: { name: 'Laura Gómez', position: 'Líder de Área' },
      companyContext: { name: 'Servicios Integrales' },
      userMessage: userMsg,
      conversationHistory: hist,
      isPracticeMode: true,
    });

    assert.equal(shared.scenarioType, 'anxiety');
    assert.equal(prodOut.replyText, devOut.replyText);
    assert.match(prodOut.replyText, /ansiedad y preocupaci[oó]n/i);
    assert.ok(!/reclamo|reproche|rega[ñn]o|confrontaci[oó]n|llamado de atenci[oó]n/i.test(prodOut.replyText));
  });

  it('4. Escenario 3: Persona que expresa inconformidad sin confrontación — describe la inconformidad y orienta a diálogo de alineación y acuerdos', () => {
    const userMsg =
      'Hola Diego, abrí este espacio porque supe que estás inconforme con la redistribución de guardias.';
    const hist = [
      {
        sender: 'leader',
        stage: 2,
        text: 'Diego expresó desacuerdo e inconformidad con el reparto de guardias, de forma tranquila y sin confrontación.',
      },
    ];

    const shared = buildStage4PracticeFallbackReply({
      leaderName: 'Mariana',
      userMessage: userMsg,
      conversationHistory: hist,
      isPracticeMode: true,
    });
    const prodOut = generateContextualCoachReply(4, 'Mariana', userMsg, hist, {
      isPracticeMode: true,
    });
    const devOut = generateDeterministicCoaching({
      stage: 4,
      leaderProfile: { name: 'Mariana López', position: 'Supervisora' },
      companyContext: { name: 'Logística Bajío' },
      userMessage: userMsg,
      conversationHistory: hist,
      isPracticeMode: true,
    });

    assert.equal(shared.scenarioType, 'inconformity');
    assert.equal(prodOut.replyText, devOut.replyText);
    assert.match(prodOut.replyText, /inconformidad/i);
    assert.match(prodOut.replyText, /conversación para comprender lo ocurrido|diálogo de alineación/i);
    assert.match(prodOut.replyText, /abord(?:ar|a) los hechos con claridad y respeto/i);
    assert.match(prodOut.replyText, /definir acuerdos claros/i);
    assert.ok(!/confrontaci[oó]n|reclamo|rega[ñn]o|reproche/i.test(prodOut.replyText));
  });

  it('5. Escenario 4: Simulación en Etapa 4 representando a un colaborador con resistencia sin atribuir intenciones ni usar etiquetas no sustentadas', () => {
    const userMsg =
      'Hola Ernesto, te pedí esta charla para revisar juntos cómo integrar la nueva bitácora sin frenar tu turno.';
    const hist = [
      {
        sender: 'leader',
        stage: 3,
        text: 'El técnico muestra resistencia al cambio con la bitácora digital y le cuesta aceptar el ajuste.',
      },
    ];

    const shared = buildStage4PracticeFallbackReply({
      leaderName: 'Roberto',
      userMessage: userMsg,
      conversationHistory: hist,
      isPracticeMode: true,
    });
    const prodOut = generateContextualCoachReply(4, 'Roberto', userMsg, hist, {
      isPracticeMode: true,
    });
    const devOut = generateDeterministicCoaching({
      stage: 4,
      leaderProfile: { name: 'Roberto Gómez', position: 'Líder de Línea' },
      companyContext: { name: 'Industrias Nexus' },
      userMessage: userMsg,
      conversationHistory: hist,
      isPracticeMode: true,
    });

    assert.equal(shared.scenarioType, 'resistance');
    assert.equal(prodOut.replyText, devOut.replyText);
    assert.match(prodOut.replyText, /^\[En personaje\]:/);
    assert.match(prodOut.replyText, /\[Retroalimentación de Lidacta\]:/);
    assert.match(prodOut.replyText, /resistencia y cautela/i);
    assert.match(prodOut.replyText, /Distingue lo que la persona expresa de las intenciones que podrías inferir/i);
    assert.ok(!/reclamo|reproche|rega[ñn]o|confrontaci[oó]n|llamado de atenci[oó]n/i.test(prodOut.replyText));
  });

  it('6. Escenario 5: Conversación de retroalimentación que requiere firmeza, claridad y acuerdos sin lenguaje punitivo ni confrontativo', () => {
    const userMsg =
      'Hola Andrea, revisemos los dos incumplimientos de entrega de esta semana para acordar cómo prevenirlos.';
    const hist = [
      {
        sender: 'leader',
        stage: 3,
        text: 'Elegí sostener una conversación 1 a 1 sobre los plazos de entrega.',
      },
    ];

    const shared = buildStage4PracticeFallbackReply({
      leaderName: 'Elena',
      userMessage: userMsg,
      conversationHistory: hist,
      isPracticeMode: true,
    });
    const prodOut = generateContextualCoachReply(4, 'Elena', userMsg, hist, {
      isPracticeMode: true,
    });
    const devOut = generateDeterministicCoaching({
      stage: 4,
      leaderProfile: { name: 'Elena Vázquez', position: 'Gerente de Calidad' },
      companyContext: { name: 'Industrias Nexus' },
      userMessage: userMsg,
      conversationHistory: hist,
      isPracticeMode: true,
    });

    assert.equal(shared.scenarioType, 'feedback_alignment');
    assert.equal(prodOut.replyText, devOut.replyText);
    assert.match(prodOut.replyText, /conversación de retroalimentación y diálogo de alineación/i);
    assert.match(prodOut.replyText, /firmeza y el respeto al abordar los hechos concretos/i);
    assert.match(prodOut.replyText, /definir acuerdos claros/i);
    assert.ok(!/confrontaci[oó]n|rega[ñn]o|reproche|reclamo|llamado de atenci[oó]n/i.test(prodOut.replyText));

    // Verificar también la nota de la Guía E-H-I en server.ts sin usar "regaño"
    const devStage2 = generateDeterministicCoaching({
      stage: 2,
      leaderProfile: { name: 'Elena Vázquez', position: 'Gerente de Calidad' },
      companyContext: { name: 'Industrias Nexus' },
      userMessage: 'Me cuesta dar retroalimentación sobre los retrasos.',
      conversationHistory: [],
      sessionData: { identifiedSkills: [] },
    });
    const ehiTool = (devStage2.recommendedResources || []).find((r) =>
      r.title.includes('Modelo E-H-I')
    );
    assert.ok(ehiTool);
    assert.ok(!/rega[ñn]o/i.test(ehiTool.resistanceOrDoubtNotes || ''));
    assert.match(ehiTool.resistanceOrDoubtNotes || '', /firmeza y respeto sin sonar punitivo/i);
  });

  it('7. Verificación de mockData y no sustitución mecánica: preserva citas del líder y casos graves sin etiquetas automáticas de Lidacta', () => {
    const robertoCase = INITIAL_MENTORSHIPS.find((m) => m.id === 'ment_roberto_1');
    assert.ok(robertoCase);

    const msg13 = robertoCase.messages.find((m) => m.id === 'msg_13');
    assert.ok(msg13);
    assert.ok(!/confrontaci[oó]n|impecable/i.test(msg13.text));
    assert.match(msg13.text, /resistencia inicial en un diálogo de colaboración y acuerdos/i);

    assert.ok(!/confrontaci[oó]n/i.test(robertoCase.detectedPatterns || ''));
    assert.match(
      robertoCase.detectedPatterns || '',
      /conversaciones directas de retroalimentación y alineación/i
    );

    // La cita auténtica del líder sobre sí mismo (msg_6) se conserva intacta
    const msg6 = robertoCase.messages.find((m) => m.id === 'msg_6');
    assert.ok(msg6 && msg6.text.includes('le he hablado desde el reclamo'));

    const rec10 = INITIAL_RECOMMENDED_RESOURCES.find((r) => r.id === 'rec_10');
    assert.ok(rec10);
    assert.ok(!/confrontar personalmente/i.test(rec10.utilityReason || ''));
    assert.match(rec10.utilityReason || '', /hechos observables y respeto en diálogo/i);

    // Verificar paridad directa en el archivo api/mentor/respond.ts respecto a ausencia de reemplazo mecánico en robo/delito
    const respondSrc = fs.readFileSync(path.resolve('api/mentor/respond.ts'), 'utf-8');
    const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf-8');
    assert.ok(respondSrc.includes('confrontada directamente'));
    assert.ok(serverSrc.includes('confrontada directamente'));
  });
});
