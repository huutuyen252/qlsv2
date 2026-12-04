# Operations Handbook

## 1. Build, Start & Health Verification

- **Development Server:** `npm run dev` (`tsx server.ts`, Vite middleware + Express on port `3000`).
- **Production Build:** `npm run build` (`vite build && esbuild server.ts --bundle --platform=node --format=cjs --packages=external --sourcemap --outfile=dist/server.cjs`).
- **Production Start:** `npm start` (`node dist/server.cjs`).
- **Type Check:** `npm run lint` (`tsc --noEmit`).

### Health Probe
`GET /api/health` returns:
- `200 OK` (`status: "ok"`) when PostgreSQL responds to `SELECT 1`, along with `database.latencyMs`, `database.transport` (`CLOUD_SQL_AUTH_PROXY_UNIX_SOCKET` or `TCP_TLS`), `strictProductionNoFallback`, and `pg.Pool` connection counts (`totalCount`, `idleCount`, `waitingCount`, `max`).
- `503 Service Unavailable` in `NODE_ENV=production` if PostgreSQL cannot be reached.

## 2. Production Startup Fail-Fast Checklist

In `NODE_ENV=production`, startup intentionally aborts if any of the following are missing:
1. `AUTH_TOKEN_SECRET` (minimum 32 characters)
2. `SESSION_SECRET` (minimum 32 characters)
3. `DATABASE_URL` or all four `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`

## 3. Incident Response & Common Operational Actions

| Symptom | Diagnostic Action | Resolution |
|---|---|---|
| Startup exits with `[Security] Startup aborted` | Inspect Secret Manager / env injection | Populate `AUTH_TOKEN_SECRET` and `SESSION_SECRET` (≥ 32 chars) and restart |
| Endpoints return `503 SERVICE_UNAVAILABLE` | Check `GET /api/health` and Cloud SQL status | Verify Cloud SQL Auth Proxy socket or TCP TLS connectivity (`SQL_SSL_CA`) |
| `403 CSRF_TOKEN_INVALID` on write requests | Confirm client sends `credentials: 'include'` and `X-CSRF-Token` | Have user re-authenticate so fresh `tdnu_session` and `tdnu_csrf` cookies are issued |
| User locked out after 5 failed logins | Check `audit_logs` (`action = LOGIN`, `status = WARNING`) | `ADMIN` unlocks account via User Management (`PUT /api/users/:id/status` → `ACTIVE`) |
| Cross-module display mismatch | Check `GET /api/sync/status` | `ADMIN` triggers `POST /api/sync/reconcile` |

## 4. Connection Pool & Live Cloud SQL Parameter Baseline

Default `pg.Pool` max size is `20` (`SQL_POOL_MAX`). Live Cloud SQL parameters verified directly via `pg_settings`:

| Parameter | Observed Live Value | Operational Note |
|---|---|---|
| `max_connections` | `50` | Keep `replicas × SQL_POOL_MAX ≤ 40` (reserve 10 connections for admin/monitoring) |
| `shared_buffers` | `128 MB` (`16384 × 8 kB`) | Suitable for 1,000–2,000 student workload; monitor cache hit ratio |
| `ssl` | `on` | TLS active; app detects Cloud SQL Auth Proxy Unix socket vs TCP TLS |
| `wal_level` | `replica` | Ready for PITR once automated backups & WAL archiving are enabled |
| `archive_mode` | `off` | **Ops Action Required:** Enable Cloud SQL automated backups + PITR before go-live |
| `log_min_duration_statement` | `-1` (disabled) | Recommended: set `500` ms via Cloud SQL database flags for slow-query monitoring |
| `statement_timeout` | `0` (disabled) | Recommended: set `30000` ms (`30s`) for web traffic safety |
| `idle_in_transaction_session_timeout` | `0` (disabled) | Recommended: set `60000` ms (`60s`) to prevent idle lock leaks |
