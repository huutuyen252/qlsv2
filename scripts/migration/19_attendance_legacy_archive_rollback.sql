-- ============================================================================
-- PHASE 3.6.4: ROLLBACK SCRIPT FOR ARCHIVE TABLE ONLY
-- Drops ONLY `diem_danh_archive_phase36`.
-- NEVER touches `diem_danh`, `attendance_sessions`, `attendance_records`,
-- `id_mapping`, or `migration_conflict_log`.
-- ============================================================================

DROP TABLE IF EXISTS "diem_danh_archive_phase36";
