import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import type { AuthSession } from '@/core/types';
import { Palette, Radii, Spacing, Typography } from '@/design';
import {
  authService,
  validateEmailFormat,
  validatePasswordStrength,
} from '@/engines/auth/authService';
import { backgroundEngine } from '@/engines/background/backgroundEngine';
import { memoryEngine } from '@/engines/memory/memoryEngine';

interface AccountAuthCardProps {
  compact?: boolean;
  onAuthChanged?: (session: AuthSession | null) => void | Promise<void>;
}

export function AccountAuthCard({ compact = false, onAuthChanged }: AccountAuthCardProps) {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [pendingConfirmationEmail, setPendingConfirmationEmail] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void authService.getSession().then((s) => {
      if (active) setSession(s);
    });
    const unsub = authService.subscribe((next) => {
      if (active) setSession(next);
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const handleSubmit = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setPendingConfirmationEmail(null);

    const emailErr = validateEmailFormat(email);
    if (emailErr) {
      setErrorMessage(emailErr);
      return;
    }
    const passErr = validatePasswordStrength(password, mode === 'signup');
    if (passErr) {
      setErrorMessage(passErr);
      return;
    }

    setBusy(true);
    try {
      if (mode === 'signin') {
        const active = await authService.signInWithPassword(email, password);
        setPassword('');
        setStatusMessage(`Signed in as ${active.email ?? active.userId}.`);
        await memoryEngine.syncNow().catch(() => undefined);
        await onAuthChanged?.(active);
      } else {
        const outcome = await authService.signUpWithPassword(email, password);
        setPassword('');
        if (outcome.confirmationRequired) {
          setPendingConfirmationEmail(outcome.email);
          setStatusMessage(
            `Verification link sent to ${outcome.email}. Open the email link, then sign in.`,
          );
          await onAuthChanged?.(null);
        } else {
          setStatusMessage(`Welcome — signed in as ${outcome.email}.`);
          await memoryEngine.syncNow().catch(() => undefined);
          await onAuthChanged?.(outcome.session);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Authentication failed.';
      if (msg.toLowerCase().includes('verification link')) {
        setPendingConfirmationEmail(email.trim().toLowerCase());
      }
      setErrorMessage(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleResendConfirmation = async () => {
    const target = pendingConfirmationEmail ?? email.trim().toLowerCase();
    if (!target) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      await authService.resendConfirmationEmail(target);
      setStatusMessage(`Confirmation link resent to ${target}.`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to resend email.');
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = async () => {
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await backgroundEngine.stopAllBackgroundActivity().catch(() => undefined);
      await authService.signOut();
      setStatusMessage('Signed out safely. Cloud memory sync paused.');
      await onAuthChanged?.(null);
    } finally {
      setBusy(false);
    }
  };

  if (session) {
    return (
      <View style={[styles.container, compact && styles.containerCompact]} testID="auth-signed-in-box">
        <View style={styles.signedInRow}>
          <View style={styles.identityBlock}>
            <View style={styles.statusDotRow}>
              <View style={styles.onlineDot} />
              <Text style={Typography.h3}>Account Connected</Text>
            </View>
            <Text style={Typography.bodySmall} numberOfLines={1}>
              {session.email ?? session.userId}
            </Text>
          </View>
          <Pressable
            testID="auth-signout-button"
            onPress={() => void handleSignOut()}
            disabled={busy}
            style={styles.secondaryBtn}>
            <Text style={styles.secondaryBtnText}>Sign Out</Text>
          </Pressable>
        </View>
        {statusMessage ? <Text style={styles.statusText}>{statusMessage}</Text> : null}
      </View>
    );
  }

  return (
    <View style={[styles.container, compact && styles.containerCompact]} testID="auth-form-box">
      <View style={styles.headerRow}>
        <View style={styles.headerCopy}>
          <Text style={Typography.h3}>
            {mode === 'signin' ? 'Sign in to LUNA' : 'Create LUNA Account'}
          </Text>
          <Text style={Typography.bodySmall}>
            Sync memories across sessions and connect securely.
          </Text>
        </View>
      </View>

      {!authService.isConfigured ? (
        <Text style={styles.errorText}>
          Supabase project settings are missing in this build.
        </Text>
      ) : null}

      <View style={styles.modeSwitchRow}>
        <Pressable
          testID="auth-mode-signin"
          onPress={() => {
            setMode('signin');
            setErrorMessage(null);
          }}
          style={[styles.modeBtn, mode === 'signin' && styles.modeBtnActive]}>
          <Text style={[styles.modeBtnText, mode === 'signin' && styles.modeBtnTextActive]}>
            Sign In
          </Text>
        </Pressable>
        <Pressable
          testID="auth-mode-signup"
          onPress={() => {
            setMode('signup');
            setErrorMessage(null);
          }}
          style={[styles.modeBtn, mode === 'signup' && styles.modeBtnActive]}>
          <Text style={[styles.modeBtnText, mode === 'signup' && styles.modeBtnTextActive]}>
            Create Account
          </Text>
        </Pressable>
      </View>

      <TextInput
        testID="auth-email-input"
        value={email}
        onChangeText={(val) => {
          setEmail(val);
          if (errorMessage) setErrorMessage(null);
        }}
        placeholder="Email address"
        placeholderTextColor={Palette.textMuted}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        style={styles.input}
      />

      <View style={styles.passwordWrap}>
        <TextInput
          testID="auth-password-input"
          value={password}
          onChangeText={(val) => {
            setPassword(val);
            if (errorMessage) setErrorMessage(null);
          }}
          placeholder={mode === 'signup' ? 'Password (min 8 characters)' : 'Password'}
          placeholderTextColor={Palette.textMuted}
          secureTextEntry={!showPassword}
          autoCapitalize="none"
          autoCorrect={false}
          style={styles.passwordInput}
        />
        <Pressable
          testID="auth-password-visibility-toggle"
          accessibilityRole="button"
          accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
          onPress={() => setShowPassword((prev) => !prev)}
          hitSlop={8}
          style={styles.eyeButton}>
          <Ionicons
            name={showPassword ? 'eye-off-outline' : 'eye-outline'}
            size={20}
            color={Palette.textSecondary}
          />
        </Pressable>
      </View>

      {errorMessage ? (
        <Text style={styles.errorText} testID="auth-error-text">
          {errorMessage}
        </Text>
      ) : null}
      {statusMessage ? (
        <Text style={styles.statusText} testID="auth-status-text">
          {statusMessage}
        </Text>
      ) : null}

      <View style={styles.actionsRow}>
        <Pressable
          testID="auth-submit-button"
          disabled={busy || !authService.isConfigured}
          onPress={() => void handleSubmit()}
          style={[styles.primaryBtn, (busy || !authService.isConfigured) && styles.btnDisabled]}>
          <Text style={styles.primaryBtnText}>
            {busy ? 'Please wait...' : mode === 'signin' ? 'Sign In' : 'Create Account'}
          </Text>
        </Pressable>

        {pendingConfirmationEmail ? (
          <Pressable
            testID="auth-resend-button"
            disabled={busy}
            onPress={() => void handleResendConfirmation()}
            style={styles.secondaryBtn}>
            <Text style={styles.secondaryBtnText}>Resend Link</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radii.md,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorderSubtle,
  },
  containerCompact: {
    padding: Spacing.sm,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerCopy: {
    gap: 2,
    flex: 1,
  },
  signedInRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  identityBlock: {
    flex: 1,
    gap: 2,
  },
  statusDotRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  onlineDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: Palette.success,
  },
  modeSwitchRow: {
    flexDirection: 'row',
    gap: Spacing.xs,
    backgroundColor: Palette.midnight,
    padding: 3,
    borderRadius: Radii.sm,
  },
  modeBtn: {
    flex: 1,
    paddingVertical: 7,
    alignItems: 'center',
    borderRadius: Radii.sm - 2,
  },
  modeBtnActive: {
    backgroundColor: Palette.navySurface,
  },
  modeBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: Palette.textMuted,
  },
  modeBtnTextActive: {
    color: Palette.textPrimary,
  },
  input: {
    color: Palette.textPrimary,
    backgroundColor: Palette.midnight,
    borderWidth: 1,
    borderColor: Palette.navyBorderSubtle,
    borderRadius: Radii.sm,
    paddingHorizontal: Spacing.sm,
    paddingVertical: 10,
    fontSize: 14,
  },
  passwordWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Palette.midnight,
    borderWidth: 1,
    borderColor: Palette.navyBorderSubtle,
    borderRadius: Radii.sm,
  },
  passwordInput: {
    flex: 1,
    color: Palette.textPrimary,
    paddingHorizontal: Spacing.sm,
    paddingVertical: 10,
    fontSize: 14,
  },
  eyeButton: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 8,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  primaryBtn: {
    flex: 1,
    backgroundColor: Palette.lunarViolet,
    borderRadius: Radii.sm,
    paddingVertical: 11,
    alignItems: 'center',
  },
  primaryBtnText: {
    color: Palette.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  secondaryBtn: {
    paddingHorizontal: Spacing.md,
    paddingVertical: 9,
    borderRadius: Radii.sm,
    borderWidth: 1,
    borderColor: Palette.navyBorderSubtle,
    backgroundColor: Palette.midnight,
  },
  secondaryBtnText: {
    color: Palette.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
  btnDisabled: {
    opacity: 0.45,
  },
  errorText: {
    color: Palette.danger,
    fontSize: 12,
    lineHeight: 17,
  },
  statusText: {
    color: Palette.electricBlueBright,
    fontSize: 12,
    lineHeight: 17,
  },
});
