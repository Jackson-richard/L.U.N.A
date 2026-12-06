# L.U.N.A. Architecture Overview (v1.0.0)

## High-Level System Architecture

```text
+-------------------------------------------------------------------+
|                     Android Device (CMF Phone 2 Pro)              |
|                                                                   |
|  [React Native UI / Expo Router 5-Tab + /workflows]               |
|    - HomeDashboard (Holographic VoiceOrb, Rituals, Tasks, Alerts) |
|    - LunaInteractionScreen (Voice / Text / Streaming / Tools)     |
|    - TasksScreen | MemoryScreen | WorkflowScreen | SettingsScreen |
|    - LunaErrorBoundary + DiagnosticsCard                          |
|                                                                   |
|  [TypeScript Domain Engines]                                      |
|    Cognitive | Memory | Voice | Proactive | Task | Workflow | Bg  |
|    SQLite (luna_local.db) + Expo SecureStore (JWT)                |
|                                                                   |
|  [Kotlin Native Expo Modules]                                     |
|    luna-voice: Android SpeechRecognizer + Offline TTS             |
|    luna-background:                                               |
|      - LunaForegroundService (microphone FGS + notification)      |
|      - WakeWordManager (ONNX Runtime ARM64: mel -> emb -> hey_luna)|
|      - AudioCaptureManager (16kHz PCM16 RAM ring + RMS VAD)       |
|      - LunaWorkManager (30m deferred sync) + LunaAlarmManager     |
|      - LunaBootReceiver + BatteryOptimizationManager              |
+-------------------------------+-----------------------------------+
                                | HTTPS (JWT Auth)
                                v
+-------------------------------------------------------------------+
|                        FastAPI Backend (Cloud)                    |
|  /health  /ready  /api/v1/cognitive/*  /api/v1/voice/*            |
|  /api/v1/memory/*  /api/v1/proactive/*  /api/v1/workflow/*        |
|                                                                   |
|  - CognitiveEngineService (pooled genai.Client + fallback)        |
|  - FishAudioProvider (pooled httpx.AsyncClient + LRU audio cache) |
|  - SupabaseMemoryRepository (pooled PostgREST + user JWT RLS)     |
+--------+------------------------------+------------------+--------+
         |                              |                  |
         v                              v                  v
   [Gemini API]                  [Fish Audio API]   [Supabase pgvector]
```

## Technology Stack
- **Mobile**: React Native `0.88.1`, Expo SDK `58`, TypeScript `6.0`, Expo Router, React Native Reanimated, Expo SQLite, Expo Notifications, Expo SecureStore.
- **Native Android**: Kotlin `2.2.10`, AndroidX WorkManager `2.10.0`, ONNX Runtime Android `1.20.0` (`arm64-v8a`), `compileSdk 37`, `targetSdk 36`, `minSdk 24`.
- **Backend**: Python `3.10`, FastAPI, Pydantic v2, Google GenAI SDK, `httpx`, `websockets`, Uvicorn.
- **Database & Auth**: Local SQLite (`v1`–`v6` non-destructive migrations) + Supabase Auth & PostgreSQL (`pgvector` `768`-dim embeddings + RLS).
- **Wake-Word ML**: PyTorch → ONNX opset `17` classifier (`LunaWakeNet`) over frozen official openWakeWord `melspectrogram.onnx` and `embedding_model.onnx`.
