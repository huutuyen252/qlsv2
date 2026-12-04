# System Architecture Document

**System:** Academic Management Platform (Trường Đại học Trần Đại Nghĩa — TDNU EDU)  
**Review Baseline:** Phase 3.11 — System Completion, Consistency Review & Quality Stabilization  
**Governance:** `OBSERVED_FACTS_ONLY`, `ADVISORY_ONLY`, `EVIDENCE_REQUIRED`, `APPEALABLE_EVALUATION`, `HUMAN_IN_THE_LOOP`, `NO_NEW_SOURCE_OF_TRUTH`

---

## 1. High-Level Topology

The application is a monolithic TypeScript web platform served on port `3000`:

- **Frontend (SPA):** React 19 + Vite 6 + Tailwind CSS v4 (`src/App.tsx`, `src/components/*`, `src/services/*`) with unified ExcelJS spreadsheet import/export (`src/utils/spreadsheetUtils.ts`, `src/utils/excelReportBuilder.ts`).
- **Backend API Server:** Express 4 (`server.ts`) mounting modular routers (`src/routes/studentProfileRoutes.ts`, `src/routes/trainingPointRoutes.ts`) and SSE real-time streams (`/api/sync/events`, `/api/training-points/events`).
- **Persistence Layer:**
  - **Primary Database:** Cloud SQL for PostgreSQL 18.6 (`triple-network-nxctm:asia-southeast1:ai-studio-248afdcb`) accessed via `pg.Pool` (`max: 20`) and Drizzle ORM (`src/db/index.ts`, `src/db/schema.ts` — 43/43 tables synchronized, `src/db/dbOperations.ts`, `src/db/profileExpansionStore.ts`).
  - **Training Point Engine Store:** In-memory + dev-only JSON persistence (`src/db/trainingDbOperations.ts`, disabled in `NODE_ENV=production`).
  - **Cloud Media Storage (Optional):** Cloudinary (`src/lib/cloudStorage.ts`) with local fallback for student avatars and scanned profile files (legacy Firebase stubs removed).

## 2. Implemented Runtime Modules (Verified on Disk)

| Layer | Active Modules in Workspace | Source Entrypoints |
|---|---|---|
| Authentication & RBAC | Sign-in, Sign-out, Student self-registration, Role & Permission guards, `HttpOnly` cookie + CSRF double-submit | `src/middleware/portalAuth.ts`, `server.ts` |
| Student Management & Profile Expansion | Core student CRUD, Excel import, 2-tier administrative addresses, family profiles/members, demographics (ethnicity/religion), organizations, custom fields, list builder | `server.ts`, `src/routes/studentProfileRoutes.ts`, `src/db/profileExpansionStore.ts`, `src/components/profile/*` |
| Academic Catalogs | Academic years (`nam_hoc`), semesters (`hoc_ky`), classes (`lop`), subjects (`mon_hoc`), holidays (`nghi_le`) | `server.ts`, `src/components/subjects/*`, `src/components/admin/AdminCatalogsModule.tsx` |
| Schedule, Attendance & Exam Notices | Class timetable (`thoi_khoa_bieu`), legacy attendance (`diem_danh`), exam notices (`thong_bao_kiem_tra`) | `server.ts`, `src/components/schedule/*` |
| Grades, GPA & Retakes | Legacy grade records (`diem`), GPA calculation (`/api/grades/gpa/:maSV`), retake/re-study registration & approval (`thi_lai_hoc_lai`) | `server.ts`, `src/components/grades/*`, `src/components/retake/*` |
| Training Points | Policy/criteria config, monthly scorecards, transactions, batch entry, approval/rejection/cancellation, appeals, SSE stream | `src/routes/trainingPointRoutes.ts`, `src/db/trainingDbOperations.ts`, `src/components/training/*` |
| Reporting & Dashboards | Role overview dashboards (Admin, Lecturer, Student), summary report & ExcelJS export | `src/components/reports/*` |
| Real-Time Sync & Audit | Cross-module SSE sync (`/api/sync/events`), data reconciliation (`/api/sync/reconcile`), append-only audit trail (`/api/audit-logs`) | `src/services/dataSyncService.ts`, `src/services/clientSyncService.ts`, `server.ts` |

## 3. Observed Application-Layer Snapshot Drift (Schema Reconciled)

- **Schema Parity (RECONCILED — 43/43 Tables):** `src/db/schema.ts` now defines all `43` live Cloud SQL PostgreSQL tables, `25` foreign keys, and operational indexes with `0` column diffs.
- **Application-Layer Drift (DOCUMENTED):** The current workspace snapshot on disk does not contain the backend routers/stores or frontend screens for the 10 Phase 3.3–3.9 normalized tables (`course_sections`, `enrollments`, `grades`, `attendance_sessions`, `attendance_records`, `academic_interventions`, `academic_intervention_notes`, `academic_intervention_audit_logs`, `academic_communications`, `academic_communication_audit_logs`) or the Risk Detection / Analytics v2 presentation views. Per strict maintenance-only freeze rules, missing business routes/screens were **not** recreated from scratch.
- **Legacy Cleanup Completed:** Unused root scaffolds (`backend/`, `frontend/`), `firebase-applet-config.json`, unreferenced frontend modules (`DataQualityModule.tsx`, `OfficialSchoolScheduleView.tsx`, `dvhcCatalogLoader.ts`), and 6 unused/vulnerable packages (`xlsx`, `firebase`, `firebase-admin`, `@google/genai`, `autoprefixer`, `concurrently`) were removed.

## 4. Security & Request Pipeline

1. `app.set('trust proxy', 1)` and `app.disable('x-powered-by')`.
2. Production startup fail-fast checks (`assertProductionAuthSecretsConfigured()`, `assertProductionDatabaseConfigured()`).
3. Security headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Strict-Transport-Security` under HTTPS) and allowlisted CORS (`Access-Control-Allow-Credentials: true`, `Vary: Origin`).
4. CSRF protection middleware (`requireCsrfProtection`) on all mutating `/api/*` requests authenticated by `tdnu_session` cookie.
5. Role & permission authorization (`requirePortalAuth`, `requirePortalRoles`, `requirePortalPermission`) plus per-student Anti-IDOR checks.
6. Automatic post-response audit trail middleware capturing every successful authenticated write operation.
7. Centralized error middleware mapping `ServiceUnavailableError` to `HTTP 503 SERVICE_UNAVAILABLE`.
