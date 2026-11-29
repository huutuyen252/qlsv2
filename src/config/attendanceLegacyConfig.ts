import type { Response } from 'express';
import {
  ATTENDANCE_LEGACY_MODES,
  AttendanceLegacyCompatibilityStatus,
  AttendanceLegacyDataSource,
  AttendanceLegacyMode,
  AttendanceLegacyTelemetry,
  LegacyAttendanceHitCategory,
} from '../types';

const warnedInvalidModes = new Set<string>();
const warnedInvalidSunsets = new Set<string>();

/**
 * Decision #4A (Phase 3.6.4): In-memory Legacy Traffic Telemetry counter.
 * Zero DB overhead, evaluated by Admin-only Retirement Readiness Gate & Completion Report.
 */
let legacyTelemetryState: AttendanceLegacyTelemetry = {
  startedAt: new Date().toISOString(),
  totalLegacyRequests: 0,
  readHits: 0,
  writeHits: 0,
  blockedWriteHits: 0,
  retiredHits: 0,
  syncTrainingPointsHits: 0,
  lastHitAt: null,
  lastHitMethod: null,
  lastHitRoute: null,
  lastHitCategory: null,
};

export function recordLegacyAttendanceHit(
  category: LegacyAttendanceHitCategory,
  method: string,
  route: string
): void {
  const now = new Date().toISOString();
  legacyTelemetryState.totalLegacyRequests += 1;
  switch (category) {
    case 'READ':
      legacyTelemetryState.readHits += 1;
      break;
    case 'WRITE':
      legacyTelemetryState.writeHits += 1;
      break;
    case 'BLOCKED_WRITE':
      legacyTelemetryState.blockedWriteHits += 1;
      break;
    case 'RETIRED':
      legacyTelemetryState.retiredHits += 1;
      break;
    case 'SYNC_TRAINING_POINTS':
      legacyTelemetryState.syncTrainingPointsHits += 1;
      break;
  }
  legacyTelemetryState.lastHitAt = now;
  legacyTelemetryState.lastHitMethod = method.toUpperCase();
  legacyTelemetryState.lastHitRoute = route;
  legacyTelemetryState.lastHitCategory = category;
}

export function getAttendanceLegacyTelemetry(): AttendanceLegacyTelemetry {
  return { ...legacyTelemetryState };
}

export function resetAttendanceLegacyTelemetry(): void {
  legacyTelemetryState = {
    startedAt: new Date().toISOString(),
    totalLegacyRequests: 0,
    readHits: 0,
    writeHits: 0,
    blockedWriteHits: 0,
    retiredHits: 0,
    syncTrainingPointsHits: 0,
    lastHitAt: null,
    lastHitMethod: null,
    lastHitRoute: null,
    lastHitCategory: null,
  };
}

export function isValidAttendanceLegacyMode(value: unknown): value is AttendanceLegacyMode {
  return (
    typeof value === 'string' &&
    (ATTENDANCE_LEGACY_MODES as readonly string[]).includes(value.trim().toUpperCase())
  );
}

/**
 * Resolves the active ATTENDANCE_LEGACY_MODE from process.env (ENV-driven).
 * Phase 3.6.4 (Decision #1A): Defaults to 'LEGACY_READ_ONLY' after 100% Frontend Cutover (Phase 3.6.3).
 * Rollback modes ('LEGACY_PRIMARY', 'DUAL_READ_COMPAT') remain fully supported via ENV.
 */
export function resolveAttendanceLegacyMode(): {
  mode: AttendanceLegacyMode;
  modeSource: 'env' | 'default';
} {
  const raw = process.env.ATTENDANCE_LEGACY_MODE;
  if (raw === undefined || raw.trim() === '') {
    return { mode: 'LEGACY_READ_ONLY', modeSource: 'default' };
  }

  const normalized = raw.trim().toUpperCase();
  if ((ATTENDANCE_LEGACY_MODES as readonly string[]).includes(normalized)) {
    return { mode: normalized as AttendanceLegacyMode, modeSource: 'env' };
  }

  if (!warnedInvalidModes.has(raw)) {
    warnedInvalidModes.add(raw);
    console.warn(
      `[AttendanceLegacyConfig] Giá trị ATTENDANCE_LEGACY_MODE="${raw}" không hợp lệ. Tự động fallback về LEGACY_READ_ONLY. Giá trị hợp lệ: ${ATTENDANCE_LEGACY_MODES.join(', ')}.`
    );
  }
  return { mode: 'LEGACY_READ_ONLY', modeSource: 'default' };
}

/**
 * Decision #2A (Phase 3.6.4): Freeze Guard for legacy `diem_danh`.
 * Returns true when mode is LEGACY_READ_ONLY or RETIRED so background entity cascades
 * (student/staff/subject sync) NEVER mutate frozen legacy data or invalidate archive SHA-256.
 */
export function isLegacyAttendanceFrozen(): boolean {
  const { mode } = resolveAttendanceLegacyMode();
  return mode === 'LEGACY_READ_ONLY' || mode === 'RETIRED';
}

/**
 * Parses ATTENDANCE_LEGACY_SUNSET_DATE into an RFC 8594 IMF-fixdate HTTP-date string.
 * Rejects control characters (CR/LF) and invalid dates safely.
 */
export function resolveAttendanceLegacySunsetDate(): string | null {
  const raw = process.env.ATTENDANCE_LEGACY_SUNSET_DATE;
  if (!raw || !raw.trim()) return null;

  const cleaned = raw.replace(/[\r\n]/g, '').trim();
  if (!cleaned) return null;

  const parsedMs = Date.parse(cleaned);
  if (Number.isNaN(parsedMs)) {
    if (!warnedInvalidSunsets.has(cleaned)) {
      warnedInvalidSunsets.add(cleaned);
      console.warn(
        `[AttendanceLegacyConfig] Giá trị ATTENDANCE_LEGACY_SUNSET_DATE="${cleaned}" không hợp lệ (không thể parse thành ngày hợp lệ). Bỏ qua Sunset header.`
      );
    }
    return null;
  }

  return new Date(parsedMs).toUTCString();
}

/**
 * Returns the complete capability & observability snapshot for the active ATTENDANCE_LEGACY_MODE.
 */
export function getAttendanceLegacyConfig(): AttendanceLegacyCompatibilityStatus {
  const { mode, modeSource } = resolveAttendanceLegacyMode();
  const sunsetDate =
    mode === 'DUAL_READ_COMPAT' || mode === 'LEGACY_READ_ONLY'
      ? resolveAttendanceLegacySunsetDate()
      : null;

  switch (mode) {
    case 'LEGACY_PRIMARY':
      return {
        mode,
        modeSource,
        readSource: 'legacy_diem_danh',
        writeEnabled: true,
        syncTrainingPointsSource: 'legacy_diem_danh',
        deprecationHeadersActive: false,
        sunsetDate: null,
      };
    case 'DUAL_READ_COMPAT':
      return {
        mode,
        modeSource,
        readSource: 'dual_read_3nf_plus_unmigrated',
        writeEnabled: true,
        syncTrainingPointsSource: 'dual_read_3nf_plus_unmigrated',
        deprecationHeadersActive: true,
        sunsetDate,
      };
    case 'LEGACY_READ_ONLY':
      return {
        mode,
        modeSource,
        readSource: 'canonical_3nf',
        writeEnabled: false,
        syncTrainingPointsSource: 'canonical_3nf',
        deprecationHeadersActive: true,
        sunsetDate,
      };
    case 'RETIRED':
      return {
        mode,
        modeSource,
        readSource: 'retired',
        writeEnabled: false,
        syncTrainingPointsSource: 'retired',
        deprecationHeadersActive: true,
        sunsetDate: null,
      };
  }
}

export interface LegacyHeaderOptions {
  mode: AttendanceLegacyMode;
  dataSource: AttendanceLegacyDataSource;
  successorPath: string;
  sunsetDate: string | null;
}

/**
 * Applies IETF RFC 9745 (Deprecation), RFC 8594 (Sunset), RFC 8288 (Link),
 * and operational observability headers (X-Attendance-*) to legacy attendance responses.
 */
export function applyLegacyAttendanceHeaders(res: Response, options: LegacyHeaderOptions): void {
  const safeSuccessor = options.successorPath.replace(/[\r\n<>]/g, '').trim();
  res.setHeader('X-Attendance-Legacy-Mode', options.mode);
  res.setHeader('X-Attendance-Data-Source', options.dataSource);

  if (options.mode !== 'LEGACY_PRIMARY') {
    // RFC 9745 Deprecation header
    res.setHeader('Deprecation', 'true');
    // RFC 8288 Link header pointing to canonical v2 successor endpoint
    if (safeSuccessor) {
      res.setHeader('Link', `<${safeSuccessor}>; rel="successor-version"`);
    }
    // RFC 8594 Sunset header (only during active deprecation window, not after retirement)
    if (
      (options.mode === 'DUAL_READ_COMPAT' || options.mode === 'LEGACY_READ_ONLY') &&
      options.sunsetDate
    ) {
      res.setHeader('Sunset', options.sunsetDate);
    }
  }
}
