-- ============================================================================
-- PHASE 3.4.1A: GRADES (3NF - 1:1 Extension of Enrollments)
-- Additive-only idempotent migration script for PostgreSQL.
-- Prerequisites: enrollments (15_enrollments.sql), users, audit_logs already exist.
-- Preserves legacy tables (diem, thi_lai_hoc_lai) untouched (Decision #1 & #4).
-- ============================================================================

CREATE TABLE IF NOT EXISTS "grades" (
  "id"                    text PRIMARY KEY NOT NULL,
  "enrollment_id"         text NOT NULL,
  "diem_chuyen_can"       double precision NULL,
  "diem_giua_ky"          double precision NULL,
  "diem_cuoi_ky"          double precision NULL,
  "weight_cc"             double precision NOT NULL DEFAULT 0.10,
  "weight_gk"             double precision NOT NULL DEFAULT 0.30,
  "weight_ck"             double precision NOT NULL DEFAULT 0.60,
  "diem_tong_ket_10"      double precision NULL,
  "diem_thang_4"          double precision NULL,
  "diem_chu"              text NULL,
  "is_datn"               boolean NOT NULL DEFAULT false,
  "exclude_from_gpa"      boolean NOT NULL DEFAULT false,
  "result_status"         text NOT NULL DEFAULT 'PENDING',
  "grade_status"          text NOT NULL DEFAULT 'DRAFT',
  "notes"                 text NULL,
  "entered_by"            text NULL,
  "submitted_by"          text NULL,
  "submitted_at"          text NULL,
  "finalized_by"          text NULL,
  "finalized_at"          text NULL,
  "amendment_count"       integer NOT NULL DEFAULT 0,
  "last_amended_by"       text NULL,
  "last_amended_at"       text NULL,
  "last_amendment_reason" text NULL,
  "created_by"            text NOT NULL,
  "updated_by"            text NOT NULL,
  "created_at"            text NOT NULL,
  "updated_at"            text NOT NULL,

  CONSTRAINT "uq_grades_enrollment_id"
    UNIQUE ("enrollment_id"),

  CONSTRAINT "chk_grades_cc_range"
    CHECK ("diem_chuyen_can" IS NULL OR ("diem_chuyen_can" >= 0 AND "diem_chuyen_can" <= 10)),

  CONSTRAINT "chk_grades_gk_range"
    CHECK ("diem_giua_ky" IS NULL OR ("diem_giua_ky" >= 0 AND "diem_giua_ky" <= 10)),

  CONSTRAINT "chk_grades_ck_range"
    CHECK ("diem_cuoi_ky" IS NULL OR ("diem_cuoi_ky" >= 0 AND "diem_cuoi_ky" <= 10)),

  CONSTRAINT "chk_grades_tk10_range"
    CHECK ("diem_tong_ket_10" IS NULL OR ("diem_tong_ket_10" >= 0 AND "diem_tong_ket_10" <= 10)),

  CONSTRAINT "chk_grades_thang4_values"
    CHECK ("diem_thang_4" IS NULL OR "diem_thang_4" IN (0.0, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0)),

  CONSTRAINT "chk_grades_letter_values"
    CHECK ("diem_chu" IS NULL OR "diem_chu" IN ('A', 'B+', 'B', 'C+', 'C', 'D+', 'D', 'F')),

  CONSTRAINT "chk_grades_weights_valid"
    CHECK (
      "weight_cc" >= 0 AND "weight_cc" <= 1
      AND "weight_gk" >= 0 AND "weight_gk" <= 1
      AND "weight_ck" >= 0 AND "weight_ck" <= 1
      AND ABS(("weight_cc" + "weight_gk" + "weight_ck") - 1.0) < 0.0001
    ),

  CONSTRAINT "chk_grades_status"
    CHECK ("grade_status" IN ('DRAFT', 'SUBMITTED', 'FINALIZED')),

  CONSTRAINT "chk_grades_result_status"
    CHECK ("result_status" IN ('PENDING', 'PASSED', 'FAILED')),

  CONSTRAINT "chk_grades_submitted_complete"
    CHECK (
      "grade_status" NOT IN ('SUBMITTED', 'FINALIZED')
      OR (
        "diem_chuyen_can" IS NOT NULL
        AND "diem_giua_ky" IS NOT NULL
        AND "diem_cuoi_ky" IS NOT NULL
        AND "diem_tong_ket_10" IS NOT NULL
        AND "diem_thang_4" IS NOT NULL
        AND "diem_chu" IS NOT NULL
        AND "result_status" IN ('PASSED', 'FAILED')
      )
    ),

  -- Recommendation #1: FINALIZED requires BOTH finalized_at AND finalized_by
  CONSTRAINT "chk_grades_finalized_meta"
    CHECK ("grade_status" <> 'FINALIZED' OR ("finalized_at" IS NOT NULL AND "finalized_by" IS NOT NULL)),

  CONSTRAINT "chk_grades_amendment_meta"
    CHECK (
      "amendment_count" >= 0
      AND (
        "amendment_count" = 0
        OR ("last_amended_at" IS NOT NULL AND "last_amendment_reason" IS NOT NULL)
      )
    ),

  CONSTRAINT "fk_grades_enrollment"
    FOREIGN KEY ("enrollment_id") REFERENCES "enrollments"("id")
    ON UPDATE CASCADE ON DELETE RESTRICT,

  CONSTRAINT "fk_grades_entered_by"
    FOREIGN KEY ("entered_by") REFERENCES "users"("id")
    ON UPDATE CASCADE ON DELETE SET NULL,

  CONSTRAINT "fk_grades_submitted_by"
    FOREIGN KEY ("submitted_by") REFERENCES "users"("id")
    ON UPDATE CASCADE ON DELETE SET NULL,

  -- RESTRICT aligns with chk_grades_finalized_meta (finalized_by NOT NULL when FINALIZED)
  CONSTRAINT "fk_grades_finalized_by"
    FOREIGN KEY ("finalized_by") REFERENCES "users"("id")
    ON UPDATE CASCADE ON DELETE RESTRICT,

  CONSTRAINT "fk_grades_last_amended_by"
    FOREIGN KEY ("last_amended_by") REFERENCES "users"("id")
    ON UPDATE CASCADE ON DELETE SET NULL
);

-- Operational workflow & GPA Engine indexes
CREATE INDEX IF NOT EXISTS "idx_grades_status"
  ON "grades" ("grade_status");

CREATE INDEX IF NOT EXISTS "idx_grades_result_status"
  ON "grades" ("result_status");

CREATE INDEX IF NOT EXISTS "idx_grades_finalized_at"
  ON "grades" ("finalized_at");

CREATE INDEX IF NOT EXISTS "idx_grades_gpa_eligible"
  ON "grades" ("enrollment_id")
  WHERE "grade_status" = 'FINALIZED' AND "exclude_from_gpa" = false;
