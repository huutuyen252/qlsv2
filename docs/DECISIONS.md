# ARCHITECTURE & GOVERNANCE DECISIONS — TDNU EDU

**Cập nhật lần cuối:** 2026-11-29  
**Trạng thái tổng thể:** Phase 3.6 Attendance Migration — `CLOSED`

---

## DEC-3.6-SOT — Attendance 3NF: Official Source Of Truth

- **Ngày chốt:** 2026-11-29
- **Trạng thái:** `APPROVED & ENFORCED`
- **Liên kết ADR:** `docs/adr/ADR-ATTENDANCE-MIGRATION.md` (`Status: COMPLETED`)
- **Quyết định:**
  - Bộ bảng 3NF **`attendance_sessions`** và **`attendance_records`** (truy cập qua **`/api/v2/attendance`**) chính thức là **Single Source Of Truth** duy nhất cho toàn bộ nghiệp vụ chuyên cần học vụ, đồng bộ điểm rèn luyện, báo cáo và phân tích học vụ (Phase 3.7+).
  - Bảng legacy **`diem_danh`** được đóng băng hoàn toàn, lưu trữ có xác minh toàn vẹn SHA-256 tại **`diem_danh_archive_phase36`** và ngừng phục vụ (`RETIRED`).
  - Nghiêm cấm tuyệt đối mô hình `dual-write`, `shadow source of truth` hoặc tái kích hoạt luồng ghi vào bảng `diem_danh` trong phát triển tính năng mới.

---

## DEC-3.6-01 — Chiến lược Migration-First, Cutover-Later, Retire-Last

- **Pha áp dụng:** Phase 3.6.1 → 3.6.4
- **Quyết định:**
  - Tách biệt hoàn toàn 4 giai đoạn: Backfill Strict (3.6.1) → Compatibility Bridge (3.6.2) → Frontend Cutover (3.6.3) → Archive & Retirement (3.6.4).
  - Không tạo bản ghi tổng hợp/ảo (`synthetic course_sections` hoặc `synthetic enrollments`) khi backfill; mọi xung đột dữ liệu được ghi nhận vào `migration_conflict_log` để quản trị viên xử lý tường minh.

---

## DEC-3.6-02 — Quản trị vòng đời Legacy qua biến môi trường (`LEGACY_READ_ONLY` mặc định)

- **Pha áp dụng:** Phase 3.6.2 & Phase 3.6.4 (Decision #1A)
- **Quyết định:**
  - Chế độ vận hành legacy được điều khiển hoàn toàn bằng `ATTENDANCE_LEGACY_MODE` (`LEGACY_PRIMARY` | `DUAL_READ_COMPAT` | `LEGACY_READ_ONLY` | `RETIRED`).
  - Sau khi Frontend đạt 100% Cutover (Phase 3.6.3), giá trị mặc định khi biến môi trường không được cấu hình hoặc không hợp lệ là **`LEGACY_READ_ONLY`**.
  - Các chế độ `DUAL_READ_COMPAT` và `LEGACY_PRIMARY` được duy trì như cơ chế rollback tức thời (< 60 giây) theo Runbook.

---

## DEC-3.6-03 — Freeze Guard bảo vệ toàn vẹn bản lưu trữ `diem_danh`

- **Pha áp dụng:** Phase 3.6.4 (Decision #2A)
- **Quyết định:**
  - Khi `ATTENDANCE_LEGACY_MODE` ở `LEGACY_READ_ONLY` hoặc `RETIRED`, hàm `isLegacyAttendanceFrozen()` ngăn toàn bộ các luồng đồng bộ chéo (`syncStudentAcrossTables`, `syncStaffNameAcrossTables`, `syncSubjectAcrossTables`, `deleteStudentCascadeCore`) sửa đổi hoặc xóa dữ liệu trong bảng `diem_danh`.
  - Đảm bảo checksum SHA-256 cấp dòng (`row_sha256`) và cấp tập dữ liệu (`datasetSha256`) giữa `diem_danh` và `diem_danh_archive_phase36` luôn bất biến.

---

## DEC-3.6-04 — Archive-Before-Drop & Manual-Only DBA Drop

- **Pha áp dụng:** Phase 3.6.4 (Decision #3A)
- **Quyết định:**
  - Không có HTTP API xóa bảng `diem_danh`, không tự động `DROP TABLE` khi khởi động máy chủ.
  - Việc xóa vật lý bảng `diem_danh` chỉ được phép thực hiện thủ công bởi DBA thông qua `scripts/migration/20_attendance_legacy_drop_manual.sql`, với khối kiểm tra bắt buộc tồn tại `diem_danh_archive_phase36`, khớp tổng số dòng và `0` bản ghi thiếu ID.

---

## DEC-3.6-05 — Legacy Traffic Telemetry In-Memory & Security Order `401 -> 403 -> 410`

- **Pha áp dụng:** Phase 3.6.4 (Decision #4A)
- **Quyết định:**
  - Lưu lượng gọi vào 8 route legacy được thống kê in-memory (`readHits`, `writeHits`, `blockedWriteHits`, `retiredHits`, `syncTrainingPointsHits`) kết hợp ghi `audit_logs`, không tạo bảng DB phụ trợ.
  - Mọi route ở trạng thái `RETIRED` phải giữ đúng chuỗi kiểm soát truy cập: **`401 Unauthorized` → `403 Forbidden` → `410 Gone`**.
