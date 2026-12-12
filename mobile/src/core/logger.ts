export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface SanitizedLogEntry {
  timestamp: string;
  level: LogLevel;
  scope: string;
  message: string;
  meta?: Record<string, unknown>;
}

const MAX_RECENT_LOGS = 40;
const recentLogs: SanitizedLogEntry[] = [];

const SECRET_PATTERNS = [
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /\bsb_secret_[A-Za-z0-9\-_]+/g,
  /\bAIza[0-9A-Za-z\-_]{15,}/g,
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9\-_]{15,}/g,
];

function sanitizeText(input: string): string {
  let clean = input;
  for (const pat of SECRET_PATTERNS) {
    clean = clean.replace(pat, '[REDACTED]');
  }
  return clean.slice(0, 400);
}

function sanitizeMeta(meta?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    const lower = key.toLowerCase();
    if (
      lower.includes('token') ||
      lower.includes('secret') ||
      lower.includes('password') ||
      lower.includes('apikey') ||
      lower.includes('authorization')
    ) {
      result[key] = '[REDACTED]';
    } else if (typeof value === 'string') {
      result[key] = sanitizeText(value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

function emit(level: LogLevel, scope: string, message: string, meta?: Record<string, unknown>) {
  const safeMessage = sanitizeText(message);
  const safeMeta = sanitizeMeta(meta);
  const payload: SanitizedLogEntry = {
    timestamp: new Date().toISOString(),
    level,
    scope,
    message: safeMessage,
    ...(safeMeta ? { meta: safeMeta } : {}),
  };

  recentLogs.push(payload);
  if (recentLogs.length > MAX_RECENT_LOGS) {
    recentLogs.shift();
  }

  if (level === 'error') {
    console.error(JSON.stringify(payload));
  } else if (level === 'warn') {
    console.warn(JSON.stringify(payload));
  } else if (__DEV__) {
    console.log(JSON.stringify(payload));
  }
}

export function getRecentSanitizedLogs(): SanitizedLogEntry[] {
  return [...recentLogs];
}

export function clearSanitizedLogs(): void {
  recentLogs.length = 0;
}

export const logger = {
  debug: (scope: string, message: string, meta?: Record<string, unknown>) =>
    emit('debug', scope, message, meta),
  info: (scope: string, message: string, meta?: Record<string, unknown>) =>
    emit('info', scope, message, meta),
  warn: (scope: string, message: string, meta?: Record<string, unknown>) =>
    emit('warn', scope, message, meta),
  error: (scope: string, message: string, meta?: Record<string, unknown>) =>
    emit('error', scope, message, meta),
};
