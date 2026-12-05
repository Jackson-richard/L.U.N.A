# L.U.N.A. — Life Understanding and Navigation Assistant

**L.U.N.A. — Life Understanding and Navigation Assistant**

LUNA is a JARVIS-inspired personal AI companion designed to think, listen, speak, remember and proactively assist. It combines conversational intelligence, long-term memory, task management, intelligent workflow automation and personalized voice interaction to simplify everyday life.

Unlike traditional assistants that wait for commands, LUNA is designed to understand your goals, anticipate your needs and evolve alongside you.

**More than an assistant. An intelligence that grows with you.**

Phase 1 Foundation for an Android-first, voice-first, proactive AI personal companion.

> **Current Scope: Phase 1 Only**
> Establishes a modular monorepo (`mobile/` + `backend/`), a cohesive midnight-black/deep-navy/lunar-violet design system, five mobile screens, local SQLite task persistence, and a FastAPI backend skeleton. Future engines (Gemini API, Gemini Live API, PostgreSQL + `pgvector`, Kotlin speech/background bridges, FCM) are intentionally stubbed or marked unimplemented.

---

## Project Structure

```text
L.U.N.A/
├── README.md
├── .gitignore
├── docs/
│   └── phase1-architecture.md
├── mobile/                         # React Native + Expo Development Build (TypeScript)
│   ├── app.json                    # Expo config (com.luna.companion, expo-router, expo-sqlite)
│   ├── eas.json                    # EAS Build profiles (development, preview, production)
│   ├── package.json
│   ├── tsconfig.json
│   ├── eslint.config.js
│   ├── jest.config.js
│   ├── jest.setup.ts
│   ├── src/
│   │   ├── app/                    # Expo Router tab screens
│   │   │   ├── _layout.tsx         # Root layout, dark theme, TasksProvider
│   │   │   ├── index.tsx           # 1. Home dashboard
│   │   │   ├── luna.tsx            # 2. LUNA interaction screen (simulated voice-first)
│   │   │   ├── tasks.tsx           # 3. Tasks screen (local SQLite)
│   │   │   ├── memory.tsx          # 4. Memory screen (empty states)
│   │   │   └── settings.tsx        # 5. Settings screen (unimplemented preview)
│   │   ├── core/                   # AppConfig, logger, date/time helpers, domain types
│   │   ├── database/               # expo-sqlite client & schema initialization
│   │   ├── design/                 # Shared tokens, theme, and reusable UI primitives
│   │   ├── engines/                # 7 independent engine modules (interfaces + Phase 1 impls)
│   │   ├── features/               # Screen implementations & state providers
│   │   └── native/android/         # Typed contracts for future Kotlin Android modules
│   └── __tests__/                  # Unit & screen integration tests
└── backend/                        # Python FastAPI backend
    ├── pyproject.toml
    ├── requirements.txt
    ├── .env.example
    ├── app/
    │   ├── main.py                 # App factory, CORS, request logging middleware
    │   ├── core/                   # Settings, structured JSON logging, centralized error handling
    │   ├── api/                    # Root + /api/v1 router, /health, /engines/status
    │   └── engines/                # Placeholder packages for the 7 engines
    └── tests/                      # Pytest suite
```

---

## Prerequisites

- **Node.js** `22+` and **npm** `10+`
- **Python** `3.10+`
- **Java (OpenJDK 21)** & **Android SDK** (`ANDROID_HOME=C:\Android\Sdk`, `platforms;android-37.0`, `build-tools;37.0.0`, `ndk;27.1.12297006`, `cmake;3.22.1`, `cmake;3.30.5`, `platform-tools`), or EAS Build in the cloud

---

## Installation Commands

### 1. Backend (FastAPI)

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\pip.exe install -r requirements.txt
Copy-Item .env.example .env
```

### 2. Mobile (Expo Development Build)

```powershell
cd mobile
npm install
```

---

## Application Launch Instructions

### Start the FastAPI Backend

```powershell
cd backend
.\.venv\Scripts\uvicorn.exe app.main:app --reload --host 0.0.0.0 --port 8000
```

Verify health & Cognitive Engine endpoints:
- `GET http://localhost:8000/health`
- `GET http://localhost:8000/api/v1/health`
- `GET http://localhost:8000/api/v1/engines/status`
- `GET http://localhost:8000/api/v1/cognitive/status`
- `POST http://localhost:8000/api/v1/cognitive/chat`
- `POST http://localhost:8000/api/v1/cognitive/tool-result`
- Interactive docs: `http://localhost:8000/docs`

> For physical Android testing over USB/LAN, set `EXPO_PUBLIC_API_URL=http://<YOUR_PC_LAN_IP>:8000` (default `http://10.0.2.2:8000` targets the Android emulator) and configure `GEMINI_API_KEY` in `backend/.env`.

### Start the Mobile App (Expo Development Build)

Local Android native dev build (requires `ANDROID_HOME` & emulator/device with USB debugging):

```powershell
cd mobile
npx expo run:android
```

Or build a Development Client APK in the cloud via EAS, install it on Android, and start Metro for the dev client:

```powershell
cd mobile
npx eas-cli@latest build --profile development --platform android
npx expo start --dev-client
```

---

## Verification Commands

```powershell
# Backend lint & tests
cd backend
.\.venv\Scripts\ruff.exe check .
.\.venv\Scripts\pytest.exe -v

# Mobile typecheck, lint, and tests
cd mobile
npm run typecheck
npx eslint .
npm test
```
