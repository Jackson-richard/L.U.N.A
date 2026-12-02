# L.U.N.A. Phase 1 Architecture Reference

## Modular Engine Matrix

| # | Engine | Mobile Module (`mobile/src/engines/`) | Backend Package (`backend/app/engines/`) | Phase 1 Status | Planned Phase 2+ Tech |
|---|--------|---------------------------------------|------------------------------------------|----------------|-----------------------|
| 1 | Cognitive Engine | `cognitive/cognitiveEngine.ts` | `cognitive/` | Stub | Gemini API |
| 2 | Memory Engine | `memory/memoryEngine.ts` | `memory/` | Empty-state provider | Supabase PostgreSQL + `pgvector` |
| 3 | Proactive Engine | `proactive/proactiveEngine.ts` | `proactive/` | Simulated suggestions | Gemini API + FCM |
| 4 | Voice Engine | `voice/voiceEngine.ts` | `voice/` | Simulated voice states | Gemini Live API + Android SpeechRecognizer / TTS |
| 5 | Task Engine | `task/taskEngine.ts` | `task/` | **Active (Local SQLite)** | Supabase PostgreSQL Sync |
| 6 | Workflow Engine | `workflow/workflowEngine.ts` | `workflow/` | Stub | Multi-step routine orchestration |
| 7 | Background Engine | `background/backgroundEngine.ts` | `background/` | Stub | Android WorkManager, AlarmManager, FCM |

## Native Android Contracts

Typed TypeScript bridge interfaces live in `mobile/src/native/android/contracts.ts` for:
- `LunaSpeechRecognizerModule` (`android.speech.SpeechRecognizer`)
- `LunaTtsModule` (`android.speech.tts.TextToSpeech`)
- `LunaAlarmModule` (`android.app.AlarmManager`)
- `LunaWorkManagerModule` (`androidx.work.WorkManager`)
