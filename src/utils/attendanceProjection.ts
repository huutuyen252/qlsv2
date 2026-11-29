import {
  AttendanceRecordView,
  CourseSectionView,
  LegacyAttendanceProjection,
} from '../types';

export const DEFAULT_ATTENDANCE_EXCUSE_REASON = 'Vắng có phép (Giảng viên xác nhận)';

/**
 * Pure read-only projection: canonical 3NF `AttendanceRecordView` -> legacy `DiemDanh`-compatible shape.
 * Matches backend `projectRecordViewToLegacyDiemDanh` semantics 1:1.
 */
export function projectAttendanceRecordViewToDiemDanh(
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
 * Projects a list of 3NF `AttendanceRecordView` into legacy `DiemDanh[]` shape,
 * excluding CANCELLED sessions and sorting newest-first.
 */
export function projectAttendanceRecordsToDiemDanhList(
  records: AttendanceRecordView[]
): LegacyAttendanceProjection[] {
  return (records || [])
    .filter((r) => r.sessionStatus !== 'CANCELLED')
    .map(projectAttendanceRecordViewToDiemDanh)
    .sort((a, b) => {
      const dateCmp = (b.ngay || '').localeCompare(a.ngay || '');
      if (dateCmp !== 0) return dateCmp;
      return (b.createdAt || '').localeCompare(a.createdAt || '');
    });
}

/**
 * Clamps periodsCount to valid 3NF attendance session bounds (1..12).
 */
export function clampSessionPeriodsCount(raw: number | undefined, fallback = 3): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.max(1, Math.min(12, Math.round(n)));
}

/**
 * Deterministic CourseSection resolver for Schedule -> AttendanceModal (Decision #1A).
 * Returns eligible course sections for the target subject sorted by best match score:
 *  - Only ACTIVE / OPEN / COMPLETED sections are eligible for attendance operations.
 *  - Prioritizes matching semester, academic year, administrative class token, and ACTIVE status.
 */
export function resolveCourseSectionsForContext(
  sections: CourseSectionView[],
  context: {
    maMH: string;
    hocKy?: string;
    namHoc?: string;
    lop?: string;
  }
): CourseSectionView[] {
  const targetMaMH = (context.maMH || '').trim().toLowerCase();
  if (!targetMaMH) return [];

  const targetHK = (context.hocKy || '').trim().toLowerCase();
  const targetNH = (context.namHoc || '').trim().toLowerCase();
  const targetLop = (context.lop || '').trim().toLowerCase();

  const eligible = (sections || []).filter((sec) => {
    if ((sec.maMH || '').trim().toLowerCase() !== targetMaMH) return false;
    return sec.status === 'ACTIVE' || sec.status === 'OPEN' || sec.status === 'COMPLETED';
  });

  const scoreSection = (sec: CourseSectionView): number => {
    let score = 0;
    if (sec.status === 'ACTIVE') score += 8;
    else if (sec.status === 'OPEN') score += 4;
    else if (sec.status === 'COMPLETED') score += 1;

    if (targetHK) {
      const secHkId = (sec.hocKyId || '').trim().toLowerCase();
      const secTenHk = (sec.tenHocKy || '').trim().toLowerCase();
      if (
        secHkId === targetHK ||
        secTenHk === targetHK ||
        (secTenHk && secTenHk.includes(targetHK)) ||
        (secHkId && secHkId.includes(targetHK))
      ) {
        score += 6;
      }
    }

    if (targetNH) {
      const secNhId = (sec.namHocId || '').trim().toLowerCase();
      const secTenNh = (sec.tenNamHoc || '').trim().toLowerCase();
      if (
        secNhId === targetNH ||
        secTenNh === targetNH ||
        (secTenNh && secTenNh.includes(targetNH))
      ) {
        score += 4;
      }
    }

    if (targetLop && targetLop !== 'all') {
      const code = (sec.sectionCode || '').trim().toLowerCase();
      const name = (sec.sectionName || '').trim().toLowerCase();
      if (code.includes(targetLop) || name.includes(targetLop)) {
        score += 3;
      }
    }

    return score;
  };

  return [...eligible].sort((a, b) => {
    const diff = scoreSection(b) - scoreSection(a);
    if (diff !== 0) return diff;
    return (a.sectionCode || '').localeCompare(b.sectionCode || '');
  });
}
