# Changelog

## [1.0.0] — Phase 9 Production Readiness, Optimization & Final Release
### Added
- **Holographic LUNA AI Core** (`VoiceOrb.tsx`): Counter-rotating dual orbital rings, particle reticle, `IDLE`, `STANDBY`, `LISTENING`, `THINKING`, `SPEAKING`, `EXECUTING`, `INTERRUPTED`, `ERROR`, and `OFFLINE` states, plus `reduce-motion` accessibility and inactive-app pause.
- **Branding & App Identity**: Version bumped to `1.0.0`, original compressed holographic `1024×1024` icon, adaptive foreground/background, monochrome themed icon, notification silhouette icon, and dark splash icon; removed unused template PNGs.
- **Security & Error Recovery**: Root `LunaErrorBoundary`, sanitized redacted log buffer in `logger.ts`, `DiagnosticsCard` live probe & JSON share export, and release-mode stripping of `devAccessToken`.
- **Backend Production & Performance**: Pooled `httpx.AsyncClient` for Fish Audio TTS & Supabase PostgREST, cached Gemini `genai.Client` with token `usage_metadata` logging + jittered backoff, `/ready` endpoint, `backend/Dockerfile`, `.dockerignore`, and safe `.env.example` templates.
- **Release Packaging**: `withProductionAndroidRelease` Expo config plugin, ONNX Runtime ProGuard/R8 rules (`consumer-rules.pro` & `proguard-rules.pro`), resource shrinking, compressed native packaging, and user-controlled release signing support for ARM64 APK/AAB.
- **Regression & Release Tests**: Exhausted-retry workflow regression test (`phase7Workflow.test.ts`), Phase 9 security/diagnostics/error-boundary test suite (`phase9Release.test.ts`), and backend `/ready` tests (`test_health.py`).

## [0.8.1] — Phase 8.1 Custom `"Hey LUNA"` Wake-Word Model
- Trained custom `LunaWakeNet` ONNX classifier over openWakeWord `melspectrogram.onnx` and `embedding_model.onnx` on speaker-disjoint multi-accent dataset (`3,030` clips across 29 speakers), achieving `1.000` unseen clip F1 (`0.70` threshold) and `0.9909` real-time streaming chunk accuracy (`FAR = 0.0154`), and wired the 3-stage pipeline into `WakeWordManager.kt`.

## [0.8.0] — Phase 8 Native Background Intelligence
- Built `luna-background` Kotlin module (`LunaForegroundService`, `AudioCaptureManager`, `WakeWordManager`, `BackgroundVoiceController`, `LunaWorkManager`, `LunaAlarmManager`, `LunaBootReceiver`, `BatteryOptimizationManager`, `BackgroundHealthMonitor`), `HandsFreeCoordinator`, and `BackgroundSettingsCard`.

## [0.7.0] — Phases 1–7 Foundation
- Monorepo setup, Task Engine & SQLite `v1`–`v6` migrations, Gemini Cognitive Engine & 30 tools, Fish Audio Voice Engine, Proactive Engine, Memory Engine (`pgvector` + RLS), and DAG Workflow Engine (`/workflows`).
