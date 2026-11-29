import type {
  CourseSectionStatus,
  CourseSectionType,
  EnrollmentRegistrationSource,
  EnrollmentRegistrationType,
  EnrollmentStatus,
  UserRole,
} from './index';

/**
 * Approved Grade workflow statuses (Decision #2 - 3 states):
 * - DRAFT: editable by assigned LECTURER (when section ACTIVE) and ADMIN; deletable by ADMIN only.
 * - SUBMITTED: lecturer submitted for review; locked for LECTURER; ADMIN can RETURN_TO_DRAFT or FINALIZE.
 * - FINALIZED: official published grade; atomic sync with enrollments (COMPLETED | FAILED);
 *              immutable to normal CRUD; ADMIN-only AMEND / REOPEN with mandatory reason & no subsequent attempt.
 */
export const GRADE_STATUSES = ['DRAFT', 'SUBMITTED', 'FINALIZED'] as const;
export type GradeStatus = (typeof GRADE_STATUSES)[number];

/** Academic outcome derived authoritatively on server from diemTongKet10 + isDatn */
export const GRADE_RESULT_STATUSES = ['PENDING', 'PASSED', 'FAILED'] as const;
export type GradeResultStatus = (typeof GRADE_RESULT_STATUSES)[number];

/** Quy chế 1348/QC-ĐHTĐN standard letter grades */
export const GRADE_LETTER_GRADES = ['A', 'B+', 'B', 'C+', 'C', 'D+', 'D', 'F'] as const;
export type GradeLetter = (typeof GRADE_LETTER_GRADES)[number];

/** Quy chế 1348/QC-ĐHTĐN 7-tier classification + empty state */
export const ACADEMIC_CLASSIFICATIONS = [
  'Xuất sắc',
  'Giỏi',
  'Khá',
  'Trung bình Khá',
  'Trung bình',
  'Yếu',
  'Kém',
  'Chưa có điểm',
] as const;
export type AcademicClassification = (typeof ACADEMIC_CLASSIFICATIONS)[number];

/** Only DRAFT grades may be hard-deleted (ADMIN only) */
export const GRADE_DELETABLE_STATUSES: readonly GradeStatus[] = ['DRAFT'];

/** Canonical default weights (Decision #5) */
export const DEFAULT_GRADE_WEIGHTS = {
  weightCC: 0.1,
  weightGK: 0.3,
  weightCK: 0.6,
} as const;

/** Canonical rounding precision (Decision #5) */
export const GRADE_ROUNDING_POLICY = {
  finalScoreDecimals: 1,
  gpa10Decimals: 2,
  gpa4Decimals: 2,
} as const;

/** Canonical cumulative GPA deduplication strategy (Approved) */
export const GPA_DEDUP_STRATEGY = 'BEST_GRADE' as const;
export type GpaDedupStrategy = typeof GPA_DEDUP_STRATEGY;

/**
 * Canonical 3NF Grade entity (Phase 3.4).
 * - Strict 1:1 extension of enrollments via UNIQUE FK `enrollment_id`.
 * - Does NOT duplicate maSV, maMH, hocKyId, namHocId, courseSectionId, lecturerId, soTinChi, hoTenSV, or tenMH.
 * - Scope: REGULAR | RETAKE | IMPROVE (THI_LAI remains in legacy thi_lai_hoc_lai per Decision #4).
 */
export interface Grade {
  id: string;
  enrollmentId: string;
  diemChuyenCan: number | null;
  diemGiuaKy: number | null;
  diemCuoiKy: number | null;
  weightCC: number;
  weightGK: number;
  weightCK: number;
  diemTongKet10: number | null;
  diemThang4: number | null;
  diemChu: GradeLetter | null;
  isDatn: boolean;
  excludeFromGpa: boolean;
  resultStatus: GradeResultStatus;
  gradeStatus: GradeStatus;
  notes: string | null;
  enteredBy: string | null;
  submittedBy: string | null;
  submittedAt: string | null;
  finalizedBy: string | null;
  finalizedAt: string | null;
  amendmentCount: number;
  lastAmendedBy: string | null;
  lastAmendedAt: string | null;
  lastAmendmentReason: string | null;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Read-only enriched 3NF projection joined via:
 * grades -> enrollments -> (sinh_vien -> lop, course_sections -> mon_hoc, hoc_ky -> nam_hoc, users)
 */
export interface GradeView extends Grade {
  courseSectionId?: string;
  maSV?: string;
  enrollmentStatus?: EnrollmentStatus;
  registrationType?: EnrollmentRegistrationType;
  attemptNumber?: number;
  previousEnrollmentId?: string | null;
  registrationSource?: EnrollmentRegistrationSource;
  hoTenSV?: string;
  lopSV?: string;
  lopIdSV?: string | null;
  studentStatus?: string;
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
  enteredByName?: string | null;
  submittedByName?: string | null;
  finalizedByName?: string | null;
  lastAmendedByName?: string | null;
}

export interface CreateGradeInput {
  enrollmentId: string;
  diemChuyenCan?: number | null;
  diemGiuaKy?: number | null;
  diemCuoiKy?: number | null;
  weightCC?: number;
  weightGK?: number;
  weightCK?: number;
  isDatn?: boolean;
  excludeFromGpa?: boolean;
  notes?: string | null;
}

export interface UpdateGradeInput {
  diemChuyenCan?: number | null;
  diemGiuaKy?: number | null;
  diemCuoiKy?: number | null;
  weightCC?: number;
  weightGK?: number;
  weightCK?: number;
  isDatn?: boolean;
  excludeFromGpa?: boolean;
  notes?: string | null;
}

export interface SubmitGradeInput {
  notes?: string | null;
}

export interface ReturnGradeToDraftInput {
  reason: string;
}

export interface FinalizeGradeInput {
  notes?: string | null;
}

export interface BulkFinalizeSectionGradesInput {
  courseSectionId: string;
  enrollmentIds?: string[];
  notes?: string | null;
}

export interface AmendGradeInput {
  diemChuyenCan: number;
  diemGiuaKy: number;
  diemCuoiKy: number;
  weightCC?: number;
  weightGK?: number;
  weightCK?: number;
  isDatn?: boolean;
  excludeFromGpa?: boolean;
  reason: string;
  notes?: string | null;
}

export interface ReopenGradeInput {
  reason: string;
}

export interface GradeFilterQuery {
  enrollmentId?: string;
  courseSectionId?: string;
  maSV?: string;
  /** Filtered via enrollments -> course_sections.ma_mh (3NF join) */
  maMH?: string;
  /** Filtered via enrollments -> course_sections.hoc_ky_id (3NF join) */
  hocKyId?: string;
  /** Filtered via enrollments -> course_sections -> hoc_ky.nam_hoc_id (3NF join) */
  namHocId?: string;
  /** Filtered via enrollments -> sinh_vien.lop_id (3NF join) */
  lopId?: string;
  /** Filtered via enrollments -> course_sections.lecturer_id (3NF join) */
  lecturerId?: string;
  gradeStatus?: GradeStatus;
  resultStatus?: GradeResultStatus;
  registrationType?: EnrollmentRegistrationType;
  search?: string;
}

export type GradeErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN_ROLE'
  | 'MISSING_REQUIRED_FIELD'
  | 'INVALID_SCORE_VALUE'
  | 'INVALID_WEIGHT_CONFIGURATION'
  | 'INVALID_GRADE_STATUS'
  | 'INVALID_RESULT_STATUS'
  | 'INVALID_TEXT_LENGTH'
  | 'IMMUTABLE_FIELD_UPDATE'
  | 'INCOMPLETE_GRADE_COMPONENTS'
  | 'REASON_REQUIRED'
  | 'INVALID_REFERENCE_ENROLLMENT'
  | 'GRADE_NOT_FOUND'
  | 'DUPLICATE_ENROLLMENT_GRADE'
  | 'ENROLLMENT_NOT_ELIGIBLE_FOR_GRADE'
  | 'SECTION_NOT_ELIGIBLE_FOR_GRADE'
  | 'INVALID_STATUS_TRANSITION'
  | 'GRADE_ALREADY_FINALIZED'
  | 'GRADE_FINALIZED_IMMUTABLE'
  | 'GRADE_HAS_SUBSEQUENT_ATTEMPT'
  | 'DELETE_FORBIDDEN_IN_STATUS'
  | 'LOCK_CONFLICT'
  | 'STORAGE_PERSISTENCE_ERROR';

export interface GradeValidationError {
  field: string;
  code: GradeErrorCode;
  message: string;
}

export interface GradeValidationResult<T> {
  valid: boolean;
  data?: T;
  errors: GradeValidationError[];
}

export interface GradeActorContext {
  userId: string;
  username: string;
  role: UserRole;
  studentCode?: string | null;
  ip?: string;
}

export interface GradeRepositoryResult<T> {
  success: boolean;
  data?: T;
  errorCode?: GradeErrorCode;
  errors?: GradeValidationError[];
  message?: string;
  httpStatus: number;
}

// ============================================================================
// GPA ENGINE CONTRACTS (Phase 3.4 - BEST_GRADE Strategy)
// ============================================================================

export interface GpaGradeInput {
  gradeId: string;
  enrollmentId: string;
  maSV: string;
  maMH: string;
  tenMH: string;
  soTinChi: number;
  hocKyId: string;
  tenHocKy: string;
  namHocId: string;
  tenNamHoc: string;
  enrollmentStatus: EnrollmentStatus;
  registrationType: EnrollmentRegistrationType;
  attemptNumber: number;
  gradeStatus: GradeStatus;
  resultStatus: GradeResultStatus;
  isDatn: boolean;
  excludeFromGpa: boolean;
  diemTongKet10: number | null;
  diemThang4: number | null;
  diemChu: GradeLetter | null;
  finalizedAt: string | null;
}

export interface EffectiveSubjectGrade {
  maMH: string;
  effective: GpaGradeInput;
  attemptCount: number;
  supersededGradeIds: string[];
  allAttempts: GpaGradeInput[];
}

export interface SemesterGpaResult {
  hocKyId: string;
  tenHocKy: string;
  namHocId: string;
  tenNamHoc: string;
  registeredCredits: number;
  gpaCredits: number;
  earnedCredits: number;
  failedCredits: number;
  gpa10: number;
  gpa4: number;
  classification: AcademicClassification;
  totalSubjects: number;
  passedSubjects: number;
  failedSubjects: number;
  grades: GpaGradeInput[];
  excludedGrades: GpaGradeInput[];
}

export interface AcademicYearGpaResult {
  namHocId: string;
  tenNamHoc: string;
  strategy: GpaDedupStrategy;
  registeredCredits: number;
  gpaCredits: number;
  earnedCredits: number;
  failedCredits: number;
  gpa10: number;
  gpa4: number;
  classification: AcademicClassification;
  totalSubjects: number;
  passedSubjects: number;
  failedSubjects: number;
  semesters: SemesterGpaResult[];
  effectiveSubjects: EffectiveSubjectGrade[];
  excludedGrades: GpaGradeInput[];
}

export interface CumulativeGpaResult {
  maSV: string;
  strategy: GpaDedupStrategy;
  registeredCredits: number;
  gpaCredits: number;
  earnedCredits: number;
  failedCredits: number;
  gpa10: number;
  gpa4: number;
  classification: AcademicClassification;
  totalUniqueSubjects: number;
  passedSubjects: number;
  /** Number of unique subjects whose BEST_GRADE outcome is still FAILED */
  failedSubjects: number;
  effectiveSubjects: EffectiveSubjectGrade[];
  excludedGrades: GpaGradeInput[];
}

export interface StudentGpaReport {
  maSV: string;
  strategy: GpaDedupStrategy;
  cumulative: CumulativeGpaResult;
  academicYears: AcademicYearGpaResult[];
  semesters: SemesterGpaResult[];
}
