-- ============================================================================
-- PHASE 3.2.1B ROLLBACK: COURSE SECTIONS
-- Uses RESTRICT to prevent dropping if downstream tables (e.g., enrollments)
-- already hold foreign keys referencing course_sections.
-- ============================================================================

DROP TABLE IF EXISTS "course_sections" RESTRICT;
