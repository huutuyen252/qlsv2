# Audit Inventory

**Storage Table:** `public.audit_logs` (Cloud SQL PostgreSQL)  
**Policy:** Append-only immutable audit trail (`DELETE /api/audit-logs` returns `HTTP 403 AUDIT_LOG_IMMUTABLE` and logs a `CLEAR_LOGS_BLOCKED` warning).

## 1. Captured Audit Fields

Every audit record captures:
- `id`: Unique log identifier (`log-<timestamp>-<rand>`)
- `timestamp`: Server-generated ISO-8601 UTC timestamp (`new Date().toISOString()`)
- `user`: Verified actor username from `req.authUser.username` (or login attempt identifier on failed login)
- `role`: Verified actor role (`ADMIN`, `LECTURER`, `STUDENT`, or `GUEST` on failed login)
- `actor_user_id`: Verified actor account ID (`req.authUser.id`)
- `action`: Canonical action code
- `target`: Affected resource / entity key / API path
- `details`: Observed operational summary
- `status`: `SUCCESS` | `WARNING` | `FAILED`
- `ip`: Client IP resolved via `X-Forwarded-For` / `req.socket.remoteAddress`

## 2. Explicit Domain Audit Events

| Event Action | Triggering Endpoint(s) | Status Values |
|---|---|---|
| `LOGIN` | `POST /api/auth/login` | `SUCCESS`, `FAILED` (bad password), `WARNING` (account auto-locked at 5 failures) |
| `LOGOUT` | `POST /api/auth/logout` | `SUCCESS` |
| `REGISTER` | `POST /api/auth/register` | `SUCCESS` |
| `CREATE_USER`, `UPDATE_ROLE`, `DELETE_USER` | `POST /api/users`, `PUT /api/users/:id/role`, `DELETE /api/users/:id` | `SUCCESS` |
| `VIEW_PASSWORD_BLOCKED` | `POST /api/users/reveal-passwords` | `WARNING` (blocked `410 Gone`) |
| `CREATE_STUDENT`, `DELETE_STUDENT`, `IMPORT_STUDENTS` | `POST /api/students`, `DELETE /api/students/:maSV`, `POST /api/students/import` | `SUCCESS` |
| `UPDATE_GRADE`, `IMPORT_GRADES` | `POST /api/grades`, `POST /api/grades/import` | `SUCCESS` |
| `PROFILE_*` / `CATALOG_*` / `EXPORT_PROFILES` | `src/routes/studentProfileRoutes.ts` write & export endpoints | `SUCCESS` |
| `DATA_SYNC_RECONCILE` | `POST /api/sync/reconcile` | `SUCCESS` |
| `MIGRATION_BACKFILL` | `POST /api/migration/backfill` | `SUCCESS` |
| `CLEAR_ALL_DATA` | `POST /api/admin/clear-all-data` | `SUCCESS` |
| `CLEAR_LOGS_BLOCKED` | `DELETE /api/audit-logs` | `WARNING` (blocked `403 AUDIT_LOG_IMMUTABLE`) |

## 3. Universal Automatic Write-Audit Safeguard

An Express post-response middleware in `server.ts` inspects every authenticated `POST`, `PUT`, `PATCH`, and `DELETE` request under `/api/*`. If the response succeeds (`statusCode < 400`) and the route handler did not already emit a domain-specific audit entry (`res.locals.audited !== true`), the middleware automatically writes a structured audit record (`<METHOD>_<DOMAIN>`) attributed strictly to `req.authUser`. This guarantees **100% write-operation audit coverage** across users, students, grades, training points, schedules, attendance, retakes, subjects, calendars, holidays, and system configuration.
