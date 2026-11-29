import type { UserRole } from './index';

export const COURSE_SECTION_TYPES = ['REGULAR', 'RETAKE', 'IMPROVE'] as const;
export type CourseSectionType = (typeof COURSE_SECTION_TYPES)[number];

export const COURSE_SECTION_STATUSES = [
  'DRAFT',
  'OPEN',
  'ACTIVE',
  'COMPLETED',
  'CANCELLED',
] as const;
export type CourseSectionStatus = (typeof COURSE_SECTION_STATUSES)[number];

export const COURSE_SECTION_TERMINAL_STATUSES = ['COMPLETED', 'CANCELLED'] as const;
export type CourseSectionTerminalStatus = (typeof COURSE_SECTION_TERMINAL_STATUSES)[number];

export const COURSE_SECTION_INITIAL_STATUSES = ['DRAFT', 'OPEN', 'ACTIVE'] as const;
export type CourseSectionInitialStatus = (typeof COURSE_SECTION_INITIAL_STATUSES)[number];

/**
 * Canonical 3NF CourseSection entity (Phase 3.2).
 * - namHocId is NOT stored on course_sections (3NF Option B); derived via hoc_ky_id -> hoc_ky.nam_hoc_id.
 * - lecturerId references users.id (canonical LECTURER account, single lecturer per section).
 * - lopId references lop.lop_id (nullable: default administrative class; null = merged multi-class section).
 * - Unique constraint: UNIQUE(hoc_ky_id, section_code).
 * - Invariant: status === 'ACTIVE' requires lecturerId !== null.
 */
export interface CourseSection {
  id: string;
  sectionCode: string;
  sectionName: string | null;
  maMH: string;
  hocKyId: string;
  lopId: string | null;
  lecturerId: string | null;
  sectionType: CourseSectionType;
  status: CourseSectionStatus;
  maxCapacity: number;
  minCapacity: number;
  startDate: string | null;
  endDate: string | null;
  notes: string | null;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Enriched read-only projection joined with mon_hoc, hoc_ky, nam_hoc, lop, and users.
 * namHocId and tenNamHoc are derived via hoc_ky.nam_hoc_id -> nam_hoc.nam_hoc_id (3NF).
 */
export interface CourseSectionView extends CourseSection {
  tenMH?: string;
  soTinChi?: number;
  tenHocKy?: string;
  namHocId?: string;
  tenNamHoc?: string;
  tenLop?: string | null;
  lecturerName?: string | null;
  lecturerUsername?: string | null;
}

export interface CreateCourseSectionInput {
  sectionCode: string;
  sectionName?: string | null;
  maMH: string;
  hocKyId: string;
  lopId?: string | null;
  lecturerId?: string | null;
  sectionType?: CourseSectionType;
  status?: CourseSectionInitialStatus;
  maxCapacity?: number;
  minCapacity?: number;
  startDate?: string | null;
  endDate?: string | null;
  notes?: string | null;
}

export interface UpdateCourseSectionInput {
  sectionCode?: string;
  sectionName?: string | null;
  maMH?: string;
  hocKyId?: string;
  lopId?: string | null;
  lecturerId?: string | null;
  sectionType?: CourseSectionType;
  maxCapacity?: number;
  minCapacity?: number;
  startDate?: string | null;
  endDate?: string | null;
  notes?: string | null;
}

export interface ChangeCourseSectionStatusInput {
  status: CourseSectionStatus;
  reason?: string;
}

export interface CourseSectionFilterQuery {
  hocKyId?: string;
  /** Filtered through hoc_ky.nam_hoc_id (3NF join) */
  namHocId?: string;
  maMH?: string;
  /** Pass '__MERGED__' to filter merged sections where lopId === null */
  lopId?: string;
  lecturerId?: string;
  sectionType?: CourseSectionType;
  status?: CourseSectionStatus;
  search?: string;
}

export type CourseSectionErrorCode =
  | 'MISSING_REQUIRED_FIELD'
  | 'INVALID_SECTION_CODE'
  | 'INVALID_SECTION_TYPE'
  | 'INVALID_STATUS'
  | 'INVALID_INITIAL_STATUS'
  | 'INVALID_CAPACITY'
  | 'INVALID_DATE_FORMAT'
  | 'INVALID_DATE_RANGE'
  | 'ACTIVE_REQUIRES_LECTURER'
  | 'CANNOT_UNASSIGN_ACTIVE_LECTURER'
  | 'TERMINAL_STATE_IMMUTABLE'
  | 'INVALID_STATUS_TRANSITION'
  | 'DUPLICATE_SECTION_CODE'
  | 'INVALID_REFERENCE_MON_HOC'
  | 'INVALID_REFERENCE_HOC_KY'
  | 'INVALID_REFERENCE_LOP'
  | 'INVALID_REFERENCE_LECTURER'
  | 'LECTURER_ROLE_REQUIRED'
  | 'LECTURER_ACCOUNT_LOCKED'
  | 'DELETE_FORBIDDEN_IN_STATUS'
  | 'COURSE_SECTION_HAS_ENROLLMENTS'
  | 'COURSE_SECTION_HAS_ACTIVE_ENROLLMENTS'
  | 'COURSE_SECTION_IN_USE'
  | 'CAPACITY_BELOW_ENROLLED_COUNT'
  | 'FORBIDDEN_ROLE'
  | 'COURSE_SECTION_NOT_FOUND'
  | 'STORAGE_PERSISTENCE_ERROR';

export interface CourseSectionValidationError {
  field: string;
  code: CourseSectionErrorCode;
  message: string;
}

export interface CourseSectionValidationResult<T> {
  valid: boolean;
  data?: T;
  errors: CourseSectionValidationError[];
}

export interface CourseSectionActorContext {
  userId: string;
  username: string;
  role: UserRole;
  ip?: string;
}

export interface CourseSectionRepositoryResult<T> {
  success: boolean;
  data?: T;
  errorCode?: CourseSectionErrorCode;
  errors?: CourseSectionValidationError[];
  message?: string;
  httpStatus: 200 | 201 | 400 | 403 | 404 | 409 | 500;
}

export type CourseSectionReferenceEntityType = 'MON_HOC' | 'HOC_KY' | 'LOP' | 'LECTURER';
