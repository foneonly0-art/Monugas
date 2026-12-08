# BQQU SMART — Changelog

## [18.2.0-offline] — 2026-12-08
### Added
- **Verified Android APK Builds:** Compiled, signed, and verified both Debug (`18,535,179 bytes`, `versionCode 19`) and Release (`15,181,430 bytes`, `versionCode 19`) offline APKs with OpenJDK `21.0.13.1`, Gradle `9.3.1`, and Android SDK `36.1` (`build-tools;36.0.0`). Independently verified with `aapt2` (0 `INTERNET` / `ACCESS_NETWORK_STATE` permissions; uncompressed `7,118,848`-byte SQLite v9 asset) and `apksigner verify` (Scheme v2).
- **SQLite Migration `009_single_owner_and_device_binding` (`user_version = 9`):** Added singleton `local_installation_binding (id INTEGER PRIMARY KEY CHECK (id = 1))` table; preserved all 7 historical `users` rows for FK & audit provenance while setting only `usr-admin-01` active (`active = 1`) across `users` and `local_app_state` (`primary` + `lkg` with recomputed SHA-256 checksums).
- **Single-User / Single-Device Enforcement:** Implemented `getLocalInstallationBinding`, `syncNativeInstallationBinding`, and `bindLocalOwnerAccount` (TS) alongside `BqquDatabaseManager.getOrCreateInstallationBinding` / `bindOwnerAccount` and `BQQU_GET_INSTALLATION` / `BQQU_BIND_OWNER` RPCs (Kotlin); updated `AuthGateScreen.tsx` and `src/App.tsx` to enforce single bound owner account while keeping legacy `serverAuthStatus` test compatibility.
- **Encrypted Native Backup V2 (`BQQU_SMART_ENCRYPTED_BACKUP_V2` / `.bqquenc`):** Added `PBKDF2WithHmacSHA256` (120,000 iterations, random 16B salt) + `AES/GCM/NoPadding` (256-bit key, random 12B IV, 128-bit tag, 42-byte binary header bound as GCM AAD) in `BqquBackupManager.kt`, with key/passphrase zeroing in `finally`, auto-detection on restore, ephemeral passphrase handling in `MainActivity.kt`, and passphrase/confirm UI in `AndroidSqliteBackupPanel`.
- **Native Kotlin JUnit Encryption Test:** Added `encryptedBackupEnvelopeRoundTripsAndRejectsWrongPassphraseOrTamper` to `BqquOfflineHostTest.kt` (5/5 PASS; 6/6 with `ExampleUnitTest`).
- **Additional Web Regression Tests:** Added 3 v18.2.0 tests in `androidUpgradeVerification.test.ts` (single-owner binding & rebind rejection, external HTTPS URL rejection & offline GIS zero-tile check, native backup V2 encryption & zero cloud/HTTP Gradle check) — bringing verified Vitest coverage to **15/15 files, 155/155 tests PASS**.
- **Release Package (`BQQU_SMART_RELEASE/`):** Bundled verified Debug APK, Release APK, and clean updated source archive with SHA-256 checksums.

### Changed / Optimized
- **Web Bundle Code Splitting (`vite.config.ts`):** Configured Vite 8 Rolldown `codeSplitting.groups` (`vendor-react`, `vendor-charts`, `vendor-gis`, `vendor-export`, `data-baseline`), shrinking the main entry chunk (`index-*.js`) from 7.64 MB to **2.68 MB** (~65% smaller, 487 KB compressed in release APK). Replaced `__dirname` with `import.meta.dirname`.
- **Strict Offline Transport Hardening (`src/lib/backendClient.ts`):** Added `isNativeOfflineRuntimeHost()` guard (`bqqu.local` / `ReactNativeWebView`) and restricted `setBackendBaseUrlForTests()` strictly to loopback `http://127.0.0.1:` / `http://localhost:`.
- **Static Sync Imports (`src/App.tsx`):** Converted 2 redundant dynamic `import('./lib/syncEngine')` calls to static imports (eliminating bundler chunk warning).
- **Root Gradle Cleanup (`build.gradle.kts`):** Removed unused `google.devtools.ksp`, `secrets`, and `google.services` plugin declarations.
- **Updated Offline Test Baseline (`src/tests/offlineOnlyConversion.test.ts`):** Aligned assertions with canonical compacted v9 SQLite asset (`app/src/main/assets/db/bqqu_smart.sqlite`) and native Kotlin host.

### Fixed
- **Kotlin `2.4.21` Compilation Errors:** Added explicit `arrayOf<Any>(...)` on mixed-type `execSQL` bind arrays in `BqquDatabaseManager.kt` migrations 008/009; disambiguated `Intent.setType(...)` from outer `val type` in `MainActivity.kt` `BQQU_SHARE_FILE` handler.

## [18.1.0-offline] — 2026-12-08
### Fixed
- **P0-01**: Added missing `react-is@^19.0.1` and aligned `esbuild@^0.28.0` in `package.json`.
- **P0-02**: Eliminated 16.3 MB duplicate location hierarchy inside `local_app_state`; repaired 4 stripped seed records (`rec-m01-001`, `rec-m04-001`, `rec-m06-001`, `rec-m15-001`); reduced bundled DB size from 31.38 MB to 6.78 MB.
- **P1-01..P1-11**: Fixed M04 approved-only balance (`150.0 kg`), M04 transfer validation, fail-closed attachment persistence, M15/HR confidentiality oracle & alert filtering, durable progressive auth lockout, strict WebView origin validation, manual Configuration Centre tabs, and module-specific validation rules.
- Removed unused `@google/genai`, obsolete `DEC-001..011` workflow blockers, `INTERNET`/`ACCESS_NETWORK_STATE` permissions, and Firebase/Retrofit/OkHttp dependencies.
