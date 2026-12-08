# BQQU SMART — Test Execution Report (`v18.2.0-offline`)

**Generated:** 2026-12-08T20:50:00Z
**Execution Environment:** Node.js `v22.23.5`, npm `10.9.9`, Vite `8.3.0`, Vitest `5.1.2`, OpenJDK `21.0.13.1`, Gradle `9.3.1`, Android SDK `36.1` / Build-Tools `36.0.0` (no physical Android device or emulator available)

## 1. Summary Comparison (Baseline vs. `v18.2.0-offline`)
| Check | Baseline (`untitled (4).zip`) | Verified `v18.2.0-offline` Result | Status |
|---|---|---|---|
| Clean `npm install` (no `--legacy-peer-deps`) | FAIL (`ERESOLVE`) | Exit code `0` | **PASS** |
| TypeScript check (`npx tsc --noEmit`) | FAIL (missing `react-is`) | Exit code `0` (0 errors) | **PASS** |
| Production SPA build (`npm run build`) | FAIL | Succeeded with code splitting (11 bundle files, 0 errors, synced to `app/src/main/assets/webapp/`) | **PASS** |
| Vitest Automated Suite (`--maxWorkers=1`) | FAIL (5/14 failed) | **15/15 files, 155/155 tests passed** (`86.26s`, 0 failures, 0 skipped) | **PASS** |
| SQLite `PRAGMA integrity_check` | `ok` (31.38 MB, `user_version=0`) | `ok` (**7,118,848 bytes / 6.79 MB**, `user_version=9`, single active owner) | **PASS** |
| SQLite `PRAGMA foreign_key_check` | `0` | `0` violations across all tables | **PASS** |
| Native Kotlin JVM Unit Tests (`BqquOfflineHostTest`, `ExampleUnitTest`) | Not present | **6/6 tests passed** (`BqquOfflineHostTest` 5/5 in `1.806s`; `ExampleUnitTest` 1/1 in `0.001s`) | **PASS** |
| Robolectric Test (`ExampleRobolectricTest`) | Not executed | Skipped to avoid downloading ~150 MB Android framework JAR inside sandbox RAM limit | **NOT TESTED** |
| Android Debug APK (`:app:assembleDebug`) | Not built | Built & signed (`18,535,179 bytes`, `apksigner verify` v2 OK, 0 network permissions) | **PASS** |
| Android Release APK (`:app:assembleRelease`) | Not built | Built & signed with ephemeral verification keystore (`15,181,430 bytes`, `apksigner verify` v2 OK, 0 network permissions; `-x lintVitalRelease`) | **PASS** |
| Gradle Android `lintVitalRelease` | Not executed | Excluded (`-x`) due to container memory ceiling | **NOT TESTED** |
| Dependency Security Audit (`npm audit --omit=dev`) | Not recorded | 0 critical, **1 high** (`xlsx@0.18.5` upstream GHSA-4r6h-8v6p-xvw6 / GHSA-5pgg-2g8v-p4x9, no npm fix available — documented in `DEFECT_REGISTER.md`) | **PASS** *(reviewed & documented)* |
| Physical Android device hardware tests (`adb install`, Camera/QR, GPS, `am force-stop`, live Airplane Mode) | Not executed | No Android device or KVM emulator attached to container | **BLOCKED** |

## 2. Vitest Automated Test Suites (`15/15 passed`, `155/155 tests`)
1. `src/tests/androidUpgradeVerification.test.ts` (**13 tests PASS** — includes new v18.2.0 tests for single local owner binding & rebind rejection, external HTTPS URL rejection in `backendClient.ts`, zero external map tile URLs in `OromiaMapView.tsx`, native `BQQU_SMART_ENCRYPTED_BACKUP_V2` encryption format, and zero cloud/HTTP Gradle dependencies)
2. `src/tests/bqqu.test.ts` (**PASS**)
3. `src/tests/offlineOnlyConversion.test.ts` (**7 tests PASS** — updated to verify canonical compacted v9 SQLite asset, `schema_migrations = 9`, `7,257` relational locations, `1` active owner / `7` preserved users, `local_installation_binding` table, and native Android manifest/Gradle offline controls)
4. `src/tests/oromiaHierarchy.test.ts` (**6 tests PASS**)
5. `src/tests/phase2Backend.test.ts` (**10 tests PASS**)
6. `src/tests/phase3InstitutionalConfig.test.ts` (**9 tests PASS**)
7. `src/tests/phase4PlanningConsolidation.test.ts` (**7 tests PASS**)
8. `src/tests/phase5OfflineSyncAndAndroid.test.ts` (**9 tests PASS**)
9. `src/tests/phase6ReportingConsolidation.test.ts` (**PASS**)
10. `src/tests/phase7WorkflowAndGovernance.test.ts` (**PASS**)
11. `src/tests/phase8UxAndIntegration.test.ts` (**6 tests PASS**)
12. `src/tests/phaseBP0002DurableQueue.test.ts` (**15 tests PASS**)
13. `src/tests/securityP0.test.ts` (**7 tests PASS**)
14. `src/tests/standardizedReporting.test.ts` (**14 tests PASS**)
15. `src/tests/uiAndNavigation.test.ts` (**8 tests PASS**)

## 3. Native Kotlin JUnit Execution Results (`app/build/test-results/testDebugUnitTest/`)
Executed via `gradle :app:testDebugUnitTest --tests "com.example.BqquOfflineHostTest" --tests "com.example.ExampleUnitTest"`:

### `com.example.BqquOfflineHostTest` (`5 passed, 0 failed, 0 skipped`, `1.806s`)
- `allowedWebViewUrlAcceptsOnlyTrustedOriginAndAboutBlank` (`0.002s`) — **PASS**
- `assetPathResolutionBlocksTraversal` (`0.007s`) — **PASS**
- `zipSlipArchiveGuardBlocksUnsafeEntries` (`0.017s`) — **PASS**
- `sha256HexMatchesStandardVector` (`0.002s`) — **PASS**
- `encryptedBackupEnvelopeRoundTripsAndRejectsWrongPassphraseOrTamper` (`1.769s`) — **PASS** (verified PBKDF2-HMAC-SHA256 120,000 iterations + AES-256-GCM round-trip, distinct random salt/IV per export, weak `<8`-char passphrase rejection, missing passphrase rejection, wrong passphrase rejection, 1-bit ciphertext tamper rejection, and 1-bit header AAD tamper rejection)

### `com.example.ExampleUnitTest` (`1 passed, 0 failed, 0 skipped`, `0.001s`)
- `addition_isCorrect` (`0.001s`) — **PASS**
