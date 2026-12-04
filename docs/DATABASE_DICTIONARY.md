# Database Dictionary

**Engine:** Cloud SQL for PostgreSQL `18.6` (`triple-network-nxctm:asia-southeast1:ai-studio-248afdcb`)  
**Live Object Totals (Verified via SQL):** `43` tables · `25` foreign keys · `38` CHECK constraints · `100` indexes · `0` views  
**Workspace ORM Definitions (`src/db/schema.ts`):** `43` tables (`0` missing tables, `0` column mismatches — 100% reconciled with live Cloud SQL)

---

## 1. Core Academic & Platform Tables (Defined in `src/db/schema.ts` & Present in Cloud SQL)

| Table | Primary Key | Key Columns & Constraints | Live Rows | Purpose |
|---|---|---|---|---|
| `users` | `id` | `username` (UNIQUE), `role`, `password` (bcrypt), `student_code`, `faculty`, `status`, `permissions` (jsonb) | 8 | Portal accounts & RBAC permissions |
| `sinh_vien` | `ma_sv` | `ho_ten`, `ngay_sinh`, `gioi_tinh`, `lop`, `lop_id`, `khoa`, `email`, `trang_thai`, `ho_so_files` (jsonb) | 5 | Master student records |
| `mon_hoc` | `ma_mh` | `ten_mh`, `so_tin_chi`, `khoa_phu_trach`, `loai_mon`, `le_phi_thi_lai`, `le_phi_hoc_lai` | 0 | Subject catalog |
| `nam_hoc` | `nam_hoc_id` | `ten_nam_hoc` | 0 | Academic years |
| `hoc_ky` | `hoc_ky_id` | `ten_hoc_ky`, `nam_hoc_id`, `ngay_bat_dau`, `ngay_ket_thuc` | 0 | Semesters |
| `lop` | `lop_id` | `ten_lop`, `khoa`, `nam_nhap_hoc` | 0 | Administrative classes |
| `diem` | `id` | `ma_sv`, `ma_mh`, `hoc_ky`, `nam_hoc`, `diem_chuyen_can`, `diem_giua_ky`, `diem_cuoi_ky`, `diem_tong_ket_10`, `diem_thang_4`, `diem_chu` | 0 | Legacy academic grades |
| `ren_luyen` | `id` | `ma_sv`, `thang`, `nam`, `diem_rl`, `xep_loai`, `nguoi_danh_gia`, `ngay_danh_gia` | 0 | Monthly training point summaries |
| `thoi_khoa_bieu` | `id` | `ma_sv`, `ma_mh`, `lop`, `hoc_ky`, `nam_hoc`, `lich_hoc` (jsonb), `phong_hoc`, `giang_vien` | 0 | Class timetable entries |
| `thi_lai_hoc_lai` | `id` | `ma_sv`, `ma_mh`, `loai_dang_ky`, `lan_thi`, `phi_diem`, `trang_thai`, `ket_qua` | 0 | Retake / re-study requests |
| `diem_danh` | `id` | `ma_sv`, `ma_mh`, `lop`, `ngay`, `so_tiet_nghi`, `co_phep`, `nguoi_diem_danh` | 0 | Legacy attendance records |
| `thong_bao_kiem_tra` | `id` | `ma_mh`, `loai`, `tieu_de`, `noi_dung`, `ngay_kiem_tra`, `giang_vien_tao` | 0 | Exam & quiz notices |
| `nghi_le` | `id` | `ten_ngay_le`, `ngay_bat_dau`, `ngay_ket_thuc`, `nam_hoc` | 0 | Institutional holidays |
| `audit_logs` | `id` | `timestamp`, `user`, `role`, `actor_user_id`, `action`, `target`, `details`, `status`, `ip` | 71 | Append-only operational audit trail |
| `id_mapping` | `id` | `entity_type`, `source_table`, `source_id`, `canonical_table`, `canonical_id`, `migration_status` | 0 | Expand-and-contract migration ID map |
| `migration_conflict_log` | `id` | `migration_batch`, `table_name`, `record_id`, `column_name`, `conflict_type`, `resolution_status`, `resolved_by`, `resolved_at`, `resolution_note` | 0 | Migration reconciliation conflicts |

## 2. Student Profile Expansion Tables (Defined in `src/db/schema.ts` & Present in Cloud SQL)

| Table | Key Unique / Purpose |
|---|---|
| `administrative_units` | 2-tier province/commune catalog (`PROVINCE`, `COMMUNE`) |
| `administrative_unit_history` | Merge & rename lineage history for administrative units |
| `ethnicities` | `name` UNIQUE, `official_code` UNIQUE — standardized ethnicity catalog |
| `religions` | `name` UNIQUE, `official_code` UNIQUE — standardized religion catalog |
| `relationship_types` | `code` UNIQUE — family relationship types (`FATHER`, `MOTHER`, `GUARDIAN`, etc.) |
| `organizations` | `code` UNIQUE, `name` UNIQUE — youth union / party / club organizations |
| `student_addresses` | Student permanent/temporary/contact addresses linked to administrative units |
| `student_demographics` | Ethnicity, religion, and verification metadata (`ma_sv` PK) |
| `student_family_profiles` | `ma_sv` UNIQUE — household background profile |
| `student_family_members` | Parents / guardians / siblings per student |
| `family_member_contacts` | Contact channels for family members |
| `student_organization_memberships` | Student memberships, join dates, and roles in organizations |
| `custom_field_definitions` | `field_key` UNIQUE — configurable student metadata fields |
| `custom_field_options` | Selectable options for custom fields |
| `student_custom_field_values` | Per-student custom field values |
| `saved_filter_presets` | Saved student list-builder filter presets |

## 3. Normalized Academic Operations, Configuration, Interventions & Communications Tables (Reconciled in `src/db/schema.ts`)

| Table | Live Rows | Foreign Keys & Indexes Verified in Cloud SQL & `src/db/schema.ts` |
|---|---|---|
| `system_config` | 1 | `config_key` PK, `config_json` (jsonb), `version`, `updated_by`, `updated_at` |
| `course_sections` | 0 | FKs: `hoc_ky_id -> hoc_ky`, `lecturer_id -> users`, `lop_id -> lop`, `ma_mh -> mon_hoc`; UNIQUE `(hoc_ky_id, section_code)` |
| `enrollments` | 0 | FKs: `course_section_id -> course_sections`, `ma_sv -> sinh_vien`, `enrolled_by/dropped_by -> users`, `previous_enrollment_id -> enrollments`; Partial UNIQUE active `(course_section_id, ma_sv)` |
| `grades` | 0 | FKs: `enrollment_id -> enrollments` (UNIQUE), `entered_by/submitted_by/finalized_by/last_amended_by -> users`; Partial GPA index `idx_grades_gpa_eligible` |
| `attendance_sessions` | 0 | FKs: `course_section_id -> course_sections`, `taken_by/locked_by/last_reopened_by/cancelled_by -> users`; Partial UNIQUE active slot `(course_section_id, session_date, session_number)` |
| `attendance_records` | 0 | FKs: `session_id -> attendance_sessions`, `enrollment_id -> enrollments`, `marked_by -> users`; UNIQUE `(session_id, enrollment_id)` |
| `academic_interventions` | 0 | `intervention_code` UNIQUE; 8 operational indexes (`ma_sv`, `faculty_key`, `status`, `evaluation_fingerprint`, advisor/lecturer) |
| `academic_intervention_notes` | 0 | FK: `intervention_id -> academic_interventions(id)` (`ON DELETE CASCADE`) |
| `academic_intervention_audit_logs` | 0 | FK: `intervention_id -> academic_interventions(id)` (`ON DELETE CASCADE`) |
| `academic_communications` | 0 | `notification_code` UNIQUE; 9 operational indexes (`ma_sv`, `faculty_key`, `delivery_status`, `recipient_user_id`, `linked_intervention_id`) |
| `academic_communication_audit_logs` | 0 | FK: `notification_id -> academic_communications(notification_id)` (`ON DELETE RESTRICT`) |
