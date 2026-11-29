import React, { useState, useEffect, useMemo, useId, useCallback } from 'react';
import {
  exportSchoolExcelReport,
  formatViDateShort,
  SchoolExcelColumn,
} from '../../utils/excelReportBuilder';
import {
  AttendanceRecordView,
  AttendanceSessionView,
  AttendanceStatus,
  BulkAttendanceItemInput,
  CourseSectionView,
  EnrollmentView,
  SectionAttendanceSummaryReport,
  SinhVien,
  ThoiKhoaBieu,
  UserRole,
} from '../../types';
import { apiService } from '../../services/apiService';
import {
  clampSessionPeriodsCount,
  DEFAULT_ATTENDANCE_EXCUSE_REASON,
  projectAttendanceRecordsToDiemDanhList,
  resolveCourseSectionsForContext,
} from '../../utils/attendanceProjection';
import {
  X,
  UserCheck,
  Clock,
  Trash2,
  Users,
  FileSpreadsheet,
  Lock,
  Unlock,
  CheckCheck,
  RefreshCw,
} from 'lucide-react';
import {
  ConfirmDialog,
  DataToolbar,
  EmptyState,
  ErrorBanner,
  FilteredEmptyState,
  StatusBadge,
} from '../common';

export interface AttendanceModalContext {
  maMH: string;
  tenMH: string;
  lop?: string;
  hocKy?: string;
  namHoc?: string;
  ngay: string;
  displayDate?: string;
  soTiet: number;
  soTinChi?: number;
}

interface AttendanceModalProps {
  isOpen: boolean;
  onClose: () => void;
  attendanceRecords: AttendanceRecordView[];
  courseSections: CourseSectionView[];
  schedule: ThoiKhoaBieu[];
  students: SinhVien[];
  userRole?: UserRole;
  currentUserFullName?: string;
  onAttendanceMutated: () => Promise<void> | void;
  attendanceContext?: AttendanceModalContext | null;
}

export const AttendanceModal: React.FC<AttendanceModalProps> = ({
  isOpen,
  onClose,
  attendanceRecords,
  courseSections,
  schedule,
  students,
  userRole = 'LECTURER',
  currentUserFullName = '',
  onAttendanceMutated,
  attendanceContext = null,
}) => {
  const titleId = useId();
  const [activeTab, setActiveTab] = useState<'SUMMARY' | 'RECORD'>('SUMMARY');
  const [selectedSubject, setSelectedSubject] = useState<string>('ALL');
  const [selectedClass, setSelectedClass] = useState<string>('ALL');
  const [searchStudent, setSearchStudent] = useState<string>('');

  // Context mode (Roll-call 3NF) state
  const [selectedSectionId, setSelectedSectionId] = useState<string>('');
  const [sectionEnrollments, setSectionEnrollments] = useState<EnrollmentView[]>([]);
  const [sectionSessions, setSectionSessions] = useState<AttendanceSessionView[]>([]);
  const [sectionRecords, setSectionRecords] = useState<AttendanceRecordView[]>([]);
  const [sectionSummary, setSectionSummary] = useState<SectionAttendanceSummaryReport | null>(null);
  const [loadingSectionData, setLoadingSectionData] = useState<boolean>(false);
  const [isMutating, setIsMutating] = useState<boolean>(false);

  // Per-enrollment inline drafts for EXCUSED reason and LATE minutes
  const [excuseDrafts, setExcuseDrafts] = useState<Record<string, string>>({});
  const [lateDrafts, setLateDrafts] = useState<Record<string, number>>({});

  // Reopen locked session state (ADMIN only)
  const [isReopenFormOpen, setIsReopenFormOpen] = useState<boolean>(false);
  const [reopenReason, setReopenReason] = useState<string>('');

  // Manual RECORD tab state (3NF)
  const [recordSectionId, setRecordSectionId] = useState<string>('');
  const [recordSectionEnrollments, setRecordSectionEnrollments] = useState<EnrollmentView[]>([]);
  const [loadingRecordEnrollments, setLoadingRecordEnrollments] = useState<boolean>(false);
  const [formEnrollmentId, setFormEnrollmentId] = useState<string>('');
  const [formNgay, setFormNgay] = useState<string>(new Date().toISOString().split('T')[0]);
  const [formStatus, setFormStatus] = useState<AttendanceStatus>('ABSENT');
  const [formPeriodsCount, setFormPeriodsCount] = useState<number>(3);
  const [formMissedPeriods, setFormMissedPeriods] = useState<number>(3);
  const [formLateMinutes, setFormLateMinutes] = useState<number>(10);
  const [formExcuseReason, setFormExcuseReason] = useState<string>(DEFAULT_ATTENDANCE_EXCUSE_REASON);
  const [formGhiChu, setFormGhiChu] = useState<string>('');

  // Feedback & confirmation
  const [modalError, setModalError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AttendanceRecordView | null>(null);

  // Eligible sections for manual recording
  const eligibleSections = useMemo(
    () =>
      (courseSections || [])
        .filter((s) => s.status === 'ACTIVE' || s.status === 'OPEN' || s.status === 'COMPLETED')
        .sort((a, b) => (a.sectionCode || '').localeCompare(b.sectionCode || '')),
    [courseSections]
  );

  // Decision #1A: Deterministic Auto-Resolve + Dropdown Fallback for schedule context
  const candidateSections = useMemo(() => {
    if (!attendanceContext) return [];
    return resolveCourseSectionsForContext(courseSections, {
      maMH: attendanceContext.maMH,
      hocKy: attendanceContext.hocKy,
      namHoc: attendanceContext.namHoc,
      lop: attendanceContext.lop,
    });
  }, [attendanceContext, courseSections]);

  const selectedSection = useMemo(
    () => candidateSections.find((s) => s.id === selectedSectionId) || null,
    [candidateSections, selectedSectionId]
  );

  // Projected legacy-compatible list for SUMMARY table & Excel export
  const projectedAttendanceList = useMemo(
    () => projectAttendanceRecordsToDiemDanhList(attendanceRecords),
    [attendanceRecords]
  );

  // Reset modal transient states on open / context change
  useEffect(() => {
    if (!isOpen) return;
    setModalError(null);
    setStatusMessage(null);
    setIsReopenFormOpen(false);
    setReopenReason('');
    if (attendanceContext) {
      setActiveTab('SUMMARY');
      const resolved = resolveCourseSectionsForContext(courseSections, {
        maMH: attendanceContext.maMH,
        hocKy: attendanceContext.hocKy,
        namHoc: attendanceContext.namHoc,
        lop: attendanceContext.lop,
      });
      setSelectedSectionId(resolved[0]?.id || '');
    } else {
      setSelectedSectionId('');
      if (!recordSectionId && eligibleSections.length > 0) {
        const firstActive = eligibleSections.find((s) => s.status === 'ACTIVE') || eligibleSections[0];
        setRecordSectionId(firstActive.id);
      }
    }
  }, [isOpen, attendanceContext, courseSections, eligibleSections, recordSectionId]);

  const loadSelectedSectionData = useCallback(async (sectionId: string) => {
    if (!sectionId) {
      setSectionEnrollments([]);
      setSectionSessions([]);
      setSectionRecords([]);
      setSectionSummary(null);
      return;
    }
    setLoadingSectionData(true);
    try {
      const [enrRes, sessRes, recRes, sumRes] = await Promise.all([
        apiService.getEnrollments({ courseSectionId: sectionId }),
        apiService.getAttendanceSessions({ courseSectionId: sectionId }),
        apiService.getAttendanceRecords({ courseSectionId: sectionId }),
        apiService.getSectionAttendanceSummary(sectionId),
      ]);
      if (enrRes.success && enrRes.data) {
        const eligible = enrRes.data
          .filter((e) => e.enrollmentStatus === 'ENROLLED' || e.enrollmentStatus === 'COMPLETED')
          .sort((a, b) =>
            (a.maSV || '').localeCompare(b.maSV || '', undefined, { numeric: true, sensitivity: 'base' })
          );
        setSectionEnrollments(eligible);
      } else {
        setSectionEnrollments([]);
      }
      if (sessRes.success && sessRes.data) {
        setSectionSessions(sessRes.data);
      } else {
        setSectionSessions([]);
      }
      if (recRes.success && recRes.data) {
        setSectionRecords(recRes.data);
      } else {
        setSectionRecords([]);
      }
      if (sumRes.success && sumRes.data) {
        setSectionSummary(sumRes.data);
      } else {
        setSectionSummary(null);
      }
    } catch {
      setModalError('Không thể tải dữ liệu buổi điểm danh cho lớp học phần.');
    } finally {
      setLoadingSectionData(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen || !attendanceContext || !selectedSectionId) return;
    void loadSelectedSectionData(selectedSectionId);
  }, [isOpen, attendanceContext, selectedSectionId, loadSelectedSectionData]);

  // Load enrollments for manual RECORD tab section
  useEffect(() => {
    if (!isOpen || attendanceContext || activeTab !== 'RECORD' || !recordSectionId) {
      return;
    }
    let active = true;
    setLoadingRecordEnrollments(true);
    apiService
      .getEnrollments({ courseSectionId: recordSectionId })
      .then((res) => {
        if (!active) return;
        if (res.success && res.data) {
          const eligible = res.data
            .filter((e) => e.enrollmentStatus === 'ENROLLED' || e.enrollmentStatus === 'COMPLETED')
            .sort((a, b) =>
              (a.maSV || '').localeCompare(b.maSV || '', undefined, { numeric: true, sensitivity: 'base' })
            );
          setRecordSectionEnrollments(eligible);
          if (!eligible.some((e) => e.id === formEnrollmentId)) {
            setFormEnrollmentId(eligible[0]?.id || '');
          }
        } else {
          setRecordSectionEnrollments([]);
          setFormEnrollmentId('');
        }
      })
      .catch(() => {
        if (active) {
          setRecordSectionEnrollments([]);
          setFormEnrollmentId('');
        }
      })
      .finally(() => {
        if (active) setLoadingRecordEnrollments(false);
      });
    return () => {
      active = false;
    };
  }, [isOpen, attendanceContext, activeTab, recordSectionId, formEnrollmentId]);

  useEffect(() => {
    if (!isOpen || deleteTarget) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, deleteTarget, onClose]);

  const currentSession = useMemo(() => {
    if (!attendanceContext || !selectedSectionId) return null;
    const targetDate = attendanceContext.ngay;
    return (
      sectionSessions.find(
        (s) =>
          s.courseSectionId === selectedSectionId &&
          s.sessionDate === targetDate &&
          s.sessionStatus !== 'CANCELLED'
      ) || null
    );
  }, [attendanceContext, selectedSectionId, sectionSessions]);

  const isSessionLocked = currentSession?.sessionStatus === 'LOCKED';
  const effectivePeriodsCount = currentSession
    ? currentSession.periodsCount
    : clampSessionPeriodsCount(attendanceContext?.soTiet, 3);

  const sessionRecordsByEnrollment = useMemo(() => {
    const map = new Map<string, AttendanceRecordView>();
    if (!currentSession) return map;
    sectionRecords.forEach((r) => {
      if (r.sessionId === currentSession.id) {
        map.set(r.enrollmentId, r);
      }
    });
    return map;
  }, [currentSession, sectionRecords]);

  const summaryByEnrollment = useMemo(() => {
    const map = new Map<string, SectionAttendanceSummaryReport['students'][number]>();
    if (!sectionSummary) return map;
    sectionSummary.students.forEach((s) => map.set(s.enrollmentId, s));
    return map;
  }, [sectionSummary]);

  if (!isOpen) return null;

  const availableSubjects = Array.from(new Set(schedule.map((s) => s.maMH))).map((maMH) => {
    const item = schedule.find((s) => s.maMH === maMH);
    return {
      maMH,
      tenMH: item?.tenMH || maMH,
      soTinChi: item?.soTinChi || 3,
      giangVien: item?.giangVien || '',
    };
  });

  const availableClasses = Array.from(new Set(students.map((s) => s.lop).filter(Boolean))).sort();

  const sortStudentsByCode = (studentList: SinhVien[]) =>
    [...studentList].sort((a, b) =>
      a.maSV.localeCompare(b.maSV, undefined, { numeric: true, sensitivity: 'base' })
    );

  // Get or create canonical OPEN AttendanceSession for (sectionId, sessionDate)
  const ensureOpenSessionForDate = async (
    sectionId: string,
    sessionDate: string,
    periodsCount: number,
    existingSessions: AttendanceSessionView[]
  ): Promise<AttendanceSessionView | null> => {
    const existing = existingSessions.find(
      (s) =>
        s.courseSectionId === sectionId &&
        s.sessionDate === sessionDate &&
        s.sessionStatus !== 'CANCELLED'
    );
    if (existing) {
      if (existing.sessionStatus === 'LOCKED') {
        setModalError(
          'Buổi điểm danh ngày này đã bị khóa (LOCKED). Quản trị viên cần mở khóa buổi trước khi cập nhật.'
        );
        return null;
      }
      return existing;
    }

    const createRes = await apiService.createAttendanceSession({
      courseSectionId: sectionId,
      sessionDate,
      periodsCount: clampSessionPeriodsCount(periodsCount, 3),
    });
    if (!createRes.success || !createRes.data) {
      setModalError(
        createRes.message ||
          createRes.errors?.[0]?.message ||
          'Không thể khởi tạo buổi điểm danh (kiểm tra trạng thái lớp học phần hoặc quyền giảng viên).'
      );
      return null;
    }
    return createRes.data;
  };

  const handleMarkEnrollmentStatus = async (
    enrollment: EnrollmentView,
    status: AttendanceStatus,
    customExcuseReason?: string,
    customLateMinutes?: number
  ) => {
    if (!attendanceContext || !selectedSectionId) return;
    if (isSessionLocked) {
      setModalError('Buổi điểm danh đã khóa. Không thể thay đổi trạng thái.');
      return;
    }

    setModalError(null);
    setStatusMessage(null);
    setIsMutating(true);
    try {
      const session = await ensureOpenSessionForDate(
        selectedSectionId,
        attendanceContext.ngay,
        effectivePeriodsCount,
        sectionSessions
      );
      if (!session) return;

      const periods = session.periodsCount;
      const existingRec = sessionRecordsByEnrollment.get(enrollment.id);

      let item: BulkAttendanceItemInput;
      if (status === 'PRESENT') {
        item = {
          enrollmentId: enrollment.id,
          attendanceStatus: 'PRESENT',
          missedPeriods: 0,
          lateMinutes: 0,
        };
      } else if (status === 'LATE') {
        const rawLate =
          customLateMinutes ??
          lateDrafts[enrollment.id] ??
          (existingRec?.lateMinutes && existingRec.lateMinutes > 0 ? existingRec.lateMinutes : 10);
        const clampedLate = Math.max(1, Math.min(300, Math.round(Number(rawLate) || 10)));
        item = {
          enrollmentId: enrollment.id,
          attendanceStatus: 'LATE',
          missedPeriods: 0,
          lateMinutes: clampedLate,
        };
      } else if (status === 'EXCUSED') {
        const reasonText = (
          customExcuseReason ??
          excuseDrafts[enrollment.id] ??
          existingRec?.excuseReason ??
          DEFAULT_ATTENDANCE_EXCUSE_REASON
        ).trim();
        const finalReason =
          reasonText.length >= 3 ? reasonText : DEFAULT_ATTENDANCE_EXCUSE_REASON;
        item = {
          enrollmentId: enrollment.id,
          attendanceStatus: 'EXCUSED',
          missedPeriods: periods,
          lateMinutes: 0,
          excuseReason: finalReason,
        };
      } else {
        item = {
          enrollmentId: enrollment.id,
          attendanceStatus: 'ABSENT',
          missedPeriods: periods,
          lateMinutes: 0,
        };
      }

      const res = await apiService.bulkMarkAttendance(session.id, { items: [item] });
      if (!res.success) {
        setModalError(
          res.message || res.errors?.[0]?.message || 'Lưu điểm danh thất bại.'
        );
        return;
      }

      await loadSelectedSectionData(selectedSectionId);
      await onAttendanceMutated();
    } finally {
      setIsMutating(false);
    }
  };

  const handleBulkMarkAllPresent = async () => {
    if (!attendanceContext || !selectedSectionId || sectionEnrollments.length === 0) return;
    if (isSessionLocked) {
      setModalError('Buổi điểm danh đã khóa.');
      return;
    }

    setModalError(null);
    setStatusMessage(null);
    setIsMutating(true);
    try {
      const session = await ensureOpenSessionForDate(
        selectedSectionId,
        attendanceContext.ngay,
        effectivePeriodsCount,
        sectionSessions
      );
      if (!session) return;

      const items: BulkAttendanceItemInput[] = sectionEnrollments.map((enr) => ({
        enrollmentId: enr.id,
        attendanceStatus: 'PRESENT',
        missedPeriods: 0,
        lateMinutes: 0,
      }));

      const res = await apiService.bulkMarkAttendance(session.id, { items });
      if (!res.success) {
        setModalError(
          res.message || res.errors?.[0]?.message || 'Đánh dấu tất cả có mặt thất bại.'
        );
        return;
      }

      setStatusMessage(`Đã đánh dấu Có mặt cho ${items.length} sinh viên.`);
      await loadSelectedSectionData(selectedSectionId);
      await onAttendanceMutated();
    } finally {
      setIsMutating(false);
    }
  };

  const handleLockSession = async () => {
    if (!currentSession || currentSession.sessionStatus !== 'OPEN') return;
    setModalError(null);
    setStatusMessage(null);
    setIsMutating(true);
    try {
      const res = await apiService.lockAttendanceSession(currentSession.id);
      if (!res.success) {
        setModalError(res.message || 'Không thể khóa buổi điểm danh.');
        return;
      }
      setStatusMessage('Đã khóa buổi điểm danh.');
      await loadSelectedSectionData(selectedSectionId);
      await onAttendanceMutated();
    } finally {
      setIsMutating(false);
    }
  };

  const handleReopenSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentSession || currentSession.sessionStatus !== 'LOCKED') return;
    const trimmed = reopenReason.trim();
    if (trimmed.length < 5) {
      setModalError('Vui lòng nhập lý do mở khóa buổi (tối thiểu 5 ký tự).');
      return;
    }
    setModalError(null);
    setStatusMessage(null);
    setIsMutating(true);
    try {
      const res = await apiService.reopenAttendanceSession(currentSession.id, {
        reason: trimmed,
      });
      if (!res.success) {
        setModalError(res.message || 'Không thể mở khóa buổi điểm danh.');
        return;
      }
      setIsReopenFormOpen(false);
      setReopenReason('');
      setStatusMessage('Đã mở khóa buổi điểm danh để chỉnh sửa.');
      await loadSelectedSectionData(selectedSectionId);
      await onAttendanceMutated();
    } finally {
      setIsMutating(false);
    }
  };

  // Summary view calculations (using projected 3NF records)
  const studentAbsenceSummaries = students.map((sv) => {
    const studentSchedules = schedule.filter(
      (s) =>
        (!s.maSV || s.maSV.toLowerCase() === sv.maSV.toLowerCase()) &&
        (!s.lop || s.lop === sv.lop)
    );
    const uniqueSubjects = Array.from(new Set(studentSchedules.map((s) => s.maMH)));

    const subjectSummaries = uniqueSubjects.map((maMH) => {
      const schItem = studentSchedules.find((s) => s.maMH === maMH);
      const credits = schItem?.soTinChi || 3;
      const totalPeriods = credits * 15;
      const svRecords = projectedAttendanceList.filter(
        (a) => a.maSV.toLowerCase() === sv.maSV.toLowerCase() && a.maMH === maMH
      );
      const totalMissed = svRecords.reduce((sum, r) => sum + (r.soTietNghi || 0), 0);
      const percentage = totalPeriods > 0 ? (totalMissed / totalPeriods) * 100 : 0;

      let alertLevel: 'NONE' | 'WARNING' | 'DANGER' = 'NONE';
      if (percentage >= 20) {
        alertLevel = 'DANGER';
      } else if (percentage >= 15) {
        alertLevel = 'WARNING';
      }

      return {
        maMH,
        tenMH: schItem?.tenMH || maMH,
        soTinChi: credits,
        totalPeriods,
        totalMissed,
        percentage,
        alertLevel,
        records: svRecords,
      };
    });

    return {
      student: sv,
      subjectSummaries,
      hasDanger: subjectSummaries.some((s) => s.alertLevel === 'DANGER'),
      hasWarning: subjectSummaries.some((s) => s.alertLevel === 'WARNING'),
    };
  });

  const filteredSummaries = studentAbsenceSummaries.filter((item) => {
    if (selectedClass !== 'ALL' && item.student.lop !== selectedClass) return false;
    if (searchStudent) {
      const q = searchStudent.toLowerCase();
      const matchName = item.student.hoTen.toLowerCase().includes(q);
      const matchCode = item.student.maSV.toLowerCase().includes(q);
      if (!matchName && !matchCode) return false;
    }
    if (selectedSubject !== 'ALL') {
      return item.subjectSummaries.some((sub) => sub.maMH === selectedSubject);
    }
    return true;
  });

  const summaryRows = filteredSummaries.flatMap((summary) =>
    summary.subjectSummaries
      .filter((sub) => selectedSubject === 'ALL' || sub.maMH === selectedSubject)
      .map((sub) => ({ summary, sub }))
  );

  const visibleLogRecords = (attendanceRecords || [])
    .filter((r) => r.sessionStatus !== 'CANCELLED')
    .filter((r) => {
      if (selectedClass !== 'ALL' && r.lopSV && r.lopSV !== selectedClass) return false;
      if (selectedSubject !== 'ALL' && r.maMH !== selectedSubject) return false;
      if (searchStudent.trim()) {
        const q = searchStudent.trim().toLowerCase();
        const matchCode = (r.maSV || '').toLowerCase().includes(q);
        const matchName = (r.hoTenSV || '').toLowerCase().includes(q);
        const matchSec = (r.sectionCode || '').toLowerCase().includes(q);
        if (!matchCode && !matchName && !matchSec) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const dateCmp = (b.sessionDate || '').localeCompare(a.sessionDate || '');
      if (dateCmp !== 0) return dateCmp;
      return (b.createdAt || '').localeCompare(a.createdAt || '');
    });

  const hasActiveFilters =
    selectedClass !== 'ALL' || selectedSubject !== 'ALL' || Boolean(searchStudent.trim());

  const handleSingleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    setStatusMessage(null);

    if (!recordSectionId || !formEnrollmentId || !formNgay) {
      setModalError('Vui lòng chọn lớp học phần, sinh viên đã ghi danh và ngày điểm danh.');
      return;
    }

    const clampedPeriods = clampSessionPeriodsCount(formPeriodsCount, 3);
    if (formStatus === 'EXCUSED' && formExcuseReason.trim().length < 3) {
      setModalError('Vui lòng nhập lý do vắng có phép (ít nhất 3 ký tự).');
      return;
    }

    setIsMutating(true);
    try {
      const sessRes = await apiService.getAttendanceSessions({ courseSectionId: recordSectionId });
      const existingSessions = sessRes.success && sessRes.data ? sessRes.data : [];

      const session = await ensureOpenSessionForDate(
        recordSectionId,
        formNgay,
        clampedPeriods,
        existingSessions
      );
      if (!session) return;

      const maxPeriods = session.periodsCount;
      let item: BulkAttendanceItemInput;
      if (formStatus === 'PRESENT') {
        item = {
          enrollmentId: formEnrollmentId,
          attendanceStatus: 'PRESENT',
          missedPeriods: 0,
          lateMinutes: 0,
          notes: formGhiChu.trim() || null,
        };
      } else if (formStatus === 'LATE') {
        const lateMins = Math.max(1, Math.min(300, Math.round(Number(formLateMinutes) || 10)));
        const missed = Math.max(0, Math.min(Math.max(0, maxPeriods - 1), Math.round(Number(formMissedPeriods) || 0)));
        item = {
          enrollmentId: formEnrollmentId,
          attendanceStatus: 'LATE',
          missedPeriods: missed,
          lateMinutes: lateMins,
          notes: formGhiChu.trim() || null,
        };
      } else if (formStatus === 'EXCUSED') {
        const missed = Math.max(1, Math.min(maxPeriods, Math.round(Number(formMissedPeriods) || maxPeriods)));
        item = {
          enrollmentId: formEnrollmentId,
          attendanceStatus: 'EXCUSED',
          missedPeriods: missed,
          lateMinutes: 0,
          excuseReason: formExcuseReason.trim(),
          notes: formGhiChu.trim() || null,
        };
      } else {
        const missed = Math.max(1, Math.min(maxPeriods, Math.round(Number(formMissedPeriods) || maxPeriods)));
        item = {
          enrollmentId: formEnrollmentId,
          attendanceStatus: 'ABSENT',
          missedPeriods: missed,
          lateMinutes: 0,
          notes: formGhiChu.trim() || null,
        };
      }

      const res = await apiService.bulkMarkAttendance(session.id, { items: [item] });
      if (!res.success) {
        setModalError(
          res.message || res.errors?.[0]?.message || 'Lưu lượt điểm danh thất bại.'
        );
        return;
      }

      setFormGhiChu('');
      setStatusMessage('Đã lưu lượt điểm danh vào hệ thống 3NF.');
      await onAttendanceMutated();
    } finally {
      setIsMutating(false);
    }
  };

  const handleExportAttendanceExcel = () => {
    setModalError(null);
    const exportClass = attendanceContext?.lop || selectedClass;
    const exportSubject = attendanceContext?.maMH || selectedSubject;

    // In context mode with resolved section enrollments, use canonical enrolled students
    const exportRecords =
      attendanceContext && selectedSectionId
        ? projectAttendanceRecordsToDiemDanhList(sectionRecords)
        : projectedAttendanceList;

    const exportStudents: Array<{ maSV: string; hoTen: string; lop: string }> =
      attendanceContext && sectionEnrollments.length > 0
        ? sectionEnrollments.map((enr) => ({
            maSV: enr.maSV,
            hoTen: enr.hoTenSV || enr.maSV,
            lop: enr.lopSV || attendanceContext.lop || '',
          }))
        : sortStudentsByCode(
            students.filter((s) => exportClass === 'ALL' || s.lop === exportClass)
          ).map((s) => ({
            maSV: s.maSV,
            hoTen: s.hoTen,
            lop: s.lop || '',
          }));

    if (exportStudents.length === 0) {
      setModalError('Chưa có dữ liệu sinh viên để xuất Excel.');
      return;
    }

    const datesSet = new Set<string>();
    if (attendanceContext?.ngay && exportSubject !== 'ALL') {
      datesSet.add(attendanceContext.ngay);
    }
    exportRecords.forEach((rec) => {
      if (exportSubject !== 'ALL' && rec.maMH !== exportSubject) return;
      if (!attendanceContext && exportClass !== 'ALL' && rec.lop && rec.lop !== exportClass) return;
      if (rec.ngay) datesSet.add(rec.ngay);
    });

    const sortedDates = Array.from(datesSet).sort();
    const totalCoursePeriods =
      sectionSummary?.plannedCurriculumPeriods ||
      (selectedSection?.soTinChi || attendanceContext?.soTinChi || 3) * 15;

    const formatDateHeader = (dateStr: string) => {
      const parts = dateStr.includes('-') ? dateStr.split('-') : dateStr.split('/');
      if (parts.length === 3) {
        return dateStr.includes('-') ? `${parts[2]}/${parts[1]}` : `${parts[0]}/${parts[1]}`;
      }
      return dateStr;
    };

    const exportData = exportStudents.map((sv, index) => {
      const svRecords = exportRecords.filter(
        (a) =>
          a.maSV.toLowerCase() === sv.maSV.toLowerCase() &&
          (exportSubject === 'ALL' || a.maMH === exportSubject) &&
          (attendanceContext || exportClass === 'ALL' || !a.lop || a.lop === exportClass)
      );

      const totalMissed = svRecords.reduce((sum, r) => sum + (r.soTietNghi || 0), 0);
      const absencePercentage =
        totalCoursePeriods > 0 ? (totalMissed / totalCoursePeriods) * 100 : 0;

      const row: Record<string, any> = {
        STT: index + 1,
        'Mã Sinh Viên': sv.maSV,
        'Họ và Tên': sv.hoTen,
        'Lớp Học': sv.lop || '',
        'Môn Học': selectedSection?.tenMH || attendanceContext?.tenMH || exportSubject,
      };

      if (sortedDates.length > 0) {
        sortedDates.forEach((dateStr) => {
          const recOnDate = svRecords.find((r) => r.ngay === dateStr);
          if (recOnDate && recOnDate.soTietNghi > 0) {
            row[formatDateHeader(dateStr)] = `Vắng ${recOnDate.soTietNghi} tiết${
              recOnDate.coPhep ? ' (Có phép)' : ' (Không phép)'
            }`;
          } else if (recOnDate && recOnDate.ghiChu?.startsWith('Đi muộn')) {
            row[formatDateHeader(dateStr)] = recOnDate.ghiChu;
          } else {
            row[formatDateHeader(dateStr)] = 'Có mặt';
          }
        });
      } else {
        row['Chuyên cần'] = totalMissed > 0 ? `Vắng ${totalMissed} tiết` : 'Có mặt';
      }

      row['Tổng Tiết Vắng'] = totalMissed;
      row['Tỷ Lệ Nghỉ (%)'] = Number(absencePercentage.toFixed(2));
      return row;
    });

    const dynamicDateColumns: SchoolExcelColumn<Record<string, unknown>>[] =
      sortedDates.length > 0
        ? sortedDates.map((dateStr) => {
            const headerLabel = formatDateHeader(dateStr);
            return {
              key: headerLabel,
              header: headerLabel,
              kind: 'text',
              align: 'center',
              minWidth: 14,
              maxWidth: 24,
            };
          })
        : [
            {
              key: 'Chuyên cần',
              header: 'Chuyên cần',
              kind: 'text',
              align: 'center',
              minWidth: 16,
              maxWidth: 24,
            },
          ];

    const today = new Date();
    const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(
      2,
      '0'
    )}-${String(today.getDate()).padStart(2, '0')}`;
    const classToken = selectedSection?.sectionCode || (exportClass !== 'ALL' ? exportClass : 'TatCaLop');
    const fileName = `BangDiemDanh_${classToken}_${
      exportSubject !== 'ALL' ? exportSubject : 'TatCaMon'
    }_${todayIso}.xlsx`;

    void exportSchoolExcelReport({
      title: 'BẢNG THEO DÕI ĐIỂM DANH CHUYÊN CẦN',
      subtitle: `Lớp: ${selectedSection?.sectionCode || (exportClass !== 'ALL' ? exportClass : 'Tất cả lớp')}  |  Môn học: ${attendanceContext?.tenMH || (exportSubject !== 'ALL' ? exportSubject : 'Tất cả môn')}  |  Ngày xuất: ${formatViDateShort(today)}`,
      sheetName: 'BangDiemDanh_Lop',
      fileName,
      unitName: 'PHÒNG ĐÀO TẠO',
      orientation: 'landscape',
      rows: exportData,
      summaryText: `Tổng số sinh viên theo dõi: ${exportData.length} sinh viên`,
      columns: [
        { key: 'STT', header: 'STT', kind: 'index', align: 'center', minWidth: 6, maxWidth: 8 },
        { key: 'Mã Sinh Viên', header: 'MSSV', kind: 'text', align: 'center', minWidth: 13, maxWidth: 17, wrapText: false },
        { key: 'Họ và Tên', header: 'Họ và tên', kind: 'text', align: 'left', minWidth: 20, maxWidth: 30 },
        { key: 'Lớp Học', header: 'Lớp học', kind: 'text', align: 'center', minWidth: 14, maxWidth: 22 },
        { key: 'Môn Học', header: 'Môn học', kind: 'text', align: 'left', minWidth: 20, maxWidth: 32 },
        ...dynamicDateColumns,
        { key: 'Tổng Tiết Vắng', header: 'Tổng tiết vắng', kind: 'number', align: 'center', numFmt: '0', minWidth: 13, maxWidth: 16 },
        { key: 'Tỷ Lệ Nghỉ (%)', header: 'Tỷ lệ nghỉ (%)', kind: 'percent', align: 'right', numFmt: '0.00"%"', minWidth: 14, maxWidth: 16 },
      ],
    });
  };

  const renderRecordStatusBadge = (record: AttendanceRecordView) => {
    if (record.attendanceStatus === 'PRESENT') {
      return <StatusBadge label="Có mặt" variant="success" />;
    }
    if (record.attendanceStatus === 'LATE') {
      return (
        <StatusBadge
          label={record.lateMinutes > 0 ? `Đi muộn (${record.lateMinutes}p)` : 'Đi muộn'}
          variant="info"
        />
      );
    }
    if (record.attendanceStatus === 'EXCUSED') {
      return <StatusBadge label={`Có phép (-${record.missedPeriods}t)`} variant="warning" />;
    }
    return <StatusBadge label={`Vắng (-${record.missedPeriods}t)`} variant="danger" />;
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md max-w-5xl w-full max-h-[90vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 shrink-0">
          <div className="flex items-center gap-2">
            <UserCheck className="w-4 h-4 text-blue-700 dark:text-blue-400" />
            <h2 id={titleId} className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Quản lý điểm danh
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng hộp thoại"
            className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center justify-between px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900 shrink-0">
          <div className="flex items-center gap-1.5" role="tablist" aria-label="Chế độ điểm danh">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'SUMMARY'}
              onClick={() => setActiveTab('SUMMARY')}
              className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded transition-colors cursor-pointer ${
                activeTab === 'SUMMARY'
                  ? 'bg-blue-700 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>{attendanceContext ? 'Điểm danh lớp học phần' : 'Tổng hợp chuyên cần'}</span>
            </button>
            {!attendanceContext && (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'RECORD'}
                onClick={() => setActiveTab('RECORD')}
                className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded transition-colors cursor-pointer ${
                  activeTab === 'RECORD'
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800'
                }`}
              >
                <UserCheck className="w-3.5 h-3.5" />
                <span>Ghi nhận điểm danh</span>
              </button>
            )}
          </div>

          {userRole === 'LECTURER' && currentUserFullName && (
            <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300 hidden sm:inline">
              {currentUserFullName}
            </span>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          {modalError && <ErrorBanner message={modalError} />}
          {statusMessage && (
            <div
              role="status"
              className="p-2.5 rounded border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 font-medium"
            >
              {statusMessage}
            </div>
          )}

          {activeTab === 'SUMMARY' && attendanceContext && (
            <div className="space-y-3">
              {/* Context Header + Section Resolver + Session Lifecycle Controls */}
              <div className="p-3 bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 rounded-md space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-slate-900 dark:text-slate-100 flex flex-wrap items-center gap-2">
                    <span>{attendanceContext.tenMH}</span>
                    <span className="font-mono text-blue-700 dark:text-blue-400">
                      ({attendanceContext.maMH})
                    </span>
                    {attendanceContext.lop && (
                      <StatusBadge label={attendanceContext.lop} variant="info" />
                    )}
                    <span className="font-mono text-slate-600 dark:text-slate-300">
                      {attendanceContext.ngay}
                    </span>
                    <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      ({effectivePeriodsCount} tiết)
                    </span>
                    {currentSession ? (
                      currentSession.sessionStatus === 'LOCKED' ? (
                        <StatusBadge label="Đã khóa (LOCKED)" variant="danger" dot />
                      ) : (
                        <StatusBadge label="Đang mở (OPEN)" variant="success" dot />
                      )
                    ) : selectedSection ? (
                      <StatusBadge label="Chưa tạo buổi" variant="neutral" />
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {selectedSection && sectionEnrollments.length > 0 && !isSessionLocked && (
                      <button
                        type="button"
                        disabled={isMutating || loadingSectionData}
                        onClick={handleBulkMarkAllPresent}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-semibold text-xs rounded cursor-pointer"
                      >
                        <CheckCheck className="w-3.5 h-3.5" />
                        <span>Đánh dấu tất cả Có mặt</span>
                      </button>
                    )}

                    {currentSession?.sessionStatus === 'OPEN' &&
                      (userRole === 'ADMIN' || userRole === 'LECTURER') && (
                        <button
                          type="button"
                          disabled={isMutating}
                          onClick={handleLockSession}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white font-semibold text-xs rounded cursor-pointer"
                        >
                          <Lock className="w-3.5 h-3.5" />
                          <span>Khóa buổi</span>
                        </button>
                      )}

                    {currentSession?.sessionStatus === 'LOCKED' && userRole === 'ADMIN' && (
                      <button
                        type="button"
                        disabled={isMutating}
                        onClick={() => setIsReopenFormOpen((prev) => !prev)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white font-semibold text-xs rounded cursor-pointer"
                      >
                        <Unlock className="w-3.5 h-3.5" />
                        <span>Mở khóa buổi</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleExportAttendanceExcel}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-medium text-xs rounded cursor-pointer"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                      <span>Xuất Excel</span>
                    </button>
                  </div>
                </div>

                {/* CourseSection Auto-Resolve / Dropdown Fallback */}
                {candidateSections.length === 1 && selectedSection && (
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300 pt-1 border-t border-slate-200/70 dark:border-slate-700/70">
                    <span className="font-semibold">Lớp học phần:</span>
                    <span className="font-mono font-semibold text-blue-700 dark:text-blue-400">
                      {selectedSection.sectionCode}
                    </span>
                    {selectedSection.sectionName && <span>— {selectedSection.sectionName}</span>}
                    {selectedSection.tenHocKy && (
                      <span className="text-slate-500">
                        ({selectedSection.tenHocKy} · {selectedSection.tenNamHoc || selectedSection.namHocId})
                      </span>
                    )}
                  </div>
                )}

                {candidateSections.length > 1 && (
                  <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t border-slate-200/70 dark:border-slate-700/70">
                    <label
                      htmlFor="att-context-section"
                      className="font-semibold text-slate-700 dark:text-slate-200"
                    >
                      Chọn lớp học phần ({candidateSections.length}):
                    </label>
                    <select
                      id="att-context-section"
                      value={selectedSectionId}
                      onChange={(e) => {
                        setSelectedSectionId(e.target.value);
                        setModalError(null);
                        setStatusMessage(null);
                        setIsReopenFormOpen(false);
                      }}
                      className="px-2.5 py-1 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded text-slate-800 dark:text-slate-100"
                    >
                      {candidateSections.map((sec) => (
                        <option key={sec.id} value={sec.id}>
                          {sec.sectionCode}
                          {sec.sectionName ? ` - ${sec.sectionName}` : ''} ({sec.status})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Inline Reopen Reason Form (ADMIN) */}
                {isReopenFormOpen && currentSession?.sessionStatus === 'LOCKED' && userRole === 'ADMIN' && (
                  <form
                    onSubmit={handleReopenSession}
                    className="pt-2 border-t border-slate-200 dark:border-slate-700 flex flex-wrap items-center gap-2"
                  >
                    <input
                      type="text"
                      value={reopenReason}
                      onChange={(e) => setReopenReason(e.target.value)}
                      placeholder="Nhập lý do mở khóa buổi điểm danh (tối thiểu 5 ký tự)..."
                      className="flex-1 min-w-[240px] px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100"
                      required
                    />
                    <button
                      type="submit"
                      disabled={isMutating}
                      className="px-3 py-1.5 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white font-semibold rounded cursor-pointer"
                    >
                      Xác nhận mở khóa
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setIsReopenFormOpen(false);
                        setReopenReason('');
                      }}
                      className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded text-slate-600 dark:text-slate-300 cursor-pointer"
                    >
                      Hủy
                    </button>
                  </form>
                )}

                {isSessionLocked && userRole !== 'ADMIN' && (
                  <div className="text-[11px] text-amber-700 dark:text-amber-300 font-medium pt-1">
                    Buổi điểm danh này đã được khóa. Liên hệ Quản trị viên để mở khóa nếu cần điều chỉnh.
                  </div>
                )}
              </div>

              {candidateSections.length === 0 ? (
                <ErrorBanner
                  message={`Chưa có Lớp học phần (CourseSection) ở trạng thái hoạt động cho môn ${attendanceContext.maMH} (${attendanceContext.tenMH}). Vui lòng mở lớp học phần và ghi danh sinh viên trước khi thực hiện điểm danh.`}
                />
              ) : loadingSectionData ? (
                <div className="py-8 text-center text-slate-500 flex items-center justify-center gap-2">
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Đang tải danh sách sinh viên đã ghi danh...</span>
                </div>
              ) : sectionEnrollments.length === 0 ? (
                <EmptyState message="Lớp học phần này chưa có sinh viên ghi danh hợp lệ (ENROLLED/COMPLETED)." />
              ) : (
                <div className="border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 uppercase text-[11px] font-semibold tracking-wider border-b border-slate-200 dark:border-slate-700">
                        <tr>
                          <th className="py-2.5 px-3 w-10 text-center">STT</th>
                          <th className="py-2.5 px-3">Mã SV</th>
                          <th className="py-2.5 px-3">Họ và tên</th>
                          <th className="py-2.5 px-3 text-center">Tích lũy vắng</th>
                          <th className="py-2.5 px-3">Trạng thái buổi học</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
                        {sectionEnrollments.map((enr, index) => {
                          const record = sessionRecordsByEnrollment.get(enr.id);
                          const status = record?.attendanceStatus || null;
                          const enrSummary = summaryByEnrollment.get(enr.id);
                          const excuseValue =
                            excuseDrafts[enr.id] ??
                            record?.excuseReason ??
                            DEFAULT_ATTENDANCE_EXCUSE_REASON;
                          const lateValue =
                            lateDrafts[enr.id] ??
                            (record?.lateMinutes && record.lateMinutes > 0 ? record.lateMinutes : 10);

                          return (
                            <tr
                              key={enr.id}
                              className="hover:bg-blue-50/40 dark:hover:bg-blue-950/20"
                            >
                              <td className="py-2.5 px-3 text-center font-mono text-slate-500">
                                {index + 1}
                              </td>
                              <td className="py-2.5 px-3 font-mono font-semibold text-blue-700 dark:text-blue-400">
                                {enr.maSV}
                              </td>
                              <td className="py-2.5 px-3">
                                <div className="font-medium text-slate-900 dark:text-slate-100">
                                  {enr.hoTenSV || enr.maSV}
                                </div>
                                {enr.lopSV && (
                                  <div className="text-[11px] text-slate-500">{enr.lopSV}</div>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-center font-mono tabular-nums">
                                {enrSummary ? (
                                  <div className="flex flex-col items-center gap-0.5">
                                    <span
                                      className={
                                        !enrSummary.isExamEligible ||
                                        enrSummary.warningLevel === 'EXAM_BARRED'
                                          ? 'font-bold text-rose-700 dark:text-rose-400'
                                          : enrSummary.warningLevel === 'CRITICAL' ||
                                            enrSummary.warningLevel === 'WARNING'
                                          ? 'font-semibold text-amber-700 dark:text-amber-400'
                                          : 'text-slate-600 dark:text-slate-300'
                                      }
                                    >
                                      {enrSummary.totalMissedPeriods}/{enrSummary.plannedCurriculumPeriods}t ({enrSummary.absenceRateCurriculum.toFixed(1)}%)
                                    </span>
                                    {(!enrSummary.isExamEligible ||
                                      enrSummary.warningLevel === 'EXAM_BARRED') && (
                                      <StatusBadge label="Cấm thi" variant="danger" />
                                    )}
                                  </div>
                                ) : (
                                  <span className="text-slate-400">—</span>
                                )}
                              </td>
                              <td className="py-2.5 px-3">
                                <div className="space-y-1.5">
                                  <div className="flex flex-wrap gap-1.5">
                                    {(
                                      [
                                        ['PRESENT', 'Có mặt', 'bg-emerald-700 text-white border-emerald-700'],
                                        ['LATE', 'Đi muộn', 'bg-sky-700 text-white border-sky-700'],
                                        ['EXCUSED', 'Vắng có phép', 'bg-amber-600 text-white border-amber-600'],
                                        ['ABSENT', 'Vắng không phép', 'bg-rose-700 text-white border-rose-700'],
                                      ] as const
                                    ).map(([value, label, activeClass]) => (
                                      <button
                                        type="button"
                                        key={value}
                                        disabled={isSessionLocked || isMutating}
                                        title={
                                          isSessionLocked
                                            ? 'Buổi điểm danh đã khóa'
                                            : label
                                        }
                                        onClick={() => handleMarkEnrollmentStatus(enr, value)}
                                        className={`px-2.5 py-1 rounded text-[11px] font-medium border transition-colors ${
                                          isSessionLocked || isMutating
                                            ? 'opacity-60 cursor-not-allowed'
                                            : 'cursor-pointer'
                                        } ${
                                          status === value
                                            ? activeClass
                                            : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                                        }`}
                                      >
                                        {label}
                                      </button>
                                    ))}
                                  </div>

                                  {status === 'EXCUSED' && !isSessionLocked && (
                                    <div className="flex items-center gap-1.5">
                                      <input
                                        type="text"
                                        value={excuseValue}
                                        onChange={(e) =>
                                          setExcuseDrafts((prev) => ({
                                            ...prev,
                                            [enr.id]: e.target.value,
                                          }))
                                        }
                                        placeholder="Lý do vắng có phép..."
                                        className="flex-1 min-w-[180px] px-2 py-1 text-[11px] bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800 rounded text-slate-800 dark:text-slate-100"
                                      />
                                      <button
                                        type="button"
                                        disabled={isMutating}
                                        onClick={() =>
                                          handleMarkEnrollmentStatus(enr, 'EXCUSED', excuseValue)
                                        }
                                        className="px-2 py-1 text-[11px] font-medium rounded bg-amber-600 hover:bg-amber-700 text-white cursor-pointer"
                                      >
                                        Lưu lý do
                                      </button>
                                    </div>
                                  )}

                                  {status === 'LATE' && !isSessionLocked && (
                                    <div className="flex items-center gap-1.5">
                                      <span className="text-[11px] text-slate-500">Đi muộn:</span>
                                      <input
                                        type="number"
                                        min={1}
                                        max={300}
                                        value={lateValue}
                                        onChange={(e) =>
                                          setLateDrafts((prev) => ({
                                            ...prev,
                                            [enr.id]: Number(e.target.value),
                                          }))
                                        }
                                        className="w-16 px-2 py-0.5 text-[11px] font-mono bg-white dark:bg-slate-900 border border-sky-300 dark:border-sky-800 rounded text-slate-800 dark:text-slate-100"
                                      />
                                      <span className="text-[11px] text-slate-500">phút</span>
                                      <button
                                        type="button"
                                        disabled={isMutating}
                                        onClick={() =>
                                          handleMarkEnrollmentStatus(enr, 'LATE', undefined, lateValue)
                                        }
                                        className="px-2 py-0.5 text-[11px] font-medium rounded bg-sky-700 hover:bg-sky-800 text-white cursor-pointer"
                                      >
                                        Cập nhật
                                      </button>
                                    </div>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'SUMMARY' && !attendanceContext && (
            <div className="space-y-4">
              <DataToolbar
                searchValue={searchStudent}
                onSearchChange={setSearchStudent}
                searchPlaceholder="Tìm mã SV hoặc họ tên..."
                hasActiveFilters={hasActiveFilters}
                onClearFilters={() => {
                  setSelectedClass('ALL');
                  setSelectedSubject('ALL');
                  setSearchStudent('');
                }}
                filters={
                  <>
                    <select
                      aria-label="Lọc theo lớp"
                      value={selectedClass}
                      onChange={(e) => setSelectedClass(e.target.value)}
                      className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded text-slate-700 dark:text-slate-200"
                    >
                      <option value="ALL">Tất cả lớp</option>
                      {availableClasses.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Lọc theo môn học"
                      value={selectedSubject}
                      onChange={(e) => setSelectedSubject(e.target.value)}
                      className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded text-slate-700 dark:text-slate-200 max-w-[240px]"
                    >
                      <option value="ALL">Tất cả môn học</option>
                      {availableSubjects.map((s) => (
                        <option key={s.maMH} value={s.maMH}>
                          {s.maMH} - {s.tenMH}
                        </option>
                      ))}
                    </select>
                  </>
                }
                actions={
                  <button
                    type="button"
                    onClick={handleExportAttendanceExcel}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-medium text-xs rounded cursor-pointer whitespace-nowrap"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                    <span>Xuất Excel</span>
                  </button>
                }
              />

              {students.length === 0 || schedule.length === 0 ? (
                <EmptyState message="Chưa có dữ liệu." />
              ) : summaryRows.length === 0 ? (
                <FilteredEmptyState
                  onClearFilters={() => {
                    setSelectedClass('ALL');
                    setSelectedSubject('ALL');
                    setSearchStudent('');
                  }}
                />
              ) : (
                <div className="border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 uppercase text-[11px] font-semibold tracking-wider border-b border-slate-200 dark:border-slate-700">
                        <tr>
                          <th className="py-2.5 px-3">Mã SV</th>
                          <th className="py-2.5 px-3">Họ và tên</th>
                          <th className="py-2.5 px-3">Lớp</th>
                          <th className="py-2.5 px-3">Môn học</th>
                          <th className="py-2.5 px-3 text-center">TC</th>
                          <th className="py-2.5 px-3 text-center">Tổng tiết</th>
                          <th className="py-2.5 px-3 text-center">Đã nghỉ</th>
                          <th className="py-2.5 px-3 text-center">Tỷ lệ %</th>
                          <th className="py-2.5 px-3 text-center">Trạng thái</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
                        {summaryRows.map(({ summary, sub }) => {
                          const isDanger = sub.alertLevel === 'DANGER';
                          const isWarning = sub.alertLevel === 'WARNING';
                          return (
                            <tr
                              key={`${summary.student.maSV}-${sub.maMH}`}
                              className="hover:bg-blue-50/40 dark:hover:bg-blue-950/20"
                            >
                              <td className="py-2.5 px-3 font-mono font-semibold text-blue-700 dark:text-blue-400">
                                {summary.student.maSV}
                              </td>
                              <td className="py-2.5 px-3 font-medium text-slate-900 dark:text-slate-100">
                                {summary.student.hoTen}
                              </td>
                              <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">
                                {summary.student.lop || '—'}
                              </td>
                              <td className="py-2.5 px-3 font-medium text-slate-900 dark:text-slate-100">
                                {sub.tenMH} ({sub.maMH})
                              </td>
                              <td className="py-2.5 px-3 text-center font-mono tabular-nums">
                                {sub.soTinChi}
                              </td>
                              <td className="py-2.5 px-3 text-center font-mono tabular-nums">
                                {sub.totalPeriods}
                              </td>
                              <td className="py-2.5 px-3 text-center font-mono tabular-nums font-semibold text-rose-700 dark:text-rose-400">
                                {sub.totalMissed}
                              </td>
                              <td className="py-2.5 px-3 text-center font-mono tabular-nums font-semibold">
                                {sub.percentage.toFixed(1)}%
                              </td>
                              <td className="py-2.5 px-3 text-center">
                                {isDanger ? (
                                  <StatusBadge label="Cấm thi (≥20%)" variant="danger" dot />
                                ) : isWarning ? (
                                  <StatusBadge label="Cảnh báo (≥15%)" variant="warning" dot />
                                ) : (
                                  <StatusBadge label="Bình thường" variant="success" dot />
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div className="space-y-2 pt-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
                  <span>Nhật ký điểm danh ({visibleLogRecords.length})</span>
                </h3>

                {visibleLogRecords.length === 0 ? (
                  <EmptyState message="Chưa có dữ liệu." />
                ) : (
                  <div className="space-y-1.5">
                    {visibleLogRecords.map((record) => {
                      const locked = record.sessionStatus === 'LOCKED';
                      const detailNote =
                        record.excuseReason?.trim() || record.notes?.trim() || '';
                      return (
                        <div
                          key={record.id}
                          className="flex items-center justify-between p-2.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            {renderRecordStatusBadge(record)}
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-900 dark:text-slate-100 truncate flex items-center gap-1.5">
                                <span>
                                  {record.hoTenSV || record.maSV} ({record.maSV}) ·{' '}
                                  {record.tenMH || record.maMH}
                                </span>
                                {record.sectionCode && (
                                  <span className="text-[11px] font-mono text-blue-700 dark:text-blue-400">
                                    [{record.sectionCode}]
                                  </span>
                                )}
                                {locked && (
                                  <span
                                    className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-400"
                                    title="Buổi điểm danh đã khóa"
                                  >
                                    <Lock className="w-3 h-3" />
                                    Đã khóa
                                  </span>
                                )}
                              </div>
                              <div className="text-slate-500 dark:text-slate-400 text-[11px] font-mono">
                                {record.sessionDate}
                                {detailNote ? ` · ${detailNote}` : ''}
                              </div>
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={locked || isMutating}
                            onClick={() => !locked && setDeleteTarget(record)}
                            className={`p-1.5 rounded shrink-0 ${
                              locked
                                ? 'text-slate-300 dark:text-slate-700 cursor-not-allowed'
                                : 'text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer'
                            }`}
                            aria-label={`Xóa lượt điểm danh ${record.maSV}`}
                            title={
                              locked
                                ? 'Buổi điểm danh đã khóa — không thể xóa bản ghi'
                                : 'Xóa lượt điểm danh'
                            }
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'RECORD' && !attendanceContext && (
            <form onSubmit={handleSingleSubmit} className="space-y-3.5 max-w-2xl mx-auto">
              {eligibleSections.length === 0 ? (
                <ErrorBanner message="Chưa có Lớp học phần (CourseSection) nào khả dụng. Vui lòng tạo lớp học phần và ghi danh sinh viên trước khi ghi nhận điểm danh." />
              ) : (
                <>
                  <div>
                    <label
                      htmlFor="att-rec-section"
                      className="block font-semibold text-slate-700 dark:text-slate-200 mb-1"
                    >
                      Lớp học phần *
                    </label>
                    <select
                      id="att-rec-section"
                      value={recordSectionId}
                      onChange={(e) => setRecordSectionId(e.target.value)}
                      required
                      className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 px-2.5 py-1.5"
                    >
                      <option value="">-- Chọn lớp học phần --</option>
                      {eligibleSections.map((sec) => (
                        <option key={sec.id} value={sec.id}>
                          {sec.sectionCode} - {sec.tenMH || sec.maMH} ({sec.maMH}) [{sec.status}]
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="att-rec-sv"
                      className="block font-semibold text-slate-700 dark:text-slate-200 mb-1"
                    >
                      Sinh viên đã ghi danh *
                    </label>
                    <select
                      id="att-rec-sv"
                      value={formEnrollmentId}
                      onChange={(e) => setFormEnrollmentId(e.target.value)}
                      required
                      disabled={loadingRecordEnrollments || recordSectionEnrollments.length === 0}
                      className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 px-2.5 py-1.5 disabled:opacity-60"
                    >
                      <option value="">
                        {loadingRecordEnrollments
                          ? 'Đang tải danh sách ghi danh...'
                          : recordSectionEnrollments.length === 0
                          ? '-- Lớp học phần chưa có sinh viên ghi danh --'
                          : '-- Chọn sinh viên --'}
                      </option>
                      {recordSectionEnrollments.map((enr) => (
                        <option key={enr.id} value={enr.id}>
                          {enr.maSV} - {enr.hoTenSV || enr.maSV}
                          {enr.lopSV ? ` (${enr.lopSV})` : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label
                        htmlFor="att-rec-ngay"
                        className="block font-semibold text-slate-700 dark:text-slate-200 mb-1"
                      >
                        Ngày điểm danh *
                      </label>
                      <input
                        id="att-rec-ngay"
                        type="date"
                        value={formNgay}
                        onChange={(e) => setFormNgay(e.target.value)}
                        required
                        className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 px-2.5 py-1.5 font-mono"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="att-rec-status"
                        className="block font-semibold text-slate-700 dark:text-slate-200 mb-1"
                      >
                        Trạng thái *
                      </label>
                      <select
                        id="att-rec-status"
                        value={formStatus}
                        onChange={(e) => {
                          const next = e.target.value as AttendanceStatus;
                          setFormStatus(next);
                          if (next === 'PRESENT') setFormMissedPeriods(0);
                          else if (next === 'LATE') setFormMissedPeriods(0);
                          else setFormMissedPeriods(formPeriodsCount);
                        }}
                        className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 px-2.5 py-1.5"
                      >
                        <option value="ABSENT">Vắng không phép (ABSENT)</option>
                        <option value="EXCUSED">Vắng có phép (EXCUSED)</option>
                        <option value="LATE">Đi muộn (LATE)</option>
                        <option value="PRESENT">Có mặt (PRESENT)</option>
                      </select>
                    </div>

                    <div>
                      <label
                        htmlFor="att-rec-session-periods"
                        className="block font-semibold text-slate-700 dark:text-slate-200 mb-1"
                      >
                        Số tiết buổi học
                      </label>
                      <input
                        id="att-rec-session-periods"
                        type="number"
                        min={1}
                        max={12}
                        value={formPeriodsCount}
                        onChange={(e) => {
                          const val = clampSessionPeriodsCount(Number(e.target.value), 3);
                          setFormPeriodsCount(val);
                          if (formStatus === 'ABSENT' || formStatus === 'EXCUSED') {
                            setFormMissedPeriods(val);
                          }
                        }}
                        className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 px-2.5 py-1.5 font-mono tabular-nums"
                      />
                    </div>
                  </div>

                  {(formStatus === 'ABSENT' || formStatus === 'EXCUSED') && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor="att-rec-sotiet"
                          className="block font-semibold text-slate-700 dark:text-slate-200 mb-1"
                        >
                          Số tiết vắng *
                        </label>
                        <input
                          id="att-rec-sotiet"
                          type="number"
                          min={1}
                          max={formPeriodsCount}
                          value={formMissedPeriods}
                          onChange={(e) => setFormMissedPeriods(Number(e.target.value))}
                          required
                          className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 px-2.5 py-1.5 font-mono tabular-nums font-semibold"
                        />
                      </div>

                      {formStatus === 'EXCUSED' && (
                        <div>
                          <label
                            htmlFor="att-rec-excuse"
                            className="block font-semibold text-slate-700 dark:text-slate-200 mb-1"
                          >
                            Lý do vắng có phép *
                          </label>
                          <input
                            id="att-rec-excuse"
                            type="text"
                            value={formExcuseReason}
                            onChange={(e) => setFormExcuseReason(e.target.value)}
                            required
                            placeholder="VD: Có giấy xin phép hợp lệ..."
                            className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 px-2.5 py-1.5"
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {formStatus === 'LATE' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor="att-rec-late"
                          className="block font-semibold text-slate-700 dark:text-slate-200 mb-1"
                        >
                          Số phút đi muộn *
                        </label>
                        <input
                          id="att-rec-late"
                          type="number"
                          min={1}
                          max={300}
                          value={formLateMinutes}
                          onChange={(e) => setFormLateMinutes(Number(e.target.value))}
                          required
                          className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 px-2.5 py-1.5 font-mono tabular-nums"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="att-rec-late-missed"
                          className="block font-semibold text-slate-700 dark:text-slate-200 mb-1"
                        >
                          Số tiết vắng kèm theo (nếu có)
                        </label>
                        <input
                          id="att-rec-late-missed"
                          type="number"
                          min={0}
                          max={Math.max(0, formPeriodsCount - 1)}
                          value={formMissedPeriods}
                          onChange={(e) => setFormMissedPeriods(Number(e.target.value))}
                          className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 px-2.5 py-1.5 font-mono tabular-nums"
                        />
                      </div>
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="att-rec-ghichu"
                      className="block font-semibold text-slate-700 dark:text-slate-200 mb-1"
                    >
                      Ghi chú
                    </label>
                    <textarea
                      id="att-rec-ghichu"
                      rows={2}
                      value={formGhiChu}
                      onChange={(e) => setFormGhiChu(e.target.value)}
                      className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 p-2.5"
                    />
                  </div>

                  <div className="pt-2 flex justify-end gap-2 border-t border-slate-200 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={onClose}
                      className="px-3.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 cursor-pointer"
                    >
                      Hủy
                    </button>
                    <button
                      type="submit"
                      disabled={isMutating || !formEnrollmentId}
                      className="px-4 py-1.5 font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      <span>{isMutating ? 'Đang lưu...' : 'Lưu điểm danh'}</span>
                    </button>
                  </div>
                </>
              )}
            </form>
          )}
        </div>
      </div>

      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        title="Xác nhận xóa lượt điểm danh"
        message={`Bạn có chắc chắn muốn xóa lượt điểm danh của sinh viên ${deleteTarget?.hoTenSV || deleteTarget?.maSV || ''} (${deleteTarget?.maSV || ''}) ngày ${deleteTarget?.sessionDate || ''}?`}
        confirmLabel="Xóa"
        variant="danger"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          setModalError(null);
          setIsMutating(true);
          try {
            const res = await apiService.deleteAttendanceRecord(deleteTarget.id);
            if (!res.success) {
              setModalError(res.message || 'Xóa lượt điểm danh thất bại.');
              setDeleteTarget(null);
              return;
            }
            setDeleteTarget(null);
            setStatusMessage('Đã xóa lượt điểm danh.');
            if (selectedSectionId) {
              await loadSelectedSectionData(selectedSectionId);
            }
            await onAttendanceMutated();
          } finally {
            setIsMutating(false);
          }
        }}
      />
    </div>
  );
};
