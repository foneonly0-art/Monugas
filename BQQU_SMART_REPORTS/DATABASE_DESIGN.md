# BQQU SMART — Canonical SQLite Database Design (v9)

**Generated:** 2026-12-08T20:50:00Z
**Asset Path:** `app/src/main/assets/db/bqqu_smart.sqlite`
**File Size:** 7,118,848 bytes (6.79 MB) — down from 31.38 MB baseline (`data/`) and 23.07 MB (`android-expo/assets/db/`), a **78.4% reduction** with zero lost business rows.
**SHA-256:** `58db5b1bf2b10b6c1d359ca7e9b4a77099b476659a357d5b9aad453184df44e7`
**SQLite Header Parameters:** `user_version = 9`, `page_size = 4096`, `page_count = 1738`, `journal_mode = delete` (runtime enables `WAL` + `synchronous = FULL` + `foreign_keys = ON`).

## 1. Integrity Verification
- `PRAGMA integrity_check`: **`ok`**
- `PRAGMA foreign_key_check`: **`0` violations**
- Total user tables: **`50`**

## 2. Schema Enhancements Added in Upgrade (Migrations 007, 008 & 009)
- `local_installation_binding` *(Migration 009)*: Singleton table (`id INTEGER PRIMARY KEY CHECK (id = 1)`) storing the unique per-device CSPRNG `installation_id`, `device_model`, single bound `owner_user_id`, `bound_at`, `app_version`, and `updated_at`. Pre-seeded empty (`0` rows) so each Android installation generates its own unique UUID on first launch.
- `local_auth_lockout`: Persists failed attempt count, lockout expiry epoch ms, and last failure timestamp across app restarts and forced termination (`P1-05`).
- `manual_config_standards`: Stores user-editable measurement units, reference tolerances, and conversion formulas for the offline Configuration Centre (`P1-08`).
- `legacy_institutional_decisions_archive`: Immutable archive preserving all 11 historical `DEC-001..DEC-011` records removed from active `institutional_decisions` (`P1-08`, Rule 3).
- `local_attachments_meta`: Indexed columns `(id, entity_type, entity_id, file_name, mime_type, size_bytes, checksum_sha256, confidential, local_file_path, saved_at)` for fail-closed attachment consistency (`P1-03`).

## 3. Complete Table Row Inventory (50 Tables)
| Table Name | Row Count |
|---|---|
| `activities` | 4,345 |
| `activity_duplicate_groups` | 264 |
| `activity_revisions` | 0 |
| `approvals` | 0 |
| `assignments` | 0 |
| `audit_events` | 6 |
| `canonical_activities` | 3,256 |
| `configuration_versions` | 1 |
| `departments` | 12 |
| `document_versions` | 0 |
| `documents` | 0 |
| `evidence_attachments` | 0 |
| `fiscal_periods` | 15 |
| `hr_staff` | 2 |
| `idempotency_keys` | 0 |
| `implementation_records` | 4 |
| `indicators` | 0 |
| `institutional_decisions` | 0 |
| `institutional_departments` | 18 |
| `institutional_role_reconciliation` | 15 |
| `legacy_institutional_decisions_archive` | 11 |
| `local_app_state` | 2 |
| `local_attachments_meta` | 0 |
| `local_auth_lockout` | 0 |
| `local_installation_binding` | 0 *(singleton generated on first device launch)* |
| `local_migration_ledger` | 6 |
| `localization_bundles` | 2 |
| `location_boundaries` | 25 |
| `locations` | 7,257 |
| `manual_config_standards` | 0 |
| `monitoring_observations` | 0 |
| `notifications` | 0 |
| `offline_sync_batches` | 0 |
| `org_units` | 19 |
| `organizations` | 1 |
| `plan_revisions` | 1 |
| `plans` | 10 |
| `reference_registers` | 18 |
| `report_revisions` | 0 |
| `reports` | 3 |
| `roles` | 7 |
| `schema_migrations` | 9 |
| `server_metadata` | 1 |
| `sessions` | 0 |
| `user_role_grants` | 7 |
| `users` | 7 *(1 active: `usr-admin-01`; 6 inactive provenance rows)* |
| `workflow_definitions` | 3 |
| `workflow_delegations` | 0 |
| `workflow_escalations` | 0 |
| `workflow_policy_configs` | 1 |
