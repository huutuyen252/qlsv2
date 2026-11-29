/**
 * Strict Vietnamese date input mask, parser, and formatter (DD/MM/YYYY <-> YYYY-MM-DD).
 *
 * Fidelity & validation rules:
 *  - Empty input always maps to `null` (never fabricates a default date).
 *  - Manual entry strictly requires 2-digit day, 2-digit month, 4-digit year (`DD/MM/YYYY`),
 *    with automatic `/` insertion after DD and MM.
 *  - Calendar validity is checked via UTC round-trip (rejects e.g. 31/02/2022, 31/04/2023).
 *  - Future dates beyond today are strictly rejected when `allowFuture` is false (default).
 */

export interface StrictDateParseResult {
  iso: string | null;
  error?: string;
}

function getTodayIsoLocal(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatIsoToViDate(iso?: string | null): string {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!m) return iso.trim();
  return `${m[3]}/${m[2]}/${m[1]}`;
}

/**
 * Formats manual typing into `DD/MM/YYYY`:
 *  - Accepts digits only (max 8 digits: 2 day + 2 month + 4 year).
 *  - Automatically appends `/` after 2-digit day and after 2-digit month while typing forward.
 *  - Handles Backspace naturally without locking on trailing `/`.
 */
export function formatAutoSlashDateInput(nextRaw: string, prevValue: string): string {
  const isDeleting = nextRaw.length < prevValue.length;

  // If user pressed Backspace on a trailing slash ("26/" -> "26" or "26/03/" -> "26/03")
  if (isDeleting && prevValue.endsWith('/') && nextRaw === prevValue.slice(0, -1)) {
    return nextRaw;
  }

  const digits = nextRaw.replace(/\D/g, '').slice(0, 8);
  if (digits.length === 0) return '';
  if (digits.length === 1) return digits;

  if (digits.length === 2) {
    return isDeleting ? digits : `${digits}/`;
  }
  if (digits.length === 3) {
    return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  }
  if (digits.length === 4) {
    const formatted = `${digits.slice(0, 2)}/${digits.slice(2)}`;
    return isDeleting ? formatted : `${formatted}/`;
  }
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4, 8)}`;
}

export function parseStrictVietnameseDate(
  raw?: string | null,
  options?: {
    fieldLabel?: string;
    allowFuture?: boolean;
    minYear?: number;
  }
): StrictDateParseResult {
  const label = options?.fieldLabel || 'Ngày';
  const minYear = options?.minYear ?? 1930;
  const allowFuture = options?.allowFuture ?? false;

  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return { iso: null };
  }

  let year: number;
  let month: number;
  let day: number;

  const viStrictMatch = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(trimmed);
  const isoStrictMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);

  if (viStrictMatch) {
    day = Number(viStrictMatch[1]);
    month = Number(viStrictMatch[2]);
    year = Number(viStrictMatch[3]);
  } else if (isoStrictMatch) {
    year = Number(isoStrictMatch[1]);
    month = Number(isoStrictMatch[2]);
    day = Number(isoStrictMatch[3]);
  } else {
    return {
      iso: null,
      error: `${label} phải nhập đúng định dạng dd/mm/yyyy (2 chữ số ngày, 2 chữ số tháng, 4 chữ số năm).`,
    };
  }

  const todayIso = getTodayIsoLocal();
  const currentYear = Number(todayIso.slice(0, 4));
  const maxYear = allowFuture ? currentYear + 10 : currentYear;

  if (year < minYear) {
    return {
      iso: null,
      error: `${label} có năm không hợp lệ (tối thiểu ${minYear}).`,
    };
  }
  if (year > maxYear) {
    return {
      iso: null,
      error: `${label} không được lớn hơn thời gian hiện tại (${formatIsoToViDate(todayIso)}).`,
    };
  }
  if (month < 1 || month > 12) {
    return {
      iso: null,
      error: `${label} có tháng không hợp lệ (01–12).`,
    };
  }
  if (day < 1 || day > 31) {
    return {
      iso: null,
      error: `${label} có ngày không hợp lệ (01–31).`,
    };
  }

  // Real calendar round-trip check (handles 28/29 Feb & 30-day months accurately)
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return {
      iso: null,
      error: `${label} không tồn tại trong lịch (${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}).`,
    };
  }

  const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

  if (!allowFuture && iso > todayIso) {
    return {
      iso: null,
      error: `${label} không được lớn hơn thời gian hiện tại (${formatIsoToViDate(todayIso)}).`,
    };
  }

  return { iso };
}
