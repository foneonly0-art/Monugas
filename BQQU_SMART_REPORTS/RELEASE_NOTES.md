# BQQU SMART — Release Notes (`v18.2.0-offline`)

**Release Date:** 2026-12-08
**Organization:** Oromia Bureau of Agriculture and Natural Resources (OBANR)
**Version:** `18.2.0-offline` (`versionCode = 19`, `applicationId = com.example`, `minSdk = 24` / Android 7.0+, `targetSdk = 36`)

## Highlights
- **100% Offline Single-Device Operation:** Runs without internet connectivity, remote APIs, Firebase, cloud login, telemetry, or sync servers. Both compiled APKs contain **zero** network permissions (`INTERNET` and `ACCESS_NETWORK_STATE` removed and verified absent via `aapt2`).
- **Single Local Owner & Device Registration:** Enforces one active local owner account (`usr-admin-01` on first-run claim) bound to a unique per-installation UUID in SQLite v9 (`local_installation_binding`), while preserving all 7 historical user records for audit and foreign-key provenance.
- **Encrypted Offline Backups (`.bqquenc`):** Optional passphrase-protected backup export/restore using `PBKDF2-HMAC-SHA256` (120,000 iterations) + `AES-256-GCM` with authenticated header metadata, SHA-256 manifest checks, Zip-Slip protection, and automatic rollback on failure.
- **All 15 Modules Preserved:** Full `M01`–`M15` operational functionality, 14 shared workspaces, offline GeoJSON GIS map (`OromiaMapView`, zero external tile URLs), 7,257 canonical Oromia locations, 4,345 activities (3,256 canonical), 12 directorates ↔ 18 active departments, offline Excel/PDF/CSV/JSON reporting, and local document management.
- **Compact & Fast Footprint:** **14.48 MB** Release APK (`15,181,430 bytes`) with embedded uncompressed SQLite v9 database (`6.79 MB`) and code-split web bundle (65% smaller entry JS chunk).

## Release Signing Advisory
The release APK included at `BQQU_SMART_RELEASE/bqqu-smart-v18.2.0-offline-release.apk` was signed with an ephemeral verification upload certificate to validate end-to-end release packaging. Before deploying to production field devices or Play Console, re-build or re-sign with the Bureau's private institutional upload keystore (`KEYSTORE_PATH`, `STORE_PASSWORD`, `KEY_PASSWORD`) using the commands in `BQQU_SMART_REPORTS/ANDROID_BUILD_REPORT.md`.

## Pending Physical-Device Verification
Because no Android handset or emulator is connected to the build sandbox, operators must execute the following physical-device acceptance checks prior to wide rollout:
1. `adb install` on Android 7.0+ (API 24+) hardware (`AND-01`).
2. First-run offline launch & local owner passcode claim in Airplane Mode (`AND-02`, `AND-11`).
3. Create/edit record → `adb shell am force-stop com.example` → relaunch persistence check (`AND-04`).
4. Camera & QR code optical scan (`AND-06`).
5. Outdoor offline GPS coordinate capture (`AND-07`).
6. Interactive SAF `.bqquenc` backup export → modify record → restore round-trip (`AND-05` UI check).
