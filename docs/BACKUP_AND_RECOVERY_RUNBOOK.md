# Backup & Recovery Runbook (Cloud SQL PostgreSQL)

**Cloud SQL Instance:** `ai-studio-248afdcb`  
**GCP Project:** `triple-network-nxctm`  
**Region:** `asia-southeast1`  
**PostgreSQL Engine:** `18.6`

---

## 1. Recovery Objectives

| Metric | Operational Target | Mechanism |
|---|---|---|
| **RPO (Recovery Point Objective)** | ≤ 5 minutes | Cloud SQL Point-In-Time Recovery (PITR / WAL archiving) |
| **RTO (Recovery Time Objective)** | ≤ 30 minutes | Clone to standby instance and repoint `SQL_*` credentials |
| **Retention Policy** | 14–30 daily backups + 7 days WAL logs | Cloud SQL automated backups + transaction log retention |

## 2. Current Live Instance Observations (Verified via SQL)

- `wal_level = replica`, `ssl = on`, `max_connections = 50`
- **Action Required by GCP Ops (`roles/cloudsql.admin`):** Live `pg_settings` currently shows `archive_mode = off` and `pg_stat_archiver.archived_count = 0`. Execute the commands below before production launch:

```bash
gcloud sql instances patch ai-studio-248afdcb \
  --project=triple-network-nxctm \
  --backup-start-time=19:00 \
  --retained-backups-count=14 \
  --enable-point-in-time-recovery \
  --retained-transaction-log-days=7 \
  --deletion-protection

gcloud sql instances describe ai-studio-248afdcb \
  --project=triple-network-nxctm \
  --format="yaml(settings.backupConfiguration,settings.deletionProtectionEnabled,settings.ipConfiguration)"

gcloud sql backups create \
  --instance=ai-studio-248afdcb \
  --project=triple-network-nxctm \
  --description="pre-go-live-baseline"
```

## 3. Temporary Instance Restore Drill Procedure

Never overwrite the primary production instance during drills. Always clone to a temporary instance (`ai-studio-248afdcb-dr-drill`):

```bash
# 1. Clone PITR target into temporary instance
gcloud sql instances clone ai-studio-248afdcb ai-studio-248afdcb-dr-drill \
  --project=triple-network-nxctm \
  --point-in-time="$(date -u -d '5 minutes ago' '+%Y-%m-%dT%H:%M:%SZ')"
```

### Post-Restore Validation SQL Checklist
```sql
-- Verify schema object totals (expected baseline: 43 tables, 25 foreign keys, 100 indexes)
SELECT
  (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public') AS table_count,
  (SELECT COUNT(*) FROM information_schema.table_constraints WHERE table_schema = 'public' AND constraint_type = 'FOREIGN KEY') AS fk_count,
  (SELECT COUNT(*) FROM pg_indexes WHERE schemaname = 'public') AS index_count;

-- Verify zero orphaned records
SELECT
  (SELECT COUNT(*) FROM enrollments e LEFT JOIN sinh_vien s ON s.ma_sv = e.ma_sv WHERE s.ma_sv IS NULL) AS orphan_enrollments,
  (SELECT COUNT(*) FROM grades g LEFT JOIN enrollments e ON e.id = g.enrollment_id WHERE e.id IS NULL) AS orphan_grades,
  (SELECT COUNT(*) FROM attendance_records ar LEFT JOIN attendance_sessions s ON s.id = ar.session_id WHERE s.id IS NULL) AS orphan_att_records;
```

### Teardown Temporary Drill Instance
```bash
gcloud sql instances delete ai-studio-248afdcb-dr-drill \
  --project=triple-network-nxctm
```
