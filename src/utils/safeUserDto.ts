import { isBcryptHash } from './security';

export interface SafeUserDto {
  id: string;
  username: string;
  fullName: string;
  role: string;
  email: string;
  avatar?: string | null;
  studentCode?: string | null;
  faculty?: string | null;
  status?: string | null;
  permissions?: Record<string, any> | null;
  createdAt?: string | null;
}

export class SecurityGuardError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(message: string, code = 'SECURITY_GUARD_VIOLATION', statusCode = 400) {
    super(message);
    this.name = 'SecurityGuardError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

const FORBIDDEN_CREDENTIAL_KEYS = new Set<string>([
  'plainPassword',
  'plain_password',
]);

const SENSITIVE_LOG_KEY_PATTERN =
  /^(password|plainpassword|plain_password|currentpassword|newpassword|database_url|databaseurl|sql_password|sql_admin_password|auth_token_secret|session_secret|jwt_secret|secret|token|accesstoken|refreshtoken|csrftoken|resettoken|resettokenhash|authorization|cookie)$/i;

/**
 * Checks incoming API request bodies for forbidden plaintext password fields.
 * Fail-closed: rejects if any forbidden key is present on the object.
 */
export function rejectForbiddenCredentialFields(
  payload: unknown
): { valid: boolean; field?: string; message?: string } {
  if (!payload || typeof payload !== 'object') {
    return { valid: true };
  }
  const record = payload as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_CREDENTIAL_KEYS.has(key)) {
      return {
        valid: false,
        field: key,
        message: 'Trường mật khẩu dạng rõ không được phép gửi lên hệ thống.',
      };
    }
  }
  return { valid: true };
}

/**
 * Repository persistence guard (SEC-03).
 * Enforces:
 * 1. plainPassword / plain_password MUST NEVER be persisted (even null/undefined).
 * 2. Whenever password is provided (or required on create), it MUST be a valid bcrypt hash.
 */
export function assertSafeUserPersistencePayload<T extends Record<string, any>>(
  payload: T,
  options: { requirePassword?: boolean } = {}
): Omit<T, 'plainPassword' | 'plain_password'> {
  if (!payload || typeof payload !== 'object') {
    throw new SecurityGuardError('Invalid user persistence payload', 'INVALID_USER_PAYLOAD', 400);
  }

  for (const key of Object.keys(payload)) {
    if (FORBIDDEN_CREDENTIAL_KEYS.has(key)) {
      throw new SecurityGuardError(
        `Blocked persistence of forbidden credential field: ${key}`,
        'FORBIDDEN_PLAINTEXT_PERSISTENCE',
        400
      );
    }
  }

  const hasPasswordKey = Object.prototype.hasOwnProperty.call(payload, 'password');
  if (options.requirePassword) {
    if (typeof payload.password !== 'string' || !isBcryptHash(payload.password)) {
      throw new SecurityGuardError(
        'User creation requires a valid bcrypt password hash',
        'INVALID_PASSWORD_HASH',
        400
      );
    }
  } else if (hasPasswordKey && payload.password !== undefined) {
    if (typeof payload.password !== 'string' || !isBcryptHash(payload.password)) {
      throw new SecurityGuardError(
        'User password persistence requires a valid bcrypt hash',
        'INVALID_PASSWORD_HASH',
        400
      );
    }
  }

  const cleanPayload: Record<string, any> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (!FORBIDDEN_CREDENTIAL_KEYS.has(k)) {
      cleanPayload[k] = v;
    }
  }
  return cleanPayload as Omit<T, 'plainPassword' | 'plain_password'>;
}

/**
 * Strips forbidden plaintext credential fields from legacy non-production local snapshots while keeping bcrypt hashes.
 */
export function stripForbiddenCredentialFields<T extends Record<string, any>>(record: T): Record<string, any> {
  if (!record || typeof record !== 'object') return {};
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(record)) {
    if (!FORBIDDEN_CREDENTIAL_KEYS.has(k)) {
      clean[k] = v;
    }
  }
  return clean;
}

/**
 * Strict allowlist DTO serializer for User responses (SEC-04).
 * Never returns password hashes, plaintext passwords, reset tokens, or internal secrets.
 */
export function sanitizeUserResponse(user: Record<string, any> | null | undefined): SafeUserDto | null {
  if (!user || typeof user !== 'object') {
    return null;
  }
  const safe: SafeUserDto = {
    id: String(user.id ?? ''),
    username: String(user.username ?? ''),
    fullName: String(user.fullName ?? ''),
    role: String(user.role ?? ''),
    email: String(user.email ?? ''),
  };

  if (user.avatar !== undefined) safe.avatar = user.avatar;
  if (user.studentCode !== undefined) safe.studentCode = user.studentCode;
  if (user.faculty !== undefined) safe.faculty = user.faculty;
  if (user.status !== undefined) safe.status = user.status;
  if (user.permissions !== undefined) safe.permissions = user.permissions;
  if (user.createdAt !== undefined) safe.createdAt = user.createdAt;

  return safe;
}

export function sanitizeUserListResponse(users: Array<Record<string, any>> | null | undefined): SafeUserDto[] {
  if (!Array.isArray(users)) return [];
  return users
    .map((u) => sanitizeUserResponse(u))
    .filter((u): u is SafeUserDto => u !== null);
}

/**
 * Secret redaction helper for logs and error messages (SEC-10).
 * Masks PostgreSQL connection strings, env secrets, bearer tokens, bcrypt hashes, and password fields.
 */
export function redactSensitiveText(input: unknown): string {
  let text =
    input instanceof Error
      ? input.message || String(input)
      : typeof input === 'string'
        ? input
        : input == null
          ? ''
          : String(input);

  if (!text) return '';

  // Mask runtime env secrets if they appear verbatim in logs
  const runtimeSecretEnvKeys = [
    'SQL_PASSWORD',
    'SQL_ADMIN_PASSWORD',
    'AUTH_TOKEN_SECRET',
    'SESSION_SECRET',
    'JWT_SECRET',
    'CLOUDINARY_API_SECRET',
  ];
  for (const envKey of runtimeSecretEnvKeys) {
    const secretVal = process.env[envKey];
    if (secretVal && secretVal.length >= 4 && text.includes(secretVal)) {
      text = text.split(secretVal).join('[REDACTED]');
    }
  }

  // Mask PostgreSQL / URL credentials: postgresql://user:pass@host/db -> postgresql://user:***@host/db
  text = text.replace(
    /(postgres(?:ql)?|mysql|redis|amqps?|https?):\/\/([^:\s/@]+):([^@\s/]+)@/gi,
    '$1://$2:***@'
  );

  // Mask Bearer tokens
  text = text.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');

  // Mask bcrypt hashes
  text = text.replace(/\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}/g, '[REDACTED_HASH]');

  // Mask key=value or "key":"value" secret patterns
  text = text.replace(
    /((?:DATABASE_URL|SQL_PASSWORD|SQL_ADMIN_PASSWORD|AUTH_TOKEN_SECRET|SESSION_SECRET|JWT_SECRET|password|plainPassword|plain_password|currentPassword|newPassword|accessToken|csrfToken|resetToken)\s*["']?\s*[:=]\s*["']?)([^"'\s,;}\]]+)/gi,
    '$1[REDACTED]'
  );

  return text;
}

/**
 * Recursively redacts sensitive fields from objects before structured logging (SEC-10).
 */
export function redactObjectForLogs(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSensitiveText(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactSensitiveText(value.message),
      code: (value as any).code,
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactObjectForLogs(item, depth + 1));
  }
  if (typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_LOG_KEY_PATTERN.test(key)) {
        output[key] = '[REDACTED]';
      } else {
        output[key] = redactObjectForLogs(val, depth + 1);
      }
    }
    return output;
  }
  return redactSensitiveText(value);
}
