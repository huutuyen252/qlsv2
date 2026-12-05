import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { getUserById } from '../db/dbOperations';
import { User, UserPermission, UserRole } from '../types';

export interface PortalAuthRequest extends Request {
  authUser?: User;
  authViaCookie?: boolean;
}

export const SESSION_COOKIE_NAME = 'tdnu_session';
export const CSRF_COOKIE_NAME = 'tdnu_csrf';
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const MIN_PRODUCTION_SECRET_LENGTH = 32;

// Ephemeral dev-only signing secret when env secret is not set outside production (never hardcoded)
let ephemeralDevSecret: string | null = null;

function resolveSigningSecret(): string {
  const envSecret = (process.env.AUTH_TOKEN_SECRET || process.env.SESSION_SECRET || '').trim();
  if (envSecret.length > 0) {
    return envSecret;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      '[Security] Startup aborted: AUTH_TOKEN_SECRET and SESSION_SECRET (>= 32 chars) must be configured in production.'
    );
  }
  if (!ephemeralDevSecret) {
    ephemeralDevSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralDevSecret;
}

export function assertProductionAuthSecretsConfigured(): void {
  if (process.env.NODE_ENV !== 'production') return;
  const authSecret = (process.env.AUTH_TOKEN_SECRET || '').trim();
  const sessionSecret = (process.env.SESSION_SECRET || '').trim();
  const missing: string[] = [];
  if (authSecret.length < MIN_PRODUCTION_SECRET_LENGTH) {
    missing.push(`AUTH_TOKEN_SECRET (required >= ${MIN_PRODUCTION_SECRET_LENGTH} chars)`);
  }
  if (sessionSecret.length < MIN_PRODUCTION_SECRET_LENGTH) {
    missing.push(`SESSION_SECRET (required >= ${MIN_PRODUCTION_SECRET_LENGTH} chars)`);
  }
  if (missing.length > 0) {
    throw new Error(
      `[Security] Startup aborted: missing or weak production secrets in Secret Manager / environment: ${missing.join(', ')}. Startup-generated fallback keys are prohibited in production.`
    );
  }
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  return Buffer.from(padded, 'base64').toString('utf-8');
}

export function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

function isSecureRequest(req: Request): boolean {
  if (process.env.NODE_ENV === 'production') return true;
  if (req.secure) return true;
  const xfProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return xfProto.includes('https');
}

export function setSessionCookies(req: Request, res: Response, token: string): string {
  const secure = isSecureRequest(req);
  const csrfToken = crypto.randomBytes(24).toString('hex');
  const maxAgeSec = Math.floor(TOKEN_TTL_MS / 1000);
  const sameSite = secure ? 'None' : 'Lax';
  const commonFlags = [
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    `SameSite=${sameSite}`,
    ...(secure ? ['Secure', 'Partitioned'] : []),
  ];

  const sessionCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; ${commonFlags.join('; ')}`;
  const csrfCookie = `${CSRF_COOKIE_NAME}=${encodeURIComponent(csrfToken)}; ${commonFlags.join('; ')}`;
  res.setHeader('Set-Cookie', [sessionCookie, csrfCookie]);
  return csrfToken;
}

export function clearSessionCookies(req: Request, res: Response): void {
  const secure = isSecureRequest(req);
  const sameSite = secure ? 'None' : 'Lax';
  const commonFlags = [
    'Path=/',
    'Max-Age=0',
    `SameSite=${sameSite}`,
    ...(secure ? ['Secure', 'Partitioned'] : []),
  ];
  res.setHeader('Set-Cookie', [
    `${SESSION_COOKIE_NAME}=; HttpOnly; ${commonFlags.join('; ')}`,
    `${CSRF_COOKIE_NAME}=; ${commonFlags.join('; ')}`,
  ]);
}

export function issueSignedPortalToken(user: Pick<User, 'id' | 'role' | 'username'>): string {
  const secret = resolveSigningSecret();
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Date.now();
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: user.id,
      role: user.role,
      usr: user.username,
      iat: now,
      exp: now + TOKEN_TTL_MS,
    })
  );
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${payload}`)
    .digest();
  return `${header}.${payload}.${base64UrlEncode(signature)}`;
}

export function verifySignedPortalToken(token: string): { sub: string; role: UserRole; exp: number } | null {
  try {
    const secret = resolveSigningSecret();
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    const expectedSig = base64UrlEncode(
      crypto.createHmac('sha256', secret).update(`${headerB64}.${payloadB64}`).digest()
    );
    const actualBuf = Buffer.from(sigB64);
    const expectedBuf = Buffer.from(expectedSig);
    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      return null;
    }
    const decoded = JSON.parse(base64UrlDecode(payloadB64));
    if (!decoded?.sub || !decoded?.exp || Date.now() > Number(decoded.exp)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function extractAuthToken(req: Request): { token: string | null; viaCookie: boolean } {
  const cookies = parseCookies(req);
  if (cookies[SESSION_COOKIE_NAME]) {
    return { token: cookies[SESSION_COOKIE_NAME], viaCookie: true };
  }
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return { token: bearer, viaCookie: false };
  }
  return { token: null, viaCookie: false };
}

export function requireCsrfProtection(req: Request, res: Response, next: NextFunction) {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return next();
  }
  // Auth login/register/logout are exempt from double-submit CSRF cookie prerequisite
  if (req.path === '/auth/login' || req.path === '/auth/register' || req.path === '/auth/logout') {
    return next();
  }

  const cookies = parseCookies(req);
  const hasSessionCookie = Boolean(cookies[SESSION_COOKIE_NAME]);
  if (!hasSessionCookie) {
    return next();
  }

  // Validate double-submit CSRF token (constant-time) OR verified same-origin + custom header
  const csrfCookie = cookies[CSRF_COOKIE_NAME] || '';
  const csrfHeader = String(req.headers['x-csrf-token'] || '').trim();
  if (csrfCookie && csrfHeader) {
    const a = Buffer.from(csrfCookie);
    const b = Buffer.from(csrfHeader);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return next();
    }
  }

  // Allow verified same-origin XMLHttpRequest/fetch with custom header if CSRF cookie wasn't readable cross-context
  const origin = String(req.headers.origin || '').trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim();
  const hasCustomHeader = Boolean(req.headers['x-requested-with'] || req.headers['authorization']);
  if (origin && host && hasCustomHeader) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host) {
        return next();
      }
    } catch {
      // fall through to 403
    }
  }

  return res.status(403).json({
    success: false,
    code: 'CSRF_TOKEN_INVALID',
    message: 'Thiếu hoặc sai mã bảo vệ CSRF. Vui lòng tải lại trang và thử lại.',
  });
}

export async function resolveAuthUser(req: PortalAuthRequest): Promise<User | null> {
  if (req.authUser) return req.authUser;
  const { token, viaCookie } = extractAuthToken(req);
  if (!token) return null;

  const verified = verifySignedPortalToken(token);
  if (!verified) return null;

  const user = await getUserById(verified.sub);
  if (!user || user.status === 'LOCKED') {
    return null;
  }

  req.authUser = user;
  req.authViaCookie = viaCookie;
  return user;
}

export function hasPortalPermission(user: User | undefined | null, permissionKey: keyof UserPermission): boolean {
  if (!user || user.status === 'LOCKED') return false;
  if (user.role === 'ADMIN') return true;

  const defaultLecturerAllowed: (keyof UserPermission)[] = [
    'canManageStudents',
    'canEditGrades',
    'canImportExcel',
    'canEvaluateTraining',
    'canManageSchedule',
  ];

  const hasExplicit = user.permissions?.[permissionKey];
  if (user.role === 'LECTURER') {
    return hasExplicit !== undefined
      ? Boolean(hasExplicit)
      : defaultLecturerAllowed.includes(permissionKey);
  }
  return Boolean(hasExplicit);
}

export const requirePortalAuth = async (
  req: PortalAuthRequest,
  res: Response,
  next: NextFunction
) => {
  try {
    const user = await resolveAuthUser(req);
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.',
      });
    }
    return next();
  } catch (err: any) {
    if (err?.code === 'SERVICE_UNAVAILABLE' || err?.statusCode === 503) {
      return res.status(503).json({
        success: false,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Cơ sở dữ liệu hiện không khả dụng. Vui lòng thử lại sau.',
      });
    }
    return res.status(401).json({
      success: false,
      message: err?.message || 'Lỗi xác thực phiên đăng nhập.',
    });
  }
};

export const requirePortalRoles = (...roles: UserRole[]) => {
  return async (req: PortalAuthRequest, res: Response, next: NextFunction) => {
    try {
      const user = await resolveAuthUser(req);
      if (!user) {
        return res.status(401).json({
          success: false,
          message: 'Vui lòng đăng nhập để thực hiện thao tác này.',
        });
      }
      if (!roles.includes(user.role)) {
        return res.status(403).json({
          success: false,
          message: 'Bạn không có quyền truy cập chức năng này.',
        });
      }
      return next();
    } catch (err: any) {
      if (err?.code === 'SERVICE_UNAVAILABLE' || err?.statusCode === 503) {
        return res.status(503).json({
          success: false,
          code: 'SERVICE_UNAVAILABLE',
          message: 'Cơ sở dữ liệu hiện không khả dụng. Vui lòng thử lại sau.',
        });
      }
      return res.status(401).json({
        success: false,
        message: err?.message || 'Lỗi xác thực phiên đăng nhập.',
      });
    }
  };
};

export const requirePortalPermission = (permissionKey: keyof UserPermission) => {
  return async (req: PortalAuthRequest, res: Response, next: NextFunction) => {
    try {
      const user = await resolveAuthUser(req);
      if (!user) {
        return res.status(401).json({
          success: false,
          message: 'Vui lòng đăng nhập để thực hiện thao tác này.',
        });
      }
      if (!hasPortalPermission(user, permissionKey)) {
        return res.status(403).json({
          success: false,
          message: 'Tài khoản của bạn chưa được cấp quyền thực hiện thao tác này.',
        });
      }
      return next();
    } catch (err: any) {
      if (err?.code === 'SERVICE_UNAVAILABLE' || err?.statusCode === 503) {
        return res.status(503).json({
          success: false,
          code: 'SERVICE_UNAVAILABLE',
          message: 'Cơ sở dữ liệu hiện không khả dụng. Vui lòng thử lại sau.',
        });
      }
      return res.status(401).json({
        success: false,
        message: err?.message || 'Lỗi xác thực phiên đăng nhập.',
      });
    }
  };
};
