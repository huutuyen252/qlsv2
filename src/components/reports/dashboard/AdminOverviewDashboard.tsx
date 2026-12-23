import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  Building,
  Calendar,
  ChevronRight,
  Download,
  Eye,
  Info,
  RotateCcw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  Diem,
  DiemDanh,
  FacultyCatalogItem,
  HocKy,
  MonHoc,
  RenLuyen,
  SinhVien,
  ThiLaiHocLai,
  ThoiKhoaBieu,
  ThongBaoKiemTra,
} from '../../../types';
import {
  convertGradeScale,
  getAcademicClassification,
  getTrainingClassification,
} from '../../../utils/gradeHelper';
import { SPECIALIZED_FACULTIES } from '../../../utils/classHelper';
import { EmptyState } from '../../common';
import { DashboardKpiItem, DashboardKpiRow } from './DashboardKpiRow';
import {
  ExportCurrentFilterRequest,
  formatShortDateVi,
  getTimePresetLabel,
  GlobalTimePreset,
  isDateWithinGlobalTime,
  TIME_PRESET_OPTIONS,
} from './dashboardTypes';

interface AdminOverviewDashboardProps {
  activeSemester: string;
  semesters: HocKy[];
  students: SinhVien[];
  grades: Diem[];
  schedule: ThoiKhoaBieu[];
  subjects: MonHoc[];
  faculties?: FacultyCatalogItem[];
  trainingPoints: RenLuyen[];
  retakes: ThiLaiHocLai[];
  attendanceList: DiemDanh[];
  examNotices: ThongBaoKiemTra[];
  lastUpdatedLabel: string;
  onSwitchView?: (view: string) => void;
  onOpenFullProfile?: (maSV: string) => void;
  onOpenClassDrilldown: (classCode?: string) => void;
  onExportWithFilters: (req: ExportCurrentFilterRequest) => void;
}

type IntelligenceTab = 'ACADEMIC' | 'GRADE_PROGRESS' | 'ATTENDANCE' | 'CONDUCT';
type ActionTab = 'ALERTS' | 'EXAMS_NOTICES';
type PriorityRank = 'CRITICAL' | 'HIGH' | 'MEDIUM';

interface PriorityAlertItem {
  id: string;
  priority: PriorityRank;
  title: string;
  scope: string;
  actionLabel: string;
  targetView?: string;
  className?: string;
}

const PRIORITY_META: Record<
  PriorityRank,
  {
    label: string;
    order: number;
    textClass: string;
    Icon: React.ComponentType<{ className?: string }>;
  }
> = {
  CRITICAL: {
    label: 'Khẩn cấp',
    order: 0,
    textClass: 'text-rose-700 dark:text-rose-400',
    Icon: AlertOctagon,
  },
  HIGH: {
    label: 'Cao',
    order: 1,
    textClass: 'text-amber-700 dark:text-amber-400',
    Icon: AlertTriangle,
  },
  MEDIUM: {
    label: 'Trung bình',
    order: 2,
    textClass: 'text-blue-700 dark:text-blue-400',
    Icon: Info,
  },
};

function calcPct(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((part / total) * 1000) / 10;
}

export const AdminOverviewDashboard: React.FC<AdminOverviewDashboardProps> = ({
  activeSemester,
  semesters,
  students,
  grades,
  schedule,
  subjects,
  faculties = [],
  trainingPoints,
  retakes,
  attendanceList,
  examNotices,
  lastUpdatedLabel,
  onSwitchView,
  onOpenFullProfile,
  onOpenClassDrilldown,
  onExportWithFilters,
}) => {
  // Primary visible filters (3 only: Học kỳ, Khoa, Lớp)
  const [filterSemester, setFilterSemester] = useState<string>('ALL');
  const [filterFaculty, setFilterFaculty] = useState<string>('ALL');
  const [filterClass, setFilterClass] = useState<string>('ALL');

  // Secondary filters inside Advanced Filter Drawer
  const [isDrawerOpen, setIsDrawerOpen] = useState<boolean>(false);
  const [timePreset, setTimePreset] = useState<GlobalTimePreset>('SEMESTER');
  const [customStart, setCustomStart] = useState<string>('');
  const [customEnd, setCustomEnd] = useState<string>('');
  const [filterCampus, setFilterCampus] = useState<string>('ALL');
  const [filterSubject, setFilterSubject] = useState<string>('ALL');

  const currentCalMonth = new Date().getMonth() + 1;
  const latestTrainingMonthKey = useMemo(() => {
    const valid = trainingPoints.filter(
      (r) => typeof r.thang === 'number' && r.thang >= 1 && r.thang <= 12
    );
    if (valid.length === 0) return '';
    if (valid.some((r) => r.thang === currentCalMonth)) {
      return String(currentCalMonth);
    }
    const latest = [...valid].sort(
      (a, b) => (Number(b.nam) || 0) - (Number(a.nam) || 0) || b.thang - a.thang
    )[0];
    return String(latest.thang);
  }, [trainingPoints, currentCalMonth]);

  const hasAutoAlignedMonthRef = useRef(false);
  const [filterMonth, setFilterMonth] = useState<string>(() => {
    if (latestTrainingMonthKey) {
      hasAutoAlignedMonthRef.current = true;
      return latestTrainingMonthKey;
    }
    return String(currentCalMonth);
  });

  useEffect(() => {
    if (!hasAutoAlignedMonthRef.current && latestTrainingMonthKey) {
      setFilterMonth(latestTrainingMonthKey);
      hasAutoAlignedMonthRef.current = true;
    }
  }, [latestTrainingMonthKey]);

  // Escape key closes drawer
  useEffect(() => {
    if (!isDrawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsDrawerOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDrawerOpen]);

  // Main Command Center Tab States
  const [intelTab, setIntelTab] = useState<IntelligenceTab>('ACADEMIC');
  const [actionTab, setActionTab] = useState<ActionTab>('ALERTS');
  const [attentionSearch, setAttentionSearch] = useState<string>('');

  // Dynamic Filter Catalogs (100% from real DB records)
  const availableSemesters = useMemo(() => {
    const map = new Map<string, string>();
    semesters.forEach((hk) => {
      if (hk.hocKyID) {
        map.set(hk.hocKyID, hk.tenHocKy ? `${hk.tenHocKy} (${hk.hocKyID})` : hk.hocKyID);
      }
    });
    grades.forEach((g) => {
      if (g.hocKy && !map.has(g.hocKy)) map.set(g.hocKy, g.hocKy);
    });
    return Array.from(map.entries()).map(([value, label]) => ({ value, label }));
  }, [semesters, grades]);

  const availableCampuses = useMemo(() => {
    const set = new Set<string>();
    schedule.forEach((sch) => {
      (sch.lichHoc || []).forEach((slot) => {
        if (slot.coSo?.trim()) set.add(slot.coSo.trim());
      });
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'vi'));
  }, [schedule]);

  const campusClassSet = useMemo(() => {
    if (filterCampus === 'ALL') return null;
    const set = new Set<string>();
    schedule.forEach((sch) => {
      const hasCampus = (sch.lichHoc || []).some((slot) => slot.coSo?.trim() === filterCampus);
      if (hasCampus && sch.lop) set.add(sch.lop);
    });
    return set;
  }, [schedule, filterCampus]);

  const availableFaculties = useMemo(() => {
    const set = new Set<string>();
    const active = (faculties || [])
      .filter((f) => f.isActive !== false)
      .map((f) => f.name.trim())
      .filter(Boolean);
    if (active.length > 0) {
      active.forEach((f) => set.add(f));
    } else {
      SPECIALIZED_FACULTIES.forEach((f) => set.add(f));
    }
    students.forEach((s) => {
      if (campusClassSet && (!s.lop || !campusClassSet.has(s.lop))) return;
      if (s.khoa) set.add(s.khoa);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'vi'));
  }, [faculties, students, campusClassSet]);

  const availableClasses = useMemo(() => {
    const set = new Set<string>();
    students.forEach((s) => {
      if (campusClassSet && (!s.lop || !campusClassSet.has(s.lop))) return;
      if (filterFaculty !== 'ALL' && s.khoa !== filterFaculty) return;
      if (s.lop) set.add(s.lop);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'vi'));
  }, [students, campusClassSet, filterFaculty]);

  const availableSubjects = useMemo(() => {
    const map = new Map<string, string>();
    subjects.forEach((sub) => {
      if (
        filterFaculty !== 'ALL' &&
        sub.khoa &&
        sub.khoa !== filterFaculty &&
        sub.khoaPhuTrach !== filterFaculty
      ) {
        return;
      }
      if (filterClass !== 'ALL' && sub.lop && sub.lop !== 'all' && sub.lop !== filterClass) {
        return;
      }
      if (sub.maMH) map.set(sub.maMH, sub.tenMH || sub.maMH);
    });
    grades.forEach((g) => {
      if (g.maMH && !map.has(g.maMH)) map.set(g.maMH, g.tenMH || g.maMH);
    });
    return Array.from(map.entries())
      .map(([maMH, tenMH]) => ({ maMH, tenMH }))
      .sort((a, b) => a.maMH.localeCompare(b.maMH));
  }, [subjects, grades, filterFaculty, filterClass]);

  const availableMonths = useMemo(() => {
    const set = new Set<number>([currentCalMonth]);
    trainingPoints.forEach((r) => {
      if (typeof r.thang === 'number' && r.thang >= 1 && r.thang <= 12) set.add(r.thang);
    });
    return Array.from(set).sort((a, b) => a - b);
  }, [trainingPoints, currentCalMonth]);

  const defaultMonthKey = latestTrainingMonthKey || String(currentCalMonth);
  const advancedFilterCount =
    (timePreset !== 'SEMESTER' ? 1 : 0) +
    (filterCampus !== 'ALL' ? 1 : 0) +
    (filterSubject !== 'ALL' ? 1 : 0) +
    (filterMonth !== defaultMonthKey ? 1 : 0);

  const hasAnyFilter =
    filterSemester !== 'ALL' ||
    filterFaculty !== 'ALL' ||
    filterClass !== 'ALL' ||
    advancedFilterCount > 0;

  const handleResetFilters = () => {
    setFilterSemester('ALL');
    setFilterFaculty('ALL');
    setFilterClass('ALL');
    setTimePreset('SEMESTER');
    setCustomStart('');
    setCustomEnd('');
    setFilterCampus('ALL');
    setFilterSubject('ALL');
    setFilterMonth(defaultMonthKey);
  };

  // Filtered Core Data (Single Source of Truth)
  const scopedStudents = useMemo(() => {
    return students.filter((s) => {
      if (campusClassSet && (!s.lop || !campusClassSet.has(s.lop))) return false;
      if (filterFaculty !== 'ALL' && s.khoa !== filterFaculty) return false;
      if (filterClass !== 'ALL' && s.lop !== filterClass) return false;
      return true;
    });
  }, [students, campusClassSet, filterFaculty, filterClass]);

  const scopedStudentIds = useMemo(
    () => new Set(scopedStudents.map((s) => s.maSV.toLowerCase())),
    [scopedStudents]
  );

  const scopedClassSet = useMemo(
    () => new Set(scopedStudents.map((s) => s.lop).filter(Boolean)),
    [scopedStudents]
  );

  const scopedGrades = useMemo(() => {
    return grades.filter((g) => {
      if (!scopedStudentIds.has((g.maSV || '').toLowerCase())) return false;
      if (filterSemester !== 'ALL' && g.hocKy && g.hocKy !== filterSemester) return false;
      if (filterSubject !== 'ALL' && g.maMH !== filterSubject) return false;
      return true;
    });
  }, [grades, scopedStudentIds, filterSemester, filterSubject]);

  const scopedAttendance = useMemo(() => {
    return attendanceList.filter((a) => {
      if (!scopedStudentIds.has((a.maSV || '').toLowerCase())) return false;
      if (filterSubject !== 'ALL' && a.maMH !== filterSubject) return false;
      if (!isDateWithinGlobalTime(a.ngay, timePreset, customStart, customEnd)) return false;
      return true;
    });
  }, [attendanceList, scopedStudentIds, filterSubject, timePreset, customStart, customEnd]);

  const scopedExamNotices = useMemo(() => {
    return examNotices
      .filter((n) => {
        if (filterSubject !== 'ALL' && n.maMH !== filterSubject) return false;
        if (filterClass !== 'ALL' && n.lop && n.lop !== filterClass) return false;
        if (filterSemester !== 'ALL' && n.hocKy && n.hocKy !== filterSemester) return false;
        if (timePreset !== 'SEMESTER') {
          const refDate = n.ngayKiemTra || n.createdAt;
          if (!isDateWithinGlobalTime(refDate, timePreset, customStart, customEnd)) return false;
        }
        return true;
      })
      .sort((a, b) =>
        (b.ngayKiemTra || b.createdAt || '').localeCompare(a.ngayKiemTra || a.createdAt || '')
      );
  }, [examNotices, filterSubject, filterClass, filterSemester, timePreset, customStart, customEnd]);

  const scopedRetakes = useMemo(() => {
    return retakes.filter((r) => {
      if (!scopedStudentIds.has((r.maSV || '').toLowerCase())) return false;
      if (filterSubject !== 'ALL' && r.maMH !== filterSubject) return false;
      if (filterSemester !== 'ALL' && r.hocKy && r.hocKy !== filterSemester) return false;
      if (timePreset !== 'SEMESTER' && r.ngayDangKy) {
        if (!isDateWithinGlobalTime(r.ngayDangKy, timePreset, customStart, customEnd)) return false;
      }
      return true;
    });
  }, [retakes, scopedStudentIds, filterSubject, filterSemester, timePreset, customStart, customEnd]);

  const targetTrainingMonth = useMemo(() => {
    if (timePreset === 'TODAY' || timePreset === 'WEEK' || timePreset === 'MONTH') {
      return currentCalMonth;
    }
    return Number(filterMonth);
  }, [timePreset, filterMonth, currentCalMonth]);

  const scopedTrainingAllMonths = useMemo(() => {
    return trainingPoints.filter((r) => scopedStudentIds.has((r.maSV || '').toLowerCase()));
  }, [trainingPoints, scopedStudentIds]);

  const scopedTraining = useMemo(() => {
    return scopedTrainingAllMonths.filter(
      (r) => !Number.isNaN(targetTrainingMonth) && r.thang === targetTrainingMonth
    );
  }, [scopedTrainingAllMonths, targetTrainingMonth]);

  // 1. Academic Intelligence Metrics (Student-level GPA + Distribution)
  const academicIntel = useMemo(() => {
    const studentMap = new Map<
      string,
      { w4: number; w10: number; credits: number; failedCount: number }
    >();
    let sum4 = 0;
    let sum10 = 0;
    let count10 = 0;
    let validGrades = 0;
    let passedGrades = 0;
    let failedGrades = 0;

    scopedGrades.forEach((g) => {
      const s4 =
        typeof g.diemThang4 === 'number' && !Number.isNaN(g.diemThang4)
          ? g.diemThang4
          : typeof g.diemTongKet10 === 'number' && !Number.isNaN(g.diemTongKet10)
          ? convertGradeScale(g.diemTongKet10).thang4
          : null;
      if (s4 === null) return;
      const s10 =
        typeof g.diemTongKet10 === 'number' && !Number.isNaN(g.diemTongKet10)
          ? g.diemTongKet10
          : null;
      const credits = g.soTinChi && g.soTinChi > 0 ? g.soTinChi : 3;

      validGrades++;
      sum4 += s4;
      if (s10 !== null) {
        sum10 += s10;
        count10++;
      }
      const isPass = s4 >= 1.0 && g.trangThai !== 'FAILED';
      if (isPass) passedGrades++;
      else failedGrades++;

      const id = (g.maSV || '').toLowerCase();
      if (id) {
        const entry = studentMap.get(id) || { w4: 0, w10: 0, credits: 0, failedCount: 0 };
        entry.w4 += s4 * credits;
        if (s10 !== null) entry.w10 += s10 * credits;
        entry.credits += credits;
        if (!isPass) entry.failedCount += 1;
        studentMap.set(id, entry);
      }
    });

    const studentGpaByCode = new Map<string, number>();
    const studentFailedByCode = new Map<string, number>();
    const tiers = { xuatSac: 0, gioi: 0, kha: 0, trungBinh: 0, chuaDat: 0 };
    let achievedStudents = 0;

    studentMap.forEach((entry, id) => {
      if (entry.credits <= 0) return;
      const gpa4 = Math.round((entry.w4 / entry.credits) * 100) / 100;
      studentGpaByCode.set(id, gpa4);
      studentFailedByCode.set(id, entry.failedCount);
      if (gpa4 >= 1.0 && entry.failedCount === 0) achievedStudents++;

      const rank = getAcademicClassification(gpa4, entry.credits);
      if (rank === 'Xuất sắc') tiers.xuatSac++;
      else if (rank === 'Giỏi') tiers.gioi++;
      else if (rank === 'Khá') tiers.kha++;
      else if (rank === 'Kém' || gpa4 < 1.0) tiers.chuaDat++;
      else tiers.trungBinh++;
    });

    const evaluatedStudents = studentGpaByCode.size;
    return {
      hasData: validGrades > 0,
      avg4: validGrades > 0 ? Math.round((sum4 / validGrades) * 100) / 100 : null,
      avg10: count10 > 0 ? Math.round((sum10 / count10) * 100) / 100 : null,
      evaluatedStudents,
      achievedRate: evaluatedStudents > 0 ? calcPct(achievedStudents, evaluatedStudents) : null,
      passRate: validGrades > 0 ? calcPct(passedGrades, validGrades) : null,
      failedGrades,
      tiers,
      studentGpaByCode,
      studentFailedByCode,
    };
  }, [scopedGrades]);

  // 2. Grade Entry Progress
  const gradeProgress = useMemo(() => {
    const relevantSubjects = subjects.filter((sub) => {
      if (filterSubject !== 'ALL' && sub.maMH !== filterSubject) return false;
      if (filterSemester !== 'ALL' && sub.hocKy && sub.hocKy !== filterSemester) return false;
      if (filterClass !== 'ALL' && sub.lop && sub.lop !== 'all' && sub.lop !== filterClass) return false;
      if (
        filterFaculty !== 'ALL' &&
        sub.khoa &&
        sub.khoa !== filterFaculty &&
        sub.khoaPhuTrach !== filterFaculty
      ) {
        return false;
      }
      return true;
    });

    let totalExpected = 0;
    let totalEntered = 0;
    const rows = relevantSubjects
      .map((sub) => {
        const targetStudents = scopedStudents.filter(
          (s) => !sub.lop || sub.lop === 'all' || s.lop === sub.lop
        );
        const targetIds = new Set(targetStudents.map((s) => s.maSV.toLowerCase()));
        const gradedIds = new Set(
          scopedGrades
            .filter((g) => g.maMH === sub.maMH && targetIds.has((g.maSV || '').toLowerCase()))
            .map((g) => g.maSV.toLowerCase())
        );
        const expected = targetStudents.length;
        const entered = gradedIds.size;
        totalExpected += expected;
        totalEntered += entered;
        return {
          maMH: sub.maMH,
          tenMH: sub.tenMH || sub.maMH,
          lop: sub.lop && sub.lop !== 'all' ? sub.lop : 'Nhiều lớp',
          expected,
          entered,
          missing: Math.max(0, expected - entered),
          percent: expected > 0 ? Math.round((entered / expected) * 100) : 0,
        };
      })
      .filter((r) => r.expected > 0)
      .sort((a, b) => a.percent - b.percent || b.missing - a.missing);

    const incompleteCount = rows.filter((r) => r.missing > 0).length;
    return {
      rows,
      incompleteCount,
      overallPct: totalExpected > 0 ? Math.round((totalEntered / totalExpected) * 100) : 0,
      totalExpected,
      totalEntered,
    };
  }, [subjects, scopedStudents, scopedGrades, filterSubject, filterSemester, filterClass, filterFaculty]);

  // 3. Attendance Intelligence
  const attendanceIntel = useMemo(() => {
    let totalMissed = 0;
    let unexcused = 0;
    let excused = 0;
    const missedByStudent = new Map<string, number>();
    const missedByClass = new Map<string, { lop: string; periods: number; studentsAtRisk: Set<string> }>();

    scopedAttendance.forEach((a) => {
      const p = Number(a.soTietNghi || 0);
      totalMissed += p;
      if (a.coPhep) excused += p;
      else unexcused += p;

      const id = (a.maSV || '').toLowerCase();
      if (!id) return;
      const nextMissed = (missedByStudent.get(id) || 0) + p;
      missedByStudent.set(id, nextMissed);

      const stu = scopedStudents.find((s) => s.maSV.toLowerCase() === id);
      const cls = a.lop || stu?.lop || 'Chưa rõ lớp';
      const cEntry = missedByClass.get(cls) || { lop: cls, periods: 0, studentsAtRisk: new Set<string>() };
      cEntry.periods += p;
      if (nextMissed >= 6) cEntry.studentsAtRisk.add(id);
      missedByClass.set(cls, cEntry);
    });

    let atRiskCount = 0;
    let criticalCount = 0;
    missedByStudent.forEach((periods) => {
      if (periods >= 9) criticalCount++;
      if (periods >= 6) atRiskCount++;
    });

    // Estimate expected periods for attendance rate (each active student * 45 standard semester periods if schedule empty)
    const schedulePeriods = schedule.reduce((sum, sch) => {
      if (filterClass !== 'ALL' && sch.lop && sch.lop !== filterClass) return sum;
      return sum + ((sch.soTinChi || 3) * 15);
    }, 0);
    const baselinePeriods = Math.max(
      scopedStudents.length * 45,
      schedulePeriods > 0 ? schedulePeriods * Math.max(1, Math.round(scopedStudents.length / Math.max(1, scopedClassSet.size))) : 0
    );
    const attendanceRate =
      scopedStudents.length === 0
        ? null
        : baselinePeriods > 0
        ? Math.max(0, Math.min(100, Math.round(((baselinePeriods - totalMissed) / baselinePeriods) * 1000) / 10))
        : 100;

    const topClassesByAbsence = Array.from(missedByClass.values())
      .map((c) => ({ lop: c.lop, periods: c.periods, atRisk: c.studentsAtRisk.size }))
      .sort((a, b) => b.periods - a.periods)
      .slice(0, 5);

    return {
      recordCount: scopedAttendance.length,
      totalMissed,
      unexcused,
      excused,
      atRiskCount,
      criticalCount,
      attendanceRate,
      missedByStudent,
      topClassesByAbsence,
    };
  }, [scopedAttendance, scopedStudents, schedule, filterClass, scopedClassSet.size]);

  // 4. Conduct / Training Intelligence + Multi-month Trend
  const conductIntel = useMemo(() => {
    const counts = { xuatSac: 0, tot: 0, kha: 0, trungBinh: 0, yeuKem: 0 };
    let sum = 0;
    const scoreByStudent = new Map<string, number>();

    scopedTraining.forEach((r) => {
      const score = Number(r.diemRL || 0);
      sum += score;
      scoreByStudent.set((r.maSV || '').toLowerCase(), score);
      const rank = getTrainingClassification(score);
      if (rank === 'Xuất sắc') counts.xuatSac++;
      else if (rank === 'Tốt') counts.tot++;
      else if (rank === 'Khá') counts.kha++;
      else if (rank === 'Trung bình') counts.trungBinh++;
      else counts.yeuKem++;
    });

    // Monthly trend across available months in DB
    const byMonth = new Map<string, { thang: number; nam: number; sum: number; count: number }>();
    scopedTrainingAllMonths.forEach((r) => {
      if (typeof r.thang !== 'number') return;
      const nam = r.nam || new Date().getFullYear();
      const key = `${nam}-${String(r.thang).padStart(2, '0')}`;
      const curr = byMonth.get(key) || { thang: r.thang, nam, sum: 0, count: 0 };
      curr.sum += Number(r.diemRL || 0);
      curr.count += 1;
      byMonth.set(key, curr);
    });
    const monthlyTrend = Array.from(byMonth.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-6)
      .map(([, v]) => ({
        label: `T${v.thang}`,
        avg: Math.round((v.sum / v.count) * 10) / 10,
        count: v.count,
      }));

    const total = scopedTraining.length;
    return {
      hasData: total > 0,
      total,
      avgScore: total > 0 ? Math.round((sum / total) * 10) / 10 : null,
      goodExcellentPct: total > 0 ? calcPct(counts.xuatSac + counts.tot, total) : 0,
      counts,
      scoreByStudent,
      monthlyTrend,
    };
  }, [scopedTraining, scopedTrainingAllMonths]);

  // Pending Retakes
  const pendingRetakes = useMemo(
    () => scopedRetakes.filter((r) => r.trangThai === 'CHO_DUYET'),
    [scopedRetakes]
  );

  // Section 4: Students Requiring Attention (Single Source of Truth)
  const studentsAtRisk = useMemo(() => {
    const list: Array<{
      maSV: string;
      hoTen: string;
      lop: string;
      riskType: string;
      priority: PriorityRank;
      gpa4: number | null;
      missedPeriods: number;
      failedCount: number;
    }> = [];

    scopedStudents.forEach((st) => {
      const id = st.maSV.toLowerCase();
      const failedCount = academicIntel.studentFailedByCode.get(id) || 0;
      const gpa4 = academicIntel.studentGpaByCode.has(id)
        ? academicIntel.studentGpaByCode.get(id)!
        : null;
      const missedPeriods = attendanceIntel.missedByStudent.get(id) || 0;
      const conductScore = conductIntel.scoreByStudent.has(id)
        ? conductIntel.scoreByStudent.get(id)!
        : null;

      const tags: string[] = [];
      if (failedCount > 0) tags.push(`Học vụ (${failedCount} môn F)`);
      if (missedPeriods >= 6) tags.push('Chuyên cần');
      if (conductScore !== null && conductScore < 50) tags.push(`Rèn luyện (${conductScore}đ)`);

      if (tags.length > 0) {
        const isCritical =
          failedCount >= 2 ||
          missedPeriods >= 9 ||
          (conductScore !== null && conductScore < 50) ||
          (gpa4 !== null && gpa4 < 1.0);
        list.push({
          maSV: st.maSV,
          hoTen: st.hoTen,
          lop: st.lop || 'Chưa rõ lớp',
          riskType: tags.join(' · '),
          priority: isCritical ? 'CRITICAL' : 'HIGH',
          gpa4,
          missedPeriods,
          failedCount,
        });
      }
    });

    return list.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority === 'CRITICAL' ? -1 : 1;
      return b.failedCount - a.failedCount || b.missedPeriods - a.missedPeriods;
    });
  }, [scopedStudents, academicIntel, attendanceIntel, conductIntel]);

  const filteredAttentionStudents = useMemo(() => {
    const q = attentionSearch.trim().toLowerCase();
    if (!q) return studentsAtRisk;
    return studentsAtRisk.filter(
      (s) =>
        s.maSV.toLowerCase().includes(q) ||
        s.hoTen.toLowerCase().includes(q) ||
        s.lop.toLowerCase().includes(q) ||
        s.riskType.toLowerCase().includes(q)
    );
  }, [studentsAtRisk, attentionSearch]);

  // Action Center: Alerts (Priority ordered: Critical -> High -> Medium, Max 5 visible)
  const priorityAlerts = useMemo<PriorityAlertItem[]>(() => {
    const items: PriorityAlertItem[] = [];

    if (attendanceIntel.criticalCount > 0) {
      items.push({
        id: 'alert-att-critical',
        priority: 'CRITICAL',
        title: `${attendanceIntel.criticalCount} sinh viên vắng từ 9 tiết trở lên`,
        scope: `${attendanceIntel.unexcused} tiết vắng không phép`,
        actionLabel: 'Điểm danh',
        targetView: 'attendance',
      });
    }

    const academicCritical = studentsAtRisk.filter((s) => s.failedCount >= 2);
    const academicAny = studentsAtRisk.filter((s) => s.failedCount > 0);
    if (academicAny.length > 0) {
      items.push({
        id: 'alert-academic-risk',
        priority: academicCritical.length > 0 ? 'CRITICAL' : 'HIGH',
        title: `${academicAny.length} sinh viên có học phần chưa đạt (< 1.0)`,
        scope: `${academicIntel.failedGrades} lượt điểm F trong phạm vi lọc`,
        actionLabel: 'Kết quả lớp',
        targetView: 'CLASS_DRILLDOWN',
      });
    }

    if (conductIntel.counts.yeuKem > 0) {
      items.push({
        id: 'alert-conduct-low',
        priority: 'CRITICAL',
        title: `${conductIntel.counts.yeuKem} sinh viên rèn luyện Yếu / Kém (< 50đ)`,
        scope: `Kỳ đánh giá tháng ${targetTrainingMonth}`,
        actionLabel: 'Rèn luyện',
        targetView: 'training',
      });
    }

    if (pendingRetakes.length > 0) {
      items.push({
        id: 'alert-pending-retakes',
        priority: 'HIGH',
        title: `${pendingRetakes.length} đơn thi lại / học lại chờ duyệt`,
        scope: `${new Set(pendingRetakes.map((r) => r.maSV)).size} sinh viên gửi yêu cầu`,
        actionLabel: 'Phê duyệt',
        targetView: 'retakes',
      });
    }

    if (gradeProgress.incompleteCount > 0) {
      const top = gradeProgress.rows[0];
      items.push({
        id: 'alert-grade-entry',
        priority: 'HIGH',
        title: `${gradeProgress.incompleteCount} học phần chưa hoàn tất nhập điểm`,
        scope: top ? `${top.tenMH} (${top.lop}) thiếu ${top.missing} SV` : 'Cần đôn đốc giảng viên',
        actionLabel: 'Bảng điểm',
        targetView: 'grades',
      });
    }

    if (attendanceIntel.criticalCount === 0 && attendanceIntel.atRiskCount > 0) {
      items.push({
        id: 'alert-att-high',
        priority: 'MEDIUM',
        title: `${attendanceIntel.atRiskCount} sinh viên vắng từ 6 tiết trở lên`,
        scope: `Tổng ${attendanceIntel.totalMissed} tiết vắng ghi nhận`,
        actionLabel: 'Chuyên cần',
        targetView: 'attendance',
      });
    }

    if (scopedExamNotices.length > 0) {
      const next = scopedExamNotices[0];
      items.push({
        id: 'alert-exam-schedule',
        priority: 'MEDIUM',
        title: `${scopedExamNotices.length} lịch thi & thông báo học vụ mới`,
        scope: `${next.tenMH || next.maMH}${next.ngayKiemTra ? ` · ${formatShortDateVi(next.ngayKiemTra)}` : ''}`,
        actionLabel: 'Lịch thi',
        targetView: 'schedule',
      });
    }

    return items.sort((a, b) => PRIORITY_META[a.priority].order - PRIORITY_META[b.priority].order);
  }, [
    attendanceIntel,
    studentsAtRisk,
    academicIntel.failedGrades,
    conductIntel.counts.yeuKem,
    targetTrainingMonth,
    pendingRetakes,
    gradeProgress,
    scopedExamNotices,
  ]);

  const criticalAlertsCount = priorityAlerts.filter((a) => a.priority === 'CRITICAL').length;
  const openCasesCount = studentsAtRisk.length + pendingRetakes.length + gradeProgress.incompleteCount;

  // SECTION 2: Strictly 4 KPI Cards ONLY
  const kpiItems: DashboardKpiItem[] = [
    {
      id: 'admin-kpi-academic',
      label: 'Học tập (GPA Hệ 4)',
      value: academicIntel.avg4 !== null ? academicIntel.avg4.toFixed(2) : 'Chưa có',
      unit: academicIntel.avg4 !== null ? '/ 4.00' : undefined,
      context:
        academicIntel.achievedRate !== null
          ? `${academicIntel.achievedRate}% SV đạt chuẩn · ${academicIntel.evaluatedStudents}/${scopedStudents.length} SV`
          : `${scopedStudents.length} SV · ${scopedClassSet.size} lớp`,
      statusLabel:
        academicIntel.avg4 === null
          ? 'Chưa có dữ liệu điểm'
          : academicIntel.passRate !== null && academicIntel.passRate >= 90
          ? `Tỷ lệ đạt ${academicIntel.passRate}%`
          : `Tỷ lệ đạt ${academicIntel.passRate ?? 0}%`,
      statusTone:
        academicIntel.avg4 === null
          ? 'neutral'
          : (academicIntel.passRate ?? 0) >= 85
          ? 'good'
          : 'warning',
      actionHint: 'Theo lớp',
      onClick: () => onOpenClassDrilldown(),
    },
    {
      id: 'admin-kpi-attendance',
      label: 'Chuyên cần',
      value: attendanceIntel.attendanceRate !== null ? `${attendanceIntel.attendanceRate}%` : 'Chưa có',
      context:
        attendanceIntel.totalMissed > 0
          ? `${attendanceIntel.totalMissed} tiết vắng (${attendanceIntel.unexcused} không phép)`
          : 'Chưa ghi nhận tiết vắng',
      statusLabel:
        attendanceIntel.atRiskCount > 0
          ? `${attendanceIntel.atRiskCount} SV nguy cơ (≥ 6 tiết)`
          : 'Tỷ lệ đi học ổn định',
      statusTone:
        attendanceIntel.criticalCount > 0
          ? 'critical'
          : attendanceIntel.atRiskCount > 0
          ? 'warning'
          : 'good',
      actionHint: 'Điểm danh',
      onClick: () => onSwitchView?.('attendance'),
    },
    {
      id: 'admin-kpi-conduct',
      label: `Rèn luyện (Tháng ${targetTrainingMonth})`,
      value: conductIntel.avgScore !== null ? conductIntel.avgScore.toFixed(1) : 'Chưa có',
      unit: conductIntel.avgScore !== null ? '/ 100' : undefined,
      context: conductIntel.hasData
        ? `${conductIntel.goodExcellentPct}% Xuất sắc & Tốt (${conductIntel.total} SV)`
        : 'Chưa có phiếu đánh giá tháng này',
      statusLabel: !conductIntel.hasData
        ? 'Chưa đánh giá'
        : conductIntel.counts.yeuKem > 0
        ? `${conductIntel.counts.yeuKem} SV Yếu / Kém`
        : 'Không có SV Yếu / Kém',
      statusTone: !conductIntel.hasData
        ? 'neutral'
        : conductIntel.counts.yeuKem > 0
        ? 'critical'
        : 'good',
      actionHint: 'Rèn luyện',
      onClick: () => onSwitchView?.('training'),
    },
    {
      id: 'admin-kpi-actions',
      label: 'Cần xử lý',
      value: openCasesCount,
      unit: 'hồ sơ mở',
      context: `${studentsAtRisk.length} SV rủi ro · ${pendingRetakes.length} đơn thi lại · ${gradeProgress.incompleteCount} môn thiếu điểm`,
      statusLabel:
        criticalAlertsCount > 0
          ? `${criticalAlertsCount} cảnh báo khẩn cấp`
          : openCasesCount > 0
          ? `${priorityAlerts.length} đầu việc đang mở`
          : 'Hệ thống vận hành ổn định',
      statusTone:
        criticalAlertsCount > 0 ? 'critical' : openCasesCount > 0 ? 'warning' : 'good',
      actionHint: 'Xem ngay',
      onClick: () => {
        document
          .getElementById('admin-attention-students')
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      },
    },
  ];

  const academicDistributionRows = useMemo(() => {
    const total = academicIntel.evaluatedStudents;
    return [
      { key: 'xs', label: 'Xuất sắc (3.60–4.00)', count: academicIntel.tiers.xuatSac, pct: calcPct(academicIntel.tiers.xuatSac, total), barClass: 'bg-emerald-600' },
      { key: 'gioi', label: 'Giỏi (3.20–3.59)', count: academicIntel.tiers.gioi, pct: calcPct(academicIntel.tiers.gioi, total), barClass: 'bg-blue-600' },
      { key: 'kha', label: 'Khá (2.80–3.19)', count: academicIntel.tiers.kha, pct: calcPct(academicIntel.tiers.kha, total), barClass: 'bg-indigo-500' },
      { key: 'tb', label: 'TB Khá / TB / Yếu (1.00–2.79)', count: academicIntel.tiers.trungBinh, pct: calcPct(academicIntel.tiers.trungBinh, total), barClass: 'bg-amber-500' },
      { key: 'fail', label: 'Chưa đạt (< 1.00)', count: academicIntel.tiers.chuaDat, pct: calcPct(academicIntel.tiers.chuaDat, total), barClass: 'bg-rose-600' },
    ];
  }, [academicIntel]);

  const handleAlertJump = (item: PriorityAlertItem) => {
    if (item.targetView === 'CLASS_DRILLDOWN') {
      onOpenClassDrilldown(item.className);
      return;
    }
    if (item.targetView) {
      onSwitchView?.(item.targetView);
    }
  };

  const activeScopeSummary = getTimePresetLabel(
    timePreset,
    customStart,
    customEnd,
    filterSemester !== 'ALL'
      ? availableSemesters.find((hk) => hk.value === filterSemester)?.label || filterSemester
      : activeSemester
  );

  return (
    <div className="space-y-5">
      {/* SECTION 1: SINGLE FILTER ROW ONLY (Học kỳ · Khoa · Lớp · Bộ lọc nâng cao · Xuất báo cáo) */}
      <section
        aria-label="Bộ lọc điều hành đào tạo"
        className="bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800 px-4 py-3 flex flex-wrap items-center justify-between gap-2.5"
      >
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Chọn học kỳ"
            value={filterSemester}
            onChange={(e) => setFilterSemester(e.target.value)}
            className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600 cursor-pointer"
          >
            <option value="ALL">Tất cả học kỳ</option>
            {availableSemesters.map((hk) => (
              <option key={hk.value} value={hk.value}>
                {hk.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Chọn khoa"
            value={filterFaculty}
            onChange={(e) => {
              setFilterFaculty(e.target.value);
              setFilterClass('ALL');
              setFilterSubject('ALL');
            }}
            className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600 cursor-pointer"
          >
            <option value="ALL">Toàn trường (Tất cả khoa)</option>
            {availableFaculties.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>

          <select
            aria-label="Chọn lớp"
            value={filterClass}
            onChange={(e) => setFilterClass(e.target.value)}
            className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600 cursor-pointer"
          >
            <option value="ALL">Tất cả lớp ({availableClasses.length})</option>
            {availableClasses.map((c) => (
              <option key={c} value={c}>
                Lớp {c}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setIsDrawerOpen(true)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              advancedFilterCount > 0
                ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
            <span>
              Bộ lọc nâng cao{advancedFilterCount > 0 ? ` (${advancedFilterCount})` : ''}
            </span>
          </button>

          {hasAnyFilter && (
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Đặt lại</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-3 text-xs">
          <span className="hidden xl:inline text-slate-500 dark:text-slate-400 font-mono tabular-nums whitespace-nowrap">
            {activeScopeSummary} · Cập nhật {lastUpdatedLabel}
          </span>
          <button
            type="button"
            onClick={() =>
              onExportWithFilters({
                semester: filterSemester,
                faculty: filterFaculty,
                className: filterClass,
                month: String(targetTrainingMonth),
                reportType: 'ACADEMIC',
              })
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Xuất báo cáo</span>
          </button>
        </div>
      </section>

      {/* SECTION 2: 4 KPI CARDS ONLY */}
      <DashboardKpiRow items={kpiItems} />

      {/* SECTION 3: MAIN COMMAND CENTER (7:5 Layout) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* LEFT (7 cols): Academic Intelligence (Charts & Trends ONLY — NO detailed tables) */}
        <section
          aria-label="Phân tích đào tạo"
          className="xl:col-span-7 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800 flex flex-col justify-between overflow-hidden"
        >
          <div>
            <div className="px-4 pt-3.5 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 tracking-tight">
                  Phân tích Đào tạo
                </h2>
                <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                  {scopedStudents.length} SV · {scopedClassSet.size} lớp
                </span>
              </div>

              <div
                role="tablist"
                aria-label="Chuyên mục phân tích đào tạo"
                className="flex items-center gap-4 overflow-x-auto -mb-px"
              >
                {(
                  [
                    { id: 'ACADEMIC', label: 'Học tập' },
                    { id: 'GRADE_PROGRESS', label: 'Tiến độ nhập điểm' },
                    { id: 'ATTENDANCE', label: 'Chuyên cần' },
                    { id: 'CONDUCT', label: 'Rèn luyện' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={intelTab === tab.id}
                    onClick={() => setIntelTab(tab.id)}
                    className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                      intelTab === tab.id
                        ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                        : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="p-4">
              {/* TAB 1: HỌC TẬP */}
              {intelTab === 'ACADEMIC' && (
                !academicIntel.hasData ? (
                  <EmptyState message="Chưa có dữ liệu điểm học tập trong phạm vi đang chọn." />
                ) : (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
                      <span>
                        GPA Hệ 4:{' '}
                        <strong className="text-slate-900 dark:text-slate-100">
                          {academicIntel.avg4?.toFixed(2) ?? '—'}
                        </strong>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        TB Hệ 10:{' '}
                        <strong className="text-slate-900 dark:text-slate-100">
                          {academicIntel.avg10?.toFixed(2) ?? '—'}
                        </strong>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Đạt học phần:{' '}
                        <strong className="text-emerald-700 dark:text-emerald-400">
                          {academicIntel.passRate?.toFixed(1) ?? '0.0'}%
                        </strong>
                      </span>
                    </div>

                    {/* Stacked Distribution Bar */}
                    <div
                      className="w-full h-3 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden flex"
                      role="img"
                      aria-label="Biểu đồ tỷ lệ phân bố xếp loại học lực"
                    >
                      {academicDistributionRows.map(
                        (row) =>
                          row.pct > 0 && (
                            <div
                              key={row.key}
                              className={`${row.barClass} h-full transition-all`}
                              style={{ width: `${row.pct}%` }}
                              title={`${row.label}: ${row.count} SV (${row.pct}%)`}
                            />
                          )
                      )}
                    </div>

                    {/* Clean Horizontal Breakdown Bars */}
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                      {academicDistributionRows.map((row) => (
                        <div key={row.key} className="py-2 flex items-center gap-3">
                          <span className="w-48 text-slate-700 dark:text-slate-300 truncate shrink-0">
                            {row.label}
                          </span>
                          <div className="flex-1 h-1.5 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
                            <div
                              className={`h-full rounded ${row.barClass}`}
                              style={{ width: `${Math.min(100, row.pct)}%` }}
                            />
                          </div>
                          <span className="w-24 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 shrink-0">
                            {row.count} SV ({row.pct}%)
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )
              )}

              {/* TAB 2: TIẾN ĐỘ NHẬP ĐIỂM */}
              {intelTab === 'GRADE_PROGRESS' && (
                gradeProgress.rows.length === 0 ? (
                  <EmptyState message="Chưa có học phần nào trong phạm vi lọc để theo dõi tiến độ nhập điểm." />
                ) : (
                  <div className="space-y-4">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-700 dark:text-slate-300">
                          Hoàn tất nhập điểm toàn phạm vi
                        </span>
                        <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100">
                          {gradeProgress.overallPct}% ({gradeProgress.totalEntered}/{gradeProgress.totalExpected} lượt)
                        </span>
                      </div>
                      <div className="w-full h-2.5 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full rounded ${
                            gradeProgress.overallPct >= 100 ? 'bg-emerald-600' : 'bg-blue-700'
                          }`}
                          style={{ width: `${Math.min(100, gradeProgress.overallPct)}%` }}
                        />
                      </div>
                    </div>

                    <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                      {gradeProgress.rows.slice(0, 5).map((row) => (
                        <div key={`${row.maMH}-${row.lop}`} className="py-2 flex items-center gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                              {row.tenMH}
                            </div>
                            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                              {row.maMH} · {row.lop}
                              {row.missing > 0 ? ` · Thiếu ${row.missing} SV` : ' · Đủ điểm'}
                            </div>
                          </div>
                          <div className="w-32 sm:w-40 flex items-center gap-2 shrink-0">
                            <div className="flex-1 h-1.5 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
                              <div
                                className={`h-full rounded ${
                                  row.percent >= 100
                                    ? 'bg-emerald-600'
                                    : row.percent >= 50
                                    ? 'bg-blue-600'
                                    : 'bg-amber-500'
                                }`}
                                style={{ width: `${Math.min(100, row.percent)}%` }}
                              />
                            </div>
                            <span className="w-9 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                              {row.percent}%
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )
              )}

              {/* TAB 3: CHUYÊN CẦN */}
              {intelTab === 'ATTENDANCE' && (
                attendanceIntel.recordCount === 0 ? (
                  <EmptyState message={`Chưa có ghi nhận vắng học trong phạm vi "${activeScopeSummary}".`} />
                ) : (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
                      <span>
                        Tổng vắng:{' '}
                        <strong className="text-slate-900 dark:text-slate-100">
                          {attendanceIntel.totalMissed} tiết
                        </strong>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Không phép:{' '}
                        <strong className="text-rose-700 dark:text-rose-400">
                          {attendanceIntel.unexcused} tiết ({calcPct(attendanceIntel.unexcused, attendanceIntel.totalMissed)}%)
                        </strong>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Có phép:{' '}
                        <strong className="text-slate-900 dark:text-slate-100">
                          {attendanceIntel.excused} tiết
                        </strong>
                      </span>
                    </div>

                    {/* Excused vs Unexcused ratio bar */}
                    <div className="w-full h-2.5 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden flex">
                      <div
                        className="bg-rose-600 h-full"
                        style={{ width: `${calcPct(attendanceIntel.unexcused, attendanceIntel.totalMissed)}%` }}
                        title="Vắng không phép"
                      />
                      <div
                        className="bg-slate-400 dark:bg-slate-500 h-full"
                        style={{ width: `${calcPct(attendanceIntel.excused, attendanceIntel.totalMissed)}%` }}
                        title="Vắng có phép"
                      />
                    </div>

                    <div className="space-y-1">
                      <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                        Phân bố tiết vắng theo lớp (Top 5)
                      </p>
                      <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                        {attendanceIntel.topClassesByAbsence.map((cls) => {
                          const maxPeriods = attendanceIntel.topClassesByAbsence[0]?.periods || 1;
                          const widthPct = Math.round((cls.periods / maxPeriods) * 100);
                          return (
                            <div key={cls.lop} className="py-2 flex items-center gap-3">
                              <span className="w-28 font-mono font-semibold text-slate-900 dark:text-slate-100 truncate shrink-0">
                                {cls.lop}
                              </span>
                              <div className="flex-1 h-1.5 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
                                <div
                                  className={`h-full rounded ${cls.atRisk > 0 ? 'bg-amber-500' : 'bg-blue-600'}`}
                                  style={{ width: `${widthPct}%` }}
                                />
                              </div>
                              <span className="w-32 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 shrink-0">
                                {cls.periods} tiết{cls.atRisk > 0 ? ` · ${cls.atRisk} SV` : ''}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )
              )}

              {/* TAB 4: RÈN LUYỆN */}
              {intelTab === 'CONDUCT' && (
                !conductIntel.hasData ? (
                  <EmptyState message={`Chưa có dữ liệu điểm rèn luyện tháng ${targetTrainingMonth}.`} />
                ) : (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
                      <span>
                        Tháng {targetTrainingMonth}:{' '}
                        <strong className="text-slate-900 dark:text-slate-100">
                          {conductIntel.avgScore}/100
                        </strong>{' '}
                        ({conductIntel.total} SV)
                      </span>
                      {conductIntel.monthlyTrend.length > 1 && (
                        <span>Xu hướng {conductIntel.monthlyTrend.length} tháng gần nhất</span>
                      )}
                    </div>

                    {/* Multi-month Trend Bars */}
                    {conductIntel.monthlyTrend.length > 1 && (
                      <div className="grid grid-cols-6 gap-2 items-end h-20 pt-2 border-b border-slate-100 dark:border-slate-800 pb-2">
                        {conductIntel.monthlyTrend.map((m) => (
                          <div key={m.label} className="flex flex-col items-center gap-1 h-full justify-end">
                            <span className="text-[10px] font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-300">
                              {m.avg}
                            </span>
                            <div className="w-full max-w-[28px] bg-slate-100 dark:bg-slate-800 rounded-t h-10 flex items-end overflow-hidden">
                              <div
                                className="w-full bg-blue-700 dark:bg-blue-500 rounded-t"
                                style={{ height: `${Math.min(100, Math.max(8, m.avg))}%` }}
                              />
                            </div>
                            <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                              {m.label}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Conduct Tier Distribution */}
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                      {[
                        { label: 'Xuất sắc (≥ 90)', count: conductIntel.counts.xuatSac, bar: 'bg-emerald-600' },
                        { label: 'Tốt (80–89)', count: conductIntel.counts.tot, bar: 'bg-blue-600' },
                        { label: 'Khá (65–79)', count: conductIntel.counts.kha, bar: 'bg-indigo-500' },
                        { label: 'Trung bình (50–64)', count: conductIntel.counts.trungBinh, bar: 'bg-amber-500' },
                        { label: 'Yếu / Kém (< 50)', count: conductIntel.counts.yeuKem, bar: 'bg-rose-600' },
                      ].map((tier) => {
                        const pct = calcPct(tier.count, conductIntel.total);
                        return (
                          <div key={tier.label} className="py-1.5 flex items-center gap-3">
                            <span className="w-36 text-slate-700 dark:text-slate-300 shrink-0">
                              {tier.label}
                            </span>
                            <div className="flex-1 h-1.5 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
                              <div className={`h-full rounded ${tier.bar}`} style={{ width: `${pct}%` }} />
                            </div>
                            <span className="w-20 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 shrink-0">
                              {tier.count} ({pct}%)
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )
              )}
            </div>
          </div>

          {/* Progressive Disclosure Footer */}
          <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 flex items-center justify-between text-xs">
            <span className="text-slate-500 dark:text-slate-400">
              {intelTab === 'ACADEMIC'
                ? 'Xem bảng phân phổ chi tiết từng mốc điểm theo lớp'
                : intelTab === 'GRADE_PROGRESS'
                ? 'Kiểm tra và đôn đốc nhập điểm chi tiết'
                : intelTab === 'ATTENDANCE'
                ? 'Theo dõi chi tiết lịch sử điểm danh từng buổi'
                : 'Xem tổng hợp theo tháng, quý, học kỳ & năm học'}
            </span>
            <button
              type="button"
              onClick={() => {
                if (intelTab === 'ACADEMIC') onOpenClassDrilldown();
                else if (intelTab === 'GRADE_PROGRESS') onSwitchView?.('grades');
                else if (intelTab === 'ATTENDANCE') onSwitchView?.('attendance');
                else onSwitchView?.('training');
              }}
              className="inline-flex items-center gap-1 font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
            >
              <span>Xem chi tiết</span>
              <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </section>

        {/* RIGHT (5 cols): Action Center (2 Tabs: Cảnh báo | Lịch thi & Thông báo, Max 5 records) */}
        <section
          aria-label="Trung tâm hành động"
          className="xl:col-span-5 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800 flex flex-col justify-between overflow-hidden"
        >
          <div>
            <div className="px-4 pt-3.5 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 tracking-tight">
                  Trung tâm Hành động
                </h2>
                <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {actionTab === 'ALERTS'
                    ? `${priorityAlerts.length} cảnh báo`
                    : `${scopedExamNotices.length} lịch & tin`}
                </span>
              </div>

              <div
                role="tablist"
                aria-label="Phân loại trung tâm hành động"
                className="flex items-center gap-4 -mb-px"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={actionTab === 'ALERTS'}
                  onClick={() => setActionTab('ALERTS')}
                  className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                    actionTab === 'ALERTS'
                      ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                      : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Cảnh báo ({priorityAlerts.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={actionTab === 'EXAMS_NOTICES'}
                  onClick={() => setActionTab('EXAMS_NOTICES')}
                  className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                    actionTab === 'EXAMS_NOTICES'
                      ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                      : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Lịch thi & Thông báo ({scopedExamNotices.length})
                </button>
              </div>
            </div>

            {actionTab === 'ALERTS' ? (
              priorityAlerts.length === 0 ? (
                <div className="p-6">
                  <EmptyState message="Không có cảnh báo bất thường trong phạm vi đang lọc." />
                </div>
              ) : (
                <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                  {priorityAlerts.slice(0, 5).map((alert) => {
                    const meta = PRIORITY_META[alert.priority];
                    const Icon = meta.Icon;
                    return (
                      <li key={alert.id} className="px-4 py-3 flex items-start justify-between gap-3">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${meta.textClass}`} aria-hidden="true" />
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                              {alert.title}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                              <span className={`font-semibold ${meta.textClass}`}>{meta.label}</span>
                              <span className="mx-1.5 text-slate-300 dark:text-slate-700">·</span>
                              <span>{alert.scope}</span>
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleAlertJump(alert)}
                          className="text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline shrink-0 cursor-pointer whitespace-nowrap"
                        >
                          {alert.actionLabel}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )
            ) : scopedExamNotices.length === 0 ? (
              <div className="p-6">
                <EmptyState message="Chưa có lịch thi hoặc thông báo học vụ mới trong phạm vi lọc." />
              </div>
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {scopedExamNotices.slice(0, 5).map((item) => (
                  <li key={item.id} className="px-4 py-3 flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <Calendar className="w-4 h-4 mt-0.5 text-blue-700 dark:text-blue-400 shrink-0" aria-hidden="true" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {item.tieuDe}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                          {item.tenMH || item.maMH}
                          {item.lop ? ` · Lớp ${item.lop}` : ''}
                        </p>
                      </div>
                    </div>
                    <span className="text-[11px] font-mono tabular-nums text-blue-700 dark:text-blue-400 shrink-0 whitespace-nowrap">
                      {formatShortDateVi(item.ngayKiemTra || item.createdAt)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 flex items-center justify-between text-xs">
            <span className="text-slate-500 dark:text-slate-400">
              Hiển thị tối đa 5 mục ưu tiên cao nhất
            </span>
            <button
              type="button"
              onClick={() => onSwitchView?.(actionTab === 'ALERTS' ? 'retakes' : 'schedule')}
              className="inline-flex items-center gap-1 font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
            >
              <span>{actionTab === 'ALERTS' ? 'Mở duyệt thi lại' : 'Mở lịch đào tạo'}</span>
              <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </section>
      </div>

      {/* SECTION 4: STUDENTS REQUIRING ATTENTION (Compact Table, Strictly Max 5 Rows) */}
      <section
        id="admin-attention-students"
        aria-label="Sinh viên cần chú ý"
        className="bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden scroll-mt-4"
      >
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
              Sinh viên cần chú ý
            </h2>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              ({filteredAttentionStudents.length})
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            <input
              type="search"
              aria-label="Tìm nhanh sinh viên cần chú ý"
              value={attentionSearch}
              onChange={(e) => setAttentionSearch(e.target.value)}
              placeholder="Tìm mã SV, họ tên, lớp..."
              className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 w-full sm:w-52 focus:outline-none focus:border-blue-600"
            />
            <button
              type="button"
              onClick={() => onOpenClassDrilldown()}
              className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>Xem tất cả</span>
              <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {filteredAttentionStudents.length === 0 ? (
          <div className="p-6">
            <EmptyState message="Không có sinh viên thuộc diện cảnh báo trong phạm vi đang lọc." />
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800 font-semibold">
                  <tr>
                    <th className="py-2.5 px-4">Sinh viên</th>
                    <th className="py-2.5 px-4">Loại rủi ro</th>
                    <th className="py-2.5 px-4 text-right">GPA (Hệ 4)</th>
                    <th className="py-2.5 px-4 text-right">Chuyên cần</th>
                    <th className="py-2.5 px-4 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {filteredAttentionStudents.slice(0, 5).map((st) => (
                    <tr
                      key={st.maSV}
                      className="hover:bg-blue-50/40 dark:hover:bg-blue-950/20 transition-colors"
                    >
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {st.hoTen}
                        </div>
                        <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {st.maSV} · {st.lop}
                        </div>
                      </td>
                      <td className="py-2.5 px-4">
                        <span
                          className={`font-semibold ${
                            st.priority === 'CRITICAL'
                              ? 'text-rose-700 dark:text-rose-400'
                              : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {st.priority === 'CRITICAL' ? 'Khẩn cấp' : 'Cần chú ý'}
                        </span>
                        <span className="mx-1.5 text-slate-300 dark:text-slate-700">·</span>
                        <span className="text-slate-700 dark:text-slate-300">{st.riskType}</span>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold">
                        <span
                          className={
                            st.gpa4 !== null && st.gpa4 < 2.0
                              ? 'text-rose-700 dark:text-rose-400'
                              : 'text-slate-900 dark:text-slate-100'
                          }
                        >
                          {st.gpa4 !== null ? st.gpa4.toFixed(2) : '—'}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                        <span
                          className={
                            st.missedPeriods >= 9
                              ? 'font-bold text-rose-700 dark:text-rose-400'
                              : st.missedPeriods >= 6
                              ? 'font-semibold text-amber-700 dark:text-amber-400'
                              : 'text-slate-600 dark:text-slate-400'
                          }
                        >
                          {st.missedPeriods > 0 ? `Vắng ${st.missedPeriods} tiết` : 'Ổn định'}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-3">
                          {onOpenFullProfile && (
                            <button
                              type="button"
                              onClick={() => onOpenFullProfile(st.maSV)}
                              className="inline-flex items-center gap-1 font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Hồ sơ</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onOpenClassDrilldown(st.lop)}
                            className="inline-flex items-center gap-1 font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                          >
                            <Building className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Lớp</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {filteredAttentionStudents.length > 5 && (
              <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span className="font-mono tabular-nums">
                  Hiển thị 5 / {filteredAttentionStudents.length} sinh viên ưu tiên cao nhất
                </span>
                <button
                  type="button"
                  onClick={() => onOpenClassDrilldown()}
                  className="font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  Mở danh sách theo lớp →
                </button>
              </div>
            )}
          </>
        )}
      </section>

      {/* ADVANCED FILTER DRAWER */}
      {isDrawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-950/40"
          role="dialog"
          aria-modal="true"
          aria-label="Bộ lọc nâng cao tổng quan đào tạo"
        >
          <div
            className="flex-1"
            onClick={() => setIsDrawerOpen(false)}
            aria-hidden="true"
          />
          <aside className="w-full max-w-sm bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 h-full flex flex-col shadow-xl">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  Bộ lọc nâng cao
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setIsDrawerOpen(false)}
                aria-label="Đóng bộ lọc nâng cao"
                className="p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
              {/* Time Range */}
              <div className="space-y-2">
                <label className="block font-semibold text-slate-700 dark:text-slate-200">
                  Khoảng thời gian theo dõi
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  {TIME_PRESET_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setTimePreset(opt.value)}
                      className={`px-2.5 py-2 rounded-md border text-xs font-medium text-left transition-colors cursor-pointer ${
                        timePreset === opt.value
                          ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 font-semibold'
                          : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {timePreset === 'CUSTOM' && (
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">Từ ngày</label>
                      <input
                        type="date"
                        value={customStart}
                        onChange={(e) => setCustomStart(e.target.value)}
                        className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-xs font-mono text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">Đến ngày</label>
                      <input
                        type="date"
                        value={customEnd}
                        onChange={(e) => setCustomEnd(e.target.value)}
                        className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-xs font-mono text-slate-900 dark:text-slate-100"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Campus */}
              {availableCampuses.length > 0 && (
                <div className="space-y-1.5">
                  <label className="block font-semibold text-slate-700 dark:text-slate-200">
                    Cơ sở đào tạo
                  </label>
                  <select
                    value={filterCampus}
                    onChange={(e) => {
                      setFilterCampus(e.target.value);
                      setFilterFaculty('ALL');
                      setFilterClass('ALL');
                    }}
                    className="w-full px-2.5 py-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-xs text-slate-900 dark:text-slate-100"
                  >
                    <option value="ALL">Tất cả cơ sở</option>
                    {availableCampuses.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Subject */}
              <div className="space-y-1.5">
                <label className="block font-semibold text-slate-700 dark:text-slate-200">
                  Học phần cụ thể
                </label>
                <select
                  value={filterSubject}
                  onChange={(e) => setFilterSubject(e.target.value)}
                  className="w-full px-2.5 py-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-xs text-slate-900 dark:text-slate-100"
                >
                  <option value="ALL">Tất cả học phần</option>
                  {availableSubjects.map((sub) => (
                    <option key={sub.maMH} value={sub.maMH}>
                      {sub.maMH} · {sub.tenMH}
                    </option>
                  ))}
                </select>
              </div>

              {/* Conduct Month */}
              <div className="space-y-1.5">
                <label className="block font-semibold text-slate-700 dark:text-slate-200">
                  Tháng đánh giá rèn luyện
                </label>
                <select
                  value={filterMonth}
                  onChange={(e) => setFilterMonth(e.target.value)}
                  className="w-full px-2.5 py-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-xs font-mono text-slate-900 dark:text-slate-100"
                >
                  {availableMonths.map((m) => (
                    <option key={m} value={m}>
                      Tháng {m}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={handleResetFilters}
                className="px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              >
                Đặt lại mặc định
              </button>
              <button
                type="button"
                onClick={() => setIsDrawerOpen(false)}
                className="px-4 py-1.5 bg-blue-700 hover:bg-blue-800 text-white rounded-md text-xs font-semibold cursor-pointer"
              >
                Áp dụng
              </button>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
};
