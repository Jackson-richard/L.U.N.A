import type { MemoryCategory, MemoryPrivacyPreferences, MemorySourceType } from '@/core/types';

export const DEFAULT_MEMORY_PRIVACY_PREFERENCES: MemoryPrivacyPreferences = {
  memoryEnabled: true,
  autoExtractEnabled: true,
  explicitOnlyMode: false,
  requireSensitiveConfirmation: true,
  cloudSyncEnabled: true,
  retentionDays: null,
  excludedCategories: [],
};

const SECRET_PATTERNS: RegExp[] = [
  /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}\b/,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
  /\bsb_(?:secret|publishable)_[A-Za-z0-9_-]{12,}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:password|passcode|pin|otp|secret\s*key|access\s*token|api\s*key|cvv)\s*(?:is|=|:)\s*\S{3,}/i,
  /\b(?:\d[ -]*?){13,16}\b/,
];

const SENSITIVE_PATTERNS: RegExp[] = [
  /\b(?:ssn|social\s+security|aadhaar|passport\s+number|pan\s+card)\b/i,
  /\b(?:bank\s+account|routing\s+number|ifsc|iban|salary|income\s+is)\b/i,
  /\b(?:diagnosis|prescription|medication|medical\s+record)\b/i,
];

export function inspectMemoryPrivacy(
  text: string,
  prefs: MemoryPrivacyPreferences,
  explicitConfirmed: boolean,
): { allowed: boolean; isCredential: boolean; requiresConfirmation: boolean; error?: string } {
  for (const pat of SECRET_PATTERNS) {
    if (pat.test(text)) {
      return {
        allowed: false,
        isCredential: true,
        requiresConfirmation: false,
        error:
          'For your security, passwords, PINs, OTPs, payment cards, and API keys cannot be saved in L.U.N.A. memory.',
      };
    }
  }

  if (prefs.requireSensitiveConfirmation && !explicitConfirmed) {
    if (SENSITIVE_PATTERNS.some((pat) => pat.test(text))) {
      return {
        allowed: false,
        isCredential: false,
        requiresConfirmation: true,
        error:
          'Sensitive financial, ID, or health details require explicit confirmation before saving.',
      };
    }
  }

  return { allowed: true, isCredential: false, requiresConfirmation: false };
}

export function assertLocalMemoryPolicyAllowed(params: {
  title: string;
  content: string;
  category: MemoryCategory;
  sourceType: MemorySourceType;
  prefs: MemoryPrivacyPreferences;
  explicitConfirmed: boolean;
}): void {
  const { title, content, category, sourceType, prefs, explicitConfirmed } = params;
  if (!prefs.memoryEnabled) {
    throw new Error('Long-term memory is turned off in Privacy Settings.');
  }
  const isAutomatic =
    sourceType === 'conversation' ||
    sourceType === 'voice' ||
    sourceType === 'proactive' ||
    sourceType === 'task_pattern';
  if (isAutomatic && (prefs.explicitOnlyMode || !prefs.autoExtractEnabled)) {
    throw new Error('Automatic memory extraction is disabled by your Privacy Settings.');
  }
  if (prefs.excludedCategories.includes(category)) {
    throw new Error(`Category ${category} is excluded in your Privacy Settings.`);
  }
  const check = inspectMemoryPrivacy(`${title}\n${content}`, prefs, explicitConfirmed);
  if (!check.allowed) {
    throw new Error(check.error ?? 'Memory storage blocked by privacy policy.');
  }
}

export function inferMemoryCategoryLocal(text: string): MemoryCategory {
  const lower = text.toLowerCase();
  if (/\b(?:always|never|don't|do not|speak in|respond in|call me)\b/.test(lower)) {
    return 'INSTRUCTION';
  }
  if (/\b(?:i prefer|i like|i dislike|favorite|preferred)\b/.test(lower)) {
    return 'PREFERENCE';
  }
  if (/\b(?:my goal|aiming to|want to achieve|milestone|working toward)\b/.test(lower)) {
    return 'GOAL';
  }
  if (/\b(?:usually|every morning|every evening|routine|habit|workflow)\b/.test(lower)) {
    return 'PROCEDURAL';
  }
  if (/\b(?:my sister|my brother|my wife|my husband|my manager|my friend|mentor)\b/.test(lower)) {
    return 'RELATIONSHIP';
  }
  if (/\b(?:yesterday|last week|earlier today|discussed)\b/.test(lower)) {
    return 'EPISODIC';
  }
  return 'SEMANTIC';
}

export function normalizeMemoryHashLocal(category: MemoryCategory, content: string): string {
  const clean = content.trim().toLowerCase().replace(/\s+/g, ' ');
  return `${category}::${clean}`;
}
