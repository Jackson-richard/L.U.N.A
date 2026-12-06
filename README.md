# L.U.N.A. — Life Understanding and Navigation Assistant (v1.0.0)
<<<<<<< HEAD
**L.U.N.A. — Life Understanding and Navigation Assistant**

LUNA is a JARVIS-inspired personal AI companion designed to think, listen, speak, remember and proactively assist. It combines conversational intelligence, long-term memory, task management, intelligent workflow automation and personalized voice interaction to simplify everyday life.

Unlike traditional assistants that wait for commands, LUNA is designed to understand your goals, anticipate your needs and evolve alongside you.

**More than an assistant. An intelligence that grows with you.**

Phase 1 Foundation for an Android-first, voice-first, proactive AI personal companion.

> **Current Scope: Phase 1 Only**
> Establishes a modular monorepo (`mobile/` + `backend/`), a cohesive midnight-black/deep-navy/lunar-violet design system, five mobile screens, local SQLite task persistence, and a FastAPI backend skeleton. Future engines (Gemini API, Gemini Live API, PostgreSQL + `pgvector`, Kotlin speech/background bridges, FCM) are intentionally stubbed or marked unimplemented.
=======
L.U.N.A. is an Android-first, voice-first, proactive personal AI companion engineered for **CMF Phone 2 Pro** (`arm64-v8a`), combining:
- **Cognitive Engine**: FastAPI proxy to **Gemini (`gemini-2.5-flash` / `gemini-2.5-flash-lite`)** with 30 validated tool calls, conversation memory, retries, and cancellation.
- **Voice Engine**: **Fish Audio** custom voice cloud TTS with pooled HTTP connections and automatic Android offline TTS fallback.
- **Memory Engine**: Local SQLite cache + deletion tombstones synced safely with **Supabase PostgreSQL + 768-dimensional `pgvector`**, JWT authentication, and Row-Level Security (RLS).
- **Task & Proactive Engines**: Local SQLite persistence (`v6` schema), event-driven nudges, quiet hours, morning briefings, and evening reviews.
- **Workflow & Action Execution Engine**: DAG workflow planning, cycle/depth/policy validation, version-hash approval gates, crash recovery, and recurring triggers (`/workflows`).
- **Native Background Intelligence & Custom `"Hey LUNA"` Wake Word**: Local Expo Modules Core v2 Kotlin module (`luna-background`) bundling offline 3-stage **openWakeWord + ONNX Runtime ARM64** (`melspectrogram.onnx`, `embedding_model.onnx`, `hey_luna.onnx`), Android 14–16 foreground microphone service, WorkManager sync, AlarmManager reminders, and Boot recovery.
>>>>>>> 9c8772e (phase 6)

---

## Repository Layout

```text
L.U.N.A/
├── README.md
├── ARCHITECTURE.md
├── SETUP.md
├── DEPLOYMENT.md
├── SECURITY.md
├── USER_GUIDE.md
├── TESTING.md
├── CHANGELOG.md
├── backend/                     # FastAPI server (Python 3.10+, Dockerfile, Supabase migrations)
├── mobile/                      # React Native + Expo SDK 58 Android app & Kotlin native modules
│   ├── modules/luna-voice/      # Android SpeechRecognizer + offline TTS bridge
│   ├── modules/luna-background/ # Android FGS, WorkManager, AlarmManager, ONNX wake-word
│   ├── plugins/                 # Persistent Expo prebuild config plugins
│   └── __tests__/               # Jest unit, UI, workflow, memory, voice, background & release suites
└── ml/wakeword/                 # Isolated training, dataset & ONNX verification pipeline for "Hey LUNA"
```

---

## Quick Links
- Architecture & Engine Diagram: [`ARCHITECTURE.md`](./ARCHITECTURE.md)
- Developer & Wake-Word Training Setup: [`SETUP.md`](./SETUP.md)
- Remote Backend Hosting & Android Release Signing: [`DEPLOYMENT.md`](./DEPLOYMENT.md)
- Security & Key Governance: [`SECURITY.md`](./SECURITY.md)
- End-User Feature Guide: [`USER_GUIDE.md`](./USER_GUIDE.md)
- Automated & Device Testing Guide: [`TESTING.md`](./TESTING.md)
- Release History: [`CHANGELOG.md`](./CHANGELOG.md)
