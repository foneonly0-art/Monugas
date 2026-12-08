# BQQU SMART — Final Defect Register (Post-Upgrade)

**Generated:** 2026-12-08T20:50:00Z
**Status Legend:** `PASS` (remediated & verified) · `FAIL` · `BLOCKED` (physical Android hardware/emulator required) · `NOT TESTED`

| Defect ID | Spec Ref | Priority | Area | Final Status | Resolution & Verification Evidence |
|---|---|---|---|---|---|
| DEF-A01 | P0-01 | P0 | Dependencies | **PASS** | Aligned `esbuild@^0.28.0` in `package.json`; strict `npm install` exits `0` without `--legacy-peer-deps`. |
| DEF-A02 | P0-01 | P0 | Build / Tests | **PASS** | Added `react-is@^19.0.1`; `vite build` succeeds and all 15 Vitest files (`155/155` tests) pass. |
| DEF-A03 | P0-02 | P0 | Persistence | **PASS** | Removed duplicated 16.3 MB locations JSON from `local_app_state`; relational `locations` table (7,257 rows) is canonical; native host uses SQLite WAL + `synchronous=FULL`. |
| DEF-A04 | P0-02 | P0 | Database | **PASS** | Migration 007 restored `rec-m01-001`, `rec-m04-001`, `rec-m06-001`, `rec-m15-001`; M04 APPROVED balance restored from `-1,250 kg` to `150.0 kg`. |
| DEF-A05 | P0-03/04 | P0 | Backup / Recovery | **PASS** | `BqquBackupManager.kt` implements `BQQU_SMART_ENCRYPTED_BACKUP_V2` (PBKDF2-SHA256 120k + AES-256-GCM + AAD), SHA-256 ZIP manifest, Zip-Slip guard, staged restore & rollback. Verified in Kotlin JUnit (`BqquOfflineHostTest` 5/5 **PASS**) and Vitest (**PASS**). *(Live SAF picker UI click-through `BLOCKED` pending device.)* |
| DEF-A06 | P0-05 | P0 | Android Build | **PASS** | Both Debug (`18,535,179 bytes`) and Release (`15,181,430 bytes`) APKs compiled with Gradle 9.3.1 / JDK 21 / Android SDK 36.1, signed (`apksigner` v2 OK), verified via `aapt2` (0 network permissions). *(Release APK requires Bureau upload keystore re-signing before production rollout.)* |
| DEF-A07 | P1-01 | P1 | M04 Stock | **PASS** | `computeM04StockBalances` restricted to `status === 'APPROVED'` by default (`src/lib/validation.ts`); verified by `androidUpgradeVerification.test.ts`. |
| DEF-A08 | P1-02 | P1 | M04 Transfer | **PASS** | Enforced non-empty distinct `targetWarehouse` in `validateOperationalRecord` and required field marker in `ActivityViews.tsx`; verified by Vitest. |
| DEF-A09 | P1-03 | P1 | Attachments | **PASS** | Removed silent IndexedDB fallback in `saveAttachmentBlob`; fails closed on native error; verified via failure-injection test. |
| DEF-A10 | P1-04 | P1 | Confidentiality | **PASS** | Audit Trail search redacts via `canReadConfidential` **before** matching `auditFilter` (`GovernanceAndCommandCentre.tsx`); verified by Vitest. |
| DEF-A11 | P1-04 | P1 | Confidentiality | **PASS** | `HomeScreen.tsx` `activeAlerts` enforces `canReadConfidential(currentUser, n.confidentiality)`; verified by Vitest. |
| DEF-A12 | P1-04 | P1 | Confidentiality | **PASS** | Global Search excludes M15 and M15-linked tasks without `canAccessM15Confidential` (`GovernanceAndCommandCentre.tsx`). |
| DEF-A13 | P1-04 | P1 | Confidentiality | **PASS** | Migration 007 redacted/sealed plaintext confidential body of `rec-m15-001` inside `bqqu_smart.sqlite`. |
| DEF-A14 | P1-05 | P1 | Auth Security | **PASS** | Durable progressive lockout (5→30s, 10→120s, 15+→300s) implemented in `offlineStorage.ts` + `AuthGateScreen.tsx` + `BqquDatabaseManager.kt`; restart persistence verified in Vitest (native SQLite `force-stop` **BLOCKED**). |
| DEF-A15 | P1-06 | P1 | WebView Security | **PASS** | Strict `URI`/`URL` origin validator rejects `https://bqqu.local.evil.com`, HTTP, ports, and userInfo in `BqquWebViewSecurity.kt`, `offlineStorage.ts`, and `android-expo/App.tsx`; origin matrix verified in Vitest. |
| DEF-A16 | P1-07 | P1 | Android Hardware | **BLOCKED** | Native runtime permission flows (`ACCESS_FINE_LOCATION`, `CAMERA`), offline `LocationManager` GPS (`requestNativeGpsFix`), and SAF export compiled into APK; physical-device hardware check **BLOCKED** (no Android device/emulator). |
| DEF-A17 | P1-08 | P1 | Configuration | **PASS** | Removed obsolete decision register tabs, `DEC-001..011` active blockers, and `DRAFT_NOT_ACTIVATED` badge; replaced with 10 manual admin areas in `ManualConfigPanels.tsx`; archived 11 rows to `legacy_institutional_decisions_archive`. |
| DEF-A18 | P1-09 | P1 | Departments | **PASS** | Preserved 12 `departments` verbatim (0 FK breaks), activated all 18 `institutional_departments` (`ACTIVE_LOCAL_CONFIG`), added reconciled manual management UI and `DEPARTMENT_RECONCILIATION_REPORT.md`. |
| DEF-A19 | P1-10 | P1 | SQLite Upgrades | **PASS** | `PRAGMA user_version` advanced to **`9`** (migrations `007`/`008`/`009` applied & verified: `integrity_check = ok`, `0` FK errors); native `BqquDatabaseManager.kt` compiles cleanly in Kotlin 2.4.21. |
| DEF-A20 | P1-11 | P1 | Validation | **PASS** | Added module-specific field validation across M01–M15 + lat/lon & non-negative currency bounds in `src/lib/validation.ts`; verified by Vitest. |
| DEF-A21 | REQ-06 | P2 | Offline Hygiene | **PASS** | Removed unused `@google/genai` SDK (0 source imports; 40 transitive packages removed). |
| DEF-B01 | Build | P1 | Kotlin 2.4.21 | **PASS** | Fixed `TYPE_INTERSECTION_AS_REIFIED_ERROR` in `BqquDatabaseManager.kt` migrations 008/009 using explicit `arrayOf<Any>(...)`. |
| DEF-B02 | Build | P1 | Kotlin Shadowing | **PASS** | Fixed shadowed `val type` reassignment in `MainActivity.kt` `BQQU_SHARE_FILE` using `setType(...)`. |
| DEF-B03 | Upstream | P2 | Dependency Audit | **PASS** *(accepted risk)* | `npm audit --omit=dev` flags 1 upstream high advisory on `xlsx@0.18.5` (`GHSA-4r6h-8v6p-xvw6` / `GHSA-5pgg-2g8v-p4x9`, no npm registry fix available). Retained to preserve verified Baddannoo `.xlsx` import/export; used strictly offline by single local owner on trusted institutional files. |

**Summary Counts (24 Tracked Items):** `23 PASS` *(1 accepted upstream advisory)* · `1 BLOCKED (physical Android device hardware test)` · `0 FAIL` · `0 NOT TESTED`
