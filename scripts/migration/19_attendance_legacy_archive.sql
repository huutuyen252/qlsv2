-- ============================================================================
-- PHASE 3.6.4: LEGACY ATTENDANCE ARCHIVE TABLE (ARCHIVE-BEFORE-DROP)
-- Idempotent DDL for `diem_danh_archive_phase36`.
-- Preserves 100% of legacy `diem_danh` columns plus immutable archive metadata
-- and per-row SHA-256 integrity hash. NEVER drops or mutates `diem_danh`.
-- ============================================================================

CREATE TABLE IF NOT EXISTS "diem_danh_archive_phase36" (
  "id" text PRIMARY KEY NOT NULL,
  "ma_sv" text NOT NULL,
  "ho_ten_sv" text,
  "ma_mh" text NOT NULL,
  "ten_mh" text,
  "lop" text,
  "ngay" text NOT NULL,
  "so_tiet_nghi" integer DEFAULT 1 NOT NULL,
  "co_phep" boolean DEFAULT false NOT NULL,
  "ghi_chu" text,
  "nguoi_diem_danh" text,
  "created_at" text,
  "archive_batch_id" text NOT NULL,
  "archived_at" text NOT NULL,
  "archived_by" text NOT NULL,
  "row_sha256" text NOT NULL
);

CREATE INDEX IF NOT EXISTS "idx_dd_arch36_sv_mh_ngay"
  ON "diem_danh_archive_phase36" ("ma_sv", "ma_mh", "ngay");

CREATE INDEX IF NOT EXISTS "idx_dd_arch36_batch"
  ON "diem_danh_archive_phase36" ("archive_batch_id");

CREATE INDEX IF NOT EXISTS "idx_dd_arch36_archived_at"
  ON "diem_danh_archive_phase36" ("archived_at");
