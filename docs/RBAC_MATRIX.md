# Role-Based Access Control (RBAC) Matrix

**Enforcement Layer:** Server-side Express middleware (`src/middleware/portalAuth.ts`) — `requirePortalAuth`, `requirePortalRoles`, `requirePortalPermission`, plus per-route Anti-IDOR checks.

## 1. Roles & Default Permission Flags

| Permission Key | `ADMIN` | `LECTURER` (Default) | `STUDENT` (Default) |
|---|---|---|---|
| `canManageUsers` | Allowed (always) | Denied | Denied |
| `canManageStudents` | Allowed | Allowed (unless revoked) | Denied |
| `canEditGrades` | Allowed | Allowed (unless revoked) | Denied |
| `canImportExcel` | Allowed | Allowed (unless revoked) | Denied |
| `canEvaluateTraining` | Allowed | Allowed (unless revoked) | Denied |
| `canManageSchedule` | Allowed | Allowed (unless revoked) | Denied |
| `canApproveRetakes` | Allowed | Denied (unless granted) | Denied |
| `canVerifyProfiles` | Allowed | Denied (unless granted) | Denied |
| `canExportProfiles` | Allowed | Denied (unless granted) | Denied |

## 2. Domain Access & Anti-IDOR Matrix

| Functional Area | `ADMIN` | `LECTURER` | `STUDENT` | Scope Isolation / Anti-IDOR Rule |
|---|---|---|---|---|
| Public Auth (`/api/auth/login`, `/logout`, `/register`) | Public | Public | Public | `/api/auth/register` always assigns least-privilege `STUDENT` role; ignores client-supplied role |
| Current Session (`/api/auth/me`) | Self | Self | Self | Derived strictly from verified `tdnu_session` cookie or Bearer token |
| User Management (`/api/users*`) | Full CRUD | Own profile edit only (`PUT /api/users/:id`) | Own profile edit only (`PUT /api/users/:id`) | Non-ADMIN cannot edit other users or modify `role`/`status`/`permissions` |
| Student Profiles (`/api/students*`, `/api/students/:maSV/*`) | Full CRUD + Delete | View/Create/Edit (with `canManageStudents`) | Self read & self-editable fields only | `STUDENT` requests to another `maSV` return `403` |
| Grades & GPA (`/api/grades*`, `/api/grades/gpa/:maSV`) | Full CRUD + Import | View + Edit/Import (`canEditGrades`) | Self grades & self GPA only | `GET /api/grades` auto-scopes `STUDENT`; `GET /api/grades/gpa/:maSV` returns `403` for other `maSV` |
| Attendance (`/api/attendance*`) | Full CRUD | View + Record/Delete | Self records only | `GET /api/attendance` forces `targetMaSV = ownCode` for `STUDENT` |
| Training Points (`/api/training*`, `/api/training-points/*`) | Full CRUD + Criteria | Evaluate/Approve/Reject/Cancel (`canEvaluateTraining`) | Self scorecard, self transactions, self appeals only | `GET /student-scorecard` returns `403` for other `studentCode`; `POST /transactions` requires `canEvaluateTraining`; `POST /appeals` enforces own `studentCode` |
| Schedule, Holidays, Exam Notices, Subjects, Semesters, Years | Full CRUD | Manage (`canManageSchedule` / role check) | Read-only | All mutations restricted to `ADMIN` / `LECTURER` |
| Retakes (`/api/retakes*`) | View + Approve | View (+ Approve if granted `canApproveRetakes`) | View own + Register own | `POST /api/retakes/register` returns `403` if `STUDENT` registers another `maSV` |
| Audit Logs (`/api/audit-logs`) | Read (`GET`) | Denied (`403`) | Denied (`403`) | `DELETE /api/audit-logs` blocked (`403 AUDIT_LOG_IMMUTABLE`) for all roles |
| System Config, Sync Reconcile, Migration Backfill, Clear Data | `ADMIN` only | Denied (`403`) | Denied (`403`) | `GET /api/system-config` is public (branding/holiday banner only) |
