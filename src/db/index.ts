import 'dotenv/config';
import fs from 'fs';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema';

const { Pool } = pg;

declare global {
  var _postgresPool: pg.Pool | undefined;
}

export class ServiceUnavailableError extends Error {
  public readonly statusCode = 503;
  public readonly code = 'SERVICE_UNAVAILABLE';

  constructor(message = 'Cơ sở dữ liệu hiện không khả dụng. Vui lòng thử lại sau.', cause?: unknown) {
    super(message);
    this.name = 'ServiceUnavailableError';
    if (cause !== undefined) {
      (this as any).cause = cause;
    }
  }
}

export const isProductionStrictDbMode = (): boolean => {
  return process.env.NODE_ENV === 'production' || process.env.STRICT_DB_MODE === 'true';
};

export const isServiceUnavailableError = (err: unknown): err is ServiceUnavailableError => {
  if (!err || typeof err !== 'object') return false;
  return (
    err instanceof ServiceUnavailableError ||
    (err as any).code === 'SERVICE_UNAVAILABLE' ||
    (err as any).statusCode === 503
  );
};

export const hasPostgresConfig = (): boolean => {
  if (process.env.DATABASE_URL) return true;
  const requiredVariables = ['SQL_HOST', 'SQL_USER', 'SQL_PASSWORD', 'SQL_DB_NAME'] as const;
  return requiredVariables.every((variable) => !!process.env[variable]);
};

export const assertProductionDatabaseConfigured = (): void => {
  if (!isProductionStrictDbMode()) return;
  if (!hasPostgresConfig()) {
    throw new Error(
      '[Database] Startup aborted: PostgreSQL configuration (DATABASE_URL or SQL_HOST/SQL_USER/SQL_PASSWORD/SQL_DB_NAME) is mandatory in production.'
    );
  }
};

export const assertNoJsonFallbackInProduction = (context: string, cause?: unknown): void => {
  if (!isProductionStrictDbMode()) return;
  const causeMsg =
    cause instanceof Error
      ? cause.message
      : typeof cause === 'string'
        ? cause
        : cause
          ? String(cause)
          : 'PostgreSQL pool unavailable';
  console.error(
    JSON.stringify({
      level: 'ERROR',
      event: 'DB_FAIL_CLOSED',
      code: 'SERVICE_UNAVAILABLE',
      context,
      reason: causeMsg,
      timestamp: new Date().toISOString(),
    })
  );
  throw new ServiceUnavailableError(
    `[Database] Production fail-closed (${context}): PostgreSQL unavailable; local JSON/memory fallback is prohibited in production.`,
    cause
  );
};

export interface DatabaseTransportSecurityInfo {
  configured: boolean;
  transport: 'CLOUD_SQL_AUTH_PROXY_UNIX_SOCKET' | 'TCP_TLS' | 'TCP_PLAINTEXT_DEV' | 'UNCONFIGURED';
  sslRequested: boolean;
  rejectUnauthorized: boolean;
  hasCustomCa: boolean;
  strictProductionNoFallback: boolean;
}

const resolveSslCa = (): string | undefined => {
  const rawCa = process.env.SQL_SSL_CA?.trim();
  if (!rawCa) return undefined;
  if (rawCa.includes('BEGIN CERTIFICATE')) {
    return rawCa.replace(/\\n/g, '\n');
  }
  try {
    if (fs.existsSync(rawCa)) {
      return fs.readFileSync(rawCa, 'utf8');
    }
  } catch {
    // ignore unreadable path
  }
  return undefined;
};

export const getDatabaseTransportSecurityInfo = (): DatabaseTransportSecurityInfo => {
  const strict = isProductionStrictDbMode();
  if (!hasPostgresConfig()) {
    return {
      configured: false,
      transport: 'UNCONFIGURED',
      sslRequested: false,
      rejectUnauthorized: true,
      hasCustomCa: false,
      strictProductionNoFallback: strict,
    };
  }

  const dbUrl = process.env.DATABASE_URL || '';
  const host = process.env.SQL_HOST || '';
  const isUnixSocket = !dbUrl && host.startsWith('/');
  const ca = resolveSslCa();

  if (isUnixSocket) {
    return {
      configured: true,
      transport: 'CLOUD_SQL_AUTH_PROXY_UNIX_SOCKET',
      sslRequested: false,
      rejectUnauthorized: true,
      hasCustomCa: Boolean(ca),
      strictProductionNoFallback: strict,
    };
  }

  const isLocalHost =
    dbUrl.includes('localhost') ||
    dbUrl.includes('127.0.0.1') ||
    host === 'localhost' ||
    host === '127.0.0.1';

  const sslRequested =
    strict ||
    process.env.SQL_SSL === 'true' ||
    (Boolean(dbUrl) && !isLocalHost && process.env.SQL_SSL !== 'false' && !dbUrl.includes('sslmode=disable'));

  return {
    configured: true,
    transport: sslRequested ? 'TCP_TLS' : 'TCP_PLAINTEXT_DEV',
    sslRequested,
    rejectUnauthorized: true,
    hasCustomCa: Boolean(ca),
    strictProductionNoFallback: strict,
  };
};

export const createPool = (): pg.Pool | null => {
  if (!global._postgresPool && hasPostgresConfig()) {
    try {
      const dbUrl = process.env.DATABASE_URL;
      const transport = getDatabaseTransportSecurityInfo();
      const ca = resolveSslCa();
      const poolMaxRaw = Number(process.env.SQL_POOL_MAX || 20);
      const maxConnections = Number.isInteger(poolMaxRaw) && poolMaxRaw >= 2 && poolMaxRaw <= 100 ? poolMaxRaw : 20;

      const sslConfig: pg.ConnectionConfig['ssl'] = transport.sslRequested
        ? {
            rejectUnauthorized: true,
            ...(ca ? { ca } : {}),
          }
        : undefined;

      const poolConfig: pg.PoolConfig = dbUrl
        ? {
            connectionString: dbUrl,
            max: maxConnections,
            idleTimeoutMillis: 10000,
            connectionTimeoutMillis: 10000,
            keepAlive: true,
            keepAliveInitialDelayMillis: 10000,
            ssl: sslConfig,
          }
        : {
            host: process.env.SQL_HOST,
            user: process.env.SQL_USER,
            password: process.env.SQL_PASSWORD,
            database: process.env.SQL_DB_NAME,
            port: process.env.SQL_PORT ? Number(process.env.SQL_PORT) : 5432,
            max: maxConnections,
            idleTimeoutMillis: 10000,
            connectionTimeoutMillis: 10000,
            keepAlive: true,
            keepAliveInitialDelayMillis: 10000,
            ssl: sslConfig,
          };

      global._postgresPool = new Pool(poolConfig);
      global._postgresPool.on('error', (err: any) => {
        const msg = String(err?.message || '');
        const code = String(err?.code || '');
        // Cloud SQL scale-to-zero and network proxies routinely close idle backend sockets.
        // pg.Pool automatically evicts the dead idle client and opens a fresh one on the next query.
        const isBenignIdleDisconnect =
          msg.includes('Connection terminated unexpectedly') ||
          msg.includes('terminating connection due to administrator command') ||
          msg.includes('Connection terminated') ||
          code === 'ECONNRESET' ||
          code === 'EPIPE' ||
          code === 'ETIMEDOUT' ||
          code === '57P01' ||
          code === '57P02' ||
          code === '57P03';
        if (isBenignIdleDisconnect) {
          return;
        }
        console.warn('[PostgreSQL] Pool client error:', msg || code || 'unknown');
      });
    } catch (err) {
      if (isProductionStrictDbMode()) {
        throw err;
      }
      console.warn('[PostgreSQL] Could not create pool:', err);
      return null;
    }
  }
  return global._postgresPool || null;
};

export const getPoolMetrics = () => {
  const activePool = global._postgresPool;
  if (!activePool) {
    return { totalCount: 0, idleCount: 0, waitingCount: 0, max: 0 };
  }
  return {
    totalCount: activePool.totalCount,
    idleCount: activePool.idleCount,
    waitingCount: activePool.waitingCount,
    max: (activePool.options as any)?.max ?? 20,
  };
};

export const pool = createPool();
export const db = pool ? drizzle(pool, { schema }) : null;
export default db;
