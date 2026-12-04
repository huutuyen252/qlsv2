# Maintenance Handbook

## 1. Routine Maintenance Schedule

| Cadence | Task | Verification Method |
|---|---|---|
| Weekly | Review `audit_logs` for repeated `FAILED` logins, `CLEAR_LOGS_BLOCKED`, or `VIEW_PASSWORD_BLOCKED` warnings | `GET /api/audit-logs` (Admin portal) |
| Weekly | Check `GET /api/health` DB latency and `pg.Pool` utilization | `waitingCount = 0`, `latencyMs < 50 ms` |
| Monthly | Run `bun audit` and plan vetted dependency upgrades | Verify zero critical advisories and track dev/build tooling updates |
| Per Semester | Run Cloud SQL data quality & orphan checks + temporary-instance PITR restore drill | Follow `/docs/BACKUP_AND_RECOVERY_RUNBOOK.md` |
| Per Semester | Reconcile student/subject denormalized fields via `POST /api/sync/reconcile` | Verify `totalRepaired` in `audit_logs` |

## 2. Database Maintenance & Migration Discipline

- **Schema Definitions (`43/43` Tables Synchronized):** `src/db/schema.ts` + `src/db/drizzle.config.ts` match all `43` live Cloud SQL PostgreSQL tables, `25` foreign keys, and operational indexes with `0` column diffs.
- **Historical Migration Scripts:** `scripts/migration/01_pre_check.sql` through `13_dvhc_standard_columns.sql`.
- **Application-Layer Alignment Reminder:** While `src/db/schema.ts` is 100% synchronized with Cloud SQL, do not drop any normalized tables (`course_sections`, `enrollments`, `grades`, `attendance_sessions`, `attendance_records`, `academic_interventions*`, `academic_communications*`); preserve them for snapshot alignment with the Phase 3.3–3.9 application layer.

## 3. Codebase Hygiene & Dependency Maintenance

- **Dead Code & Legacy Scaffolds Removed:**
  - Components & Utils: `NestJsCodebaseViewer.tsx`, `SwaggerDocModule.tsx`, `DataQualityModule.tsx`, `OfficialSchoolScheduleView.tsx`, `dvhcCatalogLoader.ts`.
  - Backend & Legacy Files: `src/middleware/auth.ts`, `src/lib/firebase.ts`, `src/lib/firebase-admin.ts`, `firebase-applet-config.json`, unused root `backend/` and `frontend/` scaffold directories, and legacy Firebase stubs in `src/lib/cloudStorage.ts`.
- **Dependency Cleanup Completed:** Removed `xlsx` (replaced across all 8 frontend modules with unified ExcelJS helper `src/utils/spreadsheetUtils.ts`), `firebase`, `firebase-admin`, `@google/genai`, `autoprefixer`, and `concurrently`.
- **Post-Cleanup Audit Status (`bun audit`):** Reduced from `31` advisories (`2` critical, `14` high) down to `5` advisories (`0` critical, `1` high in dev-only `drizzle-kit > zod`, `4` moderate in `esbuild`/`minimatch`/`exceljs > uuid`).
- **Data Protection Rule:** Never re-enable plaintext password storage (`plainPassword`) or destructive `DELETE /api/audit-logs`. Password resets must always generate a new bcrypt hash via `PUT /api/users/:id`.
