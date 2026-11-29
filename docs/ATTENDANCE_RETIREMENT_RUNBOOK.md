# SỔ TAY VẬN HÀNH NGỪNG HOẠT ĐỘNG ĐIỂM DANH CŨ (ATTENDANCE RETIREMENT RUNBOOK)

> **Chương trình:** Phase 3.6 — Attendance Migration Program (3.6.1 → 3.6.4)  
> **Nguồn chân lý chính thức (Official Source of Truth):** `attendance_sessions` + `attendance_records` (`/api/v2/attendance/*` & `/api/students/:maSV/attendance-summary`)  
> **Đối tượng áp dụng:** Quản trị viên hệ thống (ADMIN) & Quản trị cơ sở dữ liệu (DBA)

---

## 1. TỔNG QUAN VÒNG ĐỜI CHUYỂN ĐỔI (`ATTENDANCE_LEGACY_MODE`)

| Chế độ (`ATTENDANCE_LEGACY_MODE`) | Đọc `/api/attendance*` | Ghi/Xóa `/api/attendance*` | Bảng `diem_danh` | Mục đích |
|---|---|---|---|---|
| `LEGACY_PRIMARY` | `diem_danh` | Ghi `diem_danh` | Hoạt động | Chế độ dự phòng rollback khẩn cấp |
| `DUAL_READ_COMPAT` | 3NF + chưa backfill | Ghi `diem_danh` (chặn xóa bản ghi đã migrate) | Hoạt động | Chế độ chuyển tiếp song song trước Cutover |
| **`LEGACY_READ_ONLY`** *(Mặc định từ 3.6.4)* | **100% 3NF Projection** | **Chặn `410 Gone` + Audit** | **Đóng băng (Frozen)** | Cửa sổ theo dõi (Soak Window) & Archive |
| **`RETIRED`** *(Đích cuối)* | **Chặn `410 Gone` + Audit** | **Chặn `410 Gone` + Audit** | **Đóng băng (Frozen)** | Ngừng hoàn toàn API điểm danh cũ |

---

## 2. QUY TRÌNH THỰC THI TỪNG BƯỚC (STANDARD OPERATING PROCEDURE)

### Bước 0 — Kiểm tra tiền điều kiện (Pre-Flight Check)
Đăng nhập với tài khoản `ADMIN` và kiểm tra trạng thái tổng thể:

```bash
curl -s -H "Authorization: Bearer <ADMIN_TOKEN>" \
  http://localhost:3000/api/v2/attendance/migration/status

curl -s -H "Authorization: Bearer <ADMIN_TOKEN>" \
  http://localhost:3000/api/v2/attendance/migration/retirement-readiness
```

**Yêu cầu đạt trước khi đi tiếp:**
- `conflicts.open === 0`
- `unmigratedLegacyRows === 0`
- `Gate #1 (GATE_1_BACKFILL_PARITY) === "PASS"`

Nếu còn bản ghi chưa backfill, chạy:
1. `POST /api/v2/attendance/migration/dry-run`
2. `POST /api/v2/attendance/migration/execute`
3. Xử lý toàn bộ xung đột mở qua `PATCH /api/v2/attendance/migration/conflicts/:id`.

---

### Bước 1 — Triển khai `LEGACY_READ_ONLY` (Soak Window)
1. Thiết lập biến môi trường:
   ```env
   ATTENDANCE_LEGACY_MODE=LEGACY_READ_ONLY
   ATTENDANCE_LEGACY_SUNSET_DATE=2026-12-31T23:59:59Z
   ```
   *(Lưu ý: Từ Phase 3.6.4, giá trị mặc định khi không khai báo `ATTENDANCE_LEGACY_MODE` đã là `LEGACY_READ_ONLY`.)*
2. Khởi động lại server.
3. Xác nhận:
   - `GET /api/v2/attendance/migration/retirement-readiness` trả về `legacyMode: "LEGACY_READ_ONLY"`, `legacyFrozen: true`, `Gate #3 === "PASS"`.
   - Freeze Guard đã kích hoạt: các thao tác đổi tên SV / GV / Môn học không còn ghi đè lên `diem_danh`.

---

### Bước 2 — Theo dõi cửa sổ Soak Window (Zero Legacy Traffic Verification)
Trong suốt giai đoạn theo dõi (khuyến nghị tối thiểu 7 ngày vận hành thực tế trên Production):
- Kiểm tra định kỳ `GET /api/v2/attendance/migration/retirement-readiness` → mục `telemetry`:
  - `readHits === 0`
  - `blockedWriteHits === 0`
  - `syncTrainingPointsHits === 0`
- Nếu phát hiện bất kỳ `blockedWriteHits > 0` hoặc `readHits > 0`, tra cứu `audit_logs` (`action = 'LEGACY_ATTENDANCE_WRITE_BLOCKED'`) hoặc access log để xác định và nâng cấp client ngoài hệ thống sang `/api/v2/attendance/*`.

---

### Bước 3 — Lưu trữ bất biến bảng `diem_danh` (Archive-Before-Drop)
Chỉ thực hiện khi `readyForArchive === true` (`Gate #1 === PASS` và `legacyFrozen === true`):

```bash
curl -s -X POST \
  -H "Authorization: Bearer <ADMIN_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"reason":"Phase 3.6.4 official pre-retirement archive"}' \
  http://localhost:3000/api/v2/attendance/migration/archive
```

**Xác minh kết quả bắt buộc:**
- HTTP `200 OK`
- `data.checksumVerified === true`
- `data.archivedRowCount === data.sourceRowCount`
- `data.verifiedSha256 === data.datasetSha256`
- Lưu lại `archiveBatchId` và `datasetSha256` vào biên bản bàn giao.
- Kiểm tra lại `GET /api/v2/attendance/migration/retirement-readiness`:
  - `Gate #4 (GATE_4_ARCHIVE_VERIFIED) === "PASS"`
  - `Gate #5 (GATE_5_RUNBOOK_AND_SQL_READY) === "PASS"`
  - `readyForRetired === true`

---

### Bước 4 — Ngừng hoạt động toàn bộ Legacy Routes (`RETIRED`)
Khi tất cả 5 Gates đạt chuẩn (`readyForRetired === true`):

1. Cập nhật biến môi trường:
   ```env
   ATTENDANCE_LEGACY_MODE=RETIRED
   ATTENDANCE_LEGACY_SUNSET_DATE=
   ```
2. Khởi động lại server.
3. Kiểm tra xác minh sau khi chuyển chế độ:
   - Toàn bộ 8 tuyến cũ (`/api/attendance`, `/api/diemdanh`, `/api/attendance/:id`, `/api/diemdanh/:id`, `/api/attendance/sync-training-points`, `/api/diemdanh/sync-training-points`) đều trả về **`410 Gone`** với `code: "LEGACY_ATTENDANCE_RETIRED"` và header `Deprecation: true`, `Link: <successor>; rel="successor-version"`.
   - Người dùng chưa đăng nhập vẫn nhận `401 Unauthorized`; người dùng sai vai trò nhận `403 Forbidden` (không rò rỉ trạng thái migration).
   - Toàn bộ 16 endpoint `/api/v2/attendance/*` + `/api/students/:maSV/attendance-summary` + SSE `entity.attendance.synced` hoạt động bình thường 100%.

---

### Bước 5 — Xuất Báo Cáo Hoàn Tất Chương Trình Migration (Audit Artifact)
Xuất và lưu trữ hồ sơ tổng kết chính thức của Phase 3.6:

```bash
curl -s -H "Authorization: Bearer <ADMIN_TOKEN>" \
  http://localhost:3000/api/v2/attendance/migration/completion-report \
  > attendance_migration_completion_report.json
```

Xác nhận trong báo cáo:
- `programStatus === "RETIRED_AND_ARCHIVED"`
- Tất cả 5 gates ở trạng thái `PASS`
- `archiveSummary.checksumVerified === true`

---

## 3. THỦ TỤC ROLLBACK KHẨN CẤP (< 60 GIÂY)

Vì `diem_danh` được giữ nguyên vẹn và có bản sao lưu `diem_danh_archive_phase36`, việc rollback có thể thực hiện ngay lập tức mà **không mất bất kỳ dữ liệu nào**:

1. **Rollback từ `RETIRED` → `LEGACY_READ_ONLY`** (khôi phục quyền đọc projection 3NF qua route cũ cho client ngoài):
   ```env
   ATTENDANCE_LEGACY_MODE=LEGACY_READ_ONLY
   ```
   Khởi động lại server.
2. **Rollback khẩn cấp từ `LEGACY_READ_ONLY` → `DUAL_READ_COMPAT` hoặc `LEGACY_PRIMARY`** (chỉ dùng khi xảy ra sự cố nghiêm trọng từ hệ thống tích hợp ngoài):
   ```env
   ATTENDANCE_LEGACY_MODE=DUAL_READ_COMPAT
   ```
   Khởi động lại server. *(Lưu ý: nếu có phát sinh ghi mới vào `diem_danh`, cần chạy lại backfill + archive trước khi quay lại `RETIRED`.)*

---

## 4. XÓA BẢNG VẬT LÝ `diem_danh` (MANUAL-ONLY DBA ACTION)

> **CHÍNH SÁCH BẮT BUỘC (Decision #3A):** Hệ thống **KHÔNG** cung cấp API HTTP và **KHÔNG** tự động `DROP TABLE diem_danh` khi khởi động server.

Chỉ sau khi kết thúc hoàn toàn thời hạn lưu giữ kiểm toán (ví dụ 30–90 ngày ở chế độ `RETIRED` với 0 sự cố), DBA mới thực thi thủ công trên PostgreSQL:

1. Kiểm tra `GET /api/v2/attendance/migration/retirement-readiness` đảm bảo `readyForManualDrop === true`.
2. Tạo bản sao lưu toàn phần cơ sở dữ liệu (`pg_dump`).
3. Thực thi tệp SQL có khóa kiểm định tích hợp:
   ```bash
   psql "$DATABASE_URL" -f scripts/migration/20_attendance_legacy_drop_manual.sql
   ```
   Script sẽ tự động từ chối (`RAISE EXCEPTION`) nếu `diem_danh_archive_phase36` chưa tồn tại, thiếu số dòng, hoặc tồn tại bất kỳ `id` nào trong `diem_danh` chưa được sao lưu.
4. Nếu cần hoàn nguyên bảng archive trước khi drop, sử dụng:
   ```bash
   psql "$DATABASE_URL" -f scripts/migration/19_attendance_legacy_archive_rollback.sql
   ```
