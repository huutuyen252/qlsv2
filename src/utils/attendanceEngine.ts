import {
  AttendanceEnrollmentDescriptor,
  AttendancePolicyConfig,
  AttendanceRecordMetricInput,
  AttendanceRecordView,
  AttendanceSessionMetricInput,
  AttendanceWarningLevel,
  DEFAULT_ATTENDANCE_POLICY,
  EnrollmentAttendanceSummary,
  LegacyAttendanceProjection,
  SectionAttendanceSummaryReport,
  StudentAttendanceSummaryReport,
} from '../types';

const WARNING_SEVERITY: Record<AttendanceWarningLevel, number> = {
  NONE: 0,
  WARNING: 1,
  CRITICAL: 2,
  EXAM_BARRED: 3,
};

/**
 * Canonical 1-decimal percentage / advisory score rounding helper.
 */
export function roundRate1(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 10) / 10;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function maxIsoDate(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b;
}

function maxWarningLevel(
  a: AttendanceWarningLevel,
  b: AttendanceWarningLevel
): AttendanceWarningLevel {
  return WARNING_SEVERITY[a] >= WARNING_SEVERITY[b] ? a : b;
}

/**
 * Dual-factor warning level evaluator (Recommendation #8 + Recommendation #10):
 * - Exam barring is strictly evaluated against `absenceRateCurriculum` (> 20% per Quy chế 1348),
 *   preventing Week-1 false alarms when only 1 session has been held.
 * - Early-semester WARNING / CRITICAL also considers `absenceRateHeld` once minimum session
 *   thresholds are reached (`warningHeldMinSessions`, `criticalHeldMinSessions`).
 */
export function determineAttendanceWarningLevel(
  absenceRateCurriculum: number,
  absenceRateHeld: number,
  markedSessions: number,
  policy: AttendancePolicyConfig = DEFAULT_ATTENDANCE_POLICY
): AttendanceWarningLevel {
  if (absenceRateCurriculum > policy.examBarredCurriculumPct) {
    return 'EXAM_BARRED';
  }
  if (
    absenceRateCurriculum >= policy.criticalCurriculumPct ||
    (markedSessions >= policy.criticalHeldMinSessions &&
      absenceRateHeld >= policy.criticalHeldPct)
  ) {
    return 'CRITICAL';
  }
  if (
    absenceRateCurriculum >= policy.warningCurriculumPct ||
    (markedSessions >= policy.warningHeldMinSessions &&
      absenceRateHeld >= policy.warningHeldPct)
  ) {
    return 'WARNING';
  }
  return 'NONE';
}

/**
 * Calculates canonical 3NF attendance summary for a single `enrollment_id`.
 * - Strictly ignores CANCELLED sessions (and any records linked to CANCELLED sessions).
 * - Returns parallel rates (Recommendation #8): `currentAttendanceRate`, `absenceRateHeld`, `absenceRateCurriculum`.
 * - Returns `lastAttendanceDate` & `lastAbsentDate` (Recommendation #7).
 * - Embeds `policyVersion` (Recommendation #10).
 * - `suggestedAttendanceScore10` is strictly read-only advisory (Decision #6 — never written to grades).
 */
export function calculateEnrollmentAttendanceSummary(
  enrollment: AttendanceEnrollmentDescriptor,
  sectionSessions: readonly AttendanceSessionMetricInput[],
  enrollmentRecords: readonly AttendanceRecordMetricInput[],
  policy: AttendancePolicyConfig = DEFAULT_ATTENDANCE_POLICY
): EnrollmentAttendanceSummary {
  const heldSessions = sectionSessions.filter(
    (s) =>
      s.courseSectionId === enrollment.courseSectionId && s.sessionStatus !== 'CANCELLED'
  );
  const heldSessionMap = new Map<string, AttendanceSessionMetricInput>();
  let totalHeldPeriods = 0;
  for (const s of heldSessions) {
    heldSessionMap.set(s.sessionId, s);
    totalHeldPeriods += s.periodsCount;
  }

  let markedSessions = 0;
  let markedPeriods = 0;
  let presentCount = 0;
  let lateCount = 0;
  let absentCount = 0;
  let excusedCount = 0;
  let unexcusedMissedPeriods = 0;
  let excusedMissedPeriods = 0;
  let totalLateMinutes = 0;
  let lastAttendanceDate: string | null = null;
  let lastAbsentDate: string | null = null;

  // Deduplicate defensively by sessionId in case caller passes raw records
  const seenSessions = new Set<string>();

  for (const rec of enrollmentRecords) {
    if (rec.enrollmentId !== enrollment.enrollmentId) continue;
    const sess = heldSessionMap.get(rec.sessionId);
    if (!sess) continue; // ignores CANCELLED or foreign sessions
    if (seenSessions.has(sess.sessionId)) continue;
    seenSessions.add(sess.sessionId);

    markedSessions += 1;
    markedPeriods += sess.periodsCount;
    lastAttendanceDate = maxIsoDate(lastAttendanceDate, sess.sessionDate);

    const missed = Math.max(0, Math.min(sess.periodsCount, rec.missedPeriods));
    const lateMin = Math.max(0, rec.lateMinutes);
    totalLateMinutes += lateMin;

    if (rec.attendanceStatus === 'PRESENT') {
      presentCount += 1;
    } else if (rec.attendanceStatus === 'LATE') {
      lateCount += 1;
      unexcusedMissedPeriods += missed;
    } else if (rec.attendanceStatus === 'ABSENT') {
      absentCount += 1;
      unexcusedMissedPeriods += missed;
      lastAbsentDate = maxIsoDate(lastAbsentDate, sess.sessionDate);
    } else if (rec.attendanceStatus === 'EXCUSED') {
      excusedCount += 1;
      excusedMissedPeriods += missed;
      lastAbsentDate = maxIsoDate(lastAbsentDate, sess.sessionDate);
    }
  }

  const totalMissedPeriods = unexcusedMissedPeriods + excusedMissedPeriods;
  const totalHeldSessions = heldSessions.length;
  const unmarkedSessions = Math.max(0, totalHeldSessions - markedSessions);

  const plannedCurriculumPeriods =
    enrollment.soTinChi > 0
      ? enrollment.soTinChi * policy.periodsPerCredit
      : totalHeldPeriods;
  const curriculumDenominator = Math.max(totalHeldPeriods, plannedCurriculumPeriods);

  // Recommendation #8: 3 parallel metrics
  const currentAttendanceRate =
    markedPeriods > 0
      ? roundRate1(clamp(((markedPeriods - totalMissedPeriods) / markedPeriods) * 100, 0, 100))
      : null;

  const absenceRateHeld =
    markedPeriods > 0
      ? roundRate1(clamp((totalMissedPeriods / markedPeriods) * 100, 0, 100))
      : 0;

  const absenceRateCurriculum =
    curriculumDenominator > 0
      ? roundRate1(clamp((totalMissedPeriods / curriculumDenominator) * 100, 0, 100))
      : 0;

  const warningLevel = determineAttendanceWarningLevel(
    absenceRateCurriculum,
    absenceRateHeld,
    markedSessions,
    policy
  );
  const isExamEligible = warningLevel !== 'EXAM_BARRED';

  // Decision #6: read-only advisory attendance score (never written to grades)
  const suggestedAttendanceScore10 =
    markedSessions > 0
      ? roundRate1(
          clamp(
            10 -
              (unexcusedMissedPeriods * policy.unexcusedPeriodPenalty +
                excusedMissedPeriods * policy.excusedPeriodPenalty +
                lateCount * policy.lateOccurrencePenalty),
            0,
            10
          )
        )
      : null;

  return {
    enrollmentId: enrollment.enrollmentId,
    courseSectionId: enrollment.courseSectionId,
    sectionCode: enrollment.sectionCode,
    maSV: enrollment.maSV,
    hoTenSV: enrollment.hoTenSV,
    lopSV: enrollment.lopSV,
    enrollmentStatus: enrollment.enrollmentStatus,
    registrationType: enrollment.registrationType,
    attemptNumber: enrollment.attemptNumber,
    maMH: enrollment.maMH,
    tenMH: enrollment.tenMH,
    soTinChi: enrollment.soTinChi,
    hocKyId: enrollment.hocKyId,
    tenHocKy: enrollment.tenHocKy,
    namHocId: enrollment.namHocId,
    tenNamHoc: enrollment.tenNamHoc,
    policyVersion: policy.version,
    totalHeldSessions,
    markedSessions,
    unmarkedSessions,
    presentCount,
    lateCount,
    absentCount,
    excusedCount,
    totalHeldPeriods,
    markedPeriods,
    plannedCurriculumPeriods,
    curriculumDenominator,
    totalMissedPeriods,
    unexcusedMissedPeriods,
    excusedMissedPeriods,
    totalLateMinutes,
    currentAttendanceRate,
    absenceRateHeld,
    absenceRateCurriculum,
    warningLevel,
    isExamEligible,
    lastAttendanceDate,
    lastAbsentDate,
    suggestedAttendanceScore10,
  };
}

/**
 * Aggregates all EnrollmentAttendanceSummary items for a student into a single canonical report.
 */
export function buildStudentAttendanceSummaryReport(
  maSV: string,
  enrollmentSummaries: readonly EnrollmentAttendanceSummary[],
  policy: AttendancePolicyConfig = DEFAULT_ATTENDANCE_POLICY
): StudentAttendanceSummaryReport {
  const cleanMaSV = maSV.trim();
  const own = enrollmentSummaries
    .filter((s) => s.maSV.trim().toLowerCase() === cleanMaSV.toLowerCase())
    .sort((a, b) => {
      const sevDiff = WARNING_SEVERITY[b.warningLevel] - WARNING_SEVERITY[a.warningLevel];
      if (sevDiff !== 0) return sevDiff;
      const hkCmp = b.hocKyId.localeCompare(a.hocKyId);
      if (hkCmp !== 0) return hkCmp;
      return a.maMH.localeCompare(b.maMH);
    });

  let totalHeldSessions = 0;
  let totalMarkedSessions = 0;
  let totalPresentCount = 0;
  let totalLateCount = 0;
  let totalAbsentCount = 0;
  let totalExcusedCount = 0;
  let totalHeldPeriods = 0;
  let totalMarkedPeriods = 0;
  let totalCurriculumPeriods = 0;
  let totalMissedPeriods = 0;
  let totalUnexcusedMissedPeriods = 0;
  let totalExcusedMissedPeriods = 0;
  let totalLateMinutes = 0;
  let examBarredCount = 0;
  let criticalCount = 0;
  let warningCount = 0;
  let overallWarningLevel: AttendanceWarningLevel = 'NONE';
  let lastAttendanceDate: string | null = null;
  let lastAbsentDate: string | null = null;

  for (const s of own) {
    totalHeldSessions += s.totalHeldSessions;
    totalMarkedSessions += s.markedSessions;
    totalPresentCount += s.presentCount;
    totalLateCount += s.lateCount;
    totalAbsentCount += s.absentCount;
    totalExcusedCount += s.excusedCount;
    totalHeldPeriods += s.totalHeldPeriods;
    totalMarkedPeriods += s.markedPeriods;
    totalCurriculumPeriods += s.curriculumDenominator;
    totalMissedPeriods += s.totalMissedPeriods;
    totalUnexcusedMissedPeriods += s.unexcusedMissedPeriods;
    totalExcusedMissedPeriods += s.excusedMissedPeriods;
    totalLateMinutes += s.totalLateMinutes;

    overallWarningLevel = maxWarningLevel(overallWarningLevel, s.warningLevel);
    if (s.warningLevel === 'EXAM_BARRED') examBarredCount += 1;
    else if (s.warningLevel === 'CRITICAL') criticalCount += 1;
    else if (s.warningLevel === 'WARNING') warningCount += 1;

    lastAttendanceDate = maxIsoDate(lastAttendanceDate, s.lastAttendanceDate);
    lastAbsentDate = maxIsoDate(lastAbsentDate, s.lastAbsentDate);
  }

  const currentAttendanceRate =
    totalMarkedPeriods > 0
      ? roundRate1(
          clamp(((totalMarkedPeriods - totalMissedPeriods) / totalMarkedPeriods) * 100, 0, 100)
        )
      : null;

  const absenceRateHeld =
    totalMarkedPeriods > 0
      ? roundRate1(clamp((totalMissedPeriods / totalMarkedPeriods) * 100, 0, 100))
      : 0;

  const absenceRateCurriculum =
    totalCurriculumPeriods > 0
      ? roundRate1(clamp((totalMissedPeriods / totalCurriculumPeriods) * 100, 0, 100))
      : 0;

  return {
    maSV: cleanMaSV,
    policyVersion: policy.version,
    totalEnrollments: own.length,
    totalHeldSessions,
    totalMarkedSessions,
    totalPresentCount,
    totalLateCount,
    totalAbsentCount,
    totalExcusedCount,
    totalHeldPeriods,
    totalMarkedPeriods,
    totalCurriculumPeriods,
    totalMissedPeriods,
    totalUnexcusedMissedPeriods,
    totalExcusedMissedPeriods,
    totalLateMinutes,
    currentAttendanceRate,
    absenceRateHeld,
    absenceRateCurriculum,
    overallWarningLevel,
    examBarredCount,
    criticalCount,
    warningCount,
    lastAttendanceDate,
    lastAbsentDate,
    enrollments: own,
  };
}

/**
 * Aggregates section-level session stats and sorted per-student attendance summaries
 * for a single course_section.
 */
export function buildSectionAttendanceSummaryReport(
  section: {
    courseSectionId: string;
    sectionCode?: string;
    maMH: string;
    tenMH: string;
    soTinChi: number;
    hocKyId: string;
    tenHocKy?: string;
    namHocId: string;
    tenNamHoc?: string;
  },
  sectionSessions: readonly AttendanceSessionMetricInput[],
  enrollmentSummaries: readonly EnrollmentAttendanceSummary[],
  policy: AttendancePolicyConfig = DEFAULT_ATTENDANCE_POLICY
): SectionAttendanceSummaryReport {
  const ownSessions = sectionSessions.filter(
    (s) => s.courseSectionId === section.courseSectionId
  );

  let openSessions = 0;
  let lockedSessions = 0;
  let cancelledSessions = 0;
  let totalHeldPeriods = 0;
  let lastSessionDate: string | null = null;

  for (const s of ownSessions) {
    if (s.sessionStatus === 'OPEN') {
      openSessions += 1;
      totalHeldPeriods += s.periodsCount;
      lastSessionDate = maxIsoDate(lastSessionDate, s.sessionDate);
    } else if (s.sessionStatus === 'LOCKED') {
      lockedSessions += 1;
      totalHeldPeriods += s.periodsCount;
      lastSessionDate = maxIsoDate(lastSessionDate, s.sessionDate);
    } else {
      cancelledSessions += 1;
    }
  }

  const students = enrollmentSummaries
    .filter((e) => e.courseSectionId === section.courseSectionId)
    .sort((a, b) => {
      const sevDiff = WARNING_SEVERITY[b.warningLevel] - WARNING_SEVERITY[a.warningLevel];
      if (sevDiff !== 0) return sevDiff;
      if (b.absenceRateCurriculum !== a.absenceRateCurriculum) {
        return b.absenceRateCurriculum - a.absenceRateCurriculum;
      }
      if (b.absenceRateHeld !== a.absenceRateHeld) {
        return b.absenceRateHeld - a.absenceRateHeld;
      }
      return a.maSV.localeCompare(b.maSV);
    });

  let examBarredCount = 0;
  let criticalCount = 0;
  let warningCount = 0;
  let ratedStudents = 0;
  let sumAttendanceRates = 0;

  for (const st of students) {
    if (st.warningLevel === 'EXAM_BARRED') examBarredCount += 1;
    else if (st.warningLevel === 'CRITICAL') criticalCount += 1;
    else if (st.warningLevel === 'WARNING') warningCount += 1;
    if (st.currentAttendanceRate !== null) {
      ratedStudents += 1;
      sumAttendanceRates += st.currentAttendanceRate;
    }
  }

  const plannedCurriculumPeriods =
    section.soTinChi > 0 ? section.soTinChi * policy.periodsPerCredit : totalHeldPeriods;

  const averageAttendanceRate =
    ratedStudents > 0 ? roundRate1(sumAttendanceRates / ratedStudents) : null;

  return {
    courseSectionId: section.courseSectionId,
    sectionCode: section.sectionCode,
    maMH: section.maMH,
    tenMH: section.tenMH,
    soTinChi: section.soTinChi,
    hocKyId: section.hocKyId,
    tenHocKy: section.tenHocKy,
    namHocId: section.namHocId,
    tenNamHoc: section.tenNamHoc,
    policyVersion: policy.version,
    totalSessions: ownSessions.length,
    openSessions,
    lockedSessions,
    cancelledSessions,
    totalHeldPeriods,
    plannedCurriculumPeriods,
    lastSessionDate,
    totalStudents: students.length,
    examBarredCount,
    criticalCount,
    warningCount,
    averageAttendanceRate,
    students,
  };
}

/**
 * Read-only compatibility bridge projecting a canonical 3NF AttendanceRecordView
 * into the legacy `DiemDanh` shape (only for records with missedPeriods > 0).
 */
export function toLegacyAttendanceProjection(
  view: AttendanceRecordView
): LegacyAttendanceProjection | null {
  if (!view.maSV || !view.maMH || !view.sessionDate || view.missedPeriods <= 0) {
    return null;
  }
  return {
    id: view.id,
    maSV: view.maSV,
    hoTenSV: view.hoTenSV,
    maMH: view.maMH,
    tenMH: view.tenMH,
    lop: view.lopSV,
    ngay: view.sessionDate,
    soTietNghi: view.missedPeriods,
    coPhep: view.attendanceStatus === 'EXCUSED',
    ghiChu: view.excuseReason || view.notes || undefined,
    nguoiDiemDanh: view.markedByName || view.updatedBy || undefined,
    createdAt: view.createdAt,
  };
}
