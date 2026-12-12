import { AppConfig, getActiveBackendBaseUrl, isValidBackendUrl } from '@/core/config';
import { authService } from '@/engines/auth/authService';

export class BackendConfigurationError extends Error {
  constructor(
    message = 'LUNA cloud service is not connected yet. Add your server URL in Settings or check your network.',
  ) {
    super(message);
    this.name = 'BackendConfigurationError';
  }
}

export function resolveBackendUrl(path: string): string {
  const baseUrl = getActiveBackendBaseUrl();
  if (!isValidBackendUrl(baseUrl)) {
    throw new BackendConfigurationError();
  }
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${baseUrl}${normalizedPath}`;
}

export function resolveBackendWebSocketUrl(path: string): string {
  const httpUrl = resolveBackendUrl(path);
  return httpUrl.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://');
}

export async function buildBackendHeaders(options?: {
  accessToken?: string;
  contentType?: string;
}): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  if (options?.contentType !== '') {
    headers['Content-Type'] = options?.contentType ?? 'application/json';
  }
  if (AppConfig.devAccessToken) {
    headers['X-Luna-Token'] = AppConfig.devAccessToken;
  }

  let bearer = options?.accessToken;
  if (!bearer) {
    try {
      const session = await authService.getSession();
      bearer = session?.accessToken;
    } catch {
      bearer = undefined;
    }
  }
  if (bearer) {
    headers.Authorization = `Bearer ${bearer}`;
  }
  return headers;
}

export function normalizeBackendError(error: unknown, fallbackMessage: string): Error {
  if (error instanceof BackendConfigurationError) {
    return error;
  }
  if (!(error instanceof Error)) {
    return new Error(fallbackMessage);
  }
  const msg = error.message || '';
  const lower = msg.toLowerCase();

  if (lower.includes('malformedurlexception') || lower.includes('no protocol:')) {
    return new BackendConfigurationError();
  }
  if (error.name === 'AbortError' || lower.includes('timed out')) {
    return new Error('LUNA took too long to respond. Please check your connection and try again.');
  }
  if (
    lower.includes('network request failed') ||
    lower.includes('failed to fetch') ||
    lower.includes('unable to resolve host') ||
    lower.includes('econnrefused') ||
    lower.includes('connection refused')
  ) {
    return new Error('Unable to reach LUNA right now. Check your internet connection and try again.');
  }
  return error;
}
