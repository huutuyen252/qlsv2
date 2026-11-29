import {
  createAuditLog,
  getAllDiemDanh,
  getAllIdMappings,
  getAllRenLuyen,
  upsertRenLuyen,
} from '../db/dbOperations';
import { getAttendanceRecordById, listAttendanceRecords } from '../db/attendanceStore';
import { getCourseSectionById, listCourseSections } from '../db/courseSectionStore';
import { normalizeLegacyAttendanceDate } from './attendanceMigrationService';
import {
  AttendanceActorContext,
  AttendanceRecordView,
  DiemDanh,
  LegacyAttendanceProjection,
  SyncTrainingPointsFromAttendanceInput,
  SyncTrainingPointsFromAttendanceResult,
} from '../types';

function resolveActorStudentCode(actor: AttendanceActorContext): string {
  return (actor.studentCode || actor.username || '').trim();
}

function normalizeLegacyRowShape(raw: any): LegacyAttendanceProjection {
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

function buildDedupKey(maSV: string, maMH: string, ngay: string): string {
  const normalizedDate = normalizeLegacyAttendanceDate(ngay) || ngay.trim();
  return `${maSV.trim().toLowerCase()}::${maMH.trim().toLowerCase()}::${normalizedDate}`;
}

function classifyTrainingPoints(diemRL: number): string {
  if (diemRL < 35) return 'Kém';
  if (diemRL < 50) return 'Yếu';
  if (diemRL < 65) return 'Trung bình';
  if (diemRL < 80) return 'Khá';
  if (diemRL < 90) return 'Tốt';
  return 'Xuất sắc';
}

function parseMonthYearFromDate(rawDate: string): { thang: number; nam: number } | null {
  const iso = normalizeLegacyAttendanceDate(rawDate);
  if (iso) {
    const parts = iso.split('-');
    const nam = Number(parts[0]);
    const thang = Number(parts[1]);
    if (nam >= 2000 && nam <= 2100 && thang >= 1 && thang <= 12) {
      return { thang, nam };
    }
  }
  const d = new Date(rawDate);
  if (!Number.isNaN(d.getTime())) {
    return { thang: d.getMonth() + 1, nam: d.getFullYear() };
  }
  return null;
}

/**
 * Pure read-only projection adapter: AttendanceRecordView (3NF) -> LegacyAttendanceProjection (DiemDanh shape).
 * Source of Truth remains `attendanceStore` (no direct DB table access).
 */
export function projectRecordViewToLegacyDiemDanh(
  record: AttendanceRecordView
): LegacyAttendanceProjection {
  let ghiChu = '';
  if (record.attendanceStatus === 'EXCUSED') {
    ghiChu = record.excuseReason?.trim() || record.notes?.trim() || 'Vắng có phép';
  } else if (record.attendanceStatus === 'LATE') {
    if (record.notes?.trim()) {
      ghiChu = record.notes.trim();
    } else if (record.lateMinutes && record.lateMinutes > 0) {
      ghiChu = `Đi muộn (${record.lateMinutes} phút)`;
    } else {
      ghiChu = 'Đi muộn';
    }
  } else if (record.attendanceStatus === 'PRESENT') {
    ghiChu = record.notes?.trim() || 'Có mặt';
  } else {
    ghiChu = record.notes?.trim() || 'Vắng không phép';
  }

  return {
    id: record.id,
    maSV: record.maSV || '',
    hoTenSV: record.hoTenSV || '',
    maMH: record.maMH || '',
    tenMH: record.tenMH || '',
    lop: record.lopSV || '',
    ngay: record.sessionDate || '',
    soTietNghi: Number(record.missedPeriods || 0),
    coPhep: record.attendanceStatus === 'EXCUSED',
    ghiChu,
    nguoiDiemDanh: record.markedByName?.trim() || record.lecturerName?.trim() || 'Giảng viên',
    createdAt: record.createdAt || '',
  };
}

/**
 * Collects active MIGRATED legacy IDs from `id_mapping` for `diem_danh -> attendance_records`.
 */
async function getActiveMigratedLegacyRecordMap(): Promise<{
  bySourceId: Map<string, string>;
  byCanonicalId: Map<string, string>;
}> {
  const rawMappings = await getAllIdMappings();
  const bySourceId = new Map<string, string>();
  const byCanonicalId = new Map<string, string>();

  for (const m of rawMappings || []) {
    const entityType = String((m as any).entityType ?? (m as any).entity_type ?? '');
    const sourceTable = String((m as any).sourceTable ?? (m as any).source_table ?? '');
    const migrationStatus = String(
      (m as any).migrationStatus ?? (m as any).migration_status ?? 'MIGRATED'
    );
    if (
      entityType === 'ATTENDANCE_RECORD' &&
      sourceTable === 'diem_danh' &&
      migrationStatus === 'MIGRATED'
    ) {
      const sourceId = String((m as any).sourceId ?? (m as any).source_id ?? '');
      const canonicalId = String((m as any).canonicalId ?? (m as any).canonical_id ?? '');
      if (sourceId && canonicalId) {
        bySourceId.set(sourceId, canonicalId);
        byCanonicalId.set(canonicalId, sourceId);
      }
    }
  }

  return { bySourceId, byCanonicalId };
}

/**
 * Resolves the subject codes taught by a LECTURER via `courseSectionStore`
 * so unmigrated `diem_danh` rows in DUAL_READ_COMPAT respect lecturer scope.
 */
async function getLecturerAllowedSubjects(actor: AttendanceActorContext): Promise<Set<string>> {
  const sectionsRes = await listCourseSections({ lecturerId: actor.userId }, actor);
  const subjects = new Set<string>();
  if (sectionsRes.success && sectionsRes.data) {
    for (const sec of sectionsRes.data) {
      if (sec.maMH) subjects.add(sec.maMH.trim().toLowerCase());
    }
  }
  return subjects;
}

function isLegacyRowVisibleToLecturer(
  row: LegacyAttendanceProjection,
  lecturerSubjects: Set<string>,
  actor: AttendanceActorContext,
  actorFullName?: string
): boolean {
  if (row.maMH && lecturerSubjects.has(row.maMH.trim().toLowerCase())) {
    return true;
  }
  const marker = (row.nguoiDiemDanh || '').trim().toLowerCase();
  if (!marker) return false;
  if (actor.username && marker === actor.username.trim().toLowerCase()) return true;
  if (actorFullName && marker === actorFullName.trim().toLowerCase()) return true;
  return false;
}

/**
 * Projects attendance records to legacy `DiemDanh` list shape according to mode:
 * - LEGACY_READ_ONLY: 100% pure 3NF projection (0 queries to `diem_danh`, excludes CANCELLED sessions).
 * - DUAL_READ_COMPAT: Canonical-First Merged Read (3NF + unmigrated `diem_danh` rows deduplicated via `id_mapping`).
 */
export async function listProjectedLegacyAttendance(
  filter: { maSV?: string; maMH?: string; lop?: string },
  actor: AttendanceActorContext,
  mode: 'DUAL_READ_COMPAT' | 'LEGACY_READ_ONLY',
  actorFullName?: string
): Promise<LegacyAttendanceProjection[]> {
  const effectiveMaSV =
    actor.role === 'STUDENT' ? resolveActorStudentCode(actor) : filter.maSV?.trim() || undefined;
  const cleanMaMH = filter.maMH?.trim() || undefined;
  const cleanLopLower = filter.lop?.trim().toLowerCase() || '';

  if (actor.role === 'STUDENT' && !effectiveMaSV) {
    return [];
  }

  // 1. Canonical 3NF query via attendanceStore (enforces STUDENT & LECTURER RBAC natively)
  const recordsRes = await listAttendanceRecords(
    {
      maSV: effectiveMaSV,
      maMH: cleanMaMH,
    },
    actor
  );

  const canonicalViews =
    recordsRes.success && recordsRes.data
      ? recordsRes.data.filter((r) => r.sessionStatus !== 'CANCELLED')
      : [];

  const projected3nf = canonicalViews.map(projectRecordViewToLegacyDiemDanh);
  const filtered3nf = cleanLopLower
    ? projected3nf.filter((item) => (item.lop || '').trim().toLowerCase() === cleanLopLower)
    : projected3nf;

  if (mode === 'LEGACY_READ_ONLY') {
    return filtered3nf.sort((a, b) => {
      const dateCmp = (b.ngay || '').localeCompare(a.ngay || '');
      if (dateCmp !== 0) return dateCmp;
      return (b.createdAt || '').localeCompare(a.createdAt || '');
    });
  }

  // 2. DUAL_READ_COMPAT: Merge unmigrated `diem_danh` rows using `id_mapping` + business key dedup
  const [{ bySourceId }, rawLegacyRows, lecturerSubjects] = await Promise.all([
    getActiveMigratedLegacyRecordMap(),
    getAllDiemDanh(effectiveMaSV, cleanMaMH),
    actor.role === 'LECTURER' ? getLecturerAllowedSubjects(actor) : Promise.resolve(new Set<string>()),
  ]);

  const canonicalKeySet = new Set<string>();
  for (const item of projected3nf) {
    if (item.maSV && item.maMH && item.ngay) {
      canonicalKeySet.add(buildDedupKey(item.maSV, item.maMH, item.ngay));
    }
  }

  const unmigratedLegacy: LegacyAttendanceProjection[] = [];
  for (const raw of rawLegacyRows || []) {
    const row = normalizeLegacyRowShape(raw);

    // Anti-duplication #1: Already migrated via Phase 3.6.1 id_mapping
    if (row.id && bySourceId.has(row.id)) {
      continue;
    }

    // Anti-duplication #2: Business key (maSV, maMH, normalizedNgay) already represented in 3NF
    if (row.maSV && row.maMH && row.ngay) {
      const dedupKey = buildDedupKey(row.maSV, row.maMH, row.ngay);
      if (canonicalKeySet.has(dedupKey)) {
        continue;
      }
    }

    // RBAC scope on unmigrated legacy rows
    if (actor.role === 'STUDENT') {
      if (row.maSV.trim().toLowerCase() !== effectiveMaSV!.toLowerCase()) {
        continue;
      }
    } else if (actor.role === 'LECTURER') {
      if (!isLegacyRowVisibleToLecturer(row, lecturerSubjects, actor, actorFullName)) {
        continue;
      }
    }

    if (cleanLopLower && (row.lop || '').trim().toLowerCase() !== cleanLopLower) {
      continue;
    }

    unmigratedLegacy.push(row);
  }

  return [...filtered3nf, ...unmigratedLegacy].sort((a, b) => {
    const dateCmp = (b.ngay || '').localeCompare(a.ngay || '');
    if (dateCmp !== 0) return dateCmp;
    return (b.createdAt || '').localeCompare(a.createdAt || '');
  });
}

/**
 * Checks whether a legacy DELETE `/api/attendance/:id` targets a record that is already
 * migrated into 3NF or is a direct canonical 3NF record ID (Decision #2A protection).
 */
export async function checkLegacyDeleteConflict(
  recordId: string,
  actor: AttendanceActorContext
): Promise<{ conflict: boolean; canonicalId?: string; message?: string }> {
  const cleanId = String(recordId || '').trim();
  if (!cleanId) return { conflict: false };

  const { bySourceId, byCanonicalId } = await getActiveMigratedLegacyRecordMap();

  const mappedCanonical = bySourceId.get(cleanId);
  if (mappedCanonical) {
    return {
      conflict: true,
      canonicalId: mappedCanonical,
      message: `Bản ghi điểm danh "${cleanId}" đã được chuyển đổi sang chuẩn 3NF (ID: "${mappedCanonical}"). Vui lòng xóa qua API /api/v2/attendance/records/${mappedCanonical}.`,
    };
  }

  if (byCanonicalId.has(cleanId)) {
    return {
      conflict: true,
      canonicalId: cleanId,
      message: `Bản ghi điểm danh "${cleanId}" là dữ liệu chuẩn 3NF. Vui lòng xóa qua API /api/v2/attendance/records/${cleanId}.`,
    };
  }

  // Also protect direct v2 canonical records surfaced in DUAL_READ_COMPAT responses
  const canonicalCheck = await getAttendanceRecordById(cleanId, {
    ...actor,
    role: 'ADMIN',
  });
  if (canonicalCheck.success && canonicalCheck.data) {
    return {
      conflict: true,
      canonicalId: cleanId,
      message: `Bản ghi điểm danh "${cleanId}" là dữ liệu chuẩn 3NF. Vui lòng xóa qua API /api/v2/attendance/records/${cleanId}.`,
    };
  }

  return { conflict: false };
}

interface TrainingSyncBucketEntry {
  maSV: string;
  lop: string;
  thang: number;
  nam: number;
  hocKy?: string;
  namHoc?: string;
  missedPeriods: number;
  countsAsExcused: boolean;
  countsAsUnexcused: boolean;
}

/**
 * 3NF Training Points Projection Adapter (Decision #4A + Decision #6 preserved: manual trigger only).
 * Preserves exact Mục I scoring regulation:
 *   diemMuc1 = clamp(10, 40, Math.round(40 - (unexcusedCount * 4 + excusedCount * 1.5)))
 * Groups accurately by (maSV, thang, nam), excludes CANCELLED sessions, and respects RBAC scope.
 */
export async function syncTrainingPointsFromAttendance3NF(
  input: SyncTrainingPointsFromAttendanceInput,
  actor: AttendanceActorContext,
  options: {
    mode: 'CANONICAL_3NF' | 'DUAL_READ_COMPAT';
    actorFullName?: string;
  }
): Promise<{
  success: boolean;
  httpStatus: number;
  code?: string;
  message?: string;
  data?: SyncTrainingPointsFromAttendanceResult;
}> {
  if (actor.role !== 'ADMIN' && actor.role !== 'LECTURER') {
    return {
      success: false,
      httpStatus: 403,
      code: 'FORBIDDEN_ROLE',
      message: 'Chỉ Quản trị viên hoặc Giảng viên mới được đồng bộ điểm rèn luyện chuyên cần.',
    };
  }

  if (input.thang !== undefined) {
    if (!Number.isInteger(input.thang) || input.thang < 1 || input.thang > 12) {
      return {
        success: false,
        httpStatus: 400,
        code: 'INVALID_FILTER_INPUT',
        message: 'Tháng (thang) phải là số nguyên từ 1 đến 12.',
      };
    }
  }

  if (input.nam !== undefined) {
    if (!Number.isInteger(input.nam) || input.nam < 2000 || input.nam > 2100) {
      return {
        success: false,
        httpStatus: 400,
        code: 'INVALID_FILTER_INPUT',
        message: 'Năm (nam) phải là số nguyên từ 2000 đến 2100.',
      };
    }
  }

  const cleanMaSV = input.maSV?.trim() || undefined;
  const cleanSectionId = input.courseSectionId?.trim() || undefined;
  const cleanHocKyId = input.hocKyId?.trim() || undefined;
  const cleanNamHocId = input.namHocId?.trim() || undefined;

  // Enforce explicit courseSectionId ownership for LECTURER (403 on other lecturer's section)
  if (cleanSectionId && actor.role === 'LECTURER') {
    const secCheck = await getCourseSectionById(cleanSectionId, actor);
    if (!secCheck.success) {
      return {
        success: false,
        httpStatus: secCheck.httpStatus,
        code: secCheck.errorCode || 'FORBIDDEN_ROLE',
        message:
          secCheck.message ||
          'Giảng viên chỉ được đồng bộ điểm rèn luyện cho lớp học phần mình phụ trách.',
      };
    }
  }

  const recordsRes = await listAttendanceRecords(
    {
      maSV: cleanMaSV,
      courseSectionId: cleanSectionId,
      hocKyId: cleanHocKyId,
      namHocId: cleanNamHocId,
    },
    actor
  );

  if (!recordsRes.success) {
    return {
      success: false,
      httpStatus: recordsRes.httpStatus || 500,
      code: recordsRes.errorCode || 'STORAGE_PERSISTENCE_ERROR',
      message: recordsRes.message || 'Không thể truy vấn dữ liệu điểm danh 3NF.',
    };
  }

  const canonicalViews = (recordsRes.data || []).filter((r) => r.sessionStatus !== 'CANCELLED');
  const entries: TrainingSyncBucketEntry[] = [];
  const canonicalKeySet = new Set<string>();

  for (const r of canonicalViews) {
    if (!r.maSV || !r.sessionDate) continue;
    if (r.maMH) {
      canonicalKeySet.add(buildDedupKey(r.maSV, r.maMH, r.sessionDate));
    }

    const parsed = parseMonthYearFromDate(r.sessionDate);
    if (!parsed) continue;
    if (input.thang !== undefined && parsed.thang !== input.thang) continue;
    if (input.nam !== undefined && parsed.nam !== input.nam) continue;

    const missed = Number(r.missedPeriods || 0);
    let countsAsExcused = false;
    let countsAsUnexcused = false;

    if (r.attendanceStatus === 'EXCUSED') {
      countsAsExcused = true;
    } else if (r.attendanceStatus === 'ABSENT') {
      countsAsUnexcused = true;
    } else if (r.attendanceStatus === 'LATE' && missed > 0) {
      countsAsUnexcused = true;
    }

    entries.push({
      maSV: r.maSV,
      lop: r.lopSV || '',
      thang: parsed.thang,
      nam: parsed.nam,
      hocKy: r.tenHocKy || r.hocKyId || undefined,
      namHoc: r.tenNamHoc || r.namHocId || undefined,
      missedPeriods: missed,
      countsAsExcused,
      countsAsUnexcused,
    });
  }

  // In DUAL_READ_COMPAT (when no 3NF-only structural filter is active), also fold unmigrated diem_danh rows
  const includeUnmigrated =
    options.mode === 'DUAL_READ_COMPAT' && !cleanSectionId && !cleanHocKyId && !cleanNamHocId;

  if (includeUnmigrated) {
    const [{ bySourceId }, rawLegacyRows, lecturerSubjects] = await Promise.all([
      getActiveMigratedLegacyRecordMap(),
      getAllDiemDanh(cleanMaSV),
      actor.role === 'LECTURER'
        ? getLecturerAllowedSubjects(actor)
        : Promise.resolve(new Set<string>()),
    ]);

    for (const raw of rawLegacyRows || []) {
      const row = normalizeLegacyRowShape(raw);
      if (!row.maSV || !row.ngay) continue;
      if (row.id && bySourceId.has(row.id)) continue;
      if (row.maMH && canonicalKeySet.has(buildDedupKey(row.maSV, row.maMH, row.ngay))) continue;

      if (
        actor.role === 'LECTURER' &&
        !isLegacyRowVisibleToLecturer(row, lecturerSubjects, actor, options.actorFullName)
      ) {
        continue;
      }

      const parsed = parseMonthYearFromDate(row.ngay);
      if (!parsed) continue;
      if (input.thang !== undefined && parsed.thang !== input.thang) continue;
      if (input.nam !== undefined && parsed.nam !== input.nam) continue;

      const missed = Number(row.soTietNghi) || 0;
      entries.push({
        maSV: row.maSV,
        lop: row.lop || '',
        thang: parsed.thang,
        nam: parsed.nam,
        missedPeriods: missed,
        countsAsExcused: missed > 0 && Boolean(row.coPhep),
        countsAsUnexcused: missed > 0 && !row.coPhep,
      });
    }
  }

  // Group accurately by (maSV, thang, nam)
  const buckets = new Map<
    string,
    {
      maSV: string;
      lop: string;
      thang: number;
      nam: number;
      hocKy?: string;
      namHoc?: string;
      unexcusedCount: number;
      excusedCount: number;
      totalMissedPeriods: number;
    }
  >();

  for (const entry of entries) {
    const key = `${entry.maSV.trim().toLowerCase()}::${entry.nam}::${entry.thang}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        maSV: entry.maSV,
        lop: entry.lop,
        thang: entry.thang,
        nam: entry.nam,
        hocKy: entry.hocKy,
        namHoc: entry.namHoc,
        unexcusedCount: 0,
        excusedCount: 0,
        totalMissedPeriods: 0,
      };
      buckets.set(key, bucket);
    }
    if (!bucket.lop && entry.lop) bucket.lop = entry.lop;
    if (!bucket.hocKy && entry.hocKy) bucket.hocKy = entry.hocKy;
    if (!bucket.namHoc && entry.namHoc) bucket.namHoc = entry.namHoc;

    bucket.totalMissedPeriods += entry.missedPeriods;
    if (entry.countsAsExcused) bucket.excusedCount += 1;
    if (entry.countsAsUnexcused) bucket.unexcusedCount += 1;
  }

  const results: any[] = [];
  const todayIso = new Date().toISOString().split('T')[0];

  for (const bucket of buckets.values()) {
    let diemMuc1 = 40 - (bucket.unexcusedCount * 4 + bucket.excusedCount * 1.5);
    diemMuc1 = Math.max(10, Math.min(40, Math.round(diemMuc1)));

    const existingList = await getAllRenLuyen(bucket.maSV, bucket.thang, bucket.nam);
    const existing = existingList && existingList.length > 0 ? existingList[0] : null;

    const diemMuc2 = existing?.diemMuc2 !== undefined ? Number(existing.diemMuc2) : 30;
    const diemMuc3 = existing?.diemMuc3 !== undefined ? Number(existing.diemMuc3) : 20;
    const diemRL = Math.min(100, Math.max(0, diemMuc1 + diemMuc2 + diemMuc3));
    const xepLoai = classifyTrainingPoints(diemRL);

    const derivedNamHoc =
      bucket.thang >= 8 ? `${bucket.nam}-${bucket.nam + 1}` : `${bucket.nam - 1}-${bucket.nam}`;
    const derivedHocKy = bucket.thang >= 8 || bucket.thang <= 1 ? 'HK1' : 'HK2';

    const note =
      bucket.totalMissedPeriods === 0
        ? 'Chuyên cần tốt, tham gia đầy đủ các buổi học theo TKB (Điểm chuyên cần: 40/40).'
        : `Điểm danh: Vắng ${bucket.totalMissedPeriods} tiết (${bucket.excusedCount} có phép, ${bucket.unexcusedCount} không phép). Điểm ý thức học tập & chuyên cần: ${diemMuc1}/40.`;

    const payload = {
      id: existing?.id || `rl-att-${bucket.maSV}-${bucket.thang}-${bucket.nam}`,
      maSV: bucket.maSV,
      lop: bucket.lop || existing?.lop || '',
      thang: bucket.thang,
      nam: bucket.nam,
      namHoc: existing?.namHoc || bucket.namHoc || derivedNamHoc,
      hocKy: existing?.hocKy || bucket.hocKy || derivedHocKy,
      diemMuc1,
      diemMuc2,
      diemMuc3,
      diemRL,
      xepLoai,
      nhanXet: note,
      nguoiDanhGia: existing?.nguoiDanhGia || 'Hệ thống Điểm danh (Tự động)',
      ngayDanhGia: todayIso,
    };

    const saved = await upsertRenLuyen(payload);
    if (saved) results.push(saved);
  }

  const source: SyncTrainingPointsFromAttendanceResult['source'] =
    options.mode === 'DUAL_READ_COMPAT' ? 'dual_read_3nf_plus_unmigrated' : 'canonical_3nf';

  await createAuditLog({
    user: actor.username,
    role: actor.role,
    action: 'SYNC_TRAINING_POINTS_FROM_ATTENDANCE',
    target: cleanMaSV ? `Sinh viên ${cleanMaSV}` : `Toàn phạm vi (${results.length} bản ghi)`,
    details: `Đồng bộ điểm rèn luyện chuyên cần từ nguồn ${source}: ${results.length} bản ghi tháng/sinh viên được cập nhật.`,
    status: 'SUCCESS',
    ip: actor.ip || '127.0.0.1',
    actorUserId: actor.userId,
    entityType: 'TRAINING_POINTS',
    entityId: cleanMaSV || cleanSectionId || 'ALL',
    afterJson: {
      source,
      count: results.length,
      filters: {
        maSV: cleanMaSV || null,
        courseSectionId: cleanSectionId || null,
        hocKyId: cleanHocKyId || null,
        namHocId: cleanNamHocId || null,
        thang: input.thang ?? null,
        nam: input.nam ?? null,
      },
    },
  });

  return {
    success: true,
    httpStatus: 200,
    data: {
      source,
      count: results.length,
      data: results,
    },
  };
}

export type LegacyDiemDanhRow = DiemDanh;
