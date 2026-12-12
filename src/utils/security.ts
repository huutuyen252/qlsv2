import crypto from 'crypto';
import bcrypt from 'bcryptjs';

const BCRYPT_SALT_ROUNDS = 10;
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

const UPPERCASE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWERCASE_CHARS = 'abcdefghijkmnopqrstuvwxyz';
const DIGIT_CHARS = '23456789';
const SYMBOL_CHARS = '!@#$%^&*_-+=';
const ALL_PASSWORD_CHARS = `${UPPERCASE_CHARS}${LOWERCASE_CHARS}${DIGIT_CHARS}${SYMBOL_CHARS}`;

/**
 * Kiểm tra xem một chuỗi có phải là hash bcrypt hợp lệ hay không.
 * Bcrypt hash bắt đầu bằng $2a$, $2b$, hoặc $2y$ với độ dài chuẩn 60 ký tự.
 */
export function isBcryptHash(text?: string | null): boolean {
  if (!text || typeof text !== 'string') return false;
  return /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(text.trim());
}

/**
 * Kiểm tra chính sách độ mạnh tối thiểu của mật khẩu.
 */
export function validatePasswordPolicy(rawPassword?: string | null): { valid: boolean; message?: string } {
  if (!rawPassword || typeof rawPassword !== 'string') {
    return { valid: false, message: `Mật khẩu phải có tối thiểu ${MIN_PASSWORD_LENGTH} ký tự.` };
  }
  const trimmed = rawPassword.trim();
  if (trimmed.length < MIN_PASSWORD_LENGTH) {
    return { valid: false, message: `Mật khẩu phải có tối thiểu ${MIN_PASSWORD_LENGTH} ký tự.` };
  }
  if (trimmed.length > MAX_PASSWORD_LENGTH) {
    return { valid: false, message: `Mật khẩu không được vượt quá ${MAX_PASSWORD_LENGTH} ký tự.` };
  }
  if (/^(.)\1+$/.test(trimmed)) {
    return { valid: false, message: 'Mật khẩu quá đơn giản. Vui lòng chọn mật khẩu mạnh hơn.' };
  }
  return { valid: true };
}

/**
 * Mã hóa mật khẩu thành chuỗi hash Bcrypt trước khi lưu trữ vào database.
 * Fail-closed: từ chối chuỗi rỗng.
 */
export function hashPassword(rawPassword: string): string {
  if (!rawPassword || typeof rawPassword !== 'string' || !rawPassword.trim()) {
    throw new Error('Password must be a non-empty string');
  }
  const trimmed = rawPassword.trim();
  if (isBcryptHash(trimmed)) {
    return trimmed;
  }
  const salt = bcrypt.genSaltSync(BCRYPT_SALT_ROUNDS);
  return bcrypt.hashSync(trimmed, salt);
}

/**
 * Mã hóa mật khẩu bất đồng bộ bằng Bcrypt.
 */
export async function hashPasswordAsync(rawPassword: string): Promise<string> {
  if (!rawPassword || typeof rawPassword !== 'string' || !rawPassword.trim()) {
    throw new Error('Password must be a non-empty string');
  }
  const trimmed = rawPassword.trim();
  if (isBcryptHash(trimmed)) {
    return trimmed;
  }
  const salt = await bcrypt.genSalt(BCRYPT_SALT_ROUNDS);
  return bcrypt.hash(trimmed, salt);
}

/**
 * SEC-01: Xác thực mật khẩu chỉ bằng bcrypt.compare() (Fail-closed, không fallback plaintext).
 */
export async function verifyPassword(candidatePassword: string, storedHash?: string | null): Promise<boolean> {
  if (!candidatePassword || typeof candidatePassword !== 'string') return false;
  if (!storedHash || typeof storedHash !== 'string') return false;

  const cleanInput = candidatePassword.trim();
  const cleanStored = storedHash.trim();

  if (!cleanInput || !isBcryptHash(cleanStored)) {
    return false;
  }

  try {
    return await bcrypt.compare(cleanInput, cleanStored);
  } catch {
    return false;
  }
}

/**
 * Chọn 1 ký tự ngẫu nhiên không lệch (rejection sampling) dùng CSPRNG crypto.randomBytes.
 */
function pickSecureChar(charset: string): string {
  const maxByte = Math.floor(256 / charset.length) * charset.length;
  while (true) {
    const byte = crypto.randomBytes(1)[0];
    if (byte < maxByte) {
      return charset[byte % charset.length];
    }
  }
}

/**
 * Trộn mảng bằng Fisher-Yates dùng CSPRNG crypto.randomInt.
 */
function secureShuffle(chars: string[]): string[] {
  const arr = [...chars];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/**
 * SEC-08 / SEC-09: Sinh mật khẩu tạm an toàn bằng CSPRNG (crypto.randomBytes).
 */
export function generateSecurePassword(length = 12): string {
  const targetLen = Math.max(MIN_PASSWORD_LENGTH, Math.min(length, 64));
  const chars: string[] = [
    pickSecureChar(UPPERCASE_CHARS),
    pickSecureChar(LOWERCASE_CHARS),
    pickSecureChar(DIGIT_CHARS),
    pickSecureChar(SYMBOL_CHARS),
  ];
  while (chars.length < targetLen) {
    chars.push(pickSecureChar(ALL_PASSWORD_CHARS));
  }
  return secureShuffle(chars).join('');
}

/**
 * Sinh one-time token an toàn (32 bytes CSPRNG) và SHA-256 hash tương ứng.
 */
export function generateOneTimeToken(): { token: string; tokenHash: string } {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  return { token, tokenHash };
}
