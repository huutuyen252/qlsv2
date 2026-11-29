import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type pg from 'pg';
import * as dbModule from '../db/index';
import {
  createAuditLog,
  createIdMapping,
  getAllDiemDanh,
  getAllHocKy,
  getAllIdMappings,
  getAllMigrationConflicts,
  getAllMonHoc,
  getAllSinhVien,
  getAllUsers,
  logMigrationConflict,
  updateIdMappingStatus,
  updateMigrationConflictResolution,
} from '../db/dbOperations';
import { listCourseSections } from '../db/courseSectionStore';
import { listEnrollments } from '../db/enrollmentStore';
import {
  getAttendanceLegacyConfig,
  getAttendanceLegacyTelemetry,
  isLegacyAttendanceFrozen,
} from '../config/attendanceLegacyConfig';
import {
  bulkMarkAttendance,
  createAttendanceSession,
  deleteAttendanceRecord,
  deleteAttendanceSession,
  getAttendanceSessionById,
  listAttendanceRecords,
  listAttendanceSessions,
  lockAttendanceSession,
  reopenAttendanceSession,
  updateAttendanceSession,
} from '../db/attendanceStore';
import {
  DEFAULT_PERIODS_COUNT,
  isValidIsoDateString,
  MAX_PERIODS_COUNT,
  MIN_REASON_LENGTH,
  MAX_REASON_LENGTH,
} from '../utils/attendanceValidation';
import {
  ATTENDANCE_MIGRATION_CONFLICT_TYPES,
  AttendanceActorContext,
  AttendanceArchiveInput,
  AttendanceArchiveSnapshot,
  AttendanceArchiveStatus,
  AttendanceArchiveVerificationState,
  AttendanceMigrationBatchMetadata,
  AttendanceMigrationBatchSnapshot,
  AttendanceMigrationCompletionReport,
  AttendanceMigrationConflictItem,
  AttendanceMigrationConflictType,
  AttendanceMigrationMappingItem,
  AttendanceMigrationParityReport,
  AttendanceMigrationPlannedRecord,
  AttendanceMigrationPlannedSession,
  AttendanceMigrationProgramStatus,
  AttendanceMigrationRollbackResult,
  AttendanceMigrationRunInput,
  AttendanceMigrationRunResult,
  AttendanceMigrationStatusReport,
  AttendanceRetirementGateItem,
  AttendanceRetirementReadinessReport,
  AttendanceSessionView,
  AttendanceStatus,
  CourseSectionView,
  DiemDanh,
  EnrollmentView,
  MigrationConflictResolutionStatus,
  ResolveMigrationConflictInput,
} from '../types';

const pool: pg.Pool | null = (dbModule as { pool?: pg.Pool | null }).pool || null;

const MIGRATION_FRAMEWORK_SQL_PATH = path.join(
  process.cwd(),
  'scripts',
  'migration',
  '18_attendance_migration_framework.sql'
);

const ARCHIVE_TABLE_SQL_PATH = path.join(
  process.cwd(),
  'scripts',
  'migration',
  '19_attendance_legacy_archive.sql'
);

const MANUAL_DROP_SQL_PATH = path.join(
  process.cwd(),
  'scripts',
  'migration',
  '20_attendance_legacy_drop_manual.sql'
);

const RETIREMENT_RUNBOOK_PATH = path.join(
  process.cwd(),
  'docs',
  'ATTENDANCE_RETIREMENT_RUNBOOK.md'
);

const JSON_ARCHIVE_FILE_PATH = path.resolve(
  process.cwd(),
  '.attendance_archive_phase36.json'
);

const DEFAULT_EXCUSE_FALLBACK_REASON = 'Vắng có phép (Chuyển đổi từ dữ liệu điểm danh cũ)';

let migrationExecutionQueue: Promise<unknown> = Promise.resolve();

function serializeMigrationOp<T>(fn: () => Promise<T>): Promise<T> {
  const next = migrationExecutionQueue.then(fn, fn);
  migrationExecutionQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function generateBatchId(): string {
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  return `ATT_MIG_${stamp}_${crypto.randomBytes(3).toString('hex')}`;
}


function createEmptyConflictBreakdown(): Record<AttendanceMigrationConflictType, number> {
  return {
    ORPHAN_STUDENT: 0,
    ORPHAN_SUBJECT: 0,
    MISSING_ENROLLMENT: 0,
    AMBIGUOUS_ENROLLMENT_MATCH: 0,
    INVALID_DATE_FORMAT: 0,
    INVALID_MISSED_PERIODS: 0,
    DUPLICATE_LEGACY_RECORD: 0,
    TARGET_SESSION_LOCKED: 0,
  };
}

/**
 * Parses legacy `ngay` values in YYYY-MM-DD, DD/MM/YYYY, or DD-MM-YYYY into strict ISO YYYY-MM-DD.
 */
export function normalizeLegacyAttendanceDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (isValidIsoDateString(trimmed)) {
    return trimmed;
  }

  // Handle ISO timestamp prefix like "2026-09-01T00:00:00.000Z"
  const isoPrefixMatch = /^(\d{4}-\d{2}-\d{2})[T\s].*$/.exec(trimmed);
  if (isoPrefixMatch && isValidIsoDateString(isoPrefixMatch[1])) {
    return isoPrefixMatch[1];
  }

  // Handle DD/MM/YYYY or D/M/YYYY or DD-MM-YYYY
  const vnMatch = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/.exec(trimmed);
  if (vnMatch) {
    const day = vnMatch[1].padStart(2, '0');
    const month = vnMatch[2].padStart(2, '0');
    const year = vnMatch[3];
    const candidate = `${year}-${month}-${day}`;
    if (isValidIsoDateString(candidate)) {
      return candidate;
    }
  }

  return null;
}

function normalizeIdMappingRow(raw: any): AttendanceMigrationMappingItem {
  const conflictDetails = raw.conflictDetails ?? raw.conflict_details ?? null;
  let batchId: string | null = null;
  if (typeof conflictDetails === 'string' && conflictDetails.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(conflictDetails);
      batchId = parsed?.batchId || parsed?.metadata?.batchId || null;
    } catch {
      // ignore non-json details
    }
  }
  const mappingReason = String(raw.mappingReason ?? raw.mapping_reason ?? '');
  if (!batchId) {
    const m = /\[batch:([^\]]+)\]/.exec(mappingReason);
    if (m) batchId = m[1];
  }
  return {
    id: String(raw.id || ''),
    entityType: String(raw.entityType ?? raw.entity_type ?? ''),
    sourceTable: String(raw.sourceTable ?? raw.source_table ?? ''),
    sourceId: String(raw.sourceId ?? raw.source_id ?? ''),
    canonicalTable: String(raw.canonicalTable ?? raw.canonical_table ?? ''),
    canonicalId: String(raw.canonicalId ?? raw.canonical_id ?? ''),
    mappingReason,
    migrationStatus: String(raw.migrationStatus ?? raw.migration_status ?? 'MIGRATED'),
    conflictDetails: conflictDetails === undefined ? null : conflictDetails,
    migratedAt: String(raw.migratedAt ?? raw.migrated_at ?? ''),
    batchId,
  };
}

function normalizeConflictRow(raw: any): AttendanceMigrationConflictItem {
  const rawStatus = String(raw.resolutionStatus ?? raw.resolution_status ?? 'OPEN').toUpperCase();
  const resolutionStatus: MigrationConflictResolutionStatus =
    rawStatus === 'RESOLVED' || rawStatus === 'IGNORED' ? rawStatus : 'OPEN';
  return {
    id: String(raw.id || ''),
    migrationBatch: String(raw.migrationBatch ?? raw.migration_batch ?? ''),
    tableName: String(raw.tableName ?? raw.table_name ?? ''),
    recordId: String(raw.recordId ?? raw.record_id ?? ''),
    columnName: String(raw.columnName ?? raw.column_name ?? ''),
    conflictType: String(raw.conflictType ?? raw.conflict_type ?? ''),
    rawValue: String(raw.rawValue ?? raw.raw_value ?? ''),
    expectedReference: String(raw.expectedReference ?? raw.expected_reference ?? ''),
    notes: String(raw.notes ?? ''),
    createdAt: String(raw.createdAt ?? raw.created_at ?? ''),
    resolutionStatus,
    resolvedBy: raw.resolvedBy ?? raw.resolved_by ?? null,
    resolvedAt: raw.resolvedAt ?? raw.resolved_at ?? null,
    resolutionNote: raw.resolutionNote ?? raw.resolution_note ?? null,
  };
}

function normalizeLegacyRow(raw: any): DiemDanh {
  return {
    id: String(raw.id || ''),
    maSV: String(raw.maSV ?? raw.ma_sv ?? ''),
    hoTenSV: raw.hoTenSV ?? raw.ho_ten_sv ?? '',
    maMH: String(raw.maMH ?? raw.ma_mh ?? ''),
    tenMH: raw.tenMH ?? raw.ten_mh ?? '',
    lop: raw.lop ?? '',
    ngay: String(raw.ngay ?? ''),
    soTietNghi: Number(raw.soTietNghi ?? raw.so_tiet_nghi ?? 0),
    coPhep: Boolean(raw.coPhep ?? raw.co_phep ?? false),
    ghiChu: raw.ghiChu ?? raw.ghi_chu ?? '',
    nguoiDiemDanh: raw.nguoiDiemDanh ?? raw.nguoi_diem_danh ?? '',
    createdAt: raw.createdAt ?? raw.created_at ?? '',
  };
}

/**
 * Ensures Phase 3.6.1 additive migration columns and indexes exist on PostgreSQL.
 * Safe no-op in JSON fallback mode.
 */
export async function ensureAttendanceMigrationSchema(): Promise<void> {
  if (!pool) return;
  try {
    if (fs.existsSync(MIGRATION_FRAMEWORK_SQL_PATH)) {
      const sql = fs.readFileSync(MIGRATION_FRAMEWORK_SQL_PATH, 'utf-8');
      await pool.query(sql);
    }
  } catch (err: any) {
    console.warn('[AttendanceMigration] Không thể áp dụng 18_attendance_migration_framework.sql:', err?.message);
  }
}

interface PendingConflictSpec {
  recordId: string;
  columnName: string;
  conflictType: AttendanceMigrationConflictType;
  rawValue: string;
  expectedReference: string;
  notes: string;
}

interface ResolvedLegacyCandidate {
  legacyRow: DiemDanh;
  canonicalMaSV: string;
  canonicalMaMH: string;
  enrollment: EnrollmentView;
  section: CourseSectionView;
  sessionDate: string;
  attendanceStatus: AttendanceStatus;
  missedPeriods: number;
  lateMinutes: number;
  excuseReason: string | null;
  notes: string | null;
  markedBy: string | null;
}

interface MigrationPlan {
  totalLegacyRows: number;
  alreadyMigrated: number;
  plannedSessions: AttendanceMigrationPlannedSession[];
  groupedBySessionKey: Map<
    string,
    {
      courseSectionId: string;
      sessionDate: string;
      periodsCount: number;
      existingSession: AttendanceSessionView | null;
      candidates: ResolvedLegacyCandidate[];
    }
  >;
  conflicts: PendingConflictSpec[];
  conflictBreakdown: Record<AttendanceMigrationConflictType, number>;
}

function disambiguateEnrollments(
  candidates: EnrollmentView[],
  sectionById: Map<string, CourseSectionView>,
  hocKyById: Map<string, any>,
  legacyDate: string,
  legacyLop: string
): EnrollmentView | null {
  if (candidates.length === 1) return candidates[0];
  if (candidates.length === 0) return null;

  // 1. Try matching semester date window if hoc_ky has ngayBatDau/ngayKetThuc
  const byDateWindow = candidates.filter((enr) => {
    const sec = sectionById.get(enr.courseSectionId);
    const hk = sec ? hocKyById.get(sec.hocKyId) : null;
    const start = hk?.ngayBatDau || hk?.ngay_bat_dau;
    const end = hk?.ngayKetThuc || hk?.ngay_ket_thuc;
    if (start && end && isValidIsoDateString(start) && isValidIsoDateString(end)) {
      return legacyDate >= start && legacyDate <= end;
    }
    return false;
  });
  if (byDateWindow.length === 1) return byDateWindow[0];

  // 2. Try matching legacy `lop` against sectionCode or sectionName
  const cleanLop = legacyLop.trim().toLowerCase();
  if (cleanLop) {
    const poolToNarrow = byDateWindow.length > 0 ? byDateWindow : candidates;
    const byLop = poolToNarrow.filter((enr) => {
      const sec = sectionById.get(enr.courseSectionId);
      if (!sec) return false;
      const code = (sec.sectionCode || '').toLowerCase();
      const name = (sec.sectionName || '').toLowerCase();
      return code.includes(cleanLop) || name.includes(cleanLop);
    });
    if (byLop.length === 1) return byLop[0];
  }

  return null;
}

/**
 * Pure 5-step Migration Planning Pipeline (zero DB mutations — shared identically by Dry-Run & Execute).
 */
async function buildAttendanceMigrationPlan(
  input: AttendanceMigrationRunInput,
  actor: AttendanceActorContext
): Promise<MigrationPlan> {
  const filterMaSV = input.maSV?.trim() || undefined;
  const filterMaMH = input.maMH?.trim() || undefined;

  const [
    rawLegacyRows,
    studentsList,
    subjectsList,
    hocKyList,
    usersList,
    sectionsRes,
    enrollmentsRes,
    existingSessionsRes,
    existingRecordsRes,
    rawMappings,
  ] = await Promise.all([
    getAllDiemDanh(filterMaSV, filterMaMH),
    getAllSinhVien(),
    getAllMonHoc(),
    getAllHocKy(),
    getAllUsers(),
    listCourseSections({}, actor),
    listEnrollments({}, actor),
    listAttendanceSessions({}, actor),
    listAttendanceRecords({}, actor),
    getAllIdMappings(),
  ]);

  const legacyRows = (rawLegacyRows || []).map(normalizeLegacyRow);
  const sections = sectionsRes.success && sectionsRes.data ? sectionsRes.data : [];
  const enrollments = enrollmentsRes.success && enrollmentsRes.data ? enrollmentsRes.data : [];
  const existingSessions =
    existingSessionsRes.success && existingSessionsRes.data ? existingSessionsRes.data : [];
  const existingRecords =
    existingRecordsRes.success && existingRecordsRes.data ? existingRecordsRes.data : [];
  const mappings = (rawMappings || []).map(normalizeIdMappingRow);

  // Build fast lookup maps
  const studentByLowerMaSV = new Map<string, { maSV: string; hoTen: string; lop?: string }>();
  for (const sv of studentsList) {
    studentByLowerMaSV.set(sv.maSV.trim().toLowerCase(), sv);
  }

  const subjectByLowerMaMH = new Map<string, { maMH: string; tenMH: string }>();
  for (const mh of subjectsList) {
    subjectByLowerMaMH.set(mh.maMH.trim().toLowerCase(), mh);
  }

  const hocKyById = new Map<string, any>();
  for (const hk of hocKyList) {
    const id = hk.hocKyID || hk.id;
    if (id) hocKyById.set(String(id), hk);
  }

  const sectionById = new Map<string, CourseSectionView>();
  for (const sec of sections) {
    sectionById.set(sec.id, sec);
  }

  // Group eligible enrollments by `${lowerMaSV}::${lowerMaMH}`
  const eligibleEnrollmentsByKey = new Map<string, EnrollmentView[]>();
  for (const enr of enrollments) {
    const sec = sectionById.get(enr.courseSectionId);
    if (!sec) continue;
    // ADMIN can migrate into ACTIVE or COMPLETED sections; enrollment must be ENROLLED/COMPLETED/FAILED
    if (sec.status !== 'ACTIVE' && sec.status !== 'COMPLETED') continue;
    if (
      enr.enrollmentStatus !== 'ENROLLED' &&
      enr.enrollmentStatus !== 'COMPLETED' &&
      enr.enrollmentStatus !== 'FAILED'
    ) {
      continue;
    }
    const key = `${enr.maSV.trim().toLowerCase()}::${sec.maMH.trim().toLowerCase()}`;
    const bucket = eligibleEnrollmentsByKey.get(key) || [];
    bucket.push(enr);
    eligibleEnrollmentsByKey.set(key, bucket);
  }

  // Map users by lowercase username & lowercase fullName (only unambiguous fullName matches)
  const userByLowerUsername = new Map<string, string>();
  const usersByLowerFullName = new Map<string, string[]>();
  for (const u of usersList) {
    if (u.username) userByLowerUsername.set(u.username.trim().toLowerCase(), u.id);
    if (u.fullName) {
      const k = u.fullName.trim().toLowerCase();
      const arr = usersByLowerFullName.get(k) || [];
      arr.push(u.id);
      usersByLowerFullName.set(k, arr);
    }
  }

  const resolveUserId = (rawName: string | undefined): string | null => {
    const clean = (rawName || '').trim().toLowerCase();
    if (!clean) return null;
    if (userByLowerUsername.has(clean)) {
      return userByLowerUsername.get(clean)!;
    }
    const byName = usersByLowerFullName.get(clean);
    if (byName && byName.length === 1) {
      return byName[0];
    }
    return null;
  };

  // Existing canonical record IDs for idempotency verification
  const existingRecordIds = new Set(existingRecords.map((r) => r.id));
  const activeRecordMappingByLegacyId = new Map<string, AttendanceMigrationMappingItem>();
  for (const m of mappings) {
    if (
      m.entityType === 'ATTENDANCE_RECORD' &&
      m.sourceTable === 'diem_danh' &&
      m.migrationStatus === 'MIGRATED' &&
      existingRecordIds.has(m.canonicalId)
    ) {
      activeRecordMappingByLegacyId.set(m.sourceId, m);
    }
  }

  // Existing non-CANCELLED sessions indexed by `${courseSectionId}::${sessionDate}` (sessionNumber === 1)
  const existingSessionByKey = new Map<string, AttendanceSessionView>();
  const existingSessionById = new Map<string, AttendanceSessionView>();
  for (const sess of existingSessions) {
    existingSessionById.set(sess.id, sess);
    if (sess.sessionStatus === 'CANCELLED') continue;
    if (sess.sessionNumber === 1) {
      existingSessionByKey.set(`${sess.courseSectionId}::${sess.sessionDate}`, sess);
    }
  }

  // Existing canonical attendance records indexed by `${courseSectionId}::${sessionDate}::${enrollmentId}`
  // Guarantees true idempotency for superseded duplicate legacy rows and prevents overwriting direct v2 records.
  const existingCanonicalRecordByKey = new Map<string, string>();
  for (const rec of existingRecords) {
    const sess = existingSessionById.get(rec.sessionId);
    if (!sess || sess.sessionStatus === 'CANCELLED' || sess.sessionNumber !== 1) continue;
    const recKey = `${sess.courseSectionId}::${sess.sessionDate}::${rec.enrollmentId}`;
    existingCanonicalRecordByKey.set(recKey, rec.id);
  }

  const conflicts: PendingConflictSpec[] = [];
  const conflictBreakdown = createEmptyConflictBreakdown();
  const pushConflict = (spec: PendingConflictSpec) => {
    conflicts.push(spec);
    conflictBreakdown[spec.conflictType] += 1;
  };

  let alreadyMigrated = 0;
  const resolvedCandidates: ResolvedLegacyCandidate[] = [];

  for (const row of legacyRows) {
    // STEP 2: Idempotency check
    if (activeRecordMappingByLegacyId.has(row.id)) {
      alreadyMigrated += 1;
      continue;
    }

    // STEP 1: Date & missedPeriods validation
    const normalizedDate = normalizeLegacyAttendanceDate(row.ngay);
    if (!normalizedDate) {
      pushConflict({
        recordId: row.id,
        columnName: 'ngay',
        conflictType: 'INVALID_DATE_FORMAT',
        rawValue: String(row.ngay ?? ''),
        expectedReference: 'YYYY-MM-DD hoặc DD/MM/YYYY hợp lệ theo lịch',
        notes: `Ngày điểm danh "${row.ngay}" không hợp lệ, bỏ qua bản ghi legacy.`,
      });
      continue;
    }

    const missed = Number(row.soTietNghi);
    if (!Number.isInteger(missed) || missed < 0 || missed > MAX_PERIODS_COUNT) {
      pushConflict({
        recordId: row.id,
        columnName: 'so_tiet_nghi',
        conflictType: 'INVALID_MISSED_PERIODS',
        rawValue: String(row.soTietNghi),
        expectedReference: `Số nguyên trong khoảng 0..${MAX_PERIODS_COUNT}`,
        notes: `Số tiết nghỉ "${row.soTietNghi}" vượt ngoài phạm vi hợp lệ.`,
      });
      continue;
    }

    // STEP 3: Strict 3NF Reference Resolution (Decision #1A — NO synthetic sections/enrollments!)
    const student = studentByLowerMaSV.get(row.maSV.trim().toLowerCase());
    if (!student) {
      pushConflict({
        recordId: row.id,
        columnName: 'ma_sv',
        conflictType: 'ORPHAN_STUDENT',
        rawValue: row.maSV,
        expectedReference: 'sinh_vien.ma_sv',
        notes: `Không tìm thấy sinh viên "${row.maSV}" trong danh mục sinh_vien.`,
      });
      continue;
    }

    const subject = subjectByLowerMaMH.get(row.maMH.trim().toLowerCase());
    if (!subject) {
      pushConflict({
        recordId: row.id,
        columnName: 'ma_mh',
        conflictType: 'ORPHAN_SUBJECT',
        rawValue: row.maMH,
        expectedReference: 'mon_hoc.ma_mh',
        notes: `Không tìm thấy môn học "${row.maMH}" trong danh mục mon_hoc.`,
      });
      continue;
    }

    const enrKey = `${student.maSV.trim().toLowerCase()}::${subject.maMH.trim().toLowerCase()}`;
    const matchingEnrollments = eligibleEnrollmentsByKey.get(enrKey) || [];
    if (matchingEnrollments.length === 0) {
      pushConflict({
        recordId: row.id,
        columnName: 'enrollment_id',
        conflictType: 'MISSING_ENROLLMENT',
        rawValue: `${student.maSV} / ${subject.maMH}`,
        expectedReference: 'enrollments (ENROLLED/COMPLETED/FAILED) thuộc course_sections (ACTIVE/COMPLETED)',
        notes: `Sinh viên ${student.maSV} chưa có ghi danh hợp lệ cho môn ${subject.maMH}. Không tự tạo lớp học phần/ghi danh ảo (Decision #1A).`,
      });
      continue;
    }

    const matchedEnrollment = disambiguateEnrollments(
      matchingEnrollments,
      sectionById,
      hocKyById,
      normalizedDate,
      row.lop || ''
    );
    if (!matchedEnrollment) {
      pushConflict({
        recordId: row.id,
        columnName: 'enrollment_id',
        conflictType: 'AMBIGUOUS_ENROLLMENT_MATCH',
        rawValue: `${student.maSV} / ${subject.maMH} / ${normalizedDate}`,
        expectedReference: matchingEnrollments
          .map((e) => `${e.id} (section=${e.courseSectionId}, status=${e.enrollmentStatus})`)
          .join('; '),
        notes: `Tìm thấy ${matchingEnrollments.length} ghi danh phù hợp cho (${student.maSV}, ${subject.maMH}), không thể phân giải tự động.`,
      });
      continue;
    }

    const matchedSection = sectionById.get(matchedEnrollment.courseSectionId)!;

    // STEP 5: Status Mapping (100% aligned with 3NF CHECK constraints)
    let attendanceStatus: AttendanceStatus;
    let excuseReason: string | null = null;
    const rawNote = (row.ghiChu || '').trim();
    if (missed === 0) {
      attendanceStatus = 'PRESENT';
    } else if (row.coPhep) {
      attendanceStatus = 'EXCUSED';
      excuseReason =
        rawNote.length >= MIN_REASON_LENGTH
          ? rawNote.slice(0, MAX_REASON_LENGTH)
          : DEFAULT_EXCUSE_FALLBACK_REASON;
    } else {
      attendanceStatus = 'ABSENT';
    }

    const markedBy = resolveUserId(row.nguoiDiemDanh);
    const noteParts: string[] = [];
    if (rawNote && attendanceStatus !== 'EXCUSED') {
      noteParts.push(rawNote);
    }
    if (!markedBy && row.nguoiDiemDanh?.trim()) {
      noteParts.push(`Nguồn điểm danh: ${row.nguoiDiemDanh.trim()}`);
    }
    const mergedNotes = noteParts.length > 0 ? noteParts.join(' | ').slice(0, 500) : null;

    resolvedCandidates.push({
      legacyRow: row,
      canonicalMaSV: student.maSV,
      canonicalMaMH: subject.maMH,
      enrollment: matchedEnrollment,
      section: matchedSection,
      sessionDate: normalizedDate,
      attendanceStatus,
      missedPeriods: missed,
      lateMinutes: 0,
      excuseReason,
      notes: mergedNotes,
      markedBy,
    });
  }

  // STEP 4: Deduplicate by (courseSectionId, sessionDate, enrollmentId) — keep newest createdAt/id
  // and never overwrite an already-present canonical 3NF record (from an earlier batch or direct v2).
  const dedupedByRecordKey = new Map<string, ResolvedLegacyCandidate>();
  for (const cand of resolvedCandidates) {
    const recKey = `${cand.section.id}::${cand.sessionDate}::${cand.enrollment.id}`;
    const existingCanonicalRecId = existingCanonicalRecordByKey.get(recKey);
    if (existingCanonicalRecId) {
      pushConflict({
        recordId: cand.legacyRow.id,
        columnName: 'id',
        conflictType: 'DUPLICATE_LEGACY_RECORD',
        rawValue: `${cand.canonicalMaSV} / ${cand.canonicalMaMH} / ${cand.sessionDate}`,
        expectedReference: `Đã tồn tại bản ghi 3NF: ${existingCanonicalRecId}`,
        notes: `Khóa điểm danh (${cand.section.id}, ${cand.sessionDate}, ${cand.enrollment.id}) đã có bản ghi 3NF (${existingCanonicalRecId}); bỏ qua bản ghi legacy trùng lặp để bảo toàn dữ liệu hiện có.`,
      });
      continue;
    }
    const prev = dedupedByRecordKey.get(recKey);
    if (!prev) {
      dedupedByRecordKey.set(recKey, cand);
      continue;
    }
    const prevStamp = `${prev.legacyRow.createdAt || ''}::${prev.legacyRow.id}`;
    const currStamp = `${cand.legacyRow.createdAt || ''}::${cand.legacyRow.id}`;
    if (currStamp >= prevStamp) {
      // prev is superseded
      pushConflict({
        recordId: prev.legacyRow.id,
        columnName: 'id',
        conflictType: 'DUPLICATE_LEGACY_RECORD',
        rawValue: `${prev.canonicalMaSV} / ${prev.canonicalMaMH} / ${prev.sessionDate}`,
        expectedReference: `Giữ bản ghi mới hơn: ${cand.legacyRow.id}`,
        notes: `Bản ghi legacy trùng khóa (${prev.section.id}, ${prev.sessionDate}, ${prev.enrollment.id}) với bản ghi mới hơn ${cand.legacyRow.id}.`,
      });
      dedupedByRecordKey.set(recKey, cand);
    } else {
      // cand is superseded
      pushConflict({
        recordId: cand.legacyRow.id,
        columnName: 'id',
        conflictType: 'DUPLICATE_LEGACY_RECORD',
        rawValue: `${cand.canonicalMaSV} / ${cand.canonicalMaMH} / ${cand.sessionDate}`,
        expectedReference: `Giữ bản ghi mới hơn: ${prev.legacyRow.id}`,
        notes: `Bản ghi legacy trùng khóa (${cand.section.id}, ${cand.sessionDate}, ${cand.enrollment.id}) với bản ghi mới hơn ${prev.legacyRow.id}.`,
      });
    }
  }

  // Group deduplicated candidates into sessions & check TARGET_SESSION_LOCKED
  const groupedBySessionKey = new Map<
    string,
    {
      courseSectionId: string;
      sessionDate: string;
      periodsCount: number;
      existingSession: AttendanceSessionView | null;
      candidates: ResolvedLegacyCandidate[];
    }
  >();

  for (const cand of dedupedByRecordKey.values()) {
    const sessionKey = `${cand.section.id}::${cand.sessionDate}`;
    const existingSess = existingSessionByKey.get(sessionKey) || null;
    if (existingSess && existingSess.sessionStatus === 'LOCKED') {
      pushConflict({
        recordId: cand.legacyRow.id,
        columnName: 'session_status',
        conflictType: 'TARGET_SESSION_LOCKED',
        rawValue: `${existingSess.id} (LOCKED)`,
        expectedReference: 'Buổi điểm danh đích phải ở trạng thái OPEN',
        notes: `Buổi điểm danh 3NF ${existingSess.id} ngày ${cand.sessionDate} đang ở trạng thái LOCKED, không thể gộp dữ liệu legacy.`,
      });
      continue;
    }

    let group = groupedBySessionKey.get(sessionKey);
    if (!group) {
      group = {
        courseSectionId: cand.section.id,
        sessionDate: cand.sessionDate,
        periodsCount: existingSess
          ? Math.max(existingSess.periodsCount, DEFAULT_PERIODS_COUNT)
          : DEFAULT_PERIODS_COUNT,
        existingSession: existingSess,
        candidates: [],
      };
      groupedBySessionKey.set(sessionKey, group);
    }
    group.candidates.push(cand);
    if (cand.missedPeriods > group.periodsCount) {
      group.periodsCount = Math.min(MAX_PERIODS_COUNT, cand.missedPeriods);
    }
  }

  const plannedSessions: AttendanceMigrationPlannedSession[] = Array.from(
    groupedBySessionKey.entries()
  )
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([sessionKey, grp]) => ({
      sessionKey,
      courseSectionId: grp.courseSectionId,
      sessionDate: grp.sessionDate,
      sessionNumber: 1,
      periodsCount: grp.periodsCount,
      willReuseExisting: Boolean(grp.existingSession),
      existingSessionId: grp.existingSession?.id || null,
      recordCount: grp.candidates.length,
    }));

  return {
    totalLegacyRows: legacyRows.length,
    alreadyMigrated,
    plannedSessions,
    groupedBySessionKey,
    conflicts,
    conflictBreakdown,
  };
}

/**
 * DRY RUN — 100% read-only simulation. Zero mutations to DB, id_mapping, migration_conflict_log, or audit_logs.
 */
export async function runAttendanceMigrationDryRun(
  input: AttendanceMigrationRunInput,
  actor: AttendanceActorContext
): Promise<AttendanceMigrationRunResult> {
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const batchId = (input.batchId || '').trim() || generateBatchId();
  const lockAfterMigrate = Boolean(input.lockAfterMigrate);

  const plan = await buildAttendanceMigrationPlan(input, actor);

  let plannedRecordsCount = 0;
  let sessionsCreated = 0;
  let sessionsReused = 0;
  for (const s of plan.plannedSessions) {
    plannedRecordsCount += s.recordCount;
    if (s.willReuseExisting) sessionsReused += 1;
    else sessionsCreated += 1;
  }

  const completedMs = Date.now();
  const completedAt = new Date(completedMs).toISOString();
  const conflictSkipped = plan.conflicts.length;
  const parityVerified =
    plan.totalLegacyRows === plannedRecordsCount + plan.alreadyMigrated + conflictSkipped;

  const metadata: AttendanceMigrationBatchMetadata = {
    batchId,
    mode: 'DRY_RUN',
    startedAt,
    completedAt,
    durationMs: completedMs - startedMs,
    operatorUserId: actor.userId,
    operatorUsername: actor.username,
    lockAfterMigrate,
    ...(input.maSV || input.maMH
      ? { filters: { maSV: input.maSV?.trim() || undefined, maMH: input.maMH?.trim() || undefined } }
      : {}),
  };

  const parity: AttendanceMigrationParityReport = {
    totalLegacyRows: plan.totalLegacyRows,
    migratedNow: plannedRecordsCount,
    alreadyMigrated: plan.alreadyMigrated,
    conflictSkipped,
    sessionsCreated,
    sessionsReused,
    sessionsLocked: lockAfterMigrate ? sessionsCreated : 0,
    parityVerified,
    conflictBreakdown: plan.conflictBreakdown,
  };

  const previewConflicts: AttendanceMigrationConflictItem[] = plan.conflicts.map((c, idx) => ({
    id: `dryrun-conf-${idx + 1}`,
    migrationBatch: batchId,
    tableName: 'diem_danh',
    recordId: c.recordId,
    columnName: c.columnName,
    conflictType: c.conflictType,
    rawValue: c.rawValue,
    expectedReference: c.expectedReference,
    notes: c.notes,
    createdAt: completedAt,
    resolutionStatus: 'OPEN',
    resolvedBy: null,
    resolvedAt: null,
    resolutionNote: null,
  }));

  return {
    metadata,
    parity,
    plannedSessions: plan.plannedSessions,
    plannedRecordsCount,
    conflicts: previewConflicts,
  };
}

/**
 * EXECUTE — Serialized idempotent backfill from `diem_danh` -> `attendance_sessions` + `attendance_records`.
 * Persists `id_mapping`, `migration_conflict_log`, Rec #15 batch metadata, and Rec #16 immutable parity snapshot.
 */
export async function executeAttendanceMigration(
  input: AttendanceMigrationRunInput,
  actor: AttendanceActorContext
): Promise<AttendanceMigrationRunResult> {
  return serializeMigrationOp(async () => {
    const startedMs = Date.now();
    const startedAt = new Date(startedMs).toISOString();
    const batchId = (input.batchId || '').trim() || generateBatchId();
    const lockAfterMigrate = Boolean(input.lockAfterMigrate);

    const plan = await buildAttendanceMigrationPlan(input, actor);
    const conflictBreakdown = { ...plan.conflictBreakdown };
    const persistedConflicts: AttendanceMigrationConflictItem[] = [];

    // 1. Log all planning-phase conflicts into `migration_conflict_log`
    for (const spec of plan.conflicts) {
      const saved = await logMigrationConflict({
        migrationBatch: batchId,
        tableName: 'diem_danh',
        recordId: spec.recordId,
        columnName: spec.columnName,
        conflictType: spec.conflictType,
        rawValue: spec.rawValue,
        expectedReference: spec.expectedReference,
        notes: spec.notes,
        resolutionStatus: 'OPEN',
      });
      persistedConflicts.push(normalizeConflictRow(saved));
    }

    let migratedNow = 0;
    let sessionsCreated = 0;
    let sessionsReused = 0;
    let sessionsLocked = 0;

    // 2. Materialize sessions & records deterministically through canonical attendanceStore
    for (const [sessionKey, grp] of plan.groupedBySessionKey.entries()) {
      let targetSessionId: string;
      let createdInThisBatch = false;

      if (grp.existingSession) {
        targetSessionId = grp.existingSession.id;
        sessionsReused += 1;
        // Expand periodsCount if legacy missedPeriods exceeds current OPEN session periodsCount
        if (grp.periodsCount > grp.existingSession.periodsCount) {
          const expandRes = await updateAttendanceSession(
            targetSessionId,
            { periodsCount: grp.periodsCount },
            actor
          );
          if (!expandRes.success) {
            for (const cand of grp.candidates) {
              conflictBreakdown.TARGET_SESSION_LOCKED += 1;
              const saved = await logMigrationConflict({
                migrationBatch: batchId,
                tableName: 'diem_danh',
                recordId: cand.legacyRow.id,
                columnName: 'periods_count',
                conflictType: 'TARGET_SESSION_LOCKED',
                rawValue: `${targetSessionId}`,
                expectedReference: `periodsCount >= ${grp.periodsCount}`,
                notes: expandRes.message || 'Không thể mở rộng số tiết của buổi điểm danh đích.',
                resolutionStatus: 'OPEN',
              });
              persistedConflicts.push(normalizeConflictRow(saved));
            }
            continue;
          }
        }
      } else {
        const createRes = await createAttendanceSession(
          {
            courseSectionId: grp.courseSectionId,
            sessionDate: grp.sessionDate,
            sessionNumber: 1,
            periodsCount: grp.periodsCount,
            topic: `Chuyển đổi từ dữ liệu điểm danh cũ (${grp.sessionDate})`,
            notes: `[batch:${batchId}] Backfill từ bảng diem_danh`,
          },
          actor
        );
        if (!createRes.success || !createRes.data) {
          for (const cand of grp.candidates) {
            conflictBreakdown.TARGET_SESSION_LOCKED += 1;
            const saved = await logMigrationConflict({
              migrationBatch: batchId,
              tableName: 'diem_danh',
              recordId: cand.legacyRow.id,
              columnName: 'course_section_id',
              conflictType: 'TARGET_SESSION_LOCKED',
              rawValue: grp.courseSectionId,
              expectedReference: 'attendance_sessions (OPEN)',
              notes: createRes.message || 'Không thể tạo buổi điểm danh 3NF đích.',
              resolutionStatus: 'OPEN',
            });
            persistedConflicts.push(normalizeConflictRow(saved));
          }
          continue;
        }
        targetSessionId = createRes.data.id;
        createdInThisBatch = true;
        sessionsCreated += 1;

        await createIdMapping({
          entityType: 'ATTENDANCE_SESSION',
          sourceTable: 'diem_danh',
          sourceId: `${sessionKey}::1`,
          canonicalTable: 'attendance_sessions',
          canonicalId: targetSessionId,
          mappingReason: `[batch:${batchId}] Tự động gom nhóm buổi điểm danh từ diem_danh (${grp.sessionDate})`,
          migrationStatus: 'MIGRATED',
          conflictDetails: JSON.stringify({
            batchId,
            courseSectionId: grp.courseSectionId,
            sessionDate: grp.sessionDate,
            sessionNumber: 1,
            createdByBatch: true,
          }),
        });
      }

      // 3. Bulk mark records for this session (All-or-Nothing)
      const bulkItems = grp.candidates.map((cand) => ({
        enrollmentId: cand.enrollment.id,
        attendanceStatus: cand.attendanceStatus,
        missedPeriods: cand.missedPeriods,
        lateMinutes: cand.lateMinutes,
        excuseReason: cand.excuseReason,
        notes: cand.notes,
      }));

      const bulkRes = await bulkMarkAttendance(
        targetSessionId,
        { items: bulkItems, policyVersion: 1 },
        actor
      );

      if (!bulkRes.success || !bulkRes.data) {
        for (const cand of grp.candidates) {
          conflictBreakdown.TARGET_SESSION_LOCKED += 1;
          const saved = await logMigrationConflict({
            migrationBatch: batchId,
            tableName: 'diem_danh',
            recordId: cand.legacyRow.id,
            columnName: 'enrollment_id',
            conflictType: 'TARGET_SESSION_LOCKED',
            rawValue: cand.enrollment.id,
            expectedReference: targetSessionId,
            notes: bulkRes.message || 'Không thể lưu bản ghi điểm danh vào buổi 3NF đích.',
            resolutionStatus: 'OPEN',
          });
          persistedConflicts.push(normalizeConflictRow(saved));
        }
        // Clean up empty session if we created it in this batch and bulk failed
        if (createdInThisBatch) {
          await deleteAttendanceSession(targetSessionId, actor);
          sessionsCreated = Math.max(0, sessionsCreated - 1);
        }
        continue;
      }

      const recordByEnrollmentId = new Map(
        bulkRes.data.records.map((r) => [r.enrollmentId, r])
      );

      for (const cand of grp.candidates) {
        const savedRec = recordByEnrollmentId.get(cand.enrollment.id);
        if (!savedRec) continue;
        migratedNow += 1;
        await createIdMapping({
          entityType: 'ATTENDANCE_RECORD',
          sourceTable: 'diem_danh',
          sourceId: cand.legacyRow.id,
          canonicalTable: 'attendance_records',
          canonicalId: savedRec.id,
          mappingReason: `[batch:${batchId}] Chuyển đổi bản ghi điểm danh ${cand.legacyRow.id} -> ${savedRec.id}`,
          migrationStatus: 'MIGRATED',
          conflictDetails: JSON.stringify({
            batchId,
            sessionId: targetSessionId,
            courseSectionId: grp.courseSectionId,
            enrollmentId: cand.enrollment.id,
            maSV: cand.canonicalMaSV,
            sessionDate: cand.sessionDate,
            createdSessionInBatch: createdInThisBatch,
          }),
        });
      }

      // 4. Optional Lock after migrate (Decision #2A — lock newly created migration sessions only, preserving pre-existing direct v2 sessions)
      if (lockAfterMigrate && createdInThisBatch) {
        const lockRes = await lockAttendanceSession(
          targetSessionId,
          { notes: `Khóa tự động sau migration batch ${batchId}` },
          actor
        );
        if (lockRes.success) {
          sessionsLocked += 1;
        }
      }
    }

    const completedMs = Date.now();
    const completedAt = new Date(completedMs).toISOString();
    const conflictSkipped = persistedConflicts.length;
    const parityVerified =
      plan.totalLegacyRows === migratedNow + plan.alreadyMigrated + conflictSkipped;

    // Rec #15: Batch execution metadata
    const metadata: AttendanceMigrationBatchMetadata = {
      batchId,
      mode: 'EXECUTE',
      startedAt,
      completedAt,
      durationMs: completedMs - startedMs,
      operatorUserId: actor.userId,
      operatorUsername: actor.username,
      lockAfterMigrate,
      ...(input.maSV || input.maMH
        ? { filters: { maSV: input.maSV?.trim() || undefined, maMH: input.maMH?.trim() || undefined } }
        : {}),
    };

    // Rec #16: Immutable JSON Parity Report Snapshot
    const parity: AttendanceMigrationParityReport = {
      totalLegacyRows: plan.totalLegacyRows,
      migratedNow,
      alreadyMigrated: plan.alreadyMigrated,
      conflictSkipped,
      sessionsCreated,
      sessionsReused,
      sessionsLocked,
      parityVerified,
      conflictBreakdown,
    };

    const batchSnapshot: AttendanceMigrationBatchSnapshot = {
      metadata,
      parity,
      status: 'EXECUTED',
      rolledBackAt: null,
      rolledBackBy: null,
    };

    // Persist batch snapshot in id_mapping (Decision #3A: reuse existing table)
    await createIdMapping({
      entityType: 'ATTENDANCE_MIGRATION_BATCH',
      sourceTable: 'diem_danh',
      sourceId: batchId,
      canonicalTable: 'attendance_sessions',
      canonicalId: batchId,
      mappingReason: `[batch:${batchId}] Execute backfill: migrated=${migratedNow}, already=${plan.alreadyMigrated}, conflicts=${conflictSkipped}, parity=${parityVerified}`,
      migrationStatus: 'EXECUTED',
      conflictDetails: JSON.stringify(batchSnapshot),
    });

    // Persist immutable audit_logs snapshot (Rec #16)
    await createAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'ATTENDANCE_MIGRATION_EXECUTE',
      target: `Attendance Migration Batch ${batchId}`,
      details: `Backfill diem_danh -> 3NF (${batchId}): total=${parity.totalLegacyRows}, migrated=${parity.migratedNow}, already=${parity.alreadyMigrated}, conflicts=${parity.conflictSkipped}, parity=${parity.parityVerified}, durationMs=${metadata.durationMs}`,
      status: parityVerified ? 'SUCCESS' : 'WARNING',
      ip: actor.ip || '127.0.0.1',
      actorUserId: actor.userId,
      entityType: 'ATTENDANCE_MIGRATION_BATCH',
      entityId: batchId,
      afterJson: batchSnapshot,
    });

    return {
      metadata,
      parity,
      plannedSessions: plan.plannedSessions,
      plannedRecordsCount: migratedNow,
      conflicts: persistedConflicts,
    };
  });
}

/**
 * ROLLBACK BATCH — Deletes ONLY records & newly-created sessions mapped to `batchId`.
 * Preserves any pre-existing canonical sessions that were reused, and preserves all direct v2 data.
 */
export async function rollbackAttendanceMigrationBatch(
  batchId: string,
  actor: AttendanceActorContext
): Promise<{
  success: boolean;
  httpStatus: number;
  code?: string;
  message?: string;
  data?: AttendanceMigrationRollbackResult;
}> {
  return serializeMigrationOp(async () => {
    const cleanBatchId = String(batchId || '').trim();
    if (!cleanBatchId) {
      return {
        success: false,
        httpStatus: 400,
        code: 'MISSING_REQUIRED_FIELD',
        message: 'Mã đợt migration (batchId) là bắt buộc.',
      };
    }

    const rawMappings = await getAllIdMappings();
    const allMappings = (rawMappings || []).map(normalizeIdMappingRow);

    const batchRow = allMappings.find(
      (m) =>
        m.entityType === 'ATTENDANCE_MIGRATION_BATCH' &&
        m.sourceTable === 'diem_danh' &&
        m.sourceId === cleanBatchId
    );
    if (!batchRow) {
      return {
        success: false,
        httpStatus: 404,
        code: 'MIGRATION_BATCH_NOT_FOUND',
        message: `Không tìm thấy đợt migration "${cleanBatchId}".`,
      };
    }
    if (batchRow.migrationStatus === 'ROLLED_BACK') {
      return {
        success: false,
        httpStatus: 409,
        code: 'MIGRATION_BATCH_ALREADY_ROLLED_BACK',
        message: `Đợt migration "${cleanBatchId}" đã được rollback trước đó.`,
      };
    }

    const recordMappings = allMappings.filter(
      (m) =>
        m.entityType === 'ATTENDANCE_RECORD' &&
        m.sourceTable === 'diem_danh' &&
        m.migrationStatus === 'MIGRATED' &&
        m.batchId === cleanBatchId
    );
    const sessionMappings = allMappings.filter(
      (m) =>
        m.entityType === 'ATTENDANCE_SESSION' &&
        m.sourceTable === 'diem_danh' &&
        m.migrationStatus === 'MIGRATED' &&
        m.batchId === cleanBatchId
    );

    const touchedSessionIds = new Set<string>();
    for (const rm of recordMappings) {
      if (rm.conflictDetails) {
        try {
          const parsed = JSON.parse(rm.conflictDetails);
          if (parsed?.sessionId) touchedSessionIds.add(String(parsed.sessionId));
        } catch {
          // ignore
        }
      }
    }
    for (const sm of sessionMappings) {
      touchedSessionIds.add(sm.canonicalId);
    }

    // 1. Temporarily reopen any LOCKED sessions touched by this batch so batch records can be cleanly deleted
    let sessionsReopenedForRollback = 0;
    for (const sessId of touchedSessionIds) {
      const sessRes = await getAttendanceSessionById(sessId, actor);
      if (sessRes.success && sessRes.data && sessRes.data.sessionStatus === 'LOCKED') {
        const reopenRes = await reopenAttendanceSession(
          sessId,
          { reason: `Mở khóa để rollback migration batch ${cleanBatchId}` },
          actor
        );
        if (reopenRes.success) {
          sessionsReopenedForRollback += 1;
        }
      }
    }

    // 2. Delete ONLY attendance_records belonging to this batch
    let recordsDeleted = 0;
    let mappingsUpdated = 0;
    for (const rm of recordMappings) {
      const delRes = await deleteAttendanceRecord(rm.canonicalId, actor);
      if (delRes.success || delRes.errorCode === 'RECORD_NOT_FOUND') {
        if (delRes.success) recordsDeleted += 1;
        await updateIdMappingStatus(rm.id, { migrationStatus: 'ROLLED_BACK' });
        mappingsUpdated += 1;
      }
    }

    // 3. Delete ONLY attendance_sessions created by this batch (if 0 records remain)
    let sessionsDeleted = 0;
    let sessionsPreservedReused = 0;
    const createdByBatchSessionIds = new Set(sessionMappings.map((s) => s.canonicalId));

    for (const sessId of touchedSessionIds) {
      if (!createdByBatchSessionIds.has(sessId)) {
        sessionsPreservedReused += 1;
      }
    }

    for (const sm of sessionMappings) {
      const delSessRes = await deleteAttendanceSession(sm.canonicalId, actor);
      if (delSessRes.success || delSessRes.errorCode === 'SESSION_NOT_FOUND') {
        if (delSessRes.success) sessionsDeleted += 1;
        await updateIdMappingStatus(sm.id, { migrationStatus: 'ROLLED_BACK' });
        mappingsUpdated += 1;
      } else {
        // Session now has newer direct v2 records — preserve session safely, mark mapping rolled back
        sessionsPreservedReused += 1;
        await updateIdMappingStatus(sm.id, { migrationStatus: 'ROLLED_BACK' });
        mappingsUpdated += 1;
      }
    }

    const rolledBackAt = new Date().toISOString();

    // Update batch snapshot status to ROLLED_BACK while keeping original immutable parity data intact
    let updatedDetails = batchRow.conflictDetails;
    if (batchRow.conflictDetails) {
      try {
        const snap = JSON.parse(batchRow.conflictDetails) as AttendanceMigrationBatchSnapshot;
        snap.status = 'ROLLED_BACK';
        snap.rolledBackAt = rolledBackAt;
        snap.rolledBackBy = actor.username;
        updatedDetails = JSON.stringify(snap);
      } catch {
        // keep original
      }
    }
    await updateIdMappingStatus(batchRow.id, {
      migrationStatus: 'ROLLED_BACK',
      conflictDetails: updatedDetails,
    });
    mappingsUpdated += 1;

    const result: AttendanceMigrationRollbackResult = {
      batchId: cleanBatchId,
      rolledBackAt,
      operatorUserId: actor.userId,
      operatorUsername: actor.username,
      recordsDeleted,
      sessionsDeleted,
      sessionsReopenedForRollback,
      sessionsPreservedReused,
      mappingsUpdated,
    };

    await createAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'ROLLBACK_ATTENDANCE_MIGRATION',
      target: `Attendance Migration Batch ${cleanBatchId}`,
      details: `Rollback batch ${cleanBatchId}: recordsDeleted=${recordsDeleted}, sessionsDeleted=${sessionsDeleted}, reopened=${sessionsReopenedForRollback}, preserved=${sessionsPreservedReused}`,
      status: 'WARNING',
      ip: actor.ip || '127.0.0.1',
      actorUserId: actor.userId,
      entityType: 'ATTENDANCE_MIGRATION_BATCH',
      entityId: cleanBatchId,
      afterJson: result,
    });

    return {
      success: true,
      httpStatus: 200,
      data: result,
    };
  });
}

/**
 * STATUS — Live overview of legacy vs canonical attendance counts, open/resolved conflicts, and batch snapshots.
 */
export async function getAttendanceMigrationStatus(
  actor: AttendanceActorContext
): Promise<AttendanceMigrationStatusReport> {
  const [rawLegacy, sessionsRes, recordsRes, rawMappings, rawConflicts, sectionsRes] =
    await Promise.all([
      getAllDiemDanh(),
      listAttendanceSessions({}, actor),
      listAttendanceRecords({}, actor),
      getAllIdMappings(),
      getAllMigrationConflicts(),
      listCourseSections({}, actor),
    ]);

  const legacyRowsTotal = (rawLegacy || []).length;
  const canonicalSessionsTotal =
    sessionsRes.success && sessionsRes.data ? sessionsRes.data.length : 0;
  const canonicalRecordsTotal =
    recordsRes.success && recordsRes.data ? recordsRes.data.length : 0;
  const allSections = sectionsRes.success && sectionsRes.data ? sectionsRes.data : [];
  const sectionsMissingLecturer = allSections.filter(
    (s) => s.status !== 'CANCELLED' && (!s.lecturerId || !String(s.lecturerId).trim())
  ).length;

  const mappings = (rawMappings || []).map(normalizeIdMappingRow);
  const attRecordMappings = mappings.filter(
    (m) =>
      m.entityType === 'ATTENDANCE_RECORD' &&
      m.sourceTable === 'diem_danh' &&
      m.migrationStatus === 'MIGRATED'
  );
  const attSessionMappings = mappings.filter(
    (m) =>
      m.entityType === 'ATTENDANCE_SESSION' &&
      m.sourceTable === 'diem_danh' &&
      m.migrationStatus === 'MIGRATED'
  );

  const batchMappings = mappings.filter(
    (m) => m.entityType === 'ATTENDANCE_MIGRATION_BATCH' && m.sourceTable === 'diem_danh'
  );
  const batches: AttendanceMigrationBatchSnapshot[] = [];
  for (const bm of batchMappings) {
    if (bm.conflictDetails) {
      try {
        batches.push(JSON.parse(bm.conflictDetails) as AttendanceMigrationBatchSnapshot);
      } catch {
        // ignore malformed entry
      }
    }
  }
  batches.sort((a, b) => (b.metadata.startedAt || '').localeCompare(a.metadata.startedAt || ''));

  const conflicts = (rawConflicts || [])
    .map(normalizeConflictRow)
    .filter((c) => c.tableName === 'diem_danh');

  let open = 0;
  let resolved = 0;
  let ignored = 0;
  const byType: Record<string, number> = {};
  for (const c of conflicts) {
    if (c.resolutionStatus === 'OPEN') open += 1;
    else if (c.resolutionStatus === 'RESOLVED') resolved += 1;
    else if (c.resolutionStatus === 'IGNORED') ignored += 1;
    byType[c.conflictType] = (byType[c.conflictType] || 0) + 1;
  }

  // Unique legacy IDs accounted for by either active MIGRATED mapping or RESOLVED/IGNORED conflict
  const mappedLegacyIds = new Set(attRecordMappings.map((m) => m.sourceId));
  const settledConflictLegacyIds = new Set(
    conflicts
      .filter((c) => c.resolutionStatus === 'RESOLVED' || c.resolutionStatus === 'IGNORED')
      .map((c) => c.recordId)
  );
  const accountedLegacyIds = new Set([...mappedLegacyIds, ...settledConflictLegacyIds]);
  const unmigratedLegacyRows = Math.max(0, legacyRowsTotal - accountedLegacyIds.size);
  const parityReadyForCutover = open === 0 && unmigratedLegacyRows === 0;

  const legacyCompatibility = getAttendanceLegacyConfig();
  const blockers: string[] = [];
  if (open > 0) {
    blockers.push(`Còn ${open} xung đột migration ở trạng thái OPEN chưa được xử lý.`);
  }
  if (unmigratedLegacyRows > 0) {
    blockers.push(`Còn ${unmigratedLegacyRows} bản ghi diem_danh chưa được backfill sang 3NF.`);
  }
  if (sectionsMissingLecturer > 0) {
    blockers.push(
      `Có ${sectionsMissingLecturer} lớp học phần chưa được gán giảng viên phụ trách (ảnh hưởng phạm vi xem của LECTURER khi chuyển sang 3NF projection).`
    );
  }

  const readyForDualRead = legacyRowsTotal === 0 || canonicalSessionsTotal > 0;
  const readyForReadOnly = parityReadyForCutover;
  const readyForRetired =
    legacyCompatibility.mode === 'LEGACY_READ_ONLY' && parityReadyForCutover;

  return {
    legacyMode: legacyCompatibility.mode,
    legacyRowsTotal,
    canonicalSessionsTotal,
    canonicalRecordsTotal,
    mappedRecordsActive: attRecordMappings.length,
    mappedSessionsActive: attSessionMappings.length,
    conflicts: {
      total: conflicts.length,
      open,
      resolved,
      ignored,
      byType,
    },
    parityReadyForCutover,
    legacyCompatibility,
    cutoverReadiness: {
      readyForDualRead,
      readyForReadOnly,
      readyForRetired,
      unmigratedLegacyRows,
      sectionsMissingLecturer,
      blockers,
    },
    batches,
  };
}

/**
 * LIST CONFLICTS — Filtered query over `migration_conflict_log` for `table_name = 'diem_danh'`.
 */
export async function listAttendanceMigrationConflicts(filter: {
  batchId?: string;
  conflictType?: string;
  resolutionStatus?: string;
}): Promise<AttendanceMigrationConflictItem[]> {
  const rawConflicts = await getAllMigrationConflicts();
  return (rawConflicts || [])
    .map(normalizeConflictRow)
    .filter((c) => {
      if (c.tableName !== 'diem_danh') return false;
      if (filter.batchId && c.migrationBatch !== filter.batchId) return false;
      if (filter.conflictType && c.conflictType !== filter.conflictType) return false;
      if (filter.resolutionStatus && c.resolutionStatus !== filter.resolutionStatus) return false;
      return true;
    });
}

/**
 * RESOLVE CONFLICT — Marks a `diem_danh` conflict as RESOLVED or IGNORED with mandatory resolutionNote.
 */
export async function resolveAttendanceMigrationConflict(
  conflictId: string,
  input: ResolveMigrationConflictInput,
  actor: AttendanceActorContext
): Promise<{
  success: boolean;
  httpStatus: number;
  code?: string;
  message?: string;
  data?: AttendanceMigrationConflictItem;
}> {
  const cleanId = String(conflictId || '').trim();
  if (!cleanId) {
    return {
      success: false,
      httpStatus: 400,
      code: 'MISSING_REQUIRED_FIELD',
      message: 'ID xung đột (id) là bắt buộc.',
    };
  }

  if (input.resolutionStatus !== 'RESOLVED' && input.resolutionStatus !== 'IGNORED') {
    return {
      success: false,
      httpStatus: 400,
      code: 'INVALID_RESOLUTION_STATUS',
      message: 'resolutionStatus chỉ chấp nhận RESOLVED hoặc IGNORED.',
    };
  }

  const cleanNote = typeof input.resolutionNote === 'string' ? input.resolutionNote.trim() : '';
  if (cleanNote.length < MIN_REASON_LENGTH || cleanNote.length > MAX_REASON_LENGTH) {
    return {
      success: false,
      httpStatus: 400,
      code: 'REASON_REQUIRED',
      message: `Ghi chú xử lý xung đột (resolutionNote) phải từ ${MIN_REASON_LENGTH} đến ${MAX_REASON_LENGTH} ký tự.`,
    };
  }

  const allRaw = await getAllMigrationConflicts();
  const target = (allRaw || [])
    .map(normalizeConflictRow)
    .find((c) => c.id === cleanId && c.tableName === 'diem_danh');

  if (!target) {
    return {
      success: false,
      httpStatus: 404,
      code: 'CONFLICT_NOT_FOUND',
      message: `Không tìm thấy bản ghi xung đột điểm danh với ID "${cleanId}".`,
    };
  }

  const resolvedAt = new Date().toISOString();
  const updatedRaw = await updateMigrationConflictResolution(cleanId, {
    resolutionStatus: input.resolutionStatus,
    resolvedBy: actor.username,
    resolvedAt,
    resolutionNote: cleanNote,
  });

  if (!updatedRaw) {
    return {
      success: false,
      httpStatus: 500,
      code: 'STORAGE_PERSISTENCE_ERROR',
      message: 'Không thể cập nhật trạng thái xung đột migration.',
    };
  }

  const updated = normalizeConflictRow(updatedRaw);

  await createAuditLog({
    user: actor.username,
    role: actor.role,
    action: 'RESOLVE_ATTENDANCE_MIGRATION_CONFLICT',
    target: `Conflict ${cleanId} (record=${target.recordId}, type=${target.conflictType})`,
    details: `Cập nhật xung đột migration ${cleanId} -> ${input.resolutionStatus}: ${cleanNote}`,
    status: 'SUCCESS',
    ip: actor.ip || '127.0.0.1',
    actorUserId: actor.userId,
    entityType: 'MIGRATION_CONFLICT',
    entityId: cleanId,
    beforeJson: target,
    afterJson: updated,
    reason: cleanNote,
  });

  return {
    success: true,
    httpStatus: 200,
    data: updated,
  };
}

/**
 * LIST MAPPINGS — Filtered query over `id_mapping` for Attendance migration entries.
 */
export async function listAttendanceMigrationMappings(filter: {
  entityType?: string;
  migrationStatus?: string;
  batchId?: string;
}): Promise<AttendanceMigrationMappingItem[]> {
  const rawMappings = await getAllIdMappings();
  const allowedEntities = new Set([
    'ATTENDANCE_SESSION',
    'ATTENDANCE_RECORD',
    'ATTENDANCE_MIGRATION_BATCH',
    'ATTENDANCE_LEGACY_ARCHIVE',
  ]);
  return (rawMappings || [])
    .map(normalizeIdMappingRow)
    .filter((m) => {
      if (m.sourceTable !== 'diem_danh' || !allowedEntities.has(m.entityType)) return false;
      if (filter.entityType && m.entityType !== filter.entityType) return false;
      if (filter.migrationStatus && m.migrationStatus !== filter.migrationStatus) return false;
      if (filter.batchId && m.batchId !== filter.batchId) return false;
      return true;
    });
}

export function isValidAttendanceConflictType(
  value: string
): value is AttendanceMigrationConflictType {
  return (ATTENDANCE_MIGRATION_CONFLICT_TYPES as readonly string[]).includes(value);
}

// ============================================================================
// PHASE 3.6.4: ARCHIVE-BEFORE-DROP, 5-GATE READINESS & COMPLETION REPORT
// ============================================================================

function generateArchiveBatchId(): string {
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  return `ATT_ARCH36_${stamp}_${crypto.randomBytes(3).toString('hex')}`;
}

/**
 * Computes a deterministic SHA-256 hash over a single normalized legacy `diem_danh` row.
 */
export function computeLegacyAttendanceRowSha256(row: DiemDanh): string {
  const canonicalPayload = JSON.stringify({
    id: String(row.id || ''),
    maSV: String(row.maSV || ''),
    hoTenSV: String(row.hoTenSV || ''),
    maMH: String(row.maMH || ''),
    tenMH: String(row.tenMH || ''),
    lop: String(row.lop || ''),
    ngay: String(row.ngay || ''),
    soTietNghi: Number(row.soTietNghi || 0),
    coPhep: Boolean(row.coPhep),
    ghiChu: String(row.ghiChu || ''),
    nguoiDiemDanh: String(row.nguoiDiemDanh || ''),
    createdAt: String(row.createdAt || ''),
  });
  return crypto.createHash('sha256').update(canonicalPayload).digest('hex');
}

/**
 * Computes a deterministic SHA-256 dataset digest across all legacy `diem_danh` rows sorted by `id ASC`.
 */
export function computeLegacyAttendanceDatasetSha256(rows: DiemDanh[]): string {
  const sorted = [...rows].sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
  const hash = crypto.createHash('sha256');
  for (const row of sorted) {
    hash.update(`${row.id}:${computeLegacyAttendanceRowSha256(row)}\n`);
  }
  return hash.digest('hex');
}

interface JsonArchiveFilePayload {
  archiveBatchId: string;
  sourceTable: 'diem_danh';
  archiveTable: 'diem_danh_archive_phase36';
  archivedAt: string;
  archivedBy: string;
  operatorUserId: string;
  reason: string | null;
  rowCount: number;
  datasetSha256: string;
  rows: Array<DiemDanh & { rowSha256: string }>;
}

async function ensureArchiveTablePg(): Promise<void> {
  if (!pool) return;
  if (fs.existsSync(ARCHIVE_TABLE_SQL_PATH)) {
    const sql = fs.readFileSync(ARCHIVE_TABLE_SQL_PATH, 'utf-8');
    await pool.query(sql);
  }
}

async function readArchiveRowsFromStorage(): Promise<{
  present: boolean;
  rows: DiemDanh[];
  storageEngine: 'postgresql' | 'json_fallback';
}> {
  if (pool) {
    try {
      const existsRes = await pool.query<{ exists: boolean }>(
        `SELECT EXISTS (
           SELECT 1
             FROM information_schema.tables
            WHERE table_schema = 'public'
              AND table_name = 'diem_danh_archive_phase36'
         ) AS exists`
      );
      if (!existsRes.rows[0]?.exists) {
        return { present: false, rows: [], storageEngine: 'postgresql' };
      }
      const dataRes = await pool.query(
        `SELECT id, ma_sv, ho_ten_sv, ma_mh, ten_mh, lop, ngay, so_tiet_nghi, co_phep, ghi_chu, nguoi_diem_danh, created_at
           FROM "diem_danh_archive_phase36"
          ORDER BY id ASC`
      );
      return {
        present: true,
        rows: (dataRes.rows || []).map(normalizeLegacyRow),
        storageEngine: 'postgresql',
      };
    } catch {
      // Fallback to JSON archive check if PG unavailable
    }
  }

  if (fs.existsSync(JSON_ARCHIVE_FILE_PATH)) {
    try {
      const parsed = JSON.parse(
        fs.readFileSync(JSON_ARCHIVE_FILE_PATH, 'utf-8')
      ) as JsonArchiveFilePayload;
      if (parsed && Array.isArray(parsed.rows)) {
        return {
          present: true,
          rows: parsed.rows.map(normalizeLegacyRow),
          storageEngine: 'json_fallback',
        };
      }
    } catch {
      return { present: false, rows: [], storageEngine: 'json_fallback' };
    }
  }

  return { present: false, rows: [], storageEngine: 'json_fallback' };
}

/**
 * Inspects current legacy `diem_danh` dataset vs persisted archive (`diem_danh_archive_phase36` or JSON archive)
 * and verifies row count + SHA-256 checksum integrity.
 */
export async function getAttendanceArchiveStatus(): Promise<AttendanceArchiveStatus> {
  const [rawLegacy, rawMappings, archiveStorage] = await Promise.all([
    getAllDiemDanh(),
    getAllIdMappings(),
    readArchiveRowsFromStorage(),
  ]);

  const legacyRows = (rawLegacy || []).map(normalizeLegacyRow);
  const currentDatasetSha256 = computeLegacyAttendanceDatasetSha256(legacyRows);

  const archiveMappings = (rawMappings || [])
    .map(normalizeIdMappingRow)
    .filter(
      (m) =>
        m.entityType === 'ATTENDANCE_LEGACY_ARCHIVE' &&
        m.sourceTable === 'diem_danh' &&
        m.migrationStatus === 'ARCHIVED'
    )
    .sort((a, b) => (b.migratedAt || '').localeCompare(a.migratedAt || ''));

  const latestMapping = archiveMappings[0] || null;
  let latestSnapshot: AttendanceArchiveSnapshot | null = null;
  if (latestMapping?.conflictDetails) {
    try {
      latestSnapshot = JSON.parse(latestMapping.conflictDetails) as AttendanceArchiveSnapshot;
    } catch {
      latestSnapshot = null;
    }
  }

  if (!latestSnapshot && !archiveStorage.present) {
    return {
      archived: false,
      verificationState: 'NOT_ARCHIVED',
      archiveTable: 'diem_danh_archive_phase36',
      archiveBatchId: null,
      archivedAt: null,
      archivedBy: null,
      sourceRowCount: legacyRows.length,
      archivedRowCount: 0,
      currentDatasetSha256,
      archivedDatasetSha256: null,
      checksumVerified: false,
      archiveStoragePresent: false,
    };
  }

  const verifiedArchivedSha256 = archiveStorage.present
    ? computeLegacyAttendanceDatasetSha256(archiveStorage.rows)
    : null;
  const archivedRowCount = archiveStorage.present
    ? archiveStorage.rows.length
    : latestSnapshot?.archivedRowCount || 0;

  const checksumVerified =
    archiveStorage.present &&
    archivedRowCount === legacyRows.length &&
    verifiedArchivedSha256 === currentDatasetSha256 &&
    (!latestSnapshot?.datasetSha256 || latestSnapshot.datasetSha256 === verifiedArchivedSha256);

  const verificationState: AttendanceArchiveVerificationState = !archiveStorage.present
    ? 'NOT_ARCHIVED'
    : checksumVerified
    ? 'VERIFIED'
    : 'STALE';

  return {
    archived: archiveStorage.present && Boolean(latestSnapshot || archiveStorage.present),
    verificationState,
    archiveTable: 'diem_danh_archive_phase36',
    archiveBatchId: latestSnapshot?.archiveBatchId || latestMapping?.sourceId || null,
    archivedAt: latestSnapshot?.archivedAt || latestMapping?.migratedAt || null,
    archivedBy: latestSnapshot?.archivedBy || null,
    sourceRowCount: legacyRows.length,
    archivedRowCount,
    currentDatasetSha256,
    archivedDatasetSha256: verifiedArchivedSha256 || latestSnapshot?.datasetSha256 || null,
    checksumVerified,
    archiveStoragePresent: archiveStorage.present,
  };
}

/**
 * PHASE 3.6.4: Idempotent, serialized Archive-Before-Drop execution (`diem_danh` -> `diem_danh_archive_phase36`).
 * NEVER drops or mutates `diem_danh`. Enforces Freeze Mode (`LEGACY_READ_ONLY` / `RETIRED`) and Gate #1 Parity.
 */
export async function archiveLegacyAttendanceData(
  input: AttendanceArchiveInput,
  actor: AttendanceActorContext
): Promise<{
  success: boolean;
  httpStatus: number;
  code?: string;
  message?: string;
  data?: AttendanceArchiveSnapshot;
}> {
  return serializeMigrationOp(async () => {
    const legacyConfig = getAttendanceLegacyConfig();
    if (!isLegacyAttendanceFrozen()) {
      return {
        success: false,
        httpStatus: 409,
        code: 'LEGACY_WRITE_STILL_ENABLED',
        message: `Không thể archive bảng diem_danh khi ATTENDANCE_LEGACY_MODE="${legacyConfig.mode}" vẫn cho phép ghi dữ liệu cũ. Vui lòng chuyển sang LEGACY_READ_ONLY hoặc RETIRED trước khi archive.`,
      };
    }

    const status = await getAttendanceMigrationStatus(actor);
    if (!status.parityReadyForCutover) {
      return {
        success: false,
        httpStatus: 409,
        code: 'MIGRATION_PARITY_NOT_READY',
        message: `Chưa đạt Gate #1 (Backfill Parity): còn ${status.conflicts.open} xung đột OPEN và ${status.cutoverReadiness.unmigratedLegacyRows} bản ghi chưa backfill. Vui lòng hoàn tất backfill và xử lý xung đột trước khi archive.`,
      };
    }

    const cleanReason =
      typeof input.reason === 'string' && input.reason.trim()
        ? input.reason.trim().slice(0, 500)
        : 'Phase 3.6.4 Archive-Before-Drop lưu trữ bất biến bảng diem_danh';

    // Check idempotency: if already archived and verified against current dataset, return existing snapshot
    const existingStatus = await getAttendanceArchiveStatus();
    if (
      existingStatus.verificationState === 'VERIFIED' &&
      existingStatus.archiveBatchId &&
      !input.forceReverify
    ) {
      const storageInfo = await readArchiveRowsFromStorage();
      const idempotentSnapshot: AttendanceArchiveSnapshot = {
        archiveBatchId: existingStatus.archiveBatchId,
        sourceTable: 'diem_danh',
        archiveTable: 'diem_danh_archive_phase36',
        archiveFile:
          storageInfo.storageEngine === 'json_fallback'
            ? path.basename(JSON_ARCHIVE_FILE_PATH)
            : null,
        storageEngine: storageInfo.storageEngine,
        archivedAt: existingStatus.archivedAt || new Date().toISOString(),
        archivedBy: existingStatus.archivedBy || actor.username,
        operatorUserId: actor.userId,
        reason: cleanReason,
        sourceRowCount: existingStatus.sourceRowCount,
        archivedRowCount: existingStatus.archivedRowCount,
        datasetSha256: existingStatus.currentDatasetSha256,
        verifiedSha256: existingStatus.archivedDatasetSha256 || existingStatus.currentDatasetSha256,
        checksumVerified: true,
        alreadyArchived: true,
      };
      return {
        success: true,
        httpStatus: 200,
        data: idempotentSnapshot,
      };
    }

    const rawLegacy = await getAllDiemDanh();
    const legacyRows = (rawLegacy || [])
      .map(normalizeLegacyRow)
      .sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));

    const archiveBatchId = generateArchiveBatchId();
    const archivedAt = new Date().toISOString();
    const datasetSha256 = computeLegacyAttendanceDatasetSha256(legacyRows);

    let storageEngine: 'postgresql' | 'json_fallback' = 'json_fallback';
    let archiveFile: string | null = null;

    if (pool) {
      try {
        await ensureArchiveTablePg();
        for (const row of legacyRows) {
          const rowSha256 = computeLegacyAttendanceRowSha256(row);
          await pool.query(
            `INSERT INTO "diem_danh_archive_phase36" (
               "id", "ma_sv", "ho_ten_sv", "ma_mh", "ten_mh", "lop", "ngay",
               "so_tiet_nghi", "co_phep", "ghi_chu", "nguoi_diem_danh", "created_at",
               "archive_batch_id", "archived_at", "archived_by", "row_sha256"
             ) VALUES (
               $1, $2, $3, $4, $5, $6, $7,
               $8, $9, $10, $11, $12,
               $13, $14, $15, $16
             )
             ON CONFLICT ("id") DO NOTHING`,
            [
              row.id,
              row.maSV,
              row.hoTenSV || null,
              row.maMH,
              row.tenMH || null,
              row.lop || null,
              row.ngay,
              Number(row.soTietNghi || 0),
              Boolean(row.coPhep),
              row.ghiChu || null,
              row.nguoiDiemDanh || null,
              row.createdAt || null,
              archiveBatchId,
              archivedAt,
              actor.username,
              rowSha256,
            ]
          );
        }
        storageEngine = 'postgresql';
      } catch (pgErr: any) {
        return {
          success: false,
          httpStatus: 500,
          code: 'ARCHIVE_PERSISTENCE_ERROR',
          message:
            pgErr?.message || 'Lỗi ghi bảng lưu trữ diem_danh_archive_phase36 trên PostgreSQL.',
        };
      }
    } else {
      const payload: JsonArchiveFilePayload = {
        archiveBatchId,
        sourceTable: 'diem_danh',
        archiveTable: 'diem_danh_archive_phase36',
        archivedAt,
        archivedBy: actor.username,
        operatorUserId: actor.userId,
        reason: cleanReason,
        rowCount: legacyRows.length,
        datasetSha256,
        rows: legacyRows.map((row) => ({
          ...row,
          rowSha256: computeLegacyAttendanceRowSha256(row),
        })),
      };
      fs.writeFileSync(JSON_ARCHIVE_FILE_PATH, JSON.stringify(payload, null, 2), 'utf-8');
      storageEngine = 'json_fallback';
      archiveFile = path.basename(JSON_ARCHIVE_FILE_PATH);
    }

    // Post-Archive Parity Verification (read back from storage and recompute SHA-256)
    const verifyStorage = await readArchiveRowsFromStorage();
    const verifiedSha256 = computeLegacyAttendanceDatasetSha256(verifyStorage.rows);
    const checksumVerified =
      verifyStorage.present &&
      verifyStorage.rows.length === legacyRows.length &&
      verifiedSha256 === datasetSha256;

    if (!checksumVerified) {
      return {
        success: false,
        httpStatus: 500,
        code: 'ARCHIVE_VERIFICATION_FAILED',
        message: `Xác minh toàn vẹn sau khi archive thất bại: source=${legacyRows.length}, archived=${verifyStorage.rows.length}, sha256Match=${verifiedSha256 === datasetSha256}.`,
      };
    }

    const snapshot: AttendanceArchiveSnapshot = {
      archiveBatchId,
      sourceTable: 'diem_danh',
      archiveTable: 'diem_danh_archive_phase36',
      archiveFile,
      storageEngine,
      archivedAt,
      archivedBy: actor.username,
      operatorUserId: actor.userId,
      reason: cleanReason,
      sourceRowCount: legacyRows.length,
      archivedRowCount: verifyStorage.rows.length,
      datasetSha256,
      verifiedSha256,
      checksumVerified: true,
      alreadyArchived: false,
    };

    await createIdMapping({
      entityType: 'ATTENDANCE_LEGACY_ARCHIVE',
      sourceTable: 'diem_danh',
      sourceId: archiveBatchId,
      canonicalTable: 'diem_danh_archive_phase36',
      canonicalId: archiveBatchId,
      mappingReason: `Phase 3.6.4 Archive-Before-Drop [batch:${archiveBatchId}] sha256=${datasetSha256.slice(0, 16)}`,
      migrationStatus: 'ARCHIVED',
      conflictDetails: JSON.stringify(snapshot),
    });

    await createAuditLog({
      user: actor.username,
      role: actor.role,
      action: 'ARCHIVE_LEGACY_ATTENDANCE',
      target: `diem_danh -> diem_danh_archive_phase36 (${archiveBatchId})`,
      details: `Đã archive ${snapshot.archivedRowCount} bản ghi diem_danh sang diem_danh_archive_phase36 (${storageEngine}), SHA-256 verified=${datasetSha256.slice(0, 16)}...`,
      status: 'SUCCESS',
      ip: actor.ip || '127.0.0.1',
      actorUserId: actor.userId,
      entityType: 'ATTENDANCE_LEGACY_ARCHIVE',
      entityId: archiveBatchId,
      afterJson: snapshot,
      reason: cleanReason,
    });

    return {
      success: true,
      httpStatus: 200,
      data: snapshot,
    };
  });
}

/**
 * PHASE 3.6.4: Single source of truth for Retirement Readiness across all 5 official gates.
 */
export async function getAttendanceRetirementReadiness(
  actor: AttendanceActorContext
): Promise<AttendanceRetirementReadinessReport> {
  const [status, archive] = await Promise.all([
    getAttendanceMigrationStatus(actor),
    getAttendanceArchiveStatus(),
  ]);

  const legacyConfig = status.legacyCompatibility;
  const legacyFrozen = isLegacyAttendanceFrozen();
  const telemetry = getAttendanceLegacyTelemetry();

  const runbookExists = fs.existsSync(RETIREMENT_RUNBOOK_PATH);
  const archiveSqlExists = fs.existsSync(ARCHIVE_TABLE_SQL_PATH);
  const manualDropSqlExists = fs.existsSync(MANUAL_DROP_SQL_PATH);

  // Gate #1: Backfill Parity
  const gate1Pass = status.parityReadyForCutover;
  const gate1: AttendanceRetirementGateItem = {
    id: 'GATE_1_BACKFILL_PARITY',
    name: 'Backfill Parity',
    status: gate1Pass ? 'PASS' : 'FAIL',
    summary: gate1Pass
      ? `Đối soát backfill đạt 100% (legacy=${status.legacyRowsTotal}, mapped=${status.mappedRecordsActive}, openConflicts=0).`
      : `Chưa đạt đối soát backfill: còn ${status.conflicts.open} xung đột OPEN và ${status.cutoverReadiness.unmigratedLegacyRows} bản ghi chưa chuyển đổi.`,
    details: {
      legacyRowsTotal: status.legacyRowsTotal,
      mappedRecordsActive: status.mappedRecordsActive,
      unmigratedLegacyRows: status.cutoverReadiness.unmigratedLegacyRows,
      openConflicts: status.conflicts.open,
    },
  };

  // Gate #2: Frontend Cutover & Zero Legacy Traffic
  const activeLegacyTraffic =
    telemetry.readHits + telemetry.writeHits + telemetry.syncTrainingPointsHits;
  const gate2Pass = activeLegacyTraffic === 0;
  const gate2: AttendanceRetirementGateItem = {
    id: 'GATE_2_ZERO_LEGACY_TRAFFIC',
    name: 'Frontend Cutover & Zero Legacy Traffic',
    status: gate2Pass ? 'PASS' : 'WARNING',
    summary: gate2Pass
      ? 'Frontend đã hoàn tất cutover (Phase 3.6.3) và ghi nhận 0 lượt gọi legacy active trong phiên hiện tại.'
      : `Phát hiện ${activeLegacyTraffic} lượt gọi legacy trong phiên hiện tại (read=${telemetry.readHits}, write=${telemetry.writeHits}, sync=${telemetry.syncTrainingPointsHits}). Cần kiểm tra client ngoài trước khi RETIRED.`,
    details: {
      frontendCutoverPhase363: 'APPROVED_CLOSED',
      readHits: telemetry.readHits,
      writeHits: telemetry.writeHits,
      syncTrainingPointsHits: telemetry.syncTrainingPointsHits,
      retiredHits: telemetry.retiredHits,
      observedSince: telemetry.startedAt,
    },
  };

  // Gate #3: Legacy Write Removal
  const gate3Pass = !legacyConfig.writeEnabled && legacyFrozen;
  const gate3: AttendanceRetirementGateItem = {
    id: 'GATE_3_LEGACY_WRITE_REMOVAL',
    name: 'Legacy Write Removal',
    status: gate3Pass ? 'PASS' : 'FAIL',
    summary: gate3Pass
      ? `API ghi legacy đã bị vô hiệu hóa (${legacyConfig.mode}) và bảng diem_danh đã đóng băng (Freeze Guard active).`
      : `Chế độ hiện tại (${legacyConfig.mode}) vẫn cho phép ghi vào bảng diem_danh. Cần chuyển sang LEGACY_READ_ONLY.`,
    details: {
      legacyMode: legacyConfig.mode,
      writeEnabled: legacyConfig.writeEnabled,
      legacyFrozen,
      blockedWriteHits: telemetry.blockedWriteHits,
    },
  };

  // Gate #4: Archive Before Drop Verification
  const gate4Pass = archive.verificationState === 'VERIFIED' && archive.checksumVerified;
  const gate4Status = gate4Pass
    ? 'PASS'
    : archive.verificationState === 'STALE'
    ? 'FAIL'
    : 'PENDING';
  const gate4: AttendanceRetirementGateItem = {
    id: 'GATE_4_ARCHIVE_VERIFIED',
    name: 'Archive Before Drop Verification',
    status: gate4Status,
    summary: gate4Pass
      ? `Đã lưu trữ và xác minh toàn vẹn SHA-256 cho ${archive.archivedRowCount}/${archive.sourceRowCount} bản ghi (${archive.archiveBatchId}).`
      : archive.verificationState === 'STALE'
      ? 'Bản lưu trữ hiện tại bị lệch checksum so với bảng diem_danh (STALE). Cần chạy lại POST /api/v2/attendance/migration/archive.'
      : 'Chưa thực hiện lưu trữ diem_danh -> diem_danh_archive_phase36. Chạy POST /api/v2/attendance/migration/archive.',
    details: {
      verificationState: archive.verificationState,
      archiveBatchId: archive.archiveBatchId,
      sourceRowCount: archive.sourceRowCount,
      archivedRowCount: archive.archivedRowCount,
      checksumVerified: archive.checksumVerified,
      currentDatasetSha256: archive.currentDatasetSha256,
      archivedDatasetSha256: archive.archivedDatasetSha256,
    },
  };

  // Gate #5: Retirement Runbook & Guarded Manual Drop SQL
  const gate5Pass = runbookExists && archiveSqlExists && manualDropSqlExists;
  const gate5: AttendanceRetirementGateItem = {
    id: 'GATE_5_RUNBOOK_AND_SQL_READY',
    name: 'Retirement Runbook & SQL Assets',
    status: gate5Pass ? 'PASS' : 'FAIL',
    summary: gate5Pass
      ? 'Runbook vận hành và bộ SQL Archive/Manual-Drop (có lớp khóa bảo vệ) đã sẵn sàng.'
      : 'Thiếu tệp Runbook hoặc SQL Archive/Manual-Drop.',
    details: {
      runbookPath: 'docs/ATTENDANCE_RETIREMENT_RUNBOOK.md',
      runbookExists,
      archiveSqlExists,
      manualDropSqlExists,
      autoDropDisabled: true,
    },
  };

  const gates: AttendanceRetirementGateItem[] = [gate1, gate2, gate3, gate4, gate5];

  const blockers: string[] = [];
  const warnings: string[] = [];

  if (!gate1Pass) blockers.push(gate1.summary);
  if (!gate3Pass) blockers.push(gate3.summary);
  if (!gate4Pass) blockers.push(gate4.summary);
  if (!gate5Pass) blockers.push(gate5.summary);

  if (!gate2Pass) warnings.push(gate2.summary);
  if (telemetry.blockedWriteHits > 0) {
    warnings.push(
      `Ghi nhận ${telemetry.blockedWriteHits} yêu cầu ghi legacy bị chặn (410 Gone) kể từ ${telemetry.startedAt}.`
    );
  }
  if (status.cutoverReadiness.sectionsMissingLecturer > 0) {
    warnings.push(
      `Có ${status.cutoverReadiness.sectionsMissingLecturer} lớp học phần chưa gán giảng viên phụ trách.`
    );
  }

  const readyForReadOnly = gate1Pass;
  const readyForArchive = gate1Pass && gate3Pass;
  const readyForRetired = gate1Pass && gate3Pass && gate4Pass && gate5Pass;
  const readyForManualDrop = legacyConfig.mode === 'RETIRED' && readyForRetired;

  let recommendedNextStep: string;
  if (!gate1Pass) {
    recommendedNextStep =
      'Hoàn tất backfill (/api/v2/attendance/migration/execute) và xử lý toàn bộ xung đột OPEN để đạt Gate #1.';
  } else if (!gate3Pass) {
    recommendedNextStep =
      'Chuyển ATTENDANCE_LEGACY_MODE=LEGACY_READ_ONLY và khởi động lại server để đóng băng bảng diem_danh (Gate #3).';
  } else if (!gate4Pass) {
    recommendedNextStep =
      'Thực thi POST /api/v2/attendance/migration/archive để lưu trữ và xác minh SHA-256 bảng diem_danh (Gate #4).';
  } else if (!gate5Pass) {
    recommendedNextStep = 'Kiểm tra và khôi phục các tệp Runbook/SQL Retirement (Gate #5).';
  } else if (legacyConfig.mode !== 'RETIRED') {
    recommendedNextStep =
      'Toàn bộ 5 Gates đã sẵn sàng. Đặt ATTENDANCE_LEGACY_MODE=RETIRED và khởi động lại server để đóng toàn bộ route điểm danh cũ.';
  } else {
    recommendedNextStep =
      'Hệ thống điểm danh cũ đã được RETIRED & ARCHIVED an toàn. Có thể xuất /completion-report để đóng chương trình Phase 3.6; chỉ chạy 20_attendance_legacy_drop_manual.sql thủ công sau thời hạn lưu giữ.';
  }

  return {
    evaluatedAt: new Date().toISOString(),
    legacyMode: legacyConfig.mode,
    modeSource: legacyConfig.modeSource,
    legacyFrozen,
    readyForReadOnly,
    readyForArchive,
    readyForRetired,
    readyForManualDrop,
    gates,
    telemetry,
    archive,
    blockers,
    warnings,
    recommendedNextStep,
  };
}

/**
 * PHASE 3.6.4: Official Migration Program Completion Report (Audit & Governance Artifact).
 */
export async function getAttendanceMigrationCompletionReport(
  actor: AttendanceActorContext
): Promise<AttendanceMigrationCompletionReport> {
  const [status, readiness] = await Promise.all([
    getAttendanceMigrationStatus(actor),
    getAttendanceRetirementReadiness(actor),
  ]);

  let programStatus: AttendanceMigrationProgramStatus = 'IN_PROGRESS';
  if (readiness.legacyMode === 'RETIRED' && readiness.readyForRetired) {
    programStatus = 'RETIRED_AND_ARCHIVED';
  } else if (readiness.readyForRetired) {
    programStatus = 'READY_FOR_RETIREMENT';
  }

  const phase364Status =
    programStatus === 'RETIRED_AND_ARCHIVED'
      ? 'RETIRED_AND_ARCHIVED'
      : programStatus === 'READY_FOR_RETIREMENT'
      ? 'READY_FOR_CLOSURE'
      : 'IN_PROGRESS';

  return {
    program: 'PHASE_3_6_ATTENDANCE_MIGRATION',
    generatedAt: new Date().toISOString(),
    generatedBy: actor.username,
    programStatus,
    phases: {
      phase361MigrationFramework: 'APPROVED_CLOSED',
      phase362LegacyCompatibility: 'APPROVED_CLOSED',
      phase363FrontendCutover: 'APPROVED_CLOSED',
      phase364LegacyRetirement: phase364Status,
    },
    dataMetrics: {
      legacyRowsTotal: status.legacyRowsTotal,
      canonicalSessionsTotal: status.canonicalSessionsTotal,
      canonicalRecordsTotal: status.canonicalRecordsTotal,
      mappedRecordsActive: status.mappedRecordsActive,
      mappedSessionsActive: status.mappedSessionsActive,
      unmigratedLegacyRows: status.cutoverReadiness.unmigratedLegacyRows,
    },
    conflictSummary: status.conflicts,
    archiveSummary: readiness.archive,
    legacyRuntime: {
      mode: status.legacyCompatibility.mode,
      modeSource: status.legacyCompatibility.modeSource,
      writeEnabled: status.legacyCompatibility.writeEnabled,
      legacyFrozen: readiness.legacyFrozen,
      sunsetDate: status.legacyCompatibility.sunsetDate,
      telemetry: readiness.telemetry,
    },
    gates: readiness.gates,
    blockers: readiness.blockers,
    warnings: readiness.warnings,
    recommendedNextStep: readiness.recommendedNextStep,
    batches: status.batches,
  };
}

