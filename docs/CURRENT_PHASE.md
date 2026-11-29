# CURRENT PHASE — TDNU EDU Academic Management System

**Cập nhật lần cuối:** 2026-11-29  
**Trạng thái hiện tại:** `3.6 CLOSED`  
**Chương trình vừa hoàn tất:** `PHASE_3_6_ATTENDANCE_MIGRATION` (**APPROVED & CLOSED — COMPLETED**)  
**Chương trình tiếp theo được ủy quyền:** `PHASE 3.7 — ACADEMIC ANALYTICS` (**READY FOR DESIGN REVIEW**)

---

## 1. Trạng thái hệ thống hiện hành

| Hạng mục | Trạng thái | Ghi chú |
|----------|------------|---------|
| **Phase 3.6 Attendance Migration Program** | `CLOSED` | 4/4 pha con (3.6.1 → 3.6.4) đạt PASS, 0 P0 blockers, 0 warnings, 0 breaking changes |
| **Attendance V2 (3NF)** | `PRODUCTION READY` | Nguồn dữ liệu chính thức duy nhất (`attendance_sessions`, `attendance_records`) |
| **Legacy Attendance (`diem_danh`)** | `RETIRED & ARCHIVED` | Đóng băng dữ liệu, lưu trữ xác minh SHA-256 (`diem_danh_archive_phase36`), 8/8 route cũ trả `410 Gone` ở chế độ `RETIRED` |
| **Kiến trúc chuẩn hóa mục tiêu** | `ACTIVE` | `course_sections -> enrollments -> attendance -> grades -> gpaEngine` |
| **Phase 3.7 Academic Analytics** | `READY` | Chờ khởi động bước **Phase 3.7 Design Review** trước khi triển khai |

---

## 2. Chuỗi pha đã đóng chính thức

- **Phase 3.2 — Course Sections (3NF):** `CLOSED`
- **Phase 3.3 — Enrollments (3NF):** `CLOSED`
- **Phase 3.4 — Grades & GPA Engine (3NF):** `CLOSED`
- **Phase 3.5 — Attendance 3NF Refactor:** `CLOSED`
- **Phase 3.6 — Attendance Migration Program:** `CLOSED`
  - `3.6.1` Migration Framework: `APPROVED & CLOSED`
  - `3.6.2` Legacy Compatibility Layer: `APPROVED & CLOSED`
  - `3.6.3` Frontend Cutover: `APPROVED & CLOSED`
  - `3.6.4` Legacy Attendance Retirement: `APPROVED & CLOSED`

---

## 3. Phạm vi dự kiến cho Phase 3.7 — Academic Analytics

- Attendance Analytics & Attendance Trend Engine
- Risk Students & Early Warning System
- Academic Dashboard
- Dean Reports & Faculty Reports
- Program Health Metrics

> **Quy tắc vận hành:** Mọi thay đổi cho Phase 3.7 phải bắt đầu bằng tài liệu **Phase 3.7 Design Review** và được phê duyệt chính thức trước khi viết mã nguồn.
