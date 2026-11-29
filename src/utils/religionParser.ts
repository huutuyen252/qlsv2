/**
 * Strict parser for the standard Religion (Tôn giáo) catalog file.
 *
 * Exact 2-column source schema (with optional 3rd order column when imported from Excel):
 *   Mã ;Tên tôn giáo;
 *
 * Non-negotiable fidelity rules:
 *   1. Never invent, add, or infer religions outside the provided file.
 *   2. Never alter `Mã` — keep exact TEXT string (e.g. "1".."16").
 *   3. Never alter `Tên tôn giáo` — keep exact spelling from file without external normalization
 *      (including typographic apostrophes such as "Baha’i" or verbatim wording).
 *   4. Preserve display order strictly from the file (explicit TT/Thứ tự if present,
 *      otherwise numeric Mã, otherwise row sequence).
 */

export interface StandardReligionRecord {
  /** Exact primary key `Mã` from file (preserved verbatim as TEXT, e.g. "1".."16") */
  id: string;
  officialCode: string;
  /** Exact `Tên tôn giáo` from file */
  name: string;
  /** Exact integer display order */
  sortOrder: number;
  isActive: boolean;
}

export interface ReligionParseResult {
  records: StandardReligionRecord[];
  errors: Array<{ row: number; message: string }>;
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      cells.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current);
  return cells;
}

function normalizeHeaderKey(raw: string): string {
  return raw
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase();
}

function detectDelimiter(headerLine: string): string {
  const semiCount = (headerLine.match(/;/g) || []).length;
  const commaCount = (headerLine.match(/,/g) || []).length;
  return semiCount >= commaCount ? ';' : ',';
}

function validateAndBuildReligionRecords(
  rawEntries: Array<{
    rowNum: number;
    seqIndex: number;
    id: string;
    name: string;
    rawTT: string;
  }>
): ReligionParseResult {
  const errors: Array<{ row: number; message: string }> = [];
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const records: StandardReligionRecord[] = [];

  for (const item of rawEntries) {
    const id = item.id.trim();
    const name = item.name.trim();
    const rawTT = item.rawTT.trim();

    if (!id) {
      errors.push({ row: item.rowNum, message: 'Thiếu mã định danh tôn giáo (Mã).' });
      continue;
    }
    if (!name) {
      errors.push({ row: item.rowNum, message: `Mã "${id}": thiếu tên tôn giáo.` });
      continue;
    }
    if (seenIds.has(id)) {
      errors.push({ row: item.rowNum, message: `Trùng mã định danh tôn giáo "${id}".` });
      continue;
    }
    if (seenNames.has(name)) {
      errors.push({ row: item.rowNum, message: `Trùng tên tôn giáo "${name}".` });
      continue;
    }

    let sortOrder: number;
    if (rawTT) {
      const parsedTT = Number(rawTT);
      if (!Number.isInteger(parsedTT) || parsedTT < 0) {
        errors.push({
          row: item.rowNum,
          message: `Mã "${id}": thứ tự hiển thị "${rawTT}" không hợp lệ.`,
        });
        continue;
      }
      sortOrder = parsedTT;
    } else if (/^\d+$/.test(id)) {
      sortOrder = Number(id);
    } else {
      sortOrder = item.seqIndex;
    }

    seenIds.add(id);
    seenNames.add(name);
    records.push({
      id,
      officialCode: id,
      name,
      sortOrder,
      isActive: true,
    });
  }

  records.sort(
    (a, b) =>
      a.sortOrder - b.sortOrder ||
      a.officialCode.localeCompare(b.officialCode, undefined, { numeric: true })
  );
  return { records, errors };
}

/**
 * Parse raw UTF-8 (with or without BOM) CSV bytes with standard columns: Mã ;Tên tôn giáo;
 */
export function parseReligionBytes(bytes: Uint8Array): ReligionParseResult {
  const hasUtf8Bom =
    bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const slice = hasUtf8Bom ? bytes.subarray(3) : bytes;
  const text = new TextDecoder('utf-8').decode(slice);
  return parseReligionCsvText(text);
}

export function parseReligionCsvText(text: string): ReligionParseResult {
  const lines = text
    .split(/\r\n|\r|\n/)
    .map((l) => l.replace(/^\uFEFF/, ''))
    .filter((l) => l.trim().length > 0);

  if (lines.length < 2) {
    return {
      records: [],
      errors: [{ row: 1, message: 'File CSV danh mục tôn giáo không có dòng dữ liệu hợp lệ.' }],
    };
  }

  const delimiter = detectDelimiter(lines[0]);
  const headers = splitCsvLine(lines[0], delimiter).map(normalizeHeaderKey);
  const findCol = (candidates: string[]): number => headers.findIndex((h) => candidates.includes(h));

  const idIdx = findCol([
    'mã',
    'ma',
    'id',
    'mã chính thức',
    'ma chinh thuc',
    'officialcode',
    'official_code',
  ]);
  const nameIdx = findCol(['tên tôn giáo', 'ten ton giao', 'name', 'tên', 'ten']);
  const ttIdx = findCol(['tt', 'thứ tự', 'thu tu', 'sortorder', 'sort_order']);

  if (idIdx === -1 || nameIdx === -1) {
    return {
      records: [],
      errors: [
        {
          row: 1,
          message: 'Cấu trúc tiêu đề không đúng chuẩn (Mã;Tên tôn giáo).',
        },
      ],
    };
  }

  const rawEntries: Array<{
    rowNum: number;
    seqIndex: number;
    id: string;
    name: string;
    rawTT: string;
  }> = [];

  let seq = 0;
  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i], delimiter);
    const hasAnyValue = cols.some((c) => c.trim().length > 0);
    if (!hasAnyValue) {
      // Skip trailing blank/separator-only rows such as ";;"
      continue;
    }
    seq++;
    rawEntries.push({
      rowNum: i + 1,
      seqIndex: seq,
      id: cols[idIdx] ?? '',
      name: cols[nameIdx] ?? '',
      rawTT: ttIdx >= 0 ? cols[ttIdx] ?? '' : '',
    });
  }

  return validateAndBuildReligionRecords(rawEntries);
}

/**
 * Parse rows extracted from an Excel (.xlsx/.xls) worksheet (read with { raw: false, defval: '' })
 * preserving exact TEXT codes and verbatim religion names.
 */
export function parseReligionSheetRows(rows: Array<Record<string, unknown>>): ReligionParseResult {
  let seq = 0;
  const rawEntries = rows
    .map((r, idx) => {
      const normalized = new Map<string, string>();
      for (const [k, v] of Object.entries(r)) {
        normalized.set(normalizeHeaderKey(k), String(v ?? '').trim());
      }
      const getAny = (keys: string[]): string => {
        for (const k of keys) {
          const val = normalized.get(k);
          if (val !== undefined && val !== '') return val;
        }
        return '';
      };

      const id = getAny([
        'mã',
        'ma',
        'id',
        'mã chính thức',
        'ma chinh thuc',
        'officialcode',
        'official_code',
      ]);
      const name = getAny(['tên tôn giáo', 'ten ton giao', 'name', 'tên', 'ten']);
      const rawTT = getAny(['tt', 'thứ tự', 'thu tu', 'sortorder', 'sort_order']);

      return {
        rowNum: idx + 2,
        id,
        name,
        rawTT,
      };
    })
    .filter((entry) => entry.id || entry.name)
    .map((entry) => ({
      ...entry,
      seqIndex: ++seq,
    }));

  return validateAndBuildReligionRecords(rawEntries);
}
