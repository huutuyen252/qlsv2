import ExcelJS from 'exceljs';

export type ExcelColumnKind = 'index' | 'text' | 'date' | 'number' | 'percent';

export interface SchoolExcelColumn<TRow = Record<string, unknown>> {
  key: string;
  header: string;
  kind?: ExcelColumnKind;
  align?: 'left' | 'center' | 'right';
  numFmt?: string;
  minWidth?: number;
  maxWidth?: number;
  wrapText?: boolean;
  getValue?: (row: TRow, index: number) => unknown;
}

export interface SchoolExcelSignatureConfig {
  show?: boolean;
  leftTitle?: string;
  leftNote?: string;
  rightTitle?: string;
  rightNote?: string;
}

export interface SchoolExcelReportConfig<TRow = Record<string, unknown>> {
  title: string;
  subtitle?: string;
  infoLines?: string[];
  sheetName?: string;
  fileName: string;
  columns: SchoolExcelColumn<TRow>[];
  rows: TRow[];
  schoolName?: string;
  unitName?: string;
  location?: string;
  reportDate?: Date;
  documentCode?: string;
  summaryText?: string;
  orientation?: 'landscape' | 'portrait';
  signatures?: SchoolExcelSignatureConfig;
}

const FONT_FAMILY = 'Times New Roman';
const COLOR_NAVY_HEADER = 'FF1E3A5F';
const COLOR_TEXT_PRIMARY = 'FF0F172A';
const COLOR_TEXT_MUTED = 'FF334155';
const COLOR_ZEBRA = 'FFF8FAFC';
const COLOR_SUMMARY_BG = 'FFEFF6FF';
const COLOR_BORDER_CELL = 'FFCBD5E1';
const COLOR_BORDER_STRONG = 'FF1E3A5F';

const DEFAULT_DATE_NUM_FMT = 'dd/mm/yyyy';

type WorkbookConstructor = new () => ExcelJS.Workbook;

function resolveWorkbookConstructor(): WorkbookConstructor {
  const mod = ExcelJS as unknown as {
    Workbook?: WorkbookConstructor;
    default?: { Workbook?: WorkbookConstructor };
  };
  const ctor = mod.Workbook ?? mod.default?.Workbook;
  if (!ctor) {
    throw new Error('Không thể khởi tạo thư viện ExcelJS.');
  }
  return ctor;
}

/**
 * Safely parses an ISO date (`YYYY-MM-DD`, ISO timestamp) or Vietnamese date (`DD/MM/YYYY`)
 * into a UTC midnight Date object for true Excel date cells (avoiding local timezone shift).
 * Returns null if the value is empty or invalid (never fabricates a date).
 */
export function parseReportDateValue(raw: unknown): Date | null {
  if (raw == null || raw === '') return null;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return new Date(Date.UTC(raw.getUTCFullYear(), raw.getUTCMonth(), raw.getUTCDate()));
  }
  const str = String(raw).trim();
  if (!str) return null;

  // ISO YYYY-MM-DD or YYYY-MM-DDTHH:mm:ss...
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(str);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) {
      return dt;
    }
    return null;
  }

  // Vietnamese DD/MM/YYYY
  const viMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(str);
  if (viMatch) {
    const d = Number(viMatch[1]);
    const m = Number(viMatch[2]);
    const y = Number(viMatch[3]);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) {
      return dt;
    }
    return null;
  }

  return null;
}

/**
 * Formats a JS Date into Vietnamese administrative text:
 * "TP. Hồ Chí Minh, ngày 05 tháng 03 năm 2026"
 */
export function formatAdministrativeDateLine(date: Date, location = 'TP. Hồ Chí Minh'): string {
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = date.getFullYear();
  return location
    ? `${location}, ngày ${day} tháng ${month} năm ${year}`
    : `Ngày ${day} tháng ${month} năm ${year}`;
}

/**
 * Formats a JS Date as `DD/MM/YYYY` for metadata labels.
 */
export function formatViDateShort(date: Date): string {
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = date.getFullYear();
  return `${day}/${month}/${year}`;
}

/**
 * Sanitizes worksheet names to comply with Excel's strict 31-character & forbidden-character rules.
 */
function sanitizeSheetName(name?: string): string {
  const cleaned = (name || 'BaoCao')
    .replace(/[\\/*?:[\]]/g, '_')
    .trim();
  return (cleaned || 'BaoCao').slice(0, 31);
}

/**
 * Estimates display width of a string in Excel character units for Times New Roman 11pt.
 * Uppercase letters and accented Vietnamese letters are slightly wider than narrow ASCII.
 */
function estimateTextDisplayLength(text: string): number {
  if (!text) return 0;
  let maxLineLen = 0;
  for (const line of text.split(/\r?\n/)) {
    let score = 0;
    for (const ch of line) {
      if (ch === ' ' || ch === '.' || ch === ',' || ch === ':' || ch === '/' || ch === 'i' || ch === 'l') {
        score += 0.65;
      } else if (ch >= 'A' && ch <= 'Z') {
        score += 1.18;
      } else if (ch.charCodeAt(0) > 127) {
        score += ch === ch.toUpperCase() && ch !== ch.toLowerCase() ? 1.2 : 1.05;
      } else {
        score += 1.0;
      }
    }
    if (score > maxLineLen) maxLineLen = score;
  }
  return maxLineLen;
}

/**
 * Estimates the number of visual wrapped lines for a string given a column width in Excel units.
 */
function estimateWrappedLines(text: string, colWidth: number): number {
  if (!text) return 1;
  const effectiveCharsPerLine = Math.max(6, Math.floor((colWidth - 2.5) * 0.92));
  let totalLines = 0;
  for (const paragraph of text.split(/\r?\n/)) {
    const words = paragraph.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      totalLines += 1;
      continue;
    }
    let lines = 1;
    let currentLen = 0;
    for (const word of words) {
      const wLen = Math.ceil(estimateTextDisplayLength(word));
      if (currentLen === 0) {
        if (wLen > effectiveCharsPerLine) {
          lines += Math.floor((wLen - 1) / effectiveCharsPerLine);
          currentLen = wLen % effectiveCharsPerLine || effectiveCharsPerLine;
        } else {
          currentLen = wLen;
        }
      } else if (currentLen + 1 + wLen <= effectiveCharsPerLine) {
        currentLen += 1 + wLen;
      } else {
        lines += 1;
        if (wLen > effectiveCharsPerLine) {
          lines += Math.floor((wLen - 1) / effectiveCharsPerLine);
          currentLen = wLen % effectiveCharsPerLine || effectiveCharsPerLine;
        } else {
          currentLen = wLen;
        }
      }
    }
    totalLines += lines;
  }
  return Math.max(1, totalLines);
}

function getDisplaySampleForWidth(
  value: unknown,
  kind: ExcelColumnKind,
  numFmt?: string
): string {
  if (value == null || value === '') return '';
  if (kind === 'date') {
    const parsed = parseReportDateValue(value);
    if (parsed) {
      const fmt = numFmt || DEFAULT_DATE_NUM_FMT;
      return fmt.length >= 10 ? '00/00/0000' : fmt;
    }
    return String(value);
  }
  if (kind === 'percent' && typeof value === 'number') {
    return `${value.toFixed(2)}%`;
  }
  if ((kind === 'number' || kind === 'index') && typeof value === 'number') {
    return String(value);
  }
  return String(value);
}

/**
 * Builds a complete, school-standard ExcelJS Workbook for Trường Đại học Trần Đại Nghĩa.
 */
export async function buildSchoolExcelWorkbook<TRow = Record<string, unknown>>(
  config: SchoolExcelReportConfig<TRow>
): Promise<ExcelJS.Workbook> {
  const WorkbookCtor = resolveWorkbookConstructor();
  const workbook = new WorkbookCtor();

  const reportDate = config.reportDate || new Date();
  const schoolName = (config.schoolName || 'TRƯỜNG ĐẠI HỌC TRẦN ĐẠI NGHĨA').toUpperCase();
  const unitName = (config.unitName || 'PHÒNG ĐÀO TẠO VÀ QUẢN LÝ SINH VIÊN').toUpperCase();
  const location = config.location ?? 'TP. Hồ Chí Minh';
  const colCount = config.columns.length;
  const orientation = config.orientation || (colCount >= 7 ? 'landscape' : 'portrait');

  workbook.creator = 'Hệ thống Quản trị Học vụ - Trường Đại học Trần Đại Nghĩa';
  workbook.lastModifiedBy = 'TDNU EduAdmin';
  workbook.created = reportDate;
  workbook.modified = reportDate;
  workbook.properties.date1904 = false;

  const worksheet = workbook.addWorksheet(sanitizeSheetName(config.sheetName), {
    properties: {
      defaultRowHeight: 20,
    },
    pageSetup: {
      paperSize: 9, // A4
      orientation,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      horizontalCentered: true,
      margins: {
        left: 0.4,
        right: 0.4,
        top: 0.5,
        bottom: 0.55,
        header: 0.25,
        footer: 0.25,
      },
    },
    headerFooter: {
      oddFooter: '&LTrường Đại học Trần Đại Nghĩa&RTrang &P / &N',
    },
  });

  // Compute balanced left/right administrative header column split
  const leftEndCol = Math.max(2, Math.floor(colCount / 2));
  const rightStartCol = Math.min(colCount, leftEndCol + 1);

  // ── 1. Official Administrative Header (Rows 1–3) ──
  if (colCount >= 4) {
    worksheet.mergeCells(1, 1, 1, leftEndCol);
    worksheet.mergeCells(1, rightStartCol, 1, colCount);
    worksheet.mergeCells(2, 1, 2, leftEndCol);
    worksheet.mergeCells(2, rightStartCol, 2, colCount);
    worksheet.mergeCells(3, 1, 3, leftEndCol);
    worksheet.mergeCells(3, rightStartCol, 3, colCount);

    const row1 = worksheet.getRow(1);
    row1.height = 20;
    const schoolCell = row1.getCell(1);
    schoolCell.value = schoolName;
    schoolCell.font = { name: FONT_FAMILY, size: 11, bold: true, color: { argb: COLOR_TEXT_PRIMARY } };
    schoolCell.alignment = { horizontal: 'center', vertical: 'middle' };

    const republicCell = row1.getCell(rightStartCol);
    republicCell.value = 'CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM';
    republicCell.font = { name: FONT_FAMILY, size: 11, bold: true, color: { argb: COLOR_TEXT_PRIMARY } };
    republicCell.alignment = { horizontal: 'center', vertical: 'middle' };

    const row2 = worksheet.getRow(2);
    row2.height = 20;
    const unitCell = row2.getCell(1);
    unitCell.value = unitName;
    unitCell.font = {
      name: FONT_FAMILY,
      size: 10.5,
      bold: true,
      underline: true,
      color: { argb: COLOR_TEXT_PRIMARY },
    };
    unitCell.alignment = { horizontal: 'center', vertical: 'middle' };

    const mottoCell = row2.getCell(rightStartCol);
    mottoCell.value = 'Độc lập - Tự do - Hạnh phúc';
    mottoCell.font = {
      name: FONT_FAMILY,
      size: 11,
      bold: true,
      underline: true,
      color: { argb: COLOR_TEXT_PRIMARY },
    };
    mottoCell.alignment = { horizontal: 'center', vertical: 'middle' };

    const row3 = worksheet.getRow(3);
    row3.height = 19;
    if (config.documentCode) {
      const codeCell = row3.getCell(1);
      codeCell.value = `Số: ${config.documentCode}`;
      codeCell.font = { name: FONT_FAMILY, size: 10.5, italic: true, color: { argb: COLOR_TEXT_MUTED } };
      codeCell.alignment = { horizontal: 'center', vertical: 'middle' };
    }
    const dateLineCell = row3.getCell(rightStartCol);
    dateLineCell.value = formatAdministrativeDateLine(reportDate, location);
    dateLineCell.font = { name: FONT_FAMILY, size: 10.5, italic: true, color: { argb: COLOR_TEXT_MUTED } };
    dateLineCell.alignment = { horizontal: 'center', vertical: 'middle' };
  } else {
    worksheet.mergeCells(1, 1, 1, colCount);
    const r1 = worksheet.getRow(1);
    r1.height = 20;
    r1.getCell(1).value = schoolName;
    r1.getCell(1).font = { name: FONT_FAMILY, size: 11, bold: true, color: { argb: COLOR_TEXT_PRIMARY } };
    r1.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };

    worksheet.mergeCells(2, 1, 2, colCount);
    const r2 = worksheet.getRow(2);
    r2.height = 19;
    r2.getCell(1).value = unitName;
    r2.getCell(1).font = { name: FONT_FAMILY, size: 10.5, bold: true, color: { argb: COLOR_TEXT_MUTED } };
    r2.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };

    worksheet.mergeCells(3, 1, 3, colCount);
    const r3 = worksheet.getRow(3);
    r3.height = 18;
    r3.getCell(1).value = formatAdministrativeDateLine(reportDate, location);
    r3.getCell(1).font = { name: FONT_FAMILY, size: 10.5, italic: true, color: { argb: COLOR_TEXT_MUTED } };
    r3.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
  }

  // Row 4: Spacer
  worksheet.getRow(4).height = 8;

  // ── 2. Centered Report Title & Metadata Block ──
  let cursorRow = 5;

  worksheet.mergeCells(cursorRow, 1, cursorRow, colCount);
  const titleRow = worksheet.getRow(cursorRow);
  titleRow.height = 28;
  const titleCell = titleRow.getCell(1);
  titleCell.value = config.title.trim().toUpperCase();
  titleCell.font = {
    name: FONT_FAMILY,
    size: 14,
    bold: true,
    color: { argb: COLOR_NAVY_HEADER },
  };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  cursorRow += 1;

  if (config.subtitle) {
    worksheet.mergeCells(cursorRow, 1, cursorRow, colCount);
    const subRow = worksheet.getRow(cursorRow);
    subRow.height = 20;
    const subCell = subRow.getCell(1);
    subCell.value = config.subtitle;
    subCell.font = {
      name: FONT_FAMILY,
      size: 11,
      italic: true,
      color: { argb: COLOR_TEXT_MUTED },
    };
    subCell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cursorRow += 1;
  }

  if (config.infoLines && config.infoLines.length > 0) {
    for (const line of config.infoLines) {
      if (!line.trim()) continue;
      worksheet.mergeCells(cursorRow, 1, cursorRow, colCount);
      const infoRow = worksheet.getRow(cursorRow);
      infoRow.height = 19;
      const infoCell = infoRow.getCell(1);
      infoCell.value = line;
      infoCell.font = {
        name: FONT_FAMILY,
        size: 10.5,
        color: { argb: COLOR_TEXT_PRIMARY },
      };
      infoCell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cursorRow += 1;
    }
  }

  // Spacer before table header
  worksheet.getRow(cursorRow).height = 8;
  cursorRow += 1;

  // ── 3. Auto-Fit Column Width Calculation ──
  const resolvedValues: unknown[][] = config.rows.map((row, rowIndex) =>
    config.columns.map((col) => {
      if (col.getValue) return col.getValue(row, rowIndex);
      if (col.kind === 'index') return rowIndex + 1;
      return (row as Record<string, unknown>)[col.key];
    })
  );

  const computedWidths: number[] = config.columns.map((col, colIdx) => {
    const kind = col.kind || 'text';
    const minW = col.minWidth ?? (kind === 'index' ? 6 : kind === 'date' ? 15 : 10);
    const maxW = col.maxWidth ?? (kind === 'index' ? 8 : kind === 'date' ? 18 : 42);

    // Header width (allow neat two-line wrap on long headers if needed)
    const headerLen = estimateTextDisplayLength(col.header);
    let bestWidth = Math.min(maxW, Math.ceil(headerLen * 1.08) + 3.5);

    for (let rIdx = 0; rIdx < resolvedValues.length; rIdx++) {
      const sample = getDisplaySampleForWidth(resolvedValues[rIdx][colIdx], kind, col.numFmt);
      if (!sample) continue;
      const cellLen = estimateTextDisplayLength(sample);
      const needed = Math.ceil(cellLen) + 3.2;
      if (needed > bestWidth) {
        bestWidth = needed;
      }
    }

    return Math.max(minW, Math.min(maxW, Number(bestWidth.toFixed(1))));
  });

  computedWidths.forEach((width, idx) => {
    worksheet.getColumn(idx + 1).width = width;
  });

  // ── 4. Table Header Row ──
  const headerRowNumber = cursorRow;
  const headerRow = worksheet.getRow(headerRowNumber);
  let maxHeaderLines = 1;

  config.columns.forEach((col, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = col.header;
    cell.font = {
      name: FONT_FAMILY,
      size: 11,
      bold: true,
      color: { argb: 'FFFFFFFF' },
    };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: COLOR_NAVY_HEADER },
    };
    cell.alignment = {
      horizontal: 'center',
      vertical: 'middle',
      wrapText: true,
    };
    cell.border = {
      top: { style: 'thin', color: { argb: COLOR_BORDER_STRONG } },
      bottom: { style: 'medium', color: { argb: COLOR_BORDER_STRONG } },
      left: { style: 'thin', color: { argb: 'FF475569' } },
      right: { style: 'thin', color: { argb: 'FF475569' } },
    };

    const lines = estimateWrappedLines(col.header, computedWidths[idx]);
    if (lines > maxHeaderLines) maxHeaderLines = lines;
  });
  headerRow.height = Math.max(28, maxHeaderLines * 15 + 10);
  cursorRow += 1;

  // ── 5. Data Rows ──
  const firstDataRowNumber = cursorRow;

  for (let rIdx = 0; rIdx < resolvedValues.length; rIdx++) {
    const excelRow = worksheet.getRow(cursorRow);
    const isEvenStripe = rIdx % 2 === 1;
    const isLastDataRow = rIdx === resolvedValues.length - 1;
    let maxLinesInRow = 1;

    config.columns.forEach((col, colIdx) => {
      const cell = excelRow.getCell(colIdx + 1);
      const kind = col.kind || 'text';
      const rawVal = resolvedValues[rIdx][colIdx];
      const shouldWrap = col.wrapText ?? (kind === 'text');

      if (kind === 'index') {
        const numeric = typeof rawVal === 'number' ? rawVal : rIdx + 1;
        cell.value = numeric;
        cell.numFmt = col.numFmt || '#,##0';
      } else if (kind === 'date') {
        const parsedDate = parseReportDateValue(rawVal);
        if (parsedDate) {
          cell.value = parsedDate;
          cell.numFmt = col.numFmt || DEFAULT_DATE_NUM_FMT;
        } else {
          cell.value = rawVal != null && String(rawVal).trim() !== '' ? String(rawVal).trim() : '';
          cell.numFmt = '@';
        }
      } else if (kind === 'number') {
        if (rawVal === '' || rawVal == null) {
          cell.value = '';
        } else {
          const num = typeof rawVal === 'number' ? rawVal : Number(rawVal);
          if (!Number.isNaN(num)) {
            cell.value = num;
            if (col.numFmt) cell.numFmt = col.numFmt;
          } else {
            cell.value = String(rawVal);
            cell.numFmt = '@';
          }
        }
      } else if (kind === 'percent') {
        if (rawVal === '' || rawVal == null) {
          cell.value = '';
        } else {
          const num = typeof rawVal === 'number' ? rawVal : Number(rawVal);
          if (!Number.isNaN(num)) {
            cell.value = num;
            cell.numFmt = col.numFmt || '0.00"%"';
          } else {
            cell.value = String(rawVal);
            cell.numFmt = '@';
          }
        }
      } else {
        // Explicit text cell to preserve leading zeros (MSSV, phone numbers, codes)
        const strVal = rawVal == null ? '' : String(rawVal);
        cell.value = strVal;
        cell.numFmt = '@';

        if (shouldWrap && strVal) {
          const lines = estimateWrappedLines(strVal, computedWidths[colIdx]);
          if (lines > maxLinesInRow) maxLinesInRow = lines;
        }
      }

      const defaultAlign: 'left' | 'center' | 'right' =
        kind === 'index' || kind === 'date'
          ? 'center'
          : kind === 'number' || kind === 'percent'
          ? 'right'
          : 'left';

      cell.font = {
        name: FONT_FAMILY,
        size: 11,
        color: { argb: COLOR_TEXT_PRIMARY },
      };
      cell.alignment = {
        horizontal: col.align || defaultAlign,
        vertical: 'middle',
        wrapText: shouldWrap,
      };
      if (isEvenStripe) {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: COLOR_ZEBRA },
        };
      }
      cell.border = {
        top: { style: 'thin', color: { argb: COLOR_BORDER_CELL } },
        bottom: {
          style: isLastDataRow ? 'medium' : 'thin',
          color: { argb: isLastDataRow ? COLOR_BORDER_STRONG : COLOR_BORDER_CELL },
        },
        left: { style: 'thin', color: { argb: COLOR_BORDER_CELL } },
        right: { style: 'thin', color: { argb: COLOR_BORDER_CELL } },
      };
    });

    excelRow.height = Math.max(22, maxLinesInRow * 16 + 6);
    cursorRow += 1;
  }

  const lastDataRowNumber = Math.max(headerRowNumber, cursorRow - 1);

  // Freeze table header row & enable Excel AutoFilter
  worksheet.views = [
    {
      state: 'frozen',
      ySplit: headerRowNumber,
      showGridLines: true,
    },
  ];
  worksheet.autoFilter = {
    from: { row: headerRowNumber, column: 1 },
    to: { row: lastDataRowNumber, column: colCount },
  };
  worksheet.pageSetup.printTitlesRow = `${headerRowNumber}:${headerRowNumber}`;

  // ── 6. Summary Row ──
  if (config.summaryText) {
    worksheet.mergeCells(cursorRow, 1, cursorRow, colCount);
    const summaryRow = worksheet.getRow(cursorRow);
    summaryRow.height = 23;
    const summaryCell = summaryRow.getCell(1);
    summaryCell.value = config.summaryText;
    summaryCell.font = {
      name: FONT_FAMILY,
      size: 11,
      bold: true,
      color: { argb: COLOR_NAVY_HEADER },
    };
    summaryCell.alignment = { horizontal: 'left', vertical: 'middle' };
    for (let c = 1; c <= colCount; c++) {
      const cell = summaryRow.getCell(c);
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: COLOR_SUMMARY_BG },
      };
      cell.border = {
        top: { style: 'thin', color: { argb: COLOR_BORDER_STRONG } },
        bottom: { style: 'thin', color: { argb: COLOR_BORDER_STRONG } },
        left: c === 1 ? { style: 'thin', color: { argb: COLOR_BORDER_STRONG } } : undefined,
        right: c === colCount ? { style: 'thin', color: { argb: COLOR_BORDER_STRONG } } : undefined,
      };
    }
    cursorRow += 1;
  }

  // ── 7. Official School Signature Block (Zero Fabricated Names) ──
  const showSignatures = config.signatures?.show ?? true;
  if (showSignatures && colCount >= 4) {
    cursorRow += 1; // Blank spacer row

    const leftSigTitle = config.signatures?.leftTitle || 'NGƯỜI LẬP BIỂU';
    const leftSigNote = config.signatures?.leftNote || '(Ký và ghi rõ họ tên)';
    const rightSigTitle = config.signatures?.rightTitle || 'XÁC NHẬN CỦA ĐƠN VỊ';
    const rightSigNote = config.signatures?.rightNote || '(Ký, ghi rõ họ tên và đóng dấu)';

    worksheet.mergeCells(cursorRow, 1, cursorRow, leftEndCol);
    worksheet.mergeCells(cursorRow, rightStartCol, cursorRow, colCount);
    const sigTitleRow = worksheet.getRow(cursorRow);
    sigTitleRow.height = 20;

    const lTitleCell = sigTitleRow.getCell(1);
    lTitleCell.value = leftSigTitle;
    lTitleCell.font = { name: FONT_FAMILY, size: 11, bold: true, color: { argb: COLOR_TEXT_PRIMARY } };
    lTitleCell.alignment = { horizontal: 'center', vertical: 'middle' };

    const rTitleCell = sigTitleRow.getCell(rightStartCol);
    rTitleCell.value = rightSigTitle;
    rTitleCell.font = { name: FONT_FAMILY, size: 11, bold: true, color: { argb: COLOR_TEXT_PRIMARY } };
    rTitleCell.alignment = { horizontal: 'center', vertical: 'middle' };

    cursorRow += 1;

    worksheet.mergeCells(cursorRow, 1, cursorRow, leftEndCol);
    worksheet.mergeCells(cursorRow, rightStartCol, cursorRow, colCount);
    const sigNoteRow = worksheet.getRow(cursorRow);
    sigNoteRow.height = 18;

    const lNoteCell = sigNoteRow.getCell(1);
    lNoteCell.value = leftSigNote;
    lNoteCell.font = { name: FONT_FAMILY, size: 10, italic: true, color: { argb: COLOR_TEXT_MUTED } };
    lNoteCell.alignment = { horizontal: 'center', vertical: 'middle' };

    const rNoteCell = sigNoteRow.getCell(rightStartCol);
    rNoteCell.value = rightSigNote;
    rNoteCell.font = { name: FONT_FAMILY, size: 10, italic: true, color: { argb: COLOR_TEXT_MUTED } };
    rNoteCell.alignment = { horizontal: 'center', vertical: 'middle' };
  }

  return workbook;
}

/**
 * Generates an `.xlsx` binary buffer from the configured school report.
 */
export async function buildSchoolExcelBuffer<TRow = Record<string, unknown>>(
  config: SchoolExcelReportConfig<TRow>
): Promise<ArrayBuffer> {
  const workbook = await buildSchoolExcelWorkbook(config);
  const rawBuffer = await workbook.xlsx.writeBuffer();
  if (rawBuffer instanceof ArrayBuffer) {
    return rawBuffer;
  }
  const uint8 = new Uint8Array(rawBuffer as ArrayLike<number>);
  return uint8.buffer.slice(uint8.byteOffset, uint8.byteOffset + uint8.byteLength);
}

/**
 * Generates a formatted school-standard `.xlsx` file using ExcelJS and triggers a browser download.
 */
export async function exportSchoolExcelReport<TRow = Record<string, unknown>>(
  config: SchoolExcelReportConfig<TRow>
): Promise<string> {
  const arrayBuffer = await buildSchoolExcelBuffer(config);
  const finalFileName = config.fileName.endsWith('.xlsx') ? config.fileName : `${config.fileName}.xlsx`;

  const blob = new Blob([arrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = finalFileName;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  return finalFileName;
}
