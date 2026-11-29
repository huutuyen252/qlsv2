-- ============================================================================
-- PHASE 3.5.1A: ATTENDANCE (3NF - Two-Table Model: Sessions + Records)
-- Additive-only idempotent migration script for PostgreSQL.
-- Prerequisites: course_sections (14_course_sections.sql),
--                enrollments (15_enrollments.sql), users, audit_logs.
-- Preserves legacy table `diem_danh` untouched (Decision #1 - 0 breaking).
-- ============================================================================

CREATE TABLE IF NOT EXISTS "attendance_sessions" (
  "id"                  text PRIMARY KEY NOT NULL,
  "course_section_id"   text NOT NULL,
  "session_date"        text NOT NULL,
  "session_number"      integer NOT NULL DEFAULT 1,
  "periods_count"       integer NOT NULL DEFAULT 3,
  "topic"               text NULL,
  "room"                text NULL,
  "session_status"      text NOT NULL DEFAULT 'OPEN',
  "taken_by"            text NULL,
  "locked_by"           text NULL,
  "locked_at"           text NULL,
  "cancelled_by"        text NULL,
  "cancelled_at"        text NULL,
  "cancel_reason"       text NULL,
  "reopen_count"        integer NOT NULL DEFAULT 0,
  "last_reopened_by"    text NULL,
  "last_reopened_at"    text NULL,
  "last_reopen_reason"  text NULL,
  "notes"               text NULL,
  "created_by"          text NOT NULL,
  "updated_by"          text NOT NULL,
  "created_at"          text NOT NULL,
  "updated_at"          text NOT NULL,

  CONSTRAINT "chk_att_sessions_date_format"
    CHECK ("session_date" ~ '^\d{4}-\d{2}-\d{2}$'),

  CONSTRAINT "chk_att_sessions_number_range"
    CHECK ("session_number" >= 1 AND "session_number" <= 10),

  CONSTRAINT "chk_att_sessions_periods_range"
    CHECK ("periods_count" >= 1 AND "periods_count" <= 15),

  CONSTRAINT "chk_att_sessions_status"
    CHECK ("session_status" IN ('OPEN', 'LOCKED', 'CANCELLED')),

  -- LOCKED requires BOTH locked_by and locked_at; non-LOCKED must clear both
  CONSTRAINT "chk_att_sessions_locked_meta"
    CHECK (
      ("session_status" = 'LOCKED' AND "locked_by" IS NOT NULL AND "locked_at" IS NOT NULL)
      OR ("session_status" <> 'LOCKED' AND "locked_by" IS NULL AND "locked_at" IS NULL)
    ),

  -- CANCELLED requires cancelled_at and non-empty cancel_reason (>= 3 chars)
  CONSTRAINT "chk_att_sessions_cancelled_meta"
    CHECK (
      (
        "session_status" = 'CANCELLED'
        AND "cancelled_at" IS NOT NULL
        AND "cancel_reason" IS NOT NULL
        AND LENGTH(BTRIM("cancel_reason")) >= 3
      )
      OR (
        "session_status" <> 'CANCELLED'
        AND "cancelled_at" IS NULL
        AND "cancelled_by" IS NULL
        AND "cancel_reason" IS NULL
      )
    ),

  CONSTRAINT "chk_att_sessions_reopen_meta"
    CHECK (
      "reopen_count" >= 0
      AND (
        "reopen_count" = 0
        OR (
          "last_reopened_at" IS NOT NULL
          AND "last_reopen_reason" IS NOT NULL
          AND LENGTH(BTRIM("last_reopen_reason")) >= 3
        )
      )
    ),

  CONSTRAINT "fk_att_sessions_section"
    FOREIGN KEY ("course_section_id") REFERENCES "course_sections"("id")
    ON UPDATE CASCADE ON DELETE RESTRICT,

  CONSTRAINT "fk_att_sessions_taken_by"
    FOREIGN KEY ("taken_by") REFERENCES "users"("id")
    ON UPDATE CASCADE ON DELETE SET NULL,

  -- RESTRICT aligns with chk_att_sessions_locked_meta (locked_by NOT NULL when LOCKED)
  CONSTRAINT "fk_att_sessions_locked_by"
    FOREIGN KEY ("locked_by") REFERENCES "users"("id")
    ON UPDATE CASCADE ON DELETE RESTRICT,

  CONSTRAINT "fk_att_sessions_cancelled_by"
    FOREIGN KEY ("cancelled_by") REFERENCES "users"("id")
    ON UPDATE CASCADE ON DELETE SET NULL,

  CONSTRAINT "fk_att_sessions_last_reopened_by"
    FOREIGN KEY ("last_reopened_by") REFERENCES "users"("id")
    ON UPDATE CASCADE ON DELETE SET NULL
);

-- Partial unique index: prevents duplicate active (OPEN/LOCKED) session slot
-- while preserving CANCELLED session audit history and allowing rescheduling.
CREATE UNIQUE INDEX IF NOT EXISTS "uq_att_sessions_active_slot"
  ON "attendance_sessions" ("course_section_id", "session_date", "session_number")
  WHERE "session_status" <> 'CANCELLED';

CREATE INDEX IF NOT EXISTS "idx_att_sessions_section_date"
  ON "attendance_sessions" ("course_section_id", "session_date");

CREATE INDEX IF NOT EXISTS "idx_att_sessions_status"
  ON "attendance_sessions" ("session_status");

CREATE INDEX IF NOT EXISTS "idx_att_sessions_date"
  ON "attendance_sessions" ("session_date");

-- ============================================================================
-- TABLE 2: attendance_records (Strict 3NF - NO course_section_id duplication)
-- ============================================================================

CREATE TABLE IF NOT EXISTS "attendance_records" (
  "id"                text PRIMARY KEY NOT NULL,
  "session_id"        text NOT NULL,
  "enrollment_id"     text NOT NULL,
  "attendance_status" text NOT NULL,
  "missed_periods"    integer NOT NULL DEFAULT 0,
  "late_minutes"      integer NOT NULL DEFAULT 0,
  "excuse_reason"     text NULL,
  "notes"             text NULL,
  "marked_by"         text NULL,
  "marked_at"         text NOT NULL,
  "created_by"        text NOT NULL,
  "updated_by"        text NOT NULL,
  "created_at"        text NOT NULL,
  "updated_at"        text NOT NULL,

  CONSTRAINT "uq_att_records_session_enrollment"
    UNIQUE ("session_id", "enrollment_id"),

  CONSTRAINT "chk_att_records_status"
    CHECK ("attendance_status" IN ('PRESENT', 'ABSENT', 'EXCUSED', 'LATE')),

  CONSTRAINT "chk_att_records_missed_range"
    CHECK ("missed_periods" >= 0 AND "missed_periods" <= 15),

  CONSTRAINT "chk_att_records_late_range"
    CHECK ("late_minutes" >= 0 AND "late_minutes" <= 300),

  -- Decision #4 strict status-metric consistency
  CONSTRAINT "chk_att_records_status_metrics"
    CHECK (
      ("attendance_status" = 'PRESENT' AND "missed_periods" = 0 AND "late_minutes" = 0)
      OR ("attendance_status" = 'ABSENT' AND "missed_periods" >= 1 AND "late_minutes" = 0)
      OR ("attendance_status" = 'EXCUSED' AND "missed_periods" >= 1 AND "late_minutes" = 0)
      OR ("attendance_status" = 'LATE' AND "late_minutes" >= 1)
    ),

  -- Decision #4 mandatory excuse_reason when EXCUSED
  CONSTRAINT "chk_att_records_excuse_required"
    CHECK (
      "attendance_status" <> 'EXCUSED'
      OR ("excuse_reason" IS NOT NULL AND LENGTH(BTRIM("excuse_reason")) >= 3)
    ),

  CONSTRAINT "fk_att_records_session"
    FOREIGN KEY ("session_id") REFERENCES "attendance_sessions"("id")
    ON UPDATE CASCADE ON DELETE RESTRICT,

  CONSTRAINT "fk_att_records_enrollment"
    FOREIGN KEY ("enrollment_id") REFERENCES "enrollments"("id")
    ON UPDATE CASCADE ON DELETE RESTRICT,

  CONSTRAINT "fk_att_records_marked_by"
    FOREIGN KEY ("marked_by") REFERENCES "users"("id")
    ON UPDATE CASCADE ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS "idx_att_records_enrollment"
  ON "attendance_records" ("enrollment_id");

CREATE INDEX IF NOT EXISTS "idx_att_records_session_status"
  ON "attendance_records" ("session_id", "attendance_status");

CREATE INDEX IF NOT EXISTS "idx_att_records_status"
  ON "attendance_records" ("attendance_status");
