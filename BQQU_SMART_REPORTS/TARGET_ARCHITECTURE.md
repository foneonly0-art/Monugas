# BQQU SMART — Target Offline Android Architecture (v18.1.0-offline)

**Generated:** 2026-12-08T19:13:16Z
**Mode:** 100% Offline, Single-User, Single-Device Android Application

## 1. Architectural Overview
The upgraded architecture eliminates all remote API servers, cloud authentication, Firebase SDKs, and Expo managed build dependencies. The Android device is the sole operational runtime and authoritative local data store.

```
+-------------------------------------------------------------------+
| Native Android Offline Host (Kotlin / Jetpack Compose / SDK 36)   |
|  - MainActivity.kt (WebView locked to https://bqqu.local/)        |
|  - BqquWebViewSecurity.kt (Strict URI origin + Zip-Slip guard)    |
|  - BqquKeystoreManager.kt (Hardware AES/GCM/NoPadding keystore)   |
|  - BqquDatabaseManager.kt (SQLite WAL, migrations, LKG recovery)  |
|  - BqquBackupManager.kt (Atomic SHA-256 ZIP export & rollback)    |
+------------------------+------------------------------------------+
                         | window.ReactNativeWebView bridge (sync)
+------------------------v------------------------------------------+
| Embedded Production React 19 + TypeScript + Vite 8 SPA            |
|  - Bundled locally in app/src/main/assets/webapp/                 |
|  - Served via shouldInterceptRequest (zero network sockets)       |
|  - 15 Operational Modules (M01-M15) + 14 Shared Workspaces        |
|  - Manual Offline Configuration Centre (10 admin areas)           |
+------------------------+------------------------------------------+
                         |
+------------------------v------------------------------------------+
| Canonical Local Persistence (App-Private Storage)                 |
|  - SQLite v8 DB (WAL, synchronous=FULL, foreign_keys=ON)          |
|  - App-private attachment blob store (atomic *.tmp + fsync)       |
|  - Android Keystore vault master key wrapper                      |
+-------------------------------------------------------------------+
```

## 2. Host Components
- **`MainActivity.kt`**: Hosts hardened `WebView` with `shouldInterceptRequest` serving exclusively from `assets/webapp/` on `https://bqqu.local/`. Blocks all external origins, file URLs, content URLs, and cleartext traffic. Injects synchronous `window.ReactNativeWebView` shim supporting all 16 legacy RPC commands plus durable auth lockout (`BQQU_AUTH_LOCKOUT_*`), native offline GPS (`BQQU_CAPTURE_GPS`), native ZIP backup/restore (`BQQU_EXPORT_BACKUP_ZIP`, `BQQU_IMPORT_BACKUP_ZIP`), and SQLite diagnostics (`BQQU_SQLITE_INTEGRITY`). Handles runtime Camera/GPS permissions with rationale dialogs, SAF file pick/export, `PrintManager` PDF export, `FileProvider` share, hardware back button, and `onPause`/`onStop` state flush + WAL checkpoint.
- **`BqquWebViewSecurity.kt`**: Strict RFC `URI` validator enforcing exact scheme `https`, exact host `bqqu.local`, no port, and no userInfo (defeats `https://bqqu.local.evil.com` prefix bypass). Includes canonical path traversal guard for asset loading and Zip-Slip protection for backup extraction.
- **`BqquKeystoreManager.kt`**: Manages hardware-backed `AES/GCM/NoPadding` master key in AndroidKeyStore to wrap/unwrap and rotate the local vault master key used for confidential M15/HR payloads.
- **`BqquDatabaseManager.kt`**: Manages single-authority SQLite database extracted from `assets/db/bqqu_smart.sqlite` on first run, executing transactional versioned migrations (pre-migration backup snapshot), startup `PRAGMA quick_check`, corrupt DB/JSON quarantine with automatic LKG recovery, relational `locations` hydration (7,257 rows), atomic `primary`/`lkg` commit, durable `local_auth_lockout`, and atomic attachment blob writes.
- **`BqquBackupManager.kt`**: Exports/restores deterministic ZIP packages containing a checkpointed SQLite snapshot, attachment blobs, and a `manifest.json` with SHA-256 digests per file. Restoration stages into a temporary directory, verifies every checksum, runs `PRAGMA integrity_check`, captures a pre-restore rollback snapshot, swaps atomically, and rolls back automatically on any failure.

## 3. Isolated Legacy Assets
- `server/` and `scripts/` are retained for historical traceability and automated regression tests (`phase6ReportingConsolidation.test.ts`), not deployed in the Android host.
- `android-expo/App.tsx` was also hardened for strict origin validation (`P1-06`), though the native Gradle project in `app/` is the canonical Android build target.
