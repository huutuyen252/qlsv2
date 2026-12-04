# API Inventory

All endpoints below are verified directly in `server.ts`, `src/routes/studentProfileRoutes.ts`, and `src/routes/trainingPointRoutes.ts`.

## 1. Health, Auth & Session Endpoints

| Method | Path | Auth / RBAC | Notes |
|---|---|---|---|
| `GET` | `/api/health` | Public | Returns server status, live PostgreSQL ping latency, transport type, and `pg.Pool` metrics |
| `POST` | `/api/auth/login` | Public | Verifies bcrypt password, locks after 5 failures, sets `tdnu_session` (`HttpOnly`) & `tdnu_csrf` cookies |
| `POST` | `/api/auth/logout` | Optional | Audits logout for resolved user and clears session/CSRF cookies |
| `POST` | `/api/auth/register` | Public | Self-registration strictly restricted to least-privilege `STUDENT` role |
| `GET` | `/api/auth/me` | `requirePortalAuth` | Returns sanitized current user profile |

## 2. User & System Administration

| Method | Path | Auth / RBAC | Notes |
|---|---|---|---|
| `GET` | `/api/users` | `ADMIN` | Returns sanitized user list (no password fields) |
| `POST` | `/api/users` | `ADMIN` | Creates user with bcrypt-hashed password |
| `PUT` | `/api/users/:id` | `requirePortalAuth` | Self edit or `ADMIN` edit; role/status/permissions `ADMIN` only |
| `PUT` | `/api/users/:id/role` | `ADMIN` | Updates user role |
| `PUT` | `/api/users/:id/permissions` | `ADMIN` | Updates granular permission flags |
| `PUT` | `/api/users/:id/status` | `ADMIN` | Activates or locks account |
| `DELETE` | `/api/users/:id` | `ADMIN` | Deletes user account |
| `POST` | `/api/users/reveal-passwords` | `ADMIN` | **Disabled (`410 Gone`)** — passwords are one-way bcrypt hashed |
| `GET` | `/api/system-config` | Public | Public portal branding & holiday theme configuration |
| `PUT` | `/api/system-config` | `ADMIN` | Updates validated system configuration |
| `POST` | `/api/admin/clear-all-data` | `ADMIN` | Clears operational student/academic data (preserves accounts & audit logs) |

## 3. Students & Expanded Student Profiles

| Method | Path | Auth / RBAC | Notes |
|---|---|---|---|
| `GET` | `/api/students` | `requirePortalAuth` | Scoped to self for `STUDENT` |
| `GET` | `/api/students/profile` | `requirePortalAuth` | Anti-IDOR checked (`?maSV=`) |
| `POST` | `/api/students` | `canManageStudents` | Creates student record |
| `PUT` | `/api/students/:maSV` | `requirePortalAuth` | `ADMIN`/`canManageStudents` or self student |
| `DELETE` | `/api/students/:maSV` | `ADMIN` | Deletes student + profile expansion cleanup |
| `POST` | `/api/students/import` | `canManageStudents` | Bulk student import + student account provisioning |
| `GET` | `/api/storage/status` | `requirePortalAuth` | Reports Cloudinary/local upload provider status |
| `POST` | `/api/students/upload-avatar` | `requirePortalAuth` | Uploads avatar (Anti-IDOR checked) |
| `POST` | `/api/students/upload-hoso` | `requirePortalAuth` | Uploads student document (Anti-IDOR checked) |
| `GET` | `/api/profile/catalogs`, `/api/profile/communes` | `requirePortalAuth` | 2-tier address & demographic catalogs |
| `POST` | `/api/students/list-query` | `requirePortalAuth` | Dynamic student list builder query |
| `POST` | `/api/students/builder-export` | `canExportProfiles` | Exports filtered student dataset (audited) |
| `GET` | `/api/students/data-quality` | `requirePortalAuth` | Profile completeness & quality diagnostics |
| `GET`/`PUT` | `/api/students/:maSV/full-profile` | `requirePortalAuth` | Full expanded student profile (Anti-IDOR checked) |
| `POST`/`PUT`/`DELETE` | `/api/students/:maSV/addresses*`, `/demographics`, `/family*`, `/organizations*`, `/custom-fields*` | `requirePortalAuth` | Modular profile updates + verification (`canVerifyProfiles`) |
| `GET`/`POST`/`DELETE` | `/api/admin/administrative-units*`, `/ethnicities*`, `/religions*`, `/relationship-types*`, `/organizations*` | `ADMIN` (writes) | Master profile catalog administration |

## 4. Academic Operations (Grades, Attendance, Schedule, Subjects, Retakes, Training Points)

| Method | Path | Auth / RBAC | Notes |
|---|---|---|---|
| `GET`/`POST`/`DELETE` | `/api/grades`, `/api/grades/:id`, `/api/grades/import`, `/api/grades/gpa/:maSV` | Auth / `canEditGrades` | Legacy grade management & GPA calculation |
| `GET`/`PUT`/`DELETE`/`POST` | `/api/training`, `/api/training/:id`, `/api/training/comment`, `/api/training/import` | Auth / `canEvaluateTraining` | Legacy monthly training point endpoints |
| `GET`/`POST`/`PUT`/`DELETE` | `/api/training-points/*` (incl. `/events` SSE) | `requirePortalAuth` + `canEvaluateTraining` / `ADMIN` | Full training point ledger, batch entry, approval workflow, appeals (Anti-IDOR enforced) |
| `GET`/`POST`/`PUT`/`DELETE` | `/api/hocky*`, `/api/namhoc*`, `/api/subjects*` (`/api/monhoc*`), `/api/holidays*` (`/api/nghile*`) | Auth / `ADMIN`,`LECTURER` | Academic calendars, subjects, holidays |
| `GET`/`POST`/`PUT`/`DELETE` | `/api/schedule*` (`/api/tkb*`) | Auth / `canManageSchedule` | Timetable CRUD & delete-by-year |
| `GET`/`POST`/`DELETE` | `/api/attendance*` (`/api/diemdanh*`), `/api/exam-notices*` | Auth / `ADMIN`,`LECTURER` | Legacy attendance (Anti-IDOR enforced) & exam notices |
| `GET`/`POST`/`PUT` | `/api/retakes`, `/api/retakes/register`, `/api/retakes/:id/approve` | Auth / `canApproveRetakes` | Student retake registration & approval |
| `GET` | `/api/reports/summary` | `requirePortalAuth` | Summary statistics for dashboards |

## 5. Sync, Migration & Audit Endpoints

| Method | Path | Auth / RBAC | Notes |
|---|---|---|---|
| `GET` | `/api/sync/events` | `requirePortalAuth` | Cookie-authenticated SSE stream for cross-module updates |
| `GET`/`POST` | `/api/sync/status`, `/api/sync/reconcile` | `ADMIN` | Sync diagnostics & full reconciliation |
| `GET`/`POST` | `/api/audit-logs` | `ADMIN` (`GET`), Auth (`POST`) | Read/append audit logs (`DELETE /api/audit-logs` returns `403 AUDIT_LOG_IMMUTABLE`) |
| `GET`/`POST` | `/api/migration/id-mappings`, `/conflicts`, `/backfill` | `ADMIN` | Expand-and-contract migration diagnostics |
| `GET` | `/api/docs/json` | Public | Basic OpenAPI summary JSON |

> **Consistency Note:** Normalized v2 API domains (`/api/course-sections`, `/api/enrollments`, `/api/v2/grades`, `/api/v2/attendance`, `/api/v2/analytics`, `/api/v2/interventions`, `/api/v2/communications`) are **not mounted** in the current reverted workspace `server.ts`.
