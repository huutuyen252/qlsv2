import {
  AcademicClassification,
  ANALYTICS_CANONICAL_SOURCE_TABLES,
  AnalyticsAccessScope,
  AnalyticsActorContext,
  AnalyticsCommonFilter,
  AnalyticsHealthSummary,
  AnalyticsMeta,
  AnalyticsPaginatedResult,
  AnalyticsPaginationQuery,
  AnalyticsRiskPolicyConfig,
  AnalyticsRiskTier,
  AnalyticsServiceResult,
  AnalyticsSortOrder,
  AttendanceRecordMetricInput,
  AttendanceRecordView,
  AttendanceSessionMetricInput,
  AttendanceSessionView,
  AttendanceWarningLevel,
  BottleneckCourseItem,
  COURSE_ANALYTICS_SORT_FIELDS,
  CourseAnalyticsSortField,
  CourseAnalyticsSummary,
  CourseSectionView,
  EnrollmentView,
  FACULTY_ANALYTICS_SORT_FIELDS,
  FacultyAnalyticsSortField,
  FacultyAnalyticsSummary,
  FacultyBenchmarkItem,
  GRADE_LETTER_GRADES,
  GradeLetter,
  GradeView,
  InstitutionAnalyticsSummary,
  MonHoc,
  RiskStudentSummary,
  SinhVien,
  StudentAnalyticsSummary,
  StudentCourseAnalyticsBreakdown,
} from '../types';
import {
  getAnalyticsPolicyEnvelope,
  getAnalyticsPolicyHash,
  getAnalyticsRiskPolicy,
  normalizeFacultyKey,
  resolveFacultyDisplayName,
} from '../config/analyticsPolicyConfig';
import {
  getAnalyticsCacheStats,
  getOrComputeAnalytics,
} from './analyticsCacheService';
import { getAllHocKy, getAllMonHoc, getAllSinhVien } from '../db/dbOperations';
import { listCourseSections } from '../db/courseSectionStore';
import { listEnrollments } from '../db/enrollmentStore';
import { listAttendanceRecords, listAttendanceSessions } from '../db/attendanceStore';
import { listGrades } from '../db/gradeStore';
import {
  CourseEnrollmentRiskEvidence,
  evaluateStudentRisk,
} from './riskDetectionEngine';
import {
  RiskSubScoresBreakdown,
} from '../types';
import { calculateEnrollmentAttendanceSummary, roundRate1 } from '../utils/attendanceEngine';
import { buildStudentGpaReport, gradeViewToGpaInput } from '../utils/gpaEngine';
import { getMajorForClass } from '../utils/classHelper';

// ============================================================================
// PHASE 3.7.1 — ANALYTICS PROJECTION & QUERY LAYER (STRICT READ-ONLY)
// ============================================================================

const SYSTEM_ANALYTICS_READ_ACTOR = Object.freeze({
  userId: 'system-analytics-projection',
  username: 'analytics-projection',
  role: 'ADMIN' as const,
  studentCode: null,
  ip: '127.0.0.1',
});

const WARNING_SEVERITY_ORDER: Readonly<Record<AttendanceWarningLevel, number>> = Object.freeze({
  NONE: 0,
  WARNING: 1,
  CRITICAL: 2,
  EXAM_BARRED: 3,
});

const ACTIVE_ENROLLMENT_STATUS_SET = new Set(['PENDING', 'ENROLLED']);
const OCCUPIED_ENROLLMENT_STATUS_SET = new Set(['ENROLLED', 'COMPLETED', 'FAILED']);

export interface CanonicalAnalyticsSnapshot {
  students: SinhVien[];
  studentByCode: Map<string, SinhVien>;
  monHocByCode: Map<string, MonHoc>;
  sections: CourseSectionView[];
  sectionById: Map<string, CourseSectionView>;
  enrollments: EnrollmentView[];
  enrollmentsBySectionId: Map<string, EnrollmentView[]>;
  enrollmentsByStudentCode: Map<string, EnrollmentView[]>;
  sessions: AttendanceSessionView[];
  sessionsBySectionId: Map<string, AttendanceSessionView[]>;
  records: AttendanceRecordView[];
  recordsByEnrollmentId: Map<string, AttendanceRecordView[]>;
  grades: GradeView[];
  gradeByEnrollmentId: Map<string, GradeView>;
  gradesByStudentCode: Map<string, GradeView[]>;
  hocKyOrderIndex: Map<string, number>;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function createEmptyLetterDistribution(): Record<GradeLetter, number> {
  const dist = {} as Record<GradeLetter, number>;
  for (const letter of GRADE_LETTER_GRADES) {
    dist[letter] = 0;
  }
  return dist;
}

function createEmptyClassificationDistribution(): Record<AcademicClassification, number> {
  return {
    'Xuất sắc': 0,
    'Giỏi': 0,
    'Khá': 0,
    'Trung bình Khá': 0,
    'Trung bình': 0,
    'Yếu': 0,
    'Kém': 0,
    'Chưa có điểm': 0,
  };
}

function normalizeCode(value: string | undefined | null): string {
  return (value || '').trim().toLowerCase();
}

function isStudentActiveStatus(status: string | undefined | null): boolean {
  const norm = (status || '').trim().toLowerCase();
  return !norm || norm === 'đang học' || norm === 'studying' || norm === 'active';
}

function isSessionOverdueOpen(
  session: AttendanceSessionView,
  policy: Readonly<AnalyticsRiskPolicyConfig>,
  nowMs: number
): boolean {
  if (session.sessionStatus !== 'OPEN') return false;
  const parsed = Date.parse(`${session.sessionDate}T23:59:59Z`);
  if (!Number.isFinite(parsed)) return false;
  const overdueMs = policy.sessionLockOverdueHours * 60 * 60 * 1000;
  return nowMs - parsed > overdueMs;
}

function hasGlobalAnalyticsAccess(actor: AnalyticsActorContext): boolean {
  if (actor.role === 'ADMIN') return true;
  return Boolean(
    actor.permissions?.canViewAcademicOfficeAnalytics ||
      actor.permissions?.canViewExecutiveAnalytics
  );
}

function hasFacultyAnalyticsAccess(actor: AnalyticsActorContext): boolean {
  if (hasGlobalAnalyticsAccess(actor)) return true;
  return Boolean(actor.permissions?.canViewFacultyAnalytics);
}

/**
 * Resolves the actor's strict authorization scope BEFORE any cache lookup or projection read.
 * Fail-closed: Faculty Manager without a valid normalized `user.faculty` is rejected with 403.
 */
export interface AnalyticsScopeResolution {
  ok: boolean;
  scope?: AnalyticsAccessScope;
  httpStatus?: number;
  code?: string;
  message?: string;
}

export function resolveAnalyticsAccessScope(
  actor: AnalyticsActorContext,
  requiredDomain: 'STUDENT' | 'COURSE' | 'FACULTY' | 'INSTITUTION' | 'HEALTH'
): AnalyticsScopeResolution {
  if (requiredDomain === 'HEALTH') {
    if (actor.role !== 'ADMIN') {
      return {
        ok: false,
        httpStatus: 403,
        code: 'FORBIDDEN_ANALYTICS_ADMIN_ONLY',
        message: 'Chỉ Quản trị viên (ADMIN) mới có quyền xem trạng thái hệ thống Analytics.',
      };
    }
    return {
      ok: true,
      scope: {
        scopeType: 'GLOBAL',
        scopeKey: 'global',
        canBypassCache: true,
      },
    };
  }

  if (requiredDomain === 'INSTITUTION') {
    if (!hasGlobalAnalyticsAccess(actor)) {
      return {
        ok: false,
        httpStatus: 403,
        code: 'FORBIDDEN_INSTITUTION_ANALYTICS',
        message: 'Tài khoản không có quyền xem phân tích cấp toàn trường.',
      };
    }
    return {
      ok: true,
      scope: {
        scopeType: 'GLOBAL',
        scopeKey: 'global',
        canBypassCache: actor.role === 'ADMIN',
      },
    };
  }

  if (requiredDomain === 'FACULTY') {
    if (hasGlobalAnalyticsAccess(actor)) {
      return {
        ok: true,
        scope: {
          scopeType: 'GLOBAL',
          scopeKey: 'global',
          canBypassCache: actor.role === 'ADMIN',
        },
      };
    }
    if (hasFacultyAnalyticsAccess(actor)) {
      const facultyKey = normalizeFacultyKey(actor.faculty);
      if (!facultyKey) {
        return {
          ok: false,
          httpStatus: 403,
          code: 'FACULTY_SCOPE_NOT_CONFIGURED',
          message: 'Tài khoản quản lý khoa chưa được gắn phạm vi khoa hợp lệ.',
        };
      }
      return {
        ok: true,
        scope: {
          scopeType: 'FACULTY',
          scopeKey: `faculty:${facultyKey}`,
          facultyKey,
          facultyName: resolveFacultyDisplayName(actor.faculty),
          canBypassCache: false,
        },
      };
    }
    return {
      ok: false,
      httpStatus: 403,
      code: 'FORBIDDEN_FACULTY_ANALYTICS',
      message: 'Tài khoản không có quyền xem phân tích cấp Khoa.',
    };
  }

  if (requiredDomain === 'COURSE') {
    if (hasGlobalAnalyticsAccess(actor)) {
      return {
        ok: true,
        scope: {
          scopeType: 'GLOBAL',
          scopeKey: 'global',
          canBypassCache: actor.role === 'ADMIN',
        },
      };
    }
    if (hasFacultyAnalyticsAccess(actor)) {
      const facultyKey = normalizeFacultyKey(actor.faculty);
      if (!facultyKey) {
        return {
          ok: false,
          httpStatus: 403,
          code: 'FACULTY_SCOPE_NOT_CONFIGURED',
          message: 'Tài khoản quản lý khoa chưa được gắn phạm vi khoa hợp lệ.',
        };
      }
      return {
        ok: true,
        scope: {
          scopeType: 'FACULTY',
          scopeKey: `faculty:${facultyKey}`,
          facultyKey,
          facultyName: resolveFacultyDisplayName(actor.faculty),
          lecturerId: actor.role === 'LECTURER' ? actor.userId : undefined,
          canBypassCache: false,
        },
      };
    }
    if (actor.role === 'LECTURER') {
      return {
        ok: true,
        scope: {
          scopeType: 'LECTURER',
          scopeKey: `lecturer:${actor.userId}`,
          lecturerId: actor.userId,
          canBypassCache: false,
        },
      };
    }
    return {
      ok: false,
      httpStatus: 403,
      code: 'FORBIDDEN_COURSE_ANALYTICS',
      message: 'Sinh viên không có quyền truy cập phân tích danh sách lớp học phần.',
    };
  }

  // requiredDomain === 'STUDENT'
  if (hasGlobalAnalyticsAccess(actor)) {
    return {
      ok: true,
      scope: {
        scopeType: 'GLOBAL',
        scopeKey: 'global',
        canBypassCache: actor.role === 'ADMIN',
      },
    };
  }
  if (hasFacultyAnalyticsAccess(actor)) {
    const facultyKey = normalizeFacultyKey(actor.faculty);
    if (!facultyKey) {
      return {
        ok: false,
        httpStatus: 403,
        code: 'FACULTY_SCOPE_NOT_CONFIGURED',
        message: 'Tài khoản quản lý khoa chưa được gắn phạm vi khoa hợp lệ.',
      };
    }
    return {
      ok: true,
      scope: {
        scopeType: 'FACULTY',
        scopeKey: `faculty:${facultyKey}`,
        facultyKey,
        facultyName: resolveFacultyDisplayName(actor.faculty),
        lecturerId: actor.role === 'LECTURER' ? actor.userId : undefined,
        canBypassCache: false,
      },
    };
  }
  if (actor.role === 'LECTURER') {
    return {
      ok: true,
      scope: {
        scopeType: 'LECTURER',
        scopeKey: `lecturer:${actor.userId}`,
        lecturerId: actor.userId,
        canBypassCache: false,
      },
    };
  }

  const ownCode = (actor.studentCode || actor.username || '').trim();
  if (!ownCode) {
    return {
      ok: false,
      httpStatus: 403,
      code: 'STUDENT_CODE_NOT_LINKED',
      message: 'Tài khoản sinh viên chưa được liên kết mã sinh viên.',
    };
  }
  return {
    ok: true,
    scope: {
      scopeType: 'STUDENT',
      scopeKey: `student:${ownCode.toLowerCase()}`,
      studentCode: ownCode,
      canBypassCache: false,
    },
  };
}

/**
 * Batch-loads canonical 3NF datasets in O(1) queries (Anti N+1).
 * Strictly read-only and NEVER touches legacy `diem_danh`.
 */
export async function loadCanonicalAnalyticsSnapshot(
  filter: Pick<AnalyticsCommonFilter, 'hocKyId' | 'namHocId'> = {}
): Promise<CanonicalAnalyticsSnapshot> {
  const [
    students,
    monHocList,
    hocKyList,
    sectionsRes,
    enrollmentsRes,
    sessionsRes,
    recordsRes,
    gradesRes,
  ] = await Promise.all([
    getAllSinhVien(),
    getAllMonHoc(),
    getAllHocKy(),
    listCourseSections(
      {
        hocKyId: filter.hocKyId || undefined,
        namHocId: filter.namHocId || undefined,
      },
      SYSTEM_ANALYTICS_READ_ACTOR
    ),
    listEnrollments(
      {
        hocKyId: filter.hocKyId || undefined,
        namHocId: filter.namHocId || undefined,
      },
      SYSTEM_ANALYTICS_READ_ACTOR
    ),
    listAttendanceSessions(
      {
        hocKyId: filter.hocKyId || undefined,
      },
      SYSTEM_ANALYTICS_READ_ACTOR
    ),
    listAttendanceRecords({}, SYSTEM_ANALYTICS_READ_ACTOR),
    listGrades({}, SYSTEM_ANALYTICS_READ_ACTOR),
  ]);

  const studentByCode = new Map<string, SinhVien>();
  for (const s of students) {
    if (s?.maSV) {
      studentByCode.set(normalizeCode(s.maSV), s);
    }
  }

  const monHocByCode = new Map<string, MonHoc>();
  for (const m of monHocList) {
    if (m?.maMH) {
      monHocByCode.set(normalizeCode(m.maMH), m);
    }
  }

  const hocKyOrderIndex = new Map<string, number>();
  hocKyList.forEach((hk: any, index: number) => {
    const id = String(hk?.hocKyID || hk?.id || '').trim();
    if (id) hocKyOrderIndex.set(id, index);
  });

  const sections = sectionsRes.success && sectionsRes.data ? sectionsRes.data : [];
  const sectionById = new Map<string, CourseSectionView>();
  for (const sec of sections) {
    sectionById.set(sec.id, sec);
  }

  const rawEnrollments = enrollmentsRes.success && enrollmentsRes.data ? enrollmentsRes.data : [];
  const enrollments =
    filter.hocKyId || filter.namHocId
      ? rawEnrollments.filter((e) => sectionById.has(e.courseSectionId))
      : rawEnrollments;

  const enrollmentsBySectionId = new Map<string, EnrollmentView[]>();
  const enrollmentsByStudentCode = new Map<string, EnrollmentView[]>();
  const allowedEnrollmentIds = new Set<string>();
  for (const enr of enrollments) {
    allowedEnrollmentIds.add(enr.id);
    const secList = enrollmentsBySectionId.get(enr.courseSectionId) || [];
    secList.push(enr);
    enrollmentsBySectionId.set(enr.courseSectionId, secList);

    const sKey = normalizeCode(enr.maSV);
    const stuList = enrollmentsByStudentCode.get(sKey) || [];
    stuList.push(enr);
    enrollmentsByStudentCode.set(sKey, stuList);
  }

  const rawSessions = sessionsRes.success && sessionsRes.data ? sessionsRes.data : [];
  const sessions =
    filter.hocKyId || filter.namHocId
      ? rawSessions.filter((s) => sectionById.has(s.courseSectionId))
      : rawSessions;

  const sessionsBySectionId = new Map<string, AttendanceSessionView[]>();
  for (const sess of sessions) {
    const list = sessionsBySectionId.get(sess.courseSectionId) || [];
    list.push(sess);
    sessionsBySectionId.set(sess.courseSectionId, list);
  }

  const rawRecords = recordsRes.success && recordsRes.data ? recordsRes.data : [];
  const records =
    filter.hocKyId || filter.namHocId
      ? rawRecords.filter((r) => allowedEnrollmentIds.has(r.enrollmentId))
      : rawRecords;

  const recordsByEnrollmentId = new Map<string, AttendanceRecordView[]>();
  for (const rec of records) {
    const list = recordsByEnrollmentId.get(rec.enrollmentId) || [];
    list.push(rec);
    recordsByEnrollmentId.set(rec.enrollmentId, list);
  }

  // Keep ALL grades in snapshot so cumulative GPA & previous semester delta remain accurate
  const grades = gradesRes.success && gradesRes.data ? gradesRes.data : [];
  const gradeByEnrollmentId = new Map<string, GradeView>();
  const gradesByStudentCode = new Map<string, GradeView[]>();
  for (const g of grades) {
    gradeByEnrollmentId.set(g.enrollmentId, g);
    if (g.maSV) {
      const key = normalizeCode(g.maSV);
      const list = gradesByStudentCode.get(key) || [];
      list.push(g);
      gradesByStudentCode.set(key, list);
    }
  }

  return {
    students,
    studentByCode,
    monHocByCode,
    sections,
    sectionById,
    enrollments,
    enrollmentsBySectionId,
    enrollmentsByStudentCode,
    sessions,
    sessionsBySectionId,
    records,
    recordsByEnrollmentId,
    grades,
    gradeByEnrollmentId,
    gradesByStudentCode,
    hocKyOrderIndex,
  };
}

export function resolveSectionFaculty(
  section: CourseSectionView,
  snapshot: CanonicalAnalyticsSnapshot
): { facultyKey: string; facultyName: string } {
  const monHoc = snapshot.monHocByCode.get(normalizeCode(section.maMH));
  if (monHoc?.khoa) {
    const key = normalizeFacultyKey(monHoc.khoa);
    if (key) {
      return { facultyKey: key, facultyName: resolveFacultyDisplayName(monHoc.khoa) };
    }
  }

  const sectionEnrollments = snapshot.enrollmentsBySectionId.get(section.id) || [];
  for (const enr of sectionEnrollments) {
    const stu = snapshot.studentByCode.get(normalizeCode(enr.maSV));
    if (stu) {
      const key = normalizeFacultyKey(stu.khoa, stu.lop);
      if (key) {
        return { facultyKey: key, facultyName: resolveFacultyDisplayName(stu.khoa, stu.lop) };
      }
    }
  }

  const fromClassKey = normalizeFacultyKey(undefined, section.tenLop || undefined);
  return {
    facultyKey: fromClassKey || 'chua_phan_khoa',
    facultyName: resolveFacultyDisplayName(undefined, section.tenLop || undefined),
  };
}

function toSessionMetricInputs(sessions: AttendanceSessionView[]): AttendanceSessionMetricInput[] {
  return sessions.map((s) => ({
    sessionId: s.id,
    courseSectionId: s.courseSectionId,
    sessionDate: s.sessionDate,
    sessionNumber: s.sessionNumber,
    periodsCount: s.periodsCount,
    sessionStatus: s.sessionStatus,
  }));
}

function toRecordMetricInputs(records: AttendanceRecordView[]): AttendanceRecordMetricInput[] {
  return records.map((r) => ({
    recordId: r.id,
    sessionId: r.sessionId,
    enrollmentId: r.enrollmentId,
    attendanceStatus: r.attendanceStatus,
    missedPeriods: r.missedPeriods,
    lateMinutes: r.lateMinutes,
  }));
}

function computeConsecutiveAbsenceDetails(
  sectionSessions: AttendanceSessionView[],
  enrollmentRecords: AttendanceRecordView[]
): {
  maxStreak: number;
  streakSessionIds: string[];
  streakRecordIds: string[];
  streakDates: string[];
} {
  const recordBySessionId = new Map<string, AttendanceRecordView>();
  for (const r of enrollmentRecords) {
    recordBySessionId.set(r.sessionId, r);
  }
  const ordered = [...sectionSessions]
    .filter((s) => s.sessionStatus !== 'CANCELLED')
    .sort((a, b) => a.sessionDate.localeCompare(b.sessionDate) || a.sessionNumber - b.sessionNumber);

  let maxStreak = 0;
  let bestSessionIds: string[] = [];
  let bestRecordIds: string[] = [];
  let bestDates: string[] = [];

  let currentStreak = 0;
  let curSessionIds: string[] = [];
  let curRecordIds: string[] = [];
  let curDates: string[] = [];

  for (const s of ordered) {
    const rec = recordBySessionId.get(s.id);
    if (!rec) continue;
    if (rec.attendanceStatus === 'ABSENT') {
      currentStreak += 1;
      curSessionIds.push(s.id);
      curRecordIds.push(rec.id);
      curDates.push(s.sessionDate);
      if (currentStreak > maxStreak) {
        maxStreak = currentStreak;
        bestSessionIds = [...curSessionIds];
        bestRecordIds = [...curRecordIds];
        bestDates = [...curDates];
      }
    } else {
      currentStreak = 0;
      curSessionIds = [];
      curRecordIds = [];
      curDates = [];
    }
  }
  return {
    maxStreak,
    streakSessionIds: bestSessionIds,
    streakRecordIds: bestRecordIds,
    streakDates: bestDates,
  };
}

export function computeDataCoveragePct(
  sessions: AttendanceSessionView[],
  enrollments: EnrollmentView[],
  grades: GradeView[]
): number {
  const nonCancelledSessions = sessions.filter((s) => s.sessionStatus !== 'CANCELLED');
  const lockedSessions = nonCancelledSessions.filter((s) => s.sessionStatus === 'LOCKED');
  const sessionCoverage =
    nonCancelledSessions.length > 0
      ? (lockedSessions.length / nonCancelledSessions.length) * 100
      : 100;

  const eligibleEnrollments = enrollments.filter((e) =>
    OCCUPIED_ENROLLMENT_STATUS_SET.has(e.enrollmentStatus)
  );
  const finalizedCount = grades.filter((g) => g.gradeStatus === 'FINALIZED').length;
  const gradeCoverage =
    eligibleEnrollments.length > 0
      ? Math.min(100, (finalizedCount / eligibleEnrollments.length) * 100)
      : 100;

  return roundRate1((sessionCoverage + gradeCoverage) / 2);
}

export function buildAnalyticsMeta(params: {
  policy: Readonly<AnalyticsRiskPolicyConfig>;
  hocKyId?: string;
  namHocId?: string;
  scopeType: AnalyticsAccessScope['scopeType'];
  dataCoveragePct: number;
}): AnalyticsMeta {
  return {
    policyVersion: params.policy.version,
    policyHash: getAnalyticsPolicyHash(),
    computedAt: new Date().toISOString(),
    hocKyId: params.hocKyId?.trim() || null,
    namHocId: params.namHocId?.trim() || null,
    scopeType: params.scopeType,
    dataCoveragePct: params.dataCoveragePct,
    sourceTables: ANALYTICS_CANONICAL_SOURCE_TABLES,
  };
}

export function projectStudentSummaryFromSnapshot(params: {
  student: SinhVien;
  snapshot: CanonicalAnalyticsSnapshot;
  filter: AnalyticsCommonFilter;
  scopeType: AnalyticsAccessScope['scopeType'];
  policy: Readonly<AnalyticsRiskPolicyConfig>;
}): {
  summary: StudentAnalyticsSummary;
  risk: RiskStudentSummary;
  subScores: RiskSubScoresBreakdown;
} {
  const { student, snapshot, filter, scopeType, policy } = params;
  const sKey = normalizeCode(student.maSV);
  const studentEnrollments = snapshot.enrollmentsByStudentCode.get(sKey) || [];

  const facultyKey = normalizeFacultyKey(student.khoa, student.lop) || 'chua_phan_khoa';
  const facultyName = resolveFacultyDisplayName(student.khoa, student.lop);

  let activeSectionsCount = 0;
  let completedSectionsCount = 0;
  let withdrawnSectionsCount = 0;
  let retakeSectionsCount = 0;
  let registeredCredits = 0;
  let passedCredits = 0;

  let totalPlannedPeriods = 0;
  let totalHeldPeriods = 0;
  let totalMissedPeriods = 0;
  let excusedMissedPeriods = 0;
  let unexcusedMissedPeriods = 0;
  let lateCount = 0;

  let warningSectionsCount = 0;
  let criticalSectionsCount = 0;
  let examBarredSectionsCount = 0;
  let highestAttendanceWarningLevel: AttendanceWarningLevel = 'NONE';
  let minAbsenceBufferPeriods: number | null = null;
  let consecutiveAbsencesMax = 0;
  let inactivityMaxLockedSessions = 0;
  let maxRetakeAttempt = 1;

  const breakdown: StudentCourseAnalyticsBreakdown[] = [];
  const relevantSessions: AttendanceSessionView[] = [];
  const relevantGrades: GradeView[] = [];
  const courseEvidenceByEnrollmentId = new Map<string, CourseEnrollmentRiskEvidence>();
  const retakeEnrollmentIds: string[] = [];

  // Track daily attendance across all active enrollments for observed multi-course absence days
  const dailyAttendanceTracker = new Map<
    string,
    { hasPresentOrLate: boolean; absentRecordIds: string[]; absentSessionIds: string[] }
  >();

  for (const enr of studentEnrollments) {
    const section = snapshot.sectionById.get(enr.courseSectionId);
    const monHoc = snapshot.monHocByCode.get(normalizeCode(enr.maMH || section?.maMH));
    const soTinChi = Number(enr.soTinChi ?? section?.soTinChi ?? monHoc?.soTinChi ?? 0);

    if (ACTIVE_ENROLLMENT_STATUS_SET.has(enr.enrollmentStatus)) activeSectionsCount += 1;
    if (enr.enrollmentStatus === 'COMPLETED') completedSectionsCount += 1;
    if (enr.enrollmentStatus === 'DROPPED' || enr.enrollmentStatus === 'REJECTED') {
      withdrawnSectionsCount += 1;
    }
    if (enr.attemptNumber > 1 || enr.registrationType === 'RETAKE') {
      retakeSectionsCount += 1;
      retakeEnrollmentIds.push(enr.id);
    }
    if (enr.attemptNumber > maxRetakeAttempt) {
      maxRetakeAttempt = enr.attemptNumber;
    }
    if (OCCUPIED_ENROLLMENT_STATUS_SET.has(enr.enrollmentStatus)) {
      registeredCredits += soTinChi;
    }

    const sectionSessions = snapshot.sessionsBySectionId.get(enr.courseSectionId) || [];
    relevantSessions.push(...sectionSessions);
    const enrollmentRecords = snapshot.recordsByEnrollmentId.get(enr.id) || [];

    const sessionById = new Map<string, AttendanceSessionView>();
    for (const s of sectionSessions) {
      sessionById.set(s.id, s);
    }

    const absentRecordIds: string[] = [];
    const unexcusedRecordIds: string[] = [];
    for (const rec of enrollmentRecords) {
      if (rec.attendanceStatus === 'ABSENT' || rec.attendanceStatus === 'EXCUSED') {
        absentRecordIds.push(rec.id);
      }
      if (rec.attendanceStatus === 'ABSENT') {
        unexcusedRecordIds.push(rec.id);
      }
      const sess = sessionById.get(rec.sessionId);
      if (sess && sess.sessionStatus !== 'CANCELLED' && sess.sessionDate) {
        const dayEntry = dailyAttendanceTracker.get(sess.sessionDate) || {
          hasPresentOrLate: false,
          absentRecordIds: [],
          absentSessionIds: [],
        };
        if (rec.attendanceStatus === 'PRESENT' || rec.attendanceStatus === 'LATE') {
          dayEntry.hasPresentOrLate = true;
        } else if (rec.attendanceStatus === 'ABSENT') {
          dayEntry.absentRecordIds.push(rec.id);
          dayEntry.absentSessionIds.push(sess.id);
        }
        dailyAttendanceTracker.set(sess.sessionDate, dayEntry);
      }
    }

    const attSummary = calculateEnrollmentAttendanceSummary(
      {
        enrollmentId: enr.id,
        courseSectionId: enr.courseSectionId,
        sectionCode: enr.sectionCode || section?.sectionCode,
        maSV: enr.maSV,
        hoTenSV: student.hoTen,
        lopSV: student.lop,
        enrollmentStatus: enr.enrollmentStatus,
        registrationType: enr.registrationType,
        attemptNumber: enr.attemptNumber,
        maMH: enr.maMH || section?.maMH || '',
        tenMH: enr.tenMH || section?.tenMH || monHoc?.tenMH || '',
        soTinChi,
        hocKyId: enr.hocKyId || section?.hocKyId || '',
        tenHocKy: enr.tenHocKy || section?.tenHocKy,
        namHocId: enr.namHocId || section?.namHocId || '',
        tenNamHoc: enr.tenNamHoc || section?.tenNamHoc,
      },
      toSessionMetricInputs(sectionSessions),
      toRecordMetricInputs(enrollmentRecords),
      policy.attendancePolicy
    );

    const maxAllowedMissed = Math.floor(
      (attSummary.curriculumDenominator * policy.attendancePolicy.examBarredCurriculumPct) / 100
    );
    const absenceBufferPeriods = Math.max(0, maxAllowedMissed - attSummary.totalMissedPeriods);
    const attendanceRatePct =
      attSummary.curriculumDenominator > 0
        ? roundRate1(Math.max(0, 100 - attSummary.absenceRateCurriculum))
        : 100;

    totalPlannedPeriods += attSummary.curriculumDenominator;
    totalHeldPeriods += attSummary.totalHeldPeriods;
    totalMissedPeriods += attSummary.totalMissedPeriods;
    excusedMissedPeriods += attSummary.excusedMissedPeriods;
    unexcusedMissedPeriods += attSummary.unexcusedMissedPeriods;
    lateCount += attSummary.lateCount;

    if (attSummary.warningLevel === 'WARNING') warningSectionsCount += 1;
    if (attSummary.warningLevel === 'CRITICAL') criticalSectionsCount += 1;
    if (attSummary.warningLevel === 'EXAM_BARRED') examBarredSectionsCount += 1;
    if (
      WARNING_SEVERITY_ORDER[attSummary.warningLevel] >
      WARNING_SEVERITY_ORDER[highestAttendanceWarningLevel]
    ) {
      highestAttendanceWarningLevel = attSummary.warningLevel;
    }

    if (
      OCCUPIED_ENROLLMENT_STATUS_SET.has(enr.enrollmentStatus) &&
      (minAbsenceBufferPeriods === null || absenceBufferPeriods < minAbsenceBufferPeriods)
    ) {
      minAbsenceBufferPeriods = absenceBufferPeriods;
    }

    const streakDetails = computeConsecutiveAbsenceDetails(sectionSessions, enrollmentRecords);
    if (streakDetails.maxStreak > consecutiveAbsencesMax) {
      consecutiveAbsencesMax = streakDetails.maxStreak;
    }

    const lockedSessionIds = sectionSessions
      .filter((s) => s.sessionStatus === 'LOCKED')
      .map((s) => s.id);
    const isInactiveAcrossLockedSessions =
      enr.enrollmentStatus === 'ENROLLED' &&
      lockedSessionIds.length > 0 &&
      attSummary.presentCount === 0 &&
      attSummary.lateCount === 0;
    if (isInactiveAcrossLockedSessions && lockedSessionIds.length > inactivityMaxLockedSessions) {
      inactivityMaxLockedSessions = lockedSessionIds.length;
    }

    const grade = snapshot.gradeByEnrollmentId.get(enr.id) || null;
    if (grade) {
      relevantGrades.push(grade);
      if (grade.gradeStatus === 'FINALIZED' && grade.resultStatus === 'PASSED') {
        passedCredits += soTinChi;
      }
    }

    const sectionCode = enr.sectionCode || section?.sectionCode || '';
    const tenMH = enr.tenMH || section?.tenMH || monHoc?.tenMH || '';

    courseEvidenceByEnrollmentId.set(enr.id, {
      enrollmentId: enr.id,
      courseSectionId: enr.courseSectionId,
      sectionCode,
      tenMH,
      attemptNumber: enr.attemptNumber,
      absentRecordIds,
      unexcusedRecordIds,
      lockedSessionIds,
      streakCount: streakDetails.maxStreak,
      streakSessionIds: streakDetails.streakSessionIds,
      streakRecordIds: streakDetails.streakRecordIds,
      streakDates: streakDetails.streakDates,
      isInactiveAcrossLockedSessions,
      gradeId: grade ? grade.id : null,
    });

    breakdown.push({
      enrollmentId: enr.id,
      courseSectionId: enr.courseSectionId,
      sectionCode,
      maMH: enr.maMH || section?.maMH || '',
      tenMH,
      soTinChi,
      hocKyId: enr.hocKyId || section?.hocKyId || '',
      namHocId: enr.namHocId || section?.namHocId || '',
      enrollmentStatus: enr.enrollmentStatus,
      attemptNumber: enr.attemptNumber,
      attendanceRatePct,
      plannedPeriods: attSummary.curriculumDenominator,
      heldPeriods: attSummary.totalHeldPeriods,
      missedPeriods: attSummary.totalMissedPeriods,
      excusedMissedPeriods: attSummary.excusedMissedPeriods,
      unexcusedMissedPeriods: attSummary.unexcusedMissedPeriods,
      lateCount: attSummary.lateCount,
      absenceBufferPeriods,
      warningLevel: attSummary.warningLevel,
      gradeStatus: grade ? grade.gradeStatus : null,
      totalScore10: grade && grade.gradeStatus === 'FINALIZED' ? grade.diemTongKet10 : null,
      letterGrade: grade && grade.gradeStatus === 'FINALIZED' ? grade.diemChu : null,
      resultStatus: grade && grade.gradeStatus === 'FINALIZED' ? grade.resultStatus : null,
    });
  }

  const allCoursesAbsentDates: string[] = [];
  const allCoursesAbsentRecordIds: string[] = [];
  const allCoursesAbsentSessionIds: string[] = [];
  for (const [dateStr, entry] of dailyAttendanceTracker.entries()) {
    if (!entry.hasPresentOrLate && entry.absentRecordIds.length > 0) {
      allCoursesAbsentDates.push(dateStr);
      allCoursesAbsentRecordIds.push(...entry.absentRecordIds);
      allCoursesAbsentSessionIds.push(...entry.absentSessionIds);
    }
  }

  // Canonical GPA via gpaEngine (ONLY FINALIZED grades)
  const allStudentGrades = snapshot.gradesByStudentCode.get(sKey) || [];
  const gpaInputs = allStudentGrades
    .map((g) => gradeViewToGpaInput(g))
    .filter((item): item is NonNullable<typeof item> => item !== null);
  const gpaReport = buildStudentGpaReport(student.maSV, gpaInputs);

  const sortedSemesters = [...gpaReport.semesters].sort((a, b) => {
    const idxA = snapshot.hocKyOrderIndex.get(a.hocKyId) ?? 0;
    const idxB = snapshot.hocKyOrderIndex.get(b.hocKyId) ?? 0;
    if (idxA !== idxB) return idxA - idxB;
    return a.hocKyId.localeCompare(b.hocKyId);
  });

  let activeSemesterGpa = null as (typeof sortedSemesters)[number] | null;
  let previousSemesterGpa = null as (typeof sortedSemesters)[number] | null;

  if (filter.hocKyId) {
    const idx = sortedSemesters.findIndex((s) => s.hocKyId === filter.hocKyId);
    if (idx !== -1) {
      activeSemesterGpa = sortedSemesters[idx];
      previousSemesterGpa = idx > 0 ? sortedSemesters[idx - 1] : null;
    }
  } else if (sortedSemesters.length > 0) {
    activeSemesterGpa = sortedSemesters[sortedSemesters.length - 1];
    previousSemesterGpa =
      sortedSemesters.length > 1 ? sortedSemesters[sortedSemesters.length - 2] : null;
  }

  const semesterGpa4 = activeSemesterGpa ? activeSemesterGpa.gpa4 : null;
  const semesterGpa10 = activeSemesterGpa ? activeSemesterGpa.gpa10 : null;
  const previousSemesterGpa4 = previousSemesterGpa ? previousSemesterGpa.gpa4 : null;
  const gpaDelta4 =
    semesterGpa4 !== null && previousSemesterGpa4 !== null
      ? round2(semesterGpa4 - previousSemesterGpa4)
      : null;

  const gpaContributingGradeIds: string[] = [];
  if (activeSemesterGpa) {
    for (const g of activeSemesterGpa.grades) {
      gpaContributingGradeIds.push(g.gradeId);
    }
  }
  if (previousSemesterGpa) {
    for (const g of previousSemesterGpa.grades) {
      gpaContributingGradeIds.push(g.gradeId);
    }
  }

  const hasCumulativeGrades = gpaReport.cumulative.totalUniqueSubjects > 0;
  const cumulativeGpa4 = hasCumulativeGrades ? gpaReport.cumulative.gpa4 : null;
  const cumulativeGpa10 = hasCumulativeGrades ? gpaReport.cumulative.gpa10 : null;
  const academicClassification: AcademicClassification = hasCumulativeGrades
    ? gpaReport.cumulative.classification
    : 'Chưa có điểm';

  const finalizedGradesCount = relevantGrades.filter((g) => g.gradeStatus === 'FINALIZED').length;
  const failedGrades = relevantGrades.filter(
    (g) => g.gradeStatus === 'FINALIZED' && g.resultStatus === 'FAILED'
  );
  const failedGradesCount = failedGrades.length;
  const failedGradeIds = failedGrades.map((g) => g.id);
  const failedEnrollmentIds = failedGrades.map((g) => g.enrollmentId);

  const overallAttendanceRatePct =
    totalPlannedPeriods > 0
      ? roundRate1(Math.max(0, 100 - (totalMissedPeriods / totalPlannedPeriods) * 100))
      : 100;

  const { summary: risk, subScores } = evaluateStudentRisk({
    student,
    breakdown,
    courseEvidenceByEnrollmentId,
    consecutiveAbsencesMax,
    allCoursesAbsentDates,
    allCoursesAbsentRecordIds,
    allCoursesAbsentSessionIds,
    inactivityMaxLockedSessions,
    semesterGpa4,
    previousSemesterGpa4,
    gpaDelta4,
    cumulativeGpa4,
    gpaContributingGradeIds,
    failedGradesCount,
    failedGradeIds,
    failedEnrollmentIds,
    maxRetakeAttempt,
    retakeEnrollmentIds,
    policy,
  });

  const dataCoveragePct = computeDataCoveragePct(
    relevantSessions,
    studentEnrollments,
    relevantGrades
  );

  const summary: StudentAnalyticsSummary = {
    maSV: student.maSV,
    hoTen: student.hoTen,
    lop: student.lop,
    khoa: facultyName,
    facultyKey,
    nganh: getMajorForClass(student.lop) || facultyName,
    trangThai: student.trangThai,
    enrolledSectionsCount: studentEnrollments.length,
    activeSectionsCount,
    completedSectionsCount,
    withdrawnSectionsCount,
    retakeSectionsCount,
    registeredCredits,
    passedCredits,
    overallAttendanceRatePct,
    totalPlannedPeriods,
    totalHeldPeriods,
    totalMissedPeriods,
    excusedMissedPeriods,
    unexcusedMissedPeriods,
    lateCount,
    minAbsenceBufferPeriods,
    highestAttendanceWarningLevel,
    warningSectionsCount,
    criticalSectionsCount,
    examBarredSectionsCount,
    semesterGpa4,
    semesterGpa10,
    previousSemesterGpa4,
    gpaDelta4,
    cumulativeGpa4,
    cumulativeGpa10,
    academicClassification,
    finalizedGradesCount,
    failedGradesCount,
    courseBreakdown: breakdown,
    riskTier: risk.riskTier,
    riskScore: risk.riskScore,
    triggeredRuleIds: Array.from(new Set(risk.indicators.map((i) => i.ruleId))),
    meta: buildAnalyticsMeta({
      policy,
      hocKyId: filter.hocKyId,
      namHocId: filter.namHocId,
      scopeType,
      dataCoveragePct,
    }),
  };

  return { summary, risk, subScores };
}

export function projectCourseSummaryFromSnapshot(params: {
  section: CourseSectionView;
  snapshot: CanonicalAnalyticsSnapshot;
  filter: AnalyticsCommonFilter;
  scopeType: AnalyticsAccessScope['scopeType'];
  policy: Readonly<AnalyticsRiskPolicyConfig>;
  nowMs: number;
}): CourseAnalyticsSummary {
  const { section, snapshot, filter, scopeType, policy, nowMs } = params;
  const { facultyKey, facultyName } = resolveSectionFaculty(section, snapshot);
  const monHoc = snapshot.monHocByCode.get(normalizeCode(section.maMH));
  const soTinChi = Number(section.soTinChi ?? monHoc?.soTinChi ?? 0);

  const sectionEnrollments = snapshot.enrollmentsBySectionId.get(section.id) || [];
  const sectionSessions = snapshot.sessionsBySectionId.get(section.id) || [];

  const enrolledCount = sectionEnrollments.filter((e) =>
    OCCUPIED_ENROLLMENT_STATUS_SET.has(e.enrollmentStatus)
  ).length;
  const activeEnrollmentsCount = sectionEnrollments.filter((e) =>
    ACTIVE_ENROLLMENT_STATUS_SET.has(e.enrollmentStatus)
  ).length;
  const withdrawnCount = sectionEnrollments.filter(
    (e) => e.enrollmentStatus === 'DROPPED' || e.enrollmentStatus === 'REJECTED'
  ).length;
  const retakeCount = sectionEnrollments.filter(
    (e) => e.attemptNumber > 1 || e.registrationType === 'RETAKE'
  ).length;

  const fillRatePct =
    section.maxCapacity > 0 ? roundRate1((enrolledCount / section.maxCapacity) * 100) : 0;
  const retakeRatePct =
    sectionEnrollments.length > 0
      ? roundRate1((retakeCount / sectionEnrollments.length) * 100)
      : 0;

  const totalSessions = sectionSessions.length;
  const lockedSessions = sectionSessions.filter((s) => s.sessionStatus === 'LOCKED').length;
  const openSessions = sectionSessions.filter((s) => s.sessionStatus === 'OPEN').length;
  const cancelledSessions = sectionSessions.filter((s) => s.sessionStatus === 'CANCELLED').length;
  const overdueOpenSessions = sectionSessions.filter((s) =>
    isSessionOverdueOpen(s, policy, nowMs)
  ).length;

  const pastNonCancelledCount = lockedSessions + overdueOpenSessions;
  const sessionLockCompliancePct =
    pastNonCancelledCount > 0 ? roundRate1((lockedSessions / pastNonCancelledCount) * 100) : 100;

  const sessionMetricInputs = toSessionMetricInputs(sectionSessions);
  let warningStudentsCount = 0;
  let criticalStudentsCount = 0;
  let examBarredStudentsCount = 0;
  let attendanceRateSum = 0;
  let attendanceStudentDenominator = 0;

  let draftGradesCount = 0;
  let submittedGradesCount = 0;
  let finalizedGradesCount = 0;
  let passedFinalizedCount = 0;
  let failedFinalizedCount = 0;
  const finalizedScores10: number[] = [];
  const letterDistribution = createEmptyLetterDistribution();
  const sectionGrades: GradeView[] = [];

  for (const enr of sectionEnrollments) {
    if (OCCUPIED_ENROLLMENT_STATUS_SET.has(enr.enrollmentStatus)) {
      const enrRecords = snapshot.recordsByEnrollmentId.get(enr.id) || [];
      const attSummary = calculateEnrollmentAttendanceSummary(
        {
          enrollmentId: enr.id,
          courseSectionId: section.id,
          sectionCode: section.sectionCode,
          maSV: enr.maSV,
          enrollmentStatus: enr.enrollmentStatus,
          registrationType: enr.registrationType,
          attemptNumber: enr.attemptNumber,
          maMH: section.maMH,
          tenMH: section.tenMH || monHoc?.tenMH || '',
          soTinChi,
          hocKyId: section.hocKyId,
          namHocId: section.namHocId || '',
        },
        sessionMetricInputs,
        toRecordMetricInputs(enrRecords),
        policy.attendancePolicy
      );

      if (attSummary.warningLevel === 'WARNING') warningStudentsCount += 1;
      if (attSummary.warningLevel === 'CRITICAL') criticalStudentsCount += 1;
      if (attSummary.warningLevel === 'EXAM_BARRED') examBarredStudentsCount += 1;

      const attRate =
        attSummary.curriculumDenominator > 0
          ? Math.max(0, 100 - attSummary.absenceRateCurriculum)
          : 100;
      attendanceRateSum += attRate;
      attendanceStudentDenominator += 1;
    }

    const grade = snapshot.gradeByEnrollmentId.get(enr.id);
    if (grade) {
      sectionGrades.push(grade);
      if (grade.gradeStatus === 'DRAFT') draftGradesCount += 1;
      if (grade.gradeStatus === 'SUBMITTED') submittedGradesCount += 1;
      if (grade.gradeStatus === 'FINALIZED') {
        finalizedGradesCount += 1;
        if (grade.resultStatus === 'PASSED') passedFinalizedCount += 1;
        if (grade.resultStatus === 'FAILED') failedFinalizedCount += 1;
        if (grade.diemTongKet10 !== null && Number.isFinite(grade.diemTongKet10)) {
          finalizedScores10.push(grade.diemTongKet10);
        }
        if (grade.diemChu && letterDistribution[grade.diemChu] !== undefined) {
          letterDistribution[grade.diemChu] += 1;
        }
      }
    }
  }

  const averageAttendanceRatePct =
    attendanceStudentDenominator > 0
      ? roundRate1(attendanceRateSum / attendanceStudentDenominator)
      : 100;
  const examBarredRatePct =
    enrolledCount > 0 ? roundRate1((examBarredStudentsCount / enrolledCount) * 100) : 0;
  const gradeCompletionPct =
    enrolledCount > 0
      ? roundRate1(Math.min(100, ((submittedGradesCount + finalizedGradesCount) / enrolledCount) * 100))
      : 0;

  let averageScore10: number | null = null;
  let scoreStdDev10: number | null = null;
  if (finalizedScores10.length > 0) {
    const mean =
      finalizedScores10.reduce((sum, v) => sum + v, 0) / finalizedScores10.length;
    averageScore10 = round2(mean);
    const variance =
      finalizedScores10.reduce((sum, v) => sum + (v - mean) ** 2, 0) /
      finalizedScores10.length;
    scoreStdDev10 = round2(Math.sqrt(variance));
  }

  const passRatePct =
    finalizedGradesCount > 0
      ? roundRate1((passedFinalizedCount / finalizedGradesCount) * 100)
      : null;

  const dfwDenominator = sectionEnrollments.length;
  const dfwRatePct =
    dfwDenominator > 0 && (finalizedGradesCount > 0 || withdrawnCount > 0)
      ? roundRate1(((failedFinalizedCount + withdrawnCount) / dfwDenominator) * 100)
      : null;

  const dataCoveragePct = computeDataCoveragePct(
    sectionSessions,
    sectionEnrollments,
    sectionGrades
  );

  return {
    courseSectionId: section.id,
    sectionCode: section.sectionCode,
    sectionName: section.sectionName || section.tenMH || section.sectionCode,
    maMH: section.maMH,
    tenMH: section.tenMH || monHoc?.tenMH || section.maMH,
    soTinChi,
    hocKyId: section.hocKyId,
    namHocId: section.namHocId || '',
    khoa: facultyName,
    facultyKey,
    lecturerId: section.lecturerId,
    lecturerName: section.lecturerName || null,
    status: section.status,
    maxCapacity: section.maxCapacity,
    minCapacity: section.minCapacity,
    enrolledCount,
    activeEnrollmentsCount,
    withdrawnCount,
    retakeCount,
    fillRatePct,
    retakeRatePct,
    totalSessions,
    lockedSessions,
    openSessions,
    overdueOpenSessions,
    cancelledSessions,
    sessionLockCompliancePct,
    averageAttendanceRatePct,
    warningStudentsCount,
    criticalStudentsCount,
    examBarredStudentsCount,
    examBarredRatePct,
    draftGradesCount,
    submittedGradesCount,
    finalizedGradesCount,
    gradeCompletionPct,
    averageScore10,
    scoreStdDev10,
    passRatePct,
    dfwRatePct,
    letterDistribution,
    meta: buildAnalyticsMeta({
      policy,
      hocKyId: filter.hocKyId || section.hocKyId,
      namHocId: filter.namHocId || section.namHocId,
      scopeType,
      dataCoveragePct,
    }),
  };
}

function computeHealthScore(params: {
  attendancePct: number;
  passRatePct: number | null;
  avgGpa4: number | null;
  retentionRatePct: number | null;
  policy: Readonly<AnalyticsRiskPolicyConfig>;
}): number {
  const { policy } = params;
  const attScore = Math.max(0, Math.min(100, params.attendancePct));
  const passScore = params.passRatePct !== null ? Math.max(0, Math.min(100, params.passRatePct)) : attScore;
  const gpaScore =
    params.avgGpa4 !== null ? Math.max(0, Math.min(100, (params.avgGpa4 / 4.0) * 100)) : passScore;
  const retentionScore =
    params.retentionRatePct !== null
      ? Math.max(0, Math.min(100, params.retentionRatePct))
      : attScore;

  return roundRate1(
    attScore * policy.healthWeights.healthAttendanceWeight +
      passScore * policy.healthWeights.healthPassRateWeight +
      gpaScore * policy.healthWeights.healthGpaWeight +
      retentionScore * policy.healthWeights.healthRetentionWeight
  );
}

function projectAllFacultiesFromSnapshot(params: {
  snapshot: CanonicalAnalyticsSnapshot;
  filter: AnalyticsCommonFilter;
  scopeType: AnalyticsAccessScope['scopeType'];
  policy: Readonly<AnalyticsRiskPolicyConfig>;
  allowedFacultyKey?: string;
}): {
  faculties: FacultyAnalyticsSummary[];
  studentSummaries: StudentAnalyticsSummary[];
  courseSummaries: CourseAnalyticsSummary[];
} {
  const { snapshot, filter, scopeType, policy, allowedFacultyKey } = params;
  const nowMs = Date.now();

  const facultyDisplayMap = new Map<string, string>();
  for (const stu of snapshot.students) {
    const key = normalizeFacultyKey(stu.khoa, stu.lop) || 'chua_phan_khoa';
    if (!facultyDisplayMap.has(key)) {
      facultyDisplayMap.set(key, resolveFacultyDisplayName(stu.khoa, stu.lop));
    }
  }

  const courseSummaries: CourseAnalyticsSummary[] = [];
  for (const sec of snapshot.sections) {
    const cs = projectCourseSummaryFromSnapshot({
      section: sec,
      snapshot,
      filter,
      scopeType,
      policy,
      nowMs,
    });
    if (!facultyDisplayMap.has(cs.facultyKey)) {
      facultyDisplayMap.set(cs.facultyKey, cs.khoa);
    }
    if (!allowedFacultyKey || cs.facultyKey === allowedFacultyKey) {
      courseSummaries.push(cs);
    }
  }

  const studentSummaries: StudentAnalyticsSummary[] = [];
  for (const stu of snapshot.students) {
    const key = normalizeFacultyKey(stu.khoa, stu.lop) || 'chua_phan_khoa';
    if (allowedFacultyKey && key !== allowedFacultyKey) continue;
    const { summary } = projectStudentSummaryFromSnapshot({
      student: stu,
      snapshot,
      filter,
      scopeType,
      policy,
    });
    studentSummaries.push(summary);
  }

  const facultyKeys = allowedFacultyKey
    ? facultyDisplayMap.has(allowedFacultyKey)
      ? [allowedFacultyKey]
      : []
    : Array.from(facultyDisplayMap.keys()).sort();

  const faculties: FacultyAnalyticsSummary[] = [];
  for (const fKey of facultyKeys) {
    const fName = facultyDisplayMap.get(fKey) || fKey;
    const fStudents = studentSummaries.filter((s) => s.facultyKey === fKey);
    const fCourses = courseSummaries.filter((c) => c.facultyKey === fKey);

    const activeStudents = fStudents.filter((s) => isStudentActiveStatus(s.trangThai));
    const activeStudentsCount = activeStudents.length;
    const totalCourseSections = fCourses.length;
    const activeCourseSections = fCourses.filter((c) => c.status === 'ACTIVE').length;
    const completedCourseSections = fCourses.filter((c) => c.status === 'COMPLETED').length;
    const lecturerIds = new Set(
      fCourses.map((c) => c.lecturerId).filter((id): id is string => Boolean(id))
    );

    const totalWeightedPlanned = fStudents.reduce((s, x) => s + x.totalPlannedPeriods, 0);
    const totalWeightedMissed = fStudents.reduce((s, x) => s + x.totalMissedPeriods, 0);
    const facultyAttendanceRatePct =
      totalWeightedPlanned > 0
        ? roundRate1(Math.max(0, 100 - (totalWeightedMissed / totalWeightedPlanned) * 100))
        : fCourses.length > 0
        ? roundRate1(
            fCourses.reduce((s, c) => s + c.averageAttendanceRatePct, 0) / fCourses.length
          )
        : 100;

    const totalLocked = fCourses.reduce((s, c) => s + c.lockedSessions, 0);
    const totalOverdue = fCourses.reduce((s, c) => s + c.overdueOpenSessions, 0);
    const sessionLockCompliancePct =
      totalLocked + totalOverdue > 0
        ? roundRate1((totalLocked / (totalLocked + totalOverdue)) * 100)
        : 100;

    const totalEnrolled = fCourses.reduce((s, c) => s + c.enrolledCount, 0);
    const examBarredEnrollmentsCount = fCourses.reduce(
      (s, c) => s + c.examBarredStudentsCount,
      0
    );
    const examBarredRatePct =
      totalEnrolled > 0 ? roundRate1((examBarredEnrollmentsCount / totalEnrolled) * 100) : 0;

    const semGpas = fStudents
      .map((s) => s.semesterGpa4)
      .filter((v): v is number => v !== null);
    const cumGpas = fStudents
      .map((s) => s.cumulativeGpa4)
      .filter((v): v is number => v !== null);
    const averageSemesterGpa4 =
      semGpas.length > 0
        ? round2(semGpas.reduce((a, b) => a + b, 0) / semGpas.length)
        : null;
    const averageCumulativeGpa4 =
      cumGpas.length > 0
        ? round2(cumGpas.reduce((a, b) => a + b, 0) / cumGpas.length)
        : null;

    const finalizedTotal = fCourses.reduce((s, c) => s + c.finalizedGradesCount, 0);
    const passCountApprox = fCourses.reduce(
      (s, c) =>
        s +
        (c.passRatePct !== null
          ? Math.round((c.passRatePct / 100) * c.finalizedGradesCount)
          : 0),
      0
    );
    const overallPassRatePct =
      finalizedTotal > 0 ? roundRate1((passCountApprox / finalizedTotal) * 100) : null;

    const totalDfwNum = fCourses.reduce((s, c) => {
      const denom = c.enrolledCount + c.withdrawnCount;
      return s + (c.dfwRatePct !== null ? Math.round((c.dfwRatePct / 100) * denom) : 0);
    }, 0);
    const totalDfwDenom = fCourses.reduce((s, c) => s + c.enrolledCount + c.withdrawnCount, 0);
    const overallDfwRatePct =
      totalDfwDenom > 0 && finalizedTotal > 0
        ? roundRate1((totalDfwNum / totalDfwDenom) * 100)
        : null;

    const classificationDistribution = createEmptyClassificationDistribution();
    for (const s of fStudents) {
      classificationDistribution[s.academicClassification] += 1;
    }

    const highRiskStudentsCount = activeStudents.filter((s) => s.riskTier === 'HIGH').length;
    const criticalRiskStudentsCount = activeStudents.filter(
      (s) => s.riskTier === 'CRITICAL'
    ).length;
    const highRiskStudentRatePct =
      activeStudentsCount > 0
        ? roundRate1(
            ((highRiskStudentsCount + criticalRiskStudentsCount) / activeStudentsCount) * 100
          )
        : 0;

    const topBottleneckCourses: BottleneckCourseItem[] = [...fCourses]
      .filter((c) => c.dfwRatePct !== null || c.examBarredRatePct > 0)
      .sort(
        (a, b) =>
          (b.dfwRatePct ?? 0) - (a.dfwRatePct ?? 0) ||
          b.examBarredRatePct - a.examBarredRatePct
      )
      .slice(0, 5)
      .map((c) => ({
        courseSectionId: c.courseSectionId,
        sectionCode: c.sectionCode,
        maMH: c.maMH,
        tenMH: c.tenMH,
        enrolledCount: c.enrolledCount,
        dfwRatePct: c.dfwRatePct ?? 0,
        examBarredRatePct: c.examBarredRatePct,
        averageAttendanceRatePct: c.averageAttendanceRatePct,
      }));

    const facultyRetentionPct =
      fStudents.length > 0 ? roundRate1((activeStudentsCount / fStudents.length) * 100) : null;

    const facultyHealthScore = computeHealthScore({
      attendancePct: facultyAttendanceRatePct,
      passRatePct: overallPassRatePct,
      avgGpa4: averageCumulativeGpa4 ?? averageSemesterGpa4,
      retentionRatePct: facultyRetentionPct,
      policy,
    });

    const dataCoveragePct =
      fCourses.length > 0
        ? roundRate1(
            fCourses.reduce((s, c) => s + c.meta.dataCoveragePct, 0) / fCourses.length
          )
        : 100;

    faculties.push({
      facultyCode: fKey,
      facultyName: fName,
      activeStudentsCount,
      totalCourseSections,
      activeCourseSections,
      completedCourseSections,
      lecturersCount: lecturerIds.size,
      facultyAttendanceRatePct,
      sessionLockCompliancePct,
      examBarredEnrollmentsCount,
      examBarredRatePct,
      averageSemesterGpa4,
      averageCumulativeGpa4,
      overallPassRatePct,
      overallDfwRatePct,
      classificationDistribution,
      highRiskStudentsCount,
      criticalRiskStudentsCount,
      highRiskStudentRatePct,
      topBottleneckCourses,
      facultyHealthScore,
      meta: buildAnalyticsMeta({
        policy,
        hocKyId: filter.hocKyId,
        namHocId: filter.namHocId,
        scopeType,
        dataCoveragePct,
      }),
    });
  }

  return { faculties, studentSummaries, courseSummaries };
}

// ============================================================================
// PUBLIC PHASE 3.7.1 QUERY LAYER FUNCTIONS (9 FOUNDATION ENDPOINTS)
// ============================================================================

export function getAnalyticsPolicySnapshot() {
  return getAnalyticsPolicyEnvelope();
}

export async function getAnalyticsHealthSummary(
  actor: AnalyticsActorContext
): Promise<AnalyticsServiceResult<AnalyticsHealthSummary>> {
  const scopeResult = resolveAnalyticsAccessScope(actor, 'HEALTH');
  if (!scopeResult.ok) {
    return {
      success: false,
      httpStatus: scopeResult.httpStatus,
      code: scopeResult.code,
      message: scopeResult.message,
    };
  }

  const policy = getAnalyticsRiskPolicy();
  const snapshot = await loadCanonicalAnalyticsSnapshot({});
  const lockedSessions = snapshot.sessions.filter((s) => s.sessionStatus === 'LOCKED').length;
  const finalizedGrades = snapshot.grades.filter((g) => g.gradeStatus === 'FINALIZED').length;
  const dataCoveragePct = computeDataCoveragePct(
    snapshot.sessions,
    snapshot.enrollments,
    snapshot.grades
  );

  return {
    success: true,
    httpStatus: 200,
    data: {
      status: 'HEALTHY',
      readOnlyMode: true,
      legacyAttendanceExcluded: true,
      policyVersion: policy.version,
      policyHash: getAnalyticsPolicyHash(),
      dataCoveragePct,
      canonicalCounts: {
        students: snapshot.students.length,
        courseSections: snapshot.sections.length,
        enrollments: snapshot.enrollments.length,
        attendanceSessions: snapshot.sessions.length,
        lockedSessions,
        attendanceRecords: snapshot.records.length,
        grades: snapshot.grades.length,
        finalizedGrades,
      },
      cache: getAnalyticsCacheStats(),
      checkedAt: new Date().toISOString(),
    },
  };
}

export async function getStudentAnalyticsSummary(
  targetMaSV: string,
  filter: AnalyticsCommonFilter,
  actor: AnalyticsActorContext
): Promise<AnalyticsServiceResult<StudentAnalyticsSummary>> {
  const scopeResult = resolveAnalyticsAccessScope(actor, 'STUDENT');
  if (!scopeResult.ok) {
    return {
      success: false,
      httpStatus: scopeResult.httpStatus,
      code: scopeResult.code,
      message: scopeResult.message,
    };
  }
  const scope = scopeResult.scope;
  const cleanMaSV = targetMaSV.trim();
  if (!cleanMaSV) {
    return {
      success: false,
      httpStatus: 400,
      code: 'INVALID_STUDENT_CODE',
      message: 'Mã sinh viên không hợp lệ.',
    };
  }

  // Strict Anti-IDOR check for STUDENT before any cache/data read
  if (
    scope.scopeType === 'STUDENT' &&
    normalizeCode(cleanMaSV) !== normalizeCode(scope.studentCode)
  ) {
    return {
      success: false,
      httpStatus: 403,
      code: 'FORBIDDEN_STUDENT_ANALYTICS_IDOR',
      message: 'Sinh viên chỉ được phép xem dữ liệu phân tích học tập của chính mình.',
    };
  }

  const bypassCache = Boolean(filter.fresh && scope.canBypassCache);

  // For LECTURER or FACULTY scopes, verify student membership BEFORE serving cached summary
  const snapshotForAuthCheck =
    scope.scopeType === 'LECTURER' || scope.scopeType === 'FACULTY'
      ? await loadCanonicalAnalyticsSnapshot({
          hocKyId: filter.hocKyId,
          namHocId: filter.namHocId,
        })
      : null;

  if (snapshotForAuthCheck) {
    const stu = snapshotForAuthCheck.studentByCode.get(normalizeCode(cleanMaSV));
    if (!stu) {
      return {
        success: false,
        httpStatus: 404,
        code: 'STUDENT_NOT_FOUND',
        message: `Không tìm thấy sinh viên '${cleanMaSV}'.`,
      };
    }
    const stuFacultyKey = normalizeFacultyKey(stu.khoa, stu.lop);
    if (scope.scopeType === 'FACULTY') {
      const teachesStudent =
        Boolean(scope.lecturerId) &&
        (snapshotForAuthCheck.enrollmentsByStudentCode.get(normalizeCode(cleanMaSV)) || []).some(
          (e) => snapshotForAuthCheck.sectionById.get(e.courseSectionId)?.lecturerId === scope.lecturerId
        );
      if (stuFacultyKey !== scope.facultyKey && !teachesStudent) {
        return {
          success: false,
          httpStatus: 403,
          code: 'FORBIDDEN_OUT_OF_FACULTY_SCOPE',
          message: 'Sinh viên không thuộc phạm vi Khoa do bạn quản lý.',
        };
      }
    }
    if (scope.scopeType === 'LECTURER') {
      const enrolledInOwnSection = (
        snapshotForAuthCheck.enrollmentsByStudentCode.get(normalizeCode(cleanMaSV)) || []
      ).some((e) => {
        const sec = snapshotForAuthCheck.sectionById.get(e.courseSectionId);
        return sec?.lecturerId === scope.lecturerId;
      });
      if (!enrolledInOwnSection) {
        return {
          success: false,
          httpStatus: 403,
          code: 'FORBIDDEN_STUDENT_NOT_IN_LECTURER_SECTIONS',
          message: 'Giảng viên chỉ được xem phân tích của sinh viên thuộc lớp học phần mình phụ trách.',
        };
      }
    }
  }

  const { data, cacheStatus } = await getOrComputeAnalytics<StudentAnalyticsSummary | null>({
    domain: 'student',
    scopeKey: scope.scopeKey,
    filters: {
      maSV: normalizeCode(cleanMaSV),
      hocKyId: filter.hocKyId || null,
      namHocId: filter.namHocId || null,
    },
    tags: [`student:${normalizeCode(cleanMaSV)}`],
    bypassCache,
    compute: async () => {
      const snapshot =
        snapshotForAuthCheck ||
        (await loadCanonicalAnalyticsSnapshot({
          hocKyId: filter.hocKyId,
          namHocId: filter.namHocId,
        }));
      const student = snapshot.studentByCode.get(normalizeCode(cleanMaSV));
      if (!student) return null;

      const policy = getAnalyticsRiskPolicy(student.khoa);
      const { summary } = projectStudentSummaryFromSnapshot({
        student,
        snapshot,
        filter,
        scopeType: scope.scopeType,
        policy,
      });
      return summary;
    },
  });

  if (!data) {
    return {
      success: false,
      httpStatus: 404,
      code: 'STUDENT_NOT_FOUND',
      message: `Không tìm thấy sinh viên '${cleanMaSV}'.`,
    };
  }

  return {
    success: true,
    httpStatus: 200,
    data,
    cacheStatus,
  };
}

export async function listCourseAnalyticsSummaries(
  filter: AnalyticsCommonFilter,
  pagination: AnalyticsPaginationQuery,
  sort: { sortBy: CourseAnalyticsSortField; sortOrder: AnalyticsSortOrder },
  actor: AnalyticsActorContext
): Promise<AnalyticsServiceResult<AnalyticsPaginatedResult<CourseAnalyticsSummary>>> {
  const scopeResult = resolveAnalyticsAccessScope(actor, 'COURSE');
  if (!scopeResult.ok) {
    return {
      success: false,
      httpStatus: scopeResult.httpStatus,
      code: scopeResult.code,
      message: scopeResult.message,
    };
  }
  const scope = scopeResult.scope;

  // Enforce faculty scope filter when Faculty Manager passes another khoa
  const requestedFacultyKey = filter.khoa ? normalizeFacultyKey(filter.khoa) : '';
  if (
    scope.scopeType === 'FACULTY' &&
    requestedFacultyKey &&
    requestedFacultyKey !== scope.facultyKey
  ) {
    return {
      success: false,
      httpStatus: 403,
      code: 'FORBIDDEN_OUT_OF_FACULTY_SCOPE',
      message: 'Bạn không có quyền lọc lớp học phần ngoài phạm vi Khoa được phân công.',
    };
  }

  if (
    scope.scopeType === 'LECTURER' &&
    filter.lecturerId &&
    filter.lecturerId.trim() !== scope.lecturerId
  ) {
    return {
      success: false,
      httpStatus: 403,
      code: 'FORBIDDEN_OUT_OF_LECTURER_SCOPE',
      message: 'Giảng viên chỉ được lọc lớp học phần do chính mình phụ trách.',
    };
  }

  const effectiveFacultyKey =
    scope.scopeType === 'FACULTY' ? scope.facultyKey : requestedFacultyKey || undefined;
  const effectiveLecturerId =
    scope.scopeType === 'LECTURER' ? scope.lecturerId : filter.lecturerId?.trim() || undefined;
  const bypassCache = Boolean(filter.fresh && scope.canBypassCache);

  const { data, cacheStatus } = await getOrComputeAnalytics<
    AnalyticsPaginatedResult<CourseAnalyticsSummary>
  >({
    domain: 'courses_list',
    scopeKey: scope.scopeKey,
    filters: {
      hocKyId: filter.hocKyId || null,
      namHocId: filter.namHocId || null,
      facultyKey: effectiveFacultyKey || null,
      maMH: filter.maMH ? normalizeCode(filter.maMH) : null,
      lecturerId: effectiveLecturerId || null,
      status: filter.status || null,
      search: filter.search?.trim().toLowerCase() || null,
      page: pagination.page,
      limit: pagination.limit,
      sortBy: sort.sortBy,
      sortOrder: sort.sortOrder,
    },
    bypassCache,
    compute: async () => {
      const policy = getAnalyticsRiskPolicy(effectiveFacultyKey);
      const snapshot = await loadCanonicalAnalyticsSnapshot({
        hocKyId: filter.hocKyId,
        namHocId: filter.namHocId,
      });
      const nowMs = Date.now();

      let items = snapshot.sections.map((section) =>
        projectCourseSummaryFromSnapshot({
          section,
          snapshot,
          filter,
          scopeType: scope.scopeType,
          policy,
          nowMs,
        })
      );

      if (effectiveFacultyKey) {
        items = items.filter((item) => item.facultyKey === effectiveFacultyKey);
      }
      if (effectiveLecturerId) {
        items = items.filter((item) => item.lecturerId === effectiveLecturerId);
      }
      if (filter.maMH) {
        const cleanMaMH = normalizeCode(filter.maMH);
        items = items.filter((item) => normalizeCode(item.maMH) === cleanMaMH);
      }
      if (filter.status) {
        items = items.filter((item) => item.status === filter.status);
      }
      if (filter.search?.trim()) {
        const q = filter.search.trim().toLowerCase();
        items = items.filter(
          (item) =>
            item.sectionCode.toLowerCase().includes(q) ||
            item.sectionName.toLowerCase().includes(q) ||
            item.maMH.toLowerCase().includes(q) ||
            item.tenMH.toLowerCase().includes(q) ||
            (item.lecturerName || '').toLowerCase().includes(q)
        );
      }

      const direction = sort.sortOrder === 'asc' ? 1 : -1;
      items.sort((a, b) => {
        switch (sort.sortBy) {
          case 'sectionCode':
            return a.sectionCode.localeCompare(b.sectionCode) * direction;
          case 'attendanceRatePct':
            return (a.averageAttendanceRatePct - b.averageAttendanceRatePct) * direction;
          case 'examBarredRatePct':
            return (a.examBarredRatePct - b.examBarredRatePct) * direction;
          case 'fillRatePct':
            return (a.fillRatePct - b.fillRatePct) * direction;
          case 'passRatePct':
            return ((a.passRatePct ?? -1) - (b.passRatePct ?? -1)) * direction;
          case 'dfwRatePct':
            return ((a.dfwRatePct ?? -1) - (b.dfwRatePct ?? -1)) * direction;
          case 'enrolledCount':
            return (a.enrolledCount - b.enrolledCount) * direction;
          default:
            return 0;
        }
      });

      const total = items.length;
      const totalPages = Math.max(1, Math.ceil(total / pagination.limit));
      const start = (pagination.page - 1) * pagination.limit;
      const pagedItems = items.slice(start, start + pagination.limit);

      const dataCoveragePct =
        items.length > 0
          ? roundRate1(items.reduce((s, c) => s + c.meta.dataCoveragePct, 0) / items.length)
          : 100;

      return {
        items: pagedItems,
        pagination: {
          page: pagination.page,
          limit: pagination.limit,
          total,
          totalPages,
        },
        appliedFilters: {
          hocKyId: filter.hocKyId || null,
          namHocId: filter.namHocId || null,
          khoa: effectiveFacultyKey || null,
          maMH: filter.maMH || null,
          lecturerId: effectiveLecturerId || null,
          status: filter.status || null,
          search: filter.search?.trim() || null,
        },
        sortBy: sort.sortBy,
        sortOrder: sort.sortOrder,
        meta: buildAnalyticsMeta({
          policy,
          hocKyId: filter.hocKyId,
          namHocId: filter.namHocId,
          scopeType: scope.scopeType,
          dataCoveragePct,
        }),
      };
    },
  });

  return {
    success: true,
    httpStatus: 200,
    data,
    cacheStatus,
  };
}

export async function getCourseAnalyticsSummary(
  courseSectionId: string,
  filter: AnalyticsCommonFilter,
  actor: AnalyticsActorContext
): Promise<AnalyticsServiceResult<CourseAnalyticsSummary>> {
  const scopeResult = resolveAnalyticsAccessScope(actor, 'COURSE');
  if (!scopeResult.ok) {
    return {
      success: false,
      httpStatus: scopeResult.httpStatus,
      code: scopeResult.code,
      message: scopeResult.message,
    };
  }
  const scope = scopeResult.scope;
  const cleanId = courseSectionId.trim();
  if (!cleanId) {
    return {
      success: false,
      httpStatus: 400,
      code: 'INVALID_COURSE_SECTION_ID',
      message: 'Mã lớp học phần không hợp lệ.',
    };
  }

  // Verify section ownership/faculty before serving cached summary for non-global scopes
  const snapshotForAuth =
    scope.scopeType !== 'GLOBAL' ? await loadCanonicalAnalyticsSnapshot({}) : null;
  if (snapshotForAuth) {
    const sec = snapshotForAuth.sectionById.get(cleanId);
    if (!sec) {
      return {
        success: false,
        httpStatus: 404,
        code: 'COURSE_SECTION_NOT_FOUND',
        message: `Không tìm thấy lớp học phần '${cleanId}'.`,
      };
    }
    if (scope.scopeType === 'LECTURER' && sec.lecturerId !== scope.lecturerId) {
      return {
        success: false,
        httpStatus: 403,
        code: 'FORBIDDEN_COURSE_SECTION_NOT_ASSIGNED',
        message: 'Giảng viên chỉ được xem phân tích lớp học phần được phân công giảng dạy.',
      };
    }
    if (scope.scopeType === 'FACULTY') {
      const { facultyKey } = resolveSectionFaculty(sec, snapshotForAuth);
      const isOwnTaught = Boolean(scope.lecturerId && sec.lecturerId === scope.lecturerId);
      if (facultyKey !== scope.facultyKey && !isOwnTaught) {
        return {
          success: false,
          httpStatus: 403,
          code: 'FORBIDDEN_OUT_OF_FACULTY_SCOPE',
          message: 'Lớp học phần không thuộc phạm vi Khoa do bạn quản lý.',
        };
      }
    }
  }

  const bypassCache = Boolean(filter.fresh && scope.canBypassCache);

  const { data, cacheStatus } = await getOrComputeAnalytics<CourseAnalyticsSummary | null>({
    domain: 'course',
    scopeKey: scope.scopeKey,
    filters: { courseSectionId: cleanId },
    tags: [`course:${cleanId.toLowerCase()}`],
    bypassCache,
    compute: async () => {
      const snapshot = snapshotForAuth || (await loadCanonicalAnalyticsSnapshot({}));
      const section = snapshot.sectionById.get(cleanId);
      if (!section) return null;
      const { facultyKey } = resolveSectionFaculty(section, snapshot);
      const policy = getAnalyticsRiskPolicy(facultyKey);
      return projectCourseSummaryFromSnapshot({
        section,
        snapshot,
        filter,
        scopeType: scope.scopeType,
        policy,
        nowMs: Date.now(),
      });
    },
  });

  if (!data) {
    return {
      success: false,
      httpStatus: 404,
      code: 'COURSE_SECTION_NOT_FOUND',
      message: `Không tìm thấy lớp học phần '${cleanId}'.`,
    };
  }

  return {
    success: true,
    httpStatus: 200,
    data,
    cacheStatus,
  };
}

export async function listFacultyAnalyticsSummaries(
  filter: AnalyticsCommonFilter,
  pagination: AnalyticsPaginationQuery,
  sort: { sortBy: FacultyAnalyticsSortField; sortOrder: AnalyticsSortOrder },
  actor: AnalyticsActorContext
): Promise<AnalyticsServiceResult<AnalyticsPaginatedResult<FacultyAnalyticsSummary>>> {
  const scopeResult = resolveAnalyticsAccessScope(actor, 'FACULTY');
  if (!scopeResult.ok) {
    return {
      success: false,
      httpStatus: scopeResult.httpStatus,
      code: scopeResult.code,
      message: scopeResult.message,
    };
  }
  const scope = scopeResult.scope;
  const requestedFacultyKey = filter.khoa ? normalizeFacultyKey(filter.khoa) : '';
  if (
    scope.scopeType === 'FACULTY' &&
    requestedFacultyKey &&
    requestedFacultyKey !== scope.facultyKey
  ) {
    return {
      success: false,
      httpStatus: 403,
      code: 'FORBIDDEN_OUT_OF_FACULTY_SCOPE',
      message: 'Bạn chỉ được phép xem dữ liệu phân tích của Khoa mình quản lý.',
    };
  }

  const allowedFacultyKey =
    scope.scopeType === 'FACULTY' ? scope.facultyKey : requestedFacultyKey || undefined;
  const bypassCache = Boolean(filter.fresh && scope.canBypassCache);

  const { data, cacheStatus } = await getOrComputeAnalytics<
    AnalyticsPaginatedResult<FacultyAnalyticsSummary>
  >({
    domain: 'faculties_list',
    scopeKey: scope.scopeKey,
    filters: {
      hocKyId: filter.hocKyId || null,
      namHocId: filter.namHocId || null,
      facultyKey: allowedFacultyKey || null,
      search: filter.search?.trim().toLowerCase() || null,
      page: pagination.page,
      limit: pagination.limit,
      sortBy: sort.sortBy,
      sortOrder: sort.sortOrder,
    },
    bypassCache,
    compute: async () => {
      const policy = getAnalyticsRiskPolicy(allowedFacultyKey);
      const snapshot = await loadCanonicalAnalyticsSnapshot({
        hocKyId: filter.hocKyId,
        namHocId: filter.namHocId,
      });
      const { faculties } = projectAllFacultiesFromSnapshot({
        snapshot,
        filter,
        scopeType: scope.scopeType,
        policy,
        allowedFacultyKey,
      });

      let filtered = faculties;
      if (filter.search?.trim()) {
        const q = filter.search.trim().toLowerCase();
        filtered = filtered.filter(
          (f) =>
            f.facultyName.toLowerCase().includes(q) || f.facultyCode.toLowerCase().includes(q)
        );
      }

      const direction = sort.sortOrder === 'asc' ? 1 : -1;
      filtered.sort((a, b) => {
        switch (sort.sortBy) {
          case 'facultyName':
            return a.facultyName.localeCompare(b.facultyName, 'vi') * direction;
          case 'facultyHealthScore':
            return (a.facultyHealthScore - b.facultyHealthScore) * direction;
          case 'facultyAttendanceRatePct':
            return (a.facultyAttendanceRatePct - b.facultyAttendanceRatePct) * direction;
          case 'overallPassRatePct':
            return ((a.overallPassRatePct ?? -1) - (b.overallPassRatePct ?? -1)) * direction;
          case 'overallDfwRatePct':
            return ((a.overallDfwRatePct ?? -1) - (b.overallDfwRatePct ?? -1)) * direction;
          case 'highRiskStudentRatePct':
            return (a.highRiskStudentRatePct - b.highRiskStudentRatePct) * direction;
          case 'activeStudentsCount':
            return (a.activeStudentsCount - b.activeStudentsCount) * direction;
          default:
            return 0;
        }
      });

      const total = filtered.length;
      const totalPages = Math.max(1, Math.ceil(total / pagination.limit));
      const start = (pagination.page - 1) * pagination.limit;
      const pagedItems = filtered.slice(start, start + pagination.limit);

      const dataCoveragePct =
        filtered.length > 0
          ? roundRate1(
              filtered.reduce((s, f) => s + f.meta.dataCoveragePct, 0) / filtered.length
            )
          : 100;

      return {
        items: pagedItems,
        pagination: {
          page: pagination.page,
          limit: pagination.limit,
          total,
          totalPages,
        },
        appliedFilters: {
          hocKyId: filter.hocKyId || null,
          namHocId: filter.namHocId || null,
          khoa: allowedFacultyKey || null,
          search: filter.search?.trim() || null,
        },
        sortBy: sort.sortBy,
        sortOrder: sort.sortOrder,
        meta: buildAnalyticsMeta({
          policy,
          hocKyId: filter.hocKyId,
          namHocId: filter.namHocId,
          scopeType: scope.scopeType,
          dataCoveragePct,
        }),
      };
    },
  });

  return {
    success: true,
    httpStatus: 200,
    data,
    cacheStatus,
  };
}

export async function getFacultyAnalyticsSummary(
  facultyCodeRaw: string,
  filter: AnalyticsCommonFilter,
  actor: AnalyticsActorContext
): Promise<AnalyticsServiceResult<FacultyAnalyticsSummary>> {
  const scopeResult = resolveAnalyticsAccessScope(actor, 'FACULTY');
  if (!scopeResult.ok) {
    return {
      success: false,
      httpStatus: scopeResult.httpStatus,
      code: scopeResult.code,
      message: scopeResult.message,
    };
  }
  const scope = scopeResult.scope;
  const targetFacultyKey = normalizeFacultyKey(facultyCodeRaw);
  if (!targetFacultyKey) {
    return {
      success: false,
      httpStatus: 400,
      code: 'INVALID_FACULTY_CODE',
      message: 'Mã/tên Khoa không hợp lệ.',
    };
  }

  if (scope.scopeType === 'FACULTY' && targetFacultyKey !== scope.facultyKey) {
    return {
      success: false,
      httpStatus: 403,
      code: 'FORBIDDEN_OUT_OF_FACULTY_SCOPE',
      message: 'Bạn không có quyền truy cập phân tích của Khoa khác.',
    };
  }

  const bypassCache = Boolean(filter.fresh && scope.canBypassCache);

  const { data, cacheStatus } = await getOrComputeAnalytics<FacultyAnalyticsSummary | null>({
    domain: 'faculty',
    scopeKey: scope.scopeKey,
    filters: {
      facultyKey: targetFacultyKey,
      hocKyId: filter.hocKyId || null,
      namHocId: filter.namHocId || null,
    },
    tags: [`faculty:${targetFacultyKey}`],
    bypassCache,
    compute: async () => {
      const policy = getAnalyticsRiskPolicy(targetFacultyKey);
      const snapshot = await loadCanonicalAnalyticsSnapshot({
        hocKyId: filter.hocKyId,
        namHocId: filter.namHocId,
      });
      const { faculties } = projectAllFacultiesFromSnapshot({
        snapshot,
        filter,
        scopeType: scope.scopeType,
        policy,
        allowedFacultyKey: targetFacultyKey,
      });
      return faculties[0] || null;
    },
  });

  if (!data) {
    return {
      success: false,
      httpStatus: 404,
      code: 'FACULTY_NOT_FOUND',
      message: `Không tìm thấy dữ liệu phân tích cho Khoa '${facultyCodeRaw}'.`,
    };
  }

  return {
    success: true,
    httpStatus: 200,
    data,
    cacheStatus,
  };
}

export async function getInstitutionAnalyticsSummary(
  filter: AnalyticsCommonFilter,
  actor: AnalyticsActorContext
): Promise<AnalyticsServiceResult<InstitutionAnalyticsSummary>> {
  const scopeResult = resolveAnalyticsAccessScope(actor, 'INSTITUTION');
  if (!scopeResult.ok) {
    return {
      success: false,
      httpStatus: scopeResult.httpStatus,
      code: scopeResult.code,
      message: scopeResult.message,
    };
  }
  const scope = scopeResult.scope;
  const bypassCache = Boolean(filter.fresh && scope.canBypassCache);

  const { data, cacheStatus } = await getOrComputeAnalytics<InstitutionAnalyticsSummary>({
    domain: 'institution',
    scopeKey: scope.scopeKey,
    filters: {
      hocKyId: filter.hocKyId || null,
      namHocId: filter.namHocId || null,
    },
    bypassCache,
    compute: async () => {
      const policy = getAnalyticsRiskPolicy();
      const snapshot = await loadCanonicalAnalyticsSnapshot({
        hocKyId: filter.hocKyId,
        namHocId: filter.namHocId,
      });

      const { faculties, studentSummaries, courseSummaries } = projectAllFacultiesFromSnapshot({
        snapshot,
        filter,
        scopeType: scope.scopeType,
        policy,
      });

      const activeStudents = studentSummaries.filter((s) => isStudentActiveStatus(s.trangThai));
      const totalActiveStudents = activeStudents.length;
      const totalFaculties = faculties.length;
      const totalCourseSections = courseSummaries.length;
      const totalActiveEnrollments = courseSummaries.reduce(
        (s, c) => s + c.activeEnrollmentsCount,
        0
      );
      const totalLockedSessions = courseSummaries.reduce((s, c) => s + c.lockedSessions, 0);
      const totalFinalizedGrades = courseSummaries.reduce(
        (s, c) => s + c.finalizedGradesCount,
        0
      );

      const totalPlanned = studentSummaries.reduce((s, x) => s + x.totalPlannedPeriods, 0);
      const totalMissed = studentSummaries.reduce((s, x) => s + x.totalMissedPeriods, 0);
      const institutionAttendanceIndexPct =
        totalPlanned > 0
          ? roundRate1(Math.max(0, 100 - (totalMissed / totalPlanned) * 100))
          : 100;

      const passCountApprox = courseSummaries.reduce(
        (s, c) =>
          s +
          (c.passRatePct !== null
            ? Math.round((c.passRatePct / 100) * c.finalizedGradesCount)
            : 0),
        0
      );
      const overallPassRatePct =
        totalFinalizedGrades > 0
          ? roundRate1((passCountApprox / totalFinalizedGrades) * 100)
          : null;

      const totalDfwNum = courseSummaries.reduce((s, c) => {
        const denom = c.enrolledCount + c.withdrawnCount;
        return s + (c.dfwRatePct !== null ? Math.round((c.dfwRatePct / 100) * denom) : 0);
      }, 0);
      const totalDfwDenom = courseSummaries.reduce(
        (s, c) => s + c.enrolledCount + c.withdrawnCount,
        0
      );
      const overallDfwRatePct =
        totalDfwDenom > 0 && totalFinalizedGrades > 0
          ? roundRate1((totalDfwNum / totalDfwDenom) * 100)
          : null;

      const studentRetentionRatePct =
        studentSummaries.length > 0
          ? roundRate1((totalActiveStudents / studentSummaries.length) * 100)
          : null;

      const academicWarningStudents = activeStudents.filter(
        (s) =>
          (s.semesterGpa4 !== null && s.semesterGpa4 < policy.gpaWarningThreshold4) ||
          (s.cumulativeGpa4 !== null && s.cumulativeGpa4 < policy.gpaWarningThreshold4)
      ).length;
      const academicWarningRatePct =
        totalActiveStudents > 0
          ? roundRate1((academicWarningStudents / totalActiveStudents) * 100)
          : 0;

      const riskDistribution: Record<AnalyticsRiskTier, number> = {
        LOW: 0,
        MEDIUM: 0,
        HIGH: 0,
        CRITICAL: 0,
      };
      for (const s of activeStudents) {
        riskDistribution[s.riskTier] += 1;
      }

      const totalExamBarredEnrollments = courseSummaries.reduce(
        (s, c) => s + c.examBarredStudentsCount,
        0
      );

      const totalOverdue = courseSummaries.reduce((s, c) => s + c.overdueOpenSessions, 0);
      const sessionLockCompliancePct =
        totalLockedSessions + totalOverdue > 0
          ? roundRate1((totalLockedSessions / (totalLockedSessions + totalOverdue)) * 100)
          : 100;

      const totalOccupiedEnrollments = courseSummaries.reduce(
        (s, c) => s + c.enrolledCount,
        0
      );
      const gradeFinalizationRatePct =
        totalOccupiedEnrollments > 0
          ? roundRate1(
              Math.min(100, (totalFinalizedGrades / totalOccupiedEnrollments) * 100)
            )
          : 100;

      const dataCompletenessRatePct = computeDataCoveragePct(
        snapshot.sessions,
        snapshot.enrollments,
        snapshot.grades
      );

      const allGpas = activeStudents
        .map((s) => s.cumulativeGpa4 ?? s.semesterGpa4)
        .filter((v): v is number => v !== null);
      const avgGpa4 =
        allGpas.length > 0
          ? round2(allGpas.reduce((a, b) => a + b, 0) / allGpas.length)
          : null;

      const programHealthScore = computeHealthScore({
        attendancePct: institutionAttendanceIndexPct,
        passRatePct: overallPassRatePct,
        avgGpa4,
        retentionRatePct: studentRetentionRatePct,
        policy,
      });

      const facultyBenchmarks: FacultyBenchmarkItem[] = faculties
        .map((f) => ({
          facultyCode: f.facultyCode,
          facultyName: f.facultyName,
          activeStudentsCount: f.activeStudentsCount,
          totalCourseSections: f.totalCourseSections,
          facultyAttendanceRatePct: f.facultyAttendanceRatePct,
          overallPassRatePct: f.overallPassRatePct,
          overallDfwRatePct: f.overallDfwRatePct,
          highRiskStudentRatePct: f.highRiskStudentRatePct,
          facultyHealthScore: f.facultyHealthScore,
        }))
        .sort((a, b) => b.facultyHealthScore - a.facultyHealthScore);

      return {
        totalActiveStudents,
        totalFaculties,
        totalCourseSections,
        totalActiveEnrollments,
        totalLockedSessions,
        totalFinalizedGrades,
        institutionAttendanceIndexPct,
        overallPassRatePct,
        overallDfwRatePct,
        studentRetentionRatePct,
        academicWarningRatePct,
        programHealthScore,
        riskDistribution,
        totalExamBarredEnrollments,
        dataCompletenessRatePct,
        sessionLockCompliancePct,
        gradeFinalizationRatePct,
        facultyBenchmarks,
        meta: buildAnalyticsMeta({
          policy,
          hocKyId: filter.hocKyId,
          namHocId: filter.namHocId,
          scopeType: scope.scopeType,
          dataCoveragePct: dataCompletenessRatePct,
        }),
      };
    },
  });

  return {
    success: true,
    httpStatus: 200,
    data,
    cacheStatus,
  };
}

export function isValidCourseAnalyticsSortField(value: string): value is CourseAnalyticsSortField {
  return (COURSE_ANALYTICS_SORT_FIELDS as readonly string[]).includes(value);
}

export function isValidFacultyAnalyticsSortField(
  value: string
): value is FacultyAnalyticsSortField {
  return (FACULTY_ANALYTICS_SORT_FIELDS as readonly string[]).includes(value);
}
