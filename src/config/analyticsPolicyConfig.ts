import crypto from 'crypto';
import {
  ANALYTICS_ASSESSMENT_NATURE,
  ANALYTICS_CANONICAL_SOURCE_TABLES,
  AnalyticsPolicyEnvelope,
  AnalyticsRiskPolicyConfig,
  AnalyticsRiskTier,
  DEFAULT_ATTENDANCE_POLICY,
  RiskRuleCatalogEnvelope,
  RiskRuleDefinition,
} from '../types';
import { normalizeFacultyName } from '../utils/classHelper';

export const RISK_ADVISORY_NOTICE =
  'Kết quả đánh giá rủi ro chỉ phản ánh dữ liệu đã quan sát thực tế và mang tính tham khảo hỗ trợ học vụ (advisory), không phải dự đoán tương lai, không phải quyết định kỷ luật hay quyết định hành chính.';

// ============================================================================
// PHASE 3.7.1 — ANALYTICS POLICY LAYER (SINGLE SOURCE OF THRESHOLDS & RULES)
// ============================================================================

/**
 * WARNING #1 MANDATE: Shared canonical faculty key normalizer used everywhere in Analytics.
 * Combines official TDNU faculty normalization (Khoa Kỹ thuật cơ sở, Khoa Ô tô, ...)
 * with diacritic-stripped, lowercased slug normalization so comparisons never drift.
 */
export function normalizeFacultyKey(
  rawFaculty: string | undefined | null,
  lop?: string
): string {
  const canonicalDisplay = normalizeFacultyName(rawFaculty, lop);
  if (!canonicalDisplay) return '';
  return canonicalDisplay
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * Resolves a human-readable Vietnamese faculty display name consistently across Analytics.
 */
export function resolveFacultyDisplayName(
  rawFaculty: string | undefined | null,
  lop?: string
): string {
  const canonical = normalizeFacultyName(rawFaculty, lop);
  return canonical || 'Chưa phân khoa';
}

/**
 * Validates that weight vectors sum to 1.00 within floating-point tolerance.
 */
export function validateAnalyticsPolicyWeights(config: AnalyticsRiskPolicyConfig): void {
  const riskSum =
    config.riskWeights.attendanceWeight +
    config.riskWeights.inactivityStreakWeight +
    config.riskWeights.gpaWeight +
    config.riskWeights.failureRetakeWeight;
  if (Math.abs(riskSum - 1.0) > 0.0001) {
    throw new Error(
      `[AnalyticsPolicyConfig] Tổng trọng số rủi ro phải bằng 1.00 (hiện tại: ${riskSum.toFixed(4)}).`
    );
  }

  const healthSum =
    config.healthWeights.healthAttendanceWeight +
    config.healthWeights.healthPassRateWeight +
    config.healthWeights.healthGpaWeight +
    config.healthWeights.healthRetentionWeight;
  if (Math.abs(healthSum - 1.0) > 0.0001) {
    throw new Error(
      `[AnalyticsPolicyConfig] Tổng trọng số sức khỏe chương trình phải bằng 1.00 (hiện tại: ${healthSum.toFixed(4)}).`
    );
  }
}

/**
 * WARNING #2 MANDATE: Immutable, versioned single source of truth for all analytics
 * thresholds, weights, and operational SLAs. Zero hardcoded thresholds allowed in routes/services.
 */
export const DEFAULT_ANALYTICS_RISK_POLICY: Readonly<AnalyticsRiskPolicyConfig> = Object.freeze({
  version: 1,
  policyName: 'TDNU_ACADEMIC_ANALYTICS_V1',
  effectiveFrom: '2026-01-01',
  attendancePolicy: Object.freeze({ ...DEFAULT_ATTENDANCE_POLICY }),
  imminentExamBanBufferPeriods: 3,
  consecutiveAbsenceMedium: 2,
  consecutiveAbsenceHigh: 3,
  allCoursesAbsentDaysHigh: 5,
  inactivityHighMinLockedSessions: 2,
  inactivityCriticalMinLockedSessions: 3,
  gpaDeclineMediumDelta: -0.5,
  gpaDeclineHighDelta: -0.8,
  gpaWarningThreshold4: 2.0,
  gpaCriticalThreshold4: 1.0,
  recentFailedCoursesHigh: 2,
  retakeAttemptHigh: 2,
  retakeAttemptCritical: 3,
  riskSubScores: Object.freeze({
    attendanceWarningMedium: 45,
    attendanceCriticalHigh: 75,
    imminentExamBanHigh: 80,
    examBarredCritical: 100,
    consecutiveAbsenceMedium: 45,
    consecutiveAbsenceHigh: 80,
    allCoursesAbsentHigh: 75,
    inactivityHigh: 75,
    inactivityCritical: 100,
    gpaDeclineMedium: 45,
    gpaWarningOrDeclineHigh: 75,
    gpaCritical: 100,
    failureOrRetakeHigh: 70,
    retakeCritical: 100,
  }),
  riskWeights: Object.freeze({
    attendanceWeight: 0.35,
    inactivityStreakWeight: 0.25,
    gpaWeight: 0.25,
    failureRetakeWeight: 0.15,
  }),
  riskTierThresholds: Object.freeze({
    mediumMinScore: 25,
    highMinScore: 50,
    criticalMinScore: 75,
  }),
  healthWeights: Object.freeze({
    healthAttendanceWeight: 0.3,
    healthPassRateWeight: 0.3,
    healthGpaWeight: 0.25,
    healthRetentionWeight: 0.15,
  }),
  sessionLockOverdueHours: 48,
  facultyOverrides: Object.freeze({}),
});

validateAnalyticsPolicyWeights(DEFAULT_ANALYTICS_RISK_POLICY);

function canonicalizeObjectForHash(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeObjectForHash);
  }
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalizeObjectForHash((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

const DEFAULT_POLICY_HASH = crypto
  .createHash('sha256')
  .update(JSON.stringify(canonicalizeObjectForHash(DEFAULT_ANALYTICS_RISK_POLICY)))
  .digest('hex');

/**
 * Returns the active immutable AnalyticsRiskPolicyConfig.
 * Optional facultyKey resolves future faculty-level overrides cleanly when configured.
 */
export function getAnalyticsRiskPolicy(facultyKey?: string): Readonly<AnalyticsRiskPolicyConfig> {
  if (!facultyKey || !DEFAULT_ANALYTICS_RISK_POLICY.facultyOverrides) {
    return DEFAULT_ANALYTICS_RISK_POLICY;
  }
  const normalizedKey = normalizeFacultyKey(facultyKey);
  const override = DEFAULT_ANALYTICS_RISK_POLICY.facultyOverrides[normalizedKey];
  if (!override) {
    return DEFAULT_ANALYTICS_RISK_POLICY;
  }
  return Object.freeze({
    ...DEFAULT_ANALYTICS_RISK_POLICY,
    ...override,
  });
}

export function getAnalyticsPolicyHash(): string {
  return DEFAULT_POLICY_HASH;
}

export function getAnalyticsPolicyEnvelope(): AnalyticsPolicyEnvelope {
  return {
    policy: DEFAULT_ANALYTICS_RISK_POLICY,
    policyVersion: DEFAULT_ANALYTICS_RISK_POLICY.version,
    policyHash: DEFAULT_POLICY_HASH,
    readOnly: true,
    canonicalSources: ANALYTICS_CANONICAL_SOURCE_TABLES,
  };
}

/**
 * Maps a numeric risk score (0-100) + critical override flag into canonical AnalyticsRiskTier
 * strictly using policy thresholds.
 */
export function resolveRiskTierFromPolicy(
  score: number,
  hasCriticalTrigger: boolean,
  policy: Readonly<AnalyticsRiskPolicyConfig> = DEFAULT_ANALYTICS_RISK_POLICY
): AnalyticsRiskTier {
  if (hasCriticalTrigger || score >= policy.riskTierThresholds.criticalMinScore) {
    return 'CRITICAL';
  }
  if (score >= policy.riskTierThresholds.highMinScore) {
    return 'HIGH';
  }
  if (score >= policy.riskTierThresholds.mediumMinScore) {
    return 'MEDIUM';
  }
  return 'LOW';
}

/**
 * Verifies that a dotted `policyField` path resolves to a defined leaf property
 * inside `AnalyticsRiskPolicyConfig` (used by Evidence Gate & E2E-RISK-05).
 */
export function isValidAnalyticsPolicyField(
  fieldPath: string,
  policy: Readonly<AnalyticsRiskPolicyConfig> = DEFAULT_ANALYTICS_RISK_POLICY
): boolean {
  const clean = (fieldPath || '').trim();
  if (!clean) return false;
  const parts = clean.split('.');
  let current: unknown = policy;
  for (const part of parts) {
    if (
      current === null ||
      current === undefined ||
      typeof current !== 'object' ||
      !Object.prototype.hasOwnProperty.call(current, part)
    ) {
      return false;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current !== undefined && current !== null && typeof current !== 'object';
}

/**
 * Builds the canonical 6-rule catalog strictly bound to `AnalyticsRiskPolicyConfig`.
 * Zero hardcoded thresholds or predictive wording.
 */
export function getAnalyticsRiskRuleCatalog(facultyKey?: string): RiskRuleCatalogEnvelope {
  const policy = getAnalyticsRiskPolicy(facultyKey);
  const rules: RiskRuleDefinition[] = [
    {
      ruleId: 'RISK-ATT-01',
      category: 'ATTENDANCE',
      name: 'Tỷ lệ vắng học vượt ngưỡng cảnh báo chuyên cần',
      description:
        'Đánh giá tỷ lệ số tiết đã vắng trên tổng số tiết chương trình của học phần dựa trên dữ liệu điểm danh 3NF đã ghi nhận.',
      sourceTables: ['enrollments', 'attendance_sessions', 'attendance_records'],
      evidenceType: 'ATTENDANCE_RECORD',
      weightPolicyField: 'riskWeights.attendanceWeight',
      weightValue: policy.riskWeights.attendanceWeight,
      thresholds: [
        {
          riskLevel: 'MEDIUM',
          policyField: 'attendancePolicy.warningCurriculumPct',
          thresholdValue: `>=${policy.attendancePolicy.warningCurriculumPct}%`,
          subScorePolicyField: 'riskSubScores.attendanceWarningMedium',
          subScorePoints: policy.riskSubScores.attendanceWarningMedium,
        },
        {
          riskLevel: 'HIGH',
          policyField: 'attendancePolicy.criticalCurriculumPct',
          thresholdValue: `>=${policy.attendancePolicy.criticalCurriculumPct}%`,
          subScorePolicyField: 'riskSubScores.attendanceCriticalHigh',
          subScorePoints: policy.riskSubScores.attendanceCriticalHigh,
        },
      ],
      assessmentNature: ANALYTICS_ASSESSMENT_NATURE,
      advisoryOnly: true,
      isDisciplinaryDecision: false,
    },
    {
      ruleId: 'RISK-BAN-02',
      category: 'ATTENDANCE',
      name: 'Vượt ngưỡng vắng tối đa hoặc số tiết vắng còn lại ở mức cận ngưỡng',
      description:
        'Đánh giá thực tế số tiết đã vắng so với trần vắng tối đa theo Quy chế 1348 và quỹ tiết được phép nghỉ còn lại.',
      sourceTables: ['enrollments', 'attendance_sessions', 'attendance_records'],
      evidenceType: 'ATTENDANCE_RECORD',
      weightPolicyField: 'riskWeights.attendanceWeight',
      weightValue: policy.riskWeights.attendanceWeight,
      thresholds: [
        {
          riskLevel: 'HIGH',
          policyField: 'imminentExamBanBufferPeriods',
          thresholdValue: `<=${policy.imminentExamBanBufferPeriods} tiết còn lại`,
          subScorePolicyField: 'riskSubScores.imminentExamBanHigh',
          subScorePoints: policy.riskSubScores.imminentExamBanHigh,
        },
        {
          riskLevel: 'CRITICAL',
          policyField: 'attendancePolicy.examBarredCurriculumPct',
          thresholdValue: `>${policy.attendancePolicy.examBarredCurriculumPct}%`,
          subScorePolicyField: 'riskSubScores.examBarredCritical',
          subScorePoints: policy.riskSubScores.examBarredCritical,
        },
      ],
      assessmentNature: ANALYTICS_ASSESSMENT_NATURE,
      advisoryOnly: true,
      isDisciplinaryDecision: false,
    },
    {
      ruleId: 'RISK-STR-03',
      category: 'STREAK_INACTIVITY',
      name: 'Chuỗi buổi vắng không phép liên tiếp hoặc vắng nhiều ngày trên các học phần',
      description:
        'Đếm chính xác chuỗi buổi vắng không phép liên tiếp theo lịch sử buổi học đã ghi nhận và số ngày vắng không có lượt có mặt.',
      sourceTables: ['enrollments', 'attendance_sessions', 'attendance_records'],
      evidenceType: 'ATTENDANCE_SESSION',
      weightPolicyField: 'riskWeights.inactivityStreakWeight',
      weightValue: policy.riskWeights.inactivityStreakWeight,
      thresholds: [
        {
          riskLevel: 'MEDIUM',
          policyField: 'consecutiveAbsenceMedium',
          thresholdValue: `>=${policy.consecutiveAbsenceMedium} buổi liên tiếp`,
          subScorePolicyField: 'riskSubScores.consecutiveAbsenceMedium',
          subScorePoints: policy.riskSubScores.consecutiveAbsenceMedium,
        },
        {
          riskLevel: 'HIGH',
          policyField: 'consecutiveAbsenceHigh',
          thresholdValue: `>=${policy.consecutiveAbsenceHigh} buổi liên tiếp`,
          subScorePolicyField: 'riskSubScores.consecutiveAbsenceHigh',
          subScorePoints: policy.riskSubScores.consecutiveAbsenceHigh,
        },
        {
          riskLevel: 'HIGH',
          policyField: 'allCoursesAbsentDaysHigh',
          thresholdValue: `>=${policy.allCoursesAbsentDaysHigh} ngày vắng toàn bộ học phần`,
          subScorePolicyField: 'riskSubScores.allCoursesAbsentHigh',
          subScorePoints: policy.riskSubScores.allCoursesAbsentHigh,
        },
      ],
      assessmentNature: ANALYTICS_ASSESSMENT_NATURE,
      advisoryOnly: true,
      isDisciplinaryDecision: false,
    },
    {
      ruleId: 'RISK-INACT-04',
      category: 'STREAK_INACTIVITY',
      name: 'Không ghi nhận tham gia học tập sau các buổi điểm danh đã khóa',
      description:
        'Ghi nhận thực tế học phần đang đăng ký có từ N buổi điểm danh ở trạng thái LOCKED trở lên nhưng chưa có lượt có mặt hoặc đi trễ nào.',
      sourceTables: ['enrollments', 'attendance_sessions', 'attendance_records'],
      evidenceType: 'ATTENDANCE_SESSION',
      weightPolicyField: 'riskWeights.inactivityStreakWeight',
      weightValue: policy.riskWeights.inactivityStreakWeight,
      thresholds: [
        {
          riskLevel: 'HIGH',
          policyField: 'inactivityHighMinLockedSessions',
          thresholdValue: `>=${policy.inactivityHighMinLockedSessions} buổi LOCKED không có lượt có mặt`,
          subScorePolicyField: 'riskSubScores.inactivityHigh',
          subScorePoints: policy.riskSubScores.inactivityHigh,
        },
        {
          riskLevel: 'CRITICAL',
          policyField: 'inactivityCriticalMinLockedSessions',
          thresholdValue: `>=${policy.inactivityCriticalMinLockedSessions} buổi LOCKED không có lượt có mặt`,
          subScorePolicyField: 'riskSubScores.inactivityCritical',
          subScorePoints: policy.riskSubScores.inactivityCritical,
        },
      ],
      assessmentNature: ANALYTICS_ASSESSMENT_NATURE,
      advisoryOnly: true,
      isDisciplinaryDecision: false,
    },
    {
      ruleId: 'RISK-GPA-05',
      category: 'GPA',
      name: 'GPA học kỳ dưới ngưỡng cảnh báo hoặc giảm mạnh so với kỳ trước',
      description:
        'Đối chiếu GPA học kỳ thang 4.0 đã chốt (FINALIZED từ gpaEngine) và mức chênh lệch thực tế so với học kỳ liền trước.',
      sourceTables: ['enrollments', 'grades'],
      evidenceType: 'GPA_TRAJECTORY',
      weightPolicyField: 'riskWeights.gpaWeight',
      weightValue: policy.riskWeights.gpaWeight,
      thresholds: [
        {
          riskLevel: 'MEDIUM',
          policyField: 'gpaDeclineMediumDelta',
          thresholdValue: `delta <= ${policy.gpaDeclineMediumDelta}`,
          subScorePolicyField: 'riskSubScores.gpaDeclineMedium',
          subScorePoints: policy.riskSubScores.gpaDeclineMedium,
        },
        {
          riskLevel: 'HIGH',
          policyField: 'gpaWarningThreshold4',
          thresholdValue: `<${policy.gpaWarningThreshold4} (thang 4.0)`,
          subScorePolicyField: 'riskSubScores.gpaWarningOrDeclineHigh',
          subScorePoints: policy.riskSubScores.gpaWarningOrDeclineHigh,
        },
        {
          riskLevel: 'HIGH',
          policyField: 'gpaDeclineHighDelta',
          thresholdValue: `delta <= ${policy.gpaDeclineHighDelta}`,
          subScorePolicyField: 'riskSubScores.gpaWarningOrDeclineHigh',
          subScorePoints: policy.riskSubScores.gpaWarningOrDeclineHigh,
        },
        {
          riskLevel: 'CRITICAL',
          policyField: 'gpaCriticalThreshold4',
          thresholdValue: `<${policy.gpaCriticalThreshold4} (thang 4.0)`,
          subScorePolicyField: 'riskSubScores.gpaCritical',
          subScorePoints: policy.riskSubScores.gpaCritical,
        },
      ],
      assessmentNature: ANALYTICS_ASSESSMENT_NATURE,
      advisoryOnly: true,
      isDisciplinaryDecision: false,
    },
    {
      ruleId: 'RISK-FAIL-06',
      category: 'FAILURE_RETAKE',
      name: 'Số học phần không đạt hoặc số lần học lại đạt ngưỡng cảnh báo',
      description:
        'Tổng hợp thực tế các học phần có kết quả FINALIZED FAILED và các lượt đăng ký học lại từ bảng enrollments và grades.',
      sourceTables: ['enrollments', 'grades'],
      evidenceType: 'GRADE',
      weightPolicyField: 'riskWeights.failureRetakeWeight',
      weightValue: policy.riskWeights.failureRetakeWeight,
      thresholds: [
        {
          riskLevel: 'HIGH',
          policyField: 'recentFailedCoursesHigh',
          thresholdValue: `>=${policy.recentFailedCoursesHigh} học phần không đạt`,
          subScorePolicyField: 'riskSubScores.failureOrRetakeHigh',
          subScorePoints: policy.riskSubScores.failureOrRetakeHigh,
        },
        {
          riskLevel: 'HIGH',
          policyField: 'retakeAttemptHigh',
          thresholdValue: `lần học >=${policy.retakeAttemptHigh} kèm cảnh báo chuyên cần`,
          subScorePolicyField: 'riskSubScores.failureOrRetakeHigh',
          subScorePoints: policy.riskSubScores.failureOrRetakeHigh,
        },
        {
          riskLevel: 'CRITICAL',
          policyField: 'retakeAttemptCritical',
          thresholdValue: `lần học >=${policy.retakeAttemptCritical}`,
          subScorePolicyField: 'riskSubScores.retakeCritical',
          subScorePoints: policy.riskSubScores.retakeCritical,
        },
      ],
      assessmentNature: ANALYTICS_ASSESSMENT_NATURE,
      advisoryOnly: true,
      isDisciplinaryDecision: false,
    },
  ];

  return {
    policyVersion: policy.version,
    policyHash: DEFAULT_POLICY_HASH,
    policyName: policy.policyName,
    assessmentNature: ANALYTICS_ASSESSMENT_NATURE,
    advisoryOnly: true,
    isDisciplinaryDecision: false,
    advisoryNotice: RISK_ADVISORY_NOTICE,
    rules,
  };
}
