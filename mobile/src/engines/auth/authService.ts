import * as SecureStore from 'expo-secure-store';

import { AppConfig } from '@/core/config';
import type { AuthSession } from '@/core/types';

const SESSION_STORAGE_KEY = 'luna.supabase.auth.session.v1';
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function validateEmailFormat(email: string): string | null {
  const cleaned = email.trim().toLowerCase();
  if (!cleaned) return 'Enter your email address.';
  if (!EMAIL_REGEX.test(cleaned)) return 'Enter a valid email address (e.g. name@example.com).';
  return null;
}

export function validatePasswordStrength(password: string, requireMinLength: boolean): string | null {
  if (!password) return 'Enter your password.';
  if (requireMinLength && password.length < 8) {
    return 'Password must be at least 8 characters.';
  }
  return null;
}

function normalizeSupabaseAuthError(rawMsg: string, status: number, fallback: string): string {
  const lower = rawMsg.toLowerCase();
  if (lower.includes('invalid login credentials') || lower.includes('invalid grant')) {
    return 'Incorrect email or password.';
  }
  if (lower.includes('email not confirmed')) {
    return 'Please open the verification link sent to your email before signing in.';
  }
  if (lower.includes('already registered') || lower.includes('user already exists')) {
    return 'An account with this email already exists. Switch to Sign In.';
  }
  if (lower.includes('rate limit') || status === 429) {
    return 'Too many attempts. Please wait a minute before trying again.';
  }
  if (lower.includes('network request failed') || lower.includes('failed to fetch')) {
    return 'Unable to reach the authentication server. Check your internet connection.';
  }
  return rawMsg || fallback;
}

export type AuthListener = (session: AuthSession | null) => void;

export interface SignUpOutcome {
  session: AuthSession | null;
  confirmationRequired: boolean;
  email: string;
}

interface SupabaseAuthApiResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  user?: { id?: string; email?: string | null };
  id?: string;
  email?: string | null;
  msg?: string;
  error_description?: string;
  message?: string;
}

export class LunaAuthService {
  private cachedSession: AuthSession | null | undefined = undefined;
  private readonly listeners = new Set<AuthListener>();
  private refreshInFlight: Promise<AuthSession | null> | null = null;
  private readonly supabaseUrl: string;
  private readonly supabasePublishableKey: string;

  constructor(config?: { supabaseUrl?: string; supabasePublishableKey?: string }) {
    this.supabaseUrl = (config?.supabaseUrl ?? AppConfig.supabaseUrl).replace(/\/+$/, '');
    this.supabasePublishableKey =
      config?.supabasePublishableKey ?? AppConfig.supabasePublishableKey;
  }

  get isConfigured(): boolean {
    return Boolean(this.supabaseUrl && this.supabasePublishableKey);
  }

  subscribe(listener: AuthListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(session: AuthSession | null): void {
    for (const listener of this.listeners) {
      try {
        listener(session);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  private async readStoredSession(): Promise<AuthSession | null> {
    if (this.cachedSession !== undefined) {
      return this.cachedSession;
    }
    try {
      const raw = await SecureStore.getItemAsync(SESSION_STORAGE_KEY);
      if (!raw) {
        this.cachedSession = null;
        return null;
      }
      const parsed = JSON.parse(raw) as Partial<AuthSession>;
      if (!parsed.userId || !parsed.accessToken) {
        this.cachedSession = null;
        return null;
      }
      this.cachedSession = {
        userId: parsed.userId,
        email: parsed.email ?? null,
        accessToken: parsed.accessToken,
        refreshToken: parsed.refreshToken ?? null,
        expiresAtEpochMs: parsed.expiresAtEpochMs ?? 0,
      };
      return this.cachedSession;
    } catch {
      this.cachedSession = null;
      return null;
    }
  }

  private async persistSession(session: AuthSession | null): Promise<void> {
    this.cachedSession = session;
    try {
      if (session) {
        await SecureStore.setItemAsync(SESSION_STORAGE_KEY, JSON.stringify(session));
      } else {
        await SecureStore.deleteItemAsync(SESSION_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors on unsupported platforms
    }
    this.notify(session);
  }

  private assertConfigured(): void {
    if (!this.isConfigured) {
      throw new Error(
        'Supabase URL and publishable key must be configured in mobile/.env before signing in.',
      );
    }
  }

  private parseAuthSession(payload: SupabaseAuthApiResponse): AuthSession | null {
    const token = payload.access_token;
    const userId = payload.user?.id ?? payload.id;
    if (!token || !userId) {
      return null;
    }
    const expiresInSec = typeof payload.expires_in === 'number' ? payload.expires_in : 3600;
    return {
      userId,
      email: payload.user?.email ?? payload.email ?? null,
      accessToken: token,
      refreshToken: payload.refresh_token ?? null,
      expiresAtEpochMs: Date.now() + expiresInSec * 1000,
    };
  }

  async getSession(forceRefresh: boolean = false): Promise<AuthSession | null> {
    const current = await this.readStoredSession();
    if (!current) {
      return null;
    }
    const needsRefresh =
      forceRefresh ||
      (current.expiresAtEpochMs > 0 && Date.now() >= current.expiresAtEpochMs - 60_000);
    if (!needsRefresh || !current.refreshToken || !this.isConfigured) {
      return current;
    }
    if (!this.refreshInFlight) {
      this.refreshInFlight = this.refreshWithToken(current.refreshToken).finally(() => {
        this.refreshInFlight = null;
      });
    }
    return this.refreshInFlight;
  }

  private async refreshWithToken(refreshToken: string): Promise<AuthSession | null> {
    try {
      const response = await fetch(
        `${this.supabaseUrl}/auth/v1/token?grant_type=refresh_token`,
        {
          method: 'POST',
          headers: {
            apikey: this.supabasePublishableKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ refresh_token: refreshToken }),
        },
      );
      if (!response.ok) {
        if (response.status === 400 || response.status === 401) {
          await this.persistSession(null);
          return null;
        }
        return this.cachedSession ?? null;
      }
      const data = (await response.json()) as SupabaseAuthApiResponse;
      const renewed = this.parseAuthSession(data);
      if (!renewed) {
        return this.cachedSession ?? null;
      }
      await this.persistSession(renewed);
      return renewed;
    } catch {
      return this.cachedSession ?? null;
    }
  }

  async signInWithPassword(email: string, password: string): Promise<AuthSession> {
    this.assertConfigured();
    const cleanedEmail = email.trim().toLowerCase();
    const emailErr = validateEmailFormat(cleanedEmail);
    if (emailErr) {
      throw new Error(emailErr);
    }
    const passErr = validatePasswordStrength(password, false);
    if (passErr) {
      throw new Error(passErr);
    }

    let response: Response;
    try {
      response = await fetch(`${this.supabaseUrl}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: {
          apikey: this.supabasePublishableKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email: cleanedEmail, password }),
      });
    } catch (err) {
      throw new Error(
        normalizeSupabaseAuthError(
          err instanceof Error ? err.message : '',
          0,
          'Unable to reach the authentication server.',
        ),
      );
    }
    const data = (await response.json().catch(() => ({}))) as SupabaseAuthApiResponse;
    if (!response.ok) {
      const raw = data.error_description || data.msg || data.message || '';
      throw new Error(
        normalizeSupabaseAuthError(raw, response.status, `Sign-in failed (${response.status}).`),
      );
    }
    const session = this.parseAuthSession(data);
    if (!session) {
      throw new Error('Supabase did not return an active user session.');
    }
    await this.persistSession(session);
    return session;
  }

  async signUpWithPassword(email: string, password: string): Promise<SignUpOutcome> {
    this.assertConfigured();
    const cleanedEmail = email.trim().toLowerCase();
    const emailErr = validateEmailFormat(cleanedEmail);
    if (emailErr) {
      throw new Error(emailErr);
    }
    const passErr = validatePasswordStrength(password, true);
    if (passErr) {
      throw new Error(passErr);
    }

    let response: Response;
    try {
      response = await fetch(`${this.supabaseUrl}/auth/v1/signup`, {
        method: 'POST',
        headers: {
          apikey: this.supabasePublishableKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email: cleanedEmail, password }),
      });
    } catch (err) {
      throw new Error(
        normalizeSupabaseAuthError(
          err instanceof Error ? err.message : '',
          0,
          'Unable to reach the authentication server.',
        ),
      );
    }
    const data = (await response.json().catch(() => ({}))) as SupabaseAuthApiResponse;
    if (!response.ok) {
      const raw = data.error_description || data.msg || data.message || '';
      throw new Error(
        normalizeSupabaseAuthError(
          raw,
          response.status,
          `Registration failed (${response.status}).`,
        ),
      );
    }

    const session = this.parseAuthSession(data);
    if (session) {
      await this.persistSession(session);
      return { session, confirmationRequired: false, email: cleanedEmail };
    }

    return { session: null, confirmationRequired: true, email: cleanedEmail };
  }

  async resendConfirmationEmail(email: string): Promise<void> {
    this.assertConfigured();
    const cleanedEmail = email.trim().toLowerCase();
    const emailErr = validateEmailFormat(cleanedEmail);
    if (emailErr) {
      throw new Error(emailErr);
    }
    let response: Response;
    try {
      response = await fetch(`${this.supabaseUrl}/auth/v1/resend`, {
        method: 'POST',
        headers: {
          apikey: this.supabasePublishableKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ type: 'signup', email: cleanedEmail }),
      });
    } catch (err) {
      throw new Error(
        normalizeSupabaseAuthError(
          err instanceof Error ? err.message : '',
          0,
          'Unable to reach the authentication server.',
        ),
      );
    }
    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as SupabaseAuthApiResponse;
      const raw = data.error_description || data.msg || data.message || '';
      throw new Error(
        normalizeSupabaseAuthError(raw, response.status, `Could not resend email (${response.status}).`),
      );
    }
  }

  async signOut(): Promise<void> {
    const current = await this.readStoredSession();
    if (current && this.isConfigured) {
      try {
        await fetch(`${this.supabaseUrl}/auth/v1/logout`, {
          method: 'POST',
          headers: {
            apikey: this.supabasePublishableKey,
            Authorization: `Bearer ${current.accessToken}`,
          },
        });
      } catch {
        // clear local session regardless of offline state
      }
    }
    await this.persistSession(null);
  }

  /** Test helper to reset in-memory cached state without altering production flow. */
  resetMemoryCacheForTesting(): void {
    this.cachedSession = undefined;
  }
}

export const authService = new LunaAuthService();
