import { StudentBuilderRow } from '../types';
import {
  buildSchoolExcelWorkbook,
  exportSchoolExcelReport,
  formatViDateShort,
  SchoolExcelColumn,
  SchoolExcelReportConfig,
} from './excelReportBuilder';

export interface StudentExcelReportOptions {
  title: string;
  scopeLabel: string;
  fileNamePrefix: string;
  sheetName?: string;
  unitName?: string;
  reportDate?: Date;
}

const STUDENT_REPORT_COLUMNS: SchoolExcelColumn<StudentBuilderRow>[] = [
  {
    key: 'stt',
    header: 'STT',
    kind: 'index',
    align: 'center',
    minWidth: 6,
    maxWidth: 8,
  },
  {
    key: 'hoTen',
    header: 'Họ và tên',
    kind: 'text',
    align: 'left',
    minWidth: 20,
    maxWidth: 30,
    getValue: (r) => r.hoTen || '',
  },
  {
    key: 'maSV',
    header: 'MSSV',
    kind: 'text',
    align: 'center',
    minWidth: 13,
    maxWidth: 18,
    wrapText: false,
    getValue: (r) => r.maSV || '',
  },
  {
    key: 'major',
    header: 'Chuyên ngành',
    kind: 'text',
    align: 'left',
    minWidth: 18,
    maxWidth: 30,
    getValue: (r) => r.major || '',
  },
  {
    key: 'lop',
    header: 'Lớp',
    kind: 'text',
    align: 'center',
    minWidth: 14,
    maxWidth: 24,
    getValue: (r) => r.lop || '',
  },
  {
    key: 'khoa',
    header: 'Đơn vị',
    kind: 'text',
    align: 'left',
    minWidth: 18,
    maxWidth: 30,
    getValue: (r) => r.khoa || '',
  },
  {
    key: 'soDienThoai',
    header: 'Số điện thoại',
    kind: 'text',
    align: 'center',
    minWidth: 14,
    maxWidth: 18,
    wrapText: false,
    getValue: (r) => r.soDienThoai || '',
  },
  {
    key: 'address',
    header: 'Nơi ở',
    kind: 'text',
    align: 'left',
    minWidth: 24,
    maxWidth: 44,
    getValue: (r) => r.currentAddressFull || r.permanentAddressFull || '',
  },
  {
    key: 'doanJoinDate',
    header: 'Ngày vào Đoàn',
    kind: 'date',
    align: 'center',
    numFmt: 'dd/mm/yyyy',
    minWidth: 15,
    maxWidth: 17,
    getValue: (r) => r.doanJoinDate || '',
  },
  {
    key: 'dangJoinDate',
    header: 'Ngày vào Đảng',
    kind: 'date',
    align: 'center',
    numFmt: 'dd/mm/yyyy',
    minWidth: 15,
    maxWidth: 17,
    getValue: (r) => r.dangJoinDate || '',
  },
  {
    key: 'ethnicityName',
    header: 'Dân tộc',
    kind: 'text',
    align: 'center',
    minWidth: 11,
    maxWidth: 18,
    getValue: (r) => r.ethnicityName || '',
  },
  {
    key: 'religionName',
    header: 'Tôn giáo',
    kind: 'text',
    align: 'left',
    minWidth: 13,
    maxWidth: 26,
    getValue: (r) => r.religionName || '',
  },
];

export function createStudentExcelReportConfig(
  rows: StudentBuilderRow[],
  options: StudentExcelReportOptions
): SchoolExcelReportConfig<StudentBuilderRow> {
  const reportDate = options.reportDate || new Date();
  const todayIso = `${reportDate.getFullYear()}-${String(reportDate.getMonth() + 1).padStart(
    2,
    '0'
  )}-${String(reportDate.getDate()).padStart(2, '0')}`;
  const todayVi = formatViDateShort(reportDate);

  return {
    title: options.title,
    subtitle: `Phạm vi: ${options.scopeLabel}  |  Tổng số: ${rows.length} sinh viên  |  Ngày xuất: ${todayVi}`,
    sheetName: options.sheetName || 'BaoCaoSinhVien',
    fileName: `${options.fileNamePrefix}_${todayIso}.xlsx`,
    unitName: options.unitName || 'PHÒNG ĐÀO TẠO VÀ QUẢN LÝ SINH VIÊN',
    reportDate,
    columns: STUDENT_REPORT_COLUMNS,
    rows,
    orientation: 'landscape',
    summaryText: `Tổng cộng danh sách: ${rows.length} sinh viên`,
    signatures: {
      show: true,
      leftTitle: 'NGƯỜI LẬP BIỂU',
      leftNote: '(Ký và ghi rõ họ tên)',
      rightTitle: 'XÁC NHẬN CỦA PHÒNG ĐÀO TẠO - CTSV',
      rightNote: '(Ký, ghi rõ họ tên và đóng dấu)',
    },
  };
}

/**
 * Builds the ExcelJS workbook for student / Đoàn viên / Đảng viên reports (for export or testing).
 */
export async function buildStudentReportWorkbook(
  rows: StudentBuilderRow[],
  options: StudentExcelReportOptions
) {
  return buildSchoolExcelWorkbook(createStudentExcelReportConfig(rows, options));
}

/**
 * Generates a complete, print-ready school-standard Vietnamese Excel report (.xlsx)
 * via ExcelJS strictly from real DB records.
 *
 * Fidelity rules:
 *  - Never fabricates placeholder text for missing values (empty stays '').
 *  - Preserves leading zeros on MSSV and Phone numbers via explicit text cells ('@').
 *  - Writes Đoàn / Đảng join dates as native Excel Dates formatted `dd/mm/yyyy`.
 *  - Auto-fits column widths, centers official school titles, freezes headers, and sets A4 print layout.
 */
export async function exportStudentReportToExcel(
  rows: StudentBuilderRow[],
  options: StudentExcelReportOptions
): Promise<string> {
  return exportSchoolExcelReport(createStudentExcelReportConfig(rows, options));
}
