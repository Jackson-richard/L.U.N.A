# 🌙 L.U.N.A.

### Life Understanding and Navigation Assistant

**More than an assistant. An intelligence that grows with you.**

![Version](https://img.shields.io/badge/Version-1.0.0-7C5CFF)
![Platform](https://img.shields.io/badge/Platform-Android-3DDC84)
![AI](https://img.shields.io/badge/AI-Gemini-4285F4)     
![Backend](https://img.shields.io/badge/Backend-FastAPI-009688)
![Status](https://img.shields.io/badge/Status-Release_Candidate-orange)

---

## Overview

L.U.N.A. is a JARVIS-inspired personal AI companion designed to understand, remember, communicate, plan and proactively assist users in their everyday lives.

Unlike conventional chatbots that wait for instructions, LUNA combines contextual intelligence, persistent memory, voice interaction, task automation and proactive assistance within a unified Android application.

The project aims to bridge the gap between reactive AI chatbots and personalized digital companions.

## Key Features

| Feature | Description |
|---|---|
| Cognitive Intelligence | Context-aware conversations powered by Gemini |
| Custom Voice | Natural voice responses powered by Fish Audio |
| Hey LUNA | Custom-trained offline wake-word detection |
| Long-Term Memory | Persistent semantic and contextual memory |
| Proactive Intelligence | Personalized suggestions, briefings and reminders |
| Task Management | Create, organize and track everyday tasks |
| Workflow Automation | AI-powered multi-step planning and execution |
| Background Intelligence | Native Android background services |
| Offline Support | Local tasks, cached data and wake-word inference |
| Holographic Interface | Animated, state-reactive AI visualization |
| Privacy Controls | Memory management, authentication and approval gates |

---

## System Architecture

```mermaid
flowchart TD
    A[User] --> B[LUNA Android Application]
    B --> C[Text Interaction]
    B --> D[Hey LUNA Wake Word]
    D --> E[ONNX Runtime]
    E --> F[Speech Recognition]
    C --> G[Cognitive Engine]
    F --> G

    G --> H[FastAPI Backend]
    H --> I[Gemini AI]
    H --> J[Memory Engine]
    H --> K[Workflow Engine]
    H --> L[Proactive Engine]

    J --> M[Supabase PostgreSQL]
    M --> N[pgvector]

    K --> O[Task and Action Execution]
    L --> P[Reminders and Briefings]

    H --> Q[Fish Audio]
    Q --> R[Voice Response]
    R --> A

    B <--> S[SQLite Local Storage]
    B --> T[Native Kotlin Services]
    T --> U[WorkManager]
    T --> V[AlarmManager]
```

## Intelligence Engines

| Engine | Responsibility |
|---|---|
| Cognitive Engine | Reasoning, conversation and tool selection |
| Memory Engine | Memory extraction, storage and semantic retrieval |
| Voice Engine | Speech recognition and voice synthesis |
| Task Engine | Task creation, management and reminders |
| Proactive Engine | Context-aware suggestions and daily briefings |
| Workflow Engine | Multi-step planning and controlled execution |
| Background Engine | Native scheduling and hands-free infrastructure |
| Wake-Word Engine | Offline recognition of the phrase Hey LUNA |

---

## Technology Stack

### Mobile Application

- React Native
- Expo SDK 58
- TypeScript
- React Native Reanimated
- Kotlin
- SQLite

### Backend

- Python 3.10+
- FastAPI
- Pydantic
- Docker
- HTTPX

### Artificial Intelligence

- Google Gemini API
- Gemini Embeddings
- Fish Audio
- PyTorch
- openWakeWord
- ONNX Runtime

### Database and Authentication

- Supabase
- PostgreSQL
- pgvector
- Supabase Auth
- Row-Level Security

### Native Android

- Android SpeechRecognizer
- Android Text-to-Speech
- AudioRecord
- Foreground Services
- WorkManager
- AlarmManager

### Testing and Quality

- Pytest
- Jest
- JUnit
- Ruff
- ESLint
- TypeScript Compiler
- Android Lint
- Expo Doctor

---

## Project Structure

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
│
├── backend/
│   # FastAPI server
│   # AI services and intelligence engines
│   # Docker configuration
│   # Supabase migrations
│
├── mobile/
│   # React Native Android application
│   │
│   ├── modules/
│   │   ├── luna-voice/
│   │   │   # Speech recognition and TTS bridge
│   │   │
│   │   └── luna-background/
│   │       # Foreground services
│   │       # WorkManager and AlarmManager
│   │       # ONNX wake-word inference
│   │
│   ├── plugins/
│   │   # Persistent Expo configuration plugins
│   │
│   └── __tests__/
│       # Mobile automated test suites
│
└── ml/
    └── wakeword/
        # Dataset generation
        # Custom model training
        # ONNX model export
        # Model evaluation and verification
```

---

## Custom Wake-Word Intelligence

LUNA includes a custom-trained neural wake-word classifier called **LunaWakeNet**, designed specifically to recognize:

> Hey LUNA

Wake-word inference runs locally using ONNX Runtime, eliminating the need to continuously transmit microphone audio to cloud services.

### Inference Pipeline

```mermaid
flowchart LR
    A[Microphone Audio] --> B[PCM16 Processing]
    B --> C[Mel Spectrogram]
    C --> D[Speech Embedding]
    D --> E[LunaWakeNet]
    E --> F{Wake Word Detected?}
    F -->|Yes| G[Activate LUNA]
    F -->|No| A
    G --> H[Speech Recognition]
    H --> I[Cognitive Engine]
    I --> J[Voice Response]
    J --> A
```

### Model Benchmarks

| Metric | Result |
|---|---:|
| Training and evaluation dataset | 3,030 audio clips |
| Synthetic speaker voices | 29 |
| Training epochs | 30 |
| Held-out clip accuracy | 100% |
| Streaming simulation accuracy | 99.09% |
| Streaming false acceptance rate | 1.54% |
| Desktop inference latency | 3.45 ms per frame |

These results are based on synthetic and acoustically augmented audio. Real-world microphone accuracy and mobile inference performance remain subject to physical-device validation.

---

## Memory Architecture

LUNA uses a hybrid memory architecture combining local SQLite storage with cloud-based PostgreSQL and vector embeddings.

Supported memory categories include:

- Episodic memories
- Semantic memories
- User preferences
- Procedural memories
- Personal goals
- User instructions
- Relationship context

Relevant memories are retrieved to personalize conversations and proactive suggestions.

Users retain control over memory inspection, modification and deletion.

## Security and Privacy

- Supabase JWT authentication
- Row-level database security
- Account-isolated memory storage
- Server-side API credentials
- Secure session storage
- Offline wake-word processing
- User-controlled background listening
- Sensitive credential filtering
- Approval gates for sensitive actions
- Redacted diagnostic logs

For additional information, see [SECURITY.md](SECURITY.md).

---

## Getting Started

### Prerequisites

- Node.js and npm
- Python 3.10+
- Java Development Kit
- Android SDK
- Git
- Supabase project
- Gemini API credentials
- Fish Audio API credentials

### Clone the Repository

```bash
git clone https://github.com/Jackson-richard/L.U.N.A.git
cd L.U.N.A
```

### Backend Setup

Navigate to the backend directory and create a Python virtual environment.

```powershell
cd backend
python -m venv .venv
.venv\Scripts\Activate.ps1
```

Configure the backend environment using `.env.example`.

Follow [SETUP.md](SETUP.md) for dependency installation, database configuration and backend startup instructions.

### Mobile Setup

From the project root:

```bash
cd mobile
npm install
npx expo prebuild --platform android
npx expo run:android
```

Configure the mobile environment variables before building.

LUNA uses custom native Android modules and requires a native development or standalone build rather than Expo Go.

### Production Deployment

Refer to [DEPLOYMENT.md](DEPLOYMENT.md) for:

- FastAPI backend hosting
- Docker deployment
- Production environment configuration
- Android release signing
- APK and AAB generation

---

## Development Roadmap

| Phase | Module | Status |
|---|---|---|
| Phase 1 | Foundation | Completed |
| Phase 2 | Task Engine | Completed |
| Phase 3 | Cognitive Engine | Completed |
| Phase 4 | Voice Engine | Completed |
| Phase 5 | Proactive Engine | Completed |
| Phase 6 | Memory Engine | Completed |
| Phase 7 | Workflow Engine | Completed |
| Phase 8 | Background Intelligence | Completed |
| Phase 8.1 | Custom Wake-Word Training | Completed |
| Phase 9 | Production Optimization and Branding | Completed |

## Testing and Verification

| Verification | Result |
|---|---|
| Backend Pytest | 42/42 passed |
| Mobile Jest | 45/45 passed |
| Kotlin Unit Tests | 5/5 passed |
| TypeScript | 0 errors |
| ESLint | 0 errors and warnings |
| Android Lint | Passed |
| Android Release Build | Successful |
| Expo Doctor | 19/20 checks passed |

**Total reported passing automated tests: 92**

## Release Information

| Property | Details |
|---|---|
| Application | LUNA |
| Version | 1.0.0 |
| Package | com.luna.companion |
| Platform | Android |
| Architecture | ARM64 |
| Release APK | 33.98 MB |
| Android App Bundle | 51.73 MB |
| Release Status | Release Candidate |

### Remaining Release Milestones

- Remote backend deployment
- Physical Android device acceptance testing
- Real-world wake-word validation
- Background battery consumption measurement
- Permanent production signing

---

## Documentation

| Document | Purpose |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | System design and component architecture |
| [SETUP.md](SETUP.md) | Development environment configuration |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Backend and Android deployment |
| [SECURITY.md](SECURITY.md) | Security and privacy architecture |
| [USER_GUIDE.md](USER_GUIDE.md) | Application usage instructions |
| [TESTING.md](TESTING.md) | Testing and verification procedures |
| [CHANGELOG.md](CHANGELOG.md) | Development history and release changes |

---

## Future Vision

LUNA represents an exploration of proactive personal artificial intelligence, combining contextual understanding, persistent memory, natural communication and controlled autonomous execution.

The long-term vision is to create an intelligent companion that understands the user's needs, adapts to their routines and assists them beyond traditional question-and-answer interactions.

---

## Developer

**Jackson Richard J.**



### L.U.N.A.

**Built to understand. Designed to remember. Created to assist.**

*From imagination to intelligence.* 🌙