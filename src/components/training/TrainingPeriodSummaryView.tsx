import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CalendarRange,
  Download,
  RefreshCw,
  Award,
  ClipboardCheck,
  Sparkles,
  Layers,
} from 'lucide-react';
import {
  PeriodSummaryResponse,
  StudentPeriodSummaryRow,
} from '../../types/trainingPoint';
import { UserRole } from '../../types';
import { trainingApiService } from '../../services/trainingApiService';
import { exportSchoolExcelReport, formatViDateShort } from '../../utils/excelReportBuilder';
import {
  EmptyState,
  ErrorBanner,
  LoadingState,
  MetricStrip,
  PaginationBar,
  StatusBadge,
  StatusVariant,
} from '../common';

interface TrainingPeriodSummaryViewProps {
  userRole: UserRole;
  selectedClass: string;
  searchTerm: string;
  defaultAcademicYear: string;
  onJumpToStudentMonth?: (studentCode: string, month: number, year: number) => void;
  showToast: (msg: string) => void;
}

type PeriodSubView = 'SEMESTER_YEAR' | 'QUARTERLY' | 'MONTHLY';

const getClassificationVariant = (cls: string): StatusVariant => {
  switch (cls) {
    case 'Xuất sắc':
    case 'Tốt':
      return 'success';
    case 'Khá':
      return 'info';
    case 'Trung bình':
      return 'warning';
    case 'Chưa có dữ liệu':
      return 'neutral';
    default:
      return 'danger';
  }
};

export const TrainingPeriodSummaryView: React.FC<TrainingPeriodSummaryViewProps> = ({
  userRole,
  selectedClass,
  searchTerm,
  defaultAcademicYear,
  onJumpToStudentMonth,
  showToast,
}) => {
  const isStudentRole = userRole === 'STUDENT';
  const [academicYear, setAcademicYear] = useState<string>(defaultAcademicYear);
  const [subView, setSubView] = useState<PeriodSubView>('SEMESTER_YEAR');
  const [summaryData, setSummaryData] = useState<PeriodSummaryResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await trainingApiService.getPeriodSummary({
      academicYear,
      classId: isStudentRole ? undefined : selectedClass || undefined,
    });
    if (res.success && res.data) {
      setSummaryData(res.data);
    } else {
      setError(res.message || 'Không thể tải bảng tổng hợp điểm rèn luyện theo kỳ.');
    }
    setLoading(false);
  }, [academicYear, selectedClass, isStudentRole]);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  useEffect(() => {
    setPage(1);
  }, [academicYear, selectedClass, searchTerm, subView]);

  const filteredRows = useMemo<StudentPeriodSummaryRow[]>(() => {
    const rows = summaryData?.students || [];
    const q = searchTerm.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.studentCode.toLowerCase().includes(q) ||
        r.studentName.toLowerCase().includes(q) ||
        r.classId.toLowerCase().includes(q)
    );
  }, [summaryData, searchTerm]);

  const paginatedRows = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredRows.slice(start, start + pageSize);
  }, [filteredRows, page, pageSize]);

  const metrics = useMemo(() => {
    const withHk1 = filteredRows.filter((r) => r.semesters.HK1.averageScore !== null);
    const withHk2 = filteredRows.filter((r) => r.semesters.HK2.averageScore !== null);
    const withYear = filteredRows.filter((r) => r.yearSummary.averageScore !== null);
    const avg = (list: number[]) =>
      list.length === 0 ? '—' : `${Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 10) / 10}`;
    const highRate =
      withYear.length === 0
        ? '—'
        : `${Math.round(
            (withYear.filter(
              (r) => r.yearSummary.classification === 'Xuất sắc' || r.yearSummary.classification === 'Tốt'
            ).length /
              withYear.length) *
              100
          )}%`;

    return {
      totalStudents: filteredRows.length,
      hk1Avg: avg(withHk1.map((r) => r.semesters.HK1.averageScore || 0)),
      hk2Avg: avg(withHk2.map((r) => r.semesters.HK2.averageScore || 0)),
      yearAvg: avg(withYear.map((r) => r.yearSummary.averageScore || 0)),
      highRate,
    };
  }, [filteredRows]);

  const availableYears = useMemo(() => {
    const list = summaryData?.availableAcademicYears || [defaultAcademicYear];
    return Array.from(new Set([academicYear, ...list])).sort((a, b) => b.localeCompare(a));
  }, [summaryData, defaultAcademicYear, academicYear]);

  const monthSlots = useMemo(() => {
    if (filteredRows[0]?.months?.length) {
      return filteredRows[0].months.map((m) => ({
        month: m.month,
        year: m.year,
        semester: m.semester,
        quarterKey: m.quarterKey,
      }));
    }
    const match = academicYear.match(/^(\d{4})-(\d{4})$/);
    const sy = match ? parseInt(match[1], 10) : new Date().getFullYear();
    const ey = match ? parseInt(match[2], 10) : sy + 1;
    return [
      { month: 8, year: sy, semester: 'HK1' as const, quarterKey: 'Q3' as const },
      { month: 9, year: sy, semester: 'HK1' as const, quarterKey: 'Q3' as const },
      { month: 10, year: sy, semester: 'HK1' as const, quarterKey: 'Q4' as const },
      { month: 11, year: sy, semester: 'HK1' as const, quarterKey: 'Q4' as const },
      { month: 12, year: sy, semester: 'HK1' as const, quarterKey: 'Q4' as const },
      { month: 1, year: ey, semester: 'HK2' as const, quarterKey: 'Q1' as const },
      { month: 2, year: ey, semester: 'HK2' as const, quarterKey: 'Q1' as const },
      { month: 3, year: ey, semester: 'HK2' as const, quarterKey: 'Q1' as const },
      { month: 4, year: ey, semester: 'HK2' as const, quarterKey: 'Q2' as const },
      { month: 5, year: ey, semester: 'HK2' as const, quarterKey: 'Q2' as const },
      { month: 6, year: ey, semester: 'HK2' as const, quarterKey: 'Q2' as const },
      { month: 7, year: ey, semester: 'HK2' as const, quarterKey: 'Q2' as const },
    ];
  }, [filteredRows, academicYear]);

  const quarterHeaders = useMemo(() => {
    if (filteredRows[0]?.quarters?.length) {
      return filteredRows[0].quarters;
    }
    const match = academicYear.match(/^(\d{4})-(\d{4})$/);
    const sy = match ? parseInt(match[1], 10) : new Date().getFullYear();
    const ey = match ? parseInt(match[2], 10) : sy + 1;
    return [
      { quarterKey: 'Q3' as const, label: `Quý 3 (${sy})`, monthsLabel: `T8–T9/${sy}`, semester: 'HK1' as const },
      { quarterKey: 'Q4' as const, label: `Quý 4 (${sy})`, monthsLabel: `T10–T12/${sy}`, semester: 'HK1' as const },
      { quarterKey: 'Q1' as const, label: `Quý 1 (${ey})`, monthsLabel: `T1–T3/${ey}`, semester: 'HK2' as const },
      { quarterKey: 'Q2' as const, label: `Quý 2 (${ey})`, monthsLabel: `T4–T7/${ey}`, semester: 'HK2' as const },
    ];
  }, [filteredRows, academicYear]);

  const handleExportSummaryExcel = async () => {
    if (filteredRows.length === 0) {
      showToast('Chưa có dữ liệu tổng hợp để xuất Excel.');
      return;
    }
    try {
      const today = new Date();
      const scopeLabel = selectedClass ? `Lớp ${selectedClass}` : isStudentRole ? 'Cá nhân' : 'Toàn trường';

      if (subView === 'QUARTERLY') {
        await exportSchoolExcelReport({
          title: `BẢNG TỔNG HỢP ĐIỂM RÈN LUYỆN THEO QUÝ — NĂM HỌC ${academicYear}`,
          subtitle: `Phạm vi: ${scopeLabel}  |  Tổng số: ${filteredRows.length} sinh viên  |  Ngày xuất: ${formatViDateShort(today)}`,
          sheetName: `DRL_Quy_${academicYear}`,
          fileName: `TongHopDRL_TheoQuy_${academicYear}_${selectedClass || 'ToanTruong'}.xlsx`,
          unitName: 'PHÒNG CÔNG TÁC SINH VIÊN',
          orientation: 'landscape',
          rows: filteredRows,
          summaryText: `Tổng hợp theo 4 Quý năm học ${academicYear} (${filteredRows.length} sinh viên)`,
          columns: [
            { key: 'stt', header: 'STT', kind: 'index', align: 'center', minWidth: 6, maxWidth: 8 },
            { key: 'studentCode', header: 'MSSV', kind: 'text', align: 'center', minWidth: 13, maxWidth: 17, getValue: (r) => r.studentCode },
            { key: 'studentName', header: 'Họ và tên', kind: 'text', align: 'left', minWidth: 20, maxWidth: 28, getValue: (r) => r.studentName },
            { key: 'classId', header: 'Lớp', kind: 'text', align: 'center', minWidth: 13, maxWidth: 18, getValue: (r) => r.classId },
            ...quarterHeaders.map((qh, idx) => ({
              key: `q_${qh.quarterKey}`,
              header: `${qh.label}\n(${qh.monthsLabel})`,
              kind: 'text' as const,
              align: 'center' as const,
              minWidth: 15,
              maxWidth: 18,
              getValue: (r: StudentPeriodSummaryRow) => {
                const q = r.quarters[idx];
                return q && q.averageScore !== null ? `${q.averageScore} (${q.classification})` : '—';
              },
            })),
            {
              key: 'yearAvg',
              header: 'Điểm TB\nNăm học',
              kind: 'text',
              align: 'center',
              minWidth: 12,
              maxWidth: 15,
              getValue: (r) => (r.yearSummary.averageScore !== null ? String(r.yearSummary.averageScore) : '—'),
            },
            {
              key: 'yearCls',
              header: 'Xếp loại\nNăm học',
              kind: 'text',
              align: 'center',
              minWidth: 14,
              maxWidth: 18,
              getValue: (r) => r.yearSummary.classification,
            },
          ],
        });
      } else if (subView === 'MONTHLY') {
        await exportSchoolExcelReport({
          title: `BẢNG CHI TIẾT ĐIỂM RÈN LUYỆN THEO THÁNG — NĂM HỌC ${academicYear}`,
          subtitle: `Phạm vi: ${scopeLabel}  |  Tổng số: ${filteredRows.length} sinh viên  |  Ngày xuất: ${formatViDateShort(today)}`,
          sheetName: `DRL_Thang_${academicYear}`,
          fileName: `ChiTietDRL_TheoThang_${academicYear}_${selectedClass || 'ToanTruong'}.xlsx`,
          unitName: 'PHÒNG CÔNG TÁC SINH VIÊN',
          orientation: 'landscape',
          rows: filteredRows,
          summaryText: `Chi tiết 12 tháng năm học ${academicYear} (${filteredRows.length} sinh viên)`,
          columns: [
            { key: 'stt', header: 'STT', kind: 'index', align: 'center', minWidth: 6, maxWidth: 8 },
            { key: 'studentCode', header: 'MSSV', kind: 'text', align: 'center', minWidth: 13, maxWidth: 16, getValue: (r) => r.studentCode },
            { key: 'studentName', header: 'Họ và tên', kind: 'text', align: 'left', minWidth: 20, maxWidth: 28, getValue: (r) => r.studentName },
            { key: 'classId', header: 'Lớp', kind: 'text', align: 'center', minWidth: 12, maxWidth: 16, getValue: (r) => r.classId },
            ...monthSlots.map((slot, idx) => ({
              key: `m_${slot.year}_${slot.month}`,
              header: `T${slot.month}/${String(slot.year).slice(-2)}`,
              kind: 'text' as const,
              align: 'center' as const,
              minWidth: 8,
              maxWidth: 10,
              getValue: (r: StudentPeriodSummaryRow) => {
                const m = r.months[idx];
                return m && m.hasData && m.totalOfficialScore !== null ? String(m.totalOfficialScore) : '—';
              },
            })),
            {
              key: 'yearAvg',
              header: 'TB Năm',
              kind: 'text',
              align: 'center',
              minWidth: 10,
              maxWidth: 12,
              getValue: (r) => (r.yearSummary.averageScore !== null ? String(r.yearSummary.averageScore) : '—'),
            },
          ],
        });
      } else {
        await exportSchoolExcelReport({
          title: `BẢNG TỔNG HỢP ĐIỂM RÈN LUYỆN HỌC KỲ & NĂM HỌC ${academicYear}`,
          subtitle: `Phạm vi: ${scopeLabel}  |  Tổng số: ${filteredRows.length} sinh viên  |  Ngày xuất: ${formatViDateShort(today)}`,
          sheetName: `DRL_HK_Nam_${academicYear}`,
          fileName: `TongHopDRL_HocKy_NamHoc_${academicYear}_${selectedClass || 'ToanTruong'}.xlsx`,
          unitName: 'PHÒNG CÔNG TÁC SINH VIÊN',
          orientation: 'landscape',
          rows: filteredRows,
          summaryText: `Tổng hợp Học kỳ 1, Học kỳ 2 và Năm học ${academicYear} (${filteredRows.length} sinh viên)`,
          columns: [
            { key: 'stt', header: 'STT', kind: 'index', align: 'center', minWidth: 6, maxWidth: 8 },
            { key: 'studentCode', header: 'MSSV', kind: 'text', align: 'center', minWidth: 13, maxWidth: 17, getValue: (r) => r.studentCode },
            { key: 'studentName', header: 'Họ và tên', kind: 'text', align: 'left', minWidth: 20, maxWidth: 28, getValue: (r) => r.studentName },
            { key: 'classId', header: 'Lớp', kind: 'text', align: 'center', minWidth: 13, maxWidth: 18, getValue: (r) => r.classId },
            {
              key: 'hk1Score',
              header: 'Điểm HK1',
              kind: 'text',
              align: 'center',
              minWidth: 11,
              maxWidth: 13,
              getValue: (r) => (r.semesters.HK1.averageScore !== null ? String(r.semesters.HK1.averageScore) : '—'),
            },
            {
              key: 'hk1Cls',
              header: 'Xếp loại HK1',
              kind: 'text',
              align: 'center',
              minWidth: 13,
              maxWidth: 16,
              getValue: (r) => r.semesters.HK1.classification,
            },
            {
              key: 'hk2Score',
              header: 'Điểm HK2',
              kind: 'text',
              align: 'center',
              minWidth: 11,
              maxWidth: 13,
              getValue: (r) => (r.semesters.HK2.averageScore !== null ? String(r.semesters.HK2.averageScore) : '—'),
            },
            {
              key: 'hk2Cls',
              header: 'Xếp loại HK2',
              kind: 'text',
              align: 'center',
              minWidth: 13,
              maxWidth: 16,
              getValue: (r) => r.semesters.HK2.classification,
            },
            {
              key: 'unexcused',
              header: 'Vắng KP\n(buổi)',
              kind: 'number',
              align: 'center',
              minWidth: 10,
              maxWidth: 12,
              getValue: (r) => r.yearSummary.totalUnexcused,
            },
            {
              key: 'excused',
              header: 'Vắng CP\n(buổi)',
              kind: 'number',
              align: 'center',
              minWidth: 10,
              maxWidth: 12,
              getValue: (r) => r.yearSummary.totalExcused,
            },
            {
              key: 'activities',
              header: 'Lượt HĐ\ncả năm',
              kind: 'number',
              align: 'center',
              minWidth: 10,
              maxWidth: 12,
              getValue: (r) => r.yearSummary.totalActivities,
            },
            {
              key: 'yearAvg',
              header: 'Tổng điểm\nNăm học',
              kind: 'text',
              align: 'center',
              minWidth: 12,
              maxWidth: 14,
              getValue: (r) => (r.yearSummary.averageScore !== null ? String(r.yearSummary.averageScore) : '—'),
            },
            {
              key: 'yearCls',
              header: 'Xếp loại\nNăm học',
              kind: 'text',
              align: 'center',
              minWidth: 14,
              maxWidth: 18,
              getValue: (r) => r.yearSummary.classification,
            },
          ],
        });
      }
      showToast('Đã xuất tệp Excel bảng tổng hợp điểm rèn luyện theo kỳ.');
    } catch {
      showToast('Không thể xuất tệp Excel bảng tổng hợp.');
    }
  };

  return (
    <div className="space-y-3.5">
      {/* Period Controls Bar */}
      <div className="bg-white dark:bg-slate-900 rounded-md border border-slate-200 dark:border-slate-800 p-3 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
            <CalendarRange className="w-4 h-4 text-blue-700 dark:text-blue-400" />
            <span>Năm học:</span>
          </div>
          <select
            aria-label="Chọn năm học tổng hợp"
            value={academicYear}
            onChange={(e) => setAcademicYear(e.target.value)}
            className="px-2.5 py-1.5 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded text-xs font-mono font-semibold text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600 cursor-pointer"
          >
            {availableYears.map((yr) => (
              <option key={yr} value={yr}>
                Năm học {yr}
              </option>
            ))}
          </select>

          <div className="inline-flex rounded border border-slate-300 dark:border-slate-700 overflow-hidden bg-slate-50 dark:bg-slate-800">
            {[
              { id: 'SEMESTER_YEAR' as PeriodSubView, label: 'Học kỳ & Năm học' },
              { id: 'QUARTERLY' as PeriodSubView, label: 'Theo Quý (Q1–Q4)' },
              { id: 'MONTHLY' as PeriodSubView, label: 'Chi tiết theo Tháng' },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSubView(item.id)}
                className={`px-2.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  subView === item.id
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadSummary}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded text-xs font-medium border border-slate-300 dark:border-slate-700 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Làm mới</span>
          </button>
          <button
            type="button"
            onClick={handleExportSummaryExcel}
            disabled={filteredRows.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 rounded text-xs font-medium border border-slate-300 dark:border-slate-700 transition-colors cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>Xuất Excel Tổng hợp</span>
          </button>
        </div>
      </div>

      {/* Policy Formula Reference Banner */}
      <div className="px-3 py-2 rounded border border-blue-200 dark:border-blue-900/70 bg-blue-50/70 dark:bg-blue-950/30 text-[11px] text-slate-700 dark:text-slate-300 flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="font-semibold text-blue-800 dark:text-blue-300 inline-flex items-center gap-1">
          <Layers className="w-3.5 h-3.5" />
          Nguyên tắc tổng hợp quy chế:
        </span>
        <span>Điểm tháng = Nhóm I (≤35) + Nhóm II Kỷ luật & Chuyên cần (≤35) + Nhóm III Hoạt động (≤30), tối đa 100</span>
        <span>·</span>
        <span>Quý / Học kỳ = Trung bình các tháng có phát sinh đánh giá</span>
        <span>·</span>
        <span>Năm học = Trung bình HK1 & HK2 (làm tròn 0,1)</span>
      </div>

      <MetricStrip
        metrics={[
          { label: 'Sinh viên tổng hợp', value: metrics.totalStudents, dotColor: 'blue' },
          { label: 'ĐTB Học kỳ 1', value: metrics.hk1Avg, dotColor: 'blue' },
          { label: 'ĐTB Học kỳ 2', value: metrics.hk2Avg, dotColor: 'amber' },
          { label: 'ĐTB Năm học', value: metrics.yearAvg, dotColor: 'emerald' },
          { label: 'Tỷ lệ Xuất sắc / Tốt', value: metrics.highRate, dotColor: 'emerald' },
        ]}
      />

      {error && <ErrorBanner message={error} onRetry={loadSummary} />}

      {loading ? (
        <LoadingState rows={5} />
      ) : filteredRows.length === 0 ? (
        <EmptyState message={`Chưa có dữ liệu tổng hợp điểm rèn luyện cho năm học ${academicYear}.`} />
      ) : (
        <div className="bg-white dark:bg-slate-900 rounded-md border border-slate-200 dark:border-slate-800 overflow-hidden">
          {/* SUB-VIEW 1: SEMESTER & ACADEMIC YEAR */}
          {subView === 'SEMESTER_YEAR' && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-700 dark:text-slate-300">
                <thead className="bg-slate-100 dark:bg-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2.5 px-3">Sinh viên</th>
                    <th className="py-2.5 px-3">Lớp</th>
                    <th className="py-2.5 px-3 text-center">Học kỳ 1 (T8–T12)</th>
                    <th className="py-2.5 px-3 text-center">Học kỳ 2 (T1–T7)</th>
                    <th className="py-2.5 px-3 text-center">
                      <span className="inline-flex items-center gap-1">
                        <ClipboardCheck className="w-3.5 h-3.5 text-emerald-600" />
                        Chuyên cần năm
                      </span>
                    </th>
                    <th className="py-2.5 px-3 text-center">
                      <span className="inline-flex items-center gap-1">
                        <Sparkles className="w-3.5 h-3.5 text-amber-600" />
                        Hoạt động năm
                      </span>
                    </th>
                    <th className="py-2.5 px-3 text-center">
                      <span className="inline-flex items-center gap-1">
                        <Award className="w-3.5 h-3.5 text-blue-700" />
                        Tổng điểm Năm học
                      </span>
                    </th>
                    <th className="py-2.5 px-3 text-center">Xếp loại Năm</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {paginatedRows.map((row) => (
                    <tr key={row.studentCode} className="hover:bg-blue-50/40 dark:hover:bg-blue-950/20">
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">{row.studentName}</div>
                        <div className="text-[11px] font-mono text-blue-700 dark:text-blue-400">
                          {row.studentCode}
                          {row.isOfficer && (
                            <span className="ml-1.5 text-[10px] font-sans text-indigo-700 dark:text-indigo-300 font-semibold">
                              · {row.officerRoleName || 'Cán bộ lớp'}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-medium">{row.classId}</td>
                      <td className="py-2.5 px-3 text-center">
                        {row.semesters.HK1.averageScore !== null ? (
                          <div className="space-y-0.5">
                            <div className="font-mono font-bold text-slate-900 dark:text-slate-100">
                              {row.semesters.HK1.averageScore}
                              <span className="text-[10px] font-normal text-slate-500"> ({row.semesters.HK1.monthsCount}T)</span>
                            </div>
                            <StatusBadge
                              label={row.semesters.HK1.classification}
                              variant={getClassificationVariant(row.semesters.HK1.classification)}
                            />
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        {row.semesters.HK2.averageScore !== null ? (
                          <div className="space-y-0.5">
                            <div className="font-mono font-bold text-slate-900 dark:text-slate-100">
                              {row.semesters.HK2.averageScore}
                              <span className="text-[10px] font-normal text-slate-500"> ({row.semesters.HK2.monthsCount}T)</span>
                            </div>
                            <StatusBadge
                              label={row.semesters.HK2.classification}
                              variant={getClassificationVariant(row.semesters.HK2.classification)}
                            />
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center font-mono text-[11px]">
                        {row.yearSummary.totalUnexcused === 0 && row.yearSummary.totalExcused === 0 ? (
                          <span className="text-emerald-700 dark:text-emerald-400 font-sans font-medium">
                            Đầy đủ (0 vắng)
                          </span>
                        ) : (
                          <div className="space-y-0.5">
                            <div>
                              <span className={row.yearSummary.totalUnexcused > 0 ? 'text-rose-700 dark:text-rose-400 font-semibold' : 'text-slate-500'}>
                                KP: {row.yearSummary.totalUnexcused}
                              </span>
                              {' · '}
                              <span className="text-amber-700 dark:text-amber-400">
                                CP: {row.yearSummary.totalExcused}
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-500">
                              {row.yearSummary.totalMissedPeriods} tiết nghỉ
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center font-mono">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          {row.yearSummary.totalActivities}
                        </span>
                        <span className="text-[11px] font-sans text-slate-500"> lượt</span>
                        {row.yearSummary.avgActivity !== null && (
                          <div className="text-[10px] text-slate-500">
                            TB III: {row.yearSummary.avgActivity}/30
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        {row.yearSummary.averageScore !== null ? (
                          <div>
                            <div className="text-sm font-mono font-bold text-blue-700 dark:text-blue-400">
                              {row.yearSummary.averageScore}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              {row.yearSummary.semestersCount} HK · {row.yearSummary.monthsCount} tháng
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        <StatusBadge
                          label={row.yearSummary.classification}
                          variant={getClassificationVariant(row.yearSummary.classification)}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* SUB-VIEW 2: QUARTERLY (Q3, Q4, Q1, Q2) */}
          {subView === 'QUARTERLY' && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-700 dark:text-slate-300">
                <thead className="bg-slate-100 dark:bg-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2.5 px-3">Sinh viên</th>
                    <th className="py-2.5 px-3">Lớp</th>
                    {quarterHeaders.map((qh) => (
                      <th key={qh.quarterKey} className="py-2.5 px-3 text-center">
                        <div>{qh.label}</div>
                        <div className="text-[10px] font-normal normal-case text-slate-500">
                          {qh.monthsLabel} ({qh.semester})
                        </div>
                      </th>
                    ))}
                    <th className="py-2.5 px-3 text-center">TB Năm học</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {paginatedRows.map((row) => (
                    <tr key={row.studentCode} className="hover:bg-blue-50/40 dark:hover:bg-blue-950/20">
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">{row.studentName}</div>
                        <div className="text-[11px] font-mono text-blue-700 dark:text-blue-400">{row.studentCode}</div>
                      </td>
                      <td className="py-2.5 px-3 font-medium">{row.classId}</td>
                      {row.quarters.map((q) => (
                        <td key={q.quarterKey} className="py-2.5 px-3 text-center">
                          {q.averageScore !== null ? (
                            <div className="space-y-0.5">
                              <div className="font-mono font-bold text-slate-900 dark:text-slate-100">
                                {q.averageScore}
                                <span className="text-[10px] font-normal text-slate-500"> ({q.monthsCount}T)</span>
                              </div>
                              <StatusBadge
                                label={q.classification}
                                variant={getClassificationVariant(q.classification)}
                              />
                              <div className="text-[10px] text-slate-500 font-mono">
                                KP:{q.totalUnexcused} · HĐ:{q.totalActivities}
                              </div>
                            </div>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                      ))}
                      <td className="py-2.5 px-3 text-center">
                        {row.yearSummary.averageScore !== null ? (
                          <div className="space-y-0.5">
                            <div className="text-sm font-mono font-bold text-blue-700 dark:text-blue-400">
                              {row.yearSummary.averageScore}
                            </div>
                            <StatusBadge
                              label={row.yearSummary.classification}
                              variant={getClassificationVariant(row.yearSummary.classification)}
                            />
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* SUB-VIEW 3: MONTHLY MATRIX ACROSS ACADEMIC YEAR */}
          {subView === 'MONTHLY' && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-700 dark:text-slate-300">
                <thead className="bg-slate-100 dark:bg-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2.5 px-3 sticky left-0 bg-slate-100 dark:bg-slate-800 z-10 min-w-[170px]">
                      Sinh viên
                    </th>
                    {monthSlots.map((slot) => (
                      <th key={`${slot.year}-${slot.month}`} className="py-2 px-2 text-center min-w-[74px]">
                        <div className="font-mono">T{slot.month}/{String(slot.year).slice(-2)}</div>
                        <div className="text-[9px] font-normal text-slate-500">
                          {slot.semester} · {slot.quarterKey}
                        </div>
                      </th>
                    ))}
                    <th className="py-2.5 px-2.5 text-center min-w-[80px]">TB Năm</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {paginatedRows.map((row) => (
                    <tr key={row.studentCode} className="hover:bg-blue-50/40 dark:hover:bg-blue-950/20">
                      <td className="py-2 px-3 sticky left-0 bg-white dark:bg-slate-900 z-10 border-r border-slate-100 dark:border-slate-800">
                        <div className="font-semibold text-slate-900 dark:text-slate-100 truncate max-w-[160px]">
                          {row.studentName}
                        </div>
                        <div className="text-[10px] font-mono text-blue-700 dark:text-blue-400">
                          {row.studentCode} · {row.classId}
                        </div>
                      </td>
                      {row.months.map((m) => (
                        <td
                          key={`${m.year}-${m.month}`}
                          className="py-1.5 px-1.5 text-center font-mono tabular-nums"
                        >
                          {m.hasData && m.totalOfficialScore !== null ? (
                            <button
                              type="button"
                              onClick={() => onJumpToStudentMonth?.(row.studentCode, m.month, m.year)}
                              title={`Xem chi tiết T${m.month}/${m.year}: I=${m.cat1Recognized}, II=${m.cat2Recognized}, III=${m.cat3Recognized} | Vắng KP:${m.unexcusedCount} CP:${m.excusedCount} | HĐ:${m.activityCount}`}
                              className="w-full px-1.5 py-1 rounded hover:bg-blue-100/70 dark:hover:bg-blue-900/40 transition-colors cursor-pointer"
                            >
                              <div className="font-bold text-slate-900 dark:text-slate-100">
                                {m.totalOfficialScore}
                              </div>
                              <div className="text-[9px] text-slate-500 leading-tight">
                                {m.unexcusedCount > 0 ? (
                                  <span className="text-rose-600 dark:text-rose-400">KP:{m.unexcusedCount}</span>
                                ) : (
                                  <span>{m.cat1Recognized}/{m.cat2Recognized}/{m.cat3Recognized}</span>
                                )}
                              </div>
                            </button>
                          ) : (
                            <span className="text-slate-300 dark:text-slate-600">—</span>
                          )}
                        </td>
                      ))}
                      <td className="py-2 px-2.5 text-center font-mono font-bold text-blue-700 dark:text-blue-400">
                        {row.yearSummary.averageScore !== null ? row.yearSummary.averageScore : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <PaginationBar
            currentPage={page}
            pageSize={pageSize}
            totalItems={filteredRows.length}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        </div>
      )}
    </div>
  );
};
