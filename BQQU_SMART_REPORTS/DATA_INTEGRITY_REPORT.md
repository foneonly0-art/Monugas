# BQQU SMART — Data Integrity Verification Report

**Generated:** 2026-12-08T19:13:16Z

## 1. Automated Database Checks
| Check | Result | Evidence |
|---|---|---|
| `PRAGMA integrity_check` | **PASS** (`ok`) | Executed on `app/src/main/assets/db/bqqu_smart.sqlite` |
| `PRAGMA foreign_key_check` | **PASS** (`0` violations) | Executed across all 49 tables |
| `PRAGMA user_version` | **PASS** (`8`) | Synchronized with `schema_migrations` max version |
| Location hierarchy preservation | **PASS** (`7,257` rows) | Matches baseline 7,257 rows |
| Operational activities preservation | **PASS** (`4,345` rows) | Matches baseline 4,345 rows |
| Plans preservation | **PASS** (`10` rows) | Matches baseline 10 rows |
| Users preservation | **PASS** (`7` rows) | Matches baseline 7 rows |
| Department FK preservation (12 directorates) | **PASS** (`12` rows) | 0 orphaned foreign keys |
| Institutional departments activated (D01–D18) | **PASS** (`18` rows) | Status: `[('ACTIVE_LOCAL_CONFIG', 18)]` |
| Legacy decisions archived | **PASS** (`11` archived, `0` active) | Preserved non-destructively |

## 2. Repaired Consolidated Seed Records
| Record ID | Module | Status | Key Count (Post-Migration) | Verification |
|---|---|---|---|---|
| `rec-m01-001` | `M01` | `APPROVED` | 33 | **PASS** |
| `rec-m04-001` | `M04` | `APPROVED` | 27 | **PASS** |
| `rec-m06-001` | `M06` | `SUBMITTED` | 29 | **PASS** |
| `rec-m15-001` | `M15` | `UNDER_REVIEW` | 23 | **PASS** |

## 3. M04 Stock Integrity (`P1-01`, `P1-02`)
- Baseline bug: `rec-m04-001` missing SKU/warehouse + `computeM04StockBalances` counting DRAFT/SUBMITTED/RETURNED/REJECTED records produced **`-1,250 kg`**.
- Upgraded result: `rec-m04-001` restored and `computeM04StockBalances` restricted strictly to `status === 'APPROVED'` by default; self-transfers (`targetWarehouse === warehouse`) ignored and rejected by validation; verified APPROVED balance = **`150.0 kg`** in automated tests.

## 4. Attachment Consistency (`P1-03`)
- `saveAttachmentBlob` in `src/lib/offlineStorage.ts` fails **closed** if native `BQQU_SAVE_ATTACHMENT` returns an error inside Android WebView (no split-brain IndexedDB fallback).
- Native `BqquDatabaseManager.kt` uses atomic write-sync-rename with compensating cleanup if `local_attachments_meta` insertion fails.
- Verified by failure-injection unit test in `src/tests/androidUpgradeVerification.test.ts`.
