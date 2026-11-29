-- ============================================================================
-- PHASE 3.5.1A ROLLBACK: ATTENDANCE
-- Uses RESTRICT in reverse FK order to prevent dropping if any downstream table
-- references attendance_records or attendance_sessions.
-- Legacy table `diem_danh`, `grades`, `enrollments`, `course_sections` are unaffected.
-- ============================================================================

DROP TABLE IF EXISTS "attendance_records" RESTRICT;
DROP TABLE IF EXISTS "attendance_sessions" RESTRICT;
