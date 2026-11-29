import type { AttendanceStatus } from './attendance';

/**
 * Approved 8 conflict categories for Attendance 3NF Migration (Phase 3.6.1).
 */
export const ATTENDANCE_MIGRATION_CONFLICT_TYPES = [
  'ORPHAN_STUDENT',
  'ORPHAN_SUBJECT',
  'MISSING_ENROLLMENT',
  'AMBIGUOUS_ENROLLMENT_MATCH',
  'INVALID_DATE_FORMAT',
  'INVALID_MISSED_PERIODS',
  'DUPLICATE_LEGACY_RECORD',
  'TARGET_SESSION_LOCKED',
] as const;

export type AttendanceMigrationConflictType =
  (typeof ATTENDANCE_MIGRATION_CONFLICT_TYPES)[number];

/**
 * Conflict resolution lifecycle states on `migration_conflict_log` (Decision #3A).
 */
export const MIGRATION_CONFLICT_RESOLUTION_STATUSES = ['OPEN', 'RESOLVED', 'IGNORED'] as const;
export type MigrationConflictResolutionStatus =
  (typeof MIGRATION_CONFLICT_RESOLUTION_STATUSES)[number];

export const ATTENDANCE_MIGRATION_MODES = ['DRY_RUN', 'EXECUTE'] as const;
export type AttendanceMigrationMode = (typeof ATTENDANCE_MIGRATION_MODES)[number];

export const ATTENDANCE_MIGRATION_ENTITY_TYPES = [
  'ATTENDANCE_SESSION',
  'ATTENDANCE_RECORD',
  'ATTENDANCE_MIGRATION_BATCH',
  'ATTENDANCE_LEGACY_ARCHIVE',
] as const;
export type AttendanceMigrationEntityType = (typeof ATTENDANCE_MIGRATION_ENTITY_TYPES)[number];

export interface AttendanceMigrationRunInput {
  /** Optional custom batch identifier (defaults to ATT_MIG_<timestamp>_<rand>) */
  batchId?: string;
  /** Decision #2A: default false (sessions created OPEN); true locks migrated sessions after execute */
  lockAfterMigrate?: boolean;
  /** Optional filter: only migrate legacy rows for specific maSV */
  maSV?: string;
  /** Optional filter: only migrate legacy rows for specific maMH */
  maMH?: string;
}

/**
 * Recommendation #15: Batch execution timing & operator audit metadata.
 */
export interface AttendanceMigrationBatchMetadata {
  batchId: string;
  mode: AttendanceMigrationMode;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  operatorUserId: string;
  operatorUsername: string;
  lockAfterMigrate: boolean;
  filters?: {
    maSV?: string;
    maMH?: string;
  };
}

/**
 * Recommendation #16: Immutable parity report snapshot persisted after each EXECUTE.
 * Enforces invariant: totalLegacyRows === migratedNow + alreadyMigrated + conflictSkipped.
 */
export interface AttendanceMigrationParityReport {
  totalLegacyRows: number;
  migratedNow: number;
  alreadyMigrated: number;
  conflictSkipped: number;
  sessionsCreated: number;
  sessionsReused: number;
  sessionsLocked: number;
  parityVerified: boolean;
  conflictBreakdown: Record<AttendanceMigrationConflictType, number>;
}

export interface AttendanceMigrationConflictItem {
  id: string;
  migrationBatch: string;
  tableName: string;
  recordId: string;
  columnName: string;
  conflictType: AttendanceMigrationConflictType | string;
  rawValue: string;
  expectedReference: string;
  notes: string;
  createdAt: string;
  resolutionStatus: MigrationConflictResolutionStatus;
  resolvedBy: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
}

export interface AttendanceMigrationMappingItem {
  id: string;
  entityType: string;
  sourceTable: string;
  sourceId: string;
  canonicalTable: string;
  canonicalId: string;
  mappingReason: string;
  migrationStatus: string;
  conflictDetails: string | null;
  migratedAt: string;
  batchId?: string | null;
}

export interface AttendanceMigrationPlannedRecord {
  legacyId: string;
  maSV: string;
  maMH: string;
  courseSectionId: string;
  enrollmentId: string;
  sessionDate: string;
  attendanceStatus: AttendanceStatus;
  missedPeriods: number;
  lateMinutes: number;
  excuseReason: string | null;
  markedBy: string | null;
}

export interface AttendanceMigrationPlannedSession {
  sessionKey: string;
  courseSectionId: string;
  sessionDate: string;
  sessionNumber: number;
  periodsCount: number;
  willReuseExisting: boolean;
  existingSessionId: string | null;
  recordCount: number;
}

export interface AttendanceMigrationBatchSnapshot {
  metadata: AttendanceMigrationBatchMetadata;
  parity: AttendanceMigrationParityReport;
  status: 'DRY_RUN' | 'EXECUTED' | 'ROLLED_BACK';
  rolledBackAt?: string | null;
  rolledBackBy?: string | null;
}

export interface AttendanceMigrationRunResult {
  metadata: AttendanceMigrationBatchMetadata;
  parity: AttendanceMigrationParityReport;
  plannedSessions: AttendanceMigrationPlannedSession[];
  plannedRecordsCount: number;
  conflicts: AttendanceMigrationConflictItem[];
}

export interface AttendanceMigrationRollbackResult {
  batchId: string;
  rolledBackAt: string;
  operatorUserId: string;
  operatorUsername: string;
  recordsDeleted: number;
  sessionsDeleted: number;
  sessionsReopenedForRollback: number;
  sessionsPreservedReused: number;
  mappingsUpdated: number;
}

export const ATTENDANCE_LEGACY_MODES = [
  'LEGACY_PRIMARY',
  'DUAL_READ_COMPAT',
  'LEGACY_READ_ONLY',
  'RETIRED',
] as const;
export type AttendanceLegacyMode = (typeof ATTENDANCE_LEGACY_MODES)[number];

export type AttendanceLegacyDataSource =
  | 'legacy_diem_danh'
  | 'dual_read_3nf_plus_unmigrated'
  | 'canonical_3nf'
  | 'blocked_read_only'
  | 'retired';

export interface AttendanceLegacyCompatibilityStatus {
  mode: AttendanceLegacyMode;
  modeSource: 'env' | 'default';
  readSource: 'legacy_diem_danh' | 'dual_read_3nf_plus_unmigrated' | 'canonical_3nf' | 'retired';
  writeEnabled: boolean;
  syncTrainingPointsSource:
    | 'legacy_diem_danh'
    | 'dual_read_3nf_plus_unmigrated'
    | 'canonical_3nf'
    | 'retired';
  deprecationHeadersActive: boolean;
  sunsetDate: string | null;
}

export interface AttendanceCutoverReadiness {
  readyForDualRead: boolean;
  readyForReadOnly: boolean;
  readyForRetired: boolean;
  unmigratedLegacyRows: number;
  sectionsMissingLecturer: number;
  blockers: string[];
}

export interface AttendanceMigrationStatusReport {
  legacyMode: AttendanceLegacyMode;
  legacyRowsTotal: number;
  canonicalSessionsTotal: number;
  canonicalRecordsTotal: number;
  mappedRecordsActive: number;
  mappedSessionsActive: number;
  conflicts: {
    total: number;
    open: number;
    resolved: number;
    ignored: number;
    byType: Record<string, number>;
  };
  parityReadyForCutover: boolean;
  legacyCompatibility: AttendanceLegacyCompatibilityStatus;
  cutoverReadiness: AttendanceCutoverReadiness;
  batches: AttendanceMigrationBatchSnapshot[];
}

export interface ResolveMigrationConflictInput {
  resolutionStatus: 'RESOLVED' | 'IGNORED';
  resolutionNote: string;
}

export interface SyncTrainingPointsFromAttendanceInput {
  maSV?: string;
  courseSectionId?: string;
  hocKyId?: string;
  namHocId?: string;
  thang?: number;
  nam?: number;
}

export interface SyncTrainingPointsFromAttendanceResult {
  source: 'legacy_diem_danh' | 'dual_read_3nf_plus_unmigrated' | 'canonical_3nf';
  count: number;
  data: any[];
}

// ============================================================================
// PHASE 3.6.4: LEGACY ATTENDANCE RETIREMENT, ARCHIVE & COMPLETION REPORT
// ============================================================================

export type LegacyAttendanceHitCategory =
  | 'READ'
  | 'WRITE'
  | 'BLOCKED_WRITE'
  | 'RETIRED'
  | 'SYNC_TRAINING_POINTS';

export interface AttendanceLegacyTelemetry {
  startedAt: string;
  totalLegacyRequests: number;
  readHits: number;
  writeHits: number;
  blockedWriteHits: number;
  retiredHits: number;
  syncTrainingPointsHits: number;
  lastHitAt: string | null;
  lastHitMethod: string | null;
  lastHitRoute: string | null;
  lastHitCategory: LegacyAttendanceHitCategory | null;
}

export interface AttendanceArchiveInput {
  reason?: string;
  forceReverify?: boolean;
}

export type AttendanceArchiveVerificationState = 'NOT_ARCHIVED' | 'VERIFIED' | 'STALE';

export interface AttendanceArchiveSnapshot {
  archiveBatchId: string;
  sourceTable: 'diem_danh';
  archiveTable: 'diem_danh_archive_phase36';
  archiveFile: string | null;
  storageEngine: 'postgresql' | 'json_fallback';
  archivedAt: string;
  archivedBy: string;
  operatorUserId: string;
  reason: string | null;
  sourceRowCount: number;
  archivedRowCount: number;
  datasetSha256: string;
  verifiedSha256: string;
  checksumVerified: boolean;
  alreadyArchived?: boolean;
}

export interface AttendanceArchiveStatus {
  archived: boolean;
  verificationState: AttendanceArchiveVerificationState;
  archiveTable: 'diem_danh_archive_phase36';
  archiveBatchId: string | null;
  archivedAt: string | null;
  archivedBy: string | null;
  sourceRowCount: number;
  archivedRowCount: number;
  currentDatasetSha256: string;
  archivedDatasetSha256: string | null;
  checksumVerified: boolean;
  archiveStoragePresent: boolean;
}

export type AttendanceRetirementGateId =
  | 'GATE_1_BACKFILL_PARITY'
  | 'GATE_2_ZERO_LEGACY_TRAFFIC'
  | 'GATE_3_LEGACY_WRITE_REMOVAL'
  | 'GATE_4_ARCHIVE_VERIFIED'
  | 'GATE_5_RUNBOOK_AND_SQL_READY';

export type AttendanceRetirementGateStatus = 'PASS' | 'FAIL' | 'PENDING' | 'WARNING';

export interface AttendanceRetirementGateItem {
  id: AttendanceRetirementGateId;
  name: string;
  status: AttendanceRetirementGateStatus;
  summary: string;
  details: Record<string, unknown>;
}

export interface AttendanceRetirementReadinessReport {
  evaluatedAt: string;
  legacyMode: AttendanceLegacyMode;
  modeSource: 'env' | 'default';
  legacyFrozen: boolean;
  readyForReadOnly: boolean;
  readyForArchive: boolean;
  readyForRetired: boolean;
  readyForManualDrop: boolean;
  gates: AttendanceRetirementGateItem[];
  telemetry: AttendanceLegacyTelemetry;
  archive: AttendanceArchiveStatus;
  blockers: string[];
  warnings: string[];
  recommendedNextStep: string;
}

export type AttendanceMigrationProgramStatus =
  | 'IN_PROGRESS'
  | 'READY_FOR_RETIREMENT'
  | 'RETIRED_AND_ARCHIVED';

export interface AttendanceMigrationCompletionReport {
  program: 'PHASE_3_6_ATTENDANCE_MIGRATION';
  generatedAt: string;
  generatedBy: string;
  programStatus: AttendanceMigrationProgramStatus;
  phases: {
    phase361MigrationFramework: 'APPROVED_CLOSED';
    phase362LegacyCompatibility: 'APPROVED_CLOSED';
    phase363FrontendCutover: 'APPROVED_CLOSED';
    phase364LegacyRetirement: 'READY_FOR_CLOSURE' | 'RETIRED_AND_ARCHIVED' | 'IN_PROGRESS';
  };
  dataMetrics: {
    legacyRowsTotal: number;
    canonicalSessionsTotal: number;
    canonicalRecordsTotal: number;
    mappedRecordsActive: number;
    mappedSessionsActive: number;
    unmigratedLegacyRows: number;
  };
  conflictSummary: {
    total: number;
    open: number;
    resolved: number;
    ignored: number;
    byType: Record<string, number>;
  };
  archiveSummary: AttendanceArchiveStatus;
  legacyRuntime: {
    mode: AttendanceLegacyMode;
    modeSource: 'env' | 'default';
    writeEnabled: boolean;
    legacyFrozen: boolean;
    sunsetDate: string | null;
    telemetry: AttendanceLegacyTelemetry;
  };
  gates: AttendanceRetirementGateItem[];
  blockers: string[];
  warnings: string[];
  recommendedNextStep: string;
  batches: AttendanceMigrationBatchSnapshot[];
}


