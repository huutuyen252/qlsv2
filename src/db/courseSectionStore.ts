import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type pg from 'pg';
import * as dbModule from './index';
import {
  ChangeCourseSectionStatusInput,
  CourseSection,
  CourseSectionActorContext,
  CourseSectionErrorCode,
  CourseSectionFilterQuery,
  CourseSectionReferenceEntityType,
  CourseSectionRepositoryResult,
  CourseSectionStatus,
  CourseSectionType,
  CourseSectionValidationError,
  CourseSectionView,
  CreateCourseSectionInput,
  UpdateCourseSectionInput,
} from '../types';
import {
  CourseSectionReferenceHocKy,
  CourseSectionReferenceSnapshot,
  CourseSectionReferenceUser,
  canRoleMutateCourseSection,
  canRoleViewCourseSection,
  normalizeSectionCode,
  validateCreateCourseSection,
  validateDeleteCourseSection,
  validateStatusChangeCourseSection,
  validateUpdateCourseSection,
} from '../utils/courseSectionValidation';
import {
  createAuditLog,
  getAllHocKy,
  getAllLop,
  getAllMonHoc,
  getAllNamHoc,
  getAllUsers,
} from './dbOperations';

const pool: pg.Pool | null = (dbModule as { pool?: pg.Pool | null }).pool || null;

const COURSE_SECTIONS_STORE_PATH = path.join(process.cwd(), '.course_sections_storage.json');
const COURSE_SECTIONS_MIGRATION_PATH = path.join(
  process.cwd(),
  'scripts',
  'migration',
  '14_course_sections.sql'
);

interface CourseSectionsDiskStore {
  version: number;
  courseSections: CourseSection[];
}

let memoryCourseSections: CourseSection[] = [];
let jsonWriteQueue: Promise<unknown> = Promise.resolve();

/**
 * Backward-compatible enrollment guard provider shape (Phase 3.3).
 */
export interface CourseSectionEnrollmentGuardProvider {
  countBySection: (courseSectionId: string) => number;
  countOccupiedBySection: (courseSectionId: string) => number;
  countActiveBySection: (courseSectionId: string) => number;
}

/**
 * Keyed Multi-Provider Downstream Guard Registry (Phase 3.5.1B).
 * Prevents last-registration-wins overwrites so enrollments, attendance, and
 * future modules coexist safely without circular imports.
 */
export interface CourseSectionDownstreamGuard {
  moduleName: string;
  /** Blocks hard DELETE of course_section if > 0 (aligns with ON DELETE RESTRICT) */
  countTotalBySection: (courseSectionId: string) => number;
  /** Blocks transitioning course_section -> CANCELLED if > 0 */
  countActiveBySection?: (courseSectionId: string) => number;
  /** Blocks shrinking maxCapacity below occupied seats */
  countOccupiedBySection?: (courseSectionId: string) => number;
  /** Optional custom conflict message */
  getConflictMessage?: (operation: 'DELETE' | 'CANCEL', count: number) => string;
}

const sectionDownstreamGuardRegistry = new Map<string, CourseSectionDownstreamGuard>();

export function registerCourseSectionDownstreamGuard(
  guard: CourseSectionDownstreamGuard
): void {
  sectionDownstreamGuardRegistry.set(guard.moduleName, guard);
}

/**
 * Backward-compatible wrapper registered by enrollmentStore under key 'enrollments'.
 */
export function registerCourseSectionEnrollmentGuards(
  provider: CourseSectionEnrollmentGuardProvider
): void {
  registerCourseSectionDownstreamGuard({
    moduleName: 'enrollments',
    countTotalBySection: provider.countBySection,
    countOccupiedBySection: provider.countOccupiedBySection,
    countActiveBySection: provider.countActiveBySection,
  });
}

function generateCourseSectionId(): string {
  return `cs_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

function formatAuditTimestamp(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())} ${pad(
    now.getDate()
  )}/${pad(now.getMonth() + 1)}/${now.getFullYear()}`;
}

function loadCourseSectionsFromDisk(): void {
  try {
    if (!fs.existsSync(COURSE_SECTIONS_STORE_PATH)) {
      memoryCourseSections = [];
      return;
    }
    const raw = fs.readFileSync(COURSE_SECTIONS_STORE_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<CourseSectionsDiskStore>;
    if (Array.isArray(parsed.courseSections)) {
      memoryCourseSections = parsed.courseSections;
    } else {
      memoryCourseSections = [];
    }
  } catch (err) {
    console.warn('[CourseSections] Không thể đọc .course_sections_storage.json:', err);
    memoryCourseSections = [];
  }
}

function saveCourseSectionsAtomically(sections: CourseSection[]): void {
  const payload: CourseSectionsDiskStore = {
    version: 1,
    courseSections: sections,
  };
  const tmpPath = `${COURSE_SECTIONS_STORE_PATH}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8');
    fs.renameSync(tmpPath, COURSE_SECTIONS_STORE_PATH);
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

// Initial boot load for JSON fallback (zero fake seed data)
loadCourseSectionsFromDisk();

function mapValidationFailure<T>(
  errors: CourseSectionValidationError[]
): CourseSectionRepositoryResult<T> {
  const first = errors[0];
  const code = first?.code || 'MISSING_REQUIRED_FIELD';
  let httpStatus: CourseSectionRepositoryResult<T>['httpStatus'] = 400;

  if (code === 'FORBIDDEN_ROLE') {
    httpStatus = 403;
  } else if (
    code === 'DUPLICATE_SECTION_CODE' ||
    code === 'TERMINAL_STATE_IMMUTABLE' ||
    code === 'INVALID_STATUS_TRANSITION' ||
    code === 'DELETE_FORBIDDEN_IN_STATUS' ||
    code === 'COURSE_SECTION_IN_USE'
  ) {
    httpStatus = 409;
  }

  return {
    success: false,
    errorCode: code,
    errors,
    message: first?.message || 'Dữ liệu lớp học phần không hợp lệ.',
    httpStatus,
  };
}

function mapPgError<T>(err: unknown): CourseSectionRepositoryResult<T> {
  const pgErr = err as { code?: string; constraint?: string; message?: string } | null;
  const sqlState = pgErr?.code || '';
  const constraint = pgErr?.constraint || '';

  if (sqlState === '23505') {
    return {
      success: false,
      errorCode: 'DUPLICATE_SECTION_CODE',
      message: 'Mã lớp học phần đã tồn tại trong học kỳ này.',
      httpStatus: 409,
    };
  }

  if (sqlState === '23503') {
    if (constraint.includes('mon_hoc')) {
      return {
        success: false,
        errorCode: 'INVALID_REFERENCE_MON_HOC',
        message: 'Môn học tham chiếu không tồn tại trong hệ thống.',
        httpStatus: 400,
      };
    }
    if (constraint.includes('hoc_ky')) {
      return {
        success: false,
        errorCode: 'INVALID_REFERENCE_HOC_KY',
        message: 'Học kỳ tham chiếu không tồn tại trong hệ thống.',
        httpStatus: 400,
      };
    }
    if (constraint.includes('lop')) {
      return {
        success: false,
        errorCode: 'INVALID_REFERENCE_LOP',
        message: 'Lớp hành chính tham chiếu không tồn tại trong hệ thống.',
        httpStatus: 400,
      };
    }
    if (constraint.includes('lecturer')) {
      return {
        success: false,
        errorCode: 'INVALID_REFERENCE_LECTURER',
        message: 'Giảng viên tham chiếu không tồn tại trong hệ thống.',
        httpStatus: 400,
      };
    }
    if (constraint.includes('att_sessions') || constraint.includes('attendance')) {
      return {
        success: false,
        errorCode: 'COURSE_SECTION_IN_USE',
        message: 'Không thể xóa lớp học phần vì đang có buổi điểm danh tham chiếu.',
        httpStatus: 409,
      };
    }
    return {
      success: false,
      errorCode: 'INVALID_REFERENCE_HOC_KY',
      message: 'Dữ liệu tham chiếu không hợp lệ.',
      httpStatus: 400,
    };
  }

  if (sqlState === '23514') {
    if (constraint.includes('active_requires_lecturer')) {
      return {
        success: false,
        errorCode: 'ACTIVE_REQUIRES_LECTURER',
        message: 'Không thể kích hoạt lớp học phần (ACTIVE) khi chưa phân công giảng viên.',
        httpStatus: 400,
      };
    }
    if (constraint.includes('type')) {
      return {
        success: false,
        errorCode: 'INVALID_SECTION_TYPE',
        message: 'Loại lớp học phần chỉ chấp nhận REGULAR, RETAKE hoặc IMPROVE.',
        httpStatus: 400,
      };
    }
    if (constraint.includes('status')) {
      return {
        success: false,
        errorCode: 'INVALID_STATUS',
        message: 'Trạng thái lớp học phần không hợp lệ.',
        httpStatus: 400,
      };
    }
    if (constraint.includes('capacity')) {
      return {
        success: false,
        errorCode: 'INVALID_CAPACITY',
        message: 'Sĩ số tối đa và tối thiểu không hợp lệ.',
        httpStatus: 400,
      };
    }
    if (constraint.includes('dates')) {
      return {
        success: false,
        errorCode: 'INVALID_DATE_RANGE',
        message: 'Ngày kết thúc phải lớn hơn hoặc bằng ngày bắt đầu.',
        httpStatus: 400,
      };
    }
  }

  if (sqlState === '23502') {
    return {
      success: false,
      errorCode: 'MISSING_REQUIRED_FIELD',
      message: 'Thiếu trường bắt buộc khi lưu lớp học phần.',
      httpStatus: 400,
    };
  }

  return {
    success: false,
    errorCode: 'STORAGE_PERSISTENCE_ERROR',
    message: pgErr?.message || 'Lỗi lưu trữ dữ liệu lớp học phần.',
    httpStatus: 500,
  };
}

function mapPgRowToCourseSection(row: Record<string, unknown>): CourseSection {
  return {
    id: String(row.id),
    sectionCode: String(row.section_code),
    sectionName: row.section_name != null ? String(row.section_name) : null,
    maMH: String(row.ma_mh),
    hocKyId: String(row.hoc_ky_id),
    lopId: row.lop_id != null ? String(row.lop_id) : null,
    lecturerId: row.lecturer_id != null ? String(row.lecturer_id) : null,
    sectionType: String(row.section_type) as CourseSectionType,
    status: String(row.status) as CourseSectionStatus,
    maxCapacity: Number(row.max_capacity),
    minCapacity: Number(row.min_capacity),
    startDate: row.start_date != null ? String(row.start_date) : null,
    endDate: row.end_date != null ? String(row.end_date) : null,
    notes: row.notes != null ? String(row.notes) : null,
    createdBy: String(row.created_by),
    updatedBy: String(row.updated_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapPgRowToCourseSectionView(row: Record<string, unknown>): CourseSectionView {
  return {
    ...mapPgRowToCourseSection(row),
    tenMH: row.ten_mh != null ? String(row.ten_mh) : undefined,
    soTinChi: row.so_tin_chi != null ? Number(row.so_tin_chi) : undefined,
    tenHocKy: row.ten_hoc_ky != null ? String(row.ten_hoc_ky) : undefined,
    namHocId: row.derived_nam_hoc_id != null ? String(row.derived_nam_hoc_id) : undefined,
    tenNamHoc: row.ten_nam_hoc != null ? String(row.ten_nam_hoc) : undefined,
    tenLop: row.ten_lop != null ? String(row.ten_lop) : null,
    lecturerName: row.lecturer_name != null ? String(row.lecturer_name) : null,
    lecturerUsername: row.lecturer_username != null ? String(row.lecturer_username) : null,
  };
}

const PG_SELECT_VIEW_SQL = `
  SELECT
    cs."id",
    cs."section_code",
    cs."section_name",
    cs."ma_mh",
    cs."hoc_ky_id",
    cs."lop_id",
    cs."lecturer_id",
    cs."section_type",
    cs."status",
    cs."max_capacity",
    cs."min_capacity",
    cs."start_date",
    cs."end_date",
    cs."notes",
    cs."created_by",
    cs."updated_by",
    cs."created_at",
    cs."updated_at",
    mh."ten_mh",
    mh."so_tin_chi",
    hk."ten_hoc_ky",
    hk."nam_hoc_id" AS "derived_nam_hoc_id",
    nh."ten_nam_hoc",
    l."ten_lop",
    u."full_name" AS "lecturer_name",
    u."username" AS "lecturer_username"
  FROM "course_sections" cs
  LEFT JOIN "mon_hoc" mh ON mh."ma_mh" = cs."ma_mh"
  LEFT JOIN "hoc_ky" hk ON hk."hoc_ky_id" = cs."hoc_ky_id"
  LEFT JOIN "nam_hoc" nh ON nh."nam_hoc_id" = hk."nam_hoc_id"
  LEFT JOIN "lop" l ON l."lop_id" = cs."lop_id"
  LEFT JOIN "users" u ON u."id" = cs."lecturer_id"
`;

async function insertPgAuditLogInTx(
  client: pg.PoolClient,
  entry: {
    actor: CourseSectionActorContext;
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
  const auditId = `LOG-CS-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  await client.query(
    `INSERT INTO "audit_logs" (
       "id", "timestamp", "user", "role", "action", "target", "details", "status", "ip", "created_at",
       "actor_user_id", "entity_type", "entity_id", "before_json", "after_json", "reason"
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15::jsonb, $16)`,
    [
      auditId,
      formatAuditTimestamp(now),
      entry.actor.username || 'admin',
      entry.actor.role,
      entry.action,
      entry.target,
      entry.details,
      'SUCCESS',
      entry.actor.ip || '127.0.0.1',
      now.toISOString(),
      entry.actor.userId,
      'COURSE_SECTION',
      entry.entityId,
      entry.beforeJson !== null && entry.beforeJson !== undefined
        ? JSON.stringify(entry.beforeJson)
        : null,
      entry.afterJson !== null && entry.afterJson !== undefined
        ? JSON.stringify(entry.afterJson)
        : null,
      entry.reason ?? null,
    ]
  );
}

async function buildPgReferenceSnapshotInTx(
  client: pg.PoolClient,
  params: {
    maMH: string;
    hocKyId: string;
    lopId: string | null;
    lecturerId: string | null;
    sectionCode: string;
    excludeSectionId?: string;
  }
): Promise<CourseSectionReferenceSnapshot> {
  const monHocIds = new Set<string>();
  const mhRes = await client.query(`SELECT "ma_mh" FROM "mon_hoc" WHERE "ma_mh" = $1 LIMIT 1`, [
    params.maMH,
  ]);
  for (const r of mhRes.rows) monHocIds.add(String(r.ma_mh));

  const hocKyMap = new Map<string, CourseSectionReferenceHocKy>();
  const hkRes = await client.query(
    `SELECT "hoc_ky_id", "nam_hoc_id" FROM "hoc_ky" WHERE "hoc_ky_id" = $1 LIMIT 1`,
    [params.hocKyId]
  );
  for (const r of hkRes.rows) {
    hocKyMap.set(String(r.hoc_ky_id), {
      hocKyID: String(r.hoc_ky_id),
      namHocID: String(r.nam_hoc_id),
    });
  }

  const lopIds = new Set<string>();
  if (params.lopId !== null) {
    const lopRes = await client.query(`SELECT "lop_id" FROM "lop" WHERE "lop_id" = $1 LIMIT 1`, [
      params.lopId,
    ]);
    for (const r of lopRes.rows) lopIds.add(String(r.lop_id));
  }

  const usersMap = new Map<string, CourseSectionReferenceUser>();
  if (params.lecturerId !== null) {
    const uRes = await client.query(
      `SELECT "id", "role", "status" FROM "users" WHERE "id" = $1 LIMIT 1`,
      [params.lecturerId]
    );
    for (const r of uRes.rows) {
      usersMap.set(String(r.id), {
        id: String(r.id),
        role: String(r.role),
        status: r.status != null ? String(r.status) : null,
      });
    }
  }

  const dupRes = await client.query(
    `SELECT "id", "hoc_ky_id", "section_code"
     FROM "course_sections"
     WHERE "hoc_ky_id" = $1 AND UPPER(TRIM("section_code")) = $2`,
    [params.hocKyId, normalizeSectionCode(params.sectionCode)]
  );
  const existingSections = dupRes.rows.map((r) => ({
    id: String(r.id),
    hocKyId: String(r.hoc_ky_id),
    sectionCode: String(r.section_code),
  }));

  return {
    monHocIds,
    hocKyMap,
    lopIds,
    usersMap,
    existingSections,
  };
}

async function buildJsonReferenceMaps() {
  const [monHocList, hocKyList, namHocList, lopList, usersList] = await Promise.all([
    getAllMonHoc(),
    getAllHocKy(),
    getAllNamHoc(),
    getAllLop(),
    getAllUsers(),
  ]);

  const monHocById = new Map<string, { maMH: string; tenMH: string; soTinChi: number }>();
  for (const m of monHocList) {
    if (m?.maMH) {
      monHocById.set(String(m.maMH), {
        maMH: String(m.maMH),
        tenMH: String(m.tenMH || ''),
        soTinChi: Number(m.soTinChi || 0),
      });
    }
  }

  const hocKyById = new Map<string, { hocKyID: string; tenHocKy: string; namHocID: string }>();
  for (const h of hocKyList) {
    if (h?.hocKyID) {
      hocKyById.set(String(h.hocKyID), {
        hocKyID: String(h.hocKyID),
        tenHocKy: String(h.tenHocKy || ''),
        namHocID: String(h.namHocID || ''),
      });
    }
  }

  const namHocById = new Map<string, { namHocID: string; tenNamHoc: string }>();
  for (const n of namHocList) {
    if (n?.namHocID) {
      namHocById.set(String(n.namHocID), {
        namHocID: String(n.namHocID),
        tenNamHoc: String(n.tenNamHoc || ''),
      });
    }
  }

  const lopById = new Map<string, { lopID: string; tenLop: string }>();
  for (const l of lopList) {
    if (l?.lopID) {
      lopById.set(String(l.lopID), {
        lopID: String(l.lopID),
        tenLop: String(l.tenLop || ''),
      });
    }
  }

  const usersById = new Map<
    string,
    { id: string; username: string; fullName: string; role: string; status?: string | null }
  >();
  for (const u of usersList) {
    if (u?.id) {
      usersById.set(String(u.id), {
        id: String(u.id),
        username: String(u.username || ''),
        fullName: String(u.fullName || ''),
        role: String(u.role || ''),
        status: u.status != null ? String(u.status) : null,
      });
    }
  }

  return { monHocById, hocKyById, namHocById, lopById, usersById };
}

function hydrateJsonCourseSectionView(
  section: CourseSection,
  maps: Awaited<ReturnType<typeof buildJsonReferenceMaps>>
): CourseSectionView {
  const mh = maps.monHocById.get(section.maMH);
  const hk = maps.hocKyById.get(section.hocKyId);
  const derivedNamHocId = hk?.namHocID || undefined;
  const nh = derivedNamHocId ? maps.namHocById.get(derivedNamHocId) : undefined;
  const lopObj = section.lopId ? maps.lopById.get(section.lopId) : undefined;
  const lecturerObj = section.lecturerId ? maps.usersById.get(section.lecturerId) : undefined;

  return {
    ...section,
    tenMH: mh?.tenMH,
    soTinChi: mh?.soTinChi,
    tenHocKy: hk?.tenHocKy,
    namHocId: derivedNamHocId,
    tenNamHoc: nh?.tenNamHoc,
    tenLop: section.lopId ? lopObj?.tenLop ?? null : null,
    lecturerName: section.lecturerId ? lecturerObj?.fullName ?? null : null,
    lecturerUsername: section.lecturerId ? lecturerObj?.username ?? null : null,
  };
}

/**
 * Ensures PostgreSQL schema (14_course_sections.sql + structured audit_logs columns)
 * or initializes isolated JSON store (.course_sections_storage.json) idempotently.
 */
export async function ensureCourseSectionsSchema(): Promise<void> {
  if (pool) {
    const client = await pool.connect();
    try {
      await client.query(`
        ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "actor_user_id" text;
        ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "entity_type" text;
        ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "entity_id" text;
        ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "before_json" jsonb;
        ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "after_json" jsonb;
        ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "reason" text;
      `);

      if (!fs.existsSync(COURSE_SECTIONS_MIGRATION_PATH)) {
        throw new Error(`Thiếu file migration: ${COURSE_SECTIONS_MIGRATION_PATH}`);
      }
      const ddl = fs.readFileSync(COURSE_SECTIONS_MIGRATION_PATH, 'utf-8');
      await client.query(ddl);
    } finally {
      client.release();
    }
    return;
  }

  loadCourseSectionsFromDisk();
  if (!fs.existsSync(COURSE_SECTIONS_STORE_PATH)) {
    saveCourseSectionsAtomically(memoryCourseSections);
  }
}

/**
 * Lists CourseSections with 3NF join projection and strict RBAC scoping:
 * - ADMIN: all sections matching filter
 * - LECTURER: read-only, strictly scoped to lecturer_id = actor.userId
 * - STUDENT: 403 FORBIDDEN_ROLE (Phase 3.2 scope)
 */
export async function listCourseSections(
  filter: CourseSectionFilterQuery,
  actor: CourseSectionActorContext
): Promise<CourseSectionRepositoryResult<CourseSectionView[]>> {
  if (actor.role !== 'ADMIN' && actor.role !== 'LECTURER') {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Bạn không có quyền xem danh sách lớp học phần.',
      httpStatus: 403,
    };
  }

  if (pool) {
    try {
      const conditions: string[] = [];
      const params: unknown[] = [];
      const pushParam = (val: unknown): string => {
        params.push(val);
        return `$${params.length}`;
      };

      if (actor.role === 'LECTURER') {
        conditions.push(`cs."lecturer_id" = ${pushParam(actor.userId)}`);
      } else if (filter.lecturerId && filter.lecturerId.trim()) {
        conditions.push(`cs."lecturer_id" = ${pushParam(filter.lecturerId.trim())}`);
      }

      if (filter.hocKyId && filter.hocKyId.trim()) {
        conditions.push(`cs."hoc_ky_id" = ${pushParam(filter.hocKyId.trim())}`);
      }
      if (filter.namHocId && filter.namHocId.trim()) {
        conditions.push(`hk."nam_hoc_id" = ${pushParam(filter.namHocId.trim())}`);
      }
      if (filter.maMH && filter.maMH.trim()) {
        conditions.push(`cs."ma_mh" = ${pushParam(filter.maMH.trim())}`);
      }
      if (filter.lopId && filter.lopId.trim()) {
        if (filter.lopId.trim() === '__MERGED__') {
          conditions.push(`cs."lop_id" IS NULL`);
        } else {
          conditions.push(`cs."lop_id" = ${pushParam(filter.lopId.trim())}`);
        }
      }
      if (filter.sectionType) {
        conditions.push(`cs."section_type" = ${pushParam(filter.sectionType)}`);
      }
      if (filter.status) {
        conditions.push(`cs."status" = ${pushParam(filter.status)}`);
      }
      if (filter.search && filter.search.trim()) {
        const pattern = `%${filter.search.trim()}%`;
        const p = pushParam(pattern);
        conditions.push(
          `(cs."section_code" ILIKE ${p} OR COALESCE(cs."section_name", '') ILIKE ${p} OR cs."ma_mh" ILIKE ${p} OR COALESCE(mh."ten_mh", '') ILIKE ${p})`
        );
      }

      const whereSql = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
      const orderSql = ` ORDER BY cs."created_at" DESC, cs."section_code" ASC`;
      const result = await pool.query(`${PG_SELECT_VIEW_SQL}${whereSql}${orderSql}`, params);

      return {
        success: true,
        data: result.rows.map((r) => mapPgRowToCourseSectionView(r)),
        httpStatus: 200,
      };
    } catch (err) {
      return mapPgError(err);
    }
  }

  // JSON fallback
  const maps = await buildJsonReferenceMaps();
  const searchLower = filter.search?.trim().toLowerCase() || '';

  const views = memoryCourseSections
    .filter((sec) => {
      if (actor.role === 'LECTURER' && sec.lecturerId !== actor.userId) return false;
      if (actor.role === 'ADMIN' && filter.lecturerId?.trim() && sec.lecturerId !== filter.lecturerId.trim()) {
        return false;
      }
      if (filter.hocKyId?.trim() && sec.hocKyId !== filter.hocKyId.trim()) return false;
      if (filter.namHocId?.trim()) {
        const hk = maps.hocKyById.get(sec.hocKyId);
        if (!hk || hk.namHocID !== filter.namHocId.trim()) return false;
      }
      if (filter.maMH?.trim() && sec.maMH !== filter.maMH.trim()) return false;
      if (filter.lopId?.trim()) {
        if (filter.lopId.trim() === '__MERGED__') {
          if (sec.lopId !== null) return false;
        } else if (sec.lopId !== filter.lopId.trim()) {
          return false;
        }
      }
      if (filter.sectionType && sec.sectionType !== filter.sectionType) return false;
      if (filter.status && sec.status !== filter.status) return false;
      return true;
    })
    .map((sec) => hydrateJsonCourseSectionView(sec, maps))
    .filter((view) => {
      if (!searchLower) return true;
      return (
        view.sectionCode.toLowerCase().includes(searchLower) ||
        (view.sectionName || '').toLowerCase().includes(searchLower) ||
        view.maMH.toLowerCase().includes(searchLower) ||
        (view.tenMH || '').toLowerCase().includes(searchLower)
      );
    })
    .sort((a, b) => {
      const dateCmp = b.createdAt.localeCompare(a.createdAt);
      return dateCmp !== 0 ? dateCmp : a.sectionCode.localeCompare(b.sectionCode);
    });

  return {
    success: true,
    data: views,
    httpStatus: 200,
  };
}

/**
 * Fetches a single CourseSectionView by ID with RBAC enforcement.
 */
export async function getCourseSectionById(
  id: string,
  actor: CourseSectionActorContext
): Promise<CourseSectionRepositoryResult<CourseSectionView>> {
  if (actor.role !== 'ADMIN' && actor.role !== 'LECTURER') {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Bạn không có quyền xem chi tiết lớp học phần.',
      httpStatus: 403,
    };
  }

  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'COURSE_SECTION_NOT_FOUND',
      message: 'Không tìm thấy lớp học phần.',
      httpStatus: 404,
    };
  }

  if (pool) {
    try {
      const res = await pool.query(`${PG_SELECT_VIEW_SQL} WHERE cs."id" = $1 LIMIT 1`, [cleanId]);
      if (res.rows.length === 0) {
        return {
          success: false,
          errorCode: 'COURSE_SECTION_NOT_FOUND',
          message: 'Không tìm thấy lớp học phần.',
          httpStatus: 404,
        };
      }
      const view = mapPgRowToCourseSectionView(res.rows[0]);
      if (!canRoleViewCourseSection(actor.role, actor.userId, view)) {
        return {
          success: false,
          errorCode: 'FORBIDDEN_ROLE',
          message: 'Giảng viên chỉ được phép xem lớp học phần được phân công.',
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

  const found = memoryCourseSections.find((s) => s.id === cleanId);
  if (!found) {
    return {
      success: false,
      errorCode: 'COURSE_SECTION_NOT_FOUND',
      message: 'Không tìm thấy lớp học phần.',
      httpStatus: 404,
    };
  }
  if (!canRoleViewCourseSection(actor.role, actor.userId, found)) {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Giảng viên chỉ được phép xem lớp học phần được phân công.',
      httpStatus: 403,
    };
  }
  const maps = await buildJsonReferenceMaps();
  return {
    success: true,
    data: hydrateJsonCourseSectionView(found, maps),
    httpStatus: 200,
  };
}

/**
 * Creates a new CourseSection (ADMIN only) atomically with audit_logs persistence.
 */
export async function createCourseSection(
  input: CreateCourseSectionInput,
  actor: CourseSectionActorContext
): Promise<CourseSectionRepositoryResult<CourseSectionView>> {
  if (!canRoleMutateCourseSection(actor.role)) {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Chỉ Quản trị viên (ADMIN) mới có quyền tạo lớp học phần.',
      httpStatus: 403,
    };
  }

  const preCheck = validateCreateCourseSection(input, undefined, actor.role);
  if (!preCheck.valid || !preCheck.data) {
    return mapValidationFailure(preCheck.errors);
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const refs = await buildPgReferenceSnapshotInTx(client, {
        maMH: preCheck.data.maMH,
        hocKyId: preCheck.data.hocKyId,
        lopId: preCheck.data.lopId,
        lecturerId: preCheck.data.lecturerId,
        sectionCode: preCheck.data.sectionCode,
      });

      const fullValidation = validateCreateCourseSection(input, refs, actor.role);
      if (!fullValidation.valid || !fullValidation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(fullValidation.errors);
      }

      const d = fullValidation.data;
      const nowIso = new Date().toISOString();
      const newRecord: CourseSection = {
        id: generateCourseSectionId(),
        sectionCode: d.sectionCode,
        sectionName: d.sectionName,
        maMH: d.maMH,
        hocKyId: d.hocKyId,
        lopId: d.lopId,
        lecturerId: d.lecturerId,
        sectionType: d.sectionType,
        status: d.status,
        maxCapacity: d.maxCapacity,
        minCapacity: d.minCapacity,
        startDate: d.startDate,
        endDate: d.endDate,
        notes: d.notes,
        createdBy: actor.userId,
        updatedBy: actor.userId,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      await client.query(
        `INSERT INTO "course_sections" (
           "id", "section_code", "section_name", "ma_mh", "hoc_ky_id", "lop_id", "lecturer_id",
           "section_type", "status", "max_capacity", "min_capacity", "start_date", "end_date",
           "notes", "created_by", "updated_by", "created_at", "updated_at"
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
        [
          newRecord.id,
          newRecord.sectionCode,
          newRecord.sectionName,
          newRecord.maMH,
          newRecord.hocKyId,
          newRecord.lopId,
          newRecord.lecturerId,
          newRecord.sectionType,
          newRecord.status,
          newRecord.maxCapacity,
          newRecord.minCapacity,
          newRecord.startDate,
          newRecord.endDate,
          newRecord.notes,
          newRecord.createdBy,
          newRecord.updatedBy,
          newRecord.createdAt,
          newRecord.updatedAt,
        ]
      );

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'CREATE_COURSE_SECTION',
        target: `Lớp học phần ${newRecord.sectionCode} (${newRecord.maMH})`,
        details: `Tạo mới lớp học phần ${newRecord.sectionCode} - Học kỳ ${newRecord.hocKyId} (${newRecord.sectionType}, ${newRecord.status})`,
        entityId: newRecord.id,
        beforeJson: null,
        afterJson: newRecord,
      });

      const viewRes = await client.query(`${PG_SELECT_VIEW_SQL} WHERE cs."id" = $1 LIMIT 1`, [
        newRecord.id,
      ]);

      await client.query('COMMIT');
      return {
        success: true,
        data: mapPgRowToCourseSectionView(viewRes.rows[0]),
        httpStatus: 201,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return mapPgError(err);
    } finally {
      client.release();
    }
  }

  // JSON fallback (serialized + atomic + snapshot rollback + audit)
  return withJsonWriteLock(async () => {
    const maps = await buildJsonReferenceMaps();
    const refs: CourseSectionReferenceSnapshot = {
      monHocIds: new Set(maps.monHocById.keys()),
      hocKyMap: maps.hocKyById,
      lopIds: new Set(maps.lopById.keys()),
      usersMap: maps.usersById,
      existingSections: memoryCourseSections.map((s) => ({
        id: s.id,
        hocKyId: s.hocKyId,
        sectionCode: s.sectionCode,
      })),
    };

    const validation = validateCreateCourseSection(input, refs, actor.role);
    if (!validation.valid || !validation.data) {
      return mapValidationFailure(validation.errors);
    }

    const d = validation.data;
    const nowIso = new Date().toISOString();
    const newRecord: CourseSection = {
      id: generateCourseSectionId(),
      sectionCode: d.sectionCode,
      sectionName: d.sectionName,
      maMH: d.maMH,
      hocKyId: d.hocKyId,
      lopId: d.lopId,
      lecturerId: d.lecturerId,
      sectionType: d.sectionType,
      status: d.status,
      maxCapacity: d.maxCapacity,
      minCapacity: d.minCapacity,
      startDate: d.startDate,
      endDate: d.endDate,
      notes: d.notes,
      createdBy: actor.userId,
      updatedBy: actor.userId,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const prevSnapshot = [...memoryCourseSections];
    try {
      memoryCourseSections = [...memoryCourseSections, newRecord];
      saveCourseSectionsAtomically(memoryCourseSections);
    } catch (err: any) {
      memoryCourseSections = prevSnapshot;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể ghi dữ liệu lớp học phần xuống tệp JSON.',
        httpStatus: 500,
      };
    }

    await createAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'CREATE_COURSE_SECTION',
      target: `Lớp học phần ${newRecord.sectionCode} (${newRecord.maMH})`,
      details: `Tạo mới lớp học phần ${newRecord.sectionCode} - Học kỳ ${newRecord.hocKyId} (${newRecord.sectionType}, ${newRecord.status})`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'COURSE_SECTION',
      entityId: newRecord.id,
      beforeJson: null,
      afterJson: newRecord,
    });

    return {
      success: true,
      data: hydrateJsonCourseSectionView(newRecord, maps),
      httpStatus: 201,
    };
  });
}

/**
 * Updates non-status fields of an existing CourseSection (ADMIN only).
 * - Blocks edits on terminal states (COMPLETED / CANCELLED).
 * - Blocks unassigning lecturerId while ACTIVE.
 * - Persists audit_logs in the same transaction.
 */
export async function updateCourseSection(
  id: string,
  input: UpdateCourseSectionInput,
  actor: CourseSectionActorContext
): Promise<CourseSectionRepositoryResult<CourseSectionView>> {
  if (!canRoleMutateCourseSection(actor.role)) {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Chỉ Quản trị viên (ADMIN) mới có quyền chỉnh sửa lớp học phần.',
      httpStatus: 403,
    };
  }

  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'COURSE_SECTION_NOT_FOUND',
      message: 'Không tìm thấy lớp học phần.',
      httpStatus: 404,
    };
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const lockRes = await client.query(
        `SELECT * FROM "course_sections" WHERE "id" = $1 FOR UPDATE`,
        [cleanId]
      );
      if (lockRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'COURSE_SECTION_NOT_FOUND',
          message: 'Không tìm thấy lớp học phần.',
          httpStatus: 404,
        };
      }

      const existing = mapPgRowToCourseSection(lockRes.rows[0]);
      const preCheck = validateUpdateCourseSection(existing, input, undefined, actor.role);
      if (!preCheck.valid || !preCheck.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(preCheck.errors);
      }

      const refs = await buildPgReferenceSnapshotInTx(client, {
        maMH: preCheck.data.maMH,
        hocKyId: preCheck.data.hocKyId,
        lopId: preCheck.data.lopId,
        lecturerId: preCheck.data.lecturerId,
        sectionCode: preCheck.data.sectionCode,
        excludeSectionId: existing.id,
      });

      const fullValidation = validateUpdateCourseSection(existing, input, refs, actor.role);
      if (!fullValidation.valid || !fullValidation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(fullValidation.errors);
      }

      const d = fullValidation.data;

      // Guard: Cannot shrink max_capacity below currently occupied seats (ENROLLED | COMPLETED | FAILED)
      if (d.maxCapacity < existing.maxCapacity) {
        const occRes = await client.query(
          `SELECT COUNT(*)::int AS cnt
             FROM "enrollments"
            WHERE "course_section_id" = $1
              AND "enrollment_status" IN ('ENROLLED', 'COMPLETED', 'FAILED')`,
          [existing.id]
        );
        const occupiedCount = Number(occRes.rows[0]?.cnt || 0);
        if (d.maxCapacity < occupiedCount) {
          await client.query('ROLLBACK');
          return {
            success: false,
            errorCode: 'CAPACITY_BELOW_ENROLLED_COUNT',
            message: `Không thể giảm sức chứa tối đa xuống ${d.maxCapacity} vì lớp học phần đã có ${occupiedCount} sinh viên chiếm chỗ.`,
            httpStatus: 409,
          };
        }
      }

      const nowIso = new Date().toISOString();
      const updatedRecord: CourseSection = {
        ...existing,
        sectionCode: d.sectionCode,
        sectionName: d.sectionName,
        maMH: d.maMH,
        hocKyId: d.hocKyId,
        lopId: d.lopId,
        lecturerId: d.lecturerId,
        sectionType: d.sectionType,
        maxCapacity: d.maxCapacity,
        minCapacity: d.minCapacity,
        startDate: d.startDate,
        endDate: d.endDate,
        notes: d.notes,
        updatedBy: actor.userId,
        updatedAt: nowIso,
      };

      await client.query(
        `UPDATE "course_sections"
         SET "section_code" = $2,
             "section_name" = $3,
             "ma_mh" = $4,
             "hoc_ky_id" = $5,
             "lop_id" = $6,
             "lecturer_id" = $7,
             "section_type" = $8,
             "max_capacity" = $9,
             "min_capacity" = $10,
             "start_date" = $11,
             "end_date" = $12,
             "notes" = $13,
             "updated_by" = $14,
             "updated_at" = $15
         WHERE "id" = $1`,
        [
          updatedRecord.id,
          updatedRecord.sectionCode,
          updatedRecord.sectionName,
          updatedRecord.maMH,
          updatedRecord.hocKyId,
          updatedRecord.lopId,
          updatedRecord.lecturerId,
          updatedRecord.sectionType,
          updatedRecord.maxCapacity,
          updatedRecord.minCapacity,
          updatedRecord.startDate,
          updatedRecord.endDate,
          updatedRecord.notes,
          updatedRecord.updatedBy,
          updatedRecord.updatedAt,
        ]
      );

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'UPDATE_COURSE_SECTION',
        target: `Lớp học phần ${updatedRecord.sectionCode} (${updatedRecord.maMH})`,
        details: `Cập nhật thông tin lớp học phần ${updatedRecord.sectionCode}`,
        entityId: updatedRecord.id,
        beforeJson: existing,
        afterJson: updatedRecord,
      });

      const viewRes = await client.query(`${PG_SELECT_VIEW_SQL} WHERE cs."id" = $1 LIMIT 1`, [
        updatedRecord.id,
      ]);

      await client.query('COMMIT');
      return {
        success: true,
        data: mapPgRowToCourseSectionView(viewRes.rows[0]),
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
    const idx = memoryCourseSections.findIndex((s) => s.id === cleanId);
    if (idx === -1) {
      return {
        success: false,
        errorCode: 'COURSE_SECTION_NOT_FOUND',
        message: 'Không tìm thấy lớp học phần.',
        httpStatus: 404,
      };
    }

    const existing = memoryCourseSections[idx];
    const maps = await buildJsonReferenceMaps();
    const refs: CourseSectionReferenceSnapshot = {
      monHocIds: new Set(maps.monHocById.keys()),
      hocKyMap: maps.hocKyById,
      lopIds: new Set(maps.lopById.keys()),
      usersMap: maps.usersById,
      existingSections: memoryCourseSections.map((s) => ({
        id: s.id,
        hocKyId: s.hocKyId,
        sectionCode: s.sectionCode,
      })),
    };

    const validation = validateUpdateCourseSection(existing, input, refs, actor.role);
    if (!validation.valid || !validation.data) {
      return mapValidationFailure(validation.errors);
    }

    const d = validation.data;

    // Guard: Cannot shrink maxCapacity below currently occupied seats (ENROLLED | COMPLETED | FAILED)
    const enrollmentGuard = sectionDownstreamGuardRegistry.get('enrollments');
    if (d.maxCapacity < existing.maxCapacity && enrollmentGuard?.countOccupiedBySection) {
      const occupiedCount = enrollmentGuard.countOccupiedBySection(existing.id);
      if (d.maxCapacity < occupiedCount) {
        return {
          success: false,
          errorCode: 'CAPACITY_BELOW_ENROLLED_COUNT',
          message: `Không thể giảm sức chứa tối đa xuống ${d.maxCapacity} vì lớp học phần đã có ${occupiedCount} sinh viên chiếm chỗ.`,
          httpStatus: 409,
        };
      }
    }

    const nowIso = new Date().toISOString();
    const updatedRecord: CourseSection = {
      ...existing,
      sectionCode: d.sectionCode,
      sectionName: d.sectionName,
      maMH: d.maMH,
      hocKyId: d.hocKyId,
      lopId: d.lopId,
      lecturerId: d.lecturerId,
      sectionType: d.sectionType,
      maxCapacity: d.maxCapacity,
      minCapacity: d.minCapacity,
      startDate: d.startDate,
      endDate: d.endDate,
      notes: d.notes,
      updatedBy: actor.userId,
      updatedAt: nowIso,
    };

    const prevSnapshot = [...memoryCourseSections];
    try {
      const nextList = [...memoryCourseSections];
      nextList[idx] = updatedRecord;
      memoryCourseSections = nextList;
      saveCourseSectionsAtomically(memoryCourseSections);
    } catch (err: any) {
      memoryCourseSections = prevSnapshot;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể cập nhật tệp JSON lớp học phần.',
        httpStatus: 500,
      };
    }

    await createAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'UPDATE_COURSE_SECTION',
      target: `Lớp học phần ${updatedRecord.sectionCode} (${updatedRecord.maMH})`,
      details: `Cập nhật thông tin lớp học phần ${updatedRecord.sectionCode}`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'COURSE_SECTION',
      entityId: updatedRecord.id,
      beforeJson: existing,
      afterJson: updatedRecord,
    });

    return {
      success: true,
      data: hydrateJsonCourseSectionView(updatedRecord, maps),
      httpStatus: 200,
    };
  });
}

/**
 * Executes a strict state-machine transition (ADMIN only).
 * - Blocks LECTURER and STUDENT (403 FORBIDDEN_ROLE).
 * - Blocks reopening COMPLETED / CANCELLED terminal states (409 TERMINAL_STATE_IMMUTABLE).
 * - Requires lecturer_id IS NOT NULL for ACTIVE (400 ACTIVE_REQUIRES_LECTURER).
 * - Persists audit_logs atomically inside the same transaction.
 */
export async function changeCourseSectionStatus(
  id: string,
  input: ChangeCourseSectionStatusInput,
  actor: CourseSectionActorContext
): Promise<CourseSectionRepositoryResult<CourseSectionView>> {
  if (!canRoleMutateCourseSection(actor.role)) {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Chỉ Quản trị viên (ADMIN) mới có quyền thay đổi trạng thái lớp học phần.',
      httpStatus: 403,
    };
  }

  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'COURSE_SECTION_NOT_FOUND',
      message: 'Không tìm thấy lớp học phần.',
      httpStatus: 404,
    };
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const lockRes = await client.query(
        `SELECT * FROM "course_sections" WHERE "id" = $1 FOR UPDATE`,
        [cleanId]
      );
      if (lockRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'COURSE_SECTION_NOT_FOUND',
          message: 'Không tìm thấy lớp học phần.',
          httpStatus: 404,
        };
      }

      const existing = mapPgRowToCourseSection(lockRes.rows[0]);
      const validation = validateStatusChangeCourseSection(existing, input, actor.role);
      if (!validation.valid || !validation.data) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      // If activating, verify the assigned lecturer is still a valid active LECTURER
      if (validation.data.toStatus === 'ACTIVE' && existing.lecturerId) {
        const uRes = await client.query(
          `SELECT "id", "role", "status" FROM "users" WHERE "id" = $1 LIMIT 1`,
          [existing.lecturerId]
        );
        const u = uRes.rows[0];
        if (!u) {
          await client.query('ROLLBACK');
          return {
            success: false,
            errorCode: 'INVALID_REFERENCE_LECTURER',
            message: 'Giảng viên được phân công không tồn tại trong hệ thống.',
            httpStatus: 400,
          };
        }
        if (String(u.role) !== 'LECTURER') {
          await client.query('ROLLBACK');
          return {
            success: false,
            errorCode: 'LECTURER_ROLE_REQUIRED',
            message: 'Tài khoản đứng lớp phải có vai trò LECTURER.',
            httpStatus: 400,
          };
        }
        if (String(u.status) === 'LOCKED') {
          await client.query('ROLLBACK');
          return {
            success: false,
            errorCode: 'LECTURER_ACCOUNT_LOCKED',
            message: 'Không thể kích hoạt lớp học phần khi tài khoản giảng viên đang bị khóa.',
            httpStatus: 400,
          };
        }
      }

      // Guard: Cannot transition course_section -> CANCELLED while active enrollments (PENDING | ENROLLED) exist.
      // Admin must explicitly handle (DROPPED / REJECTED) enrollments first — no auto-drop/reject/move.
      if (validation.data.toStatus === 'CANCELLED') {
        const actRes = await client.query(
          `SELECT COUNT(*)::int AS cnt
             FROM "enrollments"
            WHERE "course_section_id" = $1
              AND "enrollment_status" IN ('PENDING', 'ENROLLED')`,
          [existing.id]
        );
        const activeCount = Number(actRes.rows[0]?.cnt || 0);
        if (activeCount > 0) {
          await client.query('ROLLBACK');
          return {
            success: false,
            errorCode: 'COURSE_SECTION_HAS_ACTIVE_ENROLLMENTS',
            message: `Không thể hủy lớp học phần khi vẫn còn ${activeCount} ghi danh đang hoạt động (PENDING/ENROLLED). Quản trị viên phải xử lý ghi danh trước.`,
            httpStatus: 409,
          };
        }

        // Phase 3.5 Guard: Cannot cancel course_section while OPEN or LOCKED attendance_sessions exist.
        let activeAttendanceSessions = 0;
        try {
          const attRes = await client.query(
            `SELECT COUNT(*)::int AS cnt
               FROM "attendance_sessions"
              WHERE "course_section_id" = $1
                AND "session_status" <> 'CANCELLED'`,
            [existing.id]
          );
          activeAttendanceSessions = Number(attRes.rows[0]?.cnt || 0);
        } catch (attErr: any) {
          if (attErr?.code !== '42P01') throw attErr;
        }
        if (activeAttendanceSessions > 0) {
          await client.query('ROLLBACK');
          return {
            success: false,
            errorCode: 'COURSE_SECTION_IN_USE',
            message: `Không thể hủy lớp học phần khi vẫn còn ${activeAttendanceSessions} buổi điểm danh đang hoạt động (OPEN/LOCKED).`,
            httpStatus: 409,
          };
        }
      }

      const nowIso = new Date().toISOString();
      await client.query(
        `UPDATE "course_sections"
         SET "status" = $2,
             "updated_by" = $3,
             "updated_at" = $4
         WHERE "id" = $1`,
        [existing.id, validation.data.toStatus, actor.userId, nowIso]
      );

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'CHANGE_COURSE_SECTION_STATUS',
        target: `Lớp học phần ${existing.sectionCode} (${existing.maMH})`,
        details: `Chuyển trạng thái lớp học phần ${existing.sectionCode}: ${validation.data.fromStatus} -> ${validation.data.toStatus}`,
        entityId: existing.id,
        beforeJson: { status: validation.data.fromStatus, lecturerId: existing.lecturerId },
        afterJson: { status: validation.data.toStatus, lecturerId: existing.lecturerId },
        reason: validation.data.reason,
      });

      const viewRes = await client.query(`${PG_SELECT_VIEW_SQL} WHERE cs."id" = $1 LIMIT 1`, [
        existing.id,
      ]);

      await client.query('COMMIT');
      return {
        success: true,
        data: mapPgRowToCourseSectionView(viewRes.rows[0]),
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
    const idx = memoryCourseSections.findIndex((s) => s.id === cleanId);
    if (idx === -1) {
      return {
        success: false,
        errorCode: 'COURSE_SECTION_NOT_FOUND',
        message: 'Không tìm thấy lớp học phần.',
        httpStatus: 404,
      };
    }

    const existing = memoryCourseSections[idx];
    const validation = validateStatusChangeCourseSection(existing, input, actor.role);
    if (!validation.valid || !validation.data) {
      return mapValidationFailure(validation.errors);
    }

    const maps = await buildJsonReferenceMaps();
    if (validation.data.toStatus === 'ACTIVE' && existing.lecturerId) {
      const u = maps.usersById.get(existing.lecturerId);
      if (!u) {
        return {
          success: false,
          errorCode: 'INVALID_REFERENCE_LECTURER',
          message: 'Giảng viên được phân công không tồn tại trong hệ thống.',
          httpStatus: 400,
        };
      }
      if (u.role !== 'LECTURER') {
        return {
          success: false,
          errorCode: 'LECTURER_ROLE_REQUIRED',
          message: 'Tài khoản đứng lớp phải có vai trò LECTURER.',
          httpStatus: 400,
        };
      }
      if (u.status === 'LOCKED') {
        return {
          success: false,
          errorCode: 'LECTURER_ACCOUNT_LOCKED',
          message: 'Không thể kích hoạt lớp học phần khi tài khoản giảng viên đang bị khóa.',
          httpStatus: 400,
        };
      }
    }

    // Guard: Cannot transition course_section -> CANCELLED while active enrollments or downstream attendance sessions exist.
    if (validation.data.toStatus === 'CANCELLED') {
      const enrollmentGuard = sectionDownstreamGuardRegistry.get('enrollments');
      if (enrollmentGuard?.countActiveBySection) {
        const activeCount = enrollmentGuard.countActiveBySection(existing.id);
        if (activeCount > 0) {
          return {
            success: false,
            errorCode: 'COURSE_SECTION_HAS_ACTIVE_ENROLLMENTS',
            message: `Không thể hủy lớp học phần khi vẫn còn ${activeCount} ghi danh đang hoạt động (PENDING/ENROLLED). Quản trị viên phải xử lý ghi danh trước.`,
            httpStatus: 409,
          };
        }
      }

      for (const [moduleName, guard] of sectionDownstreamGuardRegistry.entries()) {
        if (moduleName === 'enrollments' || !guard.countActiveBySection) continue;
        const activeDownstreamCount = guard.countActiveBySection(existing.id);
        if (activeDownstreamCount > 0) {
          return {
            success: false,
            errorCode: 'COURSE_SECTION_IN_USE',
            message:
              guard.getConflictMessage?.('CANCEL', activeDownstreamCount) ||
              `Không thể hủy lớp học phần khi vẫn còn ${activeDownstreamCount} bản ghi đang hoạt động ở phân hệ ${moduleName}.`,
            httpStatus: 409,
          };
        }
      }
    }

    const nowIso = new Date().toISOString();
    const updatedRecord: CourseSection = {
      ...existing,
      status: validation.data.toStatus,
      updatedBy: actor.userId,
      updatedAt: nowIso,
    };

    const prevSnapshot = [...memoryCourseSections];
    try {
      const nextList = [...memoryCourseSections];
      nextList[idx] = updatedRecord;
      memoryCourseSections = nextList;
      saveCourseSectionsAtomically(memoryCourseSections);
    } catch (err: any) {
      memoryCourseSections = prevSnapshot;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể cập nhật trạng thái lớp học phần xuống tệp JSON.',
        httpStatus: 500,
      };
    }

    await createAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'CHANGE_COURSE_SECTION_STATUS',
      target: `Lớp học phần ${existing.sectionCode} (${existing.maMH})`,
      details: `Chuyển trạng thái lớp học phần ${existing.sectionCode}: ${validation.data.fromStatus} -> ${validation.data.toStatus}`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'COURSE_SECTION',
      entityId: existing.id,
      beforeJson: { status: validation.data.fromStatus, lecturerId: existing.lecturerId },
      afterJson: { status: validation.data.toStatus, lecturerId: existing.lecturerId },
      reason: validation.data.reason ?? undefined,
    });

    return {
      success: true,
      data: hydrateJsonCourseSectionView(updatedRecord, maps),
      httpStatus: 200,
    };
  });
}

/**
 * Hard-deletes a CourseSection (ADMIN only, allowed strictly in DRAFT or CANCELLED).
 * Persists audit_logs inside the same transaction.
 */
export async function deleteCourseSection(
  id: string,
  actor: CourseSectionActorContext
): Promise<CourseSectionRepositoryResult<{ id: string }>> {
  if (!canRoleMutateCourseSection(actor.role)) {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Chỉ Quản trị viên (ADMIN) mới có quyền xóa lớp học phần.',
      httpStatus: 403,
    };
  }

  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return {
      success: false,
      errorCode: 'COURSE_SECTION_NOT_FOUND',
      message: 'Không tìm thấy lớp học phần.',
      httpStatus: 404,
    };
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const lockRes = await client.query(
        `SELECT * FROM "course_sections" WHERE "id" = $1 FOR UPDATE`,
        [cleanId]
      );
      if (lockRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'COURSE_SECTION_NOT_FOUND',
          message: 'Không tìm thấy lớp học phần.',
          httpStatus: 404,
        };
      }

      const existing = mapPgRowToCourseSection(lockRes.rows[0]);
      const validation = validateDeleteCourseSection(existing, actor.role);
      if (!validation.valid) {
        await client.query('ROLLBACK');
        return mapValidationFailure(validation.errors);
      }

      // Step 3.3 Mandatory Deletion Guard: block deleting section if ANY enrollment exists
      const enrRes = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM "enrollments" WHERE "course_section_id" = $1`,
        [existing.id]
      );
      const totalEnrollments = Number(enrRes.rows[0]?.cnt || 0);
      if (totalEnrollments > 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'COURSE_SECTION_HAS_ENROLLMENTS',
          message: `Không thể xóa lớp học phần vì đang có ${totalEnrollments} bản ghi ghi danh tham chiếu.`,
          httpStatus: 409,
        };
      }

      // Phase 3.5 Mandatory Deletion Guard: block deleting section if ANY attendance_sessions exist
      let totalAttendanceSessions = 0;
      try {
        const attRes = await client.query(
          `SELECT COUNT(*)::int AS cnt FROM "attendance_sessions" WHERE "course_section_id" = $1`,
          [existing.id]
        );
        totalAttendanceSessions = Number(attRes.rows[0]?.cnt || 0);
      } catch (attErr: any) {
        if (attErr?.code !== '42P01') throw attErr;
      }
      if (totalAttendanceSessions > 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          errorCode: 'COURSE_SECTION_IN_USE',
          message: `Không thể xóa lớp học phần vì đang có ${totalAttendanceSessions} buổi điểm danh (attendance_sessions) tham chiếu.`,
          httpStatus: 409,
        };
      }

      await client.query(`DELETE FROM "course_sections" WHERE "id" = $1`, [existing.id]);

      await insertPgAuditLogInTx(client, {
        actor,
        action: 'DELETE_COURSE_SECTION',
        target: `Lớp học phần ${existing.sectionCode} (${existing.maMH})`,
        details: `Xóa lớp học phần ${existing.sectionCode} (trạng thái ${existing.status})`,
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
    const idx = memoryCourseSections.findIndex((s) => s.id === cleanId);
    if (idx === -1) {
      return {
        success: false,
        errorCode: 'COURSE_SECTION_NOT_FOUND',
        message: 'Không tìm thấy lớp học phần.',
        httpStatus: 404,
      };
    }

    const existing = memoryCourseSections[idx];
    const validation = validateDeleteCourseSection(existing, actor.role);
    if (!validation.valid) {
      return mapValidationFailure(validation.errors);
    }

    // Step 3.3 Mandatory Deletion Guard: block deleting section if ANY enrollment exists
    const enrollmentGuard = sectionDownstreamGuardRegistry.get('enrollments');
    if (enrollmentGuard) {
      const totalEnrollments = enrollmentGuard.countTotalBySection(existing.id);
      if (totalEnrollments > 0) {
        return {
          success: false,
          errorCode: 'COURSE_SECTION_HAS_ENROLLMENTS',
          message: `Không thể xóa lớp học phần vì đang có ${totalEnrollments} bản ghi ghi danh tham chiếu.`,
          httpStatus: 409,
        };
      }
    }

    // Phase 3.5 Multi-Provider Deletion Guard: block deleting section if ANY downstream attendance_sessions exist
    for (const [moduleName, guard] of sectionDownstreamGuardRegistry.entries()) {
      if (moduleName === 'enrollments') continue;
      const totalDownstream = guard.countTotalBySection(existing.id);
      if (totalDownstream > 0) {
        return {
          success: false,
          errorCode: 'COURSE_SECTION_IN_USE',
          message:
            guard.getConflictMessage?.('DELETE', totalDownstream) ||
            `Không thể xóa lớp học phần vì đang có ${totalDownstream} bản ghi tham chiếu ở phân hệ ${moduleName}.`,
          httpStatus: 409,
        };
      }
    }

    const prevSnapshot = [...memoryCourseSections];
    try {
      memoryCourseSections = memoryCourseSections.filter((s) => s.id !== existing.id);
      saveCourseSectionsAtomically(memoryCourseSections);
    } catch (err: any) {
      memoryCourseSections = prevSnapshot;
      return {
        success: false,
        errorCode: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Không thể xóa lớp học phần trong tệp JSON.',
        httpStatus: 500,
      };
    }

    await createAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'DELETE_COURSE_SECTION',
      target: `Lớp học phần ${existing.sectionCode} (${existing.maMH})`,
      details: `Xóa lớp học phần ${existing.sectionCode} (trạng thái ${existing.status})`,
      ip: actor.ip,
      actorUserId: actor.userId,
      entityType: 'COURSE_SECTION',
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
 * Referential integrity guard for parent deletion checks (mon_hoc, hoc_ky, lop, users/lecturer).
 */
export async function countCourseSectionsReferencing(
  entityType: CourseSectionReferenceEntityType,
  entityId: string
): Promise<number> {
  const cleanId = String(entityId || '').trim();
  if (!cleanId) return 0;

  if (pool) {
    const columnMap: Record<CourseSectionReferenceEntityType, string> = {
      MON_HOC: '"ma_mh"',
      HOC_KY: '"hoc_ky_id"',
      LOP: '"lop_id"',
      LECTURER: '"lecturer_id"',
    };
    const col = columnMap[entityType];
    const res = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM "course_sections" WHERE ${col} = $1`,
      [cleanId]
    );
    return Number(res.rows[0]?.cnt || 0);
  }

  return memoryCourseSections.filter((sec) => {
    if (entityType === 'MON_HOC') return sec.maMH === cleanId;
    if (entityType === 'HOC_KY') return sec.hocKyId === cleanId;
    if (entityType === 'LOP') return sec.lopId === cleanId;
    return sec.lecturerId === cleanId;
  }).length;
}

/**
 * Counts ACTIVE course sections assigned to a specific lecturer.
 * Used as an integrity guard before changing a LECTURER's role or locking their account.
 */
export async function countActiveCourseSectionsForLecturer(lecturerId: string): Promise<number> {
  const cleanId = String(lecturerId || '').trim();
  if (!cleanId) return 0;

  if (pool) {
    const res = await pool.query(
      `SELECT COUNT(*)::int AS cnt
         FROM "course_sections"
        WHERE "lecturer_id" = $1
          AND "status" = 'ACTIVE'`,
      [cleanId]
    );
    return Number(res.rows[0]?.cnt || 0);
  }

  return memoryCourseSections.filter(
    (sec) => sec.lecturerId === cleanId && sec.status === 'ACTIVE'
  ).length;
}

/**
 * Counts course sections belonging to any of the provided hoc_ky IDs (3NF guard for nam_hoc deletion).
 */
export async function countCourseSectionsByHocKyIds(hocKyIds: string[]): Promise<number> {
  const cleanIds = Array.from(
    new Set((hocKyIds || []).map((id) => String(id || '').trim()).filter(Boolean))
  );
  if (cleanIds.length === 0) return 0;

  if (pool) {
    const res = await pool.query(
      `SELECT COUNT(*)::int AS cnt
         FROM "course_sections"
        WHERE "hoc_ky_id" = ANY($1::text[])`,
      [cleanIds]
    );
    return Number(res.rows[0]?.cnt || 0);
  }

  const idSet = new Set(cleanIds);
  return memoryCourseSections.filter((sec) => idSet.has(sec.hocKyId)).length;
}

/**
 * Clears all course_sections records (for admin reset or isolated test teardown).
 */
export async function clearAllCourseSectionsData(): Promise<void> {
  if (pool) {
    await pool.query(`DELETE FROM "course_sections"`);
    return;
  }
  await withJsonWriteLock(async () => {
    memoryCourseSections = [];
    saveCourseSectionsAtomically(memoryCourseSections);
  });
}

/**
 * Internal read-only snapshot helper for cross-store JSON fallback parity (e.g., enrollmentStore).
 * Returns shallow-cloned CourseSection records; NOT exposed as a public HTTP API.
 */
export function getCourseSectionsSnapshotInternal(): CourseSection[] {
  return memoryCourseSections.map((sec) => ({ ...sec }));
}
