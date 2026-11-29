import {
  COURSE_SECTION_INITIAL_STATUSES,
  COURSE_SECTION_STATUSES,
  COURSE_SECTION_TERMINAL_STATUSES,
  COURSE_SECTION_TYPES,
  ChangeCourseSectionStatusInput,
  CourseSection,
  CourseSectionInitialStatus,
  CourseSectionStatus,
  CourseSectionType,
  CourseSectionValidationError,
  CourseSectionValidationResult,
  CreateCourseSectionInput,
  UpdateCourseSectionInput,
  UserRole,
} from '../types';

export const SECTION_CODE_REGEX = /^[A-Z0-9][A-Z0-9._-]{1,31}$/;
export const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

export const DEFAULT_MAX_CAPACITY = 60;
export const DEFAULT_MIN_CAPACITY = 1;
export const MIN_CAPACITY_FLOOR = 0;
export const MAX_CAPACITY_CEILING = 500;

/**
 * Strict state machine for CourseSection lifecycle.
 * - COMPLETED and CANCELLED are terminal states (immutable, cannot be reopened).
 * - Only ADMIN may execute transitions.
 */
export const COURSE_SECTION_STATUS_TRANSITIONS: Record<
  CourseSectionStatus,
  readonly CourseSectionStatus[]
> = {
  DRAFT: ['OPEN', 'ACTIVE', 'CANCELLED'],
  OPEN: ['DRAFT', 'ACTIVE', 'CANCELLED'],
  ACTIVE: ['OPEN', 'COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};

export interface CourseSectionReferenceUser {
  id: string;
  role: UserRole | string;
  status?: string | null;
}

export interface CourseSectionReferenceHocKy {
  hocKyID: string;
  namHocID: string;
}

export interface CourseSectionUniquenessRecord {
  id: string;
  hocKyId: string;
  sectionCode: string;
}

/**
 * Pure reference snapshot injected by storage/service layers so validation remains
 * side-effect-free and works identically across PostgreSQL and JSON fallback.
 * Under 3NF Option B, nam_hoc_id is owned exclusively by hoc_ky.nam_hoc_id.
 */
export interface CourseSectionReferenceSnapshot {
  monHocIds?: ReadonlySet<string>;
  hocKyMap?: ReadonlyMap<string, CourseSectionReferenceHocKy>;
  lopIds?: ReadonlySet<string>;
  usersMap?: ReadonlyMap<string, CourseSectionReferenceUser>;
  existingSections?: readonly CourseSectionUniquenessRecord[];
}

export interface NormalizedCreateCourseSection {
  sectionCode: string;
  sectionName: string | null;
  maMH: string;
  hocKyId: string;
  lopId: string | null;
  lecturerId: string | null;
  sectionType: CourseSectionType;
  status: CourseSectionInitialStatus;
  maxCapacity: number;
  minCapacity: number;
  startDate: string | null;
  endDate: string | null;
  notes: string | null;
}

export interface NormalizedUpdateCourseSection {
  sectionCode: string;
  sectionName: string | null;
  maMH: string;
  hocKyId: string;
  lopId: string | null;
  lecturerId: string | null;
  sectionType: CourseSectionType;
  maxCapacity: number;
  minCapacity: number;
  startDate: string | null;
  endDate: string | null;
  notes: string | null;
}

export interface NormalizedStatusChange {
  fromStatus: CourseSectionStatus;
  toStatus: CourseSectionStatus;
  reason: string | null;
}

export function normalizeSectionCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase();
}

export function normalizeOptionalText(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function isCourseSectionType(value: unknown): value is CourseSectionType {
  return typeof value === 'string' && (COURSE_SECTION_TYPES as readonly string[]).includes(value);
}

export function isCourseSectionStatus(value: unknown): value is CourseSectionStatus {
  return (
    typeof value === 'string' && (COURSE_SECTION_STATUSES as readonly string[]).includes(value)
  );
}

export function isCourseSectionInitialStatus(value: unknown): value is CourseSectionInitialStatus {
  return (
    typeof value === 'string' &&
    (COURSE_SECTION_INITIAL_STATUSES as readonly string[]).includes(value)
  );
}

export function isTerminalCourseSectionStatus(status: CourseSectionStatus): boolean {
  return (COURSE_SECTION_TERMINAL_STATUSES as readonly string[]).includes(status);
}

export function canTransitionCourseSectionStatus(
  from: CourseSectionStatus,
  to: CourseSectionStatus
): boolean {
  return COURSE_SECTION_STATUS_TRANSITIONS[from].includes(to);
}

/**
 * RBAC: Only ADMIN can create, edit, or delete course sections.
 */
export function canRoleMutateCourseSection(role: UserRole): boolean {
  return role === 'ADMIN';
}

/**
 * RBAC: Only ADMIN can change status (DRAFT / OPEN / ACTIVE / COMPLETED / CANCELLED).
 * LECTURER can only view and must never change status, complete, or cancel a section.
 */
export function canRoleChangeCourseSectionStatus(role: UserRole): boolean {
  return role === 'ADMIN';
}

/**
 * RBAC: ADMIN can view all sections; LECTURER can only view sections assigned to them.
 * STUDENT has no administrative course_section view access at Phase 3.2.
 */
export function canRoleViewCourseSection(
  role: UserRole,
  actorUserId: string,
  section: Pick<CourseSection, 'lecturerId'>
): boolean {
  if (role === 'ADMIN') return true;
  if (role === 'LECTURER') {
    return Boolean(actorUserId && section.lecturerId && section.lecturerId === actorUserId);
  }
  return false;
}

/**
 * Hard deletion is only allowed while DRAFT or CANCELLED.
 */
export function canDeleteCourseSectionInStatus(status: CourseSectionStatus): boolean {
  return status === 'DRAFT' || status === 'CANCELLED';
}

/**
 * Strict YYYY-MM-DD calendar date validation (rejects impossible dates like 2026-02-30).
 */
export function isValidIsoDateString(value: string): boolean {
  const match = ISO_DATE_REGEX.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function validateCapacityFields(
  maxCapacity: unknown,
  minCapacity: unknown,
  errors: CourseSectionValidationError[]
): { max: number; min: number } {
  const max = Number(maxCapacity);
  const min = Number(minCapacity);

  if (!Number.isInteger(max) || max < 1 || max > MAX_CAPACITY_CEILING) {
    errors.push({
      field: 'maxCapacity',
      code: 'INVALID_CAPACITY',
      message: `Sĩ số tối đa phải là số nguyên trong khoảng 1 đến ${MAX_CAPACITY_CEILING}.`,
    });
  }

  if (!Number.isInteger(min) || min < MIN_CAPACITY_FLOOR) {
    errors.push({
      field: 'minCapacity',
      code: 'INVALID_CAPACITY',
      message: `Sĩ số tối thiểu phải là số nguyên lớn hơn hoặc bằng ${MIN_CAPACITY_FLOOR}.`,
    });
  }

  if (Number.isInteger(max) && Number.isInteger(min) && min > max) {
    errors.push({
      field: 'minCapacity',
      code: 'INVALID_CAPACITY',
      message: 'Sĩ số tối thiểu không được lớn hơn sĩ số tối đa.',
    });
  }

  return { max, min };
}

function validateDateRangeFields(
  startDate: string | null,
  endDate: string | null,
  errors: CourseSectionValidationError[]
): void {
  const validStart = startDate === null ? true : isValidIsoDateString(startDate);
  const validEnd = endDate === null ? true : isValidIsoDateString(endDate);

  if (!validStart) {
    errors.push({
      field: 'startDate',
      code: 'INVALID_DATE_FORMAT',
      message: 'Ngày bắt đầu phải đúng định dạng YYYY-MM-DD và là ngày hợp lệ.',
    });
  }
  if (!validEnd) {
    errors.push({
      field: 'endDate',
      code: 'INVALID_DATE_FORMAT',
      message: 'Ngày kết thúc phải đúng định dạng YYYY-MM-DD và là ngày hợp lệ.',
    });
  }
  if (startDate && endDate && validStart && validEnd && startDate > endDate) {
    errors.push({
      field: 'endDate',
      code: 'INVALID_DATE_RANGE',
      message: 'Ngày kết thúc phải lớn hơn hoặc bằng ngày bắt đầu.',
    });
  }
}

export function validateCourseSectionReferences(
  params: {
    maMH: string;
    hocKyId: string;
    lopId: string | null;
    lecturerId: string | null;
    sectionCode: string;
    excludeSectionId?: string;
  },
  references?: CourseSectionReferenceSnapshot
): CourseSectionValidationError[] {
  const errors: CourseSectionValidationError[] = [];
  if (!references) return errors;

  if (references.monHocIds && !references.monHocIds.has(params.maMH)) {
    errors.push({
      field: 'maMH',
      code: 'INVALID_REFERENCE_MON_HOC',
      message: `Môn học '${params.maMH}' không tồn tại trong hệ thống.`,
    });
  }

  if (references.hocKyMap && !references.hocKyMap.has(params.hocKyId)) {
    errors.push({
      field: 'hocKyId',
      code: 'INVALID_REFERENCE_HOC_KY',
      message: `Học kỳ '${params.hocKyId}' không tồn tại trong hệ thống.`,
    });
  }

  if (params.lopId !== null && references.lopIds && !references.lopIds.has(params.lopId)) {
    errors.push({
      field: 'lopId',
      code: 'INVALID_REFERENCE_LOP',
      message: `Lớp hành chính '${params.lopId}' không tồn tại trong hệ thống.`,
    });
  }

  if (params.lecturerId !== null && references.usersMap) {
    const lecturerUser = references.usersMap.get(params.lecturerId);
    if (!lecturerUser) {
      errors.push({
        field: 'lecturerId',
        code: 'INVALID_REFERENCE_LECTURER',
        message: `Giảng viên '${params.lecturerId}' không tồn tại trong bảng users.`,
      });
    } else if (lecturerUser.role !== 'LECTURER') {
      errors.push({
        field: 'lecturerId',
        code: 'LECTURER_ROLE_REQUIRED',
        message: 'Tài khoản được phân công đứng lớp phải có vai trò LECTURER.',
      });
    } else if (lecturerUser.status === 'LOCKED') {
      errors.push({
        field: 'lecturerId',
        code: 'LECTURER_ACCOUNT_LOCKED',
        message: 'Không thể phân công tài khoản giảng viên đang bị khóa.',
      });
    }
  }

  if (references.existingSections && params.hocKyId && params.sectionCode) {
    const normalizedCode = normalizeSectionCode(params.sectionCode);
    const duplicate = references.existingSections.find(
      (sec) =>
        sec.id !== params.excludeSectionId &&
        sec.hocKyId === params.hocKyId &&
        normalizeSectionCode(sec.sectionCode) === normalizedCode
    );
    if (duplicate) {
      errors.push({
        field: 'sectionCode',
        code: 'DUPLICATE_SECTION_CODE',
        message: `Mã lớp học phần '${normalizedCode}' đã tồn tại trong học kỳ '${params.hocKyId}'.`,
      });
    }
  }

  return errors;
}

/**
 * Validates and normalizes payload for creating a new CourseSection (3NF Option B).
 */
export function validateCreateCourseSection(
  input: CreateCourseSectionInput,
  references?: CourseSectionReferenceSnapshot,
  actorRole?: UserRole
): CourseSectionValidationResult<NormalizedCreateCourseSection> {
  const errors: CourseSectionValidationError[] = [];

  if (actorRole && !canRoleMutateCourseSection(actorRole)) {
    errors.push({
      field: 'role',
      code: 'FORBIDDEN_ROLE',
      message: 'Chỉ Quản trị viên (ADMIN) mới có quyền tạo lớp học phần.',
    });
    return { valid: false, errors };
  }

  const sectionCode = normalizeSectionCode(input.sectionCode);
  if (!sectionCode) {
    errors.push({
      field: 'sectionCode',
      code: 'MISSING_REQUIRED_FIELD',
      message: 'Mã lớp học phần (sectionCode) là bắt buộc.',
    });
  } else if (!SECTION_CODE_REGEX.test(sectionCode)) {
    errors.push({
      field: 'sectionCode',
      code: 'INVALID_SECTION_CODE',
      message:
        'Mã lớp học phần phải dài 2–32 ký tự, bắt đầu bằng chữ/số và chỉ chứa A-Z, 0-9, ., _, -.',
    });
  }

  const maMH = normalizeOptionalText(input.maMH) || '';
  if (!maMH) {
    errors.push({
      field: 'maMH',
      code: 'MISSING_REQUIRED_FIELD',
      message: 'Mã môn học (maMH) là bắt buộc.',
    });
  }

  const hocKyId = normalizeOptionalText(input.hocKyId) || '';
  if (!hocKyId) {
    errors.push({
      field: 'hocKyId',
      code: 'MISSING_REQUIRED_FIELD',
      message: 'Học kỳ (hocKyId) là bắt buộc.',
    });
  }

  const sectionType = input.sectionType ?? 'REGULAR';
  if (!isCourseSectionType(sectionType)) {
    errors.push({
      field: 'sectionType',
      code: 'INVALID_SECTION_TYPE',
      message: 'Loại lớp học phần chỉ chấp nhận REGULAR, RETAKE hoặc IMPROVE.',
    });
  }

  const status = input.status ?? 'DRAFT';
  if (!isCourseSectionStatus(status)) {
    errors.push({
      field: 'status',
      code: 'INVALID_STATUS',
      message: 'Trạng thái lớp học phần không hợp lệ.',
    });
  } else if (!isCourseSectionInitialStatus(status)) {
    errors.push({
      field: 'status',
      code: 'INVALID_INITIAL_STATUS',
      message: 'Không thể tạo mới lớp học phần ở trạng thái kết thúc (COMPLETED/CANCELLED).',
    });
  }

  const lopId = normalizeOptionalText(input.lopId);
  const lecturerId = normalizeOptionalText(input.lecturerId);

  if (status === 'ACTIVE' && lecturerId === null) {
    errors.push({
      field: 'lecturerId',
      code: 'ACTIVE_REQUIRES_LECTURER',
      message: 'Không thể tạo lớp học phần ở trạng thái ACTIVE khi chưa phân công giảng viên.',
    });
  }

  const { max, min } = validateCapacityFields(
    input.maxCapacity ?? DEFAULT_MAX_CAPACITY,
    input.minCapacity ?? DEFAULT_MIN_CAPACITY,
    errors
  );

  const startDate = normalizeOptionalText(input.startDate);
  const endDate = normalizeOptionalText(input.endDate);
  validateDateRangeFields(startDate, endDate, errors);

  if (maMH && hocKyId) {
    errors.push(
      ...validateCourseSectionReferences(
        {
          maMH,
          hocKyId,
          lopId,
          lecturerId,
          sectionCode,
        },
        references
      )
    );
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    data: {
      sectionCode,
      sectionName: normalizeOptionalText(input.sectionName),
      maMH,
      hocKyId,
      lopId,
      lecturerId,
      sectionType: sectionType as CourseSectionType,
      status: status as CourseSectionInitialStatus,
      maxCapacity: max,
      minCapacity: min,
      startDate,
      endDate,
      notes: normalizeOptionalText(input.notes),
    },
  };
}

/**
 * Validates and normalizes payload for updating an existing CourseSection (non-status fields).
 * - Blocks all edits when existing.status is COMPLETED or CANCELLED (terminal states).
 * - Blocks unassigning lecturerId (null) while existing.status === 'ACTIVE'.
 */
export function validateUpdateCourseSection(
  existing: CourseSection,
  input: UpdateCourseSectionInput,
  references?: CourseSectionReferenceSnapshot,
  actorRole?: UserRole
): CourseSectionValidationResult<NormalizedUpdateCourseSection> {
  const errors: CourseSectionValidationError[] = [];

  if (actorRole && !canRoleMutateCourseSection(actorRole)) {
    errors.push({
      field: 'role',
      code: 'FORBIDDEN_ROLE',
      message: 'Chỉ Quản trị viên (ADMIN) mới có quyền chỉnh sửa lớp học phần.',
    });
    return { valid: false, errors };
  }

  if (isTerminalCourseSectionStatus(existing.status)) {
    errors.push({
      field: 'status',
      code: 'TERMINAL_STATE_IMMUTABLE',
      message: `Lớp học phần đang ở trạng thái kết thúc (${existing.status}) nên không thể chỉnh sửa.`,
    });
    return { valid: false, errors };
  }

  const sectionCode =
    input.sectionCode !== undefined
      ? normalizeSectionCode(input.sectionCode)
      : existing.sectionCode;
  if (!sectionCode) {
    errors.push({
      field: 'sectionCode',
      code: 'MISSING_REQUIRED_FIELD',
      message: 'Mã lớp học phần (sectionCode) không được để trống.',
    });
  } else if (!SECTION_CODE_REGEX.test(sectionCode)) {
    errors.push({
      field: 'sectionCode',
      code: 'INVALID_SECTION_CODE',
      message:
        'Mã lớp học phần phải dài 2–32 ký tự, bắt đầu bằng chữ/số và chỉ chứa A-Z, 0-9, ., _, -.',
    });
  }

  const maMH = input.maMH !== undefined ? normalizeOptionalText(input.maMH) || '' : existing.maMH;
  if (!maMH) {
    errors.push({
      field: 'maMH',
      code: 'MISSING_REQUIRED_FIELD',
      message: 'Mã môn học (maMH) là bắt buộc.',
    });
  }

  const hocKyId =
    input.hocKyId !== undefined ? normalizeOptionalText(input.hocKyId) || '' : existing.hocKyId;
  if (!hocKyId) {
    errors.push({
      field: 'hocKyId',
      code: 'MISSING_REQUIRED_FIELD',
      message: 'Học kỳ (hocKyId) là bắt buộc.',
    });
  }

  const sectionType = input.sectionType ?? existing.sectionType;
  if (!isCourseSectionType(sectionType)) {
    errors.push({
      field: 'sectionType',
      code: 'INVALID_SECTION_TYPE',
      message: 'Loại lớp học phần chỉ chấp nhận REGULAR, RETAKE hoặc IMPROVE.',
    });
  }

  const lopId = input.lopId !== undefined ? normalizeOptionalText(input.lopId) : existing.lopId;
  const lecturerId =
    input.lecturerId !== undefined ? normalizeOptionalText(input.lecturerId) : existing.lecturerId;

  if (existing.status === 'ACTIVE' && lecturerId === null) {
    errors.push({
      field: 'lecturerId',
      code: 'CANNOT_UNASSIGN_ACTIVE_LECTURER',
      message:
        'Không thể gỡ giảng viên khi lớp học phần đang ở trạng thái ACTIVE. Hãy chuyển trạng thái hoặc thay bằng giảng viên khác.',
    });
  }

  const { max, min } = validateCapacityFields(
    input.maxCapacity !== undefined ? input.maxCapacity : existing.maxCapacity,
    input.minCapacity !== undefined ? input.minCapacity : existing.minCapacity,
    errors
  );

  const startDate =
    input.startDate !== undefined ? normalizeOptionalText(input.startDate) : existing.startDate;
  const endDate =
    input.endDate !== undefined ? normalizeOptionalText(input.endDate) : existing.endDate;
  validateDateRangeFields(startDate, endDate, errors);

  if (maMH && hocKyId) {
    errors.push(
      ...validateCourseSectionReferences(
        {
          maMH,
          hocKyId,
          lopId,
          lecturerId,
          sectionCode,
          excludeSectionId: existing.id,
        },
        references
      )
    );
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    data: {
      sectionCode,
      sectionName:
        input.sectionName !== undefined
          ? normalizeOptionalText(input.sectionName)
          : existing.sectionName,
      maMH,
      hocKyId,
      lopId,
      lecturerId,
      sectionType: sectionType as CourseSectionType,
      maxCapacity: max,
      minCapacity: min,
      startDate,
      endDate,
      notes: input.notes !== undefined ? normalizeOptionalText(input.notes) : existing.notes,
    },
  };
}

/**
 * Validates status transition according to RBAC, terminal state lock, state machine,
 * and the mandatory ACTIVE => lecturerId IS NOT NULL rule.
 */
export function validateStatusChangeCourseSection(
  existing: CourseSection,
  input: ChangeCourseSectionStatusInput,
  actorRole: UserRole
): CourseSectionValidationResult<NormalizedStatusChange> {
  const errors: CourseSectionValidationError[] = [];

  if (!canRoleChangeCourseSectionStatus(actorRole)) {
    errors.push({
      field: 'role',
      code: 'FORBIDDEN_ROLE',
      message: 'Chỉ Quản trị viên (ADMIN) mới có quyền thay đổi trạng thái lớp học phần.',
    });
    return { valid: false, errors };
  }

  if (!isCourseSectionStatus(input.status)) {
    errors.push({
      field: 'status',
      code: 'INVALID_STATUS',
      message: 'Trạng thái đích không hợp lệ.',
    });
    return { valid: false, errors };
  }

  if (isTerminalCourseSectionStatus(existing.status)) {
    errors.push({
      field: 'status',
      code: 'TERMINAL_STATE_IMMUTABLE',
      message: `Lớp học phần đã ở trạng thái kết thúc (${existing.status}), không thể mở lại hoặc chuyển trạng thái. Hãy tạo lớp học phần mới nếu cần.`,
    });
    return { valid: false, errors };
  }

  if (existing.status === input.status) {
    errors.push({
      field: 'status',
      code: 'INVALID_STATUS_TRANSITION',
      message: `Lớp học phần đã ở trạng thái ${existing.status}.`,
    });
    return { valid: false, errors };
  }

  if (!canTransitionCourseSectionStatus(existing.status, input.status)) {
    errors.push({
      field: 'status',
      code: 'INVALID_STATUS_TRANSITION',
      message: `Không cho phép chuyển trạng thái từ ${existing.status} sang ${input.status}.`,
    });
    return { valid: false, errors };
  }

  if (input.status === 'ACTIVE' && !existing.lecturerId) {
    errors.push({
      field: 'lecturerId',
      code: 'ACTIVE_REQUIRES_LECTURER',
      message: 'Không thể kích hoạt lớp học phần (ACTIVE) khi chưa phân công giảng viên.',
    });
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    data: {
      fromStatus: existing.status,
      toStatus: input.status,
      reason: normalizeOptionalText(input.reason),
    },
  };
}

/**
 * Validates whether a CourseSection may be hard-deleted.
 */
export function validateDeleteCourseSection(
  existing: CourseSection,
  actorRole: UserRole
): CourseSectionValidationResult<{ id: string }> {
  const errors: CourseSectionValidationError[] = [];

  if (!canRoleMutateCourseSection(actorRole)) {
    errors.push({
      field: 'role',
      code: 'FORBIDDEN_ROLE',
      message: 'Chỉ Quản trị viên (ADMIN) mới có quyền xóa lớp học phần.',
    });
    return { valid: false, errors };
  }

  if (!canDeleteCourseSectionInStatus(existing.status)) {
    errors.push({
      field: 'status',
      code: 'DELETE_FORBIDDEN_IN_STATUS',
      message: `Chỉ được xóa lớp học phần ở trạng thái DRAFT hoặc CANCELLED (hiện tại: ${existing.status}).`,
    });
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    data: { id: existing.id },
  };
}
