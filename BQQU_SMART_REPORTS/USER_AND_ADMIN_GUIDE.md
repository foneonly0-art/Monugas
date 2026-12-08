# BQQU SMART — Installation, User, Admin & Maintenance Guide

**Generated:** 2026-12-08T19:13:16Z
**Version:** `18.1.0-offline`

## 1. Installation & First Launch (Android)
1. Build the APK following `ANDROID_BUILD_REPORT.md` (`gradle assembleDebug` or signed `gradle assembleRelease`).
2. Transfer the APK to the target Android 7.0+ (`minSdk 24`) device via USB/ADB or local storage (no internet needed).
3. Install the APK (`adb install -r app-release.apk`). On first launch, the app extracts the pre-seeded SQLite v8 database (`6.78 MB`) into app-private storage, runs `PRAGMA quick_check`, and initializes the AndroidKeyStore master key wrapper.
4. Confirm the device can remain permanently in **Airplane Mode** after installation.

## 2. Authentication & Lockout
- Sign in using your local institutional account and passcode.
- Consecutive failed attempts trigger durable progressive cooldowns that survive app restarts:
  - 5 failed attempts → **30 seconds**
  - 10 failed attempts → **120 seconds**
  - 15+ failed attempts → **300 seconds**
- Confidential **M15** and **HR** data require authorized role clearance; unauthorized users cannot view alerts, search tasks, or infer audit entries.

## 3. Daily Operations (Modules M01–M15)
- All 15 modules (`M01`–`M15`) and 14 shared workspaces operate offline against the local SQLite database.
- **M04 Inventory**: Only **`APPROVED`** movements affect available warehouse stock. `TRANSFER` entries require a valid `Target Warehouse` different from the source warehouse.
- **GPS Capture**: Tap *Capture GPS* inside field activity forms to obtain an offline fix via Android `LocationManager` (grant Location permission when prompted).
- **Attachments**: Files are saved atomically into app-private storage and indexed by SHA-256. If storage is full or a write fails, the app notifies you immediately instead of silently losing the attachment.

## 4. Manual Offline Configuration Centre (10 Administration Areas)
Open **Governance & Command Centre → Configuration Centre** to configure locally without remote sign-offs:
1. **Organization Profile & Settings** (with configuration version history & one-click rollback)
2. **Departments & Module Ownership** (12 operational directorates mapped cleanly to 18 `D01`–`D18` reporting departments; Add/Activate/Deactivate supported)
3. **Standards, Units & Conversion Rules**
4. **Formula Library & Live Evaluator** (safe built-in parser; test calculations offline)
5. **Planning & Manual Fiscal Calendar** (configure Ethiopian/Gregorian reporting windows manually)
6. **Local Workflow Rules & Approval Thresholds**
7. **Administrative Hierarchy Reference** (7,257 verified Oromia locations from SQLite)
8. **Role & Confidentiality Matrix**
9. **SQLite Integrity & Diagnostics** (`PRAGMA integrity_check`, FK count, DB size, `user_version`)
10. **Backup & Restore** (Export/Import SHA-256 verified ZIP bundles via Android file picker)

## 5. Backup, Restore & Maintenance Schedule
- **Weekly (minimum):** Export a full backup ZIP from Configuration Centre → *Backup & Restore* and copy it to encrypted offline removable media (USB OTG / SD card / institutional workstation).
- **Restoring:** Select a previously exported `.zip`. The app verifies every SHA-256 digest and SQLite integrity before modifying live data. If a backup is corrupted or tampered with, restoration aborts and automatically preserves your existing database.
- **Corruption Recovery:** If power loss ever corrupts the live file, BQQU SMART automatically quarantines the damaged file under app-private `files/quarantine/` and recovers from the Last Known Good (`lkg`) snapshot.
- **Legacy Archive:** Historical `DEC-001`–`DEC-011` records remain preserved read-only in SQLite table `legacy_institutional_decisions_archive`.
