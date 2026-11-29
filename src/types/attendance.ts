import type {
  CourseSectionStatus,
  CourseSectionType,
  EnrollmentRegistrationType,
  EnrollmentStatus,
  UserRole,
} from './index';

/**
 * Approved Attendance student statuses (Decision #4):
 * - PRESENT: missedPeriods = 0, lateMinutes = 0
 * - ABSENT:  missedPeriods >= 1 (<= session.periodsCount), lateMinutes = 0
 * - EXCUSED: missedPeriods >= 1 (<= session.periodsCount), lateMinutes = 0, mandatory excuseReason (3..500 chars)
 * - LATE:    lateMinutes >= 1 (1..300), missedPeriods in [0, session.periodsCount - 1]
 */
export const ATTENDANCE_STATUSES = ['PRESENT', 'ABSENT', 'EXCUSED', 'LATE'] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

/**
 * Approved Attendance Session lifecycle statuses (Decision #3):
 * - OPEN: editable & markable by assigned LECTURER (when section ACTIVE) and ADMIN
 * - LOCKED: immutable to normal CRUD; ADMIN-only REOPEN (LOCKED -> OPEN) with mandatory reason
 * - CANCELLED: terminal cancelled session; excluded from held periods & summary metrics
 */
export const ATTENDANCE_SESSION_STATUSES = ['OPEN', 'LOCKED', 'CANCELLED'] as const;
export type AttendanceSessionStatus = (typeof ATTENDANCE_SESSION_STATUSES)[number];

/** Only OPEN or CANCELLED sessions with 0 records may be hard-deleted (ADMIN only) */
export const ATTENDANCE_SESSION_DELETABLE_STATUSES: readonly AttendanceSessionStatus[] = [
  'OPEN',
  'CANCELLED',
];

/** Canonical academic attendance warning tiers (Recommendation #8) */
export const ATTENDANCE_WARNING_LEVELS = [
  'NONE',
  'WARNING',
  'CRITICAL',
  'EXAM_BARRED',
] as const;
export type AttendanceWarningLevel = (typeof ATTENDANCE_WARNING_LEVELS)[number];

/**
 * Versioned attendance policy configuration (Recommendation #10).
 * Allows auditing which regulatory rules produced a given summary/warningLevel.
 */
export interface AttendancePolicyConfig {
  /** Policy rule version for auditability (Recommendation #10) */
  version: number;
  /** Standard planned periods per credit (Quy chế 1348 default: 15 periods/credit) */
  periodsPerCredit: number;
  /** Curriculum absence % threshold for WARNING (>= 10.0%) */
  warningCurriculumPct: number;
  /** Curriculum absence % threshold for CRITICAL (>= 15.0%) */
  criticalCurriculumPct: number;
  /** Curriculum absence % threshold strictly above which student is EXAM_BARRED (> 20.0%) */
  examBarredCurriculumPct: number;
  /** Held-session absence % threshold for early WARNING (>= 20.0%) */
  warningHeldPct: number;
  /** Minimum marked sessions before held-session WARNING activates (prevents Week-1 false alarms) */
  warningHeldMinSessions: number;
  /** Held-session absence % threshold for early CRITICAL (>= 30.0%) */
  criticalHeldPct: number;
  /** Minimum marked sessions before held-session CRITICAL activates */
  criticalHeldMinSessions: number;
  /** Advisory deduction per unexcused missed period (read-only suggestion, Decision #6) */
  unexcusedPeriodPenalty: number;
  /** Advisory deduction per excused missed period (read-only suggestion, Decision #6) */
  excusedPeriodPenalty: number;
  /** Advisory deduction per LATE occurrence (read-only suggestion, Decision #6) */
  lateOccurrencePenalty: number;
}

export const DEFAULT_ATTENDANCE_POLICY: Readonly<AttendancePolicyConfig> = {
  version: 1,
  periodsPerCredit: 15,
  warningCurriculumPct: 10.0,
  criticalCurriculumPct: 15.0,
  examBarredCurriculumPct: 20.0,
  warningHeldPct: 20.0,
  warningHeldMinSessions: 2,
  criticalHeldPct: 30.0,
  criticalHeldMinSessions: 3,
  unexcusedPeriodPenalty: 1.0,
  excusedPeriodPenalty: 0.5,
  lateOccurrencePenalty: 0.25,
};

// ============================================================================
// CANONICAL 3NF ENTITIES (Phase 3.5)
// ============================================================================

/**
 * Canonical 3NF Attendance Session entity (23 columns).
 * Attached to `course_sections(id)`. Does NOT duplicate maMH, hocKyId, namHocId, lecturerId, or sectionCode.
 */
export interface AttendanceSession {
  id: string;
  courseSectionId: string;
  sessionDate: string;
  sessionNumber: number;
  periodsCount: number;
  topic: string | null;
  room: string | null;
  sessionStatus: AttendanceSessionStatus;
  takenBy: string | null;
  lockedBy: string | null;
  lockedAt: string | null;
  cancelledBy: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  reopenCount: number;
  lastReopenedBy: string | null;
  lastReopenedAt: string | null;
  lastReopenReason: string | null;
  notes: string | null;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Canonical 3NF Attendance Record entity (14 columns).
 * Attached to `attendance_sessions(id)` and `enrollments(id)`.
 * Strictly omits `courseSectionId`, `maSV`, `maMH`, `hoTenSV`, `tenMH`, `lop` (pure 3NF).
 */
export interface AttendanceRecord {
  id: string;
  sessionId: string;
  enrollmentId: string;
  attendanceStatus: AttendanceStatus;
  missedPeriods: number;
  lateMinutes: number;
  excuseReason: string | null;
  notes: string | null;
  markedBy: string | null;
  markedAt: string;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

// ============================================================================
// READ-ONLY 3NF JOINED VIEWS
// ============================================================================

/**
 * Enriched read-only projection of AttendanceSession joined with course_sections, mon_hoc, hoc_ky, nam_hoc, users.
 * Includes Recommendation #9 (`hasRecords: boolean`) for immediate UI rendering without extra queries.
 */
export interface AttendanceSessionView extends AttendanceSession {
  sectionCode?: string;
  sectionName?: string | null;
  sectionType?: CourseSectionType;
  sectionStatus?: CourseSectionStatus;
  lecturerId?: string | null;
  lecturerName?: string | null;
  maMH?: string;
  tenMH?: string;
  soTinChi?: number;
  hocKyId?: string;
  tenHocKy?: string;
  namHocId?: string;
  tenNamHoc?: string;
  takenByName?: string | null;
  lockedByName?: string | null;
  cancelledByName?: string | null;
  lastReopenedByName?: string | null;
  /** Recommendation #9: true iff at least one attendance_record exists for this session */
  hasRecords: boolean;
  recordedCount: number;
  presentCount: number;
  lateCount: number;
  absentCount: number;
  excusedCount: number;
}

/**
 * Enriched read-only projection of AttendanceRecord joined via:
 * attendance_records -> attendance_sessions -> course_sections -> mon_hoc / hoc_ky / nam_hoc
 *                    -> enrollments -> sinh_vien
 */
export interface AttendanceRecordView extends AttendanceRecord {
  courseSectionId?: string;
  sessionDate?: string;
  sessionNumber?: number;
  periodsCount?: number;
  sessionStatus?: AttendanceSessionStatus;
  topic?: string | null;
  room?: string | null;
  maSV?: string;
  enrollmentStatus?: EnrollmentStatus;
  registrationType?: EnrollmentRegistrationType;
  attemptNumber?: number;
  hoTenSV?: string;
  lopSV?: string;
  lopIdSV?: string | null;
  sectionCode?: string;
  sectionName?: string | null;
  sectionStatus?: CourseSectionStatus;
  lecturerId?: string | null;
  lecturerName?: string | null;
  maMH?: string;
  tenMH?: string;
  soTinChi?: number;
  hocKyId?: string;
  tenHocKy?: string;
  namHocId?: string;
  tenNamHoc?: string;
  markedByName?: string | null;
}

// ============================================================================
// INPUT DTOs & FILTER QUERIES
// ============================================================================

export interface CreateAttendanceSessionInput {
  courseSectionId: string;
  sessionDate: string;
  sessionNumber?: number;
  periodsCount?: number;
  topic?: string | null;
  room?: string | null;
  notes?: string | null;
}

export interface UpdateAttendanceSessionInput {
  sessionDate?: string;
  sessionNumber?: number;
  periodsCount?: number;
  topic?: string | null;
  room?: string | null;
  notes?: string | null;
}

export interface LockAttendanceSessionInput {
  notes?: string | null;
}

export interface ReopenAttendanceSessionInput {
  reason: string;
}

export interface CancelAttendanceSessionInput {
  reason: string;
}

export interface BulkAttendanceItemInput {
  enrollmentId: string;
  attendanceStatus: AttendanceStatus;
  missedPeriods?: number;
  lateMinutes?: number;
  excuseReason?: string | null;
  notes?: string | null;
}

export interface BulkMarkAttendanceInput {
  items: BulkAttendanceItemInput[];
}

export interface UpdateAttendanceRecordInput {
  attendanceStatus?: AttendanceStatus;
  missedPeriods?: number;
  lateMinutes?: number;
  excuseReason?: string | null;
  notes?: string | null;
}

export interface AttendanceSessionFilterQuery {
  courseSectionId?: string;
  maMH?: string;
  hocKyId?: string;
  namHocId?: string;
  lecturerId?: string;
  sessionStatus?: AttendanceSessionStatus;
  fromDate?: string;
  toDate?: string;
}

export interface AttendanceRecordFilterQuery {
  sessionId?: string;
  enrollmentId?: string;
  courseSectionId?: string;
  maSV?: string;
  maMH?: string;
  hocKyId?: string;
  namHocId?: string;
  lopId?: string;
  lecturerId?: string;
  attendanceStatus?: AttendanceStatus;
  fromDate?: string;
  toDate?: string;
  search?: string;
}

// ============================================================================
// ACTOR, ERROR & REPOSITORY CONTRACTS
// ============================================================================

export type AttendanceErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN_ROLE'
  | 'MISSING_REQUIRED_FIELD'
  | 'INVALID_DATE_FORMAT'
  | 'INVALID_SESSION_NUMBER'
  | 'INVALID_PERIODS_COUNT'
  | 'INVALID_SESSION_STATUS'
  | 'INVALID_ATTENDANCE_STATUS'
  | 'INVALID_ATTENDANCE_METRICS'
  | 'EXCUSE_REASON_REQUIRED'
  | 'REASON_REQUIRED'
  | 'INVALID_TEXT_LENGTH'
  | 'IMMUTABLE_FIELD_UPDATE'
  | 'DUPLICATE_ENROLLMENT_IN_BATCH'
  | 'INVALID_REFERENCE_SECTION'
  | 'INVALID_REFERENCE_ENROLLMENT'
  | 'SESSION_NOT_FOUND'
  | 'RECORD_NOT_FOUND'
  | 'DUPLICATE_ATTENDANCE_SESSION'
  | 'DUPLICATE_ATTENDANCE_RECORD'
  | 'SECTION_NOT_ELIGIBLE_FOR_ATTENDANCE'
  | 'ENROLLMENT_SECTION_MISMATCH'
  | 'ENROLLMENT_NOT_ELIGIBLE_FOR_ATTENDANCE'
  | 'SESSION_NOT_EDITABLE'
  | 'SESSION_ALREADY_LOCKED'
  | 'INVALID_STATUS_TRANSITION'
  | 'SESSION_HAS_RECORDS'
  | 'PERIODS_COUNT_BELOW_RECORDED_MISSED'
  | 'DELETE_FORBIDDEN_IN_STATUS'
  | 'LOCK_CONFLICT'
  | 'STORAGE_PERSISTENCE_ERROR';

export interface AttendanceValidationError {
  field: string;
  code: AttendanceErrorCode;
  message: string;
}

export interface AttendanceValidationResult<T> {
  valid: boolean;
  data?: T;
  errors: AttendanceValidationError[];
}

export interface AttendanceActorContext {
  userId: string;
  username: string;
  role: UserRole;
  studentCode?: string | null;
  ip?: string;
}

export interface AttendanceRepositoryResult<T> {
  success: boolean;
  data?: T;
  errorCode?: AttendanceErrorCode;
  errors?: AttendanceValidationError[];
  message?: string;
  httpStatus: number;
}

// ============================================================================
// SUMMARY ENGINE CONTRACTS (Rec #7, Rec #8, Rec #10, Decision #6)
// ============================================================================

export interface AttendanceEnrollmentDescriptor {
  enrollmentId: string;
  courseSectionId: string;
  sectionCode?: string;
  maSV: string;
  hoTenSV?: string;
  lopSV?: string;
  enrollmentStatus: EnrollmentStatus;
  registrationType: EnrollmentRegistrationType;
  attemptNumber: number;
  maMH: string;
  tenMH: string;
  soTinChi: number;
  hocKyId: string;
  tenHocKy?: string;
  namHocId: string;
  tenNamHoc?: string;
}

export interface AttendanceSessionMetricInput {
  sessionId: string;
  courseSectionId: string;
  sessionDate: string;
  sessionNumber: number;
  periodsCount: number;
  sessionStatus: AttendanceSessionStatus;
}

export interface AttendanceRecordMetricInput {
  recordId: string;
  sessionId: string;
  enrollmentId: string;
  attendanceStatus: AttendanceStatus;
  missedPeriods: number;
  lateMinutes: number;
}

export interface EnrollmentAttendanceSummary {
  enrollmentId: string;
  courseSectionId: string;
  sectionCode?: string;
  maSV: string;
  hoTenSV?: string;
  lopSV?: string;
  enrollmentStatus: EnrollmentStatus;
  registrationType: EnrollmentRegistrationType;
  attemptNumber: number;
  maMH: string;
  tenMH: string;
  soTinChi: number;
  hocKyId: string;
  tenHocKy?: string;
  namHocId: string;
  tenNamHoc?: string;
  /** Recommendation #10: policy version used to evaluate thresholds */
  policyVersion: number;
  totalHeldSessions: number;
  markedSessions: number;
  unmarkedSessions: number;
  presentCount: number;
  lateCount: number;
  absentCount: number;
  excusedCount: number;
  totalHeldPeriods: number;
  markedPeriods: number;
  plannedCurriculumPeriods: number;
  curriculumDenominator: number;
  totalMissedPeriods: number;
  unexcusedMissedPeriods: number;
  excusedMissedPeriods: number;
  totalLateMinutes: number;
  /** Recommendation #8: actual attendance % over marked sessions (null if 0 marked sessions) */
  currentAttendanceRate: number | null;
  /** Recommendation #8: absence % over marked held periods */
  absenceRateHeld: number;
  /** Recommendation #8: official absence % over curriculum denominator (exam-eligibility basis) */
  absenceRateCurriculum: number;
  warningLevel: AttendanceWarningLevel;
  isExamEligible: boolean;
  /** Recommendation #7: latest YYYY-MM-DD session date where student has an attendance record */
  lastAttendanceDate: string | null;
  /** Latest YYYY-MM-DD session date where student was ABSENT or EXCUSED */
  lastAbsentDate: string | null;
  /** Decision #6: read-only advisory attendance score (0..10), NEVER auto-written to grades */
  suggestedAttendanceScore10: number | null;
}

export interface StudentAttendanceSummaryReport {
  maSV: string;
  policyVersion: number;
  totalEnrollments: number;
  totalHeldSessions: number;
  totalMarkedSessions: number;
  totalPresentCount: number;
  totalLateCount: number;
  totalAbsentCount: number;
  totalExcusedCount: number;
  totalHeldPeriods: number;
  totalMarkedPeriods: number;
  totalCurriculumPeriods: number;
  totalMissedPeriods: number;
  totalUnexcusedMissedPeriods: number;
  totalExcusedMissedPeriods: number;
  totalLateMinutes: number;
  /** Recommendation #8: aggregate attendance rate across marked periods */
  currentAttendanceRate: number | null;
  /** Recommendation #8: aggregate absence rate across marked periods */
  absenceRateHeld: number;
  /** Recommendation #8: aggregate absence rate across curriculum denominator */
  absenceRateCurriculum: number;
  overallWarningLevel: AttendanceWarningLevel;
  examBarredCount: number;
  criticalCount: number;
  warningCount: number;
  /** Recommendation #7: most recent recorded attendance date across all student enrollments */
  lastAttendanceDate: string | null;
  lastAbsentDate: string | null;
  enrollments: EnrollmentAttendanceSummary[];
}

export interface SectionAttendanceSummaryReport {
  courseSectionId: string;
  sectionCode?: string;
  maMH: string;
  tenMH: string;
  soTinChi: number;
  hocKyId: string;
  tenHocKy?: string;
  namHocId: string;
  tenNamHoc?: string;
  policyVersion: number;
  totalSessions: number;
  openSessions: number;
  lockedSessions: number;
  cancelledSessions: number;
  totalHeldPeriods: number;
  plannedCurriculumPeriods: number;
  lastSessionDate: string | null;
  totalStudents: number;
  examBarredCount: number;
  criticalCount: number;
  warningCount: number;
  averageAttendanceRate: number | null;
  students: EnrollmentAttendanceSummary[];
}

/** Read-only projection compatible with legacy `DiemDanh` shape for future migration/UI bridge */
export interface LegacyAttendanceProjection {
  id: string;
  maSV: string;
  hoTenSV?: string;
  maMH: string;
  tenMH?: string;
  lop?: string;
  ngay: string;
  soTietNghi: number;
  coPhep: boolean;
  ghiChu?: string;
  nguoiDiemDanh?: string;
  createdAt?: string;
}
