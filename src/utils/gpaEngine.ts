import {
  AcademicClassification,
  AcademicYearGpaResult,
  CumulativeGpaResult,
  Diem,
  EffectiveSubjectGrade,
  GPA_DEDUP_STRATEGY,
  GpaGradeInput,
  GpaSummary,
  GradeLetter,
  GradeView,
  SemesterGpaResult,
  StudentGpaReport,
} from '../types';
import { convertCanonicalGradeScale, roundGpa2 } from './gradeValidation';

/**
 * Canonical 7-tier academic classification per Quy chế 1348/QC-ĐHTĐN.
 * Uses 2-decimal GPA on scale 4.0.
 */
export function getCanonicalAcademicClassification(
  gpa4: number,
  gpaCredits: number
): AcademicClassification {
  if (gpaCredits <= 0) return 'Chưa có điểm';
  const gpa = roundGpa2(gpa4);
  if (gpa >= 3.6) return 'Xuất sắc';
  if (gpa >= 3.2) return 'Giỏi';
  if (gpa >= 2.8) return 'Khá';
  if (gpa >= 2.4) return 'Trung bình Khá';
  if (gpa >= 2.0) return 'Trung bình';
  if (gpa >= 1.0) return 'Yếu';
  return 'Kém';
}

/**
 * Official eligibility check for GPA Engine:
 * - Grade must be FINALIZED.
 * - Enrollment must be finalized academic history (COMPLETED | FAILED).
 * - Derived score & credits must be present and positive.
 * - DRAFT / SUBMITTED / PENDING / ENROLLED / DROPPED / REJECTED are strictly excluded.
 */
export function isOfficialFinalizedGrade(record: GpaGradeInput): boolean {
  if (record.gradeStatus !== 'FINALIZED') return false;
  if (record.enrollmentStatus !== 'COMPLETED' && record.enrollmentStatus !== 'FAILED') {
    return false;
  }
  if (record.resultStatus !== 'PASSED' && record.resultStatus !== 'FAILED') return false;
  if (record.diemTongKet10 === null || !Number.isFinite(record.diemTongKet10)) return false;
  if (record.diemThang4 === null || !Number.isFinite(record.diemThang4)) return false;
  if (!Number.isFinite(record.soTinChi) || record.soTinChi <= 0) return false;
  return true;
}

/**
 * Approved 6-level deterministic BEST_GRADE comparator.
 * Returns negative if `a` strictly wins over `b`, positive if `b` wins over `a`.
 *
 * Precedence:
 * 1. PASSED > FAILED
 * 2. diemTongKet10 DESC
 * 3. diemThang4 DESC
 * 4. attemptNumber DESC
 * 5. finalizedAt DESC
 * 6. gradeId ASC
 */
export function compareBestGradeCandidates(a: GpaGradeInput, b: GpaGradeInput): number {
  const passA = a.resultStatus === 'PASSED' ? 1 : 0;
  const passB = b.resultStatus === 'PASSED' ? 1 : 0;
  if (passA !== passB) return passB - passA;

  const tk10A = a.diemTongKet10 ?? -1;
  const tk10B = b.diemTongKet10 ?? -1;
  if (tk10A !== tk10B) return tk10B - tk10A;

  const t4A = a.diemThang4 ?? -1;
  const t4B = b.diemThang4 ?? -1;
  if (t4A !== t4B) return t4B - t4A;

  if (a.attemptNumber !== b.attemptNumber) return b.attemptNumber - a.attemptNumber;

  const finA = a.finalizedAt || '';
  const finB = b.finalizedAt || '';
  if (finA !== finB) return finB.localeCompare(finA);

  return a.gradeId.localeCompare(b.gradeId);
}

/**
 * Groups GPA-eligible finalized grades by `maMH` and picks the single canonical BEST_GRADE winner.
 */
export function deduplicateBestGradesBySubject(
  grades: readonly GpaGradeInput[]
): EffectiveSubjectGrade[] {
  const bySubject = new Map<string, GpaGradeInput[]>();

  for (const g of grades) {
    if (!isOfficialFinalizedGrade(g) || g.excludeFromGpa) continue;
    const key = g.maMH.trim();
    if (!key) continue;
    const list = bySubject.get(key) || [];
    list.push(g);
    bySubject.set(key, list);
  }

  const results: EffectiveSubjectGrade[] = [];
  for (const [maMH, attempts] of bySubject.entries()) {
    const sorted = [...attempts].sort(compareBestGradeCandidates);
    const effective = sorted[0];
    const supersededGradeIds = sorted.slice(1).map((x) => x.gradeId);
    results.push({
      maMH,
      effective,
      attemptCount: sorted.length,
      supersededGradeIds,
      allAttempts: sorted,
    });
  }

  return results.sort((a, b) => a.maMH.localeCompare(b.maMH));
}

function aggregateMetrics(items: readonly GpaGradeInput[]): {
  registeredCredits: number;
  gpaCredits: number;
  earnedCredits: number;
  failedCredits: number;
  gpa10: number;
  gpa4: number;
  passedSubjects: number;
  failedSubjects: number;
} {
  let registeredCredits = 0;
  let gpaCredits = 0;
  let earnedCredits = 0;
  let failedCredits = 0;
  let weighted10 = 0;
  let weighted4 = 0;
  let passedSubjects = 0;
  let failedSubjects = 0;

  for (const g of items) {
    const credits = g.soTinChi;
    registeredCredits += credits;
    // Decision #6: FAILED subjects remain in GPA denominator (0.0 on scale 4),
    // increment failedSubjects (soMonNoTinChi), and do NOT contribute to earnedCredits.
    gpaCredits += credits;
    weighted10 += (g.diemTongKet10 ?? 0) * credits;
    weighted4 += (g.resultStatus === 'FAILED' ? 0.0 : (g.diemThang4 ?? 0)) * credits;

    if (g.resultStatus === 'PASSED') {
      earnedCredits += credits;
      passedSubjects++;
    } else {
      failedCredits += credits;
      failedSubjects++;
    }
  }

  const gpa10 = gpaCredits > 0 ? roundGpa2(weighted10 / gpaCredits) : 0;
  const gpa4 = gpaCredits > 0 ? roundGpa2(weighted4 / gpaCredits) : 0;

  return {
    registeredCredits,
    gpaCredits,
    earnedCredits,
    failedCredits,
    gpa10,
    gpa4,
    passedSubjects,
    failedSubjects,
  };
}

/**
 * Calculates official Semester GPA for a specific `hocKyId`.
 * Reflects all FINALIZED courses taken in that semester (REGULAR, RETAKE, IMPROVE).
 */
export function calculateSemesterGpa(
  grades: readonly GpaGradeInput[],
  hocKyId: string
): SemesterGpaResult {
  const cleanHocKyId = hocKyId.trim();
  const inSemester = grades.filter(
    (g) => isOfficialFinalizedGrade(g) && g.hocKyId.trim() === cleanHocKyId
  );

  const gpaItems = inSemester.filter((g) => !g.excludeFromGpa);
  const excludedGrades = inSemester.filter((g) => g.excludeFromGpa);
  const metrics = aggregateMetrics(gpaItems);
  const sample = inSemester[0];

  return {
    hocKyId: cleanHocKyId,
    tenHocKy: sample?.tenHocKy || cleanHocKyId,
    namHocId: sample?.namHocId || '',
    tenNamHoc: sample?.tenNamHoc || '',
    ...metrics,
    classification: getCanonicalAcademicClassification(metrics.gpa4, metrics.gpaCredits),
    totalSubjects: gpaItems.length,
    grades: gpaItems,
    excludedGrades,
  };
}

/**
 * Calculates official Academic Year GPA for a specific `namHocId`.
 * Applies BEST_GRADE deduplication across semesters within the same academic year.
 */
export function calculateAcademicYearGpa(
  grades: readonly GpaGradeInput[],
  namHocId: string
): AcademicYearGpaResult {
  const cleanNamHocId = namHocId.trim();
  const inYear = grades.filter(
    (g) => isOfficialFinalizedGrade(g) && g.namHocId.trim() === cleanNamHocId
  );

  const semesterIds = Array.from(new Set(inYear.map((g) => g.hocKyId.trim()).filter(Boolean))).sort();
  const semesters = semesterIds.map((hkId) => calculateSemesterGpa(inYear, hkId));

  const effectiveSubjects = deduplicateBestGradesBySubject(inYear);
  const effectiveItems = effectiveSubjects.map((s) => s.effective);
  const excludedGrades = inYear.filter((g) => g.excludeFromGpa);
  const metrics = aggregateMetrics(effectiveItems);
  const sample = inYear[0];

  return {
    namHocId: cleanNamHocId,
    tenNamHoc: sample?.tenNamHoc || cleanNamHocId,
    strategy: GPA_DEDUP_STRATEGY,
    ...metrics,
    classification: getCanonicalAcademicClassification(metrics.gpa4, metrics.gpaCredits),
    totalSubjects: effectiveSubjects.length,
    semesters,
    effectiveSubjects,
    excludedGrades,
  };
}

/**
 * Calculates official Cumulative GPA for a student using BEST_GRADE deduplication across
 * all FINALIZED academic history (REGULAR + RETAKE + IMPROVE).
 * - FAILED subjects stay in GPA denominator (0.0 scale 4) and count toward `failedSubjects`
 *   until superseded by a PASSED RETAKE attempt.
 * - Earned credits count each passed unique subject strictly once.
 */
export function calculateCumulativeGpa(
  maSV: string,
  grades: readonly GpaGradeInput[]
): CumulativeGpaResult {
  const cleanMaSV = maSV.trim();
  const studentGrades = grades.filter(
    (g) =>
      isOfficialFinalizedGrade(g) && g.maSV.trim().toLowerCase() === cleanMaSV.toLowerCase()
  );

  const effectiveSubjects = deduplicateBestGradesBySubject(studentGrades);
  const effectiveItems = effectiveSubjects.map((s) => s.effective);
  const excludedGrades = studentGrades.filter((g) => g.excludeFromGpa);
  const metrics = aggregateMetrics(effectiveItems);

  return {
    maSV: cleanMaSV,
    strategy: GPA_DEDUP_STRATEGY,
    ...metrics,
    classification: getCanonicalAcademicClassification(metrics.gpa4, metrics.gpaCredits),
    totalUniqueSubjects: effectiveSubjects.length,
    effectiveSubjects,
    excludedGrades,
  };
}

/**
 * Builds the complete hierarchical GPA report (Cumulative + Academic Years + Semesters)
 * for a single student.
 */
export function buildStudentGpaReport(
  maSV: string,
  grades: readonly GpaGradeInput[]
): StudentGpaReport {
  const cleanMaSV = maSV.trim();
  const studentGrades = grades.filter(
    (g) =>
      isOfficialFinalizedGrade(g) && g.maSV.trim().toLowerCase() === cleanMaSV.toLowerCase()
  );

  const cumulative = calculateCumulativeGpa(cleanMaSV, studentGrades);

  const yearIds = Array.from(
    new Set(studentGrades.map((g) => g.namHocId.trim()).filter(Boolean))
  ).sort();
  const academicYears = yearIds.map((yId) => calculateAcademicYearGpa(studentGrades, yId));

  const semesterIds = Array.from(
    new Set(studentGrades.map((g) => g.hocKyId.trim()).filter(Boolean))
  ).sort();
  const semesters = semesterIds.map((hkId) => calculateSemesterGpa(studentGrades, hkId));

  return {
    maSV: cleanMaSV,
    strategy: GPA_DEDUP_STRATEGY,
    cumulative,
    academicYears,
    semesters,
  };
}

// ============================================================================
// ADAPTERS (3NF GradeView <-> Legacy Diem & GpaSummary Backward Compatibility)
// ============================================================================

export function gradeViewToGpaInput(view: GradeView): GpaGradeInput | null {
  if (!view.maSV || !view.maMH || !view.hocKyId || !view.namHocId || !view.enrollmentStatus) {
    return null;
  }
  return {
    gradeId: view.id,
    enrollmentId: view.enrollmentId,
    maSV: view.maSV,
    maMH: view.maMH,
    tenMH: view.tenMH || view.maMH,
    soTinChi: view.soTinChi ?? 0,
    hocKyId: view.hocKyId,
    tenHocKy: view.tenHocKy || view.hocKyId,
    namHocId: view.namHocId,
    tenNamHoc: view.tenNamHoc || view.namHocId,
    enrollmentStatus: view.enrollmentStatus,
    registrationType: view.registrationType || 'REGULAR',
    attemptNumber: view.attemptNumber ?? 1,
    gradeStatus: view.gradeStatus,
    resultStatus: view.resultStatus,
    isDatn: view.isDatn,
    excludeFromGpa: view.excludeFromGpa,
    diemTongKet10: view.diemTongKet10,
    diemThang4: view.diemThang4,
    diemChu: view.diemChu,
    finalizedAt: view.finalizedAt,
  };
}

/**
 * Compatibility bridge allowing legacy `Diem` rows to be evaluated through the canonical
 * BEST_GRADE GPA engine without breaking existing gradeHelper.ts consumers.
 */
export function legacyDiemToGpaInput(
  d: Diem,
  attemptNumber: number = 1
): GpaGradeInput {
  const converted = convertCanonicalGradeScale(Number(d.diemTongKet10 || 0), false);
  const resultStatus =
    d.trangThai === 'PASSED' || d.trangThai === 'FAILED' ? d.trangThai : converted.resultStatus;

  return {
    gradeId: d.id,
    enrollmentId: `legacy_${d.id}`,
    maSV: d.maSV,
    maMH: d.maMH,
    tenMH: d.tenMH || d.maMH,
    soTinChi: d.soTinChi && d.soTinChi > 0 ? d.soTinChi : 3,
    hocKyId: d.hocKyId || d.hocKy || 'HK_LEGACY',
    tenHocKy: d.hocKy || d.hocKyId || 'HK_LEGACY',
    namHocId: d.namHocId || d.namHoc || 'NH_LEGACY',
    tenNamHoc: d.namHoc || d.namHocId || 'NH_LEGACY',
    enrollmentStatus: resultStatus === 'PASSED' ? 'COMPLETED' : 'FAILED',
    registrationType: attemptNumber > 1 ? 'RETAKE' : 'REGULAR',
    attemptNumber,
    gradeStatus: 'FINALIZED',
    resultStatus,
    isDatn: false,
    excludeFromGpa: false,
    diemTongKet10: converted.diemTongKet10,
    diemThang4: Number.isFinite(d.diemThang4) ? d.diemThang4 : converted.diemThang4,
    diemChu: (d.diemChu as GradeLetter) || converted.diemChu,
    finalizedAt: null,
  };
}

/**
 * Projects canonical CumulativeGpaResult into legacy `GpaSummary` shape for zero-breaking UI adoption.
 */
export function toLegacyGpaSummary(
  cumulative: CumulativeGpaResult,
  studentInfo?: { hoTen?: string; lop?: string }
): GpaSummary {
  return {
    maSV: cumulative.maSV,
    hoTen: studentInfo?.hoTen || 'Sinh viên',
    lop: studentInfo?.lop || '',
    tongTinChiTichLuy: cumulative.earnedCredits,
    diemTBTichLuyThang10: cumulative.gpa10,
    diemTBTichLuyThang4: cumulative.gpa4,
    xepLoaiHocLuc: cumulative.classification,
    soMonNoTinChi: cumulative.failedSubjects,
  };
}
