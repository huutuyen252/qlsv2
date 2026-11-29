import {
  AmendGradeInput,
  CourseSectionStatus,
  CreateGradeInput,
  DEFAULT_GRADE_WEIGHTS,
  EnrollmentStatus,
  FinalizeGradeInput,
  GRADE_DELETABLE_STATUSES,
  GRADE_LETTER_GRADES,
  GRADE_RESULT_STATUSES,
  GRADE_STATUSES,
  Grade,
  GradeActorContext,
  GradeLetter,
  GradeResultStatus,
  GradeStatus,
  GradeValidationError,
  GradeValidationResult,
  ReopenGradeInput,
  ReturnGradeToDraftInput,
  SubmitGradeInput,
  UpdateGradeInput,
  UserRole,
} from '../types';

export const MAX_GRADE_NOTES_LENGTH = 1000;
export const MAX_GRADE_REASON_LENGTH = 500;
export const MIN_GRADE_REASON_LENGTH = 3;
export const WEIGHT_SUM_TOLERANCE = 0.0001;

/**
 * Approved Grade state transitions (Decision #2 & #3):
 * - DRAFT -> SUBMITTED (LECTURER own ACTIVE section / ADMIN)
 * - DRAFT -> FINALIZED (ADMIN direct finalize shortcut)
 * - SUBMITTED -> DRAFT (ADMIN RETURN_TO_DRAFT with mandatory reason)
 * - SUBMITTED -> FINALIZED (ADMIN FINALIZE -> atomic enrollment sync COMPLETED | FAILED)
 * - FINALIZED -> DRAFT (ADMIN REOPEN only, mandatory reason, NO subsequent attempt -> atomic enrollment revert ENROLLED)
 * - FINALIZED -> FINALIZED (ADMIN AMEND only, mandatory reason, NO subsequent attempt -> preserves submittedBy/submittedAt)
 */
export const GRADE_STATUS_TRANSITIONS: Record<GradeStatus, readonly GradeStatus[]> = {
  DRAFT: ['SUBMITTED', 'FINALIZED'],
  SUBMITTED: ['DRAFT', 'FINALIZED'],
  FINALIZED: ['DRAFT'],
};

/**
 * Derived or structural fields rejected when supplied by clients on write payloads.
 * Server is the sole authority for score calculation, scale conversion, and workflow metadata.
 */
export const IMMUTABLE_OR_DERIVED_GRADE_FIELDS = [
  'id',
  'enrollmentId',
  'diemTongKet10',
  'diemThang4',
  'diemChu',
  'resultStatus',
  'gradeStatus',
  'enteredBy',
  'submittedBy',
  'submittedAt',
  'finalizedBy',
  'finalizedAt',
  'amendmentCount',
  'lastAmendedBy',
  'lastAmendedAt',
  'lastAmendmentReason',
  'createdBy',
  'updatedBy',
  'createdAt',
  'updatedAt',
] as const;

export const DERIVED_CREATE_FORBIDDEN_FIELDS = IMMUTABLE_OR_DERIVED_GRADE_FIELDS.filter(
  (f) => f !== 'enrollmentId'
);

export interface GradeReferenceContext {
  enrollmentId: string;
  maSV: string;
  enrollmentStatus: EnrollmentStatus;
  courseSectionId: string;
  sectionStatus: CourseSectionStatus;
  sectionLecturerId: string | null;
  /** True if a grade record already exists for enrollmentId (used on CREATE) */
  gradeAlreadyExists?: boolean;
  /**
   * True if ANY subsequent enrollment (RETAKE / IMPROVE) references this enrollmentId
   * via `previous_enrollment_id`. Blocks AMEND and REOPEN with 409 GRADE_HAS_SUBSEQUENT_ATTEMPT.
   */
  hasSubsequentEnrollment?: boolean;
}

export interface ComputedGradeDerived {
  diemTongKet10: number | null;
  diemThang4: number | null;
  diemChu: GradeLetter | null;
  resultStatus: GradeResultStatus;
}

export interface NormalizedCreateGrade {
  enrollmentId: string;
  diemChuyenCan: number | null;
  diemGiuaKy: number | null;
  diemCuoiKy: number | null;
  weightCC: number;
  weightGK: number;
  weightCK: number;
  isDatn: boolean;
  excludeFromGpa: boolean;
  notes: string | null;
  derived: ComputedGradeDerived;
}

export interface NormalizedUpdateGrade {
  diemChuyenCan: number | null;
  diemGiuaKy: number | null;
  diemCuoiKy: number | null;
  weightCC: number;
  weightGK: number;
  weightCK: number;
  isDatn: boolean;
  excludeFromGpa: boolean;
  notes: string | null;
  derived: ComputedGradeDerived;
}

export interface NormalizedSubmitGrade {
  notes: string | null;
  derived: {
    diemTongKet10: number;
    diemThang4: number;
    diemChu: GradeLetter;
    resultStatus: 'PASSED' | 'FAILED';
  };
}

export interface NormalizedReturnGradeToDraft {
  reason: string;
}

export interface NormalizedFinalizeGrade {
  notes: string | null;
  derived: {
    diemTongKet10: number;
    diemThang4: number;
    diemChu: GradeLetter;
    resultStatus: 'PASSED' | 'FAILED';
  };
  /** Target enrollment_status synchronized atomically in the same transaction */
  targetEnrollmentStatus: 'COMPLETED' | 'FAILED';
}

export interface NormalizedAmendGrade {
  diemChuyenCan: number;
  diemGiuaKy: number;
  diemCuoiKy: number;
  weightCC: number;
  weightGK: number;
  weightCK: number;
  isDatn: boolean;
  excludeFromGpa: boolean;
  reason: string;
  notes: string | null;
  derived: {
    diemTongKet10: number;
    diemThang4: number;
    diemChu: GradeLetter;
    resultStatus: 'PASSED' | 'FAILED';
  };
  /** Target enrollment_status synchronized atomically (COMPLETED <-> FAILED) */
  targetEnrollmentStatus: 'COMPLETED' | 'FAILED';
  /** Recommendation #3: AMEND strictly preserves historical submittedBy & submittedAt */
  preserveSubmittedMetadata: true;
}

export interface NormalizedReopenGrade {
  reason: string;
  /**
   * Architectural Decision: COMPLETED/FAILED -> ENROLLED is ONLY permitted internally
   * inside gradeStore.reopenGrade(), NEVER via PATCH /api/enrollments/:id/status.
   */
  targetEnrollmentStatus: 'ENROLLED';
  clearCompletedAt: true;
  /** Recommendation #2: REOPEN clears submittedBy & submittedAt to avoid stale SUBMITTED metadata */
  clearSubmittedMetadata: true;
  clearFinalizedMetadata: true;
}

export interface BulkFinalizeGradeCandidate {
  grade: Grade;
  ref: GradeReferenceContext;
}

export interface NormalizedBulkFinalizePlan {
  items: Array<{
    gradeId: string;
    enrollmentId: string;
    derived: NormalizedFinalizeGrade['derived'];
    targetEnrollmentStatus: 'COMPLETED' | 'FAILED';
  }>;
  notes: string | null;
}

// ============================================================================
// CANONICAL ROUNDING & SCALE CONVERSION (Decision #5)
// ============================================================================

/** Canonical rule (Decision #5): diem_tong_ket_10 rounded to 1 decimal place */
export function roundFinalScore10(value: number): number {
  return Math.round((value + Number.EPSILON) * 10) / 10;
}

/** Canonical rule (Decision #5): GPA (scale 10 & scale 4) rounded to 2 decimal places */
export function roundGpa2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Canonical scale conversion aligned with Quy chế 1348/QC-ĐHTĐN & Decision #5:
 * - Input diem10 is normalized to 1 decimal place before threshold evaluation.
 * - Regular course passes at >= 4.0 (D).
 * - DATN (isDatn = true) passes at >= 5.5 (C).
 */
export function convertCanonicalGradeScale(
  diem10: number,
  isDatn: boolean = false
): {
  diemTongKet10: number;
  diemThang4: number;
  diemChu: GradeLetter;
  resultStatus: 'PASSED' | 'FAILED';
} {
  const tk10 = roundFinalScore10(diem10);
  if (tk10 >= 8.5) return { diemTongKet10: tk10, diemThang4: 4.0, diemChu: 'A', resultStatus: 'PASSED' };
  if (tk10 >= 8.0) return { diemTongKet10: tk10, diemThang4: 3.5, diemChu: 'B+', resultStatus: 'PASSED' };
  if (tk10 >= 7.0) return { diemTongKet10: tk10, diemThang4: 3.0, diemChu: 'B', resultStatus: 'PASSED' };
  if (tk10 >= 6.5) return { diemTongKet10: tk10, diemThang4: 2.5, diemChu: 'C+', resultStatus: 'PASSED' };
  if (tk10 >= 5.5) return { diemTongKet10: tk10, diemThang4: 2.0, diemChu: 'C', resultStatus: 'PASSED' };
  if (tk10 >= 5.0) {
    return {
      diemTongKet10: tk10,
      diemThang4: 1.5,
      diemChu: 'D+',
      resultStatus: isDatn ? 'FAILED' : 'PASSED',
    };
  }
  if (tk10 >= 4.0) {
    return {
      diemTongKet10: tk10,
      diemThang4: 1.0,
      diemChu: 'D',
      resultStatus: isDatn ? 'FAILED' : 'PASSED',
    };
  }
  return { diemTongKet10: tk10, diemThang4: 0.0, diemChu: 'F', resultStatus: 'FAILED' };
}

/**
 * Authoritative server-side grade calculation.
 * Returns PENDING with null derived scores when any component (CC/GK/CK) is null.
 */
export function computeGradeDerivedFields(
  diemChuyenCan: number | null,
  diemGiuaKy: number | null,
  diemCuoiKy: number | null,
  weightCC: number,
  weightGK: number,
  weightCK: number,
  isDatn: boolean
): ComputedGradeDerived {
  if (diemChuyenCan === null || diemGiuaKy === null || diemCuoiKy === null) {
    return {
      diemTongKet10: null,
      diemThang4: null,
      diemChu: null,
      resultStatus: 'PENDING',
    };
  }
  const raw10 = diemChuyenCan * weightCC + diemGiuaKy * weightGK + diemCuoiKy * weightCK;
  const clamped = Math.max(0, Math.min(10, raw10));
  return convertCanonicalGradeScale(clamped, isDatn);
}

// ============================================================================
// TYPE GUARDS & RBAC HELPERS
// ============================================================================

export function isGradeStatus(value: unknown): value is GradeStatus {
  return typeof value === 'string' && (GRADE_STATUSES as readonly string[]).includes(value);
}

export function isGradeResultStatus(value: unknown): value is GradeResultStatus {
  return typeof value === 'string' && (GRADE_RESULT_STATUSES as readonly string[]).includes(value);
}

export function isGradeLetter(value: unknown): value is GradeLetter {
  return typeof value === 'string' && (GRADE_LETTER_GRADES as readonly string[]).includes(value);
}

export function isDeletableGradeStatus(status: GradeStatus): boolean {
  return GRADE_DELETABLE_STATUSES.includes(status);
}

export function canRoleViewGrade(
  role: UserRole,
  userId: string,
  grade: Pick<Grade, 'gradeStatus'>,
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
    if (grade.gradeStatus !== 'FINALIZED') return false;
    const own = (context.actorStudentCode || '').trim().toLowerCase();
    const target = (context.enrollmentMaSV || '').trim().toLowerCase();
    return Boolean(own && target && own === target);
  }
  return false;
}

export function canRoleEditDraftGrade(
  actor: GradeActorContext,
  ref: Pick<GradeReferenceContext, 'sectionLecturerId' | 'sectionStatus'>
): boolean {
  if (actor.role === 'ADMIN') {
    return ref.sectionStatus === 'ACTIVE' || ref.sectionStatus === 'COMPLETED';
  }
  if (actor.role === 'LECTURER') {
    return ref.sectionStatus === 'ACTIVE' && ref.sectionLecturerId === actor.userId;
  }
  return false;
}

export function canRoleSubmitGrade(
  actor: GradeActorContext,
  ref: Pick<GradeReferenceContext, 'sectionLecturerId' | 'sectionStatus'>
): boolean {
  return canRoleEditDraftGrade(actor, ref);
}

export function canRoleFinalizeGrade(role: UserRole): boolean {
  return role === 'ADMIN';
}

export function canRoleReturnGradeToDraft(role: UserRole): boolean {
  return role === 'ADMIN';
}

export function canRoleAmendOrReopenGrade(role: UserRole): boolean {
  return role === 'ADMIN';
}

export function canRoleDeleteGrade(role: UserRole): boolean {
  return role === 'ADMIN';
}

// ============================================================================
// INTERNAL FIELD VALIDATORS
// ============================================================================

function validateOptionalScore(
  value: unknown,
  field: string,
  label: string,
  errors: GradeValidationError[]
): number | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    errors.push({
      field,
      code: 'INVALID_SCORE_VALUE',
      message: `${label} phải là số hợp lệ trong khoảng 0 đến 10.`,
    });
    return null;
  }
  if (value < 0 || value > 10) {
    errors.push({
      field,
      code: 'INVALID_SCORE_VALUE',
      message: `${label} (${value}) nằm ngoài khoảng cho phép [0, 10].`,
    });
    return null;
  }
  const rounded2 = Math.round((value + Number.EPSILON) * 100) / 100;
  if (Math.abs(value - rounded2) > 0.0001) {
    errors.push({
      field,
      code: 'INVALID_SCORE_VALUE',
      message: `${label} chỉ chấp nhận tối đa 2 chữ số thập phân.`,
    });
    return null;
  }
  return rounded2;
}

function validateWeights(
  rawCC: unknown,
  rawGK: unknown,
  rawCK: unknown,
  fallback: { weightCC: number; weightGK: number; weightCK: number },
  errors: GradeValidationError[]
): { weightCC: number; weightGK: number; weightCK: number } {
  const wCC = rawCC === undefined ? fallback.weightCC : rawCC;
  const wGK = rawGK === undefined ? fallback.weightGK : rawGK;
  const wCK = rawCK === undefined ? fallback.weightCK : rawCK;

  const entries: Array<[string, unknown]> = [
    ['weightCC', wCC],
    ['weightGK', wGK],
    ['weightCK', wCK],
  ];

  let allNumeric = true;
  for (const [field, val] of entries) {
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val > 1) {
      allNumeric = false;
      errors.push({
        field,
        code: 'INVALID_WEIGHT_CONFIGURATION',
        message: `Trọng số ${field} phải là số nằm trong khoảng [0, 1].`,
      });
    }
  }

  if (!allNumeric) {
    return fallback;
  }

  const nCC = wCC as number;
  const nGK = wGK as number;
  const nCK = wCK as number;
  if (Math.abs(nCC + nGK + nCK - 1.0) >= WEIGHT_SUM_TOLERANCE) {
    errors.push({
      field: 'weights',
      code: 'INVALID_WEIGHT_CONFIGURATION',
      message: `Tổng 3 trọng số (CC + GK + CK = ${(nCC + nGK + nCK).toFixed(4)}) phải bằng đúng 1.00.`,
    });
    return fallback;
  }

  return { weightCC: nCC, weightGK: nGK, weightCK: nCK };
}

function validateOptionalNotes(
  raw: unknown,
  fallback: string | null,
  errors: GradeValidationError[]
): string | null {
  if (raw === undefined) return fallback;
  if (raw === null) return null;
  if (typeof raw !== 'string') {
    errors.push({
      field: 'notes',
      code: 'INVALID_TEXT_LENGTH',
      message: 'Ghi chú điểm phải là chuỗi ký tự.',
    });
    return fallback;
  }
  const trimmed = raw.trim();
  if (trimmed.length > MAX_GRADE_NOTES_LENGTH) {
    errors.push({
      field: 'notes',
      code: 'INVALID_TEXT_LENGTH',
      message: `Ghi chú điểm không được vượt quá ${MAX_GRADE_NOTES_LENGTH} ký tự.`,
    });
    return fallback;
  }
  return trimmed.length > 0 ? trimmed : null;
}

function validateMandatoryReason(
  raw: unknown,
  actionLabel: string,
  errors: GradeValidationError[]
): string {
  if (typeof raw !== 'string') {
    errors.push({
      field: 'reason',
      code: 'REASON_REQUIRED',
      message: `Bắt buộc nhập lý do khi ${actionLabel}.`,
    });
    return '';
  }
  const trimmed = raw.trim();
  if (trimmed.length < MIN_GRADE_REASON_LENGTH) {
    errors.push({
      field: 'reason',
      code: 'REASON_REQUIRED',
      message: `Lý do ${actionLabel} phải có tối thiểu ${MIN_GRADE_REASON_LENGTH} ký tự.`,
    });
    return '';
  }
  if (trimmed.length > MAX_GRADE_REASON_LENGTH) {
    errors.push({
      field: 'reason',
      code: 'INVALID_TEXT_LENGTH',
      message: `Lý do ${actionLabel} không được vượt quá ${MAX_GRADE_REASON_LENGTH} ký tự.`,
    });
    return '';
  }
  return trimmed;
}

function rejectForbiddenFields(
  rawInput: Record<string, unknown>,
  forbiddenList: readonly string[],
  errors: GradeValidationError[]
): void {
  for (const key of Object.keys(rawInput)) {
    if (forbiddenList.includes(key) && rawInput[key] !== undefined) {
      errors.push({
        field: key,
        code: 'IMMUTABLE_FIELD_UPDATE',
        message: `Trường "${key}" do hệ thống quản lý hoặc bất biến, không được gửi trực tiếp từ client.`,
      });
    }
  }
}

// ============================================================================
// PURE WORKFLOW VALIDATORS (PG / JSON PARITY)
// ============================================================================

export function validateCreateGrade(
  input: CreateGradeInput & Record<string, unknown>,
  ref: GradeReferenceContext | null,
  actor: GradeActorContext
): GradeValidationResult<NormalizedCreateGrade> {
  const errors: GradeValidationError[] = [];

  if (actor.role === 'STUDENT') {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Sinh viên không có quyền nhập điểm.',
        },
      ],
    };
  }

  rejectForbiddenFields(input, DERIVED_CREATE_FORBIDDEN_FIELDS, errors);

  const enrollmentId = typeof input.enrollmentId === 'string' ? input.enrollmentId.trim() : '';
  if (!enrollmentId) {
    errors.push({
      field: 'enrollmentId',
      code: 'MISSING_REQUIRED_FIELD',
      message: 'Mã ghi danh (enrollmentId) là bắt buộc.',
    });
  } else if (!ref) {
    errors.push({
      field: 'enrollmentId',
      code: 'INVALID_REFERENCE_ENROLLMENT',
      message: `Không tìm thấy bản ghi ghi danh "${enrollmentId}".`,
    });
  } else {
    if (ref.gradeAlreadyExists) {
      errors.push({
        field: 'enrollmentId',
        code: 'DUPLICATE_ENROLLMENT_GRADE',
        message: `Bản ghi ghi danh "${enrollmentId}" đã có bảng điểm (quan hệ 1:1).`,
      });
    }
    if (ref.enrollmentStatus !== 'ENROLLED') {
      errors.push({
        field: 'enrollmentId',
        code: 'ENROLLMENT_NOT_ELIGIBLE_FOR_GRADE',
        message: `Chỉ được tạo điểm cho ghi danh ở trạng thái ENROLLED (hiện tại: ${ref.enrollmentStatus}).`,
      });
    }
    if (actor.role === 'LECTURER' && ref.sectionLecturerId !== actor.userId) {
      errors.push({
        field: 'role',
        code: 'FORBIDDEN_ROLE',
        message: 'Giảng viên chỉ được nhập điểm cho lớp học phần mình phụ trách.',
      });
    }
    const allowedSectionStatuses: CourseSectionStatus[] =
      actor.role === 'ADMIN' ? ['ACTIVE', 'COMPLETED'] : ['ACTIVE'];
    if (!allowedSectionStatuses.includes(ref.sectionStatus)) {
      errors.push({
        field: 'courseSectionId',
        code: 'SECTION_NOT_ELIGIBLE_FOR_GRADE',
        message: `Lớp học phần ở trạng thái ${ref.sectionStatus} không đủ điều kiện nhập điểm.`,
      });
    }
  }

  const cc = validateOptionalScore(input.diemChuyenCan, 'diemChuyenCan', 'Điểm chuyên cần', errors);
  const gk = validateOptionalScore(input.diemGiuaKy, 'diemGiuaKy', 'Điểm giữa kỳ', errors);
  const ck = validateOptionalScore(input.diemCuoiKy, 'diemCuoiKy', 'Điểm cuối kỳ', errors);
  const weights = validateWeights(
    input.weightCC,
    input.weightGK,
    input.weightCK,
    DEFAULT_GRADE_WEIGHTS,
    errors
  );
  const isDatn = typeof input.isDatn === 'boolean' ? input.isDatn : false;
  const excludeFromGpa = typeof input.excludeFromGpa === 'boolean' ? input.excludeFromGpa : false;
  const notes = validateOptionalNotes(input.notes, null, errors);

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  const derived = computeGradeDerivedFields(
    cc,
    gk,
    ck,
    weights.weightCC,
    weights.weightGK,
    weights.weightCK,
    isDatn
  );

  return {
    valid: true,
    data: {
      enrollmentId,
      diemChuyenCan: cc,
      diemGiuaKy: gk,
      diemCuoiKy: ck,
      weightCC: weights.weightCC,
      weightGK: weights.weightGK,
      weightCK: weights.weightCK,
      isDatn,
      excludeFromGpa,
      notes,
      derived,
    },
    errors: [],
  };
}

export function validateUpdateGrade(
  existing: Grade,
  input: UpdateGradeInput & Record<string, unknown>,
  ref: GradeReferenceContext,
  actor: GradeActorContext
): GradeValidationResult<NormalizedUpdateGrade> {
  const errors: GradeValidationError[] = [];

  if (actor.role === 'STUDENT') {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Sinh viên không có quyền chỉnh sửa điểm.',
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
          message: 'Giảng viên chỉ được cập nhật điểm cho lớp học phần mình phụ trách.',
        },
      ],
    };
  }

  rejectForbiddenFields(input, IMMUTABLE_OR_DERIVED_GRADE_FIELDS, errors);

  if (existing.gradeStatus === 'FINALIZED') {
    errors.push({
      field: 'gradeStatus',
      code: 'GRADE_FINALIZED_IMMUTABLE',
      message: 'Điểm đã FINALIZED không thể sửa bằng PUT thường. Admin vui lòng dùng AMEND hoặc REOPEN.',
    });
  } else if (existing.gradeStatus === 'SUBMITTED') {
    errors.push({
      field: 'gradeStatus',
      code: 'GRADE_FINALIZED_IMMUTABLE',
      message: 'Điểm đã SUBMITTED đang khóa chỉnh sửa. Admin cần trả về DRAFT trước khi chỉnh sửa.',
    });
  }

  if (ref.enrollmentStatus !== 'ENROLLED') {
    errors.push({
      field: 'enrollmentId',
      code: 'ENROLLMENT_NOT_ELIGIBLE_FOR_GRADE',
      message: `Không thể sửa điểm khi ghi danh đang ở trạng thái ${ref.enrollmentStatus}.`,
    });
  }

  if (!canRoleEditDraftGrade(actor, ref)) {
    errors.push({
      field: 'courseSectionId',
      code: 'SECTION_NOT_ELIGIBLE_FOR_GRADE',
      message: `Lớp học phần ở trạng thái ${ref.sectionStatus} không cho phép vai trò ${actor.role} sửa điểm.`,
    });
  }

  const cc =
    input.diemChuyenCan === undefined
      ? existing.diemChuyenCan
      : validateOptionalScore(input.diemChuyenCan, 'diemChuyenCan', 'Điểm chuyên cần', errors);
  const gk =
    input.diemGiuaKy === undefined
      ? existing.diemGiuaKy
      : validateOptionalScore(input.diemGiuaKy, 'diemGiuaKy', 'Điểm giữa kỳ', errors);
  const ck =
    input.diemCuoiKy === undefined
      ? existing.diemCuoiKy
      : validateOptionalScore(input.diemCuoiKy, 'diemCuoiKy', 'Điểm cuối kỳ', errors);

  const weights = validateWeights(
    input.weightCC,
    input.weightGK,
    input.weightCK,
    { weightCC: existing.weightCC, weightGK: existing.weightGK, weightCK: existing.weightCK },
    errors
  );

  const isDatn = input.isDatn === undefined ? existing.isDatn : Boolean(input.isDatn);
  const excludeFromGpa =
    input.excludeFromGpa === undefined ? existing.excludeFromGpa : Boolean(input.excludeFromGpa);
  const notes = validateOptionalNotes(input.notes, existing.notes, errors);

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  const derived = computeGradeDerivedFields(
    cc,
    gk,
    ck,
    weights.weightCC,
    weights.weightGK,
    weights.weightCK,
    isDatn
  );

  return {
    valid: true,
    data: {
      diemChuyenCan: cc,
      diemGiuaKy: gk,
      diemCuoiKy: ck,
      weightCC: weights.weightCC,
      weightGK: weights.weightGK,
      weightCK: weights.weightCK,
      isDatn,
      excludeFromGpa,
      notes,
      derived,
    },
    errors: [],
  };
}

export function validateSubmitGrade(
  existing: Grade,
  input: SubmitGradeInput | undefined,
  ref: GradeReferenceContext,
  actor: GradeActorContext
): GradeValidationResult<NormalizedSubmitGrade> {
  const errors: GradeValidationError[] = [];

  if (actor.role === 'STUDENT') {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Sinh viên không có quyền nộp bảng điểm.',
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
          message: 'Giảng viên chỉ được nộp điểm cho lớp học phần mình phụ trách.',
        },
      ],
    };
  }

  if (existing.gradeStatus !== 'DRAFT') {
    errors.push({
      field: 'gradeStatus',
      code: 'INVALID_STATUS_TRANSITION',
      message: `Chỉ có thể nộp (SUBMIT) điểm từ trạng thái DRAFT (hiện tại: ${existing.gradeStatus}).`,
    });
  }

  if (ref.enrollmentStatus !== 'ENROLLED') {
    errors.push({
      field: 'enrollmentId',
      code: 'ENROLLMENT_NOT_ELIGIBLE_FOR_GRADE',
      message: `Chỉ được nộp điểm cho ghi danh ở trạng thái ENROLLED (hiện tại: ${ref.enrollmentStatus}).`,
    });
  }

  if (!canRoleSubmitGrade(actor, ref)) {
    errors.push({
      field: 'courseSectionId',
      code: 'SECTION_NOT_ELIGIBLE_FOR_GRADE',
      message: `Lớp học phần ở trạng thái ${ref.sectionStatus} không đủ điều kiện nộp điểm.`,
    });
  }

  if (
    existing.diemChuyenCan === null ||
    existing.diemGiuaKy === null ||
    existing.diemCuoiKy === null
  ) {
    errors.push({
      field: 'scores',
      code: 'INCOMPLETE_GRADE_COMPONENTS',
      message: 'Phải nhập đầy đủ điểm Chuyên cần, Giữa kỳ và Cuối kỳ trước khi nộp (SUBMITTED).',
    });
  }

  const notes = validateOptionalNotes(input?.notes, existing.notes, errors);

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  const derived = computeGradeDerivedFields(
    existing.diemChuyenCan!,
    existing.diemGiuaKy!,
    existing.diemCuoiKy!,
    existing.weightCC,
    existing.weightGK,
    existing.weightCK,
    existing.isDatn
  );

  return {
    valid: true,
    data: {
      notes,
      derived: {
        diemTongKet10: derived.diemTongKet10!,
        diemThang4: derived.diemThang4!,
        diemChu: derived.diemChu!,
        resultStatus: derived.resultStatus as 'PASSED' | 'FAILED',
      },
    },
    errors: [],
  };
}

export function validateReturnGradeToDraft(
  existing: Grade,
  input: ReturnGradeToDraftInput,
  ref: GradeReferenceContext,
  actor: GradeActorContext
): GradeValidationResult<NormalizedReturnGradeToDraft> {
  const errors: GradeValidationError[] = [];

  if (!canRoleReturnGradeToDraft(actor.role)) {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Chỉ ADMIN mới có quyền trả bảng điểm từ SUBMITTED về DRAFT.',
        },
      ],
    };
  }

  if (existing.gradeStatus !== 'SUBMITTED') {
    errors.push({
      field: 'gradeStatus',
      code: 'INVALID_STATUS_TRANSITION',
      message: `Chỉ có thể trả về DRAFT khi điểm đang ở trạng thái SUBMITTED (hiện tại: ${existing.gradeStatus}).`,
    });
  }

  if (ref.enrollmentStatus !== 'ENROLLED') {
    errors.push({
      field: 'enrollmentId',
      code: 'ENROLLMENT_NOT_ELIGIBLE_FOR_GRADE',
      message: `Ghi danh đang ở trạng thái ${ref.enrollmentStatus}, không thể trả về DRAFT.`,
    });
  }

  const reason = validateMandatoryReason(input?.reason, 'trả điểm về DRAFT', errors);

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return { valid: true, data: { reason }, errors: [] };
}

export function validateFinalizeGrade(
  existing: Grade,
  input: FinalizeGradeInput | undefined,
  ref: GradeReferenceContext,
  actor: GradeActorContext
): GradeValidationResult<NormalizedFinalizeGrade> {
  const errors: GradeValidationError[] = [];

  if (!canRoleFinalizeGrade(actor.role)) {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Chỉ ADMIN mới có quyền chốt điểm chính thức (FINALIZED).',
        },
      ],
    };
  }

  if (existing.gradeStatus === 'FINALIZED') {
    errors.push({
      field: 'gradeStatus',
      code: 'GRADE_ALREADY_FINALIZED',
      message: 'Bản ghi điểm này đã được chốt (FINALIZED) trước đó.',
    });
  }

  if (ref.sectionStatus !== 'ACTIVE' && ref.sectionStatus !== 'COMPLETED') {
    errors.push({
      field: 'courseSectionId',
      code: 'SECTION_NOT_ELIGIBLE_FOR_GRADE',
      message: `Không thể chốt điểm cho lớp học phần đang ở trạng thái ${ref.sectionStatus}.`,
    });
  }

  if (ref.enrollmentStatus !== 'ENROLLED') {
    errors.push({
      field: 'enrollmentId',
      code: 'ENROLLMENT_NOT_ELIGIBLE_FOR_GRADE',
      message: `Chỉ được chốt điểm cho ghi danh ở trạng thái ENROLLED (hiện tại: ${ref.enrollmentStatus}).`,
    });
  }

  if (
    existing.diemChuyenCan === null ||
    existing.diemGiuaKy === null ||
    existing.diemCuoiKy === null
  ) {
    errors.push({
      field: 'scores',
      code: 'INCOMPLETE_GRADE_COMPONENTS',
      message: 'Không thể chốt điểm khi còn thiếu điểm Chuyên cần, Giữa kỳ hoặc Cuối kỳ.',
    });
  }

  const notes = validateOptionalNotes(input?.notes, existing.notes, errors);

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  const derived = computeGradeDerivedFields(
    existing.diemChuyenCan!,
    existing.diemGiuaKy!,
    existing.diemCuoiKy!,
    existing.weightCC,
    existing.weightGK,
    existing.weightCK,
    existing.isDatn
  );
  const resultStatus = derived.resultStatus as 'PASSED' | 'FAILED';

  return {
    valid: true,
    data: {
      notes,
      derived: {
        diemTongKet10: derived.diemTongKet10!,
        diemThang4: derived.diemThang4!,
        diemChu: derived.diemChu!,
        resultStatus,
      },
      targetEnrollmentStatus: resultStatus === 'PASSED' ? 'COMPLETED' : 'FAILED',
    },
    errors: [],
  };
}

export function validateBulkFinalizeSectionGrades(
  sectionStatus: CourseSectionStatus,
  candidates: readonly BulkFinalizeGradeCandidate[],
  rawNotes: unknown,
  actor: GradeActorContext
): GradeValidationResult<NormalizedBulkFinalizePlan> {
  const errors: GradeValidationError[] = [];

  if (!canRoleFinalizeGrade(actor.role)) {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Chỉ ADMIN mới có quyền chốt điểm hàng loạt cho lớp học phần.',
        },
      ],
    };
  }

  if (sectionStatus !== 'ACTIVE' && sectionStatus !== 'COMPLETED') {
    return {
      valid: false,
      errors: [
        {
          field: 'courseSectionId',
          code: 'SECTION_NOT_ELIGIBLE_FOR_GRADE',
          message: `Lớp học phần ở trạng thái ${sectionStatus} không đủ điều kiện chốt điểm hàng loạt.`,
        },
      ],
    };
  }

  if (candidates.length === 0) {
    return {
      valid: false,
      errors: [
        {
          field: 'enrollmentIds',
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Không có bản ghi điểm nào hợp lệ để chốt trong lớp học phần này.',
        },
      ],
    };
  }

  const notes = validateOptionalNotes(rawNotes, null, errors);
  const items: NormalizedBulkFinalizePlan['items'] = [];

  for (const { grade, ref } of candidates) {
    const res = validateFinalizeGrade(grade, { notes: notes ?? undefined }, ref, actor);
    if (!res.valid || !res.data) {
      for (const e of res.errors) {
        errors.push({
          field: `enrollment:${grade.enrollmentId}:${e.field}`,
          code: e.code,
          message: `[${ref.maSV}] ${e.message}`,
        });
      }
      continue;
    }
    items.push({
      gradeId: grade.id,
      enrollmentId: grade.enrollmentId,
      derived: res.data.derived,
      targetEnrollmentStatus: res.data.targetEnrollmentStatus,
    });
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return { valid: true, data: { items, notes }, errors: [] };
}

/**
 * Validates ADMIN-only AMEND on a FINALIZED grade (Decision #3 + Recommendation #3).
 * - Preserves submittedBy & submittedAt (process history).
 * - Blocks if any subsequent RETAKE / IMPROVE enrollment references this enrollment.
 * - Atomically synchronizes enrollments.enrollment_status (COMPLETED <-> FAILED).
 */
export function validateAmendGrade(
  existing: Grade,
  input: AmendGradeInput & Record<string, unknown>,
  ref: GradeReferenceContext,
  actor: GradeActorContext
): GradeValidationResult<NormalizedAmendGrade> {
  const errors: GradeValidationError[] = [];

  if (!canRoleAmendOrReopenGrade(actor.role)) {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Chỉ ADMIN mới có quyền đính chính (AMEND) điểm đã chốt.',
        },
      ],
    };
  }

  rejectForbiddenFields(input, IMMUTABLE_OR_DERIVED_GRADE_FIELDS, errors);

  if (existing.gradeStatus !== 'FINALIZED') {
    errors.push({
      field: 'gradeStatus',
      code: 'INVALID_STATUS_TRANSITION',
      message: `Chỉ được thực hiện AMEND trên bản ghi điểm đã FINALIZED (hiện tại: ${existing.gradeStatus}).`,
    });
  }

  if (ref.sectionStatus !== 'ACTIVE' && ref.sectionStatus !== 'COMPLETED') {
    errors.push({
      field: 'courseSectionId',
      code: 'SECTION_NOT_ELIGIBLE_FOR_GRADE',
      message: `Không thể đính chính điểm khi lớp học phần ở trạng thái ${ref.sectionStatus}.`,
    });
  }

  if (ref.enrollmentStatus !== 'COMPLETED' && ref.enrollmentStatus !== 'FAILED') {
    errors.push({
      field: 'enrollmentId',
      code: 'ENROLLMENT_NOT_ELIGIBLE_FOR_GRADE',
      message: `Bản ghi ghi danh phải ở trạng thái COMPLETED hoặc FAILED mới có thể AMEND (hiện tại: ${ref.enrollmentStatus}).`,
    });
  }

  if (ref.hasSubsequentEnrollment) {
    errors.push({
      field: 'enrollmentId',
      code: 'GRADE_HAS_SUBSEQUENT_ATTEMPT',
      message:
        'Không thể đính chính (AMEND) điểm vì sinh viên đã phát sinh lần học lại (RETAKE) hoặc cải thiện (IMPROVE) kế tiếp.',
    });
  }

  const reason = validateMandatoryReason(input.reason, 'đính chính (AMEND) điểm đã chốt', errors);
  const cc = validateOptionalScore(input.diemChuyenCan, 'diemChuyenCan', 'Điểm chuyên cần', errors);
  const gk = validateOptionalScore(input.diemGiuaKy, 'diemGiuaKy', 'Điểm giữa kỳ', errors);
  const ck = validateOptionalScore(input.diemCuoiKy, 'diemCuoiKy', 'Điểm cuối kỳ', errors);

  if (cc === null || gk === null || ck === null) {
    errors.push({
      field: 'scores',
      code: 'INCOMPLETE_GRADE_COMPONENTS',
      message: 'Đính chính (AMEND) bắt buộc cung cấp đầy đủ điểm Chuyên cần, Giữa kỳ và Cuối kỳ.',
    });
  }

  const weights = validateWeights(
    input.weightCC,
    input.weightGK,
    input.weightCK,
    { weightCC: existing.weightCC, weightGK: existing.weightGK, weightCK: existing.weightCK },
    errors
  );

  const isDatn = input.isDatn === undefined ? existing.isDatn : Boolean(input.isDatn);
  const excludeFromGpa =
    input.excludeFromGpa === undefined ? existing.excludeFromGpa : Boolean(input.excludeFromGpa);
  const notes = validateOptionalNotes(input.notes, existing.notes, errors);

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  const derived = computeGradeDerivedFields(
    cc!,
    gk!,
    ck!,
    weights.weightCC,
    weights.weightGK,
    weights.weightCK,
    isDatn
  );
  const resultStatus = derived.resultStatus as 'PASSED' | 'FAILED';

  return {
    valid: true,
    data: {
      diemChuyenCan: cc!,
      diemGiuaKy: gk!,
      diemCuoiKy: ck!,
      weightCC: weights.weightCC,
      weightGK: weights.weightGK,
      weightCK: weights.weightCK,
      isDatn,
      excludeFromGpa,
      reason,
      notes,
      derived: {
        diemTongKet10: derived.diemTongKet10!,
        diemThang4: derived.diemThang4!,
        diemChu: derived.diemChu!,
        resultStatus,
      },
      targetEnrollmentStatus: resultStatus === 'PASSED' ? 'COMPLETED' : 'FAILED',
      preserveSubmittedMetadata: true,
    },
    errors: [],
  };
}

/**
 * Validates ADMIN-only REOPEN from FINALIZED -> DRAFT (Decision #3 + Recommendation #2).
 * - Clears finalizedBy, finalizedAt AND submittedBy, submittedAt.
 * - Atomically reverts enrollment COMPLETED/FAILED -> ENROLLED (completed_at = NULL)
 *   STRICTLY inside gradeStore.reopenGrade() (NEVER via enrollment status API).
 * - Blocks with 409 GRADE_HAS_SUBSEQUENT_ATTEMPT if any RETAKE/IMPROVE references this enrollment.
 */
export function validateReopenGrade(
  existing: Grade,
  input: ReopenGradeInput,
  ref: GradeReferenceContext,
  actor: GradeActorContext
): GradeValidationResult<NormalizedReopenGrade> {
  const errors: GradeValidationError[] = [];

  if (!canRoleAmendOrReopenGrade(actor.role)) {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Chỉ ADMIN mới có quyền mở lại (REOPEN) điểm đã chốt.',
        },
      ],
    };
  }

  if (existing.gradeStatus !== 'FINALIZED') {
    errors.push({
      field: 'gradeStatus',
      code: 'INVALID_STATUS_TRANSITION',
      message: `Chỉ được thực hiện REOPEN từ trạng thái FINALIZED (hiện tại: ${existing.gradeStatus}).`,
    });
  }

  if (ref.sectionStatus !== 'ACTIVE' && ref.sectionStatus !== 'COMPLETED') {
    errors.push({
      field: 'courseSectionId',
      code: 'SECTION_NOT_ELIGIBLE_FOR_GRADE',
      message: `Không thể mở lại điểm khi lớp học phần ở trạng thái ${ref.sectionStatus}.`,
    });
  }

  if (ref.enrollmentStatus !== 'COMPLETED' && ref.enrollmentStatus !== 'FAILED') {
    errors.push({
      field: 'enrollmentId',
      code: 'ENROLLMENT_NOT_ELIGIBLE_FOR_GRADE',
      message: `Bản ghi ghi danh phải ở trạng thái COMPLETED hoặc FAILED mới có thể REOPEN (hiện tại: ${ref.enrollmentStatus}).`,
    });
  }

  if (ref.hasSubsequentEnrollment) {
    errors.push({
      field: 'enrollmentId',
      code: 'GRADE_HAS_SUBSEQUENT_ATTEMPT',
      message:
        'Không thể mở lại (REOPEN) điểm vì sinh viên đã phát sinh lần học lại (RETAKE) hoặc cải thiện (IMPROVE) kế tiếp.',
    });
  }

  const reason = validateMandatoryReason(input?.reason, 'mở lại (REOPEN) điểm đã chốt', errors);

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    data: {
      reason,
      targetEnrollmentStatus: 'ENROLLED',
      clearCompletedAt: true,
      clearSubmittedMetadata: true,
      clearFinalizedMetadata: true,
    },
    errors: [],
  };
}

export function validateDeleteGrade(
  existing: Grade,
  actor: GradeActorContext
): GradeValidationResult<{ id: string }> {
  if (!canRoleDeleteGrade(actor.role)) {
    return {
      valid: false,
      errors: [
        {
          field: 'role',
          code: 'FORBIDDEN_ROLE',
          message: 'Chỉ ADMIN mới có quyền xóa bản ghi điểm.',
        },
      ],
    };
  }

  if (!isDeletableGradeStatus(existing.gradeStatus)) {
    return {
      valid: false,
      errors: [
        {
          field: 'gradeStatus',
          code: 'DELETE_FORBIDDEN_IN_STATUS',
          message: `Chỉ được phép xóa bản ghi điểm ở trạng thái DRAFT (hiện tại: ${existing.gradeStatus}).`,
        },
      ],
    };
  }

  return { valid: true, data: { id: existing.id }, errors: [] };
}
