import React, { useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Calendar,
  ChevronRight,
  Clock,
  Eye,
  Info,
  MapPin,
  RotateCcw,
  UserCheck,
} from 'lucide-react';
import {
  Diem,
  DiemDanh,
  MonHoc,
  RenLuyen,
  SinhVien,
  ThoiKhoaBieu,
  ThongBaoKiemTra,
  User,
} from '../../../types';
import { convertGradeScale } from '../../../utils/gradeHelper';
import { Breadcrumb, EmptyState } from '../../common';
import { DashboardKpiItem, DashboardKpiRow } from './DashboardKpiRow';
import {
  ExportCurrentFilterRequest,
  formatShortDateVi,
  formatThuLabel,
  getTodayThuCode,
} from './dashboardTypes';

interface LecturerOverviewDashboardProps {
  currentUser: User | null;
  activeSemester: string;
  students: SinhVien[];
  grades: Diem[];
  schedule: ThoiKhoaBieu[];
  subjects: MonHoc[];
  trainingPoints: RenLuyen[];
  attendanceList: DiemDanh[];
  examNotices: ThongBaoKiemTra[];
  lastUpdatedLabel: string;
  onSwitchView?: (view: string) => void;
  onOpenFullProfile?: (maSV: string) => void;
  onExportWithFilters: (req: ExportCurrentFilterRequest) => void;
}

interface CourseClassGroup {
  key: string;
  maMH: string;
  tenMH: string;
  lop: string;
  soTinChi: number;
  studentCount: number;
  gradedCount: number;
  missingGrades: number;
  failedCount: number;
  missedPeriods: number;
  highAbsenceStudents: number;
  attendanceRatePct: number;
  gradeProgressPct: number;
}

type ScheduleScope = 'TODAY' | 'WEEK';
type AlertPanelTab = 'ALERTS' | 'EXAMS';

interface ClassAlertItem {
  id: string;
  priority: 'CRITICAL' | 'HIGH' | 'MEDIUM';
  tag: 'SV nguy cơ' | 'Thiếu điểm' | 'Vắng thường xuyên';
  title: string;
  detail: string;
  courseKey: string;
  actionLabel: string;
  targetView?: string;
}

export const LecturerOverviewDashboard: React.FC<LecturerOverviewDashboardProps> = ({
  currentUser,
  activeSemester,
  students,
  grades,
  schedule,
  subjects,
  attendanceList,
  examNotices,
  lastUpdatedLabel,
  onSwitchView,
  onOpenFullProfile,
}) => {
  // Strictly classroom-focused filters (no university/faculty analytics)
  const [selectedSubjectCode, setSelectedSubjectCode] = useState<string>('ALL');
  const [selectedClassName, setSelectedClassName] = useState<string>('ALL');
  const [scheduleScope, setScheduleScope] = useState<ScheduleScope>('TODAY');
  const [alertTab, setAlertTab] = useState<AlertPanelTab>('ALERTS');
  const [drillCourseKey, setDrillCourseKey] = useState<string | null>(null);

  const lecturerNameNorm = (currentUser?.fullName || '').trim().toLowerCase();
  const lecturerFaculty = (currentUser?.faculty || '').trim();

  // Lecturer's assigned teaching schedule
  const lecturerSchedule = useMemo(() => {
    const byName = lecturerNameNorm
      ? schedule.filter((sch) => (sch.giangVien || '').trim().toLowerCase().includes(lecturerNameNorm))
      : [];
    if (byName.length > 0) return byName;

    if (lecturerFaculty) {
      const facultySubjects = new Set(
        subjects
          .filter((sub) => sub.khoa === lecturerFaculty || sub.khoaPhuTrach === lecturerFaculty)
          .map((sub) => sub.maMH)
      );
      const byFaculty = schedule.filter((sch) => facultySubjects.has(sch.maMH));
      if (byFaculty.length > 0) return byFaculty;
    }

    return schedule;
  }, [schedule, lecturerNameNorm, lecturerFaculty, subjects]);

  const todayThuCode = getTodayThuCode();

  // Flattened teaching timeline sessions (Today & This Week)
  const allTeachingSessions = useMemo(() => {
    const list: Array<{
      id: string;
      courseKey: string;
      maMH: string;
      tenMH: string;
      lop: string;
      thu: number;
      tietBatDau: number;
      soTiet: number;
      phong: string;
      coSo: string;
      isToday: boolean;
    }> = [];

    lecturerSchedule.forEach((sch) => {
      if (selectedSubjectCode !== 'ALL' && sch.maMH !== selectedSubjectCode) return;
      if (selectedClassName !== 'ALL' && sch.lop && sch.lop !== selectedClassName) return;

      const slots =
        sch.lichHoc && sch.lichHoc.length > 0
          ? sch.lichHoc
          : sch.thu
          ? [
              {
                thu: sch.thu,
                tietBatDau: sch.tietBatDau || 1,
                soTiet: sch.soTiet || 3,
                phong: sch.phongHoc || 'Chưa xếp phòng',
                coSo: '',
              },
            ]
          : [];

      const lop = sch.lop || 'Tất cả lớp';
      slots.forEach((slot, idx) => {
        list.push({
          id: `${sch.id}-${idx}`,
          courseKey: `${sch.maMH}__${lop}`,
          maMH: sch.maMH,
          tenMH: sch.tenMH || sch.maMH,
          lop,
          thu: slot.thu,
          tietBatDau: slot.tietBatDau,
          soTiet: slot.soTiet,
          phong: slot.phong || sch.phongHoc || 'Chưa xếp phòng',
          coSo: slot.coSo || '',
          isToday: slot.thu === todayThuCode,
        });
      });
    });

    return list.sort((a, b) => a.thu - b.thu || a.tietBatDau - b.tietBatDau);
  }, [lecturerSchedule, selectedSubjectCode, selectedClassName, todayThuCode]);

  const todayTeachingSessions = useMemo(
    () => allTeachingSessions.filter((s) => s.isToday),
    [allTeachingSessions]
  );

  // Courses & Classes Managed by this Lecturer
  const courseClassGroups = useMemo<CourseClassGroup[]>(() => {
    const pairMap = new Map<string, { maMH: string; tenMH: string; lop: string; soTinChi: number }>();

    lecturerSchedule.forEach((sch) => {
      if (!sch.maMH) return;
      const lop = sch.lop || 'Tất cả lớp';
      const key = `${sch.maMH}__${lop}`;
      if (!pairMap.has(key)) {
        pairMap.set(key, {
          maMH: sch.maMH,
          tenMH: sch.tenMH || sch.maMH,
          lop,
          soTinChi: sch.soTinChi && sch.soTinChi > 0 ? sch.soTinChi : 3,
        });
      }
    });

    if (pairMap.size === 0) {
      subjects
        .filter((sub) => !lecturerFaculty || sub.khoa === lecturerFaculty || sub.khoaPhuTrach === lecturerFaculty)
        .forEach((sub) => {
          const lop = sub.lop && sub.lop !== 'all' ? sub.lop : 'Tất cả lớp';
          const key = `${sub.maMH}__${lop}`;
          if (!pairMap.has(key)) {
            pairMap.set(key, {
              maMH: sub.maMH,
              tenMH: sub.tenMH || sub.maMH,
              lop,
              soTinChi: sub.soTinChi && sub.soTinChi > 0 ? sub.soTinChi : 3,
            });
          }
        });
    }

    return Array.from(pairMap.entries())
      .map(([key, info]) => {
        const classStudents =
          info.lop === 'Tất cả lớp' ? students : students.filter((s) => s.lop === info.lop);
        const stuIds = new Set(classStudents.map((s) => s.maSV.toLowerCase()));

        const courseGrades = grades.filter(
          (g) => g.maMH === info.maMH && stuIds.has((g.maSV || '').toLowerCase())
        );
        const gradedIds = new Set(courseGrades.map((g) => g.maSV.toLowerCase()));
        const failedCount = courseGrades.filter((g) => {
          const s4 =
            typeof g.diemThang4 === 'number' && !Number.isNaN(g.diemThang4)
              ? g.diemThang4
              : convertGradeScale(g.diemTongKet10 || 0).thang4;
          return s4 < 1.0 || g.trangThai === 'FAILED';
        }).length;

        const courseAtt = attendanceList.filter(
          (a) => a.maMH === info.maMH && stuIds.has((a.maSV || '').toLowerCase())
        );
        const missedPeriods = courseAtt.reduce((sum, a) => sum + Number(a.soTietNghi || 0), 0);

        const attByStudent = new Map<string, number>();
        courseAtt.forEach((a) => {
          const id = (a.maSV || '').toLowerCase();
          attByStudent.set(id, (attByStudent.get(id) || 0) + Number(a.soTietNghi || 0));
        });
        let highAbsenceStudents = 0;
        attByStudent.forEach((p) => {
          if (p >= 6) highAbsenceStudents++;
        });

        const studentCount = classStudents.length;
        const gradedCount = gradedIds.size;
        const missingGrades = Math.max(0, studentCount - gradedCount);
        const gradeProgressPct = studentCount > 0 ? Math.round((gradedCount / studentCount) * 100) : 0;

        const totalCoursePeriods = studentCount * info.soTinChi * 15;
        const attendanceRatePct =
          totalCoursePeriods > 0
            ? Math.max(0, Math.min(100, Math.round(((totalCoursePeriods - missedPeriods) / totalCoursePeriods) * 100)))
            : 100;

        return {
          key,
          maMH: info.maMH,
          tenMH: info.tenMH,
          lop: info.lop,
          soTinChi: info.soTinChi,
          studentCount,
          gradedCount,
          missingGrades,
          failedCount,
          missedPeriods,
          highAbsenceStudents,
          attendanceRatePct,
          gradeProgressPct,
        };
      })
      .sort((a, b) => a.gradeProgressPct - b.gradeProgressPct || b.highAbsenceStudents - a.highAbsenceStudents);
  }, [lecturerSchedule, subjects, lecturerFaculty, students, grades, attendanceList]);

  const availableSubjects = useMemo(() => {
    const map = new Map<string, string>();
    courseClassGroups.forEach((g) => map.set(g.maMH, g.tenMH));
    return Array.from(map.entries()).map(([maMH, tenMH]) => ({ maMH, tenMH }));
  }, [courseClassGroups]);

  const availableClasses = useMemo(() => {
    const set = new Set<string>();
    courseClassGroups.forEach((g) => {
      if (selectedSubjectCode !== 'ALL' && g.maMH !== selectedSubjectCode) return;
      if (g.lop !== 'Tất cả lớp') set.add(g.lop);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'vi'));
  }, [courseClassGroups, selectedSubjectCode]);

  const filteredCourseGroups = useMemo(() => {
    return courseClassGroups.filter((g) => {
      if (selectedSubjectCode !== 'ALL' && g.maMH !== selectedSubjectCode) return false;
      if (selectedClassName !== 'ALL' && g.lop !== selectedClassName) return false;
      return true;
    });
  }, [courseClassGroups, selectedSubjectCode, selectedClassName]);

  const activeSubjectSet = useMemo(
    () => new Set(filteredCourseGroups.map((g) => g.maMH)),
    [filteredCourseGroups]
  );

  const upcomingExams = useMemo(() => {
    return examNotices
      .filter((n) => {
        if (n.loai === 'THONG_BAO') return false;
        if (activeSubjectSet.size > 0 && !activeSubjectSet.has(n.maMH)) return false;
        if (selectedClassName !== 'ALL' && n.lop && n.lop !== selectedClassName) return false;
        return true;
      })
      .sort((a, b) => (a.ngayKiemTra || a.createdAt || '').localeCompare(b.ngayKiemTra || b.createdAt || ''));
  }, [examNotices, activeSubjectSet, selectedClassName]);

  // Classroom-Only Alerts (At-risk Students, Missing Grades, Frequent Absence)
  const classAlerts = useMemo<ClassAlertItem[]>(() => {
    const list: ClassAlertItem[] = [];

    filteredCourseGroups.forEach((g) => {
      if (g.highAbsenceStudents > 0) {
        list.push({
          id: `lec-absence-${g.key}`,
          priority: 'CRITICAL',
          tag: 'Vắng thường xuyên',
          title: `${g.highAbsenceStudents} SV vắng ≥ 6 tiết · ${g.tenMH}`,
          detail: `Lớp ${g.lop} · Tổng ${g.missedPeriods} tiết vắng`,
          courseKey: g.key,
          actionLabel: 'Xem lớp',
        });
      }
      if (g.failedCount > 0) {
        list.push({
          id: `lec-risk-${g.key}`,
          priority: 'HIGH',
          tag: 'SV nguy cơ',
          title: `${g.failedCount} SV chưa đạt (< 1.0) · ${g.tenMH}`,
          detail: `Lớp ${g.lop} · Cần nhắc ôn tập & thi lại`,
          courseKey: g.key,
          actionLabel: 'Xem SV',
        });
      }
      if (g.missingGrades > 0) {
        list.push({
          id: `lec-missing-${g.key}`,
          priority: 'MEDIUM',
          tag: 'Thiếu điểm',
          title: `Còn ${g.missingGrades} SV chưa nhập điểm · ${g.tenMH}`,
          detail: `Lớp ${g.lop} · Đã nhập ${g.gradedCount}/${g.studentCount} SV`,
          courseKey: g.key,
          actionLabel: 'Nhập điểm',
          targetView: 'grades',
        });
      }
    });

    const rankOrder = { CRITICAL: 0, HIGH: 1, MEDIUM: 2 };
    return list.sort((a, b) => rankOrder[a.priority] - rankOrder[b.priority]);
  }, [filteredCourseGroups]);

  // Drill-down Students inside Selected Course-Class
  const drilledGroup = useMemo(
    () => filteredCourseGroups.find((g) => g.key === drillCourseKey) || null,
    [filteredCourseGroups, drillCourseKey]
  );

  const drilledStudents = useMemo(() => {
    if (!drilledGroup) return [];
    const list =
      drilledGroup.lop === 'Tất cả lớp'
        ? students
        : students.filter((s) => s.lop === drilledGroup.lop);

    return list
      .map((st) => {
        const grade = grades.find(
          (g) =>
            g.maMH === drilledGroup.maMH &&
            g.maSV.toLowerCase() === st.maSV.toLowerCase()
        );
        const stAtt = attendanceList.filter(
          (a) =>
            a.maMH === drilledGroup.maMH &&
            a.maSV.toLowerCase() === st.maSV.toLowerCase()
        );
        const missedPeriods = stAtt.reduce((sum, a) => sum + Number(a.soTietNghi || 0), 0);
        const score4 = grade
          ? typeof grade.diemThang4 === 'number' && !Number.isNaN(grade.diemThang4)
            ? grade.diemThang4
            : convertGradeScale(grade.diemTongKet10 || 0).thang4
          : null;
        return {
          student: st,
          grade,
          score4,
          missedPeriods,
          needsAttention: (score4 !== null && score4 < 1.0) || missedPeriods >= 6 || !grade,
        };
      })
      .sort((a, b) => {
        if (a.needsAttention !== b.needsAttention) return a.needsAttention ? -1 : 1;
        return b.missedPeriods - a.missedPeriods;
      });
  }, [drilledGroup, students, grades, attendanceList]);

  // Totals for Strictly 4 KPIs
  const totals = useMemo(() => {
    const totalHighAbsence = filteredCourseGroups.reduce((s, g) => s + g.highAbsenceStudents, 0);
    const totalMissed = filteredCourseGroups.reduce((s, g) => s + g.missedPeriods, 0);
    const totalMissingGrades = filteredCourseGroups.reduce((s, g) => s + g.missingGrades, 0);
    const incompleteCourses = filteredCourseGroups.filter((g) => g.missingGrades > 0).length;
    const todayPeriods = todayTeachingSessions.reduce((s, x) => s + x.soTiet, 0);
    return {
      totalHighAbsence,
      totalMissed,
      totalMissingGrades,
      incompleteCourses,
      todayPeriods,
    };
  }, [filteredCourseGroups, todayTeachingSessions]);

  // STRICTLY 4 KPI CARDS ONLY
  const kpiItems: DashboardKpiItem[] = [
    {
      id: 'lec-kpi-today',
      label: `Lớp dạy hôm nay (${formatThuLabel(todayThuCode)})`,
      value: todayTeachingSessions.length,
      unit: 'ca dạy',
      context:
        todayTeachingSessions.length > 0
          ? `${totals.todayPeriods} tiết · Bắt đầu tiết ${todayTeachingSessions[0].tietBatDau}`
          : 'Không có lịch giảng dạy hôm nay',
      statusLabel: todayTeachingSessions.length > 0 ? 'Sẵn sàng lên lớp' : 'Trống lịch hôm nay',
      statusTone: todayTeachingSessions.length > 0 ? 'info' : 'neutral',
      actionHint: 'TKB',
      onClick: () => onSwitchView?.('schedule'),
    },
    {
      id: 'lec-kpi-attendance-risk',
      label: 'Nguy cơ chuyên cần',
      value: totals.totalHighAbsence,
      unit: 'SV',
      context: `${totals.totalMissed} tổng tiết vắng tại ${filteredCourseGroups.length} lớp`,
      statusLabel:
        totals.totalHighAbsence > 0
          ? `${totals.totalHighAbsence} SV vắng ≥ 6 tiết`
          : 'Chuyên cần lớp ổn định',
      statusTone: totals.totalHighAbsence > 0 ? 'critical' : 'good',
      actionHint: 'Điểm danh',
      onClick: () => onSwitchView?.('attendance'),
    },
    {
      id: 'lec-kpi-grade-pending',
      label: 'Chờ nhập điểm',
      value: totals.totalMissingGrades,
      unit: 'lượt SV',
      context: `${totals.incompleteCourses}/${filteredCourseGroups.length} lớp học phần chưa đủ điểm`,
      statusLabel:
        totals.incompleteCourses > 0
          ? `${totals.incompleteCourses} lớp cần hoàn tất`
          : 'Đã nhập đủ điểm các lớp',
      statusTone: totals.incompleteCourses > 0 ? 'warning' : 'good',
      actionHint: 'Nhập điểm',
      onClick: () => onSwitchView?.('grades'),
    },
    {
      id: 'lec-kpi-upcoming-exams',
      label: 'Lịch kiểm tra sắp tới',
      value: upcomingExams.length,
      unit: 'kỳ thi',
      context:
        upcomingExams.length > 0
          ? `Gần nhất: ${upcomingExams[0].tenMH || upcomingExams[0].maMH}`
          : 'Chưa có bài kiểm tra sắp tới',
      statusLabel:
        upcomingExams.length > 0 && upcomingExams[0].ngayKiemTra
          ? `Ngày ${formatShortDateVi(upcomingExams[0].ngayKiemTra)}`
          : 'Không có lịch thi mới',
      statusTone: upcomingExams.length > 0 ? 'info' : 'neutral',
      actionHint: 'Lịch thi',
      onClick: () => onSwitchView?.('schedule'),
    },
  ];

  const handleJumpToCourse = (courseKey: string) => {
    setDrillCourseKey(courseKey);
    document.getElementById('lecturer-courses-managed')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const timelineSessions = scheduleScope === 'TODAY' ? todayTeachingSessions : allTeachingSessions;
  const hasFilters = selectedSubjectCode !== 'ALL' || selectedClassName !== 'ALL';

  return (
    <div className="space-y-5">
      {/* SINGLE COMPACT CLASSROOM FILTER ROW */}
      <section
        aria-label="Phạm vi lớp giảng dạy"
        className="bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800 px-4 py-3 flex flex-wrap items-center justify-between gap-2.5"
      >
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Chọn học phần phụ trách"
            value={selectedSubjectCode}
            onChange={(e) => {
              setSelectedSubjectCode(e.target.value);
              setSelectedClassName('ALL');
              setDrillCourseKey(null);
            }}
            className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600 cursor-pointer max-w-[260px]"
          >
            <option value="ALL">Tất cả học phần phụ trách ({availableSubjects.length})</option>
            {availableSubjects.map((s) => (
              <option key={s.maMH} value={s.maMH}>
                {s.maMH} · {s.tenMH}
              </option>
            ))}
          </select>

          <select
            aria-label="Chọn lớp phụ trách"
            value={selectedClassName}
            onChange={(e) => {
              setSelectedClassName(e.target.value);
              setDrillCourseKey(null);
            }}
            className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600 cursor-pointer"
          >
            <option value="ALL">Tất cả lớp ({availableClasses.length})</option>
            {availableClasses.map((cls) => (
              <option key={cls} value={cls}>
                Lớp {cls}
              </option>
            ))}
          </select>

          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setSelectedSubjectCode('ALL');
                setSelectedClassName('ALL');
                setDrillCourseKey(null);
              }}
              className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Đặt lại</span>
            </button>
          )}
        </div>

        <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums whitespace-nowrap">
          <strong className="font-sans text-slate-800 dark:text-slate-200">
            {currentUser?.fullName || 'Giảng viên'}
          </strong>
          <span className="mx-1.5 text-slate-300 dark:text-slate-700">·</span>
          <span>{activeSemester}</span>
          <span className="mx-1.5 text-slate-300 dark:text-slate-700">·</span>
          <span>Cập nhật {lastUpdatedLabel}</span>
        </div>
      </section>

      {/* 4 KPI CARDS ONLY */}
      <DashboardKpiRow items={kpiItems} />

      {/* MAIN CONTENT: 7:5 LAYOUT (Teaching Schedule Timeline + Class Alerts) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* LEFT (7 cols): Teaching Schedule Timeline */}
        <section
          aria-label="Lịch giảng dạy"
          className="xl:col-span-7 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800 flex flex-col justify-between overflow-hidden"
        >
          <div>
            <div className="px-4 pt-3.5 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <div className="flex items-center gap-2">
                  <Clock className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" aria-hidden="true" />
                  <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    Lịch giảng dạy
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => onSwitchView?.('schedule')}
                  className="text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
                >
                  Xem toàn bộ TKB
                </button>
              </div>

              <div role="tablist" aria-label="Phạm vi lịch dạy" className="flex items-center gap-4 -mb-px">
                <button
                  type="button"
                  role="tab"
                  aria-selected={scheduleScope === 'TODAY'}
                  onClick={() => setScheduleScope('TODAY')}
                  className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                    scheduleScope === 'TODAY'
                      ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                      : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Hôm nay · {formatThuLabel(todayThuCode)} ({todayTeachingSessions.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={scheduleScope === 'WEEK'}
                  onClick={() => setScheduleScope('WEEK')}
                  className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                    scheduleScope === 'WEEK'
                      ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                      : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Trong tuần ({allTeachingSessions.length})
                </button>
              </div>
            </div>

            <div className="p-4">
              {timelineSessions.length === 0 ? (
                <div className="py-4 text-center space-y-2">
                  <EmptyState
                    message={
                      scheduleScope === 'TODAY'
                        ? `Hôm nay (${formatThuLabel(todayThuCode)}) không có ca giảng dạy nào.`
                        : 'Chưa có lịch giảng dạy nào được phân công.'
                    }
                  />
                  {scheduleScope === 'TODAY' && allTeachingSessions.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setScheduleScope('WEEK')}
                      className="text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      Xem lịch giảng dạy trong tuần ({allTeachingSessions.length} ca) →
                    </button>
                  )}
                </div>
              ) : (
                <ol className="relative space-y-0">
                  {timelineSessions.slice(0, 6).map((ses, idx) => {
                    const isLast = idx === Math.min(timelineSessions.length, 6) - 1;
                    return (
                      <li key={ses.id} className="flex gap-3.5">
                        {/* Left Timeline Time Rail */}
                        <div className="w-24 shrink-0 text-right pt-0.5">
                          <div className="text-xs font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100">
                            Tiết {ses.tietBatDau}–{ses.tietBatDau + ses.soTiet - 1}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                            {scheduleScope === 'WEEK' ? formatThuLabel(ses.thu) : `${ses.soTiet} tiết`}
                          </div>
                        </div>

                        {/* Vertical Connector Rail */}
                        <div className="flex flex-col items-center shrink-0">
                          <div
                            className={`w-2.5 h-2.5 rounded-full mt-1.5 border-2 ${
                              ses.isToday
                                ? 'border-blue-700 bg-blue-700 dark:border-blue-400 dark:bg-blue-400'
                                : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900'
                            }`}
                          />
                          {!isLast && <div className="w-px flex-1 bg-slate-200 dark:bg-slate-800 my-1" />}
                        </div>

                        {/* Session Detail & Direct Classroom Actions */}
                        <div className={`flex-1 min-w-0 ${isLast ? 'pb-1' : 'pb-4'}`}>
                          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                                {ses.tenMH}{' '}
                                <span className="font-mono font-normal text-slate-500 dark:text-slate-400">
                                  ({ses.maMH})
                                </span>
                              </div>
                              <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2">
                                <span className="font-mono font-medium text-slate-800 dark:text-slate-200">
                                  Lớp {ses.lop}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span className="inline-flex items-center gap-1">
                                  <MapPin className="w-3 h-3" aria-hidden="true" />
                                  {ses.phong}
                                  {ses.coSo ? ` (${ses.coSo})` : ''}
                                </span>
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0 text-xs">
                              <button
                                type="button"
                                onClick={() => onSwitchView?.('attendance')}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-700 hover:bg-blue-800 text-white font-semibold cursor-pointer whitespace-nowrap"
                              >
                                <UserCheck className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Điểm danh</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => onSwitchView?.('grades')}
                                className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium cursor-pointer whitespace-nowrap"
                              >
                                Nhập điểm
                              </button>
                              <button
                                type="button"
                                onClick={() => handleJumpToCourse(ses.courseKey)}
                                className="text-blue-700 dark:text-blue-400 hover:underline font-semibold cursor-pointer whitespace-nowrap"
                              >
                                Xem lớp
                              </button>
                            </div>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
          </div>
        </section>

        {/* RIGHT (5 cols): Class Alerts (At-risk Students, Missing Grades, Frequent Absence) */}
        <section
          aria-label="Cảnh báo lớp học"
          className="xl:col-span-5 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800 flex flex-col justify-between overflow-hidden"
        >
          <div>
            <div className="px-4 pt-3.5 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  Cảnh báo Lớp học
                </h2>
                <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {alertTab === 'ALERTS' ? `${classAlerts.length} mục` : `${upcomingExams.length} lịch`}
                </span>
              </div>

              <div role="tablist" aria-label="Loại thông tin lớp học" className="flex items-center gap-4 -mb-px">
                <button
                  type="button"
                  role="tab"
                  aria-selected={alertTab === 'ALERTS'}
                  onClick={() => setAlertTab('ALERTS')}
                  className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                    alertTab === 'ALERTS'
                      ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                      : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Cần xử lý ({classAlerts.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={alertTab === 'EXAMS'}
                  onClick={() => setAlertTab('EXAMS')}
                  className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                    alertTab === 'EXAMS'
                      ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                      : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Lịch kiểm tra ({upcomingExams.length})
                </button>
              </div>
            </div>

            {alertTab === 'ALERTS' ? (
              classAlerts.length === 0 ? (
                <div className="p-6">
                  <EmptyState message="Các lớp phụ trách hiện không có sinh viên rủi ro hay điểm chưa nhập." />
                </div>
              ) : (
                <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                  {classAlerts.slice(0, 5).map((item) => {
                    const Icon =
                      item.priority === 'CRITICAL'
                        ? AlertOctagon
                        : item.priority === 'HIGH'
                        ? AlertTriangle
                        : Info;
                    const colorClass =
                      item.priority === 'CRITICAL'
                        ? 'text-rose-700 dark:text-rose-400'
                        : item.priority === 'HIGH'
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-blue-700 dark:text-blue-400';

                    return (
                      <li key={item.id} className="px-4 py-3 flex items-start justify-between gap-3">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${colorClass}`} aria-hidden="true" />
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                              {item.title}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                              <span className={`font-semibold ${colorClass}`}>{item.tag}</span>
                              <span className="mx-1.5 text-slate-300 dark:text-slate-700">·</span>
                              <span>{item.detail}</span>
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            if (item.targetView) onSwitchView?.(item.targetView);
                            else handleJumpToCourse(item.courseKey);
                          }}
                          className="text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline shrink-0 cursor-pointer whitespace-nowrap"
                        >
                          {item.actionLabel}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )
            ) : upcomingExams.length === 0 ? (
              <div className="p-6">
                <EmptyState message="Chưa có lịch kiểm tra sắp tới cho các lớp đang phụ trách." />
              </div>
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {upcomingExams.slice(0, 5).map((ex) => (
                  <li key={ex.id} className="px-4 py-3 flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <Calendar className="w-4 h-4 mt-0.5 text-blue-700 dark:text-blue-400 shrink-0" aria-hidden="true" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {ex.tieuDe}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                          {ex.tenMH || ex.maMH}
                          {ex.lop ? ` · Lớp ${ex.lop}` : ''}
                        </p>
                      </div>
                    </div>
                    <span className="text-[11px] font-mono tabular-nums text-blue-700 dark:text-blue-400 shrink-0 whitespace-nowrap">
                      {formatShortDateVi(ex.ngayKiemTra || ex.createdAt)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>

      {/* BOTTOM SECTION: COURSES MANAGED (Attendance & Grade Completion Progress Bars + Classroom Drill-Down) */}
      <section
        id="lecturer-courses-managed"
        aria-label="Học phần đang phụ trách"
        className="bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden scroll-mt-4"
      >
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" aria-hidden="true" />
              <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                {drilledGroup
                  ? `${drilledGroup.tenMH} · Lớp ${drilledGroup.lop}`
                  : `Học phần đang phụ trách (${filteredCourseGroups.length})`}
              </h2>
            </div>

            {drilledGroup && (
              <button
                type="button"
                onClick={() => setDrillCourseKey(null)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Quay lại danh sách lớp</span>
              </button>
            )}
          </div>

          {drilledGroup && (
            <Breadcrumb
              items={[
                { label: 'Học phần phụ trách', onClick: () => setDrillCourseKey(null) },
                { label: `${drilledGroup.maMH} · Lớp ${drilledGroup.lop}` },
              ]}
            />
          )}
        </div>

        {!drilledGroup ? (
          filteredCourseGroups.length === 0 ? (
            <div className="p-6">
              <EmptyState message="Chưa có lớp học phần nào được phân công trong phạm vi lọc." />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800 font-semibold">
                  <tr>
                    <th className="py-2.5 px-4">Học phần · Lớp</th>
                    <th className="py-2.5 px-4 text-right">Sĩ số</th>
                    <th className="py-2.5 px-4 min-w-[170px]">Chuyên cần</th>
                    <th className="py-2.5 px-4 min-w-[170px]">Hoàn tất nhập điểm</th>
                    <th className="py-2.5 px-4 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {filteredCourseGroups.map((g) => (
                    <tr
                      key={g.key}
                      className="hover:bg-blue-50/40 dark:hover:bg-blue-950/20 transition-colors"
                    >
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {g.tenMH}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                          {g.maMH} · Lớp {g.lop}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {g.studentCount} SV
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="flex items-center gap-2">
                          <div className="flex-1 h-1.5 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
                            <div
                              className={`h-full rounded ${
                                g.highAbsenceStudents > 0 ? 'bg-amber-500' : 'bg-emerald-600'
                              }`}
                              style={{ width: `${g.attendanceRatePct}%` }}
                            />
                          </div>
                          <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 w-10 text-right">
                            {g.attendanceRatePct}%
                          </span>
                        </div>
                        {g.highAbsenceStudents > 0 && (
                          <div className="text-[11px] text-rose-700 dark:text-rose-400 mt-0.5 font-mono">
                            {g.highAbsenceStudents} SV vắng cao
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="flex items-center gap-2">
                          <div className="flex-1 h-1.5 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
                            <div
                              className={`h-full rounded ${
                                g.gradeProgressPct >= 100
                                  ? 'bg-emerald-600'
                                  : g.gradeProgressPct >= 50
                                  ? 'bg-blue-600'
                                  : 'bg-amber-500'
                              }`}
                              style={{ width: `${Math.min(100, g.gradeProgressPct)}%` }}
                            />
                          </div>
                          <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 w-10 text-right">
                            {g.gradeProgressPct}%
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 font-mono tabular-nums">
                          {g.gradedCount}/{g.studentCount} SV đã có điểm
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setDrillCourseKey(g.key)}
                          className="inline-flex items-center gap-1 font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          <span>Xem SV</span>
                          <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : drilledStudents.length === 0 ? (
          <div className="p-6">
            <EmptyState message="Lớp học phần này chưa có danh sách sinh viên." />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800 font-semibold">
                <tr>
                  <th className="py-2.5 px-4">Sinh viên</th>
                  <th className="py-2.5 px-4 text-right">Hệ 10</th>
                  <th className="py-2.5 px-4 text-right">Hệ 4</th>
                  <th className="py-2.5 px-4 text-right">Vắng (tiết)</th>
                  <th className="py-2.5 px-4">Trạng thái</th>
                  <th className="py-2.5 px-4 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {drilledStudents.map((row) => (
                  <tr
                    key={row.student.maSV}
                    className="hover:bg-blue-50/40 dark:hover:bg-blue-950/20 transition-colors"
                  >
                    <td className="py-2.5 px-4">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {row.student.hoTen}
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        {row.student.maSV}
                      </div>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                      {row.grade ? row.grade.diemTongKet10.toFixed(1) : '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold">
                      {row.score4 !== null ? row.score4.toFixed(1) : '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                      <span
                        className={
                          row.missedPeriods >= 6
                            ? 'font-bold text-rose-700 dark:text-rose-400'
                            : 'text-slate-700 dark:text-slate-300'
                        }
                      >
                        {row.missedPeriods}
                      </span>
                    </td>
                    <td className="py-2.5 px-4">
                      {!row.grade ? (
                        <span className="text-amber-700 dark:text-amber-400 font-medium">Chưa nhập điểm</span>
                      ) : row.score4 !== null && row.score4 < 1.0 ? (
                        <span className="text-rose-700 dark:text-rose-400 font-semibold">Chưa đạt (&lt; 1.0)</span>
                      ) : row.missedPeriods >= 6 ? (
                        <span className="text-amber-700 dark:text-amber-400 font-semibold">Vắng nhiều</span>
                      ) : (
                        <span className="text-emerald-700 dark:text-emerald-400 font-medium">Đạt</span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      {onOpenFullProfile && (
                        <button
                          type="button"
                          onClick={() => onOpenFullProfile(row.student.maSV)}
                          className="inline-flex items-center gap-1 font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Hồ sơ SV</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
