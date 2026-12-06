# L.U.N.A. Production Deployment & Release Guide

## 1. Independent Remote Backend Hosting
The `backend/Dockerfile` builds a slim, non-root (`luna` user) FastAPI image listening on `${PORT:-8000}` with healthchecks targeting `/health` and readiness validation at `/ready`.

### Recommended Hosting Evaluation (Free / Low-Cost)
- **Render (Free Web Service)**: Supports Docker directly via `backend/Dockerfile`. Free tier sleeps after ~15 minutes of inactivity; cold-start latency can take 20–50 seconds. Paid starter tier removes sleeping.
- **Railway / Fly.io**: Smooth Docker container execution with persistent regional routing; low monthly usage cost once free trial credits finish.
- **Self-Hosted VPS / Cloud VM behind Caddy/Nginx TLS**: Always-on, zero cold start, full control over environment secrets.

> **Important**: Never purchase services blindly; set `LUNA_ENV=production`, configure real `GEMINI_API_KEY`, `FISH_AUDIO_API_KEY`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, and verify `GET /ready` returns HTTP `200`. Do **not** point a standalone release APK to `localhost` or `10.0.2.2`.

### Local Container Smoke Command
```powershell
cd backend
docker build -t luna-backend:1.0.0 .
docker run --rm -p 8000:8000 --env-file .env -e LUNA_ENV=production luna-backend:1.0.0
```

## 2. Mobile Production Environment Configuration
Before generating a production release APK/AAB for physical distribution:
1. Create `mobile/.env` from `mobile/.env.example`.
2. Set `EXPO_PUBLIC_API_URL=https://<your-deployed-backend-domain>` (HTTPS only).
3. Ensure `EXPO_PUBLIC_LUNA_DEV_TOKEN` is **omitted** (release runtime automatically ignores `devAccessToken`).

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
