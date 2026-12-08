# BQQU SMART — Backup, Restore & Corruption Recovery Design (`v18.2.0-offline`)

**Generated:** 2026-12-08T20:50:00Z

## 1. Dual-Mode Atomic Backup Export (`P0-03`)
Implemented in `app/src/main/java/com/example/BqquBackupManager.kt` and wired to `AndroidSqliteBackupPanel` (`src/components/ManualConfigPanels.tsx`) via `BQQU_EXPORT_BACKUP_ZIP`:

1. Verifies live SQLite health (`PRAGMA integrity_check == "ok"`).
2. Closes the SQLite handle cleanly inside a synchronized block to flush all WAL frames before copying `bqqu_smart.sqlite`, then reopens immediately.
3. Collects all attachment files in `bqqu_attachments/` (skipping `*.tmp`) and computes per-file SHA-256 digests.
4. Writes `manifest.json` (`format: "BQQU_SMART_BACKUP_ZIP_V1"`, `appVersion: "18.2.0-offline"`, `schemaVersion: 9`, `installationId`, `boundOwnerUserId`, `dbSha256`, `locationsCount`, `attachments` map) and packs a consistent ZIP bundle.
5. **Encryption Modes:**
   - **Encrypted V2 (`.bqquenc` — `BQQU_SMART_ENCRYPTED_BACKUP_V2`, recommended):** Triggered when the operator enters a passphrase (`>= 8` characters, confirmed in UI). Wraps the ZIP bytes using:
     - **KDF:** `PBKDF2WithHmacSHA256`, `120,000` iterations, 16-byte CSPRNG salt (`SecureRandom`), 256-bit key
     - **Cipher:** `AES/GCM/NoPadding`, 12-byte CSPRNG IV, 128-bit authentication tag
     - **Header (42 bytes, bound as GCM AAD):** `BQQUENC2` (8B) | `version=2` (uint16 BE) | `iterations` (uint32 BE) | `salt` (16B) | `iv` (12B)
     - **Memory Hygiene:** Derived key bytes, `char[]` passphrase copy, and `PBEKeySpec` are zeroed in `finally`; pending passphrases in `MainActivity.kt` are cleared immediately upon SAF result or cancel and never logged.
   - **Unencrypted V1 (`.zip` — `BQQU_SMART_BACKUP_ZIP_V1`):** Exported if the passphrase field is left blank (still protected by per-file SHA-256 manifest verification).
6. Writes the output stream via Android Storage Access Framework (`ActivityResultContracts.CreateDocument`).

## 2. Auto-Detecting Staged Restore with Automatic Rollback (`P0-03`)
Exposed via `BQQU_IMPORT_BACKUP_ZIP`:
1. Auto-detects `BQQUENC2` magic header; when encrypted, requires the matching passphrase and validates the 128-bit GCM tag + 42-byte AAD header before extracting any ZIP entry (fails closed on missing/wrong passphrase or 1-bit tamper).
2. Extracts ZIP into an isolated staging directory with strict Zip-Slip canonical-path defense (`BqquWebViewSecurity.isSafeArchiveEntryName`) and a 256 MB uncompressed ceiling (zip-bomb guard).
3. Verifies `manifest.json` format, schema version compatibility (`1..9`), `dbSha256`, and every attachment's SHA-256 checksum.
4. Opens staged SQLite read-only and verifies `PRAGMA integrity_check == "ok"` and presence of `local_app_state` `'primary'`.
5. Copies live DB and attachments to a pre-restore rollback folder, swaps staged files into place, removes stale `-wal`/`-shm` sidecars, reopens, and re-runs `PRAGMA integrity_check`.
6. Any exception during swap automatically restores the pre-restore rollback snapshot and preserves previous data.

## 3. Startup Corruption Detection & Quarantine (`P0-04`)
- `BqquDatabaseManager.kt` runs `PRAGMA quick_check` at launch. Corrupt DB files or corrupt `local_app_state` JSON rows are quarantined in `files/quarantine/` (never silently deleted) and recovered from the `lkg` snapshot.

## 4. Verification Status
- **Kotlin JVM encrypted backup V2 tests (`BqquOfflineHostTest.encryptedBackupEnvelopeRoundTripsAndRejectsWrongPassphraseOrTamper`):** **`PASS`** (`1.769s`)
- **Kotlin JVM Zip-Slip guard (`BqquOfflineHostTest.zipSlipArchiveGuardBlocksUnsafeEntries`):** **`PASS`** (`0.017s`)
- **JS/TS backup tamper rejection & pre-restore rollback (`androidUpgradeVerification.test.ts`):** **`PASS`**
- **Physical-device Android SAF picker click-through round-trip:** **`BLOCKED`** (no Android device/emulator in container)
