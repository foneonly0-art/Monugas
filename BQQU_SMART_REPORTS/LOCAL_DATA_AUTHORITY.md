# BQQU SMART — Canonical Local Data Authority

**Generated:** 2026-12-08T19:13:16Z

## 1. Elimination of Competing Storage Mirrors (P0-02)
Baseline inspection identified competing mirrors across SQLite, AsyncStorage, JSON mirrors, `localStorage`, and WebView IndexedDB, plus 16.3 MB of duplicated Oromia administrative hierarchy JSON embedded inside `local_app_state`.

### Target Authority Matrix
| Data Domain | Authoritative Store | Secondary / Mirror Policy |
|---|---|---|
| Structured operational entities, departments, plans, activities, users, decisions archive | SQLite (`bqqu_smart.sqlite`, WAL mode) | None (single authority) |
| 7,257 Oromia administrative locations | SQLite relational `locations` table | Hydrated into SPA memory at boot (`locationsHydratedFromSqlite: true`); removed from `local_app_state` JSON |
| Active SPA operational state snapshot | SQLite `local_app_state` (`state_key='primary'`) | Atomic recovery copy `state_key='lkg'` written inside same transaction boundary |
| Failed auth lockout counters & cooldown | SQLite `local_auth_lockout` (native Android) | Browser fallback uses `localStorage` (`bqqu_auth_lockout_v1`) only outside Android WebView |
| Binary attachments (photos, PDFs, evidence) | App-private filesystem `files/attachments/` | Metadata & SHA-256 indexed in SQLite `local_attachments_meta`; **fail-closed** on native write error (no silent IndexedDB fallback) |
| Vault encryption key wrapping | AndroidKeyStore (`AES/GCM/NoPadding`) | Never written in plaintext to SQLite or backups |

## 2. Write Durability & Crash Safety
- `PRAGMA journal_mode = WAL`
- `PRAGMA synchronous = FULL`
- `PRAGMA foreign_keys = ON`
- Attachment writes use `*.tmp` -> `FileDescriptor.sync()` -> atomic `renameTo()`, then SQLite `local_attachments_meta` insert. If SQLite insert fails, the temporary/new blob is deleted to prevent orphans.
- On `onPause()` and `onStop()`, `MainActivity` triggers a WebView state flush and `PRAGMA wal_checkpoint(TRUNCATE)`.

## 3. Verified `local_app_state` Normalization
| `state_key` | Upgraded `LENGTH(state_json)` (bytes) |
|---|---|
| `lkg` | 137,223 |
| `primary` | 137,223 |

Baseline `primary` `state_json` was **8,173,994 bytes** (with duplicated locations). Upgraded `primary` is compact because all 7,257 locations reside solely in the relational `locations` table.
