# L.U.N.A. Security Architecture & Controls

## Secret Management
- **Mobile Client Separation**: Only `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_KEY` (publishable key), and `EXPO_PUBLIC_API_URL` belong in `mobile/.env`.
- **Zero Embedded Cloud Secrets**: `GEMINI_API_KEY`, `FISH_AUDIO_API_KEY`, `SUPABASE_SECRET_KEY`, and `LUNA_DEV_TOKEN` stay strictly server-side in `backend/.env` or container runtime secrets.
- **Release Runtime Guard**: In [`mobile/src/core/config.ts`](./mobile/src/core/config.ts), `AppConfig.devAccessToken` returns `''` whenever `__DEV__` is `false`, ensuring release APKs never embed or transmit development bypass tokens.

## Authentication, Isolation & Authorization
- **Supabase JWT + SecureStore**: User sessions are persisted cleanly in Android Keystore-backed `expo-secure-store` and auto-refreshed within 60s of expiry.
- **Database Row-Level Security (RLS)**: All six Supabase memory tables enforce RLS scoped to `auth.uid()`, verified with cross-account isolation tests.
- **Safe Logout Shutdown**: Signing out immediately triggers `backgroundEngine.stopAllBackgroundActivity('account_logout')` to halt background microphone standby, clear persisted scheduled alarms, and stop active voice playback.

## Workflow & Tool Execution Safety
- **Deterministic Validation & Policy**: AI-generated plans are validated for cycles, max depth (`5`), max steps (`20`), allowed actions, and secret sanitization before persistence.
- **Hash-Bound Approval Gates**: High-impact workflows require explicit user approval (`AWAITING_APPROVAL` → `READY`). Any post-approval step mutation invalidates the SHA-256 `plan_version_hash`. Hands-free wake turns never auto-approve confirmation-gated actions.

## Log Redaction & Privacy
- **Wake-Word Privacy**: Background audio runs exclusively in RAM circular buffers inside Android's `AudioCaptureManager`; raw PCM audio is never written to disk or streamed to cloud servers. Background microphone standby is disabled by default (`backgroundListeningEnabled: false`).
- **Diagnostic Redaction**: `logger.ts` strips `Bearer ...`, `sb_secret_...`, `AIza...`, and credential keys before storing or exporting sanitized diagnostics JSON.
