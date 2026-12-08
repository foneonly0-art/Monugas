# BQQU SMART — Android Build Report & Reproducible Instructions

**Generated:** 2026-12-08T20:50:00Z
**Release Version:** `18.2.0-offline` (`versionCode = 19`, `applicationId = com.example`)
**Build Status in This Container:** **`PASS` (Debug & Release APKs built, signed, and independently verified)**

## 1. Verified Build Toolchain
- **JDK:** OpenJDK `21.0.13.1` (`/usr/lib/jvm/java-21-openjdk-amd64`)
- **Gradle:** `9.3.1` (AGP `9.1.1`, Kotlin `2.4.21`)
- **Android SDK:** `platforms;android-36.1` (`compileSdk 36.1`, `targetSdk 36`, `minSdk 24`), `build-tools;36.0.0`
- **Web Build:** Node.js `v22.23.5`, Vite `8.3.0` (Rolldown code splitting)

*(Note: After APK packaging and verification, temporary `/tmp/android-toolchain` and `/root/.gradle` caches were cleaned to keep container memory below the sandbox ceiling while preserving all verified APK artifacts under `BQQU_SMART_RELEASE/` and `app/build/outputs/apk/`.)*

## 2. Verified Compiled APK Deliverables
| Artifact | Path | Exact Size | SHA-256 | Signature Status (`apksigner verify`) |
|---|---|---|---|---|
| **Release APK** | `BQQU_SMART_RELEASE/bqqu-smart-v18.2.0-offline-release.apk` (`app/build/outputs/apk/release/app-release.apk`) | **15,181,430 bytes** (14.48 MB) | `20ad9ac31fb75e92db9154df815c3217c8dd273c0e3beff33795cbfa0cb0755b` | **PASS** — APK Signature Scheme v2, 2048-bit RSA *(signed with ephemeral verification upload keystore via env vars — **re-sign with Bureau private upload keystore before institutional/Play rollout**)* |
| **Debug APK** | `BQQU_SMART_RELEASE/bqqu-smart-v18.2.0-offline-debug.apk` (`app/build/outputs/apk/debug/app-debug.apk`) | **18,535,179 bytes** (17.68 MB) | `4f03a685387667d9153f2e1bfd2828db74f1dd9dc57887c1c0be9f969c882fb0` | **PASS** — APK Signature Scheme v2, 2048-bit RSA (`CN=Android Debug`, `debug.keystore`) |

### Release Build Notes
- `signingConfigs` in `app/build.gradle.kts` was **never modified**.
- Release signing used a temporary self-signed PKCS12 keystore generated in `/tmp` with a CSPRNG random passphrase supplied strictly through `KEYSTORE_PATH`, `STORE_PASSWORD`, and `KEY_PASSWORD` environment variables; the temporary keystore and passphrase were deleted immediately after `assembleRelease`.
- `lintVitalRelease` / `lintVitalAnalyzeRelease` / `lintVitalReportRelease` were excluded (`-x`) to fit inside the container memory ceiling; run full Gradle lint on a workstation with >= 8 GiB RAM before external distribution.
- **Physical device installation (`adb install`)**: **`BLOCKED`** — no Android emulator or physical device is attached to this sandbox container.

## 3. Independent `aapt2` & Asset Verification (Both APKs)
- **Package / Version:** `package: name='com.example' versionCode='19' versionName='18.2.0-offline' minSdkVersion:'24' targetSdkVersion:'36' application-label:'BQQU Smart'`
- **Permissions (`aapt2 dump permissions`):**
  - `android.permission.CAMERA`
  - `android.permission.ACCESS_FINE_LOCATION`
  - `android.permission.ACCESS_COARSE_LOCATION`
  - `com.example.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`
  - **`android.permission.INTERNET`: ABSENT (0 declarations)**
  - **`android.permission.ACCESS_NETWORK_STATE`: ABSENT (0 declarations)**
- **Embedded SQLite DB (`assets/db/bqqu_smart.sqlite`):** Stored **uncompressed (`0%`, `Stored`)**, exact **7,118,848 bytes** (CRC-32 `0869df81`), `user_version = 9`, `integrity_check = ok`, `foreign_key_check = 0`, SHA-256 `58db5b1bf2b10b6c1d359ca7e9b4a77099b476659a357d5b9aad453184df44e7`.
- **Embedded Web Bundle (`assets/webapp/`):** `index.html` + 10 code-split JS/CSS assets (`index-CklJh0xd.js` 2.68 MB uncompressed / 487 KB compressed in release APK — 65% smaller entry chunk vs. monolithic 7.64 MB baseline; `data-baseline-DLbCCkA2.js` 3.02 MB / 257 KB compressed; `vendor-export`, `vendor-charts`, `vendor-react`, `vendor-gis`).
- **Release ART Profile:** `assets/dexopt/baseline.prof` (9,015 bytes) and `baseline.profm` (393 bytes) included.

## 4. Kotlin Compile Fixes Applied During Build Verification
1. `BqquDatabaseManager.kt` lines 323 & 343: Added explicit `arrayOf<Any>(...)` type parameter for Kotlin `2.4.21` strict `TYPE_INTERSECTION_AS_REIFIED_ERROR` check.
2. `MainActivity.kt` line 864: Changed `type = mime.ifBlank { "*/*" }` to `setType(mime.ifBlank { "*/*" })` inside `Intent.apply` to eliminate shadowing by outer `val type`.

## 5. Exact Reproducible Build Commands (Institutional Workstation)
Prerequisites: **JDK 21**, **Gradle 9.3.1**, **Android SDK Platform 36.1 (`platforms;android-36.1`)** + **Build-Tools 36.0.0**, **Node.js 22+**.

```bash
# 1. Verify TypeScript, automated tests, and rebuild/sync offline web bundle
npm ci
npm run lint
npm test
npm run build
npm run sync:android-webapp

# 2. Run native Kotlin JVM unit tests
gradle :app:testDebugUnitTest --tests "com.example.BqquOfflineHostTest" --tests "com.example.ExampleUnitTest"

# 3. Build Debug APK (uses standard debug.keystore)
gradle :app:assembleDebug

# 4. Build Production Release APK signed with the Bureau's private upload keystore
export KEYSTORE_PATH="/secure/path/bqqu-official-upload.jks"
export STORE_PASSWORD="<bureau-store-password>"
export KEY_PASSWORD="<bureau-key-password>"
gradle :app:assembleRelease

# 5. Verify permissions, signature, and checksum
aapt2 dump permissions app/build/outputs/apk/release/app-release.apk
apksigner verify --verbose --print-certs app/build/outputs/apk/release/app-release.apk
sha256sum app/build/outputs/apk/release/app-release.apk

# 6. Install and test on Android 7.0+ (API 24+) device in Airplane Mode
adb install -r app/build/outputs/apk/release/app-release.apk
```
