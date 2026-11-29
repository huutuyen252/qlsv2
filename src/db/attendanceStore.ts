import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type pg from 'pg';
import * as dbModule from './index';
import {
  AttendanceActorContext,
  AttendanceEnrollmentDescriptor,
  AttendanceErrorCode,
  AttendancePolicyConfig,
  AttendanceRecord,
  AttendanceRecordFilterQuery,
  AttendanceRecordMetricInput,
  AttendanceRecordView,
  AttendanceRepositoryResult,
  AttendanceSession,
  AttendanceSessionFilterQuery,
  AttendanceSessionMetricInput,
  AttendanceSessionStatus,
  AttendanceSessionView,
  AttendanceStatus,
  AttendanceValidationError,
  BulkMarkAttendanceInput,
  CancelAttendanceSessionInput,
  CourseSection,
  CourseSectionStatus,
  CourseSectionType,
  CreateAttendanceSessionInput,
  DEFAULT_ATTENDANCE_POLICY,
  Enrollment,
  EnrollmentRegistrationType,
  EnrollmentStatus,
  LockAttendanceSessionInput,
  ReopenAttendanceSessionInput,
  SectionAttendanceSummaryReport,
  StudentAttendanceSummaryReport,
  UpdateAttendanceRecordInput,
  UpdateAttendanceSessionInput,
} from '../types';
import {
  AttendanceEnrollmentRefContext,
  AttendanceSessionSectionContext,
  canRoleDeleteAttendanceRecord,
  canRoleDeleteAttendanceSession,
  canRoleReopenAttendanceSession,
  canRoleViewAttendanceRecord,
  canRoleViewAttendanceSession,
  validateBulkMarkAttendance,
  validateCancelAttendanceSession,
  validateCreateAttendanceSession,
  validateDeleteAttendanceRecord,
  validateDeleteAttendanceSession,
  validateLockAttendanceSession,
  validateReopenAttendanceSession,
  validateUpdateAttendanceRecord,
  validateUpdateAttendanceSession,
} from '../utils/attendanceValidation';
import {
  buildSectionAttendanceSummaryReport,
  buildStudentAttendanceSummaryReport,
  calculateEnrollmentAttendanceSummary,
} from '../utils/attendanceEngine';
import {
  createAuditLog,
  getAllHocKy,
  getAllMonHoc,
  getAllNamHoc,
  getAllSinhVien,
  getAllUsers,
} from './dbOperations';
import {
  getCourseSectionsSnapshotInternal,
  registerCourseSectionDownstreamGuard,
} from './courseSectionStore';
import {
  getEnrollmentsSnapshotInternal,
  registerEnrollmentDownstreamGuard,
} from './enrollmentStore';

const pool: pg.Pool | null = (dbModule as { pool?: pg.Pool | null }).pool || null;

const ATTENDANCE_STORE_PATH = path.join(process.cwd(), '.attendance_storage.json');
const ATTENDANCE_MIGRATION_PATH = path.join(
  process.cwd(),
  'scripts',
  'migration',
  '17_attendance.sql'
);

interface AttendanceDiskStore {
  version: number;
  sessions: AttendanceSession[];
  records: AttendanceRecord[];
}

export interface BulkMarkAttendanceResult {
  session: AttendanceSessionView;
  records: AttendanceRecordView[];
  createdCount: number;
  updatedCount: number;
}

export interface StudentAttendanceSummaryFilter {
  hocKyId?: string;
  namHocId?: string;
  courseSectionId?: string;
}

let memorySessions: AttendanceSession[] = [];
let memoryRecords: AttendanceRecord[] = [];
let attendanceJsonWriteQueue: Promise<unknown> = Promise.resolve();

function generateSessionId(): string {
  return `att_sess_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

function generateRecordId(): string {
  return `att_rec_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

function formatAuditTimestamp(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())} ${pad(
    now.getDate()
  )}/${pad(now.getMonth() + 1)}/${now.getFullYear()}`;
}

function loadAttendanceFromDisk(): void {
  try {
    if (!fs.existsSync(ATTENDANCE_STORE_PATH)) {
      memorySessions = [];
      memoryRecords = [];
      return;
    }
    const raw = fs.readFileSync(ATTENDANCE_STORE_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<AttendanceDiskStore>;
    memorySessions = Array.isArray(parsed.sessions) ? parsed.sessions : [];
    memoryRecords = Array.isArray(parsed.records) ? parsed.records : [];
  } catch (err) {
    console.warn('[Attendance] Không thể đọc .attendance_storage.json:', err);
    memorySessions = [];
    memoryRecords = [];
  }
}

/**
 * Atomically persists BOTH attendance_sessions and attendance_records into a single
 * isolated JSON file via temp-file + rename swap (eliminates split-file corruption).
 */
function saveAttendanceAtomically(
  sessions: AttendanceSession[],
  records: AttendanceRecord[]
): void {
  const payload: AttendanceDiskStore = {
    version: 1,
    sessions,
    records,
  };
  const tmpPath = `${ATTENDANCE_STORE_PATH}.${process.pid}.${Date.now()}.${crypto
    .randomBytes(2)
    .toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8');
    fs.renameSync(tmpPath, ATTENDANCE_STORE_PATH);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function withAttendanceJsonWriteLock<T>(task: () => Promise<T>): Promise<T> {
  const next = attendanceJsonWriteQueue.then(task, task);
  attendanceJsonWriteQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

/**
 * JSON Audit Policy (Consistent with EnrollmentStore & GradeStore):
 * Never rollback committed attendance business data if createAuditLog() fails;
 * log warning instead. (PostgreSQL remains strictly Audit-Atomic inside BEGIN...COMMIT.)
 */
async function safeJsonAuditLog(entry: Parameters<typeof createAuditLog>[0]): Promise<void> {
  try {
    await createAuditLog(entry);
  } catch (err) {
    console.warn('[Attendance] Audit log failed in JSON fallback (business data preserved):', err);
  }
}

// Initial boot load for JSON fallback (zero fake seed data)
loadAttendanceFromDisk();

// ============================================================================
// ERROR MAPPING (PG <-> JSON PARITY)
// ============================================================================

function mapValidationFailure<T>(
  errors: AttendanceValidationError[]
): AttendanceRepositoryResult<T> {
  const first = errors[0];
  const code: AttendanceErrorCode = first?.code || 'MISSING_REQUIRED_FIELD';
  let httpStatus = 400;

  if (code === 'UNAUTHORIZED') {
    httpStatus = 401;
  } else if (code === 'FORBIDDEN_ROLE') {
    httpStatus = 403;
  } else if (code === 'SESSION_NOT_FOUND' || code === 'RECORD_NOT_FOUND') {
    httpStatus = 404;
  } else if (
    code === 'DUPLICATE_ATTENDANCE_SESSION' ||
    code === 'DUPLICATE_ATTENDANCE_RECORD' ||
    code === 'SECTION_NOT_ELIGIBLE_FOR_ATTENDANCE' ||
    code === 'ENROLLMENT_SECTION_MISMATCH' ||
    code === 'ENROLLMENT_NOT_ELIGIBLE_FOR_ATTENDANCE' ||
    code === 'SESSION_NOT_EDITABLE' ||
    code === 'SESSION_ALREADY_LOCKED' ||
    code === 'INVALID_STATUS_TRANSITION' ||
    code === 'SESSION_HAS_RECORDS' ||
    code === 'PERIODS_COUNT_BELOW_RECORDED_MISSED' ||
    code === 'DELETE_FORBIDDEN_IN_STATUS' ||
    code === 'LOCK_CONFLICT'
  ) {
    httpStatus = 409;
  }

  return {
    success: false,
    errorCode: code,
    errors,
    message: first?.message || 'Dữ liệu điểm danh không hợp lệ.',
    httpStatus,
  };
}

function mapPgError<T>(err: any): AttendanceRepositoryResult<T> {
  const pgCode = err?.code as string | undefined;
  const constraint = (err?.constraint as string | undefined) || '';

  if (pgCode === '23505') {
    if (constraint.includes('records') || constraint.includes('session_enrollment')) {
      return {
        success: false,
        errorCode: 'DUPLICATE_ATTENDANCE_RECORD',
        message: 'Sinh viên này đã có bản ghi điểm danh trong buổi học này.',
        httpStatus: 409,
      };
    }
    return {
      success: false,
      errorCode: 'DUPLICATE_ATTENDANCE_SESSION',
      message: 'Lớp học phần đã có buổi điểm danh đang hoạt động ở cùng ngày và ca học này.',
      httpStatus: 409,
    };
  }

  if (pgCode === '23503') {
    if (constraint.includes('enrollment')) {
      return {
        success: false,
        errorCode: 'INVALID_REFERENCE_ENROLLMENT',
        message: 'Bản ghi ghi danh tham chiếu không tồn tại trong hệ thống.',
        httpStatus: 400,
      };
    }
    if (constraint.includes('session')) {
      return {
        success: false,
        errorCode: 'SESSION_HAS_RECORDS',
        message: 'Không thể thao tác do ràng buộc tham chiếu buổi điểm danh.',
        httpStatus: 409,
      };
    }
    return {
      success: false,
      errorCode: 'INVALID_REFERENCE_SECTION',
      message: 'Lớp học phần hoặc tài khoản tham chiếu không hợp lệ.',
      httpStatus: 400,
    };
  }

  if (pgCode === '23502') {
    return {
      success: false,
      errorCode: 'MISSING_REQUIRED_FIELD',
      message: 'Thiếu trường bắt buộc khi lưu dữ liệu điểm danh.',
      httpStatus: 400,
    };
  }

  if (pgCode === '23514') {
    if (constraint === 'chk_att_sessions_date_format') {
      return {
        success: false,
        errorCode: 'INVALID_DATE_FORMAT',
        message: 'Ngày điểm danh không đúng định dạng YYYY-MM-DD.',
        httpStatus: 400,
      };
    }
    if (constraint === 'chk_att_sessions_number_range') {
      return {
        success: false,
        errorCode: 'INVALID_SESSION_NUMBER',
        message: 'Ca/buổi học phải là số nguyên trong khoảng [1, 10].',
        httpStatus: 400,
      };
    }
    if (constraint === 'chk_att_sessions_periods_range') {
      return {
        success: false,
        errorCode: 'INVALID_PERIODS_COUNT',
        message: 'Số tiết buổi học phải là số nguyên trong khoảng [1, 15].',
        httpStatus: 400,
      };
    }
    if (constraint === 'chk_att_sessions_status') {
      return {
        success: false,
        errorCode: 'INVALID_SESSION_STATUS',
        message: 'Trạng thái buổi điểm danh không hợp lệ.',
        httpStatus: 400,
      };
    }
    if (
      constraint === 'chk_att_sessions_cancelled_meta' ||
      constraint === 'chk_att_sessions_reopen_meta'
    ) {
      return {
        success: false,
        errorCode: 'REASON_REQUIRED',
        message: 'Thiếu lý do bắt buộc (>= 3 ký tự) cho thao tác hủy hoặc mở lại buổi học.',
        httpStatus: 400,
      };
    }
    if (constraint === 'chk_att_records_status') {
      return {
        success: false,
        errorCode: 'INVALID_ATTENDANCE_STATUS',
        message: 'Trạng thái điểm danh sinh viên không hợp lệ.',
        httpStatus: 400,
      };
    }
    if (constraint === 'chk_att_records_excuse_required') {
      return {
        success: false,
        errorCode: 'EXCUSE_REASON_REQUIRED',
        message: 'Trạng thái EXCUSED bắt buộc có lý do vắng có phép (>= 3 ký tự).',
        httpStatus: 400,
      };
    }
    return {
      success: false,
      errorCode: 'INVALID_ATTENDANCE_METRICS',
      message: 'Dữ liệu điểm danh vi phạm ràng buộc kiểm tra của CSDL.',
      httpStatus: 400,
    };
  }

  if (pgCode === '55P03' || pgCode === '40P01') {
    return {
      success: false,
      errorCode: 'LOCK_CONFLICT',
      message: 'Xung đột khóa đồng thời trên dữ liệu điểm danh. Vui lòng thử lại.',
      httpStatus: 409,
    };
  }

  return {
    success: false,
    errorCode: 'STORAGE_PERSISTENCE_ERROR',
    message: err?.message || 'Lỗi lưu trữ dữ liệu điểm danh.',
    httpStatus: 500,
  };
}

// ============================================================================
// ROW MAPPERS & PG SQL QUERIES (ZERO N+1 AGGREGATION)
// ============================================================================

function mapPgRowToSession(row: any): AttendanceSession {
  return {
    id: String(row.id),
    courseSectionId: String(row.course_section_id),
    sessionDate: String(row.session_date),
    sessionNumber: Number(row.session_number),
    periodsCount: Number(row.periods_count),
    topic: row.topic ?? null,
    room: row.room ?? null,
    sessionStatus: row.session_status as AttendanceSessionStatus,
    takenBy: row.taken_by ?? null,
    lockedBy: row.locked_by ?? null,
    lockedAt: row.locked_at ?? null,
    cancelledBy: row.cancelled_by ?? null,
    cancelledAt: row.cancelled_at ?? null,
    cancelReason: row.cancel_reason ?? null,
    reopenCount: Number(row.reopen_count ?? 0),
    lastReopenedBy: row.last_reopened_by ?? null,
    lastReopenedAt: row.last_reopened_at ?? null,
    lastReopenReason: row.last_reopen_reason ?? null,
    notes: row.notes ?? null,
    createdBy: String(row.created_by),
    updatedBy: String(row.updated_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapPgRowToSessionView(row: any): AttendanceSessionView {
  const base = mapPgRowToSession(row);
  const recordedCount = Number(row.recorded_count ?? 0);
  return {
    ...base,
    sectionCode: row.section_code ?? undefined,
    sectionName: row.section_name ?? null,
    sectionType: (row.section_type as CourseSectionType | undefined) ?? undefined,
    sectionStatus: (row.section_status as CourseSectionStatus | undefined) ?? undefined,
    lecturerId: row.lecturer_id ?? null,
    lecturerName: row.lecturer_name ?? null,
    maMH: row.ma_mh ?? undefined,
    tenMH: row.ten_mh ?? undefined,
    soTinChi: row.so_tin_chi != null ? Number(row.so_tin_chi) : undefined,
    hocKyId: row.hoc_ky_id ?? undefined,
    tenHocKy: row.ten_hoc_ky ?? undefined,
    namHocId: row.nam_hoc_id ?? undefined,
    tenNamHoc: row.ten_nam_hoc ?? undefined,
    takenByName: row.taken_by_name ?? null,
    lockedByName: row.locked_by_name ?? null,
    cancelledByName: row.cancelled_by_name ?? null,
    lastReopenedByName: row.last_reopened_by_name ?? null,
    hasRecords: recordedCount > 0,
    recordedCount,
    presentCount: Number(row.present_count ?? 0),
    lateCount: Number(row.late_count ?? 0),
    absentCount: Number(row.absent_count ?? 0),
    excusedCount: Number(row.excused_count ?? 0),
  };
}

function mapPgRowToRecord(row: any): AttendanceRecord {
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    enrollmentId: String(row.enrollment_id),
    attendanceStatus: row.attendance_status as AttendanceStatus,
    missedPeriods: Number(row.missed_periods ?? 0),
    lateMinutes: Number(row.late_minutes ?? 0),
    excuseReason: row.excuse_reason ?? null,
    notes: row.notes ?? null,
    markedBy: row.marked_by ?? null,
    markedAt: String(row.marked_at),
    createdBy: String(row.created_by),
    updatedBy: String(row.updated_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapPgRowToRecordView(row: any): AttendanceRecordView {
  const base = mapPgRowToRecord(row);
  return {
    ...base,
    courseSectionId: row.course_section_id ?? undefined,
    sessionDate: row.session_date ?? undefined,
    sessionNumber: row.session_number != null ? Number(row.session_number) : undefined,
    periodsCount: row.periods_count != null ? Number(row.periods_count) : undefined,
    sessionStatus: (row.session_status as AttendanceSessionStatus | undefined) ?? undefined,
    topic: row.topic ?? null,
    room: row.room ?? null,
    maSV: row.ma_sv ?? undefined,
    enrollmentStatus: (row.enrollment_status as EnrollmentStatus | undefined) ?? undefined,
    registrationType:
      (row.registration_type as EnrollmentRegistrationType | undefined) ?? undefined,
    attemptNumber: row.attempt_number != null ? Number(row.attempt_number) : undefined,
    hoTenSV: row.ho_ten_sv ?? undefined,
    lopSV: row.lop_sv ?? undefined,
    lopIdSV: row.lop_id_sv ?? null,
    sectionCode: row.section_code ?? undefined,
    sectionName: row.section_name ?? null,
    sectionStatus: (row.section_status as CourseSectionStatus | undefined) ?? undefined,
    lecturerId: row.lecturer_id ?? null,
    lecturerName: row.lecturer_name ?? null,
    maMH: row.ma_mh ?? undefined,
    tenMH: row.ten_mh ?? undefined,
    soTinChi: row.so_tin_chi != null ? Number(row.so_tin_chi) : undefined,
    hocKyId: row.hoc_ky_id ?? undefined,
    tenHocKy: row.ten_hoc_ky ?? undefined,
    namHocId: row.nam_hoc_id ?? undefined,
    tenNamHoc: row.ten_nam_hoc ?? undefined,
    markedByName: row.marked_by_name ?? null,
  };
}

const PG_SELECT_SESSION_VIEW_SQL = `
  SELECT
    s."id",
    s."course_section_id",
    s."session_date",
    s."session_number",
    s."periods_count",
    s."topic",
    s."room",
    s."session_status",
    s."taken_by",
    s."locked_by",
    s."locked_at",
    s."cancelled_by",
    s."cancelled_at",
    s."cancel_reason",
    s."reopen_count",
    s."last_reopened_by",
    s."last_reopened_at",
    s."last_reopen_reason",
    s."notes",
    s."created_by",
    s."updated_by",
    s."created_at",
    s."updated_at",
    cs."section_code",
    cs."section_name",
    cs."section_type",
    cs."status"        AS "section_status",
    cs."lecturer_id",
    ul."full_name"     AS "lecturer_name",
    cs."ma_mh",
    mh."ten_mh",
    mh."so_tin_chi",
    cs."hoc_ky_id",
    hk."ten_hoc_ky",
    hk."nam_hoc_id",
    nh."ten_nam_hoc",
    ut."full_name"     AS "taken_by_name",
    ulk."full_name"    AS "locked_by_name",
    uc."full_name"     AS "cancelled_by_name",
    ur."full_name"     AS "last_reopened_by_name",
    COALESCE(agg."recorded_count", 0) AS "recorded_count",
    COALESCE(agg."present_count", 0)  AS "present_count",
    COALESCE(agg."late_count", 0)     AS "late_count",
    COALESCE(agg."absent_count", 0)   AS "absent_count",
    COALESCE(agg."excused_count", 0)  AS "excused_count"
  FROM "attendance_sessions" s
  INNER JOIN "course_sections" cs ON cs."id" = s."course_section_id"
  LEFT JOIN "mon_hoc" mh          ON mh."ma_mh" = cs."ma_mh"
  LEFT JOIN "hoc_ky" hk           ON hk."hoc_ky_id" = cs."hoc_ky_id"
  LEFT JOIN "nam_hoc" nh          ON nh."nam_hoc_id" = hk."nam_hoc_id"
  LEFT JOIN "users" ul            ON ul."id" = cs."lecturer_id"
  LEFT JOIN "users" ut            ON ut."id" = s."taken_by"
  LEFT JOIN "users" ulk           ON ulk."id" = s."locked_by"
  LEFT JOIN "users" uc            ON uc."id" = s."cancelled_by"
  LEFT JOIN "users" ur            ON ur."id" = s."last_reopened_by"
  LEFT JOIN (
    SELECT
      "session_id",
      COUNT(*)::int AS "recorded_count",
      COUNT(*) FILTER (WHERE "attendance_status" = 'PRESENT')::int AS "present_count",
      COUNT(*) FILTER (WHERE "attendance_status" = 'LATE')::int    AS "late_count",
      COUNT(*) FILTER (WHERE "attendance_status" = 'ABSENT')::int  AS "absent_count",
      COUNT(*) FILTER (WHERE "attendance_status" = 'EXCUSED')::int AS "excused_count"
    FROM "attendance_records"
    GROUP BY "session_id"
  ) agg ON agg."session_id" = s."id"
`;

const PG_SELECT_RECORD_VIEW_SQL = `
  SELECT
    r."id",
    r."session_id",
    r."enrollment_id",
    r."attendance_status",
    r."missed_periods",
    r."late_minutes",
    r."excuse_reason",
    r."notes",
    r."marked_by",
    r."marked_at",
    r."created_by",
    r."updated_by",
    r."created_at",
    r."updated_at",
    s."course_section_id",
    s."session_date",
    s."session_number",
    s."periods_count",
    s."session_status",
    s."topic",
    s."room",
    e."ma_sv",
    e."enrollment_status",
    e."registration_type",
    e."attempt_number",
    sv."ho_ten"        AS "ho_ten_sv",
    sv."lop"           AS "lop_sv",
    sv."lop_id"        AS "lop_id_sv",
    cs."section_code",
    cs."section_name",
    cs."status"        AS "section_status",
    cs."lecturer_id",
    ul."full_name"     AS "lecturer_name",
    cs."ma_mh",
    mh."ten_mh",
    mh."so_tin_chi",
    cs."hoc_ky_id",
    hk."ten_hoc_ky",
    hk."nam_hoc_id",
    nh."ten_nam_hoc",
    um."full_name"     AS "marked_by_name"
  FROM "attendance_records" r
  INNER JOIN "attendance_sessions" s ON s."id" = r."session_id"
  INNER JOIN "enrollments" e         ON e."id" = r."enrollment_id"
  INNER JOIN "course_sections" cs    ON cs."id" = s."course_section_id"
  LEFT JOIN "sinh_vien" sv           ON sv."ma_sv" = e."ma_sv"
  LEFT JOIN "mon_hoc" mh             ON mh."ma_mh" = cs."ma_mh"
  LEFT JOIN "hoc_ky" hk              ON hk."hoc_ky_id" = cs."hoc_ky_id"
  LEFT JOIN "nam_hoc" nh             ON nh."nam_hoc_id" = hk."nam_hoc_id"
  LEFT JOIN "users" ul               ON ul."id" = cs."lecturer_id"
  LEFT JOIN "users" um               ON um."id" = r."marked_by"
`;

async function insertPgAuditLogInTx(
  client: pg.PoolClient,
  params: {
    actor: AttendanceActorContext;
    action: string;
    entityType: 'ATTENDANCE_SESSION' | 'ATTENDANCE_RECORD';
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
     VALUES ($1,$2,$3,$4,$5,$6,$7,'SUCCESS',$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,false,$15)`,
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
      params.entityType,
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

interface SessionCounters {
  recordedCount: number;
  presentCount: number;
  lateCount: number;
  absentCount: number;
  excusedCount: number;
  maxRecordedMissedPeriods: number;
  hasLateRecord: boolean;
  maxLateRecordedMissedPeriods: number;
}

interface JsonAttendanceRefMaps {
  sectionsById: Map<string, CourseSection>;
  enrollmentsById: Map<string, Enrollment>;
  enrollmentsList: Enrollment[];
  studentsByMaSVLower: Map<
    string,
    { maSV: string; hoTen: string; lop: string; lopId?: string; trangThai: string }
  >;
  subjectsByMaMH: Map<string, { maMH: string; tenMH: string; soTinChi: number }>;
  hocKyById: Map<string, { hocKyID: string; tenHocKy: string; namHocID: string }>;
  namHocById: Map<string, { namHocID: string; tenNamHoc: string }>;
  usersById: Map<string, { id: string; fullName: string }>;
}

async function buildJsonAttendanceRefMaps(): Promise<JsonAttendanceRefMaps> {
  const [students, subjects, hocKys, namHocs, users] = await Promise.all([
    getAllSinhVien(),
    getAllMonHoc(),
    getAllHocKy(),
    getAllNamHoc(),
    getAllUsers(),
  ]);

  const sectionsList = getCourseSectionsSnapshotInternal();
  const enrollmentsList = getEnrollmentsSnapshotInternal();

  const sectionsById = new Map<string, CourseSection>();
  for (const s of sectionsList) sectionsById.set(s.id, s);

  const enrollmentsById = new Map<string, Enrollment>();
  for (const e of enrollmentsList) enrollmentsById.set(e.id, e);

  const studentsByMaSVLower = new Map<
    string,
    { maSV: string; hoTen: string; lop: string; lopId?: string; trangThai: string }
  >();
  for (const sv of students) {
    studentsByMaSVLower.set(sv.maSV.trim().toLowerCase(), {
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
    hocKyById.set(hk.hocKyID, {
      hocKyID: hk.hocKyID,
      tenHocKy: hk.tenHocKy,
      namHocID: hk.namHocID,
    });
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
    sectionsById,
    enrollmentsById,
    enrollmentsList,
    studentsByMaSVLower,
    subjectsByMaMH,
    hocKyById,
    namHocById,
    usersById,
  };
}

function buildSessionCountersMap(records: readonly AttendanceRecord[]): Map<string, SessionCounters> {
  const map = new Map<string, SessionCounters>();
  for (const r of records) {
    let c = map.get(r.sessionId);
    if (!c) {
      c = {
        recordedCount: 0,
        presentCount: 0,
        lateCount: 0,
        absentCount: 0,
        excusedCount: 0,
        maxRecordedMissedPeriods: 0,
        hasLateRecord: false,
        maxLateRecordedMissedPeriods: 0,
      };
      map.set(r.sessionId, c);
    }
    c.recordedCount += 1;
    if (r.attendanceStatus === 'PRESENT') c.presentCount += 1;
    else if (r.attendanceStatus === 'LATE') {
      c.lateCount += 1;
      c.hasLateRecord = true;
      if (r.missedPeriods > c.maxLateRecordedMissedPeriods) {
        c.maxLateRecordedMissedPeriods = r.missedPeriods;
      }
    } else if (r.attendanceStatus === 'ABSENT') c.absentCount += 1;
    else if (r.attendanceStatus === 'EXCUSED') c.excusedCount += 1;

    if (r.missedPeriods > c.maxRecordedMissedPeriods) {
      c.maxRecordedMissedPeriods = r.missedPeriods;
    }
  }
  return map;
}

function computeStatusBreakdown(records: readonly { attendanceStatus: AttendanceStatus }[]) {
  const breakdown = { PRESENT: 0, LATE: 0, ABSENT: 0, EXCUSED: 0 };
  for (const r of records) {
    breakdown[r.attendanceStatus] += 1;
  }
  return breakdown;
}

function hydrateJsonSessionView(
  session: AttendanceSession,
  maps: JsonAttendanceRefMaps,
  counters?: SessionCounters
): AttendanceSessionView {
  const sec = maps.sectionsById.get(session.courseSectionId);
  const mh = sec ? maps.subjectsByMaMH.get(sec.maMH) : undefined;
  const hk = sec ? maps.hocKyById.get(sec.hocKyId) : undefined;
  const nh = hk ? maps.namHocById.get(hk.namHocID) : undefined;
  const lecturer = sec?.lecturerId ? maps.usersById.get(sec.lecturerId) : undefined;
  const recordedCount = counters?.recordedCount ?? 0;

  return {
    ...session,
    sectionCode: sec?.sectionCode,
    sectionName: sec?.sectionName ?? null,
    sectionType: sec?.sectionType,
    sectionStatus: sec?.status,
    lecturerId: sec?.lecturerId ?? null,
    lecturerName: lecturer?.fullName ?? null,
    maMH: sec?.maMH,
    tenMH: mh?.tenMH,
    soTinChi: mh?.soTinChi,
    hocKyId: sec?.hocKyId,
    tenHocKy: hk?.tenHocKy,
    namHocId: hk?.namHocID,
    tenNamHoc: nh?.tenNamHoc,
    takenByName: session.takenBy ? (maps.usersById.get(session.takenBy)?.fullName ?? null) : null,
    lockedByName: session.lockedBy
      ? (maps.usersById.get(session.lockedBy)?.fullName ?? null)
      : null,
    cancelledByName: session.cancelledBy
      ? (maps.usersById.get(session.cancelledBy)?.fullName ?? null)
      : null,
    lastReopenedByName: session.lastReopenedBy
      ? (maps.usersById.get(session.lastReopenedBy)?.fullName ?? null)
      : null,
    hasRecords: recordedCount > 0,
    recordedCount,
    presentCount: counters?.presentCount ?? 0,
    lateCount: counters?.lateCount ?? 0,
    absentCount: counters?.absentCount ?? 0,
    excusedCount: counters?.excusedCount ?? 0,
  };
}

function hydrateJsonRecordView(
  record: AttendanceRecord,
  sessionById: ReadonlyMap<string, AttendanceSession>,
  maps: JsonAttendanceRefMaps
): AttendanceRecordView {
  const sess = sessionById.get(record.sessionId);
  const enr = maps.enrollmentsById.get(record.enrollmentId);
  const sec = sess ? maps.sectionsById.get(sess.courseSectionId) : undefined;
  const sv = enr ? maps.studentsByMaSVLower.get(enr.maSV.trim().toLowerCase()) : undefined;
  const mh = sec ? maps.subjectsByMaMH.get(sec.maMH) : undefined;
  const hk = sec ? maps.hocKyById.get(sec.hocKyId) : undefined;
  const nh = hk ? maps.namHocById.get(hk.namHocID) : undefined;
  const lecturer = sec?.lecturerId ? maps.usersById.get(sec.lecturerId) : undefined;

  return {
    ...record,
    courseSectionId: sess?.courseSectionId,
    sessionDate: sess?.sessionDate,
    sessionNumber: sess?.sessionNumber,
    periodsCount: sess?.periodsCount,
    sessionStatus: sess?.sessionStatus,
    topic: sess?.topic ?? null,
    room: sess?.room ?? null,
    maSV: enr?.maSV,
    enrollmentStatus: enr?.enrollmentStatus,
    registrationType: enr?.registrationType,
    attemptNumber: enr?.attemptNumber,
    hoTenSV: sv?.hoTen,
    lopSV: sv?.lop,
    lopIdSV: sv?.lopId ?? null,
    sectionCode: sec?.sectionCode,
    sectionName: sec?.sectionName ?? null,
    sectionStatus: sec?.status,
    lecturerId: sec?.lecturerId ?? null,
    lecturerName: lecturer?.fullName ?? null,
    maMH: sec?.maMH,
    tenMH: mh?.tenMH,
    soTinChi: mh?.soTinChi,
    hocKyId: sec?.hocKyId,
    tenHocKy: hk?.tenHocKy,
    namHocId: hk?.namHocID,
    tenNamHoc: nh?.tenNamHoc,
    markedByName: record.markedBy ? (maps.usersById.get(record.markedBy)?.fullName ?? null) : null,
  };
}

function resolveActorStudentCode(actor: AttendanceActorContext): string {
  return (actor.studentCode || actor.username || '').trim();
}

function isSummaryIncludedEnrollmentStatus(
  status: EnrollmentStatus,
  hasNonCancelledRecord: boolean
): boolean {
  if (status === 'ENROLLED' || status === 'COMPLETED' || status === 'FAILED') return true;
  if (status === 'DROPPED' && hasNonCancelledRecord) return true;
  return false;
}

// ============================================================================
// SCHEMA BOOTSTRAP
// ============================================================================

/**
 * Ensures canonical 3NF `attendance_sessions` & `attendance_records` tables exist in PG
 * (idempotent DDL) or reloads `.attendance_storage.json` in JSON fallback mode.
 */
export async function ensureAttendanceSchema(): Promise<void> {
  if (pool) {
    try {
      const ddl = fs.readFileSync(ATTENDANCE_MIGRATION_PATH, 'utf-8');
      await pool.query(ddl);
      return;
    } catch (err) {
      console.warn('[Attendance] Không thể chạy DDL 17_attendance.sql:', err);
      throw err;
    }
  }
  loadAttendanceFromDisk();
}

// ============================================================================
// SESSION READ OPERATIONS
// ============================================================================

export async function listAttendanceSessions(
  filter: AttendanceSessionFilterQuery,
  actor: AttendanceActorContext
): Promise<AttendanceRepositoryResult<AttendanceSessionView[]>> {
  const actorStudentCode = resolveActorStudentCode(actor);
  const effectiveLecturerId =
    actor.role === 'LECTURER' ? actor.userId : filter.lecturerId?.trim() || undefined;

  if (pool) {
    try {
      const conditions: string[] = [];
      const params: unknown[] = [];
      const push = (val: unknown) => {
        params.push(val);
        return `$${params.length}`;
      };

      if (filter.courseSectionId?.trim()) {
        conditions.push(`s."course_section_id" = ${push(filter.courseSectionId.trim())}`);
      }
      if (filter.maMH?.trim()) {
        conditions.push(`cs."ma_mh" = ${push(filter.maMH.trim())}`);
      }
      if (filter.hocKyId?.trim()) {
        conditions.push(`cs."hoc_ky_id" = ${push(filter.hocKyId.trim())}`);
      }
      if (filter.namHocId?.trim()) {
        conditions.push(`hk."nam_hoc_id" = ${push(filter.namHocId.trim())}`);
      }
      if (effectiveLecturerId) {
        conditions.push(`cs."lecturer_id" = ${push(effectiveLecturerId)}`);
      }
      if (filter.sessionStatus) {
        conditions.push(`s."session_status" = ${push(filter.sessionStatus)}`);
      }
      if (filter.fromDate?.trim()) {
        conditions.push(`s."session_date" >= ${push(filter.fromDate.trim())}`);
      }
      if (filter.toDate?.trim()) {
        conditions.push(`s."session_date" <= ${push(filter.toDate.trim())}`);
      }

      if (actor.role === 'STUDENT') {
        if (!actorStudentCode) {
          return { success: true, data: [], httpStatus: 200 };
        }
        conditions.push(
          `EXISTS (
            SELECT 1 FROM "enrollments" se
             WHERE se."course_section_id" = s."course_section_id"
               AND LOWER(BTRIM(se."ma_sv")) = LOWER(BTRIM(${push(actorStudentCode)}))
               AND se."enrollment_status" IN ('ENROLLED', 'COMPLETED', 'FAILED', 'DROPPED')
          )`
        );
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const res = await pool.query(
        `${PG_SELECT_SESSION_VIEW_SQL} ${whereClause}
         ORDER BY s."session_date" DESC, s."session_number" DESC, s."created_at" DESC`,
        params
      );
      return {
        success: true,
        data: res.rows.map(mapPgRowToSessionView),
        httpStatus: 200,
      };
    } catch (err) {
      return mapPgError(err);
    }
  }

  const maps = await buildJsonAttendanceRefMaps();
  const countersMap = buildSessionCountersMap(memoryRecords);

  let studentSectionIds: Set<string> | null = null;
  if (actor.role === 'STUDENT') {
    studentSectionIds = new Set<string>();
    const lowerCode = actorStudentCode.toLowerCase();
    if (lowerCode) {
      for (const e of maps.enrollmentsList) {
        if (
          e.maSV.trim().toLowerCase() === lowerCode &&
          (e.enrollmentStatus === 'ENROLLED' ||
            e.enrollmentStatus === 'COMPLETED' ||
            e.enrollmentStatus === 'FAILED' ||
            e.enrollmentStatus === 'DROPPED')
        ) {
          studentSectionIds.add(e.courseSectionId);
        }
      }
    }
  }

  const views = memorySessions
    .map((s) => hydrateJsonSessionView(s, maps, countersMap.get(s.id)))
    .filter((v) => {
      if (actor.role === 'STUDENT') {
        if (!studentSectionIds || !studentSectionIds.has(v.courseSectionId)) return false;
      }
      if (effectiveLecturerId && v.lecturerId !== effectiveLecturerId) return false;
      if (filter.courseSectionId?.trim() && v.courseSectionId !== filter.courseSectionId.trim()) {
        return false;
      }
      if (filter.maMH?.trim() && v.maMH !== filter.maMH.trim()) return false;
      if (filter.hocKyId?.trim() && v.hocKyId !== filter.hocKyId.trim()) return false;
      if (filter.namHocId?.trim() && v.namHocId !== filter.namHocId.trim()) return false;
      if (filter.sessionStatus && v.sessionStatus !== filter.sessionStatus) return false;
      if (filter.fromDate?.trim() && v.sessionDate < filter.fromDate.trim()) return false;
      if (filter.toDate?.trim() && v.sessionDate > filter.toDate.trim()) return false;
      return true;
    })
    .sort((a, b) => {
      const dateCmp = b.sessionDate.localeCompare(a.sessionDate);
      if (dateCmp !== 0) return dateCmp;
      if (b.sessionNumber !== a.sessionNumber) return b.sessionNumber - a.sessionNumber;
      return b.createdAt.localeCompare(a.createdAt);
    });

  return { success: true, data: views, httpStatus: 200 };
}

export async function getAttendanceSessionById(
  id: string,
  actor: AttendanceActorContext
): Promise<AttendanceRepositoryResult<AttendanceSessionView>> {
  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'SESSION_NOT_FOUND',
      message: 'Không tìm thấy buổi điểm danh.',
      httpStatus: 404,
    };
  }

  const actorStudentCode = resolveActorStudentCode(actor);

  if (pool) {
    try {
      const res = await pool.query(`${PG_SELECT_SESSION_VIEW_SQL} WHERE s."id" = $1 LIMIT 1`, [
        cleanId,
      ]);
      if (res.rows.length === 0) {
        return {
          success: false,
          errorCode: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi điểm danh.',
          httpStatus: 404,
        };
      }
      const view = mapPgRowToSessionView(res.rows[0]);
      let isStudentEnrolledInSection = false;
      if (actor.role === 'STUDENT' && actorStudentCode) {
        const enrCheck = await pool.query(
          `SELECT EXISTS(
             SELECT 1 FROM "enrollments"
              WHERE "course_section_id" = $1
                AND LOWER(BTRIM("ma_sv")) = LOWER(BTRIM($2))
                AND "enrollment_status" IN ('ENROLLED', 'COMPLETED', 'FAILED', 'DROPPED')
           ) AS enrolled`,
          [view.courseSectionId, actorStudentCode]
        );
        isStudentEnrolledInSection = Boolean(enrCheck.rows[0]?.enrolled);
      }

      if (
        !canRoleViewAttendanceSession(actor.role, actor.userId, {
          sectionLecturerId: view.lecturerId,
          isStudentEnrolledInSection,
        })
      ) {
        return {
          success: false,
          errorCode: 'FORBIDDEN_ROLE',
          message: 'Bạn không có quyền xem buổi điểm danh này.',
          httpStatus: 403,
        };
      }

      return { success: true, data: view, httpStatus: 200 };
    } catch (err) {
      return mapPgError(err);
    }
  }

  const found = memorySessions.find((s) => s.id === cleanId);
  if (!found) {
    return {
      success: false,
      errorCode: 'SESSION_NOT_FOUND',
      message: 'Không tìm thấy buổi điểm danh.',
      httpStatus: 404,
    };
  }

  const maps = await buildJsonAttendanceRefMaps();
  const countersMap = buildSessionCountersMap(memoryRecords);
  const view = hydrateJsonSessionView(found, maps, countersMap.get(found.id));

  let isStudentEnrolledInSection = false;
  if (actor.role === 'STUDENT' && actorStudentCode) {
    const lowerCode = actorStudentCode.toLowerCase();
    isStudentEnrolledInSection = maps.enrollmentsList.some(
      (e) =>
        e.courseSectionId === view.courseSectionId &&
        e.maSV.trim().toLowerCase() === lowerCode &&
        (e.enrollmentStatus === 'ENROLLED' ||
          e.enrollmentStatus === 'COMPLETED' ||
          e.enrollmentStatus === 'FAILED' ||
          e.enrollmentStatus === 'DROPPED')
    );
  }

  if (
    !canRoleViewAttendanceSession(actor.role, actor.userId, {
      sectionLecturerId: view.lecturerId,
      isStudentEnrolledInSection,
    })
  ) {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Bạn không có quyền xem buổi điểm danh này.',
      httpStatus: 403,
    };
  }

  return { success: true, data: view, httpStatus: 200 };
}

// ============================================================================
// SESSION WRITE OPERATIONS (CREATE / UPDATE / LOCK / REOPEN / CANCEL / DELETE)
// ============================================================================

export async function createAttendanceSession(
  input: CreateAttendanceSessionInput & Record<string, unknown>,
  actor: AttendanceActorContext
): Promise<AttendanceRepositoryResult<AttendanceSessionView>> {
  if (actor.role === 'STUDENT') {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Sinh viên không có quyền tạo buổi điểm danh.',
      httpStatus: 403,
    };
  }

  const courseSectionId =
    typeof input?.courseSectionId === 'string' ? input.courseSectionId.trim() : '';

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Level 1: Lock parent course_section FOR SHARE (serializes against section CANCEL/DELETE)
      let sectionRef: AttendanceSessionSectionContext | null = null;
      if (courseSectionId) {
        const secRes = await client.query(
          `SELECT "id", "status", "lecturer_id", "section_code"
             FROM "course_sections"
            WHERE "id" = $1
            FOR SHARE`,
          [courseSectionId]
        );
        if (secRes.rows.length > 0) {
          const secRow = secRes.rows[0];
          const sessionDate = typeof input.sessionDate === 'string' ? input.sessionDate.trim() : '';
          const sessionNumber =
            typeof input.sessionNumber === 'number' && Number.isInteger(input.sessionNumber)
              ? input.sessionNumber
              : 1;

          // Level 2: Advisory transaction lock on slot key to serialize concurrent slot creation
          if (sessionDate) {
            await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
              `att_slot:${courseSectionId}:${sessionDate}:${sessionNumber}`,
            ]);
          }

          let slotAlreadyExists = false;
          if (sessionDate) {
            const dupRes = await client.query(
              `SELECT EXISTS(
                 SELECT 1 FROM "attendance_sessions"
                  WHERE "course_section_id" = $1
                    AND "session_date" = $2
                    AND "session_number" = $3
                    AND "session_status" <> 'CANCELLED'
               ) AS exists_flag`,
              [courseSectionId, sessionDate, sessionNumber]
            );
            slotAlreadyExists = Boolean(dupRes.rows[0]?.exists_flag);
          }

          sectionRef = {
            courseSectionId: String(secRow.id),
            sectionStatus: secRow.status as CourseSectionStatus,
            sectionLecturerId: secRow.lecturer_id ?? null,
            slotAlreadyExists,
          };
        }
      }

      const validation = validateCreateAttendanceSession(input, sectionRef, actor);
      if (!validation.valid || !validation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      const d = validation.data;
      const nowIso = new Date().toISOString();
      const newId = generateSessionId();

      const createdSession: AttendanceSession = {
        id: newId,
        courseSectionId: d.courseSectionId,
        sessionDate: d.sessionDate,
        sessionNumber: d.sessionNumber,
        periodsCount: d.periodsCount,
        topic: d.topic,
        room: d.room,
        sessionStatus: 'OPEN',
        takenBy: actor.userId,
        lockedBy: null,
        lockedAt: null,
        cancelledBy: null,
        cancelledAt: null,
        cancelReason: null,
        reopenCount: 0,
        lastReopenedBy: null,
        lastReopenedAt: null,
        lastReopenReason: null,
        notes: d.notes,
        createdBy: actor.userId,
        updatedBy: actor.userId,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      await client.query(
        `INSERT INTO "attendance_sessions" (
           "id", "course_section_id", "session_date", "session_number", "periods_count",
           "topic", "room", "session_status", "taken_by",
           "locked_by", "locked_at", "cancelled_by", "cancelled_at", "cancel_reason",
           "reopen_count", "last_reopened_by", "last_reopened_at", "last_reopen_reason",
           "notes", "created_by", "updated_by", "created_at", "updated_at"
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
        [
          createdSession.id,
          createdSession.courseSectionId,
          createdSession.sessionDate,
          createdSession.sessionNumber,
          createdSession.periodsCount,
          createdSession.topic,
          createdSession.room,
          createdSession.sessionStatus,
          createdSession.takenBy,
          createdSession.lockedBy,
          createdSession.lockedAt,
          createdSession.cancelledBy,
          createdSession.cancelledAt,
          createdSession.cancelReason,
          createdSession.reopenCount,
          createdSession.lastReopenedBy,
          createdSession.lastReopenedAt,
          createdSession.lastReopenReason,
          createdSession.notes,
          createdSession.createdBy,
          createdSession.updatedBy,
          createdSession.createdAt,
          createdSession.updatedAt,
        ]
      );

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'CREATE_ATTENDANCE_SESSION',
        entityType: 'ATTENDANCE_SESSION',
        target: `Buổi điểm danh ${d.courseSectionId} (${d.sessionDate} #${d.sessionNumber})`,
        details: `Tạo buổi điểm danh ${newId} cho lớp ${d.courseSectionId}, ngày ${d.sessionDate}, ca ${d.sessionNumber} (${d.periodsCount} tiết)`,
        entityId: newId,
        beforeJson: null,
        afterJson: createdSession,
      });

      const viewRes = await client.query(`${PG_SELECT_SESSION_VIEW_SQL} WHERE s."id" = $1 LIMIT 1`, [
        newId,
      ]);

      await client.query('COMMIT');
      return {
        success: true,
        data: mapPgRowToSessionView(viewRes.rows[0]),
        httpStatus: 201,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  return withAttendanceJsonWriteLock(async () => {
    const maps = await buildJsonAttendanceRefMaps();
    const sec = courseSectionId ? maps.sectionsById.get(courseSectionId) : undefined;
    const sessionDate = typeof input.sessionDate === 'string' ? input.sessionDate.trim() : '';
    const sessionNumber =
      typeof input.sessionNumber === 'number' && Number.isInteger(input.sessionNumber)
        ? input.sessionNumber
        : 1;

    const sectionRef: AttendanceSessionSectionContext | null = sec
      ? {
          courseSectionId: sec.id,
          sectionStatus: sec.status,
          sectionLecturerId: sec.lecturerId ?? null,
          slotAlreadyExists:
            Boolean(sessionDate) &&
            memorySessions.some(
              (s) =>
                s.courseSectionId === sec.id &&
                s.sessionDate === sessionDate &&
                s.sessionNumber === sessionNumber &&
                s.sessionStatus !== 'CANCELLED'
            ),
        }
      : null;

    const validation = validateCreateAttendanceSession(input, sectionRef, actor);
    if (!validation.valid || !validation.data) {
      return mapValidationFailure(validation.errors);
    }

    const d = validation.data;
    const nowIso = new Date().toISOString();
    const newId = generateSessionId();

    const createdSession: AttendanceSession = {
      id: newId,
      courseSectionId: d.courseSectionId,
      sessionDate: d.sessionDate,
      sessionNumber: d.sessionNumber,
      periodsCount: d.periodsCount,
      topic: d.topic,
      room: d.room,
      sessionStatus: 'OPEN',
      takenBy: actor.userId,
      lockedBy: null,
      lockedAt: null,
      cancelledBy: null,
      cancelledAt: null,
      cancelReason: null,
      reopenCount: 0,
      lastReopenedBy: null,
      lastReopenedAt: null,
      lastReopenReason: null,
      notes: d.notes,
      createdBy: actor.userId,
      updatedBy: actor.userId,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const prevSessions = [...memorySessions];
    try {
      memorySessions = [...memorySessions, createdSession];
      saveAttendanceAtomically(memorySessions, memoryRecords);
    } catch (err: any) {
      memorySessions = prevSessions;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể lưu buổi điểm danh xuống tệp JSON.',
        httpStatus: 500,
      };
    }

    await safeJsonAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'CREATE_ATTENDANCE_SESSION',
      target: `Buổi điểm danh ${d.courseSectionId} (${d.sessionDate} #${d.sessionNumber})`,
      details: `Tạo buổi điểm danh ${newId} cho lớp ${d.courseSectionId}, ngày ${d.sessionDate}, ca ${d.sessionNumber} (${d.periodsCount} tiết)`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'ATTENDANCE_SESSION',
      entityId: newId,
      beforeJson: null,
      afterJson: createdSession,
    });

    return {
      success: true,
      data: hydrateJsonSessionView(createdSession, maps),
      httpStatus: 201,
    };
  });
}

export async function updateAttendanceSession(
  id: string,
  input: UpdateAttendanceSessionInput & Record<string, unknown>,
  actor: AttendanceActorContext
): Promise<AttendanceRepositoryResult<AttendanceSessionView>> {
  if (actor.role === 'STUDENT') {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Sinh viên không có quyền chỉnh sửa buổi điểm danh.',
      httpStatus: 403,
    };
  }

  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'SESSION_NOT_FOUND',
      message: 'Không tìm thấy buổi điểm danh.',
      httpStatus: 404,
    };
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const peekRes = await client.query(
        `SELECT "course_section_id" FROM "attendance_sessions" WHERE "id" = $1`,
        [cleanId]
      );
      if (peekRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi điểm danh.',
          httpStatus: 404,
        };
      }
      const peekSectionId = String(peekRes.rows[0].course_section_id);

      // Canonical lock order: Level 1 course_sections (FOR SHARE) -> Level 3 attendance_sessions (FOR UPDATE)
      const secRes = await client.query(
        `SELECT "id", "status", "lecturer_id" FROM "course_sections" WHERE "id" = $1 FOR SHARE`,
        [peekSectionId]
      );
      const lockRes = await client.query(
        `SELECT * FROM "attendance_sessions" WHERE "id" = $1 FOR UPDATE`,
        [cleanId]
      );
      if (lockRes.rows.length === 0 || secRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi điểm danh.',
          httpStatus: 404,
        };
      }

      const existing = mapPgRowToSession(lockRes.rows[0]);
      const secRow = secRes.rows[0];

      const nextDate =
        input.sessionDate === undefined
          ? existing.sessionDate
          : typeof input.sessionDate === 'string'
            ? input.sessionDate.trim()
            : '';
      const nextNumber =
        input.sessionNumber === undefined
          ? existing.sessionNumber
          : typeof input.sessionNumber === 'number' && Number.isInteger(input.sessionNumber)
            ? input.sessionNumber
            : existing.sessionNumber;

      const slotChanged = nextDate !== existing.sessionDate || nextNumber !== existing.sessionNumber;
      let slotAlreadyExists = false;
      if (slotChanged && nextDate) {
        await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
          `att_slot:${existing.courseSectionId}:${nextDate}:${nextNumber}`,
        ]);
        const dupRes = await client.query(
          `SELECT EXISTS(
             SELECT 1 FROM "attendance_sessions"
              WHERE "course_section_id" = $1
                AND "session_date" = $2
                AND "session_number" = $3
                AND "session_status" <> 'CANCELLED'
                AND "id" <> $4
           ) AS exists_flag`,
          [existing.courseSectionId, nextDate, nextNumber, existing.id]
        );
        slotAlreadyExists = Boolean(dupRes.rows[0]?.exists_flag);
      }

      const statRes = await client.query(
        `SELECT
           COUNT(*)::int AS recorded_count,
           COALESCE(MAX("missed_periods"), 0)::int AS max_missed,
           BOOL_OR("attendance_status" = 'LATE') AS has_late,
           COALESCE(MAX("missed_periods") FILTER (WHERE "attendance_status" = 'LATE'), 0)::int AS max_late_missed
         FROM "attendance_records"
        WHERE "session_id" = $1`,
        [existing.id]
      );
      const st = statRes.rows[0] || {};

      const sectionRef: AttendanceSessionSectionContext = {
        courseSectionId: existing.courseSectionId,
        sectionStatus: secRow.status as CourseSectionStatus,
        sectionLecturerId: secRow.lecturer_id ?? null,
        slotAlreadyExists,
        recordedCount: Number(st.recorded_count ?? 0),
        maxRecordedMissedPeriods: Number(st.max_missed ?? 0),
        hasLateRecord: Boolean(st.has_late),
        maxLateRecordedMissedPeriods: Number(st.max_late_missed ?? 0),
      };

      const validation = validateUpdateAttendanceSession(existing, input, sectionRef, actor);
      if (!validation.valid || !validation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      const d = validation.data;
      const nowIso = new Date().toISOString();
      const updatedSession: AttendanceSession = {
        ...existing,
        sessionDate: d.sessionDate,
        sessionNumber: d.sessionNumber,
        periodsCount: d.periodsCount,
        topic: d.topic,
        room: d.room,
        notes: d.notes,
        updatedBy: actor.userId,
        updatedAt: nowIso,
      };

      await client.query(
        `UPDATE "attendance_sessions"
            SET "session_date" = $1,
                "session_number" = $2,
                "periods_count" = $3,
                "topic" = $4,
                "room" = $5,
                "notes" = $6,
                "updated_by" = $7,
                "updated_at" = $8
          WHERE "id" = $9`,
        [
          updatedSession.sessionDate,
          updatedSession.sessionNumber,
          updatedSession.periodsCount,
          updatedSession.topic,
          updatedSession.room,
          updatedSession.notes,
          updatedSession.updatedBy,
          updatedSession.updatedAt,
          existing.id,
        ]
      );

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'UPDATE_ATTENDANCE_SESSION',
        entityType: 'ATTENDANCE_SESSION',
        target: `Buổi điểm danh ${existing.id}`,
        details: `Cập nhật buổi điểm danh ${existing.id} (${updatedSession.sessionDate} #${updatedSession.sessionNumber}, ${updatedSession.periodsCount} tiết)`,
        entityId: existing.id,
        beforeJson: existing,
        afterJson: updatedSession,
      });

      const viewRes = await client.query(`${PG_SELECT_SESSION_VIEW_SQL} WHERE s."id" = $1 LIMIT 1`, [
        existing.id,
      ]);

      await client.query('COMMIT');
      return {
        success: true,
        data: mapPgRowToSessionView(viewRes.rows[0]),
        httpStatus: 200,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  return withAttendanceJsonWriteLock(async () => {
    const idx = memorySessions.findIndex((s) => s.id === cleanId);
    if (idx === -1) {
      return {
        success: false,
        errorCode: 'SESSION_NOT_FOUND',
        message: 'Không tìm thấy buổi điểm danh.',
        httpStatus: 404,
      };
    }

    const existing = memorySessions[idx];
    const maps = await buildJsonAttendanceRefMaps();
    const sec = maps.sectionsById.get(existing.courseSectionId);
    if (!sec) {
      return {
        success: false,
        errorCode: 'INVALID_REFERENCE_SECTION',
        message: 'Lớp học phần của buổi điểm danh không tồn tại.',
        httpStatus: 400,
      };
    }

    const nextDate =
      input.sessionDate === undefined
        ? existing.sessionDate
        : typeof input.sessionDate === 'string'
          ? input.sessionDate.trim()
          : '';
    const nextNumber =
      input.sessionNumber === undefined
        ? existing.sessionNumber
        : typeof input.sessionNumber === 'number' && Number.isInteger(input.sessionNumber)
          ? input.sessionNumber
          : existing.sessionNumber;

    const slotAlreadyExists =
      Boolean(nextDate) &&
      memorySessions.some(
        (s) =>
          s.id !== existing.id &&
          s.courseSectionId === existing.courseSectionId &&
          s.sessionDate === nextDate &&
          s.sessionNumber === nextNumber &&
          s.sessionStatus !== 'CANCELLED'
      );

    const countersMap = buildSessionCountersMap(memoryRecords);
    const counters = countersMap.get(existing.id);

    const sectionRef: AttendanceSessionSectionContext = {
      courseSectionId: existing.courseSectionId,
      sectionStatus: sec.status,
      sectionLecturerId: sec.lecturerId ?? null,
      slotAlreadyExists,
      recordedCount: counters?.recordedCount ?? 0,
      maxRecordedMissedPeriods: counters?.maxRecordedMissedPeriods ?? 0,
      hasLateRecord: counters?.hasLateRecord ?? false,
      maxLateRecordedMissedPeriods: counters?.maxLateRecordedMissedPeriods ?? 0,
    };

    const validation = validateUpdateAttendanceSession(existing, input, sectionRef, actor);
    if (!validation.valid || !validation.data) {
      return mapValidationFailure(validation.errors);
    }

    const d = validation.data;
    const nowIso = new Date().toISOString();
    const updatedSession: AttendanceSession = {
      ...existing,
      sessionDate: d.sessionDate,
      sessionNumber: d.sessionNumber,
      periodsCount: d.periodsCount,
      topic: d.topic,
      room: d.room,
      notes: d.notes,
      updatedBy: actor.userId,
      updatedAt: nowIso,
    };

    const prevSessions = [...memorySessions];
    try {
      const nextSessions = [...memorySessions];
      nextSessions[idx] = updatedSession;
      memorySessions = nextSessions;
      saveAttendanceAtomically(memorySessions, memoryRecords);
    } catch (err: any) {
      memorySessions = prevSessions;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể cập nhật buổi điểm danh xuống tệp JSON.',
        httpStatus: 500,
      };
    }

    await safeJsonAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'UPDATE_ATTENDANCE_SESSION',
      target: `Buổi điểm danh ${existing.id}`,
      details: `Cập nhật buổi điểm danh ${existing.id} (${updatedSession.sessionDate} #${updatedSession.sessionNumber}, ${updatedSession.periodsCount} tiết)`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'ATTENDANCE_SESSION',
      entityId: existing.id,
      beforeJson: existing,
      afterJson: updatedSession,
    });

    return {
      success: true,
      data: hydrateJsonSessionView(updatedSession, maps, counters),
      httpStatus: 200,
    };
  });
}

export async function lockAttendanceSession(
  id: string,
  input: LockAttendanceSessionInput | undefined,
  actor: AttendanceActorContext
): Promise<AttendanceRepositoryResult<AttendanceSessionView>> {
  if (actor.role === 'STUDENT') {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Sinh viên không có quyền chốt buổi điểm danh.',
      httpStatus: 403,
    };
  }

  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'SESSION_NOT_FOUND',
      message: 'Không tìm thấy buổi điểm danh.',
      httpStatus: 404,
    };
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const peekRes = await client.query(
        `SELECT "course_section_id" FROM "attendance_sessions" WHERE "id" = $1`,
        [cleanId]
      );
      if (peekRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi điểm danh.',
          httpStatus: 404,
        };
      }

      const secRes = await client.query(
        `SELECT "id", "status", "lecturer_id" FROM "course_sections" WHERE "id" = $1 FOR SHARE`,
        [peekRes.rows[0].course_section_id]
      );
      const lockRes = await client.query(
        `SELECT * FROM "attendance_sessions" WHERE "id" = $1 FOR UPDATE`,
        [cleanId]
      );
      if (lockRes.rows.length === 0 || secRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi điểm danh.',
          httpStatus: 404,
        };
      }

      const existing = mapPgRowToSession(lockRes.rows[0]);
      const secRow = secRes.rows[0];
      const sectionRef: AttendanceSessionSectionContext = {
        courseSectionId: existing.courseSectionId,
        sectionStatus: secRow.status as CourseSectionStatus,
        sectionLecturerId: secRow.lecturer_id ?? null,
      };

      const validation = validateLockAttendanceSession(existing, input, sectionRef, actor);
      if (!validation.valid || !validation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      const nowIso = new Date().toISOString();
      const nextNotes = validation.data.notes;

      await client.query(
        `UPDATE "attendance_sessions"
            SET "session_status" = 'LOCKED',
                "locked_by" = $1,
                "locked_at" = $2,
                "notes" = $3,
                "updated_by" = $1,
                "updated_at" = $2
          WHERE "id" = $4`,
        [actor.userId, nowIso, nextNotes, existing.id]
      );

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'LOCK_ATTENDANCE_SESSION',
        entityType: 'ATTENDANCE_SESSION',
        target: `Buổi điểm danh ${existing.id}`,
        details: `Chốt khóa (LOCKED) buổi điểm danh ${existing.id} (${existing.sessionDate} #${existing.sessionNumber})`,
        entityId: existing.id,
        beforeJson: {
          sessionStatus: existing.sessionStatus,
          lockedBy: existing.lockedBy,
          lockedAt: existing.lockedAt,
          notes: existing.notes,
        },
        afterJson: {
          sessionStatus: 'LOCKED',
          lockedBy: actor.userId,
          lockedAt: nowIso,
          notes: nextNotes,
        },
      });

      const viewRes = await client.query(`${PG_SELECT_SESSION_VIEW_SQL} WHERE s."id" = $1 LIMIT 1`, [
        existing.id,
      ]);

      await client.query('COMMIT');
      return {
        success: true,
        data: mapPgRowToSessionView(viewRes.rows[0]),
        httpStatus: 200,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  return withAttendanceJsonWriteLock(async () => {
    const idx = memorySessions.findIndex((s) => s.id === cleanId);
    if (idx === -1) {
      return {
        success: false,
        errorCode: 'SESSION_NOT_FOUND',
        message: 'Không tìm thấy buổi điểm danh.',
        httpStatus: 404,
      };
    }

    const existing = memorySessions[idx];
    const maps = await buildJsonAttendanceRefMaps();
    const sec = maps.sectionsById.get(existing.courseSectionId);
    if (!sec) {
      return {
        success: false,
        errorCode: 'INVALID_REFERENCE_SECTION',
        message: 'Lớp học phần của buổi điểm danh không tồn tại.',
        httpStatus: 400,
      };
    }

    const sectionRef: AttendanceSessionSectionContext = {
      courseSectionId: existing.courseSectionId,
      sectionStatus: sec.status,
      sectionLecturerId: sec.lecturerId ?? null,
    };

    const validation = validateLockAttendanceSession(existing, input, sectionRef, actor);
    if (!validation.valid || !validation.data) {
      return mapValidationFailure(validation.errors);
    }

    const nowIso = new Date().toISOString();
    const updatedSession: AttendanceSession = {
      ...existing,
      sessionStatus: 'LOCKED',
      lockedBy: actor.userId,
      lockedAt: nowIso,
      notes: validation.data.notes,
      updatedBy: actor.userId,
      updatedAt: nowIso,
    };

    const prevSessions = [...memorySessions];
    try {
      const nextSessions = [...memorySessions];
      nextSessions[idx] = updatedSession;
      memorySessions = nextSessions;
      saveAttendanceAtomically(memorySessions, memoryRecords);
    } catch (err: any) {
      memorySessions = prevSessions;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể chốt buổi điểm danh xuống tệp JSON.',
        httpStatus: 500,
      };
    }

    await safeJsonAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'LOCK_ATTENDANCE_SESSION',
      target: `Buổi điểm danh ${existing.id}`,
      details: `Chốt khóa (LOCKED) buổi điểm danh ${existing.id} (${existing.sessionDate} #${existing.sessionNumber})`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'ATTENDANCE_SESSION',
      entityId: existing.id,
      beforeJson: {
        sessionStatus: existing.sessionStatus,
        lockedBy: existing.lockedBy,
        lockedAt: existing.lockedAt,
        notes: existing.notes,
      },
      afterJson: {
        sessionStatus: 'LOCKED',
        lockedBy: actor.userId,
        lockedAt: nowIso,
        notes: updatedSession.notes,
      },
    });

    const countersMap = buildSessionCountersMap(memoryRecords);
    return {
      success: true,
      data: hydrateJsonSessionView(updatedSession, maps, countersMap.get(updatedSession.id)),
      httpStatus: 200,
    };
  });
}

export async function reopenAttendanceSession(
  id: string,
  input: ReopenAttendanceSessionInput,
  actor: AttendanceActorContext
): Promise<AttendanceRepositoryResult<AttendanceSessionView>> {
  if (!canRoleReopenAttendanceSession(actor.role)) {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Chỉ ADMIN mới có quyền mở lại (REOPEN) buổi điểm danh đã chốt.',
      httpStatus: 403,
    };
  }

  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'SESSION_NOT_FOUND',
      message: 'Không tìm thấy buổi điểm danh.',
      httpStatus: 404,
    };
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const peekRes = await client.query(
        `SELECT "course_section_id" FROM "attendance_sessions" WHERE "id" = $1`,
        [cleanId]
      );
      if (peekRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi điểm danh.',
          httpStatus: 404,
        };
      }

      const secRes = await client.query(
        `SELECT "id", "status", "lecturer_id" FROM "course_sections" WHERE "id" = $1 FOR SHARE`,
        [peekRes.rows[0].course_section_id]
      );
      const lockRes = await client.query(
        `SELECT * FROM "attendance_sessions" WHERE "id" = $1 FOR UPDATE`,
        [cleanId]
      );
      if (lockRes.rows.length === 0 || secRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi điểm danh.',
          httpStatus: 404,
        };
      }

      const existing = mapPgRowToSession(lockRes.rows[0]);
      const secRow = secRes.rows[0];
      const sectionRef: AttendanceSessionSectionContext = {
        courseSectionId: existing.courseSectionId,
        sectionStatus: secRow.status as CourseSectionStatus,
        sectionLecturerId: secRow.lecturer_id ?? null,
      };

      const validation = validateReopenAttendanceSession(existing, input, sectionRef, actor);
      if (!validation.valid || !validation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      const nowIso = new Date().toISOString();
      const nextReopenCount = existing.reopenCount + 1;
      const reason = validation.data.reason;

      await client.query(
        `UPDATE "attendance_sessions"
            SET "session_status" = 'OPEN',
                "locked_by" = NULL,
                "locked_at" = NULL,
                "reopen_count" = $1,
                "last_reopened_by" = $2,
                "last_reopened_at" = $3,
                "last_reopen_reason" = $4,
                "updated_by" = $2,
                "updated_at" = $3
          WHERE "id" = $5`,
        [nextReopenCount, actor.userId, nowIso, reason, existing.id]
      );

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'REOPEN_ATTENDANCE_SESSION',
        entityType: 'ATTENDANCE_SESSION',
        target: `Buổi điểm danh ${existing.id}`,
        details: `Mở lại (REOPEN #${nextReopenCount}) buổi điểm danh ${existing.id} (${existing.sessionDate} #${existing.sessionNumber})`,
        entityId: existing.id,
        beforeJson: {
          sessionStatus: existing.sessionStatus,
          lockedBy: existing.lockedBy,
          lockedAt: existing.lockedAt,
          reopenCount: existing.reopenCount,
        },
        afterJson: {
          sessionStatus: 'OPEN',
          lockedBy: null,
          lockedAt: null,
          reopenCount: nextReopenCount,
          lastReopenedBy: actor.userId,
          lastReopenedAt: nowIso,
        },
        reason,
      });

      const viewRes = await client.query(`${PG_SELECT_SESSION_VIEW_SQL} WHERE s."id" = $1 LIMIT 1`, [
        existing.id,
      ]);

      await client.query('COMMIT');
      return {
        success: true,
        data: mapPgRowToSessionView(viewRes.rows[0]),
        httpStatus: 200,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  return withAttendanceJsonWriteLock(async () => {
    const idx = memorySessions.findIndex((s) => s.id === cleanId);
    if (idx === -1) {
      return {
        success: false,
        errorCode: 'SESSION_NOT_FOUND',
        message: 'Không tìm thấy buổi điểm danh.',
        httpStatus: 404,
      };
    }

    const existing = memorySessions[idx];
    const maps = await buildJsonAttendanceRefMaps();
    const sec = maps.sectionsById.get(existing.courseSectionId);
    if (!sec) {
      return {
        success: false,
        errorCode: 'INVALID_REFERENCE_SECTION',
        message: 'Lớp học phần của buổi điểm danh không tồn tại.',
        httpStatus: 400,
      };
    }

    const sectionRef: AttendanceSessionSectionContext = {
      courseSectionId: existing.courseSectionId,
      sectionStatus: sec.status,
      sectionLecturerId: sec.lecturerId ?? null,
    };

    const validation = validateReopenAttendanceSession(existing, input, sectionRef, actor);
    if (!validation.valid || !validation.data) {
      return mapValidationFailure(validation.errors);
    }

    const nowIso = new Date().toISOString();
    const nextReopenCount = existing.reopenCount + 1;
    const reason = validation.data.reason;
    const updatedSession: AttendanceSession = {
      ...existing,
      sessionStatus: 'OPEN',
      lockedBy: null,
      lockedAt: null,
      reopenCount: nextReopenCount,
      lastReopenedBy: actor.userId,
      lastReopenedAt: nowIso,
      lastReopenReason: reason,
      updatedBy: actor.userId,
      updatedAt: nowIso,
    };

    const prevSessions = [...memorySessions];
    try {
      const nextSessions = [...memorySessions];
      nextSessions[idx] = updatedSession;
      memorySessions = nextSessions;
      saveAttendanceAtomically(memorySessions, memoryRecords);
    } catch (err: any) {
      memorySessions = prevSessions;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể mở lại buổi điểm danh xuống tệp JSON.',
        httpStatus: 500,
      };
    }

    await safeJsonAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'REOPEN_ATTENDANCE_SESSION',
      target: `Buổi điểm danh ${existing.id}`,
      details: `Mở lại (REOPEN #${nextReopenCount}) buổi điểm danh ${existing.id} (${existing.sessionDate} #${existing.sessionNumber})`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'ATTENDANCE_SESSION',
      entityId: existing.id,
      beforeJson: {
        sessionStatus: existing.sessionStatus,
        lockedBy: existing.lockedBy,
        lockedAt: existing.lockedAt,
        reopenCount: existing.reopenCount,
      },
      afterJson: {
        sessionStatus: 'OPEN',
        lockedBy: null,
        lockedAt: null,
        reopenCount: nextReopenCount,
        lastReopenedBy: actor.userId,
        lastReopenedAt: nowIso,
      },
      reason,
    });

    const countersMap = buildSessionCountersMap(memoryRecords);
    return {
      success: true,
      data: hydrateJsonSessionView(updatedSession, maps, countersMap.get(updatedSession.id)),
      httpStatus: 200,
    };
  });
}

export async function cancelAttendanceSession(
  id: string,
  input: CancelAttendanceSessionInput,
  actor: AttendanceActorContext
): Promise<AttendanceRepositoryResult<AttendanceSessionView>> {
  if (actor.role === 'STUDENT') {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Sinh viên không có quyền hủy buổi điểm danh.',
      httpStatus: 403,
    };
  }

  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'SESSION_NOT_FOUND',
      message: 'Không tìm thấy buổi điểm danh.',
      httpStatus: 404,
    };
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const peekRes = await client.query(
        `SELECT "course_section_id" FROM "attendance_sessions" WHERE "id" = $1`,
        [cleanId]
      );
      if (peekRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi điểm danh.',
          httpStatus: 404,
        };
      }

      const secRes = await client.query(
        `SELECT "id", "status", "lecturer_id" FROM "course_sections" WHERE "id" = $1 FOR SHARE`,
        [peekRes.rows[0].course_section_id]
      );
      const lockRes = await client.query(
        `SELECT * FROM "attendance_sessions" WHERE "id" = $1 FOR UPDATE`,
        [cleanId]
      );
      if (lockRes.rows.length === 0 || secRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi điểm danh.',
          httpStatus: 404,
        };
      }

      const existing = mapPgRowToSession(lockRes.rows[0]);
      const secRow = secRes.rows[0];

      const cntRes = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM "attendance_records" WHERE "session_id" = $1`,
        [existing.id]
      );

      const sectionRef: AttendanceSessionSectionContext = {
        courseSectionId: existing.courseSectionId,
        sectionStatus: secRow.status as CourseSectionStatus,
        sectionLecturerId: secRow.lecturer_id ?? null,
        recordedCount: Number(cntRes.rows[0]?.cnt ?? 0),
      };

      const validation = validateCancelAttendanceSession(existing, input, sectionRef, actor);
      if (!validation.valid || !validation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      const nowIso = new Date().toISOString();
      const reason = validation.data.reason;

      await client.query(
        `UPDATE "attendance_sessions"
            SET "session_status" = 'CANCELLED',
                "cancelled_by" = $1,
                "cancelled_at" = $2,
                "cancel_reason" = $3,
                "updated_by" = $1,
                "updated_at" = $2
          WHERE "id" = $4`,
        [actor.userId, nowIso, reason, existing.id]
      );

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'CANCEL_ATTENDANCE_SESSION',
        entityType: 'ATTENDANCE_SESSION',
        target: `Buổi điểm danh ${existing.id}`,
        details: `Hủy (CANCELLED) buổi điểm danh ${existing.id} (${existing.sessionDate} #${existing.sessionNumber})`,
        entityId: existing.id,
        beforeJson: { sessionStatus: existing.sessionStatus },
        afterJson: {
          sessionStatus: 'CANCELLED',
          cancelledBy: actor.userId,
          cancelledAt: nowIso,
          cancelReason: reason,
        },
        reason,
      });

      const viewRes = await client.query(`${PG_SELECT_SESSION_VIEW_SQL} WHERE s."id" = $1 LIMIT 1`, [
        existing.id,
      ]);

      await client.query('COMMIT');
      return {
        success: true,
        data: mapPgRowToSessionView(viewRes.rows[0]),
        httpStatus: 200,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  return withAttendanceJsonWriteLock(async () => {
    const idx = memorySessions.findIndex((s) => s.id === cleanId);
    if (idx === -1) {
      return {
        success: false,
        errorCode: 'SESSION_NOT_FOUND',
        message: 'Không tìm thấy buổi điểm danh.',
        httpStatus: 404,
      };
    }

    const existing = memorySessions[idx];
    const maps = await buildJsonAttendanceRefMaps();
    const sec = maps.sectionsById.get(existing.courseSectionId);
    if (!sec) {
      return {
        success: false,
        errorCode: 'INVALID_REFERENCE_SECTION',
        message: 'Lớp học phần của buổi điểm danh không tồn tại.',
        httpStatus: 400,
      };
    }

    const recordedCount = memoryRecords.filter((r) => r.sessionId === existing.id).length;
    const sectionRef: AttendanceSessionSectionContext = {
      courseSectionId: existing.courseSectionId,
      sectionStatus: sec.status,
      sectionLecturerId: sec.lecturerId ?? null,
      recordedCount,
    };

    const validation = validateCancelAttendanceSession(existing, input, sectionRef, actor);
    if (!validation.valid || !validation.data) {
      return mapValidationFailure(validation.errors);
    }

    const nowIso = new Date().toISOString();
    const reason = validation.data.reason;
    const updatedSession: AttendanceSession = {
      ...existing,
      sessionStatus: 'CANCELLED',
      cancelledBy: actor.userId,
      cancelledAt: nowIso,
      cancelReason: reason,
      updatedBy: actor.userId,
      updatedAt: nowIso,
    };

    const prevSessions = [...memorySessions];
    try {
      const nextSessions = [...memorySessions];
      nextSessions[idx] = updatedSession;
      memorySessions = nextSessions;
      saveAttendanceAtomically(memorySessions, memoryRecords);
    } catch (err: any) {
      memorySessions = prevSessions;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể hủy buổi điểm danh xuống tệp JSON.',
        httpStatus: 500,
      };
    }

    await safeJsonAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'CANCEL_ATTENDANCE_SESSION',
      target: `Buổi điểm danh ${existing.id}`,
      details: `Hủy (CANCELLED) buổi điểm danh ${existing.id} (${existing.sessionDate} #${existing.sessionNumber})`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'ATTENDANCE_SESSION',
      entityId: existing.id,
      beforeJson: { sessionStatus: existing.sessionStatus },
      afterJson: {
        sessionStatus: 'CANCELLED',
        cancelledBy: actor.userId,
        cancelledAt: nowIso,
        cancelReason: reason,
      },
      reason,
    });

    return {
      success: true,
      data: hydrateJsonSessionView(updatedSession, maps),
      httpStatus: 200,
    };
  });
}

export async function deleteAttendanceSession(
  id: string,
  actor: AttendanceActorContext
): Promise<AttendanceRepositoryResult<{ id: string }>> {
  if (!canRoleDeleteAttendanceSession(actor.role)) {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Chỉ ADMIN mới có quyền xóa buổi điểm danh.',
      httpStatus: 403,
    };
  }

  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'SESSION_NOT_FOUND',
      message: 'Không tìm thấy buổi điểm danh.',
      httpStatus: 404,
    };
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const lockRes = await client.query(
        `SELECT * FROM "attendance_sessions" WHERE "id" = $1 FOR UPDATE`,
        [cleanId]
      );
      if (lockRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi điểm danh.',
          httpStatus: 404,
        };
      }

      const existing = mapPgRowToSession(lockRes.rows[0]);
      const cntRes = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM "attendance_records" WHERE "session_id" = $1`,
        [existing.id]
      );
      const recordedCount = Number(cntRes.rows[0]?.cnt ?? 0);

      const validation = validateDeleteAttendanceSession(existing, { recordedCount }, actor);
      if (!validation.valid) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      await client.query(`DELETE FROM "attendance_sessions" WHERE "id" = $1`, [existing.id]);

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'DELETE_ATTENDANCE_SESSION',
        entityType: 'ATTENDANCE_SESSION',
        target: `Buổi điểm danh ${existing.id}`,
        details: `Xóa buổi điểm danh ${existing.id} (trạng thái ${existing.sessionStatus})`,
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

  return withAttendanceJsonWriteLock(async () => {
    const idx = memorySessions.findIndex((s) => s.id === cleanId);
    if (idx === -1) {
      return {
        success: false,
        errorCode: 'SESSION_NOT_FOUND',
        message: 'Không tìm thấy buổi điểm danh.',
        httpStatus: 404,
      };
    }

    const existing = memorySessions[idx];
    const recordedCount = memoryRecords.filter((r) => r.sessionId === existing.id).length;
    const validation = validateDeleteAttendanceSession(existing, { recordedCount }, actor);
    if (!validation.valid) {
      return mapValidationFailure(validation.errors);
    }

    const prevSessions = [...memorySessions];
    try {
      memorySessions = memorySessions.filter((s) => s.id !== existing.id);
      saveAttendanceAtomically(memorySessions, memoryRecords);
    } catch (err: any) {
      memorySessions = prevSessions;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể xóa buổi điểm danh trong tệp JSON.',
        httpStatus: 500,
      };
    }

    await safeJsonAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'DELETE_ATTENDANCE_SESSION',
      target: `Buổi điểm danh ${existing.id}`,
      details: `Xóa buổi điểm danh ${existing.id} (trạng thái ${existing.sessionStatus})`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'ATTENDANCE_SESSION',
      entityId: existing.id,
      beforeJson: existing,
      afterJson: null,
    });

    return { success: true, data: { id: existing.id }, httpStatus: 200 };
  });
}

// ============================================================================
// RECORD READ OPERATIONS
// ============================================================================

export async function listAttendanceRecords(
  filter: AttendanceRecordFilterQuery,
  actor: AttendanceActorContext
): Promise<AttendanceRepositoryResult<AttendanceRecordView[]>> {
  const actorStudentCode = resolveActorStudentCode(actor);
  const effectiveMaSV =
    actor.role === 'STUDENT' ? actorStudentCode : filter.maSV?.trim() || undefined;
  const effectiveLecturerId =
    actor.role === 'LECTURER' ? actor.userId : filter.lecturerId?.trim() || undefined;

  if (actor.role === 'STUDENT' && !effectiveMaSV) {
    return { success: true, data: [], httpStatus: 200 };
  }

  if (pool) {
    try {
      const conditions: string[] = [];
      const params: unknown[] = [];
      const push = (val: unknown) => {
        params.push(val);
        return `$${params.length}`;
      };

      if (filter.sessionId?.trim()) {
        conditions.push(`r."session_id" = ${push(filter.sessionId.trim())}`);
      }
      if (filter.enrollmentId?.trim()) {
        conditions.push(`r."enrollment_id" = ${push(filter.enrollmentId.trim())}`);
      }
      if (filter.courseSectionId?.trim()) {
        conditions.push(`s."course_section_id" = ${push(filter.courseSectionId.trim())}`);
      }
      if (effectiveMaSV) {
        conditions.push(`LOWER(BTRIM(e."ma_sv")) = LOWER(BTRIM(${push(effectiveMaSV)}))`);
      }
      if (filter.maMH?.trim()) {
        conditions.push(`cs."ma_mh" = ${push(filter.maMH.trim())}`);
      }
      if (filter.hocKyId?.trim()) {
        conditions.push(`cs."hoc_ky_id" = ${push(filter.hocKyId.trim())}`);
      }
      if (filter.namHocId?.trim()) {
        conditions.push(`hk."nam_hoc_id" = ${push(filter.namHocId.trim())}`);
      }
      if (filter.lopId?.trim()) {
        conditions.push(`sv."lop_id" = ${push(filter.lopId.trim())}`);
      }
      if (effectiveLecturerId) {
        conditions.push(`cs."lecturer_id" = ${push(effectiveLecturerId)}`);
      }
      if (filter.attendanceStatus) {
        conditions.push(`r."attendance_status" = ${push(filter.attendanceStatus)}`);
      }
      if (filter.fromDate?.trim()) {
        conditions.push(`s."session_date" >= ${push(filter.fromDate.trim())}`);
      }
      if (filter.toDate?.trim()) {
        conditions.push(`s."session_date" <= ${push(filter.toDate.trim())}`);
      }
      if (filter.search?.trim()) {
        const pattern = `%${filter.search.trim().toLowerCase()}%`;
        const p = push(pattern);
        conditions.push(
          `(LOWER(e."ma_sv") LIKE ${p} OR LOWER(COALESCE(sv."ho_ten", '')) LIKE ${p} OR LOWER(COALESCE(cs."section_code", '')) LIKE ${p} OR LOWER(COALESCE(mh."ten_mh", '')) LIKE ${p})`
        );
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const res = await pool.query(
        `${PG_SELECT_RECORD_VIEW_SQL} ${whereClause}
         ORDER BY s."session_date" DESC, s."session_number" DESC, e."ma_sv" ASC`,
        params
      );

      return {
        success: true,
        data: res.rows.map(mapPgRowToRecordView),
        httpStatus: 200,
      };
    } catch (err) {
      return mapPgError(err);
    }
  }

  const maps = await buildJsonAttendanceRefMaps();
  const sessionById = new Map<string, AttendanceSession>();
  for (const s of memorySessions) sessionById.set(s.id, s);

  const searchLower = filter.search?.trim().toLowerCase() || '';
  const maSVLower = effectiveMaSV?.toLowerCase();

  const views = memoryRecords
    .map((r) => hydrateJsonRecordView(r, sessionById, maps))
    .filter((v) => {
      if (filter.sessionId?.trim() && v.sessionId !== filter.sessionId.trim()) return false;
      if (filter.enrollmentId?.trim() && v.enrollmentId !== filter.enrollmentId.trim()) return false;
      if (filter.courseSectionId?.trim() && v.courseSectionId !== filter.courseSectionId.trim()) {
        return false;
      }
      if (maSVLower && (v.maSV || '').trim().toLowerCase() !== maSVLower) return false;
      if (filter.maMH?.trim() && v.maMH !== filter.maMH.trim()) return false;
      if (filter.hocKyId?.trim() && v.hocKyId !== filter.hocKyId.trim()) return false;
      if (filter.namHocId?.trim() && v.namHocId !== filter.namHocId.trim()) return false;
      if (filter.lopId?.trim() && v.lopIdSV !== filter.lopId.trim()) return false;
      if (effectiveLecturerId && v.lecturerId !== effectiveLecturerId) return false;
      if (filter.attendanceStatus && v.attendanceStatus !== filter.attendanceStatus) return false;
      if (filter.fromDate?.trim() && (v.sessionDate || '') < filter.fromDate.trim()) return false;
      if (filter.toDate?.trim() && (v.sessionDate || '') > filter.toDate.trim()) return false;
      if (searchLower) {
        const hay = `${v.maSV || ''} ${v.hoTenSV || ''} ${v.sectionCode || ''} ${v.tenMH || ''}`.toLowerCase();
        if (!hay.includes(searchLower)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const dCmp = (b.sessionDate || '').localeCompare(a.sessionDate || '');
      if (dCmp !== 0) return dCmp;
      if ((b.sessionNumber || 0) !== (a.sessionNumber || 0)) {
        return (b.sessionNumber || 0) - (a.sessionNumber || 0);
      }
      return (a.maSV || '').localeCompare(b.maSV || '');
    });

  return { success: true, data: views, httpStatus: 200 };
}

export async function getAttendanceRecordById(
  id: string,
  actor: AttendanceActorContext
): Promise<AttendanceRepositoryResult<AttendanceRecordView>> {
  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'RECORD_NOT_FOUND',
      message: 'Không tìm thấy bản ghi điểm danh.',
      httpStatus: 404,
    };
  }

  const actorStudentCode = resolveActorStudentCode(actor);

  if (pool) {
    try {
      const res = await pool.query(`${PG_SELECT_RECORD_VIEW_SQL} WHERE r."id" = $1 LIMIT 1`, [
        cleanId,
      ]);
      if (res.rows.length === 0) {
        return {
          success: false,
          errorCode: 'RECORD_NOT_FOUND',
          message: 'Không tìm thấy bản ghi điểm danh.',
          httpStatus: 404,
        };
      }
      const view = mapPgRowToRecordView(res.rows[0]);
      if (
        !canRoleViewAttendanceRecord(actor.role, actor.userId, {
          sectionLecturerId: view.lecturerId,
          enrollmentMaSV: view.maSV,
          actorStudentCode,
        })
      ) {
        return {
          success: false,
          errorCode: 'FORBIDDEN_ROLE',
          message: 'Bạn không có quyền xem bản ghi điểm danh này.',
          httpStatus: 403,
        };
      }
      return { success: true, data: view, httpStatus: 200 };
    } catch (err) {
      return mapPgError(err);
    }
  }

  const found = memoryRecords.find((r) => r.id === cleanId);
  if (!found) {
    return {
      success: false,
      errorCode: 'RECORD_NOT_FOUND',
      message: 'Không tìm thấy bản ghi điểm danh.',
      httpStatus: 404,
    };
  }

  const maps = await buildJsonAttendanceRefMaps();
  const sessionById = new Map<string, AttendanceSession>();
  for (const s of memorySessions) sessionById.set(s.id, s);
  const view = hydrateJsonRecordView(found, sessionById, maps);

  if (
    !canRoleViewAttendanceRecord(actor.role, actor.userId, {
      sectionLecturerId: view.lecturerId,
      enrollmentMaSV: view.maSV,
      actorStudentCode,
    })
  ) {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Bạn không có quyền xem bản ghi điểm danh này.',
      httpStatus: 403,
    };
  }

  return { success: true, data: view, httpStatus: 200 };
}

// ============================================================================
// BULK ROLL-CALL TRANSACTION (ALL-OR-NOTHING IDEMPOTENT UPSERT, <= 500)
// ============================================================================

export async function bulkMarkAttendance(
  sessionId: string,
  input: BulkMarkAttendanceInput & { policyVersion?: number },
  actor: AttendanceActorContext
): Promise<AttendanceRepositoryResult<BulkMarkAttendanceResult>> {
  if (actor.role === 'STUDENT') {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Sinh viên không có quyền ghi nhận điểm danh.',
      httpStatus: 403,
    };
  }

  const cleanSessionId = String(sessionId || '').trim();
  if (!cleanSessionId) {
    return {
      success: false,
      errorCode: 'SESSION_NOT_FOUND',
      message: 'Không tìm thấy buổi điểm danh.',
      httpStatus: 404,
    };
  }

  const rawItems = Array.isArray(input?.items)
    ? (input.items as (BulkMarkAttendanceInput['items'][number] & Record<string, unknown>)[])
    : [];
  const auditPolicyVersion =
    typeof input?.policyVersion === 'number' && Number.isInteger(input.policyVersion)
      ? input.policyVersion
      : DEFAULT_ATTENDANCE_POLICY.version;

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const peekRes = await client.query(
        `SELECT "course_section_id" FROM "attendance_sessions" WHERE "id" = $1`,
        [cleanSessionId]
      );
      if (peekRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi điểm danh.',
          httpStatus: 404,
        };
      }

      // Canonical Top-Down Lock Order:
      // Level 1: course_sections (FOR SHARE)
      // Level 3: attendance_sessions (FOR UPDATE)
      const secRes = await client.query(
        `SELECT "id", "status", "lecturer_id" FROM "course_sections" WHERE "id" = $1 FOR SHARE`,
        [peekRes.rows[0].course_section_id]
      );
      const sessRes = await client.query(
        `SELECT * FROM "attendance_sessions" WHERE "id" = $1 FOR UPDATE`,
        [cleanSessionId]
      );
      if (sessRes.rows.length === 0 || secRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi điểm danh.',
          httpStatus: 404,
        };
      }

      const session = mapPgRowToSession(sessRes.rows[0]);
      const secRow = secRes.rows[0];
      const sectionRef = {
        courseSectionId: session.courseSectionId,
        sectionStatus: secRow.status as CourseSectionStatus,
        sectionLecturerId: (secRow.lecturer_id as string | null) ?? null,
      };

      // Anti-IDOR early exit for foreign LECTURER before reading enrollments
      if (actor.role === 'LECTURER' && sectionRef.sectionLecturerId !== actor.userId) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'FORBIDDEN_ROLE',
          message: 'Giảng viên chỉ được điểm danh cho lớp học phần mình phụ trách.',
          httpStatus: 403,
        };
      }

      // Level 4: Lock referenced enrollments in deterministic ASC order (FOR SHARE)
      // Serializes against concurrent enrollmentStore DROP/DELETE -> zero write-skew & zero deadlock
      const uniqueEnrollmentIds = Array.from(
        new Set(
          rawItems
            .map((it) => (typeof it?.enrollmentId === 'string' ? it.enrollmentId.trim() : ''))
            .filter(Boolean)
        )
      ).sort();

      const enrollmentRefsById = new Map<string, AttendanceEnrollmentRefContext>();
      if (uniqueEnrollmentIds.length > 0) {
        const enrRes = await client.query(
          `SELECT "id", "course_section_id", "ma_sv", "enrollment_status"
             FROM "enrollments"
            WHERE "id" = ANY($1::text[])
            ORDER BY "id" ASC
            FOR SHARE`,
          [uniqueEnrollmentIds]
        );
        for (const row of enrRes.rows) {
          enrollmentRefsById.set(String(row.id), {
            enrollmentId: String(row.id),
            courseSectionId: String(row.course_section_id),
            maSV: String(row.ma_sv),
            enrollmentStatus: row.enrollment_status as EnrollmentStatus,
          });
        }
      }

      const validation = validateBulkMarkAttendance(
        session,
        rawItems,
        enrollmentRefsById,
        sectionRef,
        actor
      );
      if (!validation.valid || !validation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      // Level 5: Lock existing session attendance_records (ORDER BY enrollment_id ASC FOR UPDATE)
      const existingRecRes = await client.query(
        `SELECT * FROM "attendance_records"
          WHERE "session_id" = $1
          ORDER BY "enrollment_id" ASC
          FOR UPDATE`,
        [session.id]
      );
      const existingBeforeList = existingRecRes.rows.map(mapPgRowToRecord);
      const existingByEnrollmentId = new Map<string, AttendanceRecord>();
      for (const r of existingBeforeList) {
        existingByEnrollmentId.set(r.enrollmentId, r);
      }

      const sortedItems = [...validation.data.items].sort((a, b) =>
        a.enrollmentId.localeCompare(b.enrollmentId)
      );
      const nowIso = new Date().toISOString();
      let createdCount = 0;
      let updatedCount = 0;

      for (const item of sortedItems) {
        const prev = existingByEnrollmentId.get(item.enrollmentId);
        if (prev) {
          updatedCount += 1;
        } else {
          createdCount += 1;
        }
        const recId = prev?.id || generateRecordId();

        await client.query(
          `INSERT INTO "attendance_records" (
             "id", "session_id", "enrollment_id", "attendance_status",
             "missed_periods", "late_minutes", "excuse_reason", "notes",
             "marked_by", "marked_at", "created_by", "updated_by", "created_at", "updated_at"
           )
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
           ON CONFLICT ("session_id", "enrollment_id")
           DO UPDATE SET
             "attendance_status" = EXCLUDED."attendance_status",
             "missed_periods"    = EXCLUDED."missed_periods",
             "late_minutes"      = EXCLUDED."late_minutes",
             "excuse_reason"     = EXCLUDED."excuse_reason",
             "notes"             = EXCLUDED."notes",
             "marked_by"         = EXCLUDED."marked_by",
             "marked_at"         = EXCLUDED."marked_at",
             "updated_by"        = EXCLUDED."updated_by",
             "updated_at"        = EXCLUDED."updated_at"`,
          [
            recId,
            session.id,
            item.enrollmentId,
            item.attendanceStatus,
            item.missedPeriods,
            item.lateMinutes,
            item.excuseReason,
            item.notes,
            actor.userId,
            nowIso,
            actor.userId,
            actor.userId,
            nowIso,
            nowIso,
          ]
        );
      }

      await client.query(
        `UPDATE "attendance_sessions"
            SET "taken_by" = COALESCE("taken_by", $1),
                "updated_by" = $1,
                "updated_at" = $2
          WHERE "id" = $3`,
        [actor.userId, nowIso, session.id]
      );

      const allAfterRecRes = await client.query(
        `${PG_SELECT_RECORD_VIEW_SQL}
          WHERE r."session_id" = $1
          ORDER BY e."ma_sv" ASC`,
        [session.id]
      );
      const afterRecords = allAfterRecRes.rows.map(mapPgRowToRecordView);

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'BULK_MARK_ATTENDANCE',
        entityType: 'ATTENDANCE_SESSION',
        target: `Điểm danh buổi ${session.id} (${session.sessionDate} #${session.sessionNumber})`,
        details: `Điểm danh hàng loạt ${sortedItems.length} sinh viên (tạo mới: ${createdCount}, cập nhật: ${updatedCount}) cho buổi ${session.id}`,
        entityId: session.id,
        beforeJson: {
          recordedBefore: existingBeforeList.length,
          statusBreakdownBefore: computeStatusBreakdown(existingBeforeList),
        },
        afterJson: {
          recordedAfter: afterRecords.length,
          totalProcessed: sortedItems.length,
          createdCount,
          updatedCount,
          policyVersion: auditPolicyVersion,
          statusBreakdownAfter: computeStatusBreakdown(afterRecords),
        },
      });

      const sessViewRes = await client.query(
        `${PG_SELECT_SESSION_VIEW_SQL} WHERE s."id" = $1 LIMIT 1`,
        [session.id]
      );

      await client.query('COMMIT');
      return {
        success: true,
        data: {
          session: mapPgRowToSessionView(sessViewRes.rows[0]),
          records: afterRecords,
          createdCount,
          updatedCount,
        },
        httpStatus: 200,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  return withAttendanceJsonWriteLock(async () => {
    const sessIdx = memorySessions.findIndex((s) => s.id === cleanSessionId);
    if (sessIdx === -1) {
      return {
        success: false,
        errorCode: 'SESSION_NOT_FOUND',
        message: 'Không tìm thấy buổi điểm danh.',
        httpStatus: 404,
      };
    }

    const session = memorySessions[sessIdx];
    const maps = await buildJsonAttendanceRefMaps();
    const sec = maps.sectionsById.get(session.courseSectionId);
    if (!sec) {
      return {
        success: false,
        errorCode: 'INVALID_REFERENCE_SECTION',
        message: 'Lớp học phần của buổi điểm danh không tồn tại.',
        httpStatus: 400,
      };
    }

    const sectionRef = {
      courseSectionId: session.courseSectionId,
      sectionStatus: sec.status,
      sectionLecturerId: sec.lecturerId ?? null,
    };

    const enrollmentRefsById = new Map<string, AttendanceEnrollmentRefContext>();
    for (const e of maps.enrollmentsList) {
      enrollmentRefsById.set(e.id, {
        enrollmentId: e.id,
        courseSectionId: e.courseSectionId,
        maSV: e.maSV,
        enrollmentStatus: e.enrollmentStatus,
      });
    }

    const validation = validateBulkMarkAttendance(
      session,
      rawItems,
      enrollmentRefsById,
      sectionRef,
      actor
    );
    if (!validation.valid || !validation.data) {
      return mapValidationFailure(validation.errors);
    }

    const existingBeforeList = memoryRecords.filter((r) => r.sessionId === session.id);
    const nowIso = new Date().toISOString();
    const prevSessions = [...memorySessions];
    const prevRecords = [...memoryRecords];

    const nextRecords = [...memoryRecords];
    const recIndexByKey = new Map<string, number>();
    for (let i = 0; i < nextRecords.length; i++) {
      const r = nextRecords[i];
      if (r.sessionId === session.id) {
        recIndexByKey.set(r.enrollmentId, i);
      }
    }

    let createdCount = 0;
    let updatedCount = 0;
    const sortedItems = [...validation.data.items].sort((a, b) =>
      a.enrollmentId.localeCompare(b.enrollmentId)
    );

    for (const item of sortedItems) {
      const existingIdx = recIndexByKey.get(item.enrollmentId);
      if (existingIdx !== undefined) {
        updatedCount += 1;
        const prev = nextRecords[existingIdx];
        nextRecords[existingIdx] = {
          ...prev,
          attendanceStatus: item.attendanceStatus,
          missedPeriods: item.missedPeriods,
          lateMinutes: item.lateMinutes,
          excuseReason: item.excuseReason,
          notes: item.notes,
          markedBy: actor.userId,
          markedAt: nowIso,
          updatedBy: actor.userId,
          updatedAt: nowIso,
        };
      } else {
        createdCount += 1;
        const newRec: AttendanceRecord = {
          id: generateRecordId(),
          sessionId: session.id,
          enrollmentId: item.enrollmentId,
          attendanceStatus: item.attendanceStatus,
          missedPeriods: item.missedPeriods,
          lateMinutes: item.lateMinutes,
          excuseReason: item.excuseReason,
          notes: item.notes,
          markedBy: actor.userId,
          markedAt: nowIso,
          createdBy: actor.userId,
          updatedBy: actor.userId,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        recIndexByKey.set(item.enrollmentId, nextRecords.length);
        nextRecords.push(newRec);
      }
    }

    const updatedSession: AttendanceSession = {
      ...session,
      takenBy: session.takenBy || actor.userId,
      updatedBy: actor.userId,
      updatedAt: nowIso,
    };
    const nextSessions = [...memorySessions];
    nextSessions[sessIdx] = updatedSession;

    try {
      memorySessions = nextSessions;
      memoryRecords = nextRecords;
      saveAttendanceAtomically(memorySessions, memoryRecords);
    } catch (err: any) {
      memorySessions = prevSessions;
      memoryRecords = prevRecords;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể lưu điểm danh hàng loạt xuống tệp JSON.',
        httpStatus: 500,
      };
    }

    const sessionById = new Map<string, AttendanceSession>();
    for (const s of memorySessions) sessionById.set(s.id, s);

    const afterSessionRecords = memoryRecords
      .filter((r) => r.sessionId === session.id)
      .map((r) => hydrateJsonRecordView(r, sessionById, maps))
      .sort((a, b) => (a.maSV || '').localeCompare(b.maSV || ''));

    await safeJsonAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'BULK_MARK_ATTENDANCE',
      target: `Điểm danh buổi ${session.id} (${session.sessionDate} #${session.sessionNumber})`,
      details: `Điểm danh hàng loạt ${sortedItems.length} sinh viên (tạo mới: ${createdCount}, cập nhật: ${updatedCount}) cho buổi ${session.id}`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'ATTENDANCE_SESSION',
      entityId: session.id,
      beforeJson: {
        recordedBefore: existingBeforeList.length,
        statusBreakdownBefore: computeStatusBreakdown(existingBeforeList),
      },
      afterJson: {
        recordedAfter: afterSessionRecords.length,
        totalProcessed: sortedItems.length,
        createdCount,
        updatedCount,
        policyVersion: auditPolicyVersion,
        statusBreakdownAfter: computeStatusBreakdown(afterSessionRecords),
      },
    });

    const countersMap = buildSessionCountersMap(memoryRecords);
    return {
      success: true,
      data: {
        session: hydrateJsonSessionView(updatedSession, maps, countersMap.get(updatedSession.id)),
        records: afterSessionRecords,
        createdCount,
        updatedCount,
      },
      httpStatus: 200,
    };
  });
}

// ============================================================================
// SINGLE RECORD UPDATE & DELETE
// ============================================================================

export async function updateAttendanceRecord(
  id: string,
  input: UpdateAttendanceRecordInput & Record<string, unknown>,
  actor: AttendanceActorContext
): Promise<AttendanceRepositoryResult<AttendanceRecordView>> {
  if (actor.role === 'STUDENT') {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Sinh viên không có quyền cập nhật điểm danh.',
      httpStatus: 403,
    };
  }

  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'RECORD_NOT_FOUND',
      message: 'Không tìm thấy bản ghi điểm danh.',
      httpStatus: 404,
    };
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const peekRes = await client.query(
        `SELECT r."session_id", r."enrollment_id", s."course_section_id"
           FROM "attendance_records" r
           INNER JOIN "attendance_sessions" s ON s."id" = r."session_id"
          WHERE r."id" = $1`,
        [cleanId]
      );
      if (peekRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'RECORD_NOT_FOUND',
          message: 'Không tìm thấy bản ghi điểm danh.',
          httpStatus: 404,
        };
      }
      const {
        session_id: peekSessionId,
        enrollment_id: peekEnrollmentId,
        course_section_id: peekSectionId,
      } = peekRes.rows[0];

      // Canonical Top-Down Lock Order:
      // course_sections (FOR SHARE) -> attendance_sessions (FOR UPDATE) -> enrollments (FOR SHARE) -> attendance_records (FOR UPDATE)
      const secRes = await client.query(
        `SELECT "id", "status", "lecturer_id" FROM "course_sections" WHERE "id" = $1 FOR SHARE`,
        [peekSectionId]
      );
      const sessRes = await client.query(
        `SELECT * FROM "attendance_sessions" WHERE "id" = $1 FOR UPDATE`,
        [peekSessionId]
      );
      const enrRes = await client.query(
        `SELECT "id", "course_section_id", "ma_sv", "enrollment_status"
           FROM "enrollments"
          WHERE "id" = $1
          FOR SHARE`,
        [peekEnrollmentId]
      );
      const recRes = await client.query(
        `SELECT * FROM "attendance_records" WHERE "id" = $1 FOR UPDATE`,
        [cleanId]
      );

      if (
        recRes.rows.length === 0 ||
        sessRes.rows.length === 0 ||
        secRes.rows.length === 0 ||
        enrRes.rows.length === 0
      ) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'RECORD_NOT_FOUND',
          message: 'Không tìm thấy bản ghi điểm danh.',
          httpStatus: 404,
        };
      }

      const existing = mapPgRowToRecord(recRes.rows[0]);
      const session = mapPgRowToSession(sessRes.rows[0]);
      const secRow = secRes.rows[0];
      const enrRow = enrRes.rows[0];

      const validation = validateUpdateAttendanceRecord(
        existing,
        session,
        input,
        {
          courseSectionId: session.courseSectionId,
          sectionStatus: secRow.status as CourseSectionStatus,
          sectionLecturerId: secRow.lecturer_id ?? null,
        },
        {
          enrollmentId: String(enrRow.id),
          courseSectionId: String(enrRow.course_section_id),
          maSV: String(enrRow.ma_sv),
          enrollmentStatus: enrRow.enrollment_status as EnrollmentStatus,
        },
        actor
      );
      if (!validation.valid || !validation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      const d = validation.data;
      const nowIso = new Date().toISOString();

      await client.query(
        `UPDATE "attendance_records"
            SET "attendance_status" = $1,
                "missed_periods" = $2,
                "late_minutes" = $3,
                "excuse_reason" = $4,
                "notes" = $5,
                "marked_by" = $6,
                "marked_at" = $7,
                "updated_by" = $6,
                "updated_at" = $7
          WHERE "id" = $8`,
        [
          d.attendanceStatus,
          d.missedPeriods,
          d.lateMinutes,
          d.excuseReason,
          d.notes,
          actor.userId,
          nowIso,
          existing.id,
        ]
      );

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'UPDATE_ATTENDANCE_RECORD',
        entityType: 'ATTENDANCE_RECORD',
        target: `Điểm danh ${enrRow.ma_sv} (buổi ${session.sessionDate} #${session.sessionNumber})`,
        details: `Cập nhật điểm danh ${existing.id} (${enrRow.ma_sv}): ${existing.attendanceStatus} -> ${d.attendanceStatus}`,
        entityId: existing.id,
        beforeJson: {
          attendanceStatus: existing.attendanceStatus,
          missedPeriods: existing.missedPeriods,
          lateMinutes: existing.lateMinutes,
          excuseReason: existing.excuseReason,
          notes: existing.notes,
        },
        afterJson: {
          attendanceStatus: d.attendanceStatus,
          missedPeriods: d.missedPeriods,
          lateMinutes: d.lateMinutes,
          excuseReason: d.excuseReason,
          notes: d.notes,
        },
      });

      const viewRes = await client.query(`${PG_SELECT_RECORD_VIEW_SQL} WHERE r."id" = $1 LIMIT 1`, [
        existing.id,
      ]);

      await client.query('COMMIT');
      return {
        success: true,
        data: mapPgRowToRecordView(viewRes.rows[0]),
        httpStatus: 200,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  return withAttendanceJsonWriteLock(async () => {
    const idx = memoryRecords.findIndex((r) => r.id === cleanId);
    if (idx === -1) {
      return {
        success: false,
        errorCode: 'RECORD_NOT_FOUND',
        message: 'Không tìm thấy bản ghi điểm danh.',
        httpStatus: 404,
      };
    }

    const existing = memoryRecords[idx];
    const session = memorySessions.find((s) => s.id === existing.sessionId);
    if (!session) {
      return {
        success: false,
        errorCode: 'SESSION_NOT_FOUND',
        message: 'Không tìm thấy buổi điểm danh của bản ghi này.',
        httpStatus: 404,
      };
    }

    const maps = await buildJsonAttendanceRefMaps();
    const sec = maps.sectionsById.get(session.courseSectionId);
    const enr = maps.enrollmentsById.get(existing.enrollmentId);
    if (!sec || !enr) {
      return {
        success: false,
        errorCode: !sec ? 'INVALID_REFERENCE_SECTION' : 'INVALID_REFERENCE_ENROLLMENT',
        message: 'Dữ liệu tham chiếu lớp học phần hoặc ghi danh không tồn tại.',
        httpStatus: 400,
      };
    }

    const validation = validateUpdateAttendanceRecord(
      existing,
      session,
      input,
      {
        courseSectionId: session.courseSectionId,
        sectionStatus: sec.status,
        sectionLecturerId: sec.lecturerId ?? null,
      },
      {
        enrollmentId: enr.id,
        courseSectionId: enr.courseSectionId,
        maSV: enr.maSV,
        enrollmentStatus: enr.enrollmentStatus,
      },
      actor
    );
    if (!validation.valid || !validation.data) {
      return mapValidationFailure(validation.errors);
    }

    const d = validation.data;
    const nowIso = new Date().toISOString();
    const updatedRecord: AttendanceRecord = {
      ...existing,
      attendanceStatus: d.attendanceStatus,
      missedPeriods: d.missedPeriods,
      lateMinutes: d.lateMinutes,
      excuseReason: d.excuseReason,
      notes: d.notes,
      markedBy: actor.userId,
      markedAt: nowIso,
      updatedBy: actor.userId,
      updatedAt: nowIso,
    };

    const prevRecords = [...memoryRecords];
    try {
      const nextRecords = [...memoryRecords];
      nextRecords[idx] = updatedRecord;
      memoryRecords = nextRecords;
      saveAttendanceAtomically(memorySessions, memoryRecords);
    } catch (err: any) {
      memoryRecords = prevRecords;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể cập nhật bản ghi điểm danh xuống tệp JSON.',
        httpStatus: 500,
      };
    }

    await safeJsonAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'UPDATE_ATTENDANCE_RECORD',
      target: `Điểm danh ${enr.maSV} (buổi ${session.sessionDate} #${session.sessionNumber})`,
      details: `Cập nhật điểm danh ${existing.id} (${enr.maSV}): ${existing.attendanceStatus} -> ${d.attendanceStatus}`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'ATTENDANCE_RECORD',
      entityId: existing.id,
      beforeJson: {
        attendanceStatus: existing.attendanceStatus,
        missedPeriods: existing.missedPeriods,
        lateMinutes: existing.lateMinutes,
        excuseReason: existing.excuseReason,
        notes: existing.notes,
      },
      afterJson: {
        attendanceStatus: d.attendanceStatus,
        missedPeriods: d.missedPeriods,
        lateMinutes: d.lateMinutes,
        excuseReason: d.excuseReason,
        notes: d.notes,
      },
    });

    const sessionById = new Map<string, AttendanceSession>();
    for (const s of memorySessions) sessionById.set(s.id, s);

    return {
      success: true,
      data: hydrateJsonRecordView(updatedRecord, sessionById, maps),
      httpStatus: 200,
    };
  });
}

export async function deleteAttendanceRecord(
  id: string,
  actor: AttendanceActorContext
): Promise<AttendanceRepositoryResult<{ id: string }>> {
  if (!canRoleDeleteAttendanceRecord(actor.role)) {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Chỉ ADMIN mới có quyền xóa bản ghi điểm danh.',
      httpStatus: 403,
    };
  }

  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'RECORD_NOT_FOUND',
      message: 'Không tìm thấy bản ghi điểm danh.',
      httpStatus: 404,
    };
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const peekRes = await client.query(
        `SELECT "session_id" FROM "attendance_records" WHERE "id" = $1`,
        [cleanId]
      );
      if (peekRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'RECORD_NOT_FOUND',
          message: 'Không tìm thấy bản ghi điểm danh.',
          httpStatus: 404,
        };
      }

      // Lock parent session FOR UPDATE -> target record FOR UPDATE
      const sessRes = await client.query(
        `SELECT * FROM "attendance_sessions" WHERE "id" = $1 FOR UPDATE`,
        [peekRes.rows[0].session_id]
      );
      const recRes = await client.query(
        `SELECT * FROM "attendance_records" WHERE "id" = $1 FOR UPDATE`,
        [cleanId]
      );
      if (recRes.rows.length === 0 || sessRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'RECORD_NOT_FOUND',
          message: 'Không tìm thấy bản ghi điểm danh.',
          httpStatus: 404,
        };
      }

      const existing = mapPgRowToRecord(recRes.rows[0]);
      const session = mapPgRowToSession(sessRes.rows[0]);

      const validation = validateDeleteAttendanceRecord(existing, session, actor);
      if (!validation.valid) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      await client.query(`DELETE FROM "attendance_records" WHERE "id" = $1`, [existing.id]);

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'DELETE_ATTENDANCE_RECORD',
        entityType: 'ATTENDANCE_RECORD',
        target: `Bản ghi điểm danh ${existing.id}`,
        details: `Xóa bản ghi điểm danh ${existing.id} (enrollment ${existing.enrollmentId}, buổi ${session.id})`,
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

  return withAttendanceJsonWriteLock(async () => {
    const idx = memoryRecords.findIndex((r) => r.id === cleanId);
    if (idx === -1) {
      return {
        success: false,
        errorCode: 'RECORD_NOT_FOUND',
        message: 'Không tìm thấy bản ghi điểm danh.',
        httpStatus: 404,
      };
    }

    const existing = memoryRecords[idx];
    const session = memorySessions.find((s) => s.id === existing.sessionId);
    if (!session) {
      return {
        success: false,
        errorCode: 'SESSION_NOT_FOUND',
        message: 'Không tìm thấy buổi điểm danh của bản ghi này.',
        httpStatus: 404,
      };
    }

    const validation = validateDeleteAttendanceRecord(existing, session, actor);
    if (!validation.valid) {
      return mapValidationFailure(validation.errors);
    }

    const prevRecords = [...memoryRecords];
    try {
      memoryRecords = memoryRecords.filter((r) => r.id !== existing.id);
      saveAttendanceAtomically(memorySessions, memoryRecords);
    } catch (err: any) {
      memoryRecords = prevRecords;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể xóa bản ghi điểm danh trong tệp JSON.',
        httpStatus: 500,
      };
    }

    await safeJsonAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'DELETE_ATTENDANCE_RECORD',
      target: `Bản ghi điểm danh ${existing.id}`,
      details: `Xóa bản ghi điểm danh ${existing.id} (enrollment ${existing.enrollmentId}, buổi ${session.id})`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'ATTENDANCE_RECORD',
      entityId: existing.id,
      beforeJson: existing,
      afterJson: null,
    });

    return { success: true, data: { id: existing.id }, httpStatus: 200 };
  });
}

// ============================================================================
// SUMMARY QUERY OPERATIONS (DELEGATES 100% TO attendanceEngine)
// ============================================================================

export async function getSectionAttendanceSummary(
  courseSectionId: string,
  actor: AttendanceActorContext,
  policy: AttendancePolicyConfig = DEFAULT_ATTENDANCE_POLICY
): Promise<AttendanceRepositoryResult<SectionAttendanceSummaryReport>> {
  // Anti-IDOR: STUDENT must never read class-wide attendance roster (403 before 404)
  if (actor.role === 'STUDENT') {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Sinh viên không có quyền xem bảng tổng hợp chuyên cần của cả lớp học phần.',
      httpStatus: 403,
    };
  }

  const cleanSectionId = String(courseSectionId || '').trim();
  if (!cleanSectionId) {
    return {
      success: false,
      errorCode: 'INVALID_REFERENCE_SECTION',
      message: 'Không tìm thấy lớp học phần.',
      httpStatus: 404,
    };
  }

  if (pool) {
    try {
      const secRes = await pool.query(
        `SELECT cs."id", cs."section_code", cs."lecturer_id", cs."ma_mh", cs."hoc_ky_id",
                mh."ten_mh", mh."so_tin_chi",
                hk."ten_hoc_ky", hk."nam_hoc_id",
                nh."ten_nam_hoc"
           FROM "course_sections" cs
           LEFT JOIN "mon_hoc" mh ON mh."ma_mh" = cs."ma_mh"
           LEFT JOIN "hoc_ky" hk  ON hk."hoc_ky_id" = cs."hoc_ky_id"
           LEFT JOIN "nam_hoc" nh ON nh."nam_hoc_id" = hk."nam_hoc_id"
          WHERE cs."id" = $1
          LIMIT 1`,
        [cleanSectionId]
      );
      if (secRes.rows.length === 0) {
        return {
          success: false,
          errorCode: 'INVALID_REFERENCE_SECTION',
          message: 'Không tìm thấy lớp học phần.',
          httpStatus: 404,
        };
      }
      const secRow = secRes.rows[0];
      if (actor.role === 'LECTURER' && secRow.lecturer_id !== actor.userId) {
        return {
          success: false,
          errorCode: 'FORBIDDEN_ROLE',
          message: 'Giảng viên chỉ được xem tổng hợp chuyên cần của lớp học phần mình phụ trách.',
          httpStatus: 403,
        };
      }

      const [sessRes, enrRes, recRes] = await Promise.all([
        pool.query(
          `SELECT "id", "course_section_id", "session_date", "session_number",
                  "periods_count", "session_status"
             FROM "attendance_sessions"
            WHERE "course_section_id" = $1`,
          [cleanSectionId]
        ),
        pool.query(
          `SELECT e."id", e."course_section_id", e."ma_sv", e."enrollment_status",
                  e."registration_type", e."attempt_number",
                  sv."ho_ten" AS "ho_ten_sv", sv."lop" AS "lop_sv"
             FROM "enrollments" e
             LEFT JOIN "sinh_vien" sv ON sv."ma_sv" = e."ma_sv"
            WHERE e."course_section_id" = $1`,
          [cleanSectionId]
        ),
        pool.query(
          `SELECT r."id", r."session_id", r."enrollment_id", r."attendance_status",
                  r."missed_periods", r."late_minutes"
             FROM "attendance_records" r
             INNER JOIN "attendance_sessions" s ON s."id" = r."session_id"
            WHERE s."course_section_id" = $1`,
          [cleanSectionId]
        ),
      ]);

      const sectionSessions: AttendanceSessionMetricInput[] = sessRes.rows.map((row) => ({
        sessionId: String(row.id),
        courseSectionId: String(row.course_section_id),
        sessionDate: String(row.session_date),
        sessionNumber: Number(row.session_number),
        periodsCount: Number(row.periods_count),
        sessionStatus: row.session_status as AttendanceSessionStatus,
      }));

      const nonCancelledSessionIds = new Set(
        sectionSessions.filter((s) => s.sessionStatus !== 'CANCELLED').map((s) => s.sessionId)
      );
      const recordsByEnrollment = new Map<string, AttendanceRecordMetricInput[]>();
      const enrollmentHasNonCancelledRecord = new Set<string>();

      for (const row of recRes.rows) {
        const item: AttendanceRecordMetricInput = {
          recordId: String(row.id),
          sessionId: String(row.session_id),
          enrollmentId: String(row.enrollment_id),
          attendanceStatus: row.attendance_status as AttendanceStatus,
          missedPeriods: Number(row.missed_periods ?? 0),
          lateMinutes: Number(row.late_minutes ?? 0),
        };
        const arr = recordsByEnrollment.get(item.enrollmentId) || [];
        arr.push(item);
        recordsByEnrollment.set(item.enrollmentId, arr);
        if (nonCancelledSessionIds.has(item.sessionId)) {
          enrollmentHasNonCancelledRecord.add(item.enrollmentId);
        }
      }

      const enrollmentSummaries = [];
      for (const row of enrRes.rows) {
        const enrId = String(row.id);
        const status = row.enrollment_status as EnrollmentStatus;
        if (!isSummaryIncludedEnrollmentStatus(status, enrollmentHasNonCancelledRecord.has(enrId))) {
          continue;
        }
        const desc: AttendanceEnrollmentDescriptor = {
          enrollmentId: enrId,
          courseSectionId: cleanSectionId,
          sectionCode: secRow.section_code ?? undefined,
          maSV: String(row.ma_sv),
          hoTenSV: row.ho_ten_sv ?? undefined,
          lopSV: row.lop_sv ?? undefined,
          enrollmentStatus: status,
          registrationType: row.registration_type as EnrollmentRegistrationType,
          attemptNumber: Number(row.attempt_number ?? 1),
          maMH: String(secRow.ma_mh),
          tenMH: String(secRow.ten_mh || secRow.ma_mh),
          soTinChi: Number(secRow.so_tin_chi ?? 0),
          hocKyId: String(secRow.hoc_ky_id),
          tenHocKy: secRow.ten_hoc_ky ?? undefined,
          namHocId: String(secRow.nam_hoc_id || ''),
          tenNamHoc: secRow.ten_nam_hoc ?? undefined,
        };
        enrollmentSummaries.push(
          calculateEnrollmentAttendanceSummary(
            desc,
            sectionSessions,
            recordsByEnrollment.get(enrId) || [],
            policy
          )
        );
      }

      const report = buildSectionAttendanceSummaryReport(
        {
          courseSectionId: cleanSectionId,
          sectionCode: secRow.section_code ?? undefined,
          maMH: String(secRow.ma_mh),
          tenMH: String(secRow.ten_mh || secRow.ma_mh),
          soTinChi: Number(secRow.so_tin_chi ?? 0),
          hocKyId: String(secRow.hoc_ky_id),
          tenHocKy: secRow.ten_hoc_ky ?? undefined,
          namHocId: String(secRow.nam_hoc_id || ''),
          tenNamHoc: secRow.ten_nam_hoc ?? undefined,
        },
        sectionSessions,
        enrollmentSummaries,
        policy
      );

      return { success: true, data: report, httpStatus: 200 };
    } catch (err) {
      return mapPgError(err);
    }
  }

  const maps = await buildJsonAttendanceRefMaps();
  const sec = maps.sectionsById.get(cleanSectionId);
  if (!sec) {
    return {
      success: false,
      errorCode: 'INVALID_REFERENCE_SECTION',
      message: 'Không tìm thấy lớp học phần.',
      httpStatus: 404,
    };
  }
  if (actor.role === 'LECTURER' && sec.lecturerId !== actor.userId) {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Giảng viên chỉ được xem tổng hợp chuyên cần của lớp học phần mình phụ trách.',
      httpStatus: 403,
    };
  }

  const mh = maps.subjectsByMaMH.get(sec.maMH);
  const hk = maps.hocKyById.get(sec.hocKyId);
  const nh = hk ? maps.namHocById.get(hk.namHocID) : undefined;

  const sectionSessions: AttendanceSessionMetricInput[] = memorySessions
    .filter((s) => s.courseSectionId === cleanSectionId)
    .map((s) => ({
      sessionId: s.id,
      courseSectionId: s.courseSectionId,
      sessionDate: s.sessionDate,
      sessionNumber: s.sessionNumber,
      periodsCount: s.periodsCount,
      sessionStatus: s.sessionStatus,
    }));

  const sectionSessionIdSet = new Set(sectionSessions.map((s) => s.sessionId));
  const nonCancelledSessionIds = new Set(
    sectionSessions.filter((s) => s.sessionStatus !== 'CANCELLED').map((s) => s.sessionId)
  );

  const recordsByEnrollment = new Map<string, AttendanceRecordMetricInput[]>();
  const enrollmentHasNonCancelledRecord = new Set<string>();

  for (const r of memoryRecords) {
    if (!sectionSessionIdSet.has(r.sessionId)) continue;
    const item: AttendanceRecordMetricInput = {
      recordId: r.id,
      sessionId: r.sessionId,
      enrollmentId: r.enrollmentId,
      attendanceStatus: r.attendanceStatus,
      missedPeriods: r.missedPeriods,
      lateMinutes: r.lateMinutes,
    };
    const arr = recordsByEnrollment.get(r.enrollmentId) || [];
    arr.push(item);
    recordsByEnrollment.set(r.enrollmentId, arr);
    if (nonCancelledSessionIds.has(r.sessionId)) {
      enrollmentHasNonCancelledRecord.add(r.enrollmentId);
    }
  }

  const enrollmentSummaries = [];
  for (const e of maps.enrollmentsList) {
    if (e.courseSectionId !== cleanSectionId) continue;
    if (
      !isSummaryIncludedEnrollmentStatus(
        e.enrollmentStatus,
        enrollmentHasNonCancelledRecord.has(e.id)
      )
    ) {
      continue;
    }
    const sv = maps.studentsByMaSVLower.get(e.maSV.trim().toLowerCase());
    const desc: AttendanceEnrollmentDescriptor = {
      enrollmentId: e.id,
      courseSectionId: cleanSectionId,
      sectionCode: sec.sectionCode,
      maSV: e.maSV,
      hoTenSV: sv?.hoTen,
      lopSV: sv?.lop,
      enrollmentStatus: e.enrollmentStatus,
      registrationType: e.registrationType,
      attemptNumber: e.attemptNumber,
      maMH: sec.maMH,
      tenMH: mh?.tenMH || sec.maMH,
      soTinChi: mh?.soTinChi ?? 0,
      hocKyId: sec.hocKyId,
      tenHocKy: hk?.tenHocKy,
      namHocId: hk?.namHocID || '',
      tenNamHoc: nh?.tenNamHoc,
    };
    enrollmentSummaries.push(
      calculateEnrollmentAttendanceSummary(
        desc,
        sectionSessions,
        recordsByEnrollment.get(e.id) || [],
        policy
      )
    );
  }

  const report = buildSectionAttendanceSummaryReport(
    {
      courseSectionId: cleanSectionId,
      sectionCode: sec.sectionCode,
      maMH: sec.maMH,
      tenMH: mh?.tenMH || sec.maMH,
      soTinChi: mh?.soTinChi ?? 0,
      hocKyId: sec.hocKyId,
      tenHocKy: hk?.tenHocKy,
      namHocId: hk?.namHocID || '',
      tenNamHoc: nh?.tenNamHoc,
    },
    sectionSessions,
    enrollmentSummaries,
    policy
  );

  return { success: true, data: report, httpStatus: 200 };
}

export async function getStudentAttendanceSummary(
  maSV: string,
  actor: AttendanceActorContext,
  filter?: StudentAttendanceSummaryFilter,
  policy: AttendancePolicyConfig = DEFAULT_ATTENDANCE_POLICY
): Promise<AttendanceRepositoryResult<StudentAttendanceSummaryReport>> {
  const cleanMaSV = String(maSV || '').trim();

  // Anti-IDOR (403 BEFORE 404): verify student ownership BEFORE checking whether maSV exists
  if (actor.role === 'STUDENT') {
    const actorStudentCode = resolveActorStudentCode(actor);
    if (!actorStudentCode || actorStudentCode.toLowerCase() !== cleanMaSV.toLowerCase()) {
      return {
        success: false,
        errorCode: 'FORBIDDEN_ROLE',
        message: 'Sinh viên chỉ được phép xem tổng hợp chuyên cần của chính mình.',
        httpStatus: 403,
      };
    }
  }

  if (!cleanMaSV) {
    return {
      success: false,
      errorCode: 'MISSING_REQUIRED_FIELD',
      message: 'Mã sinh viên (maSV) là bắt buộc.',
      httpStatus: 400,
    };
  }

  if (pool) {
    try {
      const conditions: string[] = [`LOWER(BTRIM(e."ma_sv")) = LOWER(BTRIM($1))`];
      const params: unknown[] = [cleanMaSV];
      const push = (val: unknown) => {
        params.push(val);
        return `$${params.length}`;
      };

      if (actor.role === 'LECTURER') {
        conditions.push(`cs."lecturer_id" = ${push(actor.userId)}`);
      }
      if (filter?.courseSectionId?.trim()) {
        conditions.push(`e."course_section_id" = ${push(filter.courseSectionId.trim())}`);
      }
      if (filter?.hocKyId?.trim()) {
        conditions.push(`cs."hoc_ky_id" = ${push(filter.hocKyId.trim())}`);
      }
      if (filter?.namHocId?.trim()) {
        conditions.push(`hk."nam_hoc_id" = ${push(filter.namHocId.trim())}`);
      }

      const enrRes = await pool.query(
        `SELECT e."id", e."course_section_id", e."ma_sv", e."enrollment_status",
                e."registration_type", e."attempt_number",
                sv."ho_ten" AS "ho_ten_sv", sv."lop" AS "lop_sv",
                cs."section_code", cs."ma_mh", cs."hoc_ky_id",
                mh."ten_mh", mh."so_tin_chi",
                hk."ten_hoc_ky", hk."nam_hoc_id",
                nh."ten_nam_hoc"
           FROM "enrollments" e
           INNER JOIN "course_sections" cs ON cs."id" = e."course_section_id"
           LEFT JOIN "sinh_vien" sv        ON sv."ma_sv" = e."ma_sv"
           LEFT JOIN "mon_hoc" mh          ON mh."ma_mh" = cs."ma_mh"
           LEFT JOIN "hoc_ky" hk           ON hk."hoc_ky_id" = cs."hoc_ky_id"
           LEFT JOIN "nam_hoc" nh          ON nh."nam_hoc_id" = hk."nam_hoc_id"
          WHERE ${conditions.join(' AND ')}`,
        params
      );

      if (enrRes.rows.length === 0) {
        return {
          success: true,
          data: buildStudentAttendanceSummaryReport(cleanMaSV, [], policy),
          httpStatus: 200,
        };
      }

      const sectionIds = Array.from(
        new Set(enrRes.rows.map((r) => String(r.course_section_id)))
      );
      const enrollmentIds = enrRes.rows.map((r) => String(r.id));

      const [sessRes, recRes] = await Promise.all([
        pool.query(
          `SELECT "id", "course_section_id", "session_date", "session_number",
                  "periods_count", "session_status"
             FROM "attendance_sessions"
            WHERE "course_section_id" = ANY($1::text[])`,
          [sectionIds]
        ),
        pool.query(
          `SELECT "id", "session_id", "enrollment_id", "attendance_status",
                  "missed_periods", "late_minutes"
             FROM "attendance_records"
            WHERE "enrollment_id" = ANY($1::text[])`,
          [enrollmentIds]
        ),
      ]);

      const sessionsBySection = new Map<string, AttendanceSessionMetricInput[]>();
      const nonCancelledSessionIds = new Set<string>();
      for (const row of sessRes.rows) {
        const s: AttendanceSessionMetricInput = {
          sessionId: String(row.id),
          courseSectionId: String(row.course_section_id),
          sessionDate: String(row.session_date),
          sessionNumber: Number(row.session_number),
          periodsCount: Number(row.periods_count),
          sessionStatus: row.session_status as AttendanceSessionStatus,
        };
        const arr = sessionsBySection.get(s.courseSectionId) || [];
        arr.push(s);
        sessionsBySection.set(s.courseSectionId, arr);
        if (s.sessionStatus !== 'CANCELLED') {
          nonCancelledSessionIds.add(s.sessionId);
        }
      }

      const recordsByEnrollment = new Map<string, AttendanceRecordMetricInput[]>();
      const enrollmentHasNonCancelledRecord = new Set<string>();
      for (const row of recRes.rows) {
        const item: AttendanceRecordMetricInput = {
          recordId: String(row.id),
          sessionId: String(row.session_id),
          enrollmentId: String(row.enrollment_id),
          attendanceStatus: row.attendance_status as AttendanceStatus,
          missedPeriods: Number(row.missed_periods ?? 0),
          lateMinutes: Number(row.late_minutes ?? 0),
        };
        const arr = recordsByEnrollment.get(item.enrollmentId) || [];
        arr.push(item);
        recordsByEnrollment.set(item.enrollmentId, arr);
        if (nonCancelledSessionIds.has(item.sessionId)) {
          enrollmentHasNonCancelledRecord.add(item.enrollmentId);
        }
      }

      const canonicalMaSV = String(enrRes.rows[0].ma_sv || cleanMaSV);
      const enrollmentSummaries = [];
      for (const row of enrRes.rows) {
        const enrId = String(row.id);
        const status = row.enrollment_status as EnrollmentStatus;
        if (!isSummaryIncludedEnrollmentStatus(status, enrollmentHasNonCancelledRecord.has(enrId))) {
          continue;
        }
        const secId = String(row.course_section_id);
        const desc: AttendanceEnrollmentDescriptor = {
          enrollmentId: enrId,
          courseSectionId: secId,
          sectionCode: row.section_code ?? undefined,
          maSV: String(row.ma_sv),
          hoTenSV: row.ho_ten_sv ?? undefined,
          lopSV: row.lop_sv ?? undefined,
          enrollmentStatus: status,
          registrationType: row.registration_type as EnrollmentRegistrationType,
          attemptNumber: Number(row.attempt_number ?? 1),
          maMH: String(row.ma_mh),
          tenMH: String(row.ten_mh || row.ma_mh),
          soTinChi: Number(row.so_tin_chi ?? 0),
          hocKyId: String(row.hoc_ky_id),
          tenHocKy: row.ten_hoc_ky ?? undefined,
          namHocId: String(row.nam_hoc_id || ''),
          tenNamHoc: row.ten_nam_hoc ?? undefined,
        };
        enrollmentSummaries.push(
          calculateEnrollmentAttendanceSummary(
            desc,
            sessionsBySection.get(secId) || [],
            recordsByEnrollment.get(enrId) || [],
            policy
          )
        );
      }

      return {
        success: true,
        data: buildStudentAttendanceSummaryReport(canonicalMaSV, enrollmentSummaries, policy),
        httpStatus: 200,
      };
    } catch (err) {
      return mapPgError(err);
    }
  }

  const maps = await buildJsonAttendanceRefMaps();
  const targetLower = cleanMaSV.toLowerCase();

  const matchingEnrollments = maps.enrollmentsList.filter((e) => {
    if (e.maSV.trim().toLowerCase() !== targetLower) return false;
    const sec = maps.sectionsById.get(e.courseSectionId);
    if (!sec) return false;
    if (actor.role === 'LECTURER' && sec.lecturerId !== actor.userId) return false;
    if (filter?.courseSectionId?.trim() && e.courseSectionId !== filter.courseSectionId.trim()) {
      return false;
    }
    if (filter?.hocKyId?.trim() && sec.hocKyId !== filter.hocKyId.trim()) return false;
    if (filter?.namHocId?.trim()) {
      const hk = maps.hocKyById.get(sec.hocKyId);
      if (!hk || hk.namHocID !== filter.namHocId.trim()) return false;
    }
    return true;
  });

  if (matchingEnrollments.length === 0) {
    return {
      success: true,
      data: buildStudentAttendanceSummaryReport(cleanMaSV, [], policy),
      httpStatus: 200,
    };
  }

  const sectionIds = new Set(matchingEnrollments.map((e) => e.courseSectionId));
  const enrollmentIdSet = new Set(matchingEnrollments.map((e) => e.id));

  const sessionsBySection = new Map<string, AttendanceSessionMetricInput[]>();
  const nonCancelledSessionIds = new Set<string>();
  for (const s of memorySessions) {
    if (!sectionIds.has(s.courseSectionId)) continue;
    const item: AttendanceSessionMetricInput = {
      sessionId: s.id,
      courseSectionId: s.courseSectionId,
      sessionDate: s.sessionDate,
      sessionNumber: s.sessionNumber,
      periodsCount: s.periodsCount,
      sessionStatus: s.sessionStatus,
    };
    const arr = sessionsBySection.get(s.courseSectionId) || [];
    arr.push(item);
    sessionsBySection.set(s.courseSectionId, arr);
    if (s.sessionStatus !== 'CANCELLED') {
      nonCancelledSessionIds.add(s.id);
    }
  }

  const recordsByEnrollment = new Map<string, AttendanceRecordMetricInput[]>();
  const enrollmentHasNonCancelledRecord = new Set<string>();
  for (const r of memoryRecords) {
    if (!enrollmentIdSet.has(r.enrollmentId)) continue;
    const item: AttendanceRecordMetricInput = {
      recordId: r.id,
      sessionId: r.sessionId,
      enrollmentId: r.enrollmentId,
      attendanceStatus: r.attendanceStatus,
      missedPeriods: r.missedPeriods,
      lateMinutes: r.lateMinutes,
    };
    const arr = recordsByEnrollment.get(r.enrollmentId) || [];
    arr.push(item);
    recordsByEnrollment.set(r.enrollmentId, arr);
    if (nonCancelledSessionIds.has(r.sessionId)) {
      enrollmentHasNonCancelledRecord.add(r.enrollmentId);
    }
  }

  const canonicalMaSV = matchingEnrollments[0].maSV;
  const sv = maps.studentsByMaSVLower.get(targetLower);
  const enrollmentSummaries = [];

  for (const e of matchingEnrollments) {
    if (
      !isSummaryIncludedEnrollmentStatus(
        e.enrollmentStatus,
        enrollmentHasNonCancelledRecord.has(e.id)
      )
    ) {
      continue;
    }
    const sec = maps.sectionsById.get(e.courseSectionId)!;
    const mh = maps.subjectsByMaMH.get(sec.maMH);
    const hk = maps.hocKyById.get(sec.hocKyId);
    const nh = hk ? maps.namHocById.get(hk.namHocID) : undefined;
    const desc: AttendanceEnrollmentDescriptor = {
      enrollmentId: e.id,
      courseSectionId: e.courseSectionId,
      sectionCode: sec.sectionCode,
      maSV: e.maSV,
      hoTenSV: sv?.hoTen,
      lopSV: sv?.lop,
      enrollmentStatus: e.enrollmentStatus,
      registrationType: e.registrationType,
      attemptNumber: e.attemptNumber,
      maMH: sec.maMH,
      tenMH: mh?.tenMH || sec.maMH,
      soTinChi: mh?.soTinChi ?? 0,
      hocKyId: sec.hocKyId,
      tenHocKy: hk?.tenHocKy,
      namHocId: hk?.namHocID || '',
      tenNamHoc: nh?.tenNamHoc,
    };
    enrollmentSummaries.push(
      calculateEnrollmentAttendanceSummary(
        desc,
        sessionsBySection.get(e.courseSectionId) || [],
        recordsByEnrollment.get(e.id) || [],
        policy
      )
    );
  }

  return {
    success: true,
    data: buildStudentAttendanceSummaryReport(canonicalMaSV, enrollmentSummaries, policy),
    httpStatus: 200,
  };
}

// ============================================================================
// PUBLIC GUARD / REFERENCE COUNTERS (INCLUDING RECOMMENDATION #11)
// ============================================================================

export async function countAttendanceSessionsForSection(courseSectionId: string): Promise<number> {
  const cleanId = String(courseSectionId || '').trim();
  if (!cleanId) return 0;
  if (pool) {
    try {
      const res = await pool.query(
        `SELECT COUNT(*)::int AS cnt FROM "attendance_sessions" WHERE "course_section_id" = $1`,
        [cleanId]
      );
      return Number(res.rows[0]?.cnt ?? 0);
    } catch (err: any) {
      if (err?.code === '42P01') return 0;
      throw err;
    }
  }
  return memorySessions.filter((s) => s.courseSectionId === cleanId).length;
}

export async function countActiveAttendanceSessionsForSection(
  courseSectionId: string
): Promise<number> {
  const cleanId = String(courseSectionId || '').trim();
  if (!cleanId) return 0;
  if (pool) {
    try {
      const res = await pool.query(
        `SELECT COUNT(*)::int AS cnt
           FROM "attendance_sessions"
          WHERE "course_section_id" = $1
            AND "session_status" <> 'CANCELLED'`,
        [cleanId]
      );
      return Number(res.rows[0]?.cnt ?? 0);
    } catch (err: any) {
      if (err?.code === '42P01') return 0;
      throw err;
    }
  }
  return memorySessions.filter(
    (s) => s.courseSectionId === cleanId && s.sessionStatus !== 'CANCELLED'
  ).length;
}

export async function countAttendanceRecordsForEnrollment(enrollmentId: string): Promise<number> {
  const cleanId = String(enrollmentId || '').trim();
  if (!cleanId) return 0;
  if (pool) {
    try {
      const res = await pool.query(
        `SELECT COUNT(*)::int AS cnt FROM "attendance_records" WHERE "enrollment_id" = $1`,
        [cleanId]
      );
      return Number(res.rows[0]?.cnt ?? 0);
    } catch (err: any) {
      if (err?.code === '42P01') return 0;
      throw err;
    }
  }
  return memoryRecords.filter((r) => r.enrollmentId === cleanId).length;
}

/**
 * Recommendation #11: Public helper for DELETE /api/users/:id guard
 * (aligns with fk_att_sessions_locked_by ON DELETE RESTRICT).
 */
export async function countLockedAttendanceSessionsByUser(userId: string): Promise<number> {
  const cleanId = String(userId || '').trim();
  if (!cleanId) return 0;
  if (pool) {
    try {
      const res = await pool.query(
        `SELECT COUNT(*)::int AS cnt
           FROM "attendance_sessions"
          WHERE "locked_by" = $1
            AND "session_status" = 'LOCKED'`,
        [cleanId]
      );
      return Number(res.rows[0]?.cnt ?? 0);
    } catch (err: any) {
      if (err?.code === '42P01') return 0;
      throw err;
    }
  }
  return memorySessions.filter(
    (s) => s.lockedBy === cleanId && s.sessionStatus === 'LOCKED'
  ).length;
}

/**
 * Clears all attendance sessions & records (for admin reset or isolated test teardown).
 */
export async function clearAllAttendanceData(): Promise<void> {
  if (pool) {
    await pool.query(`DELETE FROM "attendance_records"`);
    await pool.query(`DELETE FROM "attendance_sessions"`);
    return;
  }
  await withAttendanceJsonWriteLock(async () => {
    memorySessions = [];
    memoryRecords = [];
    saveAttendanceAtomically(memorySessions, memoryRecords);
  });
}

// ============================================================================
// ONE-WAY MULTI-PROVIDER GUARD REGISTRY REGISTRATION (ZERO CIRCULAR IMPORTS)
// ============================================================================

registerEnrollmentDownstreamGuard({
  moduleName: 'attendance',
  hasAnyReferenceForEnrollment: (enrollmentId: string) =>
    memoryRecords.some((r) => r.enrollmentId === enrollmentId),
  // Approved business rule: attendance records NEVER block ENROLLED -> DROPPED (preserve history)
  blocksDropForEnrollment: () => false,
  getConflictMessage: () =>
    'Không thể xóa bản ghi ghi danh vì đã tồn tại dữ liệu điểm danh (attendance_records) tham chiếu.',
});

registerCourseSectionDownstreamGuard({
  moduleName: 'attendance',
  countTotalBySection: (courseSectionId: string) =>
    memorySessions.filter((s) => s.courseSectionId === courseSectionId).length,
  countActiveBySection: (courseSectionId: string) =>
    memorySessions.filter(
      (s) => s.courseSectionId === courseSectionId && s.sessionStatus !== 'CANCELLED'
    ).length,
  getConflictMessage: (operation, count) =>
    operation === 'CANCEL'
      ? `Không thể hủy lớp học phần khi vẫn còn ${count} buổi điểm danh đang hoạt động (OPEN/LOCKED).`
      : `Không thể xóa lớp học phần vì đang có ${count} buổi điểm danh (attendance_sessions) tham chiếu.`,
});
