# ROADMAP — TDNU EDU 3NF Academic Architecture Program

**Cập nhật lần cuối:** 2026-11-29  
**Kiến trúc lõi chính thức:** `course_sections -> enrollments -> attendance -> grades -> gpaEngine`

---

## Tổng quan lộ trình các pha

| Pha | Tên chương trình | Trạng thái | Kết quả kiểm định |
|-----|------------------|------------|-------------------|
| **Phase 3.2** | Course Sections (3NF) | ✅ COMPLETED | Approved & Closed |
| **Phase 3.3** | Enrollments (3NF) | ✅ COMPLETED | Approved & Closed |
| **Phase 3.4** | Grades & GPA Engine (3NF) | ✅ COMPLETED | Approved & Closed |
| **Phase 3.5** | Attendance 3NF Refactor | ✅ COMPLETED | Approved & Closed (0 P0, 0 Breaking) |
| **Phase 3.6** | **3.6 Attendance Migration** | ✅ **COMPLETED** | **Approved & Closed (0 P0, 0 Warning, 0 Breaking)** |
| **Phase 3.7** | Academic Analytics | ⏳ NEXT AUTHORIZED | Ready for Design Review |

---

## Chi tiết chương trình Phase 3.6 — Attendance Migration (✅ COMPLETED)

| Pha con | Phạm vi | Trạng thái | Thành quả chính |
|---------|---------|------------|-----------------|
| **3.6.1** | Migration Framework | ✅ COMPLETED | Strict Backfill Engine 5 bước, Conflict Framework, Idempotency, Batch Rollback, Parity Validation, Admin RBAC |
| **3.6.2** | Legacy Compatibility Layer | ✅ COMPLETED | ENV-driven `ATTENDANCE_LEGACY_MODE`, Legacy Projection Service, Deprecation/Sunset headers, Cutover Visibility |
| **3.6.3** | Frontend Cutover | ✅ COMPLETED | 100% Frontend chuyển sang `/api/v2/attendance`, Schedule → CourseSection Auto-Resolve + Fallback, Zero legacy reads/writes |
| **3.6.4** | Legacy Attendance Retirement | ✅ COMPLETED | Default `LEGACY_READ_ONLY`, Freeze Guard, SHA-256 Archive-Before-Drop, 5 Retirement Gates, Telemetry, 8/8 `410 Gone` (`401 -> 403 -> 410`), Completion Report, Manual-Only DBA Drop SQL & Runbook |

---

## Chương trình tiếp theo: Phase 3.7 — Academic Analytics (⏳ NEXT AUTHORIZED)

### Mục tiêu dự kiến
1. **Attendance Analytics & Trend Engine:** Phân tích tỷ lệ chuyên cần theo lớp học phần, môn học, học kỳ và chuỗi thời gian từ `attendance_sessions` & `attendance_records`.
2. **Risk Students & Early Warning:** Cảnh báo sớm sinh viên có nguy cơ cấm thi / giảm điểm rèn luyện / tụt GPA dựa trên dữ liệu 3NF hợp nhất.
3. **Academic Dashboard:** Bảng điều khiển phân tích học vụ theo phân quyền vai trò (Admin / Khoa / Giảng viên).
4. **Dean Reports & Faculty Reports:** Báo cáo tổng hợp cấp Ban Giám hiệu và cấp Khoa.
5. **Program Health Metrics:** Chỉ số sức khỏe chương trình đào tạo và tỷ lệ hoàn thành học phần.
