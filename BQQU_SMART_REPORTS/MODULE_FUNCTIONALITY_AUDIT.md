# BQQU SMART — Phase A Module & Workspace Audit (M01–M15)

| Module | Screen / Component | Validation Present | Baseline Status | Specific Defects Found |
|---|---|---|---|---|
| M01 Farmer & Cadastre | `ActivityViews.tsx`, `AgLandRegisterGrid.tsx` | Farmer ID, Ethiopian phone warn | PARTIAL | `rec-m01-001` in SQLite stripped of `farmerId`/household fields |
| M02 Extension & GIS Visits | `ActivityViews.tsx`, `OromiaMapView.tsx` | Base fields only | PARTIAL | Missing native offline GPS bridge & M02-specific field validation |
| M03 Training & Adoption | `ActivityViews.tsx` | Base fields only | PARTIAL | Missing non-negative participant/adoption validation |
| M04 Input Stock Ledger | `ActivityViews.tsx` | SKU/Warehouse/qty/negative stock | **FAIL** | **P1-01**: `computeM04StockBalances` ignores `status === 'APPROVED'`. **P1-02**: `TRANSFER` lacks required/distinct `targetWarehouse`. **DB**: `rec-m04-001` missing SKU/warehouse/movementType causing `-1,250 kg` balance |
| M05 Irrigation Design & Gates | `ActivityViews.tsx` | Base fields only | PARTIAL | Missing command area / design capacity numeric bounds |
| M06 Construction & Payments | `ActivityViews.tsx:998-1037` | `completionPct` 0–100 | PARTIAL | Form has contractor, IPC, completion %, certified amount; missing negative ETB / contractor validation; `rec-m06-001` stripped in DB |
| M07 WUA & O&M Governance | `ActivityViews.tsx` | Base fields only | PARTIAL | Missing non-negative member count validation |
| M08 Watershed & Terracing | `ActivityViews.tsx` | Base fields only | PARTIAL | Missing non-negative treated area / structure validation |
| M09 Forestry & Nurseries | `ActivityViews.tsx` | `survivalPct` 0–100 | PASS | Retain & add non-negative seedling count check |
| M10 Crop Harvest & Aggregation | `ActivityViews.tsx` | `moisturePct` 0–45 | PASS | Retain & add non-negative quantity check |
| M11 Value Chain QR Traceability | `ActivityViews.tsx`, `QrComponents.tsx` | QR JSON encode/decode | PARTIAL | Missing native Android camera permission handling for WebView QR |
| M12 Livestock & Herds | `ActivityViews.tsx` | `coveragePct` 0–100 | PASS | Retain & add non-negative herd count check |
| M13 Food Security / PSNP | `ActivityViews.tsx` | Base fields only | PARTIAL | Missing non-negative beneficiary / transfer validation |
| M14 Monitoring & Evaluation | `MeAndAgTools.tsx` | Safe recursive-descent formula parser | PASS | Verified no `eval`/`Function` |
| M15 Confidential Grievance | `ActivityViews.tsx` | Enforces `CONFIDENTIAL_M15` | **FAIL** | **P1-04**: Blind audit search oracle, HomeScreen alert leak, unsealed `rec-m15-001` in bundled DB |

## Shared Workspaces Audited
All 14 shared workspaces exist and are wired in `src/App.tsx`: Home (`HomeScreen.tsx`), Dashboard (`DashboardView.tsx`), Planning & Tasks (`PlanningManagementWorkspace.tsx`, 5 levels + Crop Calendar view of central task domain), HR Management (`PlanningHrLocationsReports.tsx`), Location Admin & GIS (`PlanningHrLocationsReports.tsx`, `OromiaMapView.tsx` — 7,257 verified locations), M&E (`MeAndAgTools.tsx`), Reporting & Analytics (`ReportingManagementWorkspace.tsx`, `StandardizedReportingWorkspace.tsx`, `ReportingVisualizationModule.tsx`), Document Control (`DocumentManagerView.tsx`), Approvals & Workflow (`ApprovalsWorkspace.tsx`), Ag Utilities (`MeAndAgTools.tsx`), Configuration Centre (`GovernanceAndCommandCentre.tsx` — **requires P1-08 decision-register removal & manual 10-area UI**), Notifications & Global Search (`GovernanceAndCommandCentre.tsx`), User Profile & Local Auth (`AuthGateScreen.tsx`, `GovernanceAndCommandCentre.tsx`), Audit Trail & Offline Storage/Backup (`GovernanceAndCommandCentre.tsx`).
