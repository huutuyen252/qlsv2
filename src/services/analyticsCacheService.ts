import crypto from 'crypto';
import {
  AnalyticsCacheDomain,
  AnalyticsCacheStats,
} from '../types';
import type { DataSyncEvent } from '../types/sync';
import { dataSyncEventBus } from './dataSyncService';
import { getAnalyticsRiskPolicy } from '../config/analyticsPolicyConfig';

// ============================================================================
// PHASE 3.7.1 — ANALYTICS CACHE LAYER (TTL + EVENT INVALIDATION + SINGLE FLIGHT)
// ============================================================================

const MAX_CACHE_ENTRIES = 1000;

const DOMAIN_TTL_MS: Readonly<Record<AnalyticsCacheDomain, number>> = Object.freeze({
  student: 60_000, // 60s
  course: 120_000, // 120s
  courses_list: 120_000, // 120s
  faculty: 300_000, // 300s
  faculties_list: 300_000, // 300s
  institution: 300_000, // 300s
  risk: 120_000, // 120s
  risk_overview: 120_000, // 120s
  risk_students_list: 60_000, // 60s
  risk_student: 60_000, // 60s
  risk_course: 90_000, // 90s
});

const SUBSCRIBED_SYNC_EVENTS = [
  'entity.attendance.synced',
  'entity.grade.synced',
  'entity.enrollment.synced',
  'entity.course_section.synced',
  'entity.student.updated',
  'entity.student.deleted',
  'entity.subject.updated',
  'entity.staff.updated',
  'system.reconciled',
] as const;

interface CacheEntry<T = unknown> {
  key: string;
  domain: AnalyticsCacheDomain;
  scopeKey: string;
  tags: Set<string>;
  value: T;
  createdAt: number;
  expiresAt: number;
}

const cacheStore = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<unknown>>();

let statsHits = 0;
let statsMisses = 0;
let statsInFlightCoalesced = 0;
let statsInvalidations = 0;
let statsEvictions = 0;
let lastInvalidatedAt: string | null = null;
let lastInvalidationEvent: string | null = null;
let eventSubscriptionInitialized = false;

function canonicalizeFilterValue(val: unknown): unknown {
  if (val === undefined || val === null || val === '') return undefined;
  if (Array.isArray(val)) {
    return val.map(canonicalizeFilterValue).filter((v) => v !== undefined);
  }
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(val as Record<string, unknown>).sort()) {
      const normalized = canonicalizeFilterValue((val as Record<string, unknown>)[k]);
      if (normalized !== undefined) {
        out[k] = normalized;
      }
    }
    return out;
  }
  return val;
}

/**
 * Deterministic cache key format:
 *   analytics:v{policyVersion}:{domain}:{scopeKey}:{canonicalFilterHash}
 *
 * Embedding `policyVersion` guarantees automatic invalidation when policy v2 ships.
 * Embedding `scopeKey` guarantees strict tenant/RBAC isolation across cache entries.
 */
export function buildAnalyticsCacheKey(params: {
  domain: AnalyticsCacheDomain;
  scopeKey: string;
  filters?: Record<string, unknown>;
  policyVersion?: number;
}): string {
  const version = params.policyVersion ?? getAnalyticsRiskPolicy().version;
  const canonicalFilters = canonicalizeFilterValue(params.filters || {});
  const filterHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(canonicalFilters))
    .digest('hex')
    .slice(0, 16);
  return `analytics:v${version}:${params.domain}:${params.scopeKey}:${filterHash}`;
}

function cloneReadOnlyPayload<T>(payload: T): T {
  try {
    return structuredClone(payload);
  } catch {
    return JSON.parse(JSON.stringify(payload)) as T;
  }
}

function evictOldestIfFull(): void {
  while (cacheStore.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cacheStore.keys().next().value;
    if (!oldestKey) break;
    cacheStore.delete(oldestKey);
    statsEvictions += 1;
  }
}

/**
 * Executes an analytics projection with:
 * - Bounded TTL cache lookup (scoped strictly by scopeKey + policyVersion)
 * - Single-Flight Coalescing to prevent cache stampede on heavy aggregations
 * - Explicit bypass (`bypassCache: true`, permitted ONLY for ADMIN diagnostics)
 */
export async function getOrComputeAnalytics<T>(params: {
  domain: AnalyticsCacheDomain;
  scopeKey: string;
  filters?: Record<string, unknown>;
  tags?: string[];
  bypassCache?: boolean;
  compute: () => Promise<T>;
}): Promise<{ data: T; cacheStatus: 'HIT' | 'MISS' }> {
  const policy = getAnalyticsRiskPolicy();
  const key = buildAnalyticsCacheKey({
    domain: params.domain,
    scopeKey: params.scopeKey,
    filters: params.filters,
    policyVersion: policy.version,
  });
  const now = Date.now();

  if (!params.bypassCache) {
    const cached = cacheStore.get(key);
    if (cached) {
      if (cached.expiresAt > now) {
        // Refresh LRU order
        cacheStore.delete(key);
        cacheStore.set(key, cached);
        statsHits += 1;
        return {
          data: cloneReadOnlyPayload(cached.value as T),
          cacheStatus: 'HIT',
        };
      }
      cacheStore.delete(key);
    }

    const existingPromise = inFlightRequests.get(key);
    if (existingPromise) {
      statsInFlightCoalesced += 1;
      const resolved = (await existingPromise) as T;
      return {
        data: cloneReadOnlyPayload(resolved),
        cacheStatus: 'MISS',
      };
    }
  }

  statsMisses += 1;
  const runPromise = (async () => {
    const computed = await params.compute();
    const ttlMs = DOMAIN_TTL_MS[params.domain] ?? 120_000;
    const storedCopy = cloneReadOnlyPayload(computed);
    evictOldestIfFull();
    cacheStore.set(key, {
      key,
      domain: params.domain,
      scopeKey: params.scopeKey,
      tags: new Set((params.tags || []).map((t) => t.toLowerCase())),
      value: storedCopy,
      createdAt: Date.now(),
      expiresAt: Date.now() + ttlMs,
    });
    return storedCopy;
  })();

  if (!params.bypassCache) {
    inFlightRequests.set(key, runPromise);
  }

  try {
    const result = await runPromise;
    return {
      data: cloneReadOnlyPayload(result),
      cacheStatus: 'MISS',
    };
  } finally {
    if (!params.bypassCache && inFlightRequests.get(key) === runPromise) {
      inFlightRequests.delete(key);
    }
  }
}

/**
 * Invalidates cache entries matching any specified domain or tag.
 */
export function invalidateAnalyticsCache(options: {
  domains?: AnalyticsCacheDomain[];
  tags?: string[];
  reason?: string;
  clearAll?: boolean;
}): number {
  let removed = 0;
  if (options.clearAll) {
    removed = cacheStore.size;
    cacheStore.clear();
  } else {
    const domainSet = new Set(options.domains || []);
    const tagSet = new Set((options.tags || []).map((t) => t.toLowerCase()));
    for (const [key, entry] of cacheStore.entries()) {
      const domainMatch = domainSet.has(entry.domain);
      let tagMatch = false;
      if (!domainMatch && tagSet.size > 0) {
        for (const t of tagSet) {
          if (entry.tags.has(t)) {
            tagMatch = true;
            break;
          }
        }
      }
      if (domainMatch || tagMatch) {
        cacheStore.delete(key);
        removed += 1;
      }
    }
  }

  statsInvalidations += 1;
  lastInvalidatedAt = new Date().toISOString();
  lastInvalidationEvent = options.reason || 'manual';
  return removed;
}

/**
 * Event handler bound to `dataSyncEventBus` for real-time cache invalidation
 * across attendance, grades, enrollments, course sections, and master-data changes.
 */
export function handleAnalyticsSyncInvalidation(
  event: DataSyncEvent,
  fallbackEventName?: string
): number {
  const eventType = event?.type || fallbackEventName || 'unknown';

  if (
    eventType === 'entity.attendance.synced' ||
    eventType === 'entity.grade.synced' ||
    eventType === 'entity.enrollment.synced'
  ) {
    const ev = event as unknown as Record<string, unknown>;
    const tags: string[] = [];
    const affectedStudentCodes = new Set<string>();
    const affectedSectionIds = new Set<string>();

    if (typeof ev.maSV === 'string' && ev.maSV.trim()) {
      affectedStudentCodes.add(ev.maSV.trim().toLowerCase());
    }
    if (Array.isArray(ev.studentCodes)) {
      for (const code of ev.studentCodes) {
        if (typeof code === 'string' && code.trim()) {
          affectedStudentCodes.add(code.trim().toLowerCase());
        }
      }
    }
    if (typeof ev.courseSectionId === 'string' && ev.courseSectionId.trim()) {
      affectedSectionIds.add(ev.courseSectionId.trim().toLowerCase());
    }

    for (const code of affectedStudentCodes) {
      tags.push(`student:${code}`);
    }
    for (const secId of affectedSectionIds) {
      tags.push(`course:${secId}`);
    }

    // Broad domains always invalidated on academic data mutations;
    // if specific student/section IDs are missing (bulk event), also drop full student/course/risk partitions safely.
    const domainsToDrop: AnalyticsCacheDomain[] = [
      'courses_list',
      'faculty',
      'faculties_list',
      'institution',
      'risk',
      'risk_overview',
      'risk_students_list',
    ];
    if (affectedStudentCodes.size === 0) {
      domainsToDrop.push('student', 'risk_student');
    }
    if (affectedSectionIds.size === 0) {
      domainsToDrop.push('course', 'risk_course');
    }

    return invalidateAnalyticsCache({
      domains: domainsToDrop,
      tags,
      reason: eventType,
    });
  }

  if (eventType === 'entity.course_section.synced') {
    const ev = event as unknown as Record<string, unknown>;
    const tags: string[] = [];
    const domainsToDrop: AnalyticsCacheDomain[] = [
      'courses_list',
      'faculty',
      'faculties_list',
      'institution',
      'risk',
      'risk_overview',
      'risk_students_list',
    ];
    if (typeof ev.courseSectionId === 'string' && ev.courseSectionId.trim()) {
      tags.push(`course:${ev.courseSectionId.trim().toLowerCase()}`);
    } else {
      domainsToDrop.push('course', 'risk_course');
    }
    return invalidateAnalyticsCache({
      domains: domainsToDrop,
      tags,
      reason: eventType,
    });
  }

  // Master data changes (student/subject/staff/reconcile) clear all analytics projections safely
  return invalidateAnalyticsCache({
    clearAll: true,
    reason: eventType,
  });
}

/**
 * Idempotently subscribes the Analytics Cache Layer to `dataSyncEventBus`.
 * Invoked once during server boot (server.ts) and safe to call multiple times in tests.
 */
export function initAnalyticsCacheInvalidation(): void {
  if (eventSubscriptionInitialized) return;
  eventSubscriptionInitialized = true;

  for (const eventName of SUBSCRIBED_SYNC_EVENTS) {
    dataSyncEventBus.on(eventName, (event: DataSyncEvent) => {
      try {
        handleAnalyticsSyncInvalidation(event, eventName);
      } catch (err: any) {
        console.warn('[AnalyticsCache] Invalidation listener error:', err?.message);
      }
    });
  }
}

export function getAnalyticsCacheStats(): AnalyticsCacheStats {
  return {
    enabled: true,
    entriesCount: cacheStore.size,
    maxEntries: MAX_CACHE_ENTRIES,
    hits: statsHits,
    misses: statsMisses,
    inFlightCoalesced: statsInFlightCoalesced,
    invalidationsTotal: statsInvalidations,
    evictionsTotal: statsEvictions,
    lastInvalidatedAt,
    lastInvalidationEvent,
    subscribedEvents: SUBSCRIBED_SYNC_EVENTS,
    policyVersion: getAnalyticsRiskPolicy().version,
  };
}

export function resetAnalyticsCacheForTest(): void {
  cacheStore.clear();
  inFlightRequests.clear();
  statsHits = 0;
  statsMisses = 0;
  statsInFlightCoalesced = 0;
  statsInvalidations = 0;
  statsEvictions = 0;
  lastInvalidatedAt = null;
  lastInvalidationEvent = null;
}
