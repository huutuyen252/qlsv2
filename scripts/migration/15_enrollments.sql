-- ============================================================================
-- PHASE 3.3.1A: ENROLLMENTS (3NF - Option B 6-Status Lifecycle)
-- Additive-only idempotent migration script for PostgreSQL.
-- Prerequisites: course_sections, sinh_vien, users, audit_logs already exist.
-- ============================================================================

CREATE TABLE IF NOT EXISTS "enrollments" (
  "id"                      text PRIMARY KEY NOT NULL,
  "course_section_id"       text NOT NULL,
  "ma_sv"                   text NOT NULL,
  "enrollment_status"       text NOT NULL DEFAULT 'PENDING',
  "registration_type"       text NOT NULL DEFAULT 'REGULAR',
  "attempt_number"          integer NOT NULL DEFAULT 1,
  "previous_enrollment_id"  text NULL,
  "registration_source"     text NOT NULL DEFAULT 'ADMIN_ASSIGN',
  "registration_date"       text NOT NULL,
  "enrolled_at"             text NULL,
  "enrolled_by"             text NULL,
  "dropped_at"              text NULL,
  "dropped_by"              text NULL,
  "drop_reason"             text NULL,
  "completed_at"            text NULL,
  "notes"                   text NULL,
  "created_by"              text NOT NULL,
  "updated_by"              text NOT NULL,
  "created_at"              text NOT NULL,
  "updated_at"              text NOT NULL,

  CONSTRAINT "chk_enrollments_status"
    CHECK ("enrollment_status" IN ('PENDING', 'ENROLLED', 'REJECTED', 'DROPPED', 'COMPLETED', 'FAILED')),

  CONSTRAINT "chk_enrollments_reg_type"
    CHECK ("registration_type" IN ('REGULAR', 'RETAKE', 'IMPROVE')),

  CONSTRAINT "chk_enrollments_source"
    CHECK ("registration_source" IN ('ADMIN_ASSIGN', 'CLASS_BULK', 'MIGRATION', 'STUDENT_SELF')),

  CONSTRAINT "chk_enrollments_attempt_bounds"
    CHECK (
      ("registration_type" = 'REGULAR' AND "attempt_number" = 1)
      OR ("registration_type" IN ('RETAKE', 'IMPROVE') AND "attempt_number" >= 2)
    ),

  CONSTRAINT "chk_enrollments_regular_no_prev"
    CHECK ("registration_type" <> 'REGULAR' OR "previous_enrollment_id" IS NULL),

  CONSTRAINT "chk_enrollments_no_self_prev"
    CHECK ("previous_enrollment_id" IS NULL OR "previous_enrollment_id" <> "id"),

  CONSTRAINT "chk_enrollments_enrolled_at"
    CHECK ("enrollment_status" NOT IN ('ENROLLED', 'COMPLETED', 'FAILED') OR "enrolled_at" IS NOT NULL),

  CONSTRAINT "chk_enrollments_dropped_at"
    CHECK ("enrollment_status" NOT IN ('DROPPED', 'REJECTED') OR "dropped_at" IS NOT NULL),

  CONSTRAINT "chk_enrollments_completed_at"
    CHECK ("enrollment_status" NOT IN ('COMPLETED', 'FAILED') OR "completed_at" IS NOT NULL),

  CONSTRAINT "fk_enrollments_course_section"
    FOREIGN KEY ("course_section_id") REFERENCES "course_sections"("id")
    ON UPDATE CASCADE ON DELETE RESTRICT,

  CONSTRAINT "fk_enrollments_sinh_vien"
    FOREIGN KEY ("ma_sv") REFERENCES "sinh_vien"("ma_sv")
    ON UPDATE CASCADE ON DELETE RESTRICT,

  CONSTRAINT "fk_enrollments_previous"
    FOREIGN KEY ("previous_enrollment_id") REFERENCES "enrollments"("id")
    ON UPDATE CASCADE ON DELETE SET NULL,

  CONSTRAINT "fk_enrollments_enrolled_by"
    FOREIGN KEY ("enrolled_by") REFERENCES "users"("id")
    ON UPDATE CASCADE ON DELETE SET NULL,

  CONSTRAINT "fk_enrollments_dropped_by"
    FOREIGN KEY ("dropped_by") REFERENCES "users"("id")
    ON UPDATE CASCADE ON DELETE SET NULL
);

-- Partial unique index: prevents duplicate effective enrollment in the same course section
-- while preserving DROPPED / REJECTED audit history and allowing re-enrollment.
CREATE UNIQUE INDEX IF NOT EXISTS "uq_enrollments_active_section_student"
  ON "enrollments" ("course_section_id", "ma_sv")
  WHERE "enrollment_status" NOT IN ('DROPPED', 'REJECTED');

-- Query, capacity counting, and history traversal indexes
CREATE INDEX IF NOT EXISTS "idx_enrollments_section_status"
  ON "enrollments" ("course_section_id", "enrollment_status");

CREATE INDEX IF NOT EXISTS "idx_enrollments_student_status"
  ON "enrollments" ("ma_sv", "enrollment_status");

CREATE INDEX IF NOT EXISTS "idx_enrollments_prev"
  ON "enrollments" ("previous_enrollment_id");

CREATE INDEX IF NOT EXISTS "idx_enrollments_reg_type"
  ON "enrollments" ("registration_type");
