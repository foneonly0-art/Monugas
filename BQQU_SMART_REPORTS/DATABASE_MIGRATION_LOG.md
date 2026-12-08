# BQQU SMART — Database Migration Log (`v18.2.0-offline`)

**Generated:** 2026-12-08T20:50:00Z
**Final `PRAGMA user_version`:** `9`
**Canonical Bundled Asset:** `app/src/main/assets/db/bqqu_smart.sqlite` (`7,118,848 bytes`, SHA-256 `58db5b1bf2b10b6c1d359ca7e9b4a77099b476659a357d5b9aad453184df44e7`)
**Pre-Migration v8 Immutable Backup:** `/tmp/BQQU_SMART_BACKUP/bqqu_smart_v8_pre_mig009.sqlite` (`chmod 444`, `7,110,656 bytes`, SHA-256 `54fbfd3881310885de77e1620d87063da40acf1c8f7637920d6f4476d1691f5d`)
**Original Turn-1 Source Archive Reference:** `untitled (4).zip` (verified Turn-1 SHA-256 `30f7bcb46760a1cb9ce0d1dab3aca4e210ce278dcd714aecaa5b6f8a85dde116`; original `/tmp` copy was cleared during sandbox reboot)

## 1. Recorded Schema Migrations (`schema_migrations`)
| Version | Migration Name | Notes |
|---|---|---|
| 1 | `001_consolidated_core_schema` | Core operational tables & baseline indexes |
| 2 | `002_hr_isolation_and_provenance_indexes` | HR isolation & provenance indexes |
| 3 | `003_phase3_institutional_configuration` | Institutional config, scopes & fiscal periods |
| 4 | `004_phase4_planning_consolidation` | 5-tier planning hierarchy |
| 5 | `005_phase6_reporting_consolidation` | Standardized reporting A–E consolidation |
| 6 | `006_phase7_workflow_and_governance` | Workflow governance, delegations & escalations |
| 7 | `007_repair_consolidated_records_and_offline_hardening` | Repaired 4 stripped seed records, compacted 7,257 locations to relational table (`31.38 MB` → `6.78 MB`), sealed `rec-m15-001` |
| 8 | `008_reconcile_departments_and_remove_decision_blockers` | Reconciled 12 directorates ↔ 18 active `ACTIVE_LOCAL_CONFIG` departments; archived `DEC-001..011` to `legacy_institutional_decisions_archive` |
| **9** | **`009_single_owner_and_device_binding`** | Added singleton `local_installation_binding` table (`CHECK (id = 1)`); preserved all 7 historical `users` rows for FK & audit provenance while keeping only `usr-admin-01` active (`active = 1`) in `users` and `local_app_state` (`primary` + `lkg` with recomputed SHA-256 checksums) |

## 2. Migration 009 Verification Output
- `PRAGMA user_version`: `8` → **`9`**
- `PRAGMA journal_mode`: **`delete`** (compacted APK asset; switched to `WAL` + `synchronous=FULL` at runtime by `BqquDatabaseManager.kt`)
- `PRAGMA integrity_check`: **`ok`**
- `PRAGMA foreign_key_check`: **`0` violations**
- Row counts preserved:
  - `locations`: **7,257**
  - `location_boundaries`: **25**
  - `activities`: **4,345** (`canonical_activities`: **3,256**, `activity_duplicate_groups`: **264**)
  - `departments`: **12**
  - `institutional_departments`: **18** (all `ACTIVE_LOCAL_CONFIG`)
  - `institutional_decisions`: **0** active (`legacy_institutional_decisions_archive`: **11**)
  - `org_units`: **19**, `fiscal_periods`: **15**
  - `users`: **7** total preserved (**1** active: `usr-admin-01`; 6 inactive historical provenance rows)
  - `sessions`: **0**
  - `local_installation_binding`: **0** pre-seeded (so each physical Android device generates its own unique CSPRNG UUID on first launch)
  - `schema_migrations`: **9**

## 3. Runtime Android Upgrade Safety (`BqquDatabaseManager.kt`)
- Checks `PRAGMA user_version` on startup against `TARGET_USER_VERSION = 9`.
- Captures a pre-migration filesystem backup before running any upgrade transaction.
- Executes DDL/DML inside `beginTransaction()` ... `setTransactionSuccessful()` with automatic rollback on failure.
