-- ============================================================================
-- PHASE 3.3.1A ROLLBACK: ENROLLMENTS
-- Uses RESTRICT to prevent dropping if downstream tables (e.g., diem, diem_danh)
-- already hold foreign keys referencing enrollments(id).
-- ============================================================================

DROP TABLE IF EXISTS "enrollments" RESTRICT;
