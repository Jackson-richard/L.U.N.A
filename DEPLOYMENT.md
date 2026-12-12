# L.U.N.A. Production Deployment & Release Guide

## 1. Independent Remote Backend Hosting
The `backend/Dockerfile` builds a slim, non-root (`luna` user) FastAPI image listening on `${PORT:-8000}` with healthchecks targeting `/health` and readiness validation at `/ready`.

### Recommended Hosting Evaluation (Free / Low-Cost)
- **Render (Free Web Service)**: Supports Docker directly via `backend/Dockerfile`. Free tier sleeps after ~15 minutes of inactivity; cold-start latency can take 20–50 seconds. Paid starter tier removes sleeping.
- **Railway / Fly.io**: Smooth Docker container execution with persistent regional routing; low monthly usage cost once free trial credits finish.
- **Self-Hosted VPS / Cloud VM behind Caddy/Nginx TLS**: Always-on, zero cold start, full control over environment secrets.

### Quick Render Blueprint Deployment (Free Tier)
1. Push your repository updates to GitHub (`Jackson-richard/L.U.N.A`).
2. In Render Dashboard, choose **New -> Blueprint** and select the repo (`render.yaml` is configured at repo root pointing to `backend/Dockerfile`, `/ready` healthcheck, and `plan: free`).
3. Supply your secret environment variables in Render (`GEMINI_API_KEY`, `FISH_AUDIO_API_KEY`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`). `FISH_AUDIO_VOICE_ID=5bbd039a382c483fa5f6a1fed89d0b2c` and `FISH_AUDIO_MODEL=s2.1-pro-free` are pre-set.
4. Once `https://<your-service>.onrender.com/ready` returns HTTP `200`, set `EXPO_PUBLIC_BACKEND_URL=https://<your-service>.onrender.com` in `mobile/.env` before building the release APK (or set it temporarily in `Settings -> System Diagnostics -> Cloud Server Override`).

> **Note**: Render free-tier web services spin down after ~15 minutes of inactivity and take ~25–50 seconds on the first cold-start request. Paid starter hosting removes sleep if desired. Never use `localhost` or `10.0.2.2` in production release APKs.

### Local ADB USB Reverse Tunnel (Rapid Physical Dev Testing)
When iterating on a USB-connected Android device (`CMF Phone 2 Pro`) without remote hosting yet:
```powershell
adb reverse tcp:8000 tcp:8000
cd backend; .\.venv\Scripts\uvicorn app.main:app --host 0.0.0.0 --port 8000
```
Then set `http://127.0.0.1:8000` in `mobile/.env` (`EXPO_PUBLIC_BACKEND_URL`) or in `Settings -> Diagnostics`.

### Local Container Smoke Command
```powershell
cd backend
docker build -t luna-backend:1.0.0 .
docker run --rm -p 8000:8000 --env-file .env -e LUNA_ENV=production luna-backend:1.0.0
```

## 2. Mobile Production Environment Configuration
Before generating a production release APK/AAB for physical distribution:
1. Create `mobile/.env` from `mobile/.env.example`.
2. Set `EXPO_PUBLIC_BACKEND_URL=https://<your-deployed-backend-domain>` (HTTPS only).
3. Ensure `EXPO_PUBLIC_LUNA_DEV_TOKEN` is **omitted** (release runtime automatically ignores `devAccessToken` and authenticates requests via verified Supabase user JWTs).

## 3. Android Release Keystore & Signing (User-Controlled)
Never commit `.jks` / `.keystore` files or passwords to Git (`*.jks` and `*.keystore` are excluded in `.gitignore`).

Generate a release keystore securely outside the repository:
```powershell
keytool -genkeypair -v -storetype PKCS12 -keystore "$HOME\luna-release-key.keystore" -alias luna-release -keyalg RSA -keysize 2048 -validity 10000
```

Set temporary shell environment variables for Gradle release signing:
```powershell
$env:LUNA_UPLOAD_STORE_FILE="$HOME\luna-release-key.keystore"
$env:LUNA_UPLOAD_STORE_PASSWORD="<YOUR_STORE_PASSWORD>"
$env:LUNA_UPLOAD_KEY_ALIAS="luna-release"
$env:LUNA_UPLOAD_KEY_PASSWORD="<YOUR_KEY_PASSWORD>"
```

Build ARM64 standalone Release APK & AAB cleanly:
```powershell
cd mobile\android
.\gradlew.bat :app:assembleRelease :app:bundleRelease -PreactNativeArchitectures=arm64-v8a
```

Verify APK signature:
```powershell
& "$env:ANDROID_HOME\build-tools\37.0.0\apksigner.bat" verify --verbose mobile\android\app\build\outputs\apk\release\app-release.apk
```
