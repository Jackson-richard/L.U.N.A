const IS_DEV_RUNTIME =
  typeof __DEV__ !== 'undefined' ? __DEV__ : process.env.NODE_ENV !== 'production';

const rawEnvBackendUrl = (
  process.env.EXPO_PUBLIC_BACKEND_URL ??
  process.env.EXPO_PUBLIC_API_URL ??
  (IS_DEV_RUNTIME ? 'http://10.0.2.2:8000' : '')
)
  .trim()
  .replace(/\/+$/, '');

let runtimeBackendUrlOverride: string | null = null;

export function isValidBackendUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  return /^https?:\/\/[A-Za-z0-9.\-_:\[\]]+(?:\/.*)?$/i.test(trimmed);
}

export function isLocalhostOrEmulatorUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return (
    !lower ||
    lower.includes('10.0.2.2') ||
    lower.includes('localhost') ||
    lower.includes('127.0.0.1')
  );
}

export function normalizeBackendBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

export function setRuntimeBackendUrlOverride(url: string | null): void {
  if (!url || !url.trim()) {
    runtimeBackendUrlOverride = null;
    return;
  }
  const normalized = normalizeBackendBaseUrl(url);
  if (!isValidBackendUrl(normalized)) {
    throw new Error('Enter a valid URL starting with http:// or https://.');
  }
  runtimeBackendUrlOverride = normalized;
}

export function getActiveBackendBaseUrl(): string {
  return runtimeBackendUrlOverride ?? rawEnvBackendUrl;
}

export const AppConfig = {
  appName: 'L.U.N.A.',
  displayName: 'LUNA',
  appSubtitle: 'Personal AI Companion',
  appVersion: '1.0.0',
  phase: 10,
  isDevBuild: IS_DEV_RUNTIME,
  companionDefaultUserLabel: 'Explorer',
  backendBaseUrl: rawEnvBackendUrl,
  isBackendRemoteConfigured:
    isValidBackendUrl(rawEnvBackendUrl) && !isLocalhostOrEmulatorUrl(rawEnvBackendUrl),
  // Never bundle development access tokens into production release binaries.
  devAccessToken: IS_DEV_RUNTIME ? (process.env.EXPO_PUBLIC_LUNA_DEV_TOKEN ?? '') : '',
  supabaseUrl: (process.env.EXPO_PUBLIC_SUPABASE_URL ?? '').trim().replace(/\/+$/, ''),
  supabasePublishableKey: (process.env.EXPO_PUBLIC_SUPABASE_KEY ?? '').trim(),
  cognitiveRequestTimeoutMs: 30000,
  voiceRequestTimeoutMs: 25000,
  memoryRequestTimeoutMs: 20000,
  workflowRequestTimeoutMs: 25000,
  defaultConversationRetentionDays: 30,
} as const;
