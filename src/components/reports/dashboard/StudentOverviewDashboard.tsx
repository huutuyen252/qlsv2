import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Award,
  Bell,
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronRight,
  Clock,
  CreditCard,
  MapPin,
  TrendingUp,
} from 'lucide-react';
import {
  Diem,
  DiemDanh,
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
import { EmptyState } from '../../common';
import { DashboardKpiItem, DashboardKpiRow } from './DashboardKpiRow';
import {
  formatShortDateVi,
  formatThuLabel,
  getTodayThuCode,
} from './dashboardTypes';

interface StudentOverviewDashboardProps {
  studentCode: string;
  studentObj: SinhVien | null;
  activeSemester: string;
  grades: Diem[];
  schedule: ThoiKhoaBieu[];
  subjects: MonHoc[];
  trainingPoints: RenLuyen[];
  retakes: ThiLaiHocLai[];
  attendanceList: DiemDanh[];
  examNotices: ThongBaoKiemTra[];
  lastUpdatedLabel: string;
  onSwitchView?: (view: string) => void;
}

type ScheduleTab = 'TODAY' | 'WEEK';
type AttentionTab = 'ALL' | 'EXAMS' | 'NOTICES' | 'PAYMENTS';

interface NormalizedScheduleSlot {
  thu: number;
  tietBatDau: number;
  soTiet: number;
  phong: string;
  coSo: string;
}

interface AttentionEntry {
  id: string;
  group: 'EXAMS' | 'REMINDERS' | 'NOTICES' | 'PAYMENTS';
  tone: 'info' | 'warning' | 'good';
  title: string;
  meta: string;
  dateLabel?: string;
  actionLabel: string;
  targetView: string;
}

function getExamTypeLabel(loai: ThongBaoKiemTra['loai']): string {
  switch (loai) {
    case '15_PHUT':
      return 'Kiểm tra 15 phút';
    case 'GIUA_KY':
      return 'Thi giữa kỳ';
    case 'CUOI_KY':
      return 'Thi cuối kỳ';
    default:
      return 'Thông báo học phần';
  }
}

function toFiniteNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? n : null;
}

function parseScheduleSlots(sch: ThoiKhoaBieu): NormalizedScheduleSlot[] {
  let rawSlots: unknown = sch?.lichHoc;
  if (typeof rawSlots === 'string') {
    try {
      rawSlots = JSON.parse(rawSlots);
    } catch {
      rawSlots = [];
    }
  }
  if (Array.isArray(rawSlots) && rawSlots.length > 0) {
    return rawSlots
      .filter((slot): slot is Record<string, unknown> => Boolean(slot && typeof slot === 'object'))
      .map((slot) => ({
        thu: toFiniteNumber(slot.thu) ?? 2,
        tietBatDau: toFiniteNumber(slot.tietBatDau) ?? 1,
        soTiet: toFiniteNumber(slot.soTiet) ?? 3,
        phong:
          typeof slot.phong === 'string' && slot.phong.trim()
            ? slot.phong
            : sch.phongHoc || 'Chưa xếp phòng',
        coSo: typeof slot.coSo === 'string' ? slot.coSo : '',
      }));
  }
  const fallbackThu = toFiniteNumber(sch?.thu);
  if (fallbackThu !== null) {
    return [
      {
        thu: fallbackThu,
        tietBatDau: toFiniteNumber(sch?.tietBatDau) ?? 1,
        soTiet: toFiniteNumber(sch?.soTiet) ?? 3,
        phong: sch?.phongHoc || 'Chưa xếp phòng',
        coSo: '',
      },
    ];
  }
  return [];
}

export const StudentOverviewDashboard: React.FC<StudentOverviewDashboardProps> = ({
  studentCode,
  studentObj,
  activeSemester,
  grades,
  schedule,
  subjects,
  trainingPoints,
  retakes,
  attendanceList,
  examNotices,
  lastUpdatedLabel,
  onSwitchView,
}) => {
  const [scheduleTab, setScheduleTab] = useState<ScheduleTab>('TODAY');
  const [attentionTab, setAttentionTab] = useState<AttentionTab>('ALL');

  const myCode = (studentCode || '').trim().toLowerCase();
  const myClass = (studentObj?.lop || '').trim().toLowerCase();
  const safeActiveSemester = String(activeSemester || '');
  const semSep = safeActiveSemester.indexOf('-');
  const currentActiveSemester = semSep >= 0 ? safeActiveSemester.slice(0, semSep) : safeActiveSemester;
  const todayThuCode = getTodayThuCode();

  // Strictly personal student records ONLY
  const mySchedule = useMemo(() => {
    if (!myCode) return [];
    return (schedule || []).filter((sch) => {
      const matchStu = Boolean(sch?.maSV && String(sch.maSV).trim().toLowerCase() === myCode);
      const matchCls = Boolean(sch?.lop && myClass && String(sch.lop).trim().toLowerCase() === myClass);
      const schHk = sch?.hocKy ? String(sch.hocKy) : '';
      const matchHk =
        !schHk ||
        !currentActiveSemester ||
        schHk === currentActiveSemester ||
        schHk.includes(currentActiveSemester);
      return (matchStu || matchCls) && matchHk;
    });
  }, [schedule, myCode, myClass, currentActiveSemester]);

  const myScheduleSessions = useMemo(() => {
    const list: Array<{
      id: string;
      maMH: string;
      tenMH: string;
      giangVien: string;
      thu: number;
      tietBatDau: number;
      soTiet: number;
      phong: string;
      coSo: string;
      isToday: boolean;
    }> = [];

    mySchedule.forEach((sch, schIdx) => {
      const slots = parseScheduleSlots(sch);
      slots.forEach((slot, idx) => {
        list.push({
          id: `${sch.id || sch.maMH || schIdx}-${idx}`,
          maMH: sch.maMH || '',
          tenMH: sch.tenMH || sch.maMH || 'Học phần',
          giangVien: sch.giangVien || 'Khoa phân công',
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
  }, [mySchedule, todayThuCode]);

  const todaySessions = useMemo(
    () => myScheduleSessions.filter((s) => s.isToday),
    [myScheduleSessions]
  );

  const myGrades = useMemo(() => {
    if (!myCode) return [];
    return grades.filter((g) => (g.maSV || '').toLowerCase() === myCode);
  }, [grades, myCode]);

  const myActiveSemesterGrades = useMemo(() => {
    return myGrades.filter((g) => {
      if (!currentActiveSemester || !g.hocKy) return true;
      return g.hocKy === currentActiveSemester || g.hocKy.includes(currentActiveSemester);
    });
  }, [myGrades, currentActiveSemester]);

  const myAttendance = useMemo(() => {
    if (!myCode) return [];
    return attendanceList.filter((a) => (a.maSV || '').toLowerCase() === myCode);
  }, [attendanceList, myCode]);

  // Combined Current Semester Courses
  const myCourses = useMemo(() => {
    const map = new Map<
      string,
      {
        maMH: string;
        tenMH: string;
        soTinChi: number;
        phong: string;
        diem?: Diem;
        score4: number | null;
        missedPeriods: number;
        totalPeriods: number;
      }
    >();

    mySchedule.forEach((sch) => {
      if (!sch.maMH || map.has(sch.maMH)) return;
      const credits = toFiniteNumber(sch.soTinChi) ?? 3;
      const safeCredits = credits > 0 ? credits : 3;
      const firstSlot = parseScheduleSlots(sch)[0];
      map.set(sch.maMH, {
        maMH: sch.maMH,
        tenMH: sch.tenMH || sch.maMH,
        soTinChi: safeCredits,
        phong: firstSlot?.phong || sch.phongHoc || 'Chưa xếp phòng',
        score4: null,
        missedPeriods: 0,
        totalPeriods: safeCredits * 15,
      });
    });

    (subjects || []).forEach((sub) => {
      const subLop = sub?.lop ? String(sub.lop).trim().toLowerCase() : '';
      const matchCls = !subLop || subLop === 'all' || (Boolean(myClass) && subLop === myClass);
      const matchHk = !sub?.hocKy || !currentActiveSemester || sub.hocKy === currentActiveSemester;
      if (matchCls && matchHk && sub.maMH && !map.has(sub.maMH)) {
        const credits = toFiniteNumber(sub.soTinChi) ?? 3;
        const safeCredits = credits > 0 ? credits : 3;
        map.set(sub.maMH, {
          maMH: sub.maMH,
          tenMH: sub.tenMH || sub.maMH,
          soTinChi: safeCredits,
          phong: 'Chưa xếp phòng',
          score4: null,
          missedPeriods: 0,
          totalPeriods: safeCredits * 15,
        });
      }
    });

    myActiveSemesterGrades.forEach((g) => {
      if (!g?.maMH) return;
      const credits = toFiniteNumber(g.soTinChi) ?? 3;
      const safeCredits = credits > 0 ? credits : 3;
      const num4 = toFiniteNumber(g.diemThang4);
      const num10 = toFiniteNumber(g.diemTongKet10);
      const s4 = num4 !== null ? num4 : num10 !== null ? convertGradeScale(num10).thang4 : null;
      const existing = map.get(g.maMH);
      if (existing) {
        existing.diem = g;
        existing.score4 = s4;
        if (g.tenMH) existing.tenMH = g.tenMH;
        if (toFiniteNumber(g.soTinChi)) {
          existing.soTinChi = safeCredits;
          existing.totalPeriods = safeCredits * 15;
        }
      } else {
        map.set(g.maMH, {
          maMH: g.maMH,
          tenMH: g.tenMH || g.maMH,
          soTinChi: safeCredits,
          phong: 'Chưa xếp phòng',
          diem: g,
          score4: s4,
          missedPeriods: 0,
          totalPeriods: safeCredits * 15,
        });
      }
    });

    map.forEach((course, maMH) => {
      course.missedPeriods = myAttendance
        .filter((a) => a.maMH === maMH)
        .reduce((sum, a) => sum + (toFiniteNumber(a.soTietNghi) ?? 0), 0);
    });

    return Array.from(map.values());
  }, [mySchedule, subjects, myClass, currentActiveSemester, myActiveSemesterGrades, myAttendance]);

  const mySubjectSet = useMemo(() => new Set(myCourses.map((c) => c.maMH)), [myCourses]);

  // Academic Summary + Attendance Rate
  const academicSummary = useMemo(() => {
    const graded = myCourses.filter((c) => c.score4 !== null && c.diem);
    const totalCredits = myCourses.reduce((s, c) => s + c.soTinChi, 0);
    const totalPeriods = myCourses.reduce((s, c) => s + c.totalPeriods, 0);
    const totalMissed = myAttendance.reduce((s, a) => s + (toFiniteNumber(a.soTietNghi) ?? 0), 0);
    const attendancePct =
      totalPeriods > 0
        ? Math.max(0, Math.min(100, Math.round(((totalPeriods - totalMissed) / totalPeriods) * 1000) / 10))
        : totalMissed === 0
        ? 100
        : 0;

    let w4 = 0;
    let w10 = 0;
    let gradedCredits = 0;
    let passedCredits = 0;
    const failedCourses: typeof myCourses = [];

    graded.forEach((c) => {
      const s4 = toFiniteNumber(c.score4) ?? 0;
      const s10 = toFiniteNumber(c.diem?.diemTongKet10) ?? 0;
      w4 += s4 * c.soTinChi;
      w10 += s10 * c.soTinChi;
      gradedCredits += c.soTinChi;
      if (s4 >= 1.0 && c.diem?.trangThai !== 'FAILED') passedCredits += c.soTinChi;
      else failedCourses.push(c);
    });

    const gpa4 = gradedCredits > 0 ? Math.round((w4 / gradedCredits) * 100) / 100 : null;
    const gpa10 = gradedCredits > 0 ? Math.round((w10 / gradedCredits) * 100) / 100 : null;

    return {
      hasGrades: graded.length > 0,
      gpa4,
      gpa10,
      standing: gpa4 !== null ? getAcademicClassification(gpa4, gradedCredits) : 'Đang học',
      passedCredits,
      totalCredits,
      creditPct: totalCredits > 0 ? Math.round((passedCredits / totalCredits) * 100) : 0,
      failedCourses,
      totalMissed,
      attendancePct,
    };
  }, [myCourses, myAttendance]);

  // Analytics 1: GPA Trend by Semester (from student's own grades)
  const gpaTrend = useMemo(() => {
    const bySem = new Map<string, { w4: number; credits: number }>();
    myGrades.forEach((g) => {
      const sem = (g.hocKy || currentActiveSemester || 'HK hiện tại').trim();
      const num4 = toFiniteNumber(g.diemThang4);
      const num10 = toFiniteNumber(g.diemTongKet10);
      const s4 = num4 !== null ? num4 : num10 !== null ? convertGradeScale(num10).thang4 : null;
      if (s4 === null) return;
      const credits = toFiniteNumber(g.soTinChi) ?? 3;
      const safeCredits = credits > 0 ? credits : 3;
      const curr = bySem.get(sem) || { w4: 0, credits: 0 };
      curr.w4 += s4 * safeCredits;
      curr.credits += safeCredits;
      bySem.set(sem, curr);
    });

    return Array.from(bySem.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-5)
      .map(([label, v]) => ({
        label,
        gpa: v.credits > 0 ? Math.round((v.w4 / v.credits) * 100) / 100 : 0,
      }));
  }, [myGrades, currentActiveSemester]);

  // Analytics 3: Conduct Trend (from student's own training points)
  const myTraining = useMemo(() => {
    if (!myCode) return { current: null as RenLuyen | null, trend: [] as Array<{ label: string; score: number }> };
    const list = trainingPoints
      .filter((r) => r.maSV && r.maSV.toLowerCase() === myCode)
      .sort((a, b) => (a.nam || 0) - (b.nam || 0) || (a.thang || 0) - (b.thang || 0));

    const current = list.length > 0 ? list[list.length - 1] : null;
    const trend = list.slice(-6).map((r) => ({
      label: `T${r.thang}`,
      score: toFiniteNumber(r.diemRL) ?? 0,
    }));
    return { current, trend };
  }, [trainingPoints, myCode]);

  // Personal Exams, Notifications, Retakes/Payments
  const myNotices = useMemo(() => {
    return examNotices
      .filter((n) => {
        const matchSub = mySubjectSet.size === 0 || mySubjectSet.has(n.maMH);
        const matchCls = !n.lop || !myClass || n.lop.toLowerCase() === myClass;
        return matchSub && matchCls;
      })
      .sort((a, b) => (a.ngayKiemTra || a.createdAt || '').localeCompare(b.ngayKiemTra || b.createdAt || ''));
  }, [examNotices, mySubjectSet, myClass]);

  const myExams = useMemo(
    () =>
      myNotices
        .filter((n) => n.loai !== 'THONG_BAO')
        .map((ex) => {
          const courseMatch = myCourses.find((c) => c.maMH === ex.maMH);
          return { ...ex, phong: courseMatch?.phong || 'Xem lịch khoa' };
        }),
    [myNotices, myCourses]
  );

  const myAnnouncements = useMemo(
    () => myNotices.filter((n) => n.loai === 'THONG_BAO'),
    [myNotices]
  );

  const myRetakes = useMemo(() => {
    if (!myCode) return [];
    return retakes.filter((r) => r.maSV && r.maSV.toLowerCase() === myCode);
  }, [retakes, myCode]);

  const totalRetakeFee = useMemo(
    () => myRetakes.reduce((sum, r) => sum + (toFiniteNumber(r.phiDiem) ?? 0), 0),
    [myRetakes]
  );

  // Attention Center Unified Items
  const attentionItems = useMemo<AttentionEntry[]>(() => {
    const items: AttentionEntry[] = [];

    // 1. Upcoming Exams
    myExams.forEach((ex) => {
      items.push({
        id: `exam-${ex.id}`,
        group: 'EXAMS',
        tone: 'info',
        title: `${getExamTypeLabel(ex.loai)}: ${ex.tenMH || ex.maMH}`,
        meta: `Phòng ${ex.phong} · ${ex.tieuDe}`,
        dateLabel: ex.ngayKiemTra ? formatShortDateVi(ex.ngayKiemTra) : undefined,
        actionLabel: 'Lịch thi',
        targetView: 'schedule',
      });
    });

    // 2. Academic / Attendance Reminders (supportive phrasing to reduce anxiety)
    academicSummary.failedCourses.forEach((c) => {
      items.push({
        id: `rem-fail-${c.maMH}`,
        group: 'REMINDERS',
        tone: 'warning',
        title: `Cần cải thiện học phần ${c.tenMH}`,
        meta: `Điểm Hệ 4: ${c.score4?.toFixed(1) ?? '0.0'} · Theo dõi kế hoạch thi lại`,
        actionLabel: 'Thi lại',
        targetView: 'retakes',
      });
    });

    myCourses
      .filter((c) => c.missedPeriods >= 6)
      .forEach((c) => {
        items.push({
          id: `rem-att-${c.maMH}`,
          group: 'REMINDERS',
          tone: 'warning',
          title: `Chú ý chuyên cần môn ${c.tenMH}`,
          meta: `Đã vắng ${c.missedPeriods}/${c.totalPeriods} tiết · Duy trì đi học đầy đủ`,
          actionLabel: 'Điểm danh',
          targetView: 'attendance',
        });
      });

    // 3. Payments / Retake Fees
    myRetakes.forEach((r) => {
      const fee = toFiniteNumber(r.phiDiem) ?? 0;
      items.push({
        id: `pay-${r.id}`,
        group: 'PAYMENTS',
        tone: r.trangThai === 'CHO_DUYET' ? 'warning' : 'info',
        title: `${r.loaiDangKy === 'THI_LAI' ? 'Thi lại' : 'Học lại'}: ${r.tenMH || r.maMH}`,
        meta: `Lệ phí ${fee.toLocaleString('vi-VN')} đ · ${
          r.trangThai === 'CHO_DUYET'
            ? 'Đang chờ duyệt'
            : r.trangThai === 'DA_DUYET'
            ? 'Đã duyệt'
            : 'Đã cập nhật'
        }`,
        actionLabel: 'Chi tiết',
        targetView: 'retakes',
      });
    });

    // 4. General Notifications
    myAnnouncements.forEach((n) => {
      items.push({
        id: `notice-${n.id}`,
        group: 'NOTICES',
        tone: 'info',
        title: n.tieuDe,
        meta: n.tenMH || n.maMH || 'Thông báo đào tạo',
        dateLabel: formatShortDateVi(n.ngayKiemTra || n.createdAt),
        actionLabel: 'Xem',
        targetView: 'schedule',
      });
    });

    return items;
  }, [myExams, academicSummary.failedCourses, myCourses, myRetakes, myAnnouncements]);

  const filteredAttentionItems = useMemo(() => {
    if (attentionTab === 'ALL') return attentionItems;
    if (attentionTab === 'EXAMS') return attentionItems.filter((i) => i.group === 'EXAMS');
    if (attentionTab === 'NOTICES')
      return attentionItems.filter((i) => i.group === 'NOTICES' || i.group === 'REMINDERS');
    return attentionItems.filter((i) => i.group === 'PAYMENTS');
  }, [attentionItems, attentionTab]);

  const currentRlScore = toFiniteNumber(myTraining.current?.diemRL);
  const highAbsenceCount = myCourses.filter((c) => c.missedPeriods >= 6).length;

  // STRICTLY 4 KPI CARDS ONLY
  const kpiItems: DashboardKpiItem[] = [
    {
      id: 'stu-kpi-today',
      label: `Lịch học hôm nay (${formatThuLabel(todayThuCode)})`,
      value: todaySessions.length,
      unit: 'buổi',
      context:
        todaySessions.length > 0
          ? `${todaySessions.reduce((s, x) => s + x.soTiet, 0)} tiết · Bắt đầu tiết ${todaySessions[0].tietBatDau}`
          : 'Không có tiết học trên lớp hôm nay',
      statusLabel:
        myExams.length > 0 ? `${myExams.length} lịch kiểm tra sắp tới` : 'Lịch học nhẹ nhàng',
      statusTone: myExams.length > 0 ? 'info' : 'good',
      actionHint: 'TKB',
      onClick: () => onSwitchView?.('schedule'),
    },
    {
      id: 'stu-kpi-gpa',
      label: 'GPA học kỳ (Hệ 4)',
      value: academicSummary.gpa4 !== null ? academicSummary.gpa4.toFixed(2) : 'Chưa có',
      unit: academicSummary.gpa4 !== null ? '/ 4.00' : undefined,
      context: academicSummary.hasGrades
        ? `Hệ 10: ${academicSummary.gpa10?.toFixed(2) ?? '—'} · ${academicSummary.passedCredits}/${academicSummary.totalCredits} TC đạt`
        : `${myCourses.length} học phần đang theo học`,
      statusLabel:
        academicSummary.failedCourses.length > 0
          ? `${academicSummary.failedCourses.length} môn cần cải thiện`
          : `Học lực: ${academicSummary.standing}`,
      statusTone:
        academicSummary.failedCourses.length > 0
          ? 'warning'
          : academicSummary.hasGrades
          ? 'good'
          : 'neutral',
      actionHint: 'Bảng điểm',
      onClick: () => onSwitchView?.('grades'),
    },
    {
      id: 'stu-kpi-attendance',
      label: 'Chuyên cần',
      value: `${academicSummary.attendancePct}%`,
      context:
        academicSummary.totalMissed > 0
          ? `Đã vắng ${academicSummary.totalMissed} tiết trong học kỳ`
          : 'Đi học đầy đủ, chưa vắng tiết nào',
      statusLabel:
        highAbsenceCount > 0
          ? `${highAbsenceCount} môn cần chú ý đi học đủ`
          : 'Chuyên cần rất tốt',
      statusTone: highAbsenceCount > 0 ? 'warning' : 'good',
      actionHint: 'Điểm danh',
      onClick: () => onSwitchView?.('attendance'),
    },
    {
      id: 'stu-kpi-conduct',
      label: 'Điểm rèn luyện',
      value: currentRlScore !== null ? currentRlScore : 'Chưa có',
      unit: currentRlScore !== null ? '/ 100' : undefined,
      context: myTraining.current
        ? `Tháng ${myTraining.current.thang}/${myTraining.current.nam || new Date().getFullYear()}`
        : 'Chưa có kỳ đánh giá mới',
      statusLabel:
        currentRlScore !== null ? getTrainingClassification(currentRlScore) : 'Chờ cập nhật',
      statusTone:
        currentRlScore === null
          ? 'neutral'
          : currentRlScore >= 80
          ? 'good'
          : currentRlScore >= 50
          ? 'info'
          : 'warning',
      actionHint: 'Chi tiết',
      onClick: () => onSwitchView?.('training'),
    },
  ];

  const visibleSchedule = scheduleTab === 'TODAY' ? todaySessions : myScheduleSessions;

  return (
    <div className="space-y-5">
      {/* CALM PERSONAL CONTEXT LINE (Zero Admin Filters) */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
        <div>
          Xin chào{' '}
          <strong className="text-slate-900 dark:text-slate-100">
            {studentObj?.hoTen || studentCode || 'Sinh viên'}
          </strong>
          {studentObj?.lop && (
            <>
              <span className="mx-1.5 text-slate-300 dark:text-slate-700">·</span>
              <span className="font-mono">Lớp {studentObj.lop}</span>
            </>
          )}
          {studentCode && (
            <>
              <span className="mx-1.5 text-slate-300 dark:text-slate-700">·</span>
              <span className="font-mono">{studentCode}</span>
            </>
          )}
        </div>
        <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
          {safeActiveSemester} · Cập nhật {lastUpdatedLabel}
        </span>
      </div>

      {/* 4 KPI CARDS ONLY */}
      <DashboardKpiRow items={kpiItems} />

      {/* MAIN AREA: 7:5 LAYOUT (Schedule Timeline + Attention Center) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* LEFT (7 cols): Schedule Timeline (Today | This Week) */}
        <section
          aria-label="Lịch học của tôi"
          className="xl:col-span-7 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800 flex flex-col justify-between overflow-hidden"
        >
          <div>
            <div className="px-4 pt-3.5 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <div className="flex items-center gap-2">
                  <Clock className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" aria-hidden="true" />
                  <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    Lịch học của tôi
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => onSwitchView?.('schedule')}
                  className="text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
                >
                  Xem TKB đầy đủ
                </button>
              </div>

              <div role="tablist" aria-label="Chọn phạm vi lịch học" className="flex items-center gap-4 -mb-px">
                <button
                  type="button"
                  role="tab"
                  aria-selected={scheduleTab === 'TODAY'}
                  onClick={() => setScheduleTab('TODAY')}
                  className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                    scheduleTab === 'TODAY'
                      ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                      : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Hôm nay · {formatThuLabel(todayThuCode)} ({todaySessions.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={scheduleTab === 'WEEK'}
                  onClick={() => setScheduleTab('WEEK')}
                  className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                    scheduleTab === 'WEEK'
                      ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                      : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Tuần này ({myScheduleSessions.length})
                </button>
              </div>
            </div>

            <div className="p-4">
              {visibleSchedule.length === 0 ? (
                <div className="py-4 text-center space-y-2">
                  <EmptyState
                    message={
                      scheduleTab === 'TODAY'
                        ? `Hôm nay (${formatThuLabel(todayThuCode)}) bạn không có tiết học trên lớp.`
                        : 'Chưa có lịch học nào được cập nhật cho học kỳ hiện tại.'
                    }
                  />
                  {scheduleTab === 'TODAY' && myScheduleSessions.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setScheduleTab('WEEK')}
                      className="text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      Xem lịch học trong tuần ({myScheduleSessions.length} buổi) →
                    </button>
                  )}
                </div>
              ) : (
                <ol className="relative space-y-0">
                  {visibleSchedule.slice(0, 6).map((ses, idx) => {
                    const isLast = idx === Math.min(visibleSchedule.length, 6) - 1;
                    return (
                      <li key={ses.id} className="flex gap-3.5">
                        <div className="w-24 shrink-0 text-right pt-0.5">
                          <div className="text-xs font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100">
                            Tiết {ses.tietBatDau}–{ses.tietBatDau + ses.soTiet - 1}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                            {scheduleTab === 'WEEK' ? formatThuLabel(ses.thu) : `${ses.soTiet} tiết`}
                          </div>
                        </div>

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

                        <div className={`flex-1 min-w-0 ${isLast ? 'pb-1' : 'pb-4'}`}>
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                                {ses.tenMH}{' '}
                                <span className="font-mono font-normal text-slate-500 dark:text-slate-400">
                                  ({ses.maMH})
                                </span>
                              </div>
                              <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2">
                                <span className="inline-flex items-center gap-1">
                                  <MapPin className="w-3 h-3" aria-hidden="true" />
                                  {ses.phong}
                                  {ses.coSo ? ` (${ses.coSo})` : ''}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span>GV: {ses.giangVien}</span>
                              </div>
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

        {/* RIGHT (5 cols): Attention Center (Upcoming Exams, Reminders, Notifications, Payments) */}
        <section
          aria-label="Cần chú ý và nhắc việc"
          className="xl:col-span-5 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800 flex flex-col justify-between overflow-hidden"
        >
          <div>
            <div className="px-4 pt-3.5 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  Cần chú ý & Nhắc việc
                </h2>
                <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {totalRetakeFee > 0
                    ? `Lệ phí: ${totalRetakeFee.toLocaleString('vi-VN')} đ`
                    : 'Không nợ lệ phí'}
                </span>
              </div>

              <div role="tablist" aria-label="Nhóm nhắc việc sinh viên" className="flex items-center gap-4 -mb-px overflow-x-auto">
                {(
                  [
                    { id: 'ALL', label: `Tất cả (${attentionItems.length})` },
                    { id: 'EXAMS', label: `Lịch thi (${myExams.length})` },
                    { id: 'NOTICES', label: 'Thông báo' },
                    { id: 'PAYMENTS', label: `Lệ phí (${myRetakes.length})` },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={attentionTab === t.id}
                    onClick={() => setAttentionTab(t.id)}
                    className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                      attentionTab === t.id
                        ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                        : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredAttentionItems.length === 0 ? (
              <div className="p-6 text-center space-y-2">
                <CheckCircle2 className="w-6 h-6 text-emerald-600 dark:text-emerald-400 mx-auto" aria-hidden="true" />
                <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  {attentionTab === 'PAYMENTS'
                    ? 'Tuyệt vời! Bạn không có lệ phí thi lại hay học lại phát sinh.'
                    : attentionTab === 'EXAMS'
                    ? 'Chưa có lịch thi hoặc bài kiểm tra sắp tới.'
                    : 'Mọi thứ đều ổn định! Hiện không có việc gấp cần xử lý.'}
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredAttentionItems.slice(0, 5).map((item) => {
                  const Icon =
                    item.group === 'EXAMS'
                      ? Calendar
                      : item.group === 'PAYMENTS'
                      ? CreditCard
                      : item.group === 'REMINDERS'
                      ? AlertTriangle
                      : Bell;
                  const iconColor =
                    item.tone === 'warning'
                      ? 'text-amber-600 dark:text-amber-400'
                      : item.tone === 'good'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-blue-700 dark:text-blue-400';

                  return (
                    <li key={item.id} className="px-4 py-3 flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${iconColor}`} aria-hidden="true" />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                            {item.title}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                            {item.dateLabel && (
                              <>
                                <span className="font-mono tabular-nums text-blue-700 dark:text-blue-400 font-medium">
                                  {item.dateLabel}
                                </span>
                                <span className="mx-1.5 text-slate-300 dark:text-slate-700">·</span>
                              </>
                            )}
                            <span>{item.meta}</span>
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onSwitchView?.(item.targetView)}
                        className="text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline shrink-0 cursor-pointer whitespace-nowrap"
                      >
                        {item.actionLabel}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
      </div>

      {/* PERSONAL PROGRESS ANALYTICS (Single Clean 3-Column Strip: GPA Trend · Credits Earned · Conduct Trend) */}
      <section
        aria-label="Tiến độ học tập và rèn luyện cá nhân"
        className="bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800"
      >
        {/* 1. GPA Trend */}
        <div className="p-4 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5">
              <TrendingUp className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" aria-hidden="true" />
              <span>Xu hướng GPA (Hệ 4)</span>
            </span>
            <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100">
              {academicSummary.gpa4 !== null ? academicSummary.gpa4.toFixed(2) : '—'}
            </span>
          </div>

          {gpaTrend.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 pt-2">
              Biểu đồ xu hướng sẽ hiển thị khi có điểm tổng kết học kỳ.
            </p>
          ) : (
            <div className="flex items-end gap-2.5 h-16 pt-1">
              {gpaTrend.map((pt) => (
                <div key={pt.label} className="flex-1 flex flex-col items-center gap-1 h-full justify-end">
                  <span className="text-[10px] font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-300">
                    {pt.gpa.toFixed(2)}
                  </span>
                  <div className="w-full max-w-[32px] bg-slate-100 dark:bg-slate-800 rounded-t h-9 flex items-end overflow-hidden">
                    <div
                      className="w-full bg-blue-700 dark:bg-blue-500 rounded-t"
                      style={{ height: `${Math.min(100, Math.max(12, (pt.gpa / 4) * 100))}%` }}
                    />
                  </div>
                  <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate max-w-full">
                    {pt.label}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 2. Credits Earned */}
        <div className="p-4 space-y-2.5 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5">
              <BookOpen className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              <span>Tín chỉ tích lũy học kỳ</span>
            </span>
            <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100">
              {academicSummary.passedCredits}/{academicSummary.totalCredits} TC
            </span>
          </div>

          <div className="space-y-2">
            <div className="w-full h-2.5 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full rounded bg-emerald-600 transition-all"
                style={{ width: `${Math.min(100, academicSummary.creditPct)}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              <span>Hoàn thành {academicSummary.creditPct}% tín chỉ đăng ký</span>
              <span>{myCourses.length} học phần</span>
            </div>
          </div>
        </div>

        {/* 3. Conduct Trend */}
        <div className="p-4 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5">
              <Award className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" aria-hidden="true" />
              <span>Xu hướng rèn luyện</span>
            </span>
            <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100">
              {currentRlScore !== null ? `${currentRlScore}/100` : '—'}
            </span>
          </div>

          {myTraining.trend.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 pt-2">
              Xu hướng điểm rèn luyện theo tháng sẽ cập nhật khi có phiếu đánh giá.
            </p>
          ) : (
            <div className="flex items-end gap-2 h-16 pt-1">
              {myTraining.trend.map((pt) => (
                <div key={pt.label} className="flex-1 flex flex-col items-center gap-1 h-full justify-end">
                  <span className="text-[10px] font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-300">
                    {pt.score}
                  </span>
                  <div className="w-full max-w-[28px] bg-slate-100 dark:bg-slate-800 rounded-t h-9 flex items-end overflow-hidden">
                    <div
                      className={`w-full rounded-t ${
                        pt.score >= 80
                          ? 'bg-emerald-600'
                          : pt.score >= 50
                          ? 'bg-blue-600'
                          : 'bg-amber-500'
                      }`}
                      style={{ height: `${Math.min(100, Math.max(10, pt.score))}%` }}
                    />
                  </div>
                  <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                    {pt.label}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* BOTTOM: CURRENT SEMESTER RESULTS (Strictly Maximum 6 Rows Visible) */}
      <section
        aria-label="Kết quả học kỳ hiện tại"
        className="bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <BookOpen className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" aria-hidden="true" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
              Kết quả học kỳ hiện tại ({myCourses.length} học phần)
            </h2>
          </div>
          <button
            type="button"
            onClick={() => onSwitchView?.('grades')}
            className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
          >
            <span>Bảng điểm chi tiết</span>
            <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>

        {myCourses.length === 0 ? (
          <div className="p-6">
            <EmptyState message="Chưa có học phần nào được ghi nhận trong học kỳ hiện tại." />
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800 font-semibold">
                  <tr>
                    <th className="py-2.5 px-4">Học phần</th>
                    <th className="py-2.5 px-4 text-right">TC</th>
                    <th className="py-2.5 px-4 text-right">Hệ 10</th>
                    <th className="py-2.5 px-4 text-right">Hệ 4</th>
                    <th className="py-2.5 px-4 text-right">Chuyên cần</th>
                    <th className="py-2.5 px-4 text-right">Trạng thái</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {myCourses.slice(0, 6).map((c) => {
                    const safe10 = toFiniteNumber(c.diem?.diemTongKet10);
                    const safe4 = toFiniteNumber(c.score4);
                    return (
                      <tr key={c.maMH} className="hover:bg-blue-50/40 dark:hover:bg-blue-950/20">
                        <td className="py-2.5 px-4">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            {c.tenMH}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                            {c.maMH}
                          </div>
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums">{c.soTinChi}</td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                          {safe10 !== null ? safe10.toFixed(1) : '—'}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold">
                          {safe4 !== null ? safe4.toFixed(1) : '—'}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                          <span
                            className={
                              c.missedPeriods >= 6
                                ? 'font-semibold text-amber-700 dark:text-amber-400'
                                : 'text-slate-600 dark:text-slate-400'
                            }
                          >
                            {c.missedPeriods > 0 ? `Vắng ${c.missedPeriods} tiết` : 'Đầy đủ'}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          {!c.diem ? (
                            <span className="text-slate-500 dark:text-slate-400">Đang học</span>
                          ) : (safe4 ?? 0) >= 1.0 && c.diem.trangThai !== 'FAILED' ? (
                            <span className="text-emerald-700 dark:text-emerald-400 font-semibold">Đạt</span>
                          ) : (
                            <span className="text-amber-700 dark:text-amber-400 font-semibold">Cần cải thiện</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {myCourses.length > 6 && (
              <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span className="font-mono tabular-nums">
                  Hiển thị 6 / {myCourses.length} học phần học kỳ này
                </span>
                <button
                  type="button"
                  onClick={() => onSwitchView?.('grades')}
                  className="font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  Xem toàn bộ bảng điểm →
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
};
