# BQQU SMART — Architecture Decision Records (ADR)

**Generated:** 2026-12-08T19:13:16Z

- **ADR-001 — Native Kotlin/Compose WebView Host Over Expo Managed Host**: Replace `android-expo` build target with a clean offline Android Gradle project (`app/`, SDK 36, `minSdk 24`) to enable reproducible local APK builds without EAS/cloud runners and direct access to Android SQLite, Keystore, `LocationManager`, SAF, and `FileProvider`.
- **ADR-002 — Single Canonical SQLite Authority (WAL + FULL Sync)**: Consolidate operational state, relational locations, auth lockout, and attachment metadata under one SQLite v8 database (`bqqu_smart.sqlite`), removing duplicated 16.3 MB locations JSON from `local_app_state`.
- **ADR-003 — Non-Destructive Department Reconciliation (12 ↔ 18)**: Retain all 12 operational `departments` (`dept-*`) verbatim to avoid breaking 4,366 dependent rows (`4,345` activities, `10` plans, `7` users, `4` implementation records), while activating all 18 `institutional_departments` (`D01`–`D18`) with explicit `mapped_legacy_department_id` linkage and manual admin CRUD.
- **ADR-004 — Archive Rather Than Delete Legacy Decisions (`DEC-001..011`)**: Move all 11 obsolete rows from `institutional_decisions` into `legacy_institutional_decisions_archive` so no historical governance data is lost while zero workflow blockers remain active.
- **ADR-005 — Fail-Closed Attachment Persistence**: Remove silent IndexedDB fallback inside native Android WebView so attachment failures surface explicitly instead of causing split-brain storage across restarts or backups.
- **ADR-006 — Safe Recursive-Descent Formula Evaluator**: Implement custom expression parser in `ManualConfigPanels.tsx` for testing configuration formulas without `eval()` or `new Function()`.
