# BQQU SMART — Offline Dependency & Network Isolation Audit

**Generated:** 2026-12-08T19:13:16Z

## 1. Android Manifest Network Permissions
Inspection of `app/src/main/AndroidManifest.xml`:
```xml
6:    <uses-permission android:name="android.permission.INTERNET" tools:node="remove" />
```
- `android.permission.INTERNET` is explicitly stripped via `tools:node="remove"`.
- `android.permission.ACCESS_NETWORK_STATE` is explicitly stripped via `tools:node="remove"`.
- `android:allowBackup="false"` prevents automatic Google cloud backup leakage.
- `android:usesCleartextTraffic="false"` blocks HTTP cleartext traffic.

## 2. Android Gradle Cloud SDK Audit (`app/build.gradle.kts`)
Search for `firebase`, `retrofit`, `okhttp`, `google-services`:
- Matches: `0 matches (CLEAN)`
- Removed unused Firebase BoM, Firestore, Auth, Retrofit, OkHttp, and Google Services plugin dependencies from starter template while preserving `signingConfigs` verbatim.

## 3. Node / Web Dependency Audit (`package.json`)
- Removed unused cloud SDK `@google/genai` (and 40 transitive packages).
- Source code import scan for `@google/genai`: `0 matches (CLEAN)`.
- Added missing `react-is@^19.0.1` (required by `recharts@3.11.3`).
- Aligned `esbuild@^0.28.0` to resolve `vite@8.4.1` peer conflict without `--legacy-peer-deps`.
- `npm run dev` / `npm run start` run local Vite SPA without external servers.

## 4. Runtime WebView Isolation
- All HTML/JS/CSS assets bundled locally under `app/src/main/assets/webapp/` (6 files, 8,074,027 bytes).
- Duplicate unused 2.3 MB CSV under `assets/webapp/assets/aistudio/` stripped by `sync:android-webapp`.
- Strict `URI` origin validator allows **only** `https://bqqu.local/...` (no ports, no userInfo, no subdomains, no suffix spoofing).
- Remaining known optional external reference: Leaflet raster tile servers are unreachable offline; offline GeoJSON/hierarchy and coordinate plotting remain functional without internet.
