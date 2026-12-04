# Entity Relationship Diagram (ER Diagram)

This diagram reflects the **live Cloud SQL PostgreSQL schema (43 tables, 25 foreign keys)** and distinguishes between tables actively wired in the current workspace codebase vs. normalized v2 tables currently present in Cloud SQL only.

```mermaid
erDiagram
    USERS ||--o{ COURSE_SECTIONS : "teaches (lecturer_id)"
    USERS ||--o{ ENROLLMENTS : "enrolls / drops"
    USERS ||--o{ GRADES : "enters / submits / finalizes"
    USERS ||--o{ ATTENDANCE_SESSIONS : "takes / locks / cancels"
    USERS ||--o{ ATTENDANCE_RECORDS : "marks"

    NAM_HOC ||--o{ HOC_KY : "contains"
    HOC_KY ||--o{ COURSE_SECTIONS : "schedules"
    MON_HOC ||--o{ COURSE_SECTIONS : "instantiates"
    LOP ||--o{ COURSE_SECTIONS : "assigns"
    LOP ||--o{ SINH_VIEN : "groups (logical lop_id)"

    SINH_VIEN ||--o{ ENROLLMENTS : "enrolls in"
    COURSE_SECTIONS ||--o{ ENROLLMENTS : "has"
    ENROLLMENTS ||--o| ENROLLMENTS : "retake (previous_enrollment_id)"
    ENROLLMENTS ||--o| GRADES : "graded by (1:1 unique)"
    COURSE_SECTIONS ||--o{ ATTENDANCE_SESSIONS : "holds"
    ATTENDANCE_SESSIONS ||--o{ ATTENDANCE_RECORDS : "records"
    ENROLLMENTS ||--o{ ATTENDANCE_RECORDS : "tracks"

    SINH_VIEN ||--o{ DIEM : "legacy grades (logical ma_sv)"
    SINH_VIEN ||--o{ DIEM_DANH : "legacy attendance (logical ma_sv)"
    SINH_VIEN ||--o{ REN_LUYEN : "training points (logical ma_sv)"
    SINH_VIEN ||--o{ THI_LAI_HOC_LAI : "retake requests (logical ma_sv)"

    SINH_VIEN ||--o{ STUDENT_ADDRESSES : "addresses"
    SINH_VIEN ||--o| STUDENT_DEMOGRAPHICS : "demographics"
    SINH_VIEN ||--o| STUDENT_FAMILY_PROFILES : "family profile (1:1)"
    SINH_VIEN ||--o{ STUDENT_FAMILY_MEMBERS : "family members"
    STUDENT_FAMILY_MEMBERS ||--o{ FAMILY_MEMBER_CONTACTS : "contacts"
    SINH_VIEN ||--o{ STUDENT_ORGANIZATION_MEMBERSHIPS : "memberships"
    SINH_VIEN ||--o{ STUDENT_CUSTOM_FIELD_VALUES : "custom values"

    ACADEMIC_INTERVENTIONS ||--o{ ACADEMIC_INTERVENTION_NOTES : "notes"
    ACADEMIC_INTERVENTIONS ||--o{ ACADEMIC_INTERVENTION_AUDIT_LOGS : "audit trail"
    ACADEMIC_COMMUNICATIONS ||--o{ ACADEMIC_COMMUNICATION_AUDIT_LOGS : "audit trail"
```

## Referential Integrity Summary (Observed in Cloud SQL)
- **Physical Foreign Keys (`25`):** Enforced on `course_sections`, `enrollments`, `grades`, `attendance_sessions`, `attendance_records`, `academic_intervention_notes`, `academic_intervention_audit_logs`, and `academic_communication_audit_logs`.
- **Logical References:** Legacy v1 tables (`diem`, `diem_danh`, `ren_luyen`, `thi_lai_hoc_lai`, `thoi_khoa_bieu`) and student profile expansion tables join on `ma_sv`, `ma_mh`, `hoc_ky`, `nam_hoc`, and `lop_id` at the application repository layer.
- **Orphan Record Count (Live SQL Verification):** `0` orphans across `enrollments`, `grades`, and `attendance_records`.
