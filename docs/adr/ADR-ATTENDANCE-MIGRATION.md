# ADR-ATTENDANCE-MIGRATION: Chuyển đổi hệ thống điểm danh sang mô hình 3NF & ngừng bảng Legacy `diem_danh`

- **ADR ID:** `ADR-ATTENDANCE-MIGRATION`
- **Status:** `COMPLETED`
- **Date Opened:** Phase 3.6.1 Design Review
- **Date Completed:** 2026-11-29 (Phase 3.6.4 Stabilization Review — APPROVED & CLOSED)
- **Scope:** `diem_danh` → `attendance_sessions` & `attendance_records` (`/api/v2/attendance`)

---

## 1. Bối cảnh (Context)

Trước Phase 3.6, hệ thống điểm danh vận hành trên bảng phẳng legacy `diem_danh` và các endpoint `/api/attendance`, `/api/diemdanh`, thiếu liên kết tham chiếu chặt chẽ với mô hình học vụ 3NF (`course_sections` → `enrollments`). Điều này gây khó khăn cho kiểm toán học vụ, đồng bộ điểm rèn luyện chính xác và xây dựng hệ thống phân tích học vụ (Academic Analytics).

Sau khi hoàn thành cấu trúc nền tảng 3NF ở Phase 3.5, chương trình Phase 3.6 cần di chuyển dữ liệu lịch sử, chuyển đổi toàn bộ Frontend và ngừng hoạt động hệ thống cũ mà **không gây downtime, không mất dữ liệu, không tạo dual-write và không sinh split-brain**.

---

## 2. Quyết định kiến trúc (Decision)

Thực thi chiến lược **Migration-First · Cutover-Later · Retire-Last** qua 4 pha độc lập:

1. **Phase 3.6.1 — Strict Migration Framework:**
   - Xây dựng Backfill Engine 5 bước với kiểm tra idempotency, đối chiếu tham chiếu chặt (`course_sections` + `enrollments`), không tự sinh dữ liệu ảo (`0 synthetic records`), ghi nhận xung đột tường minh vào `migration_conflict_log`, hỗ trợ rollback theo batch và kiểm định parity.
2. **Phase 3.6.2 — Legacy Compatibility Layer:**
   - Điều khiển vòng đời legacy qua biến môi trường `ATTENDANCE_LEGACY_MODE` (`LEGACY_PRIMARY`, `DUAL_READ_COMPAT`, `LEGACY_READ_ONLY`, `RETIRED`) và `ATTENDANCE_LEGACY_SUNSET_DATE`.
   - Cung cấp Legacy Projection read-only từ 3NF cùng các HTTP header tiêu chuẩn (`Deprecation`, `Sunset`, `Link` successor).
3. **Phase 3.6.3 — Frontend Cutover:**
   - Chuyển đổi 100% luồng đọc/ghi điểm danh trên giao diện sang `/api/v2/attendance` với cơ chế Auto-Resolve Schedule → CourseSection kèm Dropdown Fallback, chấm dứt hoàn toàn việc Frontend gọi API legacy.
4. **Phase 3.6.4 — Legacy Retirement & Archive-Before-Drop:**
   - Đặt mặc định `ATTENDANCE_LEGACY_MODE=LEGACY_READ_ONLY`, áp dụng **Freeze Guard** ngăn mọi thao tác sync/cascade sửa bảng `diem_danh`.
   - Thực thi lưu trữ idempotent sang `diem_danh_archive_phase36` kèm xác minh SHA-256 cấp dòng (`row_sha256`) và cấp tập dữ liệu (`datasetSha256`).
   - Áp dụng 5 Retirement Gates, Legacy Traffic Telemetry in-memory, tắt toàn bộ 8 route cũ bằng `410 Gone` sau `401 -> 403` ở chế độ `RETIRED`, xuất Completion Report và tách việc xóa bảng vật lý sang script DBA thủ công (`scripts/migration/20_attendance_legacy_drop_manual.sql`).

---

## 3. Hệ quả & Trạng thái sau hoàn tất (Consequences)

### Đạt được
- **Single Source Of Truth:** `attendance_sessions` và `attendance_records` là nguồn sự thật duy nhất cho toàn bộ nghiệp vụ chuyên cần và làm nền tảng trực tiếp cho **Phase 3.7 Academic Analytics**.
- **Zero Dual-Write & Zero Split-Brain:** Không có thời điểm nào tồn tại ghi song song hai nguồn sự thật.
- **Recoverability, Traceability & Auditability:** Toàn bộ dữ liệu lịch sử được lưu trữ bất biến có đối chiếu SHA-256, đầy đủ nhật ký `id_mapping`, `audit_logs` và Runbook rollback < 60 giây.
- **Zero Breaking Changes:** Bảo toàn tương thích xuyên suốt quá trình chuyển đổi, bảo vệ chuẩn bảo mật `401 -> 403 -> 410` trên toàn bộ route cũ.

### Ràng buộc vận hành lâu dài
- Mọi tính năng mới từ Phase 3.7 trở đi chỉ được phép đọc/ghi thông qua `attendance_sessions`, `attendance_records` và `/api/v2/attendance`.
- Việc chạy `scripts/migration/20_attendance_legacy_drop_manual.sql` chỉ được DBA thực hiện thủ công sau khi kết thúc thời hạn lưu giữ theo `docs/ATTENDANCE_RETIREMENT_RUNBOOK.md`.
