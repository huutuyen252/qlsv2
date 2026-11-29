import {
  AnalyticsActorContext,
  AnalyticsCommonFilter,
  AnalyticsPaginatedResult,
  AnalyticsPaginationQuery,
  AnalyticsServiceResult,
  AnalyticsSortOrder,
  CourseAnalyticsSummary,
  CourseRiskSummary,
  CourseSectionView,
  RISK_STUDENT_SORT_FIELDS,
  RiskOverviewSummary,
  RiskRuleCatalogEnvelope,
  RiskStudentSortField,
  RiskStudentsFilter,
  RiskStudentSummary,
  SinhVien,
  StudentRiskAssessmentDetail,
} from '../types';
import {
  getAnalyticsRiskPolicy,
  getAnalyticsRiskRuleCatalog,
  normalizeFacultyKey,
} from '../config/analyticsPolicyConfig';
import { getOrComputeAnalytics } from './analyticsCacheService';
import {
  buildAnalyticsMeta,
  CanonicalAnalyticsSnapshot,
  computeDataCoveragePct,
  loadCanonicalAnalyticsSnapshot,
  projectCourseSummaryFromSnapshot,
  projectStudentSummaryFromSnapshot,
  resolveAnalyticsAccessScope,
  resolveSectionFaculty,
} from './analyticsProjectionService';
import {
  aggregateCourseRiskSummary,
  aggregateRiskOverview,
  sortRiskStudentsDeterministically,
} from './riskDetectionEngine';
import { roundRate1 } from '../utils/attendanceEngine';

// ============================================================================
// PHASE 3.7.2 — RISK QUERY & AUTHORIZATION SERVICE (STRICT READ-ONLY)
//
// GUARANTEES:
//   - AuthZ & Anti-IDOR resolved strictly BEFORE any cache lookup or data read
//   - Zero reads from legacy `diem_danh` (consumes canonical 3NF snapshot only)
//   - 100% parity with Phase 3.7.1 `/students/:maSV` via shared projection
//   - Deterministic ordering, strict allowlist sort fields, scope-isolated cache
// ============================================================================

const OCCUPIED_ENROLLMENT_STATUS_SET = new Set(['ENROLLED', 'COMPLETED', 'FAILED']);

function normalizeCode(value: string | undefined | null): string {
  return (value || '').trim().toLowerCase();
}

export function isValidRiskStudentSortField(raw: string): raw is RiskStudentSortField {
  return (RISK_STUDENT_SORT_FIELDS as readonly string[]).includes(raw);
}

/**
 * Returns the active policy-bound 6-rule catalog.
 * Per Decision #2 (Option A), accessible to all authenticated users (including STUDENT).
 */
export function getRiskRuleCatalogSnapshot(actor: AnalyticsActorContext): RiskRuleCatalogEnvelope {
  const facultyKey =
    actor.role !== 'ADMIN' && actor.faculty ? normalizeFacultyKey(actor.faculty) : '';
  return getAnalyticsRiskRuleCatalog(facultyKey || undefined);
}

/**
 * Resolves the exact list of students visible within the caller's authorized scope and filters.
 */
function resolveScopedStudentsForRisk(params: {
  snapshot: CanonicalAnalyticsSnapshot;
  scopeType: 'GLOBAL' | 'FACULTY' | 'LECTURER' | 'STUDENT';
  effectiveFacultyKey?: string;
  effectiveLecturerId?: string;
  courseSectionId?: string;
  hasSemesterOrYearFilter: boolean;
}): {
  students: SinhVien[];
  scopedSections: CourseSectionView[];
} {
  const {
    snapshot,
    scopeType,
    effectiveFacultyKey,
    effectiveLecturerId,
    courseSectionId,
    hasSemesterOrYearFilter,
  } = params;

  // 1. Filter visible sections according to scope + filters
  let scopedSections = snapshot.sections;
  if (courseSectionId) {
    scopedSections = scopedSections.filter((sec) => sec.id === courseSectionId);
  }
  if (effectiveLecturerId) {
    scopedSections = scopedSections.filter((sec) => sec.lecturerId === effectiveLecturerId);
  }
  if (effectiveFacultyKey) {
    scopedSections = scopedSections.filter((sec) => {
      const { facultyKey } = resolveSectionFaculty(sec, snapshot);
      const isOwnTaught = Boolean(
        scopeType === 'FACULTY' && effectiveLecturerId && sec.lecturerId === effectiveLecturerId
      );
      return facultyKey === effectiveFacultyKey || isOwnTaught;
    });
  }

  // 2. Collect student codes enrolled in scoped sections
  const enrolledInScopedSections = new Set<string>();
  for (const sec of scopedSections) {
    const enrs = snapshot.enrollmentsBySectionId.get(sec.id) || [];
    for (const enr of enrs) {
      if (OCCUPIED_ENROLLMENT_STATUS_SET.has(enr.enrollmentStatus)) {
        enrolledInScopedSections.add(normalizeCode(enr.maSV));
      }
    }
  }

  // 3. Filter students strictly within scope
  let students: SinhVien[];
  if (courseSectionId || scopeType === 'LECTURER' || effectiveLecturerId) {
    students = snapshot.students.filter((stu) =>
      enrolledInScopedSections.has(normalizeCode(stu.maSV))
    );
  } else if (effectiveFacultyKey) {
    students = snapshot.students.filter((stu) => {
      const stuFacultyKey = normalizeFacultyKey(stu.khoa, stu.lop);
      const matchesFaculty = stuFacultyKey === effectiveFacultyKey;
      const inScoped = enrolledInScopedSections.has(normalizeCode(stu.maSV));
      if (hasSemesterOrYearFilter) {
        return (matchesFaculty && snapshot.enrollmentsByStudentCode.has(normalizeCode(stu.maSV))) || inScoped;
      }
      return matchesFaculty || inScoped;
    });
  } else if (hasSemesterOrYearFilter) {
    students = snapshot.students.filter((stu) =>
      snapshot.enrollmentsByStudentCode.has(normalizeCode(stu.maSV))
    );
  } else {
    students = [...snapshot.students];
  }

  // Deterministic canonical order by maSV before evaluation
  students.sort((a, b) => a.maSV.localeCompare(b.maSV));
  return { students, scopedSections };
}

/**
 * GET /api/v2/analytics/risk/students/:maSV & /api/v2/analytics/risk/students/me
 * Strict Anti-IDOR + RBAC BEFORE cache lookup.
 * Shares `projectStudentSummaryFromSnapshot` with Phase 3.7.1 for 100% score/tier parity.
 */
export async function getStudentRiskAssessment(
  targetMaSV: string,
  filter: AnalyticsCommonFilter,
  actor: AnalyticsActorContext
): Promise<AnalyticsServiceResult<StudentRiskAssessmentDetail>> {
  const scopeResult = resolveAnalyticsAccessScope(actor, 'STUDENT');
  if (!scopeResult.ok || !scopeResult.scope) {
    return {
      success: false,
      httpStatus: scopeResult.httpStatus || 403,
      code: scopeResult.code || 'FORBIDDEN_RISK_ASSESSMENT',
      message: scopeResult.message || 'Không có quyền truy cập đánh giá rủi ro sinh viên.',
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

  // Strict Anti-IDOR check for STUDENT BEFORE any cache or data read
  if (
    scope.scopeType === 'STUDENT' &&
    normalizeCode(cleanMaSV) !== normalizeCode(scope.studentCode)
  ) {
    return {
      success: false,
      httpStatus: 403,
      code: 'FORBIDDEN_STUDENT_RISK_IDOR',
      message: 'Sinh viên chỉ được phép xem báo cáo cảnh báo học tập của chính mình.',
    };
  }

  // For LECTURER or FACULTY scopes, verify student membership BEFORE serving cached summary
  const snapshotForAuth =
    scope.scopeType === 'LECTURER' || scope.scopeType === 'FACULTY'
      ? await loadCanonicalAnalyticsSnapshot({
          hocKyId: filter.hocKyId,
          namHocId: filter.namHocId,
        })
      : null;

  if (snapshotForAuth) {
    const stu = snapshotForAuth.studentByCode.get(normalizeCode(cleanMaSV));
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
        (snapshotForAuth.enrollmentsByStudentCode.get(normalizeCode(cleanMaSV)) || []).some(
          (e) => snapshotForAuth.sectionById.get(e.courseSectionId)?.lecturerId === scope.lecturerId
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
        snapshotForAuth.enrollmentsByStudentCode.get(normalizeCode(cleanMaSV)) || []
      ).some((e) => {
        const sec = snapshotForAuth.sectionById.get(e.courseSectionId);
        return sec?.lecturerId === scope.lecturerId;
      });
      if (!enrolledInOwnSection) {
        return {
          success: false,
          httpStatus: 403,
          code: 'FORBIDDEN_STUDENT_NOT_IN_LECTURER_SECTIONS',
          message:
            'Giảng viên chỉ được xem đánh giá rủi ro của sinh viên thuộc lớp học phần mình phụ trách.',
        };
      }
    }
  }

  const bypassCache = Boolean(filter.fresh && scope.canBypassCache);

  const { data, cacheStatus } = await getOrComputeAnalytics<StudentRiskAssessmentDetail | null>({
    domain: 'risk_student',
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
        snapshotForAuth ||
        (await loadCanonicalAnalyticsSnapshot({
          hocKyId: filter.hocKyId,
          namHocId: filter.namHocId,
        }));
      const student = snapshot.studentByCode.get(normalizeCode(cleanMaSV));
      if (!student) return null;

      const policy = getAnalyticsRiskPolicy(student.khoa);
      const { summary, risk, subScores } = projectStudentSummaryFromSnapshot({
        student,
        snapshot,
        filter,
        scopeType: scope.scopeType,
        policy,
      });

      return {
        ...risk,
        subScores,
        courseBreakdown: summary.courseBreakdown,
        meta: summary.meta,
      };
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

/**
 * GET /api/v2/analytics/risk/students — Scoped, filterable, deterministic risk queue.
 * Denied (403) to STUDENT role per Decision #2 (Option A).
 */
export async function listRiskStudentsQueue(
  filter: RiskStudentsFilter,
  pagination: AnalyticsPaginationQuery,
  sort: { sortBy: RiskStudentSortField; sortOrder: AnalyticsSortOrder },
  actor: AnalyticsActorContext
): Promise<AnalyticsServiceResult<AnalyticsPaginatedResult<RiskStudentSummary>>> {
  const scopeResult = resolveAnalyticsAccessScope(actor, 'COURSE');
  if (!scopeResult.ok || !scopeResult.scope) {
    return {
      success: false,
      httpStatus: scopeResult.httpStatus || 403,
      code:
        actor.role === 'STUDENT'
          ? 'FORBIDDEN_RISK_QUEUE_ACCESS'
          : scopeResult.code || 'FORBIDDEN_RISK_QUEUE_ACCESS',
      message:
        actor.role === 'STUDENT'
          ? 'Sinh viên không có quyền truy cập danh sách cảnh báo học tập của lớp/toàn trường.'
          : scopeResult.message || 'Không có quyền truy cập danh sách cảnh báo rủi ro.',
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
      message: 'Bạn không có quyền lọc danh sách rủi ro ngoài phạm vi Khoa được phân công.',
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
      message: 'Giảng viên chỉ được lọc sinh viên trong các lớp học phần mình phụ trách.',
    };
  }

  // If courseSectionId filter is provided under non-GLOBAL scope, verify section authorization BEFORE cache
  const cleanCourseSectionId = filter.courseSectionId?.trim() || undefined;
  const snapshotForAuth =
    cleanCourseSectionId && scope.scopeType !== 'GLOBAL'
      ? await loadCanonicalAnalyticsSnapshot({
          hocKyId: filter.hocKyId,
          namHocId: filter.namHocId,
        })
      : null;

  if (snapshotForAuth && cleanCourseSectionId) {
    const sec = snapshotForAuth.sectionById.get(cleanCourseSectionId);
    if (sec) {
      if (scope.scopeType === 'LECTURER' && sec.lecturerId !== scope.lecturerId) {
        return {
          success: false,
          httpStatus: 403,
          code: 'FORBIDDEN_COURSE_SECTION_NOT_ASSIGNED',
          message: 'Giảng viên chỉ được lọc danh sách rủi ro của lớp học phần mình phụ trách.',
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
  }

  const effectiveFacultyKey =
    scope.scopeType === 'FACULTY' ? scope.facultyKey : requestedFacultyKey || undefined;
  const effectiveLecturerId =
    scope.scopeType === 'LECTURER' ? scope.lecturerId : filter.lecturerId?.trim() || undefined;
  const bypassCache = Boolean(filter.fresh && scope.canBypassCache);

  const { data, cacheStatus } = await getOrComputeAnalytics<
    AnalyticsPaginatedResult<RiskStudentSummary>
  >({
    domain: 'risk_students_list',
    scopeKey: scope.scopeKey,
    filters: {
      hocKyId: filter.hocKyId || null,
      namHocId: filter.namHocId || null,
      facultyKey: effectiveFacultyKey || null,
      lecturerId: effectiveLecturerId || null,
      courseSectionId: cleanCourseSectionId || null,
      riskTier: filter.riskTier || null,
      ruleId: filter.ruleId || null,
      minScore: filter.minScore !== undefined ? filter.minScore : null,
      search: filter.search?.trim().toLowerCase() || null,
      page: pagination.page,
      limit: pagination.limit,
      sortBy: sort.sortBy,
      sortOrder: sort.sortOrder,
    },
    bypassCache,
    compute: async () => {
      const policy = getAnalyticsRiskPolicy(effectiveFacultyKey);
      const snapshot =
        snapshotForAuth ||
        (await loadCanonicalAnalyticsSnapshot({
          hocKyId: filter.hocKyId,
          namHocId: filter.namHocId,
        }));

      const { students } = resolveScopedStudentsForRisk({
        snapshot,
        scopeType: scope.scopeType,
        effectiveFacultyKey,
        effectiveLecturerId,
        courseSectionId: cleanCourseSectionId,
        hasSemesterOrYearFilter: Boolean(filter.hocKyId || filter.namHocId),
      });

      const evaluated: RiskStudentSummary[] = [];
      let coverageSum = 0;

      for (const student of students) {
        const studentPolicy = getAnalyticsRiskPolicy(student.khoa);
        const { summary, risk } = projectStudentSummaryFromSnapshot({
          student,
          snapshot,
          filter,
          scopeType: scope.scopeType,
          policy: studentPolicy,
        });
        evaluated.push(risk);
        coverageSum += summary.meta.dataCoveragePct;
      }

      let filtered = evaluated;
      if (filter.riskTier) {
        filtered = filtered.filter((item) => item.riskTier === filter.riskTier);
      }
      if (filter.ruleId) {
        filtered = filtered.filter((item) =>
          item.indicators.some((ind) => ind.ruleId === filter.ruleId)
        );
      }
      if (filter.minScore !== undefined) {
        filtered = filtered.filter((item) => item.riskScore >= filter.minScore!);
      }
      if (filter.search?.trim()) {
        const q = filter.search.trim().toLowerCase();
        filtered = filtered.filter(
          (item) =>
            item.maSV.toLowerCase().includes(q) ||
            item.hoTen.toLowerCase().includes(q) ||
            item.lop.toLowerCase().includes(q) ||
            item.khoa.toLowerCase().includes(q) ||
            item.nganh.toLowerCase().includes(q)
        );
      }

      const sorted = sortRiskStudentsDeterministically(filtered, sort.sortBy, sort.sortOrder);

      const total = sorted.length;
      const totalPages = Math.max(1, Math.ceil(total / pagination.limit));
      const start = (pagination.page - 1) * pagination.limit;
      const pagedItems = sorted.slice(start, start + pagination.limit);

      const dataCoveragePct =
        evaluated.length > 0 ? roundRate1(coverageSum / evaluated.length) : 100;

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
          lecturerId: effectiveLecturerId || null,
          courseSectionId: cleanCourseSectionId || null,
          riskTier: filter.riskTier || null,
          ruleId: filter.ruleId || null,
          minScore: filter.minScore !== undefined ? filter.minScore : null,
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

/**
 * GET /api/v2/analytics/risk/overview — Scoped aggregate risk summary.
 * Denied (403) to STUDENT role per Decision #2 (Option A).
 */
export async function getRiskOverviewSummary(
  filter: AnalyticsCommonFilter,
  actor: AnalyticsActorContext
): Promise<AnalyticsServiceResult<RiskOverviewSummary>> {
  const scopeResult = resolveAnalyticsAccessScope(actor, 'COURSE');
  if (!scopeResult.ok || !scopeResult.scope) {
    return {
      success: false,
      httpStatus: scopeResult.httpStatus || 403,
      code:
        actor.role === 'STUDENT'
          ? 'FORBIDDEN_RISK_OVERVIEW_ACCESS'
          : scopeResult.code || 'FORBIDDEN_RISK_OVERVIEW_ACCESS',
      message:
        actor.role === 'STUDENT'
          ? 'Sinh viên không có quyền truy cập tổng quan rủi ro học tập cấp lớp/khoa/trường.'
          : scopeResult.message || 'Không có quyền truy cập tổng quan rủi ro học tập.',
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
      message: 'Bạn không có quyền xem tổng quan rủi ro ngoài phạm vi Khoa được phân công.',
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
      message: 'Giảng viên chỉ được xem tổng quan rủi ro của các lớp học phần mình phụ trách.',
    };
  }

  const effectiveFacultyKey =
    scope.scopeType === 'FACULTY' ? scope.facultyKey : requestedFacultyKey || undefined;
  const effectiveLecturerId =
    scope.scopeType === 'LECTURER' ? scope.lecturerId : filter.lecturerId?.trim() || undefined;
  const bypassCache = Boolean(filter.fresh && scope.canBypassCache);

  const { data, cacheStatus } = await getOrComputeAnalytics<RiskOverviewSummary>({
    domain: 'risk_overview',
    scopeKey: scope.scopeKey,
    filters: {
      hocKyId: filter.hocKyId || null,
      namHocId: filter.namHocId || null,
      facultyKey: effectiveFacultyKey || null,
      lecturerId: effectiveLecturerId || null,
    },
    bypassCache,
    compute: async () => {
      const policy = getAnalyticsRiskPolicy(effectiveFacultyKey);
      const snapshot = await loadCanonicalAnalyticsSnapshot({
        hocKyId: filter.hocKyId,
        namHocId: filter.namHocId,
      });
      const nowMs = Date.now();

      const { students, scopedSections } = resolveScopedStudentsForRisk({
        snapshot,
        scopeType: scope.scopeType,
        effectiveFacultyKey,
        effectiveLecturerId,
        hasSemesterOrYearFilter: Boolean(filter.hocKyId || filter.namHocId),
      });

      const riskByStudentCode = new Map<string, RiskStudentSummary>();
      const evaluatedStudents: RiskStudentSummary[] = [];

      for (const student of students) {
        const studentPolicy = getAnalyticsRiskPolicy(student.khoa);
        const { risk } = projectStudentSummaryFromSnapshot({
          student,
          snapshot,
          filter,
          scopeType: scope.scopeType,
          policy: studentPolicy,
        });
        riskByStudentCode.set(normalizeCode(student.maSV), risk);
        evaluatedStudents.push(risk);
      }

      const courseSummaries: CourseAnalyticsSummary[] = scopedSections.map((section) =>
        projectCourseSummaryFromSnapshot({
          section,
          snapshot,
          filter,
          scopeType: scope.scopeType,
          policy,
          nowMs,
        })
      );

      const studentsByCourseSectionId = new Map<string, RiskStudentSummary[]>();
      for (const section of scopedSections) {
        const enrs = snapshot.enrollmentsBySectionId.get(section.id) || [];
        const seen = new Set<string>();
        const cohort: RiskStudentSummary[] = [];
        for (const enr of enrs) {
          if (!OCCUPIED_ENROLLMENT_STATUS_SET.has(enr.enrollmentStatus)) continue;
          const sKey = normalizeCode(enr.maSV);
          if (seen.has(sKey)) continue;
          seen.add(sKey);
          const risk = riskByStudentCode.get(sKey);
          if (risk) cohort.push(risk);
        }
        studentsByCourseSectionId.set(section.id, cohort);
      }

      const scopedSectionIds = new Set(scopedSections.map((s) => s.id));
      const scopedSessions = snapshot.sessions.filter((s) =>
        scopedSectionIds.has(s.courseSectionId)
      );
      const scopedEnrollments = snapshot.enrollments.filter((e) =>
        scopedSectionIds.has(e.courseSectionId)
      );
      const scopedEnrollmentIds = new Set(scopedEnrollments.map((e) => e.id));
      const scopedGrades = snapshot.grades.filter((g) => scopedEnrollmentIds.has(g.enrollmentId));

      const dataCoveragePct = computeDataCoveragePct(
        scopedSessions,
        scopedEnrollments,
        scopedGrades
      );

      return aggregateRiskOverview({
        students: evaluatedStudents,
        courses: courseSummaries,
        studentsByCourseSectionId,
        meta: buildAnalyticsMeta({
          policy,
          hocKyId: filter.hocKyId,
          namHocId: filter.namHocId,
          scopeType: scope.scopeType,
          dataCoveragePct,
        }),
      });
    },
  });

  return {
    success: true,
    httpStatus: 200,
    data,
    cacheStatus,
  };
}

/**
 * GET /api/v2/analytics/risk/courses/:courseSectionId — Scoped course section risk breakdown.
 * Denied (403) to STUDENT, cross-lecturer, and cross-faculty callers BEFORE cache lookup.
 */
export async function getCourseRiskSummary(
  courseSectionId: string,
  filter: AnalyticsCommonFilter,
  actor: AnalyticsActorContext
): Promise<AnalyticsServiceResult<CourseRiskSummary>> {
  const scopeResult = resolveAnalyticsAccessScope(actor, 'COURSE');
  if (!scopeResult.ok || !scopeResult.scope) {
    return {
      success: false,
      httpStatus: scopeResult.httpStatus || 403,
      code:
        actor.role === 'STUDENT'
          ? 'FORBIDDEN_COURSE_RISK_ACCESS'
          : scopeResult.code || 'FORBIDDEN_COURSE_RISK_ACCESS',
      message:
        actor.role === 'STUDENT'
          ? 'Sinh viên không có quyền xem tổng hợp rủi ro của lớp học phần.'
          : scopeResult.message || 'Không có quyền xem tổng hợp rủi ro của lớp học phần.',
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

  // Verify section existence & ownership/faculty BEFORE cache lookup for non-global scopes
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
        message: 'Giảng viên chỉ được xem phân tích rủi ro lớp học phần được phân công giảng dạy.',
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

  const { data, cacheStatus } = await getOrComputeAnalytics<CourseRiskSummary | null>({
    domain: 'risk_course',
    scopeKey: scope.scopeKey,
    filters: {
      courseSectionId: cleanId,
      hocKyId: filter.hocKyId || null,
      namHocId: filter.namHocId || null,
    },
    tags: [`course:${cleanId.toLowerCase()}`],
    bypassCache,
    compute: async () => {
      const snapshot = snapshotForAuth || (await loadCanonicalAnalyticsSnapshot({}));
      const section = snapshot.sectionById.get(cleanId);
      if (!section) return null;

      const { facultyKey } = resolveSectionFaculty(section, snapshot);
      const policy = getAnalyticsRiskPolicy(facultyKey);

      const course = projectCourseSummaryFromSnapshot({
        section,
        snapshot,
        filter,
        scopeType: scope.scopeType,
        policy,
        nowMs: Date.now(),
      });

      const sectionEnrollments = snapshot.enrollmentsBySectionId.get(section.id) || [];
      const seenStudentCodes = new Set<string>();
      const cohortStudents: RiskStudentSummary[] = [];

      for (const enr of sectionEnrollments) {
        if (!OCCUPIED_ENROLLMENT_STATUS_SET.has(enr.enrollmentStatus)) continue;
        const sKey = normalizeCode(enr.maSV);
        if (seenStudentCodes.has(sKey)) continue;
        seenStudentCodes.add(sKey);

        const student = snapshot.studentByCode.get(sKey);
        if (!student) continue;

        const studentPolicy = getAnalyticsRiskPolicy(student.khoa);
        const { risk } = projectStudentSummaryFromSnapshot({
          student,
          snapshot,
          filter,
          scopeType: scope.scopeType,
          policy: studentPolicy,
        });
        cohortStudents.push(risk);
      }

      return aggregateCourseRiskSummary({
        course,
        cohortStudents,
        meta: course.meta,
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
