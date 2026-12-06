# L.U.N.A. Testing & Verification Guide

## Automated Verification Commands

### Backend (FastAPI + Live Cloud Integrations)
```powershell
cd backend
.\.venv\Scripts\ruff.exe check .
.\.venv\Scripts\pytest.exe -v
```

### Mobile (TypeScript, ESLint, Jest, Expo Doctor)
```powershell
cd mobile
.\node_modules\.bin\tsc.cmd --noEmit
.\node_modules\.bin\eslint.cmd .
node .\node_modules\jest\bin\jest.js --runInBand --watchman=false --ci --detectOpenHandles
npx expo-doctor
```

### Wake-Word ONNX Verification (`ml/wakeword/`)
```powershell
.\ml\wakeword\.venv\Scripts\python.exe ml\wakeword\verify_onnx.py
```

### Native Android Kotlin Unit Tests, Lint, Debug & Release Builds
```powershell
cd mobile\android
.\gradlew.bat :luna-background:testDebugUnitTest :luna-background:lintDebug :app:assembleDebug :app:assembleRelease :app:bundleRelease -PreactNativeArchitectures=arm64-v8a
```

## Physical-Device Acceptance Checklist (CMF Phone 2 Pro)
1. Transfer and install `app-release.apk` (after signing with your user keystore) via USB (`adb install`) or direct APK installer.
2. Verify standalone launch without Metro bundler or Expo Go.
3. Verify remote HTTPS backend connectivity (`/ready` + `/api/v1/cognitive/status`).
4. Sign in with Supabase email/password; verify session persists across app restart.
5. Test text conversation, Gemini function calling, and Fish Audio custom voice synthesis.
6. Enable **"Hey LUNA"** standby; verify persistent notification appears, voice detection triggers hands-free loop, and `"SPEAKING"` suppresses self-triggering.
7. Test screen-off activation, minimized app behavior, and Nothing OS battery impact.
8. Test airplane mode (offline task creation, cached memories, clear cloud status indicators) followed by reconnect sync.
9. Test permission revocation shutdown, `adb shell reboot` alarm restoration, force-stop recovery, and logout microphone shutdown.
