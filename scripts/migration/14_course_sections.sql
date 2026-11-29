-- ============================================================================
-- PHASE 3.2.1B: COURSE SECTIONS (3NF - Option B)
-- Additive-only idempotent migration script for PostgreSQL.
-- Prerequisites: mon_hoc, hoc_ky, lop, users, audit_logs already exist.
-- ============================================================================

CREATE TABLE IF NOT EXISTS "course_sections" (
  "id"            text PRIMARY KEY NOT NULL,
  "section_code"  text NOT NULL,
  "section_name"  text NULL,
  "ma_mh"         text NOT NULL,
  "hoc_ky_id"     text NOT NULL,
  "lop_id"        text NULL,
  "lecturer_id"   text NULL,
  "section_type"  text NOT NULL DEFAULT 'REGULAR',
  "status"        text NOT NULL DEFAULT 'DRAFT',
  "max_capacity"  integer NOT NULL DEFAULT 60,
  "min_capacity"  integer NOT NULL DEFAULT 1,
  "start_date"    text NULL,
  "end_date"      text NULL,
  "notes"         text NULL,
  "created_by"    text NOT NULL,
  "updated_by"    text NOT NULL,
  "created_at"    text NOT NULL,
  "updated_at"    text NOT NULL,

  CONSTRAINT "uq_course_sections_hocky_code"
    UNIQUE ("hoc_ky_id", "section_code"),

  CONSTRAINT "chk_course_sections_type"
    CHECK ("section_type" IN ('REGULAR', 'RETAKE', 'IMPROVE')),

  CONSTRAINT "chk_course_sections_status"
    CHECK ("status" IN ('DRAFT', 'OPEN', 'ACTIVE', 'COMPLETED', 'CANCELLED')),

  CONSTRAINT "chk_course_sections_active_requires_lecturer"
    CHECK ("status" <> 'ACTIVE' OR "lecturer_id" IS NOT NULL),

  CONSTRAINT "chk_course_sections_capacity"
    CHECK ("max_capacity" > 0 AND "min_capacity" >= 0 AND "min_capacity" <= "max_capacity"),

  CONSTRAINT "chk_course_sections_dates"
    CHECK ("start_date" IS NULL OR "end_date" IS NULL OR "start_date" <= "end_date"),

  CONSTRAINT "fk_course_sections_mon_hoc"
    FOREIGN KEY ("ma_mh") REFERENCES "mon_hoc"("ma_mh")
    ON UPDATE CASCADE ON DELETE RESTRICT,

  CONSTRAINT "fk_course_sections_hoc_ky"
    FOREIGN KEY ("hoc_ky_id") REFERENCES "hoc_ky"("hoc_ky_id")
    ON UPDATE CASCADE ON DELETE RESTRICT,

  CONSTRAINT "fk_course_sections_lop"
    FOREIGN KEY ("lop_id") REFERENCES "lop"("lop_id")
    ON UPDATE CASCADE ON DELETE SET NULL,

  CONSTRAINT "fk_course_sections_lecturer"
    FOREIGN KEY ("lecturer_id") REFERENCES "users"("id")
    ON UPDATE CASCADE ON DELETE RESTRICT
);

-- Case/whitespace-normalized uniqueness guard per semester
CREATE UNIQUE INDEX IF NOT EXISTS "uq_course_sections_hocky_code_norm"
  ON "course_sections" ("hoc_ky_id", UPPER(TRIM("section_code")));

-- Query & filter performance indexes
CREATE INDEX IF NOT EXISTS "idx_course_sections_ma_mh"
  ON "course_sections" ("ma_mh");

CREATE INDEX IF NOT EXISTS "idx_course_sections_hoc_ky"
  ON "course_sections" ("hoc_ky_id");

CREATE INDEX IF NOT EXISTS "idx_course_sections_lop"
  ON "course_sections" ("lop_id");

CREATE INDEX IF NOT EXISTS "idx_course_sections_lecturer"
  ON "course_sections" ("lecturer_id");

CREATE INDEX IF NOT EXISTS "idx_course_sections_status"
  ON "course_sections" ("status");

CREATE INDEX IF NOT EXISTS "idx_course_sections_type"
  ON "course_sections" ("section_type");
