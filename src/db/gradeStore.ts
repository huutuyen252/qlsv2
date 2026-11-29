import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type pg from 'pg';
import * as dbModule from './index';
import {
  AmendGradeInput,
  BulkFinalizeSectionGradesInput,
  CourseSection,
  CreateGradeInput,
  Enrollment,
  FinalizeGradeInput,
  Grade,
  GradeActorContext,
  GradeErrorCode,
  GradeFilterQuery,
  GradeLetter,
  GradeRepositoryResult,
  GradeResultStatus,
  GradeStatus,
  GradeValidationError,
  GradeView,
  ReopenGradeInput,
  ReturnGradeToDraftInput,
  StudentGpaReport,
  SubmitGradeInput,
  UpdateGradeInput,
} from '../types';
import {
  BulkFinalizeGradeCandidate,
  GradeReferenceContext,
  canRoleViewGrade,
  validateAmendGrade,
  validateBulkFinalizeSectionGrades,
  validateCreateGrade,
  validateDeleteGrade,
  validateFinalizeGrade,
  validateReopenGrade,
  validateReturnGradeToDraft,
  validateSubmitGrade,
  validateUpdateGrade,
} from '../utils/gradeValidation';
import { buildStudentGpaReport, gradeViewToGpaInput } from '../utils/gpaEngine';
import {
  createAuditLog,
  getAllHocKy,
  getAllLop,
  getAllMonHoc,
  getAllNamHoc,
  getAllSinhVien,
  getAllUsers,
} from './dbOperations';
import { getCourseSectionsSnapshotInternal } from './courseSectionStore';
import {
  acquirePgEnrollmentChainAdvisoryLocksInTx,
  getEnrollmentsSnapshotInternal,
  registerEnrollmentDownstreamGuards,
  runInsideEnrollmentJsonWriteLock,
} from './enrollmentStore';

const pool: pg.Pool | null = (dbModule as { pool?: pg.Pool | null }).pool || null;

const GRADES_STORE_PATH = path.join(process.cwd(), '.grades_storage.json');
const GRADES_MIGRATION_PATH = path.join(
  process.cwd(),
  'scripts',
  'migration',
  '16_grades.sql'
);

interface GradesDiskStore {
  version: number;
  grades: Grade[];
}

let memoryGrades: Grade[] = [];
let gradeJsonWriteQueue: Promise<unknown> = Promise.resolve();

function generateGradeId(): string {
  return `grd_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

function formatAuditTimestamp(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())} ${pad(
    now.getDate()
  )}/${pad(now.getMonth() + 1)}/${now.getFullYear()}`;
}

function loadGradesFromDisk(): void {
  try {
    if (!fs.existsSync(GRADES_STORE_PATH)) {
      memoryGrades = [];
      return;
    }
    const raw = fs.readFileSync(GRADES_STORE_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<GradesDiskStore>;
    if (Array.isArray(parsed.grades)) {
      memoryGrades = parsed.grades;
    } else {
      memoryGrades = [];
    }
  } catch (err) {
    console.warn('[Grades] Không thể đọc .grades_storage.json:', err);
    memoryGrades = [];
  }
}

function saveGradesAtomically(records: Grade[]): void {
  const payload: GradesDiskStore = {
    version: 1,
    grades: records,
  };
  const tmpPath = `${GRADES_STORE_PATH}.${process.pid}.${Date.now()}.${crypto
    .randomBytes(2)
    .toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8');
    fs.renameSync(tmpPath, GRADES_STORE_PATH);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function withGradeJsonWriteLock<T>(task: () => Promise<T>): Promise<T> {
  const next = gradeJsonWriteQueue.then(task, task);
  gradeJsonWriteQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

/**
 * JSON Audit Policy (Consistent with CourseSections & Enrollments):
 * Never rollback committed grade business data if createAuditLog() fails;
 * log warning instead. (PostgreSQL remains strictly Audit-Atomic inside BEGIN...COMMIT.)
 */
async function safeJsonAuditLog(entry: Parameters<typeof createAuditLog>[0]): Promise<void> {
  try {
    await createAuditLog(entry);
  } catch (err) {
    console.warn('[Grades] Audit log failed in JSON fallback (business data preserved):', err);
  }
}

// Initial boot load for JSON fallback (zero fake seed data)
loadGradesFromDisk();

function mapValidationFailure<T>(errors: GradeValidationError[]): GradeRepositoryResult<T> {
  const first = errors[0];
  const code: GradeErrorCode = first?.code || 'MISSING_REQUIRED_FIELD';
  let httpStatus = 400;

  if (code === 'UNAUTHORIZED') {
    httpStatus = 401;
  } else if (code === 'FORBIDDEN_ROLE') {
    httpStatus = 403;
  } else if (code === 'GRADE_NOT_FOUND') {
    httpStatus = 404;
  } else if (
    code === 'DUPLICATE_ENROLLMENT_GRADE' ||
    code === 'ENROLLMENT_NOT_ELIGIBLE_FOR_GRADE' ||
    code === 'SECTION_NOT_ELIGIBLE_FOR_GRADE' ||
    code === 'INVALID_STATUS_TRANSITION' ||
    code === 'GRADE_ALREADY_FINALIZED' ||
    code === 'GRADE_FINALIZED_IMMUTABLE' ||
    code === 'GRADE_HAS_SUBSEQUENT_ATTEMPT' ||
    code === 'DELETE_FORBIDDEN_IN_STATUS' ||
    code === 'LOCK_CONFLICT'
  ) {
    httpStatus = 409;
  }

  return {
    success: false,
    errorCode: code,
    errors,
    message: first?.message || 'Dữ liệu bảng điểm không hợp lệ.',
    httpStatus,
  };
}

function mapPgError<T>(err: any): GradeRepositoryResult<T> {
  const pgCode = err?.code as string | undefined;
  const constraint = (err?.constraint as string | undefined) || '';

  if (pgCode === '23505') {
    return {
      success: false,
      errorCode: 'DUPLICATE_ENROLLMENT_GRADE',
      message: 'Bản ghi ghi danh này đã có bảng điểm (quan hệ 1:1).',
      httpStatus: 409,
    };
  }
  if (pgCode === '23503') {
    return {
      success: false,
      errorCode: 'INVALID_REFERENCE_ENROLLMENT',
      message: 'Tham chiếu ghi danh hoặc tài khoản người dùng không hợp lệ.',
      httpStatus: 400,
    };
  }
  if (pgCode === '23502') {
    return {
      success: false,
      errorCode: 'MISSING_REQUIRED_FIELD',
      message: 'Thiếu trường bắt buộc khi lưu bảng điểm.',
      httpStatus: 400,
    };
  }
  if (pgCode === '23514') {
    if (constraint === 'chk_grades_weights_valid') {
      return {
        success: false,
        errorCode: 'INVALID_WEIGHT_CONFIGURATION',
        message: 'Cấu hình trọng số điểm không hợp lệ (tổng phải bằng 1.0).',
        httpStatus: 400,
      };
    }
    if (constraint === 'chk_grades_submitted_complete') {
      return {
        success: false,
        errorCode: 'INCOMPLETE_GRADE_COMPONENTS',
        message: 'Thiếu thành phần điểm bắt buộc trước khi nộp hoặc chốt.',
        httpStatus: 400,
      };
    }
    if (constraint === 'chk_grades_amendment_meta') {
      return {
        success: false,
        errorCode: 'REASON_REQUIRED',
        message: 'Thiếu thông tin lý do đính chính/mở lại điểm.',
        httpStatus: 400,
      };
    }
    return {
      success: false,
      errorCode: 'INVALID_SCORE_VALUE',
      message: 'Dữ liệu điểm vi phạm ràng buộc kiểm tra của CSDL.',
      httpStatus: 400,
    };
  }
  if (pgCode === '55P03' || pgCode === '40P01') {
    return {
      success: false,
      errorCode: 'LOCK_CONFLICT',
      message: 'Xung đột khóa đồng thời trên bảng điểm. Vui lòng thử lại.',
      httpStatus: 409,
    };
  }

  return {
    success: false,
    errorCode: 'STORAGE_PERSISTENCE_ERROR',
    message: err?.message || 'Lỗi lưu trữ dữ liệu bảng điểm.',
    httpStatus: 500,
  };
}

function resolveActorStudentCode(actor: GradeActorContext): string | null {
  if (actor.role !== 'STUDENT') return null;
  const code = (actor.studentCode || actor.username || '').trim();
  return code || null;
}

function mapPgRowToGrade(row: any): Grade {
  return {
    id: row.id,
    enrollmentId: row.enrollment_id,
    diemChuyenCan: row.diem_chuyen_can !== null && row.diem_chuyen_can !== undefined ? Number(row.diem_chuyen_can) : null,
    diemGiuaKy: row.diem_giua_ky !== null && row.diem_giua_ky !== undefined ? Number(row.diem_giua_ky) : null,
    diemCuoiKy: row.diem_cuoi_ky !== null && row.diem_cuoi_ky !== undefined ? Number(row.diem_cuoi_ky) : null,
    weightCC: Number(row.weight_cc),
    weightGK: Number(row.weight_gk),
    weightCK: Number(row.weight_ck),
    diemTongKet10: row.diem_tong_ket_10 !== null && row.diem_tong_ket_10 !== undefined ? Number(row.diem_tong_ket_10) : null,
    diemThang4: row.diem_thang_4 !== null && row.diem_thang_4 !== undefined ? Number(row.diem_thang_4) : null,
    diemChu: (row.diem_chu as GradeLetter) ?? null,
    isDatn: Boolean(row.is_datn),
    excludeFromGpa: Boolean(row.exclude_from_gpa),
    resultStatus: row.result_status as GradeResultStatus,
    gradeStatus: row.grade_status as GradeStatus,
    notes: row.notes ?? null,
    enteredBy: row.entered_by ?? null,
    submittedBy: row.submitted_by ?? null,
    submittedAt: row.submitted_at ?? null,
    finalizedBy: row.finalized_by ?? null,
    finalizedAt: row.finalized_at ?? null,
    amendmentCount: Number(row.amendment_count ?? 0),
    lastAmendedBy: row.last_amended_by ?? null,
    lastAmendedAt: row.last_amended_at ?? null,
    lastAmendmentReason: row.last_amendment_reason ?? null,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapPgRowToGradeView(row: any): GradeView {
  return {
    ...mapPgRowToGrade(row),
    courseSectionId: row.course_section_id ?? undefined,
    maSV: row.ma_sv ?? undefined,
    enrollmentStatus: row.enrollment_status ?? undefined,
    registrationType: row.registration_type ?? undefined,
    attemptNumber: row.attempt_number !== undefined && row.attempt_number !== null ? Number(row.attempt_number) : undefined,
    previousEnrollmentId: row.previous_enrollment_id ?? null,
    registrationSource: row.registration_source ?? undefined,
    hoTenSV: row.ho_ten_sv ?? undefined,
    lopSV: row.lop_sv ?? undefined,
    lopIdSV: row.lop_id_sv ?? null,
    studentStatus: row.student_status ?? undefined,
    sectionCode: row.section_code ?? undefined,
    sectionName: row.section_name ?? null,
    sectionType: row.section_type ?? undefined,
    sectionStatus: row.section_status ?? undefined,
    lecturerId: row.lecturer_id ?? null,
    lecturerName: row.lecturer_name ?? null,
    maMH: row.ma_mh ?? undefined,
    tenMH: row.ten_mh ?? undefined,
    soTinChi: row.so_tin_chi !== undefined && row.so_tin_chi !== null ? Number(row.so_tin_chi) : undefined,
    hocKyId: row.hoc_ky_id ?? undefined,
    tenHocKy: row.ten_hoc_ky ?? undefined,
    namHocId: row.nam_hoc_id ?? undefined,
    tenNamHoc: row.ten_nam_hoc ?? undefined,
    enteredByName: row.entered_by_name ?? null,
    submittedByName: row.submitted_by_name ?? null,
    finalizedByName: row.finalized_by_name ?? null,
    lastAmendedByName: row.last_amended_by_name ?? null,
  };
}

const PG_SELECT_GRADE_VIEW_SQL = `
  SELECT
    g."id",
    g."enrollment_id",
    g."diem_chuyen_can",
    g."diem_giua_ky",
    g."diem_cuoi_ky",
    g."weight_cc",
    g."weight_gk",
    g."weight_ck",
    g."diem_tong_ket_10",
    g."diem_thang_4",
    g."diem_chu",
    g."is_datn",
    g."exclude_from_gpa",
    g."result_status",
    g."grade_status",
    g."notes",
    g."entered_by",
    g."submitted_by",
    g."submitted_at",
    g."finalized_by",
    g."finalized_at",
    g."amendment_count",
    g."last_amended_by",
    g."last_amended_at",
    g."last_amendment_reason",
    g."created_by",
    g."updated_by",
    g."created_at",
    g."updated_at",
    e."course_section_id",
    e."ma_sv",
    e."enrollment_status",
    e."registration_type",
    e."attempt_number",
    e."previous_enrollment_id",
    e."registration_source",
    sv."ho_ten"         AS "ho_ten_sv",
    sv."lop"            AS "lop_sv",
    sv."lop_id"         AS "lop_id_sv",
    sv."trang_thai"     AS "student_status",
    cs."section_code",
    cs."section_name",
    cs."section_type",
    cs."status"         AS "section_status",
    cs."lecturer_id",
    ul."full_name"      AS "lecturer_name",
    cs."ma_mh",
    mh."ten_mh",
    mh."so_tin_chi",
    cs."hoc_ky_id",
    hk."ten_hoc_ky",
    hk."nam_hoc_id",
    nh."ten_nam_hoc",
    ue."full_name"      AS "entered_by_name",
    us."full_name"      AS "submitted_by_name",
    uf."full_name"      AS "finalized_by_name",
    ua."full_name"      AS "last_amended_by_name"
  FROM "grades" g
  INNER JOIN "enrollments" e      ON e."id" = g."enrollment_id"
  INNER JOIN "course_sections" cs ON cs."id" = e."course_section_id"
  LEFT JOIN "sinh_vien" sv        ON sv."ma_sv" = e."ma_sv"
  LEFT JOIN "mon_hoc" mh          ON mh."ma_mh" = cs."ma_mh"
  LEFT JOIN "hoc_ky" hk           ON hk."hoc_ky_id" = cs."hoc_ky_id"
  LEFT JOIN "nam_hoc" nh          ON nh."nam_hoc_id" = hk."nam_hoc_id"
  LEFT JOIN "users" ul            ON ul."id" = cs."lecturer_id"
  LEFT JOIN "users" ue            ON ue."id" = g."entered_by"
  LEFT JOIN "users" us            ON us."id" = g."submitted_by"
  LEFT JOIN "users" uf            ON uf."id" = g."finalized_by"
  LEFT JOIN "users" ua            ON ua."id" = g."last_amended_by"
`;

async function insertPgAuditLogInTx(
  client: pg.PoolClient,
  params: {
    actor: GradeActorContext;
    action: string;
    target: string;
    details: string;
    entityId: string;
    beforeJson: unknown;
    afterJson: unknown;
    reason?: string | null;
  }
): Promise<void> {
  const now = new Date();
  const id = `audit-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  await client.query(
    `INSERT INTO "audit_logs" (
       "id", "timestamp", "user", "role", "action", "target", "details",
       "status", "ip", "created_at", "actor_user_id", "entity_type", "entity_id",
       "before_json", "after_json", "is_sensitive_read", "reason"
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,'SUCCESS',$8,$9,$10,'GRADE',$11,$12::jsonb,$13::jsonb,false,$14)`,
    [
      id,
      formatAuditTimestamp(now),
      params.actor.username,
      params.actor.role,
      params.action,
      params.target,
      params.details,
      params.actor.ip || '127.0.0.1',
      now.toISOString(),
      params.actor.userId,
      params.entityId,
      params.beforeJson !== undefined ? JSON.stringify(params.beforeJson) : null,
      params.afterJson !== undefined ? JSON.stringify(params.afterJson) : null,
      params.reason ?? null,
    ]
  );
}

// ============================================================================
// JSON HYDRATION & REFERENCE SNAPSHOT HELPERS
// ============================================================================

interface JsonGradeRefMaps {
  enrollmentsById: Map<string, Enrollment>;
  sectionsById: Map<string, CourseSection>;
  studentsByMaSV: Map<string, { maSV: string; hoTen: string; lop: string; lopId?: string; trangThai: string }>;
  subjectsByMaMH: Map<string, { maMH: string; tenMH: string; soTinChi: number }>;
  hocKyById: Map<string, { hocKyID: string; tenHocKy: string; namHocID: string }>;
  namHocById: Map<string, { namHocID: string; tenNamHoc: string }>;
  usersById: Map<string, { id: string; fullName: string }>;
}

async function buildJsonGradeRefMaps(enrollmentsOverride?: Enrollment[]): Promise<JsonGradeRefMaps> {
  const [students, subjects, hocKys, namHocs, _lops, users] = await Promise.all([
    getAllSinhVien(),
    getAllMonHoc(),
    getAllHocKy(),
    getAllNamHoc(),
    getAllLop(),
    getAllUsers(),
  ]);

  const enrollmentsList = enrollmentsOverride ?? getEnrollmentsSnapshotInternal();
  const sectionsList = getCourseSectionsSnapshotInternal();

  const enrollmentsById = new Map<string, Enrollment>();
  for (const e of enrollmentsList) enrollmentsById.set(e.id, e);

  const sectionsById = new Map<string, CourseSection>();
  for (const s of sectionsList) sectionsById.set(s.id, s);

  const studentsByMaSV = new Map<string, { maSV: string; hoTen: string; lop: string; lopId?: string; trangThai: string }>();
  for (const sv of students) {
    studentsByMaSV.set(sv.maSV, {
      maSV: sv.maSV,
      hoTen: sv.hoTen,
      lop: sv.lop,
      lopId: sv.lopId,
      trangThai: sv.trangThai,
    });
  }

  const subjectsByMaMH = new Map<string, { maMH: string; tenMH: string; soTinChi: number }>();
  for (const mh of subjects) {
    subjectsByMaMH.set(mh.maMH, { maMH: mh.maMH, tenMH: mh.tenMH, soTinChi: mh.soTinChi });
  }

  const hocKyById = new Map<string, { hocKyID: string; tenHocKy: string; namHocID: string }>();
  for (const hk of hocKys) {
    hocKyById.set(hk.hocKyID, { hocKyID: hk.hocKyID, tenHocKy: hk.tenHocKy, namHocID: hk.namHocID });
  }

  const namHocById = new Map<string, { namHocID: string; tenNamHoc: string }>();
  for (const nh of namHocs) {
    namHocById.set(nh.namHocID, { namHocID: nh.namHocID, tenNamHoc: nh.tenNamHoc });
  }

  const usersById = new Map<string, { id: string; fullName: string }>();
  for (const u of users) {
    usersById.set(u.id, { id: u.id, fullName: u.fullName });
  }

  return {
    enrollmentsById,
    sectionsById,
    studentsByMaSV,
    subjectsByMaMH,
    hocKyById,
    namHocById,
    usersById,
  };
}

function hydrateJsonGradeView(grade: Grade, maps: JsonGradeRefMaps): GradeView {
  const enr = maps.enrollmentsById.get(grade.enrollmentId);
  const sec = enr ? maps.sectionsById.get(enr.courseSectionId) : undefined;
  const sv = enr ? maps.studentsByMaSV.get(enr.maSV) : undefined;
  const mh = sec ? maps.subjectsByMaMH.get(sec.maMH) : undefined;
  const hk = sec ? maps.hocKyById.get(sec.hocKyId) : undefined;
  const nh = hk ? maps.namHocById.get(hk.namHocID) : undefined;

  return {
    ...grade,
    courseSectionId: enr?.courseSectionId,
    maSV: enr?.maSV,
    enrollmentStatus: enr?.enrollmentStatus,
    registrationType: enr?.registrationType,
    attemptNumber: enr?.attemptNumber,
    previousEnrollmentId: enr?.previousEnrollmentId ?? null,
    registrationSource: enr?.registrationSource,
    hoTenSV: sv?.hoTen,
    lopSV: sv?.lop,
    lopIdSV: sv?.lopId ?? null,
    studentStatus: sv?.trangThai,
    sectionCode: sec?.sectionCode,
    sectionName: sec?.sectionName ?? null,
    sectionType: sec?.sectionType,
    sectionStatus: sec?.status,
    lecturerId: sec?.lecturerId ?? null,
    lecturerName: sec?.lecturerId ? (maps.usersById.get(sec.lecturerId)?.fullName ?? null) : null,
    maMH: sec?.maMH,
    tenMH: mh?.tenMH,
    soTinChi: mh?.soTinChi,
    hocKyId: sec?.hocKyId,
    tenHocKy: hk?.tenHocKy,
    namHocId: hk?.namHocID,
    tenNamHoc: nh?.tenNamHoc,
    enteredByName: grade.enteredBy ? (maps.usersById.get(grade.enteredBy)?.fullName ?? null) : null,
    submittedByName: grade.submittedBy ? (maps.usersById.get(grade.submittedBy)?.fullName ?? null) : null,
    finalizedByName: grade.finalizedBy ? (maps.usersById.get(grade.finalizedBy)?.fullName ?? null) : null,
    lastAmendedByName: grade.lastAmendedBy ? (maps.usersById.get(grade.lastAmendedBy)?.fullName ?? null) : null,
  };
}

function buildJsonRefContextForEnrollment(
  enrollmentId: string,
  enrollmentsList: Enrollment[],
  sectionsList: CourseSection[],
  gradesList: Grade[]
): GradeReferenceContext | null {
  const enr = enrollmentsList.find((e) => e.id === enrollmentId);
  if (!enr) return null;
  const sec = sectionsList.find((s) => s.id === enr.courseSectionId);
  if (!sec) return null;

  return {
    enrollmentId: enr.id,
    maSV: enr.maSV,
    enrollmentStatus: enr.enrollmentStatus,
    courseSectionId: sec.id,
    sectionStatus: sec.status,
    sectionLecturerId: sec.lecturerId,
    gradeAlreadyExists: gradesList.some((g) => g.enrollmentId === enr.id),
    hasSubsequentEnrollment: enrollmentsList.some((e) => e.previousEnrollmentId === enr.id),
  };
}

// ============================================================================
// SCHEMA BOOTSTRAP
// ============================================================================

/**
 * Ensures the canonical 3NF `grades` table exists in PostgreSQL (idempotent)
 * or reloads `.grades_storage.json` in JSON fallback mode.
 */
export async function ensureGradesSchema(): Promise<void> {
  if (pool) {
    try {
      const ddl = fs.readFileSync(GRADES_MIGRATION_PATH, 'utf-8');
      await pool.query(ddl);
      return;
    } catch (err) {
      console.warn('[Grades] Không thể chạy DDL 16_grades.sql:', err);
      throw err;
    }
  }
  loadGradesFromDisk();
}

// ============================================================================
// READ OPERATIONS (3NF JOINED VIEWS + STRICT RBAC)
// ============================================================================

export async function listGrades(
  filter: GradeFilterQuery,
  actor: GradeActorContext
): Promise<GradeRepositoryResult<GradeView[]>> {
  const actorStudentCode = resolveActorStudentCode(actor);
  const effectiveMaSV = actor.role === 'STUDENT' ? actorStudentCode : filter.maSV?.trim();
  const effectiveLecturerId = actor.role === 'LECTURER' ? actor.userId : filter.lecturerId?.trim();
  // Students may ONLY ever view FINALIZED grades
  const effectiveGradeStatus: GradeStatus | undefined =
    actor.role === 'STUDENT' ? 'FINALIZED' : filter.gradeStatus;

  if (actor.role === 'STUDENT' && !effectiveMaSV) {
    return { success: true, data: [], httpStatus: 200 };
  }

  if (pool) {
    try {
      const conditions: string[] = [];
      const params: unknown[] = [];
      const addParam = (val: unknown) => {
        params.push(val);
        return `$${params.length}`;
      };

      if (filter.enrollmentId?.trim()) {
        conditions.push(`g."enrollment_id" = ${addParam(filter.enrollmentId.trim())}`);
      }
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
      if (effectiveGradeStatus) {
        conditions.push(`g."grade_status" = ${addParam(effectiveGradeStatus)}`);
      }
      if (filter.resultStatus) {
        conditions.push(`g."result_status" = ${addParam(filter.resultStatus)}`);
      }
      if (filter.registrationType) {
        conditions.push(`e."registration_type" = ${addParam(filter.registrationType)}`);
      }
      if (filter.search?.trim()) {
        const p = addParam(`%${filter.search.trim()}%`);
        conditions.push(
          `(e."ma_sv" ILIKE ${p} OR sv."ho_ten" ILIKE ${p} OR cs."section_code" ILIKE ${p} OR cs."ma_mh" ILIKE ${p} OR mh."ten_mh" ILIKE ${p})`
        );
      }

      const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const res = await pool.query(
        `${PG_SELECT_GRADE_VIEW_SQL} ${whereSql} ORDER BY g."updated_at" DESC, e."ma_sv" ASC`,
        params
      );
      return {
        success: true,
        data: res.rows.map(mapPgRowToGradeView),
        httpStatus: 200,
      };
    } catch (err) {
      return mapPgError(err);
    }
  }

  const maps = await buildJsonGradeRefMaps();
  const searchLower = filter.search?.trim().toLowerCase() || '';
  const effectiveMaSvLower = effectiveMaSV?.toLowerCase();

  const views = memoryGrades
    .map((g) => hydrateJsonGradeView(g, maps))
    .filter((v) => {
      if (filter.enrollmentId?.trim() && v.enrollmentId !== filter.enrollmentId.trim()) return false;
      if (filter.courseSectionId?.trim() && v.courseSectionId !== filter.courseSectionId.trim()) {
        return false;
      }
      if (effectiveMaSV) {
        if (actor.role === 'STUDENT') {
          if ((v.maSV || '').toLowerCase() !== effectiveMaSvLower) return false;
        } else if (v.maSV !== effectiveMaSV) {
          return false;
        }
      }
      if (filter.maMH?.trim() && v.maMH !== filter.maMH.trim()) return false;
      if (filter.hocKyId?.trim() && v.hocKyId !== filter.hocKyId.trim()) return false;
      if (filter.namHocId?.trim() && v.namHocId !== filter.namHocId.trim()) return false;
      if (filter.lopId?.trim() && v.lopIdSV !== filter.lopId.trim()) return false;
      if (effectiveLecturerId && v.lecturerId !== effectiveLecturerId) return false;
      if (effectiveGradeStatus && v.gradeStatus !== effectiveGradeStatus) return false;
      if (filter.resultStatus && v.resultStatus !== filter.resultStatus) return false;
      if (filter.registrationType && v.registrationType !== filter.registrationType) return false;
      if (searchLower) {
        const hay = [v.maSV || '', v.hoTenSV || '', v.sectionCode || '', v.maMH || '', v.tenMH || '']
          .join(' ')
          .toLowerCase();
        if (!hay.includes(searchLower)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const cmp = b.updatedAt.localeCompare(a.updatedAt);
      return cmp !== 0 ? cmp : (a.maSV || '').localeCompare(b.maSV || '');
    });

  return { success: true, data: views, httpStatus: 200 };
}

export async function getGradeById(
  id: string,
  actor: GradeActorContext
): Promise<GradeRepositoryResult<GradeView>> {
  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'GRADE_NOT_FOUND',
      message: 'Không tìm thấy bản ghi điểm.',
      httpStatus: 404,
    };
  }

  if (pool) {
    try {
      const res = await pool.query(`${PG_SELECT_GRADE_VIEW_SQL} WHERE g."id" = $1 LIMIT 1`, [
        cleanId,
      ]);
      if (res.rows.length === 0) {
        return {
          success: false,
          errorCode: 'GRADE_NOT_FOUND',
          message: 'Không tìm thấy bản ghi điểm.',
          httpStatus: 404,
        };
      }
      const view = mapPgRowToGradeView(res.rows[0]);
      if (
        !canRoleViewGrade(actor.role, actor.userId, view, {
          sectionLecturerId: view.lecturerId,
          enrollmentMaSV: view.maSV,
          actorStudentCode: resolveActorStudentCode(actor),
        })
      ) {
        return {
          success: false,
          errorCode: 'FORBIDDEN_ROLE',
          message: 'Bạn không có quyền xem bản ghi điểm này.',
          httpStatus: 403,
        };
      }
      return { success: true, data: view, httpStatus: 200 };
    } catch (err) {
      return mapPgError(err);
    }
  }

  const found = memoryGrades.find((g) => g.id === cleanId);
  if (!found) {
    return {
      success: false,
      errorCode: 'GRADE_NOT_FOUND',
      message: 'Không tìm thấy bản ghi điểm.',
      httpStatus: 404,
    };
  }
  const maps = await buildJsonGradeRefMaps();
  const view = hydrateJsonGradeView(found, maps);
  if (
    !canRoleViewGrade(actor.role, actor.userId, view, {
      sectionLecturerId: view.lecturerId,
      enrollmentMaSV: view.maSV,
      actorStudentCode: resolveActorStudentCode(actor),
    })
  ) {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Bạn không có quyền xem bản ghi điểm này.',
      httpStatus: 403,
    };
  }
  return { success: true, data: view, httpStatus: 200 };
}

export async function getGradeByEnrollmentId(
  enrollmentId: string,
  actor: GradeActorContext
): Promise<GradeRepositoryResult<GradeView>> {
  const cleanEnrId = String(enrollmentId || '').trim();
  if (!cleanEnrId) {
    return {
      success: false,
      errorCode: 'GRADE_NOT_FOUND',
      message: 'Không tìm thấy bản ghi điểm cho ghi danh này.',
      httpStatus: 404,
    };
  }

  if (pool) {
    try {
      const res = await pool.query(
        `${PG_SELECT_GRADE_VIEW_SQL} WHERE g."enrollment_id" = $1 LIMIT 1`,
        [cleanEnrId]
      );
      if (res.rows.length === 0) {
        return {
          success: false,
          errorCode: 'GRADE_NOT_FOUND',
          message: 'Không tìm thấy bản ghi điểm cho ghi danh này.',
          httpStatus: 404,
        };
      }
      const view = mapPgRowToGradeView(res.rows[0]);
      if (
        !canRoleViewGrade(actor.role, actor.userId, view, {
          sectionLecturerId: view.lecturerId,
          enrollmentMaSV: view.maSV,
          actorStudentCode: resolveActorStudentCode(actor),
        })
      ) {
        return {
          success: false,
          errorCode: 'FORBIDDEN_ROLE',
          message: 'Bạn không có quyền xem bản ghi điểm này.',
          httpStatus: 403,
        };
      }
      return { success: true, data: view, httpStatus: 200 };
    } catch (err) {
      return mapPgError(err);
    }
  }

  const found = memoryGrades.find((g) => g.enrollmentId === cleanEnrId);
  if (!found) {
    return {
      success: false,
      errorCode: 'GRADE_NOT_FOUND',
      message: 'Không tìm thấy bản ghi điểm cho ghi danh này.',
      httpStatus: 404,
    };
  }
  const maps = await buildJsonGradeRefMaps();
  const view = hydrateJsonGradeView(found, maps);
  if (
    !canRoleViewGrade(actor.role, actor.userId, view, {
      sectionLecturerId: view.lecturerId,
      enrollmentMaSV: view.maSV,
      actorStudentCode: resolveActorStudentCode(actor),
    })
  ) {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Bạn không có quyền xem bản ghi điểm này.',
      httpStatus: 403,
    };
  }
  return { success: true, data: view, httpStatus: 200 };
}

// ============================================================================
// PG LOCKING HELPER FOR SINGLE GRADE OPERATIONS
// ============================================================================

interface LockedPgGradeBundle {
  grade: Grade;
  enrollment: {
    id: string;
    courseSectionId: string;
    maSV: string;
    enrollmentStatus: Enrollment['enrollmentStatus'];
    completedAt: string | null;
  };
  section: {
    id: string;
    maMH: string;
    status: CourseSection['status'];
    lecturerId: string | null;
  };
  hasSubsequentEnrollment: boolean;
}

/**
 * Locks a single grade bundle following the global deadlock-free 4-level hierarchy:
 * Level 1: course_sections FOR SHARE
 * Level 2 (optional): pg_advisory_xact_lock('enr_chain:' || maSV, maMH)
 * Level 3: enrollments FOR UPDATE (or FOR SHARE)
 * Level 4: grades FOR UPDATE
 */
async function lockPgSingleGradeBundleInTx(
  client: pg.PoolClient,
  gradeId: string,
  options: { lockEnrollmentForUpdate: boolean; acquireChainAdvisoryLock: boolean }
): Promise<LockedPgGradeBundle | null> {
  // Preliminary lookup to discover sectionId, enrollmentId, maSV, maMH
  const preRes = await client.query(
    `SELECT g."id" AS "grade_id", e."id" AS "enrollment_id", e."ma_sv",
            cs."id" AS "section_id", cs."ma_mh"
       FROM "grades" g
       INNER JOIN "enrollments" e ON e."id" = g."enrollment_id"
       INNER JOIN "course_sections" cs ON cs."id" = e."course_section_id"
      WHERE g."id" = $1`,
    [gradeId]
  );
  if (preRes.rows.length === 0) return null;
  const pre = preRes.rows[0];

  // Level 1: Lock course_section FOR SHARE
  const secRes = await client.query(
    `SELECT "id", "ma_mh", "status", "lecturer_id"
       FROM "course_sections"
      WHERE "id" = $1
        FOR SHARE`,
    [pre.section_id]
  );
  if (secRes.rows.length === 0) return null;
  const sec = secRes.rows[0];

  // Level 2: Subject-student chain advisory lock (prevents REOPEN/AMEND vs RETAKE/IMPROVE write skew)
  if (options.acquireChainAdvisoryLock) {
    await acquirePgEnrollmentChainAdvisoryLocksInTx(client, [pre.ma_sv], sec.ma_mh);
  }

  // Level 3: Lock enrollment
  const enrLockMode = options.lockEnrollmentForUpdate ? 'FOR UPDATE' : 'FOR SHARE';
  const enrRes = await client.query(
    `SELECT "id", "course_section_id", "ma_sv", "enrollment_status", "completed_at"
       FROM "enrollments"
      WHERE "id" = $1
        ${enrLockMode}`,
    [pre.enrollment_id]
  );
  if (enrRes.rows.length === 0) return null;
  const enr = enrRes.rows[0];

  // Level 4: Lock grade FOR UPDATE
  const grdRes = await client.query(
    `SELECT * FROM "grades" WHERE "id" = $1 FOR UPDATE`,
    [gradeId]
  );
  if (grdRes.rows.length === 0) return null;

  // Check subsequent attempt AFTER acquiring chain advisory lock & enrollment lock
  let hasSubsequentEnrollment = false;
  if (options.acquireChainAdvisoryLock) {
    const subRes = await client.query(
      `SELECT EXISTS(
         SELECT 1 FROM "enrollments" WHERE "previous_enrollment_id" = $1
       ) AS has_sub`,
      [enr.id]
    );
    hasSubsequentEnrollment = Boolean(subRes.rows[0]?.has_sub);
  }

  return {
    grade: mapPgRowToGrade(grdRes.rows[0]),
    enrollment: {
      id: enr.id,
      courseSectionId: enr.course_section_id,
      maSV: enr.ma_sv,
      enrollmentStatus: enr.enrollment_status,
      completedAt: enr.completed_at ?? null,
    },
    section: {
      id: sec.id,
      maMH: sec.ma_mh,
      status: sec.status,
      lecturerId: sec.lecturer_id ?? null,
    },
    hasSubsequentEnrollment,
  };
}

// ============================================================================
// CREATE / UPDATE / SUBMIT / RETURN (DRAFT <-> SUBMITTED)
// ============================================================================

export async function createGrade(
  input: CreateGradeInput & Record<string, unknown>,
  actor: GradeActorContext
): Promise<GradeRepositoryResult<GradeView>> {
  const enrollmentId = typeof input?.enrollmentId === 'string' ? input.enrollmentId.trim() : '';

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      let ref: GradeReferenceContext | null = null;
      if (enrollmentId) {
        const preRes = await client.query(
          `SELECT e."id", e."course_section_id", e."ma_sv"
             FROM "enrollments" e
            WHERE e."id" = $1`,
          [enrollmentId]
        );
        if (preRes.rows.length > 0) {
          const pre = preRes.rows[0];
          // Level 1: course_sections FOR SHARE
          const secRes = await client.query(
            `SELECT "id", "status", "lecturer_id" FROM "course_sections" WHERE "id" = $1 FOR SHARE`,
            [pre.course_section_id]
          );
          // Level 3: enrollments FOR SHARE
          const enrRes = await client.query(
            `SELECT "id", "course_section_id", "ma_sv", "enrollment_status"
               FROM "enrollments"
              WHERE "id" = $1
                FOR SHARE`,
            [enrollmentId]
          );
          if (secRes.rows.length > 0 && enrRes.rows.length > 0) {
            const existsRes = await client.query(
              `SELECT EXISTS(SELECT 1 FROM "grades" WHERE "enrollment_id" = $1) AS exists_flag`,
              [enrollmentId]
            );
            ref = {
              enrollmentId: enrRes.rows[0].id,
              maSV: enrRes.rows[0].ma_sv,
              enrollmentStatus: enrRes.rows[0].enrollment_status,
              courseSectionId: secRes.rows[0].id,
              sectionStatus: secRes.rows[0].status,
              sectionLecturerId: secRes.rows[0].lecturer_id ?? null,
              gradeAlreadyExists: Boolean(existsRes.rows[0]?.exists_flag),
            };
          }
        }
      }

      const validation = validateCreateGrade(input, ref, actor);
      if (!validation.valid || !validation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      const d = validation.data;
      const nowIso = new Date().toISOString();
      const newGrade: Grade = {
        id: generateGradeId(),
        enrollmentId: d.enrollmentId,
        diemChuyenCan: d.diemChuyenCan,
        diemGiuaKy: d.diemGiuaKy,
        diemCuoiKy: d.diemCuoiKy,
        weightCC: d.weightCC,
        weightGK: d.weightGK,
        weightCK: d.weightCK,
        diemTongKet10: d.derived.diemTongKet10,
        diemThang4: d.derived.diemThang4,
        diemChu: d.derived.diemChu,
        isDatn: d.isDatn,
        excludeFromGpa: d.excludeFromGpa,
        resultStatus: d.derived.resultStatus,
        gradeStatus: 'DRAFT',
        notes: d.notes,
        enteredBy: actor.userId,
        submittedBy: null,
        submittedAt: null,
        finalizedBy: null,
        finalizedAt: null,
        amendmentCount: 0,
        lastAmendedBy: null,
        lastAmendedAt: null,
        lastAmendmentReason: null,
        createdBy: actor.username,
        updatedBy: actor.username,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      await client.query(
        `INSERT INTO "grades" (
           "id", "enrollment_id", "diem_chuyen_can", "diem_giua_ky", "diem_cuoi_ky",
           "weight_cc", "weight_gk", "weight_ck", "diem_tong_ket_10", "diem_thang_4",
           "diem_chu", "is_datn", "exclude_from_gpa", "result_status", "grade_status",
           "notes", "entered_by", "submitted_by", "submitted_at", "finalized_by",
           "finalized_at", "amendment_count", "last_amended_by", "last_amended_at",
           "last_amendment_reason", "created_by", "updated_by", "created_at", "updated_at"
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29)`,
        [
          newGrade.id,
          newGrade.enrollmentId,
          newGrade.diemChuyenCan,
          newGrade.diemGiuaKy,
          newGrade.diemCuoiKy,
          newGrade.weightCC,
          newGrade.weightGK,
          newGrade.weightCK,
          newGrade.diemTongKet10,
          newGrade.diemThang4,
          newGrade.diemChu,
          newGrade.isDatn,
          newGrade.excludeFromGpa,
          newGrade.resultStatus,
          newGrade.gradeStatus,
          newGrade.notes,
          newGrade.enteredBy,
          newGrade.submittedBy,
          newGrade.submittedAt,
          newGrade.finalizedBy,
          newGrade.finalizedAt,
          newGrade.amendmentCount,
          newGrade.lastAmendedBy,
          newGrade.lastAmendedAt,
          newGrade.lastAmendmentReason,
          newGrade.createdBy,
          newGrade.updatedBy,
          newGrade.createdAt,
          newGrade.updatedAt,
        ]
      );

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'CREATE_GRADE',
        target: `Bảng điểm enrollment ${newGrade.enrollmentId}`,
        details: `Tạo điểm DRAFT cho ghi danh ${newGrade.enrollmentId} (TK10: ${newGrade.diemTongKet10 ?? 'chưa đủ'})`,
        entityId: newGrade.id,
        beforeJson: null,
        afterJson: newGrade,
      });

      const viewRes = await client.query(`${PG_SELECT_GRADE_VIEW_SQL} WHERE g."id" = $1 LIMIT 1`, [
        newGrade.id,
      ]);

      await client.query('COMMIT');
      return { success: true, data: mapPgRowToGradeView(viewRes.rows[0]), httpStatus: 201 };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  return withGradeJsonWriteLock(async () => {
    const enrollmentsList = getEnrollmentsSnapshotInternal();
    const sectionsList = getCourseSectionsSnapshotInternal();
    const ref = enrollmentId
      ? buildJsonRefContextForEnrollment(enrollmentId, enrollmentsList, sectionsList, memoryGrades)
      : null;

    const validation = validateCreateGrade(input, ref, actor);
    if (!validation.valid || !validation.data) {
      return mapValidationFailure(validation.errors);
    }

    const d = validation.data;
    const nowIso = new Date().toISOString();
    const newGrade: Grade = {
      id: generateGradeId(),
      enrollmentId: d.enrollmentId,
      diemChuyenCan: d.diemChuyenCan,
      diemGiuaKy: d.diemGiuaKy,
      diemCuoiKy: d.diemCuoiKy,
      weightCC: d.weightCC,
      weightGK: d.weightGK,
      weightCK: d.weightCK,
      diemTongKet10: d.derived.diemTongKet10,
      diemThang4: d.derived.diemThang4,
      diemChu: d.derived.diemChu,
      isDatn: d.isDatn,
      excludeFromGpa: d.excludeFromGpa,
      resultStatus: d.derived.resultStatus,
      gradeStatus: 'DRAFT',
      notes: d.notes,
      enteredBy: actor.userId,
      submittedBy: null,
      submittedAt: null,
      finalizedBy: null,
      finalizedAt: null,
      amendmentCount: 0,
      lastAmendedBy: null,
      lastAmendedAt: null,
      lastAmendmentReason: null,
      createdBy: actor.username,
      updatedBy: actor.username,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const prevGrades = [...memoryGrades];
    try {
      const nextGrades = [...memoryGrades, newGrade];
      saveGradesAtomically(nextGrades);
      memoryGrades = nextGrades;
    } catch (err: any) {
      memoryGrades = prevGrades;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể lưu bản ghi điểm xuống tệp JSON.',
        httpStatus: 500,
      };
    }

    await safeJsonAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'CREATE_GRADE',
      target: `Bảng điểm enrollment ${newGrade.enrollmentId}`,
      details: `Tạo điểm DRAFT cho ghi danh ${newGrade.enrollmentId} (TK10: ${newGrade.diemTongKet10 ?? 'chưa đủ'})`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'GRADE',
      entityId: newGrade.id,
      beforeJson: null,
      afterJson: newGrade,
    });

    const maps = await buildJsonGradeRefMaps(enrollmentsList);
    return { success: true, data: hydrateJsonGradeView(newGrade, maps), httpStatus: 201 };
  });
}

export async function updateGrade(
  id: string,
  input: UpdateGradeInput & Record<string, unknown>,
  actor: GradeActorContext
): Promise<GradeRepositoryResult<GradeView>> {
  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'GRADE_NOT_FOUND',
      message: 'Không tìm thấy bản ghi điểm.',
      httpStatus: 404,
    };
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const bundle = await lockPgSingleGradeBundleInTx(client, cleanId, {
        lockEnrollmentForUpdate: false,
        acquireChainAdvisoryLock: false,
      });
      if (!bundle) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'GRADE_NOT_FOUND',
          message: 'Không tìm thấy bản ghi điểm.',
          httpStatus: 404,
        };
      }

      const ref: GradeReferenceContext = {
        enrollmentId: bundle.enrollment.id,
        maSV: bundle.enrollment.maSV,
        enrollmentStatus: bundle.enrollment.enrollmentStatus,
        courseSectionId: bundle.section.id,
        sectionStatus: bundle.section.status,
        sectionLecturerId: bundle.section.lecturerId,
      };

      const validation = validateUpdateGrade(bundle.grade, input, ref, actor);
      if (!validation.valid || !validation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      const d = validation.data;
      const nowIso = new Date().toISOString();
      const updated: Grade = {
        ...bundle.grade,
        diemChuyenCan: d.diemChuyenCan,
        diemGiuaKy: d.diemGiuaKy,
        diemCuoiKy: d.diemCuoiKy,
        weightCC: d.weightCC,
        weightGK: d.weightGK,
        weightCK: d.weightCK,
        diemTongKet10: d.derived.diemTongKet10,
        diemThang4: d.derived.diemThang4,
        diemChu: d.derived.diemChu,
        isDatn: d.isDatn,
        excludeFromGpa: d.excludeFromGpa,
        resultStatus: d.derived.resultStatus,
        notes: d.notes,
        enteredBy: actor.userId,
        updatedBy: actor.username,
        updatedAt: nowIso,
      };

      await client.query(
        `UPDATE "grades"
            SET "diem_chuyen_can" = $1, "diem_giua_ky" = $2, "diem_cuoi_ky" = $3,
                "weight_cc" = $4, "weight_gk" = $5, "weight_ck" = $6,
                "diem_tong_ket_10" = $7, "diem_thang_4" = $8, "diem_chu" = $9,
                "is_datn" = $10, "exclude_from_gpa" = $11, "result_status" = $12,
                "notes" = $13, "entered_by" = $14, "updated_by" = $15, "updated_at" = $16
          WHERE "id" = $17`,
        [
          updated.diemChuyenCan,
          updated.diemGiuaKy,
          updated.diemCuoiKy,
          updated.weightCC,
          updated.weightGK,
          updated.weightCK,
          updated.diemTongKet10,
          updated.diemThang4,
          updated.diemChu,
          updated.isDatn,
          updated.excludeFromGpa,
          updated.resultStatus,
          updated.notes,
          updated.enteredBy,
          updated.updatedBy,
          updated.updatedAt,
          updated.id,
        ]
      );

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'UPDATE_GRADE',
        target: `Bảng điểm ${bundle.enrollment.maSV} (${updated.enrollmentId})`,
        details: `Cập nhật điểm DRAFT ${updated.id} (TK10: ${updated.diemTongKet10 ?? 'chưa đủ'})`,
        entityId: updated.id,
        beforeJson: bundle.grade,
        afterJson: updated,
      });

      const viewRes = await client.query(`${PG_SELECT_GRADE_VIEW_SQL} WHERE g."id" = $1 LIMIT 1`, [
        updated.id,
      ]);

      await client.query('COMMIT');
      return { success: true, data: mapPgRowToGradeView(viewRes.rows[0]), httpStatus: 200 };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  return withGradeJsonWriteLock(async () => {
    const idx = memoryGrades.findIndex((g) => g.id === cleanId);
    if (idx === -1) {
      return {
        success: false,
        errorCode: 'GRADE_NOT_FOUND',
        message: 'Không tìm thấy bản ghi điểm.',
        httpStatus: 404,
      };
    }

    const existing = memoryGrades[idx];
    const enrollmentsList = getEnrollmentsSnapshotInternal();
    const sectionsList = getCourseSectionsSnapshotInternal();
    const ref = buildJsonRefContextForEnrollment(
      existing.enrollmentId,
      enrollmentsList,
      sectionsList,
      memoryGrades
    );
    if (!ref) {
      return {
        success: false,
        errorCode: 'INVALID_REFERENCE_ENROLLMENT',
        message: 'Không tìm thấy ghi danh tham chiếu của bản ghi điểm.',
        httpStatus: 400,
      };
    }

    const validation = validateUpdateGrade(existing, input, ref, actor);
    if (!validation.valid || !validation.data) {
      return mapValidationFailure(validation.errors);
    }

    const d = validation.data;
    const nowIso = new Date().toISOString();
    const updated: Grade = {
      ...existing,
      diemChuyenCan: d.diemChuyenCan,
      diemGiuaKy: d.diemGiuaKy,
      diemCuoiKy: d.diemCuoiKy,
      weightCC: d.weightCC,
      weightGK: d.weightGK,
      weightCK: d.weightCK,
      diemTongKet10: d.derived.diemTongKet10,
      diemThang4: d.derived.diemThang4,
      diemChu: d.derived.diemChu,
      isDatn: d.isDatn,
      excludeFromGpa: d.excludeFromGpa,
      resultStatus: d.derived.resultStatus,
      notes: d.notes,
      enteredBy: actor.userId,
      updatedBy: actor.username,
      updatedAt: nowIso,
    };

    const prevGrades = [...memoryGrades];
    try {
      const nextGrades = [...memoryGrades];
      nextGrades[idx] = updated;
      saveGradesAtomically(nextGrades);
      memoryGrades = nextGrades;
    } catch (err: any) {
      memoryGrades = prevGrades;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể cập nhật bảng điểm xuống tệp JSON.',
        httpStatus: 500,
      };
    }

    await safeJsonAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'UPDATE_GRADE',
      target: `Bảng điểm ${ref.maSV} (${updated.enrollmentId})`,
      details: `Cập nhật điểm DRAFT ${updated.id} (TK10: ${updated.diemTongKet10 ?? 'chưa đủ'})`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'GRADE',
      entityId: updated.id,
      beforeJson: existing,
      afterJson: updated,
    });

    const maps = await buildJsonGradeRefMaps(enrollmentsList);
    return { success: true, data: hydrateJsonGradeView(updated, maps), httpStatus: 200 };
  });
}

export async function submitGrade(
  id: string,
  input: SubmitGradeInput | undefined,
  actor: GradeActorContext
): Promise<GradeRepositoryResult<GradeView>> {
  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'GRADE_NOT_FOUND',
      message: 'Không tìm thấy bản ghi điểm.',
      httpStatus: 404,
    };
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const bundle = await lockPgSingleGradeBundleInTx(client, cleanId, {
        lockEnrollmentForUpdate: false,
        acquireChainAdvisoryLock: false,
      });
      if (!bundle) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'GRADE_NOT_FOUND',
          message: 'Không tìm thấy bản ghi điểm.',
          httpStatus: 404,
        };
      }

      const ref: GradeReferenceContext = {
        enrollmentId: bundle.enrollment.id,
        maSV: bundle.enrollment.maSV,
        enrollmentStatus: bundle.enrollment.enrollmentStatus,
        courseSectionId: bundle.section.id,
        sectionStatus: bundle.section.status,
        sectionLecturerId: bundle.section.lecturerId,
      };

      const validation = validateSubmitGrade(bundle.grade, input, ref, actor);
      if (!validation.valid || !validation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      const d = validation.data;
      const nowIso = new Date().toISOString();
      const updated: Grade = {
        ...bundle.grade,
        diemTongKet10: d.derived.diemTongKet10,
        diemThang4: d.derived.diemThang4,
        diemChu: d.derived.diemChu,
        resultStatus: d.derived.resultStatus,
        gradeStatus: 'SUBMITTED',
        notes: d.notes,
        submittedBy: actor.userId,
        submittedAt: nowIso,
        updatedBy: actor.username,
        updatedAt: nowIso,
      };

      await client.query(
        `UPDATE "grades"
            SET "diem_tong_ket_10" = $1, "diem_thang_4" = $2, "diem_chu" = $3,
                "result_status" = $4, "grade_status" = 'SUBMITTED', "notes" = $5,
                "submitted_by" = $6, "submitted_at" = $7, "updated_by" = $8, "updated_at" = $9
          WHERE "id" = $10`,
        [
          updated.diemTongKet10,
          updated.diemThang4,
          updated.diemChu,
          updated.resultStatus,
          updated.notes,
          updated.submittedBy,
          updated.submittedAt,
          updated.updatedBy,
          updated.updatedAt,
          updated.id,
        ]
      );

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'SUBMIT_GRADE',
        target: `Bảng điểm ${bundle.enrollment.maSV} (${updated.enrollmentId})`,
        details: `Nộp bảng điểm DRAFT -> SUBMITTED (TK10: ${updated.diemTongKet10}, ${updated.diemChu})`,
        entityId: updated.id,
        beforeJson: bundle.grade,
        afterJson: updated,
      });

      const viewRes = await client.query(`${PG_SELECT_GRADE_VIEW_SQL} WHERE g."id" = $1 LIMIT 1`, [
        updated.id,
      ]);

      await client.query('COMMIT');
      return { success: true, data: mapPgRowToGradeView(viewRes.rows[0]), httpStatus: 200 };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  return withGradeJsonWriteLock(async () => {
    const idx = memoryGrades.findIndex((g) => g.id === cleanId);
    if (idx === -1) {
      return {
        success: false,
        errorCode: 'GRADE_NOT_FOUND',
        message: 'Không tìm thấy bản ghi điểm.',
        httpStatus: 404,
      };
    }

    const existing = memoryGrades[idx];
    const enrollmentsList = getEnrollmentsSnapshotInternal();
    const sectionsList = getCourseSectionsSnapshotInternal();
    const ref = buildJsonRefContextForEnrollment(
      existing.enrollmentId,
      enrollmentsList,
      sectionsList,
      memoryGrades
    );
    if (!ref) {
      return {
        success: false,
        errorCode: 'INVALID_REFERENCE_ENROLLMENT',
        message: 'Không tìm thấy ghi danh tham chiếu của bản ghi điểm.',
        httpStatus: 400,
      };
    }

    const validation = validateSubmitGrade(existing, input, ref, actor);
    if (!validation.valid || !validation.data) {
      return mapValidationFailure(validation.errors);
    }

    const d = validation.data;
    const nowIso = new Date().toISOString();
    const updated: Grade = {
      ...existing,
      diemTongKet10: d.derived.diemTongKet10,
      diemThang4: d.derived.diemThang4,
      diemChu: d.derived.diemChu,
      resultStatus: d.derived.resultStatus,
      gradeStatus: 'SUBMITTED',
      notes: d.notes,
      submittedBy: actor.userId,
      submittedAt: nowIso,
      updatedBy: actor.username,
      updatedAt: nowIso,
    };

    const prevGrades = [...memoryGrades];
    try {
      const nextGrades = [...memoryGrades];
      nextGrades[idx] = updated;
      saveGradesAtomically(nextGrades);
      memoryGrades = nextGrades;
    } catch (err: any) {
      memoryGrades = prevGrades;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể nộp bảng điểm xuống tệp JSON.',
        httpStatus: 500,
      };
    }

    await safeJsonAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'SUBMIT_GRADE',
      target: `Bảng điểm ${ref.maSV} (${updated.enrollmentId})`,
      details: `Nộp bảng điểm DRAFT -> SUBMITTED (TK10: ${updated.diemTongKet10}, ${updated.diemChu})`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'GRADE',
      entityId: updated.id,
      beforeJson: existing,
      afterJson: updated,
    });

    const maps = await buildJsonGradeRefMaps(enrollmentsList);
    return { success: true, data: hydrateJsonGradeView(updated, maps), httpStatus: 200 };
  });
}

export async function returnGradeToDraft(
  id: string,
  input: ReturnGradeToDraftInput,
  actor: GradeActorContext
): Promise<GradeRepositoryResult<GradeView>> {
  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'GRADE_NOT_FOUND',
      message: 'Không tìm thấy bản ghi điểm.',
      httpStatus: 404,
    };
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const bundle = await lockPgSingleGradeBundleInTx(client, cleanId, {
        lockEnrollmentForUpdate: false,
        acquireChainAdvisoryLock: false,
      });
      if (!bundle) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'GRADE_NOT_FOUND',
          message: 'Không tìm thấy bản ghi điểm.',
          httpStatus: 404,
        };
      }

      const ref: GradeReferenceContext = {
        enrollmentId: bundle.enrollment.id,
        maSV: bundle.enrollment.maSV,
        enrollmentStatus: bundle.enrollment.enrollmentStatus,
        courseSectionId: bundle.section.id,
        sectionStatus: bundle.section.status,
        sectionLecturerId: bundle.section.lecturerId,
      };

      const validation = validateReturnGradeToDraft(bundle.grade, input, ref, actor);
      if (!validation.valid || !validation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      const nowIso = new Date().toISOString();
      const updated: Grade = {
        ...bundle.grade,
        gradeStatus: 'DRAFT',
        submittedBy: null,
        submittedAt: null,
        updatedBy: actor.username,
        updatedAt: nowIso,
      };

      await client.query(
        `UPDATE "grades"
            SET "grade_status" = 'DRAFT',
                "submitted_by" = NULL,
                "submitted_at" = NULL,
                "updated_by" = $1,
                "updated_at" = $2
          WHERE "id" = $3`,
        [updated.updatedBy, updated.updatedAt, updated.id]
      );

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'RETURN_GRADE_TO_DRAFT',
        target: `Bảng điểm ${bundle.enrollment.maSV} (${updated.enrollmentId})`,
        details: `Trả bảng điểm SUBMITTED -> DRAFT. Lý do: ${validation.data.reason}`,
        entityId: updated.id,
        beforeJson: bundle.grade,
        afterJson: updated,
        reason: validation.data.reason,
      });

      const viewRes = await client.query(`${PG_SELECT_GRADE_VIEW_SQL} WHERE g."id" = $1 LIMIT 1`, [
        updated.id,
      ]);

      await client.query('COMMIT');
      return { success: true, data: mapPgRowToGradeView(viewRes.rows[0]), httpStatus: 200 };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  return withGradeJsonWriteLock(async () => {
    const idx = memoryGrades.findIndex((g) => g.id === cleanId);
    if (idx === -1) {
      return {
        success: false,
        errorCode: 'GRADE_NOT_FOUND',
        message: 'Không tìm thấy bản ghi điểm.',
        httpStatus: 404,
      };
    }

    const existing = memoryGrades[idx];
    const enrollmentsList = getEnrollmentsSnapshotInternal();
    const sectionsList = getCourseSectionsSnapshotInternal();
    const ref = buildJsonRefContextForEnrollment(
      existing.enrollmentId,
      enrollmentsList,
      sectionsList,
      memoryGrades
    );
    if (!ref) {
      return {
        success: false,
        errorCode: 'INVALID_REFERENCE_ENROLLMENT',
        message: 'Không tìm thấy ghi danh tham chiếu của bản ghi điểm.',
        httpStatus: 400,
      };
    }

    const validation = validateReturnGradeToDraft(existing, input, ref, actor);
    if (!validation.valid || !validation.data) {
      return mapValidationFailure(validation.errors);
    }

    const nowIso = new Date().toISOString();
    const updated: Grade = {
      ...existing,
      gradeStatus: 'DRAFT',
      submittedBy: null,
      submittedAt: null,
      updatedBy: actor.username,
      updatedAt: nowIso,
    };

    const prevGrades = [...memoryGrades];
    try {
      const nextGrades = [...memoryGrades];
      nextGrades[idx] = updated;
      saveGradesAtomically(nextGrades);
      memoryGrades = nextGrades;
    } catch (err: any) {
      memoryGrades = prevGrades;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể trả bảng điểm về DRAFT trong tệp JSON.',
        httpStatus: 500,
      };
    }

    await safeJsonAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'RETURN_GRADE_TO_DRAFT',
      target: `Bảng điểm ${ref.maSV} (${updated.enrollmentId})`,
      details: `Trả bảng điểm SUBMITTED -> DRAFT. Lý do: ${validation.data.reason}`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'GRADE',
      entityId: updated.id,
      beforeJson: existing,
      afterJson: updated,
      reason: validation.data.reason,
    });

    const maps = await buildJsonGradeRefMaps(enrollmentsList);
    return { success: true, data: hydrateJsonGradeView(updated, maps), httpStatus: 200 };
  });
}

// ============================================================================
// ATOMIC CROSS-ENTITY FINALIZATION (SINGLE & BULK ALL-OR-NOTHING)
// ============================================================================

/**
 * Atomically finalizes a single grade (ADMIN only) and synchronizes
 * `enrollments.enrollment_status` -> COMPLETED | FAILED in the same transaction.
 * Guarantees invariant: FINALIZED NEVER coexists with ENROLLED.
 */
export async function finalizeGrade(
  id: string,
  input: FinalizeGradeInput | undefined,
  actor: GradeActorContext
): Promise<GradeRepositoryResult<GradeView>> {
  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'GRADE_NOT_FOUND',
      message: 'Không tìm thấy bản ghi điểm.',
      httpStatus: 404,
    };
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const bundle = await lockPgSingleGradeBundleInTx(client, cleanId, {
        lockEnrollmentForUpdate: true,
        acquireChainAdvisoryLock: true,
      });
      if (!bundle) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'GRADE_NOT_FOUND',
          message: 'Không tìm thấy bản ghi điểm.',
          httpStatus: 404,
        };
      }

      const ref: GradeReferenceContext = {
        enrollmentId: bundle.enrollment.id,
        maSV: bundle.enrollment.maSV,
        enrollmentStatus: bundle.enrollment.enrollmentStatus,
        courseSectionId: bundle.section.id,
        sectionStatus: bundle.section.status,
        sectionLecturerId: bundle.section.lecturerId,
      };

      const validation = validateFinalizeGrade(bundle.grade, input, ref, actor);
      if (!validation.valid || !validation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      const d = validation.data;
      const nowIso = new Date().toISOString();
      const updatedGrade: Grade = {
        ...bundle.grade,
        diemTongKet10: d.derived.diemTongKet10,
        diemThang4: d.derived.diemThang4,
        diemChu: d.derived.diemChu,
        resultStatus: d.derived.resultStatus,
        gradeStatus: 'FINALIZED',
        notes: d.notes,
        finalizedBy: actor.userId,
        finalizedAt: nowIso,
        updatedBy: actor.username,
        updatedAt: nowIso,
      };

      await client.query(
        `UPDATE "grades"
            SET "diem_tong_ket_10" = $1, "diem_thang_4" = $2, "diem_chu" = $3,
                "result_status" = $4, "grade_status" = 'FINALIZED', "notes" = $5,
                "finalized_by" = $6, "finalized_at" = $7, "updated_by" = $8, "updated_at" = $9
          WHERE "id" = $10`,
        [
          updatedGrade.diemTongKet10,
          updatedGrade.diemThang4,
          updatedGrade.diemChu,
          updatedGrade.resultStatus,
          updatedGrade.notes,
          updatedGrade.finalizedBy,
          updatedGrade.finalizedAt,
          updatedGrade.updatedBy,
          updatedGrade.updatedAt,
          updatedGrade.id,
        ]
      );

      await client.query(
        `UPDATE "enrollments"
            SET "enrollment_status" = $1,
                "completed_at" = $2,
                "updated_by" = $3,
                "updated_at" = $4
          WHERE "id" = $5`,
        [d.targetEnrollmentStatus, nowIso, actor.userId, nowIso, bundle.enrollment.id]
      );

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'FINALIZE_GRADE',
        target: `Bảng điểm ${bundle.enrollment.maSV} (${updatedGrade.enrollmentId})`,
        details: `Chốt điểm FINALIZED (TK10: ${updatedGrade.diemTongKet10}, ${updatedGrade.diemChu}) và đồng bộ enrollment -> ${d.targetEnrollmentStatus}`,
        entityId: updatedGrade.id,
        beforeJson: { grade: bundle.grade, enrollmentStatus: bundle.enrollment.enrollmentStatus },
        afterJson: { grade: updatedGrade, enrollmentStatus: d.targetEnrollmentStatus },
      });

      const viewRes = await client.query(`${PG_SELECT_GRADE_VIEW_SQL} WHERE g."id" = $1 LIMIT 1`, [
        updatedGrade.id,
      ]);

      await client.query('COMMIT');
      return { success: true, data: mapPgRowToGradeView(viewRes.rows[0]), httpStatus: 200 };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  // JSON Fallback: strictly nested 1-way lock (gradeQueue -> enrollmentQueue) + Two-Phase Compensating Rollback
  return withGradeJsonWriteLock(() =>
    runInsideEnrollmentJsonWriteLock(async (enrTx) => {
      const idx = memoryGrades.findIndex((g) => g.id === cleanId);
      if (idx === -1) {
        return {
          success: false,
          errorCode: 'GRADE_NOT_FOUND',
          message: 'Không tìm thấy bản ghi điểm.',
          httpStatus: 404,
        };
      }

      const prevGrades = [...memoryGrades];
      const prevEnrollments = enrTx.snapshot();
      const sectionsList = getCourseSectionsSnapshotInternal();
      const existing = prevGrades[idx];
      const enrIdx = prevEnrollments.findIndex((e) => e.id === existing.enrollmentId);
      const ref = buildJsonRefContextForEnrollment(
        existing.enrollmentId,
        prevEnrollments,
        sectionsList,
        prevGrades
      );
      if (!ref || enrIdx === -1) {
        return {
          success: false,
          errorCode: 'INVALID_REFERENCE_ENROLLMENT',
          message: 'Không tìm thấy ghi danh tham chiếu của bản ghi điểm.',
          httpStatus: 400,
        };
      }

      const validation = validateFinalizeGrade(existing, input, ref, actor);
      if (!validation.valid || !validation.data) {
        return mapValidationFailure(validation.errors);
      }

      const d = validation.data;
      const nowIso = new Date().toISOString();
      const updatedGrade: Grade = {
        ...existing,
        diemTongKet10: d.derived.diemTongKet10,
        diemThang4: d.derived.diemThang4,
        diemChu: d.derived.diemChu,
        resultStatus: d.derived.resultStatus,
        gradeStatus: 'FINALIZED',
        notes: d.notes,
        finalizedBy: actor.userId,
        finalizedAt: nowIso,
        updatedBy: actor.username,
        updatedAt: nowIso,
      };
      const updatedEnrollment: Enrollment = {
        ...prevEnrollments[enrIdx],
        enrollmentStatus: d.targetEnrollmentStatus,
        completedAt: nowIso,
        updatedBy: actor.userId,
        updatedAt: nowIso,
      };

      const nextGrades = [...prevGrades];
      nextGrades[idx] = updatedGrade;
      const nextEnrollments = [...prevEnrollments];
      nextEnrollments[enrIdx] = updatedEnrollment;

      let wroteGrades = false;
      try {
        saveGradesAtomically(nextGrades);
        wroteGrades = true;
        enrTx.commit(nextEnrollments);
        memoryGrades = nextGrades;
      } catch (err: any) {
        memoryGrades = prevGrades;
        if (wroteGrades) {
          try {
            saveGradesAtomically(prevGrades);
          } catch {
            // best-effort compensating rollback
          }
        }
        try {
          enrTx.restore(prevEnrollments);
        } catch {
          // best-effort restore
        }
        return {
          success: false,
          errorCode: 'STORAGE_PERSISTENCE_ERROR',
          message: err?.message || 'Lỗi ghi đồng bộ điểm và ghi danh xuống tệp JSON.',
          httpStatus: 500,
        };
      }

      await safeJsonAuditLog({
        user: actor.username,
        role: actor.role,
        action: 'FINALIZE_GRADE',
        target: `Bảng điểm ${ref.maSV} (${updatedGrade.enrollmentId})`,
        details: `Chốt điểm FINALIZED (TK10: ${updatedGrade.diemTongKet10}, ${updatedGrade.diemChu}) và đồng bộ enrollment -> ${d.targetEnrollmentStatus}`,
        ip: actor.ip,
        actorUserId: actor.userId,
        entityType: 'GRADE',
        entityId: updatedGrade.id,
        beforeJson: { grade: existing, enrollmentStatus: prevEnrollments[enrIdx].enrollmentStatus },
        afterJson: { grade: updatedGrade, enrollmentStatus: d.targetEnrollmentStatus },
      });

      const maps = await buildJsonGradeRefMaps(nextEnrollments);
      return { success: true, data: hydrateJsonGradeView(updatedGrade, maps), httpStatus: 200 };
    })
  );
}

/**
 * All-or-Nothing Bulk Finalize for all eligible grades in a course section (ADMIN only).
 * 99 valid + 1 invalid => 100% rollback across both grades and enrollments.
 */
export async function bulkFinalizeSectionGrades(
  input: BulkFinalizeSectionGradesInput,
  actor: GradeActorContext
): Promise<GradeRepositoryResult<GradeView[]>> {
  const courseSectionId =
    typeof input?.courseSectionId === 'string' ? input.courseSectionId.trim() : '';
  if (!courseSectionId) {
    return {
      success: false,
      errorCode: 'MISSING_REQUIRED_FIELD',
      message: 'Mã lớp học phần (courseSectionId) là bắt buộc.',
      httpStatus: 400,
    };
  }

  const requestedEnrIds = Array.isArray(input.enrollmentIds)
    ? Array.from(new Set(input.enrollmentIds.map((x) => String(x || '').trim()).filter(Boolean)))
    : null;

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Level 1: Lock course_section FOR SHARE
      const secRes = await client.query(
        `SELECT "id", "ma_mh", "status", "lecturer_id"
           FROM "course_sections"
          WHERE "id" = $1
            FOR SHARE`,
        [courseSectionId]
      );
      if (secRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'SECTION_NOT_ELIGIBLE_FOR_GRADE',
          message: `Không tìm thấy lớp học phần "${courseSectionId}".`,
          httpStatus: 404,
        };
      }
      const sec = secRes.rows[0];

      // Discover candidate enrollments in deterministic order (ma_sv ASC, id ASC)
      const discoverRes = requestedEnrIds
        ? await client.query(
            `SELECT e."id", e."ma_sv"
               FROM "enrollments" e
              WHERE e."course_section_id" = $1
                AND e."id" = ANY($2::text[])
              ORDER BY e."ma_sv" ASC, e."id" ASC`,
            [courseSectionId, requestedEnrIds]
          )
        : await client.query(
            `SELECT e."id", e."ma_sv"
               FROM "enrollments" e
               INNER JOIN "grades" g ON g."enrollment_id" = e."id"
              WHERE e."course_section_id" = $1
                AND g."grade_status" <> 'FINALIZED'
              ORDER BY e."ma_sv" ASC, e."id" ASC`,
            [courseSectionId]
          );

      if (requestedEnrIds && discoverRes.rows.length !== requestedEnrIds.length) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'INVALID_REFERENCE_ENROLLMENT',
          message: 'Một hoặc nhiều enrollmentId không thuộc lớp học phần này.',
          httpStatus: 400,
        };
      }

      const targetEnrIds = discoverRes.rows.map((r: any) => r.id as string);
      const targetStudentCodes = discoverRes.rows.map((r: any) => r.ma_sv as string);

      if (targetEnrIds.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'MISSING_REQUIRED_FIELD',
          message: 'Không có bản ghi điểm nào đang chờ chốt trong lớp học phần này.',
          httpStatus: 400,
        };
      }

      // Level 2: Acquire chain advisory locks in maSV ASC order
      await acquirePgEnrollmentChainAdvisoryLocksInTx(client, targetStudentCodes, sec.ma_mh);

      // Level 3: Lock enrollments FOR UPDATE in maSV ASC, id ASC order
      const enrLockRes = await client.query(
        `SELECT "id", "course_section_id", "ma_sv", "enrollment_status"
           FROM "enrollments"
          WHERE "id" = ANY($1::text[])
          ORDER BY "ma_sv" ASC, "id" ASC
            FOR UPDATE`,
        [targetEnrIds]
      );

      // Level 4: Lock grades FOR UPDATE in enrollment_id ASC order
      const grdLockRes = await client.query(
        `SELECT *
           FROM "grades"
          WHERE "enrollment_id" = ANY($1::text[])
          ORDER BY "enrollment_id" ASC
            FOR UPDATE`,
        [targetEnrIds]
      );

      const gradesByEnrId = new Map<string, Grade>();
      for (const row of grdLockRes.rows) {
        const g = mapPgRowToGrade(row);
        gradesByEnrId.set(g.enrollmentId, g);
      }

      const candidates: BulkFinalizeGradeCandidate[] = [];
      for (const enrRow of enrLockRes.rows) {
        const g = gradesByEnrId.get(enrRow.id);
        if (!g) {
          await client.query('ROLLBACK');
          return {
            success: false,
            errorCode: 'INCOMPLETE_GRADE_COMPONENTS',
            message: `[${enrRow.ma_sv}] Sinh viên chưa có bản ghi điểm để chốt.`,
            httpStatus: 400,
          };
        }
        candidates.push({
          grade: g,
          ref: {
            enrollmentId: enrRow.id,
            maSV: enrRow.ma_sv,
            enrollmentStatus: enrRow.enrollment_status,
            courseSectionId: sec.id,
            sectionStatus: sec.status,
            sectionLecturerId: sec.lecturer_id ?? null,
          },
        });
      }

      const validation = validateBulkFinalizeSectionGrades(
        sec.status,
        candidates,
        input.notes,
        actor
      );
      if (!validation.valid || !validation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      const nowIso = new Date().toISOString();
      const plan = validation.data;
      let passedCount = 0;
      let failedCount = 0;

      for (const item of plan.items) {
        if (item.derived.resultStatus === 'PASSED') passedCount++;
        else failedCount++;

        await client.query(
          `UPDATE "grades"
              SET "diem_tong_ket_10" = $1, "diem_thang_4" = $2, "diem_chu" = $3,
                  "result_status" = $4, "grade_status" = 'FINALIZED',
                  "notes" = COALESCE($5, "notes"),
                  "finalized_by" = $6, "finalized_at" = $7,
                  "updated_by" = $8, "updated_at" = $9
            WHERE "id" = $10`,
          [
            item.derived.diemTongKet10,
            item.derived.diemThang4,
            item.derived.diemChu,
            item.derived.resultStatus,
            plan.notes,
            actor.userId,
            nowIso,
            actor.username,
            nowIso,
            item.gradeId,
          ]
        );

        await client.query(
          `UPDATE "enrollments"
              SET "enrollment_status" = $1,
                  "completed_at" = $2,
                  "updated_by" = $3,
                  "updated_at" = $4
            WHERE "id" = $5`,
          [item.targetEnrollmentStatus, nowIso, actor.userId, nowIso, item.enrollmentId]
        );
      }

      const finalizedGradeIds = plan.items.map((i) => i.gradeId);
      await insertPgAuditLogInTx(client, {
        actor,
        action: 'BULK_FINALIZE_GRADES',
        target: `Chốt điểm hàng loạt lớp học phần ${courseSectionId} (${plan.items.length} SV)`,
        details: `Chốt điểm toàn bộ ${plan.items.length} sinh viên (Đạt: ${passedCount}, Không đạt: ${failedCount})`,
        entityId: courseSectionId,
        beforeJson: { courseSectionId, count: plan.items.length, gradeIds: finalizedGradeIds },
        afterJson: {
          courseSectionId,
          count: plan.items.length,
          passedCount,
          failedCount,
          items: plan.items.map((i) => ({
            gradeId: i.gradeId,
            enrollmentId: i.enrollmentId,
            resultStatus: i.derived.resultStatus,
            enrollmentStatus: i.targetEnrollmentStatus,
          })),
        },
      });

      const viewRes = await client.query(
        `${PG_SELECT_GRADE_VIEW_SQL} WHERE g."id" = ANY($1::text[]) ORDER BY e."ma_sv" ASC`,
        [finalizedGradeIds]
      );

      await client.query('COMMIT');
      return { success: true, data: viewRes.rows.map(mapPgRowToGradeView), httpStatus: 200 };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  // JSON Fallback: All-or-Nothing under nested lock + Two-Phase Compensating Rollback
  return withGradeJsonWriteLock(() =>
    runInsideEnrollmentJsonWriteLock(async (enrTx) => {
      const prevGrades = [...memoryGrades];
      const prevEnrollments = enrTx.snapshot();
      const sectionsList = getCourseSectionsSnapshotInternal();

      const sec = sectionsList.find((s) => s.id === courseSectionId);
      if (!sec) {
        return {
          success: false,
          errorCode: 'SECTION_NOT_ELIGIBLE_FOR_GRADE',
          message: `Không tìm thấy lớp học phần "${courseSectionId}".`,
          httpStatus: 404,
        };
      }

      const gradesByEnrId = new Map<string, Grade>();
      for (const g of prevGrades) gradesByEnrId.set(g.enrollmentId, g);

      const sectionEnrollments = prevEnrollments
        .filter((e) => e.courseSectionId === courseSectionId)
        .sort((a, b) => a.maSV.localeCompare(b.maSV) || a.id.localeCompare(b.id));

      let targetEnrollments: Enrollment[];
      if (requestedEnrIds) {
        const reqSet = new Set(requestedEnrIds);
        targetEnrollments = sectionEnrollments.filter((e) => reqSet.has(e.id));
        if (targetEnrollments.length !== requestedEnrIds.length) {
          return {
            success: false,
            errorCode: 'INVALID_REFERENCE_ENROLLMENT',
            message: 'Một hoặc nhiều enrollmentId không thuộc lớp học phần này.',
            httpStatus: 400,
          };
        }
      } else {
        targetEnrollments = sectionEnrollments.filter((e) => {
          const g = gradesByEnrId.get(e.id);
          return Boolean(g && g.gradeStatus !== 'FINALIZED');
        });
      }

      const candidates: BulkFinalizeGradeCandidate[] = [];
      for (const enr of targetEnrollments) {
        const g = gradesByEnrId.get(enr.id);
        if (!g) {
          return {
            success: false,
            errorCode: 'INCOMPLETE_GRADE_COMPONENTS',
            message: `[${enr.maSV}] Sinh viên chưa có bản ghi điểm để chốt.`,
            httpStatus: 400,
          };
        }
        candidates.push({
          grade: g,
          ref: {
            enrollmentId: enr.id,
            maSV: enr.maSV,
            enrollmentStatus: enr.enrollmentStatus,
            courseSectionId: sec.id,
            sectionStatus: sec.status,
            sectionLecturerId: sec.lecturerId,
          },
        });
      }

      const validation = validateBulkFinalizeSectionGrades(
        sec.status,
        candidates,
        input.notes,
        actor
      );
      if (!validation.valid || !validation.data) {
        return mapValidationFailure(validation.errors);
      }

      const nowIso = new Date().toISOString();
      const plan = validation.data;
      const planByGradeId = new Map(plan.items.map((item) => [item.gradeId, item]));
      const planByEnrId = new Map(plan.items.map((item) => [item.enrollmentId, item]));

      let passedCount = 0;
      let failedCount = 0;
      for (const item of plan.items) {
        if (item.derived.resultStatus === 'PASSED') passedCount++;
        else failedCount++;
      }

      const nextGrades = prevGrades.map((g) => {
        const item = planByGradeId.get(g.id);
        if (!item) return g;
        return {
          ...g,
          diemTongKet10: item.derived.diemTongKet10,
          diemThang4: item.derived.diemThang4,
          diemChu: item.derived.diemChu,
          resultStatus: item.derived.resultStatus,
          gradeStatus: 'FINALIZED' as const,
          notes: plan.notes ?? g.notes,
          finalizedBy: actor.userId,
          finalizedAt: nowIso,
          updatedBy: actor.username,
          updatedAt: nowIso,
        };
      });

      const nextEnrollments = prevEnrollments.map((e) => {
        const item = planByEnrId.get(e.id);
        if (!item) return e;
        return {
          ...e,
          enrollmentStatus: item.targetEnrollmentStatus,
          completedAt: nowIso,
          updatedBy: actor.userId,
          updatedAt: nowIso,
        };
      });

      let wroteGrades = false;
      try {
        saveGradesAtomically(nextGrades);
        wroteGrades = true;
        enrTx.commit(nextEnrollments);
        memoryGrades = nextGrades;
      } catch (err: any) {
        memoryGrades = prevGrades;
        if (wroteGrades) {
          try {
            saveGradesAtomically(prevGrades);
          } catch {
            // best-effort compensating rollback
          }
        }
        try {
          enrTx.restore(prevEnrollments);
        } catch {
          // best-effort restore
        }
        return {
          success: false,
          errorCode: 'STORAGE_PERSISTENCE_ERROR',
          message: err?.message || 'Lỗi chốt điểm hàng loạt xuống tệp JSON.',
          httpStatus: 500,
        };
      }

      const finalizedGradeIds = plan.items.map((i) => i.gradeId);
      await safeJsonAuditLog({
        user: actor.username,
        role: actor.role,
        action: 'BULK_FINALIZE_GRADES',
        target: `Chốt điểm hàng loạt lớp học phần ${courseSectionId} (${plan.items.length} SV)`,
        details: `Chốt điểm toàn bộ ${plan.items.length} sinh viên (Đạt: ${passedCount}, Không đạt: ${failedCount})`,
        ip: actor.ip,
        actorUserId: actor.userId,
        entityType: 'GRADE',
        entityId: courseSectionId,
        beforeJson: { courseSectionId, count: plan.items.length, gradeIds: finalizedGradeIds },
        afterJson: {
          courseSectionId,
          count: plan.items.length,
          passedCount,
          failedCount,
          items: plan.items.map((i) => ({
            gradeId: i.gradeId,
            enrollmentId: i.enrollmentId,
            resultStatus: i.derived.resultStatus,
            enrollmentStatus: i.targetEnrollmentStatus,
          })),
        },
      });

      const maps = await buildJsonGradeRefMaps(nextEnrollments);
      const idSet = new Set(finalizedGradeIds);
      const views = nextGrades
        .filter((g) => idSet.has(g.id))
        .map((g) => hydrateJsonGradeView(g, maps))
        .sort((a, b) => (a.maSV || '').localeCompare(b.maSV || ''));

      return { success: true, data: views, httpStatus: 200 };
    })
  );
}

// ============================================================================
// ADMIN-ONLY AMEND & REOPEN (Decision #3 + Recommendations #2, #3, #4)
// ============================================================================

/**
 * ADMIN-only AMEND on a FINALIZED grade:
 * - Mandatory reason & full audit diff.
 * - Blocked with 409 GRADE_HAS_SUBSEQUENT_ATTEMPT if any RETAKE/IMPROVE enrollment exists (checked AFTER lock).
 * - Preserves submittedBy & submittedAt unchanged (Recommendation #3).
 * - Synchronizes enrollments.enrollment_status (COMPLETED <-> FAILED) atomically.
 */
export async function amendGrade(
  id: string,
  input: AmendGradeInput & Record<string, unknown>,
  actor: GradeActorContext
): Promise<GradeRepositoryResult<GradeView>> {
  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'GRADE_NOT_FOUND',
      message: 'Không tìm thấy bản ghi điểm.',
      httpStatus: 404,
    };
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const bundle = await lockPgSingleGradeBundleInTx(client, cleanId, {
        lockEnrollmentForUpdate: true,
        acquireChainAdvisoryLock: true,
      });
      if (!bundle) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'GRADE_NOT_FOUND',
          message: 'Không tìm thấy bản ghi điểm.',
          httpStatus: 404,
        };
      }

      const ref: GradeReferenceContext = {
        enrollmentId: bundle.enrollment.id,
        maSV: bundle.enrollment.maSV,
        enrollmentStatus: bundle.enrollment.enrollmentStatus,
        courseSectionId: bundle.section.id,
        sectionStatus: bundle.section.status,
        sectionLecturerId: bundle.section.lecturerId,
        hasSubsequentEnrollment: bundle.hasSubsequentEnrollment,
      };

      const validation = validateAmendGrade(bundle.grade, input, ref, actor);
      if (!validation.valid || !validation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      const d = validation.data;
      const nowIso = new Date().toISOString();
      // Recommendation #3: preserve submittedBy & submittedAt untouched
      const updatedGrade: Grade = {
        ...bundle.grade,
        diemChuyenCan: d.diemChuyenCan,
        diemGiuaKy: d.diemGiuaKy,
        diemCuoiKy: d.diemCuoiKy,
        weightCC: d.weightCC,
        weightGK: d.weightGK,
        weightCK: d.weightCK,
        diemTongKet10: d.derived.diemTongKet10,
        diemThang4: d.derived.diemThang4,
        diemChu: d.derived.diemChu,
        isDatn: d.isDatn,
        excludeFromGpa: d.excludeFromGpa,
        resultStatus: d.derived.resultStatus,
        gradeStatus: 'FINALIZED',
        notes: d.notes,
        amendmentCount: bundle.grade.amendmentCount + 1,
        lastAmendedBy: actor.userId,
        lastAmendedAt: nowIso,
        lastAmendmentReason: d.reason,
        updatedBy: actor.username,
        updatedAt: nowIso,
      };

      await client.query(
        `UPDATE "grades"
            SET "diem_chuyen_can" = $1, "diem_giua_ky" = $2, "diem_cuoi_ky" = $3,
                "weight_cc" = $4, "weight_gk" = $5, "weight_ck" = $6,
                "diem_tong_ket_10" = $7, "diem_thang_4" = $8, "diem_chu" = $9,
                "is_datn" = $10, "exclude_from_gpa" = $11, "result_status" = $12,
                "notes" = $13, "amendment_count" = $14, "last_amended_by" = $15,
                "last_amended_at" = $16, "last_amendment_reason" = $17,
                "updated_by" = $18, "updated_at" = $19
          WHERE "id" = $20`,
        [
          updatedGrade.diemChuyenCan,
          updatedGrade.diemGiuaKy,
          updatedGrade.diemCuoiKy,
          updatedGrade.weightCC,
          updatedGrade.weightGK,
          updatedGrade.weightCK,
          updatedGrade.diemTongKet10,
          updatedGrade.diemThang4,
          updatedGrade.diemChu,
          updatedGrade.isDatn,
          updatedGrade.excludeFromGpa,
          updatedGrade.resultStatus,
          updatedGrade.notes,
          updatedGrade.amendmentCount,
          updatedGrade.lastAmendedBy,
          updatedGrade.lastAmendedAt,
          updatedGrade.lastAmendmentReason,
          updatedGrade.updatedBy,
          updatedGrade.updatedAt,
          updatedGrade.id,
        ]
      );

      if (d.targetEnrollmentStatus !== bundle.enrollment.enrollmentStatus) {
        await client.query(
          `UPDATE "enrollments"
              SET "enrollment_status" = $1,
                  "completed_at" = COALESCE("completed_at", $2),
                  "updated_by" = $3,
                  "updated_at" = $4
            WHERE "id" = $5`,
          [d.targetEnrollmentStatus, nowIso, actor.userId, nowIso, bundle.enrollment.id]
        );
      }

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'AMEND_GRADE',
        target: `Bảng điểm ${bundle.enrollment.maSV} (${updatedGrade.enrollmentId})`,
        details: `Đính chính (AMEND #${updatedGrade.amendmentCount}) điểm FINALIZED -> TK10: ${updatedGrade.diemTongKet10} (${d.targetEnrollmentStatus}). Lý do: ${d.reason}`,
        entityId: updatedGrade.id,
        beforeJson: { grade: bundle.grade, enrollmentStatus: bundle.enrollment.enrollmentStatus },
        afterJson: { grade: updatedGrade, enrollmentStatus: d.targetEnrollmentStatus },
        reason: d.reason,
      });

      const viewRes = await client.query(`${PG_SELECT_GRADE_VIEW_SQL} WHERE g."id" = $1 LIMIT 1`, [
        updatedGrade.id,
      ]);

      await client.query('COMMIT');
      return { success: true, data: mapPgRowToGradeView(viewRes.rows[0]), httpStatus: 200 };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  return withGradeJsonWriteLock(() =>
    runInsideEnrollmentJsonWriteLock(async (enrTx) => {
      const idx = memoryGrades.findIndex((g) => g.id === cleanId);
      if (idx === -1) {
        return {
          success: false,
          errorCode: 'GRADE_NOT_FOUND',
          message: 'Không tìm thấy bản ghi điểm.',
          httpStatus: 404,
        };
      }

      const prevGrades = [...memoryGrades];
      const prevEnrollments = enrTx.snapshot();
      const sectionsList = getCourseSectionsSnapshotInternal();
      const existing = prevGrades[idx];
      const enrIdx = prevEnrollments.findIndex((e) => e.id === existing.enrollmentId);
      const ref = buildJsonRefContextForEnrollment(
        existing.enrollmentId,
        prevEnrollments,
        sectionsList,
        prevGrades
      );
      if (!ref || enrIdx === -1) {
        return {
          success: false,
          errorCode: 'INVALID_REFERENCE_ENROLLMENT',
          message: 'Không tìm thấy ghi danh tham chiếu của bản ghi điểm.',
          httpStatus: 400,
        };
      }

      const validation = validateAmendGrade(existing, input, ref, actor);
      if (!validation.valid || !validation.data) {
        return mapValidationFailure(validation.errors);
      }

      const d = validation.data;
      const nowIso = new Date().toISOString();
      // Recommendation #3: preserve submittedBy & submittedAt untouched
      const updatedGrade: Grade = {
        ...existing,
        diemChuyenCan: d.diemChuyenCan,
        diemGiuaKy: d.diemGiuaKy,
        diemCuoiKy: d.diemCuoiKy,
        weightCC: d.weightCC,
        weightGK: d.weightGK,
        weightCK: d.weightCK,
        diemTongKet10: d.derived.diemTongKet10,
        diemThang4: d.derived.diemThang4,
        diemChu: d.derived.diemChu,
        isDatn: d.isDatn,
        excludeFromGpa: d.excludeFromGpa,
        resultStatus: d.derived.resultStatus,
        gradeStatus: 'FINALIZED',
        notes: d.notes,
        amendmentCount: existing.amendmentCount + 1,
        lastAmendedBy: actor.userId,
        lastAmendedAt: nowIso,
        lastAmendmentReason: d.reason,
        updatedBy: actor.username,
        updatedAt: nowIso,
      };

      const nextGrades = [...prevGrades];
      nextGrades[idx] = updatedGrade;

      const nextEnrollments = [...prevEnrollments];
      const enrollmentChanged = d.targetEnrollmentStatus !== prevEnrollments[enrIdx].enrollmentStatus;
      if (enrollmentChanged) {
        nextEnrollments[enrIdx] = {
          ...prevEnrollments[enrIdx],
          enrollmentStatus: d.targetEnrollmentStatus,
          completedAt: prevEnrollments[enrIdx].completedAt || nowIso,
          updatedBy: actor.userId,
          updatedAt: nowIso,
        };
      }

      let wroteGrades = false;
      try {
        saveGradesAtomically(nextGrades);
        wroteGrades = true;
        if (enrollmentChanged) {
          enrTx.commit(nextEnrollments);
        }
        memoryGrades = nextGrades;
      } catch (err: any) {
        memoryGrades = prevGrades;
        if (wroteGrades) {
          try {
            saveGradesAtomically(prevGrades);
          } catch {
            // best-effort rollback
          }
        }
        if (enrollmentChanged) {
          try {
            enrTx.restore(prevEnrollments);
          } catch {
            // best-effort restore
          }
        }
        return {
          success: false,
          errorCode: 'STORAGE_PERSISTENCE_ERROR',
          message: err?.message || 'Lỗi đính chính bảng điểm xuống tệp JSON.',
          httpStatus: 500,
        };
      }

      await safeJsonAuditLog({
        user: actor.username,
        role: actor.role,
        action: 'AMEND_GRADE',
        target: `Bảng điểm ${ref.maSV} (${updatedGrade.enrollmentId})`,
        details: `Đính chính (AMEND #${updatedGrade.amendmentCount}) điểm FINALIZED -> TK10: ${updatedGrade.diemTongKet10} (${d.targetEnrollmentStatus}). Lý do: ${d.reason}`,
        ip: actor.ip,
        actorUserId: actor.userId,
        entityType: 'GRADE',
        entityId: updatedGrade.id,
        beforeJson: { grade: existing, enrollmentStatus: prevEnrollments[enrIdx].enrollmentStatus },
        afterJson: { grade: updatedGrade, enrollmentStatus: d.targetEnrollmentStatus },
        reason: d.reason,
      });

      const maps = await buildJsonGradeRefMaps(nextEnrollments);
      return { success: true, data: hydrateJsonGradeView(updatedGrade, maps), httpStatus: 200 };
    })
  );
}

/**
 * ADMIN-only REOPEN from FINALIZED -> DRAFT:
 * - Mandatory reason & full audit diff.
 * - Blocked with 409 GRADE_HAS_SUBSEQUENT_ATTEMPT if any RETAKE/IMPROVE enrollment exists (checked AFTER lock).
 * - Recommendation #2: clears submittedBy, submittedAt, finalizedBy, finalizedAt.
 * - Recommendation #4: sets resultStatus = 'PENDING' while PRESERVING diemTongKet10, diemThang4, diemChu
 *   as lecturer reference (GPA Engine ignores DRAFT + PENDING).
 * - Architectural Decision: Internal-only reversion of enrollments COMPLETED|FAILED -> ENROLLED (completed_at = NULL).
 */
export async function reopenGrade(
  id: string,
  input: ReopenGradeInput,
  actor: GradeActorContext
): Promise<GradeRepositoryResult<GradeView>> {
  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'GRADE_NOT_FOUND',
      message: 'Không tìm thấy bản ghi điểm.',
      httpStatus: 404,
    };
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const bundle = await lockPgSingleGradeBundleInTx(client, cleanId, {
        lockEnrollmentForUpdate: true,
        acquireChainAdvisoryLock: true,
      });
      if (!bundle) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'GRADE_NOT_FOUND',
          message: 'Không tìm thấy bản ghi điểm.',
          httpStatus: 404,
        };
      }

      const ref: GradeReferenceContext = {
        enrollmentId: bundle.enrollment.id,
        maSV: bundle.enrollment.maSV,
        enrollmentStatus: bundle.enrollment.enrollmentStatus,
        courseSectionId: bundle.section.id,
        sectionStatus: bundle.section.status,
        sectionLecturerId: bundle.section.lecturerId,
        hasSubsequentEnrollment: bundle.hasSubsequentEnrollment,
      };

      const validation = validateReopenGrade(bundle.grade, input, ref, actor);
      if (!validation.valid || !validation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      const d = validation.data;
      const nowIso = new Date().toISOString();
      // Rec #2 (clear submitted/finalized) + Rec #4 (resultStatus='PENDING', keep tk10/t4/chu)
      const updatedGrade: Grade = {
        ...bundle.grade,
        gradeStatus: 'DRAFT',
        resultStatus: 'PENDING',
        submittedBy: null,
        submittedAt: null,
        finalizedBy: null,
        finalizedAt: null,
        amendmentCount: bundle.grade.amendmentCount + 1,
        lastAmendedBy: actor.userId,
        lastAmendedAt: nowIso,
        lastAmendmentReason: d.reason,
        updatedBy: actor.username,
        updatedAt: nowIso,
      };

      await client.query(
        `UPDATE "grades"
            SET "grade_status" = 'DRAFT',
                "result_status" = 'PENDING',
                "submitted_by" = NULL,
                "submitted_at" = NULL,
                "finalized_by" = NULL,
                "finalized_at" = NULL,
                "amendment_count" = $1,
                "last_amended_by" = $2,
                "last_amended_at" = $3,
                "last_amendment_reason" = $4,
                "updated_by" = $5,
                "updated_at" = $6
          WHERE "id" = $7`,
        [
          updatedGrade.amendmentCount,
          updatedGrade.lastAmendedBy,
          updatedGrade.lastAmendedAt,
          updatedGrade.lastAmendmentReason,
          updatedGrade.updatedBy,
          updatedGrade.updatedAt,
          updatedGrade.id,
        ]
      );

      // Internal-only enrollment reversion: COMPLETED|FAILED -> ENROLLED, completed_at = NULL
      await client.query(
        `UPDATE "enrollments"
            SET "enrollment_status" = 'ENROLLED',
                "completed_at" = NULL,
                "updated_by" = $1,
                "updated_at" = $2
          WHERE "id" = $3`,
        [actor.userId, nowIso, bundle.enrollment.id]
      );

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'REOPEN_GRADE',
        target: `Bảng điểm ${bundle.enrollment.maSV} (${updatedGrade.enrollmentId})`,
        details: `Mở lại (REOPEN #${updatedGrade.amendmentCount}) FINALIZED -> DRAFT và hoàn enrollment ${bundle.enrollment.enrollmentStatus} -> ENROLLED. Lý do: ${d.reason}`,
        entityId: updatedGrade.id,
        beforeJson: { grade: bundle.grade, enrollmentStatus: bundle.enrollment.enrollmentStatus },
        afterJson: { grade: updatedGrade, enrollmentStatus: 'ENROLLED' },
        reason: d.reason,
      });

      const viewRes = await client.query(`${PG_SELECT_GRADE_VIEW_SQL} WHERE g."id" = $1 LIMIT 1`, [
        updatedGrade.id,
      ]);

      await client.query('COMMIT');
      return { success: true, data: mapPgRowToGradeView(viewRes.rows[0]), httpStatus: 200 };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  return withGradeJsonWriteLock(() =>
    runInsideEnrollmentJsonWriteLock(async (enrTx) => {
      const idx = memoryGrades.findIndex((g) => g.id === cleanId);
      if (idx === -1) {
        return {
          success: false,
          errorCode: 'GRADE_NOT_FOUND',
          message: 'Không tìm thấy bản ghi điểm.',
          httpStatus: 404,
        };
      }

      const prevGrades = [...memoryGrades];
      const prevEnrollments = enrTx.snapshot();
      const sectionsList = getCourseSectionsSnapshotInternal();
      const existing = prevGrades[idx];
      const enrIdx = prevEnrollments.findIndex((e) => e.id === existing.enrollmentId);
      const ref = buildJsonRefContextForEnrollment(
        existing.enrollmentId,
        prevEnrollments,
        sectionsList,
        prevGrades
      );
      if (!ref || enrIdx === -1) {
        return {
          success: false,
          errorCode: 'INVALID_REFERENCE_ENROLLMENT',
          message: 'Không tìm thấy ghi danh tham chiếu của bản ghi điểm.',
          httpStatus: 400,
        };
      }

      const validation = validateReopenGrade(existing, input, ref, actor);
      if (!validation.valid || !validation.data) {
        return mapValidationFailure(validation.errors);
      }

      const d = validation.data;
      const nowIso = new Date().toISOString();
      // Rec #2 (clear submitted/finalized) + Rec #4 (resultStatus='PENDING', keep tk10/t4/chu)
      const updatedGrade: Grade = {
        ...existing,
        gradeStatus: 'DRAFT',
        resultStatus: 'PENDING',
        submittedBy: null,
        submittedAt: null,
        finalizedBy: null,
        finalizedAt: null,
        amendmentCount: existing.amendmentCount + 1,
        lastAmendedBy: actor.userId,
        lastAmendedAt: nowIso,
        lastAmendmentReason: d.reason,
        updatedBy: actor.username,
        updatedAt: nowIso,
      };

      const updatedEnrollment: Enrollment = {
        ...prevEnrollments[enrIdx],
        enrollmentStatus: 'ENROLLED',
        completedAt: null,
        updatedBy: actor.userId,
        updatedAt: nowIso,
      };

      const nextGrades = [...prevGrades];
      nextGrades[idx] = updatedGrade;
      const nextEnrollments = [...prevEnrollments];
      nextEnrollments[enrIdx] = updatedEnrollment;

      let wroteGrades = false;
      try {
        saveGradesAtomically(nextGrades);
        wroteGrades = true;
        enrTx.commit(nextEnrollments);
        memoryGrades = nextGrades;
      } catch (err: any) {
        memoryGrades = prevGrades;
        if (wroteGrades) {
          try {
            saveGradesAtomically(prevGrades);
          } catch {
            // best-effort rollback
          }
        }
        try {
          enrTx.restore(prevEnrollments);
        } catch {
          // best-effort restore
        }
        return {
          success: false,
          errorCode: 'STORAGE_PERSISTENCE_ERROR',
          message: err?.message || 'Lỗi mở lại bảng điểm xuống tệp JSON.',
          httpStatus: 500,
        };
      }

      await safeJsonAuditLog({
        user: actor.username,
        role: actor.role,
        action: 'REOPEN_GRADE',
        target: `Bảng điểm ${ref.maSV} (${updatedGrade.enrollmentId})`,
        details: `Mở lại (REOPEN #${updatedGrade.amendmentCount}) FINALIZED -> DRAFT và hoàn enrollment ${prevEnrollments[enrIdx].enrollmentStatus} -> ENROLLED. Lý do: ${d.reason}`,
        ip: actor.ip,
        actorUserId: actor.userId,
        entityType: 'GRADE',
        entityId: updatedGrade.id,
        beforeJson: { grade: existing, enrollmentStatus: prevEnrollments[enrIdx].enrollmentStatus },
        afterJson: { grade: updatedGrade, enrollmentStatus: 'ENROLLED' },
        reason: d.reason,
      });

      const maps = await buildJsonGradeRefMaps(nextEnrollments);
      return { success: true, data: hydrateJsonGradeView(updatedGrade, maps), httpStatus: 200 };
    })
  );
}

// ============================================================================
// HARD DELETE (ADMIN ONLY, STRICTLY DRAFT)
// ============================================================================

export async function deleteGrade(
  id: string,
  actor: GradeActorContext
): Promise<GradeRepositoryResult<{ id: string }>> {
  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'GRADE_NOT_FOUND',
      message: 'Không tìm thấy bản ghi điểm.',
      httpStatus: 404,
    };
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const lockRes = await client.query(`SELECT * FROM "grades" WHERE "id" = $1 FOR UPDATE`, [
        cleanId,
      ]);
      if (lockRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'GRADE_NOT_FOUND',
          message: 'Không tìm thấy bản ghi điểm.',
          httpStatus: 404,
        };
      }

      const existing = mapPgRowToGrade(lockRes.rows[0]);
      const validation = validateDeleteGrade(existing, actor);
      if (!validation.valid) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      await client.query(`DELETE FROM "grades" WHERE "id" = $1`, [existing.id]);

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'DELETE_GRADE',
        target: `Bảng điểm enrollment ${existing.enrollmentId}`,
        details: `Xóa bản ghi điểm DRAFT ${existing.id}`,
        entityId: existing.id,
        beforeJson: existing,
        afterJson: null,
      });

      await client.query('COMMIT');
      return { success: true, data: { id: existing.id }, httpStatus: 200 };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  return withGradeJsonWriteLock(async () => {
    const idx = memoryGrades.findIndex((g) => g.id === cleanId);
    if (idx === -1) {
      return {
        success: false,
        errorCode: 'GRADE_NOT_FOUND',
        message: 'Không tìm thấy bản ghi điểm.',
        httpStatus: 404,
      };
    }

    const existing = memoryGrades[idx];
    const validation = validateDeleteGrade(existing, actor);
    if (!validation.valid) {
      return mapValidationFailure(validation.errors);
    }

    const prevGrades = [...memoryGrades];
    try {
      const nextGrades = memoryGrades.filter((g) => g.id !== existing.id);
      saveGradesAtomically(nextGrades);
      memoryGrades = nextGrades;
    } catch (err: any) {
      memoryGrades = prevGrades;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể xóa bản ghi điểm trong tệp JSON.',
        httpStatus: 500,
      };
    }

    await safeJsonAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'DELETE_GRADE',
      target: `Bảng điểm enrollment ${existing.enrollmentId}`,
      details: `Xóa bản ghi điểm DRAFT ${existing.id}`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'GRADE',
      entityId: existing.id,
      beforeJson: existing,
      afterJson: null,
    });

    return { success: true, data: { id: existing.id }, httpStatus: 200 };
  });
}

// ============================================================================
// STUDENT GPA REPORT (BEST_GRADE ENGINE + RBAC)
// ============================================================================

export async function getStudentGpaReport(
  maSV: string,
  actor: GradeActorContext
): Promise<GradeRepositoryResult<StudentGpaReport>> {
  const cleanMaSV = String(maSV || '').trim();
  if (!cleanMaSV) {
    return {
      success: false,
      errorCode: 'MISSING_REQUIRED_FIELD',
      message: 'Mã sinh viên (maSV) là bắt buộc.',
      httpStatus: 400,
    };
  }

  if (actor.role === 'STUDENT') {
    const ownCode = resolveActorStudentCode(actor);
    if (!ownCode || ownCode.toLowerCase() !== cleanMaSV.toLowerCase()) {
      return {
        success: false,
        errorCode: 'FORBIDDEN_ROLE',
        message: 'Sinh viên chỉ được xem báo cáo GPA của chính mình.',
        httpStatus: 403,
      };
    }
  } else if (actor.role === 'LECTURER') {
    // Lecturer may view GPA report only for students enrolled in at least one section they teach
    let teachesStudent = false;
    if (pool) {
      const checkRes = await pool.query(
        `SELECT EXISTS(
           SELECT 1
             FROM "enrollments" e
             INNER JOIN "course_sections" cs ON cs."id" = e."course_section_id"
            WHERE LOWER(e."ma_sv") = LOWER($1)
              AND cs."lecturer_id" = $2
         ) AS teaches`,
        [cleanMaSV, actor.userId]
      );
      teachesStudent = Boolean(checkRes.rows[0]?.teaches);
    } else {
      const enrs = getEnrollmentsSnapshotInternal();
      const secs = getCourseSectionsSnapshotInternal();
      const ownSecIds = new Set(secs.filter((s) => s.lecturerId === actor.userId).map((s) => s.id));
      teachesStudent = enrs.some(
        (e) => e.maSV.toLowerCase() === cleanMaSV.toLowerCase() && ownSecIds.has(e.courseSectionId)
      );
    }
    if (!teachesStudent) {
      return {
        success: false,
        errorCode: 'FORBIDDEN_ROLE',
        message: 'Giảng viên chỉ được xem báo cáo GPA của sinh viên thuộc lớp mình giảng dạy.',
        httpStatus: 403,
      };
    }
  }

  // Fetch ALL finalized grades of the student across all sections for accurate cumulative GPA
  const systemAdminActor: GradeActorContext = {
    userId: actor.userId,
    username: actor.username,
    role: 'ADMIN',
  };
  const gradesRes = await listGrades(
    { maSV: cleanMaSV, gradeStatus: 'FINALIZED' },
    systemAdminActor
  );
  if (!gradesRes.success) {
    return {
      success: false,
      errorCode: gradesRes.errorCode,
      message: gradesRes.message,
      httpStatus: gradesRes.httpStatus,
    };
  }

  const inputs = (gradesRes.data || [])
    .map(gradeViewToGpaInput)
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const report = buildStudentGpaReport(cleanMaSV, inputs);
  return { success: true, data: report, httpStatus: 200 };
}

// ============================================================================
// UTILITY & CLEANUP HELPERS
// ============================================================================

export async function countGradesForEnrollment(enrollmentId: string): Promise<number> {
  const cleanId = String(enrollmentId || '').trim();
  if (!cleanId) return 0;

  if (pool) {
    const res = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM "grades" WHERE "enrollment_id" = $1`,
      [cleanId]
    );
    return Number(res.rows[0]?.cnt || 0);
  }

  return memoryGrades.filter((g) => g.enrollmentId === cleanId).length;
}

export async function clearAllGradesData(): Promise<void> {
  if (pool) {
    await pool.query(`DELETE FROM "grades"`);
    return;
  }
  await withGradeJsonWriteLock(async () => {
    memoryGrades = [];
    saveGradesAtomically(memoryGrades);
  });
}

// Register 1-way JSON downstream guards into enrollmentStore (zero circular imports).
registerEnrollmentDownstreamGuards({
  hasAnyGradeForEnrollment: (enrollmentId: string) =>
    memoryGrades.some((g) => g.enrollmentId === enrollmentId),
  hasLockedGradeForEnrollment: (enrollmentId: string) =>
    memoryGrades.some(
      (g) =>
        g.enrollmentId === enrollmentId &&
        (g.gradeStatus === 'SUBMITTED' || g.gradeStatus === 'FINALIZED')
    ),
});
