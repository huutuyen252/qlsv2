import {
  ATTENDANCE_SESSION_DELETABLE_STATUSES,
  ATTENDANCE_SESSION_STATUSES,
  ATTENDANCE_STATUSES,
  AttendanceActorContext,
  AttendanceRecord,
  AttendanceSession,
  AttendanceSessionStatus,
  AttendanceStatus,
  AttendanceValidationError,
  AttendanceValidationResult,
  BulkAttendanceItemInput,
  CancelAttendanceSessionInput,
  CourseSectionStatus,
  CreateAttendanceSessionInput,
  EnrollmentStatus,
  LockAttendanceSessionInput,
  ReopenAttendanceSessionInput,
  UpdateAttendanceRecordInput,
  UpdateAttendanceSessionInput,
  UserRole,
} from '../types';

export const MAX_SESSION_TOPIC_LENGTH = 300;
export const MAX_SESSION_ROOM_LENGTH = 100;
export const MAX_SESSION_NOTES_LENGTH = 1000;
export const MAX_RECORD_NOTES_LENGTH = 500;
export const MAX_REASON_LENGTH = 500;
export const MIN_REASON_LENGTH = 3;

export const MIN_SESSION_NUMBER = 1;
export const MAX_SESSION_NUMBER = 10;
export const DEFAULT_SESSION_NUMBER = 1;

export const MIN_PERIODS_COUNT = 1;
export const MAX_PERIODS_COUNT = 15;
export const DEFAULT_PERIODS_COUNT = 3;

export const MIN_LATE_MINUTES = 1;
export const MAX_LATE_MINUTES = 300;

export const MAX_BULK_ATTENDANCE_RECORDS = 500;

/**
 * Approved Attendance Session state transitions (Decision #3):
 * - OPEN -> LOCKED (LECTURER own ACTIVE section / ADMIN ACTIVE|COMPLETED)
 * - OPEN -> CANCELLED (LECTURER own ACTIVE section / ADMIN, mandatory reason, 0 records)
 * - LOCKED -> OPEN (ADMIN ONLY REOPEN, mandatory reason, clears lockedBy/lockedAt, increments reopenCount)
 * - CANCELLED -> [] (terminal immutable)
 */
export const ATTENDANCE_SESSION_TRANSITIONS: Record<
  AttendanceSessionStatus,
  readonly AttendanceSessionStatus[]
> = {
  OPEN: ['LOCKED', 'CANCELLED'],
  LOCKED: ['OPEN'],
  CANCELLED: [],
};

/**
 * Server-managed or structural fields rejected when supplied by clients on session writes.
 */
export const IMMUTABLE_OR_DERIVED_SESSION_FIELDS = [
  'id',
  'courseSectionId',
  'sessionStatus',
  'takenBy',
  'lockedBy',
  'lockedAt',
  'cancelledBy',
  'cancelledAt',
  'cancelReason',
  'reopenCount',
  'lastReopenedBy',
  'lastReopenedAt',
  'lastReopenReason',
  'createdBy',
  'updatedBy',
  'createdAt',
  'updatedAt',
] as const;

export const DERIVED_SESSION_CREATE_FORBIDDEN_FIELDS = IMMUTABLE_OR_DERIVED_SESSION_FIELDS.filter(
  (f) => f !== 'courseSectionId'
);

/**
 * Server-managed or structural fields rejected when supplied by clients on record writes.
 */
export const IMMUTABLE_OR_DERIVED_RECORD_FIELDS = [
  'id',
  'sessionId',
  'enrollmentId',
  'markedBy',
  'markedAt',
  'createdBy',
  'updatedBy',
  'createdAt',
  'updatedAt',
] as const;

export const DERIVED_BULK_ITEM_FORBIDDEN_FIELDS = IMMUTABLE_OR_DERIVED_RECORD_FIELDS.filter(
  (f) => f !== 'enrollmentId'
);

// ============================================================================
// REFERENCE CONTEXTS & NORMALIZED OUTPUTS
// ============================================================================

export interface AttendanceSessionSectionContext {
  courseSectionId: string;
  sectionStatus: CourseSectionStatus;
  sectionLecturerId: string | null;
  /** True if another non-CANCELLED session already occupies (courseSectionId, sessionDate, sessionNumber) */
  slotAlreadyExists?: boolean;
  /** Number of attendance_records currently attached to this session */
  recordedCount?: number;
  /** Highest missedPeriods among all records currently attached to this session */
  maxRecordedMissedPeriods?: number;
  /** True if at least one LATE record exists in this session */
  hasLateRecord?: boolean;
  /** Highest missedPeriods among LATE records in this session (must stay strictly < periodsCount) */
  maxLateRecordedMissedPeriods?: number;
}

export interface AttendanceEnrollmentRefContext {
  enrollmentId: string;
  courseSectionId: string;
  maSV: string;
  enrollmentStatus: EnrollmentStatus;
}

export interface NormalizedCreateAttendanceSession {
  courseSectionId: string;
  sessionDate: string;
  sessionNumber: number;
  periodsCount: number;
  topic: string | null;
  room: string | null;
  notes: string | null;
}

export interface NormalizedUpdateAttendanceSession {
  sessionDate: string;
  sessionNumber: number;
  periodsCount: number;
  topic: string | null;
  room: string | null;
  notes: string | null;
}

export interface NormalizedLockAttendanceSession {
  notes: string | null;
}

export interface NormalizedReopenAttendanceSession {
  reason: string;
  clearLockedMetadata: true;
}

export interface NormalizedCancelAttendanceSession {
  reason: string;
}

export interface NormalizedAttendanceRecordMetrics {
  attendanceStatus: AttendanceStatus;
  missedPeriods: number;
  lateMinutes: number;
  excuseReason: string | null;
  notes: string | null;
}

export interface NormalizedBulkAttendanceItem extends NormalizedAttendanceRecordMetrics {
  enrollmentId: string;
  maSV: string;
}

export interface NormalizedBulkMarkAttendance {
  items: NormalizedBulkAttendanceItem[];
}

// ============================================================================
// TYPE GUARDS & DATE HELPERS
// ============================================================================

export function isAttendanceStatus(value: unknown): value is AttendanceStatus {
  return typeof value === 'string' && (ATTENDANCE_STATUSES as readonly string[]).includes(value);
}

export function isAttendanceSessionStatus(value: unknown): value is AttendanceSessionStatus {
  return (
    typeof value === 'string' && (ATTENDANCE_SESSION_STATUSES as readonly string[]).includes(value)
  );
}

export function isDeletableAttendanceSessionStatus(status: AttendanceSessionStatus): boolean {
  return ATTENDANCE_SESSION_DELETABLE_STATUSES.includes(status);
}

/**
 * Validates strict YYYY-MM-DD format AND real calendar date (e.g., rejects 2026-02-30).
 */
export function isValidIsoDateString(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

// ============================================================================
// RBAC HELPERS (PG / JSON / API PARITY)
// ============================================================================

export function canRoleViewAttendanceSession(
  role: UserRole,
  userId: string,
  context: {
    sectionLecturerId?: string | null;
    isStudentEnrolledInSection?: boolean;
  }
): boolean {
  if (role === 'ADMIN') return true;
  if (role === 'LECTURER') {
    return Boolean(context.sectionLecturerId && context.sectionLecturerId === userId);
  }
  if (role === 'STUDENT') {
    return Boolean(context.isStudentEnrolledInSection);
  }
  return false;
}

export function canRoleManageAttendanceSession(
  actor: AttendanceActorContext,
  ref: Pick<AttendanceSessionSectionContext, 'sectionLecturerId' | 'sectionStatus'>
): boolean {
  if (actor.role === 'ADMIN') {
    return ref.sectionStatus === 'ACTIVE' || ref.sectionStatus === 'COMPLETED';
  }
  if (actor.role === 'LECTURER') {
    return ref.sectionStatus === 'ACTIVE' && ref.sectionLecturerId === actor.userId;
  }
  return false;
}

export function canRoleReopenAttendanceSession(role: UserRole): boolean {
  return role === 'ADMIN';
}

export function canRoleDeleteAttendanceSession(role: UserRole): boolean {
  return role === 'ADMIN';
}

export function canRoleDeleteAttendanceRecord(role: UserRole): boolean {
  return role === 'ADMIN';
}

export function canRoleViewAttendanceRecord(
  role: UserRole,
  userId: string,
  context: {
    sectionLecturerId?: string | null;
    enrollmentMaSV?: string | null;
    actorStudentCode?: string | null;
  }
): boolean {
  if (role === 'ADMIN') return true;
  if (role === 'LECTURER') {
    return Boolean(context.sectionLecturerId && context.sectionLecturerId === userId);
  }
  if (role === 'STUDENT') {
    const own = (context.actorStudentCode || '').trim().toLowerCase();
    const target = (context.enrollmentMaSV || '').trim().toLowerCase();
    return Boolean(own && target && own === target);
  }
  return false;
}

// ============================================================================
// INTERNAL FIELD VALIDATORS
// ============================================================================

function rejectForbiddenFields(
  rawInput: Record<string, unknown>,
  forbiddenList: readonly string[],
  errors: AttendanceValidationError[],
  prefix: string = ''
): void {
  for (const key of Object.keys(rawInput)) {
    if (forbiddenList.includes(key) && rawInput[key] !== undefined) {
      errors.push({
        field: prefix ? `${prefix}${key}` : key,
        code: 'IMMUTABLE_FIELD_UPDATE',
        message: `Trường "${key}" do hệ thống quản lý hoặc bất biến, không được gửi trực tiếp từ client.`,
      });
    }
  }
}

function validateOptionalText(
  raw: unknown,
  field: string,
  label: string,
  maxLength: number,
  fallback: string | null,
  errors: AttendanceValidationError[]
): string | null {
  if (raw === undefined) return fallback;
  if (raw === null) return null;
  if (typeof raw !== 'string') {
    errors.push({
      field,
      code: 'INVALID_TEXT_LENGTH',
      message: `${label} phải là chuỗi ký tự.`,
    });
    return fallback;
  }
  const trimmed = raw.trim();
  if (trimmed.length > maxLength) {
    errors.push({
      field,
      code: 'INVALID_TEXT_LENGTH',
      message: `${label} không được vượt quá ${maxLength} ký tự.`,
    });
    return fallback;
  }
  return trimmed.length > 0 ? trimmed : null;
}

function validateMandatoryReason(
  raw: unknown,
  field: string,
  actionLabel: string,
  code: 'REASON_REQUIRED' | 'EXCUSE_REASON_REQUIRED',
  errors: AttendanceValidationError[]
): string {
  if (typeof raw !== 'string') {
    errors.push({
      field,
      code,
      message: `Bắt buộc nhập lý do khi ${actionLabel}.`,
    });
    return '';
  }
  const trimmed = raw.trim();
  if (trimmed.length < MIN_REASON_LENGTH) {
    errors.push({
      field,
      code,
      message: `Lý do ${actionLabel} phải có tối thiểu ${MIN_REASON_LENGTH} ký tự.`,
    });
    return '';
  }
  if (trimmed.length > MAX_REASON_LENGTH) {
    errors.push({
      field,
      code: 'INVALID_TEXT_LENGTH',
      message: `Lý do ${actionLabel} không được vượt quá ${MAX_REASON_LENGTH} ký tự.`,
    });
    return '';
  }
  return trimmed;
}

function validateBoundedInteger(
  raw: unknown,
  field: string,
  label: string,
  min: number,
  max: number,
  fallback: number,
  errorCode: 'INVALID_SESSION_NUMBER' | 'INVALID_PERIODS_COUNT' | 'INVALID_ATTENDANCE_METRICS',
  errors: AttendanceValidationError[]
): number {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max) {
    errors.push({
      field,
      code: errorCode,
      message: `${label} phải là số nguyên trong khoảng [${min}, ${max}].`,
    });
    return fallback;
  }
  return raw;
}

function validateEnrollmentEligibleForAttendance(
  enrollmentStatus: EnrollmentStatus,
  sectionStatus: CourseSectionStatus,
  actorRole: UserRole
): boolean {
  if (enrollmentStatus === 'ENROLLED') return true;
  if (
    actorRole === 'ADMIN' &&
    sectionStatus === 'COMPLETED' &&
    (enrollmentStatus === 'COMPLETED' || enrollmentStatus === 'FAILED')
  ) {
    return true;
  }
  return false;
}

/**
 * Validates and normalizes (attendanceStatus, missedPeriods, lateMinutes, excuseReason, notes)
 * strictly enforcing Decision #4 rules against the parent session's `periodsCount`.
 */
function validateStatusAndMetrics(
  params: {
    status: AttendanceStatus;
    rawMissedPeriods: unknown;
    rawLateMinutes: unknown;
    rawExcuseReason: unknown;
    rawNotes: unknown;
    periodsCount: number;
    fallbackMissed?: number;
    fallbackLate?: number;
    fallbackExcuse?: string | null;
    fallbackNotes?: string | null;
    statusChanged: boolean;
    fieldPrefix?: string;
  },
  errors: AttendanceValidationError[]
): NormalizedAttendanceRecordMetrics {
  const p = params.fieldPrefix || '';
  const { status, periodsCount, statusChanged } = params;

  let missedPeriods = 0;
  let lateMinutes = 0;
  let excuseReason: string | null = null;

  if (status === 'PRESENT') {
    if (params.rawMissedPeriods !== undefined && params.rawMissedPeriods !== null) {
      if (
        typeof params.rawMissedPeriods !== 'number' ||
        !Number.isInteger(params.rawMissedPeriods) ||
        params.rawMissedPeriods !== 0
      ) {
        errors.push({
          field: `${p}missedPeriods`,
          code: 'INVALID_ATTENDANCE_METRICS',
          message: 'Trạng thái PRESENT bắt buộc số tiết vắng (missedPeriods) bằng 0.',
        });
      }
    }
    if (params.rawLateMinutes !== undefined && params.rawLateMinutes !== null) {
      if (
        typeof params.rawLateMinutes !== 'number' ||
        !Number.isInteger(params.rawLateMinutes) ||
        params.rawLateMinutes !== 0
      ) {
        errors.push({
          field: `${p}lateMinutes`,
          code: 'INVALID_ATTENDANCE_METRICS',
          message: 'Trạng thái PRESENT bắt buộc số phút đi muộn (lateMinutes) bằng 0.',
        });
      }
    }
    missedPeriods = 0;
    lateMinutes = 0;
    excuseReason = null;
  } else if (status === 'ABSENT') {
    const defaultMissed =
      statusChanged || params.fallbackMissed === undefined || params.fallbackMissed < 1
        ? periodsCount
        : params.fallbackMissed;
    missedPeriods = validateBoundedInteger(
      params.rawMissedPeriods === null ? undefined : params.rawMissedPeriods,
      `${p}missedPeriods`,
      'Số tiết vắng',
      1,
      periodsCount,
      defaultMissed,
      'INVALID_ATTENDANCE_METRICS',
      errors
    );
    if (params.rawLateMinutes !== undefined && params.rawLateMinutes !== null) {
      if (
        typeof params.rawLateMinutes !== 'number' ||
        !Number.isInteger(params.rawLateMinutes) ||
        params.rawLateMinutes !== 0
      ) {
        errors.push({
          field: `${p}lateMinutes`,
          code: 'INVALID_ATTENDANCE_METRICS',
          message: 'Trạng thái ABSENT bắt buộc số phút đi muộn (lateMinutes) bằng 0.',
        });
      }
    }
    lateMinutes = 0;
    excuseReason = validateOptionalText(
      params.rawExcuseReason,
      `${p}excuseReason`,
      'Lý do vắng',
      MAX_REASON_LENGTH,
      statusChanged ? null : (params.fallbackExcuse ?? null),
      errors
    );
  } else if (status === 'EXCUSED') {
    const defaultMissed =
      statusChanged || params.fallbackMissed === undefined || params.fallbackMissed < 1
        ? periodsCount
        : params.fallbackMissed;
    missedPeriods = validateBoundedInteger(
      params.rawMissedPeriods === null ? undefined : params.rawMissedPeriods,
      `${p}missedPeriods`,
      'Số tiết vắng có phép',
      1,
      periodsCount,
      defaultMissed,
      'INVALID_ATTENDANCE_METRICS',
      errors
    );
    if (params.rawLateMinutes !== undefined && params.rawLateMinutes !== null) {
      if (
        typeof params.rawLateMinutes !== 'number' ||
        !Number.isInteger(params.rawLateMinutes) ||
        params.rawLateMinutes !== 0
      ) {
        errors.push({
          field: `${p}lateMinutes`,
          code: 'INVALID_ATTENDANCE_METRICS',
          message: 'Trạng thái EXCUSED bắt buộc số phút đi muộn (lateMinutes) bằng 0.',
        });
      }
    }
    lateMinutes = 0;
    const rawExcuse =
      params.rawExcuseReason === undefined && !statusChanged
        ? params.fallbackExcuse
        : params.rawExcuseReason;
    excuseReason = validateMandatoryReason(
      rawExcuse,
      `${p}excuseReason`,
      'ghi nhận vắng có phép (EXCUSED)',
      'EXCUSE_REASON_REQUIRED',
      errors
    );
  } else {
    // LATE: lateMinutes in [1, 300], missedPeriods in [0, periodsCount - 1]
    const effectiveLateRaw =
      params.rawLateMinutes === undefined && !statusChanged
        ? params.fallbackLate
        : params.rawLateMinutes;
    if (
      typeof effectiveLateRaw !== 'number' ||
      !Number.isInteger(effectiveLateRaw) ||
      effectiveLateRaw < MIN_LATE_MINUTES ||
      effectiveLateRaw > MAX_LATE_MINUTES
    ) {
      errors.push({
        field: `${p}lateMinutes`,
        code: 'INVALID_ATTENDANCE_METRICS',
        message: `Trạng thái LATE bắt buộc số phút đi muộn (lateMinutes) là số nguyên từ ${MIN_LATE_MINUTES} đến ${MAX_LATE_MINUTES}.`,
      });
      lateMinutes = 0;
    } else {
      lateMinutes = effectiveLateRaw;
    }

    const maxLateMissed = Math.max(0, periodsCount - 1);
    const defaultMissed = statusChanged ? 0 : (params.fallbackMissed ?? 0);
    const rawMissedVal =
      params.rawMissedPeriods === undefined || params.rawMissedPeriods === null
        ? defaultMissed
        : params.rawMissedPeriods;
    if (
      typeof rawMissedVal !== 'number' ||
      !Number.isInteger(rawMissedVal) ||
      rawMissedVal < 0 ||
      rawMissedVal > maxLateMissed
    ) {
      errors.push({
        field: `${p}missedPeriods`,
        code: 'INVALID_ATTENDANCE_METRICS',
        message:
          periodsCount <= 1
            ? 'Buổi học có 1 tiết không thể ghi nhận số tiết vắng >= 1 với trạng thái LATE (hãy dùng ABSENT/EXCUSED).'
            : `Trạng thái LATE chỉ chấp nhận missedPeriods là số nguyên từ 0 đến ${maxLateMissed} (< ${periodsCount} tiết của buổi học).`,
      });
      missedPeriods = 0;
    } else {
      missedPeriods = rawMissedVal;
    }

    excuseReason = validateOptionalText(
      params.rawExcuseReason,
      `${p}excuseReason`,
      'Lý do đi muộn',
      MAX_REASON_LENGTH,
      statusChanged ? null : (params.fallbackExcuse ?? null),
      errors
    );
  }

  const notes = validateOptionalText(
    params.rawNotes,
    `${p}notes`,
    'Ghi chú điểm danh',
    MAX_RECORD_NOTES_LENGTH,
    params.fallbackNotes ?? null,
    errors
  );

  return {
    attendanceStatus: status,
    missedPeriods,
    lateMinutes,
    excuseReason,
    notes,
  };
}

// ============================================================================
// PURE SESSION VALIDATORS (PG / JSON PARITY)
// ============================================================================

export function validateCreateAttendanceSession(
  input: CreateAttendanceSessionInput & Record<string, unknown>,
  ref: AttendanceSessionSectionContext | null,
  actor: AttendanceActorContext
): AttendanceValidationResult<NormalizedCreateAttendanceSession> {
  const errors: AttendanceValidationError[] = [];

  if (actor.role === 'STUDENT') {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Sinh viên không có quyền tạo buổi điểm danh.',
        },
      ],
    };
  }

  rejectForbiddenFields(input, DERIVED_SESSION_CREATE_FORBIDDEN_FIELDS, errors);

  const courseSectionId =
    typeof input.courseSectionId === 'string' ? input.courseSectionId.trim() : '';
  if (!courseSectionId) {
    errors.push({
      field: 'courseSectionId',
      code: 'MISSING_REQUIRED_FIELD',
      message: 'Mã lớp học phần (courseSectionId) là bắt buộc.',
    });
  } else if (!ref) {
    errors.push({
      field: 'courseSectionId',
      code: 'INVALID_REFERENCE_SECTION',
      message: `Không tìm thấy lớp học phần "${courseSectionId}".`,
    });
  } else {
    if (actor.role === 'LECTURER' && ref.sectionLecturerId !== actor.userId) {
      return {
        valid: false,
        errors: [
          {
            field: 'role',
            code: 'FORBIDDEN_ROLE',
            message: 'Giảng viên chỉ được tạo buổi điểm danh cho lớp học phần mình phụ trách.',
          },
        ],
      };
    }
    if (!canRoleManageAttendanceSession(actor, ref)) {
      errors.push({
        field: 'courseSectionId',
        code: 'SECTION_NOT_ELIGIBLE_FOR_ATTENDANCE',
        message: `Lớp học phần ở trạng thái ${ref.sectionStatus} không đủ điều kiện mở buổi điểm danh.`,
      });
    }
    if (ref.slotAlreadyExists) {
      errors.push({
        field: 'sessionNumber',
        code: 'DUPLICATE_ATTENDANCE_SESSION',
        message: 'Lớp học phần đã có buổi điểm danh đang hoạt động ở cùng ngày và ca học này.',
      });
    }
  }

  const sessionDate = typeof input.sessionDate === 'string' ? input.sessionDate.trim() : '';
  if (!sessionDate) {
    errors.push({
      field: 'sessionDate',
      code: 'MISSING_REQUIRED_FIELD',
      message: 'Ngày điểm danh (sessionDate) là bắt buộc.',
    });
  } else if (!isValidIsoDateString(sessionDate)) {
    errors.push({
      field: 'sessionDate',
      code: 'INVALID_DATE_FORMAT',
      message: `Ngày điểm danh "${sessionDate}" không hợp lệ (yêu cầu định dạng YYYY-MM-DD thực tế).`,
    });
  }

  const sessionNumber = validateBoundedInteger(
    input.sessionNumber,
    'sessionNumber',
    'Ca/buổi học (sessionNumber)',
    MIN_SESSION_NUMBER,
    MAX_SESSION_NUMBER,
    DEFAULT_SESSION_NUMBER,
    'INVALID_SESSION_NUMBER',
    errors
  );

  const periodsCount = validateBoundedInteger(
    input.periodsCount,
    'periodsCount',
    'Số tiết của buổi học (periodsCount)',
    MIN_PERIODS_COUNT,
    MAX_PERIODS_COUNT,
    DEFAULT_PERIODS_COUNT,
    'INVALID_PERIODS_COUNT',
    errors
  );

  const topic = validateOptionalText(
    input.topic,
    'topic',
    'Nội dung bài giảng',
    MAX_SESSION_TOPIC_LENGTH,
    null,
    errors
  );
  const room = validateOptionalText(
    input.room,
    'room',
    'Phòng học',
    MAX_SESSION_ROOM_LENGTH,
    null,
    errors
  );
  const notes = validateOptionalText(
    input.notes,
    'notes',
    'Ghi chú buổi học',
    MAX_SESSION_NOTES_LENGTH,
    null,
    errors
  );

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    data: {
      courseSectionId,
      sessionDate,
      sessionNumber,
      periodsCount,
      topic,
      room,
      notes,
    },
    errors: [],
  };
}

export function validateUpdateAttendanceSession(
  existing: AttendanceSession,
  input: UpdateAttendanceSessionInput & Record<string, unknown>,
  ref: AttendanceSessionSectionContext,
  actor: AttendanceActorContext
): AttendanceValidationResult<NormalizedUpdateAttendanceSession> {
  const errors: AttendanceValidationError[] = [];

  if (actor.role === 'STUDENT') {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Sinh viên không có quyền chỉnh sửa buổi điểm danh.',
        },
      ],
    };
  }

  if (actor.role === 'LECTURER' && ref.sectionLecturerId !== actor.userId) {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Giảng viên chỉ được chỉnh sửa buổi điểm danh cho lớp học phần mình phụ trách.',
        },
      ],
    };
  }

  rejectForbiddenFields(input, IMMUTABLE_OR_DERIVED_SESSION_FIELDS, errors);

  if (existing.sessionStatus !== 'OPEN') {
    errors.push({
      field: 'sessionStatus',
      code: 'SESSION_NOT_EDITABLE',
      message: `Chỉ được chỉnh sửa buổi điểm danh ở trạng thái OPEN (hiện tại: ${existing.sessionStatus}).`,
    });
  }

  if (!canRoleManageAttendanceSession(actor, ref)) {
    errors.push({
      field: 'courseSectionId',
      code: 'SECTION_NOT_ELIGIBLE_FOR_ATTENDANCE',
      message: `Lớp học phần ở trạng thái ${ref.sectionStatus} không cho phép vai trò ${actor.role} sửa buổi điểm danh.`,
    });
  }

  const sessionDate =
    input.sessionDate === undefined
      ? existing.sessionDate
      : typeof input.sessionDate === 'string'
        ? input.sessionDate.trim()
        : '';

  if (input.sessionDate !== undefined && !isValidIsoDateString(sessionDate)) {
    errors.push({
      field: 'sessionDate',
      code: 'INVALID_DATE_FORMAT',
      message: `Ngày điểm danh "${sessionDate}" không hợp lệ (yêu cầu định dạng YYYY-MM-DD thực tế).`,
    });
  }

  const sessionNumber = validateBoundedInteger(
    input.sessionNumber,
    'sessionNumber',
    'Ca/buổi học (sessionNumber)',
    MIN_SESSION_NUMBER,
    MAX_SESSION_NUMBER,
    existing.sessionNumber,
    'INVALID_SESSION_NUMBER',
    errors
  );

  if (ref.slotAlreadyExists) {
    errors.push({
      field: 'sessionNumber',
      code: 'DUPLICATE_ATTENDANCE_SESSION',
      message: 'Ngày và ca học mới đã trùng với một buổi điểm danh đang hoạt động khác của lớp.',
    });
  }

  const periodsCount = validateBoundedInteger(
    input.periodsCount,
    'periodsCount',
    'Số tiết của buổi học (periodsCount)',
    MIN_PERIODS_COUNT,
    MAX_PERIODS_COUNT,
    existing.periodsCount,
    'INVALID_PERIODS_COUNT',
    errors
  );

  const maxMissed = ref.maxRecordedMissedPeriods ?? 0;
  const maxLateMissed = ref.maxLateRecordedMissedPeriods ?? 0;
  if (periodsCount < maxMissed) {
    errors.push({
      field: 'periodsCount',
      code: 'PERIODS_COUNT_BELOW_RECORDED_MISSED',
      message: `Không thể giảm số tiết buổi học xuống ${periodsCount} vì đã có sinh viên ghi nhận vắng ${maxMissed} tiết.`,
    });
  } else if (ref.hasLateRecord && periodsCount <= maxLateMissed) {
    errors.push({
      field: 'periodsCount',
      code: 'PERIODS_COUNT_BELOW_RECORDED_MISSED',
      message: `Không thể giảm số tiết buổi học xuống ${periodsCount} vì đã có bản ghi LATE với ${maxLateMissed} tiết vắng.`,
    });
  }

  const topic = validateOptionalText(
    input.topic,
    'topic',
    'Nội dung bài giảng',
    MAX_SESSION_TOPIC_LENGTH,
    existing.topic,
    errors
  );
  const room = validateOptionalText(
    input.room,
    'room',
    'Phòng học',
    MAX_SESSION_ROOM_LENGTH,
    existing.room,
    errors
  );
  const notes = validateOptionalText(
    input.notes,
    'notes',
    'Ghi chú buổi học',
    MAX_SESSION_NOTES_LENGTH,
    existing.notes,
    errors
  );

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    data: {
      sessionDate,
      sessionNumber,
      periodsCount,
      topic,
      room,
      notes,
    },
    errors: [],
  };
}

export function validateLockAttendanceSession(
  existing: AttendanceSession,
  input: LockAttendanceSessionInput | undefined,
  ref: AttendanceSessionSectionContext,
  actor: AttendanceActorContext
): AttendanceValidationResult<NormalizedLockAttendanceSession> {
  const errors: AttendanceValidationError[] = [];

  if (actor.role === 'STUDENT') {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Sinh viên không có quyền chốt buổi điểm danh.',
        },
      ],
    };
  }

  if (actor.role === 'LECTURER' && ref.sectionLecturerId !== actor.userId) {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Giảng viên chỉ được chốt buổi điểm danh cho lớp học phần mình phụ trách.',
        },
      ],
    };
  }

  if (existing.sessionStatus === 'LOCKED') {
    errors.push({
      field: 'sessionStatus',
      code: 'SESSION_ALREADY_LOCKED',
      message: 'Buổi điểm danh này đã được chốt khóa (LOCKED) trước đó.',
    });
  } else if (existing.sessionStatus !== 'OPEN') {
    errors.push({
      field: 'sessionStatus',
      code: 'INVALID_STATUS_TRANSITION',
      message: `Chỉ có thể chốt buổi điểm danh từ trạng thái OPEN (hiện tại: ${existing.sessionStatus}).`,
    });
  }

  if (!canRoleManageAttendanceSession(actor, ref)) {
    errors.push({
      field: 'courseSectionId',
      code: 'SECTION_NOT_ELIGIBLE_FOR_ATTENDANCE',
      message: `Lớp học phần ở trạng thái ${ref.sectionStatus} không đủ điều kiện chốt buổi điểm danh.`,
    });
  }

  const notes = validateOptionalText(
    input?.notes,
    'notes',
    'Ghi chú buổi học',
    MAX_SESSION_NOTES_LENGTH,
    existing.notes,
    errors
  );

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return { valid: true, data: { notes }, errors: [] };
}

export function validateReopenAttendanceSession(
  existing: AttendanceSession,
  input: ReopenAttendanceSessionInput,
  ref: AttendanceSessionSectionContext,
  actor: AttendanceActorContext
): AttendanceValidationResult<NormalizedReopenAttendanceSession> {
  const errors: AttendanceValidationError[] = [];

  if (!canRoleReopenAttendanceSession(actor.role)) {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Chỉ ADMIN mới có quyền mở lại (REOPEN) buổi điểm danh đã chốt.',
        },
      ],
    };
  }

  if (existing.sessionStatus !== 'LOCKED') {
    errors.push({
      field: 'sessionStatus',
      code: 'INVALID_STATUS_TRANSITION',
      message: `Chỉ có thể mở lại (REOPEN) từ trạng thái LOCKED (hiện tại: ${existing.sessionStatus}).`,
    });
  }

  if (ref.sectionStatus !== 'ACTIVE' && ref.sectionStatus !== 'COMPLETED') {
    errors.push({
      field: 'courseSectionId',
      code: 'SECTION_NOT_ELIGIBLE_FOR_ATTENDANCE',
      message: `Không thể mở lại buổi điểm danh khi lớp học phần ở trạng thái ${ref.sectionStatus}.`,
    });
  }

  const reason = validateMandatoryReason(
    input?.reason,
    'reason',
    'mở lại (REOPEN) buổi điểm danh đã chốt',
    'REASON_REQUIRED',
    errors
  );

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    data: { reason, clearLockedMetadata: true },
    errors: [],
  };
}

export function validateCancelAttendanceSession(
  existing: AttendanceSession,
  input: CancelAttendanceSessionInput,
  ref: AttendanceSessionSectionContext,
  actor: AttendanceActorContext
): AttendanceValidationResult<NormalizedCancelAttendanceSession> {
  const errors: AttendanceValidationError[] = [];

  if (actor.role === 'STUDENT') {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Sinh viên không có quyền hủy buổi điểm danh.',
        },
      ],
    };
  }

  if (actor.role === 'LECTURER' && ref.sectionLecturerId !== actor.userId) {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Giảng viên chỉ được hủy buổi điểm danh cho lớp học phần mình phụ trách.',
        },
      ],
    };
  }

  if (existing.sessionStatus !== 'OPEN') {
    errors.push({
      field: 'sessionStatus',
      code: 'INVALID_STATUS_TRANSITION',
      message: `Chỉ có thể hủy buổi điểm danh khi đang ở trạng thái OPEN (hiện tại: ${existing.sessionStatus}).`,
    });
  }

  if (!canRoleManageAttendanceSession(actor, ref)) {
    errors.push({
      field: 'courseSectionId',
      code: 'SECTION_NOT_ELIGIBLE_FOR_ATTENDANCE',
      message: `Lớp học phần ở trạng thái ${ref.sectionStatus} không đủ điều kiện hủy buổi điểm danh.`,
    });
  }

  if ((ref.recordedCount ?? 0) > 0) {
    errors.push({
      field: 'sessionId',
      code: 'SESSION_HAS_RECORDS',
      message: `Không thể hủy buổi điểm danh đã có ${ref.recordedCount} bản ghi điểm danh sinh viên.`,
    });
  }

  const reason = validateMandatoryReason(
    input?.reason,
    'reason',
    'hủy buổi điểm danh',
    'REASON_REQUIRED',
    errors
  );

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return { valid: true, data: { reason }, errors: [] };
}

export function validateDeleteAttendanceSession(
  existing: AttendanceSession,
  ref: Pick<AttendanceSessionSectionContext, 'recordedCount'>,
  actor: AttendanceActorContext
): AttendanceValidationResult<{ id: string }> {
  if (!canRoleDeleteAttendanceSession(actor.role)) {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Chỉ ADMIN mới có quyền xóa buổi điểm danh.',
        },
      ],
    };
  }

  if (!isDeletableAttendanceSessionStatus(existing.sessionStatus)) {
    return {
      valid: false,
      errors: [
        {
          field: 'sessionStatus',
          code: 'DELETE_FORBIDDEN_IN_STATUS',
          message: `Chỉ được phép xóa buổi điểm danh ở trạng thái OPEN hoặc CANCELLED (hiện tại: ${existing.sessionStatus}).`,
        },
      ],
    };
  }

  if ((ref.recordedCount ?? 0) > 0) {
    return {
      valid: false,
      errors: [
        {
          field: 'sessionId',
          code: 'SESSION_HAS_RECORDS',
          message: `Không thể xóa buổi điểm danh vì đang có ${ref.recordedCount} bản ghi điểm danh tham chiếu.`,
        },
      ],
    };
  }

  return { valid: true, data: { id: existing.id }, errors: [] };
}

// ============================================================================
// PURE RECORD & BULK ROLL-CALL VALIDATORS (PG / JSON PARITY)
// ============================================================================

export function validateBulkMarkAttendance(
  session: AttendanceSession,
  rawItems: readonly (BulkAttendanceItemInput & Record<string, unknown>)[],
  enrollmentRefsById: ReadonlyMap<string, AttendanceEnrollmentRefContext>,
  sectionRef: Pick<AttendanceSessionSectionContext, 'courseSectionId' | 'sectionStatus' | 'sectionLecturerId'>,
  actor: AttendanceActorContext
): AttendanceValidationResult<NormalizedBulkMarkAttendance> {
  const errors: AttendanceValidationError[] = [];

  if (actor.role === 'STUDENT') {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Sinh viên không có quyền ghi nhận điểm danh.',
        },
      ],
    };
  }

  if (actor.role === 'LECTURER' && sectionRef.sectionLecturerId !== actor.userId) {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Giảng viên chỉ được điểm danh cho lớp học phần mình phụ trách.',
        },
      ],
    };
  }

  if (session.sessionStatus !== 'OPEN') {
    errors.push({
      field: 'sessionStatus',
      code: 'SESSION_NOT_EDITABLE',
      message: `Chỉ có thể chấm điểm danh khi buổi học đang ở trạng thái OPEN (hiện tại: ${session.sessionStatus}).`,
    });
  }

  if (!canRoleManageAttendanceSession(actor, sectionRef)) {
    errors.push({
      field: 'courseSectionId',
      code: 'SECTION_NOT_ELIGIBLE_FOR_ATTENDANCE',
      message: `Lớp học phần ở trạng thái ${sectionRef.sectionStatus} không đủ điều kiện điểm danh.`,
    });
  }

  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    errors.push({
      field: 'items',
      code: 'MISSING_REQUIRED_FIELD',
      message: 'Danh sách điểm danh (items) phải chứa ít nhất 1 sinh viên.',
    });
    return { valid: false, errors };
  }

  if (rawItems.length > MAX_BULK_ATTENDANCE_RECORDS) {
    errors.push({
      field: 'items',
      code: 'INVALID_ATTENDANCE_METRICS',
      message: `Tối đa ${MAX_BULK_ATTENDANCE_RECORDS} sinh viên cho mỗi lượt điểm danh hàng loạt.`,
    });
    return { valid: false, errors };
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  const seenEnrollmentIds = new Set<string>();
  const normalizedItems: NormalizedBulkAttendanceItem[] = [];

  for (let i = 0; i < rawItems.length; i++) {
    const raw = rawItems[i];
    const prefix = `items[${i}].`;

    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      errors.push({
        field: `items[${i}]`,
        code: 'MISSING_REQUIRED_FIELD',
        message: `Phần tử điểm danh thứ ${i + 1} không hợp lệ.`,
      });
      continue;
    }

    rejectForbiddenFields(raw, DERIVED_BULK_ITEM_FORBIDDEN_FIELDS, errors, prefix);

    const enrollmentId = typeof raw.enrollmentId === 'string' ? raw.enrollmentId.trim() : '';
    if (!enrollmentId) {
      errors.push({
        field: `${prefix}enrollmentId`,
        code: 'MISSING_REQUIRED_FIELD',
        message: 'Mã ghi danh (enrollmentId) là bắt buộc.',
      });
      continue;
    }

    if (seenEnrollmentIds.has(enrollmentId)) {
      errors.push({
        field: `${prefix}enrollmentId`,
        code: 'DUPLICATE_ENROLLMENT_IN_BATCH',
        message: `Mã ghi danh "${enrollmentId}" bị trùng lặp trong cùng danh sách điểm danh.`,
      });
      continue;
    }
    seenEnrollmentIds.add(enrollmentId);

    const enrRef = enrollmentRefsById.get(enrollmentId);
    if (!enrRef) {
      errors.push({
        field: `${prefix}enrollmentId`,
        code: 'INVALID_REFERENCE_ENROLLMENT',
        message: `Không tìm thấy bản ghi ghi danh "${enrollmentId}".`,
      });
      continue;
    }

    if (enrRef.courseSectionId !== session.courseSectionId) {
      errors.push({
        field: `${prefix}enrollmentId`,
        code: 'ENROLLMENT_SECTION_MISMATCH',
        message: `[${enrRef.maSV}] Ghi danh "${enrollmentId}" không thuộc lớp học phần của buổi điểm danh này.`,
      });
      continue;
    }

    if (
      !validateEnrollmentEligibleForAttendance(
        enrRef.enrollmentStatus,
        sectionRef.sectionStatus,
        actor.role
      )
    ) {
      errors.push({
        field: `${prefix}enrollmentId`,
        code: 'ENROLLMENT_NOT_ELIGIBLE_FOR_ATTENDANCE',
        message: `[${enrRef.maSV}] Ghi danh ở trạng thái ${enrRef.enrollmentStatus} không đủ điều kiện điểm danh.`,
      });
      continue;
    }

    if (!isAttendanceStatus(raw.attendanceStatus)) {
      errors.push({
        field: `${prefix}attendanceStatus`,
        code: 'INVALID_ATTENDANCE_STATUS',
        message: `[${enrRef.maSV}] Trạng thái điểm danh không hợp lệ. Chỉ chấp nhận: ${ATTENDANCE_STATUSES.join(', ')}.`,
      });
      continue;
    }

    const metrics = validateStatusAndMetrics(
      {
        status: raw.attendanceStatus,
        rawMissedPeriods: raw.missedPeriods,
        rawLateMinutes: raw.lateMinutes,
        rawExcuseReason: raw.excuseReason,
        rawNotes: raw.notes,
        periodsCount: session.periodsCount,
        statusChanged: true,
        fieldPrefix: prefix,
      },
      errors
    );

    normalizedItems.push({
      enrollmentId,
      maSV: enrRef.maSV,
      ...metrics,
    });
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    data: { items: normalizedItems },
    errors: [],
  };
}

export function validateUpdateAttendanceRecord(
  existing: AttendanceRecord,
  session: AttendanceSession,
  input: UpdateAttendanceRecordInput & Record<string, unknown>,
  sectionRef: Pick<AttendanceSessionSectionContext, 'courseSectionId' | 'sectionStatus' | 'sectionLecturerId'>,
  enrollmentRef: AttendanceEnrollmentRefContext,
  actor: AttendanceActorContext
): AttendanceValidationResult<NormalizedAttendanceRecordMetrics> {
  const errors: AttendanceValidationError[] = [];

  if (actor.role === 'STUDENT') {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Sinh viên không có quyền cập nhật điểm danh.',
        },
      ],
    };
  }

  if (actor.role === 'LECTURER' && sectionRef.sectionLecturerId !== actor.userId) {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Giảng viên chỉ được sửa điểm danh cho lớp học phần mình phụ trách.',
        },
      ],
    };
  }

  rejectForbiddenFields(input, IMMUTABLE_OR_DERIVED_RECORD_FIELDS, errors);

  if (session.sessionStatus !== 'OPEN') {
    errors.push({
      field: 'sessionStatus',
      code: 'SESSION_NOT_EDITABLE',
      message: `Chỉ được sửa bản ghi điểm danh khi buổi học đang ở trạng thái OPEN (hiện tại: ${session.sessionStatus}).`,
    });
  }

  if (!canRoleManageAttendanceSession(actor, sectionRef)) {
    errors.push({
      field: 'courseSectionId',
      code: 'SECTION_NOT_ELIGIBLE_FOR_ATTENDANCE',
      message: `Lớp học phần ở trạng thái ${sectionRef.sectionStatus} không cho phép sửa điểm danh.`,
    });
  }

  if (enrollmentRef.courseSectionId !== session.courseSectionId) {
    errors.push({
      field: 'enrollmentId',
      code: 'ENROLLMENT_SECTION_MISMATCH',
      message: 'Bản ghi ghi danh không thuộc lớp học phần của buổi điểm danh này.',
    });
  } else if (
    !validateEnrollmentEligibleForAttendance(
      enrollmentRef.enrollmentStatus,
      sectionRef.sectionStatus,
      actor.role
    )
  ) {
    errors.push({
      field: 'enrollmentId',
      code: 'ENROLLMENT_NOT_ELIGIBLE_FOR_ATTENDANCE',
      message: `Ghi danh đang ở trạng thái ${enrollmentRef.enrollmentStatus}, không đủ điều kiện cập nhật điểm danh.`,
    });
  }

  let nextStatus: AttendanceStatus = existing.attendanceStatus;
  if (input.attendanceStatus !== undefined) {
    if (!isAttendanceStatus(input.attendanceStatus)) {
      errors.push({
        field: 'attendanceStatus',
        code: 'INVALID_ATTENDANCE_STATUS',
        message: `Trạng thái điểm danh không hợp lệ. Chỉ chấp nhận: ${ATTENDANCE_STATUSES.join(', ')}.`,
      });
    } else {
      nextStatus = input.attendanceStatus;
    }
  }

  const statusChanged = nextStatus !== existing.attendanceStatus;
  const normalized = validateStatusAndMetrics(
    {
      status: nextStatus,
      rawMissedPeriods: input.missedPeriods,
      rawLateMinutes: input.lateMinutes,
      rawExcuseReason: input.excuseReason,
      rawNotes: input.notes,
      periodsCount: session.periodsCount,
      fallbackMissed: existing.missedPeriods,
      fallbackLate: existing.lateMinutes,
      fallbackExcuse: existing.excuseReason,
      fallbackNotes: existing.notes,
      statusChanged,
    },
    errors
  );

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return { valid: true, data: normalized, errors: [] };
}

export function validateDeleteAttendanceRecord(
  existing: AttendanceRecord,
  session: AttendanceSession,
  actor: AttendanceActorContext
): AttendanceValidationResult<{ id: string }> {
  if (!canRoleDeleteAttendanceRecord(actor.role)) {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Chỉ ADMIN mới có quyền xóa bản ghi điểm danh.',
        },
      ],
    };
  }

  if (session.sessionStatus !== 'OPEN') {
    return {
      valid: false,
      errors: [
        {
          field: 'sessionStatus',
          code: 'SESSION_NOT_EDITABLE',
          message: `Chỉ được xóa bản ghi điểm danh khi buổi học ở trạng thái OPEN (hiện tại: ${session.sessionStatus}).`,
        },
      ],
    };
  }

  return { valid: true, data: { id: existing.id }, errors: [] };
}
