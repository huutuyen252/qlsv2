import ExcelJS from 'exceljs';

export interface SpreadsheetSheetInput {
  name: string;
  rows?: Record<string, unknown>[];
  aoa?: unknown[][];
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeKey(raw: unknown): string {
  const key = String(raw ?? '').trim();
  if (!key || FORBIDDEN_KEYS.has(key)) return '';
  return key;
}

function normalizeCellValue(val: unknown): unknown {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if ('richText' in obj && Array.isArray(obj.richText)) {
      return obj.richText.map((part: any) => String(part?.text ?? '')).join('');
    }
    if ('result' in obj) {
      return normalizeCellValue(obj.result);
    }
    if ('text' in obj) {
      return String(obj.text ?? '');
    }
  }
  return val;
}

function isLegacyBiffXls(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  );
}

function isZipXlsx(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function parseCsvText(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/, 1)[0] || '';
  const commaCount = (firstLine.match(/,/g) || []).length;
  const semiCount = (firstLine.match(/;/g) || []).length;
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const delimiter = tabCount > commaCount && tabCount >= semiCount ? '\t' : semiCount > commaCount ? ';' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}

async function toArrayBuffer(input: File | ArrayBuffer | Uint8Array): Promise<ArrayBuffer> {
  if (input instanceof ArrayBuffer) return input;
  if (input instanceof Uint8Array) {
    const copy = new Uint8Array(input.byteLength);
    copy.set(input);
    return copy.buffer;
  }
  return await input.arrayBuffer();
}

export async function readSpreadsheetToAoa(input: File | ArrayBuffer | Uint8Array): Promise<unknown[][]> {
  const buffer = await toArrayBuffer(input);
  const bytes = new Uint8Array(buffer);

  if (isLegacyBiffXls(bytes)) {
    throw new Error('Định dạng .xls cũ (Excel 97-2003) không còn được hỗ trợ vì lý do bảo mật. Vui lòng lưu tệp dưới dạng .xlsx hoặc .csv.');
  }

  if (!isZipXlsx(bytes)) {
    const text = new TextDecoder('utf-8').decode(bytes);
    return parseCsvText(text);
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const worksheet = workbook.worksheets[0];
  if (!worksheet) return [];

  const result: unknown[][] = [];
  worksheet.eachRow({ includeEmpty: false }, (row) => {
    const values = Array.isArray(row.values) ? row.values.slice(1) : [];
    const normalized = values.map((v) => normalizeCellValue(v));
    if (normalized.some((cell) => String(cell ?? '').trim() !== '')) {
      result.push(normalized);
    }
  });
  return result;
}

export async function readSpreadsheetToJson<T extends Record<string, unknown> = Record<string, unknown>>(
  input: File | ArrayBuffer | Uint8Array,
  options: { defval?: unknown; raw?: boolean } = {}
): Promise<T[]> {
  const aoa = await readSpreadsheetToAoa(input);
  if (aoa.length < 2) return [];

  const defval = options.defval !== undefined ? options.defval : '';
  const headers = aoa[0].map((h) => sanitizeKey(h));
  const rows: T[] = [];

  for (let r = 1; r < aoa.length; r++) {
    const rawRow = aoa[r] || [];
    const obj: Record<string, unknown> = Object.create(null);
    let hasAnyValue = false;

    for (let c = 0; c < headers.length; c++) {
      const header = headers[c];
      if (!header) continue;
      let cell = rawRow[c];
      if (cell === undefined || cell === null || cell === '') {
        cell = defval;
      } else {
        hasAnyValue = true;
        if (options.raw === false) {
          cell = String(cell);
        }
      }
      obj[header] = cell;
    }

    if (hasAnyValue) {
      rows.push({ ...obj } as T);
    }
  }
  return rows;
}

export async function exportSheetsToXlsx(
  sheets: SpreadsheetSheetInput[],
  fileName: string
): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'TDNU Student Management System';
  workbook.created = new Date();

  for (const sheetSpec of sheets) {
    const safeName = (sheetSpec.name || 'Sheet1').replace(/[\\/?*[\]:]/g, '_').slice(0, 31) || 'Sheet1';
    const ws = workbook.addWorksheet(safeName);

    if (sheetSpec.aoa && sheetSpec.aoa.length > 0) {
      for (const row of sheetSpec.aoa) {
        ws.addRow(row);
      }
    } else if (sheetSpec.rows && sheetSpec.rows.length > 0) {
      const headerSet = new Set<string>();
      for (const row of sheetSpec.rows) {
        for (const k of Object.keys(row)) {
          if (!FORBIDDEN_KEYS.has(k)) headerSet.add(k);
        }
      }
      const headers = Array.from(headerSet);
      ws.addRow(headers);
      for (const row of sheetSpec.rows) {
        ws.addRow(headers.map((h) => (row[h] === undefined || row[h] === null ? '' : row[h])));
      }
    }

    const headerRow = ws.getRow(1);
    if (headerRow.cellCount > 0) {
      headerRow.font = { bold: true };
    }
    ws.columns.forEach((col) => {
      let maxLen = 12;
      col.eachCell?.({ includeEmpty: false }, (cell) => {
        const len = String(cell.value ?? '').length;
        if (len > maxLen) maxLen = Math.min(len + 4, 48);
      });
      col.width = maxLen;
    });
  }

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName.endsWith('.xlsx') ? fileName : `${fileName}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
