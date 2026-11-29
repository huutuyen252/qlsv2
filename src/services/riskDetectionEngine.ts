import crypto from 'crypto';
import {
  ANALYTICS_ASSESSMENT_NATURE,
  ANALYTICS_RISK_RULE_IDS,
  AnalyticsMeta,
  AnalyticsRiskPolicyConfig,
  AnalyticsRiskTier,
  AnalyticsSortOrder,
  CourseAnalyticsSummary,
  CourseRiskSummary,
  RiskCourseOverviewItem,
  RiskFacultyOverviewItem,
  RiskFindingEvidence,
  RiskIndicatorItem,
  RiskOverviewSummary,
  RiskRuleCountItem,
  RiskRuleId,
  RiskStudentSortField,
  RiskStudentSummary,
  RiskSubScoresBreakdown,
  SinhVien,
  StudentCourseAnalyticsBreakdown,
} from '../types';
import {
  getAnalyticsPolicyHash,
  isValidAnalyticsPolicyField,
  normalizeFacultyKey,
  resolveFacultyDisplayName,
  resolveRiskTierFromPolicy,
  RISK_ADVISORY_NOTICE,
} from '../config/analyticsPolicyConfig';
import { roundRate1 } from '../utils/attendanceEngine';
import { getMajorForClass } from '../utils/classHelper';

// ============================================================================
// PHASE 3.7.2 — RISK DETECTION ENGINE (PURE · DETERMINISTIC · EVIDENCE-BASED)
//
// MANDATORY GOVERNANCE INVARIANTS:
//   1. OBSERVED_FACTS_ONLY — Evaluates strictly observed 3NF facts; never predicts.
//   2. ADVISORY_ONLY       — advisoryOnly = true, isDisciplinaryDecision = false.
//   3. EVIDENCE_REQUIRED   — NO EVIDENCE -> NO FINDING (verified via Evidence Gate).
//   4. POLICY_DRIVEN       — 100% thresholds & sub-scores from AnalyticsRiskPolicyConfig.
//   5. DETERMINISTIC       — Same Input -> Same Output & SHA-256 evaluationFingerprint.
// ============================================================================

const RISK_TIER_SEVERITY: Readonly<Record<AnalyticsRiskTier, number>> = Object.freeze({
  LOW: 0,
  MEDIUM: 1,
  HIGH: 2,
  CRITICAL: 3,
});

export interface CourseEnrollmentRiskEvidence {
  enrollmentId: string;
  courseSectionId: string;
  sectionCode: string;
  tenMH: string;
  attemptNumber: number;
  absentRecordIds: string[];
  unexcusedRecordIds: string[];
  lockedSessionIds: string[];
  streakCount: number;
  streakSessionIds: string[];
  streakRecordIds: string[];
  streakDates: string[];
  isInactiveAcrossLockedSessions: boolean;
  gradeId: string | null;
}

export interface StudentRiskEvaluationInput {
  student: SinhVien;
  breakdown: StudentCourseAnalyticsBreakdown[];
  courseEvidenceByEnrollmentId: ReadonlyMap<string, CourseEnrollmentRiskEvidence>;
  consecutiveAbsencesMax: number;
  allCoursesAbsentDates: string[];
  allCoursesAbsentRecordIds: string[];
  allCoursesAbsentSessionIds: string[];
  inactivityMaxLockedSessions: number;
  semesterGpa4: number | null;
  previousSemesterGpa4: number | null;
  gpaDelta4: number | null;
  cumulativeGpa4: number | null;
  gpaContributingGradeIds: string[];
  failedGradesCount: number;
  failedGradeIds: string[];
  failedEnrollmentIds: string[];
  maxRetakeAttempt: number;
  retakeEnrollmentIds: string[];
  policy: Readonly<AnalyticsRiskPolicyConfig>;
  evaluatedAt?: string;
}

export interface RiskIndicatorCandidate {
  ruleId: RiskRuleId;
  riskLevel: AnalyticsRiskTier;
  observedValue: number | string;
  thresholdValue: number | string;
  courseSectionId?: string | null;
  sectionCode?: string | null;
  summary: string;
  recommendedAction: string;
  evidenceIds: string[];
  evidence: RiskFindingEvidence | null | undefined;
}

function dedupeSortedIds(ids: readonly string[] | undefined | null): string[] {
  if (!ids || ids.length === 0) return [];
  const cleanSet = new Set<string>();
  for (const raw of ids) {
    const trimmed = String(raw || '').trim();
    if (trimmed) cleanSet.add(trimmed);
  }
  return Array.from(cleanSet).sort((a, b) => a.localeCompare(b));
}

/**
 * PRINCIPLE #3 — EVIDENCE GATE (NO EVIDENCE -> NO FINDING).
 * Enforces that every emitted RiskIndicatorItem contains:
 *   - evidenceIds.length >= 1
 *   - non-null structured evidence with at least one real 3NF entity ID
 *   - valid policyField matching AnalyticsRiskPolicyConfig
 *   - non-empty observedFacts
 *   - locked governance flags: OBSERVED_FACTS_ONLY, advisoryOnly: true, isDisciplinaryDecision: false
 */
export function verifyAndBuildRiskIndicator(
  candidate: RiskIndicatorCandidate,
  policy: Readonly<AnalyticsRiskPolicyConfig>
): RiskIndicatorItem | null {
  if (!candidate || !candidate.evidence) {
    return null;
  }

  const cleanEvidenceIds = dedupeSortedIds(candidate.evidenceIds);
  if (cleanEvidenceIds.length === 0) {
    return null;
  }

  const ev = candidate.evidence;
  if (!ev.policyField || !isValidAnalyticsPolicyField(ev.policyField, policy)) {
    return null;
  }
  if (!Array.isArray(ev.sourceTables) || ev.sourceTables.length === 0) {
    return null;
  }

  const enrollmentIds = dedupeSortedIds(ev.enrollmentIds);
  const sessionIds = dedupeSortedIds(ev.sessionIds);
  const recordIds = dedupeSortedIds(ev.recordIds);
  const gradeIds = dedupeSortedIds(ev.gradeIds);

  const totalEntityRefs =
    enrollmentIds.length + sessionIds.length + recordIds.length + gradeIds.length;
  if (totalEntityRefs === 0) {
    return null;
  }

  if (!ev.observedFacts || Object.keys(ev.observedFacts).length === 0) {
    return null;
  }

  return {
    ruleId: candidate.ruleId,
    riskLevel: candidate.riskLevel,
    assessmentNature: ANALYTICS_ASSESSMENT_NATURE,
    advisoryOnly: true,
    isDisciplinaryDecision: false,
    observedValue: candidate.observedValue,
    thresholdValue: candidate.thresholdValue,
    courseSectionId: candidate.courseSectionId ?? null,
    sectionCode: candidate.sectionCode ?? null,
    summary: candidate.summary,
    recommendedAction: candidate.recommendedAction,
    evidenceIds: cleanEvidenceIds,
    evidence: {
      evidenceType: ev.evidenceType,
      sourceTables: ev.sourceTables,
      policyField: ev.policyField,
      enrollmentIds,
      sessionIds,
      recordIds,
      gradeIds,
      observedFacts: ev.observedFacts,
    },
  };
}

function compareIndicatorsDeterministically(a: RiskIndicatorItem, b: RiskIndicatorItem): number {
  const sevDiff = RISK_TIER_SEVERITY[b.riskLevel] - RISK_TIER_SEVERITY[a.riskLevel];
  if (sevDiff !== 0) return sevDiff;
  const ruleDiff = a.ruleId.localeCompare(b.ruleId);
  if (ruleDiff !== 0) return ruleDiff;
  const secDiff = (a.courseSectionId || '').localeCompare(b.courseSectionId || '');
  if (secDiff !== 0) return secDiff;
  return (a.evidenceIds[0] || '').localeCompare(b.evidenceIds[0] || '');
}

function computeEvaluationFingerprint(params: {
  maSV: string;
  policyHash: string;
  riskTier: AnalyticsRiskTier;
  riskScore: number;
  subScores: RiskSubScoresBreakdown;
  indicators: RiskIndicatorItem[];
}): string {
  const canonicalPayload = {
    maSV: params.maSV.trim().toLowerCase(),
    policyHash: params.policyHash,
    riskTier: params.riskTier,
    riskScore: params.riskScore,
    subScores: params.subScores,
    indicators: params.indicators.map((ind) => ({
      ruleId: ind.ruleId,
      riskLevel: ind.riskLevel,
      observedValue: ind.observedValue,
      thresholdValue: ind.thresholdValue,
      courseSectionId: ind.courseSectionId || null,
      policyField: ind.evidence.policyField,
      evidenceIds: ind.evidenceIds,
    })),
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonicalPayload)).digest('hex');
}

/**
 * Pure, deterministic, policy-driven student risk evaluation over observed 3NF facts.
 * Same Input -> Same Output (bit-for-bit identical score, tier, indicators, fingerprint).
 */
export function evaluateStudentRisk(input: StudentRiskEvaluationInput): {
  summary: RiskStudentSummary;
  subScores: RiskSubScoresBreakdown;
} {
  const { student, breakdown, courseEvidenceByEnrollmentId, policy } = input;
  const subCfg = policy.riskSubScores;
  const facultyKey = normalizeFacultyKey(student.khoa, student.lop) || 'chua_phan_khoa';
  const facultyName = resolveFacultyDisplayName(student.khoa, student.lop);

  const indicators: RiskIndicatorItem[] = [];
  let attendanceSubScore = 0;
  let inactivityStreakSubScore = 0;
  let gpaSubScore = 0;
  let failureRetakeSubScore = 0;
  let hasCriticalTrigger = false;

  let examBarredCount = 0;
  let lowestAttendanceRatePct: number | null = null;
  let minAbsenceBufferPeriods: number | null = null;

  const pushVerified = (
    candidate: RiskIndicatorCandidate,
    onAccepted: () => void
  ): void => {
    const verified = verifyAndBuildRiskIndicator(candidate, policy);
    if (verified) {
      indicators.push(verified);
      onAccepted();
    }
  };

  // Canonical deterministic ordering of enrollments before rule evaluation
  const orderedBreakdown = [...breakdown].sort((a, b) =>
    a.courseSectionId.localeCompare(b.courseSectionId) ||
    a.enrollmentId.localeCompare(b.enrollmentId)
  );

  // --------------------------------------------------------------------------
  // RULE 1 & RULE 2: RISK-ATT-01 (Attendance) & RISK-BAN-02 (Exam Ban / Buffer)
  // --------------------------------------------------------------------------
  for (const item of orderedBreakdown) {
    if (lowestAttendanceRatePct === null || item.attendanceRatePct < lowestAttendanceRatePct) {
      lowestAttendanceRatePct = item.attendanceRatePct;
    }
    if (minAbsenceBufferPeriods === null || item.absenceBufferPeriods < minAbsenceBufferPeriods) {
      minAbsenceBufferPeriods = item.absenceBufferPeriods;
    }

    const evBundle = courseEvidenceByEnrollmentId.get(item.enrollmentId);
    const absentRecordIds = evBundle ? evBundle.absentRecordIds : [];
    const absenceRatePct = roundRate1(Math.max(0, 100 - item.attendanceRatePct));
    const maxAllowedMissed = Math.floor(
      (item.plannedPeriods * policy.attendancePolicy.examBarredCurriculumPct) / 100
    );

    if (item.warningLevel === 'EXAM_BARRED') {
      examBarredCount += 1;
      pushVerified(
        {
          ruleId: 'RISK-BAN-02',
          riskLevel: 'CRITICAL',
          observedValue: `${absenceRatePct}%`,
          thresholdValue: `>${policy.attendancePolicy.examBarredCurriculumPct}%`,
          courseSectionId: item.courseSectionId,
          sectionCode: item.sectionCode,
          summary: `Đã vắng ${item.missedPeriods}/${item.plannedPeriods} tiết (${absenceRatePct}%) tại học phần ${item.sectionCode} (${item.tenMH}), vượt ngưỡng ${policy.attendancePolicy.examBarredCurriculumPct}% theo cấu hình chuyên cần.`,
          recommendedAction:
            'Đề xuất Phòng Đào tạo và Cố vấn học tập rà soát dữ liệu điểm danh và trao đổi hỗ trợ với sinh viên.',
          evidenceIds: [item.enrollmentId, ...absentRecordIds],
          evidence: {
            evidenceType: 'ATTENDANCE_RECORD',
            sourceTables: ['enrollments', 'attendance_sessions', 'attendance_records'],
            policyField: 'attendancePolicy.examBarredCurriculumPct',
            enrollmentIds: [item.enrollmentId],
            sessionIds: evBundle ? evBundle.lockedSessionIds : [],
            recordIds: absentRecordIds,
            gradeIds: [],
            observedFacts: {
              missedPeriods: item.missedPeriods,
              plannedPeriods: item.plannedPeriods,
              absenceRatePct,
              maxAllowedMissedPeriods: maxAllowedMissed,
              absenceBufferPeriods: item.absenceBufferPeriods,
              warningLevel: item.warningLevel,
            },
          },
        },
        () => {
          attendanceSubScore = Math.max(attendanceSubScore, subCfg.examBarredCritical);
          hasCriticalTrigger = true;
        }
      );
    } else if (
      item.plannedPeriods > 0 &&
      item.missedPeriods > 0 &&
      item.absenceBufferPeriods <= policy.imminentExamBanBufferPeriods
    ) {
      pushVerified(
        {
          ruleId: 'RISK-BAN-02',
          riskLevel: 'HIGH',
          observedValue: item.absenceBufferPeriods,
          thresholdValue: `<=${policy.imminentExamBanBufferPeriods} tiết`,
          courseSectionId: item.courseSectionId,
          sectionCode: item.sectionCode,
          summary: `Đã vắng ${item.missedPeriods}/${item.plannedPeriods} tiết tại ${item.sectionCode} (${item.tenMH}); quỹ tiết được phép nghỉ còn lại là ${item.absenceBufferPeriods} tiết (<= ${policy.imminentExamBanBufferPeriods} tiết).`,
          recommendedAction:
            'Đề xuất thông báo nhắc nhở sinh viên và giảng viên theo dõi sát chuyên cần các buổi học tiếp theo.',
          evidenceIds: [item.enrollmentId, ...absentRecordIds],
          evidence: {
            evidenceType: 'ATTENDANCE_RECORD',
            sourceTables: ['enrollments', 'attendance_sessions', 'attendance_records'],
            policyField: 'imminentExamBanBufferPeriods',
            enrollmentIds: [item.enrollmentId],
            sessionIds: evBundle ? evBundle.lockedSessionIds : [],
            recordIds: absentRecordIds,
            gradeIds: [],
            observedFacts: {
              missedPeriods: item.missedPeriods,
              plannedPeriods: item.plannedPeriods,
              maxAllowedMissedPeriods: maxAllowedMissed,
              absenceBufferPeriods: item.absenceBufferPeriods,
            },
          },
        },
        () => {
          attendanceSubScore = Math.max(attendanceSubScore, subCfg.imminentExamBanHigh);
        }
      );
    } else if (item.warningLevel === 'CRITICAL') {
      pushVerified(
        {
          ruleId: 'RISK-ATT-01',
          riskLevel: 'HIGH',
          observedValue: `${absenceRatePct}%`,
          thresholdValue: `>=${policy.attendancePolicy.criticalCurriculumPct}%`,
          courseSectionId: item.courseSectionId,
          sectionCode: item.sectionCode,
          summary: `Đã vắng ${item.missedPeriods}/${item.plannedPeriods} tiết (${absenceRatePct}%) tại học phần ${item.sectionCode}, đạt mức cảnh báo cao (>= ${policy.attendancePolicy.criticalCurriculumPct}%).`,
          recommendedAction:
            'Đề xuất cố vấn học tập liên hệ trao đổi và hỗ trợ sinh viên duy trì chuyên cần.',
          evidenceIds: [item.enrollmentId, ...absentRecordIds],
          evidence: {
            evidenceType: 'ATTENDANCE_RECORD',
            sourceTables: ['enrollments', 'attendance_sessions', 'attendance_records'],
            policyField: 'attendancePolicy.criticalCurriculumPct',
            enrollmentIds: [item.enrollmentId],
            sessionIds: evBundle ? evBundle.lockedSessionIds : [],
            recordIds: absentRecordIds,
            gradeIds: [],
            observedFacts: {
              missedPeriods: item.missedPeriods,
              plannedPeriods: item.plannedPeriods,
              absenceRatePct,
              warningLevel: item.warningLevel,
            },
          },
        },
        () => {
          attendanceSubScore = Math.max(attendanceSubScore, subCfg.attendanceCriticalHigh);
        }
      );
    } else if (item.warningLevel === 'WARNING') {
      pushVerified(
        {
          ruleId: 'RISK-ATT-01',
          riskLevel: 'MEDIUM',
          observedValue: `${absenceRatePct}%`,
          thresholdValue: `>=${policy.attendancePolicy.warningCurriculumPct}%`,
          courseSectionId: item.courseSectionId,
          sectionCode: item.sectionCode,
          summary: `Đã vắng ${item.missedPeriods}/${item.plannedPeriods} tiết (${absenceRatePct}%) tại học phần ${item.sectionCode}, đạt mức cảnh báo sớm (>= ${policy.attendancePolicy.warningCurriculumPct}%).`,
          recommendedAction:
            'Đề xuất hiển thị nhắc nhở chuyên cần sớm trên bảng điều khiển học tập của sinh viên.',
          evidenceIds: [item.enrollmentId, ...absentRecordIds],
          evidence: {
            evidenceType: 'ATTENDANCE_RECORD',
            sourceTables: ['enrollments', 'attendance_sessions', 'attendance_records'],
            policyField: 'attendancePolicy.warningCurriculumPct',
            enrollmentIds: [item.enrollmentId],
            sessionIds: evBundle ? evBundle.lockedSessionIds : [],
            recordIds: absentRecordIds,
            gradeIds: [],
            observedFacts: {
              missedPeriods: item.missedPeriods,
              plannedPeriods: item.plannedPeriods,
              absenceRatePct,
              warningLevel: item.warningLevel,
            },
          },
        },
        () => {
          attendanceSubScore = Math.max(attendanceSubScore, subCfg.attendanceWarningMedium);
        }
      );
    }

    // ------------------------------------------------------------------------
    // RULE 3A: RISK-STR-03 (Per-section consecutive unexcused absence streak)
    // ------------------------------------------------------------------------
    if (evBundle && evBundle.streakCount >= policy.consecutiveAbsenceHigh) {
      pushVerified(
        {
          ruleId: 'RISK-STR-03',
          riskLevel: 'HIGH',
          observedValue: evBundle.streakCount,
          thresholdValue: `>=${policy.consecutiveAbsenceHigh} buổi`,
          courseSectionId: item.courseSectionId,
          sectionCode: item.sectionCode,
          summary: `Đã ghi nhận vắng không phép ${evBundle.streakCount} buổi liên tiếp tại học phần ${item.sectionCode} (${item.tenMH}).`,
          recommendedAction:
            'Đề xuất cố vấn học tập liên hệ hỏi thăm tình hình học tập và hỗ trợ sinh viên.',
          evidenceIds: [
            item.enrollmentId,
            ...evBundle.streakSessionIds,
            ...evBundle.streakRecordIds,
          ],
          evidence: {
            evidenceType: 'ATTENDANCE_SESSION',
            sourceTables: ['enrollments', 'attendance_sessions', 'attendance_records'],
            policyField: 'consecutiveAbsenceHigh',
            enrollmentIds: [item.enrollmentId],
            sessionIds: evBundle.streakSessionIds,
            recordIds: evBundle.streakRecordIds,
            gradeIds: [],
            observedFacts: {
              consecutiveAbsentSessions: evBundle.streakCount,
              streakDates: evBundle.streakDates,
              sectionCode: item.sectionCode,
            },
          },
        },
        () => {
          inactivityStreakSubScore = Math.max(
            inactivityStreakSubScore,
            subCfg.consecutiveAbsenceHigh
          );
        }
      );
    } else if (evBundle && evBundle.streakCount >= policy.consecutiveAbsenceMedium) {
      pushVerified(
        {
          ruleId: 'RISK-STR-03',
          riskLevel: 'MEDIUM',
          observedValue: evBundle.streakCount,
          thresholdValue: `>=${policy.consecutiveAbsenceMedium} buổi`,
          courseSectionId: item.courseSectionId,
          sectionCode: item.sectionCode,
          summary: `Đã ghi nhận vắng không phép ${evBundle.streakCount} buổi liên tiếp tại học phần ${item.sectionCode} (${item.tenMH}).`,
          recommendedAction:
            'Đề xuất gửi thông báo nhắc nhở tham gia đầy đủ các buổi học kế tiếp.',
          evidenceIds: [
            item.enrollmentId,
            ...evBundle.streakSessionIds,
            ...evBundle.streakRecordIds,
          ],
          evidence: {
            evidenceType: 'ATTENDANCE_SESSION',
            sourceTables: ['enrollments', 'attendance_sessions', 'attendance_records'],
            policyField: 'consecutiveAbsenceMedium',
            enrollmentIds: [item.enrollmentId],
            sessionIds: evBundle.streakSessionIds,
            recordIds: evBundle.streakRecordIds,
            gradeIds: [],
            observedFacts: {
              consecutiveAbsentSessions: evBundle.streakCount,
              streakDates: evBundle.streakDates,
              sectionCode: item.sectionCode,
            },
          },
        },
        () => {
          inactivityStreakSubScore = Math.max(
            inactivityStreakSubScore,
            subCfg.consecutiveAbsenceMedium
          );
        }
      );
    }

    // ------------------------------------------------------------------------
    // RULE 4: RISK-INACT-04 (Observed post-enrollment inactivity across LOCKED sessions)
    // ------------------------------------------------------------------------
    if (evBundle && evBundle.isInactiveAcrossLockedSessions) {
      const lockedCount = evBundle.lockedSessionIds.length;
      if (lockedCount >= policy.inactivityCriticalMinLockedSessions) {
        pushVerified(
          {
            ruleId: 'RISK-INACT-04',
            riskLevel: 'CRITICAL',
            observedValue: lockedCount,
            thresholdValue: `>=${policy.inactivityCriticalMinLockedSessions} buổi LOCKED`,
            courseSectionId: item.courseSectionId,
            sectionCode: item.sectionCode,
            summary: `Không ghi nhận lượt có mặt hoặc đi trễ nào trong ${lockedCount} buổi điểm danh đã khóa tại học phần ${item.sectionCode} (${item.tenMH}).`,
            recommendedAction:
              'Đề xuất Phòng Đào tạo và Cố vấn học tập rà soát thực tế tình trạng tham gia học tập của sinh viên.',
            evidenceIds: [item.enrollmentId, ...evBundle.lockedSessionIds],
            evidence: {
              evidenceType: 'ATTENDANCE_SESSION',
              sourceTables: ['enrollments', 'attendance_sessions', 'attendance_records'],
              policyField: 'inactivityCriticalMinLockedSessions',
              enrollmentIds: [item.enrollmentId],
              sessionIds: evBundle.lockedSessionIds,
              recordIds: evBundle.absentRecordIds,
              gradeIds: [],
              observedFacts: {
                lockedSessionsCount: lockedCount,
                presentOrLateCount: 0,
                sectionCode: item.sectionCode,
              },
            },
          },
          () => {
            inactivityStreakSubScore = Math.max(
              inactivityStreakSubScore,
              subCfg.inactivityCritical
            );
            hasCriticalTrigger = true;
          }
        );
      } else if (lockedCount >= policy.inactivityHighMinLockedSessions) {
        pushVerified(
          {
            ruleId: 'RISK-INACT-04',
            riskLevel: 'HIGH',
            observedValue: lockedCount,
            thresholdValue: `>=${policy.inactivityHighMinLockedSessions} buổi LOCKED`,
            courseSectionId: item.courseSectionId,
            sectionCode: item.sectionCode,
            summary: `Không ghi nhận lượt có mặt hoặc đi trễ nào trong ${lockedCount} buổi điểm danh đã khóa tại học phần ${item.sectionCode} (${item.tenMH}).`,
            recommendedAction:
              'Đề xuất cố vấn học tập liên hệ xác nhận tình trạng tham gia lớp học phần của sinh viên.',
            evidenceIds: [item.enrollmentId, ...evBundle.lockedSessionIds],
            evidence: {
              evidenceType: 'ATTENDANCE_SESSION',
              sourceTables: ['enrollments', 'attendance_sessions', 'attendance_records'],
              policyField: 'inactivityHighMinLockedSessions',
              enrollmentIds: [item.enrollmentId],
              sessionIds: evBundle.lockedSessionIds,
              recordIds: evBundle.absentRecordIds,
              gradeIds: [],
              observedFacts: {
                lockedSessionsCount: lockedCount,
                presentOrLateCount: 0,
                sectionCode: item.sectionCode,
              },
            },
          },
          () => {
            inactivityStreakSubScore = Math.max(inactivityStreakSubScore, subCfg.inactivityHigh);
          }
        );
      }
    }
  }

  // --------------------------------------------------------------------------
  // RULE 3B: RISK-STR-03 (Observed multi-day absence across all active courses)
  // --------------------------------------------------------------------------
  if (input.allCoursesAbsentDates.length >= policy.allCoursesAbsentDaysHigh) {
    pushVerified(
      {
        ruleId: 'RISK-STR-03',
        riskLevel: 'HIGH',
        observedValue: input.allCoursesAbsentDates.length,
        thresholdValue: `>=${policy.allCoursesAbsentDaysHigh} ngày`,
        summary: `Đã ghi nhận vắng không có lượt có mặt trên toàn bộ học phần đã điểm danh trong ${input.allCoursesAbsentDates.length} ngày học.`,
        recommendedAction:
          'Đề xuất cố vấn học tập trao đổi trực tiếp để hỗ trợ sinh viên sắp xếp kế hoạch học tập.',
        evidenceIds: [...input.allCoursesAbsentSessionIds, ...input.allCoursesAbsentRecordIds],
        evidence: {
          evidenceType: 'ATTENDANCE_SESSION',
          sourceTables: ['attendance_sessions', 'attendance_records'],
          policyField: 'allCoursesAbsentDaysHigh',
          enrollmentIds: orderedBreakdown.map((b) => b.enrollmentId),
          sessionIds: input.allCoursesAbsentSessionIds,
          recordIds: input.allCoursesAbsentRecordIds,
          gradeIds: [],
          observedFacts: {
            absentDaysCount: input.allCoursesAbsentDates.length,
            absentDates: [...input.allCoursesAbsentDates].sort(),
          },
        },
      },
      () => {
        inactivityStreakSubScore = Math.max(
          inactivityStreakSubScore,
          subCfg.allCoursesAbsentHigh
        );
      }
    );
  }

  // --------------------------------------------------------------------------
  // RULE 5: RISK-GPA-05 (Observed FINALIZED GPA threshold & semester delta)
  // --------------------------------------------------------------------------
  if (input.semesterGpa4 !== null && input.semesterGpa4 < policy.gpaCriticalThreshold4) {
    pushVerified(
      {
        ruleId: 'RISK-GPA-05',
        riskLevel: 'CRITICAL',
        observedValue: input.semesterGpa4,
        thresholdValue: `<${policy.gpaCriticalThreshold4}`,
        summary: `GPA học kỳ đã chốt là ${input.semesterGpa4} (thang 4.0), thấp hơn ngưỡng ${policy.gpaCriticalThreshold4}.`,
        recommendedAction:
          'Đề xuất cố vấn học tập làm việc trực tiếp cùng sinh viên để xây dựng kế hoạch học tập hỗ trợ.',
        evidenceIds: input.gpaContributingGradeIds,
        evidence: {
          evidenceType: 'GPA_TRAJECTORY',
          sourceTables: ['enrollments', 'grades'],
          policyField: 'gpaCriticalThreshold4',
          enrollmentIds: [],
          sessionIds: [],
          recordIds: [],
          gradeIds: input.gpaContributingGradeIds,
          observedFacts: {
            semesterGpa4: input.semesterGpa4,
            previousSemesterGpa4: input.previousSemesterGpa4,
            gpaDelta4: input.gpaDelta4,
            cumulativeGpa4: input.cumulativeGpa4,
            finalizedGradesBasisCount: input.gpaContributingGradeIds.length,
          },
        },
      },
      () => {
        gpaSubScore = Math.max(gpaSubScore, subCfg.gpaCritical);
        hasCriticalTrigger = true;
      }
    );
  } else if (input.semesterGpa4 !== null && input.semesterGpa4 < policy.gpaWarningThreshold4) {
    pushVerified(
      {
        ruleId: 'RISK-GPA-05',
        riskLevel: 'HIGH',
        observedValue: input.semesterGpa4,
        thresholdValue: `<${policy.gpaWarningThreshold4}`,
        summary: `GPA học kỳ đã chốt là ${input.semesterGpa4} (thang 4.0), thấp hơn ngưỡng ${policy.gpaWarningThreshold4}.`,
        recommendedAction:
          'Đề xuất tư vấn học thuật và rà soát khối lượng tín chỉ đăng ký học kỳ kế tiếp.',
        evidenceIds: input.gpaContributingGradeIds,
        evidence: {
          evidenceType: 'GPA_TRAJECTORY',
          sourceTables: ['enrollments', 'grades'],
          policyField: 'gpaWarningThreshold4',
          enrollmentIds: [],
          sessionIds: [],
          recordIds: [],
          gradeIds: input.gpaContributingGradeIds,
          observedFacts: {
            semesterGpa4: input.semesterGpa4,
            previousSemesterGpa4: input.previousSemesterGpa4,
            gpaDelta4: input.gpaDelta4,
            cumulativeGpa4: input.cumulativeGpa4,
            finalizedGradesBasisCount: input.gpaContributingGradeIds.length,
          },
        },
      },
      () => {
        gpaSubScore = Math.max(gpaSubScore, subCfg.gpaWarningOrDeclineHigh);
      }
    );
  } else if (input.gpaDelta4 !== null && input.gpaDelta4 <= policy.gpaDeclineHighDelta) {
    pushVerified(
      {
        ruleId: 'RISK-GPA-05',
        riskLevel: 'HIGH',
        observedValue: input.gpaDelta4,
        thresholdValue: `<=${policy.gpaDeclineHighDelta}`,
        summary: `GPA học kỳ đã chốt giảm ${Math.abs(input.gpaDelta4)} điểm so với học kỳ liền trước (từ ${input.previousSemesterGpa4} xuống ${input.semesterGpa4}).`,
        recommendedAction:
          'Đề xuất cố vấn học tập rà soát kết quả từng học phần cùng sinh viên để hỗ trợ kịp thời.',
        evidenceIds: input.gpaContributingGradeIds,
        evidence: {
          evidenceType: 'GPA_TRAJECTORY',
          sourceTables: ['enrollments', 'grades'],
          policyField: 'gpaDeclineHighDelta',
          enrollmentIds: [],
          sessionIds: [],
          recordIds: [],
          gradeIds: input.gpaContributingGradeIds,
          observedFacts: {
            semesterGpa4: input.semesterGpa4,
            previousSemesterGpa4: input.previousSemesterGpa4,
            gpaDelta4: input.gpaDelta4,
            finalizedGradesBasisCount: input.gpaContributingGradeIds.length,
          },
        },
      },
      () => {
        gpaSubScore = Math.max(gpaSubScore, subCfg.gpaWarningOrDeclineHigh);
      }
    );
  } else if (input.gpaDelta4 !== null && input.gpaDelta4 <= policy.gpaDeclineMediumDelta) {
    pushVerified(
      {
        ruleId: 'RISK-GPA-05',
        riskLevel: 'MEDIUM',
        observedValue: input.gpaDelta4,
        thresholdValue: `<=${policy.gpaDeclineMediumDelta}`,
        summary: `GPA học kỳ đã chốt giảm ${Math.abs(input.gpaDelta4)} điểm so với học kỳ liền trước (từ ${input.previousSemesterGpa4} xuống ${input.semesterGpa4}).`,
        recommendedAction:
          'Đề xuất theo dõi tiến độ học tập ở các học phần trọng tâm trong học kỳ hiện tại.',
        evidenceIds: input.gpaContributingGradeIds,
        evidence: {
          evidenceType: 'GPA_TRAJECTORY',
          sourceTables: ['enrollments', 'grades'],
          policyField: 'gpaDeclineMediumDelta',
          enrollmentIds: [],
          sessionIds: [],
          recordIds: [],
          gradeIds: input.gpaContributingGradeIds,
          observedFacts: {
            semesterGpa4: input.semesterGpa4,
            previousSemesterGpa4: input.previousSemesterGpa4,
            gpaDelta4: input.gpaDelta4,
            finalizedGradesBasisCount: input.gpaContributingGradeIds.length,
          },
        },
      },
      () => {
        gpaSubScore = Math.max(gpaSubScore, subCfg.gpaDeclineMedium);
      }
    );
  }

  // --------------------------------------------------------------------------
  // RULE 6: RISK-FAIL-06 (Observed FINALIZED FAILED courses & retake attempts)
  // --------------------------------------------------------------------------
  if (input.maxRetakeAttempt >= policy.retakeAttemptCritical) {
    pushVerified(
      {
        ruleId: 'RISK-FAIL-06',
        riskLevel: 'CRITICAL',
        observedValue: input.maxRetakeAttempt,
        thresholdValue: `>=${policy.retakeAttemptCritical}`,
        summary: `Đã ghi nhận học phần đăng ký học ở lần thứ ${input.maxRetakeAttempt} (>= ${policy.retakeAttemptCritical}).`,
        recommendedAction:
          'Đề xuất Khoa và cố vấn học tập hỗ trợ hướng dẫn ôn tập chuyên sâu cho học phần học lại.',
        evidenceIds: [...input.retakeEnrollmentIds, ...input.failedGradeIds],
        evidence: {
          evidenceType: 'ENROLLMENT',
          sourceTables: ['enrollments', 'grades'],
          policyField: 'retakeAttemptCritical',
          enrollmentIds: input.retakeEnrollmentIds,
          sessionIds: [],
          recordIds: [],
          gradeIds: input.failedGradeIds,
          observedFacts: {
            maxRetakeAttempt: input.maxRetakeAttempt,
            failedGradesCount: input.failedGradesCount,
          },
        },
      },
      () => {
        failureRetakeSubScore = Math.max(failureRetakeSubScore, subCfg.retakeCritical);
        hasCriticalTrigger = true;
      }
    );
  } else if (input.failedGradesCount >= policy.recentFailedCoursesHigh) {
    pushVerified(
      {
        ruleId: 'RISK-FAIL-06',
        riskLevel: 'HIGH',
        observedValue: input.failedGradesCount,
        thresholdValue: `>=${policy.recentFailedCoursesHigh} học phần`,
        summary: `Đã ghi nhận ${input.failedGradesCount} học phần có điểm chốt không đạt (>= ${policy.recentFailedCoursesHigh} học phần).`,
        recommendedAction:
          'Đề xuất cố vấn học tập hỗ trợ lập kế hoạch học cải thiện và phụ đạo học thuật.',
        evidenceIds: [...input.failedGradeIds, ...input.failedEnrollmentIds],
        evidence: {
          evidenceType: 'GRADE',
          sourceTables: ['enrollments', 'grades'],
          policyField: 'recentFailedCoursesHigh',
          enrollmentIds: input.failedEnrollmentIds,
          sessionIds: [],
          recordIds: [],
          gradeIds: input.failedGradeIds,
          observedFacts: {
            failedGradesCount: input.failedGradesCount,
            maxRetakeAttempt: input.maxRetakeAttempt,
          },
        },
      },
      () => {
        failureRetakeSubScore = Math.max(failureRetakeSubScore, subCfg.failureOrRetakeHigh);
      }
    );
  } else if (
    input.maxRetakeAttempt >= policy.retakeAttemptHigh &&
    attendanceSubScore >= subCfg.attendanceWarningMedium
  ) {
    pushVerified(
      {
        ruleId: 'RISK-FAIL-06',
        riskLevel: 'HIGH',
        observedValue: input.maxRetakeAttempt,
        thresholdValue: `>=${policy.retakeAttemptHigh}`,
        summary: `Đã ghi nhận đăng ký học lại ở lần thứ ${input.maxRetakeAttempt} đồng thời có cảnh báo chuyên cần trong kỳ.`,
        recommendedAction:
          'Đề xuất cố vấn học tập nhắc nhở chuyên cần và hỗ trợ tiến độ học phần học lại.',
        evidenceIds: [...input.retakeEnrollmentIds, ...input.failedGradeIds],
        evidence: {
          evidenceType: 'ENROLLMENT',
          sourceTables: ['enrollments', 'grades'],
          policyField: 'retakeAttemptHigh',
          enrollmentIds: input.retakeEnrollmentIds,
          sessionIds: [],
          recordIds: [],
          gradeIds: input.failedGradeIds,
          observedFacts: {
            maxRetakeAttempt: input.maxRetakeAttempt,
            attendanceSubScore,
            failedGradesCount: input.failedGradesCount,
          },
        },
      },
      () => {
        failureRetakeSubScore = Math.max(failureRetakeSubScore, subCfg.failureOrRetakeHigh);
      }
    );
  }

  // Deterministic ordering of indicators
  indicators.sort(compareIndicatorsDeterministically);

  const weightedScore = roundRate1(
    attendanceSubScore * policy.riskWeights.attendanceWeight +
      inactivityStreakSubScore * policy.riskWeights.inactivityStreakWeight +
      gpaSubScore * policy.riskWeights.gpaWeight +
      failureRetakeSubScore * policy.riskWeights.failureRetakeWeight
  );

  const subScores: RiskSubScoresBreakdown = {
    attendanceSubScore,
    inactivityStreakSubScore,
    gpaSubScore,
    failureRetakeSubScore,
    weightedScore,
    hasCriticalTrigger,
  };

  const riskTier = resolveRiskTierFromPolicy(weightedScore, hasCriticalTrigger, policy);
  const primaryRiskCategory: RiskRuleId | 'NONE' =
    indicators.length > 0 ? indicators[0].ruleId : 'NONE';
  const evaluationFingerprint = computeEvaluationFingerprint({
    maSV: student.maSV,
    policyHash: getAnalyticsPolicyHash(),
    riskTier,
    riskScore: weightedScore,
    subScores,
    indicators,
  });

  const summary: RiskStudentSummary = {
    maSV: student.maSV,
    hoTen: student.hoTen,
    lop: student.lop,
    khoa: facultyName,
    facultyKey,
    nganh: getMajorForClass(student.lop) || facultyName,
    riskTier,
    riskScore: weightedScore,
    primaryRiskCategory,
    indicators,
    lowestAttendanceRatePct,
    minAbsenceBufferPeriods,
    consecutiveAbsencesMax: input.consecutiveAbsencesMax,
    semesterGpa4: input.semesterGpa4,
    gpaDelta4: input.gpaDelta4,
    examBarredCount,
    policyVersion: policy.version,
    evaluationFingerprint,
    assessmentNature: ANALYTICS_ASSESSMENT_NATURE,
    advisoryOnly: true,
    isDisciplinaryDecision: false,
    advisoryNotice: RISK_ADVISORY_NOTICE,
    evaluatedAt: input.evaluatedAt || new Date().toISOString(),
  };

  return { summary, subScores };
}

/**
 * Deterministic comparator for risk queues (allowlist sort field + fixed tie-breakers).
 */
export function sortRiskStudentsDeterministically(
  items: readonly RiskStudentSummary[],
  sortBy: RiskStudentSortField,
  sortOrder: AnalyticsSortOrder
): RiskStudentSummary[] {
  const dir = sortOrder === 'asc' ? 1 : -1;
  return [...items].sort((a, b) => {
    let primary = 0;
    switch (sortBy) {
      case 'riskScore':
        primary = (a.riskScore - b.riskScore) * dir;
        break;
      case 'examBarredCount':
        primary = (a.examBarredCount - b.examBarredCount) * dir;
        break;
      case 'lowestAttendanceRatePct':
        primary = ((a.lowestAttendanceRatePct ?? 101) - (b.lowestAttendanceRatePct ?? 101)) * dir;
        break;
      case 'consecutiveAbsencesMax':
        primary = (a.consecutiveAbsencesMax - b.consecutiveAbsencesMax) * dir;
        break;
      case 'semesterGpa4':
        primary = ((a.semesterGpa4 ?? 5) - (b.semesterGpa4 ?? 5)) * dir;
        break;
      case 'maSV':
        primary = a.maSV.localeCompare(b.maSV) * dir;
        break;
      default:
        primary = 0;
    }
    if (primary !== 0) return primary;
    if (b.riskScore !== a.riskScore) return b.riskScore - a.riskScore;
    if (b.examBarredCount !== a.examBarredCount) return b.examBarredCount - a.examBarredCount;
    return a.maSV.localeCompare(b.maSV);
  });
}

export function buildRiskRuleBreakdown(
  students: readonly RiskStudentSummary[]
): RiskRuleCountItem[] {
  const findingsCount = new Map<RiskRuleId, number>();
  const studentSets = new Map<RiskRuleId, Set<string>>();

  for (const ruleId of ANALYTICS_RISK_RULE_IDS) {
    findingsCount.set(ruleId, 0);
    studentSets.set(ruleId, new Set<string>());
  }

  for (const s of students) {
    for (const ind of s.indicators) {
      findingsCount.set(ind.ruleId, (findingsCount.get(ind.ruleId) || 0) + 1);
      studentSets.get(ind.ruleId)?.add(s.maSV);
    }
  }

  return ANALYTICS_RISK_RULE_IDS.map((ruleId) => ({
    ruleId,
    triggeredFindingsCount: findingsCount.get(ruleId) || 0,
    affectedStudentsCount: studentSets.get(ruleId)?.size || 0,
  }));
}

export function aggregateRiskOverview(params: {
  students: readonly RiskStudentSummary[];
  courses: readonly CourseAnalyticsSummary[];
  studentsByCourseSectionId: ReadonlyMap<string, readonly RiskStudentSummary[]>;
  meta: AnalyticsMeta;
}): RiskOverviewSummary {
  const { students, courses, studentsByCourseSectionId, meta } = params;
  const riskDistribution: Record<AnalyticsRiskTier, number> = {
    LOW: 0,
    MEDIUM: 0,
    HIGH: 0,
    CRITICAL: 0,
  };

  let totalFindingsCount = 0;
  let examBarredStudentsCount = 0;
  let imminentExamBanStudentsCount = 0;
  let inactivityStudentsCount = 0;

  const facultyBucket = new Map<
    string,
    {
      facultyCode: string;
      facultyName: string;
      evaluated: number;
      high: number;
      critical: number;
      examBarred: number;
    }
  >();

  for (const s of students) {
    riskDistribution[s.riskTier] += 1;
    totalFindingsCount += s.indicators.length;
    if (s.examBarredCount > 0) examBarredStudentsCount += 1;
    if (
      s.indicators.some(
        (ind) =>
          ind.ruleId === 'RISK-BAN-02' &&
          ind.evidence.policyField === 'imminentExamBanBufferPeriods'
      )
    ) {
      imminentExamBanStudentsCount += 1;
    }
    if (s.indicators.some((ind) => ind.ruleId === 'RISK-INACT-04')) {
      inactivityStudentsCount += 1;
    }

    const fb = facultyBucket.get(s.facultyKey) || {
      facultyCode: s.facultyKey,
      facultyName: s.khoa,
      evaluated: 0,
      high: 0,
      critical: 0,
      examBarred: 0,
    };
    fb.evaluated += 1;
    if (s.riskTier === 'HIGH') fb.high += 1;
    if (s.riskTier === 'CRITICAL') fb.critical += 1;
    if (s.examBarredCount > 0) fb.examBarred += 1;
    facultyBucket.set(s.facultyKey, fb);
  }

  const evaluatedStudentsCount = students.length;
  const highAndCriticalStudentsCount = riskDistribution.HIGH + riskDistribution.CRITICAL;
  const highAndCriticalRatePct =
    evaluatedStudentsCount > 0
      ? roundRate1((highAndCriticalStudentsCount / evaluatedStudentsCount) * 100)
      : 0;

  const topFaculties: RiskFacultyOverviewItem[] = Array.from(facultyBucket.values())
    .map((f) => ({
      facultyCode: f.facultyCode,
      facultyName: f.facultyName,
      evaluatedStudentsCount: f.evaluated,
      highRiskStudentsCount: f.high,
      criticalRiskStudentsCount: f.critical,
      highAndCriticalRatePct:
        f.evaluated > 0 ? roundRate1(((f.high + f.critical) / f.evaluated) * 100) : 0,
      examBarredStudentsCount: f.examBarred,
    }))
    .sort(
      (a, b) =>
        b.criticalRiskStudentsCount - a.criticalRiskStudentsCount ||
        b.highAndCriticalRatePct - a.highAndCriticalRatePct ||
        a.facultyCode.localeCompare(b.facultyCode)
    );

  const topCourses: RiskCourseOverviewItem[] = courses
    .map((c) => {
      const cohort = studentsByCourseSectionId.get(c.courseSectionId) || [];
      let high = 0;
      let critical = 0;
      let imminent = 0;
      for (const st of cohort) {
        if (st.riskTier === 'HIGH') high += 1;
        if (st.riskTier === 'CRITICAL') critical += 1;
        if (
          st.indicators.some(
            (ind) =>
              ind.ruleId === 'RISK-BAN-02' &&
              ind.courseSectionId === c.courseSectionId &&
              ind.evidence.policyField === 'imminentExamBanBufferPeriods'
          )
        ) {
          imminent += 1;
        }
      }
      return {
        courseSectionId: c.courseSectionId,
        sectionCode: c.sectionCode,
        maMH: c.maMH,
        tenMH: c.tenMH,
        facultyCode: c.facultyKey,
        enrolledCount: c.enrolledCount,
        highRiskStudentsCount: high,
        criticalRiskStudentsCount: critical,
        examBarredStudentsCount: c.examBarredStudentsCount,
        imminentExamBanStudentsCount: imminent,
      };
    })
    .sort(
      (a, b) =>
        b.criticalRiskStudentsCount - a.criticalRiskStudentsCount ||
        b.examBarredStudentsCount - a.examBarredStudentsCount ||
        b.highRiskStudentsCount - a.highRiskStudentsCount ||
        a.sectionCode.localeCompare(b.sectionCode)
    )
    .slice(0, 10);

  return {
    evaluatedStudentsCount,
    riskDistribution,
    highAndCriticalStudentsCount,
    highAndCriticalRatePct,
    totalFindingsCount,
    examBarredStudentsCount,
    imminentExamBanStudentsCount,
    inactivityStudentsCount,
    ruleBreakdown: buildRiskRuleBreakdown(students),
    topFaculties,
    topCourses,
    assessmentNature: ANALYTICS_ASSESSMENT_NATURE,
    advisoryOnly: true,
    isDisciplinaryDecision: false,
    advisoryNotice: RISK_ADVISORY_NOTICE,
    meta,
  };
}

export function aggregateCourseRiskSummary(params: {
  course: CourseAnalyticsSummary;
  cohortStudents: readonly RiskStudentSummary[];
  meta: AnalyticsMeta;
}): CourseRiskSummary {
  const { course, cohortStudents, meta } = params;
  const riskDistribution: Record<AnalyticsRiskTier, number> = {
    LOW: 0,
    MEDIUM: 0,
    HIGH: 0,
    CRITICAL: 0,
  };

  let examBarredStudentsCount = 0;
  let imminentExamBanStudentsCount = 0;
  let inactivityStudentsCount = 0;

  for (const s of cohortStudents) {
    riskDistribution[s.riskTier] += 1;
    const sectionIndicators = s.indicators.filter(
      (ind) => !ind.courseSectionId || ind.courseSectionId === course.courseSectionId
    );
    if (
      sectionIndicators.some(
        (ind) =>
          ind.ruleId === 'RISK-BAN-02' &&
          ind.evidence.policyField === 'attendancePolicy.examBarredCurriculumPct'
      )
    ) {
      examBarredStudentsCount += 1;
    }
    if (
      sectionIndicators.some(
        (ind) =>
          ind.ruleId === 'RISK-BAN-02' &&
          ind.evidence.policyField === 'imminentExamBanBufferPeriods'
      )
    ) {
      imminentExamBanStudentsCount += 1;
    }
    if (sectionIndicators.some((ind) => ind.ruleId === 'RISK-INACT-04')) {
      inactivityStudentsCount += 1;
    }
  }

  const prioritizedStudents = sortRiskStudentsDeterministically(
    cohortStudents,
    'riskScore',
    'desc'
  );

  return {
    courseSectionId: course.courseSectionId,
    sectionCode: course.sectionCode,
    sectionName: course.sectionName,
    maMH: course.maMH,
    tenMH: course.tenMH,
    hocKyId: course.hocKyId,
    namHocId: course.namHocId,
    khoa: course.khoa,
    facultyKey: course.facultyKey,
    lecturerId: course.lecturerId,
    lecturerName: course.lecturerName,
    evaluatedStudentsCount: cohortStudents.length,
    riskDistribution,
    examBarredStudentsCount,
    imminentExamBanStudentsCount,
    inactivityStudentsCount,
    ruleBreakdown: buildRiskRuleBreakdown(cohortStudents),
    prioritizedStudents,
    assessmentNature: ANALYTICS_ASSESSMENT_NATURE,
    advisoryOnly: true,
    isDisciplinaryDecision: false,
    advisoryNotice: RISK_ADVISORY_NOTICE,
    meta,
  };
}
