import type { CourseSectionStatus, CourseSectionType, UserRole } from './index';

/**
 * Enrollment lifecycle statuses (Option B - Approved):
 * - No APPROVED state (course_sections.status already reflects OPEN vs ACTIVE).
 * - ACTIVE enrollments (currently open/in-progress): PENDING | ENROLLED
 * - Academic history outcomes (terminal): COMPLETED | FAILED
 * - Non-academic terminal outcomes: REJECTED | DROPPED
 */
export const ENROLLMENT_STATUSES = [
  'PENDING',
  'ENROLLED',
  'REJECTED',
  'DROPPED',
  'COMPLETED',
  'FAILED',
] as const;
export type EnrollmentStatus = (typeof ENROLLMENT_STATUSES)[number];

/** Initial statuses allowed when creating a new enrollment */
export const ENROLLMENT_INITIAL_STATUSES = ['PENDING', 'ENROLLED'] as const;
export type EnrollmentInitialStatus = (typeof ENROLLMENT_INITIAL_STATUSES)[number];

/** Active operational enrollments (not yet finalized/terminated) */
export const ENROLLMENT_ACTIVE_STATUSES = ['PENDING', 'ENROLLED'] as const;
export type EnrollmentActiveStatus = (typeof ENROLLMENT_ACTIVE_STATUSES)[number];

/** Finalized academic history outcomes (used for GPA, Retake/Improve eligibility) */
export const ENROLLMENT_HISTORY_STATUSES = ['COMPLETED', 'FAILED'] as const;
export type EnrollmentHistoryStatus = (typeof ENROLLMENT_HISTORY_STATUSES)[number];

/** Terminal immutable statuses (cannot be modified or reopened) */
export const ENROLLMENT_TERMINAL_STATUSES = [
  'REJECTED',
  'DROPPED',
  'COMPLETED',
  'FAILED',
] as const;
export type EnrollmentTerminalStatus = (typeof ENROLLMENT_TERMINAL_STATUSES)[number];

/**
 * Statuses that consume a seat in course_sections.max_capacity.
 * PENDING explicitly does NOT consume capacity until approved into ENROLLED.
 */
export const ENROLLMENT_CAPACITY_STATUSES = ['ENROLLED', 'COMPLETED', 'FAILED'] as const;
export type EnrollmentCapacityStatus = (typeof ENROLLMENT_CAPACITY_STATUSES)[number];

/**
 * Statuses enforced by DB partial unique index:
 * UNIQUE(course_section_id, ma_sv) WHERE enrollment_status NOT IN ('DROPPED', 'REJECTED').
 */
export const ENROLLMENT_SECTION_UNIQUENESS_STATUSES = [
  'PENDING',
  'ENROLLED',
  'COMPLETED',
  'FAILED',
] as const;
export type EnrollmentSectionUniquenessStatus =
  (typeof ENROLLMENT_SECTION_UNIQUENESS_STATUSES)[number];

export const ENROLLMENT_REGISTRATION_TYPES = ['REGULAR', 'RETAKE', 'IMPROVE'] as const;
export type EnrollmentRegistrationType = (typeof ENROLLMENT_REGISTRATION_TYPES)[number];

export const ENROLLMENT_REGISTRATION_SOURCES = [
  'ADMIN_ASSIGN',
  'CLASS_BULK',
  'MIGRATION',
  'STUDENT_SELF',
] as const;
export type EnrollmentRegistrationSource = (typeof ENROLLMENT_REGISTRATION_SOURCES)[number];

/** Registration sources enabled in Phase 3.3 (STUDENT_SELF is reserved/disabled in 3.3) */
export const ENROLLMENT_ENABLED_SOURCES_PHASE33 = [
  'ADMIN_ASSIGN',
  'CLASS_BULK',
  'MIGRATION',
] as const;
export type EnrollmentEnabledSourcePhase33 = (typeof ENROLLMENT_ENABLED_SOURCES_PHASE33)[number];

/** Default cumulative GPA strategy approved for Phase 3.4 compatibility */
export const DEFAULT_CUMULATIVE_GPA_STRATEGY = 'BEST_GRADE' as const;

/**
 * Canonical 3NF Enrollment entity (Phase 3.3).
 * - Source of truth linking course_sections <-> sinh_vien (N <-> N).
 * - Does NOT duplicate ma_mh, hoc_ky_id, nam_hoc_id, ten_mh, ho_ten_sv, or lecturer_id.
 * - PK is `id`; downstream tables (diem, diem_danh) reference via `enrollment_id`.
 */
export interface Enrollment {
  id: string;
  courseSectionId: string;
  maSV: string;
  enrollmentStatus: EnrollmentStatus;
  registrationType: EnrollmentRegistrationType;
  attemptNumber: number;
  previousEnrollmentId: string | null;
  registrationSource: EnrollmentRegistrationSource;
  registrationDate: string;
  enrolledAt: string | null;
  enrolledBy: string | null;
  droppedAt: string | null;
  droppedBy: string | null;
  dropReason: string | null;
  completedAt: string | null;
  notes: string | null;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Enriched read-only projection joined via 3NF FKs:
 * enrollments -> course_sections -> (mon_hoc, hoc_ky -> nam_hoc, users)
 * enrollments -> sinh_vien -> lop
 */
export interface EnrollmentView extends Enrollment {
  sectionCode?: string;
  sectionName?: string | null;
  sectionType?: CourseSectionType;
  sectionStatus?: CourseSectionStatus;
  maMH?: string;
  tenMH?: string;
  soTinChi?: number;
  hocKyId?: string;
  tenHocKy?: string;
  namHocId?: string;
  tenNamHoc?: string;
  lecturerId?: string | null;
  lecturerName?: string | null;
  maxCapacity?: number;
  hoTenSV?: string;
  lopSV?: string;
  lopIdSV?: string | null;
  studentStatus?: string;
  enrolledByName?: string | null;
  droppedByName?: string | null;
}

export interface CreateEnrollmentInput {
  courseSectionId: string;
  maSV: string;
  enrollmentStatus?: EnrollmentInitialStatus;
  registrationType?: EnrollmentRegistrationType;
  /** Only honored for MIGRATION backfill; otherwise derived automatically from history */
  attemptNumber?: number;
  previousEnrollmentId?: string | null;
  registrationSource?: EnrollmentRegistrationSource;
  notes?: string | null;
}

export interface BulkEnrollByClassInput {
  courseSectionId: string;
  lopId?: string | null;
  studentCodes?: string[];
  enrollmentStatus?: EnrollmentInitialStatus;
  registrationType?: EnrollmentRegistrationType;
  notes?: string | null;
}

/**
 * Editable metadata fields for PUT /api/enrollments/:id.
 * Structural identity fields (courseSectionId, maSV, registrationType, attemptNumber,
 * previousEnrollmentId, enrollmentStatus) are immutable after creation.
 */
export interface UpdateEnrollmentInput {
  notes?: string | null;
}

export interface ChangeEnrollmentStatusInput {
  status: EnrollmentStatus;
  /** Mandatory when transitioning to REJECTED; optional/nullable for DROPPED (e.g., admin bulk cleanup) */
  reason?: string | null;
}

export interface EnrollmentFilterQuery {
  courseSectionId?: string;
  maSV?: string;
  /** Filtered via course_sections.ma_mh (3NF join) */
  maMH?: string;
  /** Filtered via course_sections.hoc_ky_id (3NF join) */
  hocKyId?: string;
  /** Filtered via course_sections -> hoc_ky.nam_hoc_id (3NF join) */
  namHocId?: string;
  /** Filtered via sinh_vien.lop_id */
  lopId?: string;
  /** Filtered via course_sections.lecturer_id (3NF join) */
  lecturerId?: string;
  enrollmentStatus?: EnrollmentStatus;
  registrationType?: EnrollmentRegistrationType;
  registrationSource?: EnrollmentRegistrationSource;
  search?: string;
}

export type EnrollmentErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN_ROLE'
  | 'MISSING_REQUIRED_FIELD'
  | 'INVALID_ENROLLMENT_STATUS'
  | 'INVALID_INITIAL_STATUS'
  | 'INVALID_REGISTRATION_TYPE'
  | 'INVALID_REGISTRATION_SOURCE'
  | 'REGISTRATION_SOURCE_DISABLED'
  | 'INVALID_ATTEMPT_NUMBER'
  | 'INVALID_TEXT_LENGTH'
  | 'IMMUTABLE_FIELD_UPDATE'
  | 'REASON_REQUIRED'
  | 'INVALID_REFERENCE_COURSE_SECTION'
  | 'INVALID_REFERENCE_STUDENT'
  | 'INVALID_PREVIOUS_ENROLLMENT'
  | 'INCOMPATIBLE_SECTION_TYPE'
  | 'INVALID_STATUS_TRANSITION'
  | 'ENROLLMENT_NOT_FOUND'
  | 'SECTION_NOT_ACCEPTING_ENROLLMENTS'
  | 'STUDENT_NOT_ELIGIBLE'
  | 'DUPLICATE_SECTION_ENROLLMENT'
  | 'DUPLICATE_SUBJECT_IN_SEMESTER'
  | 'INVALID_REGISTRATION_ELIGIBILITY'
  | 'SECTION_CAPACITY_EXCEEDED'
  | 'ENROLLMENT_TERMINAL_IMMUTABLE'
  | 'DELETE_FORBIDDEN_IN_STATUS'
  | 'ENROLLMENT_IN_USE'
  | 'STORAGE_PERSISTENCE_ERROR';

export interface EnrollmentValidationError {
  field: string;
  code: EnrollmentErrorCode;
  message: string;
}

export interface EnrollmentValidationResult<T> {
  valid: boolean;
  data?: T;
  errors: EnrollmentValidationError[];
}

export interface EnrollmentActorContext {
  userId: string;
  username: string;
  role: UserRole;
  studentCode?: string | null;
  ip?: string;
}

export interface EnrollmentRepositoryResult<T> {
  success: boolean;
  data?: T;
  errorCode?: EnrollmentErrorCode;
  errors?: EnrollmentValidationError[];
  message?: string;
  httpStatus: 200 | 201 | 400 | 403 | 404 | 409 | 500;
}

export type EnrollmentReferenceEntityType = 'COURSE_SECTION' | 'STUDENT';
