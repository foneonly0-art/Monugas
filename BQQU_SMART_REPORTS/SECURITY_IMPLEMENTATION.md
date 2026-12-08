# BQQU SMART — Security Implementation Report (`v18.2.0-offline`)

**Generated:** 2026-12-08T20:50:00Z

## 1. Verified Security Controls
| Control / Spec Ref | Threat Mitigated | Implementation | Status |
|---|---|---|---|
| **Single Local Owner & Device Binding (Mig 009)** | Unauthorized second operator / multi-account drift on single-user device | Singleton `local_installation_binding` (`CHECK (id = 1)`) in SQLite v9 + `bindLocalOwnerAccount` / `BqquDatabaseManager.bindOwnerAccount` failing closed if bound to a different user; 1 active user (`usr-admin-01`), 6 inactive historical rows kept solely for FK/audit provenance | **PASS** (Vitest + SQLite v9 verified) |
| **Encrypted Native Backup V2 (`BQQUENC2`)** | Plaintext backup exposure on external storage / tampering | `BqquBackupManager.kt` (`PBKDF2WithHmacSHA256` 120,000 iters, 16B salt, `AES/GCM/NoPadding` 256-bit key, 12B IV, 128-bit tag, 42B header bound as GCM AAD); zeroes key bytes & `PBEKeySpec` in `finally`; clears ephemeral RPC passphrases immediately | **PASS** (Kotlin JUnit verified) |
| **Strict Loopback-Only Test Transport Guard** | Accidental external network override or hidden remote API call | `backendClient.ts` blocks `bqqu.local` and `ReactNativeWebView` hosts and rejects all non-loopback URLs (including `https://`) | **PASS** (Vitest verified) |
| **Zero Network Permissions in Compiled APKs** | Background network traffic, cloud telemetry, data exfiltration | `INTERNET` & `ACCESS_NETWORK_STATE` removed via `tools:node="remove"`; `allowBackup="false"`; `usesCleartextTraffic="false"`; verified absent via `aapt2 dump permissions` on both compiled APKs | **PASS** (Compiled APK verified) |
| **P1-04** M15 / HR Confidentiality Isolation | Blind audit search oracle, alert leakage, global search task exposure, plaintext seed body | Redaction applied prior to search filtering; `HomeScreen` alerts filtered by role clearance; M15 tasks excluded; `rec-m15-001` sealed in SQLite | **PASS** (Vitest + DB verified) |
| **P1-05** Durable Auth Lockout | Bypassing brute-force lockout via reload/restart | Progressive backoff (5→30s, 10→120s, 15+→300s) persisted in SQLite `local_auth_lockout` + `localStorage` mirror | **PASS** (Vitest verified; live `am force-stop` **BLOCKED** pending device) |
| **P1-06** Strict WebView Origin Boundary | Lookalike hosts (`https://bqqu.local.evil.com`), ports, userInfo, `file://`/`javascript:` schemes | Exact `URI`/`URL` parser accepting only `https://bqqu.local` (no port/userInfo) and `about:blank` | **PASS** (Kotlin JUnit + Vitest verified) |
| **Zip-Slip & Zip-Bomb Defense** | Path traversal / disk exhaustion during backup restore | `BqquWebViewSecurity.isSafeArchiveEntryName` + canonical path prefix check + 256 MB extraction ceiling | **PASS** (Kotlin JUnit verified) |
| **Android Keystore Master Key Wrapping** | Plaintext local vault key storage | `BqquKeystoreManager.kt` wraps master key with AndroidKeyStore `AES/GCM/NoPadding` | **BLOCKED** *(compiled in APK; hardware Keystore runtime requires physical Android device)* |

## 2. Signing Configuration Integrity
- `signingConfigs` inside `app/build.gradle.kts` was preserved completely untouched.
- No release signing passwords or private upload keys are committed in source control.
- The compiled verification release APK (`BQQU_SMART_RELEASE/bqqu-smart-v18.2.0-offline-release.apk`) was signed with an ephemeral random-passphrase verification keystore injected strictly through env vars and deleted immediately after build. **For institutional/Play distribution, re-build/re-sign using the Bureau's private upload keystore.**

## 3. Production Dependency Audit (`npm audit --omit=dev`)
- **Critical:** `0`
- **High:** `1` — `xlsx@0.18.5` (upstream SheetJS advisories `GHSA-4r6h-8v6p-xvw6` Prototype Pollution & `GHSA-5pgg-2g8v-p4x9` ReDoS; npm registry reports *"No fix available"* for the `xlsx` package line). Retained unchanged to preserve verified Baddannoo `.xlsx` import/export functionality; mitigated offline by single-owner device operation on trusted local institutional spreadsheets. Recommend evaluating migration to `exceljs` or SheetJS CDN tarball in a future cycle if untrusted external `.xlsx` files will be opened.
- **Moderate / Low:** `0`
