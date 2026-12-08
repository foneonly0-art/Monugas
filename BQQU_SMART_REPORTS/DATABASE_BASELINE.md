# BQQU SMART — Phase A Database Baseline

| File | Size (bytes) | SHA-256 | `quick_check` | `user_version` | Tables | Locations |
|---|---:|---|---|---:|---:|---:|
| `data/bqqu_smart.sqlite` (+WAL/SHM) | 31,379,456 | `727b27e94b24ee6f7bfa7d8973970157387d128c5bbf75b6ba3a16b986baed40` | `ok` | `0` | 46 | 7,257 |
| `android-expo/assets/db/bqqu_smart.sqlite` | 23,072,768 | `b05131ff5ed18301c4e5222291cdf60ee9d3b35a37bafebc94d6200baf3970c7` | `ok` | `0` | 46 | 7,257 |
| `backups/original_db/bqqu_smart.sqlite` | 585,728 | `10154e4884e27121ec9f5929a1a05d30abb462be413bb67cc7c91f1b5a2d406e` | `ok` | `0` | 43 | 149 |

## Table Inventory (`android-expo/assets/db/bqqu_smart.sqlite`)
| Table | Columns | Rows | Declared FKs |
|---|---:|---:|---:|
| `activities` | 32 | 4,345 | 1 |
| `activity_duplicate_groups` | 11 | 264 | 1 |
| `activity_revisions` | 7 | 0 | 2 |
| `approvals` | 20 | 0 | 1 |
| `assignments` | 24 | 0 | 6 |
| `audit_events` | 19 | 6 | 0 |
| `canonical_activities` | 19 | 3,256 | 1 |
| `configuration_versions` | 13 | 1 | 0 |
| `departments` | 9 | 12 | 1 |
| `document_versions` | 9 | 0 | 2 |
| `documents` | 21 | 0 | 4 |
| `evidence_attachments` | 17 | 0 | 2 |
| `fiscal_periods` | 13 | 15 | 0 |
| `hr_staff` | 16 | 2 | 4 |
| `idempotency_keys` | 7 | 0 | 0 |
| `implementation_records` | 31 | 4 | 6 |
| `indicators` | 25 | 0 | 7 |
| `institutional_decisions` | 9 | 11 | 0 |
| `institutional_departments` | 16 | 18 | 2 |
| `institutional_role_reconciliation` | 8 | 15 | 0 |
| `local_app_state` | 6 | 2 | 0 |
| `local_attachments_meta` | 10 | 0 | 0 |
| `local_migration_ledger` | 10 | 6 | 0 |
| `localization_bundles` | 3 | 2 | 0 |
| `location_boundaries` | 3 | 25 | 1 |
| `locations` | 25 | 7,257 | 2 |
| `monitoring_observations` | 22 | 0 | 4 |
| `notifications` | 15 | 0 | 0 |
| `offline_sync_batches` | 12 | 0 | 1 |
| `org_units` | 12 | 19 | 1 |
| `organizations` | 10 | 1 | 0 |
| `plan_revisions` | 10 | 1 | 2 |
| `plans` | 36 | 10 | 6 |
| `reference_registers` | 8 | 18 | 0 |
| `report_revisions` | 9 | 0 | 1 |
| `reports` | 33 | 3 | 5 |
| `roles` | 6 | 7 | 0 |
| `schema_migrations` | 4 | 6 | 0 |
| `server_metadata` | 3 | 1 | 0 |
| `sessions` | 10 | 0 | 2 |
| `user_role_grants` | 17 | 7 | 3 |
| `users` | 18 | 7 | 4 |
| `workflow_definitions` | 12 | 3 | 0 |
| `workflow_delegations` | 15 | 0 | 3 |
| `workflow_escalations` | 12 | 0 | 1 |
| `workflow_policy_configs` | 8 | 1 | 0 |

## Key Baseline Findings
1. **16.3 MB Redundant JSON Duplication**: `local_app_state` stores all 7,257 Oromia locations (~8.59 MB JSON) twice (`primary` and `lkg`) even though the relational `locations` table already stores them (2.42 MB).
2. **4 Stripped Operational Records**: `rec-m04-001` (missing `movementType`, `itemSku`, `warehouse`, `lotNumber`, `unitCostEtb` → causes `-1,250 kg` negative balance for `FERT-NPSB-50` at Modjo!), `rec-m06-001` (missing `contractorRef`, `ipcNumber`, `completionPct`), `rec-m01-001` (missing `farmerId` & household fields), `rec-m15-001` (plaintext unsealed, `encryptedVaults: {}`).
3. **`PRAGMA user_version = 0`** despite 6 rows in `schema_migrations` (`001`–`006`).
4. **0 Declared FKs referencing `departments`**: Referential links exist logically across 4,345 `activities`, 10 `plans`, 7 `users`, 4 `implementation_records`.
5. **All 7 seeded users have `passcode_hash = NULL`**.
6. **11 open rows in `institutional_decisions` (`DEC-001`..`DEC-011`)** all set to `REQUIRES_INSTITUTIONAL_DECISION`.
