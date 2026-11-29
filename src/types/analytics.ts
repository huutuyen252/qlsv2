import type {
  AcademicClassification,
  AttendancePolicyConfig,
  AttendanceWarningLevel,
  CourseSectionStatus,
  GradeLetter,
  GradeResultStatus,
  GradeStatus,
  UserRole,
} from './index';

// ============================================================================
// PHASE 3.7.1 — ANALYTICS FOUNDATION CONTRACTS (READ-ONLY PROJECTION LAYER)
// ============================================================================

export const ANALYTICS_RISK_TIERS = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export type AnalyticsRiskTier = (typeof ANALYTICS_RISK_TIERS)[number];

export const ANALYTICS_CACHE_DOMAINS = [
  'student',
  'course',
  'courses_list',
  'faculty',
  'faculties_list',
  'institution',
  'risk',
  'risk_overview',
  'risk_students_list',
  'risk_student',
  'risk_course',
] as const;
export type AnalyticsCacheDomain = (typeof ANALYTICS_CACHE_DOMAINS)[number];

export const ANALYTICS_RISK_RULE_IDS = [
  'RISK-ATT-01',
  'RISK-BAN-02',
  'RISK-STR-03',
  'RISK-INACT-04',
  'RISK-GPA-05',
  'RISK-FAIL-06',
] as const;
export type RiskRuleId = (typeof ANALYTICS_RISK_RULE_IDS)[number];

export const RISK_EVIDENCE_TYPES = [
  'ATTENDANCE_RECORD',
  'ATTENDANCE_SESSION',
  'ENROLLMENT',
  'GRADE',
  'GPA_TRAJECTORY',
] as const;
export type RiskEvidenceType = (typeof RISK_EVIDENCE_TYPES)[number];

export const RISK_STUDENT_SORT_FIELDS = [
  'riskScore',
  'examBarredCount',
  'lowestAttendanceRatePct',
  'consecutiveAbsencesMax',
  'semesterGpa4',
  'maSV',
] as const;
export type RiskStudentSortField = (typeof RISK_STUDENT_SORT_FIELDS)[number];

export const ANALYTICS_ASSESSMENT_NATURE = 'OBSERVED_FACTS_ONLY' as const;
export type AnalyticsAssessmentNature = typeof ANALYTICS_ASSESSMENT_NATURE;

export const ANALYTICS_SCOPE_TYPES = ['GLOBAL', 'FACULTY', 'LECTURER', 'STUDENT'] as const;
export type AnalyticsScopeType = (typeof ANALYTICS_SCOPE_TYPES)[number];

export const ANALYTICS_REPORT_PERIODS = [
  'DAILY',
  'WEEKLY',
  'MONTHLY',
  'SEMESTER',
  'ACADEMIC_YEAR',
] as const;
export type AnalyticsReportPeriod = (typeof ANALYTICS_REPORT_PERIODS)[number];

export const COURSE_ANALYTICS_SORT_FIELDS = [
  'sectionCode',
  'attendanceRatePct',
  'examBarredRatePct',
  'fillRatePct',
  'passRatePct',
  'dfwRatePct',
  'enrolledCount',
] as const;
export type CourseAnalyticsSortField = (typeof COURSE_ANALYTICS_SORT_FIELDS)[number];

export const FACULTY_ANALYTICS_SORT_FIELDS = [
  'facultyName',
  'facultyHealthScore',
  'facultyAttendanceRatePct',
  'overallPassRatePct',
  'overallDfwRatePct',
  'highRiskStudentRatePct',
  'activeStudentsCount',
] as const;
export type FacultyAnalyticsSortField = (typeof FACULTY_ANALYTICS_SORT_FIELDS)[number];

export type AnalyticsSortOrder = 'asc' | 'desc';

export const ANALYTICS_CANONICAL_SOURCE_TABLES = [
  'course_sections',
  'enrollments',
  'attendance_sessions',
  'attendance_records',
  'grades',
] as const;
export type AnalyticsCanonicalSourceTable = (typeof ANALYTICS_CANONICAL_SOURCE_TABLES)[number];

// ============================================================================
// 1. ANALYTICS POLICY LAYER CONTRACTS
// ============================================================================

export interface AnalyticsRiskWeights {
  attendanceWeight: number;
  inactivityStreakWeight: number;
  gpaWeight: number;
  failureRetakeWeight: number;
}

export interface AnalyticsHealthWeights {
  healthAttendanceWeight: number;
  healthPassRateWeight: number;
  healthGpaWeight: number;
  healthRetentionWeight: number;
}

export interface AnalyticsRiskTierThresholds {
  mediumMinScore: number;
  highMinScore: number;
  criticalMinScore: number;
}

export interface AnalyticsRiskSubScores {
  attendanceWarningMedium: number;
  attendanceCriticalHigh: number;
  imminentExamBanHigh: number;
  examBarredCritical: number;
  consecutiveAbsenceMedium: number;
  consecutiveAbsenceHigh: number;
  allCoursesAbsentHigh: number;
  inactivityHigh: number;
  inactivityCritical: number;
  gpaDeclineMedium: number;
  gpaWarningOrDeclineHigh: number;
  gpaCritical: number;
  failureOrRetakeHigh: number;
  retakeCritical: number;
}

export interface AnalyticsRiskPolicyConfig {
  /** Monotonic version number embedded in every cache key and response metadata */
  version: number;
  policyName: string;
  effectiveFrom: string;
  /** Canonical Quy chế 1348 attendance policy reused verbatim from Phase 3.5 */
  attendancePolicy: Readonly<AttendancePolicyConfig>;
  /** Exam ban imminent buffer threshold (missed periods remaining <= threshold) */
  imminentExamBanBufferPeriods: number;
  /** Consecutive absence thresholds */
  consecutiveAbsenceMedium: number;
  consecutiveAbsenceHigh: number;
  allCoursesAbsentDaysHigh: number;
  /** Enrollment inactivity thresholds (LOCKED sessions with 0 present/late) */
  inactivityHighMinLockedSessions: number;
  inactivityCriticalMinLockedSessions: number;
  /** GPA trajectory & academic warning thresholds (scale 4.0) */
  gpaDeclineMediumDelta: number;
  gpaDeclineHighDelta: number;
  gpaWarningThreshold4: number;
  gpaCriticalThreshold4: number;
  /** Course failure & retake thresholds */
  recentFailedCoursesHigh: number;
  retakeAttemptHigh: number;
  retakeAttemptCritical: number;
  /** Policy-driven sub-score points (0-100) for each rule severity — zero hardcoded scoring in engine */
  riskSubScores: Readonly<AnalyticsRiskSubScores>;
  /** Composite risk weights (must sum to 1.00) */
  riskWeights: Readonly<AnalyticsRiskWeights>;
  /** Composite tier cutoffs (0-100) */
  riskTierThresholds: Readonly<AnalyticsRiskTierThresholds>;
  /** Program / Faculty Health Score weights (must sum to 1.00) */
  healthWeights: Readonly<AnalyticsHealthWeights>;
  /** Operational SLA: hours after sessionDate before an OPEN session is overdue */
  sessionLockOverdueHours: number;
  /** Future extensibility hook for faculty-specific policy overrides */
  facultyOverrides?: Readonly<Record<string, Readonly<Partial<AnalyticsRiskPolicyOverride>>>>;
}

export interface AnalyticsRiskPolicyOverride {
  imminentExamBanBufferPeriods?: number;
  consecutiveAbsenceMedium?: number;
  consecutiveAbsenceHigh?: number;
  gpaWarningThreshold4?: number;
  sessionLockOverdueHours?: number;
}

export interface AnalyticsPolicyEnvelope {
  policy: Readonly<AnalyticsRiskPolicyConfig>;
  policyVersion: number;
  policyHash: string;
  readOnly: true;
  canonicalSources: readonly AnalyticsCanonicalSourceTable[];
}

// ============================================================================
// 2. ACCESS SCOPE & QUERY LAYER CONTRACTS
// ============================================================================

export interface AnalyticsActorContext {
  userId: string;
  username: string;
  role: UserRole;
  studentCode?: string | null;
  faculty?: string | null;
  permissions?: {
    canViewFacultyAnalytics?: boolean;
    canViewAcademicOfficeAnalytics?: boolean;
    canViewExecutiveAnalytics?: boolean;
    canExportAnalytics?: boolean;
  };
}

export interface AnalyticsAccessScope {
  scopeType: AnalyticsScopeType;
  /** Deterministic cache-safe key isolating tenants/scopes */
  scopeKey: string;
  /** Normalized faculty key when scopeType === 'FACULTY' */
  facultyKey?: string;
  /** Display name of the faculty when scopeType === 'FACULTY' */
  facultyName?: string;
  lecturerId?: string;
  studentCode?: string;
  canBypassCache: boolean;
}

export interface AnalyticsCommonFilter {
  hocKyId?: string;
  namHocId?: string;
  khoa?: string;
  nganh?: string;
  maMH?: string;
  courseSectionId?: string;
  lecturerId?: string;
  status?: CourseSectionStatus;
  search?: string;
  fresh?: boolean;
}

export interface AnalyticsPaginationQuery {
  page: number;
  limit: number;
}

export interface AnalyticsPaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface AnalyticsPaginatedResult<T> {
  items: T[];
  pagination: AnalyticsPaginationMeta;
  appliedFilters: Record<string, string | number | boolean | null>;
  sortBy: string;
  sortOrder: AnalyticsSortOrder;
  meta: AnalyticsMeta;
}

export interface AnalyticsMeta {
  policyVersion: number;
  policyHash: string;
  computedAt: string;
  hocKyId: string | null;
  namHocId: string | null;
  scopeType: AnalyticsScopeType;
  dataCoveragePct: number;
  sourceTables: readonly AnalyticsCanonicalSourceTable[];
}

export interface AnalyticsServiceResult<T> {
  success: boolean;
  httpStatus: number;
  code?: string;
  message?: string;
  data?: T;
  cacheStatus?: 'HIT' | 'MISS';
}

// ============================================================================
// 3. CORE ANALYTICS OBJECTS (5 OFFICIAL CONTRACTS)
// ============================================================================

export interface StudentCourseAnalyticsBreakdown {
  enrollmentId: string;
  courseSectionId: string;
  sectionCode: string;
  maMH: string;
  tenMH: string;
  soTinChi: number;
  hocKyId: string;
  namHocId: string;
  enrollmentStatus: string;
  attemptNumber: number;
  attendanceRatePct: number;
  plannedPeriods: number;
  heldPeriods: number;
  missedPeriods: number;
  excusedMissedPeriods: number;
  unexcusedMissedPeriods: number;
  lateCount: number;
  absenceBufferPeriods: number;
  warningLevel: AttendanceWarningLevel;
  gradeStatus: GradeStatus | null;
  totalScore10: number | null;
  letterGrade: GradeLetter | null;
  resultStatus: GradeResultStatus | null;
}

export interface StudentAnalyticsSummary {
  maSV: string;
  hoTen: string;
  lop: string;
  khoa: string;
  facultyKey: string;
  nganh: string;
  trangThai: string;
  enrolledSectionsCount: number;
  activeSectionsCount: number;
  completedSectionsCount: number;
  withdrawnSectionsCount: number;
  retakeSectionsCount: number;
  registeredCredits: number;
  passedCredits: number;
  overallAttendanceRatePct: number;
  totalPlannedPeriods: number;
  totalHeldPeriods: number;
  totalMissedPeriods: number;
  excusedMissedPeriods: number;
  unexcusedMissedPeriods: number;
  lateCount: number;
  minAbsenceBufferPeriods: number | null;
  highestAttendanceWarningLevel: AttendanceWarningLevel;
  warningSectionsCount: number;
  criticalSectionsCount: number;
  examBarredSectionsCount: number;
  semesterGpa4: number | null;
  semesterGpa10: number | null;
  previousSemesterGpa4: number | null;
  gpaDelta4: number | null;
  cumulativeGpa4: number | null;
  cumulativeGpa10: number | null;
  academicClassification: AcademicClassification;
  finalizedGradesCount: number;
  failedGradesCount: number;
  courseBreakdown: StudentCourseAnalyticsBreakdown[];
  riskTier: AnalyticsRiskTier;
  riskScore: number;
  triggeredRuleIds: string[];
  meta: AnalyticsMeta;
}

export interface CourseAnalyticsSummary {
  courseSectionId: string;
  sectionCode: string;
  sectionName: string;
  maMH: string;
  tenMH: string;
  soTinChi: number;
  hocKyId: string;
  namHocId: string;
  khoa: string;
  facultyKey: string;
  lecturerId: string | null;
  lecturerName: string | null;
  status: CourseSectionStatus;
  maxCapacity: number;
  minCapacity: number;
  enrolledCount: number;
  activeEnrollmentsCount: number;
  withdrawnCount: number;
  retakeCount: number;
  fillRatePct: number;
  retakeRatePct: number;
  totalSessions: number;
  lockedSessions: number;
  openSessions: number;
  overdueOpenSessions: number;
  cancelledSessions: number;
  sessionLockCompliancePct: number;
  averageAttendanceRatePct: number;
  warningStudentsCount: number;
  criticalStudentsCount: number;
  examBarredStudentsCount: number;
  examBarredRatePct: number;
  draftGradesCount: number;
  submittedGradesCount: number;
  finalizedGradesCount: number;
  gradeCompletionPct: number;
  averageScore10: number | null;
  scoreStdDev10: number | null;
  passRatePct: number | null;
  dfwRatePct: number | null;
  letterDistribution: Record<GradeLetter, number>;
  meta: AnalyticsMeta;
}

export interface BottleneckCourseItem {
  courseSectionId: string;
  sectionCode: string;
  maMH: string;
  tenMH: string;
  enrolledCount: number;
  dfwRatePct: number;
  examBarredRatePct: number;
  averageAttendanceRatePct: number;
}

export interface FacultyAnalyticsSummary {
  facultyCode: string;
  facultyName: string;
  activeStudentsCount: number;
  totalCourseSections: number;
  activeCourseSections: number;
  completedCourseSections: number;
  lecturersCount: number;
  facultyAttendanceRatePct: number;
  sessionLockCompliancePct: number;
  examBarredEnrollmentsCount: number;
  examBarredRatePct: number;
  averageSemesterGpa4: number | null;
  averageCumulativeGpa4: number | null;
  overallPassRatePct: number | null;
  overallDfwRatePct: number | null;
  classificationDistribution: Record<AcademicClassification, number>;
  highRiskStudentsCount: number;
  criticalRiskStudentsCount: number;
  highRiskStudentRatePct: number;
  topBottleneckCourses: BottleneckCourseItem[];
  facultyHealthScore: number;
  meta: AnalyticsMeta;
}

export interface FacultyBenchmarkItem {
  facultyCode: string;
  facultyName: string;
  activeStudentsCount: number;
  totalCourseSections: number;
  facultyAttendanceRatePct: number;
  overallPassRatePct: number | null;
  overallDfwRatePct: number | null;
  highRiskStudentRatePct: number;
  facultyHealthScore: number;
}

export interface InstitutionAnalyticsSummary {
  totalActiveStudents: number;
  totalFaculties: number;
  totalCourseSections: number;
  totalActiveEnrollments: number;
  totalLockedSessions: number;
  totalFinalizedGrades: number;
  institutionAttendanceIndexPct: number;
  overallPassRatePct: number | null;
  overallDfwRatePct: number | null;
  studentRetentionRatePct: number | null;
  academicWarningRatePct: number;
  programHealthScore: number;
  riskDistribution: Record<AnalyticsRiskTier, number>;
  totalExamBarredEnrollments: number;
  dataCompletenessRatePct: number;
  sessionLockCompliancePct: number;
  gradeFinalizationRatePct: number;
  facultyBenchmarks: FacultyBenchmarkItem[];
  meta: AnalyticsMeta;
}

export interface RiskFindingEvidence {
  evidenceType: RiskEvidenceType;
  sourceTables: readonly AnalyticsCanonicalSourceTable[];
  /** Exact dotted key path in AnalyticsRiskPolicyConfig used to evaluate this finding */
  policyField: string;
  enrollmentIds: string[];
  sessionIds: string[];
  recordIds: string[];
  gradeIds: string[];
  /** Strictly factual metrics observed from canonical 3NF records */
  observedFacts: Record<string, string | number | boolean | string[] | null>;
}

export interface RiskIndicatorItem {
  ruleId: RiskRuleId;
  riskLevel: AnalyticsRiskTier;
  assessmentNature: AnalyticsAssessmentNature;
  advisoryOnly: true;
  isDisciplinaryDecision: false;
  observedValue: number | string;
  thresholdValue: number | string;
  courseSectionId?: string | null;
  sectionCode?: string | null;
  summary: string;
  recommendedAction: string;
  evidenceIds: string[];
  evidence: RiskFindingEvidence;
}

export interface RiskSubScoresBreakdown {
  attendanceSubScore: number;
  inactivityStreakSubScore: number;
  gpaSubScore: number;
  failureRetakeSubScore: number;
  weightedScore: number;
  hasCriticalTrigger: boolean;
}

export interface RiskStudentSummary {
  maSV: string;
  hoTen: string;
  lop: string;
  khoa: string;
  facultyKey: string;
  nganh: string;
  riskTier: AnalyticsRiskTier;
  riskScore: number;
  primaryRiskCategory: RiskRuleId | 'NONE';
  indicators: RiskIndicatorItem[];
  lowestAttendanceRatePct: number | null;
  minAbsenceBufferPeriods: number | null;
  consecutiveAbsencesMax: number;
  semesterGpa4: number | null;
  gpaDelta4: number | null;
  examBarredCount: number;
  policyVersion: number;
  evaluationFingerprint: string;
  assessmentNature: AnalyticsAssessmentNature;
  advisoryOnly: true;
  isDisciplinaryDecision: false;
  advisoryNotice: string;
  evaluatedAt: string;
}

export interface StudentRiskAssessmentDetail extends RiskStudentSummary {
  subScores: RiskSubScoresBreakdown;
  courseBreakdown: StudentCourseAnalyticsBreakdown[];
  meta: AnalyticsMeta;
}

export interface RiskRuleThresholdBinding {
  riskLevel: AnalyticsRiskTier;
  policyField: string;
  thresholdValue: number | string;
  subScorePolicyField: string;
  subScorePoints: number;
}

export interface RiskRuleDefinition {
  ruleId: RiskRuleId;
  category: 'ATTENDANCE' | 'STREAK_INACTIVITY' | 'GPA' | 'FAILURE_RETAKE';
  name: string;
  description: string;
  sourceTables: readonly AnalyticsCanonicalSourceTable[];
  evidenceType: RiskEvidenceType;
  weightPolicyField: string;
  weightValue: number;
  thresholds: RiskRuleThresholdBinding[];
  assessmentNature: AnalyticsAssessmentNature;
  advisoryOnly: true;
  isDisciplinaryDecision: false;
}

export interface RiskRuleCatalogEnvelope {
  policyVersion: number;
  policyHash: string;
  policyName: string;
  assessmentNature: AnalyticsAssessmentNature;
  advisoryOnly: true;
  isDisciplinaryDecision: false;
  advisoryNotice: string;
  rules: RiskRuleDefinition[];
}

export interface RiskStudentsFilter extends AnalyticsCommonFilter {
  riskTier?: AnalyticsRiskTier;
  ruleId?: RiskRuleId;
  minScore?: number;
}

export interface RiskRuleCountItem {
  ruleId: RiskRuleId;
  triggeredFindingsCount: number;
  affectedStudentsCount: number;
}

export interface RiskFacultyOverviewItem {
  facultyCode: string;
  facultyName: string;
  evaluatedStudentsCount: number;
  highRiskStudentsCount: number;
  criticalRiskStudentsCount: number;
  highAndCriticalRatePct: number;
  examBarredStudentsCount: number;
}

export interface RiskCourseOverviewItem {
  courseSectionId: string;
  sectionCode: string;
  maMH: string;
  tenMH: string;
  facultyCode: string;
  enrolledCount: number;
  highRiskStudentsCount: number;
  criticalRiskStudentsCount: number;
  examBarredStudentsCount: number;
  imminentExamBanStudentsCount: number;
}

export interface RiskOverviewSummary {
  evaluatedStudentsCount: number;
  riskDistribution: Record<AnalyticsRiskTier, number>;
  highAndCriticalStudentsCount: number;
  highAndCriticalRatePct: number;
  totalFindingsCount: number;
  examBarredStudentsCount: number;
  imminentExamBanStudentsCount: number;
  inactivityStudentsCount: number;
  ruleBreakdown: RiskRuleCountItem[];
  topFaculties: RiskFacultyOverviewItem[];
  topCourses: RiskCourseOverviewItem[];
  assessmentNature: AnalyticsAssessmentNature;
  advisoryOnly: true;
  isDisciplinaryDecision: false;
  advisoryNotice: string;
  meta: AnalyticsMeta;
}

export interface CourseRiskSummary {
  courseSectionId: string;
  sectionCode: string;
  sectionName: string;
  maMH: string;
  tenMH: string;
  hocKyId: string;
  namHocId: string;
  khoa: string;
  facultyKey: string;
  lecturerId: string | null;
  lecturerName: string | null;
  evaluatedStudentsCount: number;
  riskDistribution: Record<AnalyticsRiskTier, number>;
  examBarredStudentsCount: number;
  imminentExamBanStudentsCount: number;
  inactivityStudentsCount: number;
  ruleBreakdown: RiskRuleCountItem[];
  prioritizedStudents: RiskStudentSummary[];
  assessmentNature: AnalyticsAssessmentNature;
  advisoryOnly: true;
  isDisciplinaryDecision: false;
  advisoryNotice: string;
  meta: AnalyticsMeta;
}

// ============================================================================
// 4. CACHE & HEALTH OBSERVABILITY CONTRACTS
// ============================================================================

export interface AnalyticsCacheStats {
  enabled: true;
  entriesCount: number;
  maxEntries: number;
  hits: number;
  misses: number;
  inFlightCoalesced: number;
  invalidationsTotal: number;
  evictionsTotal: number;
  lastInvalidatedAt: string | null;
  lastInvalidationEvent: string | null;
  subscribedEvents: readonly string[];
  policyVersion: number;
}

export interface AnalyticsHealthSummary {
  status: 'HEALTHY' | 'DEGRADED';
  readOnlyMode: true;
  legacyAttendanceExcluded: true;
  policyVersion: number;
  policyHash: string;
  dataCoveragePct: number;
  canonicalCounts: {
    students: number;
    courseSections: number;
    enrollments: number;
    attendanceSessions: number;
    lockedSessions: number;
    attendanceRecords: number;
    grades: number;
    finalizedGrades: number;
  };
  cache: AnalyticsCacheStats;
  checkedAt: string;
}

// ============================================================================
// 5. REPORT LAYER CONTRACT (PREPARATION FOR PHASE 3.7.6)
// ============================================================================

export interface AnalyticsReportEnvelope<TPayload = unknown> {
  reportId: string;
  reportCode: string;
  periodType: AnalyticsReportPeriod;
  title: string;
  generatedAt: string;
  generatedBy: string;
  scopeType: AnalyticsScopeType;
  policyVersion: number;
  policyHash: string;
  dataCoveragePct: number;
  sourceTables: readonly AnalyticsCanonicalSourceTable[];
  payload: TPayload;
}
