import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type pg from 'pg';
import * as dbModule from './index';
import {
  BulkEnrollByClassInput,
  ChangeEnrollmentStatusInput,
  CourseSection,
  CourseSectionStatus,
  CourseSectionType,
  CreateEnrollmentInput,
  Enrollment,
  EnrollmentActorContext,
  EnrollmentErrorCode,
  EnrollmentFilterQuery,
  EnrollmentReferenceEntityType,
  EnrollmentRegistrationSource,
  EnrollmentRegistrationType,
  EnrollmentRepositoryResult,
  EnrollmentStatus,
  EnrollmentValidationError,
  EnrollmentView,
  UpdateEnrollmentInput,
} from '../types';
import {
  ELIGIBLE_STUDENT_STATUS,
  EnrollmentHistoryEntry,
  EnrollmentReferenceSection,
  EnrollmentReferenceSnapshot,
  EnrollmentReferenceStudent,
  canRoleChangeEnrollmentStatus,
  canRoleDeleteEnrollment,
  canRoleMutateEnrollment,
  canRoleViewEnrollment,
  isActiveEnrollmentStatus,
  isCapacityConsumingEnrollmentStatus,
  validateBulkEnrollByClass,
  validateChangeEnrollmentStatus,
  validateCreateEnrollment,
  validateDeleteEnrollment,
  validateUpdateEnrollment,
} from '../utils/enrollmentValidation';
import {
  createAuditLog,
  getAllHocKy,
  getAllLop,
  getAllMonHoc,
  getAllNamHoc,
  getAllSinhVien,
  getAllUsers,
} from './dbOperations';
import {
  getCourseSectionsSnapshotInternal,
  registerCourseSectionEnrollmentGuards,
} from './courseSectionStore';

const pool: pg.Pool | null = (dbModule as { pool?: pg.Pool | null }).pool || null;

const ENROLLMENTS_STORE_PATH = path.join(process.cwd(), '.enrollments_storage.json');
const ENROLLMENTS_MIGRATION_PATH = path.join(
  process.cwd(),
  'scripts',
  'migration',
  '15_enrollments.sql'
);

interface EnrollmentsDiskStore {
  version: number;
  enrollments: Enrollment[];
}

let memoryEnrollments: Enrollment[] = [];
let jsonWriteQueue: Promise<unknown> = Promise.resolve();

/**
 * Backward-compatible downstream guard provider shape used by gradeStore (Phase 3.4).
 */
export interface EnrollmentDownstreamGuardProvider {
  hasAnyGradeForEnrollment: (enrollmentId: string) => boolean;
  hasLockedGradeForEnrollment: (enrollmentId: string) => boolean;
}

/**
 * Keyed Multi-Provider Downstream Guard Registry (Phase 3.5.1B).
 * Allows gradeStore, attendanceStore, and future modules to register independently
 * without last-registration-wins overwrites.
 */
export interface EnrollmentDownstreamGuard {
  moduleName: string;
  /** Blocks hard DELETE of enrollment (409 ENROLLMENT_IN_USE) */
  hasAnyReferenceForEnrollment: (enrollmentId: string) => boolean;
  /** Optional: blocks ENROLLED -> DROPPED transition (409 ENROLLMENT_IN_USE) */
  blocksDropForEnrollment?: (enrollmentId: string) => boolean;
  /** Optional Vietnamese conflict message per operation */
  getConflictMessage?: (operation: 'DELETE' | 'DROP') => string;
}

const downstreamGuardRegistry = new Map<string, EnrollmentDownstreamGuard>();

export function registerEnrollmentDownstreamGuard(guard: EnrollmentDownstreamGuard): void {
  downstreamGuardRegistry.set(guard.moduleName, guard);
}

/**
 * Backward-compatible adapter for gradeStore.ts (registers under key 'grades').
 * Keeps gradeStore.ts 100% untouched while coexisting with attendanceStore.
 */
export function registerEnrollmentDownstreamGuards(
  provider: EnrollmentDownstreamGuardProvider
): void {
  registerEnrollmentDownstreamGuard({
    moduleName: 'grades',
    hasAnyReferenceForEnrollment: provider.hasAnyGradeForEnrollment,
    blocksDropForEnrollment: provider.hasLockedGradeForEnrollment,
    getConflictMessage: (operation) =>
      operation === 'DROP'
        ? 'Không thể chuyển ghi danh sang DROPPED vì đã tồn tại bảng điểm ở trạng thái SUBMITTED hoặc FINALIZED.'
        : 'Không thể xóa bản ghi ghi danh vì đã tồn tại bản ghi điểm (grades) tham chiếu.',
  });
}

/**
 * Read-only snapshot for internal 1-way cross-store consumers (e.g., gradeStore).
 */
export function getEnrollmentsSnapshotInternal(): Enrollment[] {
  return [...memoryEnrollments];
}

export interface InternalEnrollmentJsonTx {
  snapshot: () => Enrollment[];
  commit: (nextEnrollments: Enrollment[]) => void;
  restore: (prevEnrollments: Enrollment[]) => void;
}

/**
 * Internal 1-way cross-store JSON lock helper used EXCLUSIVELY by gradeStore
 * for atomic Grade + Enrollment mutations (FINALIZE / BULK_FINALIZE / AMEND / REOPEN).
 * Lock order is strictly 1-way: gradeJsonWriteQueue -> enrollmentJsonWriteQueue.
 */
export async function runInsideEnrollmentJsonWriteLock<T>(
  task: (tx: InternalEnrollmentJsonTx) => Promise<T>
): Promise<T> {
  return withJsonWriteLock(async () => {
    const tx: InternalEnrollmentJsonTx = {
      snapshot: () => [...memoryEnrollments],
      commit: (nextEnrollments: Enrollment[]) => {
        saveEnrollmentsAtomically(nextEnrollments);
        memoryEnrollments = nextEnrollments;
      },
      restore: (prevEnrollments: Enrollment[]) => {
        memoryEnrollments = prevEnrollments;
        saveEnrollmentsAtomically(prevEnrollments);
      },
    };
    return task(tx);
  });
}

function generateEnrollmentId(): string {
  return `enr_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

function formatAuditTimestamp(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())} ${pad(
    now.getDate()
  )}/${pad(now.getMonth() + 1)}/${now.getFullYear()}`;
}

function loadEnrollmentsFromDisk(): void {
  try {
    if (!fs.existsSync(ENROLLMENTS_STORE_PATH)) {
      memoryEnrollments = [];
      return;
    }
    const raw = fs.readFileSync(ENROLLMENTS_STORE_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<EnrollmentsDiskStore>;
    if (Array.isArray(parsed.enrollments)) {
      memoryEnrollments = parsed.enrollments;
    } else {
      memoryEnrollments = [];
    }
  } catch (err) {
    console.warn('[Enrollments] Không thể đọc .enrollments_storage.json:', err);
    memoryEnrollments = [];
  }
}

function saveEnrollmentsAtomically(records: Enrollment[]): void {
  const payload: EnrollmentsDiskStore = {
    version: 1,
    enrollments: records,
  };
  const tmpPath = `${ENROLLMENTS_STORE_PATH}.${process.pid}.${Date.now()}.${crypto
    .randomBytes(2)
    .toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8');
    fs.renameSync(tmpPath, ENROLLMENTS_STORE_PATH);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function withJsonWriteLock<T>(task: () => Promise<T>): Promise<T> {
  const next = jsonWriteQueue.then(task, task);
  jsonWriteQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

/**
 * JSON Audit Policy (Approved):
 * Never rollback committed enrollment business data if createAuditLog() fails;
 * log warning instead. (PostgreSQL remains strictly Audit-Atomic inside BEGIN...COMMIT.)
 */
async function safeJsonAuditLog(entry: Parameters<typeof createAuditLog>[0]): Promise<void> {
  try {
    await createAuditLog(entry);
  } catch (err) {
    console.warn('[Enrollments] Audit log failed in JSON fallback (business data preserved):', err);
  }
}

// Initial boot load for JSON fallback (zero fake seed data)
loadEnrollmentsFromDisk();

function mapValidationFailure<T>(
  errors: EnrollmentValidationError[]
): EnrollmentRepositoryResult<T> {
  const first = errors[0];
  const code = first?.code || 'MISSING_REQUIRED_FIELD';
  let httpStatus: EnrollmentRepositoryResult<T>['httpStatus'] = 400;

  if (code === 'FORBIDDEN_ROLE') {
    httpStatus = 403;
  } else if (code === 'ENROLLMENT_NOT_FOUND') {
    httpStatus = 404;
  } else if (
    code === 'SECTION_NOT_ACCEPTING_ENROLLMENTS' ||
    code === 'STUDENT_NOT_ELIGIBLE' ||
    code === 'DUPLICATE_SECTION_ENROLLMENT' ||
    code === 'DUPLICATE_SUBJECT_IN_SEMESTER' ||
    code === 'INVALID_REGISTRATION_ELIGIBILITY' ||
    code === 'SECTION_CAPACITY_EXCEEDED' ||
    code === 'ENROLLMENT_TERMINAL_IMMUTABLE' ||
    code === 'DELETE_FORBIDDEN_IN_STATUS' ||
    code === 'ENROLLMENT_IN_USE'
  ) {
    httpStatus = 409;
  }

  return {
    success: false,
    errorCode: code,
    errors,
    message: first?.message || 'Dữ liệu ghi danh lớp học phần không hợp lệ.',
    httpStatus,
  };
}

function mapPgError<T>(err: any): EnrollmentRepositoryResult<T> {
  const pgCode: string | undefined = err?.code;
  const constraint: string | undefined = err?.constraint;

  if (pgCode === '23505') {
    return {
      success: false,
      errorCode: 'DUPLICATE_SECTION_ENROLLMENT',
      message: 'Sinh viên đã có ghi danh hiệu lực trong lớp học phần này.',
      httpStatus: 409,
    };
  }

  if (pgCode === '23503') {
    if (constraint === 'fk_enrollments_course_section') {
      return {
        success: false,
        errorCode: 'INVALID_REFERENCE_COURSE_SECTION',
        message: 'Lớp học phần tham chiếu không tồn tại.',
        httpStatus: 400,
      };
    }
    if (constraint === 'fk_enrollments_sinh_vien') {
      return {
        success: false,
        errorCode: 'INVALID_REFERENCE_STUDENT',
        message: 'Sinh viên tham chiếu không tồn tại.',
        httpStatus: 400,
      };
    }
    if (constraint === 'fk_enrollments_previous') {
      return {
        success: false,
        errorCode: 'INVALID_PREVIOUS_ENROLLMENT',
        message: 'Bản ghi lần học trước (previousEnrollmentId) không tồn tại.',
        httpStatus: 400,
      };
    }
    return {
      success: false,
      errorCode: 'ENROLLMENT_IN_USE',
      message: 'Không thể thao tác vì bản ghi ghi danh đang được dữ liệu khác tham chiếu.',
      httpStatus: 409,
    };
  }

  if (pgCode === '23514') {
    if (constraint === 'chk_enrollments_status' || constraint === 'chk_enrollments_enrolled_at' || constraint === 'chk_enrollments_dropped_at' || constraint === 'chk_enrollments_completed_at') {
      return {
        success: false,
        errorCode: 'INVALID_ENROLLMENT_STATUS',
        message: 'Trạng thái ghi danh hoặc dấu thời gian trạng thái không hợp lệ.',
        httpStatus: 400,
      };
    }
    if (constraint === 'chk_enrollments_reg_type') {
      return {
        success: false,
        errorCode: 'INVALID_REGISTRATION_TYPE',
        message: 'Loại đăng ký không hợp lệ.',
        httpStatus: 400,
      };
    }
    if (constraint === 'chk_enrollments_source') {
      return {
        success: false,
        errorCode: 'INVALID_REGISTRATION_SOURCE',
        message: 'Nguồn đăng ký không hợp lệ.',
        httpStatus: 400,
      };
    }
    if (constraint === 'chk_enrollments_attempt_bounds') {
      return {
        success: false,
        errorCode: 'INVALID_ATTEMPT_NUMBER',
        message: 'Số lần học không khớp với loại đăng ký.',
        httpStatus: 400,
      };
    }
    if (constraint === 'chk_enrollments_regular_no_prev' || constraint === 'chk_enrollments_no_self_prev') {
      return {
        success: false,
        errorCode: 'INVALID_PREVIOUS_ENROLLMENT',
        message: 'Tham chiếu lần học trước (previousEnrollmentId) vi phạm ràng buộc dữ liệu.',
        httpStatus: 400,
      };
    }
  }

  if (pgCode === '40P01' || pgCode === '40001') {
    console.warn('[Enrollments] Concurrency serialization/deadlock error:', pgCode, err?.message);
    return {
      success: false,
      errorCode: 'STORAGE_PERSISTENCE_ERROR',
      message: 'Xung đột giao dịch đồng thời khi ghi danh. Vui lòng thử lại.',
      httpStatus: 500,
    };
  }

  return {
    success: false,
    errorCode: 'STORAGE_PERSISTENCE_ERROR',
    message: err?.message || 'Lỗi lưu trữ dữ liệu ghi danh lớp học phần.',
    httpStatus: 500,
  };
}

function mapPgRowToEnrollment(row: any): Enrollment {
  return {
    id: row.id,
    courseSectionId: row.course_section_id,
    maSV: row.ma_sv,
    enrollmentStatus: row.enrollment_status as EnrollmentStatus,
    registrationType: row.registration_type as EnrollmentRegistrationType,
    attemptNumber: Number(row.attempt_number),
    previousEnrollmentId: row.previous_enrollment_id ?? null,
    registrationSource: row.registration_source as EnrollmentRegistrationSource,
    registrationDate: row.registration_date,
    enrolledAt: row.enrolled_at ?? null,
    enrolledBy: row.enrolled_by ?? null,
    droppedAt: row.dropped_at ?? null,
    droppedBy: row.dropped_by ?? null,
    dropReason: row.drop_reason ?? null,
    completedAt: row.completed_at ?? null,
    notes: row.notes ?? null,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapPgRowToEnrollmentView(row: any): EnrollmentView {
  return {
    ...mapPgRowToEnrollment(row),
    sectionCode: row.section_code ?? undefined,
    sectionName: row.section_name ?? null,
    sectionType: (row.section_type as CourseSectionType) ?? undefined,
    sectionStatus: (row.section_status as CourseSectionStatus) ?? undefined,
    maMH: row.ma_mh ?? undefined,
    tenMH: row.ten_mh ?? undefined,
    soTinChi:
      row.so_tin_chi !== null && row.so_tin_chi !== undefined
        ? Number(row.so_tin_chi)
        : undefined,
    hocKyId: row.hoc_ky_id ?? undefined,
    tenHocKy: row.ten_hoc_ky ?? undefined,
    namHocId: row.nam_hoc_id ?? undefined,
    tenNamHoc: row.ten_nam_hoc ?? undefined,
    lecturerId: row.lecturer_id ?? null,
    lecturerName: row.lecturer_name ?? null,
    maxCapacity:
      row.max_capacity !== null && row.max_capacity !== undefined
        ? Number(row.max_capacity)
        : undefined,
    hoTenSV: row.ho_ten_sv ?? undefined,
    lopSV: row.lop_sv ?? undefined,
    lopIdSV: row.lop_id_sv ?? null,
    studentStatus: row.student_status ?? undefined,
    enrolledByName: row.enrolled_by_name ?? null,
    droppedByName: row.dropped_by_name ?? null,
  };
}

const PG_SELECT_VIEW_SQL = `
  SELECT
    e."id",
    e."course_section_id",
    e."ma_sv",
    e."enrollment_status",
    e."registration_type",
    e."attempt_number",
    e."previous_enrollment_id",
    e."registration_source",
    e."registration_date",
    e."enrolled_at",
    e."enrolled_by",
    e."dropped_at",
    e."dropped_by",
    e."drop_reason",
    e."completed_at",
    e."notes",
    e."created_by",
    e."updated_by",
    e."created_at",
    e."updated_at",
    cs."section_code",
    cs."section_name",
    cs."section_type",
    cs."status" AS "section_status",
    cs."ma_mh",
    mh."ten_mh",
    mh."so_tin_chi",
    cs."hoc_ky_id",
    hk."ten_hoc_ky",
    hk."nam_hoc_id",
    nh."ten_nam_hoc",
    cs."lecturer_id",
    lec."full_name" AS "lecturer_name",
    cs."max_capacity",
    sv."ho_ten" AS "ho_ten_sv",
    COALESCE(l."ten_lop", sv."lop") AS "lop_sv",
    sv."lop_id" AS "lop_id_sv",
    sv."trang_thai" AS "student_status",
    enr_u."full_name" AS "enrolled_by_name",
    drp_u."full_name" AS "dropped_by_name"
  FROM "enrollments" e
  INNER JOIN "course_sections" cs ON cs."id" = e."course_section_id"
  LEFT JOIN "mon_hoc" mh ON mh."ma_mh" = cs."ma_mh"
  LEFT JOIN "hoc_ky" hk ON hk."hoc_ky_id" = cs."hoc_ky_id"
  LEFT JOIN "nam_hoc" nh ON nh."nam_hoc_id" = hk."nam_hoc_id"
  LEFT JOIN "users" lec ON lec."id" = cs."lecturer_id"
  INNER JOIN "sinh_vien" sv ON sv."ma_sv" = e."ma_sv"
  LEFT JOIN "lop" l ON l."lop_id" = sv."lop_id"
  LEFT JOIN "users" enr_u ON enr_u."id" = e."enrolled_by"
  LEFT JOIN "users" drp_u ON drp_u."id" = e."dropped_by"
`;

async function insertPgAuditLogInTx(
  client: pg.PoolClient,
  params: {
    actor: EnrollmentActorContext;
    action:
      | 'CREATE_ENROLLMENT'
      | 'BULK_CREATE_ENROLLMENT'
      | 'UPDATE_ENROLLMENT'
      | 'CHANGE_ENROLLMENT_STATUS'
      | 'DELETE_ENROLLMENT';
    target: string;
    details: string;
    entityId: string;
    beforeJson?: unknown;
    afterJson?: unknown;
    reason?: string | null;
  }
): Promise<void> {
  const now = new Date();
  const auditId = `log_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  await client.query(
    `INSERT INTO "audit_logs" (
       "id", "timestamp", "user", "role", "action", "target", "details",
       "status", "ip", "created_at", "actor_user_id", "entity_type",
       "entity_id", "before_json", "after_json", "is_sensitive_read", "reason"
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
    [
      auditId,
      formatAuditTimestamp(now),
      params.actor.username,
      params.actor.role,
      params.action,
      params.target,
      params.details,
      'SUCCESS',
      params.actor.ip || '127.0.0.1',
      now.toISOString(),
      params.actor.userId,
      'ENROLLMENT',
      params.entityId,
      params.beforeJson !== undefined ? JSON.stringify(params.beforeJson) : null,
      params.afterJson !== undefined ? JSON.stringify(params.afterJson) : null,
      false,
      params.reason ?? null,
    ]
  );
}

/**
 * Acquires transaction-scoped 2-parameter 64-bit advisory locks on ('enr_chain:' + maSV, maMH)
 * in ascending maSV order. Shared between enrollmentStore (RETAKE/IMPROVE creation) and
 * gradeStore (FINALIZE/AMEND/REOPEN) to prevent cross-semester write skew on RETAKE/IMPROVE chains.
 */
export async function acquirePgEnrollmentChainAdvisoryLocksInTx(
  client: pg.PoolClient,
  studentCodes: string[],
  maMH: string
): Promise<void> {
  const sortedUniqueCodes = Array.from(
    new Set(studentCodes.map((s) => s.trim()).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b));

  const cleanMaMH = maMH.trim();
  for (const maSV of sortedUniqueCodes) {
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`,
      [`enr_chain:${maSV}`, cleanMaMH]
    );
  }
}

/**
 * Acquires transaction-scoped 2-parameter 64-bit advisory locks:
 * 1. ('enr_chain:' + maSV, maMH) — cross-semester RETAKE/IMPROVE chain lock
 * 2. ('enr:' + maSV, hocKyId + ':' + maMH) — same-semester duplicate subject lock
 * Always acquired in ascending maSV order after course_sections lock (deadlock-free).
 */
async function acquirePgSubjectAdvisoryLocksInTx(
  client: pg.PoolClient,
  studentCodes: string[],
  hocKyId: string,
  maMH: string
): Promise<void> {
  await acquirePgEnrollmentChainAdvisoryLocksInTx(client, studentCodes, maMH);

  const sortedUniqueCodes = Array.from(
    new Set(studentCodes.map((s) => s.trim()).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b));

  const scopeKey = `${hocKyId}:${maMH}`;
  for (const maSV of sortedUniqueCodes) {
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`,
      [`enr:${maSV}`, scopeKey]
    );
  }
}

async function lockPgCourseSectionInTx(
  client: pg.PoolClient,
  courseSectionId: string
): Promise<EnrollmentReferenceSection | null> {
  const res = await client.query(
    `SELECT "id", "ma_mh", "hoc_ky_id", "lop_id", "lecturer_id",
            "section_type", "status", "max_capacity", "min_capacity"
       FROM "course_sections"
      WHERE "id" = $1
        FOR UPDATE`,
    [courseSectionId]
  );
  if (res.rows.length === 0) return null;
  const r = res.rows[0];
  return {
    id: r.id,
    maMH: r.ma_mh,
    hocKyId: r.hoc_ky_id,
    lopId: r.lop_id ?? null,
    lecturerId: r.lecturer_id ?? null,
    sectionType: r.section_type as CourseSectionType,
    status: r.status as CourseSectionStatus,
    maxCapacity: Number(r.max_capacity),
    minCapacity: Number(r.min_capacity),
  };
}

async function lockPgStudentsInTx(
  client: pg.PoolClient,
  studentCodes: string[]
): Promise<Map<string, EnrollmentReferenceStudent>> {
  const sortedUnique = Array.from(
    new Set(studentCodes.map((s) => s.trim()).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b));

  const map = new Map<string, EnrollmentReferenceStudent>();
  if (sortedUnique.length === 0) return map;

  const res = await client.query(
    `SELECT "ma_sv", "lop_id", "trang_thai"
       FROM "sinh_vien"
      WHERE "ma_sv" = ANY($1::text[])
      ORDER BY "ma_sv" ASC
        FOR KEY SHARE`,
    [sortedUnique]
  );
  for (const row of res.rows) {
    map.set(row.ma_sv, {
      maSV: row.ma_sv,
      lopId: row.lop_id ?? null,
      trangThai: row.trang_thai,
    });
  }
  return map;
}

async function loadPgEnrollmentSnapshotInTx(
  client: pg.PoolClient,
  section: EnrollmentReferenceSection,
  studentCodes: string[],
  studentsMap: Map<string, EnrollmentReferenceStudent>
): Promise<EnrollmentReferenceSnapshot> {
  const sectionsMap = new Map<string, EnrollmentReferenceSection>([[section.id, section]]);

  // 1. Authoritative occupied capacity count after Level 1 FOR UPDATE lock
  const capRes = await client.query(
    `SELECT COUNT(*)::int AS cnt
       FROM "enrollments"
      WHERE "course_section_id" = $1
        AND "enrollment_status" IN ('ENROLLED', 'COMPLETED', 'FAILED')`,
    [section.id]
  );
  const occupiedCapacityCount = Number(capRes.rows[0]?.cnt || 0);

  // 2. All enrollments for target students across the same subject OR within the target section
  const uniqueCodes = Array.from(new Set(studentCodes.map((s) => s.trim()).filter(Boolean)));
  const existingEnrollments: EnrollmentHistoryEntry[] = [];
  if (uniqueCodes.length > 0) {
    const histRes = await client.query(
      `SELECT e."id",
              e."course_section_id",
              e."ma_sv",
              cs."ma_mh",
              cs."hoc_ky_id",
              e."enrollment_status",
              e."registration_type",
              e."attempt_number"
         FROM "enrollments" e
        INNER JOIN "course_sections" cs ON cs."id" = e."course_section_id"
        WHERE e."ma_sv" = ANY($1::text[])
          AND (e."course_section_id" = $2 OR cs."ma_mh" = $3)`,
      [uniqueCodes, section.id, section.maMH]
    );
    for (const row of histRes.rows) {
      existingEnrollments.push({
        id: row.id,
        courseSectionId: row.course_section_id,
        maSV: row.ma_sv,
        maMH: row.ma_mh,
        hocKyId: row.hoc_ky_id,
        enrollmentStatus: row.enrollment_status as EnrollmentStatus,
        registrationType: row.registration_type as EnrollmentRegistrationType,
        attemptNumber: Number(row.attempt_number),
      });
    }
  }

  return {
    sectionsMap,
    studentsMap,
    existingEnrollments,
    occupiedCapacityCount,
  };
}

interface JsonReferenceMaps {
  sectionsById: Map<string, CourseSection>;
  monHocById: Map<string, { maMH: string; tenMH: string; soTinChi: number }>;
  hocKyById: Map<string, { hocKyID: string; tenHocKy: string; namHocID: string }>;
  namHocById: Map<string, { namHocID: string; tenNamHoc: string }>;
  lopById: Map<string, { lopID: string; tenLop: string }>;
  studentsById: Map<
    string,
    { maSV: string; hoTen: string; lop: string; lopId?: string | null; trangThai: string }
  >;
  usersById: Map<string, { id: string; fullName: string; username: string; role: string }>;
}

async function buildJsonReferenceMaps(): Promise<JsonReferenceMaps> {
  const [monHocList, hocKyList, namHocList, lopList, studentList, userList] = await Promise.all([
    getAllMonHoc(),
    getAllHocKy(),
    getAllNamHoc(),
    getAllLop(),
    getAllSinhVien(),
    getAllUsers(),
  ]);

  const sectionsList = getCourseSectionsSnapshotInternal();

  return {
    sectionsById: new Map(sectionsList.map((s) => [s.id, s])),
    monHocById: new Map(
      monHocList.map((m) => [m.maMH, { maMH: m.maMH, tenMH: m.tenMH, soTinChi: m.soTinChi }])
    ),
    hocKyById: new Map(
      hocKyList.map((hk) => [
        hk.hocKyID,
        { hocKyID: hk.hocKyID, tenHocKy: hk.tenHocKy, namHocID: hk.namHocID },
      ])
    ),
    namHocById: new Map(
      namHocList.map((nh) => [nh.namHocID, { namHocID: nh.namHocID, tenNamHoc: nh.tenNamHoc }])
    ),
    lopById: new Map(lopList.map((l) => [l.lopID, { lopID: l.lopID, tenLop: l.tenLop }])),
    studentsById: new Map(
      studentList.map((sv) => [
        sv.maSV,
        {
          maSV: sv.maSV,
          hoTen: sv.hoTen,
          lop: sv.lop,
          lopId: sv.lopId ?? null,
          trangThai: sv.trangThai,
        },
      ])
    ),
    usersById: new Map(
      userList.map((u) => [
        u.id,
        { id: u.id, fullName: u.fullName, username: u.username, role: u.role },
      ])
    ),
  };
}

function buildJsonValidationSnapshot(
  maps: JsonReferenceMaps,
  targetSectionId?: string
): EnrollmentReferenceSnapshot {
  const sectionsMap = new Map<string, EnrollmentReferenceSection>();
  for (const [id, sec] of maps.sectionsById.entries()) {
    sectionsMap.set(id, {
      id: sec.id,
      maMH: sec.maMH,
      hocKyId: sec.hocKyId,
      lopId: sec.lopId,
      lecturerId: sec.lecturerId,
      sectionType: sec.sectionType,
      status: sec.status,
      maxCapacity: sec.maxCapacity,
      minCapacity: sec.minCapacity,
    });
  }

  const studentsMap = new Map<string, EnrollmentReferenceStudent>();
  for (const [maSV, sv] of maps.studentsById.entries()) {
    studentsMap.set(maSV, {
      maSV: sv.maSV,
      lopId: sv.lopId ?? null,
      trangThai: sv.trangThai,
    });
  }

  const existingEnrollments: EnrollmentHistoryEntry[] = [];
  for (const enr of memoryEnrollments) {
    const sec = maps.sectionsById.get(enr.courseSectionId);
    existingEnrollments.push({
      id: enr.id,
      courseSectionId: enr.courseSectionId,
      maSV: enr.maSV,
      maMH: sec?.maMH || '',
      hocKyId: sec?.hocKyId || '',
      enrollmentStatus: enr.enrollmentStatus,
      registrationType: enr.registrationType,
      attemptNumber: enr.attemptNumber,
    });
  }

  const occupiedCapacityCount = targetSectionId
    ? memoryEnrollments.filter(
        (e) =>
          e.courseSectionId === targetSectionId &&
          isCapacityConsumingEnrollmentStatus(e.enrollmentStatus)
      ).length
    : undefined;

  return {
    sectionsMap,
    studentsMap,
    existingEnrollments,
    occupiedCapacityCount,
  };
}

function hydrateJsonEnrollmentView(enr: Enrollment, maps: JsonReferenceMaps): EnrollmentView {
  const sec = maps.sectionsById.get(enr.courseSectionId);
  const mh = sec ? maps.monHocById.get(sec.maMH) : undefined;
  const hk = sec ? maps.hocKyById.get(sec.hocKyId) : undefined;
  const nh = hk ? maps.namHocById.get(hk.namHocID) : undefined;
  const lec = sec?.lecturerId ? maps.usersById.get(sec.lecturerId) : undefined;
  const sv = maps.studentsById.get(enr.maSV);
  const lop = sv?.lopId ? maps.lopById.get(sv.lopId) : undefined;
  const enrolledByUser = enr.enrolledBy ? maps.usersById.get(enr.enrolledBy) : undefined;
  const droppedByUser = enr.droppedBy ? maps.usersById.get(enr.droppedBy) : undefined;

  return {
    ...enr,
    sectionCode: sec?.sectionCode,
    sectionName: sec?.sectionName ?? null,
    sectionType: sec?.sectionType,
    sectionStatus: sec?.status,
    maMH: sec?.maMH,
    tenMH: mh?.tenMH,
    soTinChi: mh?.soTinChi,
    hocKyId: sec?.hocKyId,
    tenHocKy: hk?.tenHocKy,
    namHocId: hk?.namHocID,
    tenNamHoc: nh?.tenNamHoc,
    lecturerId: sec?.lecturerId ?? null,
    lecturerName: lec?.fullName ?? null,
    maxCapacity: sec?.maxCapacity,
    hoTenSV: sv?.hoTen,
    lopSV: lop?.tenLop ?? sv?.lop,
    lopIdSV: sv?.lopId ?? null,
    studentStatus: sv?.trangThai,
    enrolledByName: enrolledByUser?.fullName ?? null,
    droppedByName: droppedByUser?.fullName ?? null,
  };
}

function resolveActorStudentCode(actor: EnrollmentActorContext): string {
  return String(actor.studentCode || actor.username || '').trim();
}

/**
 * Ensures PostgreSQL `enrollments` schema (idempotent DDL matching 15_enrollments.sql)
 * or reloads isolated JSON store `.enrollments_storage.json` in JSON fallback mode.
 */
export async function ensureEnrollmentsSchema(): Promise<void> {
  if (!pool) {
    loadEnrollmentsFromDisk();
    return;
  }

  let ddlSql: string;
  if (fs.existsSync(ENROLLMENTS_MIGRATION_PATH)) {
    ddlSql = fs.readFileSync(ENROLLMENTS_MIGRATION_PATH, 'utf-8');
  } else {
    ddlSql = `
      CREATE TABLE IF NOT EXISTS "enrollments" (
        "id"                      text PRIMARY KEY NOT NULL,
        "course_section_id"       text NOT NULL,
        "ma_sv"                   text NOT NULL,
        "enrollment_status"       text NOT NULL DEFAULT 'PENDING',
        "registration_type"       text NOT NULL DEFAULT 'REGULAR',
        "attempt_number"          integer NOT NULL DEFAULT 1,
        "previous_enrollment_id"  text NULL,
        "registration_source"     text NOT NULL DEFAULT 'ADMIN_ASSIGN',
        "registration_date"       text NOT NULL,
        "enrolled_at"             text NULL,
        "enrolled_by"             text NULL,
        "dropped_at"              text NULL,
        "dropped_by"              text NULL,
        "drop_reason"             text NULL,
        "completed_at"            text NULL,
        "notes"                   text NULL,
        "created_by"              text NOT NULL,
        "updated_by"              text NOT NULL,
        "created_at"              text NOT NULL,
        "updated_at"              text NOT NULL,
        CONSTRAINT "chk_enrollments_status"
          CHECK ("enrollment_status" IN ('PENDING', 'ENROLLED', 'REJECTED', 'DROPPED', 'COMPLETED', 'FAILED')),
        CONSTRAINT "chk_enrollments_reg_type"
          CHECK ("registration_type" IN ('REGULAR', 'RETAKE', 'IMPROVE')),
        CONSTRAINT "chk_enrollments_source"
          CHECK ("registration_source" IN ('ADMIN_ASSIGN', 'CLASS_BULK', 'MIGRATION', 'STUDENT_SELF')),
        CONSTRAINT "chk_enrollments_attempt_bounds"
          CHECK (
            ("registration_type" = 'REGULAR' AND "attempt_number" = 1)
            OR ("registration_type" IN ('RETAKE', 'IMPROVE') AND "attempt_number" >= 2)
          ),
        CONSTRAINT "chk_enrollments_regular_no_prev"
          CHECK ("registration_type" <> 'REGULAR' OR "previous_enrollment_id" IS NULL),
        CONSTRAINT "chk_enrollments_no_self_prev"
          CHECK ("previous_enrollment_id" IS NULL OR "previous_enrollment_id" <> "id"),
        CONSTRAINT "chk_enrollments_enrolled_at"
          CHECK ("enrollment_status" NOT IN ('ENROLLED', 'COMPLETED', 'FAILED') OR "enrolled_at" IS NOT NULL),
        CONSTRAINT "chk_enrollments_dropped_at"
          CHECK ("enrollment_status" NOT IN ('DROPPED', 'REJECTED') OR "dropped_at" IS NOT NULL),
        CONSTRAINT "chk_enrollments_completed_at"
          CHECK ("enrollment_status" NOT IN ('COMPLETED', 'FAILED') OR "completed_at" IS NOT NULL),
        CONSTRAINT "fk_enrollments_course_section"
          FOREIGN KEY ("course_section_id") REFERENCES "course_sections"("id")
          ON UPDATE CASCADE ON DELETE RESTRICT,
        CONSTRAINT "fk_enrollments_sinh_vien"
          FOREIGN KEY ("ma_sv") REFERENCES "sinh_vien"("ma_sv")
          ON UPDATE CASCADE ON DELETE RESTRICT,
        CONSTRAINT "fk_enrollments_previous"
          FOREIGN KEY ("previous_enrollment_id") REFERENCES "enrollments"("id")
          ON UPDATE CASCADE ON DELETE SET NULL,
        CONSTRAINT "fk_enrollments_enrolled_by"
          FOREIGN KEY ("enrolled_by") REFERENCES "users"("id")
          ON UPDATE CASCADE ON DELETE SET NULL,
        CONSTRAINT "fk_enrollments_dropped_by"
          FOREIGN KEY ("dropped_by") REFERENCES "users"("id")
          ON UPDATE CASCADE ON DELETE SET NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_enrollments_active_section_student"
        ON "enrollments" ("course_section_id", "ma_sv")
        WHERE "enrollment_status" NOT IN ('DROPPED', 'REJECTED');
      CREATE INDEX IF NOT EXISTS "idx_enrollments_section_status"
        ON "enrollments" ("course_section_id", "enrollment_status");
      CREATE INDEX IF NOT EXISTS "idx_enrollments_student_status"
        ON "enrollments" ("ma_sv", "enrollment_status");
      CREATE INDEX IF NOT EXISTS "idx_enrollments_prev"
        ON "enrollments" ("previous_enrollment_id");
      CREATE INDEX IF NOT EXISTS "idx_enrollments_reg_type"
        ON "enrollments" ("registration_type");
    `;
  }

  await pool.query(ddlSql);
}

/**
 * Lists EnrollmentView records with strict RBAC scoping:
 * - ADMIN: full visibility & all filters (including 3NF maMH, hocKyId, namHocId).
 * - LECTURER: READ ONLY, strictly scoped to course_sections.lecturer_id === actor.userId.
 * - STUDENT: READ ONLY, strictly scoped to own maSV.
 */
export async function listEnrollments(
  filter: EnrollmentFilterQuery,
  actor: EnrollmentActorContext
): Promise<EnrollmentRepositoryResult<EnrollmentView[]>> {
  if (actor.role !== 'ADMIN' && actor.role !== 'LECTURER' && actor.role !== 'STUDENT') {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Bạn không có quyền xem danh sách ghi danh lớp học phần.',
      httpStatus: 403,
    };
  }

  const effectiveLecturerId =
    actor.role === 'LECTURER'
      ? actor.userId
      : filter.lecturerId
        ? filter.lecturerId.trim()
        : undefined;

  const effectiveMaSV =
    actor.role === 'STUDENT'
      ? resolveActorStudentCode(actor)
      : filter.maSV
        ? filter.maSV.trim()
        : undefined;

  if (actor.role === 'STUDENT' && !effectiveMaSV) {
    return {
      success: true,
      data: [],
      httpStatus: 200,
    };
  }

  if (pool) {
    try {
      const conditions: string[] = [];
      const params: unknown[] = [];
      const addParam = (val: unknown) => {
        params.push(val);
        return `$${params.length}`;
      };

      if (filter.courseSectionId?.trim()) {
        conditions.push(`e."course_section_id" = ${addParam(filter.courseSectionId.trim())}`);
      }
      if (effectiveMaSV) {
        if (actor.role === 'STUDENT') {
          conditions.push(`LOWER(e."ma_sv") = LOWER(${addParam(effectiveMaSV)})`);
        } else {
          conditions.push(`e."ma_sv" = ${addParam(effectiveMaSV)}`);
        }
      }
      if (filter.maMH?.trim()) {
        conditions.push(`cs."ma_mh" = ${addParam(filter.maMH.trim())}`);
      }
      if (filter.hocKyId?.trim()) {
        conditions.push(`cs."hoc_ky_id" = ${addParam(filter.hocKyId.trim())}`);
      }
      if (filter.namHocId?.trim()) {
        conditions.push(`hk."nam_hoc_id" = ${addParam(filter.namHocId.trim())}`);
      }
      if (filter.lopId?.trim()) {
        conditions.push(`sv."lop_id" = ${addParam(filter.lopId.trim())}`);
      }
      if (effectiveLecturerId) {
        conditions.push(`cs."lecturer_id" = ${addParam(effectiveLecturerId)}`);
      }
      if (filter.enrollmentStatus) {
        conditions.push(`e."enrollment_status" = ${addParam(filter.enrollmentStatus)}`);
      }
      if (filter.registrationType) {
        conditions.push(`e."registration_type" = ${addParam(filter.registrationType)}`);
      }
      if (filter.registrationSource) {
        conditions.push(`e."registration_source" = ${addParam(filter.registrationSource)}`);
      }
      if (filter.search?.trim()) {
        const p = addParam(`%${filter.search.trim()}%`);
        conditions.push(
          `(e."ma_sv" ILIKE ${p} OR sv."ho_ten" ILIKE ${p} OR cs."section_code" ILIKE ${p} OR cs."ma_mh" ILIKE ${p} OR mh."ten_mh" ILIKE ${p})`
        );
      }

      const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const res = await pool.query(
        `${PG_SELECT_VIEW_SQL} ${whereSql} ORDER BY e."created_at" DESC, e."ma_sv" ASC`,
        params
      );

      return {
        success: true,
        data: res.rows.map(mapPgRowToEnrollmentView),
        httpStatus: 200,
      };
    } catch (err) {
      return mapPgError(err);
    }
  }

  // JSON fallback
  const maps = await buildJsonReferenceMaps();
  const searchLower = filter.search?.trim().toLowerCase() || '';
  const effectiveMaSvLower = effectiveMaSV?.toLowerCase();

  const views = memoryEnrollments
    .map((enr) => hydrateJsonEnrollmentView(enr, maps))
    .filter((view) => {
      if (filter.courseSectionId?.trim() && view.courseSectionId !== filter.courseSectionId.trim()) {
        return false;
      }
      if (effectiveMaSV) {
        if (actor.role === 'STUDENT') {
          if (view.maSV.toLowerCase() !== effectiveMaSvLower) return false;
        } else if (view.maSV !== effectiveMaSV) {
          return false;
        }
      }
      if (filter.maMH?.trim() && view.maMH !== filter.maMH.trim()) return false;
      if (filter.hocKyId?.trim() && view.hocKyId !== filter.hocKyId.trim()) return false;
      if (filter.namHocId?.trim() && view.namHocId !== filter.namHocId.trim()) return false;
      if (filter.lopId?.trim() && view.lopIdSV !== filter.lopId.trim()) return false;
      if (effectiveLecturerId && view.lecturerId !== effectiveLecturerId) return false;
      if (filter.enrollmentStatus && view.enrollmentStatus !== filter.enrollmentStatus) return false;
      if (filter.registrationType && view.registrationType !== filter.registrationType) return false;
      if (filter.registrationSource && view.registrationSource !== filter.registrationSource) {
        return false;
      }
      if (searchLower) {
        const hay = [
          view.maSV,
          view.hoTenSV || '',
          view.sectionCode || '',
          view.maMH || '',
          view.tenMH || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(searchLower)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const cmp = b.createdAt.localeCompare(a.createdAt);
      return cmp !== 0 ? cmp : a.maSV.localeCompare(b.maSV);
    });

  return {
    success: true,
    data: views,
    httpStatus: 200,
  };
}

/**
 * Fetches a single EnrollmentView by ID with strict RBAC ownership checks.
 */
export async function getEnrollmentById(
  id: string,
  actor: EnrollmentActorContext
): Promise<EnrollmentRepositoryResult<EnrollmentView>> {
  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'ENROLLMENT_NOT_FOUND',
      message: 'Không tìm thấy bản ghi ghi danh.',
      httpStatus: 404,
    };
  }

  if (pool) {
    try {
      const res = await pool.query(`${PG_SELECT_VIEW_SQL} WHERE e."id" = $1 LIMIT 1`, [cleanId]);
      if (res.rows.length === 0) {
        return {
          success: false,
          errorCode: 'ENROLLMENT_NOT_FOUND',
          message: 'Không tìm thấy bản ghi ghi danh.',
          httpStatus: 404,
        };
      }
      const view = mapPgRowToEnrollmentView(res.rows[0]);
      if (
        !canRoleViewEnrollment(actor.role, actor.userId, view, {
          sectionLecturerId: view.lecturerId,
          actorStudentCode: resolveActorStudentCode(actor),
        })
      ) {
        return {
          success: false,
          errorCode: 'FORBIDDEN_ROLE',
          message: 'Bạn không có quyền xem bản ghi ghi danh này.',
          httpStatus: 403,
        };
      }
      return {
        success: true,
        data: view,
        httpStatus: 200,
      };
    } catch (err) {
      return mapPgError(err);
    }
  }

  const found = memoryEnrollments.find((e) => e.id === cleanId);
  if (!found) {
    return {
      success: false,
      errorCode: 'ENROLLMENT_NOT_FOUND',
      message: 'Không tìm thấy bản ghi ghi danh.',
      httpStatus: 404,
    };
  }

  const maps = await buildJsonReferenceMaps();
  const view = hydrateJsonEnrollmentView(found, maps);
  if (
    !canRoleViewEnrollment(actor.role, actor.userId, view, {
      sectionLecturerId: view.lecturerId,
      actorStudentCode: resolveActorStudentCode(actor),
    })
  ) {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Bạn không có quyền xem bản ghi ghi danh này.',
      httpStatus: 403,
    };
  }

  return {
    success: true,
    data: view,
    httpStatus: 200,
  };
}

/**
 * Creates a single Enrollment (ADMIN only) under strict anti-overbooking & anti-write-skew locks.
 * - PostgreSQL: Level 1 course_sections FOR UPDATE -> Level 2 2-arg pg_advisory_xact_lock
 *   -> Level 3 sinh_vien FOR KEY SHARE -> validate -> INSERT -> INSERT audit_logs -> COMMIT.
 * - JSON fallback: FIFO write mutex + snapshot rollback + atomic tmp rename + safe audit log.
 */
export async function createEnrollment(
  input: CreateEnrollmentInput,
  actor: EnrollmentActorContext
): Promise<EnrollmentRepositoryResult<EnrollmentView>> {
  if (!canRoleMutateEnrollment(actor.role)) {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Chỉ Quản trị viên (ADMIN) mới có quyền ghi danh sinh viên vào lớp học phần.',
      httpStatus: 403,
    };
  }

  const preCheck = validateCreateEnrollment(input, undefined, actor.role);
  if (!preCheck.valid || !preCheck.data) {
    return mapValidationFailure(preCheck.errors);
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Level 1: Lock parent course_sections row (prevents overbooking & concurrent max_capacity shrink)
      const section = await lockPgCourseSectionInTx(client, preCheck.data.courseSectionId);
      if (!section) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'INVALID_REFERENCE_COURSE_SECTION',
          message: `Không tìm thấy lớp học phần "${preCheck.data.courseSectionId}".`,
          httpStatus: 400,
        };
      }

      // Level 2: 2-parameter 64-bit advisory lock on (maSV, hocKyId:maMH) prevents write skew
      await acquirePgSubjectAdvisoryLocksInTx(
        client,
        [preCheck.data.maSV],
        section.hocKyId,
        section.maMH
      );

      // Level 3: Lock target student row with FOR KEY SHARE
      const studentsMap = await lockPgStudentsInTx(client, [preCheck.data.maSV]);

      // Load fresh snapshot AFTER locks acquired
      const refs = await loadPgEnrollmentSnapshotInTx(
        client,
        section,
        [preCheck.data.maSV],
        studentsMap
      );

      const validation = validateCreateEnrollment(input, refs, actor.role);
      if (!validation.valid || !validation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      const d = validation.data;
      const nowIso = new Date().toISOString();
      const newRecord: Enrollment = {
        id: generateEnrollmentId(),
        courseSectionId: d.courseSectionId,
        maSV: d.maSV,
        enrollmentStatus: d.enrollmentStatus,
        registrationType: d.registrationType,
        attemptNumber: d.attemptNumber,
        previousEnrollmentId: d.previousEnrollmentId,
        registrationSource: d.registrationSource,
        registrationDate: nowIso,
        enrolledAt: d.enrollmentStatus === 'ENROLLED' ? nowIso : null,
        enrolledBy: d.enrollmentStatus === 'ENROLLED' ? actor.userId : null,
        droppedAt: null,
        droppedBy: null,
        dropReason: null,
        completedAt: null,
        notes: d.notes,
        createdBy: actor.userId,
        updatedBy: actor.userId,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      await client.query(
        `INSERT INTO "enrollments" (
           "id", "course_section_id", "ma_sv", "enrollment_status", "registration_type",
           "attempt_number", "previous_enrollment_id", "registration_source", "registration_date",
           "enrolled_at", "enrolled_by", "dropped_at", "dropped_by", "drop_reason",
           "completed_at", "notes", "created_by", "updated_by", "created_at", "updated_at"
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
        [
          newRecord.id,
          newRecord.courseSectionId,
          newRecord.maSV,
          newRecord.enrollmentStatus,
          newRecord.registrationType,
          newRecord.attemptNumber,
          newRecord.previousEnrollmentId,
          newRecord.registrationSource,
          newRecord.registrationDate,
          newRecord.enrolledAt,
          newRecord.enrolledBy,
          newRecord.droppedAt,
          newRecord.droppedBy,
          newRecord.dropReason,
          newRecord.completedAt,
          newRecord.notes,
          newRecord.createdBy,
          newRecord.updatedBy,
          newRecord.createdAt,
          newRecord.updatedAt,
        ]
      );

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'CREATE_ENROLLMENT',
        target: `Ghi danh ${newRecord.maSV} -> ${newRecord.courseSectionId}`,
        details: `Ghi danh sinh viên ${newRecord.maSV} vào lớp học phần ${newRecord.courseSectionId} (${newRecord.registrationType}, lần ${newRecord.attemptNumber}, ${newRecord.enrollmentStatus})`,
        entityId: newRecord.id,
        beforeJson: null,
        afterJson: newRecord,
      });

      const viewRes = await client.query(`${PG_SELECT_VIEW_SQL} WHERE e."id" = $1 LIMIT 1`, [
        newRecord.id,
      ]);

      await client.query('COMMIT');
      return {
        success: true,
        data: mapPgRowToEnrollmentView(viewRes.rows[0]),
        httpStatus: 201,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  // JSON fallback (serialized + atomic + snapshot rollback + safe audit log)
  return withJsonWriteLock(async () => {
    const maps = await buildJsonReferenceMaps();
    const refs = buildJsonValidationSnapshot(maps, preCheck.data!.courseSectionId);

    const validation = validateCreateEnrollment(input, refs, actor.role);
    if (!validation.valid || !validation.data) {
      return mapValidationFailure(validation.errors);
    }

    const d = validation.data;
    const nowIso = new Date().toISOString();
    const newRecord: Enrollment = {
      id: generateEnrollmentId(),
      courseSectionId: d.courseSectionId,
      maSV: d.maSV,
      enrollmentStatus: d.enrollmentStatus,
      registrationType: d.registrationType,
      attemptNumber: d.attemptNumber,
      previousEnrollmentId: d.previousEnrollmentId,
      registrationSource: d.registrationSource,
      registrationDate: nowIso,
      enrolledAt: d.enrollmentStatus === 'ENROLLED' ? nowIso : null,
      enrolledBy: d.enrollmentStatus === 'ENROLLED' ? actor.userId : null,
      droppedAt: null,
      droppedBy: null,
      dropReason: null,
      completedAt: null,
      notes: d.notes,
      createdBy: actor.userId,
      updatedBy: actor.userId,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const prevSnapshot = [...memoryEnrollments];
    try {
      memoryEnrollments = [...memoryEnrollments, newRecord];
      saveEnrollmentsAtomically(memoryEnrollments);
    } catch (err: any) {
      memoryEnrollments = prevSnapshot;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể ghi dữ liệu ghi danh xuống tệp JSON.',
        httpStatus: 500,
      };
    }

    await safeJsonAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'CREATE_ENROLLMENT',
      target: `Ghi danh ${newRecord.maSV} -> ${newRecord.courseSectionId}`,
      details: `Ghi danh sinh viên ${newRecord.maSV} vào lớp học phần ${newRecord.courseSectionId} (${newRecord.registrationType}, lần ${newRecord.attemptNumber}, ${newRecord.enrollmentStatus})`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'ENROLLMENT',
      entityId: newRecord.id,
      beforeJson: null,
      afterJson: newRecord,
    });

    return {
      success: true,
      data: hydrateJsonEnrollmentView(newRecord, maps),
      httpStatus: 201,
    };
  });
}

/**
 * Bulk-enrolls students (by studentCodes or lopId) into a single CourseSection (ADMIN only).
 * Strictly All-or-Nothing Atomic: if 99 succeed and 1 fails, 100% are rolled back.
 */
export async function bulkEnrollByClass(
  input: BulkEnrollByClassInput,
  actor: EnrollmentActorContext
): Promise<EnrollmentRepositoryResult<EnrollmentView[]>> {
  if (!canRoleMutateEnrollment(actor.role)) {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Chỉ Quản trị viên (ADMIN) mới có quyền xếp lớp học phần hàng loạt.',
      httpStatus: 403,
    };
  }

  const courseSectionId = String(input?.courseSectionId || '').trim();
  if (!courseSectionId) {
    return mapValidationFailure([
      {
        field: 'courseSectionId',
        code: 'MISSING_REQUIRED_FIELD',
        message: 'Mã lớp học phần (courseSectionId) là bắt buộc.',
      },
    ]);
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Level 1: Lock parent course_sections row
      const section = await lockPgCourseSectionInTx(client, courseSectionId);
      if (!section) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'INVALID_REFERENCE_COURSE_SECTION',
          message: `Không tìm thấy lớp học phần "${courseSectionId}".`,
          httpStatus: 400,
        };
      }

      // Resolve studentCodes from explicit list OR administrative class lopId
      let resolvedCodes = Array.isArray(input.studentCodes)
        ? Array.from(new Set(input.studentCodes.map((s) => String(s || '').trim()).filter(Boolean)))
        : [];

      if (resolvedCodes.length === 0 && input.lopId?.trim()) {
        const classSvRes = await client.query(
          `SELECT "ma_sv"
             FROM "sinh_vien"
            WHERE "lop_id" = $1
              AND LOWER(TRIM("trang_thai")) = LOWER($2)
            ORDER BY "ma_sv" ASC`,
          [input.lopId.trim(), ELIGIBLE_STUDENT_STATUS]
        );
        resolvedCodes = classSvRes.rows.map((r) => r.ma_sv);
      }

      if (resolvedCodes.length === 0) {
        await client.query('ROLLBACK');
        return mapValidationFailure([
          {
            field: 'studentCodes',
            code: 'MISSING_REQUIRED_FIELD',
            message: 'Danh sách sinh viên ghi danh (studentCodes hoặc lopId có sinh viên đang học) không được để trống.',
          },
        ]);
      }

      // Level 2: 2-parameter 64-bit advisory locks in ascending maSV order (deadlock-free)
      await acquirePgSubjectAdvisoryLocksInTx(
        client,
        resolvedCodes,
        section.hocKyId,
        section.maMH
      );

      // Level 3: Lock all target sinh_vien rows in ascending maSV order
      const studentsMap = await lockPgStudentsInTx(client, resolvedCodes);

      // Load fresh snapshot AFTER locks acquired
      const refs = await loadPgEnrollmentSnapshotInTx(
        client,
        section,
        resolvedCodes,
        studentsMap
      );

      const validation = validateBulkEnrollByClass(
        { ...input, courseSectionId, studentCodes: resolvedCodes },
        refs,
        actor.role
      );
      if (!validation.valid || !validation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      const nowIso = new Date().toISOString();
      const createdRecords: Enrollment[] = validation.data.items.map((item) => ({
        id: generateEnrollmentId(),
        courseSectionId: item.courseSectionId,
        maSV: item.maSV,
        enrollmentStatus: item.enrollmentStatus,
        registrationType: item.registrationType,
        attemptNumber: item.attemptNumber,
        previousEnrollmentId: item.previousEnrollmentId,
        registrationSource: 'CLASS_BULK',
        registrationDate: nowIso,
        enrolledAt: item.enrollmentStatus === 'ENROLLED' ? nowIso : null,
        enrolledBy: item.enrollmentStatus === 'ENROLLED' ? actor.userId : null,
        droppedAt: null,
        droppedBy: null,
        dropReason: null,
        completedAt: null,
        notes: item.notes,
        createdBy: actor.userId,
        updatedBy: actor.userId,
        createdAt: nowIso,
        updatedAt: nowIso,
      }));

      // Parameterized multi-row INSERT inside same transaction (100% atomic)
      const valuePlaceholders: string[] = [];
      const insertParams: unknown[] = [];
      createdRecords.forEach((rec) => {
        const base = insertParams.length;
        valuePlaceholders.push(
          `(${Array.from({ length: 20 }, (_, i) => `$${base + i + 1}`).join(',')})`
        );
        insertParams.push(
          rec.id,
          rec.courseSectionId,
          rec.maSV,
          rec.enrollmentStatus,
          rec.registrationType,
          rec.attemptNumber,
          rec.previousEnrollmentId,
          rec.registrationSource,
          rec.registrationDate,
          rec.enrolledAt,
          rec.enrolledBy,
          rec.droppedAt,
          rec.droppedBy,
          rec.dropReason,
          rec.completedAt,
          rec.notes,
          rec.createdBy,
          rec.updatedBy,
          rec.createdAt,
          rec.updatedAt
        );
      });

      await client.query(
        `INSERT INTO "enrollments" (
           "id", "course_section_id", "ma_sv", "enrollment_status", "registration_type",
           "attempt_number", "previous_enrollment_id", "registration_source", "registration_date",
           "enrolled_at", "enrolled_by", "dropped_at", "dropped_by", "drop_reason",
           "completed_at", "notes", "created_by", "updated_by", "created_at", "updated_at"
         )
         VALUES ${valuePlaceholders.join(', ')}`,
        insertParams
      );

      const createdIds = createdRecords.map((r) => r.id);
      const createdStudentCodes = createdRecords.map((r) => r.maSV);

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'BULK_CREATE_ENROLLMENT',
        target: `Ghi danh hàng loạt (${createdRecords.length} SV) -> ${courseSectionId}`,
        details: `Xếp lớp hàng loạt ${createdRecords.length} sinh viên vào lớp học phần ${courseSectionId} (${validation.data.enrollmentStatus})`,
        entityId: courseSectionId,
        beforeJson: null,
        afterJson: {
          courseSectionId,
          registrationSource: 'CLASS_BULK',
          enrollmentStatus: validation.data.enrollmentStatus,
          count: createdRecords.length,
          enrollmentIds: createdIds,
          studentCodes: createdStudentCodes,
        },
      });

      const viewRes = await client.query(
        `${PG_SELECT_VIEW_SQL} WHERE e."id" = ANY($1::text[]) ORDER BY e."ma_sv" ASC`,
        [createdIds]
      );

      await client.query('COMMIT');
      return {
        success: true,
        data: viewRes.rows.map(mapPgRowToEnrollmentView),
        httpStatus: 201,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  // JSON fallback (all-or-nothing atomic under FIFO write lock)
  return withJsonWriteLock(async () => {
    const maps = await buildJsonReferenceMaps();

    let resolvedCodes = Array.isArray(input.studentCodes)
      ? Array.from(new Set(input.studentCodes.map((s) => String(s || '').trim()).filter(Boolean)))
      : [];

    if (resolvedCodes.length === 0 && input.lopId?.trim()) {
      const targetLopId = input.lopId.trim();
      resolvedCodes = Array.from(maps.studentsById.values())
        .filter(
          (sv) =>
            sv.lopId === targetLopId &&
            sv.trangThai.trim().toLowerCase() === ELIGIBLE_STUDENT_STATUS.toLowerCase()
        )
        .map((sv) => sv.maSV)
        .sort((a, b) => a.localeCompare(b));
    }

    const refs = buildJsonValidationSnapshot(maps, courseSectionId);
    const validation = validateBulkEnrollByClass(
      { ...input, courseSectionId, studentCodes: resolvedCodes },
      refs,
      actor.role
    );
    if (!validation.valid || !validation.data) {
      return mapValidationFailure(validation.errors);
    }

    const nowIso = new Date().toISOString();
    const createdRecords: Enrollment[] = validation.data.items.map((item) => ({
      id: generateEnrollmentId(),
      courseSectionId: item.courseSectionId,
      maSV: item.maSV,
      enrollmentStatus: item.enrollmentStatus,
      registrationType: item.registrationType,
      attemptNumber: item.attemptNumber,
      previousEnrollmentId: item.previousEnrollmentId,
      registrationSource: 'CLASS_BULK',
      registrationDate: nowIso,
      enrolledAt: item.enrollmentStatus === 'ENROLLED' ? nowIso : null,
      enrolledBy: item.enrollmentStatus === 'ENROLLED' ? actor.userId : null,
      droppedAt: null,
      droppedBy: null,
      dropReason: null,
      completedAt: null,
      notes: item.notes,
      createdBy: actor.userId,
      updatedBy: actor.userId,
      createdAt: nowIso,
      updatedAt: nowIso,
    }));

    const prevSnapshot = [...memoryEnrollments];
    try {
      memoryEnrollments = [...memoryEnrollments, ...createdRecords];
      saveEnrollmentsAtomically(memoryEnrollments);
    } catch (err: any) {
      memoryEnrollments = prevSnapshot;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể ghi danh sách ghi danh hàng loạt xuống tệp JSON.',
        httpStatus: 500,
      };
    }

    await safeJsonAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'BULK_CREATE_ENROLLMENT',
      target: `Ghi danh hàng loạt (${createdRecords.length} SV) -> ${courseSectionId}`,
      details: `Xếp lớp hàng loạt ${createdRecords.length} sinh viên vào lớp học phần ${courseSectionId} (${validation.data.enrollmentStatus})`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'ENROLLMENT',
      entityId: courseSectionId,
      beforeJson: null,
      afterJson: {
        courseSectionId,
        registrationSource: 'CLASS_BULK',
        enrollmentStatus: validation.data.enrollmentStatus,
        count: createdRecords.length,
        enrollmentIds: createdRecords.map((r) => r.id),
        studentCodes: createdRecords.map((r) => r.maSV),
      },
    });

    return {
      success: true,
      data: createdRecords
        .map((r) => hydrateJsonEnrollmentView(r, maps))
        .sort((a, b) => a.maSV.localeCompare(b.maSV)),
      httpStatus: 201,
    };
  });
}

/**
 * Updates editable metadata (`notes`) of a non-terminal Enrollment (ADMIN only).
 */
export async function updateEnrollment(
  id: string,
  input: UpdateEnrollmentInput & Record<string, unknown>,
  actor: EnrollmentActorContext
): Promise<EnrollmentRepositoryResult<EnrollmentView>> {
  if (!canRoleMutateEnrollment(actor.role)) {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Chỉ Quản trị viên (ADMIN) mới có quyền chỉnh sửa thông tin ghi danh.',
      httpStatus: 403,
    };
  }

  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'ENROLLMENT_NOT_FOUND',
      message: 'Không tìm thấy bản ghi ghi danh.',
      httpStatus: 404,
    };
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const lockRes = await client.query(
        `SELECT * FROM "enrollments" WHERE "id" = $1 FOR UPDATE`,
        [cleanId]
      );
      if (lockRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'ENROLLMENT_NOT_FOUND',
          message: 'Không tìm thấy bản ghi ghi danh.',
          httpStatus: 404,
        };
      }

      const existing = mapPgRowToEnrollment(lockRes.rows[0]);
      const validation = validateUpdateEnrollment(existing, input, actor.role);
      if (!validation.valid || !validation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      const nowIso = new Date().toISOString();
      await client.query(
        `UPDATE "enrollments"
            SET "notes" = $1,
                "updated_by" = $2,
                "updated_at" = $3
          WHERE "id" = $4`,
        [validation.data.notes, actor.userId, nowIso, existing.id]
      );

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'UPDATE_ENROLLMENT',
        target: `Ghi danh ${existing.maSV} -> ${existing.courseSectionId}`,
        details: `Cập nhật ghi chú bản ghi ghi danh ${existing.id}`,
        entityId: existing.id,
        beforeJson: { notes: existing.notes },
        afterJson: { notes: validation.data.notes },
      });

      const viewRes = await client.query(`${PG_SELECT_VIEW_SQL} WHERE e."id" = $1 LIMIT 1`, [
        existing.id,
      ]);

      await client.query('COMMIT');
      return {
        success: true,
        data: mapPgRowToEnrollmentView(viewRes.rows[0]),
        httpStatus: 200,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  return withJsonWriteLock(async () => {
    const idx = memoryEnrollments.findIndex((e) => e.id === cleanId);
    if (idx === -1) {
      return {
        success: false,
        errorCode: 'ENROLLMENT_NOT_FOUND',
        message: 'Không tìm thấy bản ghi ghi danh.',
        httpStatus: 404,
      };
    }

    const existing = memoryEnrollments[idx];
    const validation = validateUpdateEnrollment(existing, input, actor.role);
    if (!validation.valid || !validation.data) {
      return mapValidationFailure(validation.errors);
    }

    const nowIso = new Date().toISOString();
    const updatedRecord: Enrollment = {
      ...existing,
      notes: validation.data.notes,
      updatedBy: actor.userId,
      updatedAt: nowIso,
    };

    const prevSnapshot = [...memoryEnrollments];
    try {
      const nextList = [...memoryEnrollments];
      nextList[idx] = updatedRecord;
      memoryEnrollments = nextList;
      saveEnrollmentsAtomically(memoryEnrollments);
    } catch (err: any) {
      memoryEnrollments = prevSnapshot;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể cập nhật bản ghi ghi danh xuống tệp JSON.',
        httpStatus: 500,
      };
    }

    await safeJsonAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'UPDATE_ENROLLMENT',
      target: `Ghi danh ${existing.maSV} -> ${existing.courseSectionId}`,
      details: `Cập nhật ghi chú bản ghi ghi danh ${existing.id}`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'ENROLLMENT',
      entityId: existing.id,
      beforeJson: { notes: existing.notes },
      afterJson: { notes: updatedRecord.notes },
    });

    const maps = await buildJsonReferenceMaps();
    return {
      success: true,
      data: hydrateJsonEnrollmentView(updatedRecord, maps),
      httpStatus: 200,
    };
  });
}

/**
 * Transitions enrollment_status (ADMIN only) enforcing Option B 6-state machine,
 * strict capacity check on PENDING -> ENROLLED under lock, and exact timestamp invariants.
 */
export async function changeEnrollmentStatus(
  id: string,
  input: ChangeEnrollmentStatusInput,
  actor: EnrollmentActorContext
): Promise<EnrollmentRepositoryResult<EnrollmentView>> {
  if (!canRoleChangeEnrollmentStatus(actor.role)) {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Chỉ Quản trị viên (ADMIN) mới có quyền chuyển trạng thái ghi danh.',
      httpStatus: 403,
    };
  }

  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'ENROLLMENT_NOT_FOUND',
      message: 'Không tìm thấy bản ghi ghi danh.',
      httpStatus: 404,
    };
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Peek course_section_id & ma_sv without locking enrollment first so we strictly
      // follow the deadlock-free lock hierarchy: Level 1 (section) -> Level 2 (advisory) -> Level 3 (student) -> Level 4 (enrollment)
      const peekRes = await client.query(
        `SELECT "course_section_id", "ma_sv" FROM "enrollments" WHERE "id" = $1`,
        [cleanId]
      );
      if (peekRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'ENROLLMENT_NOT_FOUND',
          message: 'Không tìm thấy bản ghi ghi danh.',
          httpStatus: 404,
        };
      }

      const peekSectionId: string = peekRes.rows[0].course_section_id;
      const peekMaSV: string = peekRes.rows[0].ma_sv;

      // Level 1: Lock parent course_sections row
      const section = await lockPgCourseSectionInTx(client, peekSectionId);
      if (!section) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'INVALID_REFERENCE_COURSE_SECTION',
          message: `Không tìm thấy lớp học phần "${peekSectionId}".`,
          httpStatus: 400,
        };
      }

      // Level 2: 2-parameter 64-bit advisory lock for (maSV, hocKyId:maMH)
      await acquirePgSubjectAdvisoryLocksInTx(client, [peekMaSV], section.hocKyId, section.maMH);

      // Level 3: Lock sinh_vien FOR KEY SHARE
      const studentsMap = await lockPgStudentsInTx(client, [peekMaSV]);

      // Level 4: Lock target enrollment row FOR UPDATE
      const lockRes = await client.query(
        `SELECT * FROM "enrollments" WHERE "id" = $1 FOR UPDATE`,
        [cleanId]
      );
      if (lockRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'ENROLLMENT_NOT_FOUND',
          message: 'Không tìm thấy bản ghi ghi danh.',
          httpStatus: 404,
        };
      }

      const existing = mapPgRowToEnrollment(lockRes.rows[0]);
      const refs = await loadPgEnrollmentSnapshotInTx(client, section, [existing.maSV], studentsMap);

      // Phase 3.4 Guard: Block ENROLLED -> DROPPED if SUBMITTED or FINALIZED grade exists
      if (existing.enrollmentStatus === 'ENROLLED' && input.status === 'DROPPED') {
        let hasLockedGrade = false;
        try {
          const grdRes = await client.query(
            `SELECT EXISTS(
               SELECT 1 FROM "grades"
                WHERE "enrollment_id" = $1
                  AND "grade_status" IN ('SUBMITTED', 'FINALIZED')
             ) AS has_locked`,
            [existing.id]
          );
          hasLockedGrade = Boolean(grdRes.rows[0]?.has_locked);
        } catch (grdErr: any) {
          if (grdErr?.code !== '42P01') throw grdErr;
        }
        if (hasLockedGrade) {
          await client.query('ROLLBACK');
          return {
            success: false,
            errorCode: 'ENROLLMENT_IN_USE',
            message:
              'Không thể chuyển ghi danh sang DROPPED vì đã tồn tại bảng điểm ở trạng thái SUBMITTED hoặc FINALIZED.',
            httpStatus: 409,
          };
        }
      }

      const validation = validateChangeEnrollmentStatus(existing, input, refs, actor.role);
      if (!validation.valid || !validation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      const { fromStatus, toStatus, reason } = validation.data;
      const nowIso = new Date().toISOString();

      const nextEnrolledAt = toStatus === 'ENROLLED' ? nowIso : existing.enrolledAt;
      const nextEnrolledBy = toStatus === 'ENROLLED' ? actor.userId : existing.enrolledBy;
      const nextDroppedAt =
        toStatus === 'DROPPED' || toStatus === 'REJECTED' ? nowIso : existing.droppedAt;
      const nextDroppedBy =
        toStatus === 'DROPPED' || toStatus === 'REJECTED' ? actor.userId : existing.droppedBy;
      const nextDropReason =
        toStatus === 'DROPPED' || toStatus === 'REJECTED' ? reason : existing.dropReason;
      const nextCompletedAt =
        toStatus === 'COMPLETED' || toStatus === 'FAILED' ? nowIso : existing.completedAt;

      await client.query(
        `UPDATE "enrollments"
            SET "enrollment_status" = $1,
                "enrolled_at" = $2,
                "enrolled_by" = $3,
                "dropped_at" = $4,
                "dropped_by" = $5,
                "drop_reason" = $6,
                "completed_at" = $7,
                "updated_by" = $8,
                "updated_at" = $9
          WHERE "id" = $10`,
        [
          toStatus,
          nextEnrolledAt,
          nextEnrolledBy,
          nextDroppedAt,
          nextDroppedBy,
          nextDropReason,
          nextCompletedAt,
          actor.userId,
          nowIso,
          existing.id,
        ]
      );

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'CHANGE_ENROLLMENT_STATUS',
        target: `Ghi danh ${existing.maSV} -> ${existing.courseSectionId}`,
        details: `Chuyển trạng thái ghi danh ${existing.id} (${existing.maSV}): ${fromStatus} -> ${toStatus}`,
        entityId: existing.id,
        beforeJson: {
          enrollmentStatus: fromStatus,
          enrolledAt: existing.enrolledAt,
          droppedAt: existing.droppedAt,
          completedAt: existing.completedAt,
        },
        afterJson: {
          enrollmentStatus: toStatus,
          enrolledAt: nextEnrolledAt,
          droppedAt: nextDroppedAt,
          completedAt: nextCompletedAt,
          dropReason: nextDropReason,
        },
        reason,
      });

      const viewRes = await client.query(`${PG_SELECT_VIEW_SQL} WHERE e."id" = $1 LIMIT 1`, [
        existing.id,
      ]);

      await client.query('COMMIT');
      return {
        success: true,
        data: mapPgRowToEnrollmentView(viewRes.rows[0]),
        httpStatus: 200,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  return withJsonWriteLock(async () => {
    const idx = memoryEnrollments.findIndex((e) => e.id === cleanId);
    if (idx === -1) {
      return {
        success: false,
        errorCode: 'ENROLLMENT_NOT_FOUND',
        message: 'Không tìm thấy bản ghi ghi danh.',
        httpStatus: 404,
      };
    }

    const existing = memoryEnrollments[idx];
    const maps = await buildJsonReferenceMaps();
    const refs = buildJsonValidationSnapshot(maps, existing.courseSectionId);

    // Multi-Provider Guard: Block ENROLLED -> DROPPED if any registered downstream guard forbids DROP
    // (grades blocks when SUBMITTED/FINALIZED; attendance intentionally allows DROP to preserve history)
    if (existing.enrollmentStatus === 'ENROLLED' && input.status === 'DROPPED') {
      for (const guard of downstreamGuardRegistry.values()) {
        if (guard.blocksDropForEnrollment?.(existing.id)) {
          return {
            success: false,
            errorCode: 'ENROLLMENT_IN_USE',
            message:
              guard.getConflictMessage?.('DROP') ||
              `Không thể chuyển ghi danh sang DROPPED vì đang bị ràng buộc bởi phân hệ ${guard.moduleName}.`,
            httpStatus: 409,
          };
        }
      }
    }

    const validation = validateChangeEnrollmentStatus(existing, input, refs, actor.role);
    if (!validation.valid || !validation.data) {
      return mapValidationFailure(validation.errors);
    }

    const { fromStatus, toStatus, reason } = validation.data;
    const nowIso = new Date().toISOString();

    const updatedRecord: Enrollment = {
      ...existing,
      enrollmentStatus: toStatus,
      enrolledAt: toStatus === 'ENROLLED' ? nowIso : existing.enrolledAt,
      enrolledBy: toStatus === 'ENROLLED' ? actor.userId : existing.enrolledBy,
      droppedAt:
        toStatus === 'DROPPED' || toStatus === 'REJECTED' ? nowIso : existing.droppedAt,
      droppedBy:
        toStatus === 'DROPPED' || toStatus === 'REJECTED' ? actor.userId : existing.droppedBy,
      dropReason:
        toStatus === 'DROPPED' || toStatus === 'REJECTED' ? reason : existing.dropReason,
      completedAt:
        toStatus === 'COMPLETED' || toStatus === 'FAILED' ? nowIso : existing.completedAt,
      updatedBy: actor.userId,
      updatedAt: nowIso,
    };

    const prevSnapshot = [...memoryEnrollments];
    try {
      const nextList = [...memoryEnrollments];
      nextList[idx] = updatedRecord;
      memoryEnrollments = nextList;
      saveEnrollmentsAtomically(memoryEnrollments);
    } catch (err: any) {
      memoryEnrollments = prevSnapshot;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể cập nhật trạng thái ghi danh xuống tệp JSON.',
        httpStatus: 500,
      };
    }

    await safeJsonAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'CHANGE_ENROLLMENT_STATUS',
      target: `Ghi danh ${existing.maSV} -> ${existing.courseSectionId}`,
      details: `Chuyển trạng thái ghi danh ${existing.id} (${existing.maSV}): ${fromStatus} -> ${toStatus}`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'ENROLLMENT',
      entityId: existing.id,
      beforeJson: {
        enrollmentStatus: fromStatus,
        enrolledAt: existing.enrolledAt,
        droppedAt: existing.droppedAt,
        completedAt: existing.completedAt,
      },
      afterJson: {
        enrollmentStatus: toStatus,
        enrolledAt: updatedRecord.enrolledAt,
        droppedAt: updatedRecord.droppedAt,
        completedAt: updatedRecord.completedAt,
        dropReason: updatedRecord.dropReason,
      },
      reason: reason ?? undefined,
    });

    return {
      success: true,
      data: hydrateJsonEnrollmentView(updatedRecord, maps),
      httpStatus: 200,
    };
  });
}

/**
 * Hard-deletes an Enrollment (ADMIN only, strictly allowed in PENDING or REJECTED).
 * Preserves audit trail in same PG transaction (or safe audit in JSON fallback).
 */
export async function deleteEnrollment(
  id: string,
  actor: EnrollmentActorContext
): Promise<EnrollmentRepositoryResult<{ id: string }>> {
  if (!canRoleDeleteEnrollment(actor.role)) {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Chỉ Quản trị viên (ADMIN) mới có quyền xóa bản ghi ghi danh.',
      httpStatus: 403,
    };
  }

  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'ENROLLMENT_NOT_FOUND',
      message: 'Không tìm thấy bản ghi ghi danh.',
      httpStatus: 404,
    };
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const lockRes = await client.query(
        `SELECT * FROM "enrollments" WHERE "id" = $1 FOR UPDATE`,
        [cleanId]
      );
      if (lockRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'ENROLLMENT_NOT_FOUND',
          message: 'Không tìm thấy bản ghi ghi danh.',
          httpStatus: 404,
        };
      }

      const existing = mapPgRowToEnrollment(lockRes.rows[0]);

      // Phase 3.4 Guard: Any grade referencing this enrollment blocks hard-delete with 409 ENROLLMENT_IN_USE
      let hasGrades = false;
      try {
        const grdRes = await client.query(
          `SELECT EXISTS(SELECT 1 FROM "grades" WHERE "enrollment_id" = $1) AS has_grades`,
          [existing.id]
        );
        hasGrades = Boolean(grdRes.rows[0]?.has_grades);
      } catch (grdErr: any) {
        if (grdErr?.code !== '42P01') throw grdErr;
      }

      if (actor.role === 'ADMIN' && hasGrades) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'ENROLLMENT_IN_USE',
          message:
            'Không thể xóa bản ghi ghi danh vì đã tồn tại bản ghi điểm (grades) tham chiếu.',
          httpStatus: 409,
        };
      }

      // Phase 3.5 Guard: Any attendance_records referencing this enrollment blocks hard-delete with 409 ENROLLMENT_IN_USE
      let hasAttendance = false;
      try {
        const attRes = await client.query(
          `SELECT EXISTS(SELECT 1 FROM "attendance_records" WHERE "enrollment_id" = $1) AS has_attendance`,
          [existing.id]
        );
        hasAttendance = Boolean(attRes.rows[0]?.has_attendance);
      } catch (attErr: any) {
        if (attErr?.code !== '42P01') throw attErr;
      }

      if (actor.role === 'ADMIN' && hasAttendance) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'ENROLLMENT_IN_USE',
          message:
            'Không thể xóa bản ghi ghi danh vì đã tồn tại dữ liệu điểm danh (attendance_records) tham chiếu.',
          httpStatus: 409,
        };
      }

      const validation = validateDeleteEnrollment(
        existing,
        { hasGrades, hasAttendance },
        actor.role
      );
      if (!validation.valid) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      await client.query(`DELETE FROM "enrollments" WHERE "id" = $1`, [existing.id]);

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'DELETE_ENROLLMENT',
        target: `Ghi danh ${existing.maSV} -> ${existing.courseSectionId}`,
        details: `Xóa bản ghi ghi danh ${existing.id} (${existing.maSV}, trạng thái ${existing.enrollmentStatus})`,
        entityId: existing.id,
        beforeJson: existing,
        afterJson: null,
      });

      await client.query('COMMIT');
      return {
        success: true,
        data: { id: existing.id },
        httpStatus: 200,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  return withJsonWriteLock(async () => {
    const idx = memoryEnrollments.findIndex((e) => e.id === cleanId);
    if (idx === -1) {
      return {
        success: false,
        errorCode: 'ENROLLMENT_NOT_FOUND',
        message: 'Không tìm thấy bản ghi ghi danh.',
        httpStatus: 404,
      };
    }

    const existing = memoryEnrollments[idx];

    // Multi-Provider Guard Registry (Phase 3.4 grades + Phase 3.5 attendance + future modules)
    const gradesGuard = downstreamGuardRegistry.get('grades');
    const attendanceGuard = downstreamGuardRegistry.get('attendance');
    const hasGrades = gradesGuard ? gradesGuard.hasAnyReferenceForEnrollment(existing.id) : false;
    const hasAttendance = attendanceGuard
      ? attendanceGuard.hasAnyReferenceForEnrollment(existing.id)
      : false;

    if (actor.role === 'ADMIN') {
      for (const guard of downstreamGuardRegistry.values()) {
        if (guard.hasAnyReferenceForEnrollment(existing.id)) {
          return {
            success: false,
            errorCode: 'ENROLLMENT_IN_USE',
            message:
              guard.getConflictMessage?.('DELETE') ||
              `Không thể xóa bản ghi ghi danh vì đã tồn tại dữ liệu tham chiếu ở phân hệ ${guard.moduleName}.`,
            httpStatus: 409,
          };
        }
      }
    }

    const validation = validateDeleteEnrollment(
      existing,
      { hasGrades, hasAttendance },
      actor.role
    );
    if (!validation.valid) {
      return mapValidationFailure(validation.errors);
    }

    const prevSnapshot = [...memoryEnrollments];
    try {
      memoryEnrollments = memoryEnrollments.filter((e) => e.id !== existing.id);
      saveEnrollmentsAtomically(memoryEnrollments);
    } catch (err: any) {
      memoryEnrollments = prevSnapshot;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể xóa bản ghi ghi danh trong tệp JSON.',
        httpStatus: 500,
      };
    }

    await safeJsonAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'DELETE_ENROLLMENT',
      target: `Ghi danh ${existing.maSV} -> ${existing.courseSectionId}`,
      details: `Xóa bản ghi ghi danh ${existing.id} (${existing.maSV}, trạng thái ${existing.enrollmentStatus})`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'ENROLLMENT',
      entityId: existing.id,
      beforeJson: existing,
      afterJson: null,
    });

    return {
      success: true,
      data: { id: existing.id },
      httpStatus: 200,
    };
  });
}

/**
 * Counts ALL enrollments (any status) referencing a parent course_section or student.
 * Used for RESTRICT Deletion Guards (409 COURSE_SECTION_HAS_ENROLLMENTS / STUDENT_HAS_ENROLLMENTS).
 */
export async function countEnrollmentsReferencing(
  entityType: EnrollmentReferenceEntityType,
  entityId: string
): Promise<number> {
  const cleanId = String(entityId || '').trim();
  if (!cleanId) return 0;

  if (pool) {
    const col = entityType === 'COURSE_SECTION' ? '"course_section_id"' : '"ma_sv"';
    const res = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM "enrollments" WHERE ${col} = $1`,
      [cleanId]
    );
    return Number(res.rows[0]?.cnt || 0);
  }

  return memoryEnrollments.filter((e) =>
    entityType === 'COURSE_SECTION' ? e.courseSectionId === cleanId : e.maSV === cleanId
  ).length;
}

/**
 * Counts seat-consuming enrollments (ENROLLED | COMPLETED | FAILED) for a course_section.
 * PENDING does NOT consume capacity. Used for capacity guard when shrinking max_capacity.
 */
export async function countOccupiedEnrollmentsForSection(
  courseSectionId: string
): Promise<number> {
  const cleanId = String(courseSectionId || '').trim();
  if (!cleanId) return 0;

  if (pool) {
    const res = await pool.query(
      `SELECT COUNT(*)::int AS cnt
         FROM "enrollments"
        WHERE "course_section_id" = $1
          AND "enrollment_status" IN ('ENROLLED', 'COMPLETED', 'FAILED')`,
      [cleanId]
    );
    return Number(res.rows[0]?.cnt || 0);
  }

  return memoryEnrollments.filter(
    (e) =>
      e.courseSectionId === cleanId && isCapacityConsumingEnrollmentStatus(e.enrollmentStatus)
  ).length;
}

/**
 * Counts ACTIVE operational enrollments (PENDING | ENROLLED) for a course_section.
 * Used for cancellation guard (409 COURSE_SECTION_HAS_ACTIVE_ENROLLMENTS):
 * ADMIN must explicitly drop/reject active enrollments before cancelling a section.
 */
export async function countActiveEnrollmentsForSection(
  courseSectionId: string
): Promise<number> {
  const cleanId = String(courseSectionId || '').trim();
  if (!cleanId) return 0;

  if (pool) {
    const res = await pool.query(
      `SELECT COUNT(*)::int AS cnt
         FROM "enrollments"
        WHERE "course_section_id" = $1
          AND "enrollment_status" IN ('PENDING', 'ENROLLED')`,
      [cleanId]
    );
    return Number(res.rows[0]?.cnt || 0);
  }

  return memoryEnrollments.filter(
    (e) => e.courseSectionId === cleanId && isActiveEnrollmentStatus(e.enrollmentStatus)
  ).length;
}

/**
 * Clears all enrollments records (for admin reset or isolated test teardown).
 */
export async function clearAllEnrollmentsData(): Promise<void> {
  if (pool) {
    await pool.query(`DELETE FROM "enrollments"`);
    return;
  }
  await withJsonWriteLock(async () => {
    memoryEnrollments = [];
    saveEnrollmentsAtomically(memoryEnrollments);
  });
}

// Register 1-way JSON integrity guard hooks into courseSectionStore (no circular dependency).
registerCourseSectionEnrollmentGuards({
  countBySection: (courseSectionId: string) =>
    memoryEnrollments.filter((e) => e.courseSectionId === courseSectionId).length,
  countOccupiedBySection: (courseSectionId: string) =>
    memoryEnrollments.filter(
      (e) =>
        e.courseSectionId === courseSectionId &&
        isCapacityConsumingEnrollmentStatus(e.enrollmentStatus)
    ).length,
  countActiveBySection: (courseSectionId: string) =>
    memoryEnrollments.filter(
      (e) => e.courseSectionId === courseSectionId && isActiveEnrollmentStatus(e.enrollmentStatus)
    ).length,
});
