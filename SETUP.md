# L.U.N.A. Development & Training Setup

## Prerequisites
- **Node.js** `22+` and **npm** `10+`
- **Python** `3.10+`
- **Java OpenJDK 21** & **Android SDK** (`compileSdk 37`, `targetSdk 36`, `build-tools 37.0.0`, `ndk 27.1.12297006`, `cmake 3.22.1`, `platform-tools`)

## 1. Backend Setup
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\pip.exe install -r requirements.txt
Copy-Item .env.example .env
# Populate GEMINI_API_KEY, FISH_AUDIO_API_KEY, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY
```
Run the development API locally:
```powershell
cd backend
.\.venv\Scripts\uvicorn.exe app.main:app --reload --host 0.0.0.0 --port 8000
```

## 2. Mobile Setup
```powershell
cd mobile
npm install
Copy-Item .env.example .env
# Set EXPO_PUBLIC_SUPABASE_URL, EXPO_PUBLIC_SUPABASE_KEY, and EXPO_PUBLIC_API_URL
```
Apply Expo plugins (`withAndroidCxxShortPaths` & `withProductionAndroidRelease`):
```powershell
cd mobile
$env:EXPO_NO_TELEMETRY="1"
npx expo prebuild --platform android --no-install
```

## 3. Custom "Hey LUNA" Wake-Word Training Pipeline (`ml/wakeword/`)
Kept cleanly isolated from `backend/.venv`:
```powershell
python -m venv ml\wakeword\.venv
.\ml\wakeword\.venv\Scripts\pip.exe install -r ml\wakeword\requirements.txt
.\ml\wakeword\.venv\Scripts\python.exe ml\wakeword\generate_dataset.py
.\ml\wakeword\.venv\Scripts\python.exe -u ml\wakeword\train_wakeword.py
.\ml\wakeword\.venv\Scripts\python.exe ml\wakeword\verify_onnx.py
```
`train_wakeword.py` exports `hey_luna.onnx` and installs all three required ONNX assets persistently into `mobile/modules/luna-background/android/src/main/assets/wakeword/` so they survive `expo prebuild`.
