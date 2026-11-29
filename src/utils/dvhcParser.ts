/**
 * Strict parser for the standard 2-level Vietnamese Administrative Units (DVHC) file.
 *
 * Exact 6-column source schema:
 *   Mã;ParentID;Name;FullName;ShortName;Level
 *
 * Non-negotiable fidelity rules:
 *   1. Never invent new records or missing parents.
 *   2. Never infer or alter missing characters/accents (preserve file values verbatim).
 *   3. Never alter administrative codes (`Mã`, `ParentID`) — keep exact string as present in file (e.g. "1", "4", "8", "100004", "79").
 *   4. Never normalize against external datasets outside the provided file.
 */

export interface StandardDvhcRecord {
  /** Exact primary key `Mã` from file (preserved verbatim as TEXT) */
  id: string;
  officialCode: string;
  /** Exact `ParentID` from file: null for Level 1, province `Mã` for Level 2 */
  parentId: string | null;
  /** Mapped 2-tier level: Level 1 -> PROVINCE, Level 2 -> COMMUNE */
  unitLevel: 'PROVINCE' | 'COMMUNE';
  /** Exact numeric Level from file: 1 or 2 */
  levelCode: 1 | 2;
  /** Exact `Name` from file */
  name: string;
  /** Exact `FullName` from file */
  fullName: string;
  /** Exact `ShortName` from file */
  shortName: string;
  /** Deterministic administrative prefix present verbatim in `Name` (Thành phố / Tỉnh / Phường / Xã / Đặc khu) */
  unitType: string;
  effectiveFrom?: string;
  status?: 'ACTIVE' | 'MERGED' | 'INACTIVE';
}

function extractExactUnitTypePrefix(name: string, levelCode: 1 | 2): string {
  if (levelCode === 1) {
    if (name.startsWith('Thành phố ')) return 'Thành phố';
    if (name.startsWith('Tỉnh ')) return 'Tỉnh';
    return '';
  }
  if (name.startsWith('Phường ')) return 'Phường';
  if (name.startsWith('Xã ')) return 'Xã';
  if (name.startsWith('Đặc khu ')) return 'Đặc khu';
  return '';
}

export interface DvhcParseResult {
  records: StandardDvhcRecord[];
  errors: Array<{ row: number; message: string }>;
  encoding: 'utf-8' | 'macintosh' | 'tabular';
  stats: {
    total: number;
    provinces: number;
    communes: number;
  };
}

/**
 * Decode raw CSV bytes strictly:
 * - UTF-8 (with or without BOM) if valid UTF-8 byte sequences;
 * - Fallback to MacRoman ('macintosh') if file contains Macintosh-encoded non-UTF-8 bytes.
 * Never attempts to repair or guess literal '?' bytes.
 */
export function decodeDvhcBytes(bytes: Uint8Array): { text: string; encoding: 'utf-8' | 'macintosh' } {
  const hasUtf8Bom =
    bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const slice = hasUtf8Bom ? bytes.subarray(3) : bytes;

  try {
    const utf8Text = new TextDecoder('utf-8', { fatal: true }).decode(slice);
    return { text: utf8Text, encoding: 'utf-8' };
  } catch {
    const macText = new TextDecoder('macintosh').decode(bytes);
    return { text: macText, encoding: 'macintosh' };
  }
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

function validateAndBuildRecords(
  rawEntries: Array<{
    rowNum: number;
    code: string;
    parentId: string;
    name: string;
    fullName: string;
    shortName: string;
    rawLevel: string;
    unitType?: string;
    effectiveFrom?: string;
    status?: 'ACTIVE' | 'MERGED' | 'INACTIVE';
  }>,
  encoding: 'utf-8' | 'macintosh' | 'tabular'
): DvhcParseResult {
  const errors: Array<{ row: number; message: string }> = [];
  const seenCodes = new Set<string>();
  const provinceCodes = new Set<string>();
  const provinces: StandardDvhcRecord[] = [];
  const rawCommunes: Array<{ rowNum: number; rec: StandardDvhcRecord }> = [];

  for (const item of rawEntries) {
    const code = item.code.trim();
    const parentId = item.parentId.trim();
    const name = item.name.trim();
    const fullName = item.fullName.trim();
    const shortName = item.shortName.trim();
    const levelNorm = item.rawLevel.trim().toUpperCase();

    if (!code) {
      errors.push({ row: item.rowNum, message: 'Thiếu mã đơn vị hành chính (Mã).' });
      continue;
    }
    if (!name) {
      errors.push({ row: item.rowNum, message: `Mã "${code}": thiếu tên đơn vị (Name).` });
      continue;
    }
    if (seenCodes.has(code)) {
      errors.push({ row: item.rowNum, message: `Trùng mã đơn vị hành chính "${code}".` });
      continue;
    }

    let levelCode: 1 | 2 | null = null;
    if (levelNorm === '1' || levelNorm === 'PROVINCE') {
      levelCode = 1;
    } else if (levelNorm === '2' || levelNorm === 'COMMUNE') {
      levelCode = 2;
    }

    if (levelCode === null) {
      errors.push({
        row: item.rowNum,
        message: `Mã "${code}": giá trị Level "${item.rawLevel}" không hợp lệ (chỉ chấp nhận 1 hoặc 2).`,
      });
      continue;
    }

    if (levelCode === 1) {
      if (parentId) {
        errors.push({
          row: item.rowNum,
          message: `Mã "${code}" (Level 1): không được có ParentID ("${parentId}").`,
        });
        continue;
      }
      seenCodes.add(code);
      provinceCodes.add(code);
      provinces.push({
        id: code,
        officialCode: code,
        parentId: null,
        unitLevel: 'PROVINCE',
        levelCode: 1,
        name,
        fullName: fullName || name,
        shortName: shortName || name,
        unitType: (item.unitType || '').trim() || extractExactUnitTypePrefix(name, 1),
        effectiveFrom: item.effectiveFrom,
        status: item.status || 'ACTIVE',
      });
    } else {
      if (!parentId) {
        errors.push({
          row: item.rowNum,
          message: `Mã "${code}" (Level 2): thiếu ParentID liên kết đến Tỉnh/Thành phố.`,
        });
        continue;
      }
      seenCodes.add(code);
      rawCommunes.push({
        rowNum: item.rowNum,
        rec: {
          id: code,
          officialCode: code,
          parentId,
          unitLevel: 'COMMUNE',
          levelCode: 2,
          name,
          fullName: fullName || name,
          shortName: shortName || name,
          unitType: (item.unitType || '').trim() || extractExactUnitTypePrefix(name, 2),
          effectiveFrom: item.effectiveFrom,
          status: item.status || 'ACTIVE',
        },
      });
    }
  }

  // Validate foreign key integrity (ParentID must exist in Level 1 — never fabricate parents)
  const validCommunes: StandardDvhcRecord[] = [];
  for (const { rowNum, rec } of rawCommunes) {
    if (!rec.parentId || !provinceCodes.has(rec.parentId)) {
      errors.push({
        row: rowNum,
        message: `Mã "${rec.officialCode}": ParentID "${rec.parentId}" không tồn tại trong danh sách Tỉnh/Thành phố (Level 1).`,
      });
      continue;
    }
    validCommunes.push(rec);
  }

  const records = [...provinces, ...validCommunes];
  return {
    records,
    errors,
    encoding,
    stats: {
      total: records.length,
      provinces: provinces.length,
      communes: validCommunes.length,
    },
  };
}

/**
 * Parse raw CSV text following the exact 6-column structure:
 *   Mã;ParentID;Name;FullName;ShortName;Level
 */
export function parseDvhcCsvText(
  text: string,
  encoding: 'utf-8' | 'macintosh' = 'utf-8'
): DvhcParseResult {
  const lines = text
    .split(/\r\n|\r|\n/)
    .map((l) => l.replace(/^\uFEFF/, ''))
    .filter((l) => l.trim().length > 0);

  if (lines.length < 2) {
    return {
      records: [],
      errors: [{ row: 1, message: 'File CSV không có dòng dữ liệu hợp lệ.' }],
      encoding,
      stats: { total: 0, provinces: 0, communes: 0 },
    };
  }

  const delimiter = detectDelimiter(lines[0]);
  const headers = splitCsvLine(lines[0], delimiter).map(normalizeHeaderKey);

  const findCol = (candidates: string[]): number =>
    headers.findIndex((h) => candidates.includes(h));

  const codeIdx = findCol(['mã', 'ma', 'mã chính thức', 'officialcode', 'official_code', 'id']);
  const parentIdx = findCol(['parentid', 'parent_id', 'mã tỉnh/tp cha', 'parentofficialcode']);
  const nameIdx = findCol(['name', 'tên đơn vị', 'ten']);
  const fullNameIdx = findCol(['fullname', 'full_name', 'tên đầy đủ']);
  const shortNameIdx = findCol(['shortname', 'short_name', 'tên ngắn']);
  const levelIdx = findCol(['level', 'cấp', 'unitlevel', 'unit_level']);

  if (codeIdx === -1 || parentIdx === -1 || nameIdx === -1 || levelIdx === -1) {
    return {
      records: [],
      errors: [
        {
          row: 1,
          message:
            'Cấu trúc tiêu đề không đúng chuẩn 6 cột (Mã;ParentID;Name;FullName;ShortName;Level).',
        },
      ],
      encoding,
      stats: { total: 0, provinces: 0, communes: 0 },
    };
  }

  const rawEntries: Array<{
    rowNum: number;
    code: string;
    parentId: string;
    name: string;
    fullName: string;
    shortName: string;
    rawLevel: string;
  }> = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i], delimiter);
    rawEntries.push({
      rowNum: i + 1,
      code: cols[codeIdx] ?? '',
      parentId: cols[parentIdx] ?? '',
      name: cols[nameIdx] ?? '',
      fullName: fullNameIdx >= 0 ? (cols[fullNameIdx] ?? '') : '',
      shortName: shortNameIdx >= 0 ? (cols[shortNameIdx] ?? '') : '',
      rawLevel: cols[levelIdx] ?? '',
    });
  }

  return validateAndBuildRecords(rawEntries, encoding);
}

/**
 * Decode and parse raw CSV file bytes (Uint8Array / Buffer).
 */
export function parseDvhcBytes(bytes: Uint8Array): DvhcParseResult {
  const { text, encoding } = decodeDvhcBytes(bytes);
  return parseDvhcCsvText(text, encoding);
}

/**
 * Parse rows extracted from an Excel (.xlsx/.xls) worksheet (read with { raw: false, defval: '' })
 * supporting the exact 6-column schema (Mã, ParentID, Name, FullName, ShortName, Level)
 * as well as legacy admin columns without altering codes or inventing data.
 */
export function parseDvhcSheetRows(rows: Array<Record<string, unknown>>): DvhcParseResult {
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

      const code = getAny(['mã', 'ma', 'mã chính thức', 'officialcode', 'official_code', 'id']);
      const parentId = getAny([
        'parentid',
        'parent_id',
        'mã tỉnh/tp cha',
        'parentofficialcode',
        'parent_official_code',
        'ma_tinh',
      ]);
      const name = getAny(['name', 'tên đơn vị', 'ten']);
      const fullName = getAny(['fullname', 'full_name', 'tên đầy đủ']);
      const shortName = getAny(['shortname', 'short_name', 'tên ngắn']);
      const rawLevel = getAny(['level', 'cấp', 'unitlevel', 'unit_level', 'cap']);
      const unitType = getAny(['loại hình', 'unittype', 'unit_type', 'loai']);
      const effectiveFrom = getAny(['ngày hiệu lực', 'effectivefrom', 'effective_from']);

      return {
        rowNum: idx + 2,
        code,
        parentId,
        name,
        fullName,
        shortName,
        rawLevel,
        unitType,
        effectiveFrom: effectiveFrom || undefined,
      };
    })
    .filter((entry) => entry.code || entry.name);

  return validateAndBuildRecords(rawEntries, 'tabular');
}
