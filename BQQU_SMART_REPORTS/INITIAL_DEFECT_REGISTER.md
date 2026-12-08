# BQQU SMART — Initial Defect Register (Baseline)

| Defect ID | Spec Ref | Priority | Area | Description | Exact Evidence |
|---|---|---|---|---|---|
| DEF-A01 | P0-01 | P0 | Dependencies | `npm ci` fails with `ERESOLVE` (`vite@8.4.1` vs `esbuild@0.25.12`) | `package.json`, `package-lock.json` |
| DEF-A02 | P0-01 | P0 | Build / Tests | Missing `react-is` breaks `vite build` and 5 of 14 Vitest test files | `recharts@3.11.3` import in `ReactUtils.js` |
| DEF-A03 | P0-02 | P0 | Persistence | Competing storage mirrors (SQLite + AsyncStorage + JSON mirror + localStorage + IndexedDB) + 16.3 MB duplicated locations JSON | `android-expo/App.tsx:23-37`, `local_app_state` |
| DEF-A04 | P0-02 | P0 | Database | 4 consolidated seed records (`rec-m01-001`, `rec-m04-001`, `rec-m06-001`, `rec-m15-001`) stripped of module fields; `rec-m04-001` missing SKU/warehouse causing `-1,250 kg` balance | `bqqu_smart.sqlite` `local_app_state.primary` |
| DEF-A05 | P0-03/04 | P0 | Backup / Recovery | No native atomic ZIP backup bundling SQLite snapshot + attachments + SHA-256 manifest + automatic rollback on failed restore | `android-expo/App.tsx` |
| DEF-A06 | P0-05 | P0 | Android Build | Expo host cannot build offline APK locally without EAS/native Gradle host | `android-expo/package.json` |
| DEF-A07 | P1-01 | P1 | M04 Stock | `computeM04StockBalances` includes DRAFT, SUBMITTED, RETURNED, and REJECTED records in available balance | `src/lib/validation.ts:56-57` |
| DEF-A08 | P1-02 | P1 | M04 Transfer | `TRANSFER` movements allow empty `targetWarehouse` or self-transfer (`targetWarehouse === warehouse`), destroying stock | `src/lib/validation.ts:152-180` |
| DEF-A09 | P1-03 | P1 | Attachments | `saveAttachmentBlob` silently falls back to WebView IndexedDB when native `BQQU_SAVE_ATTACHMENT` fails (split-brain) | `src/lib/offlineStorage.ts:1480-1487` |
| DEF-A10 | P1-04 | P1 | Confidentiality | Audit log search filters unredacted `a.summary` before checking `canReadConfidential` (search oracle) | `src/components/GovernanceAndCommandCentre.tsx:3122-3127` |
| DEF-A11 | P1-04 | P1 | Confidentiality | `HomeScreen` activeAlerts omits `canReadConfidential(currentUser, n.confidentiality)` | `src/components/HomeScreen.tsx:386-391` |
| DEF-A12 | P1-04 | P1 | Confidentiality | Global search over `tasks` does not exclude M15-linked confidential tasks | `src/components/GovernanceAndCommandCentre.tsx:457-461` |
| DEF-A13 | P1-04 | P1 | Confidentiality | `rec-m15-001` stored unsealed in bundled SQLite (`encryptedVaults: {}`) | `bqqu_smart.sqlite` `local_app_state.primary` |
| DEF-A14 | P1-05 | P1 | Auth Security | Failed login attempts & lockout cooldown stored only in React `useState` — cleared on restart/reload | `src/components/AuthGateScreen.tsx:102-103` |
| DEF-A15 | P1-06 | P1 | WebView Security | `startsWith('https://bqqu.local')` allows `https://bqqu.local.evil.com` | `android-expo/App.tsx:48` |
| DEF-A16 | P1-07 | P1 | Android Hardware | No native Android runtime permission handling for offline GPS (`LocationManager`), Camera, QR, or SAF file export | `android-expo/app.json`, `android-expo/App.tsx` |
| DEF-A17 | P1-08 | P1 | Configuration | Institutional decision registers (`DEC-001..011`), `PENDING_DEPARTMENT_HEAD_SIGN_OFF`, and blocking policy activation messages remain active in UI & logic | `GovernanceAndCommandCentre.tsx:636-637,917,1055`, `institutionalConfig.ts` |
| DEF-A18 | P1-09 | P1 | Departments | 12 `departments` vs 18 `institutional_departments` (all pending sign-off) lack reconciled manual admin UI | `bqqu_smart.sqlite` |
| DEF-A19 | P1-10 | P1 | SQLite Upgrades | `PRAGMA user_version` stuck at `0`; no controlled native transactional migration runner with pre-migration backup & rollback | `bqqu_smart.sqlite` |
| DEF-A20 | P1-11 | P1 | Validation | M02, M03, M05, M06 (financial/IPC), M07, M08, M11, M13, M14 lack full module-specific field validation | `src/lib/validation.ts:115-218` |
| DEF-A21 | REQ-06 | P2 | Offline Hygiene | Unused `@google/genai` dependency declared in `package.json` | `package.json` |
