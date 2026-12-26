import React, { createContext, useContext, useState, useEffect, useMemo, useRef } from 'react';
import {
  CompanyContext,
  MentorshipSession,
  MentorshipActionPlan,
  MentorshipLearnings,
  FinalFeedbackReport,
  NotificationItem,
  StageNumber,
  ActionPlanExecutionStatus,
  UserProfile,
  UserRole,
  RecommendedResourceItem,
  SystemAlertItem,
  LeadershipSkillEntry,
  CompanySeatUsageReportDto,
  InvitationItem,
} from '../types/lidacta';
import {
  INITIAL_COMPANIES,
  INITIAL_MENTORSHIPS,
  INITIAL_NOTIFICATIONS,
  INITIAL_USERS,
  DEFAULT_ADMIN_PROFILE,
  INITIAL_RECOMMENDED_RESOURCES,
  INITIAL_SYSTEM_ALERTS,
  INTERNAL_LIBRARY_CATALOG,
  EXTERNAL_SOURCES_CATALOG,
} from '../data/mockData';
import { clearLocalUsersCache, userService, UserServiceResponse } from '../services/userService';
import { v2AdminService } from '../services/v2AdminService';
import { emailService } from '../services/emailService';
import {
  authService,
  clearClientSessionStorage,
  createAuthConcurrencyController,
  normalizeV2AuthUserToProfile,
  readCsrfCookie,
  resolveAuthoritativeCurrentUser,
  scrubLegacyPasswordStorage,
  type AuthConcurrencyController,
} from '../services/authService';
import {
  getMentorshipVersion,
  mentorshipService,
  resolveMentorshipHydrationPlan,
  selectActiveMentorshipIdForSession,
  type HydratedMentorshipSession,
  type MentorshipServiceResult,
  type UpdateMentorshipFields,
} from '../services/mentorshipService';
import { safeString, extractErrorMessage } from '../utils/safeError';
import { isHumanResourcesRole } from '../utils/roleUtils';
import {
  resolveCompanyContext,
  buildSafeMentorCompanyContext,
  resolveEditableUserCompany,
  resolveStrictCompanyInput,
  resolveProfileCompletionCompany,
} from '../utils/companyContext';

export {
  resolveCompanyContext,
  buildSafeMentorCompanyContext,
  resolveEditableUserCompany,
  resolveStrictCompanyInput,
  resolveProfileCompletionCompany,
};
import {
  formatStageTwoSkillsWithEvidence,
  resolveConsolidatedStageTwoSkills,
  normalizeExistingSessionSkills,
  getActiveSkillEntries,
  getActiveSkillNames,
  sanitizeDetectedStrengths,
  calibrateStage7DetectedStrengths,
  isValidStage2ObservableEvidence,
  buildStage2EvidenceContext,
  buildStage34EvidenceContext,
  consolidateSkillEntries,
  createSkillEntriesFromLegacy,
  mapToCanonicalSkill,
  isPertinentStage2SkillLabel,
  normalizeText,
  SkillReconsiderationDirective,
  IncomingSkillCandidate,
  INSUFFICIENT_EVIDENCE_MESSAGE,
  INSUFFICIENT_STRENGTHS_MESSAGE,
} from '../utils/skillsConsolidator';

export function buildProfileInvitePayload(
  user: {
    id?: string;
    email: string;
    name: string;
    companyId?: string;
    companyName?: string;
    role?: string;
  },
  directUrl: string
) {
  return {
    action: 'invite' as const,
    userId: user.id,
    email: user.email,
    to: user.email,
    name: user.name,
    companyId: user.companyId,
    companyName: user.companyName,
    role: user.role,
    inviteUrl: directUrl,
  };
}

function findMatchingEntryInMap(
  entriesMap: Map<string, LeadershipSkillEntry>,
  rawSkill: string,
  rawCluster?: string
): { key: string; entry: LeadershipSkillEntry } | null {
  const mapped = rawSkill ? mapToCanonicalSkill(rawSkill) : null;
  const normRaw = normalizeText(rawSkill || '');
  const normCluster = normalizeText(rawCluster || '');
  const normCanonical = mapped ? normalizeText(mapped.canonicalName) : '';
  const normMappedCluster = mapped ? normalizeText(mapped.cluster) : '';

  if (rawCluster && entriesMap.has(rawCluster)) {
    return { key: rawCluster, entry: entriesMap.get(rawCluster)! };
  }
  if (mapped && entriesMap.has(mapped.cluster)) {
    return { key: mapped.cluster, entry: entriesMap.get(mapped.cluster)! };
  }

  for (const [key, entry] of entriesMap.entries()) {
    const normEntrySkill = normalizeText(entry.skill);
    const normEntryCluster = normalizeText(entry.cluster);
    if (
      (normCanonical && normEntrySkill === normCanonical) ||
      (normRaw && normEntrySkill === normRaw) ||
      (normMappedCluster && normEntryCluster === normMappedCluster) ||
      (normCluster && normEntryCluster === normCluster)
    ) {
      return { key, entry };
    }
  }

  return null;
}

export function reconcileStage2SkillEntries(
  existingEntries: LeadershipSkillEntry[] = [],
  incomingEntries: LeadershipSkillEntry[] = [],
  sessionContext?: {
    caseTitle?: string;
    initialChallenge?: string;
    history?: any[];
    latestUserMessage?: string;
    legacyIdentifiedSkills?: string[];
  }
): LeadershipSkillEntry[] {
  const existing = Array.isArray(existingEntries) ? existingEntries : [];
  const seededBase: LeadershipSkillEntry[] =
    existing.length > 0
      ? existing
      : Array.isArray(sessionContext?.legacyIdentifiedSkills) &&
        sessionContext.legacyIdentifiedSkills.length > 0
      ? createSkillEntriesFromLegacy(sessionContext.legacyIdentifiedSkills, 2)
      : [];

  const incoming = Array.isArray(incomingEntries) ? incomingEntries : [];
  const hasNarrativeContext = Boolean(
    sessionContext &&
      (sessionContext.caseTitle?.trim() ||
        sessionContext.initialChallenge?.trim() ||
        (Array.isArray(sessionContext.history) && sessionContext.history.length > 0) ||
        sessionContext.latestUserMessage?.trim())
  );
  const stage2Context = hasNarrativeContext ? buildStage2EvidenceContext(sessionContext!) : undefined;

  const mergedMap = new Map<string, LeadershipSkillEntry>();
  for (const entry of seededBase) {
    if (!entry || (!entry.cluster && !entry.skill)) continue;
    const mapped = entry.skill ? mapToCanonicalSkill(entry.skill) : null;
    const mapKey = entry.cluster || mapped?.cluster || normalizeText(entry.skill);
    if (!mapKey) continue;
    mergedMap.set(mapKey, {
      ...entry,
      cluster: mapKey,
      evidenceHistory: Array.isArray(entry.evidenceHistory) ? [...entry.evidenceHistory] : [],
      reconsiderationHistory: Array.isArray(entry.reconsiderationHistory)
        ? [...entry.reconsiderationHistory]
        : [],
    });
  }

  if (incoming.length === 0) {
    return Array.from(mergedMap.values());
  }

  const now = new Date().toISOString();

  for (const entry of incoming) {
    if (!entry || !entry.skill) continue;
    const matched = findMatchingEntryInMap(mergedMap, entry.skill, entry.cluster);

    if (matched) {
      const prevEntry = matched.entry;
      // Una habilidad descartada o sustituida nunca se reactiva espontáneamente en Etapa 2
      if (prevEntry.status === 'descartada' || prevEntry.status === 'sustituida') {
        continue;
      }

      const incomingEvidences = Array.isArray(entry.evidenceHistory) ? entry.evidenceHistory : [];
      let addedEvidence = false;
      for (const ev of incomingEvidences) {
        if (!ev || typeof ev.evidenceText !== 'string') continue;
        const trimmedEv = ev.evidenceText.trim();
        if (!trimmedEv || !isValidStage2ObservableEvidence(trimmedEv, stage2Context)) continue;

        const normEv = normalizeText(trimmedEv);
        const isDup = prevEntry.evidenceHistory.some(
          (existingEv) => normalizeText(existingEv.evidenceText) === normEv
        );
        if (!isDup) {
          prevEntry.evidenceHistory.push({
            id:
              ev.id ||
              `ev-2-${prevEntry.evidenceHistory.length + 1}-${Math.random().toString(36).substring(2, 7)}`,
            stage: 2,
            sourceType: 'experiencia_relatada',
            evidenceText: trimmedEv,
            timestamp: ev.timestamp || now,
          });
          addedEvidence = true;
        }
      }
      if (addedEvidence) {
        prevEntry.lastUpdatedStage = 2;
        prevEntry.updatedAt = now;
      }
      continue;
    }

    if (entry.status === 'descartada' || entry.status === 'sustituida') {
      continue;
    }
    if (!isPertinentStage2SkillLabel(entry.skill)) {
      continue;
    }
    const mapped = mapToCanonicalSkill(entry.skill);
    if (!mapped) continue;

    const validNewEvidences = (Array.isArray(entry.evidenceHistory) ? entry.evidenceHistory : [])
      .filter(
        (ev) =>
          ev &&
          typeof ev.evidenceText === 'string' &&
          isValidStage2ObservableEvidence(ev.evidenceText, stage2Context)
      )
      .map((ev, idx) => ({
        id: ev.id || `ev-2-${idx + 1}-${Math.random().toString(36).substring(2, 7)}`,
        stage: 2 as const,
        sourceType: 'experiencia_relatada' as const,
        evidenceText: ev.evidenceText.trim(),
        timestamp: ev.timestamp || now,
      }));

    if (validNewEvidences.length > 0) {
      const resolvedCluster = entry.cluster || mapped.cluster;
      mergedMap.set(resolvedCluster, {
        ...entry,
        skill: mapped.canonicalName,
        cluster: resolvedCluster,
        status: 'vigente',
        initialStage: 2,
        evidenceHistory: validNewEvidences,
        reconsiderationHistory: [],
        lastUpdatedStage: 2,
        createdAt: entry.createdAt || now,
        updatedAt: entry.updatedAt || now,
      });
    }
  }

  return Array.from(mergedMap.values());
}

export function reconcileStage34SkillEntries(
  existingEntries: LeadershipSkillEntry[] = [],
  coachReply: {
    skillEntries?: LeadershipSkillEntry[];
    identifiedSkills?: Array<string | IncomingSkillCandidate>;
    skillsReconsideration?: SkillReconsiderationDirective & {
      recover?: Array<{ skill: string; evidence: string; newEvidenceText?: string; evidenceText?: string }>;
      restore?: Array<{ skill: string; evidence: string; newEvidenceText?: string; evidenceText?: string }>;
    };
  } = {},
  stage: number = 3,
  sessionContext?: {
    caseTitle?: string;
    initialChallenge?: string;
    history?: any[];
    latestUserMessage?: string;
    leaderAlternatives?: string[];
    chosenAlternative?: string | null;
    legacyIdentifiedSkills?: string[];
  }
): LeadershipSkillEntry[] {
  const existing = Array.isArray(existingEntries) ? existingEntries : [];
  const baseEntries: LeadershipSkillEntry[] =
    existing.length > 0
      ? existing
      : Array.isArray(sessionContext?.legacyIdentifiedSkills) &&
        sessionContext.legacyIdentifiedSkills.length > 0
      ? createSkillEntriesFromLegacy(sessionContext.legacyIdentifiedSkills, 2)
      : [];

  if (stage !== 3 && stage !== 4) {
    return consolidateSkillEntries(baseEntries, [], stage);
  }

  const hasNarrativeContext = Boolean(
    sessionContext &&
      (sessionContext.caseTitle?.trim() ||
        sessionContext.initialChallenge?.trim() ||
        (Array.isArray(sessionContext.history) && sessionContext.history.length > 0) ||
        sessionContext.latestUserMessage?.trim() ||
        (Array.isArray(sessionContext.leaderAlternatives) &&
          sessionContext.leaderAlternatives.length > 0) ||
        sessionContext.chosenAlternative?.trim())
  );

  const stage34EvidenceContext = hasNarrativeContext
    ? buildStage34EvidenceContext({
        caseTitle: sessionContext!.caseTitle,
        initialChallenge: sessionContext!.initialChallenge,
        history: sessionContext!.history,
        latestUserMessage: sessionContext!.latestUserMessage,
        leaderAlternatives: sessionContext!.leaderAlternatives,
        chosenAlternative: sessionContext!.chosenAlternative,
        currentStage: stage,
      })
    : undefined;

  const baseMap = new Map<string, LeadershipSkillEntry>();
  for (const entry of baseEntries) {
    if (!entry || (!entry.cluster && !entry.skill)) continue;
    const mapped = entry.skill ? mapToCanonicalSkill(entry.skill) : null;
    const key = entry.cluster || mapped?.cluster || normalizeText(entry.skill);
    if (key) baseMap.set(key, entry);
  }

  const rawRec = coachReply?.skillsReconsideration;
  const discardList = Array.isArray(rawRec?.discard) ? [...rawRec.discard] : [];
  const replaceList = Array.isArray(rawRec?.replace) ? [...rawRec.replace] : [];
  const reactivateList = Array.isArray(rawRec?.reactivate)
    ? [...rawRec.reactivate]
    : Array.isArray(rawRec?.recover)
    ? [...rawRec.recover]
    : Array.isArray(rawRec?.restore)
    ? [...rawRec.restore]
    : [];

  const incomingEntries = Array.isArray(coachReply?.skillEntries) ? coachReply.skillEntries : [];

  for (const inc of incomingEntries) {
    if (!inc || !inc.skill) continue;
    const matched = findMatchingEntryInMap(baseMap, inc.skill, inc.cluster);
    if (!matched) continue;
    const prev = matched.entry;
    const prevRecCount = Array.isArray(prev.reconsiderationHistory)
      ? prev.reconsiderationHistory.length
      : 0;
    const incRecs = Array.isArray(inc.reconsiderationHistory) ? inc.reconsiderationHistory : [];
    const newRecs = incRecs.slice(prevRecCount);
    const latestRec = newRecs[newRecs.length - 1];

    if (
      (prev.status === 'vigente' || prev.status === 'precisada') &&
      inc.status === 'descartada' &&
      latestRec?.reconsiderationReason?.trim()
    ) {
      const alreadyInDiscard = discardList.some(
        (d) => normalizeText(d.skill) === normalizeText(prev.skill)
      );
      if (!alreadyInDiscard) {
        discardList.push({
          skill: prev.skill,
          evidence: latestRec.reconsiderationReason.trim(),
        });
      }
    } else if (
      (prev.status === 'vigente' || prev.status === 'precisada') &&
      inc.status === 'sustituida' &&
      latestRec?.reconsiderationReason?.trim() &&
      latestRec?.replacedBySkill?.trim()
    ) {
      const targetSkillName = latestRec.replacedBySkill.trim();
      const alreadyInReplace = replaceList.some(
        (r) =>
          normalizeText(r.from) === normalizeText(prev.skill) &&
          normalizeText(r.to) === normalizeText(targetSkillName)
      );
      if (!alreadyInReplace) {
        const targetInc = incomingEntries.find((candidate) => {
          if (!candidate?.skill) return false;
          const normTarget = normalizeText(targetSkillName);
          const normCand = normalizeText(candidate.skill);
          const mappedTarget = mapToCanonicalSkill(targetSkillName);
          const mappedCand = mapToCanonicalSkill(candidate.skill);
          return (
            normCand === normTarget ||
            (mappedTarget && mappedCand && mappedTarget.cluster === mappedCand.cluster)
          );
        });
        const targetMatchedBase = findMatchingEntryInMap(baseMap, targetSkillName, targetInc?.cluster);
        const targetPrevEvSet = new Set(
          (targetMatchedBase?.entry.evidenceHistory || []).map((ev) => normalizeText(ev.evidenceText))
        );
        const targetNewEv = (targetInc?.evidenceHistory || []).find(
          (ev) => ev?.evidenceText && !targetPrevEvSet.has(normalizeText(ev.evidenceText))
        );
        replaceList.push({
          from: prev.skill,
          to: targetSkillName,
          evidence: latestRec.reconsiderationReason.trim(),
          ...(targetNewEv?.evidenceText ? { newEvidenceText: targetNewEv.evidenceText.trim() } : {}),
        });
      }
    } else if (
      prev.status === 'descartada' &&
      inc.status === 'precisada' &&
      latestRec?.reconsiderationReason?.trim()
    ) {
      const prevEvSet = new Set(
        (prev.evidenceHistory || []).map((ev) => normalizeText(ev.evidenceText))
      );
      const newEv = (Array.isArray(inc.evidenceHistory) ? inc.evidenceHistory : []).find(
        (ev) => ev?.evidenceText && !prevEvSet.has(normalizeText(ev.evidenceText))
      );
      const alreadyInReactivate = reactivateList.some(
        (r) => normalizeText(r.skill) === normalizeText(prev.skill)
      );
      if (newEv?.evidenceText && !alreadyInReactivate) {
        reactivateList.push({
          skill: prev.skill,
          evidence: latestRec.reconsiderationReason.trim(),
          newEvidenceText: newEv.evidenceText.trim(),
        });
      }
    }
  }

  const reconsiderationDirective: SkillReconsiderationDirective | undefined =
    discardList.length > 0 || replaceList.length > 0 || reactivateList.length > 0
      ? {
          discard: discardList.length > 0 ? discardList : undefined,
          replace: replaceList.length > 0 ? replaceList : undefined,
          reactivate: reactivateList.length > 0 ? reactivateList : undefined,
        }
      : undefined;

  const incomingCandidates: Array<string | IncomingSkillCandidate> = [];

  if (incomingEntries.length > 0) {
    for (const inc of incomingEntries) {
      if (!inc || !inc.skill) continue;
      if (inc.status === 'descartada' || inc.status === 'sustituida') {
        continue;
      }
      const matched = findMatchingEntryInMap(baseMap, inc.skill, inc.cluster);
      if (matched) {
        const prev = matched.entry;
        if (prev.status === 'descartada' || prev.status === 'sustituida') {
          continue;
        }
        const prevEvSet = new Set(
          (prev.evidenceHistory || []).map((ev) => normalizeText(ev.evidenceText))
        );
        for (const ev of Array.isArray(inc.evidenceHistory) ? inc.evidenceHistory : []) {
          if (ev?.evidenceText && !prevEvSet.has(normalizeText(ev.evidenceText))) {
            incomingCandidates.push({
              skill: inc.skill,
              evidenceText: ev.evidenceText.trim(),
            });
          }
        }
      } else {
        const evList = Array.isArray(inc.evidenceHistory) ? inc.evidenceHistory : [];
        if (evList.length === 0) {
          incomingCandidates.push({ skill: inc.skill, evidenceText: '' });
        } else {
          for (const ev of evList) {
            incomingCandidates.push({
              skill: inc.skill,
              evidenceText: typeof ev?.evidenceText === 'string' ? ev.evidenceText.trim() : '',
            });
          }
        }
      }
    }
  } else if (Array.isArray(coachReply?.identifiedSkills)) {
    for (const item of coachReply.identifiedSkills) {
      if (typeof item === 'string' && item.trim()) {
        incomingCandidates.push(item.trim());
      } else if (
        item &&
        typeof item === 'object' &&
        typeof item.skill === 'string' &&
        item.skill.trim()
      ) {
        incomingCandidates.push({
          skill: item.skill.trim(),
          evidenceText: typeof item.evidenceText === 'string' ? item.evidenceText.trim() : undefined,
        });
      }
    }
  }

  return consolidateSkillEntries(
    baseEntries,
    incomingCandidates,
    stage,
    reconsiderationDirective,
    undefined,
    {
      requireEvidenceInStages34: true,
      stage34EvidenceContext,
    }
  );
}
import {
  QA_TEST_LEADER_ID,
  QA_TEST_LEADER_PROFILE,
  buildTestSessionForStage,
} from '../utils/testSessionFixtures';

export const MENTOR_TEMPORARY_ERROR_TEXT =
  'Lidacta no pudo responder en este momento. Por favor reintenta.';

export function isTechnicalErrorMessage(m: any): boolean {
  if (!m || typeof m !== 'object') return false;
  const text = String(m.text || m.content || '').toLowerCase();
  return Boolean(
    (m.id && String(m.id).includes('_err')) ||
      m.isError ||
      text.includes('no pudo responder en este momento') ||
      text.includes('por favor reintenta') ||
      text.includes('error de servidor')
  );
}

export function stripSessionMessagesForApi<T extends Record<string, any>>(
  session: T
): Omit<T, 'messages'> {
  const { messages: _omittedMessages, ...sessionWithoutMessages } = session;
  return sessionWithoutMessages;
}

export function isVerifiedGeminiResponse(
  data: any,
  options: { requireExplicitVerification?: boolean } = {}
): boolean {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  if (data.success === false) return false;
  const nested = data.data && typeof data.data === 'object' ? data.data : {};
  if (data.isFallback === true || nested.isFallback === true) return false;
  if (
    data.responseSource === 'deterministic_fallback' ||
    nested.responseSource === 'deterministic_fallback' ||
    data.responseSource === 'error' ||
    nested.responseSource === 'error'
  ) {
    return false;
  }
  if (data.isGeminiVerified === false || nested.isGeminiVerified === false) return false;
  if (options.requireExplicitVerification) {
    const hasVerifiedFlag =
      data.isGeminiVerified === true || nested.isGeminiVerified === true;
    const hasGeminiSource =
      data.responseSource === 'gemini' || nested.responseSource === 'gemini';
    if (!hasVerifiedFlag || !hasGeminiSource) {
      return false;
    }
  }
  return true;
}

function isCleanStage7Text(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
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

function isStage7InsufficientPlaceholderText(val: string): boolean {
  const norm = val.trim().toLowerCase();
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

export function isNonSubstantiveNonExecutionNote(value: string): boolean {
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

const STAGE6_TRIVIAL_FIELD_VALUES_CLIENT = new Set([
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
  actionPlan: MentorshipActionPlan | undefined,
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

  const rawWhat = isCleanStage7Text(actionPlan?.what)
    ? normalizeStage6ComparisonText(actionPlan!.what).replace(/[.,;:]+$/g, '')
    : '';
  const onlyEchoedRawPlanWhat =
    Boolean(rawWhat) &&
    cleanChosenActions.length === 1 &&
    normalizeStage6ComparisonText(cleanChosenActions[0]).replace(/[.,;:]+$/g, '') === rawWhat;

  if (onlyEchoedRawPlanWhat && registeredChosenActions.length > 0) {
    return registeredChosenActions;
  }

  const when = isCleanStage7Text(actionPlan?.when) ? actionPlan!.when.trim() : '';
  const normWhen = when ? normalizeStage6ComparisonText(when) : '';

  return cleanChosenActions.map((item, idx) => {
    if (idx > 0) return item;
    const normItem = normalizeStage6ComparisonText(item);
    const scheduleSuffix =
      when && normWhen && !normItem.includes(normWhen) ? ` (Programada: ${when})` : '';
    return `${item}${scheduleSuffix} — Estado: pendiente de ejecución`;
  });
}

export function reconcileStage6ExecutionState(
  session: MentorshipSession,
  nextStatus: ActionPlanExecutionStatus,
  now: string = new Date().toISOString()
): MentorshipSession {
  const updatedActionPlan: MentorshipActionPlan | undefined = session.actionPlan
    ? nextStatus === 'executed'
      ? {
          ...session.actionPlan,
          isCompleted: true,
          completedAt: session.actionPlan.completedAt || now,
        }
      : {
          ...session.actionPlan,
          isCompleted: false,
          completedAt: undefined,
        }
    : undefined;

  return {
    ...session,
    actionPlanExecutionStatus: nextStatus,
    stage6ExecutionVerified: nextStatus !== 'pending_verification',
    actionPlan: updatedActionPlan || session.actionPlan,
    lastActiveAt: now,
  };
}

export function isValidStage7FinalFeedbackReport(
  report: any
): report is FinalFeedbackReport {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return false;
  const isCleanStringArray = (arr: unknown): arr is string[] =>
    Array.isArray(arr) && arr.every(isCleanStage7Text);
  const hasSubstantiveItems = (arr: unknown): boolean =>
    Array.isArray(arr) &&
    arr.some((item) => isCleanStage7Text(item) && !isStage7InsufficientPlaceholderText(item));

  if (!isCleanStringArray(report.detectedStrengths)) return false;
  if (!isCleanStringArray(report.stageTwoSkills)) return false;
  if (!isCleanStringArray(report.chosenActions)) return false;
  if (!isCleanStringArray(report.stageSixLearnings)) return false;
  if (!isCleanStringArray(report.recommendationsForAutonomy)) return false;

  const hasAnySubstantiveContent =
    hasSubstantiveItems(report.detectedStrengths) ||
    hasSubstantiveItems(report.stageTwoSkills) ||
    hasSubstantiveItems(report.chosenActions) ||
    hasSubstantiveItems(report.stageSixLearnings) ||
    hasSubstantiveItems(report.recommendationsForAutonomy);

  if (!hasAnySubstantiveContent) return false;
  return true;
}

export function buildStage7FinalFeedbackReport(
  coachFinalFeedback: FinalFeedbackReport | undefined,
  skillEntries?: LeadershipSkillEntry[] | null,
  legacyIdentifiedSkills?: string[] | null,
  deliveredAt: string = new Date().toISOString(),
  sessionContext?: {
    actionPlan?: MentorshipActionPlan;
    learnings?: MentorshipLearnings;
    actionPlanExecutionStatus?: ActionPlanExecutionStatus;
    chosenAlternative?: string;
    conversationHistory?: Array<{
      sender?: string;
      role?: string;
      stage?: number | string;
      text?: string;
      content?: string;
    }>;
    isPracticeMode?: boolean;
  }
): FinalFeedbackReport | undefined {
  if (!coachFinalFeedback || typeof coachFinalFeedback !== 'object' || Array.isArray(coachFinalFeedback)) {
    return undefined;
  }
  if (
    !Array.isArray(coachFinalFeedback.detectedStrengths) ||
    !Array.isArray(coachFinalFeedback.chosenActions) ||
    !Array.isArray(coachFinalFeedback.stageSixLearnings) ||
    !Array.isArray(coachFinalFeedback.recommendationsForAutonomy)
  ) {
    return undefined;
  }

  const allIncomingClean =
    coachFinalFeedback.detectedStrengths.every(isCleanStage7Text) &&
    coachFinalFeedback.chosenActions.every(isCleanStage7Text) &&
    coachFinalFeedback.stageSixLearnings.every(isCleanStage7Text) &&
    coachFinalFeedback.recommendationsForAutonomy.every(isCleanStage7Text);
  if (!allIncomingClean) {
    return undefined;
  }

  const executionStatus = sessionContext?.actionPlanExecutionStatus;
  const isUnexecuted =
    executionStatus === 'not_executed' || executionStatus === 'pending_verification';

  const registeredActions = (() => {
    const rawWhat = sessionContext?.actionPlan?.what;
    const chosenAlt = isCleanStage7Text(sessionContext?.chosenAlternative)
      ? sessionContext!.chosenAlternative!.trim()
      : '';

    if (!isCleanStage7Text(rawWhat) || isStage7InsufficientPlaceholderText(rawWhat)) {
      if (chosenAlt && !isStage7InsufficientPlaceholderText(chosenAlt)) {
        return [
          isUnexecuted
            ? `Alternativa elegida (Etapa 3): ${chosenAlt} — Pendiente de concretar y ejecutar`
            : `Alternativa elegida (Etapa 3): ${chosenAlt}`,
        ];
      }
      return [];
    }

    const trimmedWhat = rawWhat.trim();
    const when = isCleanStage7Text(sessionContext?.actionPlan?.when)
      ? sessionContext!.actionPlan!.when.trim()
      : '';
    const withWhom = isCleanStage7Text(sessionContext?.actionPlan?.withWhom)
      ? sessionContext!.actionPlan!.withWhom.trim()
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
  })();

  const registeredLearnings: string[] = [];
  if (sessionContext?.learnings && typeof sessionContext.learnings === 'object') {
    const seen = new Set<string>();
    const cleanLearningField = (raw: unknown): string | null => {
      if (!isCleanStage7Text(raw)) return null;
      const trimmed = raw.trim();
      if (isStage7InsufficientPlaceholderText(trimmed)) return null;
      const norm = normalizeStage6ComparisonText(trimmed);
      if (!norm || STAGE6_TRIVIAL_FIELD_VALUES_CLIENT.has(norm)) return null;
      if (isUnexecuted && isNonSubstantiveNonExecutionNote(trimmed)) return null;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) return null;
      seen.add(key);
      return trimmed;
    };

    const rawLearningFields = isUnexecuted
      ? [sessionContext.learnings.insights, sessionContext.learnings.futureAdjustments]
      : [
          sessionContext.learnings.insights,
          sessionContext.learnings.whatHappened,
          sessionContext.learnings.whatWorked,
          sessionContext.learnings.futureAdjustments,
        ];

    for (const raw of rawLearningFields) {
      const cleaned = cleanLearningField(raw);
      if (cleaned) registeredLearnings.push(cleaned);
    }
    const obstacle = cleanLearningField(sessionContext.learnings.whatDidnt);
    if (obstacle) {
      registeredLearnings.push(`Obstáculo identificado: ${obstacle}`);
    }
  }

  const cleanNonPlaceholderList = (arr: string[]) =>
    arr.map((s) => s.trim()).filter((s) => !isStage7InsufficientPlaceholderText(s));

  const cleanedChosenActions = cleanNonPlaceholderList(coachFinalFeedback.chosenActions);
  const cleanedStageSixLearnings = cleanNonPlaceholderList(
    coachFinalFeedback.stageSixLearnings
  ).filter(
    (s) =>
      !isStage7InsufficientPlaceholderText(s) &&
      (!isUnexecuted ||
        (!isNonSubstantiveNonExecutionNote(s) && !claimsActionAlreadyExecuted(s)))
  );
  const cleanedRecommendations = cleanNonPlaceholderList(coachFinalFeedback.recommendationsForAutonomy);

  const resolvedChosenActions = resolveStage7ChosenActions(
    cleanedChosenActions,
    registeredActions,
    sessionContext?.actionPlan,
    isUnexecuted
  );

  const resolvedStageTwoSkills = resolveConsolidatedStageTwoSkills(
    skillEntries,
    legacyIdentifiedSkills
  );

  const calibratedStrengths = sessionContext
    ? calibrateStage7DetectedStrengths(coachFinalFeedback.detectedStrengths, {
        skillEntries,
        identifiedSkills: legacyIdentifiedSkills,
        stageTwoSkills: resolvedStageTwoSkills,
        conversationHistory: sessionContext.conversationHistory,
        actionPlan: sessionContext.actionPlan,
        chosenAlternative: sessionContext.chosenAlternative,
        actionPlanExecutionStatus: executionStatus,
        learnings: sessionContext.learnings,
        isPracticeMode: sessionContext.isPracticeMode,
      })
    : calibrateStage7DetectedStrengths(coachFinalFeedback.detectedStrengths, {
        skillEntries,
        identifiedSkills: legacyIdentifiedSkills,
        stageTwoSkills: resolvedStageTwoSkills,
      });

  const builtReport: FinalFeedbackReport = {
    ...coachFinalFeedback,
    detectedStrengths: calibratedStrengths,
    stageTwoSkills: resolvedStageTwoSkills,
    chosenActions: resolvedChosenActions,
    stageSixLearnings:
      cleanedStageSixLearnings.length > 0 ? cleanedStageSixLearnings : registeredLearnings,
    recommendationsForAutonomy: cleanedRecommendations,
    deliveredAt,
  };
  if (!isValidStage7FinalFeedbackReport(builtReport)) {
    return undefined;
  }
  return builtReport;
}

export function isValidMentorApiResponse(
  response: { ok?: boolean } | null | undefined,
  data: any,
  resolvedReply: unknown
): resolvedReply is string {
  if (!response?.ok) return false;
  if (!data || data.success === false) return false;
  if (typeof resolvedReply !== 'string') return false;
  const trimmed = resolvedReply.trim();
  if (!trimmed) return false;
  if (trimmed.toUpperCase().startsWith('ERROR DE SERVIDOR')) return false;
  return true;
}

export type CaseOperationKind = 'advance' | 'message';

export function acquireCaseOperationLock(
  opsMap: Map<string, CaseOperationKind>,
  caseId: string,
  operation: CaseOperationKind
): boolean {
  if (!caseId || opsMap.has(caseId)) {
    return false;
  }
  opsMap.set(caseId, operation);
  return true;
}

export function releaseCaseOperationLock(
  opsMap: Map<string, CaseOperationKind>,
  caseId: string
): void {
  if (!caseId) return;
  opsMap.delete(caseId);
}

export interface ValidatedMentorApiResponse {
  valid: boolean;
  data: any;
  resolvedReply?: string;
  reason?:
    | 'http_error'
    | 'invalid_json'
    | 'invalid_payload'
    | 'unverified_or_fallback'
    | 'invalid_final_feedback';
}

export async function parseAndValidateMentorApiResponse(
  response: Pick<Response, 'ok' | 'status' | 'json'> | null | undefined,
  options: { isStage7Closure?: boolean } = {}
): Promise<ValidatedMentorApiResponse> {
  if (!response || !response.ok) {
    return { valid: false, data: {}, reason: 'http_error' };
  }

  let data: any;
  try {
    data = await response.json();
  } catch {
    return { valid: false, data: {}, reason: 'invalid_json' };
  }

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { valid: false, data: {}, reason: 'invalid_json' };
  }

  const resolvedReply =
    data.reply ||
    data.text ||
    data.response ||
    data.data?.reply ||
    data.data?.replyText;

  if (
    !isValidMentorApiResponse(response, data, resolvedReply) ||
    isTechnicalErrorMessage({ text: resolvedReply }) ||
    data.responseSource === 'error' ||
    data.data?.responseSource === 'error'
  ) {
    return { valid: false, data, reason: 'invalid_payload' };
  }

  if (options.isStage7Closure) {
    if (!isVerifiedGeminiResponse(data, { requireExplicitVerification: true })) {
      return { valid: false, data, reason: 'unverified_or_fallback' };
    }
    const candidateFeedback = data.data?.finalFeedback || data.finalFeedback;
    if (!isValidStage7FinalFeedbackReport(candidateFeedback)) {
      return { valid: false, data, reason: 'invalid_final_feedback' };
    }
  }

  return { valid: true, data, resolvedReply };
}

export interface ExecuteTransactionalStageTransitionParams {
  activeCaseId: string;
  targetStage?: StageNumber;
  getSessionById: (caseId: string) => MentorshipSession | undefined;
  commitMentorships: (
    updater: (prev: MentorshipSession[]) => MentorshipSession[]
  ) => MentorshipSession[];
  activeCaseOperationsRef: { current: Map<string, CaseOperationKind> };
  setCaseAdvancing: (caseId: string, advancing: boolean) => void;
  companies: CompanyContext[];
  currentUser: UserProfile;
  setNotifications: (
    updater: (prev: NotificationItem[]) => NotificationItem[]
  ) => void;
  dispatchFinalFeedbackReportEmail: (
    session: MentorshipSession,
    report: FinalFeedbackReport
  ) => Promise<{ success: boolean; message?: string; emailId?: string }>;
  recordResourceRecommendation: (
    resource: Omit<RecommendedResourceItem, 'id' | 'recommendedAt'>
  ) => void;
  autoDetectAndLogResources: (
    stage: StageNumber,
    session: MentorshipSession,
    text: string,
    coachReplyText?: string
  ) => void;
  showToast: (
    message: any,
    type?: 'success' | 'info' | 'warning' | 'error'
  ) => void;
  setIsSendingMessage?: (sending: boolean) => void;
  onStageTransitionCommitted?: (
    committedSession: MentorshipSession,
    meta: {
      isEnteringStage5: boolean;
      isEnteringStage6: boolean;
      isCompletion: boolean;
      currentStage: StageNumber;
      nextStage: StageNumber;
    }
  ) => void;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  csrfToken?: string | null;
  persistTransition?: (
    candidate: MentorshipSession,
    meta: {
      expectedVersion?: number;
      messagesToAppend: MentorshipSession['messages'];
      fields: UpdateMentorshipFields;
    }
  ) => Promise<{
    success: boolean;
    mentorship?: HydratedMentorshipSession;
    message?: string;
  }>;
}

function postMentorRespondRequest(params: {
  payload: Record<string, unknown>;
  csrfToken?: string | null;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<Response> {
  const resolvedCsrfToken = params.csrfToken || readCsrfCookie();
  const fetchFn = params.fetchImpl || fetch;
  return fetchFn('/api/mentor/respond', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(resolvedCsrfToken ? { 'X-CSRF-Token': resolvedCsrfToken } : {}),
    },
    ...(params.signal ? { signal: params.signal } : {}),
    body: JSON.stringify(params.payload),
  });
}

const STAGE_NAMES_MAP: Record<StageNumber, string> = {
  1: 'Detectar qué sucede',
  2: 'Analizar perspectivas y habilidades',
  3: 'Diseñar alternativas',
  4: 'Practicar antes de actuar',
  5: 'Actuar (Plan de Acción)',
  6: 'Aprender y reflexionar',
  7: 'Cierre y retroalimentación',
};

function computeNextStageHistory(
  existingHistory: MentorshipSession['stageHistory'],
  currentStage: StageNumber,
  nextStage: StageNumber,
  now: string,
  isReopen: boolean
): MentorshipSession['stageHistory'] {
  const safeHistory = Array.isArray(existingHistory) ? existingHistory : [];
  const updatedHistory = isReopen
    ? safeHistory.map((item) => ({ ...item }))
    : safeHistory.map((item) => {
        if (item.stage === currentStage && !item.completedAt) {
          const entered = new Date(item.enteredAt).getTime();
          const diffMinutes = Math.round((new Date(now).getTime() - entered) / (1000 * 60));
          return {
            ...item,
            completedAt: now,
            durationMinutes: Math.max(1, diffMinutes),
          };
        }
        return item;
      });

  if (!updatedHistory.some((h) => h.stage === nextStage)) {
    updatedHistory.push({
      stage: nextStage,
      stageName: STAGE_NAMES_MAP[nextStage],
      enteredAt: now,
    });
  }

  return updatedHistory;
}

export async function executeTransactionalStageTransition({
  activeCaseId,
  targetStage,
  getSessionById,
  commitMentorships,
  activeCaseOperationsRef,
  setCaseAdvancing,
  companies,
  currentUser,
  setNotifications,
  dispatchFinalFeedbackReportEmail,
  recordResourceRecommendation,
  autoDetectAndLogResources,
  showToast,
  setIsSendingMessage = () => {},
  onStageTransitionCommitted,
  fetchImpl = fetch,
  timeoutMs = 65000,
  csrfToken,
  persistTransition,
}: ExecuteTransactionalStageTransitionParams): Promise<boolean> {
  const initialSession = getSessionById(activeCaseId);
  if (!initialSession) return false;

  if (!acquireCaseOperationLock(activeCaseOperationsRef.current, activeCaseId, 'advance')) {
    return false;
  }

  setCaseAdvancing(activeCaseId, true);
  setIsSendingMessage(true);

  try {
    const latestSession = getSessionById(activeCaseId);
    if (!latestSession) return false;

    const current = latestSession.currentStage;
    const nextStage = (targetStage || (current < 7 ? ((current + 1) as StageNumber) : 7)) as StageNumber;
    const isReopen = nextStage < current;
    const isCompletion = nextStage === 7;
    const isEnteringStage5 = nextStage === 5;
    const isEnteringStage6 = nextStage === 6;

    // Protección transaccional: si la mentoría ya está concluida, no volver a cerrarla ni duplicar notificaciones/correos
    if (isCompletion && latestSession.status === 'completed') {
      return false;
    }

    const existingStage6Status = latestSession.actionPlanExecutionStatus;
    const nextStage6Status: ActionPlanExecutionStatus | undefined = isEnteringStage6
      ? existingStage6Status === 'executed' || existingStage6Status === 'not_executed'
        ? existingStage6Status
        : 'pending_verification'
      : latestSession.actionPlanExecutionStatus;

    // Rama especial autorizada: entrada inicial a Etapa 6 con pending_verification (local, sin fetch)
    if (isEnteringStage6 && nextStage6Status === 'pending_verification') {
      const now = new Date().toISOString();
      const alreadyHasStage6VerificationPrompt = (latestSession.messages || []).some(
        (m) =>
          (m.stage || 1) === 6 &&
          m.sender === 'lidacta' &&
          (m.text || '').includes('¿Ya ejecutaste tu Plan de Acción?')
      );

      const stage6Plan = latestSession.actionPlan;
      const stage6PlanContext =
        stage6Plan?.what?.trim()
          ? `\n\nTu compromiso registrado en la Etapa 5 fue:\n• **Acción:** ${stage6Plan.what.trim()}${
              stage6Plan.when?.trim() ? `\n• **Cuando:** ${stage6Plan.when.trim()}` : ''
            }${
              stage6Plan.withWhom?.trim() ? `\n• **Con quién:** ${stage6Plan.withWhom.trim()}` : ''
            }`
          : '';

      const stage6VerificationIntroMsg = !alreadyHasStage6VerificationPrompt
        ? {
            id: `msg_${Date.now()}_lid`,
            caseId: activeCaseId,
            mentorshipId: activeCaseId,
            sender: 'lidacta' as const,
            text: `Llegamos a la Etapa 6: Aprender y reflexionar.${stage6PlanContext}\n\nAntes de comenzar con las preguntas de reflexión, quiero verificar cómo te fue con tu compromiso:\n\n**¿Ya ejecutaste tu Plan de Acción?**`,
            timestamp: now,
            stage: 6 as StageNumber,
          }
        : null;

      const nextHistory = computeNextStageHistory(
        latestSession.stageHistory,
        current,
        6,
        now,
        isReopen
      );
      const candidateStage6Session: MentorshipSession = {
        ...latestSession,
        currentStage: 6 as StageNumber,
        stageReadyToAdvance: null,
        status: 'active',
        stageHistory: nextHistory,
        actionPlanExecutionStatus: nextStage6Status,
        stage6ExecutionVerified: false,
        messages: stage6VerificationIntroMsg
          ? [...latestSession.messages, stage6VerificationIntroMsg]
          : latestSession.messages,
        lastActiveAt: now,
      };

      let committedStage6Session: MentorshipSession | null = null;
      if (persistTransition) {
        const persisted = await persistTransition(candidateStage6Session, {
          expectedVersion: getMentorshipVersion(latestSession),
          messagesToAppend: stage6VerificationIntroMsg ? [stage6VerificationIntroMsg] : [],
          fields: {
            currentStage: 6 as StageNumber,
            stageReadyToAdvance: null,
            status: 'active',
            stageHistory: nextHistory,
            actionPlanExecutionStatus: nextStage6Status,
            stage6ExecutionVerified: false,
            lastActiveAt: now,
          },
        });
        if (!persisted.success || !persisted.mentorship) {
          showToast(
            persisted.message ||
              'No se pudo guardar la transición a Etapa 6 en el servidor. Intenta nuevamente.',
            'error'
          );
          return false;
        }
        const serverStage6 = persisted.mentorship;
        committedStage6Session = serverStage6;
        commitMentorships((prev) =>
          prev.some((m) => m.id === activeCaseId)
            ? prev.map((m) => (m.id === activeCaseId ? serverStage6 : m))
            : [serverStage6, ...prev]
        );
      } else {
        commitMentorships((prev) =>
          prev.map((m) => {
            if (m.id !== activeCaseId) return m;
            const updatedStage6Session: MentorshipSession = {
              ...m,
              currentStage: 6 as StageNumber,
              stageReadyToAdvance: null,
              status: 'active',
              stageHistory: computeNextStageHistory(m.stageHistory, current, 6, now, isReopen),
              actionPlanExecutionStatus: nextStage6Status,
              stage6ExecutionVerified: false,
              messages: stage6VerificationIntroMsg
                ? [...m.messages, stage6VerificationIntroMsg]
                : m.messages,
              lastActiveAt: now,
            };
            committedStage6Session = updatedStage6Session;
            return updatedStage6Session;
          })
        );
      }

      const resolvedStage6Session =
        committedStage6Session as MentorshipSession | null;
      if (resolvedStage6Session && !resolvedStage6Session.isTestSession) {
        onStageTransitionCommitted?.(resolvedStage6Session, {
          isEnteringStage5: false,
          isEnteringStage6: true,
          isCompletion: false,
          currentStage: current,
          nextStage: 6 as StageNumber,
        });
      }

      return true;
    }

    // Todas las demás transiciones (avance ordinario, reingreso a Etapa 6 verificada, Etapa 7 o reapertura)
    // NO mutan currentStage, status, stageHistory ni notificaciones antes de validar la respuesta del servidor.
    const isolatedMessages = (latestSession.messages || []).filter((m: any) => {
      if (!m || typeof m !== 'object') return false;
      const mCase = m.caseId || m.mentorshipId;
      if (mCase && mCase !== activeCaseId) return false;
      if (isTechnicalErrorMessage(m)) {
        return false;
      }
      return true;
    });

    const company = buildSafeMentorCompanyContext({
      companyId: latestSession.companyId,
      companyName: latestSession.companyName,
      companies,
    });
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    let response: Response;
    try {
      response = await postMentorRespondRequest({
        fetchImpl,
        csrfToken,
        signal: controller.signal,
        payload: {
          caseId: activeCaseId,
          mentorshipId: activeCaseId,
          stage: nextStage,
          activeStage: nextStage,
          leaderProfile: currentUser,
          companyContext: company,
          conversationHistory: isolatedMessages,
          history: isolatedMessages,
          userMessage: `[Avanzando a Etapa ${nextStage}]`,
          currentMessage: `[Avanzando a Etapa ${nextStage}]`,
          message: `[Avanzando a Etapa ${nextStage}]`,
          identifiedSkills: latestSession.identifiedSkills || [],
          skillEntries: latestSession.skillEntries || [],
          sessionData: {
            ...stripSessionMessagesForApi(latestSession),
            skillEntries: latestSession.skillEntries || [],
            identifiedSkills: latestSession.identifiedSkills || [],
          },
        },
      });
    } finally {
      clearTimeout(timeoutId);
    }

    const validation = await parseAndValidateMentorApiResponse(response, {
      isStage7Closure: isCompletion,
    });
    if (!validation.valid || !validation.resolvedReply) {
      showToast(
        isCompletion
          ? 'No se pudo concluir la Etapa 7 porque la respuesta de Lidacta no pudo verificarse o llegó incompleta. Puedes reintentar sin perder tu avance.'
          : MENTOR_TEMPORARY_ERROR_TEXT,
        'error'
      );
      return false;
    }

    const data = validation.data;
    const resolvedReply = validation.resolvedReply;
    const coachReply = data.data || {};
    const commitNow = new Date().toISOString();

    const introMsg = {
      id: `msg_${Date.now()}_lid`,
      caseId: activeCaseId,
      mentorshipId: activeCaseId,
      sender: 'lidacta' as const,
      text: resolvedReply,
      timestamp: commitNow,
      stage: nextStage,
    };

    const generatedReport: FinalFeedbackReport | undefined = coachReply.finalFeedback
      ? buildStage7FinalFeedbackReport(
          coachReply.finalFeedback,
          latestSession.skillEntries,
          latestSession.identifiedSkills,
          commitNow,
          {
            actionPlan: latestSession.actionPlan,
            learnings: latestSession.learnings,
            actionPlanExecutionStatus: resolveStage6ExecutionStatus(latestSession),
            chosenAlternative: latestSession.chosenAlternative,
            conversationHistory: latestSession.messages,
          }
        )
      : undefined;

    if (isCompletion && !isValidStage7FinalFeedbackReport(generatedReport)) {
      showToast(
        'El reporte final de cierre llegó incompleto o inválido. Reintenta para concluir la Etapa 7 sin perder tus datos.',
        'error'
      );
      return false;
    }

    const newStatus = isCompletion ? 'completed' : isEnteringStage5 ? 'in_action' : 'active';
    let committedSession: MentorshipSession | undefined;
    let alreadyCompletedBeforeCommit = false;

    const computeTransitionedSession = (m: MentorshipSession): MentorshipSession => {
      let updatedSkillEntries: LeadershipSkillEntry[] = m.skillEntries || [];
      if (!isReopen) {
        if (nextStage === 2) {
          updatedSkillEntries = reconcileStage2SkillEntries(
            m.skillEntries || [],
            Array.isArray(coachReply.skillEntries) ? coachReply.skillEntries : [],
            {
              caseTitle: m.title,
              initialChallenge: m.initialChallenge,
              history: m.messages,
              legacyIdentifiedSkills: m.identifiedSkills,
            }
          );
        } else if (nextStage === 3 || nextStage === 4) {
          updatedSkillEntries = reconcileStage34SkillEntries(
            m.skillEntries || [],
            coachReply,
            nextStage,
            {
              caseTitle: m.title,
              initialChallenge: m.initialChallenge,
              history: m.messages,
              leaderAlternatives: m.leaderAlternatives,
              chosenAlternative: m.chosenAlternative,
              legacyIdentifiedSkills: m.identifiedSkills,
            }
          );
        } else if (
          (!m.skillEntries || m.skillEntries.length === 0) &&
          Array.isArray(m.identifiedSkills) &&
          m.identifiedSkills.length > 0 &&
          Array.isArray(coachReply.skillEntries) &&
          coachReply.skillEntries.length > 0
        ) {
          updatedSkillEntries = coachReply.skillEntries;
        }
      } else if (
        (!m.skillEntries || m.skillEntries.length === 0) &&
        Array.isArray(coachReply.skillEntries) &&
        coachReply.skillEntries.length > 0
      ) {
        updatedSkillEntries = coachReply.skillEntries;
      }

      const activeSkillNames =
        updatedSkillEntries.length > 0 ? getActiveSkillNames(updatedSkillEntries) : [];
      const updatedIdentifiedSkills =
        updatedSkillEntries.length > 0
          ? activeSkillNames
          : !isReopen &&
            [3, 4].includes(nextStage) &&
            Array.isArray(coachReply.identifiedSkills)
          ? normalizeExistingSessionSkills(coachReply.identifiedSkills)
          : m.identifiedSkills || [];

      return {
        ...m,
        currentStage: nextStage,
        stageReadyToAdvance: null,
        status: newStatus,
        stageHistory: computeNextStageHistory(m.stageHistory, current, nextStage, commitNow, isReopen),
        completedAt: isCompletion ? m.completedAt || commitNow : m.completedAt,
        stage5EnteredAt: isEnteringStage5 ? m.stage5EnteredAt || commitNow : m.stage5EnteredAt,
        actionPlanExecutionStatus: isEnteringStage6
          ? nextStage6Status
          : m.actionPlanExecutionStatus,
        stage6ExecutionVerified: isEnteringStage6
          ? nextStage6Status === 'executed' || nextStage6Status === 'not_executed'
          : m.stage6ExecutionVerified,
        messages: [...m.messages, introMsg],
        skillEntries: updatedSkillEntries,
        identifiedSkills: updatedIdentifiedSkills,
        finalFeedbackReport: isCompletion
          ? generatedReport
          : m.finalFeedbackReport,
        lastActiveAt: commitNow,
      };
    };

    if (persistTransition) {
      const liveSession = getSessionById(activeCaseId);
      if (!liveSession) return false;
      if (isCompletion && liveSession.status === 'completed') {
        return false;
      }
      const candidate = computeTransitionedSession(liveSession);
      const persisted = await persistTransition(candidate, {
        expectedVersion: getMentorshipVersion(liveSession),
        messagesToAppend: [introMsg],
        fields: {
          currentStage: candidate.currentStage,
          stageReadyToAdvance: null,
          status: candidate.status,
          stageHistory: candidate.stageHistory,
          skillEntries: candidate.skillEntries,
          identifiedSkills: candidate.identifiedSkills,
          ...(candidate.completedAt ? { completedAt: candidate.completedAt } : {}),
          ...(candidate.stage5EnteredAt ? { stage5EnteredAt: candidate.stage5EnteredAt } : {}),
          ...(isEnteringStage6
            ? {
                actionPlanExecutionStatus: candidate.actionPlanExecutionStatus ?? null,
                stage6ExecutionVerified: Boolean(candidate.stage6ExecutionVerified),
              }
            : {}),
          ...(isCompletion && candidate.finalFeedbackReport
            ? { finalFeedbackReport: candidate.finalFeedbackReport }
            : {}),
          lastActiveAt: candidate.lastActiveAt,
        },
      });
      if (!persisted.success || !persisted.mentorship) {
        showToast(
          persisted.message ||
            'No se pudo guardar la transición de etapa en el servidor. Intenta nuevamente.',
          'error'
        );
        return false;
      }
      const serverSession = persisted.mentorship;
      commitMentorships((prev) =>
        prev.map((m) => {
          if (m.id !== activeCaseId) return m;
          if (isCompletion && m.status === 'completed') {
            alreadyCompletedBeforeCommit = true;
            return m;
          }
          committedSession = serverSession;
          return serverSession;
        })
      );
    } else {
      // Confirmación transaccional basada estrictamente en el estado vivo (prev), nunca en snapshot obsoleto
      commitMentorships((prev) =>
        prev.map((m) => {
          if (m.id !== activeCaseId) return m;

          // Protección atómica ante doble cierre concurrente o estado vivo ya concluido
          if (isCompletion && m.status === 'completed') {
            alreadyCompletedBeforeCommit = true;
            return m;
          }

          const updatedSession = computeTransitionedSession(m);
          committedSession = updatedSession;
          return updatedSession;
        })
      );
    }

    if (alreadyCompletedBeforeCommit || !committedSession) {
      return false;
    }

    const sessionForPostCommit = committedSession;

    // Notificación a RH y correo de Etapa 7 exclusivamente tras confirmar la transición y validar el reporte
    if (isCompletion && !alreadyCompletedBeforeCommit && !sessionForPostCommit.isTestSession) {
      const activeSkillsList =
        (sessionForPostCommit.skillEntries && sessionForPostCommit.skillEntries.length > 0
          ? getActiveSkillNames(sessionForPostCommit.skillEntries)
          : sessionForPostCommit.identifiedSkills || []
        ).join(', ') || 'Liderazgo operativo';

      const hrExecutionStatus = resolveStage6ExecutionStatus(sessionForPostCommit);
      const hrActionBullet =
        hrExecutionStatus === 'executed'
          ? `• Acción implementada: ${sessionForPostCommit.actionPlan?.what || 'Conversación 1 a 1'}`
          : `• Acción programada (pendiente de ejecución): ${
              sessionForPostCommit.actionPlan?.what?.trim() || 'Plan de acción pendiente'
            }${
              sessionForPostCommit.actionPlan?.when?.trim()
                ? ` — Programada: ${sessionForPostCommit.actionPlan.when.trim()}`
                : ''
            }`;

      const hrNotification: NotificationItem = {
        id: `notif_${Date.now()}_case_completed`,
        recipientRole: 'hr',
        companyId: sessionForPostCommit.companyId,
        title: 'Proceso de acompañamiento concluido',
        message: `${sessionForPostCommit.leaderName} terminó su proceso de acompañamiento o mentoría con Lidacta, puedes ver los indicadores en la plataforma.`,
        type: 'case_completed',
        timestamp: commitNow,
        read: false,
        emailSimulated: {
          to: `recursos.humanos@${sessionForPostCommit.companyName.toLowerCase().replace(/\s+/g, '')}.com`,
          subject: `Lidacta: ${sessionForPostCommit.leaderName} terminó su proceso de acompañamiento`,
          bodyText: `Estimada responsable de Recursos Humanos,\n\n${sessionForPostCommit.leaderName} concluyó satisfactoriamente las 7 etapas de desarrollo en Lidacta.\n\nYa puedes consultar los indicadores clave en tu panel:\n• Tema abordado: ${sessionForPostCommit.theme}\n• Habilidades desarrolladas: ${activeSkillsList}\n${hrActionBullet}\n\nGracias por impulsar el liderazgo en acción.\n\nAtentamente,\nEquipo Lidacta`,
        },
      };

      setNotifications((prev) => [hrNotification, ...prev]);

      const reportToSend = sessionForPostCommit.finalFeedbackReport;
      if (isValidStage7FinalFeedbackReport(reportToSend) && !sessionForPostCommit.finalReportEmailSent) {
        dispatchFinalFeedbackReportEmail(sessionForPostCommit, reportToSend).catch((e) =>
          console.error('[LIDACTA 📧] Error no bloqueante al despachar reporte final por email:', e)
        );
      }
    }

    if (!sessionForPostCommit.isTestSession) {
      if (
        coachReply.recommendedResources &&
        Array.isArray(coachReply.recommendedResources) &&
        coachReply.recommendedResources.length > 0
      ) {
        coachReply.recommendedResources.forEach((res: any) => {
          recordResourceRecommendation({
            resourceTitle: res.title || res.resourceTitle,
            origin: res.origin || 'internal',
            categoryOrTool: res.category || res.categoryOrTool || 'Biblioteca Interna (Bloque 3)',
            sourceOrAuthor:
              res.sourceOrAuthor ||
              (res.origin === 'internal'
                ? 'Biblioteca Interna Lidacta (Bloque 3)'
                : 'Fuente Externa Delimitada'),
            urlOrRef: res.urlOrRef,
            leaderId: sessionForPostCommit.leaderId,
            leaderName: sessionForPostCommit.leaderName,
            leaderEmail: currentUser.email || `${sessionForPostCommit.leaderId}@empresa.com`,
            companyId: sessionForPostCommit.companyId,
            companyName: sessionForPostCommit.companyName,
            mentorshipId: sessionForPostCommit.id,
            challengeTitle: sessionForPostCommit.title,
            theme: sessionForPostCommit.theme || 'Desarrollo de Liderazgo',
            stage: nextStage,
            stageName: `Etapa ${nextStage}`,
          });
        });
      } else {
        autoDetectAndLogResources(
          nextStage,
          sessionForPostCommit,
          `[Avanzando a Etapa ${nextStage}]`,
          coachReply.replyText
        );
      }
    }

    if (
      !sessionForPostCommit.isTestSession &&
      (isEnteringStage5 || isEnteringStage6 || isCompletion || nextStage >= 5 || current === 5)
    ) {
      onStageTransitionCommitted?.(sessionForPostCommit, {
        isEnteringStage5,
        isEnteringStage6,
        isCompletion,
        currentStage: current,
        nextStage,
      });
    }

    return true;
  } catch (err) {
    console.error('Error transitioning stage:', err);
    showToast(MENTOR_TEMPORARY_ERROR_TEXT, 'error');
    return false;
  } finally {
    setIsSendingMessage(false);
    releaseCaseOperationLock(activeCaseOperationsRef.current, activeCaseId);
    setCaseAdvancing(activeCaseId, false);
  }
}

export function resolveStage6ExecutionStatus(
  session: MentorshipSession | null | undefined
): ActionPlanExecutionStatus {
  if (!session) return 'pending_verification';
  if (
    session.actionPlanExecutionStatus === 'executed' ||
    session.actionPlanExecutionStatus === 'not_executed' ||
    session.actionPlanExecutionStatus === 'pending_verification'
  ) {
    return session.actionPlanExecutionStatus;
  }
  const hasLegacyLearnings = Boolean(
    session.learnings?.whatHappened?.trim() ||
      session.learnings?.whatWorked?.trim() ||
      session.learnings?.insights?.trim()
  );
  const hasLegacyStage6LeaderMsg = (session.messages || []).some(
    (m) => (m.stage || 1) === 6 && m.sender === 'leader'
  );
  if (hasLegacyLearnings || hasLegacyStage6LeaderMsg) {
    return 'executed';
  }
  return 'pending_verification';
}

interface LidactaContextType {
  currentUser: UserProfile;
  allUsers: UserProfile[];
  companies: CompanyContext[];
  mentorships: MentorshipSession[];
  activeMentorship: MentorshipSession | null;
  isLoadingMentorships: boolean;
  mentorshipsError: string | null;
  mentorshipsSource: 'local' | 'server' | 'error' | 'forbidden' | 'idle';
  refreshMentorships: (options?: {
    companyId?: string;
  }) => Promise<MentorshipServiceResult<{ mentorships: HydratedMentorshipSession[] }>>;
  notifications: NotificationItem[];
  unreadNotificationsCount: number;
  systemAlerts: SystemAlertItem[];
  triggerTherapeuticAlert: (params: {
    leaderId?: string;
    leaderName: string;
    leaderEmail?: string;
    companyId?: string;
    companyName?: string;
    currentStage?: number;
    caseSummary: string;
    userMessageSnippet?: string;
  }) => Promise<{ success: boolean; alertItem?: SystemAlertItem; error?: string }>;
  isSendingMessage: boolean;
  isAdvancingStage: boolean;
  isEmailDrawerOpen: boolean;
  selectedEmailForPreview: NotificationItem | null;
  showNewUserModal: boolean;
  welcomeModalData: { user: UserProfile; emailText: string } | null;
  isProfileModalOpen: boolean;
  isLeaderProfileModalOpen: boolean;
  roleWelcomeModalData: { role: string; name?: string } | null;
  openRoleWelcomeModal: (role: string, name?: string) => void;
  closeRoleWelcomeModal: () => void;

  // Toast / System Notifications
  toast: { id: string; message: string; type: 'success' | 'info' | 'warning' | 'error' } | null;
  showToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
  hideToast: () => void;

  // Inspector Mode / Role Impersonation (Exclusively for Administrator)
  impersonatedUser: UserProfile | null;
  isImpersonating: boolean;
  impersonateUser: (userOrId: string | UserProfile) => void;
  impersonateRole: (role: 'leader' | 'hr') => { success: boolean; message?: string };
  stopImpersonation: () => void;
  openQaSessionViewer: (mentorshipId: string) => {
    success: boolean;
    message?: string;
    error?: string;
    mentorship?: MentorshipSession;
  };
  createTestSessionAtStage: (
    stage: StageNumber,
    stage6Scenario?: ActionPlanExecutionStatus
  ) => Promise<MentorshipSession | null>;
  deleteTestSession: (sessionId: string) => void;
  clearAllTestSessions: () => number;

  // Authentication & Onboarding
  isAuthenticated: boolean;
  isCheckingSession: boolean;
  isProfileComplete: boolean;
  forceCompleteProfile: (userId?: string) => void;
  login: (
    email: string,
    password: string
  ) => Promise<{ success: boolean; cancelled?: boolean; message?: string; code?: string }>;
  logout: () => Promise<void>;
  completeUserProfile: (data: {
    name?: string;
    companyName: string;
    area?: string;
    position?: string;
    birthDate?: string;
    fechaNacimiento?: string;
    directReports?: number;
    personasACargo?: number;
    whatsapp: string;
  }) => Promise<{ success: boolean; message?: string }>;
  sendProfileInvite: (user: {
    id?: string;
    email: string;
    name: string;
    companyId?: string;
    companyName?: string;
    role?: string;
  }) => Promise<{ success: boolean; message: string }>;
  updateUserProfile: (
    userId: string,
    updates: Partial<UserProfile>
  ) => Promise<{ success: boolean; message?: string }>;
  sessionUser: UserProfile | null;
  
  // Actions
  switchUser: (userId: string) => void;
  createNewUser: (profile: Partial<UserProfile>) => UserProfile;
  createUser: (userData: {
    name: string;
    email: string;
    role: UserRole;
    companyId?: string;
    companyName?: string;
    position?: string;
    area?: string;
    birthDate?: string;
    directReports?: number;
    whatsapp?: string;
    status?: 'active' | 'inactive';
    password?: string;
  }) => Promise<{ success: boolean; message?: string; user?: UserProfile }>;
  updateUser: (
    userId: string,
    updates: Partial<UserProfile>
  ) => Promise<{ success: boolean; message?: string; user?: UserProfile }>;
  deleteUser: (userId: string) => Promise<{ success: boolean; message?: string }>;
  setShowNewUserModal: (open: boolean) => void;
  closeWelcomeModal: () => void;
  openProfileModal: () => void;
  closeProfileModal: () => void;
  openLeaderProfileModal: () => void;
  closeLeaderProfileModal: () => void;
  setActiveMentorshipId: (id: string | null) => void;
  startNewMentorship: (
    challengeText: string,
    options?: {
      title?: string;
      stage?: StageNumber;
      priority?: 'alta' | 'media' | 'baja';
      isTestSession?: boolean;
    }
  ) => Promise<MentorshipSession>;
  sendMessageInActiveSession: (text: string, isPractice?: boolean) => Promise<void>;
  advanceStage: (targetStage?: StageNumber) => Promise<boolean>;
  setStageReadyToAdvance: (stage: StageNumber | null) => void;
  updateActionPlan: (plan: MentorshipSession['actionPlan']) => Promise<boolean>;
  markActionCompleted: () => void;
  respondStage6ExecutionCheck: (executed: boolean) => Promise<void>;
  saveLearnings: (learnings: NonNullable<MentorshipSession['learnings']>) => void;
  updateCompanyContext: (
    companyId: string,
    updated: Partial<CompanyContext>
  ) => Promise<{ success: boolean; message?: string }>;
  addCompany: (newCompany: Omit<CompanyContext, 'id' | 'updatedAt'>) => CompanyContext;
  createCompanyV2: (
    newCompany: Omit<CompanyContext, 'id' | 'updatedAt'> & {
      id?: string;
      leaderSeatLimit?: number;
      hrSeatLimit?: number;
      isTestCompany?: boolean;
    }
  ) => Promise<{ success: boolean; company?: CompanyContext; message?: string }>;
  refreshCompanies: () => Promise<void>;
  companySeatUsage: Record<string, CompanySeatUsageReportDto>;
  invitationsByCompany: Record<string, InvitationItem[]>;
  fetchCompanySeatUsage: (
    companyId: string
  ) => Promise<{ success: boolean; data?: CompanySeatUsageReportDto; message?: string }>;
  updateCompanyQuotasV2: (
    companyId: string,
    leaderSeatLimit: number,
    hrSeatLimit: number,
    reason?: string
  ) => Promise<{ success: boolean; message?: string }>;
  fetchInvitationsV2: (
    companyId: string
  ) => Promise<{ success: boolean; invitations?: InvitationItem[]; message?: string }>;
  createInvitationV2: (payload: {
    companyId: string;
    email: string;
    role: 'leader' | 'hr';
  }) => Promise<{
    success: boolean;
    invitation?: InvitationItem;
    invitationToken?: string;
    invitationPath?: string;
    invitationUrl?: string;
    emailSent?: boolean;
    emailId?: string;
    emailErrorCode?: string;
    emailError?: string;
    message?: string;
  }>;
  revokeInvitationV2: (
    invitationId: string,
    companyId: string
  ) => Promise<{ success: boolean; message?: string }>;
  markNotificationsAsRead: () => void;
  openEmailDrawer: (notification?: NotificationItem) => void;
  closeEmailDrawer: () => void;
  requestHumanMentor: (
    reasonText: string,
    isVoiceAudio?: boolean
  ) => Promise<{
    success: boolean;
    message: string;
    notificationId: string;
    whatsappUrl: string;
    realEmailSent?: boolean;
    realEmailError?: string;
  }>;
  updateMentorRequestStatus: (
    notificationId: string,
    status: 'pendiente' | 'contactado' | 'atendido',
    notes?: string
  ) => Promise<{ success: boolean; message?: string }>;

  // Live Sync & Database Refetching (Multi-device)
  refreshUsers: () => Promise<void>;
  isSyncingUsers: boolean;
  isDbConnected: boolean;
  lastDbSync: Date | null;
  dbLatencyMs: number;

  // Resource Tracking & Analytics (Implicit & Invisible for Leader)
  recommendedResources: RecommendedResourceItem[];
  recordResourceRecommendation: (
    resource: Omit<RecommendedResourceItem, 'id' | 'recommendedAt'>
  ) => void;

  // Stage 5 Automated Follow-ups & Day 8 Inactivity Monitoring
  checkAndProcessStage5FollowUps: (options?: { simulatedNow?: string; force?: boolean }) => Promise<{
    processed: number;
    sent48h: number;
    sent5d: number;
    sentAdminAlert: number;
    failed?: number;
  }>;
  triggerStage5FollowUpCheck: () => Promise<void>;

  // Stage 7 Final Feedback Report Email Dispatch
  retrySendFinalReportEmail: (mentorshipId?: string) => Promise<{ success: boolean; message?: string }>;
}

const LidactaContext = createContext<LidactaContextType | undefined>(undefined);

const STORAGE_KEY_PREFIX = 'lidacta_v2_';

export const ADMIN_OFFICIAL_PASSWORD =
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_ADMIN_PASSWORD) ||
  (typeof process !== 'undefined' && process.env?.ADMIN_PASSWORD) ||
  'Admin_Auth_Secured_2026';

export const isTherapeuticText = (text: string): boolean => {
  if (!text || typeof text !== 'string') return false;
  const lower = text.toLowerCase();
  const therapeuticTerms = [
    'depresión', 'depresion', 'depresivo', 'depresiva',
    'ansiedad clínica', 'ansiedad clinica', 'ataque de pánico', 'ataque de panico',
    'crisis de angustia', 'crisis existencial profunda',
    'terapia psicológica', 'terapia psicologica', 'psiquiatra', 'psiquiátrico', 'psiquiatrico',
    'medicamento psiquiátrico', 'antidepresivo', 'ansiolítico', 'ansiolitico',
    'ideación suicida', 'ideacion suicida', 'ganas de morir', 'no quiero vivir',
    'quitarme la vida', 'hacerme daño', 'hacerme dano', 'autolesión', 'autolesion',
    'trauma severo', 'abuso sexual', 'violencia intrafamiliar', 'duelo patológico',
    'trastorno bipolar', 'esquizofrenia', 'trastorno de la personalidad',
    'brote psicótico', 'brote psicotico', 'burnout severo clínico',
  ];
  return therapeuticTerms.some((t) => lower.includes(t));
};

export const INSPECTOR_SEED_LEADER_ID = 'user_leader_roberto';
export const INSPECTOR_SEED_HR_ID = 'user_hr_sofia';

export function resolveInspectorRoleTarget(params: {
  role: 'leader' | 'hr';
  allUsers: UserProfile[];
}): {
  user: UserProfile | null;
  errorMessage?: string;
} {
  const { role, allUsers } = params;
  const targetId = role === 'hr' ? INSPECTOR_SEED_HR_ID : INSPECTOR_SEED_LEADER_ID;
  const roleLabel = role === 'hr' ? 'RH' : 'líder';

  const candidate = (allUsers || []).find((u) => u.id === targetId);
  if (!candidate) {
    return {
      user: null,
      errorMessage: `El perfil semilla de ${roleLabel} no está disponible y no se pudo cargar la vista de simulación.`,
    };
  }

  const expectedRoleMatch =
    role === 'hr' ? isHumanResourcesRole(candidate.role) : candidate.role === 'leader';
  if (!expectedRoleMatch) {
    return {
      user: null,
      errorMessage: `El perfil semilla de ${roleLabel} no tiene el rol esperado y no se pudo cargar la vista de simulación.`,
    };
  }

  if ((candidate.status || 'active') === 'inactive') {
    return {
      user: null,
      errorMessage: `El perfil semilla de ${roleLabel} no está disponible (cuenta inactiva) y no se pudo cargar la vista de simulación.`,
    };
  }

  return { user: candidate };
}

export function isVerifiedAdminSession(params: {
  isAuthenticated: boolean;
  sessionUser: UserProfile | null;
}): boolean {
  return params.isAuthenticated === true && params.sessionUser?.role === 'admin';
}

export function evaluateIsProfileComplete(params: {
  currentUser: UserProfile | null | undefined;
  forceCompletedUserIds?: Record<string, boolean>;
}): boolean {
  const { currentUser, forceCompletedUserIds = {} } = params;
  if (!currentUser) return false;
  if (currentUser.role === 'admin') return true;
  if (currentUser.id === QA_TEST_LEADER_ID) return true;

  // 1. Force completed map (triggered when user submits "Guardar Perfil")
  if (
    forceCompletedUserIds[currentUser.id] ||
    (currentUser.email && forceCompletedUserIds[currentUser.email.toLowerCase()])
  ) {
    return true;
  }

  // 2. Direct persistent localStorage flags (saved when user completes profile)
  try {
    if (
      localStorage.getItem(`lidacta_profile_completed_${currentUser.id}`) === 'true' ||
      (currentUser.email &&
        localStorage.getItem(`lidacta_profile_completed_${currentUser.email.toLowerCase()}`) === 'true')
    ) {
      return true;
    }
  } catch {}

  // 3. Demo seed users (Roberto Gómez and Sofía Valenzuela start with completed profiles)
  if (currentUser.id === 'user_leader_roberto' || currentUser.id === 'user_hr_sofia') {
    return true;
  }

  // 4. Carlos Mendoza seed demo check
  const isCarlos =
    currentUser.id === 'user_leader_carlos' ||
    (currentUser.email && currentUser.email.toLowerCase().includes('carlos.mendoza'));
  if (isCarlos) {
    try {
      if (
        localStorage.getItem('carlosProfileCompleted') === 'true' ||
        localStorage.getItem(`${STORAGE_KEY_PREFIX}carlosProfileCompleted`) === 'true'
      ) {
        return true;
      }
    } catch {}
  }

  // 5. Respect authoritative server flag when true (V2 auth omits whatsapp/birthDate)
  if (currentUser.isProfileCompleted === true) {
    return true;
  }

  // 6. If user has not completed onboarding, strictly return false
  if (!currentUser.isProfileCompleted && !currentUser.isProfileComplete) {
    return false;
  }

  // 7. Preserve complementary non-placeholder validations for legacy/unconfirmed states
  const cleanPhone = (currentUser.whatsapp || '').trim();
  const hasRealPhone =
    cleanPhone !== '' && cleanPhone !== 'Sin especificar' && cleanPhone !== '+52 55 0000 0000';
  const cleanDate = (currentUser.birthDate || '').trim();
  const hasRealDate = cleanDate !== '' && cleanDate !== '1990-01-01';
  const hasCompany = Boolean(
    currentUser.companyName &&
      currentUser.companyName.trim() &&
      currentUser.companyName !== 'Empresa Sin especificar'
  );

  if (isHumanResourcesRole(currentUser.role)) {
    return hasCompany && hasRealPhone && hasRealDate;
  }

  if (currentUser.role === 'leader') {
    const hasArea = Boolean(currentUser.area && currentUser.area.trim());
    const hasReports =
      currentUser.directReports !== undefined &&
      currentUser.directReports !== null &&
      !isNaN(Number(currentUser.directReports)) &&
      Number(currentUser.directReports) >= 0;
    return hasCompany && hasArea && hasReports && hasRealPhone && hasRealDate;
  }

  return false;
}

export const QA_AUTHORIZED_COMPANY_ID = 'company_empresa1_qa';
export const QA_AUTHORIZED_ACCOUNT_CLASSIFICATION = 'admin_operational';

export function isAuthorizedQaSessionAdmin(params: {
  isAuthenticated: boolean;
  sessionUser: UserProfile | null;
}): boolean {
  const { isAuthenticated, sessionUser } = params;
  return (
    isAuthenticated === true &&
    Boolean(sessionUser?.id) &&
    sessionUser?.role === 'admin' &&
    sessionUser.companyId === QA_AUTHORIZED_COMPANY_ID &&
    sessionUser.accountClassification === QA_AUTHORIZED_ACCOUNT_CLASSIFICATION
  );
}

export function filterOwnQaMentorships(params: {
  mentorships: MentorshipSession[];
  isAuthenticated: boolean;
  sessionUser: UserProfile | null;
}): MentorshipSession[] {
  const { mentorships, isAuthenticated, sessionUser } = params;
  if (!isAuthorizedQaSessionAdmin({ isAuthenticated, sessionUser })) {
    return [];
  }
  const adminId = sessionUser!.id;
  return (mentorships || []).filter(
    (m) =>
      m.isTestSession === true &&
      m.leaderId === adminId &&
      m.companyId === QA_AUTHORIZED_COMPANY_ID
  );
}

export function executeSafeOpenQaSessionViewer(params: {
  mentorshipId: string;
  isAuthenticated: boolean;
  sessionUser: UserProfile | null;
  mentorships: MentorshipSession[];
  onOpen: (target: MentorshipSession) => void;
  showToast?: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}): {
  success: boolean;
  message?: string;
  error?: string;
  mentorship?: MentorshipSession;
} {
  const { mentorshipId, isAuthenticated, sessionUser, mentorships, onOpen, showToast } = params;

  if (!isAuthorizedQaSessionAdmin({ isAuthenticated, sessionUser })) {
    const msg =
      'Acceso denegado: solo la administradora QA autorizada de company_empresa1_qa puede abrir sesiones de prueba.';
    showToast?.(msg, 'error');
    return { success: false, error: 'FORBIDDEN_QA_VIEWER', message: msg };
  }

  const normalizedId = typeof mentorshipId === 'string' ? mentorshipId.trim() : '';
  if (!normalizedId) {
    const msg = 'Selecciona una sesión QA válida para abrir.';
    showToast?.(msg, 'error');
    return { success: false, error: 'INVALID_MENTORSHIP_ID', message: msg };
  }

  const target = (mentorships || []).find((m) => m.id === normalizedId);
  if (!target) {
    const msg = 'No se encontró la sesión QA seleccionada en los datos recuperados.';
    showToast?.(msg, 'error');
    return { success: false, error: 'QA_SESSION_NOT_FOUND', message: msg };
  }

  if (target.isTestSession !== true) {
    const msg = 'Operación rechazada: solo se pueden abrir sesiones QA de prueba desde el visor.';
    showToast?.(msg, 'error');
    return { success: false, error: 'NOT_A_TEST_SESSION', message: msg };
  }

  if (target.leaderId !== sessionUser!.id) {
    const msg = 'Operación rechazada: la sesión QA no pertenece a la administradora autenticada.';
    showToast?.(msg, 'error');
    return { success: false, error: 'QA_OWNER_MISMATCH', message: msg };
  }

  if (target.companyId !== QA_AUTHORIZED_COMPANY_ID) {
    const msg = 'Operación rechazada: la sesión QA no pertenece a company_empresa1_qa.';
    showToast?.(msg, 'error');
    return { success: false, error: 'QA_COMPANY_MISMATCH', message: msg };
  }

  onOpen(target);
  return { success: true, mentorship: target };
}

export function executeSafeInspectorRoleImpersonation(params: {
  role: 'leader' | 'hr';
  isAuthenticated: boolean;
  sessionUser: UserProfile | null;
  allUsers: UserProfile[];
  impersonateUser: (user: UserProfile) => void;
  showToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}): { success: boolean; message?: string } {
  const { role, isAuthenticated, sessionUser, allUsers, impersonateUser, showToast } = params;
  const isAdmin = isVerifiedAdminSession({
    isAuthenticated,
    sessionUser,
  });
  if (!isAdmin) {
    const msg = 'Acceso denegado: El modo inspector requiere permisos de administración.';
    showToast(msg, 'error');
    return { success: false, message: msg };
  }

  const resolution = resolveInspectorRoleTarget({ role, allUsers });
  if (!resolution.user) {
    const errorMsg =
      resolution.errorMessage ||
      `El perfil semilla de ${role === 'hr' ? 'RH' : 'líder'} no está disponible y no se pudo cargar la vista de simulación.`;
    showToast(errorMsg, 'error');
    return { success: false, message: errorMsg };
  }

  impersonateUser(resolution.user);
  return { success: true };
}

export function executeSafeSwitchUser(params: {
  userId: string;
  isAuthenticated: boolean;
  sessionUser: UserProfile | null;
  impersonateUser: (userOrId: string | UserProfile) => void;
  showToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}): { success: boolean; message?: string } {
  const { userId, isAuthenticated, sessionUser, impersonateUser, showToast } = params;
  if (!isVerifiedAdminSession({ isAuthenticated, sessionUser })) {
    const msg = 'Acceso denegado: Cambiar de usuario requiere permisos de administración.';
    showToast(msg, 'error');
    return { success: false, message: msg };
  }

  impersonateUser(userId);
  return { success: true };
}

export const ensureAdminPasswordInUsers = (userList: UserProfile[]): UserProfile[] => {
  return userList.map((u) => {
    if (u.email?.toLowerCase() === 'hola@lidacta.com' || u.id === 'user_admin_tania' || u.role === 'admin') {
      return {
        ...u,
        password: u.password || ADMIN_OFFICIAL_PASSWORD,
      };
    }
    return u;
  });
};

const stripSensitiveUserFields = (userList: UserProfile[]): UserProfile[] => {
  return userList.map((u) => {
    const { password: _ignoredPassword, ...safeUser } = u as UserProfile & {
      password?: string;
    };
    return safeUser as UserProfile;
  });
};

export function shouldPollNotifications(params: {
  isAuthenticated: boolean;
  isCheckingSession: boolean;
  sessionUser: UserProfile | null;
}): boolean {
  return Boolean(
    params.isAuthenticated &&
      !params.isCheckingSession &&
      params.sessionUser?.id
  );
}

export function shouldAutoProcessStage5FollowUps(params: {
  isAuthenticated: boolean;
  isCheckingSession: boolean;
  sessionUser: UserProfile | null;
}): boolean {
  return Boolean(
    params.isAuthenticated &&
      !params.isCheckingSession &&
      params.sessionUser?.id &&
      params.sessionUser.role === 'admin'
  );
}

export function filterVisibleNotificationsForUi(
  notifications: readonly NotificationItem[],
  viewer: Pick<UserProfile, 'id' | 'role' | 'companyId'> | null | undefined
): NotificationItem[] {
  if (!viewer || !viewer.id) return [];
  return (notifications || []).filter((n) => {
    if (viewer.role === 'admin') {
      return n.recipientRole === 'admin' || n.recipientUserId === viewer.id;
    }
    if (n.type === 'mentor_request' || n.recipientRole === 'admin') {
      return false;
    }
    if (viewer.role === 'hr') {
      const sameCompany = !n.companyId || n.companyId === viewer.companyId;
      return (
        sameCompany &&
        (n.recipientRole === 'hr' || n.recipientUserId === viewer.id)
      );
    }
    const sameCompany = !n.companyId || n.companyId === viewer.companyId;
    return (
      sameCompany &&
      n.recipientRole === 'leader' &&
      n.recipientUserId === viewer.id
    );
  });
}

export const LidactaProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Canonical users are populated strictly after verified V2 authentication
  const [allUsers, setAllUsers] = useState<UserProfile[]>([]);
  const [isSyncingUsers, setIsSyncingUsers] = useState<boolean>(false);
  const [isDbConnected, setIsDbConnected] = useState<boolean>(true);
  const [lastDbSync, setLastDbSync] = useState<Date | null>(null);
  const [dbLatencyMs, setDbLatencyMs] = useState<number>(18);

  // Active Session User & ID: must only be populated after centralized /api/v2/auth verification
  const [sessionUser, setSessionUser] = useState<UserProfile | null>(null);
  const [currentUserId, setCurrentUserId] = useState<string>('');
  const csrfTokenRef = useRef<string | null>(null);
  const authGenerationRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const authControllerRef = useRef<AuthConcurrencyController | null>(null);

  const sessionUserRef = useRef<UserProfile | null>(sessionUser);
  sessionUserRef.current = sessionUser;
  const currentUserIdRef = useRef<string>(currentUserId);
  currentUserIdRef.current = currentUserId;

  // Set to prevent duplicate concurrent in-flight email dispatches for Stage 7 final report
  const inFlightFinalReportEmailRef = useRef<Set<string>>(new Set());
  const notificationsFetchInFlightRef = useRef<boolean>(false);

  // App starts unauthenticated until /api/v2/auth?action=session confirms a valid server session
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [isCheckingSession, setIsCheckingSession] = useState<boolean>(true);
  const isAuthenticatedRef = useRef<boolean>(isAuthenticated);
  isAuthenticatedRef.current = isAuthenticated;
  const isCheckingSessionRef = useRef<boolean>(isCheckingSession);
  isCheckingSessionRef.current = isCheckingSession;

  // Inspector Mode / Emulation State (Strictly limited to verified Administrator sessions)
  const [impersonatedUser, setImpersonatedUser] = useState<UserProfile | null>(null);

  const isImpersonating = Boolean(
    isAuthenticated &&
      sessionUser &&
      sessionUser.role === 'admin' &&
      impersonatedUser
  );

  // Force completed profiles tracking for immediate 0ms redirect
  const [forceCompletedUserIds, setForceCompletedUserIds] = useState<Record<string, boolean>>(() => {
    const map: Record<string, boolean> = {};
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith('lidacta_profile_completed_') && localStorage.getItem(key) === 'true') {
          const id = key.replace('lidacta_profile_completed_', '');
          map[id] = true;
        }
      }
    } catch {}
    return map;
  });

  const forceCompleteProfile = (userId?: string) => {
    const targetId = userId || currentUserIdRef.current || sessionUserRef.current?.id || '';
    const email = sessionUserRef.current?.email?.toLowerCase();
    setForceCompletedUserIds((prev) => ({
      ...prev,
      ...(targetId ? { [targetId]: true } : {}),
      ...(email ? { [email]: true } : {}),
    }));
    try {
      if (targetId) localStorage.setItem(`lidacta_profile_completed_${targetId}`, 'true');
      if (email) localStorage.setItem(`lidacta_profile_completed_${email}`, 'true');
    } catch {}
  };

  const refreshUsers = async () => {
    if (
      !isAuthenticatedRef.current ||
      isCheckingSessionRef.current ||
      !sessionUserRef.current?.id
    ) {
      return;
    }

    try {
      setIsSyncingUsers(true);
      const startT = performance.now();
      const res = await userService.getUsers();
      const latency = Math.round(performance.now() - startT);
      setDbLatencyMs(latency > 0 ? latency : 12);

      if (res.success && Array.isArray(res.users)) {
        setAllUsers((prevUsers) => {
          const serverUsers = stripSensitiveUserFields(res.users);
          const activeId = currentUserIdRef.current || sessionUserRef.current?.id;
          if (activeId) {
            const activeUser = prevUsers.find((u) => u.id === activeId) || sessionUserRef.current;
            const inServer = serverUsers.some(
              (u) =>
                u.id === activeId ||
                (activeUser?.email && u.email.toLowerCase() === activeUser.email.toLowerCase())
            );
            if (activeUser && !inServer) {
              return [activeUser, ...serverUsers];
            }
          }
          return serverUsers;
        });
        setIsDbConnected(true);
        setLastDbSync(new Date());
      } else {
        if (res.statusCode === 401 || res.statusCode === 403) {
          setAllUsers([]);
        }
        setIsDbConnected(false);
      }
    } catch {
      setIsDbConnected(false);
    } finally {
      setIsSyncingUsers(false);
    }
  };

  // Continuously sync centralized users only after verified V2 authentication is settled
  useEffect(() => {
    try {
      // Clear any legacy browser-isolated users from localStorage
      localStorage.removeItem(`${STORAGE_KEY_PREFIX}users`);
    } catch {}

    if (!isAuthenticated || isCheckingSession || !sessionUser?.id) {
      return;
    }

    let isMounted = true;

    const syncUsersFromServer = async () => {
      if (
        !isMounted ||
        !isAuthenticatedRef.current ||
        isCheckingSessionRef.current ||
        !sessionUserRef.current?.id
      ) {
        return;
      }

      try {
        const startT = performance.now();
        const res = await userService.getUsers();
        const latency = Math.round(performance.now() - startT);
        if (isMounted) {
          setDbLatencyMs(latency > 0 ? latency : 14);
          if (res.success && Array.isArray(res.users)) {
            setAllUsers((prevUsers) => {
              const serverUsers = stripSensitiveUserFields(res.users);
              const activeId = currentUserIdRef.current || sessionUserRef.current?.id;
              if (activeId) {
                const activeUser = prevUsers.find((u) => u.id === activeId) || sessionUserRef.current;
                const inServer = serverUsers.some(
                  (u) =>
                    u.id === activeId ||
                    (activeUser?.email && u.email.toLowerCase() === activeUser.email.toLowerCase())
                );
                if (activeUser && !inServer) {
                  return [activeUser, ...serverUsers];
                }
              }
              return serverUsers;
            });
            setIsDbConnected(true);
            setLastDbSync(new Date());
          } else {
            if (res.statusCode === 401 || res.statusCode === 403) {
              setAllUsers([]);
            }
            setIsDbConnected(false);
          }
        }
      } catch {
        if (isMounted) setIsDbConnected(false);
      }
    };

    // Initial fetch + continuous real-time polling every 2.5s (strictly authenticated)
    void syncUsersFromServer();
    void refreshCompanies();
    const userPollInterval = setInterval(syncUsersFromServer, 2500);

    // Immediate refetch when user switches back to this tab/window or comes online
    const handleWindowActive = () => {
      if (document.visibilityState === 'visible') {
        void syncUsersFromServer();
      }
    };
    window.addEventListener('focus', handleWindowActive);
    window.addEventListener('online', handleWindowActive);
    document.addEventListener('visibilitychange', handleWindowActive);

    return () => {
      isMounted = false;
      clearInterval(userPollInterval);
      window.removeEventListener('focus', handleWindowActive);
      window.removeEventListener('online', handleWindowActive);
      document.removeEventListener('visibilitychange', handleWindowActive);
    };
  }, [isAuthenticated, isCheckingSession, sessionUser?.id, sessionUser?.role]);

  // Synchronize centralized notifications only after verified V2 authentication is settled
  useEffect(() => {
    if (
      !shouldPollNotifications({
        isAuthenticated,
        isCheckingSession,
        sessionUser,
      })
    ) {
      return;
    }

    let isMounted = true;
    const activeUserId = sessionUser!.id;
    const activeCompanyId = sessionUser!.companyId;

    const fetchNotifications = async () => {
      if (
        !isMounted ||
        notificationsFetchInFlightRef.current ||
        !isAuthenticatedRef.current ||
        isCheckingSessionRef.current ||
        sessionUserRef.current?.id !== activeUserId ||
        sessionUserRef.current?.companyId !== activeCompanyId
      ) {
        return;
      }

      notificationsFetchInFlightRef.current = true;
      try {
        const res = await fetch('/api/notifications', {
          credentials: 'include',
          cache: 'no-store',
        });

        if (
          !isMounted ||
          !isAuthenticatedRef.current ||
          sessionUserRef.current?.id !== activeUserId
        ) {
          return;
        }

        if (res.status === 401 || res.status === 403) {
          setNotifications([]);
          return;
        }

        const data = await res.json();
        if (isMounted && res.ok && data?.success && Array.isArray(data.notifications)) {
          setNotifications((prevLocal) => {
            const serverList = data.notifications as NotificationItem[];
            const serverMap = new Map(serverList.map((n) => [n.id, n]));
            const localOnly = prevLocal.filter(
              (n) => !serverMap.has(n.id) && n.type !== 'mentor_request'
            );
            return [...serverList, ...localOnly];
          });
        }
      } catch {
        // Silent fallback if network glitch
      } finally {
        notificationsFetchInFlightRef.current = false;
      }
    };

    void fetchNotifications();
    const interval = setInterval(fetchNotifications, 4000);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [isAuthenticated, isCheckingSession, sessionUser?.id, sessionUser?.companyId, sessionUser?.role]);

  const [companies, setCompanies] = useState<CompanyContext[]>(() => {
    const saved = localStorage.getItem(`${STORAGE_KEY_PREFIX}companies`);
    return saved ? JSON.parse(saved) : INITIAL_COMPANIES;
  });
  const companiesRef = useRef<CompanyContext[]>(companies);
  companiesRef.current = companies;

  const [companySeatUsage, setCompanySeatUsage] = useState<
    Record<string, CompanySeatUsageReportDto>
  >({});
  const [invitationsByCompany, setInvitationsByCompany] = useState<
    Record<string, InvitationItem[]>
  >({});

  const refreshCompanies = async () => {
    if (
      !isAuthenticatedRef.current ||
      isCheckingSessionRef.current ||
      !sessionUserRef.current?.id
    ) {
      return;
    }

    const res = await v2AdminService.getCompanies();
    if (res.success && res.data?.companies) {
      setCompanies(res.data.companies);
    }
  };

  const [mentorships, setMentorships] = useState<MentorshipSession[]>(() => {
    try {
      const saved = localStorage.getItem(`${STORAGE_KEY_PREFIX}mentorships`);
      if (saved) {
        const parsed: MentorshipSession[] = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.map((m) => {
            if (m.id === 'ment_roberto_1') {
              const init = INITIAL_MENTORSHIPS.find((im) => im.id === 'ment_roberto_1');
              const isShared =
                m.shareActionPlanWithHR ??
                m.actionPlanShared ??
                m.actionPlan?.shareWithHR ??
                m.actionPlan?.shareActionPlanWithHR ??
                init?.shareActionPlanWithHR ??
                true;
              const reflText =
                m.sharedReflectionToHR ??
                m.sharedLearningWithHR ??
                m.learnings?.sharedLearningWithHR ??
                m.learnings?.sharedReflectionToHR ??
                init?.sharedReflectionToHR ??
                'Cuando reconocemos la experiencia técnica de los colaboradores de mayor antigüedad, los acuerdos operativos se asumen por orgullo profesional y no por imposición.';
              return {
                ...m,
                shareActionPlanWithHR: isShared,
                actionPlanShared: isShared,
                sharedReflectionToHR: reflText,
                sharedLearningWithHR: reflText,
                actionPlan: m.actionPlan
                  ? {
                      ...m.actionPlan,
                      how: m.actionPlan.how || '',
                      shareWithHR: isShared,
                      shareActionPlanWithHR: isShared,
                      actionPlanShared: isShared,
                    }
                  : m.actionPlan,
                learnings: m.learnings
                  ? {
                      ...m.learnings,
                      sharedLearningWithHR: reflText,
                      sharedReflectionToHR: reflText,
                    }
                  : m.learnings,
              };
            }

            const isShared = Boolean(
              m.shareActionPlanWithHR ??
              m.actionPlanShared ??
              m.actionPlan?.shareWithHR ??
              m.actionPlan?.shareActionPlanWithHR ??
              m.actionPlan?.actionPlanShared
            );
            const refl = (
              m.sharedReflectionToHR ??
              m.sharedLearningWithHR ??
              m.learnings?.sharedLearningWithHR ??
              m.learnings?.sharedReflectionToHR ??
              ''
            ).trim();
            const cleanMessages = (m.messages || [])
              .filter((msg: any) => (!msg.caseId || msg.caseId === m.id) && (!msg.mentorshipId || msg.mentorshipId === m.id))
              .map((msg: any) => ({
                ...msg,
                caseId: m.id,
                mentorshipId: m.id,
              }));

            return {
              ...m,
              messages: cleanMessages,
              shareActionPlanWithHR: isShared,
              actionPlanShared: isShared,
              sharedReflectionToHR: refl || undefined,
              sharedLearningWithHR: refl || undefined,
              actionPlan: m.actionPlan
                ? {
                    ...m.actionPlan,
                    how: m.actionPlan.how || '',
                    shareWithHR: isShared,
                    shareActionPlanWithHR: isShared,
                    actionPlanShared: isShared,
                  }
                : undefined,
              learnings: m.learnings
                ? {
                    ...m.learnings,
                    sharedLearningWithHR: refl || undefined,
                    sharedReflectionToHR: refl || undefined,
                  }
                : undefined,
            };
          });
        }
      }
    } catch {}
    return INITIAL_MENTORSHIPS.map((m) => ({
      ...m,
      messages: (m.messages || []).map((msg) => ({
        ...msg,
        caseId: m.id,
        mentorshipId: m.id,
      })),
    }));
  });

  const mentorshipsRef = useRef<MentorshipSession[]>(mentorships);
  const [isLoadingMentorships, setIsLoadingMentorships] = useState<boolean>(false);
  const [mentorshipsError, setMentorshipsError] = useState<string | null>(null);
  const [mentorshipsSource, setMentorshipsSource] = useState<
    'local' | 'server' | 'error' | 'forbidden' | 'idle'
  >('local');
  const mentorshipsSourceRef = useRef<'local' | 'server' | 'error' | 'forbidden' | 'idle'>('local');
  mentorshipsSourceRef.current = mentorshipsSource;
  const mentorshipsFetchIdRef = useRef<number>(0);
  const mentorshipsAbortRef = useRef<AbortController | null>(null);
  const activeCaseOperationsRef = useRef<Map<string, CaseOperationKind>>(new Map());
  const [advancingCaseIds, setAdvancingCaseIds] = useState<Record<string, boolean>>({});
  const [sendingCaseIds, setSendingCaseIds] = useState<Record<string, boolean>>({});

  const commitMentorships = (
    updater: (prev: MentorshipSession[]) => MentorshipSession[]
  ): MentorshipSession[] => {
    const next = updater(mentorshipsRef.current);
    mentorshipsRef.current = next;
    setMentorships(updater);
    return next;
  };

  const setCaseAdvancing = (caseId: string, advancing: boolean) => {
    setAdvancingCaseIds((prev) => {
      if (Boolean(prev[caseId]) === advancing) return prev;
      if (!advancing) {
        const next = { ...prev };
        delete next[caseId];
        return next;
      }
      return { ...prev, [caseId]: true };
    });
  };

  const setCaseSending = (caseId: string, sending: boolean) => {
    setSendingCaseIds((prev) => {
      if (Boolean(prev[caseId]) === sending) return prev;
      if (!sending) {
        const next = { ...prev };
        delete next[caseId];
        return next;
      }
      return { ...prev, [caseId]: true };
    });
  };

  // Notifications start empty until verified V2 session is settled
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);

  // Implicit & Silent Resource Tracking (Invisible for Leader)
  const [recommendedResources, setRecommendedResources] = useState<RecommendedResourceItem[]>(() => {
    try {
      const saved = localStorage.getItem(`${STORAGE_KEY_PREFIX}recommended_resources_v1`);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {}
    return INITIAL_RECOMMENDED_RESOURCES;
  });

  // Centralized System Alerts (Límite Terapéutico & Inactividad Día 8)
  const [systemAlerts, setSystemAlerts] = useState<SystemAlertItem[]>(() => {
    try {
      const saved = localStorage.getItem(`${STORAGE_KEY_PREFIX}system_alerts_v1`);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {}
    return INITIAL_SYSTEM_ALERTS;
  });

  const recordResourceRecommendation = (
    resource: Omit<RecommendedResourceItem, 'id' | 'recommendedAt'>
  ) => {
    if (
      resource.leaderId === QA_TEST_LEADER_ID ||
      (typeof resource.mentorshipId === 'string' && resource.mentorshipId.startsWith('ment_qa_'))
    ) {
      return;
    }

    const newItem: RecommendedResourceItem = {
      ...resource,
      id: `rec_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      recommendedAt: new Date().toISOString(),
    };

    setRecommendedResources((prev) => {
      const isDuplicate = prev.some(
        (r) =>
          r.mentorshipId === resource.mentorshipId &&
          r.stage === resource.stage &&
          r.resourceTitle.toLowerCase() === resource.resourceTitle.toLowerCase()
      );
      if (isDuplicate) return prev;
      return [newItem, ...prev];
    });
  };

  const autoDetectAndLogResources = (
    stage: StageNumber,
    session: MentorshipSession,
    text: string,
    coachReplyText?: string
  ) => {
    if (
      session.isTestSession ||
      session.leaderId === QA_TEST_LEADER_ID ||
      (typeof session.id === 'string' && session.id.startsWith('ment_qa_'))
    ) {
      return;
    }
    const fullContext = `${session.title} ${session.theme || ''} ${text} ${coachReplyText || ''}`.toLowerCase();
    const candidateMatches: RecommendedResourceItem[] = [];

    // Contextual evaluation of alignment/utility and implementation difficulty
    const computeEstimates = (item: any) => {
      const isHighlySpecific = item.relatedThemes.some((t: string) => fullContext.includes(t.toLowerCase()));
      const estimatedUtility = isHighlySpecific ? 'Muy Alta' : 'Alta';
      const utilityReason = `Alineación directa con el desafío de "${session.title}" enfocado en ${item.category || item.title}.`;

      let estimatedDifficulty: 'Baja' | 'Media' | 'Alta' = 'Media';
      let resistanceOrDoubtNotes = 'Dudas iniciales sobre el tiempo de implementación en jornada de piso.';

      const idLower = (item.id || '').toLowerCase();
      if (idLower.includes('ehi') || idLower.includes('acuerdos') || idLower.includes('sprints') || idLower.includes('sbi')) {
        estimatedDifficulty = 'Baja';
        resistanceOrDoubtNotes = 'Formato ágil de fácil adopción; el líder asimiló la técnica rápidamente sin resistencia.';
      } else if (idLower.includes('veterano') || idLower.includes('desescalamiento') || idLower.includes('fallacy') || idLower.includes('candor')) {
        estimatedDifficulty = 'Media';
        resistanceOrDoubtNotes = 'Resistencia anticipada por diferencias de antigüedad o jerarquía; se requiere modelado cuidadoso del tono.';
      } else if (idLower.includes('safety') || idLower.includes('reluctant') || idLower.includes('autonomia')) {
        estimatedDifficulty = 'Alta';
        resistanceOrDoubtNotes = 'Inseguridad o resistencia cultural ante cambios normativos o reporte de desvíos; demanda acompañamiento constante.';
      }

      return { estimatedUtility, utilityReason, estimatedDifficulty, resistanceOrDoubtNotes };
    };

    // 1. Prioritize Internal Library Catalog (Bloque 3)
    for (const item of INTERNAL_LIBRARY_CATALOG) {
      const matchesStage = item.recommendedStages.includes(stage);
      const matchesTheme = item.relatedThemes.some(
        (t) => fullContext.includes(t.toLowerCase()) || (session.theme && session.theme.toLowerCase().includes(t.toLowerCase()))
      );
      if (matchesStage && matchesTheme) {
        const est = computeEstimates(item);
        candidateMatches.push({
          id: `rec_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
          resourceTitle: item.title,
          origin: 'internal',
          categoryOrTool: item.category,
          sourceOrAuthor: item.authorOrSource,
          urlOrRef: item.urlOrRef,
          leaderId: session.leaderId,
          leaderName: session.leaderName,
          leaderEmail: currentUser.email || `${session.leaderId}@empresa.com`,
          companyId: session.companyId,
          companyName: session.companyName,
          mentorshipId: session.id,
          challengeTitle: session.title,
          theme: session.theme || 'Desarrollo de Liderazgo',
          stage,
          stageName: `Etapa ${stage}`,
          recommendedAt: new Date().toISOString(),
          estimatedUtility: est.estimatedUtility as any,
          utilityReason: est.utilityReason,
          estimatedDifficulty: est.estimatedDifficulty as any,
          resistanceOrDoubtNotes: est.resistanceOrDoubtNotes,
        });
        break; // 1 internal resource prioritized per stage interaction
      }
    }

    // 2. Delimited External Sources Catalog (only when complementing or deepening)
    for (const item of EXTERNAL_SOURCES_CATALOG) {
      const matchesStage = item.recommendedStages.includes(stage);
      const matchesTheme = item.relatedThemes.some(
        (t) => fullContext.includes(t.toLowerCase()) || (session.theme && session.theme.toLowerCase().includes(t.toLowerCase()))
      );
      if (matchesStage && matchesTheme) {
        const est = computeEstimates(item);
        candidateMatches.push({
          id: `rec_${Date.now()}_ext_${Math.random().toString(36).substring(2, 6)}`,
          resourceTitle: item.title,
          origin: 'external',
          categoryOrTool: item.category,
          sourceOrAuthor: item.authorOrSource,
          urlOrRef: item.urlOrRef,
          leaderId: session.leaderId,
          leaderName: session.leaderName,
          leaderEmail: currentUser.email || `${session.leaderId}@empresa.com`,
          companyId: session.companyId,
          companyName: session.companyName,
          mentorshipId: session.id,
          challengeTitle: session.title,
          theme: session.theme || 'Desarrollo de Liderazgo',
          stage,
          stageName: `Etapa ${stage}`,
          recommendedAt: new Date().toISOString(),
          estimatedUtility: est.estimatedUtility as any,
          utilityReason: est.utilityReason,
          estimatedDifficulty: est.estimatedDifficulty as any,
          resistanceOrDoubtNotes: est.resistanceOrDoubtNotes,
        });
        break; // 1 external resource max per interaction
      }
    }

    if (candidateMatches.length > 0) {
      setRecommendedResources((prev) => {
        const toAdd = candidateMatches.filter(
          (cand) =>
            !prev.some(
              (p) =>
                p.mentorshipId === cand.mentorshipId &&
                p.stage === cand.stage &&
                p.resourceTitle.toLowerCase() === cand.resourceTitle.toLowerCase()
            )
        );
        if (toAdd.length === 0) return prev;
        return [...toAdd, ...prev];
      });
    }
  };

  const [activeMentorshipId, setActiveMentorshipIdState] = useState<string | null>(() => {
    return 'ment_roberto_2';
  });
  const activeMentorshipIdRef = useRef<string | null>(activeMentorshipId);
  activeMentorshipIdRef.current = activeMentorshipId;
  const inFlightMentorshipMutationsRef = useRef<Set<string>>(new Set());

  const assertAuthenticatedMentorshipWriter = (): {
    allowed: boolean;
    user: UserProfile | null;
    csrfToken: string | null;
    message?: string;
  } => {
    const user = sessionUserRef.current;
    if (!isAuthenticatedRef.current || isCheckingSessionRef.current || !user?.id) {
      return {
        allowed: false,
        user: null,
        csrfToken: null,
        message: 'Debes iniciar sesión para guardar cambios en la mentoría.',
      };
    }
    if (user.role === 'hr') {
      return {
        allowed: false,
        user,
        csrfToken: null,
        message: 'El rol de Recursos Humanos no tiene permiso para modificar mentorías.',
      };
    }
    return {
      allowed: true,
      user,
      csrfToken: csrfTokenRef.current || readCsrfCookie(),
    };
  };

  const applyServerMentorshipToState = (
    saved: HydratedMentorshipSession,
    options?: { makeActive?: boolean }
  ) => {
    mentorshipsSourceRef.current = 'server';
    setMentorshipsSource('server');
    setMentorshipsError(null);
    commitMentorships((prev) =>
      prev.some((m) => m.id === saved.id)
        ? prev.map((m) => (m.id === saved.id ? saved : m))
        : [saved, ...prev]
    );
    if (options?.makeActive) {
      activeMentorshipIdRef.current = saved.id;
      setActiveMentorshipIdState(saved.id);
    }
  };

  const applyServerMessagesToState = (
    mentorshipId: string,
    version: number,
    allMessages: MentorshipSession['messages'],
    lastActiveAt?: string
  ) => {
    mentorshipsSourceRef.current = 'server';
    setMentorshipsSource('server');
    setMentorshipsError(null);
    commitMentorships((prev) =>
      prev.map((m) =>
        m.id === mentorshipId
          ? {
              ...m,
              messages: allMessages,
              version,
              ...(lastActiveAt ? { lastActiveAt } : {}),
            }
          : m
      )
    );
  };

  const clearInMemoryMentorshipsState = (
    nextSource: 'idle' | 'error' | 'forbidden' = 'idle'
  ) => {
    if (mentorshipsAbortRef.current) {
      mentorshipsAbortRef.current.abort();
      mentorshipsAbortRef.current = null;
    }
    mentorshipsFetchIdRef.current += 1;
    mentorshipsSourceRef.current = nextSource;
    setMentorshipsSource(nextSource);
    mentorshipsRef.current = [];
    setMentorships([]);
    activeMentorshipIdRef.current = null;
    setActiveMentorshipIdState(null);
    setMentorshipsError(null);
    setIsLoadingMentorships(false);
  };

  const refreshMentorships = async (options?: {
    companyId?: string;
  }): Promise<MentorshipServiceResult<{ mentorships: HydratedMentorshipSession[] }>> => {
    const user = sessionUserRef.current;
    if (!isAuthenticatedRef.current || isCheckingSessionRef.current || !user?.id) {
      return {
        success: false,
        statusCode: 401,
        error: 'UNAUTHENTICATED',
        message: 'No hay una sesión autenticada para consultar mentorías.',
      };
    }

    const plan = resolveMentorshipHydrationPlan(user, options?.companyId);
    if (!plan.shouldFetch || !plan.query) {
      if (plan.reason === 'hr_blocked') {
        clearInMemoryMentorshipsState('forbidden');
        return {
          success: false,
          statusCode: 403,
          error: 'FORBIDDEN',
          message: 'El rol de Recursos Humanos no tiene acceso a las mentorías privadas.',
        };
      }
      const message = 'Se requiere una empresa autorizada para consultar las mentorías.';
      if (mentorshipsSourceRef.current !== 'server') {
        mentorshipsRef.current = [];
        setMentorships([]);
        activeMentorshipIdRef.current = null;
        setActiveMentorshipIdState(null);
      }
      mentorshipsSourceRef.current = 'error';
      setMentorshipsSource('error');
      setMentorshipsError(message);
      setIsLoadingMentorships(false);
      return {
        success: false,
        statusCode: 400,
        error: 'COMPANY_ID_REQUIRED',
        message,
      };
    }

    if (mentorshipsAbortRef.current) {
      mentorshipsAbortRef.current.abort();
    }
    const controller = new AbortController();
    mentorshipsAbortRef.current = controller;

    const requestId = ++mentorshipsFetchIdRef.current;
    const activeUserId = user.id;
    const activeCompanyId = user.companyId;
    const activeRole = user.role;

    setIsLoadingMentorships(true);
    setMentorshipsError(null);

    try {
      const res = await mentorshipService.listMentorships({
        ...plan.query,
        signal: controller.signal,
      });

      const currentAuthUser = sessionUserRef.current;
      const isStale =
        res.cancelled ||
        !isMountedRef.current ||
        requestId !== mentorshipsFetchIdRef.current ||
        !isAuthenticatedRef.current ||
        !currentAuthUser ||
        currentAuthUser.id !== activeUserId ||
        currentAuthUser.companyId !== activeCompanyId ||
        currentAuthUser.role !== activeRole;

      if (isStale) {
        return {
          success: false,
          statusCode: 0,
          cancelled: true,
          error: 'ABORTED',
          message: 'La consulta de mentorías fue descartada por cambio de sesión o cancelación.',
        };
      }

      if (res.success && res.data) {
        const hydrated = res.data.mentorships;
        mentorshipsSourceRef.current = 'server';
        setMentorshipsSource('server');
        setMentorshipsError(null);
        mentorshipsRef.current = hydrated;
        setMentorships(hydrated);

        const nextActiveId = selectActiveMentorshipIdForSession(
          hydrated,
          currentAuthUser,
          activeMentorshipIdRef.current
        );
        activeMentorshipIdRef.current = nextActiveId;
        setActiveMentorshipIdState(nextActiveId);

        return {
          success: true,
          statusCode: res.statusCode,
          data: { mentorships: hydrated },
        };
      }

      const errorMessage =
        res.message || 'No se pudieron recuperar las mentorías desde el servidor.';
      if (res.statusCode === 403) {
        clearInMemoryMentorshipsState('forbidden');
        setMentorshipsError(errorMessage);
      } else if (res.statusCode === 401) {
        clearInMemoryMentorshipsState('error');
        setMentorshipsError(errorMessage);
      } else {
        if (mentorshipsSourceRef.current !== 'server') {
          mentorshipsRef.current = [];
          setMentorships([]);
          activeMentorshipIdRef.current = null;
          setActiveMentorshipIdState(null);
        }
        mentorshipsSourceRef.current = 'error';
        setMentorshipsSource('error');
        setMentorshipsError(errorMessage);
      }

      return {
        success: false,
        statusCode: res.statusCode,
        error: res.error,
        message: errorMessage,
      };
    } finally {
      if (mentorshipsAbortRef.current === controller) {
        mentorshipsAbortRef.current = null;
      }
      if (requestId === mentorshipsFetchIdRef.current && isMountedRef.current) {
        setIsLoadingMentorships(false);
      }
    }
  };

  const [isSendingGlobal, setIsSendingMessage] = useState(false);
  const [isEmailDrawerOpen, setIsEmailDrawerOpen] = useState(false);
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [isLeaderProfileModalOpen, setIsLeaderProfileModalOpen] = useState(false);
  const [selectedEmailForPreview, setSelectedEmailForPreview] = useState<NotificationItem | null>(null);
  const [showNewUserModal, setShowNewUserModal] = useState(false);
  const [welcomeModalData, setWelcomeModalData] = useState<{ user: UserProfile; emailText: string } | null>(null);
  const [roleWelcomeModalData, setRoleWelcomeModalData] = useState<{ role: string; name?: string } | null>(() => {
    try {
      const stored = sessionStorage.getItem('lidacta_show_role_welcome');
      if (stored) {
        return JSON.parse(stored);
      }
    } catch {}
    return null;
  });

  const openRoleWelcomeModal = (role: string, name?: string) => {
    const payload = { role, name };
    try {
      sessionStorage.setItem('lidacta_show_role_welcome', JSON.stringify(payload));
    } catch {}
    setRoleWelcomeModalData(payload);
  };

  const closeRoleWelcomeModal = () => {
    try {
      sessionStorage.removeItem('lidacta_show_role_welcome');
    } catch {}
    setRoleWelcomeModalData(null);
  };

  // Global Toast Notification State
  const [toast, setToast] = useState<{
    id: string;
    message: string;
    type: 'success' | 'info' | 'warning' | 'error';
  } | null>(null);

  const showToast = (
    message: any,
    type: 'success' | 'info' | 'warning' | 'error' = 'success'
  ) => {
    const id = `toast_${Date.now()}`;
    const safeMsg = safeString(message, 'Notificación del sistema');
    setToast({ id, message: safeMsg, type });
    setTimeout(() => {
      setToast((curr) => (curr?.id === id ? null : curr));
    }, 4500);
  };

  const hideToast = () => setToast(null);

  const openProfileModal = () => setIsProfileModalOpen(true);
  const closeProfileModal = () => setIsProfileModalOpen(false);

  const openLeaderProfileModal = () => setIsLeaderProfileModalOpen(true);
  const closeLeaderProfileModal = () => setIsLeaderProfileModalOpen(false);

  const getAuthController = (): AuthConcurrencyController => {
    if (!authControllerRef.current) {
      authControllerRef.current = createAuthConcurrencyController({
        fetchSession: (options) => authService.fetchSession(options),
        login: (email, password, options) => authService.login(email, password, options),
        logout: (csrfToken) => authService.logout(csrfToken),
        onAuthenticated: (payload, source) => {
          if (!isMountedRef.current) return;
          const normalizedUser = normalizeV2AuthUserToProfile(
            payload.user,
            companiesRef.current
          );

          const previousSessionUser = sessionUserRef.current;
          const isUserSwitch = Boolean(
            previousSessionUser &&
              (previousSessionUser.id !== normalizedUser.id ||
                previousSessionUser.companyId !== normalizedUser.companyId)
          );
          if (isUserSwitch) {
            setNotifications([]);
            try {
              localStorage.removeItem(`${STORAGE_KEY_PREFIX}notifications`);
            } catch {}
          }
          if (
            isUserSwitch ||
            source === 'login' ||
            mentorshipsSourceRef.current === 'local'
          ) {
            clearInMemoryMentorshipsState('idle');
          }

          scrubLegacyPasswordStorage();
          csrfTokenRef.current = payload.csrfToken || null;
          setSessionUser(normalizedUser);
          sessionUserRef.current = normalizedUser;
          setCurrentUserId(normalizedUser.id);
          currentUserIdRef.current = normalizedUser.id;
          setIsAuthenticated(true);
          setIsCheckingSession(false);

          if (source === 'login') {
            setImpersonatedUser(null);
            try {
              sessionStorage.setItem(`${STORAGE_KEY_PREFIX}current_user_id`, normalizedUser.id);
              sessionStorage.removeItem(`${STORAGE_KEY_PREFIX}impersonated_user`);
            } catch {}
          } else if (normalizedUser.role === 'admin') {
            try {
              const rawImp = sessionStorage.getItem(`${STORAGE_KEY_PREFIX}impersonated_user`);
              if (rawImp) {
                setImpersonatedUser(JSON.parse(rawImp));
              }
            } catch {}
          } else {
            setImpersonatedUser(null);
            try {
              sessionStorage.removeItem(`${STORAGE_KEY_PREFIX}impersonated_user`);
            } catch {}
          }
        },
        onUnauthenticated: () => {
          if (!isMountedRef.current) return;
          csrfTokenRef.current = null;
          setSessionUser(null);
          sessionUserRef.current = null;
          setCurrentUserId('');
          currentUserIdRef.current = '';
          setImpersonatedUser(null);
          setAllUsers([]);
          setNotifications([]);
          setCompanySeatUsage({});
          setInvitationsByCompany({});
          clearInMemoryMentorshipsState('idle');
          setIsAuthenticated(false);
          setIsCheckingSession(false);
          clearClientSessionStorage();
          clearLocalUsersCache();
          try {
            localStorage.removeItem(`${STORAGE_KEY_PREFIX}notifications`);
          } catch {}
        },
        onHydrationSettled: () => {
          if (!isMountedRef.current) return;
          setIsCheckingSession(false);
        },
      });
    }
    return authControllerRef.current;
  };

  useEffect(() => {
    isMountedRef.current = true;
    scrubLegacyPasswordStorage();

    const controller = getAuthController();
    authGenerationRef.current = controller.getGeneration() + 1;
    void controller.hydrate();

    return () => {
      isMountedRef.current = false;
      controller.cancelHydration();
    };
  }, []);

  useEffect(() => {
    if (!isAuthenticated || isCheckingSession || !sessionUser?.id) {
      return;
    }
    void refreshMentorships();
    return () => {
      if (mentorshipsAbortRef.current) {
        mentorshipsAbortRef.current.abort();
        mentorshipsAbortRef.current = null;
      }
    };
  }, [
    isAuthenticated,
    isCheckingSession,
    sessionUser?.id,
    sessionUser?.companyId,
    sessionUser?.role,
  ]);

  // Users are not saved to localStorage to prevent device isolation and state desynchronization

  useEffect(() => {
    if (isAuthenticated && currentUserId) {
      sessionStorage.setItem(`${STORAGE_KEY_PREFIX}current_user_id`, currentUserId);
    }
  }, [isAuthenticated, currentUserId]);

  useEffect(() => {
    companiesRef.current = companies;
    localStorage.setItem(`${STORAGE_KEY_PREFIX}companies`, JSON.stringify(companies));
  }, [companies]);

  useEffect(() => {
    mentorshipsRef.current = mentorships;
    if (isAuthenticated && sessionUser?.id && mentorshipsSourceRef.current === 'local') {
      localStorage.setItem(`${STORAGE_KEY_PREFIX}mentorships`, JSON.stringify(mentorships));
    }
  }, [mentorships, isAuthenticated, sessionUser?.id]);

  useEffect(() => {
    try {
      if (isAuthenticated && sessionUser?.id) {
        localStorage.setItem(`${STORAGE_KEY_PREFIX}notifications`, JSON.stringify(notifications));
      } else {
        localStorage.removeItem(`${STORAGE_KEY_PREFIX}notifications`);
      }
    } catch {}
  }, [notifications, isAuthenticated, sessionUser?.id]);

  useEffect(() => {
    localStorage.setItem(`${STORAGE_KEY_PREFIX}recommended_resources_v1`, JSON.stringify(recommendedResources));
  }, [recommendedResources]);

  useEffect(() => {
    localStorage.setItem(`${STORAGE_KEY_PREFIX}system_alerts_v1`, JSON.stringify(systemAlerts));
  }, [systemAlerts]);

  const currentUser = useMemo(() => {
    return resolveAuthoritativeCurrentUser({
      isAuthenticated,
      isImpersonating,
      impersonatedUser,
      sessionUser,
      allUsers,
      currentUserId,
      fallbackAdmin: DEFAULT_ADMIN_PROFILE,
    });
  }, [isAuthenticated, allUsers, currentUserId, sessionUser, isImpersonating, impersonatedUser]);

  const activeMentorship =
    currentUser.id === QA_TEST_LEADER_ID
      ? mentorships.find((m) => m.id === activeMentorshipId && m.isTestSession) ||
        mentorships.find(
          (m) =>
            m.isTestSession &&
            (m.leaderId === QA_TEST_LEADER_ID ||
              (sessionUser?.role === 'admin' && m.leaderId === sessionUser.id))
        ) ||
        null
      : mentorships.find((m) => m.id === activeMentorshipId && !m.isTestSession) ||
        mentorships.find((m) => m.leaderId === currentUser.id && !m.isTestSession && m.status !== 'completed') ||
        mentorships.find((m) => m.leaderId === currentUser.id && !m.isTestSession) ||
        null;

  const isSendingMessage = activeMentorship?.id
    ? Boolean(sendingCaseIds[activeMentorship.id]) ||
      (isSendingGlobal && activeCaseOperationsRef.current.size === 0)
    : isSendingGlobal;
  const isAdvancingStage = Boolean(
    activeMentorship?.id && advancingCaseIds[activeMentorship.id]
  );

  const unreadNotificationsCount = filterVisibleNotificationsForUi(
    notifications,
    currentUser
  ).filter((n) => !n.read).length;

  const impersonateUser = (userOrId: string | UserProfile) => {
    const isAdmin = isVerifiedAdminSession({ isAuthenticated, sessionUser });
    if (!isAdmin) {
      showToast('Acceso denegado: El modo inspector requiere permisos de administración.', 'error');
      return;
    }

    let target: UserProfile | undefined;
    if (typeof userOrId === 'string') {
      target = allUsers.find((u) => u.id === userOrId || u.email.toLowerCase() === userOrId.toLowerCase());
    } else {
      target = userOrId;
    }

    if (!target) {
      showToast('No se encontró el perfil de usuario para simular.', 'error');
      return;
    }

    if (target.role === 'leader') {
      const leaderMentorship =
        mentorships.find((m) => m.leaderId === target!.id && !m.isTestSession && m.status !== 'completed') ||
        mentorships.find((m) => m.leaderId === target!.id && !m.isTestSession);
      setActiveMentorshipIdState(leaderMentorship ? leaderMentorship.id : null);
    }

    setImpersonatedUser(target);
    try {
      sessionStorage.setItem(`${STORAGE_KEY_PREFIX}impersonated_user`, JSON.stringify(target));
    } catch {}

    const roleName = isHumanResourcesRole(target.role) ? 'Recursos Humanos' : target.role === 'admin' ? 'Administrador' : 'Líder';
    showToast(`Modo Inspector: Visualizando interfaz como ${target.name} (${roleName})`, 'info');
  };

  const impersonateRole = (role: 'leader' | 'hr'): { success: boolean; message?: string } => {
    return executeSafeInspectorRoleImpersonation({
      role,
      isAuthenticated,
      sessionUser,
      allUsers,
      impersonateUser,
      showToast,
    });
  };

  const stopImpersonation = () => {
    setImpersonatedUser(null);
    try {
      sessionStorage.removeItem(`${STORAGE_KEY_PREFIX}impersonated_user`);
    } catch {}
    showToast('Has regresado al Panel de Administradora.', 'success');
  };

  const openQaSessionViewer = (
    mentorshipId: string
  ): {
    success: boolean;
    message?: string;
    error?: string;
    mentorship?: MentorshipSession;
  } => {
    return executeSafeOpenQaSessionViewer({
      mentorshipId,
      isAuthenticated,
      sessionUser,
      mentorships,
      showToast,
      onOpen: (target) => {
        setImpersonatedUser(QA_TEST_LEADER_PROFILE);
        try {
          sessionStorage.setItem(
            `${STORAGE_KEY_PREFIX}impersonated_user`,
            JSON.stringify(QA_TEST_LEADER_PROFILE)
          );
        } catch {}
        activeMentorshipIdRef.current = target.id;
        setActiveMentorshipIdState(target.id);
        showToast(
          `Sesión QA abierta en Etapa ${target.currentStage} (${target.id}).`,
          'info'
        );
      },
    });
  };

  const createTestSessionAtStage = async (
    stage: StageNumber,
    stage6Scenario: ActionPlanExecutionStatus = 'pending_verification'
  ): Promise<MentorshipSession | null> => {
    const isAdmin = isVerifiedAdminSession({ isAuthenticated, sessionUser });
    if (!isAdmin) {
      showToast('Acceso denegado: El generador de sesiones de prueba es exclusivo para Administradora.', 'error');
      return null;
    }

    const newSession = buildTestSessionForStage(stage, stage6Scenario, QA_TEST_LEADER_PROFILE);
    const authGuard = assertAuthenticatedMentorshipWriter();
    if (!authGuard.allowed || authGuard.user?.role !== 'admin') {
      showToast('Acceso denegado: solo el administrador QA autorizado puede crear sesiones de prueba.', 'error');
      return null;
    }

    const createRes = await mentorshipService.createMentorship({
      id: newSession.id,
      title: newSession.title,
      initialChallenge: newSession.initialChallenge,
      theme: newSession.theme,
      priority: newSession.priority,
      currentStage: newSession.currentStage,
      stageReadyToAdvance: newSession.stageReadyToAdvance ?? null,
      status: newSession.status,
      startedAt: newSession.startedAt,
      lastActiveAt: newSession.lastActiveAt,
      completedAt: newSession.completedAt,
      stageHistory: newSession.stageHistory,
      messages: newSession.messages,
      ...(newSession.identifiedSkills !== undefined
        ? { identifiedSkills: newSession.identifiedSkills }
        : {}),
      ...(newSession.skillEntries !== undefined
        ? { skillEntries: newSession.skillEntries }
        : {}),
      ...(newSession.chosenAlternative !== undefined
        ? { chosenAlternative: newSession.chosenAlternative }
        : {}),
      ...(newSession.actionPlan !== undefined
        ? {
            actionPlan: newSession.actionPlan,
            actionPlanCompleted: Boolean(newSession.actionPlan.isCompleted),
            actionPlanCompletedAt: newSession.actionPlan.isCompleted
              ? newSession.actionPlan.completedAt ?? null
              : null,
          }
        : {}),
      ...(newSession.actionPlanExecutionStatus !== undefined
        ? { actionPlanExecutionStatus: newSession.actionPlanExecutionStatus }
        : {}),
      ...(newSession.learnings !== undefined
        ? { learnings: newSession.learnings }
        : {}),
      isTestSession: true,
      testScenarioLabel: newSession.testScenarioLabel || `Etapa ${stage} (QA)`,
      csrfToken: authGuard.csrfToken,
    });

    if (!createRes.success || !createRes.data?.mentorship) {
      const errorMsg =
        createRes.message || 'No se pudo crear la sesión QA en PostgreSQL.';
      setMentorshipsError(errorMsg);
      showToast(errorMsg, 'error');
      return null;
    }

    let persistedSession: HydratedMentorshipSession = createRes.data.mentorship;

    const company = buildSafeMentorCompanyContext({
      companyId: persistedSession.companyId,
      companyName: persistedSession.companyName,
      companies,
    });

    setImpersonatedUser(QA_TEST_LEADER_PROFILE);
    try {
      sessionStorage.setItem(
        `${STORAGE_KEY_PREFIX}impersonated_user`,
        JSON.stringify(QA_TEST_LEADER_PROFILE)
      );
    } catch {}

    applyServerMentorshipToState(persistedSession, { makeActive: true });

    // En Etapa 6 "Ejecución pendiente", la sesión espera el clic del tester en Sí / No
    if (stage === 6 && stage6Scenario === 'pending_verification') {
      showToast(
        `Sesión QA lista en Etapa 6 (Ejecución pendiente). Responde Sí o No para probar el flujo real.`,
        'info'
      );
      return persistedSession;
    }

    const conversationHistory =
      stage === 1
        ? []
        : stage === 6
        ? persistedSession.messages.slice(0, -1)
        : persistedSession.messages;

    const userMessage =
      stage === 1
        ? newSession.initialChallenge
        : stage === 6
        ? stage6Scenario === 'executed'
          ? 'Sí, ya ejecuté mi Plan de Acción.'
          : 'No, todavía no he ejecutado mi Plan de Acción.'
        : `[Avanzando a Etapa ${stage}]`;

    setIsSendingMessage(true);
    try {
      const response = await postMentorRespondRequest({
        csrfToken: csrfTokenRef.current || readCsrfCookie(),
        payload: {
          caseId: newSession.id,
          mentorshipId: newSession.id,
          stage,
          activeStage: stage,
          leaderProfile: QA_TEST_LEADER_PROFILE,
          companyContext: company,
          conversationHistory,
          history: conversationHistory,
          isNewCase: stage === 1,
          userMessage,
          currentMessage: userMessage,
          message: userMessage,
          identifiedSkills: newSession.identifiedSkills || [],
          skillEntries: newSession.skillEntries || [],
          sessionData: stripSessionMessagesForApi(newSession),
        },
      });

      const data = await response.json().catch(() => ({}));
      const resolvedReply =
        data.reply ||
        data.text ||
        data.response ||
        data.data?.reply ||
        data.data?.replyText;

      if (isValidMentorApiResponse(response, data, resolvedReply)) {
        const coachReply = data.data || {};
        const lidactaMsg = {
          id: `msg_${Date.now()}_lid_qa`,
          caseId: newSession.id,
          mentorshipId: newSession.id,
          sender: 'lidacta' as const,
          text: resolvedReply,
          timestamp: new Date().toISOString(),
          stage,
        };

        const activeEntriesOrSkills =
          newSession.skillEntries && newSession.skillEntries.length > 0
            ? newSession.skillEntries
            : newSession.identifiedSkills || [];

        let generatedReport: FinalFeedbackReport | undefined =
          stage === 7 && coachReply.finalFeedback
            ? buildStage7FinalFeedbackReport(
                coachReply.finalFeedback,
                newSession.skillEntries,
                newSession.identifiedSkills,
                new Date().toISOString(),
                {
                  actionPlan: newSession.actionPlan,
                  learnings: newSession.learnings,
                  actionPlanExecutionStatus: resolveStage6ExecutionStatus(newSession),
                  chosenAlternative: newSession.chosenAlternative,
                  conversationHistory: newSession.messages,
                }
              )
            : undefined;

        if (stage === 7 && !generatedReport) {
          generatedReport = {
            detectedStrengths: [],
            stageTwoSkills: formatStageTwoSkillsWithEvidence(activeEntriesOrSkills),
            chosenActions: [
              newSession.actionPlan?.what ||
                newSession.chosenAlternative ||
                'Acordar criterios explícitos de autonomía y revisión por hitos',
            ],
            stageSixLearnings: [
              newSession.learnings?.insights ||
                newSession.learnings?.whatHappened ||
                'Clarificar criterios previos fortalece la autonomía del equipo.',
            ],
            recommendationsForAutonomy: [
              'Sostener revisiones breves por hitos sin corregir documentos directamente',
              'Solicitar primero la propuesta del colaborador antes de emitir criterio',
              'Extender gradualmente los márgenes de decisión según resultados observables',
            ],
            deliveredAt: new Date().toISOString(),
          };
        }

        const m = persistedSession;
        let updatedSkillEntries: LeadershipSkillEntry[] = m.skillEntries || [];
        if (stage === 2) {
          updatedSkillEntries = reconcileStage2SkillEntries(
            m.skillEntries || [],
            Array.isArray(coachReply.skillEntries) ? coachReply.skillEntries : [],
            {
              caseTitle: m.title,
              initialChallenge: m.initialChallenge,
              history: m.messages,
              legacyIdentifiedSkills: m.identifiedSkills,
            }
          );
        } else if (stage === 3 || stage === 4) {
          updatedSkillEntries = reconcileStage34SkillEntries(
            m.skillEntries || [],
            coachReply,
            stage,
            {
              caseTitle: m.title,
              initialChallenge: m.initialChallenge,
              history: m.messages,
              leaderAlternatives: m.leaderAlternatives,
              chosenAlternative: m.chosenAlternative,
              legacyIdentifiedSkills: m.identifiedSkills,
            }
          );
        }
        const activeNames =
          updatedSkillEntries.length > 0 ? getActiveSkillNames(updatedSkillEntries) : [];
        const updatedIdentifiedSkills =
          updatedSkillEntries.length > 0
            ? activeNames
            : [2, 3, 4].includes(stage) &&
              Array.isArray(coachReply.identifiedSkills) &&
              coachReply.identifiedSkills.length > 0
            ? normalizeExistingSessionSkills(coachReply.identifiedSkills)
            : m.identifiedSkills || [];
        const replyTimestamp = new Date().toISOString();

        const persistQaReply = await mentorshipService.updateMentorship({
          mentorshipId: m.id,
          expectedVersion: getMentorshipVersion(m),
          theme: coachReply.detectedTheme || m.theme,
          skillEntries: updatedSkillEntries,
          identifiedSkills: updatedIdentifiedSkills,
          ...(generatedReport ? { finalFeedbackReport: generatedReport } : {}),
          messagesToAppend: [lidactaMsg],
          lastActiveAt: replyTimestamp,
          csrfToken: authGuard.csrfToken,
        });

        if (!persistQaReply.success || !persistQaReply.data?.mentorship) {
          const errorMsg =
            persistQaReply.message ||
            'La sesión QA fue creada, pero no se pudo confirmar la respuesta inicial en el servidor.';
          setMentorshipsError(errorMsg);
          showToast(errorMsg, 'error');
          return persistedSession;
        }

        persistedSession = persistQaReply.data.mentorship;
        applyServerMentorshipToState(persistedSession);

        showToast(
          `Sesión de prueba QA iniciada en ${persistedSession.testScenarioLabel || `Etapa ${stage}`}.`,
          'success'
        );
        return persistedSession;
      } else {
        if (stage === 7) {
          throw new Error(data?.error || 'Respuesta inválida de mentor en Etapa 7');
        }
        showToast(MENTOR_TEMPORARY_ERROR_TEXT, 'error');
      }
    } catch (err) {
      console.error('Error iniciando sesión QA por etapa:', err);
      if (stage === 7) {
        const activeEntriesOrSkills =
          persistedSession.skillEntries && persistedSession.skillEntries.length > 0
            ? persistedSession.skillEntries
            : persistedSession.identifiedSkills || [];
        const fallbackReport: FinalFeedbackReport = {
          detectedStrengths: [],
          stageTwoSkills: formatStageTwoSkillsWithEvidence(activeEntriesOrSkills),
          chosenActions: [persistedSession.actionPlan?.what || persistedSession.chosenAlternative || 'Delegación con criterios claros'],
          stageSixLearnings: [persistedSession.learnings?.insights || 'Clarificar criterios fortalece la autonomía del equipo.'],
          recommendationsForAutonomy: [
            'Sostener revisiones por hitos sin asumir tareas operativas',
            'Pedir primero la recomendación del colaborador ante cada consulta',
          ],
          deliveredAt: new Date().toISOString(),
        };
        const reportRes = await mentorshipService.updateMentorship({
          mentorshipId: persistedSession.id,
          expectedVersion: getMentorshipVersion(persistedSession),
          finalFeedbackReport: fallbackReport,
          lastActiveAt: new Date().toISOString(),
          csrfToken: authGuard.csrfToken,
        });
        if (reportRes.success && reportRes.data?.mentorship) {
          persistedSession = reportRes.data.mentorship;
          applyServerMentorshipToState(persistedSession);
        } else {
          showToast(
            reportRes.message || 'No se pudo guardar el reporte inicial QA en el servidor.',
            'error'
          );
        }
      }
    } finally {
      setIsSendingMessage(false);
    }

    return persistedSession;
  };

  const deleteTestSession = (sessionId: string) => {
    const isAdmin = isVerifiedAdminSession({ isAuthenticated, sessionUser });
    if (!isAdmin || !sessionUser) {
      showToast('Acceso denegado: solo el administrador QA autorizado puede eliminar sesiones QA.', 'error');
      return;
    }

    const target = mentorshipsRef.current.find((m) => m.id === sessionId);
    if (!target || !target.isTestSession) {
      showToast('Solo es posible eliminar sesiones marcadas como prueba QA.', 'warning');
      return;
    }

    if (target.leaderId !== sessionUser.id) {
      showToast('Solo puedes eliminar tus propias sesiones QA creadas en el servidor.', 'error');
      return;
    }

    const mutationKey = `delete:${sessionId}`;
    if (inFlightMentorshipMutationsRef.current.has(mutationKey)) {
      return;
    }
    inFlightMentorshipMutationsRef.current.add(mutationKey);

    void mentorshipService
      .deleteQaMentorship({
        mentorshipId: sessionId,
        companyId: sessionUser.companyId,
        csrfToken: csrfTokenRef.current || readCsrfCookie(),
      })
      .then((res) => {
        if (!res.success || !res.data?.deleted) {
          const errorMsg =
            res.message || 'No se pudo eliminar la sesión QA en PostgreSQL.';
          setMentorshipsError(errorMsg);
          showToast(errorMsg, 'error');
          return;
        }

        try {
          localStorage.removeItem(`lidacta_stage5_comment_${sessionId}`);
        } catch {}

        const remaining = mentorshipsRef.current.filter((m) => m.id !== sessionId);
        mentorshipsSourceRef.current = 'server';
        setMentorshipsSource('server');
        setMentorshipsError(null);
        commitMentorships(() => remaining);

        if (activeMentorshipIdRef.current === sessionId) {
          const nextQa = remaining.find(
            (m) =>
              m.isTestSession &&
              (m.leaderId === sessionUser.id || m.leaderId === QA_TEST_LEADER_ID)
          );
          const nextId = nextQa ? nextQa.id : null;
          activeMentorshipIdRef.current = nextId;
          setActiveMentorshipIdState(nextId);
        }
        showToast('Sesión de prueba eliminada en el servidor.', 'info');
      })
      .finally(() => {
        inFlightMentorshipMutationsRef.current.delete(mutationKey);
      });
  };

  const clearAllTestSessions = (): number => {
    const isAdmin = isVerifiedAdminSession({ isAuthenticated, sessionUser });
    if (!isAdmin) return 0;

    showToast(
      'La eliminación masiva está deshabilitada por seguridad. Elimina cada sesión QA de forma individual.',
      'warning'
    );
    return 0;
  };

  const switchUser = (userId: string) => {
    executeSafeSwitchUser({
      userId,
      isAuthenticated,
      sessionUser,
      impersonateUser,
      showToast,
    });
  };

  const createNewUser = (profile: Partial<UserProfile>): UserProfile => {
    const strictCompany = resolveStrictCompanyInput({
      companyId: profile.companyId,
      companyName: profile.companyName,
      companies,
    });
    if (!strictCompany.valid) {
      showToast(strictCompany.errorMessage, 'error');
      throw new Error(strictCompany.errorMessage);
    }

    const id = `user_${Date.now()}`;
    const resolvedCompanyId = strictCompany.companyId;
    const resolvedCompanyName = strictCompany.companyName;
    const emailDomainBase = resolvedCompanyName
      .toLowerCase()
      .replace(/\s+/g, '') || 'lidacta';

    const newUser: UserProfile = {
      id,
      name: profile.name || 'Nuevo Usuario',
      email: profile.email || `${profile.name?.toLowerCase().replace(/\s+/g, '.')}@${emailDomainBase}.com`,
      role: profile.role || 'leader',
      companyId: resolvedCompanyId,
      companyName: resolvedCompanyName,
      position: profile.position || 'Líder',
      area: profile.area || 'Operaciones',
      birthDate: profile.birthDate || '1990-01-01',
      directReports: profile.directReports ?? 5,
      whatsapp: profile.whatsapp || '+52 55 0000 0000',
      createdAt: new Date().toISOString(),
    };

    setAllUsers((prev) => [newUser, ...prev]);
    if (currentUser.role !== 'admin') {
      setCurrentUserId(newUser.id);
      setSessionUser(newUser);
    }

    // Async persist to central database
    userService.createUser({
      name: newUser.name,
      email: newUser.email,
      role: newUser.role,
      companyId: newUser.companyId,
      companyName: newUser.companyName,
      position: newUser.position,
      area: newUser.area,
      birthDate: newUser.birthDate,
      directReports: newUser.directReports,
      whatsapp: newUser.whatsapp,
      status: 'active',
    }).catch((err) => console.warn('Could not persist new user in database:', err));

    // Trigger Welcome in-app and simulated email message
    const welcomeEmailBody = `¡Hola ${newUser.name}!

Te damos una cálida bienvenida a Lidacta: Desarrollo de Liderazgo en acción.

Tu cuenta ha sido creada exitosamente asociada a ${newUser.companyName}.
En Lidacta cuentas con un espacio 100% seguro y confidencial donde podrás analizar situaciones reales de tu día a día, practicar tus conversaciones y tomar acciones que fortalezcan tu autonomía como líder.

Recursos Humanos únicamente recibirá indicadores agregados de uso, sin acceso a tus conversaciones privadas.

¡Estamos listos para acompañarte en tu próximo reto!

Atentamente,
El Equipo de Lidacta`;

    setWelcomeModalData({
      user: newUser,
      emailText: welcomeEmailBody,
    });

    // Notify HR if new user is a leader
    if (newUser.role === 'leader') {
      const hrNotification: NotificationItem = {
        id: `notif_${Date.now()}`,
        recipientRole: 'hr',
        companyId: newUser.companyId,
        title: 'Nuevo líder registrado en Lidacta',
        message: `${newUser.name} ha completado su registro en Lidacta.`,
        type: 'registration',
        timestamp: new Date().toISOString(),
        read: false,
        emailSimulated: {
          to: `recursos.humanos@${newUser.companyName.toLowerCase().replace(/\s+/g, '')}.com`,
          subject: `Lidacta: ${newUser.name} ha completado su registro`,
          bodyText: `Estimado equipo de Recursos Humanos,\n\nLes informamos que ${newUser.name} (${newUser.position} - Área: ${newUser.area}) ha completado su registro en Lidacta.\n\nYa cuenta con acceso a la plataforma para abordar retos reales de liderazgo con total confidencialidad.\n\nAtentamente,\nEquipo Lidacta`,
        },
      };

      setNotifications((prev) => [hrNotification, ...prev]);
    }

    return newUser;
  };

  const closeWelcomeModal = () => {
    setWelcomeModalData(null);
  };

  const setActiveMentorshipId = (id: string | null) => {
    setActiveMentorshipIdState(id);
  };

  const startNewMentorship = async (
    challengeText: string,
    options?: {
      title?: string;
      stage?: StageNumber;
      priority?: 'alta' | 'media' | 'baja';
      isTestSession?: boolean;
    }
  ): Promise<MentorshipSession> => {
    const authGuard = assertAuthenticatedMentorshipWriter();
    if (!authGuard.allowed || !authGuard.user) {
      const errorMsg = authGuard.message || 'No autorizado para crear mentorías.';
      showToast(errorMsg, 'error');
      throw new Error(errorMsg);
    }

    const actorUser = authGuard.user;
    const isAdminActor = actorUser.role === 'admin';
    const isQaSession = isAdminActor;
    if (!isAdminActor && options?.isTestSession) {
      const errorMsg = 'Un líder solo puede crear mentorías reales.';
      showToast(errorMsg, 'error');
      throw new Error(errorMsg);
    }

    const newSessionId = `${isQaSession ? 'ment_qa_' : 'ment_'}${Date.now()}`;
    const initialStage = options?.stage || 1;
    const sessionTitle =
      options?.title?.trim() ||
      challengeText.slice(0, 60) + (challengeText.length > 60 ? '...' : '');
    const nowIso = new Date().toISOString();

    const stageNames: Record<StageNumber, string> = {
      1: 'Detectar qué sucede',
      2: 'Analizar perspectivas y habilidades',
      3: 'Diseñar alternativas',
      4: 'Practicar antes de actuar',
      5: 'Actuar (Plan de Acción)',
      6: 'Aprender y reflexionar',
      7: 'Cierre y retroalimentación',
    };

    const initialMessage = {
      id: `msg_${Date.now()}_lead`,
      caseId: newSessionId,
      mentorshipId: newSessionId,
      sender: 'leader' as const,
      text: challengeText,
      timestamp: nowIso,
      stage: initialStage,
    };

    const createRes = await mentorshipService.createMentorship({
      id: newSessionId,
      title: sessionTitle,
      initialChallenge: challengeText,
      theme: 'Alineación y Comunicación',
      status: initialStage === 7 ? 'completed' : initialStage === 5 ? 'in_action' : 'active',
      priority: options?.priority || 'media',
      currentStage: initialStage,
      startedAt: nowIso,
      lastActiveAt: nowIso,
      stageHistory: [
        {
          stage: initialStage,
          stageName: stageNames[initialStage],
          enteredAt: nowIso,
        },
      ],
      messages: [initialMessage],
      ...(isQaSession
        ? {
            isTestSession: true,
            testScenarioLabel: `Etapa ${initialStage} (QA)`,
          }
        : {}),
      csrfToken: authGuard.csrfToken,
    });

    if (!createRes.success || !createRes.data?.mentorship) {
      const errorMsg =
        createRes.message || 'No se pudo crear la mentoría en PostgreSQL.';
      setMentorshipsError(errorMsg);
      showToast(errorMsg, 'error');
      throw new Error(errorMsg);
    }

    let persistedSession: HydratedMentorshipSession = createRes.data.mentorship;
    applyServerMentorshipToState(persistedSession, { makeActive: true });

    const company = buildSafeMentorCompanyContext({
      companyId: persistedSession.companyId,
      companyName: persistedSession.companyName,
      companies,
    });

    // Notify HR about new case started (only for real sessions, never QA test sessions)
    if (!persistedSession.isTestSession) {
      const hrNotification: NotificationItem = {
        id: `notif_${Date.now()}_case_start`,
        recipientRole: 'hr',
        companyId: persistedSession.companyId,
        title: 'Líder inició acompañamiento en Lidacta',
        message: `${persistedSession.leaderName} ha empezado a usar Lidacta para abordar un reto de liderazgo: "${sessionTitle}".`,
        type: 'case_started',
        timestamp: new Date().toISOString(),
        read: false,
        emailSimulated: {
          to: `recursos.humanos@${persistedSession.companyName.toLowerCase().replace(/\s+/g, '')}.com`,
          subject: `Lidacta: ${persistedSession.leaderName} ha empezado a usar Lidacta`,
          bodyText: `Estimada responsable de Recursos Humanos,\n\nTe informamos que ${persistedSession.leaderName} ha iniciado un proceso de acompañamiento en Lidacta para resolver una situación de liderazgo en su equipo.\n\nPor rigurosa confidencialidad, el contenido de su conversación es privado. Recibirás una notificación cuando concluya las 7 etapas de la metodología.\n\nAtentamente,\nEquipo Lidacta`,
        },
      };
      setNotifications((prev) => [hrNotification, ...prev]);
    }

    // Send first message to API with explicit caseId isolation
    acquireCaseOperationLock(activeCaseOperationsRef.current, persistedSession.id, 'message');
    setCaseSending(persistedSession.id, true);
    setIsSendingMessage(true);
    try {
      const response = await postMentorRespondRequest({
        csrfToken: authGuard.csrfToken,
        payload: {
          caseId: persistedSession.id,
          mentorshipId: persistedSession.id,
          stage: initialStage,
          activeStage: initialStage,
          leaderProfile: currentUser,
          companyContext: company,
          conversationHistory: [],
          history: [],
          isNewCase: true,
          userMessage: challengeText,
          currentMessage: challengeText,
          message: challengeText,
          identifiedSkills: [],
          skillEntries: [],
          sessionData: stripSessionMessagesForApi(persistedSession),
        },
      });

      const data = await response.json().catch(() => ({}));
      const resolvedReply =
        data.reply ||
        data.text ||
        data.response ||
        data.data?.reply ||
        data.data?.replyText;
      if (isValidMentorApiResponse(response, data, resolvedReply)) {
        const coachReply = data.data || {};
        const replyTs = new Date().toISOString();
        const replyMsg = {
          id: `msg_${Date.now()}_lid`,
          caseId: persistedSession.id,
          mentorshipId: persistedSession.id,
          sender: 'lidacta' as const,
          text: resolvedReply,
          timestamp: replyTs,
          stage: initialStage,
        };

        const returnedSkillEntries = Array.isArray(coachReply.skillEntries)
          ? coachReply.skillEntries
          : [];
        const returnedIdentifiedSkills = Array.isArray(coachReply.identifiedSkills)
          ? coachReply.identifiedSkills
          : [];

        const updateRes = await mentorshipService.updateMentorship({
          mentorshipId: persistedSession.id,
          expectedVersion: getMentorshipVersion(persistedSession),
          theme: coachReply.detectedTheme || persistedSession.theme,
          skillEntries:
            persistedSession.skillEntries && persistedSession.skillEntries.length > 0
              ? persistedSession.skillEntries
              : returnedSkillEntries,
          identifiedSkills:
            persistedSession.identifiedSkills && persistedSession.identifiedSkills.length > 0
              ? persistedSession.identifiedSkills
              : returnedIdentifiedSkills,
          messagesToAppend: [replyMsg],
          lastActiveAt: replyTs,
          csrfToken: authGuard.csrfToken,
        });

        if (updateRes.success && updateRes.data?.mentorship) {
          persistedSession = updateRes.data.mentorship;
          applyServerMentorshipToState(persistedSession);
        } else {
          const errorMsg =
            updateRes.message ||
            'La mentoría se creó, pero no se pudo guardar la respuesta inicial de Lidacta.';
          setMentorshipsError(errorMsg);
          showToast(errorMsg, 'error');
        }
      } else {
        showToast(MENTOR_TEMPORARY_ERROR_TEXT, 'error');
      }
    } catch (err) {
      console.error('Error starting mentorship:', err);
      showToast(MENTOR_TEMPORARY_ERROR_TEXT, 'error');
    } finally {
      setIsSendingMessage(false);
      releaseCaseOperationLock(activeCaseOperationsRef.current, persistedSession.id);
      setCaseSending(persistedSession.id, false);
    }

    return persistedSession;
  };

  const lastAlertTimestampRef = useRef<{ [key: string]: number }>({});

  /**
   * Dispara el protocolo ético y la alerta de caso con naturaleza terapéutica.
   * Envía correo transaccional vía Resend a hola@lidacta.com y registra en la Bitácora de Alertas.
   */
  const triggerTherapeuticAlert = async (params: {
    leaderId?: string;
    leaderName: string;
    leaderEmail?: string;
    companyId?: string;
    companyName?: string;
    currentStage?: number;
    caseSummary: string;
    userMessageSnippet?: string;
  }): Promise<{ success: boolean; alertItem?: SystemAlertItem; error?: string }> => {
    const normalizedEmail = (params.leaderEmail || '').trim().toLowerCase();
    if (
      normalizedEmail === QA_TEST_LEADER_PROFILE.email.toLowerCase() ||
      normalizedEmail.endsWith('@prueba-lidacta.local') ||
      (params.leaderName || '').includes('(Líder QA)')
    ) {
      return { success: false, error: 'Sesión de prueba QA: alerta terapéutica omitida.' };
    }

    const leaderKey = `${params.leaderName}_${params.companyName || ''}`.toLowerCase();
    const nowMs = Date.now();
    const lastTriggered = lastAlertTimestampRef.current[leaderKey] || 0;

    // Prevenir despachos duplicados para el mismo líder en una ventana de 30 segundos
    if (nowMs - lastTriggered < 30000) {
      return { success: true };
    }
    lastAlertTimestampRef.current[leaderKey] = nowMs;

    const nowIso = new Date().toISOString();
    const formattedDateTime = new Date().toLocaleString('es-MX', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

    const alertId = `alert_therap_${nowMs}_${Math.random().toString(36).substring(2, 6)}`;
    const resolvedCompanyId = params.companyId || currentUser?.companyId || '';
    const compName = params.companyName || currentUser.companyName || 'Empresa';
    const leaderMail = params.leaderEmail || currentUser.email || 'lider@empresa.com';
    const resolvedLeaderId =
      params.leaderId ||
      (currentUser?.role === 'leader' ? currentUser.id : undefined);
    const stageNum = params.currentStage || 1;

    const alertItem: SystemAlertItem = {
      id: alertId,
      timestamp: nowIso,
      leaderName: params.leaderName,
      companyId: resolvedCompanyId || 'comp_general',
      companyName: compName,
      type: 'therapeutic_limit',
      typeName: 'Límite Terapéutico',
      status: 'Correo Enviado',
      caseSummary: params.caseSummary,
      emailRecipient: 'hola@lidacta.com',
      currentStage: stageNum,
      leaderEmail: leaderMail,
      userMessageSnippet: params.userMessageSnippet,
      details: {
        dateTimeFormatted: formattedDateTime,
        protocolStatus: 'Derivación ética y respetuosa aplicada en chat',
      },
    };

    // 1. Despacho real de correo transaccional a hola@lidacta.com
    try {
      await emailService.sendTherapeuticAlert({
        leaderId: resolvedLeaderId,
        leaderName: params.leaderName,
        leaderEmail: leaderMail,
        companyId: resolvedCompanyId || undefined,
        companyName: compName,
        currentStage: stageNum,
        stageName: `Etapa ${stageNum}`,
        dateTimeFormatted: formattedDateTime,
        contextSummary: params.caseSummary,
      });
    } catch (e) {
      console.error('[triggerTherapeuticAlert] Error enviando correo Resend:', e);
    }

    // 2. Registrar en Bitácora de Alertas del Sistema
    setSystemAlerts((prev) => [alertItem, ...prev]);

    // 3. Crear notificación interna para Administradora
    const adminNotif: NotificationItem = {
      id: `notif_${nowMs}_therap`,
      recipientRole: 'admin',
      companyId: currentUser?.companyId || 'comp_general',
      title: `🚨 Alerta: Límite Terapéutico detectado (${params.leaderName})`,
      message: `Lidacta detectó una consulta con naturaleza clínica/terapéutica en la Etapa ${stageNum} de ${params.leaderName} (${compName}). Se notificó a hola@lidacta.com.`,
      type: 'therapeutic_alert',
      timestamp: nowIso,
      read: false,
      emailSimulated: {
        from: 'Lidacta <notificaciones@taniapadierna.com>',
        to: 'hola@lidacta.com',
        replyTo: leaderMail,
        subject: '[ALERTA LIDACTA] Detección de Caso con Naturaleza Terapéutica',
        bodyText: `Estimada Tania:\n\nSe ha activado el Protocolo Ético de Límite Terapéutico en Lidacta.\n\n• Nombre del Líder: ${params.leaderName}\n• Empresa: ${compName}\n• Fecha/Hora: ${formattedDateTime}\n• Etapa actual: Etapa ${stageNum}\n• Resumen contextual: ${params.caseSummary}\n\nAcción realizada en chat: Orientación cálida hacia profesionales de la salud mental / PAE sin bloquear la plataforma.`,
        realEmailSent: true,
      },
    };
    setNotifications((prev) => [adminNotif, ...prev]);

    return { success: true, alertItem };
  };

  const sendMessageInActiveSession = async (text: string, isPractice: boolean = false) => {
    if (!activeMentorship || !text.trim()) return;

    const authGuard = assertAuthenticatedMentorshipWriter();
    if (!authGuard.allowed) {
      showToast(authGuard.message || 'No autorizado para enviar mensajes.', 'error');
      return;
    }

    const currentCaseId = activeMentorship.id;
    const targetSession =
      mentorshipsRef.current.find((m) => m.id === currentCaseId) || activeMentorship;
    if (!acquireCaseOperationLock(activeCaseOperationsRef.current, currentCaseId, 'message')) {
      return;
    }

    const currentStage = targetSession.currentStage;
    const company = buildSafeMentorCompanyContext({
      companyId: targetSession.companyId,
      companyName: targetSession.companyName,
      companies,
    });

    setCaseSending(currentCaseId, true);
    setIsSendingMessage(true);

    try {
      // Filter strictly to ensure no foreign messages or technical error messages are passed to Gemini
      const isolatedExistingMessages = (targetSession.messages || []).filter((m: any) => {
        if (!m || typeof m !== 'object') return false;
        const mCase = m.caseId || m.mentorshipId;
        if (mCase && mCase !== currentCaseId) return false;
        if (isTechnicalErrorMessage(m)) {
          return false;
        }
        return true;
      });

      const leaderMsgTimestamp = new Date().toISOString();
      const leaderMsg = {
        id: `msg_${Date.now()}_lead`,
        caseId: currentCaseId,
        mentorshipId: currentCaseId,
        sender: 'leader' as const,
        text: text.trim(),
        timestamp: leaderMsgTimestamp,
        stage: currentStage,
        isLeaderVoiceQuote: text.length < 140, // Format short insights nicely
      };

      const saveLeaderRes = await mentorshipService.appendMessages({
        mentorshipId: currentCaseId,
        messages: [leaderMsg],
        expectedVersion: getMentorshipVersion(targetSession),
        lastActiveAt: leaderMsgTimestamp,
        csrfToken: authGuard.csrfToken,
      });

      if (!saveLeaderRes.success || !saveLeaderRes.data) {
        const errorMsg =
          saveLeaderRes.message ||
          'No se pudo guardar tu mensaje en PostgreSQL. Tu texto no se ha perdido; intenta reenviar.';
        setMentorshipsError(errorMsg);
        showToast(errorMsg, 'error');
        return;
      }

      const confirmedVersionAfterLeader = saveLeaderRes.data.version;
      applyServerMessagesToState(
        currentCaseId,
        confirmedVersionAfterLeader,
        saveLeaderRes.data.allMessages,
        leaderMsgTimestamp
      );

      if (currentStage === 5 && !targetSession.isTestSession) {
        syncStage5TrackerSnapshot(targetSession, {
          currentStage: 5,
          lastActiveAt: leaderMsgTimestamp,
        });
      }

      const response = await postMentorRespondRequest({
        csrfToken: authGuard.csrfToken,
        payload: {
          caseId: currentCaseId,
          mentorshipId: currentCaseId,
          message: text,
          history: isolatedExistingMessages,
          stage: currentStage,
          activeStage: currentStage,
          leaderProfile: currentUser,
          companyContext: company,
          conversationHistory: isolatedExistingMessages,
          userMessage: text,
          currentMessage: text,
          identifiedSkills: targetSession.identifiedSkills || [],
          skillEntries: targetSession.skillEntries || [],
          sessionData: {
            ...stripSessionMessagesForApi(targetSession),
            skillEntries: targetSession.skillEntries || [],
            identifiedSkills: targetSession.identifiedSkills || [],
          },
          isPracticeMode: isPractice,
        },
      });

      const data = await response.json().catch(() => ({}));
      const resolvedReply =
        data.reply ||
        data.text ||
        data.response ||
        data.data?.reply ||
        data.data?.replyText;
      const coachReply = data.data || {};
      const stage7ResponseValid =
        currentStage !== 7 ||
        (isVerifiedGeminiResponse(data, { requireExplicitVerification: true }) &&
          isValidStage7FinalFeedbackReport(coachReply.finalFeedback));

      if (isValidMentorApiResponse(response, data, resolvedReply) && stage7ResponseValid) {
        const isReadyToAdvance = Boolean(coachReply.readyToAdvance || data.readyToAdvance);
        const stageAdvanceSignal =
          isReadyToAdvance && currentStage >= 1 && currentStage <= 4
            ? (currentStage as StageNumber)
            : null;

        const rawStructuredCorrection =
          coachReply.correctedExecutionStatus ?? data.correctedExecutionStatus;
        const validatedStage6Correction: 'not_executed' | null =
          currentStage === 6 && rawStructuredCorrection === 'not_executed'
            ? 'not_executed'
            : currentStage === 6
            ? detectStage6ExecutionCorrection(text, targetSession.actionPlanExecutionStatus)
            : null;

        const lidactaMsg = {
          id: `msg_${Date.now()}_lid`,
          caseId: currentCaseId,
          mentorshipId: currentCaseId,
          sender: 'lidacta' as const,
          text: resolvedReply,
          timestamp: new Date().toISOString(),
          stage: currentStage,
        };

        const liveBeforeReply =
          mentorshipsRef.current.find((m) => m.id === currentCaseId) || targetSession;
        const baseSession =
          validatedStage6Correction === 'not_executed'
            ? reconcileStage6ExecutionState(liveBeforeReply, 'not_executed')
            : liveBeforeReply;

        let newSkillEntries: LeadershipSkillEntry[] = baseSession.skillEntries || [];
        if (currentStage === 2) {
          newSkillEntries = reconcileStage2SkillEntries(
            baseSession.skillEntries || [],
            Array.isArray(coachReply.skillEntries) ? coachReply.skillEntries : [],
            {
              caseTitle: baseSession.title,
              initialChallenge: baseSession.initialChallenge,
              history: baseSession.messages,
              latestUserMessage: text,
              legacyIdentifiedSkills: baseSession.identifiedSkills,
            }
          );
        } else if (currentStage === 3 || currentStage === 4) {
          newSkillEntries = reconcileStage34SkillEntries(
            baseSession.skillEntries || [],
            coachReply,
            currentStage,
            {
              caseTitle: baseSession.title,
              initialChallenge: baseSession.initialChallenge,
              history: baseSession.messages,
              latestUserMessage: text,
              leaderAlternatives: baseSession.leaderAlternatives,
              chosenAlternative: baseSession.chosenAlternative,
              legacyIdentifiedSkills: baseSession.identifiedSkills,
            }
          );
        } else if (
          (!baseSession.skillEntries || baseSession.skillEntries.length === 0) &&
          Array.isArray(baseSession.identifiedSkills) &&
          baseSession.identifiedSkills.length > 0 &&
          Array.isArray(coachReply.skillEntries) &&
          coachReply.skillEntries.length > 0
        ) {
          newSkillEntries = coachReply.skillEntries;
        }

        const activeSkillNamesFromEntries =
          newSkillEntries.length > 0 ? getActiveSkillNames(newSkillEntries) : [];
        const newSkills =
          newSkillEntries.length > 0
            ? activeSkillNamesFromEntries
            : [3, 4].includes(currentStage) && Array.isArray(coachReply.identifiedSkills)
            ? normalizeExistingSessionSkills(coachReply.identifiedSkills)
            : baseSession.identifiedSkills
            ? normalizeExistingSessionSkills(baseSession.identifiedSkills)
            : [];

        const authoritativeEntries =
          newSkillEntries.length > 0 ? newSkillEntries : baseSession.skillEntries;
        const authoritativeLegacySkills =
          newSkills.length > 0 ? newSkills : baseSession.identifiedSkills;

        const replyCommitIso = new Date().toISOString();
        const verifiedStage7Feedback =
          currentStage === 7 &&
          coachReply.finalFeedback &&
          isVerifiedGeminiResponse(data, { requireExplicitVerification: true })
            ? buildStage7FinalFeedbackReport(
                coachReply.finalFeedback,
                authoritativeEntries,
                authoritativeLegacySkills,
                replyCommitIso,
                {
                  actionPlan: baseSession.actionPlan,
                  learnings: baseSession.learnings,
                  actionPlanExecutionStatus: resolveStage6ExecutionStatus(baseSession),
                  chosenAlternative: baseSession.chosenAlternative,
                  conversationHistory: baseSession.messages,
                }
              )
            : undefined;

        const nextStageReadyToAdvance =
          stageAdvanceSignal !== null ? stageAdvanceSignal : null;

        const persistReplyRes = await mentorshipService.updateMentorship({
          mentorshipId: currentCaseId,
          expectedVersion: confirmedVersionAfterLeader,
          stageReadyToAdvance: nextStageReadyToAdvance,
          theme: coachReply.detectedTheme || baseSession.theme,
          skillEntries: newSkillEntries,
          identifiedSkills: newSkills,
          ...(coachReply.suggestedAlternatives
            ? { suggestedAlternatives: coachReply.suggestedAlternatives }
            : {}),
          ...(validatedStage6Correction === 'not_executed'
            ? {
                actionPlanExecutionStatus: 'not_executed',
                stage6ExecutionVerified: baseSession.stage6ExecutionVerified,
                ...(baseSession.actionPlan
                  ? {
                      actionPlan: baseSession.actionPlan,
                      actionPlanCompleted: Boolean(baseSession.actionPlan.isCompleted),
                      actionPlanCompletedAt: baseSession.actionPlan.completedAt ?? null,
                    }
                  : {}),
              }
            : {}),
          ...(verifiedStage7Feedback ? { finalFeedbackReport: verifiedStage7Feedback } : {}),
          messagesToAppend: [lidactaMsg],
          lastActiveAt: replyCommitIso,
          csrfToken: authGuard.csrfToken,
        });

        if (!persistReplyRes.success || !persistReplyRes.data?.mentorship) {
          const errorMsg =
            persistReplyRes.message ||
            'Tu mensaje se guardó, pero no se pudo confirmar la respuesta de Lidacta en PostgreSQL.';
          setMentorshipsError(errorMsg);
          showToast(errorMsg, 'error');
          return;
        }

        const resolvedTargetSession = persistReplyRes.data.mentorship;
        applyServerMentorshipToState(resolvedTargetSession);

        // Despacho automático de correo para Etapa 7 exclusivamente con respuesta verificada de Gemini y reporte válido
        const generatedStage7Report: FinalFeedbackReport | undefined =
          currentStage === 7 &&
          coachReply.finalFeedback &&
          isVerifiedGeminiResponse(data, { requireExplicitVerification: true })
            ? buildStage7FinalFeedbackReport(
                coachReply.finalFeedback,
                resolvedTargetSession.skillEntries,
                resolvedTargetSession.identifiedSkills,
                new Date().toISOString(),
                {
                  actionPlan: resolvedTargetSession.actionPlan,
                  learnings: resolvedTargetSession.learnings,
                  actionPlanExecutionStatus: resolveStage6ExecutionStatus(resolvedTargetSession),
                  chosenAlternative: resolvedTargetSession.chosenAlternative,
                  conversationHistory: resolvedTargetSession.messages,
                }
              )
            : undefined;

        if (currentStage === 7 && !resolvedTargetSession.isTestSession) {
          const reportToSend = generatedStage7Report || resolvedTargetSession.finalFeedbackReport;
          if (
            isVerifiedGeminiResponse(data, { requireExplicitVerification: true }) &&
            isValidStage7FinalFeedbackReport(reportToSend) &&
            !resolvedTargetSession.finalReportEmailSent
          ) {
            const sessionSnapshot: MentorshipSession = {
              ...resolvedTargetSession,
              finalFeedbackReport: reportToSend,
            };
            dispatchFinalFeedbackReportEmail(sessionSnapshot, reportToSend).catch((e) =>
              console.error('[LIDACTA 📧] Error no bloqueante al despachar reporte final por email:', e)
            );
          }
        }

        // Silent and automatic resource tracking in background (100% invisible for leader; omit for QA test sessions)
        if (!resolvedTargetSession.isTestSession) {
          if (coachReply.recommendedResources && Array.isArray(coachReply.recommendedResources) && coachReply.recommendedResources.length > 0) {
            coachReply.recommendedResources.forEach((res: any) => {
              recordResourceRecommendation({
                resourceTitle: res.title || res.resourceTitle,
                origin: res.origin || 'internal',
                categoryOrTool: res.category || res.categoryOrTool || 'Biblioteca Interna (Bloque 3)',
                sourceOrAuthor: res.sourceOrAuthor || (res.origin === 'internal' ? 'Biblioteca Interna Lidacta (Bloque 3)' : 'Fuente Externa Delimitada'),
                urlOrRef: res.urlOrRef,
                leaderId: resolvedTargetSession.leaderId,
                leaderName: resolvedTargetSession.leaderName,
                leaderEmail: currentUser.email || `${resolvedTargetSession.leaderId}@empresa.com`,
                companyId: resolvedTargetSession.companyId,
                companyName: resolvedTargetSession.companyName,
                mentorshipId: resolvedTargetSession.id,
                challengeTitle: resolvedTargetSession.title,
                theme: coachReply.detectedTheme || resolvedTargetSession.theme || 'Desarrollo de Liderazgo',
                stage: currentStage,
                stageName: `Etapa ${currentStage}`,
                estimatedUtility: res.estimatedUtility || 'Muy Alta',
                utilityReason: res.utilityReason || `Alineación contextual con el reto de "${resolvedTargetSession.title}".`,
                estimatedDifficulty: res.estimatedDifficulty || 'Media',
                resistanceOrDoubtNotes: res.resistanceOrDoubtNotes || 'Foco en aplicación práctica sin burocracia.',
              });
            });
          } else {
            autoDetectAndLogResources(currentStage, resolvedTargetSession, text, coachReply.replyText);
          }

          // Protocolo Ético: Detección automática y despacho de Alerta de Límite Terapéutico
          const isTherapeutic = Boolean(
            coachReply.isTherapeuticCase ||
            coachReply.therapeuticReason ||
            isTherapeuticText(text)
          );

          if (isTherapeutic && !resolvedTargetSession.isTestSession && currentUser.id !== QA_TEST_LEADER_ID) {
            triggerTherapeuticAlert({
              leaderId: resolvedTargetSession.leaderId || currentUser.id,
              leaderName: resolvedTargetSession.leaderName || currentUser.name,
              leaderEmail: currentUser.email || `${resolvedTargetSession.leaderId}@empresa.com`,
              companyId: resolvedTargetSession.companyId || currentUser.companyId,
              companyName: resolvedTargetSession.companyName || currentUser.companyName,
              currentStage: currentStage,
              caseSummary: coachReply.therapeuticReason || `Consulta con posible naturaleza clínica/terapéutica detectada en mensaje: "${text.substring(0, 160)}"`,
              userMessageSnippet: text,
            }).catch((err) => console.error('Error triggering therapeutic alert:', err));
          }
        }
      } else {
        showToast('Lidacta no pudo responder en este momento. Tu mensaje quedó guardado; por favor reintenta.', 'error');
      }
    } catch (error) {
      console.error('Error detallado del chat:', error);
      showToast('Lidacta no pudo responder en este momento. Por favor reintenta.', 'error');
    } finally {
      setIsSendingMessage(false);
      releaseCaseOperationLock(activeCaseOperationsRef.current, currentCaseId);
      setCaseSending(currentCaseId, false);
    }
  };

  /**
   * Despacho automático y protegido del Reporte Final de Etapa 7 al correo registrado del Líder vía Resend.
   * Evita duplicados, no bloquea el cierre del caso y maneja contingencias de red/Resend.
   */
  const dispatchFinalFeedbackReportEmail = async (
    targetMentorship: MentorshipSession,
    report: FinalFeedbackReport
  ): Promise<{ success: boolean; message?: string; emailId?: string }> => {
    if (!targetMentorship || !report) {
      return { success: false, message: 'Faltan datos de mentoría o reporte.' };
    }
    if (targetMentorship.isTestSession) {
      return { success: false, message: 'Sesión de prueba QA: envío de correo deshabilitado.' };
    }
    const caseId = targetMentorship.id;

    // 1. PROTECCIÓN CONTRA DUPLICADOS:
    // Si ya fue enviado previamente o está en curso de envío (in-flight), NO enviar nuevamente.
    if (targetMentorship.finalReportEmailSent) {
      return { success: true, message: 'El reporte final ya fue enviado previamente por correo.' };
    }
    if (inFlightFinalReportEmailRef.current.has(caseId)) {
      return { success: false, message: 'El envío del reporte ya se encuentra en proceso.' };
    }

    // 2. OBTENCIÓN DEL DESTINATARIO REAL DEL LÍDER:
    // Resolver el correo del líder registrado en allUsers o en la sesión activa, nunca Recursos Humanos
    const leaderUser =
      allUsers.find((u) => u.id === targetMentorship.leaderId) ||
      (currentUser.id === targetMentorship.leaderId ? currentUser : null) ||
      allUsers.find(
        (u) =>
          u.name &&
          targetMentorship.leaderName &&
          u.name.trim().toLowerCase() === targetMentorship.leaderName.trim().toLowerCase()
      );

    const leaderEmail = (
      leaderUser?.email ||
      (targetMentorship as any).leaderEmail ||
      (currentUser.id === targetMentorship.leaderId ? currentUser.email : '')
    ).trim().toLowerCase();

    const persistFinalReportEmailMetadata = async (fields: {
      finalReportEmailSent: boolean;
      finalReportEmailSentAt?: string | null;
      finalReportEmailId?: string | null;
      finalReportEmailStatus: 'sent' | 'failed' | 'simulated';
      finalReportEmailError: string | null;
    }): Promise<{ saved: boolean; error?: string }> => {
      const authGuard = assertAuthenticatedMentorshipWriter();
      if (!authGuard.allowed) {
        const msg =
          authGuard.message ||
          'No autorizado para persistir el estado del reporte final en PostgreSQL.';
        setMentorshipsError(msg);
        showToast(msg, 'error');
        return { saved: false, error: msg };
      }

      const latestSession =
        mentorshipsRef.current.find((m) => m.id === caseId) || targetMentorship;
      const nowIso = new Date().toISOString();
      const persistRes = await mentorshipService.updateMentorship({
        mentorshipId: caseId,
        expectedVersion: getMentorshipVersion(latestSession),
        ...fields,
        lastActiveAt: nowIso,
        csrfToken: authGuard.csrfToken,
      });

      if (!persistRes.success || !persistRes.data?.mentorship) {
        const errorMsg =
          persistRes.message ||
          'No se pudo guardar el estado del reporte final en PostgreSQL.';
        setMentorshipsError(errorMsg);
        showToast(errorMsg, 'error');
        return { saved: false, error: errorMsg };
      }

      applyServerMentorshipToState(persistRes.data.mentorship);
      return { saved: true };
    };

    // REGLA OBLIGATORIA: Utilizar exclusivamente el correo electrónico real y registrado del líder.
    // Queda terminantemente PROHIBIDO inventar o sintetizar direcciones de correo.
    if (!leaderEmail || !leaderEmail.includes('@')) {
      const errMsg = 'No se encontró un correo electrónico real registrado para el líder.';
      console.warn(`[LIDACTA 📧] No se pudo enviar reporte final (caso ${caseId}): ${errMsg}`);
      const persisted = await persistFinalReportEmailMetadata({
        finalReportEmailSent: false,
        finalReportEmailStatus: 'failed',
        finalReportEmailError: errMsg,
      });
      return {
        success: false,
        message: persisted.saved
          ? errMsg
          : `${errMsg} Además, no se pudo registrar este estado en PostgreSQL: ${persisted.error}`,
      };
    }

    const leaderName = leaderUser?.name || targetMentorship.leaderName || 'Líder';
    const companyId = targetMentorship.companyId || leaderUser?.companyId;
    const companyName = targetMentorship.companyName || leaderUser?.companyName || 'Empresa';
    const challengeTitle = targetMentorship.title || 'Desafío de Liderazgo';

    inFlightFinalReportEmailRef.current.add(caseId);

    try {
      const authGuard = assertAuthenticatedMentorshipWriter();
      const result = await emailService.sendFinalFeedbackReport({
        leaderId: leaderUser?.id || targetMentorship.leaderId,
        leaderEmail,
        leaderName,
        companyId,
        companyName,
        mentorshipId: targetMentorship.id,
        challengeTitle,
        report,
        csrfToken: authGuard.csrfToken,
      });

      if (result.success) {
        const isReal = Boolean(result.realSent);
        const persisted = await persistFinalReportEmailMetadata({
          finalReportEmailSent: isReal,
          finalReportEmailSentAt: new Date().toISOString(),
          finalReportEmailId: result.emailId ?? null,
          finalReportEmailStatus: isReal ? 'sent' : 'simulated',
          finalReportEmailError: null,
        });
        const baseMessage =
          result.message || 'Reporte final enviado exitosamente al correo del líder.';
        return {
          success: true,
          emailId: result.emailId,
          message: persisted.saved
            ? baseMessage
            : `${baseMessage} (Advertencia: no se pudo guardar este estado en PostgreSQL: ${persisted.error})`,
        };
      } else {
        const errorMsg = extractErrorMessage(
          result.error,
          'Error al despachar el correo con Resend.'
        );
        console.warn(`[LIDACTA 📧] Envío fallido de reporte final (caso ${caseId}):`, errorMsg);
        const persisted = await persistFinalReportEmailMetadata({
          finalReportEmailSent: false,
          finalReportEmailStatus: 'failed',
          finalReportEmailError: errorMsg,
        });
        return {
          success: false,
          message: persisted.saved
            ? errorMsg
            : `${errorMsg} Además, no se pudo registrar este estado en PostgreSQL: ${persisted.error}`,
        };
      }
    } catch (err: any) {
      const errorMsg = extractErrorMessage(
        err,
        'Error de red inesperado al entregar correo.'
      );
      console.error(`[LIDACTA 📧] Excepción en envío de reporte final (caso ${caseId}):`, err);
      const persisted = await persistFinalReportEmailMetadata({
        finalReportEmailSent: false,
        finalReportEmailStatus: 'failed',
        finalReportEmailError: errorMsg,
      });
      return {
        success: false,
        message: persisted.saved
          ? errorMsg
          : `${errorMsg} Además, no se pudo registrar este estado en PostgreSQL: ${persisted.error}`,
      };
    } finally {
      inFlightFinalReportEmailRef.current.delete(caseId);
    }
  };

  /**
   * Reintento controlado y seguro para reenviar el reporte final si un intento previo falló.
   */
  const retrySendFinalReportEmail = async (mentorshipId?: string): Promise<{ success: boolean; message?: string }> => {
    const target = mentorshipId
      ? mentorships.find((m) => m.id === mentorshipId)
      : activeMentorship;
    if (!target) {
      return { success: false, message: 'No se encontró la mentoría objetivo.' };
    }
    if (!target.finalFeedbackReport) {
      return { success: false, message: 'La mentoría aún no cuenta con un reporte final generado.' };
    }
    if (target.finalReportEmailSent) {
      return { success: true, message: 'El reporte ya fue enviado exitosamente con anterioridad.' };
    }
    return dispatchFinalFeedbackReportEmail(target, target.finalFeedbackReport);
  };

  const syncStage5TrackerSnapshot = (
    session: MentorshipSession | null | undefined,
    overrides?: {
      currentStage?: StageNumber;
      actionPlan?: MentorshipActionPlan;
      stage5EnteredAt?: string;
      lastActiveAt?: string;
      actionPlanCompleted?: boolean;
      actionPlanCompletedAt?: string | null;
      completedStage5At?: string | null;
    }
  ) => {
    if (!session) return;
    if (
      session.isTestSession ||
      session.id.startsWith('ment_qa_') ||
      session.leaderId === QA_TEST_LEADER_ID
    ) {
      return;
    }

    const verifiedUser = sessionUserRef.current;
    if (
      !isAuthenticatedRef.current ||
      isCheckingSessionRef.current ||
      !verifiedUser?.id ||
      isImpersonating
    ) {
      return;
    }

    if (verifiedUser.role === 'hr') return;
    if (verifiedUser.role === 'leader' && session.leaderId !== verifiedUser.id) return;
    if (verifiedUser.role !== 'leader' && verifiedUser.role !== 'admin') return;

    const effectiveStage = (overrides?.currentStage ?? session.currentStage) as StageNumber;
    const effectiveActionPlan = overrides?.actionPlan ?? session.actionPlan;
    const effectiveStage5EnteredAt =
      overrides?.stage5EnteredAt ??
      session.stage5EnteredAt ??
      effectiveActionPlan?.stage5EnteredAt;

    const hasStage5Data =
      effectiveStage >= 5 ||
      Boolean(effectiveStage5EnteredAt) ||
      Boolean(effectiveActionPlan);
    if (!hasStage5Data) return;

    const actionPlanCompleted =
      overrides?.actionPlanCompleted ??
      Boolean(effectiveActionPlan?.isCompleted);
    const actionPlanCompletedAt =
      overrides?.actionPlanCompletedAt !== undefined
        ? overrides.actionPlanCompletedAt
        : actionPlanCompleted
        ? effectiveActionPlan?.completedAt || overrides?.lastActiveAt || new Date().toISOString()
        : null;

    const stage6Or7FromHistory =
      session.stageHistory?.find((h) => h.stage === 6 || h.stage === 7)?.enteredAt || null;
    const completedStage5At =
      overrides?.completedStage5At !== undefined
        ? overrides.completedStage5At
        : effectiveStage >= 6
        ? stage6Or7FromHistory || overrides?.lastActiveAt || new Date().toISOString()
        : null;

    const csrfToken = csrfTokenRef.current || readCsrfCookie();
    fetch('/api/v2/stage5-followups', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
      },
      body: JSON.stringify({
        action: 'sync',
        mentorshipId: session.id,
        leaderId: session.leaderId,
        companyId: session.companyId,
        currentStage: effectiveStage,
        challengeTitle: session.title,
        actionPlan: effectiveActionPlan,
        stage5EnteredAt: effectiveStage5EnteredAt || session.startedAt,
        lastActiveAt: overrides?.lastActiveAt ?? session.lastActiveAt ?? new Date().toISOString(),
        actionPlanCompleted,
        actionPlanCompletedAt,
        completedStage5At,
        isTestSession: false,
      }),
    }).catch((err) => {
      console.warn('[LIDACTA Stage5 Sync] Error no bloqueante al sincronizar Etapa 5:', err);
    });
  };

  const advanceStage = async (targetStage?: StageNumber): Promise<boolean> => {
    if (!activeMentorship) return false;
    const authGuard = assertAuthenticatedMentorshipWriter();
    if (!authGuard.allowed) {
      showToast(authGuard.message || 'No autorizado para cambiar de etapa.', 'error');
      return false;
    }

    return executeTransactionalStageTransition({
      activeCaseId: activeMentorship.id,
      targetStage,
      getSessionById: (caseId) => mentorshipsRef.current.find((m) => m.id === caseId),
      commitMentorships,
      activeCaseOperationsRef,
      setCaseAdvancing,
      companies,
      currentUser,
      setNotifications,
      dispatchFinalFeedbackReportEmail,
      recordResourceRecommendation,
      autoDetectAndLogResources,
      showToast,
      setIsSendingMessage,
      onStageTransitionCommitted: (committedSession) => {
        syncStage5TrackerSnapshot(committedSession);
      },
      csrfToken: authGuard.csrfToken,
      persistTransition: async (candidate, meta) => {
        const res = await mentorshipService.transitionStage({
          mentorshipId: candidate.id,
          expectedVersion: meta.expectedVersion,
          ...meta.fields,
          messagesToAppend: meta.messagesToAppend,
          csrfToken: authGuard.csrfToken,
        });
        if (!res.success || !res.data?.mentorship) {
          const errorMsg =
            res.message || 'No se pudo confirmar la transición de etapa en PostgreSQL.';
          setMentorshipsError(errorMsg);
          return { success: false, message: errorMsg };
        }
        mentorshipsSourceRef.current = 'server';
        setMentorshipsSource('server');
        setMentorshipsError(null);
        return { success: true, mentorship: res.data.mentorship };
      },
    });
  };

  const setStageReadyToAdvance = (stage: StageNumber | null) => {
    if (!activeMentorship) return;
    const authGuard = assertAuthenticatedMentorshipWriter();
    if (!authGuard.allowed) {
      showToast(authGuard.message || 'No autorizado para actualizar la mentoría.', 'error');
      return;
    }
    const currentCaseId = activeMentorship.id;
    const latestSession =
      mentorshipsRef.current.find((m) => m.id === currentCaseId) || activeMentorship;
    const mutationKey = `ready:${currentCaseId}`;
    if (inFlightMentorshipMutationsRef.current.has(mutationKey)) return;
    inFlightMentorshipMutationsRef.current.add(mutationKey);
    const now = new Date().toISOString();

    void mentorshipService
      .updateMentorship({
        mentorshipId: currentCaseId,
        expectedVersion: getMentorshipVersion(latestSession),
        stageReadyToAdvance: stage,
        lastActiveAt: now,
        csrfToken: authGuard.csrfToken,
      })
      .then((res) => {
        if (!res.success || !res.data?.mentorship) {
          const errorMsg =
            res.message || 'No se pudo actualizar el estado de avance en el servidor.';
          setMentorshipsError(errorMsg);
          showToast(errorMsg, 'error');
          return;
        }
        const saved = res.data.mentorship;
        applyServerMentorshipToState(saved);
        if (saved.currentStage === 5 && !saved.isTestSession) {
          syncStage5TrackerSnapshot(saved, {
            currentStage: 5,
            lastActiveAt: saved.lastActiveAt,
          });
        }
      })
      .finally(() => {
        inFlightMentorshipMutationsRef.current.delete(mutationKey);
      });
  };

  const updateActionPlan = async (plan: MentorshipSession['actionPlan']): Promise<boolean> => {
    if (!activeMentorship || !plan) return false;
    const authGuard = assertAuthenticatedMentorshipWriter();
    if (!authGuard.allowed) {
      showToast(authGuard.message || 'No autorizado para guardar el Plan de Acción.', 'error');
      return false;
    }
    const currentCaseId = activeMentorship.id;
    const latestSession =
      mentorshipsRef.current.find((m) => m.id === currentCaseId) || activeMentorship;
    if (!latestSession) return false;
    const mutationKey = `action_plan:${currentCaseId}`;
    if (inFlightMentorshipMutationsRef.current.has(mutationKey)) return false;
    inFlightMentorshipMutationsRef.current.add(mutationKey);

    const now = new Date().toISOString();
    const stage5Time = plan.stage5EnteredAt || latestSession.stage5EnteredAt || now;
    const isShared = Boolean(
      plan.shareActionPlanWithHR ?? plan.actionPlanShared ?? plan.shareWithHR ?? false
    );
    const updatedPlan: MentorshipActionPlan = {
      ...plan,
      cleanedAutoGeneratedV1:
        plan.cleanedAutoGeneratedV1 ?? latestSession.actionPlan?.cleanedAutoGeneratedV1,
      shareWithHR: isShared,
      shareActionPlanWithHR: isShared,
      actionPlanShared: isShared,
      stage5EnteredAt: stage5Time,
    };

    try {
      const res = await mentorshipService.updateMentorship({
        mentorshipId: currentCaseId,
        expectedVersion: getMentorshipVersion(latestSession),
        actionPlan: updatedPlan,
        actionPlanCompleted: Boolean(updatedPlan.isCompleted),
        actionPlanCompletedAt: updatedPlan.isCompleted
          ? updatedPlan.completedAt || now
          : null,
        stage5EnteredAt: stage5Time,
        status: 'in_action',
        lastActiveAt: now,
        csrfToken: authGuard.csrfToken,
      });

      if (!res.success || !res.data?.mentorship) {
        const errorMsg =
          res.message || 'No se pudo guardar el Plan de Acción en PostgreSQL.';
        setMentorshipsError(errorMsg);
        showToast(errorMsg, 'error');
        return false;
      }

      const saved = res.data.mentorship;
      applyServerMentorshipToState(saved);

      // Create action reminder notification for leader (only for real sessions)
      if (!saved.isTestSession) {
        syncStage5TrackerSnapshot(saved, {
          currentStage: Math.max(5, saved.currentStage) as StageNumber,
          actionPlan: saved.actionPlan || updatedPlan,
          stage5EnteredAt: stage5Time,
          lastActiveAt: saved.lastActiveAt,
          actionPlanCompleted: Boolean(updatedPlan.isCompleted),
          actionPlanCompletedAt: updatedPlan.isCompleted
            ? updatedPlan.completedAt || now
            : null,
        });

        const reminderNotif: NotificationItem = {
          id: `notif_${Date.now()}_reminder`,
          recipientRole: 'leader',
          recipientUserId: saved.leaderId,
          companyId: saved.companyId,
          title: 'Recordatorio de tu Plan de Acción',
          message: `${currentUser.name}, tienes programada tu acción: "${plan.what}". Recuerda cuidar: ${plan.careReminders}`,
          type: 'action_reminder',
          timestamp: now,
          read: false,
          emailSimulated: {
            to: currentUser.email,
            subject: `Lidacta: Recordatorio de tu plan de acción`,
            bodyText: `Hola ${currentUser.name},\n\nTe recordamos tu compromiso de liderazgo:\n• Acción: ${plan.what}\n• Momento: ${plan.when}\n• Con quién: ${plan.withWhom}\n• Qué vas a cuidar: ${plan.careReminders}\n\nEn cuanto la lleves a cabo, regresa a Lidacta para registrar qué ocurrió en la Etapa 6.\n\n¡Desarrollo de liderazgo en acción!`,
          },
        };

        setNotifications((prev) => [reminderNotif, ...prev]);
      }

      return true;
    } finally {
      inFlightMentorshipMutationsRef.current.delete(mutationKey);
    }
  };

  /**
   * Ejecuta bajo demanda el procesamiento de seguimientos de Etapa 5 en PostgreSQL/Resend
   * (exclusivo para Administrador autenticado; el Cron horario corre automáticamente en el servidor).
   */
  const checkAndProcessStage5FollowUps = async (_options?: {
    simulatedNow?: string;
    force?: boolean;
  }): Promise<{
    processed: number;
    sent48h: number;
    sent5d: number;
    sentAdminAlert: number;
    failed?: number;
  }> => {
    if (
      !shouldAutoProcessStage5FollowUps({
        isAuthenticated: isAuthenticatedRef.current,
        isCheckingSession: isCheckingSessionRef.current,
        sessionUser: sessionUserRef.current,
      })
    ) {
      return {
        processed: 0,
        sent48h: 0,
        sent5d: 0,
        sentAdminAlert: 0,
        failed: 0,
      };
    }

    // Exclusión explícita de sesiones de prueba QA antes de consultar o sincronizar estado
    const eligibleLocalSessions = mentorships
      .map((session) => {
        if (session.isTestSession) return session;
        return session;
      })
      .filter((session) => !session.isTestSession && session.currentStage >= 5);

    try {
      const csrfToken = csrfTokenRef.current || readCsrfCookie();
      const response = await fetch('/api/v2/stage5-followups', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
        },
        body: JSON.stringify({ action: 'run' }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.success) {
        return {
          processed: eligibleLocalSessions.length,
          sent48h: 0,
          sent5d: 0,
          sentAdminAlert: 0,
          failed: 1,
        };
      }

      return {
        processed: Number(data.processedTrackers ?? eligibleLocalSessions.length ?? 0),
        sent48h: Number(data.sent48h ?? 0),
        sent5d: Number(data.sent5d ?? 0),
        sentAdminAlert: Number(data.sentAdminAlert ?? 0),
        failed: Number(data.failed ?? 0),
      };
    } catch (error) {
      console.error('Error ejecutando seguimiento Stage 5 en servidor:', error);
      return {
        processed: eligibleLocalSessions.length,
        sent48h: 0,
        sent5d: 0,
        sentAdminAlert: 0,
        failed: 1,
      };
    }
  };

  const triggerStage5FollowUpCheck = async () => {
    if (
      !shouldAutoProcessStage5FollowUps({
        isAuthenticated: isAuthenticatedRef.current,
        isCheckingSession: isCheckingSessionRef.current,
        sessionUser: sessionUserRef.current,
      })
    ) {
      showToast('Solo el administrador autenticado puede ejecutar el monitoreo de Etapa 5.', 'error');
      return;
    }
    const res = await checkAndProcessStage5FollowUps();
    if ((res.failed || 0) > 0) {
      showToast(
        `Monitoreo de Etapa 5 ejecutado con incidencias: ${res.sent48h} de 48h, ${res.sent5d} de 5d, ${res.sentAdminAlert} alertas de Día 8 y ${res.failed} fallidos (pendientes de reintento).`,
        'warning'
      );
      return;
    }
    if (res.sentAdminAlert > 0 || res.sent48h > 0 || res.sent5d > 0) {
      showToast(
        `Monitoreo de Etapa 5 ejecutado: ${res.sent48h} de 48h, ${res.sent5d} de 5d y ${res.sentAdminAlert} alertas de inactividad a Tania Padierna.`,
        'info'
      );
    } else {
      showToast('Monitoreo de Etapa 5 al día: líderes con notificaciones al corriente.', 'success');
    }
  };

  const markActionCompleted = () => {
    if (!activeMentorship || !activeMentorship.actionPlan) return;
    const authGuard = assertAuthenticatedMentorshipWriter();
    if (!authGuard.allowed) {
      showToast(authGuard.message || 'No autorizado para marcar la acción como completada.', 'error');
      return;
    }
    const latestSession =
      mentorshipsRef.current.find((m) => m.id === activeMentorship.id) || activeMentorship;
    if (!latestSession.actionPlan) return;
    const mutationKey = `action_complete:${latestSession.id}`;
    if (inFlightMentorshipMutationsRef.current.has(mutationKey)) return;
    inFlightMentorshipMutationsRef.current.add(mutationKey);

    const now = new Date().toISOString();
    const updatedCompletedPlan: MentorshipActionPlan = {
      ...latestSession.actionPlan,
      isCompleted: true,
      completedAt: now,
    };

    void mentorshipService
      .updateMentorship({
        mentorshipId: latestSession.id,
        expectedVersion: getMentorshipVersion(latestSession),
        actionPlan: updatedCompletedPlan,
        actionPlanCompleted: true,
        actionPlanCompletedAt: now,
        lastActiveAt: now,
        csrfToken: authGuard.csrfToken,
      })
      .then((res) => {
        if (!res.success || !res.data?.mentorship) {
          const errorMsg =
            res.message || 'No se pudo confirmar la finalización del Plan de Acción en PostgreSQL.';
          setMentorshipsError(errorMsg);
          showToast(errorMsg, 'error');
          return;
        }
        const saved = res.data.mentorship;
        applyServerMentorshipToState(saved);
        if (!saved.isTestSession) {
          syncStage5TrackerSnapshot(saved, {
            actionPlan: saved.actionPlan || updatedCompletedPlan,
            lastActiveAt: saved.lastActiveAt,
            actionPlanCompleted: true,
            actionPlanCompletedAt: now,
          });
        }
      })
      .finally(() => {
        inFlightMentorshipMutationsRef.current.delete(mutationKey);
      });
  };

  const respondStage6ExecutionCheck = async (executed: boolean) => {
    if (!activeMentorship) return;

    const authGuard = assertAuthenticatedMentorshipWriter();
    if (!authGuard.allowed) {
      showToast(authGuard.message || 'No autorizado para responder la Etapa 6.', 'error');
      return;
    }

    const currentCaseId = activeMentorship.id;
    const targetSession =
      mentorshipsRef.current.find((m) => m.id === currentCaseId) || activeMentorship;
    if (!acquireCaseOperationLock(activeCaseOperationsRef.current, currentCaseId, 'message')) {
      return;
    }

    const now = new Date().toISOString();
    const executionStatus: ActionPlanExecutionStatus = executed ? 'executed' : 'not_executed';
    const leaderAnswerText = executed
      ? 'Sí, ya ejecuté mi Plan de Acción.'
      : 'No, todavía no he ejecutado mi Plan de Acción.';

    const leaderMsg = {
      id: `msg_${Date.now()}_lead`,
      caseId: currentCaseId,
      mentorshipId: currentCaseId,
      sender: 'leader' as const,
      text: leaderAnswerText,
      timestamp: now,
      stage: 6 as StageNumber,
      isLeaderVoiceQuote: true,
    };

    const isolatedExistingMessages = (targetSession.messages || []).filter((m: any) => {
      if (!m || typeof m !== 'object') return false;
      const mCase = m.caseId || m.mentorshipId;
      if (mCase && mCase !== currentCaseId) return false;
      if (isTechnicalErrorMessage(m)) {
        return false;
      }
      return true;
    });

    const updatedActionPlan = targetSession.actionPlan
      ? executed
        ? {
            ...targetSession.actionPlan,
            isCompleted: true,
            completedAt: targetSession.actionPlan.completedAt || now,
          }
        : {
            ...targetSession.actionPlan,
            isCompleted: false,
            completedAt: undefined,
          }
      : undefined;

    setCaseSending(currentCaseId, true);
    setIsSendingMessage(true);

    const buildFallbackReplyText = () => {
      const planWhat = targetSession.actionPlan?.what?.trim();
      if (executed) {
        return planWhat
          ? `Gracias por confirmarlo. Tomando en cuenta tu compromiso en la Etapa 5 ("${planWhat}"), reflexionemos sobre lo que viviste: ¿qué ocurrió realmente al llevarlo a la práctica, qué observaste en la otra persona o en tu equipo, y qué aprendizaje te deja esta experiencia?`
          : `Gracias por confirmarlo. Para reflexionar a partir de tu experiencia real: ¿qué ocurrió al llevar a la práctica tu plan de acción, qué funcionó bien y de qué te das cuenta sobre tu liderazgo?`;
      }
      return planWhat
        ? `Gracias por compartirlo con total honestidad; no pasa nada, este espacio es precisamente para acompañarte sin juicios. Respecto a tu compromiso ("${planWhat}"), ¿qué obstáculos o circunstancias se presentaron que impidieron llevarlo a cabo, o lograste avanzar en alguna parte? Conversemos para ver cómo ajustarlo y definir tu siguiente paso.`
        : `Gracias por compartirlo con total honestidad; este espacio es para acompañarte sin juicios. ¿Qué obstáculos o circunstancias impidieron llevar a cabo tu plan de acción, o pudiste realizar al menos una parte? Conversemos para identificar qué ajustar y cuál podría ser tu siguiente paso.`;
    };

    try {
      const persistLeaderRes = await mentorshipService.updateMentorship({
        mentorshipId: currentCaseId,
        expectedVersion: getMentorshipVersion(targetSession),
        actionPlanExecutionStatus: executionStatus,
        stage6ExecutionVerified: true,
        ...(updatedActionPlan
          ? {
              actionPlan: updatedActionPlan,
              actionPlanCompleted: Boolean(updatedActionPlan.isCompleted),
              actionPlanCompletedAt: updatedActionPlan.isCompleted
                ? updatedActionPlan.completedAt || now
                : null,
            }
          : {}),
        messagesToAppend: [leaderMsg],
        lastActiveAt: now,
        csrfToken: authGuard.csrfToken,
      });

      if (!persistLeaderRes.success || !persistLeaderRes.data?.mentorship) {
        const errorMsg =
          persistLeaderRes.message ||
          'No se pudo guardar tu respuesta de Etapa 6 en PostgreSQL.';
        setMentorshipsError(errorMsg);
        showToast(errorMsg, 'error');
        return;
      }

      const confirmedAfterLeader = persistLeaderRes.data.mentorship;
      applyServerMentorshipToState(confirmedAfterLeader);

      if (!confirmedAfterLeader.isTestSession) {
        syncStage5TrackerSnapshot(confirmedAfterLeader, {
          currentStage: Math.max(6, confirmedAfterLeader.currentStage) as StageNumber,
          actionPlan: confirmedAfterLeader.actionPlan || updatedActionPlan,
          lastActiveAt: confirmedAfterLeader.lastActiveAt,
          actionPlanCompleted: executed
            ? true
            : Boolean(confirmedAfterLeader.actionPlan?.isCompleted),
          actionPlanCompletedAt: executed
            ? confirmedAfterLeader.actionPlan?.completedAt || now
            : null,
          completedStage5At:
            confirmedAfterLeader.stageHistory?.find((h) => h.stage === 6)?.enteredAt || now,
        });
      }

      const company = buildSafeMentorCompanyContext({
        companyId: confirmedAfterLeader.companyId,
        companyName: confirmedAfterLeader.companyName,
        companies,
      });

      const response = await postMentorRespondRequest({
        csrfToken: authGuard.csrfToken,
        payload: {
          caseId: currentCaseId,
          mentorshipId: currentCaseId,
          stage: 6,
          activeStage: 6,
          leaderProfile: currentUser,
          companyContext: company,
          conversationHistory: isolatedExistingMessages,
          history: isolatedExistingMessages,
          userMessage: leaderAnswerText,
          currentMessage: leaderAnswerText,
          message: leaderAnswerText,
          identifiedSkills: targetSession.identifiedSkills || [],
          skillEntries: targetSession.skillEntries || [],
          sessionData: {
            ...stripSessionMessagesForApi(targetSession),
            actionPlan: updatedActionPlan || targetSession.actionPlan,
            actionPlanExecutionStatus: executionStatus,
            stage6ExecutionVerified: true,
            skillEntries: targetSession.skillEntries || [],
            identifiedSkills: targetSession.identifiedSkills || [],
          },
        },
      });

      const data = await response.json().catch(() => ({}));
      const resolvedReply =
        data.reply ||
        data.text ||
        data.response ||
        data.data?.reply ||
        data.data?.replyText;

      const replyText = isValidMentorApiResponse(response, data, resolvedReply)
        ? resolvedReply
        : buildFallbackReplyText();
      const replyTs = new Date().toISOString();
      const lidactaMsg = {
        id: `msg_${Date.now()}_lid`,
        caseId: currentCaseId,
        mentorshipId: currentCaseId,
        sender: 'lidacta' as const,
        text: replyText,
        timestamp: replyTs,
        stage: 6 as StageNumber,
      };

      const appendReplyRes = await mentorshipService.appendMessages({
        mentorshipId: currentCaseId,
        messages: [lidactaMsg],
        expectedVersion: getMentorshipVersion(confirmedAfterLeader),
        lastActiveAt: replyTs,
        csrfToken: authGuard.csrfToken,
      });

      if (appendReplyRes.success && appendReplyRes.data) {
        applyServerMessagesToState(
          currentCaseId,
          appendReplyRes.data.version,
          appendReplyRes.data.allMessages,
          replyTs
        );
      } else {
        const errorMsg =
          appendReplyRes.message ||
          'Tu respuesta quedó guardada, pero no se pudo confirmar el mensaje de seguimiento.';
        setMentorshipsError(errorMsg);
        showToast(errorMsg, 'error');
      }
    } catch (err) {
      console.error('Error in Stage 6 execution check response:', err);
      const latestAfterLeader = mentorshipsRef.current.find((m) => m.id === currentCaseId);
      const fallbackTs = new Date().toISOString();
      const fallbackMsg = {
        id: `msg_${Date.now()}_lid`,
        caseId: currentCaseId,
        mentorshipId: currentCaseId,
        sender: 'lidacta' as const,
        text: buildFallbackReplyText(),
        timestamp: fallbackTs,
        stage: 6 as StageNumber,
      };
      if (latestAfterLeader) {
        const appendFallbackRes = await mentorshipService.appendMessages({
          mentorshipId: currentCaseId,
          messages: [fallbackMsg],
          expectedVersion: getMentorshipVersion(latestAfterLeader),
          lastActiveAt: fallbackTs,
          csrfToken: authGuard.csrfToken,
        });
        if (appendFallbackRes.success && appendFallbackRes.data) {
          applyServerMessagesToState(
            currentCaseId,
            appendFallbackRes.data.version,
            appendFallbackRes.data.allMessages,
            fallbackTs
          );
        } else {
          showToast(
            appendFallbackRes.message ||
              'No se pudo guardar el mensaje de seguimiento en el servidor.',
            'error'
          );
        }
      }
    } finally {
      setIsSendingMessage(false);
      releaseCaseOperationLock(activeCaseOperationsRef.current, currentCaseId);
      setCaseSending(currentCaseId, false);
    }
  };

  const saveLearnings = (learnings: NonNullable<MentorshipSession['learnings']>) => {
    if (!activeMentorship) return;
    const authGuard = assertAuthenticatedMentorshipWriter();
    if (!authGuard.allowed) {
      showToast(authGuard.message || 'No autorizado para guardar aprendizajes.', 'error');
      return;
    }
    const latestSession =
      mentorshipsRef.current.find((m) => m.id === activeMentorship.id) || activeMentorship;
    const mutationKey = `learnings:${latestSession.id}`;
    if (inFlightMentorshipMutationsRef.current.has(mutationKey)) return;
    inFlightMentorshipMutationsRef.current.add(mutationKey);

    const reflectionText = (
      learnings.sharedReflectionToHR ?? learnings.sharedLearningWithHR ?? ''
    ).trim();
    const updatedLearnings: MentorshipLearnings = {
      ...learnings,
      sharedLearningWithHR: reflectionText,
      sharedReflectionToHR: reflectionText,
    };
    const now = new Date().toISOString();

    void mentorshipService
      .updateMentorship({
        mentorshipId: latestSession.id,
        expectedVersion: getMentorshipVersion(latestSession),
        learnings: updatedLearnings,
        lastActiveAt: now,
        csrfToken: authGuard.csrfToken,
      })
      .then((res) => {
        if (!res.success || !res.data?.mentorship) {
          const errorMsg =
            res.message || 'No se pudieron guardar los aprendizajes en PostgreSQL.';
          setMentorshipsError(errorMsg);
          showToast(errorMsg, 'error');
          return;
        }
        applyServerMentorshipToState(res.data.mentorship);
      })
      .finally(() => {
        inFlightMentorshipMutationsRef.current.delete(mutationKey);
      });
  };

  const updateCompanyContext = async (
    companyId: string,
    updated: Partial<CompanyContext>
  ): Promise<{ success: boolean; message?: string }> => {
    setCompanies((prev) =>
      prev.map((c) =>
        c.id === companyId
          ? { ...c, ...updated, updatedAt: new Date().toISOString().split('T')[0] }
          : c
      )
    );

    if (
      isAuthenticatedRef.current &&
      sessionUserRef.current?.role === 'admin'
    ) {
      const res = await v2AdminService.updateCompanyContext(companyId, updated);
      if (!res.success || !res.data?.company) {
        const msg = res.message || 'No se pudo guardar el contexto empresarial en el servidor.';
        showToast(msg, 'error');
        void refreshCompanies();
        return { success: false, message: msg };
      }
      setCompanies((prev) =>
        prev.map((c) => (c.id === companyId ? res.data!.company : c))
      );
      return { success: true };
    }

    return { success: true };
  };

  const addCompany = (newComp: Omit<CompanyContext, 'id' | 'updatedAt'>): CompanyContext => {
    const id = `comp_${Date.now()}`;
    const created: CompanyContext = {
      ...newComp,
      id,
      updatedAt: new Date().toISOString().split('T')[0],
    };
    setCompanies((prev) => [...prev, created]);
    if (
      isAuthenticatedRef.current &&
      sessionUserRef.current?.role === 'admin'
    ) {
      void v2AdminService
        .createCompany({ ...newComp, id })
        .then((res) => {
          if (res.success && res.data?.company) {
            setCompanies((prev) =>
              prev.map((c) => (c.id === id ? res.data!.company : c))
            );
          } else if (res.message) {
            showToast(res.message, 'error');
            void refreshCompanies();
          }
        });
    }
    return created;
  };

  const createCompanyV2 = async (
    newComp: Omit<CompanyContext, 'id' | 'updatedAt'> & {
      id?: string;
      leaderSeatLimit?: number;
      hrSeatLimit?: number;
      isTestCompany?: boolean;
    }
  ): Promise<{ success: boolean; company?: CompanyContext; message?: string }> => {
    const res = await v2AdminService.createCompany(newComp);
    if (!res.success || !res.data?.company) {
      const msg = res.message || 'No se pudo registrar la empresa en la Base de Datos Central.';
      showToast(msg, 'error');
      return { success: false, message: msg };
    }

    const created = res.data.company;
    setCompanies((prev) => [...prev.filter((c) => c.id !== created.id), created]);
    showToast(`Empresa "${created.name}" creada en la Base de Datos Central`, 'success');
    return { success: true, company: created };
  };

  const fetchCompanySeatUsage = async (
    companyId: string
  ): Promise<{ success: boolean; data?: CompanySeatUsageReportDto; message?: string }> => {
    if (!companyId) {
      return { success: false, message: 'Empresa requerida.' };
    }
    const res = await v2AdminService.getCompanySeatUsage(companyId);
    if (!res.success || !res.data) {
      return { success: false, message: res.message };
    }
    setCompanySeatUsage((prev) => ({
      ...prev,
      [companyId]: res.data!,
    }));
    return { success: true, data: res.data };
  };

  const updateCompanyQuotasV2 = async (
    companyId: string,
    leaderSeatLimit: number,
    hrSeatLimit: number,
    reason?: string
  ): Promise<{ success: boolean; message?: string }> => {
    const res = await v2AdminService.updateCompanyQuotas({
      companyId,
      leaderSeatLimit,
      hrSeatLimit,
      reason,
    });
    if (!res.success || !res.data) {
      const msg = res.message || 'No se pudieron actualizar los cupos.';
      showToast(msg, 'error');
      return { success: false, message: msg };
    }
    setCompanySeatUsage((prev) => ({
      ...prev,
      [companyId]: res.data!,
    }));
    setCompanies((prev) =>
      prev.map((c) =>
        c.id === companyId
          ? {
              ...c,
              leaderSeatLimit: res.data!.company.leaderSeatLimit,
              hrSeatLimit: res.data!.company.hrSeatLimit,
            }
          : c
      )
    );
    showToast('Cupos actualizados en la Base de Datos Central', 'success');
    return { success: true };
  };

  const fetchInvitationsV2 = async (
    companyId: string
  ): Promise<{ success: boolean; invitations?: InvitationItem[]; message?: string }> => {
    if (!companyId) {
      return { success: false, message: 'Empresa requerida.' };
    }
    const res = await v2AdminService.getInvitations(companyId);
    if (!res.success || !res.data) {
      return { success: false, message: res.message };
    }
    setInvitationsByCompany((prev) => ({
      ...prev,
      [companyId]: res.data!.invitations,
    }));
    return { success: true, invitations: res.data.invitations };
  };

  const createInvitationV2 = async (payload: {
    companyId: string;
    email: string;
    role: 'leader' | 'hr';
  }): Promise<{
    success: boolean;
    invitation?: InvitationItem;
    invitationToken?: string;
    invitationPath?: string;
    invitationUrl?: string;
    emailSent?: boolean;
    emailId?: string;
    emailErrorCode?: string;
    emailError?: string;
    message?: string;
  }> => {
    const res = await v2AdminService.createInvitation(payload);
    if (!res.success || !res.data?.invitation) {
      const msg = res.message || 'No se pudo generar la invitación.';
      showToast(msg, 'error');
      return { success: false, message: msg };
    }
    const {
      invitation,
      invitationToken,
      invitationPath,
      invitationUrl,
      emailSent,
      emailId,
      emailErrorCode,
      emailError,
    } = res.data;
    setInvitationsByCompany((prev) => ({
      ...prev,
      [payload.companyId]: [
        invitation,
        ...(prev[payload.companyId] || []).filter((i) => i.id !== invitation.id),
      ],
    }));
    void fetchCompanySeatUsage(payload.companyId);
    if (emailSent) {
      showToast(`Invitación creada y correo enviado a ${invitation.email}`, 'success');
    } else {
      showToast(
        `Invitación creada para ${invitation.email}, pero no fue posible enviar el correo. Comparte el enlace manualmente.`,
        'warning'
      );
    }
    return {
      success: true,
      invitation,
      invitationToken,
      invitationPath,
      invitationUrl,
      emailSent,
      emailId,
      emailErrorCode,
      emailError,
    };
  };

  const revokeInvitationV2 = async (
    invitationId: string,
    companyId: string
  ): Promise<{ success: boolean; message?: string }> => {
    const res = await v2AdminService.revokeInvitation(invitationId);
    if (!res.success || !res.data?.invitation) {
      const msg = res.message || 'No se pudo revocar la invitación.';
      showToast(msg, 'error');
      return { success: false, message: msg };
    }
    setInvitationsByCompany((prev) => ({
      ...prev,
      [companyId]: (prev[companyId] || []).map((i) =>
        i.id === invitationId ? res.data!.invitation : i
      ),
    }));
    void fetchCompanySeatUsage(companyId);
    showToast('Invitación revocada y cupo liberado', 'success');
    return { success: true };
  };

  const markNotificationsAsRead = () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
  };

  const openEmailDrawer = (notification?: NotificationItem) => {
    if (notification) {
      setSelectedEmailForPreview(notification);
    } else {
      setSelectedEmailForPreview(notifications[0] || null);
    }
    setIsEmailDrawerOpen(true);
  };

  const closeEmailDrawer = () => {
    setIsEmailDrawerOpen(false);
  };

  const requestHumanMentor = async (
    reasonText: string,
    isVoiceAudio: boolean = false
  ): Promise<{
    success: boolean;
    message: string;
    notificationId: string;
    whatsappUrl: string;
    realEmailSent?: boolean;
    realEmailError?: string;
  }> => {
    const adminUser = allUsers.find((u) => u.role === 'admin') || {
      id: 'user_admin_tania',
      name: 'Tania Padierna',
      email: 'hola@lidacta.com',
      whatsapp: '+52 55 1234 5678',
    };
    const currentStageNum = (activeMentorship?.currentStage || 1) as StageNumber;
    const currentCaseTitle = activeMentorship?.title || 'Acompañamiento en Lidacta';

    const stageNames: Record<number, string> = {
      1: 'Detectar qué sucede',
      2: 'Analizar perspectivas y habilidades',
      3: 'Diseñar alternativas',
      4: 'Practicar antes de actuar',
      5: 'Actuar (Plan de Acción)',
      6: 'Aprender y reflexionar',
      7: 'Cierre y retroalimentación',
    };

    if (activeMentorship?.isTestSession || currentUser.id === QA_TEST_LEADER_ID) {
      const qaBlockedMsg = 'La solicitud de Asesoría 1:1 no está disponible en sesiones de prueba.';
      showToast(qaBlockedMsg, 'warning');
      return {
        success: false,
        message: qaBlockedMsg,
        notificationId: '',
        whatsappUrl: '',
        realEmailSent: false,
      };
    }

    const verifiedSessionUser = sessionUserRef.current;
    if (
      !isAuthenticatedRef.current ||
      !verifiedSessionUser?.id ||
      verifiedSessionUser.role !== 'leader' ||
      isImpersonating
    ) {
      const authErrMsg = isImpersonating
        ? 'Las solicitudes de Asesoría 1:1 están deshabilitadas en Modo Inspector.'
        : 'Solo líderes con sesión autenticada pueden solicitar Asesoría 1:1.';
      showToast(authErrMsg, 'error');
      return {
        success: false,
        message: authErrMsg,
        notificationId: '',
        whatsappUrl: '',
        realEmailSent: false,
      };
    }

    const csrfToken = csrfTokenRef.current || readCsrfCookie();

    try {
      const resp = await fetch('/api/mentor/request', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
        },
        body: JSON.stringify({
          leaderId: verifiedSessionUser.id,
          leaderName: currentUser.name,
          leaderEmail: verifiedSessionUser.email,
          leaderWhatsapp: currentUser.whatsapp || '',
          leaderPosition: currentUser.position,
          companyId: verifiedSessionUser.companyId,
          companyName: currentUser.companyName,
          currentStage: currentStageNum,
          caseTitle: currentCaseTitle,
          reasonText,
          isVoiceAudio,
        }),
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data?.success) {
        const errMsg =
          data?.message ||
          data?.error ||
          'No se pudo enviar la solicitud de Asesoría 1:1.';
        showToast(errMsg, 'error');
        return {
          success: false,
          message: errMsg,
          notificationId: '',
          whatsappUrl: '',
          realEmailSent: false,
        };
      }

      const returnedId = String(data.requestId || data.notification?.id || '');
      const realEmailSent = Boolean(data.realEmailSent);
      const realEmailError =
        typeof data.realEmailError === 'string' && data.realEmailError.trim()
          ? data.realEmailError.trim()
          : undefined;
      const serverWhatsappUrl =
        typeof data.whatsappUrl === 'string' && data.whatsappUrl
          ? data.whatsappUrl
          : `https://wa.me/${(adminUser.whatsapp || '+52 55 1234 5678').replace(/[^0-9]/g, '')}?text=${encodeURIComponent(
              `🚨 *LIDACTA: Solicitud de Asesoría 1:1*\n*Líder:* ${currentUser.name}\n*Empresa:* ${currentUser.companyName}\n*Etapa:* ${currentStageNum} (${stageNames[currentStageNum]})\n*Motivo:* ${reasonText}`
            )}`;

      let persistNoteWarning = '';
      if (activeMentorship) {
        const targetSession =
          mentorshipsRef.current.find((m) => m.id === activeMentorship.id) || activeMentorship;
        const confirmTs = new Date().toISOString();
        const safeReqKey = (returnedId || `${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '_');

        const leaderNoteMsg = {
          id: `msg_1on1_${safeReqKey}_lead_req`,
          caseId: targetSession.id,
          mentorshipId: targetSession.id,
          sender: 'leader' as const,
          text: `[Solicitud de Asesoría 1:1 enviada a ${adminUser.name || 'Tania Padierna'}]\nMotivo: "${reasonText}"`,
          timestamp: confirmTs,
          stage: currentStageNum,
        };

        const emailDeliveryNote = realEmailSent
          ? `Se notificó por correo electrónico (${adminUser.email || 'hola@lidacta.com'}) y quedó registrada en el Panel de Mentoría`
          : `Tu solicitud quedó registrada en el Panel de Mentoría (el envío automático por correo no estuvo disponible en este momento)`;

        const lidactaConfirmMsg = {
          id: `msg_1on1_${safeReqKey}_lid_confirm`,
          caseId: targetSession.id,
          mentorshipId: targetSession.id,
          sender: 'lidacta' as const,
          text: `He recibido tu solicitud para una Asesoría 1:1, ${currentUser.name}. ${emailDeliveryNote} para ${adminUser.name || 'Tania Padierna'} (Dirección de Mentoría) con tu contexto de la Etapa ${currentStageNum}. Nos pondremos en contacto contigo a la brevedad. Tu conversación sigue siendo 100% confidencial.`,
          timestamp: confirmTs,
          stage: currentStageNum,
        };

        const authGuard = assertAuthenticatedMentorshipWriter();
        if (!authGuard.allowed) {
          persistNoteWarning =
            authGuard.message ||
            'No se pudieron guardar los mensajes de confirmación en PostgreSQL.';
          setMentorshipsError(persistNoteWarning);
          showToast(persistNoteWarning, 'error');
        } else {
          const appendRes = await mentorshipService.appendMessages({
            mentorshipId: targetSession.id,
            messages: [leaderNoteMsg, lidactaConfirmMsg],
            expectedVersion: getMentorshipVersion(targetSession),
            lastActiveAt: confirmTs,
            csrfToken: authGuard.csrfToken || csrfToken,
          });
          if (appendRes.success && appendRes.data) {
            applyServerMessagesToState(
              targetSession.id,
              appendRes.data.version,
              appendRes.data.allMessages,
              confirmTs
            );
          } else {
            persistNoteWarning =
              appendRes.message ||
              'La solicitud se registró, pero no se pudieron guardar los mensajes de confirmación en PostgreSQL.';
            setMentorshipsError(persistNoteWarning);
            showToast(persistNoteWarning, 'error');
          }
        }
      }

      const baseSuccessMsg = data.message || 'Solicitud registrada exitosamente.';
      return {
        success: true,
        message: persistNoteWarning
          ? `${baseSuccessMsg} (${persistNoteWarning})`
          : baseSuccessMsg,
        notificationId: returnedId,
        whatsappUrl: serverWhatsappUrl,
        realEmailSent,
        realEmailError,
      };
    } catch {
      const networkErr =
        'No se pudo registrar la solicitud de Asesoría 1:1 en el servidor. Intenta nuevamente.';
      showToast(networkErr, 'error');
      return {
        success: false,
        message: networkErr,
        notificationId: '',
        whatsappUrl: '',
        realEmailSent: false,
      };
    }
  };

  const updateMentorRequestStatus = async (
    notificationId: string,
    status: 'pendiente' | 'contactado' | 'atendido',
    notes?: string
  ): Promise<{ success: boolean; message?: string }> => {
    const isAdmin = isVerifiedAdminSession({
      isAuthenticated: isAuthenticatedRef.current,
      sessionUser: sessionUserRef.current,
    });
    if (!isAdmin || isImpersonating) {
      const errMsg =
        'Solo la administradora autenticada puede actualizar el estatus de solicitudes de mentoría.';
      showToast(errMsg, 'error');
      return { success: false, message: errMsg };
    }

    const csrfToken = csrfTokenRef.current || readCsrfCookie();

    try {
      const res = await fetch('/api/notifications/status', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
        },
        body: JSON.stringify({ notificationId, status, notes }),
      });

      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        const errMsg =
          data?.message ||
          data?.error ||
          'No se pudo actualizar el estatus de la notificación.';
        showToast(errMsg, 'error');
        return { success: false, message: errMsg };
      }

      if (Array.isArray(data.notifications)) {
        const serverList = data.notifications as NotificationItem[];
        setNotifications((prev) => {
          const serverMap = new Map(serverList.map((n) => [n.id, n]));
          const localOnly = prev.filter(
            (n) => !serverMap.has(n.id) && n.type !== 'mentor_request'
          );
          return [...serverList, ...localOnly];
        });
      } else if (data.notification) {
        const updatedItem = data.notification as NotificationItem;
        setNotifications((prev) =>
          prev.map((n) => (n.id === updatedItem.id ? updatedItem : n))
        );
      }

      return { success: true };
    } catch {
      const networkErr = 'No se pudo sincronizar el cambio de estatus con el servidor.';
      showToast(networkErr, 'error');
      return { success: false, message: networkErr };
    }
  };

  const login = async (
    email: string,
    password: string
  ): Promise<{ success: boolean; cancelled?: boolean; message?: string; code?: string }> => {
    const controller = getAuthController();
    const res = await controller.login(email, password);
    authGenerationRef.current = controller.getGeneration();
    if (!res.success) {
      return {
        success: false,
        cancelled: res.cancelled,
        code: res.code,
        message:
          res.message ||
          'No se pudo iniciar sesión. Verifica tus credenciales.',
      };
    }

    return { success: true };
  };

  const isProfileComplete = useMemo(
    () =>
      evaluateIsProfileComplete({
        currentUser,
        forceCompletedUserIds,
      }),
    [currentUser, forceCompletedUserIds]
  );

  const completeUserProfile = async (data: {
    name?: string;
    companyName: string;
    area?: string;
    position?: string;
    birthDate?: string;
    fechaNacimiento?: string;
    directReports?: number;
    personasACargo?: number;
    whatsapp: string;
  }): Promise<{ success: boolean; message?: string }> => {
    if (!isAuthenticatedRef.current || !sessionUserRef.current?.id) {
      const authErr = 'Debes tener una sesión autenticada activa para completar tu perfil.';
      showToast(authErr, 'error');
      return { success: false, message: authErr };
    }

    const { name, companyName, area, position, birthDate, fechaNacimiento, directReports, personasACargo, whatsapp } = data;

    const cleanName = String(name || currentUser.name || '').trim() || 'Usuario Lidacta';
    const profileCompany = resolveProfileCompletionCompany({
      companyId: currentUser.companyId,
      companyName: companyName || currentUser.companyName,
      companies,
    });
    if (!profileCompany.valid) {
      showToast(profileCompany.errorMessage, 'error');
      return { success: false, message: profileCompany.errorMessage };
    }
    const cleanCompanyId = profileCompany.companyId;
    const cleanCompany = profileCompany.companyName;

    // Normalize date: accepts YYYY-MM-DD or DD/MM/YYYY without throwing
    const rawBirthDate = birthDate || fechaNacimiento || currentUser.birthDate || '1990-01-01';
    let cleanBirthDate = '1990-01-01';
    const dmy = String(rawBirthDate).trim().match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (dmy) {
      cleanBirthDate = `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    } else {
      cleanBirthDate = String(rawBirthDate).trim() || '1990-01-01';
    }

    // Sanitize WhatsApp: clean spaces and non-numerics while preserving leading '+'
    const rawPhone = String(whatsapp !== undefined && whatsapp !== null ? whatsapp : (currentUser.whatsapp || '')).trim();
    const hasPlus = rawPhone.startsWith('+');
    const digitsOnly = rawPhone.replace(/[^\d]/g, '');
    const cleanWhatsapp = digitsOnly ? (hasPlus ? `+${digitsOnly}` : digitsOnly) : (rawPhone || 'Sin especificar');

    const cleanArea = String(area !== undefined && area !== null ? area : (currentUser.area || '')).trim() || 'Operaciones';
    const cleanPosition = String(position !== undefined && position !== null ? position : (currentUser.position || '')).trim() || 'Líder Operativo';

    // Parse personasACargo safely (parseInt(val) || 0)
    const rawReports = personasACargo !== undefined ? personasACargo : (directReports !== undefined ? directReports : (currentUser.directReports ?? 0));
    const parsedReports = parseInt(String(rawReports), 10);
    const cleanReports = isNaN(parsedReports) ? 0 : Math.max(0, parsedReports);

    // Esperar confirmación real del servidor antes de marcar como completado o actualizar estado
    const res = await userService.completeProfile({
      userId: currentUser.id,
      email: currentUser.email,
      name: cleanName,
      companyName: cleanCompany,
      area: cleanArea,
      position: cleanPosition,
      birthDate: cleanBirthDate,
      fechaNacimiento: cleanBirthDate,
      directReports: cleanReports,
      personasACargo: cleanReports,
      whatsapp: cleanWhatsapp,
    });

    if (!res.success) {
      const errorMsg = res.message || 'No se pudo guardar y completar tu perfil en el servidor.';
      showToast(errorMsg, 'error');
      return { success: false, message: errorMsg };
    }

    const updatedUser: UserProfile = res.user
      ? (() => {
          const { password: _ignoredServerPass, ...savedWithoutPassword } = res.user as UserProfile & {
            password?: string;
          };
          return {
            ...savedWithoutPassword,
            id: currentUser.id,
            email: currentUser.email,
            role: currentUser.role,
            companyId: currentUser.companyId || savedWithoutPassword.companyId,
            accountClassification:
              currentUser.accountClassification || savedWithoutPassword.accountClassification,
          };
        })()
      : {
          ...currentUser,
          name: cleanName,
          companyName: cleanCompany,
          area: cleanArea,
          position: cleanPosition,
          birthDate: cleanBirthDate,
          directReports: cleanReports,
          whatsapp: cleanWhatsapp,
          isProfileCompleted: true,
          isProfileComplete: true,
        };

    forceCompleteProfile(updatedUser.id);
    setSessionUser(updatedUser);
    sessionUserRef.current = updatedUser;
    setCurrentUserId(updatedUser.id);
    currentUserIdRef.current = updatedUser.id;

    if (Array.isArray(res.users) && res.users.length > 0) {
      setAllUsers(stripSensitiveUserFields(res.users));
    } else {
      setAllUsers((prev) => {
        const idx = prev.findIndex((u) => u.id === updatedUser.id || u.email.toLowerCase() === updatedUser.email.toLowerCase());
        if (idx !== -1) {
          const copy = [...prev];
          copy[idx] = updatedUser;
          return copy;
        }
        return [updatedUser, ...prev];
      });
    }

    const { password: _ignoredProfilePassword, ...safeUpdatedUser } = updatedUser;
    try {
      localStorage.setItem(`lidacta_profile_completed_${safeUpdatedUser.id}`, 'true');
      localStorage.setItem(`lidacta_profile_completed_${safeUpdatedUser.email.toLowerCase()}`, 'true');
      sessionStorage.setItem(`lidacta_profile_completed_${safeUpdatedUser.id}`, 'true');
      sessionStorage.setItem(`${STORAGE_KEY_PREFIX}current_user_id`, safeUpdatedUser.id);
      if (
        safeUpdatedUser.id === 'user_leader_carlos' ||
        safeUpdatedUser.email.toLowerCase().includes('carlos.mendoza')
      ) {
        localStorage.setItem('carlosProfileCompleted', 'true');
        localStorage.setItem('lidacta_v2_carlosProfileCompleted', 'true');
      }
    } catch {}

    setCompanies((prev) => {
      const exists = prev.some(
        (c) => c.id === cleanCompanyId || c.name.toLowerCase() === cleanCompany.toLowerCase()
      );
      if (!exists) {
        const newComp: CompanyContext = {
          id: cleanCompanyId,
          name: cleanCompany,
          industry: 'Sector General',
          values: 'Compromiso y excelencia operativa',
          philosophy: 'Liderazgo operativo en acción',
          expectedCompetencies: ['Comunicación Asertiva', 'Gestión de Equipos'],
          culture: 'Colaborativa y enfocada en resultados',
          workRhythm: 'Operativo dinámico',
          webLinks: [],
          attachments: [],
          updatedAt: new Date().toISOString().split('T')[0],
        };
        const next = [...prev, newComp];
        try {
          localStorage.setItem(`${STORAGE_KEY_PREFIX}companies`, JSON.stringify(next));
        } catch {}
        return next;
      }
      return prev.map((c) => (c.id === currentUser.companyId ? { ...c, name: cleanCompany } : c));
    });

    // Los datos canónicos de nombre/empresa/área viven en users y companies;
    // las mentorías conservan el snapshot registrado en PostgreSQL al crearse.

    showToast('¡Perfil completado y guardado correctamente!', 'success');
    openRoleWelcomeModal(updatedUser.role, updatedUser.name);
    return { success: true };
  };

  const updateUserProfile = async (
    userId: string,
    updates: Partial<UserProfile>
  ): Promise<{ success: boolean; message?: string }> => {
    if (!updates.name || !updates.name.trim()) {
      return { success: false, message: 'El nombre completo es obligatorio.' };
    }
    if (!updates.email || !updates.email.trim()) {
      return { success: false, message: 'El correo electrónico es obligatorio.' };
    }

    const cleanName = updates.name.trim();
    const cleanEmail = updates.email.trim().toLowerCase();
    const cleanWhatsapp = updates.whatsapp !== undefined ? updates.whatsapp.trim() : '';

    const payload: Partial<UserProfile> = {
      name: cleanName,
      email: cleanEmail,
      whatsapp: cleanWhatsapp,
      position: updates.position !== undefined ? updates.position.trim() : undefined,
      companyName: updates.companyName !== undefined ? updates.companyName.trim() : undefined,
      area: updates.area !== undefined ? updates.area.trim() : undefined,
      birthDate: updates.birthDate !== undefined ? updates.birthDate.trim() : undefined,
      directReports: updates.directReports !== undefined ? Number(updates.directReports) : undefined,
      isProfileCompleted: true,
      isProfileComplete: true,
    };

    const res = await userService.updateUser(userId, payload);
    if (!res.success) {
      showToast(res.message || 'Error al guardar cambios en la base de datos central.', 'error');
      return { success: false, message: res.message };
    }

    if (Array.isArray(res.users) && res.users.length > 0) {
      setAllUsers(stripSensitiveUserFields(res.users));
    }

    if (res.user && sessionUserRef.current?.id === userId) {
      const { password: _ignoredPass, ...safeResUser } = res.user as UserProfile & {
        password?: string;
      };
      setSessionUser((prev) => (prev ? { ...prev, ...safeResUser } : prev));
    }

    if (updates.companyName) {
      setCompanies((prev) =>
        prev.map((c) =>
          c.id === (updates.companyId || currentUser.companyId)
            ? { ...c, name: updates.companyName!.trim() }
            : c
        )
      );
    }

    // No mutar copias locales de mentorías: nombre/empresa/área canónicos se
    // actualizan en users/companies y las mentorías mantienen su snapshot de servidor.

    showToast('Perfil actualizado correctamente en la Base de Datos Central', 'success');
    return { success: true, message: 'Perfil actualizado correctamente en la Base de Datos Central' };
  };

  const logout = async (): Promise<void> => {
    const controller = getAuthController();
    const activeCsrfToken = csrfTokenRef.current;
    const logoutPromise = controller.logout(activeCsrfToken);
    authGenerationRef.current = controller.getGeneration();
    await logoutPromise;
  };

  const createUser = async (userData: {
    name: string;
    email: string;
    role: UserRole;
    companyId?: string;
    companyName?: string;
    position?: string;
    area?: string;
    birthDate?: string;
    directReports?: number;
    whatsapp?: string;
    status?: 'active' | 'inactive';
    password?: string;
  }): Promise<{ success: boolean; message?: string; user?: UserProfile }> => {
    const cleanName = userData.name.trim();
    const cleanEmail = userData.email.trim().toLowerCase();

    if (!cleanName) {
      showToast('El nombre completo es obligatorio.', 'error');
      return { success: false, message: 'El nombre completo es obligatorio.' };
    }
    if (!cleanEmail || !cleanEmail.includes('@')) {
      showToast('Ingresa un correo electrónico válido.', 'error');
      return { success: false, message: 'Ingresa un correo electrónico válido.' };
    }

    const strictCompany = resolveStrictCompanyInput({
      companyId: userData.companyId,
      companyName: userData.companyName,
      companies,
    });
    if (!strictCompany.valid) {
      showToast(strictCompany.errorMessage, 'error');
      return { success: false, message: strictCompany.errorMessage };
    }
    const targetCompanyId = strictCompany.companyId;
    const targetCompanyName = strictCompany.companyName;

    const res = await userService.createUser({
      name: cleanName,
      email: cleanEmail,
      role: userData.role,
      companyId: targetCompanyId,
      companyName: targetCompanyName,
      position: userData.position || (userData.role === 'leader' ? 'Líder de Equipo' : userData.role === 'hr' ? 'Gestión Humana' : 'Administrador'),
      area: userData.area || (userData.role === 'leader' ? 'Operaciones' : ''),
      birthDate: userData.birthDate || '1990-01-01',
      directReports: userData.directReports !== undefined ? Number(userData.directReports) : (userData.role === 'leader' ? 5 : 0),
      whatsapp: userData.whatsapp || '',
      status: userData.status || 'active',
      password: userData.password || '',
    });

    if (!res.success) {
      showToast(res.message || 'Error al guardar usuario en la base de datos central.', 'error');
      return { success: false, message: res.message || 'Error en el servidor central al crear usuario.' };
    }

    if (Array.isArray(res.users) && res.users.length > 0) {
      setAllUsers(res.users);
    } else if (res.user) {
      setAllUsers((prev) => [res.user!, ...prev.filter((u) => u.id !== res.user!.id)]);
    }

    const createdUser: UserProfile = res.user || {
      id: `user_${Date.now()}`,
      name: cleanName,
      email: cleanEmail,
      role: userData.role,
      companyId: targetCompanyId,
      companyName: targetCompanyName,
      position: userData.position || 'Líder',
      createdAt: new Date().toISOString(),
      status: userData.status || 'active',
    };

    showToast('Usuario creado correctamente en la Base de Datos Central', 'success');

    // Trigger Welcome in-app simulated email message
    const welcomeEmailBody = `¡Hola ${createdUser.name}!\n\nTe damos una cálida bienvenida a Lidacta: Desarrollo de Liderazgo en acción.\n\nTu cuenta ha sido creada exitosamente asociada a ${createdUser.companyName}.\nEn Lidacta cuentas con un espacio 100% seguro y confidencial donde podrás analizar situaciones reales de tu día a día, practicar tus conversaciones y tomar acciones que fortalezcan tu autonomía como líder.\n\nRecursos Humanos únicamente recibirá indicadores agregados de uso, sin acceso a tus conversaciones privadas.\n\n¡Estamos listos para acompañarte en tu próximo reto!\n\nAtentamente,\nEl Equipo de Lidacta`;

    setWelcomeModalData({
      user: createdUser,
      emailText: welcomeEmailBody,
    });

    return { success: true, message: res.message, user: createdUser };
  };

  const updateUser = async (
    userId: string,
    updates: Partial<UserProfile>
  ): Promise<{ success: boolean; message?: string; user?: UserProfile }> => {
    if (updates.name !== undefined && !updates.name.trim()) {
      showToast('El nombre completo es obligatorio.', 'error');
      return { success: false, message: 'El nombre completo es obligatorio.' };
    }
    if (updates.email !== undefined && (!updates.email.trim() || !updates.email.includes('@'))) {
      showToast('Ingresa un correo electrónico válido.', 'error');
      return { success: false, message: 'Ingresa un correo electrónico válido.' };
    }

    const res = await userService.updateUser(userId, updates);
    if (!res.success) {
      showToast(res.message || 'Error al actualizar usuario en la Base de Datos Central.', 'error');
      return { success: false, message: res.message || 'Error al actualizar usuario.' };
    }

    if (Array.isArray(res.users) && res.users.length > 0) {
      setAllUsers(res.users);
    } else if (res.user) {
      setAllUsers((prev) => prev.map((u) => (u.id === userId ? { ...u, ...res.user! } : u)));
    }

    showToast('Perfil actualizado correctamente en la Base de Datos Central', 'success');
    return { success: true, message: res.message, user: res.user };
  };

  const deleteUser = async (userId: string): Promise<{ success: boolean; message?: string }> => {
    if (userId === 'user_admin_tania') {
      const msg = 'No se puede desactivar la cuenta principal de administración (Tania Padierna).';
      showToast(msg, 'error');
      return { success: false, message: msg };
    }

    const res = await userService.deactivateUserV2(userId);
    if (!res.success) {
      showToast(res.message || 'Error al desactivar usuario en la base de datos central.', 'error');
      return { success: false, message: res.message || 'Error al desactivar usuario.' };
    }

    setAllUsers((prev) =>
      prev.map((u) => (u.id === userId ? { ...u, status: 'inactive' as const } : u))
    );

    if (impersonatedUser?.id === userId) {
      setImpersonatedUser(null);
      try {
        sessionStorage.removeItem(`${STORAGE_KEY_PREFIX}impersonated_user`);
      } catch {}
    }

    void refreshUsers();
    showToast('Usuario desactivado y sesiones revocadas en la Base de Datos Central', 'success');
    return { success: true, message: res.message };
  };

  const sendProfileInvite = async (user: {
    id?: string;
    email: string;
    name: string;
    companyId?: string;
    companyName?: string;
    role?: string;
  }): Promise<{ success: boolean; message: string; emailId?: string }> => {
    const directUrl = `${window.location.origin}/complete-profile`;
    const subject = 'Te invitan a completar tu perfil en Lidacta';

    try {
      const payload = buildProfileInvitePayload(user, directUrl);
      const csrfToken = csrfTokenRef.current || readCsrfCookie();

      const res = await fetch('/api/user/complete-profile', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
        },
        body: JSON.stringify(payload),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        const errMessage = safeString(
          data?.message || data?.error,
          'Las invitaciones legacy están deshabilitadas por seguridad. Utiliza el flujo oficial de Invitaciones V2.'
        );
        showToast(errMessage, 'error');
        return {
          success: false,
          message: errMessage,
        };
      }

      const emailId = typeof data.emailId === 'string' ? data.emailId : undefined;
      const inviteNotif: NotificationItem = {
        id: `notif_invite_${Date.now()}`,
        recipientRole: (user.role as UserRole) || 'leader',
        recipientUserId: user.id,
        companyId: user.companyId || '',
        title: `Invitación de perfil enviada a ${user.name}`,
        message: `Se envió correo a ${user.email} con enlace directo para completar su perfil de liderazgo.`,
        type: 'registration',
        timestamp: new Date().toISOString(),
        read: false,
        emailSimulated: {
          from: 'Lidacta <notificaciones@taniapadierna.com>',
          to: user.email,
          replyTo: 'hola@lidacta.com',
          subject,
          bodyText: `¡Hola ${user.name}!\n\nLa administración de ${user.companyName || 'tu empresa'} te ha invitado a formar parte del programa directivo en Lidacta.\n\nPara habilitar tu acceso seguro y comenzar tu proceso de acompañamiento directivo personalizado, por favor ingresa al siguiente enlace y completa los datos de tu entorno operativo (Área, Puesto, WhatsApp y Personas a Cargo):\n\n${directUrl}\n\nDatos de acceso:\nUsuario: ${user.email}\nEmpresa: ${user.companyName || 'Lidacta'}\n\nEl contenido de tus conversaciones es privado y confidencial.\n\nAtentamente,\nEl Equipo de Lidacta`,
          realEmailSent: true,
          realEmailId: emailId,
        },
      };
      setNotifications((prev) => [inviteNotif, ...prev]);
      showToast(`Correo de invitación para completar perfil enviado a ${user.email}`, 'success');

      return {
        success: true,
        emailId,
        message: `Correo de invitación para completar perfil enviado a ${user.email}`,
      };
    } catch (err: any) {
      const errMessage = safeString(
        err?.message,
        'No se pudo enviar la invitación legacy.'
      );
      showToast(errMessage, 'error');
      return {
        success: false,
        message: errMessage,
      };
    }
  };

  return (
    <LidactaContext.Provider
      value={{
        sessionUser,
        currentUser,
        allUsers,
        companies,
        mentorships,
        activeMentorship,
        isLoadingMentorships,
        mentorshipsError,
        mentorshipsSource,
        refreshMentorships,
        notifications,
        unreadNotificationsCount,
        isSendingMessage,
        isAdvancingStage,
        isEmailDrawerOpen,
        isProfileModalOpen,
        openProfileModal,
        closeProfileModal,
        isLeaderProfileModalOpen,
        openLeaderProfileModal,
        closeLeaderProfileModal,
        updateUserProfile,
        selectedEmailForPreview,
        showNewUserModal,
        welcomeModalData,
        roleWelcomeModalData,
        openRoleWelcomeModal,
        closeRoleWelcomeModal,
        toast,
        showToast,
        hideToast,
        isAuthenticated,
        isCheckingSession,
        isProfileComplete,
        forceCompleteProfile,
        sendProfileInvite,
        login,
        logout,
        impersonatedUser,
        isImpersonating,
        impersonateUser,
        impersonateRole,
        stopImpersonation,
        openQaSessionViewer,
        createTestSessionAtStage,
        deleteTestSession,
        clearAllTestSessions,
        completeUserProfile,
        switchUser,
        createNewUser,
        createUser,
        updateUser,
        deleteUser,
        setShowNewUserModal,
        closeWelcomeModal,
        setActiveMentorshipId,
        startNewMentorship,
        sendMessageInActiveSession,
        advanceStage,
        setStageReadyToAdvance,
        updateActionPlan,
        markActionCompleted,
        respondStage6ExecutionCheck,
        saveLearnings,
        updateCompanyContext,
        addCompany,
        createCompanyV2,
        refreshCompanies,
        companySeatUsage,
        invitationsByCompany,
        fetchCompanySeatUsage,
        updateCompanyQuotasV2,
        fetchInvitationsV2,
        createInvitationV2,
        revokeInvitationV2,
        markNotificationsAsRead,
        openEmailDrawer,
        closeEmailDrawer,
        requestHumanMentor,
        updateMentorRequestStatus,
        refreshUsers,
        isSyncingUsers,
        isDbConnected,
        lastDbSync,
        dbLatencyMs,
        recommendedResources,
        recordResourceRecommendation,
        systemAlerts,
        triggerTherapeuticAlert,
        checkAndProcessStage5FollowUps,
        triggerStage5FollowUpCheck,
        retrySendFinalReportEmail,
      }}
    >
      {children}
    </LidactaContext.Provider>
  );
};

export const useLidacta = () => {
  const context = useContext(LidactaContext);
  if (!context) {
    throw new Error('useLidacta must be used within a LidactaProvider');
  }
  return context;
};
