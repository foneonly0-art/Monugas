# BQQU SMART — Department Reconciliation Report (12 vs 18)

## Finding
Do **NOT** blindly insert 6 rows into `departments` or overwrite the 12 existing rows. `departments` (12 operational directorates, `dept-*`) and `institutional_departments` (18 reporting departments, `D01`–`D18`) represent complementary institutional axes already connected via `mapped_department_id` (many-to-one).

## Columns Verified
- `departments`: `['id', 'organization_unit_id', 'code', 'name', 'functional_area_id', 'source_status', 'active', 'created_at', 'updated_at']`
- `institutional_departments`: `['code', 'name', 'source_worksheet_name', 'source_register_rows', 'canonical_activities_count', 'duplicate_groups_confirmed', 'redundant_records_consolidated', 'units_requiring_confirmation', 'head_validation_status', 'head_validation_note', 'mapped_legacy_department_id', 'primary_module', 'modules_json', 'org_unit_id', 'active', 'updated_at']`

## 12 Operational Directorates (`departments`)
| ID | Code | Name | Area | Status | Active |
|---|---|---|---|---|---:|
| `dept-reg-plan-ext` | `DEPT-01` | Regional Planning & Extension Directorate | `FA-02` | `SEED_VERIFIED` | 1 |
| `dept-ext-gis` | `DEPT-02` | Extension & GIS Directorate | `FA-01` | `SEED_VERIFIED` | 1 |
| `dept-irr-ws-eng` | `DEPT-03` | Irrigation & Watershed Engineering | `FA-01` | `SEED_VERIFIED` | 1 |
| `dept-input-supply` | `DEPT-04` | Agricultural Input & Seed Supply Desk | `FA-01` | `SEED_VERIFIED` | 1 |
| `dept-crop-prod` | `DEPT-05` | Crop Production & Horticulture Directorate | `FA-01` | `SEED_VERIFIED` | 1 |
| `dept-livestock` | `DEPT-06` | Livestock & Pastoral Health Directorate | `FA-01` | `SEED_VERIFIED` | 1 |
| `dept-forest-nursery` | `DEPT-07` | Forestry, Agroforestry & Nursery Directorate | `FA-01` | `SEED_VERIFIED` | 1 |
| `dept-food-sec` | `DEPT-08` | Food Security & PSNP Coordination Unit | `FA-01` | `SEED_VERIFIED` | 1 |
| `dept-me-eval` | `DEPT-09` | Monitoring, Evaluation & Reporting Directorate | `FA-04` | `SEED_VERIFIED` | 1 |
| `dept-safeguards` | `DEPT-10` | Social Safeguards & M15 Grievance Unit | `FA-05` | `SEED_VERIFIED` | 1 |
| `dept-hr-admin` | `DEPT-11` | Human Resources & Administration Directorate | `FA-06` | `SEED_VERIFIED` | 1 |
| `dept-wua-gov` | `DEPT-12` | WUA & Scheme O&M Governance Unit | `FA-01` | `PROVISIONAL` | 1 |

## 18 Reporting Departments (`institutional_departments`)
| Code | Name (EN) | `mapped_department_id` | Primary Module | Baseline Status |
|---|---|---|---|---|
| `D01` | Agricultural Extension | `dept-ext-gis` | `M02` | `PENDING_DEPARTMENT_HEAD_SIGN_OFF` |
| `D02` | Food Technology and Nutrition System | `dept-crop-prod` | `M03` | `PENDING_DEPARTMENT_HEAD_SIGN_OFF` |
| `D03` | Crop Development and Plant Protection | `dept-crop-prod` | `M10` | `PENDING_DEPARTMENT_HEAD_SIGN_OFF` |
| `D04` | Agricultural Mechanization and Input Use | `dept-input-supply` | `M04` | `PENDING_DEPARTMENT_HEAD_SIGN_OFF` |
| `D05` | Agribusiness | `dept-crop-prod` | `M11` | `PENDING_DEPARTMENT_HEAD_SIGN_OFF` |
| `D06` | Rural Job Creation | `dept-food-sec` | `M11` | `PENDING_DEPARTMENT_HEAD_SIGN_OFF` |
| `D07` | Watershed and Forest Development | `dept-forest-nursery` | `M08` | `PENDING_DEPARTMENT_HEAD_SIGN_OFF` |
| `D08` | Soil Fertility Improvement | `dept-forest-nursery` | `M08` | `PENDING_DEPARTMENT_HEAD_SIGN_OFF` |
| `D09` | Food Security | `dept-food-sec` | `M13` | `PENDING_DEPARTMENT_HEAD_SIGN_OFF` |
| `D10` | Coffee, Tea and Spice Development | `dept-crop-prod` | `M10` | `PENDING_DEPARTMENT_HEAD_SIGN_OFF` |
| `D11` | Livestock Breeding Improvement | `dept-livestock` | `M12` | `PENDING_DEPARTMENT_HEAD_SIGN_OFF` |
| `D12` | Livestock Feed Distribution and Credit Facilitation | `dept-livestock` | `M12` | `PENDING_DEPARTMENT_HEAD_SIGN_OFF` |
| `D13` | Rangeland Conservation and Livestock Feed | `dept-livestock` | `M12` | `PENDING_DEPARTMENT_HEAD_SIGN_OFF` |
| `D14` | Irrigation Development and Scheme Quality | `dept-irr-ws-eng` | `M05` | `PENDING_DEPARTMENT_HEAD_SIGN_OFF` |
| `D15` | Animal Health Services | `dept-livestock` | `M12` | `PENDING_DEPARTMENT_HEAD_SIGN_OFF` |
| `D16` | Irrigation Scheme Management and Community Participation | `dept-wua-gov` | `M07` | `PENDING_DEPARTMENT_HEAD_SIGN_OFF` |
| `D17` | Environmental Protection | `dept-forest-nursery` | `M09` | `PENDING_DEPARTMENT_HEAD_SIGN_OFF` |
| `D18` | Land Administration and Cadastre | `dept-ext-gis` | `M01` | `PENDING_DEPARTMENT_HEAD_SIGN_OFF` |

## Dependent Foreign References to `departments.id`
- `activities.department_id`: 4,345 rows across 7 directorates (`dept-ext-gis` 2280, `dept-livestock` 1278, `dept-crop-prod` 296, `dept-forest-nursery` 289, `dept-irr-ws-eng` 157, `dept-input-supply` 31, `dept-food-sec` 14)
- `plans.department_id`: 10 rows (`dept-ext-gis` 7, `dept-reg-plan-ext` 3)
- `users.department_id`: 7 rows across 6 directorates
- `implementation_records.department_id`: 4 rows (`dept-ext-gis` 3, `dept-safeguards` 1)
- 4 cross-cutting directorates not in D01–D18: `dept-reg-plan-ext`, `dept-me-eval`, `dept-safeguards`, `dept-hr-admin`.

## Resolution (Migration `008`)
- Retained all 12 `departments` rows verbatim (zero orphaned rows across 4,366 dependent records).
- Retained all 18 `institutional_departments` rows verbatim; updated `approval_status` from `PENDING_DEPARTMENT_HEAD_SIGN_OFF` to `ACTIVE_LOCAL_CONFIG`.
- Added manual add/edit/activate/deactivate controls for departments in Configuration Centre.
