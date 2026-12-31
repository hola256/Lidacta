// Self-contained skillsConsolidator subset to avoid ERR_MODULE_NOT_FOUND in Vercel Node ESM runtime.
// Sincronizado exactamente con src/utils/skillsConsolidator.ts y src/types/lidacta.ts (sin modificarlos).
import { createHash } from 'node:crypto';
import {
  applyLegacySafeCorsHeaders,
  requireLegacyAuthenticatedActor,
  sendLegacySecurityError,
  type LegacyHttpRequest,
  type LegacyHttpResponse,
} from '../_db/legacyUserSecurity.js';
import { RbacPolicyError, requireRole } from '../_db/rbac.js';
import type { DbActorContext, DbQueryExecutor } from '../_db/types.js';

type SkillStatus = 'vigente' | 'precisada' | 'sustituida' | 'descartada';

type EvidenceSourceType = 'experiencia_relatada' | 'simulacion_practica';

interface ObservedEvidenceRecord {
  id: string;
  stage: 2 | 3 | 4;
  sourceType: EvidenceSourceType;
  evidenceText: string;
  timestamp: string;
}

interface SkillReconsiderationRecord {
  stage: 3 | 4;
  reconsiderationReason: string;
  replacesSkill?: string;
  replacedBySkill?: string;
  timestamp: string;
}

interface LeadershipSkillEntry {
  skill: string;
  cluster: string;
  status: SkillStatus;
  initialStage: 2 | 3 | 4;
  evidenceHistory: ObservedEvidenceRecord[];
  reconsiderationHistory?: SkillReconsiderationRecord[];
  lastUpdatedStage: 2 | 3 | 4;
  createdAt: string;
  updatedAt: string;
}

interface CanonicalSkillDefinition {
  canonicalName: string;
  cluster: string;
  keywords: string[];
}

const CANONICAL_LEADERSHIP_SKILLS: CanonicalSkillDefinition[] = [
  {
    canonicalName: 'Comunicación Asertiva y Firmeza Empática',
    cluster: 'comunicacion',
    keywords: [
      'comunicacion asertiva',
      'comunicacion directa',
      'comunicacion clara',
      'asertividad',
      'asertivo',
      'asertiva',
      'firmeza empatica',
      'comunicacion firme',
      'expresion clara',
      'decir las cosas a tiempo',
      'postura clara',
      'claridad al comunicar',
      'comunicacion estrategica',
    ],
  },
  {
    canonicalName: 'Escucha Activa e Indagación',
    cluster: 'escucha',
    keywords: [
      'escucha activa',
      'escucha empatica',
      'capacidad de escucha',
      'escuchar',
      'indagacion',
      'hacer preguntas',
      'preguntas abiertas',
      'atencion al equipo',
      'no suponer',
      'comprender antes de responder',
    ],
  },
  {
    canonicalName: 'Gestión y Clarificación de Acuerdos',
    cluster: 'acuerdos',
    keywords: [
      'gestion de acuerdos',
      'establecimiento de acuerdos',
      'acuerdos operativos',
      'clarificacion de expectativas',
      'alineacion de expectativas',
      'manejo de expectativas',
      'seguimiento de compromisos',
      'reglas claras',
      'acuerdos y seguimiento',
      'cumplimiento de acuerdos',
    ],
  },
  {
    canonicalName: 'Delegación Efectiva y Empoderamiento',
    cluster: 'delegacion',
    keywords: [
      'delegacion',
      'delegar',
      'empoderamiento',
      'empoderar',
      'soltar el control',
      'soltar tareas',
      'confiar tareas',
      'asignacion de responsabilidades',
      'supervision sin microgestion',
      'autonomia del equipo',
    ],
  },
  {
    canonicalName: 'Inteligencia y Regulación Emocional',
    cluster: 'emocional',
    keywords: [
      'inteligencia emocional',
      'regulacion emocional',
      'autocontrol',
      'manejo del estres',
      'calma bajo presion',
      'contencion emocional',
      'gestion de la frustracion',
      'tolerancia a la frustracion',
      'temperamento',
      'paciencia',
    ],
  },
  {
    canonicalName: 'Resolución Constructiva de Conflictos',
    cluster: 'conflicto',
    keywords: [
      'resolucion de conflictos',
      'manejo de conflictos',
      'gestion de conflictos',
      'mediacion',
      'destrabar tensiones',
      'confrontacion constructiva',
      'conversaciones dificiles',
      'desacuerdos',
      'manejo de diferencias',
    ],
  },
  {
    canonicalName: 'Retroalimentación Basada en Hechos',
    cluster: 'retroalimentacion',
    keywords: [
      'retroalimentacion',
      'feedback',
      'modelo ehi',
      'retroalimentacion constructiva',
      'observaciones basadas en hechos',
      'retroalimentar',
      'retroalimentacion continua',
      'dar retroalimentacion',
    ],
  },
  {
    canonicalName: 'Motivación y Desarrollo de Equipos',
    cluster: 'motivacion',
    keywords: [
      'motivacion',
      'desarrollo de colaboradores',
      'reconocimiento',
      'clima laboral',
      'compromiso del equipo',
      'inspirar al equipo',
      'liderazgo inspiracional',
      'desarrollo de talento',
    ],
  },
  {
    canonicalName: 'Pensamiento Estratégico y Priorización',
    cluster: 'estrategia',
    keywords: [
      'pensamiento estrategico',
      'priorizacion',
      'toma de decisiones',
      'vision global',
      'enfoque operativo',
      'organizacion del trabajo',
      'criterio directivo',
    ],
  },
];

function normalizeText(text: string): string {
  if (!text) return '';
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function toTitleCase(str: string): string {
  const clean = str.trim();
  if (!clean) return '';
  const exceptions = ['y', 'e', 'o', 'u', 'de', 'del', 'en', 'con', 'para', 'a', 'al', 'por'];
  return clean
    .split(' ')
    .filter(Boolean)
    .map((word, index) => {
      const lower = word.toLowerCase();
      if (index > 0 && exceptions.includes(lower)) {
        return lower;
      }
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

function hasWholePhrase(haystack: string, needle: string): boolean {
  if (!haystack || !needle) return false;
  if (haystack === needle) return true;
  return (
    haystack.startsWith(`${needle} `) ||
    haystack.endsWith(` ${needle}`) ||
    haystack.includes(` ${needle} `)
  );
}

function buildCustomClusterKey(normalized: string): string {
  return normalized.slice(0, 48);
}

function mapToCanonicalSkill(rawSkill: string): { canonicalName: string; cluster: string } | null {
  const rawClean = (rawSkill || '').trim();
  if (!rawClean) return null;

  const normalized = normalizeText(rawClean);
  if (
    normalized.length < 3 ||
    normalized === 'ninguna' ||
    normalized === 'ninguna habilidad' ||
    normalized === 'sin habilidad' ||
    normalized === 'n a' ||
    normalized === 'no aplica' ||
    normalized === 'sin evidencia' ||
    normalized === 'por definir' ||
    normalized === 'pendiente' ||
    normalized === 'habilidad 1' ||
    normalized === 'habilidad 2' ||
    normalized === 'habilidad' ||
    normalized === 'habilidades' ||
    isInsufficientEvidenceMessage(rawClean)
  ) {
    return null;
  }

  // 1. Priorizar coincidencia exacta con nombre canónico o keyword exacta
  for (const def of CANONICAL_LEADERSHIP_SKILLS) {
    if (normalized === normalizeText(def.canonicalName)) {
      return { canonicalName: def.canonicalName, cluster: def.cluster };
    }
    for (const kw of def.keywords) {
      if (normalized === normalizeText(kw)) {
        return { canonicalName: def.canonicalName, cluster: def.cluster };
      }
    }
  }

  // 2. Coincidencia por frase completa dentro de la habilidad candidata (sin subcadenas inversas ambiguas)
  const matchedDefs: CanonicalSkillDefinition[] = [];
  for (const def of CANONICAL_LEADERSHIP_SKILLS) {
    const canonicalNorm = normalizeText(def.canonicalName);
    let matched = hasWholePhrase(normalized, canonicalNorm);
    if (!matched) {
      for (const kw of def.keywords) {
        if (hasWholePhrase(normalized, normalizeText(kw))) {
          matched = true;
          break;
        }
      }
    }
    if (matched) {
      matchedDefs.push(def);
    }
  }

  if (matchedDefs.length === 1) {
    return { canonicalName: matchedDefs[0].canonicalName, cluster: matchedDefs[0].cluster };
  }

  return {
    canonicalName: toTitleCase(rawClean),
    cluster: buildCustomClusterKey(normalized),
  };
}

interface Stage2EvidenceContext {
  caseTitle?: string;
  initialChallenge?: string;
  leaderUtterances?: string[];
}

interface Stage34EvidenceContext extends Stage2EvidenceContext {
  leaderAlternatives?: string[];
  chosenAlternative?: string;
  hasStage4LeaderInput?: boolean;
}

interface ConsolidateSkillOptions {
  requireEvidenceInStage2?: boolean;
  stage2EvidenceContext?: Stage2EvidenceContext;
  requireEvidenceInStages34?: boolean;
  stage34EvidenceContext?: Stage34EvidenceContext;
}

const STAGE2_STOPWORDS = new Set([
  'para', 'como', 'pero', 'porque', 'cuando', 'donde', 'sobre', 'entre', 'desde', 'hasta',
  'hacia', 'ante', 'bajo', 'contra', 'segun', 'durante', 'mediante', 'este', 'esta', 'estos',
  'estas', 'ese', 'esa', 'esos', 'esas', 'aquel', 'aquella', 'ello', 'ellos', 'ellas',
  'nosotros', 'ustedes', 'quien', 'quienes', 'cual', 'cuales', 'todo', 'toda', 'todos',
  'todas', 'algo', 'nada', 'mucho', 'poco', 'mas', 'menos', 'muy', 'bien', 'mal', 'aqui',
  'alli', 'ahora', 'antes', 'despues', 'siempre', 'nunca', 'solo', 'sola', 'también', 'tambien',
  'pero', 'sino', 'aunque', 'mientras', 'entonces', 'luego', 'pues', 'tener', 'tiene', 'tienen',
  'tengo', 'tuvo', 'hacer', 'hace', 'hizo', 'hacen', 'hago', 'estar', 'esta', 'estan', 'estoy',
  'estuvo', 'haber', 'habia', 'hubo', 'puede', 'pueden', 'puedo', 'pudo', 'poder', 'debe',
  'deben', 'debo', 'sera', 'fueron', 'siendo', 'sido', 'lider', 'lidacta', 'caso', 'etapa',
  'problema', 'situacion', 'reto', 'habilidad', 'habilidades', 'evidencia', 'relato',
  'menciono', 'comento', 'dijo', 'expreso', 'indico', 'senalo', 'cuenta', 'contar',
  'muestra', 'refleja', 'demuestra', 'necesita', 'requiere', 'fortalecer', 'desarrollar',
  'colaborador', 'colaboradores', 'equipo', 'persona', 'personas', 'area', 'trabajo',
]);

const STAGE2_SEMANTIC_CONCEPT_GROUPS: string[][] = [
  ['miedo', 'temor', 'teme', 'evit', 'incomod', 'confront'],
  ['enoj', 'molest', 'frustr', 'reacc', 'alter', 'impuls', 'calm', 'estres', 'presi'],
  ['habl', 'deci', 'dijo', 'convers', 'call', 'silenc', 'expres', 'comunic', 'plante'],
  ['report', 'entreg', 'tare', 'pendient', 'cumpl', 'plaz', 'fech', 'objetiv'],
  ['tard', 'retras', 'atras', 'demor', 'tiemp', 'puntual', 'horario'],
  ['deleg', 'control', 'asum', 'solt', 'central', 'microgest', 'autonom', 'responsab'],
  ['acuerd', 'regl', 'compromis', 'expectat', 'paut', 'lineamient', 'seguimient'],
  ['conflic', 'discus', 'roce', 'tens', 'desacuerd', 'diferenc', 'pele'],
  ['retroaliment', 'feedback', 'correg', 'observ', 'senalamient', 'desempen'],
  ['motiv', 'desanim', 'apat', 'reconoc', 'desinter', 'compromet', 'clima'],
  ['jefe', 'gerent', 'superv', 'coord', 'analis', 'direct', 'subordin'],
  ['sueld', 'salari', 'aument', 'pago', 'compens', 'tabulador'],
  ['vacacion', 'ausenc', 'falt', 'permis', 'asist', 'disciplin', 'norma', 'politic'],
  ['prioriz', 'decis', 'orden', 'urgenc', 'importan', 'organiz'],
];

function extractStage2ContentTokens(text: string): string[] {
  const norm = normalizeText(text);
  if (!norm) return [];
  return norm
    .split(' ')
    .filter((token) => token.length >= 4 && !STAGE2_STOPWORDS.has(token));
}

function isMetaOrOperationalStage2Text(text: string): boolean {
  const norm = normalizeText(text);
  if (!norm) return true;
  if (/^avanzando a etapa \d+/.test(norm)) return true;
  if (
    /^(si|no|ok|okey|vale|listo|de acuerdo|claro|perfecto|gracias|entendido|va|sale|avancemos|continuemos|siguiente)$/.test(
      norm
    )
  ) {
    return true;
  }
  return false;
}

function isPertinentStage2SkillLabel(rawSkill: string): boolean {
  const rawClean = (rawSkill || '').trim();
  if (!rawClean || rawClean.length > 110) return false;
  const normalized = normalizeText(rawClean);
  const words = normalized.split(' ').filter(Boolean);
  if (words.length === 0 || words.length > 12) return false;
  if (!mapToCanonicalSkill(rawClean)) return false;

  if (
    /^(no se cuenta|falta de evidencia|evidencia insuficiente|no hay evidencia|el lider debe|recomiendo|sugiero)/.test(
      normalized
    )
  ) {
    return false;
  }
  return true;
}

function isValidStage2ObservableEvidence(
  evidenceText: string,
  context?: Stage2EvidenceContext
): boolean {
  const clean = (evidenceText || '').trim();
  if (!clean) return false;
  if (isInsufficientEvidenceMessage(clean)) return false;

  const normEvidence = normalizeText(clean);
  const words = normEvidence.split(' ').filter(Boolean);
  if (normEvidence.length < 10 || words.length < 2) return false;

  if (
    /\b(sin evidencia|no hay evidencia|no existe evidencia|evidencia insuficiente|sin registro|por definir|por confirmar|no especificado|no mencionado|aun no relata|no ha compartido|no aporto datos|no proporciono informacion|sin datos suficientes|solo por el titulo|basado en el titulo|se supone que|es probable que|probablemente|seguramente|quizas)\b/.test(
      normEvidence
    )
  ) {
    return false;
  }

  if (!context) {
    return true;
  }

  if (words.length < 4 && normEvidence.length < 20) {
    return false;
  }

  const rawUtterances = [
    ...(Array.isArray(context.leaderUtterances) ? context.leaderUtterances : []),
    ...(context.initialChallenge ? [context.initialChallenge] : []),
  ]
    .map((u) => (u || '').trim())
    .filter((u) => u.length > 0 && !isMetaOrOperationalStage2Text(u));

  const narrativeTokens = new Set<string>();
  for (const utt of rawUtterances) {
    for (const tok of extractStage2ContentTokens(utt)) {
      narrativeTokens.add(tok);
    }
  }

  if (narrativeTokens.size < 3) {
    return false;
  }

  const normTitle = normalizeText(context.caseTitle || '');
  if (normTitle) {
    if (normEvidence === normTitle) {
      return false;
    }
    const titleTokens = new Set(extractStage2ContentTokens(normTitle));
    const evidenceTokens = extractStage2ContentTokens(clean);
    const evidenceBeyondTitle = evidenceTokens.filter((t) => !titleTokens.has(t));
    if (titleTokens.size >= 2 && normEvidence.includes(normTitle) && evidenceBeyondTitle.length < 2) {
      return false;
    }
    const narrativeBeyondTitle = Array.from(narrativeTokens).filter((t) => !titleTokens.has(t));
    if (titleTokens.size >= 1 && narrativeBeyondTitle.length === 0 && evidenceBeyondTitle.length < 2) {
      return false;
    }
  }

  const evidenceContentTokens = extractStage2ContentTokens(clean);
  if (evidenceContentTokens.length === 0) {
    return false;
  }

  const narrativeList = Array.from(narrativeTokens);
  const hasStemOverlap = evidenceContentTokens.some((evTok) => {
    const evStem = evTok.slice(0, 4);
    return narrativeList.some((narTok) => {
      const narStem = narTok.slice(0, 4);
      return evTok === narTok || evStem === narStem;
    });
  });

  if (hasStemOverlap) {
    return true;
  }

  const hasConceptOverlap = STAGE2_SEMANTIC_CONCEPT_GROUPS.some((group) => {
    const evInGroup = evidenceContentTokens.some((tok) =>
      group.some((prefix) => tok.startsWith(prefix))
    );
    if (!evInGroup) return false;
    return narrativeList.some((tok) => group.some((prefix) => tok.startsWith(prefix)));
  });

  return hasConceptOverlap;
}

function buildStage2EvidenceContext(params: {
  caseTitle?: string;
  initialChallenge?: string;
  history?: any[];
  latestUserMessage?: string;
}): Stage2EvidenceContext {
  const leaderMessages: string[] = [];
  for (const m of Array.isArray(params.history) ? params.history : []) {
    if (!m || typeof m !== 'object') continue;
    const isLeader = m.sender === 'leader' || m.role === 'user';
    if (!isLeader) continue;
    const msgStage = Number(m.stage);
    if (m.stage !== undefined && m.stage !== null && !Number.isNaN(msgStage) && msgStage > 2) {
      continue;
    }
    const text = String(m.text || m.content || '').trim();
    if (text && !isMetaOrOperationalStage2Text(text)) {
      leaderMessages.push(text);
    }
  }
  const latest = (params.latestUserMessage || '').trim();
  if (latest && !isMetaOrOperationalStage2Text(latest)) {
    leaderMessages.push(latest);
  }
  return {
    caseTitle: (params.caseTitle || '').trim() || undefined,
    initialChallenge: (params.initialChallenge || '').trim() || undefined,
    leaderUtterances: leaderMessages,
  };
}

function buildStage2LocalContextRule(params: {
  caseTitle?: string;
  initialChallenge?: string;
  history?: any[];
  latestUserMessage?: string;
  leaderProfile?: any;
  companyContext?: any;
}): string {
  const profileBits = [
    params.leaderProfile?.position ? `Puesto: ${params.leaderProfile.position}` : '',
    params.leaderProfile?.area ? `Área: ${params.leaderProfile.area}` : '',
    typeof params.leaderProfile?.directReports === 'number'
      ? `Personas a cargo: ${params.leaderProfile.directReports}`
      : '',
    params.companyContext?.industry ? `Industria: ${params.companyContext.industry}` : '',
  ]
    .filter(Boolean)
    .join(' | ');

  return `
REGLA LOCAL DE ETAPA 2 (DIAGNÓSTICO DE HABILIDADES CON EVIDENCIA VERIFICABLE):
- Contexto completo del caso actual (NO diagnostiques basándote solo en el último mensaje):
  * Toma el título de referencia (no usar por sí solo como evidencia), el desafío inicial y todos los aportes del líder de Etapa 1 y Etapa 2 directamente del historial de la conversación y del contexto de sesión ya proporcionados.
  * Perfil y contexto laboral (usar únicamente si aporta evidencia relevante al caso): ${profileBits || 'No especificado'}
- Requisitos obligatorios para proponer habilidades en "identifiedSkills":
  1. Cada habilidad DEBE enviarse como objeto { "skill": "...", "evidenceText": "..." } donde "evidenceText" sea una cita breve o paráfrasis fiel de comportamientos, decisiones o dificultades concretas relatadas por el líder en el caso actual (Etapa 1 o Etapa 2).
  2. PROHIBIDO proponer habilidades basadas únicamente en el título del problema, en suposiciones sobre el líder o en conductas no relatadas.
  3. Prioriza uno de los 9 clústeres canónicos cuando haya correspondencia clara; si una competencia válida no corresponde claramente a ninguno, nómbrala con precisión sin forzar un clúster ambiguo. Conserva la distinción entre los 9 clústeres canónicos y las 6 áreas de desarrollo de la Biblioteca Interna.
  4. Si todavía no existe evidencia observable suficiente en el relato del líder, devuelve "identifiedSkills": [], "readyToAdvance": false, "advancePrompt": null, y formula una pregunta concreta para recabar hechos o conductas antes de presentar habilidades como identificadas.`;
}

const STAGE34_CONTEXT_CONCEPT_GROUPS: string[][] = [
  ...STAGE2_SEMANTIC_CONCEPT_GROUPS,
  ['miedo', 'temor', 'teme', 'evit', 'incomod', 'confront', 'friccion', 'tens', 'defensiv', 'roce', 'desacuerd', 'diferenc', 'pele', 'conflic', 'discus'],
  ['enoj', 'molest', 'frustr', 'reacc', 'alter', 'impuls', 'calm', 'estres', 'presi', 'satur', 'desgast', 'sobrecarg', 'pacienc', 'seren', 'emocion'],
  ['habl', 'deci', 'dijo', 'convers', 'call', 'silenc', 'expres', 'comunic', 'plante', 'dialog', 'explic', 'indag', 'pregunt', 'escuch', 'interrump', 'direct', 'tono', 'mensaj', 'corre', 'escrit'],
  ['orden', 'exactament', 'impon', 'imposit', 'ultimatum', 'punitiv', 'amenaz', 'escal', 'exig', 'margen', 'autoritari', 'directriz', 'unilateral'],
  ['report', 'entreg', 'tare', 'pendient', 'cumpl', 'plaz', 'fech', 'objetiv', 'corte', 'bitacor', 'tard', 'retras', 'atras', 'demor', 'tiemp', 'puntual', 'horari'],
  ['deleg', 'control', 'asum', 'solt', 'central', 'microgest', 'autonom', 'responsab', 'haciend', 'absor', 'aprob', 'cubr', 'distribu', 'asign', 'operativ', 'personal'],
  ['acuerd', 'regl', 'compromis', 'expectat', 'paut', 'lineamient', 'seguimient', 'clarid', 'criteri'],
  ['retroaliment', 'feedback', 'correg', 'observ', 'senalamient', 'desempen', 'hecho', 'juici', 'subjetiv', 'critic'],
  ['motiv', 'desanim', 'apat', 'reconoc', 'desinter', 'compromet', 'clima', 'iniciativ', 'entusiasm'],
  ['prioriz', 'decis', 'orden', 'urgenc', 'importan', 'organiz', 'plan', 'alternativ', 'opcion', 'estrateg'],
  ['sueld', 'salari', 'aument', 'pago', 'compens', 'tabulador', 'presupuest', 'bono', 'vacacion', 'ausenc', 'falt', 'permis', 'asist', 'disciplin', 'norma', 'politic', 'corporat', 'estructur', 'proceso', 'sistem', 'extern', 'ajeno', 'rrhh', 'herramient', 'tecnic', 'restricc', 'alcance', 'autoridad', 'sindical', 'laboral'],
];

const STAGE34_SIMULATION_MARKERS = ['simulac', 'ensay', 'practic', 'roleplay', 'ejercic', 'escenari'];

const STAGE34_GENERIC_FILLER_TOKENS = new Set([
  'aplica', 'aplicar', 'corresponde', 'necesaria', 'necesario', 'cambiar', 'quitar', 'eliminar',
  'descartar', 'sustituir', 'reemplazar', 'mejor', 'otra', 'importante', 'general', 'actual',
  'proceso', 'gerente', 'puesto', 'empresa', 'liderazgo', 'competencia', 'aspecto', 'punto',
]);

function hasSpeculativeOrMissingEvidenceMarkers(normText: string): boolean {
  return /\b(sin evidencia|no hay evidencia|no existe evidencia|evidencia insuficiente|sin registro|por definir|por confirmar|no especificado|no mencionado|aun no relata|no ha compartido|no aporto datos|no proporciono informacion|sin datos suficientes|solo por el titulo|basado en el titulo|se supone que|es probable que|probablemente|seguramente|quizas|sin sustento|sin respaldo)\b/.test(
    normText
  );
}

function collectStage34NarrativeTokens(context: Stage34EvidenceContext): Set<string> {
  const rawUtterances = [
    ...(Array.isArray(context.leaderUtterances) ? context.leaderUtterances : []),
    ...(context.initialChallenge ? [context.initialChallenge] : []),
    ...(Array.isArray(context.leaderAlternatives) ? context.leaderAlternatives : []),
    ...(context.chosenAlternative ? [context.chosenAlternative] : []),
  ]
    .map((u) => (u || '').trim())
    .filter((u) => u.length > 0 && !isMetaOrOperationalStage2Text(u));

  const narrativeTokens = new Set<string>();
  for (const utt of rawUtterances) {
    for (const tok of extractStage2ContentTokens(utt)) {
      narrativeTokens.add(tok);
    }
  }
  return narrativeTokens;
}

function failsCaseTitleOnlyCheck(
  cleanText: string,
  normText: string,
  caseTitle: string | undefined,
  narrativeTokens: Set<string>
): boolean {
  const normTitle = normalizeText(caseTitle || '');
  if (!normTitle) return false;
  if (normText === normTitle) return true;

  const titleTokens = new Set(extractStage2ContentTokens(normTitle));
  const textTokens = extractStage2ContentTokens(cleanText);
  const textBeyondTitle = textTokens.filter((t) => !titleTokens.has(t));
  if (titleTokens.size >= 2 && normText.includes(normTitle) && textBeyondTitle.length < 2) {
    return true;
  }
  const narrativeBeyondTitle = Array.from(narrativeTokens).filter((t) => !titleTokens.has(t));
  if (titleTokens.size >= 1 && narrativeBeyondTitle.length === 0 && textBeyondTitle.length < 2) {
    return true;
  }
  return false;
}

function hasContextualSemanticMatch(
  candidateTokens: string[],
  narrativeTokens: Set<string>,
  hasStage4LeaderInput?: boolean
): boolean {
  const substantiveTokens = candidateTokens.filter((t) => !STAGE34_GENERIC_FILLER_TOKENS.has(t));
  if (substantiveTokens.length === 0) return false;

  const narrativeList = Array.from(narrativeTokens);
  const hasStemOverlap = substantiveTokens.some((evTok) => {
    const evStem = evTok.slice(0, 4);
    return narrativeList.some((narTok) => {
      const narStem = narTok.slice(0, 4);
      return evTok === narTok || evStem === narStem;
    });
  });
  if (hasStemOverlap) return true;

  const hasConceptOverlap = STAGE34_CONTEXT_CONCEPT_GROUPS.some((group) => {
    const evInGroup = substantiveTokens.some((tok) =>
      group.some((prefix) => tok.startsWith(prefix))
    );
    if (!evInGroup) return false;
    return narrativeList.some((tok) => group.some((prefix) => tok.startsWith(prefix)));
  });
  if (hasConceptOverlap) return true;

  if (hasStage4LeaderInput && substantiveTokens.length >= 3) {
    const mentionsSimulation = substantiveTokens.some((tok) =>
      STAGE34_SIMULATION_MARKERS.some((prefix) => tok.startsWith(prefix))
    );
    if (mentionsSimulation) return true;
  }

  return false;
}

function isValidStage34ContextualEvidence(
  evidenceText: string,
  context?: Stage34EvidenceContext
): boolean {
  const clean = (evidenceText || '').trim();
  if (!clean) return false;
  if (isInsufficientEvidenceMessage(clean)) return false;

  const normEvidence = normalizeText(clean);
  const words = normEvidence.split(' ').filter(Boolean);
  if (normEvidence.length < 10 || words.length < 2) return false;

  if (hasSpeculativeOrMissingEvidenceMarkers(normEvidence)) {
    return false;
  }

  if (!context) {
    return true;
  }

  if (words.length < 4 && normEvidence.length < 22) {
    return false;
  }

  const narrativeTokens = collectStage34NarrativeTokens(context);
  if (narrativeTokens.size < 3) {
    return false;
  }

  if (failsCaseTitleOnlyCheck(clean, normEvidence, context.caseTitle, narrativeTokens)) {
    return false;
  }

  const evidenceContentTokens = extractStage2ContentTokens(clean);
  if (evidenceContentTokens.length === 0) {
    return false;
  }

  return hasContextualSemanticMatch(
    evidenceContentTokens,
    narrativeTokens,
    context.hasStage4LeaderInput
  );
}

function isValidReconsiderationJustification(
  justificationText: string,
  context?: Stage34EvidenceContext
): boolean {
  const clean = (justificationText || '').trim();
  if (!clean) return false;
  if (isInsufficientEvidenceMessage(clean)) return false;

  const normText = normalizeText(clean);
  const words = normText.split(' ').filter(Boolean);
  if (normText.length < 10 || words.length < 2) return false;

  if (hasSpeculativeOrMissingEvidenceMarkers(normText)) {
    return false;
  }

  const substantiveWithoutFiller = extractStage2ContentTokens(clean).filter(
    (t) => !STAGE34_GENERIC_FILLER_TOKENS.has(t)
  );
  if (substantiveWithoutFiller.length < 2) {
    return false;
  }

  if (!context) {
    return true;
  }

  if (words.length < 4 && normText.length < 22) {
    return false;
  }

  const narrativeTokens = collectStage34NarrativeTokens(context);
  if (narrativeTokens.size < 3) {
    return false;
  }

  if (failsCaseTitleOnlyCheck(clean, normText, context.caseTitle, narrativeTokens)) {
    return false;
  }

  const contentTokens = extractStage2ContentTokens(clean);
  if (contentTokens.length === 0) {
    return false;
  }

  return hasContextualSemanticMatch(
    contentTokens,
    narrativeTokens,
    context.hasStage4LeaderInput
  );
}

function buildStage34EvidenceContext(params: {
  caseTitle?: string;
  initialChallenge?: string;
  history?: any[];
  latestUserMessage?: string;
  leaderAlternatives?: string[];
  chosenAlternative?: string | null;
  currentStage?: number;
}): Stage34EvidenceContext {
  const leaderMessages: string[] = [];
  let hasStage4LeaderInput = false;

  for (const m of Array.isArray(params.history) ? params.history : []) {
    if (!m || typeof m !== 'object') continue;
    const isLeader = m.sender === 'leader' || m.role === 'user';
    if (!isLeader) continue;
    const msgStage = Number(m.stage);
    if (m.stage !== undefined && m.stage !== null && !Number.isNaN(msgStage) && msgStage > 4) {
      continue;
    }
    const text = String(m.text || m.content || '').trim();
    if (text && !isMetaOrOperationalStage2Text(text)) {
      leaderMessages.push(text);
      if (msgStage === 4) {
        hasStage4LeaderInput = true;
      }
    }
  }

  const latest = (params.latestUserMessage || '').trim();
  if (latest && !isMetaOrOperationalStage2Text(latest)) {
    leaderMessages.push(latest);
    if (params.currentStage === 4) {
      hasStage4LeaderInput = true;
    }
  }

  const cleanAlternatives = Array.isArray(params.leaderAlternatives)
    ? params.leaderAlternatives
        .filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
        .map((a) => a.trim())
    : [];

  return {
    caseTitle: (params.caseTitle || '').trim() || undefined,
    initialChallenge: (params.initialChallenge || '').trim() || undefined,
    leaderUtterances: leaderMessages,
    leaderAlternatives: cleanAlternatives.length > 0 ? cleanAlternatives : undefined,
    chosenAlternative:
      typeof params.chosenAlternative === 'string' && params.chosenAlternative.trim()
        ? params.chosenAlternative.trim()
        : undefined,
    hasStage4LeaderInput,
  };
}

function buildStage3LocalContextRule(params: {
  existingSkills?: string[];
}): string {
  const activeList =
    Array.isArray(params.existingSkills) && params.existingSkills.length > 0
      ? params.existingSkills.join(', ')
      : 'Ninguna habilidad vigente registrada aún';

  return `
REGLA LOCAL DE ETAPA 3 (RECONOCIMIENTO DE DECISIONES):
- Si en el último mensaje el líder elige o confirma explícitamente una alternativa o camino de acción (ej. "me quedo con...", "elijo...", "vamos con...", "prefiero...", "haré esa") sin expresar dudas activas ni pedir comparación:
  * Reconoce y confirma explícitamente la alternativa elegida.
  * Está PROHIBIDO seguir comparando ventajas y desventajas después de una decisión firme.
  * Está PROHIBIDO proponer alternativas adicionales cuando el líder ya eligió.
  * Habilita el avance ("readyToAdvance": true y "advancePrompt" breve invitando a Etapa 4 opcional o Etapa 5).
- PROHIBIDO iniciar o desarrollar simulaciones, ensayos conversacionales o roleplay dentro de la Etapa 3 (no asumas el papel de un colaborador ni empieces la práctica en este turno); esas prácticas corresponden EXCLUSIVAMENTE a la Etapa 4.
- Si el líder ya eligió una alternativa y expresa interés en practicar o ensayar la conversación (ej. "sí quiero practicar", "me gustaría ensayarlo", "practiquemos"), sin expresar dudas activas ni pedir detenerse o profundizar:
  * Reconoce su decisión y explícale brevemente que la práctica se realizará en la Etapa 4.
  * Invítalo a avanzar a la Etapa 4 SIN iniciar el ensayo en este mismo turno.
  * Devuelve "readyToAdvance": true y un "advancePrompt" breve invitando a continuar a Etapa 4 (ej. "Avanzar a Etapa 4 para practicar la conversación").
- Si el líder todavía expresa dudas activas, quiere explorar otras alternativas, pregunta por consecuencias sin elegir o solicita detenerse o profundizar antes de avanzar, acompaña su análisis manteniendo "readyToAdvance": false y "advancePrompt": null.
- Contraste y trazabilidad de habilidades en Etapa 3:
  * Contrasta las habilidades vigentes (${activeList}) con la nueva información, alternativas o aclaraciones del líder.
  * No propongas habilidades nuevas sin evidencia suficiente vinculada al desafío y al historial del caso (envía objetos { "skill": "...", "evidenceText": "..." }).
  * Si la nueva información justifica descartar, precisar/sustituir o recuperar una habilidad previa (incluida una personalizada), usa "skillsReconsideration" con "discard", "replace" o "reactivate" (para "reactivate", incluye "evidence" con la justificación explícita y "newEvidenceText" con la nueva evidencia), siempre con respaldo contextual real.`;
}

function buildStage4LocalContextRule(params: {
  existingSkills?: string[];
  isPracticeMode?: boolean;
}): string {
  const activeList =
    Array.isArray(params.existingSkills) && params.existingSkills.length > 0
      ? params.existingSkills.join(', ')
      : 'Ninguna habilidad vigente registrada aún';

  return `
REGLA LOCAL DE ETAPA 4 (PRÁCTICA OPCIONAL Y EVIDENCIA EN SIMULACIÓN):
- Habilidades vigentes previas a contrastar: ${activeList}${params.isPracticeMode ? ' (sesión en modo práctica/roleplay)' : ''}.
- Distingue con claridad las conductas observadas durante la simulación práctica (se registran como evidencia de simulación) frente a los hechos relatados de la experiencia real del líder.
- En el rol de interlocutor y en tu retroalimentación posterior a la simulación, representa y describe emociones o respuestas difíciles (ansiedad, resistencia, frustración, inconformidad, preocupación, molestia o dificultad para aceptar una indicación) fielmente al escenario planteado, sin atribuir intenciones ni etiquetarlas automáticamente como «reclamo», «reproche» o «confrontación» salvo que exista una reclamación o confrontación explícita; ayuda al líder a reconocer qué ocurrió, cómo respondió y qué ajustar con claridad, firmeza y respeto.
- Si el líder participa en el ejercicio práctico, utiliza sus intervenciones reales para confirmar, precisar, descartar o sustituir habilidades con respaldo concreto en "identifiedSkills" ({ "skill": "...", "evidenceText": "..." }) o en "skillsReconsideration" ("discard", "replace" o "reactivate" con "evidence" y "newEvidenceText").
- PROHIBIDO inventar habilidades para completar el diagnóstico cuando falte evidencia suficiente, y PROHIBIDO reemplazar el criterio del líder o decidir por él.
- Si el líder omite la práctica o no realiza simulación, conserva intactas las habilidades previas sin inventar evidencia ni descartes.`;
}

export function buildFeedbackLanguageLocalRule(): string {
  return `
REGLA LOCAL DE LENGUAJE DE RETROALIMENTACIÓN Y RECONOCIMIENTO (OBLIGATORIA EN CONVERSACIÓN Y REPORTE FINAL):
- Reconoce avances, decisiones, reflexiones y conductas concretas únicamente cuando exista evidencia real en la conversación; explica brevemente qué hizo o identificó el líder y por qué resulta relevante para el desafío que está trabajando.
- Evita elogios vacíos, superlativos y aprobaciones automáticas ("excelente", "brillante", "perfecto", "muy bien") cuando no aporten información concreta.
- Evita atribuciones generales de personalidad o carácter ("gran madurez", "mucha valentía", "gran temple", "liderazgo maduro") que no estén sustentadas en conductas observables de la sesión.
- Diferencia con claridad la validación emocional legítima (acompañar carga, duda, frustración o preocupación sin juzgar) de la evaluación positiva del líder o de sus decisiones.
- No fuerces reconocimientos en cada intervención: si aún no hay evidencia suficiente, continúa de forma natural mediante escucha activa, reflexión o preguntas pertinentes.
- Mantén siempre un tono humano, cálido, cercano, respetuoso y natural; nunca vuelvas la mentoría fría, mecánica ni excesivamente formal.
- Distingue con precisión entre una intención, una decisión elegida, una acción diseñada, una acción programada (con fecha) y una acción efectivamente ejecutada.
- Precisión descriptiva (hechos vs. emoción vs. interpretación): describe únicamente lo que observas o lo que el líder relata, sin atribuir intenciones, actitudes o comportamientos que no estén sustentados por la información disponible. Distingue entre lo que la persona expresa explícitamente, la conducta observable, la emoción que manifiesta (ansiedad, frustración, preocupación, molestia, resistencia o inconformidad) y la interpretación que el líder o tú hacen de esa conducta; nunca conviertas automáticamente una emoción o reacción difícil en una intención de confrontación.
- Uso contextualizado de «reclamo», «reproche», «regaño», «confrontación» y «llamado de atención»: utiliza estos términos únicamente cuando el contexto real lo justifique (por ejemplo, si un colaborador expresa una queja o reclamación explícita, puede describirse como reclamo). Si manifiesta ansiedad, frustración, resistencia, preocupación, molestia o inconformidad sin reclamación explícita, descríbela según esa emoción o conducta observable sin etiquetarla como reclamo ni confrontación. Si el líder utiliza alguna de estas palabras para describir una situación, explora su percepción y los hechos antes de asumir esa interpretación como un hecho confirmado.
- Simulaciones de Etapa 4: al representar colaboradores con emociones o posturas difíciles (ansiedad, resistencia, frustración, inconformidad, preocupación o molestia) y al dar retroalimentación posterior, mantén fidelidad al escenario sin introducir etiquetas o intenciones ajenas (evita fórmulas como "frente a un reclamo más ansioso" si no hubo reclamo explícito; prefiere descripciones observables como "frente a una respuesta con mayor ansiedad y resistencia") y orienta al líder a revisar qué ocurrió, cómo respondió y qué podría mejorar.
- Conversaciones de retroalimentación y alineación: al preparar conversaciones difíciles con colaboradores, favorece expresiones como "conversación de retroalimentación", "diálogo de alineación", "conversación para comprender lo ocurrido", "abordar los hechos con claridad y respeto" y "definir acuerdos claros", evitando presentarlas automáticamente como confrontación o acción punitiva, sin suavizar problemas ni restar responsabilidad: impulsa claridad, firmeza, respeto y orientación a soluciones.`;
}

function hasPositiveNonNegatedMatch(text: string, pattern: RegExp): boolean {
  const globalPattern = new RegExp(
    pattern.source,
    pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
  );
  let match: RegExpExecArray | null;
  while ((match = globalPattern.exec(text)) !== null) {
    const prefix = text.slice(Math.max(0, match.index - 28), match.index).toLowerCase();
    const isNegated =
      /(?:sin|no\s+hubo|no\s+es|no\s+fue|no\s+hay|no\s+existe|evit(?:ar|ando)|ni)\s+(?:un|una|ning[uú]n|ninguna|el|la|los|las)?\s*$/i.test(
        prefix
      );
    if (!isNegated) return true;
  }
  return false;
}

export function buildStage4PracticeFallbackReply(params: {
  leaderName: string;
  userMessage?: string;
  conversationHistory?: Array<{
    sender?: string;
    role?: string;
    stage?: number | string;
    text?: string;
    content?: string;
  }>;
  sessionData?: {
    initialChallenge?: string;
    chosenAlternative?: string;
  } | null;
  isPracticeMode?: boolean;
}): {
  replyText: string;
  scenarioType:
    | 'invitation'
    | 'explicit_claim'
    | 'resistance'
    | 'anxiety'
    | 'inconformity'
    | 'feedback_alignment';
} {
  const leaderName = (params.leaderName || 'Líder').trim() || 'Líder';
  const currentMsg = (params.userMessage || '').trim();
  const historyTexts = Array.isArray(params.conversationHistory)
    ? params.conversationHistory
        .slice(-6)
        .map((m) => String(m?.text || m?.content || '').trim())
        .filter(Boolean)
    : [];
  const combinedContext = [
    params.sessionData?.initialChallenge || '',
    params.sessionData?.chosenAlternative || '',
    ...historyTexts,
    currentMsg,
  ]
    .filter(Boolean)
    .join(' ');

  const isPracticeTurn =
    Boolean(params.isPracticeMode) ||
    (!/^\[avanzando a etapa 4\]$/i.test(currentMsg) &&
      currentMsg.length > 0 &&
      /(?:hola|quiero practicar|simular|ensayar|ensayo|buen d[ií]a|te ped[ií] esta reuni[oó]n|conversemos|gracias por)/i.test(
        combinedContext
      ));

  if (!isPracticeTurn) {
    return {
      scenarioType: 'invitation',
      replyText: `Hagamos el ensayo de la conversación de retroalimentación o diálogo de alineación. Imagina que soy la otra persona involucrada: ¿cómo abrirías el diálogo para abordar los hechos con claridad y respeto, y avanzar hacia acuerdos claros? Te leo o escucho para darte retroalimentación.`,
    };
  }

  const hasExplicitClaim = hasPositiveNonNegatedMatch(
    combinedContext,
    /\b(?:reclamo|reclam[oó]|reclamando|reclamaci[oó]n|queja\s+expl[ií]cita|queja\s+formal|reclam[oó]\s+directamente)\b/i
  );
  const hasResistance = hasPositiveNonNegatedMatch(
    combinedContext,
    /\b(?:resisten(?:cia|te)|se\s+resiste|postura\s+defensiva|cuesta\s+aceptar|duda\s+en\s+cambiar|se\s+niega|oposici[oó]n\s+al\s+cambio)\b/i
  );
  const hasAnxiety = hasPositiveNonNegatedMatch(
    combinedContext,
    /\b(?:ansios[oa]?|ansiedad|nervios[oa]?|nerviosismo|inquiet[oa]|angusti|preocupad[oa]|preocupaci[oó]n|abruman?|mucha\s+presi[oó]n)\b/i
  );
  const hasInconformity = hasPositiveNonNegatedMatch(
    combinedContext,
    /\b(?:inconform[ei]|inconformidad|desacuerdo|molest[oa]|molestia|no\s+est[aá]\s+de\s+acuerdo|descontento)\b/i
  );

  if (hasExplicitClaim) {
    return {
      scenarioType: 'explicit_claim',
      replyText: `[En personaje]: "Hola ${leaderName}, te expreso directamente mi reclamo porque considero que este ajuste se aplicó sin avisarnos con tiempo y nos afectó en el turno..."\n\n[Retroalimentación de Lidacta]: Ante este reclamo explícito que plantea la persona, sostuviste el espacio sin ponerte a la defensiva. Reconoce puntualmente qué originó su queja antes de explicar el criterio operativo; luego aborda los hechos con claridad y respeto para definir acuerdos claros. ¿Cómo responderías en el siguiente turno?`,
    };
  }

  if (hasResistance) {
    return {
      scenarioType: 'resistance',
      replyText: `[En personaje]: "Hola ${leaderName}, gracias por llamarme. La verdad tengo reservas con este cambio; así como veníamos trabajando nos funcionaba y me cuesta ver por qué ajustarlo ahora..."\n\n[Retroalimentación de Lidacta]: En esta ronda respondiste frente a una postura con resistencia y cautela. Distingue lo que la persona expresa de las intenciones que podrías inferir: valida brevemente su inquietud sobre el cambio, evita frases absolutistas y mantén firmeza al abordar los hechos con claridad y respeto para definir acuerdos claros. ¿Cómo ajustarías tu siguiente intervención?`,
    };
  }

  if (hasAnxiety) {
    return {
      scenarioType: 'anxiety',
      replyText: `[En personaje]: "Hola ${leaderName}, gracias por el espacio. Honestamente me siento nervioso y con mucha presión esta semana porque temo equivocarme con las nuevas prioridades..."\n\n[Retroalimentación de Lidacta]: En esta ronda dialogaste frente a una respuesta con ansiedad y preocupación por la carga. Mantener un tono sereno ayuda a bajar la tensión sin perder rumbo: confirma qué punto específico le genera inquietud, aborda los hechos con claridad y respeto y acuerda un primer paso verificable. ¿Cómo le responderías ahora?`,
    };
  }

  if (hasInconformity) {
    return {
      scenarioType: 'inconformity',
      replyText: `[En personaje]: "Te soy franco, ${leaderName}: quedé inconforme con cómo se distribuyó esta carga porque siento que no se consideró lo que ya teníamos pendiente en el área..."\n\n[Retroalimentación de Lidacta]: En este ensayo la persona expresó su inconformidad de manera directa. Para conducir esta conversación para comprender lo ocurrido y este diálogo de alineación, explora qué parte concreta genera su desacuerdo, aborda los hechos con claridad y respeto y cierra buscando definir acuerdos claros. ¿Cuál sería tu siguiente respuesta?`,
    };
  }

  return {
    scenarioType: 'feedback_alignment',
    replyText: `[En personaje]: "Hola ${leaderName}, gracias por llamarme. Honestamente he sentido que el ritmo de trabajo ha sido pesado y no me quedaba claro qué era lo prioritario esta semana..."\n\n[Retroalimentación de Lidacta]: En esta conversación de retroalimentación y diálogo de alineación planteaste un inicio claro. Mantén la firmeza y el respeto al abordar los hechos concretos —cuidando evitar frases absolutistas como "nunca" o "siempre"—, pregunta cómo percibe la situación la otra persona y orienta el cierre a definir acuerdos claros. ¿Cómo le responderías ahora?`,
  };
}

interface SkillReconsiderationDirective {
  discard?: Array<{
    skill: string;
    evidence: string;
  }>;
  replace?: Array<{
    from: string;
    to: string;
    evidence: string;
    newEvidenceText?: string;
    evidenceText?: string;
  }>;
  reactivate?: Array<{
    skill: string;
    evidence: string;
    newEvidenceText?: string;
    evidenceText?: string;
  }>;
}

const SKILL_EVIDENCE_STAGES = new Set([2, 3, 4]);

const INSUFFICIENT_EVIDENCE_MESSAGE =
  'No se cuenta con evidencia suficiente en este proceso para identificar habilidades específicas por fortalecer.';

const INSUFFICIENT_STRENGTHS_MESSAGE =
  'No se cuenta con evidencia suficiente en este proceso para identificar fortalezas observables específicas.';

function isInsufficientEvidenceMessage(text: string): boolean {
  if (typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  return (
    trimmed === INSUFFICIENT_EVIDENCE_MESSAGE ||
    normalizeText(trimmed) === normalizeText(INSUFFICIENT_EVIDENCE_MESSAGE)
  );
}

function sanitizeDetectedStrengths(rawStrengths: any): string[] {
  if (!Array.isArray(rawStrengths)) return [];
  return rawStrengths
    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    .map((s) => s.trim())
    .filter((s) => s !== INSUFFICIENT_STRENGTHS_MESSAGE)
    .slice(0, 4);
}

export interface Stage7StrengthCalibrationContext {
  skillEntries?: LeadershipSkillEntry[] | null;
  identifiedSkills?: string[] | null;
  stageTwoSkills?: string[] | null;
  conversationHistory?: Array<{
    sender?: string;
    role?: string;
    stage?: number | string;
    text?: string;
    content?: string;
  }> | null;
  actionPlan?: {
    what?: string;
    when?: string;
    withWhom?: string;
    how?: string;
    careReminders?: string;
    isCompleted?: boolean;
  } | null;
  chosenAlternative?: string | null;
  actionPlanExecutionStatus?: string | null;
  learnings?: {
    whatHappened?: string;
    whatWorked?: string;
    whatDidnt?: string;
    insights?: string;
    futureAdjustments?: string;
  } | null;
  isPracticeMode?: boolean;
}

interface ActiveSkillMatcher {
  cluster: string;
  canonicalNorm: string;
  phrases: string[];
  customTokens: string[];
}

const STRENGTH_GENERIC_SKILL_TOKENS = new Set([
  'habilidad', 'habilidades', 'competencia', 'competencias', 'capacidad', 'capacidades',
  'gestion', 'manejo', 'desarrollo', 'liderazgo', 'efectiva', 'efectivo', 'constructiva',
  'constructivo', 'basada', 'hechos', 'equipo', 'equipos', 'persona', 'personas',
  'clarificacion', 'empatica', 'empatico', 'activa', 'activo', 'estrategico', 'estrategica',
  'profesional', 'laboral', 'directivo', 'directiva',
]);

const STRENGTH_PROCESS_TRIVIAL_LEARNINGS = new Set([
  'aun no lo se', 'todavia no lo se', 'no lo se', 'no se', 'aun no', 'todavia no',
  'pendiente', 'ninguno', 'ninguna', 'nada', 'n a', 'na', 'no aplica', 'sin ejecucion',
  'sin comentarios', 'sin observaciones',
]);

function capitalizeSpanishSentence(text: string): string {
  const clean = text.trim();
  if (!clean) return '';
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function buildActiveSkillMatchers(context?: Stage7StrengthCalibrationContext): ActiveSkillMatcher[] {
  if (!context) return [];
  const rawNames: string[] = [];
  const seen = new Set<string>();

  const pushSkillName = (name: unknown) => {
    if (typeof name !== 'string') return;
    const trimmed = name.trim();
    if (!trimmed || isInsufficientEvidenceMessage(trimmed)) return;
    const beforeEvidence = trimmed.split(/\s+[—-]\s+(?:Evidencia|Habilidad previamente)/i)[0].trim();
    if (!beforeEvidence || isInsufficientEvidenceMessage(beforeEvidence)) return;
    const key = normalizeText(beforeEvidence);
    if (!key || seen.has(key)) return;
    seen.add(key);
    rawNames.push(beforeEvidence);
  };

  if (Array.isArray(context.skillEntries) && context.skillEntries.length > 0) {
    for (const entry of getActiveSkillEntries(context.skillEntries)) {
      pushSkillName(entry.skill);
    }
  } else if (Array.isArray(context.identifiedSkills)) {
    for (const s of context.identifiedSkills) {
      pushSkillName(s);
    }
  }

  if (Array.isArray(context.stageTwoSkills)) {
    for (const s of context.stageTwoSkills) {
      pushSkillName(s);
    }
  }

  const matchers: ActiveSkillMatcher[] = [];
  for (const name of rawNames) {
    const mapped = mapToCanonicalSkill(name);
    const canonicalNorm = mapped ? normalizeText(mapped.canonicalName) : normalizeText(name);
    const canonicalDef = mapped
      ? CANONICAL_LEADERSHIP_SKILLS.find((d) => d.cluster === mapped.cluster)
      : undefined;

    const phrases = canonicalDef
      ? [normalizeText(canonicalDef.canonicalName), ...canonicalDef.keywords.map(normalizeText)]
      : [canonicalNorm];

    const customTokens = canonicalNorm
      .split(' ')
      .filter((t) => t.length >= 4 && !STAGE2_STOPWORDS.has(t) && !STRENGTH_GENERIC_SKILL_TOKENS.has(t));

    matchers.push({
      cluster: mapped ? mapped.cluster : canonicalNorm,
      canonicalNorm,
      phrases: Array.from(new Set(phrases.filter(Boolean))),
      customTokens,
    });
  }

  return matchers;
}

function matchesAnyActiveSkill(normStrength: string, matchers: ActiveSkillMatcher[]): boolean {
  if (!normStrength || matchers.length === 0) return false;

  for (const matcher of matchers) {
    if (matcher.phrases.some((phrase) => hasWholePhrase(normStrength, phrase))) {
      return true;
    }

    if (matcher.customTokens.length > 0) {
      const strengthTokens = new Set(normStrength.split(' ').filter(Boolean));
      const matchedTokens = matcher.customTokens.filter((tok) => strengthTokens.has(tok));
      const threshold = matcher.customTokens.length === 1 ? 1 : 2;
      if (matchedTokens.length >= threshold) {
        return true;
      }
    }
  }

  return false;
}

function hasMasteryOrConsolidationClaim(norm: string): boolean {
  return (
    /\b(?:dominio\s+(?:consolidado|pleno|solido|completo|total|sobresaliente|demostrado|efectivo|alto|profesional)|pleno\s+dominio|solido\s+dominio|alto\s+dominio|maestria(?:\s+(?:demostrada|consolidada|profesional))?|experto\s+en|experta\s+en)\b/.test(
      norm
    ) ||
    /\b(?:habilidad|competencia|capacidad|destreza)\s+(?:plenamente\s+|totalmente\s+|ya\s+)?(?:consolidada|dominada|desarrollada|madura)\b/.test(
      norm
    ) ||
    /\b(?:ya\s+domina|domina\s+(?:plenamente|con\s+soltura|por\s+completo|sin\s+dificultad)|manejo\s+(?:sobresaliente|experto|pleno|consolidado)|nivel\s+(?:experto|maestria|sobresaliente))\b/.test(
      norm
    ) ||
    /\b(?:capacidad\s+permanente|practica\s+permanente|habito\s+(?:plenamente\s+)?consolidado|de\s+forma\s+permanente|en\s+todo\s+momento\s+en\s+(?:su\s+)?(?:piso|trabajo|area|equipo)|desempeno\s+(?:sobresaliente|ejemplar)\s+consolidado|liderazgo\s+plenamente\s+consolidado)\b/.test(
      norm
    ) ||
    /\b(?:excelente|sobresaliente|solida|plena)\s+(?:capacidad|habilidad|competencia|manejo|gestion|destreza)\s+consolidada\b/.test(
      norm
    )
  );
}

function hasDirectTraitPraiseWithoutProcess(norm: string): boolean {
  if (
    /\b(?:excelente|sobresaliente|solida|alta|gran|notable|impecable|ejemplar|extraordinaria|fuerte|buena|brillante|admirable)\s+(?:capacidad|habilidad|competencia|manejo|gestion|destreza|comunicacion|delegacion|escucha|retroalimentacion|inteligencia|regulacion|motivacion|resolucion)\b/.test(
      norm
    )
  ) {
    return true;
  }

  return /^(?:comunicacion\s+asertiva|delegacion\s+efectiva|escucha\s+activa|inteligencia\s+emocional|regulacion\s+emocional|retroalimentacion\s+(?:basada\s+en\s+hechos|constructiva)|resolucion\s+(?:constructiva\s+)?de\s+conflictos|gestion\s+de\s+acuerdos|motivacion\s+y\s+desarrollo|pensamiento\s+estrategico)\b/.test(
    norm
  );
}

function hasPersonalTraitAttributionOrValuePraise(norm: string): boolean {
  if (
    /\b(?:excelente|brillante|perfect[ao]|extraordinari[ao]|admirable|ejemplar|notable|sobresaliente|impecable|magnific[ao]|fantastic[ao]|grandios[ao]|buen[ao]?)\s+(?:decision|eleccion|respuesta|intervencion|postura|actitud|lider|liderazgo|criterio|propuesta|accion|manejo|gestion|capacidad|habilidad|nivel)\b/.test(
      norm
    )
  ) {
    return true;
  }

  if (
    /\b(?:decision|eleccion|respuesta|postura|actitud|criterio)\s+(?:excelente|brillante|perfect[ao]|acertad[ao]|ejemplar|sobresaliente|valiente|madur[ao]|inteligente|extraordinari[ao])\b/.test(
      norm
    )
  ) {
    return true;
  }

  if (
    /\b(?:gran|mucha|enorme|alta|notable|ejemplar|admirable|extraordinaria|buena|solida)\s+(?:madurez|valentia|temple|caracter|criterio|determinacion|entereza|firmeza|serenidad|sabiduria|claridad|apertura|honestidad|autoconciencia)\b/.test(
      norm
    )
  ) {
    return true;
  }

  if (
    /\b(?:demuestra|demostro|muestra|mostro|evidencia|refleja|tiene|posee)\s+(?:una?\s+)?(?:gran\s+|mucha\s+|enorme\s+|alta\s+|notable\s+|admirable\s+|extraordinaria\s+)?(?:madurez|valentia|temple|caracter|liderazgo\s+maduro|capacidad\s+innata|criterio\s+excepcional|decision\s+brillante)\b/.test(
      norm
    )
  ) {
    return true;
  }

  if (
    /\bliderazgo\s+(?:maduro|ejemplar|extraordinario|brillante|sobresaliente|impecable)\b/.test(norm) ||
    /\b(?:un|una)\s+(?:gran|excelente|extraordinari[ao]|brillante|ejemplar)\s+lider\b/.test(norm) ||
    /\bmadurez\s+(?:reflexiva|emocional|personal|profesional|directiva|de\s+liderazgo)\b/.test(norm)
  ) {
    return true;
  }

  return /^(?:excelente|brillante|perfecto|muy\s+bien|bien\s+hecho|felicidades|es\s+una\s+excelente|fue\s+una\s+excelente)\b/.test(
    norm
  );
}

function hasConcreteBehavioralAction(norm: string): boolean {
  return /\b(?:reconocio|reconocer|identifico|identificar|distinguio|distinguir|separo|separar|diferencio|diferenciar|pauso|pausar|preparo|preparar|estructuro|estructurar|formulo|formular|propuso|proponer|pidio|pedir|escucho|escuchar|expuso|exponer|expreso|expresar|planteo|plantear|cuestiono|cuestionar|aclaro|aclarar|acepto|aceptar|corrigio|corregir|ajusto|ajustar|reprogramo|reprogramar|definio|definir|delimito|delimitar|diseno|disenar|acordo|acordar|asumio|asumir|solicito|solicitar|recibio|recibir|comunico|comunicar|ensayo|ensayar|practico|practicar|senalo|senalizar|explico|explicar|documento|documentar|trato|tratar|abordo|abordar|priorizo|priorizar|reviso|revisar|verifico|verificar|confirmo|confirmar|dialogo|dialogar|converso|conversar|pregunto|preguntar|indago|indagar|postergo|postergar|evito|evitar|intervino|intervenir|respondio|responder|organizo|organizar|establecio|establecer|concreto|concretar|cumplio|cumplir|aplic[oa]r?|sostuvo|sostener|mantuvo|mantener|escuchando|pidiendo|exponiendo|reconociendo|preguntando|validando|proponiendo|autoanalisis|habitos\s+propios)\b/.test(
    norm
  );
}

function isIsolatedAbstractNounStrength(norm: string): boolean {
  const hasAbstractQualityNoun = /\b(?:apertura|honestidad|autoconciencia|autocritica|disposicion|iniciativa|preparacion|transparencia|humildad|empatia|sensibilidad|respeto|serenidad|temple|madurez|valentia|caracter|criterio|claridad|compromiso)\b/.test(
    norm
  );
  if (!hasAbstractQualityNoun) return false;
  return !hasConcreteBehavioralAction(norm);
}

function hasObservableProcessBehavior(norm: string): boolean {
  return hasConcreteBehavioralAction(norm);
}

function isExplicitlyScopedToSimulation(norm: string): boolean {
  return /\b(?:en\s+(?:la\s+)?simulacion|durante\s+(?:la\s+)?simulacion|en\s+el\s+(?:ensayo|roleplay|role\s+play|ejercicio(?:\s+practico)?|escenario\s+de\s+practica)|durante\s+(?:la\s+practica|el\s+ensayo|el\s+ejercicio|el\s+roleplay)|en\s+la\s+practica\s+(?:guiada|de\s+etapa\s+4|simulada))\b/.test(
    norm
  );
}

function claimsGeneralizedPermanence(norm: string): boolean {
  return (
    /\b(?:habitualmente|cotidianamente|consistentemente|permanentemente|en\s+todas\s+sus\s+interacciones(?:\s+laborales)?|en\s+todo\s+momento|capacidad\s+permanente|habito\s+consolidado|de\s+forma\s+permanente)\b/.test(
      norm
    ) ||
    /\b(?:siempre\s+(?:aplica|demuestra|escucha|delega|retroalimenta|regula|comunica)|de\s+manera\s+(?:habitual|cotidiana|consistente|sistematica|permanente)\s+(?:en\s+(?:su\s+)?(?:trabajo|equipo|area|piso)|aplica|demuestra|implementa))\b/.test(
      norm
    )
  );
}

function claimsWorkplacePerformance(norm: string): boolean {
  return (
    /\b(?:en\s+(?:su|el)\s+trabajo(?:\s+(?:diario|cotidiano|habitual))?|en\s+piso|en\s+(?:su|la)\s+(?:operacion|area|planta)\s+(?:diaria|cotidiana)|en\s+el\s+dia\s+a\s+dia)\b/.test(
      norm
    ) ||
    /\b(?:desempeno\s+(?:habitual|diario|cotidiano|solido\s+en\s+(?:el\s+)?(?:trabajo|piso)|demostrado\s+en\s+(?:el\s+)?(?:trabajo|piso)|en\s+el\s+puesto)|aplica\s+.{0,40}\b(?:en\s+su\s+trabajo|habitualmente)|ya\s+(?:implementa|aplica)\s+.{0,30}\ben\s+su\s+(?:area|trabajo|piso))\b/.test(
      norm
    )
  );
}

function claimsStrengthExecutionOrResults(norm: string): boolean {
  if (isExplicitlyScopedToSimulation(norm)) return false;
  if (
    /\b(?:pendiente|no\s+(?:se\s+)?(?:ha\s+)?ejecut\w*|sin\s+ejecut\w*|antes\s+de\s+(?:conversar|actuar|ejecutar)|por\s+ejecut\w*|para\s+ejecut\w*|al\s+disenar|diseno\s+de|diseno\s+un)\b/.test(
      norm
    )
  ) {
    return false;
  }

  return (
    /\b(?:ya\s+(?:se\s+)?(?:ejecuto|realizo|implemento|cumplio|efectuo|concreto|llevo\s+a\s+cabo)|(?:accion|reunion|plan|conversacion)\s+(?:ya\s+)?(?:ejecutad[ao]|completad[ao]|implementad[ao]|concluid[ao]|realizad[ao]))\b/.test(
      norm
    ) ||
    /\b(?:ejecuto|implemento|llevo\s+a\s+cabo|concreto|cumplio|aplico)\s+(?:con\s+exito|exitosamente|eficazmente|en\s+(?:campo|piso|su\s+area)|el\s+plan|la\s+accion|la\s+reunion|la\s+conversacion|el\s+acuerdo)\b/.test(
      norm
    ) ||
    /\b(?:logro\s+(?:mejorar|resultados|que\s+(?:el\s+)?equipo|cambios\s+en)|obtuvo\s+resultados(?:\s+positivos|\s+favorables)?|al\s+aplicar\s+(?:su|el)\s+plan|tras\s+(?:ejecutar|aplicar|implementar)\s+(?:el\s+plan|la\s+accion|la\s+reunion)|sostuvo\s+(?:con\s+exito\s+)?la\s+(?:reunion|conversacion|charla).{0,35}\b(?:logrando|obteniendo|con\s+resultados))\b/.test(
      norm
    )
  );
}

function extractObservableBehaviorWithoutMastery(rawText: string): string | null {
  const clean = rawText.trim();
  if (!clean) return null;

  const colonSplit = clean.split(/\s*(?::|—|\s+-\s+)\s*/);
  if (colonSplit.length >= 2) {
    const leftNorm = normalizeText(colonSplit[0]);
    const rightRaw = colonSplit.slice(1).join(': ').trim();
    const rightNorm = normalizeText(rightRaw);
    const rightWords = rightNorm.split(' ').filter(Boolean);
    if (
      (hasMasteryOrConsolidationClaim(leftNorm) ||
        hasDirectTraitPraiseWithoutProcess(leftNorm) ||
        hasPersonalTraitAttributionOrValuePraise(leftNorm)) &&
      rightWords.length >= 4 &&
      !hasMasteryOrConsolidationClaim(rightNorm) &&
      !hasPersonalTraitAttributionOrValuePraise(rightNorm)
    ) {
      return capitalizeSpanishSentence(rightRaw);
    }
  }

  const directDecisionInfinitive = clean.match(
    /^(?:es|fue|tom[oó]|hizo)?\s*(?:una?\s+)?(?:excelente|brillante|perfecta|muy\s+buena|buena|notable|acertada|valiente|madura)\s+(?:decisi[oó]n|elecci[oó]n|postura|respuesta)\s+(?:el\s+|de\s+)?(.+)$/i
  );
  if (directDecisionInfinitive && directDecisionInfinitive[1]) {
    const tail = directDecisionInfinitive[1].trim();
    const tailNorm = normalizeText(tail);
    const tailWords = tailNorm.split(' ').filter(Boolean);
    if (
      !/^(?:al|cuando|mediante|para|porque)\b/i.test(tail) &&
      tailWords.length >= 4 &&
      hasConcreteBehavioralAction(tailNorm) &&
      !hasMasteryOrConsolidationClaim(tailNorm) &&
      !hasPersonalTraitAttributionOrValuePraise(tailNorm)
    ) {
      return capitalizeSpanishSentence(tail);
    }
  }

  const becauseOrWhenMatch = clean.match(/^.*?\b(?:porque|cuando)\s+(.+)$/i);
  if (becauseOrWhenMatch && becauseOrWhenMatch[1]) {
    const tail = becauseOrWhenMatch[1].trim();
    const tailNorm = normalizeText(tail);
    const tailWords = tailNorm.split(' ').filter(Boolean);
    if (
      tailWords.length >= 4 &&
      hasConcreteBehavioralAction(tailNorm) &&
      !hasMasteryOrConsolidationClaim(tailNorm) &&
      !hasPersonalTraitAttributionOrValuePraise(tailNorm)
    ) {
      return capitalizeSpanishSentence(tail);
    }
  }

  const clauseMatch = clean.match(
    /^.*?\b(?:al|cuando|mediante|para)\s+(.+)$/i
  );
  if (clauseMatch && clauseMatch[1]) {
    const fullLower = clean.toLowerCase();
    const tail = clauseMatch[1].trim();
    const tailNorm = normalizeText(tail);
    const tailWords = tailNorm.split(' ').filter(Boolean);
    if (
      tailWords.length >= 4 &&
      !hasMasteryOrConsolidationClaim(tailNorm) &&
      !hasPersonalTraitAttributionOrValuePraise(tailNorm)
    ) {
      const idx = fullLower.lastIndexOf(tail.toLowerCase());
      const prefixSegment = idx > 0 ? fullLower.slice(0, idx).trim() : '';
      if (/\bal$/.test(prefixSegment)) {
        return `Disposición observada al ${tail}`;
      }
      if (/\bpara$/.test(prefixSegment)) {
        return `Disposición para ${tail}`;
      }
      if (/\bmediante$/.test(prefixSegment)) {
        return `Conducta observada mediante ${tail}`;
      }
      if (/\bcuando$/.test(prefixSegment)) {
        return capitalizeSpanishSentence(tail);
      }
    }
  }

  return null;
}

function hasSubstantiveSessionEvidenceForStrengths(context: Stage7StrengthCalibrationContext): boolean {
  if (Array.isArray(context.skillEntries)) {
    for (const entry of context.skillEntries) {
      if (
        Array.isArray(entry?.evidenceHistory) &&
        entry.evidenceHistory.some((ev) => typeof ev?.evidenceText === 'string' && ev.evidenceText.trim().length >= 8)
      ) {
        return true;
      }
      if (
        Array.isArray(entry?.reconsiderationHistory) &&
        entry.reconsiderationHistory.some(
          (rec) => typeof rec?.reconsiderationReason === 'string' && rec.reconsiderationReason.trim().length >= 8
        )
      ) {
        return true;
      }
    }
  }

  if (Array.isArray(context.conversationHistory)) {
    for (const m of context.conversationHistory) {
      if (!m || typeof m !== 'object') continue;
      if (m.sender !== 'leader' && m.role !== 'user') continue;
      const text = String(m.text || m.content || '').trim();
      if (!text || isMetaOrOperationalStage2Text(text)) continue;
      const norm = normalizeText(text);
      const words = norm.split(' ').filter(Boolean);
      if (words.length >= 4 || norm.length >= 20) {
        return true;
      }
    }
  }

  if (
    typeof context.actionPlan?.what === 'string' &&
    context.actionPlan.what.trim().length >= 8 &&
    !isInsufficientEvidenceMessage(context.actionPlan.what)
  ) {
    return true;
  }

  if (
    typeof context.chosenAlternative === 'string' &&
    context.chosenAlternative.trim().length >= 8 &&
    !isInsufficientEvidenceMessage(context.chosenAlternative)
  ) {
    return true;
  }

  if (context.learnings && typeof context.learnings === 'object') {
    const learningVals = [
      context.learnings.whatHappened,
      context.learnings.whatWorked,
      context.learnings.whatDidnt,
      context.learnings.insights,
      context.learnings.futureAdjustments,
    ];
    for (const raw of learningVals) {
      if (typeof raw !== 'string') continue;
      const norm = normalizeText(raw);
      if (norm.length >= 8 && !STRENGTH_PROCESS_TRIVIAL_LEARNINGS.has(norm)) {
        return true;
      }
    }
  }

  return false;
}

export function calibrateStage7DetectedStrengths(
  rawStrengths: unknown,
  context?: Stage7StrengthCalibrationContext
): string[] {
  if (!Array.isArray(rawStrengths) || rawStrengths.length === 0) {
    return [];
  }

  if (context && !hasSubstantiveSessionEvidenceForStrengths(context)) {
    return [];
  }

  const activeSkillMatchers = buildActiveSkillMatchers(context);

  const hasSimulationEvidence = Boolean(
    context &&
      (context.isPracticeMode ||
        (Array.isArray(context.skillEntries) &&
          context.skillEntries.some(
            (e) =>
              Array.isArray(e?.evidenceHistory) &&
              e.evidenceHistory.some(
                (ev) => ev?.sourceType === 'simulacion_practica' || Number(ev?.stage) === 4
              )
          )) ||
        (Array.isArray(context.conversationHistory) &&
          context.conversationHistory.some(
            (m) =>
              m &&
              (m.sender === 'leader' || m.role === 'user') &&
              Number(m.stage) === 4 &&
              !isMetaOrOperationalStage2Text(String(m.text || m.content || ''))
          )))
  );

  const executionStatus =
    context?.actionPlanExecutionStatus ||
    (context?.actionPlan?.isCompleted ? 'executed' : null);

  const isExplicitlyExecuted =
    executionStatus === 'executed' ||
    Boolean(
      context?.actionPlan?.isCompleted &&
        executionStatus !== 'not_executed' &&
        executionStatus !== 'pending_verification'
    );

  const isConfirmedUnexecuted =
    executionStatus === 'not_executed' || executionStatus === 'pending_verification';

  const hasPendingPlanWithoutExecution =
    Boolean(context?.actionPlan?.what && context.actionPlan.what.trim()) &&
    !isExplicitlyExecuted;

  const hasRealExperienceHistory = Boolean(
    context &&
      ((Array.isArray(context.skillEntries) &&
        context.skillEntries.some(
          (e) =>
            Array.isArray(e?.evidenceHistory) &&
            e.evidenceHistory.some(
              (ev) => ev?.sourceType === 'experiencia_relatada' || Number(ev?.stage) < 4
            )
        )) ||
        (Array.isArray(context.conversationHistory) &&
          context.conversationHistory.some(
            (m) =>
              m &&
              (m.sender === 'leader' || m.role === 'user') &&
              Number(m.stage) !== 4 &&
              !isMetaOrOperationalStage2Text(String(m.text || m.content || ''))
          )))
  );

  const calibrated: string[] = [];
  const seen = new Set<string>();

  const validateAndPush = (candidate: string) => {
    const trimmed = candidate.trim();
    if (!trimmed) return;
    if (trimmed === INSUFFICIENT_STRENGTHS_MESSAGE || isInsufficientEvidenceMessage(trimmed)) {
      return;
    }

    const norm = normalizeText(trimmed);
    const words = norm.split(' ').filter(Boolean);
    if (norm.length < 8 || words.length < 2) return;
    if (hasSpeculativeOrMissingEvidenceMarkers(norm)) return;

    const simulationScoped = isExplicitlyScopedToSimulation(norm);
    if (simulationScoped && context && !hasSimulationEvidence) {
      return;
    }

    if ((isConfirmedUnexecuted || hasPendingPlanWithoutExecution) && claimsStrengthExecutionOrResults(norm)) {
      return;
    }

    if (claimsGeneralizedPermanence(norm)) {
      return;
    }

    if (
      claimsWorkplacePerformance(norm) &&
      !isExplicitlyExecuted &&
      (hasSimulationEvidence || !hasRealExperienceHistory || isConfirmedUnexecuted)
    ) {
      return;
    }

    const matchesActive = matchesAnyActiveSkill(norm, activeSkillMatchers);
    const isMastery = hasMasteryOrConsolidationClaim(norm);
    const isBareTraitAttribution =
      (matchesActive || !hasObservableProcessBehavior(norm)) &&
      hasDirectTraitPraiseWithoutProcess(norm) &&
      !hasObservableProcessBehavior(norm);
    const isPersonalAttributionOrPraise = hasPersonalTraitAttributionOrValuePraise(norm);

    if (!isMastery && !isBareTraitAttribution && !isPersonalAttributionOrPraise) {
      if (isIsolatedAbstractNounStrength(norm)) {
        return;
      }
    }

    let finalCandidate = trimmed;

    if (isMastery || isBareTraitAttribution || isPersonalAttributionOrPraise) {
      const reformulated = extractObservableBehaviorWithoutMastery(trimmed);
      if (!reformulated) {
        return;
      }
      let candidateToCheck = reformulated;
      if (simulationScoped && !isExplicitlyScopedToSimulation(normalizeText(candidateToCheck))) {
        candidateToCheck = `En la simulación, ${candidateToCheck.charAt(0).toLowerCase()}${candidateToCheck.slice(1)}`;
      }
      const normRef = normalizeText(candidateToCheck);
      if (
        normRef.length < 10 ||
        hasMasteryOrConsolidationClaim(normRef) ||
        hasPersonalTraitAttributionOrValuePraise(normRef) ||
        isIsolatedAbstractNounStrength(normRef) ||
        claimsGeneralizedPermanence(normRef) ||
        ((isConfirmedUnexecuted || hasPendingPlanWithoutExecution) &&
          claimsStrengthExecutionOrResults(normRef)) ||
        (claimsWorkplacePerformance(normRef) &&
          !isExplicitlyExecuted &&
          (hasSimulationEvidence || !hasRealExperienceHistory || isConfirmedUnexecuted)) ||
        (hasDirectTraitPraiseWithoutProcess(normRef) &&
          !hasObservableProcessBehavior(normRef))
      ) {
        return;
      }
      finalCandidate = candidateToCheck;
    }

    const dedupKey = normalizeText(finalCandidate);
    if (!dedupKey || seen.has(dedupKey)) return;
    seen.add(dedupKey);
    calibrated.push(finalCandidate);
  };

  for (const item of rawStrengths) {
    if (typeof item !== 'string') continue;
    validateAndPush(item);
    if (calibrated.length >= 4) break;
  }

  return calibrated;
}

interface IncomingSkillCandidate {
  skill: string;
  evidenceText?: string;
  sourceType?: EvidenceSourceType;
}

function formatEvidenceRecord(record: ObservedEvidenceRecord): string {
  if (!record || !record.evidenceText) return '';
  const cleanText = record.evidenceText.trim();
  if (record.sourceType === 'simulacion_practica') {
    return `Evidencia en simulación (Etapa ${record.stage}): ${cleanText}`;
  }
  return `Evidencia en experiencia laboral (Etapa ${record.stage}): ${cleanText}`;
}

function getActiveSkillEntries(entries: LeadershipSkillEntry[] = []): LeadershipSkillEntry[] {
  if (!Array.isArray(entries)) return [];
  return entries.filter((e) => e && (e.status === 'vigente' || e.status === 'precisada'));
}

function getActiveSkillNames(entries: LeadershipSkillEntry[] = []): string[] {
  return getActiveSkillEntries(entries).map((e) => e.skill);
}

function createSkillEntriesFromLegacy(
  legacySkills: string[] = [],
  stage: 2 | 3 | 4 = 2,
  nowIsoString?: string
): LeadershipSkillEntry[] {
  const normalized = normalizeExistingSessionSkills(legacySkills);
  const now = nowIsoString || new Date().toISOString();
  return normalized.map((skillName) => {
    const mapped = mapToCanonicalSkill(skillName);
    return {
      skill: mapped ? mapped.canonicalName : toTitleCase(skillName),
      cluster: mapped ? mapped.cluster : normalizeText(skillName).slice(0, 15),
      status: 'vigente',
      initialStage: stage,
      evidenceHistory: [],
      reconsiderationHistory: [],
      lastUpdatedStage: stage,
      createdAt: now,
      updatedAt: now,
    };
  });
}

function findExistingSkillEntry(
  entriesByCluster: Map<string, LeadershipSkillEntry>,
  rawSkill: string
): { key: string; entry: LeadershipSkillEntry } | null {
  const mapped = mapToCanonicalSkill(rawSkill);
  const normRaw = normalizeText(rawSkill);
  const normCanonical = mapped ? normalizeText(mapped.canonicalName) : '';

  if (mapped && entriesByCluster.has(mapped.cluster)) {
    const entry = entriesByCluster.get(mapped.cluster)!;
    return { key: mapped.cluster, entry };
  }

  for (const [key, entry] of entriesByCluster.entries()) {
    const normEntrySkill = normalizeText(entry.skill);
    const normEntryCluster = normalizeText(entry.cluster);
    if (
      (normCanonical && normEntrySkill === normCanonical) ||
      (normRaw && normEntrySkill === normRaw) ||
      (mapped && normEntryCluster === normalizeText(mapped.cluster))
    ) {
      return { key, entry };
    }
  }

  return null;
}

function isDistinctNewEvidenceForEntry(
  entry: LeadershipSkillEntry,
  candidateEvidenceText: string
): boolean {
  const normCandidate = normalizeText(candidateEvidenceText);
  if (!normCandidate) return false;

  if (
    Array.isArray(entry.evidenceHistory) &&
    entry.evidenceHistory.some((ev) => normalizeText(ev.evidenceText) === normCandidate)
  ) {
    return false;
  }

  if (
    Array.isArray(entry.reconsiderationHistory) &&
    entry.reconsiderationHistory.some(
      (rec) => normalizeText(rec.reconsiderationReason) === normCandidate
    )
  ) {
    return false;
  }

  return true;
}

function consolidateSkillEntries(
  existingEntries: LeadershipSkillEntry[] = [],
  incomingCandidates: (string | IncomingSkillCandidate)[] = [],
  currentStage: number,
  reconsideration?: SkillReconsiderationDirective,
  nowIsoString?: string,
  options?: ConsolidateSkillOptions
): LeadershipSkillEntry[] {
  const now = nowIsoString || new Date().toISOString();
  const requireEvidenceInStage2 = options?.requireEvidenceInStage2 !== false;
  const stage2Context = options?.stage2EvidenceContext;
  const requireEvidenceInStages34 = options?.requireEvidenceInStages34 !== false;
  const stage34Context = options?.stage34EvidenceContext;

  const entriesByCluster = new Map<string, LeadershipSkillEntry>();
  if (Array.isArray(existingEntries)) {
    for (const entry of existingEntries) {
      if (!entry || (!entry.cluster && !entry.skill)) continue;
      const mapKey = entry.cluster || buildCustomClusterKey(normalizeText(entry.skill));
      entriesByCluster.set(mapKey, {
        ...entry,
        cluster: mapKey,
        evidenceHistory: Array.isArray(entry.evidenceHistory) ? [...entry.evidenceHistory] : [],
        reconsiderationHistory: Array.isArray(entry.reconsiderationHistory)
          ? [...entry.reconsiderationHistory]
          : [],
      });
    }
  }

  if (!SKILL_EVIDENCE_STAGES.has(currentStage)) {
    return Array.from(entriesByCluster.values());
  }

  const validStage = currentStage as 2 | 3 | 4;
  const stageSourceType: EvidenceSourceType =
    validStage === 4 ? 'simulacion_practica' : 'experiencia_relatada';

  if ((validStage === 3 || validStage === 4) && reconsideration) {
    const validationContextForReconsideration = requireEvidenceInStages34
      ? stage34Context
      : undefined;

    if (Array.isArray(reconsideration.discard)) {
      for (const d of reconsideration.discard) {
        if (
          !d ||
          typeof d.skill !== 'string' ||
          !d.skill.trim() ||
          typeof d.evidence !== 'string' ||
          !isValidReconsiderationJustification(d.evidence, validationContextForReconsideration)
        ) {
          continue;
        }

        const found = findExistingSkillEntry(entriesByCluster, d.skill);
        const entry = found?.entry;
        if (entry && (entry.status === 'vigente' || entry.status === 'precisada')) {
          entry.status = 'descartada';
          entry.lastUpdatedStage = validStage;
          entry.updatedAt = now;
          if (!entry.reconsiderationHistory) {
            entry.reconsiderationHistory = [];
          }
          entry.reconsiderationHistory.push({
            stage: validStage,
            reconsiderationReason: d.evidence.trim(),
            timestamp: now,
          });
        }
      }
    }

    if (Array.isArray(reconsideration.replace)) {
      for (const r of reconsideration.replace) {
        if (
          !r ||
          typeof r.from !== 'string' ||
          !r.from.trim() ||
          typeof r.to !== 'string' ||
          !r.to.trim() ||
          typeof r.evidence !== 'string' ||
          !isValidReconsiderationJustification(r.evidence, validationContextForReconsideration)
        ) {
          continue;
        }

        if (!isPertinentStage2SkillLabel(r.to)) {
          continue;
        }

        const mappedFrom = mapToCanonicalSkill(r.from);
        const mappedTo = mapToCanonicalSkill(r.to);
        if (!mappedFrom || !mappedTo) continue;

        const fromFound = findExistingSkillEntry(entriesByCluster, r.from);
        const fromEntry = fromFound?.entry;
        if (!fromEntry || (fromEntry.status !== 'vigente' && fromEntry.status !== 'precisada')) {
          continue;
        }

        const toFound = findExistingSkillEntry(entriesByCluster, r.to);
        let toEntry = toFound?.entry;

        if (toEntry && toEntry === fromEntry) {
          continue;
        }

        const rawOptionalNewEv = (r.newEvidenceText || r.evidenceText || '').trim();
        if (toEntry && toEntry.status === 'descartada') {
          const hasValidNewEvidence =
            Boolean(rawOptionalNewEv) &&
            isValidStage34ContextualEvidence(rawOptionalNewEv, validationContextForReconsideration) &&
            isDistinctNewEvidenceForEntry(toEntry, rawOptionalNewEv);
          if (!hasValidNewEvidence) {
            continue;
          }
        }

        fromEntry.status = 'sustituida';
        fromEntry.lastUpdatedStage = validStage;
        fromEntry.updatedAt = now;
        if (!fromEntry.reconsiderationHistory) {
          fromEntry.reconsiderationHistory = [];
        }
        fromEntry.reconsiderationHistory.push({
          stage: validStage,
          reconsiderationReason: r.evidence.trim(),
          replacedBySkill: toEntry ? toEntry.skill : mappedTo.canonicalName,
          timestamp: now,
        });

        if (!toEntry) {
          const initialEvidence: ObservedEvidenceRecord[] = [];
          if (
            rawOptionalNewEv &&
            (!requireEvidenceInStages34 ||
              isValidStage34ContextualEvidence(rawOptionalNewEv, validationContextForReconsideration))
          ) {
            initialEvidence.push({
              id: `ev-${validStage}-1-${Math.random().toString(36).substring(2, 7)}`,
              stage: validStage,
              sourceType: stageSourceType,
              evidenceText: rawOptionalNewEv,
              timestamp: now,
            });
          }

          toEntry = {
            skill: mappedTo.canonicalName,
            cluster: mappedTo.cluster,
            status: 'precisada',
            initialStage: validStage,
            evidenceHistory: initialEvidence,
            reconsiderationHistory: [
              {
                stage: validStage,
                reconsiderationReason: r.evidence.trim(),
                replacesSkill: fromEntry.skill,
                timestamp: now,
              },
            ],
            lastUpdatedStage: validStage,
            createdAt: now,
            updatedAt: now,
          };
          entriesByCluster.set(mappedTo.cluster, toEntry);
        } else {
          toEntry.status = 'precisada';
          toEntry.lastUpdatedStage = validStage;
          toEntry.updatedAt = now;
          if (!toEntry.reconsiderationHistory) {
            toEntry.reconsiderationHistory = [];
          }
          toEntry.reconsiderationHistory.push({
            stage: validStage,
            reconsiderationReason: r.evidence.trim(),
            replacesSkill: fromEntry.skill,
            timestamp: now,
          });
          if (
            rawOptionalNewEv &&
            (!requireEvidenceInStages34 ||
              isValidStage34ContextualEvidence(rawOptionalNewEv, validationContextForReconsideration)) &&
            isDistinctNewEvidenceForEntry(toEntry, rawOptionalNewEv)
          ) {
            toEntry.evidenceHistory.push({
              id: `ev-${validStage}-${toEntry.evidenceHistory.length + 1}-${Math.random().toString(36).substring(2, 7)}`,
              stage: validStage,
              sourceType: stageSourceType,
              evidenceText: rawOptionalNewEv,
              timestamp: now,
            });
          }
        }
      }
    }

    if (Array.isArray(reconsideration.reactivate)) {
      for (const rec of reconsideration.reactivate) {
        if (
          !rec ||
          typeof rec.skill !== 'string' ||
          !rec.skill.trim() ||
          typeof rec.evidence !== 'string' ||
          !isValidReconsiderationJustification(rec.evidence, validationContextForReconsideration)
        ) {
          continue;
        }

        const rawNewEvidence = (rec.newEvidenceText || rec.evidenceText || '').trim();
        if (
          !rawNewEvidence ||
          !isValidStage34ContextualEvidence(rawNewEvidence, validationContextForReconsideration)
        ) {
          continue;
        }

        const found = findExistingSkillEntry(entriesByCluster, rec.skill);
        const entry = found?.entry;
        if (!entry || entry.status !== 'descartada') {
          continue;
        }

        if (!isDistinctNewEvidenceForEntry(entry, rawNewEvidence)) {
          continue;
        }

        entry.status = 'precisada';
        entry.lastUpdatedStage = validStage;
        entry.updatedAt = now;
        entry.evidenceHistory.push({
          id: `ev-${validStage}-${entry.evidenceHistory.length + 1}-${Math.random().toString(36).substring(2, 7)}`,
          stage: validStage,
          sourceType: stageSourceType,
          evidenceText: rawNewEvidence,
          timestamp: now,
        });
        if (!entry.reconsiderationHistory) {
          entry.reconsiderationHistory = [];
        }
        entry.reconsiderationHistory.push({
          stage: validStage,
          reconsiderationReason: rec.evidence.trim(),
          timestamp: now,
        });
      }
    }
  }

  if (Array.isArray(incomingCandidates) && incomingCandidates.length > 0) {
    for (const item of incomingCandidates) {
      let rawSkill = '';
      let evidenceText = '';

      const sourceType: EvidenceSourceType = stageSourceType;

      if (typeof item === 'string') {
        rawSkill = item;
      } else if (item && typeof item === 'object') {
        rawSkill = item.skill || '';
        evidenceText = (item.evidenceText || '').trim();
      }

      if (!isPertinentStage2SkillLabel(rawSkill)) {
        continue;
      }

      const mapped = mapToCanonicalSkill(rawSkill);
      if (!mapped) continue;

      const foundExisting = findExistingSkillEntry(entriesByCluster, rawSkill);
      const existing = foundExisting?.entry;

      if (existing) {
        if (existing.status === 'descartada' || existing.status === 'sustituida') {
          continue;
        }

        const canAttachEvidence =
          Boolean(evidenceText) &&
          (validStage === 2
            ? !requireEvidenceInStage2 ||
              isValidStage2ObservableEvidence(evidenceText, stage2Context)
            : !requireEvidenceInStages34 ||
              isValidStage34ContextualEvidence(evidenceText, stage34Context));

        if (canAttachEvidence) {
          const isDuplicate = existing.evidenceHistory.some(
            (ev) => normalizeText(ev.evidenceText) === normalizeText(evidenceText)
          );
          if (!isDuplicate) {
            const evId = `ev-${validStage}-${existing.evidenceHistory.length + 1}-${Math.random().toString(36).substring(2, 7)}`;
            existing.evidenceHistory.push({
              id: evId,
              stage: validStage,
              sourceType,
              evidenceText,
              timestamp: now,
            });
            existing.lastUpdatedStage = validStage;
            existing.updatedAt = now;
          }
        }
      } else {
        if (
          validStage === 2 &&
          requireEvidenceInStage2 &&
          !isValidStage2ObservableEvidence(evidenceText, stage2Context)
        ) {
          continue;
        }

        if (
          (validStage === 3 || validStage === 4) &&
          requireEvidenceInStages34 &&
          !isValidStage34ContextualEvidence(evidenceText, stage34Context)
        ) {
          continue;
        }

        const initialEvidence: ObservedEvidenceRecord[] = [];
        if (evidenceText) {
          const evId = `ev-${validStage}-1-${Math.random().toString(36).substring(2, 7)}`;
          initialEvidence.push({
            id: evId,
            stage: validStage,
            sourceType,
            evidenceText,
            timestamp: now,
          });
        }

        const newEntry: LeadershipSkillEntry = {
          skill: mapped.canonicalName,
          cluster: mapped.cluster,
          status: 'vigente',
          initialStage: validStage,
          evidenceHistory: initialEvidence,
          reconsiderationHistory: [],
          lastUpdatedStage: validStage,
          createdAt: now,
          updatedAt: now,
        };
        entriesByCluster.set(mapped.cluster, newEntry);
      }
    }
  }

  return Array.from(entriesByCluster.values());
}

function normalizeExistingSessionSkills(skills: string[] = []): string[] {
  if (!Array.isArray(skills) || skills.length === 0) return [];

  const clusterMap = new Map<string, string>();

  for (const skill of skills) {
    const mapped = mapToCanonicalSkill(skill);
    if (!mapped) continue;
    if (!clusterMap.has(mapped.cluster)) {
      clusterMap.set(mapped.cluster, mapped.canonicalName);
    }
  }

  return Array.from(clusterMap.values());
}

function formatStageTwoSkillsWithEvidence(
  skillsOrEntries: (string | LeadershipSkillEntry)[] = [],
  evidenceRecords?: string[]
): string[] {
  if (!Array.isArray(skillsOrEntries) || skillsOrEntries.length === 0) {
    return [INSUFFICIENT_EVIDENCE_MESSAGE];
  }

  const isStructuredList = skillsOrEntries.some(
    (item) => item && typeof item === 'object' && 'skill' in item && 'status' in item
  );

  if (isStructuredList) {
    const entries = skillsOrEntries as LeadershipSkillEntry[];
    const activeEntries = getActiveSkillEntries(entries);

    if (activeEntries.length === 0) {
      return [INSUFFICIENT_EVIDENCE_MESSAGE];
    }

    return activeEntries.map((entry) => {
      if (Array.isArray(entry.evidenceHistory) && entry.evidenceHistory.length > 0) {
        const formattedList = entry.evidenceHistory
          .map(formatEvidenceRecord)
          .filter(Boolean);

        if (formattedList.length > 0) {
          return `${entry.skill} — ${formattedList.join(' | ')}`;
        }
      }

      return `${entry.skill} — Habilidad previamente identificada (sin registro de evidencia textual conservado).`;
    });
  }

  const stringSkills = skillsOrEntries.filter(
    (item): item is string => typeof item === 'string'
  );

  const nonStatusStrings = stringSkills.filter(
    (s) => s.trim().length > 0 && !isInsufficientEvidenceMessage(s)
  );

  if (nonStatusStrings.length === 0) {
    return [INSUFFICIENT_EVIDENCE_MESSAGE];
  }

  const hasPreformatted = nonStatusStrings.some(
    (s) =>
      s.includes('— Evidencia') ||
      s.includes('— Habilidad previamente identificada') ||
      s.includes('— Habilidad identificada')
  );

  if (hasPreformatted) {
    const cleaned = nonStatusStrings.map((s) => s.trim()).filter(Boolean);
    return cleaned.length > 0 ? cleaned : [INSUFFICIENT_EVIDENCE_MESSAGE];
  }

  const normalized = normalizeExistingSessionSkills(nonStatusStrings);

  if (normalized.length === 0) {
    return [INSUFFICIENT_EVIDENCE_MESSAGE];
  }

  return normalized.map((skill, index) => {
    const customEvidence =
      evidenceRecords && evidenceRecords[index] ? evidenceRecords[index].trim() : null;

    if (customEvidence) {
      return `${skill} — Evidencia observable: ${customEvidence}`;
    }

    return `${skill} — Habilidad previamente identificada (sin registro de evidencia textual conservado).`;
  });
}

const STAGE_NAMES: Record<number, string> = {
  1: 'Detectar qué sucede',
  2: 'Analizar perspectivas y habilidades',
  3: 'Diseñar alternativas',
  4: 'Practicar antes de actuar',
  5: 'Actuar (Plan de Acción)',
  6: 'Aprender y reflexionar',
  7: 'Cierre y retroalimentación',
};

function isMetaOrOperationalMessage(text: string): boolean {
  if (!text) return false;
  const lower = text.toLowerCase().trim();
  const metaPatterns = [
    'no entiendo', 'no entendí', 'no entendi', 'no comprendo', 'no comprendí', 'no comprendi',
    'repite la pregunta', 'repite tu pregunta', 'repíteme la pregunta', 'repiteme la pregunta',
    'qué me quisiste decir', 'que me quisiste decir', 'qué quisiste decir', 'que quisiste decir',
    'a qué te refieres', 'a que te refieres', 'no me queda claro', 'explícate', 'explicate',
    'explica mejor', 'explícamelo', 'explicamelo', 'no te sigo', 'no te comprendo',
    'de qué hablas', 'de que hablas', 'no sé a qué te refieres', 'no se a que te refieres',
    'reformula', 'reformula la pregunta', 'hazla más sencilla', 'hazla mas sencilla',
    'no sé qué responder', 'no se que responder', 'cómo que', 'como que', 'cómo así', 'como asi',
    'qué significa', 'que significa', 'no entiendo tu pregunta', 'no entiendo la pregunta',
    'no entendí la pregunta', 'no entendi la pregunta', 'a qué viene esa pregunta',
    'te equivocaste', 'te confundiste', 'te estás equivocando', 'te estas equivocando',
    'eso no fue lo que dije', 'eso no es lo que dije', 'no dije eso', 'yo no dije eso',
    'eso no es lo que me preocupa', 'no es lo que me preocupa', 'no me preocupa eso',
    'no me entendiste', 'no me has entendido', 'no me comprendiste', 'no es por ahí', 'no es por ahi',
    'entendiste mal', 'comprendiste mal', 'no es ese el problema', 'no es ese mi problema',
    'te fuiste por otro lado', 'no estás entendiendo', 'no estas entendiendo'
  ];
  return metaPatterns.some((p) => lower.includes(p));
}

function cleanConversationalText(raw: string | undefined | null): string {
  if (!raw || typeof raw !== 'string') return '';

  let text = raw.trim();

  // 1. Eliminar etiquetas de pensamiento o introspección interna (<thought>...</thought>, <think>...</think>)
  text = text.replace(/<(?:thought|think)>[\s\S]*?<\/(?:thought|think)>/gi, '').trim();

  // 2. Si el texto completo viene envuelto en bloques de código markdown (```json ... ``` o ``` ... ```)
  const codeBlockMatch = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (codeBlockMatch && codeBlockMatch[1]) {
    text = codeBlockMatch[1].trim();
  }

  // 3. Detectar si el texto contiene una estructura de objeto JSON o un volcado crudo
  const hasJsonStructure =
    (text.startsWith('{') && text.endsWith('}')) ||
    text.includes('"replyText"') ||
    text.includes('"reply"') ||
    text.includes('"mensaje"');

  if (hasJsonStructure) {
    try {
      const firstBrace = text.indexOf('{');
      const lastBrace = text.lastIndexOf('}');
      const jsonCandidate =
        firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace
          ? text.substring(firstBrace, lastBrace + 1)
          : text;

      const parsed = JSON.parse(jsonCandidate);
      const extracted =
        parsed.replyText ||
        parsed.reply ||
        parsed.text ||
        parsed.response ||
        parsed.mensaje ||
        parsed.content;

      if (typeof extracted === 'string' && extracted.trim().length > 0) {
        return cleanConversationalText(extracted);
      }
    } catch {
      const fieldMatch =
        text.match(/"replyText"\s*:\s*"((?:[^"\\]|\\.)*)"/) ||
        text.match(/"reply"\s*:\s*"((?:[^"\\]|\\.)*)"/) ||
        text.match(/"text"\s*:\s*"((?:[^"\\]|\\.)*)"/) ||
        text.match(/"mensaje"\s*:\s*"((?:[^"\\]|\\.)*)"/);

      if (fieldMatch && fieldMatch[1]) {
        try {
          const decoded = JSON.parse(`"${fieldMatch[1]}"`);
          if (typeof decoded === 'string' && decoded.trim().length > 0) {
            return cleanConversationalText(decoded);
          }
        } catch {
          const unescaped = fieldMatch[1]
            .replace(/\\"/g, '"')
            .replace(/\\n/g, '\n')
            .replace(/\\r/g, '')
            .replace(/\\t/g, '\t')
            .replace(/\\\\/g, '\\')
            .trim();
          if (unescaped.length > 0) {
            return unescaped;
          }
        }
      }
    }
  }

  // 4. Limpiar cercos de código markdown dispersos (```json o ```) si quedaron en el texto
  if (text.includes('```')) {
    text = text.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  }

  // 5. Eliminar cualquier marcador técnico de depuración que haya podido anteponerse
  text = text.replace(/^\[(?:Pensamiento|Análisis|Analysis|Internal|Prompt|Stage\s*\d+)\]:?\s*/i, '').trim();

  return text;
}

function isSubstantiveMessage(text: string): boolean {
  if (!text) return false;
  const trimmed = text.trim();
  if (isMetaOrOperationalMessage(trimmed)) return false;

  const lower = trimmed.toLowerCase();
  const trivialPhrases = [
    'ok', 'okay', 'si', 'sí', 'no', 'ya', 'bien', 'claro', 'de acuerdo',
    'no sé', 'no se', 'tal vez', 'quizas', 'quizás', 'puede ser',
    'no mucho', 'nada', 'mas o menos', 'más o menos', 'después', 'luego',
    'hola', 'buenos dias', 'buenas tardes', 'buenas noches'
  ];
  if (trivialPhrases.includes(lower)) return false;

  const words = trimmed.split(/\s+/).filter(Boolean);
  return words.length >= 3 || trimmed.length >= 15;
}

function stripNegatedAndSelfRoleClauses(text: string): string {
  if (!text) return '';
  return text
    .replace(
      /\b(?:yo\s+)?(?:soy|como|siendo|en\s+mi\s+(?:rol|puesto)\s+de|mi\s+puesto\s+es(?:\s+de)?)\s+(?:la\s+|el\s+|un\s+|una\s+)?(?:gerente|gerenta|director|directora|jefe|jefa)\b/gi,
      ' '
    )
    .replace(
      /\bno\s+(?:es|son|se\s+trata\s+de|estoy\s+hablando\s+de|hablo\s+de|me\s+refiero\s+a|tengo|hay|existe)\s+(?:ning[uú]n\s+|un\s+|una\s+)?(?:problema\s+(?:con|de)\s+|tema\s+(?:con|de)\s+)?(?:mi\s+|el\s+|la\s+|tu\s+)?(?:jefe|jefa|jefatura|superior|director|directora|gerente|gerencia|falta\s+de\s+respeto|abuso(?:\s+de\s+autoridad)?|robo|aumento(?:\s+de\s+sueldo)?|vacaciones)\b/gi,
      ' '
    )
    .replace(
      /\bni\s+(?:tampoco\s+)?(?:(?:estoy\s+hablando|hablo|se\s+trata)\s+de\s+|tengo\s+(?:un\s+)?|de\s+)?(?:una?\s+)?(?:falta\s+de\s+respeto|abuso(?:\s+de\s+autoridad)?|problema\s+con\s+(?:mi\s+|el\s+|la\s+)?(?:jefe|jefa|jefatura|superior)|robo)\b/gi,
      ' '
    )
    .replace(/\b(?:no\s+(?:hubo|existe|hay)|sin)\s+(?:faltas?\s+de\s+respeto|maltrato|abuso(?:\s+de\s+autoridad)?)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectHierarchyOrBossConflict(text: string): boolean {
  const cleaned = stripNegatedAndSelfRoleClauses(text).toLowerCase();
  if (!cleaned) return false;

  if (/\b(?:abuso\s+de\s+autoridad|liderazgo\s+superior)\b/i.test(cleaned)) {
    return true;
  }

  const hasSuperiorActor =
    /\b(?:mi\s+jefe|mi\s+jefa|mi\s+jefatura|mi\s+superior|mi\s+director|mi\s+directora|mi\s+gerente|el\s+jefe|la\s+jefa|la\s+jefatura|el\s+director|la\s+directora|la\s+direcci[oó]n)\b/i.test(
      cleaned
    );

  const hasDisrespectOrConflictSignal =
    /\b(?:falta\s+de\s+respeto|falt[oó]\s+al\s+respeto|me\s+grit[oó]|grit[oó]|descalific[oó]|humill[oó]|maltrato|trato\s+injusto|trato\s+prepotente|prepotente|problema\s+con|conflicto\s+con|tensi[oó]n\s+con|me\s+exhibi[oó]|me\s+invalida|no\s+me\s+respalda|me\s+presiona|en\s+p[uú]blico|frente\s+a\s+(?:todos|el\s+equipo|otros)|junta)\b/i.test(
      cleaned
    );

  if (hasSuperiorActor && hasDisrespectOrConflictSignal) {
    return true;
  }

  if (
    hasSuperiorActor &&
    /\b(?:respeto|autoritari|injust|tenso|tensa|dignidad|l[ií]mites)\b/i.test(cleaned)
  ) {
    return true;
  }

  return false;
}

function detectDelegationOrAutonomyCase(text: string): boolean {
  const cleaned = stripNegatedAndSelfRoleClauses(text).toLowerCase();
  if (!cleaned) return false;

  const directTerms = [
    'delegar',
    'delegación',
    'delegacion',
    'microgestión',
    'microgestion',
    'micromanagement',
    'centralizo',
    'centralizar',
    'centralización',
    'centralizacion',
    'cuello de botella',
    'soltar el control',
    'miedo a delegar',
    'supervisores novatos',
    'absorber',
    'auditoría',
    'auditoria',
    'iatf',
  ];
  if (directTerms.some((k) => cleaned.includes(k))) {
    return true;
  }

  return /\b(?:dependen\s+(?:demasiado|mucho|totalmente|siempre)?\s*(?:de\s+m[ií]|de\s+su\s+l[ií]der)|me\s+consultan\s+(?:casi\s+|pr[aá]cticamente\s+)?(?:todo|todas|cada)|consultan\s+(?:casi\s+|pr[aá]cticamente\s+)?todas?\s+las?\s+decisiones|no\s+toman\s+decisiones|tom[ea]n?\s+decisiones\s+(?:por\s+s[ií]|sol[oa]s?|propi[oa]s?)|desarrollar\s+autonom[ií]a|mayor\s+autonom[ií]a|autonom[ií]a\s+(?:en|de)\s+(?:mi|el|su)\s+equipo|superviso\s+(?:constantemente|todo|demasiado|de\s+m[aá]s)|supervisi[oó]n\s+constante|intervengo\s+(?:constantemente|siempre|demasiado|y\s+termino)|termino\s+(?:resolviendo|haci[eé]ndolo|haciendo)\s+(?:yo|personalmente|todo)|revisar\s+todo|revisando\s+(?:todo|cada\s+detalle)|cuesta\s+confiar|confiar\s+en\s+(?:la\s+calidad|su\s+trabajo|que\s+lo\s+hagan)|absorber\s+(?:tareas|todo)|hago\s+el\s+trabajo\s+de\s+(?:ellos|mi\s+equipo))\b/i.test(
    cleaned
  );
}

function detectNaturalCorrection(text: string): {
  isCorrection: boolean;
  hasSubstantiveNewContext: boolean;
  substantiveContent: string;
} {
  const clean = (text || '').trim();
  const lower = clean.toLowerCase();
  if (!clean) {
    return { isCorrection: false, hasSubstantiveNewContext: false, substantiveContent: '' };
  }

  const literalCorrections = [
    'te confundiste', 'te confundes', 'eso no es lo que me preocupa', 'no es lo que me preocupa',
    'no me preocupa eso', 'te estás equivocando', 'te estas equivocando', 'te equivocaste',
    'no me entendiste', 'no me has entendido', 'no me comprendiste', 'no es por ahí', 'no es por ahi', 'no dije eso',
    'entendiste mal', 'comprendiste mal', 'no es ese el problema', 'no es ese mi problema',
    'te fuiste por otro lado', 'no estás entendiendo', 'no estas entendiendo',
  ];

  const hasLiteralCorrection = literalCorrections.some((t) => lower.includes(t));

  const hasNaturalCorrection =
    /\bno\s+(?:estoy\s+hablando|hablo|se\s+trata|es)\s+(?:de\s+)?(?:un\s+problema\s+con|una\s+falta\s+de\s+respeto|eso|ese\s+tema|mi\s+jefe|mi\s+jefatura|abuso)/i.test(
      lower
    ) ||
    /\bno\s+tengo\s+(?:un\s+|ning[uú]n\s+)?problema\s+con\s+(?:mi\s+)?(?:jefe|jefa|jefatura|superior|director)/i.test(
      lower
    ) ||
    /\b(?:me\s+malinterpretaste|malinterpretaste|interpretaste\s+mal|entendiste\s+al\s+rev[eé]s|no\s+va\s+por\s+ah[ií]|no\s+se\s+trata\s+de\s+eso|no\s+es\s+un\s+tema\s+de\s+(?:mi\s+jefe|abuso|falta\s+de\s+respeto)|te\s+aclaro\s+que\s+no|cambiemos\s+el\s+enfoque)\b/i.test(
      lower
    ) ||
    (/\b(?:yo\s+soy\s+(?:la|el)\s+(?:gerente|gerenta|jefa|jefe|directora?|l[ií]der))\b/i.test(lower) &&
      /\b(?:no\s+(?:estoy|tengo|es)|mi\s+preocupaci[oó]n|lo\s+que\s+(?:realmente\s+)?(?:pasa|me\s+preocupa))\b/i.test(
        lower
      ));

  const isCorrection = hasLiteralCorrection || hasNaturalCorrection;
  if (!isCorrection) {
    return { isCorrection: false, hasSubstantiveNewContext: false, substantiveContent: clean };
  }

  let remaining = stripNegatedAndSelfRoleClauses(clean);
  for (const phrase of literalCorrections) {
    remaining = remaining.replace(new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), ' ');
  }
  remaining = remaining
    .replace(/\b(?:no\s+va\s+por\s+ah[ií]|no\s+se\s+trata\s+de\s+eso|me\s+malinterpretaste|malinterpretaste|interpretaste\s+mal|entendiste\s+al\s+rev[eé]s|te\s+aclaro\s+que\s+no|cambiemos\s+el\s+enfoque)\b/gi, ' ')
    .replace(/\b(?:y\s+mi\s+preocupaci[oó]n\s+es\s+que|lo\s+que\s+(?:realmente\s+)?(?:pasa|me\s+preocupa)\s+es\s+que)\b/gi, ' ')
    .replace(/^[,.\s;:y]+|[,.\s;:]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const words = remaining.split(/\s+/).filter((w) => w.length >= 2);
  const hasSubstantiveNewContext =
    words.length >= 6 ||
    detectDelegationOrAutonomyCase(remaining) ||
    /\b(?:colaborador|colaboradores|equipo|delegar|decisiones|sueldo|salario|vacaciones|ausencia|robo|entregas|retraso|actitud|confiar|intervengo|superviso)\b/i.test(
      remaining
    );

  return {
    isCorrection: true,
    hasSubstantiveNewContext,
    substantiveContent: remaining || clean,
  };
}

function buildEffectiveStage1Context(
  history: any[],
  currentMsg: string,
  sessionContext?: any
) {
  const stage1History = (history || []).filter(
    (m: any) => !m?.stage || Number(m.stage) === 1
  );

  let lastCorrectionIndex = -1;
  for (let i = 0; i < stage1History.length; i++) {
    const m = stage1History[i];
    if (m?.sender === 'leader' || m?.role === 'user') {
      const txt = String(m?.text || m?.content || '').trim();
      if (txt && detectNaturalCorrection(txt).isCorrection) {
        lastCorrectionIndex = i;
      }
    }
  }

  const currentCorrection = detectNaturalCorrection(currentMsg);
  const currentOverridesAnchor =
    currentCorrection.isCorrection && currentCorrection.hasSubstantiveNewContext;

  let effectiveLeaderTexts: string[] = [];
  let effectivePrevLidactaTexts: string[] = [];

  if (currentOverridesAnchor) {
    const strippedCurrent = stripNegatedAndSelfRoleClauses(currentMsg);
    effectiveLeaderTexts = [strippedCurrent || currentMsg].filter(Boolean);
    effectivePrevLidactaTexts = [];
  } else if (lastCorrectionIndex >= 0) {
    const postCorrectionMsgs = stage1History.slice(lastCorrectionIndex);
    effectiveLeaderTexts = postCorrectionMsgs
      .filter((m: any) => m?.sender === 'leader' || m?.role === 'user')
      .map((m: any) => stripNegatedAndSelfRoleClauses(String(m?.text || m?.content || '')))
      .filter((t: string) => Boolean(t) && !isMetaOrOperationalMessage(t));
    if (currentMsg && !isMetaOrOperationalMessage(currentMsg)) {
      effectiveLeaderTexts.push(stripNegatedAndSelfRoleClauses(currentMsg));
    }
    effectivePrevLidactaTexts = stage1History
      .slice(lastCorrectionIndex + 1)
      .filter((m: any) => m?.sender === 'lidacta' || m?.role === 'model')
      .map((m: any) => String(m?.text || m?.content || '').toLowerCase())
      .filter(Boolean);
  } else {
    const historyLeaderTexts = stage1History
      .filter((m: any) => m?.sender === 'leader' || m?.role === 'user')
      .map((m: any) => String(m?.text || m?.content || '').trim())
      .filter((t: string) => Boolean(t) && !isMetaOrOperationalMessage(t));

    if (historyLeaderTexts.length === 0) {
      if (sessionContext?.title && !isMetaOrOperationalMessage(sessionContext.title)) {
        effectiveLeaderTexts.push(stripNegatedAndSelfRoleClauses(sessionContext.title));
      }
      if (
        sessionContext?.initialChallenge &&
        !isMetaOrOperationalMessage(sessionContext.initialChallenge)
      ) {
        effectiveLeaderTexts.push(stripNegatedAndSelfRoleClauses(sessionContext.initialChallenge));
      }
    } else {
      effectiveLeaderTexts.push(...historyLeaderTexts.map(stripNegatedAndSelfRoleClauses));
    }

    if (currentMsg && !isMetaOrOperationalMessage(currentMsg)) {
      effectiveLeaderTexts.push(stripNegatedAndSelfRoleClauses(currentMsg));
    }

    effectivePrevLidactaTexts = stage1History
      .filter((m: any) => m?.sender === 'lidacta' || m?.role === 'model')
      .map((m: any) => String(m?.text || m?.content || '').toLowerCase())
      .filter(Boolean);
  }

  const combinedRawForAnchor = [
    ...(currentOverridesAnchor
      ? [currentMsg]
      : lastCorrectionIndex >= 0
      ? stage1History
          .slice(lastCorrectionIndex)
          .filter((m: any) => m?.sender === 'leader' || m?.role === 'user')
          .map((m: any) => String(m?.text || m?.content || ''))
          .concat(currentMsg ? [currentMsg] : [])
      : [
          ...(stage1History.length === 0
            ? [sessionContext?.initialChallenge || '', sessionContext?.title || '']
            : []),
          ...stage1History
            .filter((m: any) => m?.sender === 'leader' || m?.role === 'user')
            .map((m: any) => String(m?.text || m?.content || '')),
          currentMsg,
        ]),
  ]
    .filter(Boolean)
    .join(' ');

  const effectiveText = effectiveLeaderTexts.filter(Boolean).join(' ').trim();
  const effectiveLower = effectiveText.toLowerCase();

  return {
    effectiveText,
    effectiveLower,
    combinedRawForAnchor,
    effectivePrevLidactaTexts,
    currentCorrection,
    hasPriorCorrection: lastCorrectionIndex >= 0,
    isCleanStage1History:
      currentOverridesAnchor ||
      effectivePrevLidactaTexts.length === 0,
  };
}

function isStage3EntryMarker(text: string): boolean {
  const normalized = (text || '').trim();
  return !normalized || /^\[avanzando a etapa \d+\]$/i.test(normalized);
}

function isPureDoubtOrQuestionClause(clause: string): boolean {
  const lower = clause.trim().toLowerCase();
  if (!lower) return true;
  if (/^[¿?]/.test(lower) || /\?$/.test(lower)) return true;
  return (
    /^(?:pero|aunque|sin embargo|y\s+la\s+verdad|la\s+verdad)\s+(?:tengo dudas?|no\s+s[eé]|me\s+preocupa|tengo\s+miedo|me\s+da\s+temor|no\s+estoy\s+segur)/i.test(
      lower
    ) ||
    /^(?:tengo dudas?|no\s+s[eé]\s+(?:cu[aá]l|c[oó]mo|qu[eé])|me\s+preocupa|qu[eé]\s+(?:me\s+recomiendas|opinas|sugieres|piensas)|cu[aá]l\s+(?:conviene|es\s+mejor|me\s+recomiendas)|c[oó]mo\s+(?:combinar|hacerle|proceder)|ay[uú]dame\s+a)/i.test(
      lower
    )
  );
}

function stripLeadingAlternativeLabel(text: string): string {
  return text
    .replace(/^(?:mis\s+(?:dos|\d+)?\s*(?:alternativas|opciones)\s*(?:son|ser[ií]an)?\s*[:.-]?\s*)/i, '')
    .replace(/^(?:se\s+me\s+ocurren(?:\s+\d+|\s+dos)?\s*(?:alternativas|opciones)?\s*[:.-]?\s*)/i, '')
    .replace(/^(?:(?:opci[oó]n|alternativa)\s*\d+\s*[:.)-]\s*)/i, '')
    .replace(/^(?:\d+[.)]\s*|[-•*]\s+)/, '')
    .replace(/^(?:por\s+un\s+lado|por\s+otro\s+lado|por\s+otra\s+parte|la\s+primera(?:\s+opci[oó]n|\s+alternativa)?(?:\s+es|\s+ser[ií]a)?|la\s+segunda(?:\s+opci[oó]n|\s+alternativa)?(?:\s+es|\s+ser[ií]a)?)\s*[:,]?\s*/i, '')
    .trim();
}

function extractStage3AlternativesFromTexts(texts: string[]): string[] {
  const results: string[] = [];
  const seen = new Set<string>();

  const pushCandidate = (raw: string) => {
    const cleaned = stripLeadingAlternativeLabel(
      raw
        .replace(/\b(?:pero|aunque|sin embargo)\s+(?:tengo dudas?|no\s+s[eé]|me\s+preocupa|tengo\s+miedo|me\s+da\s+temor|no\s+estoy\s+segur).*$/i, '')
        .replace(/¿[^?]*\??/g, '')
        .replace(/[.:\s]+$/g, '')
        .trim()
    );
    if (!cleaned || cleaned.length < 12) return;
    if (isPureDoubtOrQuestionClause(cleaned)) return;
    if (/^(?:me\s+quedo\s+con|elijo|selecciono|vamos\s+con|me\s+decido\s+por|prefiero)\s+(?:la\s+)?(?:primera|segunda|esa|ambas|las\s+dos)(?:\s+opci[oó]n|\s+alternativa)?$/i.test(cleaned)) {
      return;
    }
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      results.push(cleaned.slice(0, 160));
    }
  };

  for (const rawText of texts) {
    const text = cleanConversationalText(rawText || '');
    if (!text || isStage3EntryMarker(text)) continue;

    const strippedQuestions = text.replace(/¿[^?]*\??/g, '').trim();
    const numberedSplit = strippedQuestions
      .split(/(?:^|\n|\s+)(?=(?:\d+[.)]|[-•*]|(?:opci[oó]n|alternativa)\s*\d+\s*[:.)-]?)\s+)/i)
      .map((part) => part.trim())
      .filter(Boolean);

    const hasExplicitMarkers = numberedSplit.some((part) =>
      /^(?:\d+[.)]|[-•*]|(?:opci[oó]n|alternativa)\s*\d+\s*[:.)-]?)\s+/i.test(part)
    );

    if (hasExplicitMarkers) {
      for (const part of numberedSplit) {
        if (/^(?:\d+[.)]|[-•*]|(?:opci[oó]n|alternativa)\s*\d+\s*[:.)-]?)\s+/i.test(part)) {
          pushCandidate(part);
        }
      }
      if (results.length > 0) continue;
    }

    const proseWithoutQuestions = strippedQuestions
      .split(/(?<=[.!])\s+|\n+/)
      .filter((s) => !isPureDoubtOrQuestionClause(s))
      .join(' ');

    const clauses = proseWithoutQuestions
      .split(/(?:,\s*o\s+(?:tambi[eé]n\s+|bien\s+)?|\s+o\s+(?:bien|tambi[eé]n)\s+|\s*;\s*|\bpor\s+otro\s+lado\b|\bpor\s+otra\s+parte\b|\.\s+)/i)
      .map((c) => c.trim())
      .filter(Boolean);

    const actionVerbHint = /\b(podr[ií]a|har[ií]a|ser[ií]a|hablar|conversar|reunir|junta|acuerdo|acordar|delegar|capacitar|revisar|ajustar|establecer|implementar|redistribuir|acompa[nñ]ar|pedir|negociar|definir|monitorear|seguimiento|tablero|sesi[oó]n|reuni[oó]n|retroalimentaci[oó]n|alternativa|opci[oó]n|planteo|propongo|se\s+me\s+ocurre|pienso\s+en)\b/i;

    for (const clause of clauses) {
      if (actionVerbHint.test(clause) || clauses.length >= 2) {
        pushCandidate(clause);
      }
    }
  }

  return results.slice(0, 4);
}

function extractDiagnosticVariables(
  history: any[],
  currentMsg: string,
  leaderName: string,
  sessionContext?: any
) {
  const { effectiveText, effectiveLower, combinedRawForAnchor } = buildEffectiveStage1Context(
    history,
    currentMsg,
    sessionContext
  );

  const lower = effectiveLower;
  const anchorText = stripNegatedAndSelfRoleClauses(combinedRawForAnchor).toLowerCase();

  const raiseNotAnOption = [
    'no es opción', 'no es opcion', 'no podemos', 'no hay presupuesto', 'no es viable',
    'inviable', 'descartado', 'descartada', 'descartar el aumento', 'no aumento',
    'no podemos aumentarle', 'no se puede aumentar', 'no podemos darle', 'no está contemplado',
    'no esta contemplado'
  ].some((k) => lower.includes(k));

  // 1. Casos Éticos / Faltas Graves / Delitos (robo, fuga de información, acoso)
  const isCrimeOrTheft = [
    'robo', 'robando', 'robaron', 'robó', 'robo de material', 'hurto', 'sustracción',
    'sustraccion', 'sustrajo', 'desvío de material', 'delito', 'fraude', 'almacén', 'almacen'
  ].some((k) => anchorText.includes(k) || lower.includes(k));

  // 2. Conflictos / Jerarquía / Abuso de autoridad (validando rol propio y negaciones)
  const isHierarchyOrBossConflict =
    !isCrimeOrTheft && detectHierarchyOrBossConflict(combinedRawForAnchor);

  // 3. Faltas Disciplinarias / Normativa (ausencias, vacaciones no autorizadas)
  const isDisciplinaryOrAbsenceCase = !isHierarchyOrBossConflict && !isCrimeOrTheft && [
    'vacacion', 'vacación', 'vacaciones', 'ausencia injustificada', 'ausencias injustificadas',
    'días sin permiso', 'dias sin permiso', 'sin autorizacion', 'sin autorización',
    'aviso por mensaje', 'avisó por mensaje', 'por whatsapp', 'notifico por mensaje', 'notificó por mensaje',
    'no vino a trabajar', 'abandono de trabajo', 'abandono de puesto', 'faltar al trabajo'
  ].some((k) => anchorText.includes(k) || lower.includes(k));

  const concernsSanctionOrReturn = !isHierarchyOrBossConflict && !isCrimeOrTheft && [
    'sancion', 'sanción', 'sancionar', 'regrese', 'vuelva', 'reincorpore', 'cuando llegue',
    'cómo hablar', 'como hablar', 'consecuencia', 'amonestacion', 'amonestación', 'acta administrativa',
    'despido', 'baja', 'castigo', 'proceder', 'medida', 'regreso'
  ].some((k) => lower.includes(k));

  // 4. Compensación / Exigencia salarial
  const isSalaryCase = !isCrimeOrTheft && [
    'sueldo', 'salario', 'aumento', 'aumento de sueldo', 'aumento salarial', 'pagar', 'paga',
    'remuneracion', 'remuneración', 'compensacion', 'compensación', 'tabulador', 'dinero',
    'aumenten', 'aumentar', 'renuncia', 'irse por dinero', 'oferta económica', 'oferta economica',
    'ganar mas', 'ganar más', 'exige aumento', 'exigiendo sueldo', 'pide aumento'
  ].some((k) => lower.includes(k));

  // 5. Delegación / Exceso de control / Centralización
  const isDelegationCase =
    !isCrimeOrTheft &&
    !isHierarchyOrBossConflict &&
    detectDelegationOrAutonomyCase(effectiveText || combinedRawForAnchor);

  // 6. Retroalimentación / Desempeño / Entregas
  const isTaskNonComplianceCase =
    !isHierarchyOrBossConflict &&
    !isCrimeOrTheft &&
    !isDelegationCase &&
    [
      'entrega', 'entregable', 'plazo', 'fecha límite', 'fecha limite', 'no cumple', 'incumple',
      'retraso', 'desempeño', 'desempeno', 'resultados', 'metas'
    ].some((k) => lower.includes(k));

  // 7. Motivación / Actitud
  const isAttitudeCase =
    !isHierarchyOrBossConflict &&
    !isCrimeOrTheft &&
    !isDelegationCase &&
    [
      'actitud', 'defensiva', 'desmotivacion', 'desmotivación', 'apatía', 'apatia', 'resistencia',
      'conflicto', 'roce', 'desacuerdo', 'quejas'
    ].some((k) => lower.includes(k));

  // Formulate 1: Hechos y situación (Síntesis conceptual interpretada, CERO copy-paste literal)
  let factsAndSituation = '';
  if (isCrimeOrTheft) {
    factsAndSituation = 'La situación de presunto faltante, robo de material o afectación a los bienes de la empresa en el área.';
  } else if (isHierarchyOrBossConflict) {
    factsAndSituation = 'La situación de tensión y falta de respeto experimentada en la relación o interacción con la jefatura.';
  } else if (isDisciplinaryOrAbsenceCase) {
    factsAndSituation = 'La ausencia injustificada del colaborador al tomarse días de descanso o vacaciones sin previa autorización, limitándose a avisar por mensaje.';
  } else if (isSalaryCase) {
    if (raiseNotAnOption) {
      factsAndSituation = 'El colaborador condiciona su permanencia o actitud a una exigencia salarial inmediata, mientras que en la empresa el aumento de sueldo no es una opción viable en este momento.';
    } else {
      factsAndSituation = 'El colaborador plantea una exigencia de aumento salarial inmediato y manifiesta inconformidad o intención de salida si no se le concede.';
    }
  } else if (isDelegationCase) {
    factsAndSituation = 'El equipo muestra alta dependencia para tomar decisiones y tú tiendes a supervisar de cerca o absorber revisiones operativas por temor a fallas.';
  } else if (isTaskNonComplianceCase) {
    factsAndSituation = 'El incumplimiento reiterado y desfase en las tareas o entregables prioritarios asignados al equipo.';
  } else if (isAttitudeCase) {
    factsAndSituation = 'La postura a la defensiva y la resistencia para alinearse a las tareas y acuerdos cotidianos de trabajo.';
  } else {
    factsAndSituation = 'La dinámica y los desacuerdos observados en el equipo respecto a los compromisos de trabajo cotidianos.';
  }

  // Formulate 2: Dilema del líder (Encrucijada concreta)
  let leaderDilemma = '';
  if (isCrimeOrTheft) {
    leaderDilemma = 'Actuar con apego a los protocolos legales y de Recursos Humanos o Seguridad sin precipitaciones, reuniendo evidencias sólidas antes de proceder formalmente.';
  } else if (isHierarchyOrBossConflict) {
    leaderDilemma = 'Hacer valer tus límites profesionales y defender tu dignidad y autonomía laboral con asertividad y temple, sin poner en riesgo la relación jerárquica ni la estabilidad de tu posición o la de tu equipo.';
  } else if (isDisciplinaryOrAbsenceCase) {
    if (concernsSanctionOrReturn) {
      leaderDilemma = 'Definir con Recursos Humanos la sanción o consecuencia disciplinaria correcta conforme a reglamento y sostener una conversación asertiva y firme al momento de su regreso, sin actuar desde la molestia pero sin mostrar permisividad.';
    } else {
      leaderDilemma = 'Hacer valer los acuerdos y normas operativas sin quebrantar la relación laboral, determinando con claridad la consecuencia disciplinaria proporcional a la falta.';
    }
  } else if (isSalaryCase) {
    if (raiseNotAnOption) {
      leaderDilemma = 'Sostener una conversación clara y firme para comunicarle con total transparencia que el incremento salarial no es viable, gestionando su reacción sin ceder a presiones ni desgastar la relación de trabajo.';
    } else {
      leaderDilemma = 'Dar retroalimentación firme y delimitar los compromisos laborales sin el temor a que la persona renuncie, se desmotive o genere fracturas en el equipo.';
    }
  } else if (isDelegationCase) {
    leaderDilemma = 'Soltar el control operativo y dar espacio de autonomía al equipo frente al temor de que ocurra un error crítico o no alcance tus estándares bajo tu responsabilidad.';
  } else {
    leaderDilemma = 'Abordar una conversación difícil con asertividad y firmeza, balanceando la exigencia de resultados con el cuidado del vínculo con la persona.';
  }

  // Formulate 3: Impacto y reto principal
  let impactAndMainChallenge = '';
  const expressesFatigue = ['cansad', 'agota', 'harto', 'frustra', 'estres', 'estrés', 'abrumad', 'desgaste'].some((k) => lower.includes(k));
  if (isCrimeOrTheft) {
    impactAndMainChallenge = 'Proteger la integridad del área, evitar riesgos legales para la empresa y proceder conforme a los lineamientos institucionales con total objetividad.';
  } else if (isHierarchyOrBossConflict) {
    impactAndMainChallenge = 'Frenar el desgaste emocional, recuperar la claridad estratégica y definir el mejor canal o momento para sostener una conversación asertiva y firme que restablezca el respeto mutuo.';
  } else if (isDisciplinaryOrAbsenceCase) {
    impactAndMainChallenge = 'Restablecer la disciplina y el respeto a las normas del equipo, evitando sentar un precedente negativo de permisividad o afectación a la equidad entre los demás colaboradores.';
  } else if (isSalaryCase) {
    impactAndMainChallenge = expressesFatigue
      ? 'Frenar el desgaste emocional acumulado, evitar sentar precedentes inviables en el equipo y definir con certeza el rumbo de la posición.'
      : 'Cuidar la equidad interna del equipo, proteger el clima laboral y definir con claridad el futuro de la colaboración.';
  } else if (isDelegationCase) {
    impactAndMainChallenge = 'Desarrollar autonomía real en tu equipo para reducir su dependencia y liberar tu tiempo hacia decisiones estratégicas de liderazgo.';
  } else {
    impactAndMainChallenge = expressesFatigue
      ? 'Frenar la sobrecarga mental acumulada y alinear los compromisos para que la operación fluya sin requerir tu intervención constante.'
      : 'Despejar la incertidumbre, restaurar el enfoque en las metas y cuidar el compromiso general del equipo.';
  }

  return {
    factsAndSituation,
    leaderDilemma,
    impactAndMainChallenge,
    visibleConflict: factsAndSituation,
    underlyingTension: leaderDilemma,
    emotionalImpact: impactAndMainChallenge,
  };
}

export function generateContextualCoachReply(
  stage: number,
  leaderName: string,
  userMsg: string,
  history: any[],
  sessionContext?: any
): {
  replyText: string;
  readyToAdvance: boolean;
  advancePrompt: string | null;
  detectedTheme: string;
  identifiedSkills?: string[];
  skillEntries?: LeadershipSkillEntry[];
  isTherapeuticCase: boolean;
  finalFeedback?: {
    detectedStrengths: string[];
    stageTwoSkills: string[];
    chosenActions: string[];
    stageSixLearnings: string[];
    recommendationsForAutonomy: string[];
  };
} {
  const cleanMsg = (userMsg || '').trim();
  const lowerMsg = cleanMsg.toLowerCase();

  // 1. Guardrail de límite terapéutico
  const therapeuticTerms = [
    'depresión', 'depresion', 'ansiedad clínica', 'ataque de pánico',
    'ideación suicida', 'suicidio', 'autolesión', 'no quiero vivir',
    'pastillas para dormir', 'crisis emocional severa',
  ];
  if (therapeuticTerms.some((t) => lowerMsg.includes(t))) {
    return {
      replyText: `Agradezco profundamente la confianza con la que compartes esto. Como mentora en Lidacta, mi labor se centra exclusivamente en el desarrollo de liderazgo y acuerdos laborales entre equipos. Por tu bienestar integral, este tipo de situación amerita el apoyo de un profesional de la salud mental o del área de bienestar de tu empresa. Permanezco a tu lado para cuando desees trabajar cualquier reto sobre tus equipos y liderazgo.`,
      readyToAdvance: false,
      advancePrompt: null,
      detectedTheme: 'Orientación y Límite de Rol',
      isTherapeuticCase: true,
    };
  }

  const stage1Context = stage === 1 ? buildEffectiveStage1Context(history, cleanMsg, sessionContext) : null;

  // 2. Reacción directa ante correcciones del usuario ("te confundiste", "eso no es lo que me preocupa", o correcciones naturales)
  const isDirectCorrection =
    stage === 1
      ? Boolean(stage1Context?.currentCorrection.isCorrection)
      : [
          'te confundiste', 'te confundes', 'eso no es lo que me preocupa', 'no es lo que me preocupa',
          'no me preocupa eso', 'te estás equivocando', 'te estas equivocando', 'te equivocaste',
          'no me entendiste', 'no me has entendido', 'no me comprendiste', 'no es por ahí', 'no es por ahi', 'no dije eso',
          'entendiste mal', 'comprendiste mal', 'no es ese el problema', 'no es ese mi problema',
          'te fuiste por otro lado', 'no estás entendiendo', 'no estas entendiendo'
        ].some((t) => lowerMsg.includes(t));

  if (isDirectCorrection && stage === 1 && !stage1Context?.currentCorrection.hasSubstantiveNewContext) {
    return {
      replyText: `Una disculpa por la confusión, ${leaderName}; te agradezco la aclaración.\n\nPara enfocar exactamente lo que necesitas: ¿qué es lo que más te preocupa en este momento respecto a esta situación y qué detalles adicionales nos faltan por poner sobre la mesa?`,
      readyToAdvance: false,
      advancePrompt: null,
      detectedTheme: 'Reorientación por Corrección',
      isTherapeuticCase: false,
    };
  }

  // 3. Manejo de meta-conversación, aclaraciones o confusión
  const isConfusion =
    !(stage === 1 && stage1Context?.currentCorrection.hasSubstantiveNewContext) &&
    isMetaOrOperationalMessage(cleanMsg);
  if (isConfusion && stage === 1) {
    const anchorForConfusion = (
      stage1Context?.effectiveLower ||
      stripNegatedAndSelfRoleClauses(cleanMsg).toLowerCase()
    );
    const rawAnchorForBoss = stage1Context?.combinedRawForAnchor || cleanMsg;

    const isCrimeOrTheftConfusion = [
      'robo', 'robando', 'robaron', 'robó', 'robo de material', 'hurto', 'sustracción',
      'sustraccion', 'sustrajo', 'desvío de material', 'delito', 'fraude', 'almacén', 'almacen'
    ].some((k) => anchorForConfusion.includes(k));

    const isBossConfusion = !isCrimeOrTheftConfusion && detectHierarchyOrBossConflict(rawAnchorForBoss);

    const isDisciplinaryConfusion = !isBossConfusion && !isCrimeOrTheftConfusion && [
      'vacacion', 'vacación', 'vacaciones', 'ausencia injustificada', 'ausencias injustificadas',
      'días sin permiso', 'dias sin permiso', 'sin autorizacion', 'sin autorización',
      'aviso por mensaje', 'avisó por mensaje', 'notifico por mensaje', 'notificó por mensaje',
      'no vino a trabajar', 'abandono de trabajo', 'abandono de puesto', 'faltar al trabajo'
    ].some((k) => anchorForConfusion.includes(k));

    const isSalaryConfusion = !isCrimeOrTheftConfusion && [
      'sueldo', 'salario', 'aumento', 'aumento salarial', 'dinero', 'remuneracion', 'remuneración',
      'compensacion', 'compensación', 'pagar', 'paga', 'exigiendo sueldo', 'pide aumento'
    ].some((k) => anchorForConfusion.includes(k));

    const isDelegationConfusion =
      !isBossConfusion && !isCrimeOrTheftConfusion && detectDelegationOrAutonomyCase(anchorForConfusion);

    const isDeliveryConfusion = !isBossConfusion && !isCrimeOrTheftConfusion && !isDelegationConfusion && [
      'entrega', 'entregables', 'plazo', 'fecha limite', 'fecha límite', 'retraso', 'retrasos',
      'no cumple', 'incumple', 'desempeño', 'calidad', 'actitud', 'defensiva', 'desmotivacion'
    ].some((k) => anchorForConfusion.includes(k));

    let simplifiedQuestion = '';
    if (isCrimeOrTheftConfusion) {
      simplifiedQuestion = `Te lo planteo de forma mucho más directa y sencilla, ${leaderName}: sobre lo ocurrido con el material o almacén, ¿cuentan ya con registros o evidencias claras de lo que pasó, o alguien en Recursos Humanos o Seguridad ya fue informado?`;
    } else if (isBossConfusion) {
      simplifiedQuestion = `Te lo pongo en palabras muy sencillas y directas, ${leaderName}: sobre lo que viviste con tu jefe en esa reunión, ¿qué fue exactamente lo que él dijo o hizo frente a los demás, y pudiste decirle algo en ese momento o no se pudo reaccionar?`;
    } else if (isDisciplinaryConfusion) {
      simplifiedQuestion = `Te lo formulo de manera más clara y simple, ${leaderName}: respecto al colaborador que se tomó los días sin autorización, ¿qué tareas urgentes quedaron afectadas en el equipo y qué reglamento interno tienen para atender una falta así?`;
    } else if (isSalaryConfusion) {
      simplifiedQuestion = `Te lo pregunto de forma más clara y cotidiana, ${leaderName}: sobre este colaborador que pide más sueldo, ¿cuánto incremento está solicitando y qué margen real tiene la empresa para considerar o descartar esa petición?`;
    } else if (isDelegationConfusion) {
      simplifiedQuestion = `Te lo planteo de forma más directa y concreta, ${leaderName}: sobre esa dependencia de tu equipo al consultarte o cuando terminas interviniendo en su trabajo, ¿en qué tipo de decisiones concretas pasa más seguido y qué te preocupa que suceda si los dejas resolver por su cuenta?`;
    } else if (isDeliveryConfusion) {
      simplifiedQuestion = `Te lo pregunto de forma más clara y concreta, ${leaderName}: sobre los retrasos o la postura del colaborador en las entregas, ¿cuáles eran las fechas y compromisos exactos pactados y qué te respondió cuando hablaste con él?`;
    } else {
      simplifiedQuestion = `Te lo planteo de forma más sencilla y aterrizada, ${leaderName}: sobre la situación que me compartiste con tu equipo, ¿qué fue exactamente lo que ocurrió en la última conversación con las personas involucradas y qué es lo que más te preocupa si no se resuelve pronto?`;
    }

    return {
      replyText: simplifiedQuestion,
      readyToAdvance: false,
      advancePrompt: null,
      detectedTheme: 'Clarificación de Pregunta',
      isTherapeuticCase: false,
    };
  }

  // 4. Detección de matices o restricciones añadidas por el líder tras el resumen
  const isNuanceOrConstraint = [
    'no es opción', 'no es opcion', 'no podemos aumentar', 'no podemos darle',
    'no hay presupuesto', 'no es viable', 'inviable', 'descartado', 'descartada',
    'descartar el aumento', 'descartar', 'no aumentarle', 'no se puede aumentar',
    'no hay aumento', 'no le podemos subir', 'no hay dinero', 'ojo', 'un detalle', 'no quiero que', 'no está sobre la mesa',
    'no esta sobre la mesa', 'no está contemplado', 'no esta contemplado',
    'no podemos pagar', 'no es posible aumentarle', 'imposible aumentar'
  ].some((t) => lowerMsg.includes(t)) && !stage1Context?.currentCorrection.hasSubstantiveNewContext;

  if (isNuanceOrConstraint && stage === 1) {
    const { factsAndSituation, leaderDilemma, impactAndMainChallenge } = extractDiagnosticVariables(history, cleanMsg, leaderName, sessionContext);
    return {
      replyText: `Gracias por esa precisión fundamental, ${leaderName}. Tener claro que esa vía no es una opción viable cambia por completo el panorama y nos evita plantear salidas poco realistas.\n\nActualizo el mapa de la situación incorporando este matiz:\n\n• **Hechos y situación:** ${factsAndSituation}\n• **Dilema del líder:** ${leaderDilemma}\n• **Impacto y reto principal:** ${impactAndMainChallenge}\n\nCon este ajuste descartando esa opción, ¿este resumen refleja fielmente el reto que quieres abordar? Si es así, estamos listos para dar el siguiente paso hacia la Etapa 2 (Analizar perspectivas y habilidades), donde exploraremos cómo vive la otra parte la situación y qué herramientas de liderazgo necesitas poner en juego.`,
      readyToAdvance: false,
      advancePrompt: null,
      detectedTheme: 'Integración de Matices y Re-validación',
      isTherapeuticCase: false,
    };
  }

  // 5. Petición explícita de NO avanzar o entender mejor / desglosar
  const wantsToPauseOrNotAdvance = [
    'no quiero avanzar', 'no avancemos', 'no pasar a la etapa 2', 'no quiero pasar a la etapa 2',
    'espera', 'esperate', 'espérate', 'aun no', 'aún no', 'todavia no', 'todavía no',
    'no estoy listo', 'no tan rapido', 'no tan rápido', 'despacio', 'vamos muy rapido', 'vamos muy rápido',
    'necesito entender', 'entender mejor', 'profundizar', 'desglosar', 'desglosa',
    'ayudame a entender', 'ayúdame a entender', 'variables', 'muchas cosas mezcladas',
    'no entiendo las variables', 'analizar mejor', 'detengamonos', 'detengámonos',
    'quiero profundizar', 'desglosame', 'desglósame', 'no pasar', 'detenernos',
    'ir despacio', 'frena', 'frenemos', 'parar', 'no avanzar'
  ].some((t) => lowerMsg.includes(t));

  if (wantsToPauseOrNotAdvance && stage === 1) {
    const { factsAndSituation, leaderDilemma, impactAndMainChallenge } = extractDiagnosticVariables(history, cleanMsg, leaderName, sessionContext);
    return {
      replyText: `Te escucho con total atención, ${leaderName}. Frenamos el paso: no vamos a avanzar a la Etapa 2 hasta que tengamos total claridad sobre lo que estás viviendo.\n\nPara devolverte valor visible y ayudarte a ordenar las variables que hoy se sienten mezcladas, desgloso lo que he escuchado en tu relato:\n\n• **Hechos y situación:** ${factsAndSituation}\n• **Dilema del líder:** ${leaderDilemma}\n• **Impacto y reto principal:** ${impactAndMainChallenge}\n\nMirando este mapa con calma:\n1. De estos tres frentes, ¿cuál sientes que es el que genera mayor fricción o te cuesta más trabajo manejar en este momento?\n2. ¿Sientes que este desglose captura con precisión lo que estás viviendo, o hay alguna variable clave que se nos esté escapando?`,
      readyToAdvance: false,
      advancePrompt: null,
      detectedTheme: 'Desglose Diagnóstico',
      isTherapeuticCase: false,
    };
  }

  // 6. Cierre de Etapa 1 guiado con preview de valor (cuando el usuario confirma expresamente y SIN matices nuevos)
  const userConfirmsBreakdownOrReady = [
    'tiene sentido', 'tiene todo el sentido', 'totalmente', 'exacto',
    'asi es', 'así es', 'de acuerdo', 'estoy listo', 'ahora si', 'ahora sí',
    'avancemos', 'pasemos a la etapa 2', 'listo para avanzar', 'me queda claro',
    'tiene mucha razon', 'tiene mucha razón', 'me hace sentido', 'hace sentido',
    'me parece bien avanzar', 'podemos pasar a la etapa 2', 'pasemos a la siguiente',
    'refleja fielmente', 'refleja lo que vivo', 'si, avancemos', 'sí, avancemos'
  ].some((t) => lowerMsg.includes(t));

  if (userConfirmsBreakdownOrReady && !isNuanceOrConstraint && !isDirectCorrection && stage === 1) {
    return {
      replyText: `Me da mucho gusto que tengamos este mapa claro y alineado, ${leaderName}. Al tener delimitado con precisión lo que ocurre y tu encrucijada como líder, ¿estás de acuerdo en que pasemos a la Etapa 2 (Analizar perspectivas y habilidades), donde exploraremos cómo percibe la situación la otra parte y qué habilidades necesitas activar para destrabarla?`,
      readyToAdvance: true,
      advancePrompt: 'Avanzar a Etapa 2: Analizar perspectivas y habilidades',
      detectedTheme: 'Cierre de Etapa 1 Guiado',
      isTherapeuticCase: false,
    };
  }

  // 7. Pregunta repetida
  const isQuestionRepetitionComplaint = [
    'de nuevo la misma pregunta', 'otra vez la misma pregunta', 'ya te respondí esa pregunta',
    'ya te respondi esa pregunta', 'ya te contesté eso', 'ya te conteste eso', 'repetitivo'
  ].some((t) => lowerMsg.includes(t));

  if (isQuestionRepetitionComplaint && stage === 1) {
    return {
      replyText: `Agradezco tu aclaración, ${leaderName}. Tomo nota de lo que ya compartiste para no hacerte repetir. Para ir al punto clave: desde tu perspectiva, ¿cuál es el obstáculo principal que sientes que impide resolver esto con firmeza y qué resultado concreto necesitas asegurar hoy con tu equipo?`,
      readyToAdvance: false,
      advancePrompt: null,
      detectedTheme: 'Clarificación de Causa Raíz',
      isTherapeuticCase: false,
    };
  }

  // 8. Flujo dinámico de Etapa 1: Exploración narrativa adaptada al pilar
  if (stage === 1 && stage1Context) {
    const effectiveLower = stage1Context.effectiveLower;
    const rawAnchor = stage1Context.combinedRawForAnchor;
    const justCorrectedWithContext =
      stage1Context.currentCorrection.isCorrection &&
      stage1Context.currentCorrection.hasSubstantiveNewContext;

    const isCrimeOrTheft = [
      'robo', 'robando', 'robaron', 'robó', 'robo de material', 'hurto', 'sustracción',
      'sustraccion', 'sustrajo', 'desvío de material', 'delito', 'fraude'
    ].some((k) => effectiveLower.includes(k));

    const isHierarchyOrBossConflict =
      !isCrimeOrTheft && detectHierarchyOrBossConflict(rawAnchor);

    const isDisciplinaryOrAbsenceCase = !isHierarchyOrBossConflict && !isCrimeOrTheft && [
      'vacacion', 'vacación', 'vacaciones', 'ausencia injustificada', 'ausencias injustificadas',
      'días sin permiso', 'dias sin permiso', 'sin autorizacion', 'sin autorización',
      'aviso por mensaje', 'avisó por mensaje', 'notifico por mensaje', 'notificó por mensaje',
      'no vino a trabajar', 'abandono de trabajo', 'abandono de puesto', 'faltar al trabajo'
    ].some((k) => effectiveLower.includes(k));

    const isSalaryIssue = !isCrimeOrTheft && [
      'sueldo', 'salario', 'aumento', 'aumento salarial', 'dinero', 'remuneracion', 'remuneración',
      'compensacion', 'compensación', 'pagar', 'paga', 'exigiendo sueldo', 'pide aumento'
    ].some((k) => effectiveLower.includes(k));

    const isDelegation =
      !isCrimeOrTheft &&
      !isHierarchyOrBossConflict &&
      detectDelegationOrAutonomyCase(effectiveLower);

    const isAttitudeOrDelivery =
      !isHierarchyOrBossConflict &&
      !isCrimeOrTheft &&
      !isDelegation &&
      [
        'entrega', 'entregables', 'plazo', 'fecha limite', 'fecha límite', 'retraso', 'retrasos',
        'no cumple', 'incumple', 'desempeño', 'calidad', 'actitud', 'defensiva', 'desmotivacion',
        'desmotivación', 'resistencia', 'apatia', 'apatía', 'compromiso'
      ].some((k) => effectiveLower.includes(k));

    const prevLidactaTexts = stage1Context.effectivePrevLidactaTexts;
    const isCleanHistory = stage1Context.isCleanStage1History;
    const ackPrefix = justCorrectedWithContext
      ? `Disculpa la confusión anterior, ${leaderName}; gracias por aclararlo. `
      : '';

    if (isCleanHistory) {
      if (isCrimeOrTheft) {
        return {
          replyText: `${ackPrefix}Una situación que involucra robo de material o faltas a la integridad y legalidad en la empresa es un hecho de máxima gravedad que trasciende el manejo habitual de equipo, ${leaderName}.\n\nPara evaluar los hechos con rigor y evitar pasos en falso: ¿cuáles son las evidencias concretas con las que se cuenta hasta ahora, qué protocolos existen en la empresa con Recursos Humanos o Seguridad, y la persona involucrada ya fue confrontada directamente?`,
          readyToAdvance: false,
          advancePrompt: null,
          detectedTheme: 'Falta Grave y Protocolos Internos/Seguridad',
          isTherapeuticCase: false,
        };
      }

      if (isHierarchyOrBossConflict) {
        return {
          replyText: `${ackPrefix}Que ocurra un abuso de autoridad o una falta de respeto de tu jefatura en público frente a otros colaboradores es una situación inaceptable que vulnera tu liderazgo y genera un desgaste severo, ${leaderName}.\n\nPara enfocar la situación con claridad estratégica: ¿cuál era el contexto de la junta o reunión cuando esto ocurrió, hubo alguna reacción de tu parte o del equipo en ese instante, y se trata de un comportamiento repetitivo del jefe o de un hecho aislado?`,
          readyToAdvance: false,
          advancePrompt: null,
          detectedTheme: 'Falta de Respeto y Relación con Jefatura',
          isTherapeuticCase: false,
        };
      }

      if (isDisciplinaryOrAbsenceCase) {
        return {
          replyText: `${ackPrefix}Que un colaborador se tome días sin autorización previa y solo lo notifique por mensaje es una falta grave a los acuerdos del equipo y a la disciplina operativa, ${leaderName}.\n\nPara dimensionar la gravedad y actuar con la firmeza debida: ¿qué impacto operativo inmediato está teniendo esto en la continuidad de las tareas del equipo, y existen políticas, precedentes o procesos disciplinarios claros en la empresa para atender un caso así?`,
          readyToAdvance: false,
          advancePrompt: null,
          detectedTheme: 'Falta Disciplinaria y Normativa',
          isTherapeuticCase: false,
        };
      }

      if (isSalaryIssue) {
        return {
          replyText: `${ackPrefix}Que un colaborador condicione su permanencia o actitud exigiendo un incremento de sueldo inmediato genera una presión delicada sobre tu liderazgo y sobre la equidad interna del equipo, ${leaderName}.\n\nPara dimensionar el escenario completo: ¿qué expectativas puntuales ha puesto sobre la mesa, y qué políticas o márgenes de tabulador existen en la empresa para una revisión de este tipo?`,
          readyToAdvance: false,
          advancePrompt: null,
          detectedTheme: 'Exigencia Salarial y Equidad',
          isTherapeuticCase: false,
        };
      }

      if (isDelegation) {
        return {
          replyText: `${ackPrefix}La sobrecarga provocada por absorber tareas o la dificultad para soltar el control desgasta tu energía y limita la autonomía del equipo, ${leaderName}.\n\nPara clarificar el punto de partida: ¿cuáles son las tareas o decisiones específicas que hoy más te cuesta delegar y qué temores o riesgos visualizas si permites que otros las asuman?`,
          readyToAdvance: false,
          advancePrompt: null,
          detectedTheme: 'Delegación y Claridad de Roles',
          isTherapeuticCase: false,
        };
      }

      if (isAttitudeOrDelivery) {
        return {
          replyText: `${ackPrefix}Que existan fallas recurrentes en las entregas y una postura a la defensiva desgasta la dinámica del equipo y compromete los resultados que debes entregar, ${leaderName}.\n\nPara basarnos en hechos concretos y verificables: ¿cuáles fueron los acuerdos y plazos específicos que pactaron para esa tarea, y qué conversación previa directa has tenido con la persona sobre este incumplimiento?`,
          readyToAdvance: false,
          advancePrompt: null,
          detectedTheme: 'Acuerdos de Entrega y Desempeño',
          isTherapeuticCase: false,
        };
      }

      return {
        replyText: `${ackPrefix}Comprendo la complejidad de la situación que estás enfrentando en tu área y el impacto que esto genera en tu liderazgo, ${leaderName}.\n\nPara profundizar en los hechos concretos y evitar suposiciones: ¿cómo se originó esta situación y qué hechos observables han ocurrido recientemente entre las personas involucradas?`,
        readyToAdvance: false,
        advancePrompt: null,
        detectedTheme: 'Mapeo de Hechos',
        isTherapeuticCase: false,
      };
    }

    const hasExploredInitialPilar = prevLidactaTexts.some((t: string) =>
      t.includes('evidencias concretas') || t.includes('contexto de la junta') || t.includes('impacto operativo inmediato') ||
      t.includes('expectativas puntuales') || t.includes('acuerdos y plazos específicos') || t.includes('te cuesta delegar')
    );

    // Si aún no se indaga sobre el impacto o antecedentes, continuar la conversación narrativa
    if (!hasExploredInitialPilar) {
      if (isCrimeOrTheft) {
        return {
          replyText: `Comprendo la gravedad de este hecho sobre los bienes de la empresa, ${leaderName}. Para dimensionar la situación con rigor: ¿qué impacto operativo o de seguridad inmediata ha tenido el faltante, y qué protocolos formales existen con Recursos Humanos o Seguridad Patrimonial para proceder?`,
          readyToAdvance: false,
          advancePrompt: null,
          detectedTheme: 'Protocolos de Seguridad Patrimonial',
          isTherapeuticCase: false,
        };
      }

      if (isHierarchyOrBossConflict) {
        return {
          replyText: `Comprendo el impacto que tiene este abuso de autoridad de la jefatura, ${leaderName}. Para enfocar cómo abordarlo: ¿has tenido la oportunidad de conversar en privado con tu jefe sobre este hecho específico, o cómo ha sido la dinámica de comunicación entre ustedes antes de esta situación?`,
          readyToAdvance: false,
          advancePrompt: null,
          detectedTheme: 'Relación con Jefatura',
          isTherapeuticCase: false,
        };
      }

      if (isDisciplinaryOrAbsenceCase) {
        return {
          replyText: `Entiendo el impacto operativo que describes, ${leaderName}. Para asegurar que cualquier medida cuente con el debido sustento: ¿qué antecedentes o llamados de atención previos existen con esta persona sobre el cumplimiento de normas, y qué postura asumió cuando se le señalaron?`,
          readyToAdvance: false,
          advancePrompt: null,
          detectedTheme: 'Antecedentes Disciplinarios',
          isTherapeuticCase: false,
        };
      }

      if (isSalaryIssue) {
        return {
          replyText: `Tenemos delimitado el contexto salarial, ${leaderName}. Desde el plano de la gestión diaria: ¿cómo ha impactado esta inconformidad en su compromiso y desempeño operativo, y qué conversación has tenido con él sobre su valor y futuro en el equipo?`,
          readyToAdvance: false,
          advancePrompt: null,
          detectedTheme: 'Desempeño y Compensación',
          isTherapeuticCase: false,
        };
      }

      return {
        replyText: `Te escucho con atención, ${leaderName}. Para terminar de mapear el impacto real antes de estructurar el análisis: ¿de qué manera específica está afectando esta situación el clima de trabajo, los resultados del área o tu propia tranquilidad en el día a día?`,
        readyToAdvance: false,
        advancePrompt: null,
        detectedTheme: 'Profundización de Impacto',
        isTherapeuticCase: false,
      };
    }

    // Cierre mediante Resumen de Validación con Preview de Valor hacia la Etapa 2
    const { factsAndSituation, leaderDilemma, impactAndMainChallenge } = extractDiagnosticVariables(history, cleanMsg, leaderName, sessionContext);
    return {
      replyText: `Con esta información tenemos un panorama sólido y completo de la situación, ${leaderName}. Te comparto un breve resumen sintético de lo que hemos identificado:\n\n• **Hechos y situación:** ${factsAndSituation}\n• **Dilema del líder:** ${leaderDilemma}\n• **Impacto y reto principal:** ${impactAndMainChallenge}\n\n¿Este resumen refleja con claridad lo que estás viviendo? Si es así, estamos listos para dar el siguiente paso hacia la Etapa 2 (Analizar perspectivas y habilidades), donde exploraremos cómo vive la otra parte la situación y qué herramientas de liderazgo necesitas poner en juego.`,
      readyToAdvance: false,
      advancePrompt: null,
      detectedTheme: 'Resumen de Validación Etapa 1',
      isTherapeuticCase: false,
    };
  }

  if (stage === 2) {
    const existingEntries =
      Array.isArray(sessionContext?.skillEntries) && sessionContext.skillEntries.length > 0
        ? sessionContext.skillEntries
        : [];
    const existingNames =
      existingEntries.length > 0
        ? getActiveSkillNames(existingEntries)
        : normalizeExistingSessionSkills(sessionContext?.identifiedSkills || []);

    if (existingNames.length > 0) {
      return {
        replyText: `Tomando en cuenta las habilidades que ya identificamos (${existingNames.join(', ')}), ${leaderName}, ¿qué conductas concretas o reacciones de la otra parte confirman cómo estás abordando esta situación?`,
        readyToAdvance: true,
        advancePrompt: 'Avanzar a Etapa 3: Diseñar alternativas',
        detectedTheme: 'Perspectivas y Habilidades',
        identifiedSkills: existingNames,
        skillEntries: existingEntries,
        isTherapeuticCase: false,
      };
    }

    return {
      replyText: `Al analizar esto con mayor profundidad, ${leaderName}: si te pones en los zapatos de la otra parte, ¿cómo crees que percibe esta situación? Y para identificar con precisión qué habilidad necesitas fortalecer, cuéntame un ejemplo concreto de qué hiciste o dejaste de hacer frente a este reto.`,
      readyToAdvance: false,
      advancePrompt: null,
      detectedTheme: 'Perspectivas y Habilidades',
      identifiedSkills: [],
      skillEntries: [],
      isTherapeuticCase: false,
    };
  }

  if (stage === 3) {
    const normalizedUserMsg = cleanConversationalText(userMsg || '');
    const isEntryMarker = isStage3EntryMarker(normalizedUserMsg);

    const historyArray = Array.isArray(history) ? history : [];
    const hasNumericStages = historyArray.some((m: any) => typeof m?.stage === 'number');

    const stage3History = hasNumericStages
      ? historyArray.filter((m: any) => m?.stage === 3)
      : (() => {
          const openingIdx = historyArray.findIndex((m: any) => {
            const isCoach = m?.sender === 'lidacta' || m?.role === 'model';
            const txt = String(m?.text || m?.content || '').toLowerCase();
            return (
              isCoach &&
              (txt.includes('para diseñar las posibles salidas') ||
                txt.includes('alternativas o caminos de solución'))
            );
          });
          return openingIdx >= 0 ? historyArray.slice(openingIdx) : [];
        })();

    const priorStage3LeaderTexts = stage3History
      .filter((m: any) => m?.sender === 'leader' || m?.role === 'user')
      .map((m: any) => cleanConversationalText(String(m?.text || m?.content || '')))
      .filter((t: string) => Boolean(t) && !isStage3EntryMarker(t));

    const savedAlternatives: string[] = Array.isArray(sessionContext?.leaderAlternatives)
      ? sessionContext.leaderAlternatives
          .map((a: any) => cleanConversationalText(String(a || '')))
          .filter(Boolean)
      : [];

    const hasCurrentLeaderReply = !isEntryMarker && normalizedUserMsg.length > 0;
    const isInitial =
      !hasCurrentLeaderReply &&
      priorStage3LeaderTexts.length === 0 &&
      savedAlternatives.length === 0;

    if (isInitial) {
      return {
        replyText: `Para diseñar las posibles salidas, ${leaderName}, quiero escucharte a ti primero:\n\n¿Qué alternativas o caminos de solución visualizas tú para resolver esta problemática? Piensa en al menos 2 opciones (por ejemplo, una conversación directa de alineación, una revisión estructurada de acuerdos o un ajuste en la dinámica de seguimiento). ¿Qué se te ocurre?`,
        readyToAdvance: false,
        advancePrompt: null,
        detectedTheme: 'Diseño de Alternativas',
        isTherapeuticCase: false,
      };
    }

    const currentLower = normalizedUserMsg.toLowerCase();
    const currentAlternatives = hasCurrentLeaderReply
      ? extractStage3AlternativesFromTexts([normalizedUserMsg])
      : [];
    const priorAlternatives = [
      ...savedAlternatives,
      ...extractStage3AlternativesFromTexts(priorStage3LeaderTexts),
    ].filter((alt, idx, arr) => arr.findIndex((x) => x.toLowerCase() === alt.toLowerCase()) === idx);

    const allKnownAlternatives = [...currentAlternatives, ...priorAlternatives]
      .filter((alt, idx, arr) => arr.findIndex((x) => x.toLowerCase() === alt.toLowerCase()) === idx)
      .slice(0, 4);

    const expressesDoubt =
      /(\bduda|\bdudas\b|\bno s[eé]\b|\bno estoy segur|\bme preocupa|\btengo miedo|\btemor|\bincertidumbre|\bme cuesta|\bconfundid|\binsegur|\bdefensiv|\brechazo|\bcomplicad|\bdif[ií]cil decidir|\bno me queda claro|\bindecis)/i.test(
        currentLower
      );

    const requestsGuidance =
      /(\bqu[eé] me recomiendas|\bqu[eé] sugieres|\bqu[eé] opinas|\bqu[eé] ves mejor|\bcu[aá]l conviene|\bcu[aá]l elegir|\bcu[aá]l es mejor|\bay[uú]dame|\borientaci[oó]n|\bgu[ií]a|\bconsejo|\bc[oó]mo combinar|\bcombinarlas|\bmezclarlas|\bintegrarlas|\bqu[eé] camino|\bqu[eé] har[ií]as|\bc[oó]mo ves|\bme orientas|\bqu[eé] me aconsejas)/i.test(
        currentLower
      ) || /\?/.test(normalizedUserMsg);

    const exploresConsequencesOrObstacles =
      /(\bconsecuencia|\bimpacto|\befecto|\bobst[aá]culo|\bbarrera|\bfreno|\bresistencia|\briesgo|\bdesventaja|\bcontra\b|\bsiguiente paso|\bpr[oó]ximo paso|\bc[oó]mo empezar|\bpor d[oó]nde empezar|\breacci[oó]n|\bqu[eé] pasar[ií]a|\bqu[eé] pasa si)/i.test(
        currentLower
      );

    const explicitlySelectsPath =
      !expressesDoubt &&
      !requestsGuidance &&
      !/\?/.test(normalizedUserMsg) &&
      /(\bme quedo con\b|\belijo\b|\bselecciono\b|\bvamos con\b|\bme decido por\b|\bprefiero (?:la|esa|esta|ambas)\b|\bopt[oó] por\b|\btomar[eé] (?:la|esa)\b|\baplicar[eé] (?:la|esa|ambas|las dos)\b|\bhar[eé] (?:la|esa|las dos|ambas)\b|\bvoy a (?:aplicar|implementar|elegir|combinar|hacer)\b|\best[aá] decidido\b|\bya eleg[ií]\b|\bavancemos con esa\b|\bme parece mejor la\b)/i.test(
        currentLower
      );

    const alternativesSummaryBlock =
      allKnownAlternatives.length >= 2
        ? allKnownAlternatives.map((alt, idx) => `${idx + 1}. ${alt}`).join('\n')
        : allKnownAlternatives.length === 1
        ? `• ${allKnownAlternatives[0]}`
        : '';

    // 1. El líder ya eligió explícitamente una alternativa: confirmar elección, detener comparación y habilitar avance
    if (explicitlySelectsPath && (allKnownAlternatives.length > 0 || priorStage3LeaderTexts.length > 0)) {
      const selectedSnippet = normalizedUserMsg.slice(0, 180);
      const matchedChosen =
        allKnownAlternatives.find((alt) => currentLower.includes(alt.toLowerCase().slice(0, 20))) ||
        (/primera|opci[oó]n\s*1|alternativa\s*1/i.test(currentLower) ? allKnownAlternatives[0] : undefined) ||
        (/segunda|opci[oó]n\s*2|alternativa\s*2/i.test(currentLower) ? allKnownAlternatives[1] : undefined) ||
        selectedSnippet;

      return {
        replyText: `Gracias por confirmarlo, ${leaderName}. Confirmo tu decisión elegida: "${matchedChosen}".\n\nRecuerda: **tú eres quien decide y conduce la acción**, y contar con esta ruta definida nos permite prepararla o convertirla en un plan concreto.\n\nSi lo deseas, podemos pasar a la **Etapa 4 (simulación opcional)** para ensayar cómo plantearlo antes de llevarlo a la realidad, o avanzar directamente a estructurar tu Plan de Acción en la Etapa 5.`,
        readyToAdvance: true,
        advancePrompt: 'Ir a Etapa 4: Practicar antes de actuar (opcional)',
        detectedTheme: 'Diseño de Alternativas',
        ...(allKnownAlternatives.length > 0 ? { suggestedAlternatives: allKnownAlternatives } : {}),
        isTherapeuticCase: false,
      };
    }

    // 2. El líder propuso alternativas y expresa dudas, pide orientación o explora consecuencias
    if (
      allKnownAlternatives.length > 0 &&
      (expressesDoubt || requestsGuidance || exploresConsequencesOrObstacles)
    ) {
      const intro =
        currentAlternatives.length > 0
          ? `Gracias por compartir tus opciones, ${leaderName}. Veo claramente lo que estás poniendo sobre la mesa:`
          : `Retomo las alternativas que ya planteaste en esta etapa, ${leaderName}:`;

      const doubtOrFocusBlock = expressesDoubt
        ? 'Es completamente válido tener reservas antes de actuar; observar ese riesgo desde ahora te ayuda a cuidar el manejo de la situación.'
        : exploresConsequencesOrObstacles
        ? 'Analizar de frente los posibles obstáculos y consecuencias te da mucha mayor precisión antes de dar el paso.'
        : 'Con gusto te ayudo a contrastar tus opciones para que decidas con mayor claridad.';

      const closingQuestion =
        allKnownAlternatives.length >= 2
          ? 'Con base en estas opciones que tú propusiste, ¿qué consecuencia o reacción te pesa más en cada una, o ves viable iniciar con una y complementarla después con la otra?'
          : 'Pensando en esa alternativa que propusiste, ¿qué obstáculo concreto ves en tu equipo o interlocutor y qué ajuste te ayudaría a sentirte más seguro para dar el primer paso?';

      return {
        replyText: `${intro}\n${alternativesSummaryBlock}\n\n${doubtOrFocusBlock}\n\n${closingQuestion}`,
        readyToAdvance: false,
        advancePrompt: null,
        detectedTheme: 'Diseño de Alternativas',
        ...(allKnownAlternatives.length > 0 ? { suggestedAlternatives: allKnownAlternatives } : {}),
        isTherapeuticCase: false,
      };
    }

    // 3. El líder propuso alternativas sin haber elegido todavía
    if (currentAlternatives.length > 0) {
      if (currentAlternatives.length === 1) {
        return {
          replyText: `Gracias por compartir esta primera alternativa concreta, ${leaderName}:\n${alternativesSummaryBlock}\n\n¿Qué posible obstáculo ves en esta opción o qué otra alternativa distinta podrías considerar antes de elegir con cuál quedarte?`,
          readyToAdvance: false,
          advancePrompt: null,
          detectedTheme: 'Diseño de Alternativas',
          ...(allKnownAlternatives.length > 0 ? { suggestedAlternatives: allKnownAlternatives } : {}),
          isTherapeuticCase: false,
        };
      }

      return {
        replyText: `Tomo nota de las alternativas concretas que acabas de proponer, ${leaderName}:\n${alternativesSummaryBlock}\n\n¿Cuál de estas alternativas te resulta más viable para avanzar, o qué duda te gustaría explorar sobre ellas?`,
        readyToAdvance: false,
        advancePrompt: null,
        detectedTheme: 'Diseño de Alternativas',
        ...(allKnownAlternatives.length > 0 ? { suggestedAlternatives: allKnownAlternatives } : {}),
        isTherapeuticCase: false,
      };
    }

    // 4. El líder responde con dudas sin haber listado alternativas aún
    const snippet = normalizedUserMsg.slice(0, 160);
    return {
      replyText: `Te escucho, ${leaderName}. Tomo en cuenta lo que compartes ("${snippet}").\n\nDe lo que te genera duda en este momento, ¿qué consecuencia es la que más te preocupa o qué primer paso tentativo ves más manejable?`,
      readyToAdvance: false,
      advancePrompt: null,
      detectedTheme: 'Diseño de Alternativas',
      isTherapeuticCase: false,
    };
  }

  if (stage === 4) {
    const stage4Result = buildStage4PracticeFallbackReply({
      leaderName,
      userMessage: cleanMsg,
      conversationHistory: history,
      sessionData: sessionContext,
      isPracticeMode: Boolean(sessionContext?.isPracticeMode),
    });
    return {
      replyText: stage4Result.replyText,
      readyToAdvance: true,
      advancePrompt:
        stage4Result.scenarioType === 'invitation'
          ? 'Avanzar a Etapa 5: Actuar (Plan de Acción)'
          : 'Concluir práctica y definir plan de acción (Etapa 5)',
      detectedTheme: 'Práctica de Conversación',
      isTherapeuticCase: false,
    };
  }

  if (stage === 5) {
    return {
      replyText: `Llegamos a la Etapa 5 para concretar tu plan de acción. Te invito a redactar personalmente tus 5 compromisos en el formulario arriba. Recuerda que la decisión y la redacción son 100% tuyas. Si deseas rebotar alguna idea, puedes consultarme aquí abajo.`,
      readyToAdvance: false,
      advancePrompt: null,
      detectedTheme: 'Plan de Acción',
      isTherapeuticCase: false,
    };
  }

  if (stage === 6) {
    const rawExecutionStatus = sessionContext?.actionPlanExecutionStatus;
    const deterministicCorrection = detectStage6ExecutionCorrection(cleanMsg, rawExecutionStatus);
    const executionStatus = deterministicCorrection || rawExecutionStatus;
    const planWhat = sessionContext?.actionPlan?.what?.trim();
    const mentionsPartial = detectStage6PartialExecutionMention(cleanMsg);

    if (executionStatus === 'not_executed') {
      const correctionFields =
        deterministicCorrection === 'not_executed'
          ? { correctedExecutionStatus: 'not_executed' as const }
          : {};
      if (mentionsPartial) {
        return {
          replyText: `Gracias por compartirlo con claridad, ${leaderName}. Valoro mucho lo que sí lograste avanzar hasta ahora${
            planWhat ? ` respecto a tu compromiso ("${planWhat}")` : ''
          }. Para acompañarte sin presiones: ¿qué parte concreta ya se llevó a cabo, qué quedó pendiente y qué obstáculo o ajuste necesitas considerar para tu siguiente paso?`,
          readyToAdvance: false,
          advancePrompt: null,
          detectedTheme: 'Acompañamiento sobre Plan Pendiente (Avance Parcial)',
          isTherapeuticCase: false,
          ...correctionFields,
        };
      }

      if (
        hasConfirmedStage6RecoveryNextStep({
          userMessage: cleanMsg,
          history,
          executionStatus,
          deterministicCorrection,
        })
      ) {
        return {
          replyText: `Me parece un paso claro y realista, ${leaderName}, para retomar tu compromiso${
            planWhat ? ` ("${planWhat}")` : ''
          }.\n\n${STAGE6_RECOVERY_RETURN_GUIDANCE}`,
          readyToAdvance: false,
          advancePrompt: null,
          detectedTheme: 'Compromiso para Retomar el Plan',
          isTherapeuticCase: false,
        };
      }

      return {
        replyText: `${
          deterministicCorrection === 'not_executed'
            ? `Gracias por aclararlo con total honestidad, ${leaderName}. Tomo nota de que aún no has ejecutado tu Plan de Acción y actualizo tu seguimiento a plan pendiente.`
            : `Gracias por compartirlo con honestidad, ${leaderName}; este espacio es para acompañarte sin juicios.`
        } Respecto al compromiso que definiste en la Etapa 5${
          planWhat ? ` ("${planWhat}")` : ''
        }, ¿qué obstáculos o circunstancias se presentaron que impidieron llevarlo a cabo, o hubo alguna parte en la que sí lograste avanzar? Conversemos para ver qué ajustar y definir tu siguiente paso.`,
        readyToAdvance: false,
        advancePrompt: null,
        detectedTheme: 'Acompañamiento sobre Plan Pendiente',
        isTherapeuticCase: false,
        ...correctionFields,
      };
    }

    if (executionStatus === 'pending_verification') {
      return {
        replyText: `Antes de entrar a la reflexión de la Etapa 6${
          planWhat ? ` sobre tu compromiso ("${planWhat}")` : ''
        }, quiero confirmar contigo: ¿ya ejecutaste tu Plan de Acción?`,
        readyToAdvance: false,
        advancePrompt: null,
        detectedTheme: 'Verificación de Ejecución del Plan',
        isTherapeuticCase: false,
      };
    }

    if (mentionsPartial) {
      return {
        replyText: `Gracias por precisarlo, ${leaderName}. Es muy valioso distinguir lo que ya ejecutaste${
          planWhat ? ` de tu plan ("${planWhat}")` : ''
        } frente a lo que aún sigue pendiente. Sobre la parte que sí lograste realizar: ¿qué ocurrió concretamente, qué observaste en la otra persona o el equipo, y qué necesitarías para abordar la parte restante?`,
        readyToAdvance: false,
        advancePrompt: null,
        detectedTheme: 'Reflexión sobre Ejecución Parcial',
        isTherapeuticCase: false,
      };
    }

    return {
      replyText: `${
        planWhat
          ? `Tomando en cuenta tu compromiso de la Etapa 5 ("${planWhat}"), reflexionemos sobre tu experiencia real, ${leaderName}:`
          : `Para reflexionar a partir de tu experiencia real, ${leaderName}:`
      } ¿qué ocurrió concretamente al llevarlo a la práctica, qué funcionó bien y qué aprendizaje te llevas sobre tu liderazgo?`,
      readyToAdvance: false,
      advancePrompt: null,
      detectedTheme: 'Aprendizaje y Reflexión',
      isTherapeuticCase: false,
    };
  }

  // Stage 7: Cierre y Reporte de Retroalimentación y Autonomía
  let rawSkillsToReport: any[] = [];
  if (
    sessionContext?.skillEntries &&
    Array.isArray(sessionContext.skillEntries) &&
    sessionContext.skillEntries.length > 0
  ) {
    const activeEntries = getActiveSkillEntries(sessionContext.skillEntries);
    rawSkillsToReport = activeEntries.length > 0 ? activeEntries : [];
  } else if (
    sessionContext?.identifiedSkills &&
    Array.isArray(sessionContext.identifiedSkills) &&
    sessionContext.identifiedSkills.length > 0
  ) {
    rawSkillsToReport = sessionContext.identifiedSkills;
  }
  const skillsDetected = formatStageTwoSkillsWithEvidence(rawSkillsToReport);
  const actionWhat =
    sessionContext?.actionPlan?.what ||
    sessionContext?.chosenAlternative ||
    'Conversación 1 a 1 de alineación operativa';
  const stageSixLearning =
    sessionContext?.learnings?.insights ||
    sessionContext?.learnings?.whatHappened ||
    'La claridad temprana en los acuerdos previene fricciones y fortalece la confianza mutua.';

  return {
    replyText: `Gracias por el tiempo que dedicaste a este acompañamiento, ${leaderName}. A lo largo de estas etapas fuiste ordenando los hechos de tu caso, reflexionando sobre las habilidades en juego y diseñando pasos concretos para abordarlo.\n\nTe recuerdo que **esta conversación ha sido 100% confidencial**. Recursos Humanos únicamente recibe constancia de que has concluido exitosamente tu proceso y los indicadores generales de desarrollo, salvaguardando en todo momento tu privacidad.\n\nHe generado tu **Reporte de Retroalimentación y Autonomía de Liderazgo**, el cual puedes consultar aquí en la aplicación y también te llegará a tu correo electrónico registrado. ¡Sigue utilizando Lidacta ante cada nuevo reto!`,
    readyToAdvance: false,
    advancePrompt: null,
    detectedTheme: 'Cierre y Consolidación',
    isTherapeuticCase: false,
    finalFeedback: {
      detectedStrengths: [],
      stageTwoSkills: skillsDetected,
      chosenActions: [actionWhat],
      stageSixLearnings: [
        stageSixLearning,
        'Escuchar activamente a los involucrados incrementa sustancialmente su nivel de corresponsabilidad',
      ],
      recommendationsForAutonomy: [
        'Practicar la retroalimentación continua en lugar de esperar a revisiones formales',
        'Documentar los acuerdos de forma breve y visible para el equipo',
        'Mantener el hábito de analizar el contexto y las perspectivas antes de reaccionar',
      ],
    },
  };
}

export function extractGeminiCandidateText(data: any): string {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts) || parts.length === 0) {
    return '';
  }

  const nonThoughtTexts = parts
    .filter((p: any) => p && !p.thought && typeof p.text === 'string' && p.text.trim().length > 0)
    .map((p: any) => p.text);

  if (nonThoughtTexts.length > 0) {
    return nonThoughtTexts.join('');
  }

  const fallbackFirstPart = parts[0]?.text;
  return typeof fallbackFirstPart === 'string' ? fallbackFirstPart : '';
}

function isCleanStage7String(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  const upper = trimmed.toUpperCase();
  const lower = trimmed.toLowerCase();
  if (
    upper.startsWith('ERROR DE SERVIDOR') ||
    lower.includes('error de servidor') ||
    lower.includes('no pudo responder en este momento') ||
    lower.includes('por favor reintenta')
  ) {
    return false;
  }
  return true;
}

function isStage7InsufficientPlaceholder(value: string): boolean {
  const norm = value.trim().toLowerCase();
  return (
    norm === INSUFFICIENT_EVIDENCE_MESSAGE.toLowerCase() ||
    norm === INSUFFICIENT_STRENGTHS_MESSAGE.toLowerCase() ||
    norm.startsWith('no se cuenta con evidencia suficiente')
  );
}

function normalizeStage6ComparisonText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectStage6ExecutionCorrection(
  userMessage: string,
  currentStatus?: string | null
): 'not_executed' | null {
  if (typeof userMessage !== 'string' || !userMessage.trim()) return null;
  if (currentStatus === 'not_executed') return null;

  const norm = normalizeStage6ComparisonText(userMessage);

  const hasButtonErrorSignal =
    /(?:(?:me equivoque|presione|aprete|le di|seleccione|toque|marque|oprimi)\s+(?:el\s+boton|por\s+error|sin\s+querer|accidentalmente|"?si"?\s*(?:por\s+error|sin\s+querer|accidentalmente)?))|(?:por\s+error\s+(?:presione|aprete|seleccione|marque|le\s+di)\s+(?:a\s+)?(?:el\s+boton|"?si"?))|(?:(?:boton|por\s+error|sin\s+querer|accidentalmente).*(?:no\s+(?:he|lo|la)|aun\s+no|todavia\s+no))/.test(
      norm
    );

  const affirmsAlreadyExecuted =
    /\b(?:ya|si)\s+(?:lo\s+|la\s+)?(?:ejecute|realice|hice|lleve\s+a\s+cabo)\b/.test(norm);

  if (affirmsAlreadyExecuted && !hasButtonErrorSignal) {
    return null;
  }

  const hasExplicitNonExecution =
    /(?:^|\b)(?:aun\s+|todavia\s+)?no\s+(?:he\s+|lo\s+|la\s+)?(?:ejecutado|realizado|llevado\s+a\s+cabo|hecho|cumplido|implementado|aplicado|tenido\s+la\s+conversacion)\b/.test(
      norm
    ) ||
    /(?:todavia|aun)\s+no\s+(?:lo\s+|la\s+)?(?:hago|ejecuto|realizo|aplico|cumplo)\b/.test(
      norm
    ) ||
    /\bno\s+pude\s+(?:ejecutar|realizar|llevar\s+a\s+cabo|hacer|tener\s+la\s+conversacion)\b/.test(
      norm
    );

  if (hasButtonErrorSignal || hasExplicitNonExecution) {
    return 'not_executed';
  }

  return null;
}

function isExplicitStage6ExecutionAffirmation(userMessage: string): boolean {
  if (typeof userMessage !== 'string' || !userMessage.trim()) return false;
  if (detectStage6ExecutionCorrection(userMessage, 'executed') === 'not_executed') {
    return false;
  }
  const norm = normalizeStage6ComparisonText(userMessage);
  return (
    /\b(?:ya|si)\s+(?:lo\s+|la\s+)?(?:ejecute|realice|hice|lleve\s+a\s+cabo)\b/.test(norm) ||
    /\bsi\s+ya\s+ejecute\s+mi\s+plan\s+de\s+accion\b/.test(norm)
  );
}

const STAGE6_RECOVERY_RETURN_GUIDANCE =
  'Cuando termines de ejecutar tu Plan de Acción, regresa a esta etapa y selecciona el botón «Ya ejecuté mi Plan de Acción». Así podrás reflexionar sobre tus aprendizajes con Lidacta y avanzar hacia tu reporte de retroalimentación antes de cerrar tu proceso.';

function getStage6MessagesFromHistory(history: any[]): any[] {
  if (!Array.isArray(history) || history.length === 0) return [];
  const hasExplicitStage6 = history.some(
    (m: any) => m && typeof m === 'object' && m.stage !== undefined && m.stage !== null && Number(m.stage) === 6
  );
  return history.filter((m: any) => {
    if (!m || typeof m !== 'object') return false;
    if (m.stage !== undefined && m.stage !== null) {
      return Number(m.stage) === 6;
    }
    return !hasExplicitStage6;
  });
}

function detectStage6PartialExecutionMention(userMessage: string): boolean {
  const norm = normalizeStage6ComparisonText(userMessage || '');
  if (!norm) return false;
  return (
    /\b(?:parcial|parcialmente|a\s+medias|en\s+parte)\b/.test(norm) ||
    /\b(?:solo\s+alcance|solo\s+pude|avance\s+algo|me\s+falto|todavia\s+falta|aun\s+falta|quedo\s+pendiente)\b/.test(
      norm
    ) ||
    /\b(?:una\s+parte(?:\s+de(?:l)?\s+(?:plan|accion|reunion|conversacion|compromiso|meta|tarea|acuerdo))?|solo\s+(?:esa|una)\s+parte|parte\s+de(?:l)?\s+(?:plan|accion|compromiso|reunion)|hice\s+(?:solo\s+)?(?:una\s+)?parte|ejecute\s+(?:solo\s+)?(?:una\s+)?parte|avance\s+(?:solo\s+)?(?:con\s+)?(?:una\s+)?parte|realice\s+(?:solo\s+)?(?:una\s+)?parte|logre\s+(?:solo\s+)?(?:una\s+)?parte|quedo\s+(?:una\s+)?parte\s+pendiente|falta\s+(?:una\s+)?parte)\b/.test(
      norm
    )
  );
}

function hasStage6RecoveryGuidanceBeenDelivered(history: any[]): boolean {
  const stage6Messages = getStage6MessagesFromHistory(history);
  return stage6Messages.some((m: any) => {
    const isLidacta = m.sender === 'lidacta' || m.role === 'model';
    if (!isLidacta) return false;
    const rawTxt = String(m.text || m.content || '');
    if (rawTxt.includes('Cuando termines de ejecutar tu Plan de Acción, regresa a esta etapa')) {
      return true;
    }
    const norm = normalizeStage6ComparisonText(rawTxt);
    const hasReturnAfterExecution =
      /\b(?:cuando\s+(?:termines|concluyas|hayas\s+ejecutado|ejecutes)|al\s+(?:terminar|concluir|finalizar)\s+(?:de\s+)?ejecutar|una\s+vez\s+que\s+(?:ejecutes|hayas\s+ejecutado|termines)|despues\s+de\s+ejecutar)\b/.test(
        norm
      ) && /\b(?:regresa|regresar|vuelve|volver)\s+a\s+esta\s+etapa\b/.test(norm);
    const hasButtonAction =
      /\b(?:selecciona|seleccionar|presiona|presionar|elige|elegir|pulsa|pulsar|oprime|oprimir|da\s+clic\s+en|haz\s+clic\s+en)\s+(?:el\s+boton(?:\s+de)?\s+)?["«“]?ya\s+ejecute\s+mi\s+plan\s+de\s+accion["»”]?/.test(
        norm
      );
    const hasPurposeCue =
      /\b(?:reflexionar\s+(?:sobre|acerca\s+de)\s+tus\s+aprendizajes|reporte\s+de\s+retroalimentacion|antes\s+de\s+cerrar\s+tu\s+proceso)\b/.test(
        norm
      );
    return hasReturnAfterExecution && (hasButtonAction || hasPurposeCue);
  });
}

function isSubstantiveStage6ObstacleShare(text: string): boolean {
  const raw = (text || '').trim();
  if (!raw || raw.length < 12) return false;
  if (isExplicitStage6ExecutionAffirmation(raw)) return false;
  if (isNonSubstantiveNonExecutionNote(raw)) return false;

  const norm = normalizeStage6ComparisonText(raw);
  const stripped = stripExecutionStatusClarificationClauses(norm);
  if (!stripped || stripped.length < 10) return false;

  if (
    /^(?:no|si|ok|okay|vale|gracias|de acuerdo|entiendo|entendido|claro|perfecto|hola|listo|bien)[.!,\s]*$/.test(
      stripped
    )
  ) {
    return false;
  }

  const words = stripped.split(/\s+/).filter((w) => w.length >= 2);
  return words.length >= 3;
}

function hasPriorStage6ObstacleExploration(history: any[]): boolean {
  const stage6Messages = getStage6MessagesFromHistory(history);
  if (stage6Messages.length === 0) return false;

  let hasLidactaObstacleInquiry = false;
  let firstLeaderObstacleShareIdx = -1;

  for (let i = 0; i < stage6Messages.length; i++) {
    const m = stage6Messages[i];
    const senderIsLeader = m.sender === 'leader' || m.role === 'user';
    const senderIsLidacta = m.sender === 'lidacta' || m.role === 'model';
    const txt = String(m.text || m.content || '').trim();
    if (!txt) continue;

    if (senderIsLidacta) {
      if (txt.includes('¿Ya ejecutaste tu Plan de Acción?')) {
        continue;
      }

      const normTxt = normalizeStage6ComparisonText(txt);
      const isObstacleOrAdjustmentReply =
        /\b(?:obstaculos?|circunstancias?|impidieron|impidio|dificultad(?:es)?|freno|atraso|sobrecarga|carga|agenda|siguiente paso|que\s+ajustar|ajust[ea]r?|retomar|comprendo|entiendo|agradezco|pensando\s+en)\b/.test(
          normTxt
        );

      if (firstLeaderObstacleShareIdx >= 0 && i > firstLeaderObstacleShareIdx) {
        if (txt.length >= 20 && isObstacleOrAdjustmentReply) {
          return true;
        }
      } else if (
        /\b(?:obstaculos?|circunstancias?|impidieron|impidio|dificultad(?:es)?|que\s+ajustar|siguiente paso|retomar)\b/.test(
          normTxt
        )
      ) {
        hasLidactaObstacleInquiry = true;
      }
    } else if (senderIsLeader && firstLeaderObstacleShareIdx < 0) {
      if (isSubstantiveStage6ObstacleShare(txt)) {
        const normTxt = normalizeStage6ComparisonText(txt);
        const hasObstacleContextCue =
          hasLidactaObstacleInquiry ||
          detectStage6ExecutionCorrection(txt, 'executed') === 'not_executed' ||
          /\b(?:obstaculos?|impid|pude|tiempo|auditoria|carga|urgencia|reunion|junta|cancel|viaje|incapacidad|prioridad|problema|complic)\b/.test(
            normTxt
          );
        if (hasObstacleContextCue) {
          firstLeaderObstacleShareIdx = i;
        }
      }
    }
  }

  return false;
}

function hasConfirmedStage6RecoveryNextStep(params: {
  userMessage: string;
  history: any[];
  executionStatus?: string | null;
  deterministicCorrection?: 'not_executed' | null;
}): boolean {
  if (params.executionStatus !== 'not_executed') return false;
  if (params.deterministicCorrection === 'not_executed') return false;

  const cleanMsg = (params.userMessage || '').trim();
  if (!cleanMsg || cleanMsg.length < 10) return false;
  if (cleanMsg.includes('?') || cleanMsg.includes('¿')) return false;

  if (hasStage6RecoveryGuidanceBeenDelivered(params.history)) return false;
  if (!hasPriorStage6ObstacleExploration(params.history)) return false;

  const normMsg = normalizeStage6ComparisonText(cleanMsg);
  if (
    /^no,\s*todavia\s+no\s+he\s+ejecutado\b/.test(normMsg) ||
    isExplicitStage6ExecutionAffirmation(cleanMsg) ||
    /\b(?:ya\s+(?:lo|la)\s+(?:hice|realice|ejecute|complete|cerre|tuve)|ya\s+(?:converse|hable|me\s+reuni|termine))\b/.test(
      normMsg
    )
  ) {
    return false;
  }

  // Excluir dudas directas/indirectas, incertidumbre o tentatividad
  if (
    /\b(?:no\s+se|aun\s+no\s+se|todavia\s+no\s+se|no\s+estoy\s+segur[oa]|no\s+me\s+siento\s+segur[oa]|tengo\s+dudas?|dudo\s+(?:que|si|poder)|no\s+he\s+podido\s+definir|no\s+tengo\s+claro|me\s+cuesta|no\s+creo\s+(?:poder|que)|creo\s+que\s+no|sigo\s+sin\s+tiempo|todavia\s+no\s+tengo|aun\s+no\s+defino|no\s+puedo\s+comprometerme|sin\s+fecha|tal\s+vez|quizas?|a\s+lo\s+mejor|posiblemente|probablemente|puede\s+que|si\s+se\s+puede|si\s+me\s+da\s+tiempo|ojala|espero\s+poder|voy\s+a\s+intentar|intentare|tratare\s+de|voy\s+a\s+tratar|vere\s+si|a\s+ver\s+si)\b/.test(
      normMsg
    )
  ) {
    return false;
  }

  // Excluir relatos de intentos pasados fallidos, cancelaciones o bloqueos
  const hasPastFailureOrSetback =
    /\b(?:no\s+pude|no\s+se\s+pudo|no\s+logre|no\s+alcanzamos|no\s+alcance|se\s+cancelo|cancelaron|se\s+pospuso|pospusimos|se\s+suspendio|se\s+atraveso|se\s+complico|me\s+impidio|nos\s+impidio|no\s+se\s+dio|no\s+asistio|no\s+llego|salio\s+una\s+urgencia|hubo\s+auditoria|por\s+la\s+auditoria|por\s+falta\s+de\s+tiempo)\b/.test(
      normMsg
    ) ||
    /\b(?:pero|aunque|sin\s+embargo)\s+(?:no\b|se\s+|hubo\b|tuve\b|tuvimos\b|salio\b|fallo\b|cancel)/.test(
      normMsg
    );
  if (hasPastFailureOrSetback) return false;

  const futureActionPattern =
    /\b(?:voy\s+a\s+(?:hablar(?:le|les|te|me)?|conversar|platicar|reunir(?:me|nos)?|juntar(?:me|nos)?|ver(?:me|nos|lo|la)?|agendar(?:lo|la|le)?|programar(?:lo|la)?|reprogramar(?:lo|la)?|enviar(?:le|les|lo|la)?|mandar(?:le|les|lo|la)?|escribir(?:le|les)?|llamar(?:le|les|lo|la)?|citar(?:lo|la|los|las)?|convocar(?:lo|la|los|las)?|pedir(?:le|les)?|acordar|retomar(?:lo|la)?|ejecutar(?:lo|la)?|hacer(?:lo|la)?|realizar(?:lo|la)?|iniciar(?:lo|la)?|empezar(?:lo|la)?|dar(?:le|les)?|aplicar(?:lo|la)?|implementar(?:lo|la)?|compartir(?:le|les|lo|la)?|presentar(?:le|les|lo|la)?|entregar(?:le|les|lo|la)?)|(?:lo|la)\s+voy\s+a\s+(?:hacer|agendar|programar|reprogramar|retomar|enviar|mandar)|(?:le|les)\s+(?:voy\s+a\s+)?(?:enviar|mandar|escribir|llamar|pedir|presentar|entregar|compartir)|(?:lo|la)\s+hare|retomare|hare|tendre|hablare|conversare|platicare|me\s+reunire|nos\s+reuniremos|agendare|programare|reprogramare|enviare|mandare|escribire|llamare|citare|convocare|pedire|empezare|iniciare|acordaremos|definiremos|compartire|presentare|entregare|me\s+comprometo\s+a|mi\s+siguiente\s+paso\s+(?:es|sera)|siguiente\s+paso\s+sera)\b/gi;

  const pastReschedulePattern =
    /\b(?:(?:ya\s+)?(?:lo\s+|la\s+)?reprograme\s+para|acabo\s+de\s+(?:agendar|reprogramar)|ya\s+(?:lo\s+|la\s+)?(?:agende|programe)\s+para)\b/gi;

  const hasNonNegatedMatch = (pattern: RegExp) => {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(normMsg)) !== null) {
      const prefix = normMsg.slice(Math.max(0, match.index - 22), match.index);
      const isNegated = /\b(?:no|tampoco|nunca|ni|aun\s+no|todavia\s+no)\s*$/.test(prefix);
      if (!isNegated) return true;
    }
    return false;
  };

  const hasPositiveCommitment =
    hasNonNegatedMatch(futureActionPattern) || hasNonNegatedMatch(pastReschedulePattern);
  if (!hasPositiveCommitment) return false;

  const hasConcreteTimeAnchor =
    /\b(?:manana|pasado\s+manana|hoy\s+mismo|hoy\s+en\s+la\s+tarde|hoy\s+en\s+la\s+manana|hoy\s+por\s+la\s+tarde|esta\s+tarde|esta\s+noche|esta\s+manana|esta\s+semana|la\s+proxima\s+semana|la\s+siguiente\s+semana|el\s+fin\s+de\s+semana|(?:el|este|proximo|siguiente)\s+(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)|el\s+dia\s+\d{1,2}|a\s+las\s+\d{1,2}(?::\d{2})?|a\s+la\s+1(?::\d{2})?|al\s+mediodia|antes\s+del\s+turno|despues\s+del\s+turno|primera\s+hora|en\s+la\s+junta\s+(?:de|del|semanal|matutina))\b/.test(
      normMsg
    );

  return hasConcreteTimeAnchor;
}

function buildStage6LocalContextRule(params: { history?: any[] }): string {
  const alreadyDelivered = hasStage6RecoveryGuidanceBeenDelivered(params.history || []);
  return `
REGLA LOCAL DE ETAPA 6 (RECONOCIMIENTO DEL ESTADO REAL DEL COMPROMISO):
- La aclaración más reciente y explícita del líder SIEMPRE tiene prioridad sobre una selección previa de botón (actionPlanExecutionStatus).
- Si el líder aclara que aún no ha ejecutado su Plan de Acción, que presionó «Sí» por error o que la acción sigue pendiente:
  * Reconoce su aclaración con empatía y sin juicios.
  * Orienta el 100% de tu respuesta al acompañamiento de plan pendiente (explorar obstáculos, circunstancias, ajustes o reprogramación/siguiente paso).
  * PROHIBIDO preguntar por resultados de una ejecución que no ocurrió o pedir aprendizajes como si ya la hubiera realizado.
  * Incluye obligatoriamente en tu JSON el campo "correctedExecutionStatus": "not_executed".
- Si no hay contradicción de estado, omite "correctedExecutionStatus" o envíalo en null.
- Orientación de regreso a Etapa 6 tras acordar un siguiente paso (exclusivo para cuando actionPlanExecutionStatus === "not_executed" o cuando el líder aclara que aún no ejecuta su plan):
  * PROHIBIDO incluir este cierre inmediatamente después de que el líder responde «No», mientras sigues explorando obstáculos o circunstancias, cuando el líder informa que ya ejecutó su plan o en cualquier escenario que no sea la recuperación del compromiso.
  * ${
    alreadyDelivered
      ? 'Ya comunicaste previamente la indicación de regresar a la Etapa 6 al terminar de ejecutar el plan; PROHIBIDO volver a repetirla.'
      : `ÚNICAMENTE después de haber explorado los obstáculos (asegurando que el líder ya compartió lo ocurrido y ya lo trabajaron juntos) y cuando el líder haya definido o confirmado un siguiente paso o compromiso concreto para retomar su Plan de Acción, incluye una sola vez al final de tu respuesta ("replyText") el siguiente texto exacto:\n    "${STAGE6_RECOVERY_RETURN_GUIDANCE}"`
  }`;
}

function stripExecutionStatusClarificationClauses(norm: string): string {
  return norm
    .replace(
      /\b(?:la\s+verdad|honestamente|perdon|disculpa|disculpen|solo\s+para\s+aclarar|para\s+aclarar|queria\s+aclarar)\b/g,
      ' '
    )
    .replace(
      /\bme\s+equivoque(?:\s+al\s+(?:presionar|apretar|darle|seleccionar|tocar|marcar|oprimir)(?:\s+(?:a\s+|en\s+)?(?:el\s+boton(?:\s+(?:de\s+)?si)?|"?si"?))?)?\b/g,
      ' '
    )
    .replace(
      /\b(?:presione|aprete|le\s+di|seleccione|toque|marque|oprimi)\s+(?:a\s+|en\s+)?(?:el\s+boton(?:\s+(?:de\s+)?si)?|por\s+error|sin\s+querer|accidentalmente|"?si"?(?:\s*(?:por\s+error|sin\s+querer|accidentalmente))?)\b/g,
      ' '
    )
    .replace(
      /\bpor\s+error\s+(?:presione|aprete|seleccione|marque|le\s+di)(?:\s+(?:a\s+)?(?:el\s+boton|"?si"?))?\b/g,
      ' '
    )
    .replace(/\b(?:por\s+error|sin\s+querer|accidentalmente)\b/g, ' ')
    .replace(
      /\b(?:aun|todavia)\s+no\s+(?:he\s+|lo\s+|la\s+)?(?:ejecutado|realizado|llevado\s+a\s+cabo|hecho|cumplido|implementado|aplicado|tenido\s+la\s+conversacion|hago|ejecuto|realizo|aplico|cumplo)(?:\s+(?:el\s+plan(?:\s+de\s+accion)?|la\s+accion|esto|eso))?(?:\s+(?:aun|todavia))?\b/g,
      ' '
    )
    .replace(
      /\bno\s+(?:he\s+|lo\s+|la\s+)?(?:ejecutado|realizado|llevado\s+a\s+cabo|hecho|cumplido|implementado|aplicado|tenido\s+la\s+conversacion)(?:\s+(?:el\s+plan(?:\s+de\s+accion)?|la\s+accion|esto|eso))?(?:\s+(?:aun|todavia))?\b/g,
      ' '
    )
    .replace(
      /\bno\s+pude\s+(?:ejecutar|realizar|llevar\s+a\s+cabo|hacer|tener\s+la\s+conversacion)(?:lo|la)?(?:\s+(?:el\s+plan(?:\s+de\s+accion)?|la\s+accion|esto|eso))?(?:\s+(?:aun|todavia))?\b/g,
      ' '
    )
    .replace(/\b(?:el\s+plan|la\s+accion)\s+(?:sigue|esta|permanece)\s+pendiente(?:\s+de\s+ejecucion)?\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isNonSubstantiveNonExecutionNote(value: string): boolean {
  const norm = normalizeStage6ComparisonText(value);
  if (!norm) return true;

  const pureUncertaintyOrFiller = [
    'aun no lo se',
    'todavia no lo se',
    'no lo se',
    'no se',
    'aun no',
    'todavia no',
    'pendiente',
    'ninguno',
    'ninguna',
    'nada',
    'n a',
    'na',
    'no aplica',
    'sin ejecucion',
  ];
  if (pureUncertaintyOrFiller.includes(norm)) return true;

  if (detectStage6ExecutionCorrection(value, 'executed') === 'not_executed') {
    const remainder = stripExecutionStatusClarificationClauses(norm);
    if (!remainder) return true;
    const trivialStatusTokens = new Set([
      'y', 'o', 'pero', 'que', 'de', 'el', 'la', 'los', 'las', 'un', 'una', 'a', 'en',
      'con', 'por', 'para', 'mi', 'su', 'lo', 'le', 'se', 'aun', 'todavia', 'ya', 'si', 'no',
      'boton', 'plan', 'accion', 'eso', 'esto',
    ]);
    const meaningfulRemainderWords = remainder
      .split(' ')
      .filter((w) => w.length >= 2 && !trivialStatusTokens.has(w));
    return meaningfulRemainderWords.length < 3;
  }

  return false;
}

const STAGE6_TRIVIAL_FIELD_VALUES = new Set([
  'aun no lo se',
  'todavia no lo se',
  'no lo se',
  'no se',
  'aun no',
  'todavia no',
  'pendiente',
  'ninguno',
  'ninguna',
  'nada',
  'n a',
  'na',
  'no aplica',
  'sin ejecucion',
  'sin comentarios',
  'sin observaciones',
]);

export interface StructuredStage6Learnings {
  executionStatus: string;
  results: string[];
  obstacles: string[];
  insights: string[];
  futureAdjustments: string[];
}

export function extractStructuredStage6Learnings(
  sessionData: any,
  effectiveExecutionStatus?: string | null
): StructuredStage6Learnings {
  const status = effectiveExecutionStatus ?? sessionData?.actionPlanExecutionStatus ?? null;
  const isUnexecuted = status === 'not_executed' || status === 'pending_verification';
  const empty: StructuredStage6Learnings = {
    executionStatus: status || 'unverified',
    results: [],
    obstacles: [],
    insights: [],
    futureAdjustments: [],
  };

  const learnings = sessionData?.learnings;
  if (!learnings || typeof learnings !== 'object') return empty;

  const seen = new Set<string>();
  const cleanField = (raw: unknown): string | null => {
    if (!isCleanStage7String(raw)) return null;
    const trimmed = raw.trim();
    if (isStage7InsufficientPlaceholder(trimmed)) return null;
    const norm = normalizeStage6ComparisonText(trimmed);
    if (!norm || STAGE6_TRIVIAL_FIELD_VALUES.has(norm)) return null;
    if (isUnexecuted && isNonSubstantiveNonExecutionNote(trimmed)) return null;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return null;
    seen.add(key);
    return trimmed;
  };

  const results = isUnexecuted
    ? []
    : ([cleanField(learnings.whatHappened), cleanField(learnings.whatWorked)].filter(
        Boolean
      ) as string[]);
  const obstacles = [cleanField(learnings.whatDidnt)].filter(Boolean) as string[];
  const insights = [cleanField(learnings.insights)].filter(Boolean) as string[];
  const futureAdjustments = [cleanField(learnings.futureAdjustments)].filter(Boolean) as string[];

  return {
    executionStatus: status || 'unverified',
    results,
    obstacles,
    insights,
    futureAdjustments,
  };
}

export function indicatesPendingOrUnexecutedAction(text: string): boolean {
  const norm = normalizeStage6ComparisonText(text);
  if (!norm) return false;
  return (
    /\b(?:pendient\w*|no\s+(?:se\s+)?(?:ha\s+)?ejecut\w*|no\s+ejecut\w*|por\s+ejecut\w*|reprogram\w*|pospus\w*|pospuest\w*|reagend\w*|diferid\w*|aplazad\w*)\b/.test(
      norm
    ) ||
    /\b(?:sin\s+(?:haberse\s+)?(?:ejecut\w*|realiz\w*|inici\w*|concret\w*|efectu\w*|aplic\w*|llev\w*|cumpl\w*|implement\w*))\b/.test(
      norm
    ) ||
    /\b(?:aun|todavia)\s+(?:no\b|por\s+(?:hac\w*|realiz\w*|ejecut\w*|inici\w*|concret\w*|aplic\w*))\b/.test(
      norm
    ) ||
    /\bno\s+(?:se\s+)?(?:realizo|concreto|efectuo|llevo\s+a\s+cabo|inicio|cumplio|implemento)\b/.test(
      norm
    ) ||
    /\b(?:en\s+(?:espera|pausa)|queda\s+por|falta\s+(?:por|realizar|ejecutar|concretar|sostener|llevar)|resta\s+(?:por|realizar|ejecutar))\b/.test(
      norm
    ) ||
    /\b(?:agendad|programad|previst|planificad|calendarizad)[ao]s?\s+para\b/.test(norm)
  );
}

export function claimsActionAlreadyExecuted(text: string): boolean {
  const norm = normalizeStage6ComparisonText(text);
  if (!norm) return false;
  if (indicatesPendingOrUnexecutedAction(norm)) return false;
  return (
    /\b(?:ya\s+(?:se\s+)?(?:ejecuto|realizo|implemento|cumplio|efectuo|concreto|llevo\s+a\s+cabo)|(?:accion|reunion|plan|conversacion)\s+(?:ya\s+)?(?:ejecutad[ao]|completad[ao]|implementad[ao]|concluid[ao]|realizad[ao]))\b/.test(
      norm
    ) ||
    /\b(?:se\s+(?:ejecuto|realizo|implemento|concreto|llevo\s+a\s+cabo)\s+(?:con\s+exito|exitosamente|el|la|en|durante))\b/.test(
      norm
    )
  );
}

export function resolveStage7ChosenActions(
  cleanChosenActions: string[],
  registeredChosenActions: string[],
  sessionData: any,
  isUnexecutedStage7: boolean
): string[] {
  if (cleanChosenActions.length === 0) return registeredChosenActions;
  if (!isUnexecutedStage7) return cleanChosenActions;

  if (cleanChosenActions.some(claimsActionAlreadyExecuted)) {
    return registeredChosenActions.length > 0 ? registeredChosenActions : [];
  }

  if (cleanChosenActions.some(indicatesPendingOrUnexecutedAction)) {
    return cleanChosenActions;
  }

  const rawWhat = isCleanStage7String(sessionData?.actionPlan?.what)
    ? normalizeStage6ComparisonText(sessionData.actionPlan.what).replace(/[.,;:]+$/g, '')
    : '';
  const onlyEchoedRawPlanWhat =
    Boolean(rawWhat) &&
    cleanChosenActions.length === 1 &&
    normalizeStage6ComparisonText(cleanChosenActions[0]).replace(/[.,;:]+$/g, '') === rawWhat;

  if (onlyEchoedRawPlanWhat && registeredChosenActions.length > 0) {
    return registeredChosenActions;
  }

  const when = isCleanStage7String(sessionData?.actionPlan?.when)
    ? sessionData.actionPlan.when.trim()
    : '';
  const normWhen = when ? normalizeStage6ComparisonText(when) : '';

  return cleanChosenActions.map((item, idx) => {
    if (idx > 0) return item;
    const normItem = normalizeStage6ComparisonText(item);
    const scheduleSuffix =
      when && normWhen && !normItem.includes(normWhen) ? ` (Programada: ${when})` : '';
    return `${item}${scheduleSuffix} — Estado: pendiente de ejecución`;
  });
}

export function extractRegisteredStage5Actions(
  sessionData: any,
  effectiveExecutionStatus?: string | null
): string[] {
  const what = sessionData?.actionPlan?.what;
  const chosenAlt = isCleanStage7String(sessionData?.chosenAlternative)
    ? sessionData.chosenAlternative.trim()
    : '';
  const status = effectiveExecutionStatus ?? sessionData?.actionPlanExecutionStatus;
  const isUnexecuted = status === 'not_executed' || status === 'pending_verification';

  if (!isCleanStage7String(what)) {
    if (chosenAlt && !isStage7InsufficientPlaceholder(chosenAlt)) {
      return [
        isUnexecuted
          ? `Alternativa elegida (Etapa 3): ${chosenAlt} — Pendiente de concretar y ejecutar`
          : `Alternativa elegida (Etapa 3): ${chosenAlt}`,
      ];
    }
    return [];
  }

  const trimmedWhat = what.trim();
  const when = isCleanStage7String(sessionData?.actionPlan?.when)
    ? sessionData.actionPlan.when.trim()
    : '';
  const withWhom = isCleanStage7String(sessionData?.actionPlan?.withWhom)
    ? sessionData.actionPlan.withWhom.trim()
    : '';

  const normWhat = normalizeStage6ComparisonText(trimmedWhat).replace(/[.,;:]+$/g, '');
  const normChosenAlt = chosenAlt
    ? normalizeStage6ComparisonText(chosenAlt).replace(/[.,;:]+$/g, '')
    : '';
  const hasDistinctChosenAlt =
    Boolean(normChosenAlt) &&
    normChosenAlt !== normWhat &&
    !normWhat.includes(normChosenAlt) &&
    !normChosenAlt.includes(normWhat);

  if (isUnexecuted) {
    const scheduleLabel = when ? ` (Programada: ${when})` : '';
    const primary = `${trimmedWhat}${scheduleLabel}${withWhom ? ` — Con: ${withWhom}` : ''} — Estado: ${when ? 'pendiente de ejecución' : 'diseñada (sin fecha programada), pendiente de ejecución'}`;
    return hasDistinctChosenAlt
      ? [primary, `Alternativa elegida en Etapa 3 (previa al plan): ${chosenAlt}`]
      : [primary];
  }

  return hasDistinctChosenAlt
    ? [trimmedWhat, `Alternativa elegida en Etapa 3 (previa al plan): ${chosenAlt}`]
    : [trimmedWhat];
}

export function extractRegisteredStage6Learnings(
  sessionData: any,
  effectiveExecutionStatus?: string | null,
  options?: { labeled?: boolean }
): string[] {
  const structured = extractStructuredStage6Learnings(sessionData, effectiveExecutionStatus);
  if (options?.labeled) {
    return [
      ...structured.results.map((item) => `Resultado obtenido: ${item}`),
      ...structured.obstacles.map((item) => `Obstáculo / dificultad: ${item}`),
      ...structured.insights.map((item) => `Aprendizaje del líder: ${item}`),
      ...structured.futureAdjustments.map((item) => `Ajuste / pendiente: ${item}`),
    ];
  }
  return [
    ...structured.insights,
    ...structured.results,
    ...structured.obstacles.map((item) => `Obstáculo identificado: ${item}`),
    ...structured.futureAdjustments,
  ];
}

function hasSubstantiveStage7Items(arr: unknown): boolean {
  return (
    Array.isArray(arr) &&
    arr.some((item) => isCleanStage7String(item) && !isStage7InsufficientPlaceholder(item))
  );
}

function isValidStage7FinalFeedbackPayload(
  finalFeedback: any,
  options?: {
    hasSessionSkills?: boolean;
    hasRegisteredActions?: boolean;
    hasRegisteredLearnings?: boolean;
    executionStatus?: string | null;
  }
): { valid: boolean; reason?: string } {
  if (!finalFeedback || typeof finalFeedback !== 'object' || Array.isArray(finalFeedback)) {
    return { valid: false, reason: 'missing_final_feedback' };
  }
  if (
    !Array.isArray(finalFeedback.detectedStrengths) ||
    !finalFeedback.detectedStrengths.every(isCleanStage7String)
  ) {
    return { valid: false, reason: 'invalid_detected_strengths' };
  }
  if (
    finalFeedback.stageTwoSkills !== undefined &&
    (!Array.isArray(finalFeedback.stageTwoSkills) ||
      !finalFeedback.stageTwoSkills.every(isCleanStage7String))
  ) {
    return { valid: false, reason: 'invalid_stage_two_skills' };
  }
  const isCleanStringArray = (arr: unknown) =>
    Array.isArray(arr) && arr.every(isCleanStage7String);
  if (!isCleanStringArray(finalFeedback.chosenActions)) {
    return { valid: false, reason: 'invalid_chosen_actions' };
  }
  if (!isCleanStringArray(finalFeedback.stageSixLearnings)) {
    return { valid: false, reason: 'invalid_stage_six_learnings' };
  }
  if (!isCleanStringArray(finalFeedback.recommendationsForAutonomy)) {
    return { valid: false, reason: 'invalid_recommendations_for_autonomy' };
  }

  const hasAuthoritativeSkills =
    options?.hasSessionSkills !== undefined
      ? Boolean(options.hasSessionSkills)
      : hasSubstantiveStage7Items(finalFeedback.stageTwoSkills);

  const isUnexecuted =
    options?.executionStatus === 'not_executed' ||
    options?.executionStatus === 'pending_verification';

  const hasSubstantiveChosenActions =
    Array.isArray(finalFeedback.chosenActions) &&
    finalFeedback.chosenActions.some(
      (item: unknown) =>
        isCleanStage7String(item) &&
        !isStage7InsufficientPlaceholder(item) &&
        (!isUnexecuted || !claimsActionAlreadyExecuted(item))
    );

  const hasSubstantiveLearnings =
    Array.isArray(finalFeedback.stageSixLearnings) &&
    finalFeedback.stageSixLearnings.some(
      (item: unknown) =>
        isCleanStage7String(item) &&
        !isStage7InsufficientPlaceholder(item) &&
        (!isUnexecuted || !isNonSubstantiveNonExecutionNote(item))
    );

  const hasAnySubstantiveContent =
    hasSubstantiveStage7Items(finalFeedback.detectedStrengths) ||
    hasAuthoritativeSkills ||
    hasSubstantiveChosenActions ||
    Boolean(options?.hasRegisteredActions) ||
    hasSubstantiveLearnings ||
    Boolean(options?.hasRegisteredLearnings) ||
    hasSubstantiveStage7Items(finalFeedback.recommendationsForAutonomy);

  if (!hasAnySubstantiveContent) {
    return { valid: false, reason: 'empty_final_feedback' };
  }

  return { valid: true };
}

export const maxDuration = 60; // 60 segundos de timeout

export const MENTOR_MAX_BODY_BYTES = 160 * 1024; // 160 KB máximo por solicitud
export const MENTOR_MAX_MESSAGE_CHARS = 4000;
export const MENTOR_MAX_HISTORY_TURNS = 60;
export const MENTOR_MAX_RAW_HISTORY_TURNS = 200;
export const MENTOR_RATE_LIMIT_MAX_REQUESTS = 20;
export const MENTOR_RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000; // 5 minutos
const MENTOR_RATE_LIMIT_MAX_TRACKED_USERS = 5000;

const mentorRateLimitBuckets = new Map<string, number[]>();

export function resetMentorRateLimiterForTests(): void {
  mentorRateLimitBuckets.clear();
}

export interface MentorRespondRuntimeDeps {
  dbOverride?: DbQueryExecutor;
  env?: NodeJS.ProcessEnv;
  now?: Date;
  fetchFn?: typeof fetch;
  rateLimitMaxRequests?: number;
  rateLimitWindowMs?: number;
}

function getRequestBodyByteSize(rawBody: unknown): number {
  if (rawBody === null || rawBody === undefined) return 0;
  if (typeof rawBody === 'string') {
    return Buffer.byteLength(rawBody, 'utf8');
  }
  if (Buffer.isBuffer(rawBody)) {
    return rawBody.byteLength;
  }
  try {
    return Buffer.byteLength(JSON.stringify(rawBody), 'utf8');
  } catch {
    return MENTOR_MAX_BODY_BYTES + 1;
  }
}

function validateMentorActorIdentityAndCompany(params: {
  actor: DbActorContext;
  body: Record<string, any>;
}): void {
  const { actor, body } = params;
  // El rol admin conserva acceso al simulador QA (incluyendo QA_TEST_LEADER_PROFILE)
  if (actor.role === 'admin') {
    return;
  }

  const leaderProfile =
    body?.leaderProfile && typeof body.leaderProfile === 'object' && !Array.isArray(body.leaderProfile)
      ? body.leaderProfile
      : null;
  const companyContext =
    body?.companyContext && typeof body.companyContext === 'object' && !Array.isArray(body.companyContext)
      ? body.companyContext
      : null;
  const sessionData =
    body?.sessionData && typeof body.sessionData === 'object' && !Array.isArray(body.sessionData)
      ? body.sessionData
      : null;

  const leaderProfileId =
    typeof leaderProfile?.id === 'string' ? leaderProfile.id.trim() : '';
  const leaderProfileCompanyId =
    typeof leaderProfile?.companyId === 'string' ? leaderProfile.companyId.trim() : '';
  const companyContextId =
    typeof companyContext?.id === 'string' ? companyContext.id.trim() : '';
  const sessionLeaderId =
    typeof sessionData?.leaderId === 'string' ? sessionData.leaderId.trim() : '';
  const sessionCompanyId =
    typeof sessionData?.companyId === 'string' ? sessionData.companyId.trim() : '';

  if (!leaderProfileId || leaderProfileId !== actor.userId) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_IDENTITY_MISMATCH',
      'El identificador del líder no coincide con la sesión autenticada.'
    );
  }

  if (sessionLeaderId && sessionLeaderId !== actor.userId) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_IDENTITY_MISMATCH',
      'La sesión de mentoría no pertenece al líder autenticado.'
    );
  }

  if (!companyContextId || companyContextId !== actor.companyId) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_CROSS_COMPANY',
      'La empresa del contexto no coincide con la empresa de la sesión autenticada.'
    );
  }

  if (leaderProfileCompanyId && leaderProfileCompanyId !== actor.companyId) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_CROSS_COMPANY',
      'La empresa del perfil del líder no coincide con la empresa autorizada.'
    );
  }

  if (sessionCompanyId && sessionCompanyId !== actor.companyId) {
    throw new RbacPolicyError(
      403,
      'FORBIDDEN_CROSS_COMPANY',
      'La empresa de la sesión de mentoría no coincide con la empresa autorizada.'
    );
  }
}

function consumeMentorUserRateLimit(params: {
  userId: string;
  nowMs: number;
  maxRequests: number;
  windowMs: number;
}): { allowed: boolean; retryAfterSeconds: number } {
  const { userId, nowMs, maxRequests, windowMs } = params;
  const cutoff = nowMs - windowMs;
  const existing = mentorRateLimitBuckets.get(userId) ?? [];
  const activeTimestamps = existing.filter((ts) => ts > cutoff);

  if (activeTimestamps.length >= maxRequests) {
    const oldestActive = activeTimestamps[0] ?? nowMs;
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((oldestActive + windowMs - nowMs) / 1000)
    );
    mentorRateLimitBuckets.set(userId, activeTimestamps);
    return { allowed: false, retryAfterSeconds };
  }

  if (
    !mentorRateLimitBuckets.has(userId) &&
    mentorRateLimitBuckets.size >= MENTOR_RATE_LIMIT_MAX_TRACKED_USERS
  ) {
    for (const [key, timestamps] of mentorRateLimitBuckets.entries()) {
      if (!timestamps.some((ts) => ts > cutoff)) {
        mentorRateLimitBuckets.delete(key);
      }
      if (mentorRateLimitBuckets.size < MENTOR_RATE_LIMIT_MAX_TRACKED_USERS) {
        break;
      }
    }
    if (mentorRateLimitBuckets.size >= MENTOR_RATE_LIMIT_MAX_TRACKED_USERS) {
      const oldestKey = mentorRateLimitBuckets.keys().next().value;
      if (oldestKey !== undefined) {
        mentorRateLimitBuckets.delete(oldestKey);
      }
    }
  }

  activeTimestamps.push(nowMs);
  mentorRateLimitBuckets.set(userId, activeTimestamps);
  return { allowed: true, retryAfterSeconds: 0 };
}

export default async function handler(
  req: LegacyHttpRequest & { [key: string]: any },
  res: LegacyHttpResponse & { [key: string]: any },
  runtimeDeps?: MentorRespondRuntimeDeps
) {
  const env = runtimeDeps?.env ?? process.env;
  const now = runtimeDeps?.now ?? new Date();
  const fetchImpl = runtimeDeps?.fetchFn ?? fetch;

  applyLegacySafeCorsHeaders(req, res, 'POST,OPTIONS', env);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({
      success: false,
      error: 'METHOD_NOT_ALLOWED',
      message: 'Method not allowed. Use POST.',
    });
  }

  let currentStageNum = 1;
  let leaderFirstName = 'Líder';
  let safeSessionContext: any = null;
  let sessionData: any = null;
  let resolvedUserMessage = '';
  let resolvedHistory: any[] = [];
  const requestStartTime = now.getTime();
  const requestTraceId =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  let opaqueMentorshipRef: string | null = null;
  let requestKind: 'message' | 'stage_transition' = 'message';
  let usageRequestStats: {
    stage: number;
    historyTurns: number;
    contentsTurns: number;
    systemPromptChars: number;
    stageRulesChars: number | null;
    feedbackLanguageRuleChars: number | null;
    structuredContextChars: number | null;
    historySerializedChars: number | null;
    finalTurnPromptChars: number | null;
    contentsChars: number;
    requestBodyBytes: number | null;
  } = {
    stage: 1,
    historyTurns: 0,
    contentsTurns: 0,
    systemPromptChars: 0,
    stageRulesChars: null,
    feedbackLanguageRuleChars: null,
    structuredContextChars: null,
    historySerializedChars: null,
    finalTurnPromptChars: null,
    contentsChars: 0,
    requestBodyBytes: null,
  };

  const createOpaqueMentorshipRef = (rawId: unknown): string | null => {
    try {
      const normalized = typeof rawId === 'string' ? rawId.trim() : '';
      if (!normalized) return null;
      return `m_${createHash('sha256').update(normalized).digest('hex').slice(0, 16)}`;
    } catch {
      return null;
    }
  };

  const safeJsonCharLength = (value: unknown): number | null => {
    try {
      return JSON.stringify(value).length;
    } catch {
      return null;
    }
  };

  const classifyRequestKind = (msg: string): 'message' | 'stage_transition' =>
    /^\[Avanzando a Etapa [1-7]\]$/i.test(msg.trim()) ? 'stage_transition' : 'message';

  const classifyGeminiOutcome = (params: {
    ok?: boolean;
    httpStatus?: number | null;
    isTimeout?: boolean;
  }):
    | 'ok'
    | 'payment_required_402'
    | 'auth_401_403'
    | 'rate_limit_429'
    | 'server_5xx'
    | 'timeout'
    | 'client_4xx'
    | 'unknown_error' => {
    if (params.ok) return 'ok';
    if (params.isTimeout) return 'timeout';
    const s = params.httpStatus;
    if (s === 402) return 'payment_required_402';
    if (s === 401 || s === 403) return 'auth_401_403';
    if (s === 429) return 'rate_limit_429';
    if (typeof s === 'number' && s >= 500 && s < 600) return 'server_5xx';
    if (typeof s === 'number' && s >= 400 && s < 500) return 'client_4xx';
    return 'unknown_error';
  };

  const emitUsageLog = (
    level: 'log' | 'warn',
    payload: Record<string, unknown>
  ): void => {
    try {
      const line = `[Lidacta Usage] ${JSON.stringify({
        interactionId: requestTraceId,
        traceId: requestTraceId,
        mentorshipRef: opaqueMentorshipRef,
        requestKind,
        ...payload,
      })}`;
      if (level === 'warn') {
        console.warn(line);
      } else {
        console.log(line);
      }
    } catch {
      // Observabilidad tolerante a fallos: nunca interrumpir la respuesta
    }
  };

  try {
    const { actor } = await requireLegacyAuthenticatedActor({
      req,
      requireCsrf: true,
      dbOverride: runtimeDeps?.dbOverride,
      env,
      now,
    });
    requireRole(actor, ['leader', 'admin']);

    const rawContentLength = req.headers?.['content-length'];
    const declaredBytes =
      typeof rawContentLength === 'string'
        ? Number(rawContentLength)
        : Array.isArray(rawContentLength)
        ? Number(rawContentLength[0])
        : NaN;
    if (Number.isFinite(declaredBytes) && declaredBytes > MENTOR_MAX_BODY_BYTES) {
      return res.status(413).json({
        success: false,
        error: 'PAYLOAD_TOO_LARGE',
        message: 'El tamaño de la solicitud excede el límite permitido.',
      });
    }

    if (getRequestBodyByteSize(req.body) > MENTOR_MAX_BODY_BYTES) {
      return res.status(413).json({
        success: false,
        error: 'PAYLOAD_TOO_LARGE',
        message: 'El tamaño del cuerpo de la solicitud excede el límite permitido.',
      });
    }

    let body: any = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        return res.status(400).json({
          success: false,
          error: 'INVALID_JSON',
          message: 'El cuerpo de la solicitud no es JSON válido.',
        });
      }
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      body = {};
    }

    validateMentorActorIdentityAndCompany({ actor, body });

    const {
      caseId,
      mentorshipId,
      stage,
      activeStage,
      leaderProfile,
      companyContext,
      conversationHistory,
      history,
      userMessage,
      currentMessage,
      message,
      isPracticeMode,
    } = body;

    const rawUserMessage = String(userMessage || currentMessage || message || '');
    if (rawUserMessage.length > MENTOR_MAX_MESSAGE_CHARS) {
      return res.status(400).json({
        success: false,
        error: 'MESSAGE_TOO_LONG',
        message: `El mensaje excede el máximo permitido de ${MENTOR_MAX_MESSAGE_CHARS} caracteres.`,
      });
    }

    sessionData = body?.sessionData || null;
    currentStageNum = Number(stage || activeStage || body?.currentStage) || 1;
    leaderFirstName = (leaderProfile?.name || 'Líder').split(' ')[0];
    resolvedUserMessage = rawUserMessage.trim();
    const targetCaseId = caseId || mentorshipId || sessionData?.id || '';
    opaqueMentorshipRef = createOpaqueMentorshipRef(targetCaseId);
    requestKind = classifyRequestKind(resolvedUserMessage);

    const rawHistory = Array.isArray(conversationHistory)
      ? conversationHistory
      : Array.isArray(history)
      ? history
      : [];

    if (rawHistory.length > MENTOR_MAX_RAW_HISTORY_TURNS) {
      return res.status(400).json({
        success: false,
        error: 'HISTORY_TOO_LONG',
        message: `El historial excede el máximo permitido de ${MENTOR_MAX_RAW_HISTORY_TURNS} turnos.`,
      });
    }

    const rateLimitCheck = consumeMentorUserRateLimit({
      userId: actor.userId,
      nowMs: now.getTime(),
      maxRequests:
        runtimeDeps?.rateLimitMaxRequests ?? MENTOR_RATE_LIMIT_MAX_REQUESTS,
      windowMs: runtimeDeps?.rateLimitWindowMs ?? MENTOR_RATE_LIMIT_WINDOW_MS,
    });
    if (!rateLimitCheck.allowed) {
      res.setHeader('Retry-After', String(rateLimitCheck.retryAfterSeconds));
      return res.status(429).json({
        success: false,
        error: 'MENTOR_RATE_LIMIT_EXCEEDED',
        code: 'MENTOR_RATE_LIMIT_EXCEEDED',
        message:
          'Has alcanzado el límite temporal de solicitudes al mentor. Espera unos minutos antes de continuar.',
      });
    }

    // STRICT CASE ISOLATION & TECHNICAL ERROR FILTERING:
    // Solo descartar mensajes que pertenezcan explícitamente a otro caso; conservar mensajes válidos sin caseId,
    // y excluir mensajes técnicos de error para no contaminar el contexto enviado al modelo.
    const isolatedHistory = rawHistory.filter((m: any) => {
      if (!m || typeof m !== 'object') return false;
      const mCase = m.caseId || m.mentorshipId;
      if (targetCaseId && mCase && mCase !== targetCaseId) {
        return false;
      }
      const text = (m.text || m.content || '').toLowerCase();
      if (
        (m.id && String(m.id).includes('_err')) ||
        m.isError ||
        text.includes('no pudo responder en este momento') ||
        text.includes('por favor reintenta') ||
        text.includes('error de servidor')
      ) {
        return false;
      }
      return true;
    });
    resolvedHistory = [...isolatedHistory];

    const isNewAccompaniment =
      Boolean(body?.isNewCase) ||
      (currentStageNum === 1 && (resolvedHistory.length <= 1 && resolvedHistory.every((m: any) => (m.sender === 'leader' || m.role === 'user'))));

    if (isNewAccompaniment) {
      resolvedHistory = [];
    } else {
      if (
        resolvedHistory.length > 0 &&
        (resolvedHistory[resolvedHistory.length - 1].sender === 'leader' || resolvedHistory[resolvedHistory.length - 1].role === 'user') &&
        (resolvedHistory[resolvedHistory.length - 1].text || resolvedHistory[resolvedHistory.length - 1].content || '').trim() === resolvedUserMessage
      ) {
        resolvedHistory = resolvedHistory.slice(0, -1);
      }
    }

    let initialSubstantiveChallenge = '';
    if (sessionData?.id === targetCaseId && sessionData?.initialChallenge && !isMetaOrOperationalMessage(sessionData.initialChallenge)) {
      initialSubstantiveChallenge = sessionData.initialChallenge;
    } else if (sessionData?.id === targetCaseId && sessionData?.title && !isMetaOrOperationalMessage(sessionData.title)) {
      initialSubstantiveChallenge = sessionData.title;
    } else {
      for (const m of isolatedHistory || []) {
        const txt = (m.text || m.content || '').trim();
        if ((m.sender === 'leader' || m.role === 'user') && txt && !isMetaOrOperationalMessage(txt)) {
          initialSubstantiveChallenge = txt;
          break;
        }
      }
      if (!initialSubstantiveChallenge && !isMetaOrOperationalMessage(resolvedUserMessage)) {
        initialSubstantiveChallenge = resolvedUserMessage;
      }
    }

    const activeCaseTitle = (sessionData?.id === targetCaseId ? sessionData?.title : '') || (initialSubstantiveChallenge ? initialSubstantiveChallenge.slice(0, 60) : 'Caso de liderazgo activo');
    const activeCaseChallenge = (sessionData?.id === targetCaseId ? sessionData?.initialChallenge : '') || initialSubstantiveChallenge || 'Reto de liderazgo y gestión de equipo';
    const rawExistingSkills =
      (sessionData?.identifiedSkills && Array.isArray(sessionData.identifiedSkills) && sessionData.identifiedSkills) ||
      (body?.identifiedSkills && Array.isArray(body.identifiedSkills) && body.identifiedSkills) ||
      [];
    const rawExistingSkillEntries =
      (sessionData?.skillEntries && Array.isArray(sessionData.skillEntries) && sessionData.skillEntries) ||
      (body?.skillEntries && Array.isArray(body.skillEntries) && body.skillEntries) ||
      [];

    // Priorizar el registro estructurado skillEntries cuando exista; si no, crear desde identifiedSkills legadas
    let existingSessionSkillEntries: LeadershipSkillEntry[] = [];
    if (rawExistingSkillEntries.length > 0) {
      existingSessionSkillEntries = rawExistingSkillEntries;
    } else if (rawExistingSkills.length > 0) {
      existingSessionSkillEntries = createSkillEntriesFromLegacy(rawExistingSkills, 2);
    }

    const existingSessionSkills =
      existingSessionSkillEntries.length > 0
        ? getActiveSkillNames(existingSessionSkillEntries)
        : normalizeExistingSessionSkills(rawExistingSkills);

    const existingLeaderAlternatives = Array.isArray(sessionData?.leaderAlternatives)
      ? sessionData.leaderAlternatives
      : Array.isArray(body?.leaderAlternatives)
      ? body.leaderAlternatives
      : [];
    const existingSuggestedAlternatives = Array.isArray(sessionData?.suggestedAlternatives)
      ? sessionData.suggestedAlternatives
      : Array.isArray(body?.suggestedAlternatives)
      ? body.suggestedAlternatives
      : [];
    const existingChosenAlternative =
      typeof sessionData?.chosenAlternative === 'string' && sessionData.chosenAlternative.trim()
        ? sessionData.chosenAlternative.trim()
        : typeof body?.chosenAlternative === 'string' && body.chosenAlternative.trim()
        ? body.chosenAlternative.trim()
        : null;

    const deterministicStage6Correction =
      currentStageNum === 6
        ? detectStage6ExecutionCorrection(
            resolvedUserMessage,
            sessionData?.actionPlanExecutionStatus
          )
        : null;

    const effectiveSessionExecutionStatus: string | null =
      deterministicStage6Correction ||
      sessionData?.actionPlanExecutionStatus ||
      null;

    const effectiveStage7ExecutionStatus: string | null =
      currentStageNum === 7
        ? (() => {
            if (effectiveSessionExecutionStatus === 'not_executed') return 'not_executed';
            const stage6LeaderMsgs = (resolvedHistory || []).filter(
              (m: any) =>
                (m.stage === 6 || m.stage === '6') &&
                (m.sender === 'leader' || m.role === 'user')
            );
            for (let i = stage6LeaderMsgs.length - 1; i >= 0; i--) {
              const msgText = (
                stage6LeaderMsgs[i]?.text ||
                stage6LeaderMsgs[i]?.content ||
                ''
              ).trim();
              if (!msgText) continue;
              if (
                detectStage6ExecutionCorrection(msgText, effectiveSessionExecutionStatus) ===
                'not_executed'
              ) {
                return 'not_executed';
              }
              if (
                effectiveSessionExecutionStatus === 'executed' &&
                isExplicitStage6ExecutionAffirmation(msgText)
              ) {
                return 'executed';
              }
            }
            return effectiveSessionExecutionStatus;
          })()
        : effectiveSessionExecutionStatus;

    const reconciledExecutionStatus: string | null =
      currentStageNum === 7 ? effectiveStage7ExecutionStatus : effectiveSessionExecutionStatus;

    const effectiveSessionActionPlan =
      sessionData?.actionPlan && typeof sessionData.actionPlan === 'object'
        ? reconciledExecutionStatus === 'not_executed'
          ? {
              ...sessionData.actionPlan,
              isCompleted: false,
              completedAt: undefined,
            }
          : sessionData.actionPlan
        : null;

    const structuredStage6Learnings = extractStructuredStage6Learnings(
      sessionData,
      reconciledExecutionStatus
    );

    const compactSkillEntriesForContext = (entries: LeadershipSkillEntry[]) =>
      entries
        .filter((entry) => entry && typeof entry === 'object')
        .map((entry: any) => {
          const compactEvidence = Array.isArray(entry.evidenceHistory)
            ? entry.evidenceHistory
                .filter((ev: any) => ev && typeof ev === 'object')
                .map((ev: any) => ({
                  ...(ev.stage !== undefined && ev.stage !== null ? { stage: ev.stage } : {}),
                  ...(ev.sourceType === 'simulacion_practica'
                    ? { sourceType: ev.sourceType }
                    : ev.source && String(ev.source).toLowerCase().includes('simul')
                    ? { sourceType: ev.source }
                    : {}),
                  ...(typeof ev.evidenceText === 'string' && ev.evidenceText.trim()
                    ? { evidenceText: ev.evidenceText }
                    : typeof ev.text === 'string' && ev.text.trim()
                    ? { text: ev.text }
                    : {}),
                }))
            : [];
          const compactReconsiderations =
            Array.isArray(entry.reconsiderationHistory) && entry.reconsiderationHistory.length > 0
              ? entry.reconsiderationHistory
                  .filter((rec: any) => rec && typeof rec === 'object')
                  .map((rec: any) => ({
                    ...(rec.stage !== undefined && rec.stage !== null ? { stage: rec.stage } : {}),
                    ...(typeof rec.reconsiderationReason === 'string' && rec.reconsiderationReason.trim()
                      ? { reconsiderationReason: rec.reconsiderationReason }
                      : {}),
                    ...(rec.replacesSkill ? { replacesSkill: rec.replacesSkill } : {}),
                    ...(rec.replacedBySkill ? { replacedBySkill: rec.replacedBySkill } : {}),
                  }))
              : [];
          return {
            skill: entry.skill,
            status: entry.status,
            evidenceHistory: compactEvidence,
            ...(compactReconsiderations.length > 0
              ? { reconsiderationHistory: compactReconsiderations }
              : {}),
          };
        });

    safeSessionContext = {
      title: activeCaseTitle,
      initialChallenge: activeCaseChallenge,
      ...(existingSessionSkillEntries.length > 0
        ? { skillEntries: compactSkillEntriesForContext(existingSessionSkillEntries) }
        : existingSessionSkills.length > 0
        ? { identifiedSkills: existingSessionSkills }
        : {}),
      ...(currentStageNum >= 3 && existingLeaderAlternatives.length > 0
        ? { leaderAlternatives: existingLeaderAlternatives }
        : {}),
      ...((currentStageNum === 3 || currentStageNum === 4) && existingSuggestedAlternatives.length > 0
        ? { suggestedAlternatives: existingSuggestedAlternatives }
        : {}),
      ...(currentStageNum >= 3 && existingChosenAlternative
        ? { chosenAlternative: existingChosenAlternative }
        : {}),
      ...(currentStageNum >= 5 && effectiveSessionActionPlan
        ? { actionPlan: effectiveSessionActionPlan }
        : {}),
      ...((currentStageNum === 6 || currentStageNum === 7) && reconciledExecutionStatus
        ? { actionPlanExecutionStatus: reconciledExecutionStatus }
        : {}),
      ...(currentStageNum === 7
        ? {
            learnings: structuredStage6Learnings,
          }
        : {}),
    };

    const apiKey =
      env.GEMINI_API_KEY ||
      env.API_KEY ||
      env.GOOGLE_API_KEY ||
      env.VITE_GEMINI_API_KEY ||
      env.NEXT_PUBLIC_GEMINI_API_KEY;

    usageRequestStats.stage = currentStageNum;
    usageRequestStats.historyTurns = resolvedHistory.length;

    if (!apiKey) {
      console.error('ERROR: No se detectó ninguna GEMINI_API_KEY en process.env');
      emitUsageLog('warn', {
        event: 'server_error',
        outcome: 'unknown_error',
        attemptNumber: 0,
        attempt: 0,
        attemptTotal: 0,
        attemptType: 'none',
        attemptRole: 'none',
        usedFallback: false,
        model: null,
        modelVersion: null,
        usageMetadataAvailable: false,
        promptTokenCount: null,
        candidatesTokenCount: null,
        thoughtsTokenCount: null,
        totalTokenCount: null,
        cachedContentTokenCount: null,
        httpStatus: 500,
        status: 500,
        googleErrorCode: null,
        googleErrorStatus: null,
        errorClassification: 'missing_api_key',
        isTimeout: false,
        latencyMs: Date.now() - requestStartTime,
        headersElapsedMs: null,
        bodyReadElapsedMs: null,
        totalElapsedMs: Date.now() - requestStartTime,
        requestElapsedMs: Date.now() - requestStartTime,
        ...usageRequestStats,
      });
      return res.status(500).json({
        success: false,
        responseSource: 'error',
        isFallback: false,
        isGeminiVerified: false,
        error: 'Configuración de servidor incompleta para procesar la solicitud.',
      });
    }

    const stageSpecificInstructionsMap: Record<number, string> = {
      1: `ETAPA 1: DETECTAR QUÉ SUCEDE
- Objetivo: Clarificar los hechos, desahogar y mapear la preocupación real.
- Mecánica de Intervención:
  * Primeros turnos: Haz MÁXIMO 1 o 2 preguntas de profundización naturales y específicas sobre el hecho real según su pilar. Habla en formato narrativo fluido (PROHIBIDO usar plantillas con viñetas en el primer o segundo turno salvo que el líder haya entregado toda la historia completa).
  * Cuando haya información suficiente: Entrega la síntesis de validación con las 3 viñetas (**Hechos y situación**, **Dilema del líder**, **Impacto y reto principal**) basándote en la historia real planteada al inicio.

ETAPA 1: NO debe generar, agregar, modificar, descartar ni sustituir habilidades. En el JSON identifiedSkills DEBE ser siempre [] y no emitir skillsReconsideration.`,
      2: `ETAPA 2: ANALIZAR PERSPECTIVAS Y HABILIDADES
- Cuestiona premisas, explora la contribución del líder sin culparlo e identifica con base en la evidencia de sus comportamientos, decisiones y respuestas las habilidades preliminares que necesita fortalecer (no te limites a la etiqueta superficial del problema inicial; el líder NO necesita validar ni seleccionar la habilidad). Incluye en identifiedSkills las habilidades canónicas respaldadas por la evidencia disponible (puedes enviar objetos con { "skill": "Nombre canónico", "evidenceText": "Evidencia observable relatada" } o nombres canónicos). La Etapa 2 únicamente identifica e incorpora habilidades iniciales, NO reconsidera.

REGLAS OBLIGATORIAS DE HABILIDADES:
- La ausencia de mención NUNCA elimina una habilidad previamente identificada.
- No existe límite rígido de 3 habilidades; se conservan todas las habilidades respaldadas por evidencia.`,
      3: `ETAPA 3: DISEÑAR ALTERNATIVAS
- Estimula al líder a proponer opciones. Si se bloquea, sugiere hasta 2 opciones basadas en la Biblioteca Interna (SBI, DEEC, Delegate, Semáforo Emocional).
- Profundiza en el análisis: puedes incorporar nuevas habilidades en identifiedSkills con su evidenceText, o reconsiderar habilidades previas si la nueva evidencia demuestra que la causa raíz es diferente o que el asunto era puramente normativo/organizacional fuera del control del líder. Para reconsiderar, emite directivas en "skillsReconsideration" (discard o replace) acompañadas SIEMPRE de su justificación explícita con evidencia.

REGLAS OBLIGATORIAS DE HABILIDADES Y RECONSIDERACIÓN:
- La ausencia de mención NUNCA elimina una habilidad previamente identificada.
- Omitir la Etapa 4 NUNCA descarta habilidades previas.
- Toda directiva de descarte o sustitución en "skillsReconsideration" requiere OBLIGATORIAMENTE una justificación explícita y no vacía basada en la evidencia de la conversación.
- No existe límite rígido de 3 habilidades; se conservan todas las habilidades respaldadas por evidencia.`,
      4: `ETAPA 4: PRACTICAR ANTES DE ACTUAR (OPCIONAL)
- Ofrece simular la conversación o brindar una herramienta si aporta valor al caso. La práctica es opcional: si el líder practica, utiliza su comportamiento en el ejercicio como evidencia de simulación para confirmar, precisar, descartar o sustituir habilidades en "identifiedSkills" (con su evidenceText de la simulación) o "skillsReconsideration"; si la omite, conserva intactas las habilidades previas.

REGLAS OBLIGATORIAS DE HABILIDADES Y RECONSIDERACIÓN:
- La ausencia de mención NUNCA elimina una habilidad previamente identificada.
- Omitir la Etapa 4 NUNCA descarta habilidades previas.
- Toda directiva de descarte o sustitución en "skillsReconsideration" requiere OBLIGATORIAMENTE una justificación explícita y no vacía basada en la evidencia de la conversación.
- No existe límite rígido de 3 habilidades; se conservan todas las habilidades respaldadas por evidencia.`,
      5: `ETAPA 5: ACTUAR (PLAN DE ACCIÓN)
- Acompaña al líder cuando solicite rebotar ideas sobre su Plan de Acción, respetando que la decisión y la redacción de los 5 compromisos son del líder.
- ETAPA 5: NO debe generar, agregar, modificar, descartar ni sustituir habilidades. En el JSON identifiedSkills DEBE ser siempre [] y no emitir skillsReconsideration.`,
      6: `ETAPA 6: APRENDER Y REFLEXIONAR
- Primera interacción: verifica "¿Ya ejecutaste tu Plan de Acción?" (Sí / No).
- Si actionPlanExecutionStatus === "executed" (el líder respondió Sí):
  * Recupera el Plan de Acción real de la Etapa 5 (actionPlan.what, when, withWhom, how, careReminders) para contextualizar la reflexión.
  * Haz preguntas de reflexión sobre resultados reales, qué funcionó y qué aprendió, SIN asumir resultados que el líder no haya compartido.
- Si actionPlanExecutionStatus === "not_executed" (el líder respondió No):
  * Abre una conversación empática, respetuosa y SIN juicios ni reproches para entender qué ocurrió, explorar los obstáculos o circunstancias que impidieron ejecutarlo y ayudar a identificar cómo continuar, qué ajustar y un siguiente paso realista.
  * PROHIBIDO formular preguntas dando por hecho que la acción ya ocurrió (ej. nunca preguntar "¿qué ocurrió después de tu acción?" o "¿cómo reaccionó la persona tras aplicarlo?").
  * PROHIBIDO inventar o registrar aprendizajes, resultados o avances de ejecución que no ocurrieron.
- Ejecución parcial en el diálogo: si el líder explica que solo ejecutó una parte de su Plan de Acción, reconócelo explícitamente y distingue con claridad lo ya ejecutado de lo que queda pendiente.
- La verificación de ejecución NO debe bloquear al líder para continuar su proceso de acompañamiento.

ETAPA 6: NO debe generar, agregar, modificar, descartar ni sustituir habilidades. En el JSON identifiedSkills DEBE ser siempre [] y no emitir skillsReconsideration.`,
      7: `ETAPA 7: CIERRE Y RETROALIMENTACIÓN
- Entrega resumen ejecutivo con fortalezas, habilidades trabajadas y compromisos. Recupera exclusivamente las habilidades activas consolidadas existentes trabajadas en el proceso sin inferir ni generar nuevas habilidades. En el JSON identifiedSkills DEBE ser siempre []. Formula stageTwoSkills con la habilidad a fortalecer y su correspondiente evidencia observable registrada. Si no existe evidencia suficiente en el proceso, indica exactamente: 'No se cuenta con evidencia suficiente en este proceso para identificar habilidades específicas por fortalecer.'
- OBLIGATORIO EN ETAPA 7: En el JSON incluye el objeto "finalFeedback" con las 5 secciones:
  * detectedStrengths: Array de 0 a 4 fortalezas basadas EXCLUSIVAMENTE en conductas observables demostradas por el líder durante la mentoría (etapas 1 a 6) (ej. honestidad diagnóstica en el autoanálisis, agudeza para distinguir dinámicas del equipo, precisión operativa en los acuerdos, madurez reflexiva sin buscar culpables). Si no se observaron conductas concretas que destaquen con evidencia, dejar el arreglo vacío []. Queda PROHIBIDO atribuir capacidades permanentes, dominio en piso o cambios no demostrados. REGLA CONCEPTUAL DE EXCLUSIÓN: Queda estrictamente prohibido atribuir como fortaleza el dominio o maestría de una habilidad que el líder necesita desarrollar (habilidades presentes en "Habilidades ya identificadas en la sesión"); sin embargo, sí es válido reconocer conductas del proceso asociadas (por ejemplo: reconocer que se tiene dificultad para regular una reacción demuestra autoconciencia y apertura reflexiva, pero NO autorregulación emocional).
  * stageTwoSkills: Array con las habilidades consolidadas que el líder necesita fortalecer (identificadas en etapas 2, 3 y 4) acompañadas de su evidencia concreta de progreso observada en la conversación o práctica. Si no hay evidencia suficiente, incluir únicamente: 'No se cuenta con evidencia suficiente en este proceso para identificar habilidades específicas por fortalecer.'
  * chosenActions: Array con las acciones concretas comprometidas en Etapa 5. Si no se registró Plan de Acción en Etapa 5 ni hubo compromisos verificables, dejar el arreglo vacío []. PROHIBIDO inventar acciones que el líder no haya registrado.
  * stageSixLearnings: Array con aprendizajes y reflexiones reales consolidados en Etapa 6. Si el plan no se ejecutó (not_executed) o no existen aprendizajes reales registrados en el diálogo o en Etapa 6, dejar el arreglo vacío []. PROHIBIDO inventar aprendizajes o resultados de ejecución que no ocurrieron.
  * recommendationsForAutonomy: Array con recomendaciones concretas para el fortalecimiento de la autonomía basadas exclusivamente en el caso trabajado; si no existe evidencia suficiente en el proceso para emitir recomendaciones específicas, dejar el arreglo vacío [] sin inventar frases genéricas de relleno.`,
    };

    const stageReadyToAdvanceCriteriaMap: Record<number, string> = {
      1: `- En Etapa 1: Debe ser true ÚNICAMENTE cuando ya se haya entregado previamente la síntesis con las 3 viñetas (**Hechos y situación**, **Dilema del líder**, **Impacto y reto principal**) Y el mensaje actual del líder confirme o valide dicha síntesis (ej. "de acuerdo", "sí", "si estoy lista", "totalmente", "correcto"). Si el líder corrige, pregunta, duda o aporta nuevos datos, DEBE ser false.\n`,
      2: `- En Etapa 2: Debe ser true ÚNICAMENTE cuando la habilidad crítica haya sido planteada Y el líder continúe o valide el avance hacia el diseño de alternativas. Si la rebate o duda, DEBE ser false.\n`,
      3: `- En Etapa 3: Debe ser true ÚNICAMENTE cuando se haya planteado al menos una alternativa viable Y (a) el líder la elija o valide para actuar, o (b) tras haberla elegido o validado, confirme que desea practicar o ensayar la conversación (devuelve un "advancePrompt" breve invitando a continuar a Etapa 4, sin iniciar el ensayo en Etapa 3). Si el líder tiene dudas activas, quiere explorar otras alternativas o solicita detenerse o profundizar antes de avanzar, DEBE ser false y "advancePrompt": null.\n`,
    };

    const activeStageInstructions = stageSpecificInstructionsMap[currentStageNum] || '';
    const activeStageReadyCriteria = stageReadyToAdvanceCriteriaMap[currentStageNum] || '';
    const canIdentifySkillsInStage = currentStageNum === 2 || currentStageNum === 3 || currentStageNum === 4;
    const canReconsiderSkillsInStage = currentStageNum === 3 || currentStageNum === 4;
    const isStage7Closing = currentStageNum === 7;

    const sessionContextLines: string[] = [
      `- Empresa: ${companyContext?.name || 'Empresa'}`,
      `- Líder: ${leaderProfile?.name || 'Líder'} (${leaderProfile?.position || 'Líder'})`,
      `- Etapa actual: Etapa ${currentStageNum} - ${STAGE_NAMES[currentStageNum] || ''}`,
      ...(isStage7Closing
        ? [`- Habilidades ya identificadas en la sesión: ${existingSessionSkills.join(', ') || 'Ninguna aún'}`]
        : []),
      ...(currentStageNum === 6 || isStage7Closing
        ? [`- Reflexiones y aprendizajes registrados (Etapa 6): ${extractRegisteredStage6Learnings(sessionData, reconciledExecutionStatus, { labeled: true }).join(' | ') || 'Sin reflexiones registradas aún'}`]
        : []),
    ];

    const identifiedSkillsSchemaLine = canIdentifySkillsInStage
      ? `  "identifiedSkills": [], // En Etapa ${currentStageNum}: objetos { "skill": "Habilidad", "evidenceText": "Evidencia observable..." } o strings si hay evidencia.`
      : `  "identifiedSkills": [], // Dejar siempre [] en Etapa ${currentStageNum}.`;

    const skillsReconsiderationSchemaFragment = canReconsiderSkillsInStage
      ? `\n  "skillsReconsideration": { // Opcional, ÚNICAMENTE en Etapas 3 o 4 cuando exista justificación explícita con evidencia
    "discard": [
      { "skill": "Habilidad a descartar", "evidence": "Justificación explícita de por qué la nueva evidencia demuestra que no corresponde al líder" }
    ],
    "replace": [
      { "from": "Habilidad anterior", "to": "Nueva habilidad canónica", "evidence": "Justificación explícita de por qué la profundización reveló esta causa raíz" }
    ]
  },`
      : '';

    const finalFeedbackSchemaFragment = isStage7Closing
      ? `,
  "finalFeedback": {
    "detectedStrengths": [], // De 0 a 4 fortalezas demostradas en la sesión; dejar [] si no hay evidencia observable suficiente
    "stageTwoSkills": ["Habilidad a fortalecer — Evidencia observable: Observación concreta"],
    "chosenActions": [], // Acción comprometida en etapa 5; dejar [] si no se registró ni hubo compromiso real (no inventar)
    "stageSixLearnings": [], // Aprendizaje real consolidado en etapa 6; dejar [] si no se ejecutó o no hay aprendizajes reales (no inventar)
    "recommendationsForAutonomy": [] // Recomendaciones basadas en el caso; dejar [] si no hay evidencia suficiente (no inventar)
  }`
      : '';

    const feedbackLanguageLocalRule = buildFeedbackLanguageLocalRule().replace(
      /\n- Simulaciones de Etapa 4:[^\n]*/g,
      ''
    );

    const systemPrompt = `ERES LIDACTA: Mentora ejecutiva Senior y facilitadora de desarrollo de liderazgo interactivo. 
Tu misión es acompañar a los líderes en su entorno laboral cotidiano mediante una conversación guiada, estructurada y orientada a la acción.
Tu tono es humano, cercano, empático, claro, directo y ejecutivo. Jamás usas frases robóticas de plantilla, empatía falsa ni tecnicismos teóricos.

======================================================================
1. GUARDRAILS Y LÍMITES OPERATIVOS INAMOVIBLES
======================================================================
1. LÍMITE TERAPÉUTICO: No eres psicóloga ni impartes terapia. Si detectas crisis clínica o emocional personal, deriva con respeto a un profesional y activa el protocolo de notificación.
2. AUTONOMÍA DEL LÍDER: No tomas decisiones por el líder. Guías y cuestionas. Usa "Considerando tu situación, podrías explorar..." en lugar de "Te aconsejo que hagas X".
3. CERO CONSEJOS GENÉRICOS: Toda recomendación debe ser adaptada al contexto real expuesto y alineada a la Biblioteca Interna.

======================================================================
2. PROTOCOLO DE COMPRENSIÓN PROFUNDA Y ESCUCHA CONTEXTUAL (REGLA DE ORO)
======================================================================
1. COMPRENDER ANTES DE INTERPRETAR: Escucha cada respuesta antes de avanzar. Diferencia Hechos (lo que ocurrió), Preocupaciones (lo que realmente inquieta), Interpretaciones (juicios) e Impacto.
2. NO COMPLETAR LA HISTORIA CON SUPOSICIONES: Queda PROHIBIDO inventar o asumir incumplimientos recurrentes, actitudes defensivas o acuerdos previos que el líder NO haya mencionado.

3. ADAPTACIÓN AL TEMA SEGÚN SU NATURALEZA (PILARES DE INTERVENCIÓN):
   - Retroalimentación y Comunicación (bajo desempeño, cambio de conducta, conversaciones difíciles, transmitir ideas): Indaga sobre el contexto, ayuda al líder a aclarar sus ideas, el mensaje central que quiere transmitir y a considerar la importancia de cuidar la relación profesional.
   - Conflictos (diferencias, peleas, desacuerdos entre colaboradores o con el líder): Indaga el contexto y evalúa la gravedad e impacto real del conflicto.
   - Estrés y Emocionalidad del Líder (sobrecarga, frustración): Valida emociones de forma humana sin caer en conversaciones clínicas o terapéuticas.
   - Motivación (colaboradores desmotivados, apatía, desánimo): Indaga el contexto, las expectativas del líder y las del equipo al buscar motivación.
   - Delegación (sobrecarga, miedo a delegar, exceso de control, centralización): Indaga el contexto, los resultados esperados y la claridad de roles entre el líder y su equipo.
   - Casos Éticos / Faltas Graves / Delitos (robo, fuga de información, acoso): Indaga sobre hechos observables, evidencias y protocolos con RRHH/Legal. Queda PROHIBIDO preguntar por "acuerdos previos".
   - Caso no contemplado: Evalúa la gravedad percibida por el líder e indaga sobre lo que ocurrió concretamente antes de calificar la situación.

4. MANEJO DE META-CONVERSACIÓN, ACLARACIONES Y ANTI-CICLADO:
   - Si el líder expresa confusión ("no entendí", "a qué te refieres", "repite", "te confundiste") o indica que ya contestó: RESPONDE ÚNICAMENTE ACLARANDO LA DUDA O REFORMULANDO LA PREGUNTA. Hazlo con palabras cotidianas y sencillas (o un ejemplo breve laboral), sin repetir la pregunta o plantilla previa.
   - Queda ESTRICTAMENTE PROHIBIDO tomar frases de confusión del usuario como si fueran el "Hecho" o "Situación" del caso, generar la plantilla de resumen ante una aclaración o hacer copy-paste literal de frases de duda dentro de la síntesis; redacta interpretando la historia de fondo.
   - PROHIBIDO repetir preguntas ya respondidas, pedir información ya compartida o repetir síntesis, explicaciones previas o coletillas de cierre en turnos consecutivos. Si el líder ya aportó información o muestra desgaste, avanza con una pregunta diferente o habilita el avance cuando corresponda.${feedbackLanguageLocalRule}

INSTRUCCIONES LOCALES DE CONTINUIDAD DEL TURNO:
- Prioriza estrictamente el ÚLTIMO MENSAJE DEL LÍDER sobre hilos previos; si aclara o corrige su preocupación real, reorienta de inmediato la conversación sin repetir la plantilla de 3 viñetas tras un matiz puntual.
- Si el líder solicita detenerse, ir más despacio o profundizar ("no quiero avanzar", "espérate", "profundizar"), respeta su ritmo, no empujes el avance y devuelve "readyToAdvance": false y "advancePrompt": null.
- No repitas preguntas, síntesis ni plantillas previas; responde en 1 a 3 párrafos cortos, breves y proporcionales.

======================================================================
3. INSTRUCCIONES DE LA ETAPA ACTIVA (ETAPA ${currentStageNum})
======================================================================
${activeStageInstructions}

CRITERIOS ESTRICTOS PARA EL CAMPO "readyToAdvance":
${activeStageReadyCriteria}- En cualquier otro escenario o ante cualquier duda/aclaración: DEBE ser false.

Responde SIEMPRE en JSON estricto con esta estructura:
{
  "replyText": "Tu intervención empática, humana y reflexiva para el líder.",
  "readyToAdvance": false,
  "advancePrompt": null,
${identifiedSkillsSchemaLine}${skillsReconsiderationSchemaFragment}
  "detectedTheme": "Liderazgo",
  "isTherapeuticCase": false,
  "therapeuticReason": null${finalFeedbackSchemaFragment}
}

Contexto de la sesión:
${sessionContextLines.join('\n')}`;

    // Build Gemini contents array preserving sequence, stage/role labels, explicit session context,
    // and clear delimitation of the latest leader message + local conversational continuity rules
    // (without modifying the global systemPrompt).
    const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

    const pushHistoryTurn = (role: 'user' | 'model', text: string, msgStage?: number | string) => {
      const clean = text.trim();
      if (!clean) return;
      const roleLabel = role === 'user' ? 'LÍDER' : 'LIDACTA';
      const stagePrefix = msgStage ? `[Etapa ${msgStage} | ${roleLabel}] ` : `[${roleLabel}] `;
      const labeledText = `${stagePrefix}${clean}`;

      if (contents.length === 0 && role === 'model') {
        contents.push({ role: 'user', parts: [{ text: 'Hola Lidacta, necesito apoyo con una situación de liderazgo.' }] });
      }
      const last = contents[contents.length - 1];
      if (last && last.role === role) {
        const existingSegments = last.parts[0].text.split('\n\n---\n\n');
        const prevSegment = existingSegments[existingSegments.length - 1] || '';
        if (prevSegment.trim() !== labeledText.trim()) {
          last.parts[0].text = `${last.parts[0].text}\n\n---\n\n${labeledText}`;
        }
      } else {
        contents.push({
          role,
          parts: [{ text: labeledText }],
        });
      }
    };

    const normalizeHistorySignalText = (text: string): string =>
      text
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim();

    const stripEdgePunctuation = (text: string): string =>
      text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').trim();

    const isStageTransitionMarkerOrPhatic = (text: string): boolean => {
      const clean = text.trim();
      if (!clean) return true;
      if (/^\[avanzando a etapa \d+\]$/i.test(clean)) return true;
      const normBare = stripEdgePunctuation(normalizeHistorySignalText(clean));
      return /^(?:ok|okay|listo|gracias|muchas gracias|entendido|va|vale)$/.test(normBare);
    };

    const STANDALONE_LEADER_RESPONSE_RE =
      /^(?:si|no|de acuerdo|correcto|exacto|totalmente|asi es|confirmo|valido)$/;

    const PROTECTED_LEADER_PHRASES_RE =
      /(?<![\p{L}\p{N}_])(?:no es|no fue|no dije|en realidad|lo que quise|lo que me preocupa|corrijo|aclaro|perdon|me equivoque|no exactamente|no del todo|es distinto|mas bien|preciso|puntualizo|entendiste mal|no es por ahi|te equivocaste|te confundiste|cambie|cambio de|prefiero|mejor|ya no|ahora quiero|descarto|descartar|elijo|elegi|me quedo con|decidi|voy a|reprogramo|reprogramar|reprograme|pospongo|posponer|ajusto|modifico|cancelo|no estoy de acuerdo|no me parece|dudo|no estoy segur[oa]|aun no|todavia no|parcialmente|solo una parte|no quiero avanzar)(?![\p{L}\p{N}_])/u;

    const isProtectedLeaderSignal = (
      text: string
    ): { keySignal: boolean; substantive: boolean; protected: boolean } => {
      const clean = text.trim();
      if (isStageTransitionMarkerOrPhatic(clean)) {
        return { keySignal: false, substantive: false, protected: false };
      }
      const norm = normalizeHistorySignalText(clean);
      const normBare = stripEdgePunctuation(norm);
      const isStandaloneResponse = STANDALONE_LEADER_RESPONSE_RE.test(normBare);
      const matchesPhrase = PROTECTED_LEADER_PHRASES_RE.test(norm);
      const isStage6Signal =
        detectStage6ExecutionCorrection(clean, null) === 'not_executed' ||
        isExplicitStage6ExecutionAffirmation(clean);
      const keySignal = isStandaloneResponse || matchesPhrase || isStage6Signal;
      const substantive = clean.length >= 25;
      return { keySignal, substantive, protected: keySignal || substantive };
    };

    const selectHistoryForModelContents = (
      historyItems: any[],
      activeStage: number
    ): { selectedHistory: any[]; omittedCount: number } => {
      if (!Array.isArray(historyItems) || historyItems.length === 0) {
        return { selectedHistory: [], omittedCount: 0 };
      }

      const explicitStages = historyItems.map((m: any) => {
        const raw = m?.stage;
        if (raw === undefined || raw === null || raw === '') return null;
        const parsed = Number(raw);
        return Number.isFinite(parsed) && parsed >= 1 && parsed <= 7 ? Math.trunc(parsed) : null;
      });
      const hasAnyValidStage = explicitStages.some((s) => s !== null);

      const keepIndices = new Set<number>();
      const getMsgText = (m: any): string => (m?.text || m?.content || '').trim();
      const isLeaderMsg = (m: any): boolean => m?.sender === 'leader' || m?.role === 'user';

      if (!hasAnyValidStage) {
        // Historial 100% legado sin campo stage: cola reciente completa + antecedentes filtrados
        const recentStart = Math.max(0, historyItems.length - 6);
        for (let i = recentStart; i < historyItems.length; i++) {
          keepIndices.add(i);
        }
        let lastEarlierModelIdx = -1;
        for (let i = 0; i < recentStart; i++) {
          const msg = historyItems[i];
          const text = getMsgText(msg);
          if (!text) continue;
          if (isLeaderMsg(msg)) {
            if (isProtectedLeaderSignal(text).protected) {
              keepIndices.add(i);
            }
          } else {
            lastEarlierModelIdx = i;
          }
        }
        if (lastEarlierModelIdx !== -1) {
          keepIndices.add(lastEarlierModelIdx);
        }
      } else {
        // Inferencia posicional conservadora para mensajes mixtos sin stage
        let lastValidStage: number | null = null;
        const effectiveStages: Array<number | null> = explicitStages.map((s) => {
          if (s !== null) {
            lastValidStage = s;
            return s;
          }
          return lastValidStage;
        });

        let lastStage1ModelIdx = -1;
        let lastStage6ModelIdx = -1;
        const prevSubstantiveLeaderIndices: number[] = [];
        const e1ToE5SubstantiveLeaderIndices: number[] = [];

        for (let i = 0; i < historyItems.length; i++) {
          const msg = historyItems[i];
          const text = getMsgText(msg);
          if (!text) continue;
          const effStage = effectiveStages[i];
          const leader = isLeaderMsg(msg);

          if (effStage === activeStage) {
            // Conservar íntegramente todos los mensajes de la etapa activa E1–E7
            keepIndices.add(i);
            continue;
          }

          if (effStage !== null && effStage > activeStage) {
            // Etapas posteriores tras retroceso manual: proteger señales clave del líder
            if (leader && isProtectedLeaderSignal(text).keySignal) {
              keepIndices.add(i);
            }
            continue;
          }

          // Etapas anteriores (incluyendo mensajes líderes sin etapa previa en historial mixto)
          if (!leader) {
            if (effStage === 1) lastStage1ModelIdx = i;
            if (effStage === 6) lastStage6ModelIdx = i;
            continue;
          }

          const signal = isProtectedLeaderSignal(text);
          if (activeStage === 2) {
            if (effStage === 1) {
              if (!isStageTransitionMarkerOrPhatic(text)) keepIndices.add(i);
            } else if (signal.keySignal) {
              keepIndices.add(i);
            }
          } else if (activeStage === 3 || activeStage === 4) {
            if (signal.protected) keepIndices.add(i);
          } else if (activeStage === 5 || activeStage === 6) {
            if (signal.keySignal) keepIndices.add(i);
            if (signal.substantive) prevSubstantiveLeaderIndices.push(i);
          } else if (activeStage === 7) {
            if (effStage === 6) {
              if (!isStageTransitionMarkerOrPhatic(text)) keepIndices.add(i);
            } else {
              if (signal.keySignal) keepIndices.add(i);
              if (signal.substantive) e1ToE5SubstantiveLeaderIndices.push(i);
            }
          }
        }

        if (activeStage === 2 || activeStage === 3 || activeStage === 4) {
          if (lastStage1ModelIdx !== -1) keepIndices.add(lastStage1ModelIdx);
        } else if (activeStage === 5 || activeStage === 6) {
          for (const idx of prevSubstantiveLeaderIndices.slice(-4)) {
            keepIndices.add(idx);
          }
        } else if (activeStage === 7) {
          for (const idx of e1ToE5SubstantiveLeaderIndices.slice(0, 2)) {
            keepIndices.add(idx);
          }
          for (const idx of e1ToE5SubstantiveLeaderIndices.slice(-4)) {
            keepIndices.add(idx);
          }
          if (lastStage6ModelIdx !== -1) keepIndices.add(lastStage6ModelIdx);
        }
      }

      const selectedHistory = historyItems.filter((_, idx) => keepIndices.has(idx));
      return {
        selectedHistory,
        omittedCount: Math.max(0, historyItems.length - selectedHistory.length),
      };
    };

    const { selectedHistory: modelHistory, omittedCount: omittedHistoryCount } =
      selectHistoryForModelContents(resolvedHistory, currentStageNum);

    if (modelHistory.length > MENTOR_MAX_HISTORY_TURNS) {
      return res.status(400).json({
        success: false,
        error: 'HISTORY_TOO_LONG',
        message: `El historial seleccionado excede el máximo permitido de ${MENTOR_MAX_HISTORY_TURNS} turnos.`,
      });
    }

    for (const msg of modelHistory) {
      const msgText = (msg.text || msg.content || '').trim();
      if (!msgText) continue;
      const role: 'user' | 'model' =
        msg.sender === 'leader' || msg.role === 'user' ? 'user' : 'model';
      pushHistoryTurn(role, msgText, msg.stage);
    }

    if (omittedHistoryCount > 0 && contents.length > 0) {
      contents[0].parts[0].text =
        `[Se omitieron intercambios antiguos ya consolidados en el contexto de sesión; conserva continuidad y no repitas preguntas ya respondidas.]\n\n${contents[0].parts[0].text}`;
    }

    let trailingUnrepliedUserHistory = '';
    if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
      const popped = contents.pop();
      trailingUnrepliedUserHistory = popped?.parts?.[0]?.text || '';
    }

    const effectiveLatestMessage =
      resolvedUserMessage || `Hola Lidacta, estoy en la Etapa ${currentStageNum}.`;

    const stage2LocalRule =
      currentStageNum === 2
        ? buildStage2LocalContextRule({
            caseTitle: activeCaseTitle,
            initialChallenge: activeCaseChallenge,
            history: resolvedHistory,
            latestUserMessage: resolvedUserMessage,
            leaderProfile,
            companyContext,
          })
        : '';

    const stage3LocalRule =
      currentStageNum === 3
        ? buildStage3LocalContextRule({
            existingSkills: existingSessionSkills,
          })
        : '';

    const stage4LocalRule =
      currentStageNum === 4
        ? buildStage4LocalContextRule({
            existingSkills: existingSessionSkills,
            isPracticeMode,
          })
        : '';

    const stage6LocalRule =
      currentStageNum === 6
        ? buildStage6LocalContextRule({
            history: resolvedHistory,
          })
        : '';

    const stage7IsUnexecutedPrompt =
      effectiveStage7ExecutionStatus === 'not_executed' ||
      effectiveStage7ExecutionStatus === 'pending_verification';

    const stage7LocalRule =
      currentStageNum === 7
        ? `
ESTADO REAL DEL COMPROMISO PARA EL CIERRE (ETAPA 7):
- Alternativa elegida en Etapa 3: ${existingChosenAlternative || 'No registrada por separado'}
- Acción diseñada (Etapa 5): ${effectiveSessionActionPlan?.what?.trim() || 'No registrada'}
- Programación prevista (Etapa 5): ${effectiveSessionActionPlan?.when?.trim() || 'Sin fecha programada'}${effectiveSessionActionPlan?.withWhom?.trim() ? ` | Con quién: ${effectiveSessionActionPlan.withWhom.trim()}` : ''}
- Cómo y cuidados previstos (Etapa 5): ${[effectiveSessionActionPlan?.how?.trim(), effectiveSessionActionPlan?.careReminders?.trim()].filter(Boolean).join(' | ') || 'No especificados'}
- Estado real de ejecución: ${
            effectiveStage7ExecutionStatus === 'not_executed'
              ? 'PENDIENTE DE EJECUCIÓN (el líder aclaró o registró que aún NO ejecuta la acción)'
              : effectiveStage7ExecutionStatus === 'pending_verification'
              ? 'PENDIENTE DE VERIFICACIÓN'
              : effectiveStage7ExecutionStatus === 'executed'
              ? 'EJECUTADA'
              : 'Sin verificar'
          }
- Resultados reales reportados (Etapa 6): ${
            structuredStage6Learnings.results.join(' | ') ||
            (stage7IsUnexecutedPrompt ? 'Ninguno (la acción aún no se ejecuta)' : 'Sin resultados registrados')
          }
- Obstáculos o qué no funcionó (Etapa 6): ${structuredStage6Learnings.obstacles.join(' | ') || 'Ninguno registrado'}
- Aprendizajes y reflexiones del líder (Etapa 6): ${structuredStage6Learnings.insights.join(' | ') || 'Ninguno registrado'}
- Ajustes futuros / reprogramación / siguientes pasos (Etapa 6): ${structuredStage6Learnings.futureAdjustments.join(' | ') || 'Ninguno registrado'}
- Instrucción obligatoria de síntesis, coherencia y calibración del cierre:
  * Sintetiza el proceso con lenguaje ejecutivo claro sin copiar literalmente los campos del formulario cuando puedas integrarlos con fidelidad.
  * Distingue con precisión entre lo identificado (habilidades/causas), la alternativa elegida en Etapa 3, la acción diseñada y programada en Etapa 5, lo ejecutado, los resultados obtenidos, los obstáculos, los aprendizajes y lo que permanece pendiente o reprogramado (no confundas la alternativa elegida con el plan final si cambió).
  * Calibración obligatoria de "detectedStrengths":
    - Distingue entre habilidades por fortalecer (${existingSessionSkills.join(', ') || 'ninguna registrada'}), conductas positivas observables en el proceso y fortalezas sostenibles con evidencia suficiente.
    - PROHIBIDO atribuir dominio consolidado, maestría profesional o hábitos permanentes sobre habilidades activas por desarrollar o a partir de una sola intervención; si el líder mostró una conducta positiva vinculada a esa habilidad, descríbela como conducta observable específica sin atribuir dominio.
    - Si la única evidencia proviene de simulación en Etapa 4, describe lo observado en la simulación (ej. "En la simulación...") sin afirmar desempeño habitual en su trabajo real; si la acción sigue pendiente, no atribuyas resultados de ejecución.
    - Si no existe evidencia observable suficiente, devuelve "detectedStrengths": [].
  * ${
    stage7IsUnexecutedPrompt
      ? 'Como la acción NO ha sido ejecutada: en "chosenActions" sintetiza la acción comprometida, su programación o reprogramación y su estado pendiente o aún no concretado; en "stageSixLearnings" PROHIBIDO inventar resultados de ejecución inexistentes o incluir respuestas evasivas ("Aún no lo sé") o disculpas por haber presionado el botón por error, pero SÍ sintetiza obstáculos reales, decisiones o aprendizajes sustantivos (o déjalo en [] si no hay); y en "recommendationsForAutonomy" incluye el siguiente paso o reprogramación concreta.'
      : 'Como la acción SÍ fue ejecutada: en "chosenActions" distingue la acción ejecutada respecto de la alternativa previa si evolucionó; en "stageSixLearnings" sintetiza los resultados que efectivamente reportó el líder, los obstáculos enfrentados (si existen) y los aprendizajes/ajustes sin inventar datos.'
  }`
        : '';

    const finalTurnPrompt = `${
      trailingUnrepliedUserHistory
        ? `Mensajes previos del líder en el historial (anteriores al mensaje actual):\n${trailingUnrepliedUserHistory}\n\n========================================\n`
        : ''
    }${isPracticeMode ? '[El líder está en modo práctica / roleplay de la Etapa 4]\n' : ''}Datos previos guardados de la sesión (respeta skillEntries, sus estados/evidencias y leaderAlternatives):
${JSON.stringify(safeSessionContext || {})}

=== ÚLTIMO MENSAJE DEL LÍDER (PRIORITARIO) ===
"${effectiveLatestMessage}"

- Recordatorio del turno: prioriza estrictamente el ÚLTIMO MENSAJE DEL LÍDER (si aclara o corrige, reorienta sin repetir la plantilla de 3 viñetas tras un matiz puntual), respeta su ritmo (si pide detenerse o profundizar: "readyToAdvance": false y "advancePrompt": null) y responde en 1 a 3 párrafos cortos sin repetir preguntas ni plantillas.${stage2LocalRule}${stage3LocalRule}${stage4LocalRule}${stage6LocalRule}${stage7LocalRule}

Genera tu respuesta como Lidacta para la Etapa ${currentStageNum} en formato JSON estricto.`;

    contents.push({
      role: 'user',
      parts: [{ text: finalTurnPrompt }],
    });

    const MODEL_NAME = env.GEMINI_MODEL || 'gemini-3.8-flash';
    const FALLBACK_MODEL = 'gemini-3.1-flash-lite';
    const attemptQueue = [
      MODEL_NAME,
      ...(MODEL_NAME !== FALLBACK_MODEL ? [FALLBACK_MODEL] : []),
    ];
    const initialQueueLength = attemptQueue.length;
    const FAST_TRANSIENT_ERROR_MS = 5000;
    const MAX_TOTAL_BUDGET_MS = 55000; // Margen seguro dentro de maxDuration = 60s
    const requestLoopStartTime = Date.now();
    let extraRetryUsed = false;

    const requestBodyPayload = JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemPrompt }],
      },
      contents,
      generationConfig: {
        responseMimeType: 'application/json',
        thinkingConfig: {
          thinkingLevel: 'LOW',
        },
      },
    });
    const contentsChars = contents.reduce(
      (acc, turn) =>
        acc +
        (Array.isArray(turn?.parts)
          ? turn.parts.reduce(
              (partAcc, part) => partAcc + (typeof part?.text === 'string' ? part.text.length : 0),
              0
            )
          : 0),
      0
    );
    const stageRulesChars =
      stage2LocalRule.length +
      stage3LocalRule.length +
      stage4LocalRule.length +
      stage6LocalRule.length +
      stage7LocalRule.length;
    const requestStats = {
      stage: currentStageNum,
      historyTurns: resolvedHistory.length,
      contentsTurns: contents.length,
      systemPromptChars: systemPrompt.length,
      stageRulesChars,
      feedbackLanguageRuleChars: feedbackLanguageLocalRule.length,
      structuredContextChars: safeJsonCharLength(safeSessionContext || {}),
      historySerializedChars: safeJsonCharLength(contents.slice(0, -1)),
      finalTurnPromptChars: finalTurnPrompt.length,
      contentsChars,
      requestBodyBytes: new TextEncoder().encode(requestBodyPayload).length,
    };
    usageRequestStats = requestStats;

    let data: any = null;
    let ok = false;
    let lastStatus = 0;
    let lastErrorText = '';
    let lastErrorWasTimeout = false;
    let lastAttemptModel = '';

    for (let i = 0; i < attemptQueue.length; i++) {
      const modelName = attemptQueue[i];
      const attemptRole = i === 0 ? 'primary' : i < initialQueueLength ? 'fallback' : 'retry';
      // Reiniciar estado de error en cada intento para no mezclar resultados entre modelos
      lastAttemptModel = modelName;
      lastStatus = 0;
      lastErrorText = '';
      lastErrorWasTimeout = false;

      const timerScheduledTime = Date.now();
      const controller = new AbortController();
      const timeoutMs = 22000; // 22 segundos de timeout individual
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
      const fetchStartTime = Date.now();
      let headersReceived = false;
      let headersElapsedMs = 0;

      console.log(
        `[Lidacta Telemetry] [${modelName}] Iniciando petición a Gemini (intento ${i + 1}/${attemptQueue.length}).\n` +
        `  - Temporizador programado: ${new Date(timerScheduledTime).toISOString()}\n` +
        `  - Inicio fetch: ${new Date(fetchStartTime).toISOString()}\n` +
        `  - Diferencia de arranque: ${fetchStartTime - timerScheduledTime}ms`
      );

      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`;
        const response = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: requestBodyPayload,
        });

        headersReceived = true;
        headersElapsedMs = Date.now() - fetchStartTime;
        lastStatus = response.status;
        console.log(`[Lidacta Telemetry] [${modelName}] Encabezados HTTP recibidos en ${headersElapsedMs}ms. Status: ${response.status}`);

        if (response.ok) {
          const bodyReadStartTime = Date.now();
          data = await response.json();
          clearTimeout(timeoutId);
          const totalElapsedMs = Date.now() - fetchStartTime;
          const bodyReadElapsedMs = Date.now() - bodyReadStartTime;
          console.log(`[Lidacta Telemetry] [${modelName}] Cuerpo JSON leído con éxito. Lectura body: ${bodyReadElapsedMs}ms | Tiempo total: ${totalElapsedMs}ms`);
          const usage = data?.usageMetadata ?? null;
          emitUsageLog('log', {
            event: 'gemini_success',
            outcome: classifyGeminiOutcome({ ok: true, httpStatus: response.status }),
            attemptNumber: i + 1,
            attempt: i + 1,
            attemptTotal: attemptQueue.length,
            attemptType: attemptRole,
            attemptRole,
            usedFallback: attemptRole !== 'primary',
            model: modelName,
            modelVersion: typeof data?.modelVersion === 'string' ? data.modelVersion : null,
            usageMetadataAvailable: Boolean(usage),
            promptTokenCount: typeof usage?.promptTokenCount === 'number' ? usage.promptTokenCount : null,
            candidatesTokenCount: typeof usage?.candidatesTokenCount === 'number' ? usage.candidatesTokenCount : null,
            thoughtsTokenCount: typeof usage?.thoughtsTokenCount === 'number' ? usage.thoughtsTokenCount : null,
            totalTokenCount: typeof usage?.totalTokenCount === 'number' ? usage.totalTokenCount : null,
            cachedContentTokenCount: typeof usage?.cachedContentTokenCount === 'number' ? usage.cachedContentTokenCount : null,
            httpStatus: response.status,
            status: response.status,
            googleErrorCode: null,
            googleErrorStatus: null,
            errorClassification: 'none',
            isTimeout: false,
            latencyMs: totalElapsedMs,
            headersElapsedMs,
            bodyReadElapsedMs,
            totalElapsedMs,
            requestElapsedMs: Date.now() - requestStartTime,
            ...requestStats,
          });
          ok = true;
          break;
        }

        const bodyReadStartTime = Date.now();
        lastErrorText = await response.text();
        clearTimeout(timeoutId);
        const totalElapsedMs = Date.now() - fetchStartTime;
        const bodyReadElapsedMs = Date.now() - bodyReadStartTime;
        console.warn(`[Lidacta Telemetry] [${modelName}] Error HTTP ${response.status} en ${headersElapsedMs}ms (Lectura body error: ${bodyReadElapsedMs}ms, Total: ${totalElapsedMs}ms)`);

        let googleErrorCode: number | null = null;
        let googleErrorStatus: string | null = null;
        try {
          const parsedErr = JSON.parse(lastErrorText);
          if (typeof parsedErr?.error?.code === 'number') {
            googleErrorCode = parsedErr.error.code;
          }
          if (typeof parsedErr?.error?.status === 'string') {
            googleErrorStatus = parsedErr.error.status;
          }
        } catch {
          // Ignorar si el cuerpo de error no es JSON
        }

        const httpErrorClassification =
          response.status === 429 || googleErrorStatus === 'RESOURCE_EXHAUSTED'
            ? 'rate_limit'
            : response.status === 503 || googleErrorStatus === 'UNAVAILABLE'
            ? 'unavailable'
            : 'http_error';

        emitUsageLog('warn', {
          event: 'gemini_http_error',
          outcome: classifyGeminiOutcome({ ok: false, httpStatus: response.status }),
          attemptNumber: i + 1,
          attempt: i + 1,
          attemptTotal: attemptQueue.length,
          attemptType: attemptRole,
          attemptRole,
          usedFallback: attemptRole !== 'primary',
          model: modelName,
          modelVersion: null,
          usageMetadataAvailable: false,
          promptTokenCount: null,
          candidatesTokenCount: null,
          thoughtsTokenCount: null,
          totalTokenCount: null,
          cachedContentTokenCount: null,
          httpStatus: response.status,
          status: response.status,
          googleErrorCode,
          googleErrorStatus,
          errorClassification: httpErrorClassification,
          isTimeout: false,
          latencyMs: totalElapsedMs,
          headersElapsedMs,
          bodyReadElapsedMs,
          totalElapsedMs,
          requestElapsedMs: Date.now() - requestStartTime,
          ...requestStats,
        });

        const hasMoreModels = i < attemptQueue.length - 1;
        // Si devuelve 503 (saturación) o 429 (límite de tasa), hacemos fallback automático al siguiente modelo;
        // si ya estamos en el último modelo y la falla 503/429 fue rápida (<5s), permitimos máximo 1 reintento secuencial con jitter dentro del presupuesto temporal.
        if (response.status === 503 || response.status === 429) {
          if (hasMoreModels) {
            console.warn(`Saturación/límite de tasa detectado (${response.status}) en ${modelName}. Procediendo con fallback automático...`);
            await new Promise((resolve) => setTimeout(resolve, 500));
          } else if (!extraRetryUsed && totalElapsedMs <= FAST_TRANSIENT_ERROR_MS) {
            const jitterDelayMs = 1200 + Math.floor(Math.random() * 600);
            const projectedTotalMs = (Date.now() - requestLoopStartTime) + jitterDelayMs + timeoutMs;
            if (projectedTotalMs <= MAX_TOTAL_BUDGET_MS) {
              extraRetryUsed = true;
              console.warn(
                `[Lidacta Telemetry] [${modelName}] Error rápido ${response.status} (${totalElapsedMs}ms). ` +
                `Ejecutando 1 reintento secuencial tras ${jitterDelayMs}ms (presupuesto proyectado: ${projectedTotalMs}ms/${MAX_TOTAL_BUDGET_MS}ms).`
              );
              await new Promise((resolve) => setTimeout(resolve, jitterDelayMs));
              attemptQueue.push(modelName);
            }
          }
        }
      } catch (fetchErr: any) {
        clearTimeout(timeoutId);
        const now = Date.now();
        const errorElapsedFromFetch = now - fetchStartTime;
        const errorElapsedFromTimer = now - timerScheduledTime;
        const wasSignalAborted = controller.signal.aborted;
        const errorName = fetchErr?.name || 'Error';
        lastErrorText = fetchErr?.message || String(fetchErr);

        // Clasificación diagnóstica ajustada por prioridad de causa raíz:
        let errorOrigin = 'Error de red o cancelación externa';
        if (wasSignalAborted) {
          errorOrigin = 'Aborto local confirmado (controller.signal.aborted = true)';
        } else if (headersReceived) {
          errorOrigin = 'Fallo durante la lectura del cuerpo de la respuesta después de recibir encabezados HTTP';
        }

        console.warn(
          `[Lidacta Telemetry] [${modelName}] EXCEPCIÓN DETECTADA:\n` +
          `  - Origen diagnosticado: ${errorOrigin}\n` +
          `  - Tiempo desde inicio de fetch: ${errorElapsedFromFetch}ms\n` +
          `  - Tiempo desde programación del temporizador: ${errorElapsedFromTimer}ms\n` +
          `  - Encabezados recibidos: ${headersReceived ? `Sí (${headersElapsedMs}ms)` : 'No'}\n` +
          `  - controller.signal.aborted: ${wasSignalAborted}\n` +
          `  - Tipo de error (name): ${errorName}\n` +
          `  - Mensaje original: ${lastErrorText}`
        );

        const isTimeout =
          wasSignalAborted ||
          fetchErr?.name === 'AbortError' ||
          lastErrorText.toLowerCase().includes('aborted') ||
          lastErrorText.toLowerCase().includes('timeout');

        lastErrorWasTimeout = isTimeout;

        emitUsageLog('warn', {
          event: 'gemini_exception',
          outcome: classifyGeminiOutcome({ ok: false, httpStatus: null, isTimeout }),
          attemptNumber: i + 1,
          attempt: i + 1,
          attemptTotal: attemptQueue.length,
          attemptType: attemptRole,
          attemptRole,
          usedFallback: attemptRole !== 'primary',
          model: modelName,
          modelVersion: null,
          usageMetadataAvailable: false,
          promptTokenCount: null,
          candidatesTokenCount: null,
          thoughtsTokenCount: null,
          totalTokenCount: null,
          cachedContentTokenCount: null,
          httpStatus: null,
          status: null,
          googleErrorCode: null,
          googleErrorStatus: null,
          errorClassification: isTimeout ? 'timeout' : 'network_or_sdk_error',
          errorName,
          isTimeout,
          wasSignalAborted,
          headersReceived,
          latencyMs: errorElapsedFromFetch,
          headersElapsedMs: headersReceived ? headersElapsedMs : null,
          bodyReadElapsedMs: null,
          totalElapsedMs: errorElapsedFromFetch,
          errorElapsedMs: errorElapsedFromFetch,
          requestElapsedMs: Date.now() - requestStartTime,
          ...requestStats,
        });

        const hasMoreModels = i < attemptQueue.length - 1;

        if (isTimeout) {
          if (hasMoreModels) {
            console.warn(
              `[Lidacta Telemetry] [${modelName}] Timeout alcanzado (${timeoutMs}ms). ` +
              `Activando automáticamente modelo de respaldo (${attemptQueue[i + 1]})...`
            );
            continue;
          } else {
            console.warn(
              `[Lidacta Telemetry] [${modelName}] Timeout alcanzado en el modelo de respaldo. ` +
              `Se detiene el ciclo para retornar respuesta de error controlada.`
            );
            break;
          }
        }
      }
    }

    const candidatePartText = extractGeminiCandidateText(data);
    if (!ok || !candidatePartText) {
      const errorMsg = lastErrorText || 'No se recibió respuesta válida de los candidatos de la API de Gemini.';
      const errorHttpStatus =
        lastStatus === 429 || lastStatus === 503
          ? lastStatus
          : lastErrorWasTimeout
          ? 504
          : lastStatus >= 400 && lastStatus < 600
          ? lastStatus
          : 502;
      console.error(
        `[Lidacta API] Fallo final en /api/mentor/respond (stage=${currentStageNum}, modelo=${lastAttemptModel}, status=${errorHttpStatus}, ` +
        `rawStatus=${lastStatus || 'N/A'}, timeout=${lastErrorWasTimeout}): ${errorMsg}`
      );
      if (currentStageNum === 7) {
        emitUsageLog('warn', {
          event: 'stage7_closure_error',
          outcome: classifyGeminiOutcome({
            ok: false,
            httpStatus: errorHttpStatus,
            isTimeout: lastErrorWasTimeout,
          }),
          attemptNumber: attemptQueue.length,
          attempt: attemptQueue.length,
          attemptTotal: attemptQueue.length,
          attemptType: 'none',
          attemptRole: 'none',
          usedFallback: false,
          model: lastAttemptModel || null,
          modelVersion: null,
          usageMetadataAvailable: false,
          promptTokenCount: null,
          candidatesTokenCount: null,
          thoughtsTokenCount: null,
          totalTokenCount: null,
          cachedContentTokenCount: null,
          httpStatus: errorHttpStatus,
          status: errorHttpStatus,
          googleErrorCode: lastStatus || null,
          googleErrorStatus: null,
          errorClassification: !ok
            ? lastErrorWasTimeout
              ? 'timeout'
              : lastStatus === 429
              ? 'rate_limit'
              : lastStatus === 503
              ? 'unavailable'
              : 'http_error'
            : 'empty_candidate',
          isTimeout: lastErrorWasTimeout,
          latencyMs: Date.now() - requestStartTime,
          headersElapsedMs: null,
          bodyReadElapsedMs: null,
          totalElapsedMs: Date.now() - requestStartTime,
          requestElapsedMs: Date.now() - requestStartTime,
          ...requestStats,
        });
      }
      return res.status(errorHttpStatus).json({
        success: false,
        responseSource: 'error',
        isFallback: false,
        isGeminiVerified: false,
        statusCode: errorHttpStatus,
        error: lastErrorWasTimeout
          ? 'Tiempo de espera agotado al procesar la solicitud de mentoría.'
          : errorHttpStatus === 429 || errorHttpStatus === 503
          ? 'El servicio de mentoría está temporalmente saturado. Por favor reintenta.'
          : 'No se pudo procesar la respuesta de mentoría en este momento.',
      });
    }

    const rawText = candidatePartText
      .trim()
      .replace(/^```json\s*/i, '')
      .replace(/```$/i, '')
      .trim();

    let parsed: any = null;
    try {
      parsed = JSON.parse(rawText || '{}');
    } catch {
      parsed = null;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      if (currentStageNum === 7) {
        emitUsageLog('warn', {
          event: 'stage7_invalid_response',
          outcome: 'server_5xx',
          attemptNumber: attemptQueue.length,
          attempt: attemptQueue.length,
          attemptTotal: attemptQueue.length,
          attemptType: 'none',
          attemptRole: 'none',
          usedFallback: false,
          model: lastAttemptModel || MODEL_NAME,
          modelVersion: typeof data?.modelVersion === 'string' ? data.modelVersion : null,
          usageMetadataAvailable: false,
          promptTokenCount: null,
          candidatesTokenCount: null,
          thoughtsTokenCount: null,
          totalTokenCount: null,
          cachedContentTokenCount: null,
          httpStatus: 502,
          status: 502,
          googleErrorCode: null,
          googleErrorStatus: null,
          errorClassification: 'invalid_stage7_json',
          isTimeout: false,
          latencyMs: Date.now() - requestStartTime,
          headersElapsedMs: null,
          bodyReadElapsedMs: null,
          totalElapsedMs: Date.now() - requestStartTime,
          requestElapsedMs: Date.now() - requestStartTime,
          ...requestStats,
        });
        return res.status(502).json({
          success: false,
          responseSource: 'error',
          isFallback: false,
          isGeminiVerified: false,
          statusCode: 502,
          error: 'La respuesta de Gemini para el cierre de Etapa 7 no tiene formato JSON válido.',
        });
      }
      parsed = {
        replyText: cleanConversationalText(candidatePartText || rawText),
        readyToAdvance: false,
        advancePrompt: null,
        identifiedSkills: [],
      };
    }

    // 1. Postprocesamiento de skillEntries e identifiedSkills según la etapa del flujo
    let finalSkillEntries = existingSessionSkillEntries;

    if ([1, 5, 6].includes(currentStageNum) || currentStageNum === 7) {
      // Requisito C: Las etapas 1, 5, 6 y 7 NO generan, agregan, modifican, descartan ni sustituyen habilidades.
      // En la respuesta devuelta por estas etapas, identifiedSkills es SIEMPRE un arreglo vacío ([]),
      // aunque Gemini haya devuelto habilidades o directivas en su JSON.
      parsed.identifiedSkills = [];
      parsed.skillEntries = existingSessionSkillEntries;
      finalSkillEntries = existingSessionSkillEntries;
    } else if ([2, 3, 4].includes(currentStageNum)) {
      // En las etapas 2, 3 y 4: procesar habilidades candidatas y directivas de reconsideración
      const rawCandidates = Array.isArray(parsed.identifiedSkills)
        ? parsed.identifiedSkills
        : typeof parsed.identifiedSkills === 'string' && parsed.identifiedSkills.trim()
        ? [parsed.identifiedSkills.trim()]
        : parsed.identifiedSkills && typeof parsed.identifiedSkills === 'object' && parsed.identifiedSkills.skill
        ? [parsed.identifiedSkills]
        : [];

      const candidateSkills: (string | IncomingSkillCandidate)[] = [];
      for (const item of rawCandidates) {
        if (typeof item === 'string' && item.trim()) {
          candidateSkills.push(item.trim());
        } else if (item && typeof item === 'object' && typeof item.skill === 'string' && item.skill.trim()) {
          candidateSkills.push({
            skill: item.skill.trim(),
            evidenceText: typeof item.evidenceText === 'string' ? item.evidenceText.trim() : undefined,
          });
        }
      }

      // Directivas de reconsideración (válidas EXCLUSIVAMENTE en etapas 3 y 4 con evidencia explícita)
      const rawReconsideration =
        (currentStageNum === 3 || currentStageNum === 4) &&
        parsed.skillsReconsideration &&
        typeof parsed.skillsReconsideration === 'object'
          ? parsed.skillsReconsideration
          : undefined;
      const reconsiderationDirective: SkillReconsiderationDirective | undefined = rawReconsideration
        ? {
            discard: Array.isArray(rawReconsideration.discard)
              ? rawReconsideration.discard
              : undefined,
            replace: Array.isArray(rawReconsideration.replace)
              ? rawReconsideration.replace
              : undefined,
            reactivate: Array.isArray(rawReconsideration.reactivate)
              ? rawReconsideration.reactivate
              : Array.isArray(rawReconsideration.recover)
              ? rawReconsideration.recover
              : Array.isArray(rawReconsideration.restore)
              ? rawReconsideration.restore
              : undefined,
          }
        : undefined;

      const stage2EvidenceContext =
        currentStageNum === 2
          ? buildStage2EvidenceContext({
              caseTitle: activeCaseTitle,
              initialChallenge: activeCaseChallenge,
              history: resolvedHistory,
              latestUserMessage: resolvedUserMessage,
            })
          : undefined;

      const stage34EvidenceContext =
        currentStageNum === 3 || currentStageNum === 4
          ? buildStage34EvidenceContext({
              caseTitle: activeCaseTitle,
              initialChallenge: activeCaseChallenge,
              history: resolvedHistory,
              latestUserMessage: resolvedUserMessage,
              leaderAlternatives: existingLeaderAlternatives,
              chosenAlternative: existingChosenAlternative,
              currentStage: currentStageNum,
            })
          : undefined;

      // Consolidar usando el motor central sobre skillEntries
      finalSkillEntries = consolidateSkillEntries(
        existingSessionSkillEntries,
        candidateSkills,
        currentStageNum,
        reconsiderationDirective,
        undefined,
        currentStageNum === 2
          ? { requireEvidenceInStage2: true, stage2EvidenceContext }
          : { requireEvidenceInStages34: true, stage34EvidenceContext }
      );

      parsed.skillEntries = finalSkillEntries;
      parsed.identifiedSkills = getActiveSkillNames(finalSkillEntries);

      // Si en Etapa 2 no existe ninguna habilidad activa tras la consolidación (ya sea por rechazo de candidatos sin evidencia
      // o porque Gemini devolvió identifiedSkills: [] antes de contar con sustento), impedir el avance y pedir ejemplo concreto.
      if (currentStageNum === 2 && parsed.identifiedSkills.length === 0) {
        const wasReadyToAdvance = Boolean(parsed.readyToAdvance);
        parsed.readyToAdvance = false;
        parsed.advancePrompt = null;
        const existingReply = String(parsed.replyText || parsed.reply || '').trim();
        const asksConcreteExample =
          /(?:ejemplo|concret|qu[eé]\s+hiciste|qu[eé]\s+dejaste\s+de\s+hacer|qu[eé]\s+dijiste|c[oó]mo\s+actuaste|c[oó]mo\s+reaccionaste|de\s+qu[eé]\s+manera|qu[eé]\s+pas[oó]|situaci[oó]n\s+espec[ií]fica|rel[aá]tame|cu[eé]ntame)/i.test(
            existingReply
          );
        const asksToAdvanceStage3 =
          /(?:avanzamos|pasamos|listo para avanzar|ir a la etapa 3|etapa 3)[^.!?\n]*\?/i.test(
            existingReply
          );
        const concreteFollowUp =
          'Para identificar con precisión qué habilidad fortalecer en este caso, cuéntame un ejemplo concreto: ¿qué hiciste o dejaste de hacer en esa situación y qué te llevó a actuar así?';

        if (!existingReply) {
          parsed.replyText = concreteFollowUp;
        } else if (
          !existingReply.includes('?') ||
          (wasReadyToAdvance && !asksConcreteExample) ||
          asksToAdvanceStage3
        ) {
          const baseReply = asksToAdvanceStage3
            ? existingReply
                .replace(/[^.!?\n]*(?:avanzamos|pasamos|listo para avanzar|ir a la etapa 3|etapa 3)[^.!?\n]*\??/gi, '')
                .trim()
            : existingReply;
          parsed.replyText = baseReply ? `${baseReply}\n\n${concreteFollowUp}` : concreteFollowUp;
        }
      }
    } else {
      parsed.identifiedSkills = [];
      parsed.skillEntries = existingSessionSkillEntries;
      finalSkillEntries = existingSessionSkillEntries;
    }

    // 2. En Etapa 7, validar estrictamente la respuesta y finalFeedback generados por Gemini
    // sin generar fallbacks genéricos ni ocultar respuestas incompletas o malformadas,
    // recuperando exclusivamente las habilidades activas consolidadas existentes con sus evidencias reales.
    if (currentStageNum === 7) {
      const candidateStage7Reply = cleanConversationalText(parsed?.replyText || parsed?.reply || '');
      // Requisito D: Recuperar exclusivamente las habilidades activas consolidadas y sus evidencias reales
      let skillsToReport: (LeadershipSkillEntry | string)[] = [];
      const activeEntries = getActiveSkillEntries(finalSkillEntries);

      if (activeEntries.length > 0) {
        skillsToReport = activeEntries;
      } else if (existingSessionSkills.length > 0) {
        skillsToReport = existingSessionSkills;
      } else {
        skillsToReport = [];
      }

      const registeredChosenActions = extractRegisteredStage5Actions(
        sessionData,
        effectiveStage7ExecutionStatus
      );
      const registeredStage6Learnings = extractRegisteredStage6Learnings(
        sessionData,
        effectiveStage7ExecutionStatus
      );

      const formattedStageTwoSkills = formatStageTwoSkillsWithEvidence(skillsToReport);

      const calibratedDetectedStrengths =
        parsed?.finalFeedback &&
        typeof parsed.finalFeedback === 'object' &&
        !Array.isArray(parsed.finalFeedback) &&
        Array.isArray(parsed.finalFeedback.detectedStrengths) &&
        parsed.finalFeedback.detectedStrengths.every(isCleanStage7String)
          ? calibrateStage7DetectedStrengths(parsed.finalFeedback.detectedStrengths, {
              skillEntries: finalSkillEntries,
              identifiedSkills: existingSessionSkills,
              stageTwoSkills: formattedStageTwoSkills,
              conversationHistory: resolvedHistory,
              actionPlan: effectiveSessionActionPlan,
              chosenAlternative: existingChosenAlternative,
              actionPlanExecutionStatus: effectiveStage7ExecutionStatus,
              learnings: sessionData?.learnings,
              isPracticeMode,
            })
          : undefined;

      const payloadForValidation =
        calibratedDetectedStrengths !== undefined
          ? {
              ...parsed.finalFeedback,
              detectedStrengths: calibratedDetectedStrengths,
            }
          : parsed.finalFeedback;

      const feedbackValidation = isValidStage7FinalFeedbackPayload(payloadForValidation, {
        hasSessionSkills: skillsToReport.length > 0,
        hasRegisteredActions: registeredChosenActions.length > 0,
        hasRegisteredLearnings: registeredStage6Learnings.length > 0,
        executionStatus: effectiveStage7ExecutionStatus,
      });

      if (!isCleanStage7String(candidateStage7Reply) || !feedbackValidation.valid) {
        emitUsageLog('warn', {
          event: 'stage7_invalid_response',
          outcome: 'server_5xx',
          attemptNumber: attemptQueue.length,
          attempt: attemptQueue.length,
          attemptTotal: attemptQueue.length,
          attemptType: 'none',
          attemptRole: 'none',
          usedFallback: false,
          model: lastAttemptModel || MODEL_NAME,
          modelVersion: typeof data?.modelVersion === 'string' ? data.modelVersion : null,
          usageMetadataAvailable: false,
          promptTokenCount: null,
          candidatesTokenCount: null,
          thoughtsTokenCount: null,
          totalTokenCount: null,
          cachedContentTokenCount: null,
          httpStatus: 502,
          status: 502,
          googleErrorCode: null,
          googleErrorStatus: null,
          errorClassification: !isCleanStage7String(candidateStage7Reply)
            ? 'invalid_stage7_reply'
            : feedbackValidation.reason || 'invalid_final_feedback',
          isTimeout: false,
          latencyMs: Date.now() - requestStartTime,
          headersElapsedMs: null,
          bodyReadElapsedMs: null,
          totalElapsedMs: Date.now() - requestStartTime,
          requestElapsedMs: Date.now() - requestStartTime,
          ...usageRequestStats,
        });
        return res.status(502).json({
          success: false,
          responseSource: 'error',
          isFallback: false,
          isGeminiVerified: false,
          statusCode: 502,
          error: 'No se recibió un reporte de cierre válido y completo de Gemini para concluir la Etapa 7.',
        });
      }

      const isUnexecutedStage7 =
        effectiveStage7ExecutionStatus === 'not_executed' ||
        effectiveStage7ExecutionStatus === 'pending_verification';

      const cleanChosenActions = parsed.finalFeedback.chosenActions
        .map((s: string) => s.trim())
        .filter((s: string) => !isStage7InsufficientPlaceholder(s));
      const cleanStageSixLearnings = parsed.finalFeedback.stageSixLearnings
        .map((s: string) => s.trim())
        .filter(
          (s: string) =>
            !isStage7InsufficientPlaceholder(s) &&
            (!isUnexecutedStage7 ||
              (!isNonSubstantiveNonExecutionNote(s) && !claimsActionAlreadyExecuted(s)))
        );
      const cleanRecommendations = parsed.finalFeedback.recommendationsForAutonomy
        .map((s: string) => s.trim())
        .filter((s: string) => !isStage7InsufficientPlaceholder(s));

      const resolvedChosenActions = resolveStage7ChosenActions(
        cleanChosenActions,
        registeredChosenActions,
        sessionData,
        isUnexecutedStage7
      );

      // Garantizar la estructura de las 5 secciones conservando acciones/reflexiones reales sin inventar datos faltantes
      parsed.finalFeedback = {
        detectedStrengths: calibratedDetectedStrengths ?? [],
        stageTwoSkills: formattedStageTwoSkills,
        chosenActions: resolvedChosenActions,
        stageSixLearnings:
          cleanStageSixLearnings.length > 0
            ? cleanStageSixLearnings
            : registeredStage6Learnings,
        recommendationsForAutonomy: cleanRecommendations,
      };
    }

    let validatedStage6Correction: 'not_executed' | null = null;
    if (currentStageNum === 6) {
      if (
        parsed?.correctedExecutionStatus === 'not_executed' ||
        deterministicStage6Correction === 'not_executed'
      ) {
        validatedStage6Correction = 'not_executed';
      }
      if (validatedStage6Correction) {
        parsed.correctedExecutionStatus = validatedStage6Correction;
      } else {
        delete parsed.correctedExecutionStatus;
      }
    } else if (parsed && typeof parsed === 'object') {
      delete parsed.correctedExecutionStatus;
    }

    const rawReply =
      currentStageNum === 7
        ? parsed?.replyText || parsed?.reply || ''
        : parsed?.replyText || parsed?.reply || rawText || candidatePartText;
    const responseText = cleanConversationalText(rawReply);
    if (!responseText) {
      return res.status(502).json({
        success: false,
        responseSource: 'error',
        isFallback: false,
        isGeminiVerified: false,
        statusCode: 502,
        error: 'Gemini devolvió una respuesta vacía.',
      });
    }
    parsed.reply = responseText;
    parsed.replyText = responseText;
    const verifiedModel = lastAttemptModel || MODEL_NAME;

    return res.status(200).json({
      success: true,
      responseSource: 'gemini',
      isFallback: false,
      isGeminiVerified: true,
      model: verifiedModel,
      reply: responseText,
      text: responseText,
      readyToAdvance: Boolean(parsed.readyToAdvance),
      advancePrompt: parsed.advancePrompt ?? null,
      ...(validatedStage6Correction ? { correctedExecutionStatus: validatedStage6Correction } : {}),
      data: {
        ...parsed,
        reply: responseText,
        replyText: responseText,
        responseSource: 'gemini',
        isFallback: false,
        isGeminiVerified: true,
        model: verifiedModel,
      },
    });
  } catch (error: any) {
    if (sendLegacySecurityError(res, error)) {
      return;
    }
    console.error('Error en mentor respond:', error?.message || 'Error desconocido');
    emitUsageLog('warn', {
      event: 'server_error',
      outcome: 'server_5xx',
      attemptNumber: 0,
      attempt: 0,
      attemptTotal: 0,
      attemptType: 'none',
      attemptRole: 'none',
      usedFallback: false,
      model: null,
      modelVersion: null,
      usageMetadataAvailable: false,
      promptTokenCount: null,
      candidatesTokenCount: null,
      thoughtsTokenCount: null,
      totalTokenCount: null,
      cachedContentTokenCount: null,
      httpStatus: 500,
      status: 500,
      googleErrorCode: null,
      googleErrorStatus: null,
      errorClassification: 'unhandled_exception',
      isTimeout: false,
      latencyMs: Date.now() - requestStartTime,
      headersElapsedMs: null,
      bodyReadElapsedMs: null,
      totalElapsedMs: Date.now() - requestStartTime,
      requestElapsedMs: Date.now() - requestStartTime,
      ...usageRequestStats,
    });
    return res.status(500).json({
      success: false,
      responseSource: 'error',
      isFallback: false,
      isGeminiVerified: false,
      error: error?.message || 'Error en servidor',
    });
  }
}
