/**
 * Strict parser for the standard Ethnicity (Dân tộc) catalog file.
 *
 * Exact 3-column source schema:
 *   ID;Name;TT
 *
 * Non-negotiable fidelity rules:
 *   1. Never invent, add, or infer ethnicities outside the provided file.
 *   2. Never alter `ID` — keep exact TEXT string including leading zeros ("00".."09").
 *   3. Never alter `Name` — keep exact spelling from file without external normalization.
 *   4. Preserve `TT` strictly as integer display order (`sortOrder`).
 */

export interface StandardEthnicityRecord {
  /** Exact primary key `ID` from file (preserved verbatim as TEXT, e.g. "00", "01", ..., "56") */
  id: string;
  officialCode: string;
  /** Exact `Name` from file */
  name: string;
  /** Exact integer display order `TT` from file */
  sortOrder: number;
  isActive: boolean;
}

export interface EthnicityParseResult {
  records: StandardEthnicityRecord[];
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

function validateAndBuildEthnicityRecords(
  rawEntries: Array<{
    rowNum: number;
    id: string;
    name: string;
    rawTT: string;
  }>
): EthnicityParseResult {
  const errors: Array<{ row: number; message: string }> = [];
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const records: StandardEthnicityRecord[] = [];

  for (const item of rawEntries) {
    const id = item.id.trim();
    const name = item.name.trim();
    const rawTT = item.rawTT.trim();

    if (!id) {
      errors.push({ row: item.rowNum, message: 'Thiếu mã định danh dân tộc (ID).' });
      continue;
    }
    if (!name) {
      errors.push({ row: item.rowNum, message: `ID "${id}": thiếu tên dân tộc (Name).` });
      continue;
    }
    if (seenIds.has(id)) {
      errors.push({ row: item.rowNum, message: `Trùng mã định danh dân tộc "${id}".` });
      continue;
    }
    if (seenNames.has(name)) {
      errors.push({ row: item.rowNum, message: `Trùng tên dân tộc "${name}".` });
      continue;
    }

    const parsedTT = Number(rawTT);
    if (!rawTT || !Number.isInteger(parsedTT) || parsedTT < 0) {
      errors.push({
        row: item.rowNum,
        message: `ID "${id}": thứ tự hiển thị (TT) "${rawTT}" không hợp lệ.`,
      });
      continue;
    }

    seenIds.add(id);
    seenNames.add(name);
    records.push({
      id,
      officialCode: id,
      name,
      sortOrder: parsedTT,
      isActive: true,
    });
  }

  records.sort((a, b) => a.sortOrder - b.sortOrder);
  return { records, errors };
}

/**
 * Parse raw UTF-8 (with or without BOM) CSV bytes with exact columns: ID;Name;TT
 */
export function parseEthnicityBytes(bytes: Uint8Array): EthnicityParseResult {
  const hasUtf8Bom =
    bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const slice = hasUtf8Bom ? bytes.subarray(3) : bytes;
  const text = new TextDecoder('utf-8').decode(slice);
  return parseEthnicityCsvText(text);
}

export function parseEthnicityCsvText(text: string): EthnicityParseResult {
  const lines = text
    .split(/\r\n|\r|\n/)
    .map((l) => l.replace(/^\uFEFF/, ''))
    .filter((l) => l.trim().length > 0);

  if (lines.length < 2) {
    return {
      records: [],
      errors: [{ row: 1, message: 'File CSV danh mục dân tộc không có dòng dữ liệu hợp lệ.' }],
    };
  }

  const delimiter = detectDelimiter(lines[0]);
  const headers = splitCsvLine(lines[0], delimiter).map(normalizeHeaderKey);
  const findCol = (candidates: string[]): number => headers.findIndex((h) => candidates.includes(h));

  const idIdx = findCol(['id', 'mã', 'ma', 'mã chính thức', 'officialcode', 'official_code']);
  const nameIdx = findCol(['name', 'tên dân tộc', 'tên', 'ten']);
  const ttIdx = findCol(['tt', 'thứ tự', 'thu tu', 'sortorder', 'sort_order']);

  if (idIdx === -1 || nameIdx === -1 || ttIdx === -1) {
    return {
      records: [],
      errors: [
        {
          row: 1,
          message: 'Cấu trúc tiêu đề không đúng chuẩn 3 cột (ID;Name;TT).',
        },
      ],
    };
  }

  const rawEntries: Array<{ rowNum: number; id: string; name: string; rawTT: string }> = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i], delimiter);
    rawEntries.push({
      rowNum: i + 1,
      id: cols[idIdx] ?? '',
      name: cols[nameIdx] ?? '',
      rawTT: cols[ttIdx] ?? '',
    });
  }

  return validateAndBuildEthnicityRecords(rawEntries);
}

/**
 * Parse rows extracted from an Excel (.xlsx/.xls) worksheet (read with { raw: false, defval: '' })
 * preserving exact TEXT codes including leading zeros ("00".."09").
 */
export function parseEthnicitySheetRows(rows: Array<Record<string, unknown>>): EthnicityParseResult {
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

      const id = getAny(['id', 'mã', 'ma', 'mã chính thức', 'officialcode', 'official_code']);
      const name = getAny(['name', 'tên dân tộc', 'tên', 'ten']);
      const rawTT = getAny(['tt', 'thứ tự', 'thu tu', 'sortorder', 'sort_order']);

      return {
        rowNum: idx + 2,
        id,
        name,
        rawTT,
      };
    })
    .filter((entry) => entry.id || entry.name);

  return validateAndBuildEthnicityRecords(rawEntries);
}
