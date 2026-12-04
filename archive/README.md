# Historical Archive (Read-Only)

This directory stores retired pre-v1.0 documentation, superseded deployment configurations, local development storage snapshots, and historical SQL migration references created during **Phase 3.16 — Source Hygiene & Repository Cleanup**.

**Governance Policy:**
- All files under `archive/` are **read-only historical records**.
- They are **excluded** from runtime execution and production bundles.
- Authoritative documentation for **Official Maintained Product Scope v1.0** lives exclusively in `/docs/` and `/VISUAL_SOURCE_OF_TRUTH.md`.

## Directory Layout

- `archive/docs/` — Pre-consolidation root markdown summaries (`ARCHITECTURE.md`, `COMPLETE.md`, `DEPLOYMENT.md`, `INDEX.md`, `QUICKSTART.md`, `RESTRUCTURE_CHECKLIST.md`, `STATISTICS.md`).
- `archive/infrastructure/` — Superseded multi-container deployment descriptors referencing the removed `backend/` and `frontend/` directories (`docker-compose.yml`, `Dockerfile.backend`, `Dockerfile.frontend`, `render.yaml`, `vercel.json`).
- `archive/dev-data/` — Local JSON fallback storage snapshots and point-in-time backup artifacts (`.app_data_storage.json`, `.profile_expansion_storage.json`, `.training_point_storage.json`, `.backup_aggregate_records_20261108.json`). Authoritative data resides in Cloud SQL PostgreSQL.
- `archive/migrations/` — Read-only historical snapshot copies of `scripts/migration/` (`01_pre_check.sql` through `13_dvhc_standard_columns.sql`, including `09_execute_aggregate_workflow.ts`). Note: `scripts/migration/` remains in place because `src/db/profileExpansionStore.ts` references it as an automatic schema bootstrap fallback on empty databases.

