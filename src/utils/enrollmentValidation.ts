import {
  BulkEnrollByClassInput,
  ChangeEnrollmentStatusInput,
  CourseSectionStatus,
  CourseSectionType,
  CreateEnrollmentInput,
  ENROLLMENT_ACTIVE_STATUSES,
  ENROLLMENT_CAPACITY_STATUSES,
  ENROLLMENT_ENABLED_SOURCES_PHASE33,
  ENROLLMENT_HISTORY_STATUSES,
  ENROLLMENT_INITIAL_STATUSES,
  ENROLLMENT_REGISTRATION_SOURCES,
  ENROLLMENT_REGISTRATION_TYPES,
  ENROLLMENT_SECTION_UNIQUENESS_STATUSES,
  ENROLLMENT_STATUSES,
  ENROLLMENT_TERMINAL_STATUSES,
  Enrollment,
  EnrollmentActiveStatus,
  EnrollmentCapacityStatus,
  EnrollmentHistoryStatus,
  EnrollmentInitialStatus,
  EnrollmentRegistrationSource,
  EnrollmentRegistrationType,
  EnrollmentStatus,
  EnrollmentValidationError,
  EnrollmentValidationResult,
  UpdateEnrollmentInput,
  UserRole,
} from '../types';

export const MAX_ENROLLMENT_NOTES_LENGTH = 1000;
export const MAX_ENROLLMENT_REASON_LENGTH = 500;
export const ELIGIBLE_STUDENT_STATUS = 'Đang học';

/**
 * Approved Option B state machine (6 statuses, NO APPROVED state):
 * - ACTIVE operational enrollments: PENDING | ENROLLED
 * - Academic history outcomes (terminal): COMPLETED | FAILED
 * - Non-academic terminal outcomes: REJECTED | DROPPED
 * - Only ADMIN may execute state transitions in Phase 3.3.
 */
export const ENROLLMENT_STATUS_TRANSITIONS: Record<
  EnrollmentStatus,
  readonly EnrollmentStatus[]
> = {
  PENDING: ['ENROLLED', 'REJECTED', 'DROPPED'],
  ENROLLED: ['DROPPED', 'COMPLETED', 'FAILED'],
  REJECTED: [],
  DROPPED: [],
  COMPLETED: [],
  FAILED: [],
};

/**
 * Approved compatibility matrix between course_sections.section_type and enrollments.registration_type:
 * - REGULAR section accepts REGULAR, RETAKE, IMPROVE (học ghép).
 * - RETAKE section accepts RETAKE, IMPROVE.
 * - IMPROVE section accepts IMPROVE only.
 */
export const ALLOWED_REGISTRATION_TYPES_BY_SECTION_TYPE: Record<
  CourseSectionType,
  readonly EnrollmentRegistrationType[]
> = {
  REGULAR: ['REGULAR', 'RETAKE', 'IMPROVE'],
  RETAKE: ['RETAKE', 'IMPROVE'],
  IMPROVE: ['IMPROVE'],
};

/** Statuses that can be hard-deleted by ADMIN (provided no grades/attendance exist) */
export const ENROLLMENT_DELETABLE_STATUSES: readonly EnrollmentStatus[] = ['PENDING', 'REJECTED'];

/** Structural fields that cannot be changed via PUT /api/enrollments/:id */
export const IMMUTABLE_ENROLLMENT_UPDATE_FIELDS = [
  'id',
  'courseSectionId',
  'maSV',
  'enrollmentStatus',
  'status',
  'registrationType',
  'attemptNumber',
  'previousEnrollmentId',
  'registrationSource',
  'registrationDate',
  'enrolledAt',
  'enrolledBy',
  'droppedAt',
  'droppedBy',
  'completedAt',
] as const;

export interface EnrollmentReferenceSection {
  id: string;
  maMH: string;
  hocKyId: string;
  lopId?: string | null;
  lecturerId?: string | null;
  sectionType: CourseSectionType;
  status: CourseSectionStatus;
  maxCapacity: number;
  minCapacity: number;
}

export interface EnrollmentReferenceStudent {
  maSV: string;
  lopId?: string | null;
  trangThai: string;
}

export interface EnrollmentHistoryEntry {
  id: string;
  courseSectionId: string;
  maSV: string;
  maMH: string;
  hocKyId: string;
  enrollmentStatus: EnrollmentStatus;
  registrationType: EnrollmentRegistrationType;
  attemptNumber: number;
}

/**
 * Pure reference snapshot injected by storage/service layers so all validation
 * remains side-effect-free with 100% parity between PostgreSQL and JSON fallback.
 */
export interface EnrollmentReferenceSnapshot {
  sectionsMap?: ReadonlyMap<string, EnrollmentReferenceSection>;
  studentsMap?: ReadonlyMap<string, EnrollmentReferenceStudent>;
  /**
   * All relevant existing enrollments (for target section capacity/uniqueness checks
   * and target student(s) history across the subject `maMH`).
   */
  existingEnrollments?: readonly EnrollmentHistoryEntry[];
  /** Explicit occupied seat count override for target courseSectionId when pre-counted in SQL */
  occupiedCapacityCount?: number;
  /** Downstream reference checks for delete guard (Phase 3.4 / 3.5) */
  hasGrades?: boolean;
  hasAttendance?: boolean;
}

export interface NormalizedCreateEnrollment {
  courseSectionId: string;
  maSV: string;
  enrollmentStatus: EnrollmentInitialStatus;
  registrationType: EnrollmentRegistrationType;
  attemptNumber: number;
  previousEnrollmentId: string | null;
  registrationSource: EnrollmentRegistrationSource;
  notes: string | null;
}

export interface NormalizedBulkEnrollByClass {
  courseSectionId: string;
  enrollmentStatus: EnrollmentInitialStatus;
  registrationSource: 'CLASS_BULK';
  items: NormalizedCreateEnrollment[];
}

export interface NormalizedUpdateEnrollment {
  notes: string | null;
}

export interface NormalizedEnrollmentStatusChange {
  fromStatus: EnrollmentStatus;
  toStatus: EnrollmentStatus;
  reason: string | null;
}

function normalizeOptionalText(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeRequiredId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim();
}

export function isEnrollmentStatus(value: unknown): value is EnrollmentStatus {
  return typeof value === 'string' && (ENROLLMENT_STATUSES as readonly string[]).includes(value);
}

export function isEnrollmentInitialStatus(value: unknown): value is EnrollmentInitialStatus {
  return (
    typeof value === 'string' && (ENROLLMENT_INITIAL_STATUSES as readonly string[]).includes(value)
  );
}

/**
 * Active operational enrollments ONLY: PENDING | ENROLLED.
 * COMPLETED and FAILED are academic history outcomes, not active enrollments.
 */
export function isActiveEnrollmentStatus(status: EnrollmentStatus): status is EnrollmentActiveStatus {
  return (ENROLLMENT_ACTIVE_STATUSES as readonly string[]).includes(status);
}

/** Academic history outcomes: COMPLETED | FAILED */
export function isAcademicHistoryEnrollmentStatus(
  status: EnrollmentStatus
): status is EnrollmentHistoryStatus {
  return (ENROLLMENT_HISTORY_STATUSES as readonly string[]).includes(status);
}

/** Statuses consuming a seat in course_sections.max_capacity: ENROLLED | COMPLETED | FAILED */
export function isCapacityConsumingEnrollmentStatus(
  status: EnrollmentStatus
): status is EnrollmentCapacityStatus {
  return (ENROLLMENT_CAPACITY_STATUSES as readonly string[]).includes(status);
}

/** Statuses covered by DB partial unique index: NOT IN ('DROPPED', 'REJECTED') */
export function isSectionUniquenessEnrollmentStatus(status: EnrollmentStatus): boolean {
  return (ENROLLMENT_SECTION_UNIQUENESS_STATUSES as readonly string[]).includes(status);
}

/** Terminal immutable statuses: REJECTED | DROPPED | COMPLETED | FAILED */
export function isTerminalEnrollmentStatus(status: EnrollmentStatus): boolean {
  return (ENROLLMENT_TERMINAL_STATUSES as readonly string[]).includes(status);
}

export function isEnrollmentRegistrationType(value: unknown): value is EnrollmentRegistrationType {
  return (
    typeof value === 'string' &&
    (ENROLLMENT_REGISTRATION_TYPES as readonly string[]).includes(value)
  );
}

export function isEnrollmentRegistrationSource(
  value: unknown
): value is EnrollmentRegistrationSource {
  return (
    typeof value === 'string' &&
    (ENROLLMENT_REGISTRATION_SOURCES as readonly string[]).includes(value)
  );
}

export function isEnabledRegistrationSourcePhase33(source: EnrollmentRegistrationSource): boolean {
  return (ENROLLMENT_ENABLED_SOURCES_PHASE33 as readonly string[]).includes(source);
}

export function isRegistrationTypeCompatibleWithSectionType(
  sectionType: CourseSectionType,
  registrationType: EnrollmentRegistrationType
): boolean {
  return ALLOWED_REGISTRATION_TYPES_BY_SECTION_TYPE[sectionType].includes(registrationType);
}

export function canTransitionEnrollmentStatus(
  from: EnrollmentStatus,
  to: EnrollmentStatus
): boolean {
  return ENROLLMENT_STATUS_TRANSITIONS[from].includes(to);
}

/**
 * RBAC (Phase 3.3):
 * - ADMIN: full enrollment control (create, bulk, update, status transition, delete).
 * - LECTURER: READ ONLY for assigned course sections.
 * - STUDENT: READ ONLY for own enrollments (NO create, NO drop, NO self-register).
 */
export function canRoleMutateEnrollment(role: UserRole): boolean {
  return role === 'ADMIN';
}

export function canRoleChangeEnrollmentStatus(role: UserRole): boolean {
  return role === 'ADMIN';
}

export function canRoleDeleteEnrollment(role: UserRole): boolean {
  return role === 'ADMIN';
}

export function canRoleViewEnrollment(
  role: UserRole,
  actorUserId: string,
  enrollment: Pick<Enrollment, 'maSV'>,
  context?: { sectionLecturerId?: string | null; actorStudentCode?: string | null }
): boolean {
  if (role === 'ADMIN') return true;
  if (role === 'LECTURER') {
    return Boolean(
      context?.sectionLecturerId && context.sectionLecturerId === actorUserId
    );
  }
  if (role === 'STUDENT') {
    const actorCode = String(context?.actorStudentCode || '').trim().toLowerCase();
    const targetCode = String(enrollment.maSV || '').trim().toLowerCase();
    return Boolean(actorCode && targetCode && actorCode === targetCode);
  }
  return false;
}

/**
 * Computes occupied capacity count for a given courseSectionId from snapshot.
 * Counts strictly ENROLLED | COMPLETED | FAILED (PENDING does NOT consume capacity).
 */
export function countOccupiedCapacityInSnapshot(
  courseSectionId: string,
  refs?: EnrollmentReferenceSnapshot
): number {
  if (typeof refs?.occupiedCapacityCount === 'number' && Number.isFinite(refs.occupiedCapacityCount)) {
    return refs.occupiedCapacityCount;
  }
  if (!refs?.existingEnrollments) return 0;
  return refs.existingEnrollments.filter(
    (e) =>
      e.courseSectionId === courseSectionId &&
      isCapacityConsumingEnrollmentStatus(e.enrollmentStatus)
  ).length;
}

function isStudentStatusEligible(trangThai: string): boolean {
  return String(trangThai || '').trim().toLowerCase() === ELIGIBLE_STUDENT_STATUS.toLowerCase();
}

/**
 * Validates creating a single Enrollment record.
 * Enforces RBAC, 3NF references, registration_type <-> section_type matrix,
 * academic history eligibility, attempt_number derivation, previous_enrollment_id,
 * active subject uniqueness in semester, and capacity limits (when status === 'ENROLLED').
 */
export function validateCreateEnrollment(
  input: CreateEnrollmentInput,
  refs?: EnrollmentReferenceSnapshot,
  actorRole?: UserRole
): EnrollmentValidationResult<NormalizedCreateEnrollment> {
  const errors: EnrollmentValidationError[] = [];

  if (actorRole && !canRoleMutateEnrollment(actorRole)) {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Chỉ Quản trị viên (ADMIN) mới có quyền ghi danh sinh viên vào lớp học phần.',
        },
      ],
    };
  }

  const courseSectionId = normalizeRequiredId(input?.courseSectionId);
  const maSV = normalizeRequiredId(input?.maSV);

  if (!courseSectionId) {
    errors.push({
      field: 'courseSectionId',
      code: 'MISSING_REQUIRED_FIELD',
      message: 'Mã lớp học phần (courseSectionId) là bắt buộc.',
    });
  }

  if (!maSV) {
    errors.push({
      field: 'maSV',
      code: 'MISSING_REQUIRED_FIELD',
      message: 'Mã sinh viên (maSV) là bắt buộc.',
    });
  }

  const registrationSourceRaw = input?.registrationSource ?? 'ADMIN_ASSIGN';
  let registrationSource: EnrollmentRegistrationSource = 'ADMIN_ASSIGN';
  if (!isEnrollmentRegistrationSource(registrationSourceRaw)) {
    errors.push({
      field: 'registrationSource',
      code: 'INVALID_REGISTRATION_SOURCE',
      message: `Nguồn đăng ký không hợp lệ. Chỉ chấp nhận: ${ENROLLMENT_REGISTRATION_SOURCES.join(', ')}.`,
    });
  } else {
    registrationSource = registrationSourceRaw;
    if (!isEnabledRegistrationSourcePhase33(registrationSource)) {
      errors.push({
        field: 'registrationSource',
        code: 'REGISTRATION_SOURCE_DISABLED',
        message: 'Tính năng sinh viên tự đăng ký (STUDENT_SELF) chưa được kích hoạt ở giai đoạn 3.3.',
      });
    }
  }

  const statusRaw = input?.enrollmentStatus ?? 'ENROLLED';
  let enrollmentStatus: EnrollmentInitialStatus = 'ENROLLED';
  if (!isEnrollmentInitialStatus(statusRaw)) {
    errors.push({
      field: 'enrollmentStatus',
      code: 'INVALID_INITIAL_STATUS',
      message: `Trạng thái khởi tạo không hợp lệ. Chỉ chấp nhận: ${ENROLLMENT_INITIAL_STATUSES.join(', ')}.`,
    });
  } else {
    enrollmentStatus = statusRaw;
  }

  const regTypeRaw = input?.registrationType ?? 'REGULAR';
  let registrationType: EnrollmentRegistrationType = 'REGULAR';
  if (!isEnrollmentRegistrationType(regTypeRaw)) {
    errors.push({
      field: 'registrationType',
      code: 'INVALID_REGISTRATION_TYPE',
      message: `Loại đăng ký không hợp lệ. Chỉ chấp nhận: ${ENROLLMENT_REGISTRATION_TYPES.join(', ')}.`,
    });
  } else {
    registrationType = regTypeRaw;
  }

  const notes = normalizeOptionalText(input?.notes);
  if (notes && notes.length > MAX_ENROLLMENT_NOTES_LENGTH) {
    errors.push({
      field: 'notes',
      code: 'INVALID_TEXT_LENGTH',
      message: `Ghi chú không được vượt quá ${MAX_ENROLLMENT_NOTES_LENGTH} ký tự.`,
    });
  }

  let previousEnrollmentId = normalizeOptionalText(input?.previousEnrollmentId);
  if (registrationType === 'REGULAR' && previousEnrollmentId !== null) {
    errors.push({
      field: 'previousEnrollmentId',
      code: 'INVALID_PREVIOUS_ENROLLMENT',
      message: 'Đăng ký học lần đầu (REGULAR) không được có previousEnrollmentId.',
    });
  }

  // Validate explicit attemptNumber if provided (honored for MIGRATION; otherwise checked against bounds)
  let attemptNumber = registrationType === 'REGULAR' ? 1 : 2;
  if (input?.attemptNumber !== undefined && input?.attemptNumber !== null) {
    const parsedAttempt = Number(input.attemptNumber);
    if (!Number.isInteger(parsedAttempt) || parsedAttempt < 1) {
      errors.push({
        field: 'attemptNumber',
        code: 'INVALID_ATTEMPT_NUMBER',
        message: 'Số lần học (attemptNumber) phải là số nguyên dương >= 1.',
      });
    } else if (registrationType === 'REGULAR' && parsedAttempt !== 1) {
      errors.push({
        field: 'attemptNumber',
        code: 'INVALID_ATTEMPT_NUMBER',
        message: 'Đăng ký học lần đầu (REGULAR) bắt buộc có attemptNumber = 1.',
      });
    } else if (registrationType !== 'REGULAR' && parsedAttempt < 2) {
      errors.push({
        field: 'attemptNumber',
        code: 'INVALID_ATTEMPT_NUMBER',
        message: 'Đăng ký học lại (RETAKE) hoặc cải thiện (IMPROVE) bắt buộc có attemptNumber >= 2.',
      });
    } else {
      attemptNumber = parsedAttempt;
    }
  }

  const isMigration = registrationSource === 'MIGRATION';

  // Reference & business rules validation when snapshot is supplied
  const section = courseSectionId ? refs?.sectionsMap?.get(courseSectionId) : undefined;
  if (refs?.sectionsMap && courseSectionId) {
    if (!section) {
      errors.push({
        field: 'courseSectionId',
        code: 'INVALID_REFERENCE_COURSE_SECTION',
        message: `Không tìm thấy lớp học phần "${courseSectionId}".`,
      });
    } else {
      // Section status acceptance
      if (!isMigration) {
        if (enrollmentStatus === 'PENDING' && section.status !== 'OPEN') {
          errors.push({
            field: 'courseSectionId',
            code: 'SECTION_NOT_ACCEPTING_ENROLLMENTS',
            message: `Chỉ được tạo đăng ký chờ duyệt (PENDING) khi lớp học phần ở trạng thái OPEN (hiện tại: ${section.status}).`,
          });
        } else if (
          enrollmentStatus === 'ENROLLED' &&
          section.status !== 'OPEN' &&
          section.status !== 'ACTIVE'
        ) {
          errors.push({
            field: 'courseSectionId',
            code: 'SECTION_NOT_ACCEPTING_ENROLLMENTS',
            message: `Lớp học phần ở trạng thái ${section.status} không tiếp nhận ghi danh mới.`,
          });
        }
      }

      // Section type <-> registration type compatibility matrix
      if (
        isEnrollmentRegistrationType(regTypeRaw) &&
        !isRegistrationTypeCompatibleWithSectionType(section.sectionType, registrationType)
      ) {
        errors.push({
          field: 'registrationType',
          code: 'INCOMPATIBLE_SECTION_TYPE',
          message: `Lớp học phần loại ${section.sectionType} không chấp nhận hình thức đăng ký ${registrationType}.`,
        });
      }
    }
  }

  const student = maSV ? refs?.studentsMap?.get(maSV) : undefined;
  if (refs?.studentsMap && maSV) {
    if (!student) {
      errors.push({
        field: 'maSV',
        code: 'INVALID_REFERENCE_STUDENT',
        message: `Không tìm thấy sinh viên với mã "${maSV}".`,
      });
    } else if (!isMigration && !isStudentStatusEligible(student.trangThai)) {
      errors.push({
        field: 'maSV',
        code: 'STUDENT_NOT_ELIGIBLE',
        message: `Sinh viên "${maSV}" đang ở trạng thái "${student.trangThai}", không đủ điều kiện ghi danh.`,
      });
    }
  }

  if (refs?.existingEnrollments && section && maSV) {
    const studentEnrollments = refs.existingEnrollments.filter((e) => e.maSV === maSV);

    // 1. Partial unique index parity: same (courseSectionId, maSV) NOT IN ('DROPPED', 'REJECTED')
    const duplicateInSection = studentEnrollments.find(
      (e) =>
        e.courseSectionId === section.id &&
        isSectionUniquenessEnrollmentStatus(e.enrollmentStatus)
    );
    if (duplicateInSection) {
      errors.push({
        field: 'maSV',
        code: 'DUPLICATE_SECTION_ENROLLMENT',
        message: `Sinh viên "${maSV}" đã có ghi danh hiệu lực (${duplicateInSection.enrollmentStatus}) trong lớp học phần này.`,
      });
    }

    // 2. Active enrollment uniqueness for same subject in same semester: ACTIVE = PENDING | ENROLLED
    const subjectEnrollments = studentEnrollments.filter((e) => e.maMH === section.maMH);
    const activeSameSubjectSameSemester = subjectEnrollments.find(
      (e) => e.hocKyId === section.hocKyId && isActiveEnrollmentStatus(e.enrollmentStatus)
    );
    if (activeSameSubjectSameSemester && activeSameSubjectSameSemester.courseSectionId !== section.id) {
      errors.push({
        field: 'courseSectionId',
        code: 'DUPLICATE_SUBJECT_IN_SEMESTER',
        message: `Sinh viên "${maSV}" đã có ghi danh đang hoạt động (${activeSameSubjectSameSemester.enrollmentStatus}) cho môn "${section.maMH}" trong cùng học kỳ "${section.hocKyId}".`,
      });
    }

    // 3. Academic history & eligibility for REGULAR / RETAKE / IMPROVE
    const activeForSubject = subjectEnrollments.filter((e) =>
      isActiveEnrollmentStatus(e.enrollmentStatus)
    );
    const historyForSubject = subjectEnrollments.filter((e) =>
      isAcademicHistoryEnrollmentStatus(e.enrollmentStatus)
    );
    const completedHistory = historyForSubject
      .filter((e) => e.enrollmentStatus === 'COMPLETED')
      .sort((a, b) => b.attemptNumber - a.attemptNumber);
    const failedHistory = historyForSubject
      .filter((e) => e.enrollmentStatus === 'FAILED')
      .sort((a, b) => b.attemptNumber - a.attemptNumber);

    const maxHistoryAttempt = historyForSubject.reduce(
      (max, e) => (e.attemptNumber > max ? e.attemptNumber : max),
      0
    );

    if (registrationType === 'REGULAR') {
      if (!isMigration && (activeForSubject.length > 0 || historyForSubject.length > 0)) {
        errors.push({
          field: 'registrationType',
          code: 'INVALID_REGISTRATION_ELIGIBILITY',
          message: `Sinh viên "${maSV}" đã có lịch sử học tập cho môn "${section.maMH}"; không thể đăng ký hình thức REGULAR (học lần đầu).`,
        });
      }
      attemptNumber = 1;
      previousEnrollmentId = null;
    } else if (registrationType === 'RETAKE') {
      if (!isMigration) {
        if (activeForSubject.length > 0) {
          errors.push({
            field: 'registrationType',
            code: 'INVALID_REGISTRATION_ELIGIBILITY',
            message: `Sinh viên "${maSV}" đang có ghi danh hoạt động cho môn "${section.maMH}", không thể đăng ký học lại (RETAKE).`,
          });
        } else if (completedHistory.length > 0) {
          errors.push({
            field: 'registrationType',
            code: 'INVALID_REGISTRATION_ELIGIBILITY',
            message: `Sinh viên "${maSV}" đã hoàn thành (COMPLETED) môn "${section.maMH}"; vui lòng dùng hình thức IMPROVE nếu muốn học cải thiện.`,
          });
        } else if (failedHistory.length === 0) {
          errors.push({
            field: 'registrationType',
            code: 'INVALID_REGISTRATION_ELIGIBILITY',
            message: `Sinh viên "${maSV}" chưa có lần học không đạt (FAILED) cho môn "${section.maMH}", không đủ điều kiện học lại (RETAKE).`,
          });
        }
      }

      if (previousEnrollmentId !== null) {
        const matchedPrev = failedHistory.find((e) => e.id === previousEnrollmentId);
        if (!matchedPrev && !isMigration) {
          errors.push({
            field: 'previousEnrollmentId',
            code: 'INVALID_PREVIOUS_ENROLLMENT',
            message: `previousEnrollmentId "${previousEnrollmentId}" không thuộc lần học FAILED hợp lệ của sinh viên "${maSV}" ở môn "${section.maMH}".`,
          });
        }
      } else if (failedHistory.length > 0) {
        previousEnrollmentId = failedHistory[0].id;
      }

      if (!isMigration || input?.attemptNumber === undefined) {
        attemptNumber = Math.max(2, maxHistoryAttempt + 1);
      }
    } else if (registrationType === 'IMPROVE') {
      if (!isMigration) {
        if (activeForSubject.length > 0) {
          errors.push({
            field: 'registrationType',
            code: 'INVALID_REGISTRATION_ELIGIBILITY',
            message: `Sinh viên "${maSV}" đang có ghi danh hoạt động cho môn "${section.maMH}", không thể đăng ký học cải thiện (IMPROVE).`,
          });
        } else if (completedHistory.length === 0) {
          errors.push({
            field: 'registrationType',
            code: 'INVALID_REGISTRATION_ELIGIBILITY',
            message: `Sinh viên "${maSV}" chưa hoàn thành (COMPLETED) môn "${section.maMH}", không đủ điều kiện học cải thiện (IMPROVE).`,
          });
        }
      }

      if (previousEnrollmentId !== null) {
        const matchedPrev = completedHistory.find((e) => e.id === previousEnrollmentId);
        if (!matchedPrev && !isMigration) {
          errors.push({
            field: 'previousEnrollmentId',
            code: 'INVALID_PREVIOUS_ENROLLMENT',
            message: `previousEnrollmentId "${previousEnrollmentId}" không thuộc lần học COMPLETED hợp lệ của sinh viên "${maSV}" ở môn "${section.maMH}".`,
          });
        }
      } else if (completedHistory.length > 0) {
        previousEnrollmentId = completedHistory[0].id;
      }

      if (!isMigration || input?.attemptNumber === undefined) {
        attemptNumber = Math.max(2, maxHistoryAttempt + 1);
      }
    }
  }

  // 4. Capacity check: PENDING does NOT consume capacity; ENROLLED strictly enforces maxCapacity
  if (section && enrollmentStatus === 'ENROLLED') {
    const occupied = countOccupiedCapacityInSnapshot(section.id, refs);
    if (occupied + 1 > section.maxCapacity) {
      errors.push({
        field: 'courseSectionId',
        code: 'SECTION_CAPACITY_EXCEEDED',
        message: `Lớp học phần đã đạt sĩ số tối đa (${occupied}/${section.maxCapacity}), không thể ghi danh thêm.`,
      });
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    data: {
      courseSectionId,
      maSV,
      enrollmentStatus,
      registrationType,
      attemptNumber,
      previousEnrollmentId,
      registrationSource,
      notes,
    },
    errors: [],
  };
}

/**
 * Validates bulk enrollment by administrative class or student list (ADMIN only).
 * Verifies combined seat demand against course_sections.max_capacity atomically.
 */
export function validateBulkEnrollByClass(
  input: BulkEnrollByClassInput,
  refs?: EnrollmentReferenceSnapshot,
  actorRole?: UserRole
): EnrollmentValidationResult<NormalizedBulkEnrollByClass> {
  if (actorRole && !canRoleMutateEnrollment(actorRole)) {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Chỉ Quản trị viên (ADMIN) mới có quyền xếp lớp học phần hàng loạt.',
        },
      ],
    };
  }

  const errors: EnrollmentValidationError[] = [];
  const courseSectionId = normalizeRequiredId(input?.courseSectionId);
  if (!courseSectionId) {
    errors.push({
      field: 'courseSectionId',
      code: 'MISSING_REQUIRED_FIELD',
      message: 'Mã lớp học phần (courseSectionId) là bắt buộc.',
    });
  }

  const statusRaw = input?.enrollmentStatus ?? 'ENROLLED';
  let enrollmentStatus: EnrollmentInitialStatus = 'ENROLLED';
  if (!isEnrollmentInitialStatus(statusRaw)) {
    errors.push({
      field: 'enrollmentStatus',
      code: 'INVALID_INITIAL_STATUS',
      message: `Trạng thái khởi tạo không hợp lệ. Chỉ chấp nhận: ${ENROLLMENT_INITIAL_STATUSES.join(', ')}.`,
    });
  } else {
    enrollmentStatus = statusRaw;
  }

  const rawCodes = Array.isArray(input?.studentCodes) ? input.studentCodes : [];
  const uniqueCodes = Array.from(
    new Set(rawCodes.map((c) => normalizeRequiredId(c)).filter(Boolean))
  );

  if (uniqueCodes.length === 0) {
    errors.push({
      field: 'studentCodes',
      code: 'MISSING_REQUIRED_FIELD',
      message: 'Danh sách sinh viên ghi danh (studentCodes) không được để trống.',
    });
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  const section = refs?.sectionsMap?.get(courseSectionId);
  if (refs?.sectionsMap && !section) {
    return {
      valid: false,
      errors: [
        {
          field: 'courseSectionId',
          code: 'INVALID_REFERENCE_COURSE_SECTION',
          message: `Không tìm thấy lớp học phần "${courseSectionId}".`,
        },
      ],
    };
  }

  // Combined capacity check before per-student validation when creating ENROLLED records
  if (section && enrollmentStatus === 'ENROLLED') {
    const occupied = countOccupiedCapacityInSnapshot(section.id, refs);
    if (occupied + uniqueCodes.length > section.maxCapacity) {
      return {
        valid: false,
        errors: [
          {
            field: 'studentCodes',
            code: 'SECTION_CAPACITY_EXCEEDED',
            message: `Không đủ chỗ cho ${uniqueCodes.length} sinh viên (hiện có ${occupied}/${section.maxCapacity} chỗ đã chiếm).`,
          },
        ],
      };
    }
  }

  const normalizedItems: NormalizedCreateEnrollment[] = [];
  for (const maSV of uniqueCodes) {
    const single = validateCreateEnrollment(
      {
        courseSectionId,
        maSV,
        enrollmentStatus,
        registrationType: input.registrationType ?? 'REGULAR',
        registrationSource: 'CLASS_BULK',
        notes: input.notes ?? null,
      },
      refs,
      actorRole
    );
    if (!single.valid || !single.data) {
      single.errors.forEach((err) => {
        errors.push({
          ...err,
          field: `studentCodes.${maSV}.${err.field}`,
        });
      });
    } else {
      normalizedItems.push(single.data);
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    data: {
      courseSectionId,
      enrollmentStatus,
      registrationSource: 'CLASS_BULK',
      items: normalizedItems,
    },
    errors: [],
  };
}

/**
 * Validates metadata-only updates (PUT /api/enrollments/:id).
 * Blocks edits on terminal states and rejects any attempt to mutate structural/status fields.
 */
export function validateUpdateEnrollment(
  existing: Enrollment,
  input: UpdateEnrollmentInput & Record<string, unknown>,
  actorRole?: UserRole
): EnrollmentValidationResult<NormalizedUpdateEnrollment> {
  if (actorRole && !canRoleMutateEnrollment(actorRole)) {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Chỉ Quản trị viên (ADMIN) mới có quyền chỉnh sửa thông tin ghi danh.',
        },
      ],
    };
  }

  if (isTerminalEnrollmentStatus(existing.enrollmentStatus)) {
    return {
      valid: false,
      errors: [
        {
          field: 'enrollmentStatus',
          code: 'ENROLLMENT_TERMINAL_IMMUTABLE',
          message: `Bản ghi ghi danh đã ở trạng thái kết thúc (${existing.enrollmentStatus}) và không thể chỉnh sửa.`,
        },
      ],
    };
  }

  const errors: EnrollmentValidationError[] = [];

  if (input && typeof input === 'object') {
    for (const forbiddenField of IMMUTABLE_ENROLLMENT_UPDATE_FIELDS) {
      if (
        Object.prototype.hasOwnProperty.call(input, forbiddenField) &&
        input[forbiddenField] !== undefined
      ) {
        const isStatusField =
          forbiddenField === 'enrollmentStatus' || forbiddenField === 'status';
        errors.push({
          field: forbiddenField,
          code: isStatusField ? 'INVALID_ENROLLMENT_STATUS' : 'IMMUTABLE_FIELD_UPDATE',
          message: isStatusField
            ? 'Không được thay đổi trạng thái ghi danh qua PUT. Vui lòng dùng PATCH /api/enrollments/:id/status.'
            : `Trường "${forbiddenField}" không được phép thay đổi sau khi tạo ghi danh.`,
        });
      }
    }
  }

  const notes =
    input && Object.prototype.hasOwnProperty.call(input, 'notes')
      ? normalizeOptionalText(input.notes)
      : existing.notes;

  if (notes && notes.length > MAX_ENROLLMENT_NOTES_LENGTH) {
    errors.push({
      field: 'notes',
      code: 'INVALID_TEXT_LENGTH',
      message: `Ghi chú không được vượt quá ${MAX_ENROLLMENT_NOTES_LENGTH} ký tự.`,
    });
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    data: { notes },
    errors: [],
  };
}

/**
 * Validates enrollment status transitions (PATCH /api/enrollments/:id/status).
 * - Enforces Option B 6-state machine (no APPROVED).
 * - Checks capacity strictly on PENDING -> ENROLLED.
 * - Requires non-empty reason on PENDING -> REJECTED; allows null/optional drop_reason on DROPPED.
 * - Enforces immutability on terminal states (REJECTED | DROPPED | COMPLETED | FAILED).
 */
export function validateChangeEnrollmentStatus(
  existing: Enrollment,
  input: ChangeEnrollmentStatusInput,
  refs?: EnrollmentReferenceSnapshot,
  actorRole?: UserRole
): EnrollmentValidationResult<NormalizedEnrollmentStatusChange> {
  if (actorRole && !canRoleChangeEnrollmentStatus(actorRole)) {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Chỉ Quản trị viên (ADMIN) mới có quyền chuyển trạng thái ghi danh.',
        },
      ],
    };
  }

  const errors: EnrollmentValidationError[] = [];

  if (isTerminalEnrollmentStatus(existing.enrollmentStatus)) {
    return {
      valid: false,
      errors: [
        {
          field: 'status',
          code: 'ENROLLMENT_TERMINAL_IMMUTABLE',
          message: `Bản ghi ghi danh đã ở trạng thái kết thúc (${existing.enrollmentStatus}) và không thể mở lại hay chuyển trạng thái.`,
        },
      ],
    };
  }

  if (!isEnrollmentStatus(input?.status)) {
    return {
      valid: false,
      errors: [
        {
          field: 'status',
          code: 'INVALID_ENROLLMENT_STATUS',
          message: `Trạng thái ghi danh đích không hợp lệ. Chỉ chấp nhận: ${ENROLLMENT_STATUSES.join(', ')}.`,
        },
      ],
    };
  }

  const toStatus = input.status;
  if (!canTransitionEnrollmentStatus(existing.enrollmentStatus, toStatus)) {
    return {
      valid: false,
      errors: [
        {
          field: 'status',
          code: 'INVALID_STATUS_TRANSITION',
          message: `Không thể chuyển trạng thái ghi danh từ ${existing.enrollmentStatus} sang ${toStatus}.`,
        },
      ],
    };
  }

  let reason: string | null = null;
  if (input?.reason !== undefined && input?.reason !== null) {
    if (typeof input.reason !== 'string') {
      errors.push({
        field: 'reason',
        code: 'INVALID_TEXT_LENGTH',
        message: 'Lý do chuyển trạng thái phải là chuỗi ký tự.',
      });
    } else {
      const trimmed = input.reason.trim();
      if (trimmed.length > MAX_ENROLLMENT_REASON_LENGTH) {
        errors.push({
          field: 'reason',
          code: 'INVALID_TEXT_LENGTH',
          message: `Lý do chuyển trạng thái không được vượt quá ${MAX_ENROLLMENT_REASON_LENGTH} ký tự.`,
        });
      }
      reason = trimmed.length > 0 ? trimmed : null;
    }
  }

  // REJECTED strictly requires a reason; DROPPED allows null (e.g., admin bulk cleanup)
  if (toStatus === 'REJECTED' && !reason) {
    errors.push({
      field: 'reason',
      code: 'REASON_REQUIRED',
      message: 'Bắt buộc nhập lý do khi từ chối đăng ký (REJECTED).',
    });
  }

  const section = refs?.sectionsMap?.get(existing.courseSectionId);
  const student = refs?.studentsMap?.get(existing.maSV);

  if (existing.enrollmentStatus === 'PENDING' && toStatus === 'ENROLLED') {
    if (refs?.sectionsMap) {
      if (!section) {
        errors.push({
          field: 'courseSectionId',
          code: 'INVALID_REFERENCE_COURSE_SECTION',
          message: `Không tìm thấy lớp học phần "${existing.courseSectionId}".`,
        });
      } else {
        if (section.status !== 'OPEN' && section.status !== 'ACTIVE') {
          errors.push({
            field: 'status',
            code: 'SECTION_NOT_ACCEPTING_ENROLLMENTS',
            message: `Không thể duyệt vào ENROLLED khi lớp học phần đang ở trạng thái ${section.status}.`,
          });
        }

        // Strict capacity check on PENDING -> ENROLLED (PENDING does not occupy capacity)
        const occupied = countOccupiedCapacityInSnapshot(section.id, refs);
        if (occupied + 1 > section.maxCapacity) {
          errors.push({
            field: 'status',
            code: 'SECTION_CAPACITY_EXCEEDED',
            message: `Lớp học phần đã đủ sĩ số (${occupied}/${section.maxCapacity}), không thể duyệt thêm sinh viên vào ENROLLED.`,
          });
        }
      }
    }

    if (refs?.studentsMap) {
      if (!student) {
        errors.push({
          field: 'maSV',
          code: 'INVALID_REFERENCE_STUDENT',
          message: `Không tìm thấy sinh viên "${existing.maSV}".`,
        });
      } else if (!isStudentStatusEligible(student.trangThai)) {
        errors.push({
          field: 'maSV',
          code: 'STUDENT_NOT_ELIGIBLE',
          message: `Sinh viên "${existing.maSV}" đang ở trạng thái "${student.trangThai}", không thể duyệt vào ENROLLED.`,
        });
      }
    }
  }

  if (existing.enrollmentStatus === 'ENROLLED' && toStatus === 'DROPPED') {
    if (section && section.status !== 'OPEN' && section.status !== 'ACTIVE') {
      errors.push({
        field: 'status',
        code: 'SECTION_NOT_ACCEPTING_ENROLLMENTS',
        message: `Không thể rút học phần khi lớp đã chuyển sang trạng thái ${section.status}.`,
      });
    }
    if (refs?.hasGrades) {
      errors.push({
        field: 'status',
        code: 'ENROLLMENT_IN_USE',
        message: 'Không thể rút học phần (DROPPED) khi bản ghi ghi danh đã có điểm tổng kết.',
      });
    }
  }

  if (
    existing.enrollmentStatus === 'ENROLLED' &&
    (toStatus === 'COMPLETED' || toStatus === 'FAILED')
  ) {
    if (section && section.status !== 'ACTIVE' && section.status !== 'COMPLETED') {
      errors.push({
        field: 'status',
        code: 'SECTION_NOT_ACCEPTING_ENROLLMENTS',
        message: `Chỉ được chốt kết quả ${toStatus} khi lớp học phần đang ACTIVE hoặc COMPLETED (hiện tại: ${section.status}).`,
      });
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    data: {
      fromStatus: existing.enrollmentStatus,
      toStatus,
      reason,
    },
    errors: [],
  };
}

/**
 * Validates hard-deleting an Enrollment (ADMIN only).
 * Allowed strictly in PENDING or REJECTED and ONLY if no downstream grades/attendance exist.
 */
export function validateDeleteEnrollment(
  existing: Enrollment,
  refs?: Pick<EnrollmentReferenceSnapshot, 'hasGrades' | 'hasAttendance'>,
  actorRole?: UserRole
): EnrollmentValidationResult<{ id: string }> {
  if (actorRole && !canRoleDeleteEnrollment(actorRole)) {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Chỉ Quản trị viên (ADMIN) mới có quyền xóa bản ghi ghi danh.',
        },
      ],
    };
  }

  if (!ENROLLMENT_DELETABLE_STATUSES.includes(existing.enrollmentStatus)) {
    return {
      valid: false,
      errors: [
        {
          field: 'enrollmentStatus',
          code: 'DELETE_FORBIDDEN_IN_STATUS',
          message: `Chỉ được xóa cứng ghi danh ở trạng thái PENDING hoặc REJECTED (hiện tại: ${existing.enrollmentStatus}). Với sinh viên đã ghi danh, hãy chuyển sang DROPPED.`,
        },
      ],
    };
  }

  if (refs?.hasGrades || refs?.hasAttendance) {
    return {
      valid: false,
      errors: [
        {
          field: 'id',
          code: 'ENROLLMENT_IN_USE',
          message: 'Không thể xóa bản ghi ghi danh vì đã phát sinh dữ liệu điểm hoặc điểm danh tham chiếu.',
        },
      ],
    };
  }

  return {
    valid: true,
    data: { id: existing.id },
    errors: [],
  };
}
