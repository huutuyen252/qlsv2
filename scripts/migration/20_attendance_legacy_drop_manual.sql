-- ============================================================================
-- PHASE 3.6.4: MANUAL-ONLY DBA LEGACY TABLE DROP (GUARDED)
--
-- WARNING:
--   * THIS SCRIPT IS STRICTLY MANUAL-ONLY (DBA ACTION).
--   * NEVER AUTO-EXECUTED ON SERVER BOOT OR VIA ANY HTTP API ENDPOINT.
--   * Execute ONLY after:
--       1. ATTENDANCE_LEGACY_MODE=RETIRED has been active across retention window
--       2. GET /api/v2/attendance/migration/retirement-readiness reports
--          readyForManualDrop = true (all 5 Retirement Gates PASS)
--       3. Full database backup has been verified outside this instance
-- ============================================================================

DO $$
DECLARE
  v_legacy_exists boolean;
  v_archive_exists boolean;
  v_legacy_count bigint;
  v_archive_count bigint;
  v_missing_count bigint;
BEGIN
  SELECT EXISTS (
    SELECT 1
      FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_name = 'diem_danh'
  ) INTO v_legacy_exists;

  IF NOT v_legacy_exists THEN
    RAISE NOTICE '[Phase 3.6.4] Bảng diem_danh không còn tồn tại. Bỏ qua thao tác DROP.';
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_name = 'diem_danh_archive_phase36'
  ) INTO v_archive_exists;

  IF NOT v_archive_exists THEN
    RAISE EXCEPTION '[Phase 3.6.4 GUARD] TỪ CHỐI DROP diem_danh: Bảng lưu trữ diem_danh_archive_phase36 chưa tồn tại. Bắt buộc Archive trước khi Drop (Archive-Before-Drop)!';
  END IF;

  EXECUTE 'SELECT COUNT(*) FROM "diem_danh"' INTO v_legacy_count;
  EXECUTE 'SELECT COUNT(*) FROM "diem_danh_archive_phase36"' INTO v_archive_count;

  IF v_archive_count < v_legacy_count THEN
    RAISE EXCEPTION '[Phase 3.6.4 GUARD] TỪ CHỐI DROP diem_danh: Số dòng archive (%) nhỏ hơn số dòng nguồn (%).',
      v_archive_count, v_legacy_count;
  END IF;

  EXECUTE '
    SELECT COUNT(*)
      FROM "diem_danh" src
      LEFT JOIN "diem_danh_archive_phase36" arch ON arch."id" = src."id"
     WHERE arch."id" IS NULL
  ' INTO v_missing_count;

  IF v_missing_count > 0 THEN
    RAISE EXCEPTION '[Phase 3.6.4 GUARD] TỪ CHỐI DROP diem_danh: Phát hiện % bản ghi trong diem_danh chưa có trong diem_danh_archive_phase36.',
      v_missing_count;
  END IF;

  RAISE NOTICE '[Phase 3.6.4 GUARD] Xác minh Archive-Before-Drop PASS (legacy=%, archive=%, missing=0). Tiến hành DROP TABLE diem_danh...',
    v_legacy_count, v_archive_count;

  EXECUTE 'DROP TABLE "diem_danh"';

  RAISE NOTICE '[Phase 3.6.4] Đã DROP TABLE diem_danh thành công. Bản sao lưu bất biến vẫn được giữ tại diem_danh_archive_phase36.';
END $$;
