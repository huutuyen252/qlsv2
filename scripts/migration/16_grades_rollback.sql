-- ============================================================================
-- PHASE 3.4.1A ROLLBACK: GRADES
-- Uses RESTRICT to prevent dropping if any downstream table references grades(id).
-- Legacy tables (diem, thi_lai_hoc_lai) are completely unaffected.
-- ============================================================================

DROP TABLE IF EXISTS "grades" RESTRICT;
