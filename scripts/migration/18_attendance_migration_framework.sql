-- ============================================================================
-- PHASE 3.6.1: ATTENDANCE MIGRATION FRAMEWORK (ADDITIVE ONLY, ZERO BREAKING)
-- Reuses existing `id_mapping` and `migration_conflict_log` tables (Decision #3A).
-- Adds conflict lifecycle resolution tracking & query indexes.
-- ============================================================================

-- 1. Additive resolution lifecycle columns on migration_conflict_log
ALTER TABLE "migration_conflict_log"
  ADD COLUMN IF NOT EXISTS "resolution_status" text NOT NULL DEFAULT 'OPEN';

ALTER TABLE "migration_conflict_log"
  ADD COLUMN IF NOT EXISTS "resolved_by" text;

ALTER TABLE "migration_conflict_log"
  ADD COLUMN IF NOT EXISTS "resolved_at" text;

ALTER TABLE "migration_conflict_log"
  ADD COLUMN IF NOT EXISTS "resolution_note" text;

-- 2. CHECK constraint for valid resolution_status values
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'chk_mcl_resolution_status'
  ) THEN
    ALTER TABLE "migration_conflict_log"
      ADD CONSTRAINT "chk_mcl_resolution_status"
      CHECK ("resolution_status" IN ('OPEN', 'RESOLVED', 'IGNORED'));
  END IF;
END $$;

-- 3. Ensure id_mapping natural uniqueness & lookup performance
CREATE UNIQUE INDEX IF NOT EXISTS "uq_id_mapping_entity_source"
  ON "id_mapping" ("entity_type", "source_table", "source_id");

CREATE INDEX IF NOT EXISTS "idx_id_mapping_entity_status"
  ON "id_mapping" ("entity_type", "migration_status");

CREATE INDEX IF NOT EXISTS "idx_id_mapping_canonical"
  ON "id_mapping" ("canonical_table", "canonical_id");

-- 4. Indexes for migration_conflict_log queries
CREATE INDEX IF NOT EXISTS "idx_mcl_table_batch"
  ON "migration_conflict_log" ("table_name", "migration_batch");

CREATE INDEX IF NOT EXISTS "idx_mcl_table_status"
  ON "migration_conflict_log" ("table_name", "resolution_status");

CREATE INDEX IF NOT EXISTS "idx_mcl_record_id"
  ON "migration_conflict_log" ("table_name", "record_id");
