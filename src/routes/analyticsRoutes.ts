import { Router, Response } from 'express';
import { PortalAuthRequest, requirePortalAuth } from '../middleware/portalAuth';
import {
  ANALYTICS_RISK_RULE_IDS,
  ANALYTICS_RISK_TIERS,
  AnalyticsActorContext,
  AnalyticsCommonFilter,
  AnalyticsPaginationQuery,
  AnalyticsRiskTier,
  AnalyticsSortOrder,
  COURSE_ANALYTICS_SORT_FIELDS,
  COURSE_SECTION_STATUSES,
  CourseAnalyticsSortField,
  CourseSectionStatus,
  FACULTY_ANALYTICS_SORT_FIELDS,
  FacultyAnalyticsSortField,
  RISK_STUDENT_SORT_FIELDS,
  RiskRuleId,
  RiskStudentSortField,
  RiskStudentsFilter,
} from '../types';
import {
  getAnalyticsHealthSummary,
  getAnalyticsPolicySnapshot,
  getCourseAnalyticsSummary,
  getFacultyAnalyticsSummary,
  getInstitutionAnalyticsSummary,
  getStudentAnalyticsSummary,
  isValidCourseAnalyticsSortField,
  isValidFacultyAnalyticsSortField,
  listCourseAnalyticsSummaries,
  listFacultyAnalyticsSummaries,
} from '../services/analyticsProjectionService';
import {
  getCourseRiskSummary,
  getRiskOverviewSummary,
  getRiskRuleCatalogSnapshot,
  getStudentRiskAssessment,
  isValidRiskStudentSortField,
  listRiskStudentsQueue,
} from '../services/riskQueryService';

// ============================================================================
// PHASE 3.7.1 + 3.7.2 — ANALYTICS & RISK DETECTION REST API (/api/v2/analytics/*)
// STRICT READ-ONLY (GET ONLY) · AUTHZ BEFORE CACHE · WARNING #3 OBSERVABILITY
// ============================================================================

export const analyticsRouter = Router();

const MAX_PAGINATION_LIMIT = 100;
const DEFAULT_PAGINATION_LIMIT = 20;
const MAX_QUERY_STRING_LENGTH = 120;

function buildAnalyticsActor(req: PortalAuthRequest): AnalyticsActorContext {
  const user = req.authUser!;
  return {
    userId: user.id,
    username: user.username,
    role: user.role,
    studentCode: user.studentCode ?? null,
    faculty: user.faculty ?? null,
    permissions: {
      canViewFacultyAnalytics: user.permissions?.canViewFacultyAnalytics,
      canViewAcademicOfficeAnalytics: user.permissions?.canViewAcademicOfficeAnalytics,
      canViewExecutiveAnalytics: user.permissions?.canViewExecutiveAnalytics,
      canExportAnalytics: user.permissions?.canExportAnalytics,
    },
  };
}

function readOptionalQueryString(
  raw: unknown,
  fieldName: string
): { ok: boolean; value?: string; message?: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: undefined };
  }
  if (typeof raw !== 'string') {
    return { ok: false, message: `Tham số '${fieldName}' phải là chuỗi ký tự hợp lệ.` };
  }
  const trimmed = raw.trim();
  if (trimmed.length > MAX_QUERY_STRING_LENGTH) {
    return {
      ok: false,
      message: `Tham số '${fieldName}' vượt quá độ dài tối đa ${MAX_QUERY_STRING_LENGTH} ký tự.`,
    };
  }
  return { ok: true, value: trimmed || undefined };
}

function parseCommonFilter(
  query: Record<string, unknown>
): { ok: boolean; filter?: AnalyticsCommonFilter; message?: string } {
  const fields = [
    'hocKyId',
    'namHocId',
    'khoa',
    'nganh',
    'maMH',
    'courseSectionId',
    'lecturerId',
    'search',
  ] as const;

  const filter: AnalyticsCommonFilter = {};
  for (const field of fields) {
    const parsed = readOptionalQueryString(query[field], field);
    if (!parsed.ok) return { ok: false, message: parsed.message };
    if (parsed.value !== undefined) {
      filter[field] = parsed.value;
    }
  }

  if (query.status !== undefined && query.status !== '') {
    if (
      typeof query.status !== 'string' ||
      !(COURSE_SECTION_STATUSES as readonly string[]).includes(query.status.trim())
    ) {
      return {
        ok: false,
        message: `Trạng thái lớp học phần không hợp lệ. Giá trị hợp lệ: ${COURSE_SECTION_STATUSES.join(', ')}.`,
      };
    }
    filter.status = query.status.trim() as CourseSectionStatus;
  }

  if (query.fresh !== undefined && query.fresh !== '') {
    const rawFresh = String(query.fresh).trim().toLowerCase();
    if (rawFresh !== 'true' && rawFresh !== 'false' && rawFresh !== '1' && rawFresh !== '0') {
      return {
        ok: false,
        message: `Tham số 'fresh' chỉ chấp nhận true hoặc false.`,
      };
    }
    filter.fresh = rawFresh === 'true' || rawFresh === '1';
  }

  return { ok: true, filter };
}

function parsePagination(
  query: Record<string, unknown>
): { ok: boolean; pagination?: AnalyticsPaginationQuery; message?: string } {
  let page = 1;
  let limit = DEFAULT_PAGINATION_LIMIT;

  if (query.page !== undefined && query.page !== '') {
    const parsedPage = Number(query.page);
    if (!Number.isInteger(parsedPage) || parsedPage < 1) {
      return { ok: false, message: 'Tham số page phải là số nguyên >= 1.' };
    }
    page = parsedPage;
  }

  if (query.limit !== undefined && query.limit !== '') {
    const parsedLimit = Number(query.limit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > MAX_PAGINATION_LIMIT) {
      return {
        ok: false,
        message: `Tham số limit phải là số nguyên từ 1 đến ${MAX_PAGINATION_LIMIT}.`,
      };
    }
    limit = parsedLimit;
  }

  return { ok: true, pagination: { page, limit } };
}

function parseSortOrder(
  raw: unknown,
  defaultOrder: AnalyticsSortOrder = 'desc'
): { ok: boolean; value?: AnalyticsSortOrder; message?: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: defaultOrder };
  }
  const clean = String(raw).trim().toLowerCase();
  if (clean !== 'asc' && clean !== 'desc') {
    return { ok: false, message: `Tham số sortOrder chỉ chấp nhận 'asc' hoặc 'desc'.` };
  }
  return { ok: true, value: clean };
}

function parseRiskStudentsFilter(
  query: Record<string, unknown>
): { ok: boolean; filter?: RiskStudentsFilter; message?: string } {
  const base = parseCommonFilter(query);
  if (!base.ok || !base.filter) {
    return { ok: false, message: base.message };
  }

  const filter: RiskStudentsFilter = { ...base.filter };

  if (query.riskTier !== undefined && query.riskTier !== '') {
    const rawTier = typeof query.riskTier === 'string' ? query.riskTier.trim().toUpperCase() : '';
    if (!(ANALYTICS_RISK_TIERS as readonly string[]).includes(rawTier)) {
      return {
        ok: false,
        message: `Tham số 'riskTier' không hợp lệ. Giá trị hợp lệ: ${ANALYTICS_RISK_TIERS.join(', ')}.`,
      };
    }
    filter.riskTier = rawTier as AnalyticsRiskTier;
  }

  if (query.ruleId !== undefined && query.ruleId !== '') {
    const rawRule = typeof query.ruleId === 'string' ? query.ruleId.trim().toUpperCase() : '';
    if (!(ANALYTICS_RISK_RULE_IDS as readonly string[]).includes(rawRule)) {
      return {
        ok: false,
        message: `Tham số 'ruleId' không hợp lệ. Giá trị hợp lệ: ${ANALYTICS_RISK_RULE_IDS.join(', ')}.`,
      };
    }
    filter.ruleId = rawRule as RiskRuleId;
  }

  if (query.minScore !== undefined && query.minScore !== '') {
    const parsedScore = Number(query.minScore);
    if (!Number.isFinite(parsedScore) || parsedScore < 0 || parsedScore > 100) {
      return {
        ok: false,
        message: `Tham số 'minScore' phải là số hợp lệ trong khoảng từ 0 đến 100.`,
      };
    }
    filter.minScore = parsedScore;
  }

  return { ok: true, filter };
}

/**
 * WARNING #3: `X-Analytics-Cache` is strictly for debug/observability and NEVER used for security decisions.
 */
function attachObservabilityCacheHeader(res: Response, cacheStatus?: 'HIT' | 'MISS'): void {
  if (cacheStatus) {
    res.setHeader('X-Analytics-Cache', cacheStatus);
  }
}

// ============================================================================
// 1. GET /api/v2/analytics/policy — Active immutable policy & policyHash
// ============================================================================
analyticsRouter.get('/policy', requirePortalAuth, (_req: PortalAuthRequest, res: Response) => {
  return res.status(200).json({
    success: true,
    data: getAnalyticsPolicySnapshot(),
  });
});

// ============================================================================
// 2. GET /api/v2/analytics/health — Admin-only analytics observability
// ============================================================================
analyticsRouter.get('/health', requirePortalAuth, async (req: PortalAuthRequest, res: Response) => {
  try {
    const actor = buildAnalyticsActor(req);
    const result = await getAnalyticsHealthSummary(actor);
    if (!result.success) {
      return res.status(result.httpStatus).json({
        success: false,
        code: result.code,
        message: result.message,
      });
    }
    return res.status(200).json({
      success: true,
      data: result.data,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      code: 'ANALYTICS_HEALTH_ERROR',
      message: err?.message || 'Lỗi máy chủ khi kiểm tra trạng thái hệ thống phân tích.',
    });
  }
});

// ============================================================================
// 3. GET /api/v2/analytics/students/me — Student self-analytics (Anti-IDOR)
// ============================================================================
analyticsRouter.get(
  '/students/me',
  requirePortalAuth,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildAnalyticsActor(req);
      if (actor.role !== 'STUDENT') {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN_STUDENT_SELF_ONLY',
          message: 'Endpoint /students/me chỉ dành cho tài khoản Sinh viên.',
        });
      }
      const ownCode = (actor.studentCode || actor.username || '').trim();
      if (!ownCode) {
        return res.status(403).json({
          success: false,
          code: 'STUDENT_CODE_NOT_LINKED',
          message: 'Tài khoản sinh viên chưa được liên kết mã sinh viên.',
        });
      }

      const parsedFilter = parseCommonFilter(req.query as Record<string, unknown>);
      if (!parsedFilter.ok) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_ANALYTICS_QUERY',
          message: parsedFilter.message,
        });
      }

      const result = await getStudentAnalyticsSummary(ownCode, parsedFilter.filter, actor);
      if (!result.success) {
        return res.status(result.httpStatus).json({
          success: false,
          code: result.code,
          message: result.message,
        });
      }
      attachObservabilityCacheHeader(res, result.cacheStatus);
      return res.status(200).json({
        success: true,
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STUDENT_ANALYTICS_ERROR',
        message: err?.message || 'Lỗi máy chủ khi tính phân tích sinh viên.',
      });
    }
  }
);

// ============================================================================
// 4. GET /api/v2/analytics/students/:maSV — Scoped student analytics
// ============================================================================
analyticsRouter.get(
  '/students/:maSV',
  requirePortalAuth,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildAnalyticsActor(req);
      const parsedFilter = parseCommonFilter(req.query as Record<string, unknown>);
      if (!parsedFilter.ok) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_ANALYTICS_QUERY',
          message: parsedFilter.message,
        });
      }

      const result = await getStudentAnalyticsSummary(
        String(req.params.maSV || ''),
        parsedFilter.filter,
        actor
      );
      if (!result.success) {
        return res.status(result.httpStatus).json({
          success: false,
          code: result.code,
          message: result.message,
        });
      }
      attachObservabilityCacheHeader(res, result.cacheStatus);
      return res.status(200).json({
        success: true,
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STUDENT_ANALYTICS_ERROR',
        message: err?.message || 'Lỗi máy chủ khi tính phân tích sinh viên.',
      });
    }
  }
);

// ============================================================================
// 5. GET /api/v2/analytics/courses — Paginated course section analytics
// ============================================================================
analyticsRouter.get(
  '/courses',
  requirePortalAuth,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildAnalyticsActor(req);
      const q = req.query as Record<string, unknown>;

      const parsedFilter = parseCommonFilter(q);
      if (!parsedFilter.ok) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_ANALYTICS_QUERY',
          message: parsedFilter.message,
        });
      }

      const parsedPagination = parsePagination(q);
      if (!parsedPagination.ok) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_PAGINATION',
          message: parsedPagination.message,
        });
      }

      const rawSortBy =
        q.sortBy !== undefined && q.sortBy !== '' ? String(q.sortBy).trim() : 'sectionCode';
      if (!isValidCourseAnalyticsSortField(rawSortBy)) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_SORT_FIELD',
          message: `Trường sắp xếp không hợp lệ. Danh sách cho phép: ${COURSE_ANALYTICS_SORT_FIELDS.join(', ')}.`,
        });
      }

      const parsedSortOrder = parseSortOrder(q.sortOrder, 'asc');
      if (!parsedSortOrder.ok) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_SORT_ORDER',
          message: parsedSortOrder.message,
        });
      }

      const result = await listCourseAnalyticsSummaries(
        parsedFilter.filter,
        parsedPagination.pagination,
        {
          sortBy: rawSortBy as CourseAnalyticsSortField,
          sortOrder: parsedSortOrder.value,
        },
        actor
      );
      if (!result.success) {
        return res.status(result.httpStatus).json({
          success: false,
          code: result.code,
          message: result.message,
        });
      }
      attachObservabilityCacheHeader(res, result.cacheStatus);
      return res.status(200).json({
        success: true,
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'COURSE_ANALYTICS_ERROR',
        message: err?.message || 'Lỗi máy chủ khi tính phân tích danh sách lớp học phần.',
      });
    }
  }
);

// ============================================================================
// 6. GET /api/v2/analytics/courses/:courseSectionId — Single section analytics
// ============================================================================
analyticsRouter.get(
  '/courses/:courseSectionId',
  requirePortalAuth,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildAnalyticsActor(req);
      const parsedFilter = parseCommonFilter(req.query as Record<string, unknown>);
      if (!parsedFilter.ok) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_ANALYTICS_QUERY',
          message: parsedFilter.message,
        });
      }

      const result = await getCourseAnalyticsSummary(
        String(req.params.courseSectionId || ''),
        parsedFilter.filter,
        actor
      );
      if (!result.success) {
        return res.status(result.httpStatus).json({
          success: false,
          code: result.code,
          message: result.message,
        });
      }
      attachObservabilityCacheHeader(res, result.cacheStatus);
      return res.status(200).json({
        success: true,
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'COURSE_ANALYTICS_ERROR',
        message: err?.message || 'Lỗi máy chủ khi tính phân tích lớp học phần.',
      });
    }
  }
);

// ============================================================================
// 7. GET /api/v2/analytics/faculties — Paginated faculty analytics
// ============================================================================
analyticsRouter.get(
  '/faculties',
  requirePortalAuth,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildAnalyticsActor(req);
      const q = req.query as Record<string, unknown>;

      const parsedFilter = parseCommonFilter(q);
      if (!parsedFilter.ok) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_ANALYTICS_QUERY',
          message: parsedFilter.message,
        });
      }

      const parsedPagination = parsePagination(q);
      if (!parsedPagination.ok) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_PAGINATION',
          message: parsedPagination.message,
        });
      }

      const rawSortBy =
        q.sortBy !== undefined && q.sortBy !== ''
          ? String(q.sortBy).trim()
          : 'facultyHealthScore';
      if (!isValidFacultyAnalyticsSortField(rawSortBy)) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_SORT_FIELD',
          message: `Trường sắp xếp không hợp lệ. Danh sách cho phép: ${FACULTY_ANALYTICS_SORT_FIELDS.join(', ')}.`,
        });
      }

      const parsedSortOrder = parseSortOrder(q.sortOrder, 'desc');
      if (!parsedSortOrder.ok) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_SORT_ORDER',
          message: parsedSortOrder.message,
        });
      }

      const result = await listFacultyAnalyticsSummaries(
        parsedFilter.filter,
        parsedPagination.pagination,
        {
          sortBy: rawSortBy as FacultyAnalyticsSortField,
          sortOrder: parsedSortOrder.value,
        },
        actor
      );
      if (!result.success) {
        return res.status(result.httpStatus).json({
          success: false,
          code: result.code,
          message: result.message,
        });
      }
      attachObservabilityCacheHeader(res, result.cacheStatus);
      return res.status(200).json({
        success: true,
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'FACULTY_ANALYTICS_ERROR',
        message: err?.message || 'Lỗi máy chủ khi tính phân tích cấp Khoa.',
      });
    }
  }
);

// ============================================================================
// 8. GET /api/v2/analytics/faculties/:facultyCode — Single faculty analytics
// ============================================================================
analyticsRouter.get(
  '/faculties/:facultyCode',
  requirePortalAuth,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildAnalyticsActor(req);
      const parsedFilter = parseCommonFilter(req.query as Record<string, unknown>);
      if (!parsedFilter.ok) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_ANALYTICS_QUERY',
          message: parsedFilter.message,
        });
      }

      const result = await getFacultyAnalyticsSummary(
        String(req.params.facultyCode || ''),
        parsedFilter.filter,
        actor
      );
      if (!result.success) {
        return res.status(result.httpStatus).json({
          success: false,
          code: result.code,
          message: result.message,
        });
      }
      attachObservabilityCacheHeader(res, result.cacheStatus);
      return res.status(200).json({
        success: true,
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'FACULTY_ANALYTICS_ERROR',
        message: err?.message || 'Lỗi máy chủ khi tính phân tích chi tiết Khoa.',
      });
    }
  }
);

// ============================================================================
// 9. GET /api/v2/analytics/institution — Global institution analytics
// ============================================================================
analyticsRouter.get(
  '/institution',
  requirePortalAuth,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildAnalyticsActor(req);
      const parsedFilter = parseCommonFilter(req.query as Record<string, unknown>);
      if (!parsedFilter.ok) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_ANALYTICS_QUERY',
          message: parsedFilter.message,
        });
      }

      const result = await getInstitutionAnalyticsSummary(parsedFilter.filter, actor);
      if (!result.success) {
        return res.status(result.httpStatus).json({
          success: false,
          code: result.code,
          message: result.message,
        });
      }
      attachObservabilityCacheHeader(res, result.cacheStatus);
      return res.status(200).json({
        success: true,
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'INSTITUTION_ANALYTICS_ERROR',
        message: err?.message || 'Lỗi máy chủ khi tính phân tích cấp toàn trường.',
      });
    }
  }
);

// ============================================================================
// PHASE 3.7.2 — RISK DETECTION ENGINE ENDPOINTS (/api/v2/analytics/risk/*)
// OBSERVED_FACTS_ONLY · ADVISORY_ONLY · NO EVIDENCE -> NO FINDING
// ============================================================================

// ============================================================================
// 10. GET /api/v2/analytics/risk/rules — Active policy-bound 6-rule catalog
// ============================================================================
analyticsRouter.get(
  '/risk/rules',
  requirePortalAuth,
  (req: PortalAuthRequest, res: Response) => {
    const actor = buildAnalyticsActor(req);
    return res.status(200).json({
      success: true,
      data: getRiskRuleCatalogSnapshot(actor),
    });
  }
);

// ============================================================================
// 11. GET /api/v2/analytics/risk/overview — Scoped aggregate risk overview
// ============================================================================
analyticsRouter.get(
  '/risk/overview',
  requirePortalAuth,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildAnalyticsActor(req);
      const parsedFilter = parseCommonFilter(req.query as Record<string, unknown>);
      if (!parsedFilter.ok || !parsedFilter.filter) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_RISK_QUERY',
          message: parsedFilter.message,
        });
      }

      const result = await getRiskOverviewSummary(parsedFilter.filter, actor);
      if (!result.success) {
        return res.status(result.httpStatus).json({
          success: false,
          code: result.code,
          message: result.message,
        });
      }
      attachObservabilityCacheHeader(res, result.cacheStatus);
      return res.status(200).json({
        success: true,
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'RISK_OVERVIEW_ERROR',
        message: err?.message || 'Lỗi máy chủ khi tổng hợp cảnh báo học tập.',
      });
    }
  }
);

// ============================================================================
// 12. GET /api/v2/analytics/risk/students — Scoped, filterable risk queue
// ============================================================================
analyticsRouter.get(
  '/risk/students',
  requirePortalAuth,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildAnalyticsActor(req);
      const q = req.query as Record<string, unknown>;

      const parsedFilter = parseRiskStudentsFilter(q);
      if (!parsedFilter.ok || !parsedFilter.filter) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_RISK_QUERY',
          message: parsedFilter.message,
        });
      }

      const parsedPagination = parsePagination(q);
      if (!parsedPagination.ok || !parsedPagination.pagination) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_PAGINATION',
          message: parsedPagination.message,
        });
      }

      const rawSortBy =
        q.sortBy !== undefined && q.sortBy !== '' ? String(q.sortBy).trim() : 'riskScore';
      if (!isValidRiskStudentSortField(rawSortBy)) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_SORT_FIELD',
          message: `Trường sắp xếp không hợp lệ. Danh sách cho phép: ${RISK_STUDENT_SORT_FIELDS.join(', ')}.`,
        });
      }

      const parsedSortOrder = parseSortOrder(q.sortOrder, 'desc');
      if (!parsedSortOrder.ok || !parsedSortOrder.value) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_SORT_ORDER',
          message: parsedSortOrder.message,
        });
      }

      const result = await listRiskStudentsQueue(
        parsedFilter.filter,
        parsedPagination.pagination,
        {
          sortBy: rawSortBy as RiskStudentSortField,
          sortOrder: parsedSortOrder.value,
        },
        actor
      );
      if (!result.success) {
        return res.status(result.httpStatus).json({
          success: false,
          code: result.code,
          message: result.message,
        });
      }
      attachObservabilityCacheHeader(res, result.cacheStatus);
      return res.status(200).json({
        success: true,
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'RISK_STUDENTS_QUEUE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi tải danh sách cảnh báo sinh viên.',
      });
    }
  }
);

// ============================================================================
// 13. GET /api/v2/analytics/risk/students/me — Student self risk report (Anti-IDOR)
// ============================================================================
analyticsRouter.get(
  '/risk/students/me',
  requirePortalAuth,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildAnalyticsActor(req);
      if (actor.role !== 'STUDENT') {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN_STUDENT_SELF_ONLY',
          message: 'Endpoint /risk/students/me chỉ dành cho tài khoản Sinh viên.',
        });
      }
      const ownCode = (actor.studentCode || actor.username || '').trim();
      if (!ownCode) {
        return res.status(403).json({
          success: false,
          code: 'STUDENT_CODE_NOT_LINKED',
          message: 'Tài khoản sinh viên chưa được liên kết mã sinh viên.',
        });
      }

      const parsedFilter = parseCommonFilter(req.query as Record<string, unknown>);
      if (!parsedFilter.ok || !parsedFilter.filter) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_RISK_QUERY',
          message: parsedFilter.message,
        });
      }

      const result = await getStudentRiskAssessment(ownCode, parsedFilter.filter, actor);
      if (!result.success) {
        return res.status(result.httpStatus).json({
          success: false,
          code: result.code,
          message: result.message,
        });
      }
      attachObservabilityCacheHeader(res, result.cacheStatus);
      return res.status(200).json({
        success: true,
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STUDENT_RISK_ERROR',
        message: err?.message || 'Lỗi máy chủ khi đánh giá cảnh báo học tập sinh viên.',
      });
    }
  }
);

// ============================================================================
// 14. GET /api/v2/analytics/risk/students/:maSV — Scoped student risk detail
// ============================================================================
analyticsRouter.get(
  '/risk/students/:maSV',
  requirePortalAuth,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildAnalyticsActor(req);
      const parsedFilter = parseCommonFilter(req.query as Record<string, unknown>);
      if (!parsedFilter.ok || !parsedFilter.filter) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_RISK_QUERY',
          message: parsedFilter.message,
        });
      }

      const result = await getStudentRiskAssessment(
        String(req.params.maSV || ''),
        parsedFilter.filter,
        actor
      );
      if (!result.success) {
        return res.status(result.httpStatus).json({
          success: false,
          code: result.code,
          message: result.message,
        });
      }
      attachObservabilityCacheHeader(res, result.cacheStatus);
      return res.status(200).json({
        success: true,
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STUDENT_RISK_ERROR',
        message: err?.message || 'Lỗi máy chủ khi đánh giá chi tiết cảnh báo sinh viên.',
      });
    }
  }
);

// ============================================================================
// 15. GET /api/v2/analytics/risk/courses/:courseSectionId — Course risk summary
// ============================================================================
analyticsRouter.get(
  '/risk/courses/:courseSectionId',
  requirePortalAuth,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildAnalyticsActor(req);
      const parsedFilter = parseCommonFilter(req.query as Record<string, unknown>);
      if (!parsedFilter.ok || !parsedFilter.filter) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_RISK_QUERY',
          message: parsedFilter.message,
        });
      }

      const result = await getCourseRiskSummary(
        String(req.params.courseSectionId || ''),
        parsedFilter.filter,
        actor
      );
      if (!result.success) {
        return res.status(result.httpStatus).json({
          success: false,
          code: result.code,
          message: result.message,
        });
      }
      attachObservabilityCacheHeader(res, result.cacheStatus);
      return res.status(200).json({
        success: true,
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'COURSE_RISK_ERROR',
        message: err?.message || 'Lỗi máy chủ khi tổng hợp cảnh báo lớp học phần.',
      });
    }
  }
);
