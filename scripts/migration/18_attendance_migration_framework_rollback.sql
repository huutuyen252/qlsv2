-- ============================================================================
-- PHASE 3.6.1 ROLLBACK: ATTENDANCE MIGRATION FRAMEWORK
-- Safely reverts additive columns & indexes without dropping id_mapping or
-- migration_conflict_log tables or legacy data.
-- ============================================================================

DROP INDEX IF EXISTS "idx_mcl_record_id";
DROP INDEX IF EXISTS "idx_mcl_table_status";
DROP INDEX IF EXISTS "idx_mcl_table_batch";
DROP INDEX IF EXISTS "idx_id_mapping_canonical";
DROP INDEX IF EXISTS "idx_id_mapping_entity_status";

ALTER TABLE "migration_conflict_log"
  DROP CONSTRAINT IF EXISTS "chk_mcl_resolution_status";

ALTER TABLE "migration_conflict_log"
  DROP COLUMN IF EXISTS "resolution_note";

ALTER TABLE "migration_conflict_log"
  DROP COLUMN IF EXISTS "resolved_at";

ALTER TABLE "migration_conflict_log"
  DROP COLUMN IF EXISTS "resolved_by";

ALTER TABLE "migration_conflict_log"
  DROP COLUMN IF EXISTS "resolution_status";
