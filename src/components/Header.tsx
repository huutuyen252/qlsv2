import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { User, UpdateUserPayload, UserRole, ThoiKhoaBieu, ThiLaiHocLai, SinhVien, MonHoc, DiemDanh, ThongBaoKiemTra } from '../types';
import { apiService } from '../services/apiService';
import { getAcademicPeriod } from '../utils/academicCalendar';
import { useTheme } from '../context/ThemeContext';
import {
  LogOut,
  Bell,
  Camera,
  KeyRound,
  Eye,
  EyeOff,
  X,
  Check,
  ChevronDown,
  AlertCircle,
  RefreshCw,
  ArrowRight,
  ShieldAlert,
  AlertTriangle,
  CheckCircle2,
  Calendar,
  BookOpen,
  Sun,
  Moon,
  Monitor,
} from 'lucide-react';

interface HeaderProps {
  currentUser: User | null;
  onOpenLoginModal: () => void;
  onLogout: () => void;
  activeSemester: string;
  onChangeSemester: (sem: string) => void;
  onSwitchView: (view: string) => void;
  onUpdateUser?: (id: string, userData: UpdateUserPayload) => Promise<{ success: boolean; message: string; data?: User }>;
  showToast?: (msg: string) => void;
  schedule?: ThoiKhoaBieu[];
  retakes?: ThiLaiHocLai[];
  trainingPoints?: any[];
  students?: SinhVien[];
  subjects?: MonHoc[];
}

function getNameInitials(name?: string): string {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'TD';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export const Header: React.FC<HeaderProps> = ({
  currentUser,
  onOpenLoginModal,
  onLogout,
  onSwitchView,
  onUpdateUser,
  showToast,
  schedule = [],
  retakes = [],
  students = [],
  subjects = [],
}) => {
  const { theme, isDark, toggleTheme, setTheme } = useTheme();
  const [isDropdownOpen, setIsDropdownOpen] = useState<boolean>(false);
  const [isChangePasswordModalOpen, setIsChangePasswordModalOpen] = useState<boolean>(false);
  const [isNotificationOpen, setIsNotificationOpen] = useState<boolean>(false);
  const [avatarFailed, setAvatarFailed] = useState<boolean>(false);
  const [attendanceList, setAttendanceList] = useState<DiemDanh[]>([]);
  const [examNotices, setExamNotices] = useState<ThongBaoKiemTra[]>([]);
  const [readNotiIds, setReadNotiIds] = useState<string[]>(() => {
    try {
      const key = `read_noti_${currentUser?.id || currentUser?.username || 'guest'}`;
      const saved = localStorage.getItem(key);
      const parsed = saved ? JSON.parse(saved) : [];
      return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
    } catch {
      return [];
    }
  });
  const [oldPassword, setOldPassword] = useState<string>('');
  const [newPassword, setNewPassword] = useState<string>('');
  const [confirmPassword, setConfirmPassword] = useState<string>('');
  const [showOldPw, setShowOldPw] = useState<boolean>(false);
  const [showNewPw, setShowNewPw] = useState<boolean>(false);
  const [showConfirmPw, setShowConfirmPw] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const notificationRef = useRef<HTMLDivElement>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  const normalizedUserStudentCode = (currentUser?.studentCode || currentUser?.username || '').trim().toLowerCase();
  const matchedStudent =
    currentUser?.role === 'STUDENT' && Array.isArray(students) && normalizedUserStudentCode
      ? students.find(
          (s) => (s?.maSV || '').trim().toLowerCase() === normalizedUserStudentCode
        ) || null
      : null;

  const rawAvatarUrl = (currentUser?.avatar || matchedStudent?.avatar || '').trim();
  const hasValidAvatar = Boolean(rawAvatarUrl) && !avatarFailed;

  useEffect(() => {
    setAvatarFailed(false);
  }, [rawAvatarUrl]);

  useEffect(() => {
    let isMounted = true;
    const fetchBellData = async () => {
      try {
        const [resAtt, resNotice] = await Promise.all([
          apiService.getAttendance(),
          apiService.getExamNotices(),
        ]);
        if (isMounted) {
          if (resAtt?.success) setAttendanceList(Array.isArray(resAtt.data) ? resAtt.data : []);
          if (resNotice?.success) setExamNotices(Array.isArray(resNotice.data) ? resNotice.data : []);
        }
      } catch {
        // ignore background bell fetch errors
      }
    };
    fetchBellData();
    const handleUpdate = () => {
      if (isMounted) fetchBellData();
    };
    window.addEventListener('app-data-updated', handleUpdate);
    window.addEventListener('attendance-updated', handleUpdate);
    window.addEventListener('exam-notices-updated', handleUpdate);
    return () => {
      isMounted = false;
      window.removeEventListener('app-data-updated', handleUpdate);
      window.removeEventListener('attendance-updated', handleUpdate);
      window.removeEventListener('exam-notices-updated', handleUpdate);
    };
  }, [currentUser]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsDropdownOpen(false);
      }
      if (notificationRef.current && !notificationRef.current.contains(event.target as Node)) {
        setIsNotificationOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const getRoleLabel = (role?: UserRole) => {
    switch (role) {
      case 'ADMIN':
        return 'Quản trị viên';
      case 'LECTURER':
        return 'Giảng viên';
      case 'STUDENT':
        return 'Sinh viên';
      default:
        return 'Khách';
    }
  };

  const handleAvatarFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      if (showToast) showToast('Vui lòng chọn tệp hình ảnh hợp lệ (PNG, JPG, WEBP)!');
      return;
    }
    try {
      let isCompressed = false;
      if (file.size > 5 * 1024 * 1024) {
        if (showToast) showToast('Ảnh vượt quá 5MB. Hệ thống đang tối ưu & nén dung lượng ảnh...');
        isCompressed = true;
      }
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (evt) => {
          const img = new Image();
          img.onload = () => {
            const canvas = document.createElement('canvas');
            let width = img.width;
            let height = img.height;
            const maxDimension = 800;
            if (width > maxDimension || height > maxDimension) {
              if (width > height) {
                height = Math.round((height * maxDimension) / width);
                width = maxDimension;
              } else {
                width = Math.round((width * maxDimension) / height);
                height = maxDimension;
              }
            }
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            if (!ctx) {
              resolve(evt.target?.result as string);
              return;
            }
            ctx.drawImage(img, 0, 0, width, height);
            const quality = file.size > 5 * 1024 * 1024 ? 0.6 : 0.85;
            const compressedUrl = canvas.toDataURL('image/jpeg', quality);
            resolve(compressedUrl);
          };
          img.onerror = () => reject(new Error('Lỗi xử lý hình ảnh'));
          img.src = evt.target?.result as string;
        };
        reader.onerror = () => reject(new Error('Lỗi đọc tệp'));
        reader.readAsDataURL(file);
      });
      if (currentUser && onUpdateUser) {
        const res = await onUpdateUser(currentUser.id, { avatar: dataUrl });
        if (res.success && showToast) {
          showToast(
            isCompressed
              ? 'Đã tự động nén dung lượng và cập nhật hình đại diện thành công!'
              : 'Đổi hình đại diện thành công!'
          );
        }
      }
    } catch {
      if (showToast) showToast('Đã có lỗi xảy ra khi xử lý ảnh đại diện!');
    }
    setIsDropdownOpen(false);
    e.target.value = '';
  };

  const handleChangePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!currentUser) return;
    if (!oldPassword.trim()) {
      setErrorMsg('Vui lòng nhập mật khẩu cũ!');
      return;
    }
    if (!newPassword.trim() || newPassword.trim().length < 8) {
      setErrorMsg('Mật khẩu mới phải có ít nhất 8 ký tự!');
      return;
    }
    if (newPassword.trim() !== confirmPassword.trim()) {
      setErrorMsg('Mật khẩu mới và xác nhận mật khẩu không trùng khớp!');
      return;
    }
    setIsSubmitting(true);
    try {
      if (onUpdateUser) {
        const res = await onUpdateUser(currentUser.id, {
          currentPassword: oldPassword.trim(),
          password: newPassword.trim(),
        });
        if (res.success) {
          if (showToast) showToast('Đổi mật khẩu thành công!');
          setIsChangePasswordModalOpen(false);
          setOldPassword('');
          setNewPassword('');
          setConfirmPassword('');
        } else {
          setErrorMsg(res.message || 'Thay đổi mật khẩu thất bại!');
        }
      }
    } catch {
      setErrorMsg('Đã xảy ra lỗi khi đổi mật khẩu.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const currentPeriod = getAcademicPeriod();
  const currentActiveSemCode = currentPeriod.semester;
  const currentAcademicYear = currentPeriod.academicYear;
  const studentCode =
    currentUser?.studentCode || (currentUser?.role === 'STUDENT' ? currentUser.username : '');

  const notifications = React.useMemo(() => {
    const list: {
      id: string;
      type: 'DANGER' | 'WARNING' | 'EXAM' | 'RETAKE' | 'INFO';
      title: string;
      content: string;
      time: string;
      tag: string;
    }[] = [];
    if (currentUser?.role === 'STUDENT') {
      const currentSemCourses = (schedule || []).filter((sch) => {
        const schHk = sch.hocKy || 'HK1';
        return schHk === currentActiveSemCode || schHk.includes(currentActiveSemCode);
      });
      const courseMap = new Map<string, { maMH: string; tenMH: string; soTinChi: number }>();
      currentSemCourses.forEach((c) => {
        if (c.maMH && !courseMap.has(c.maMH)) {
          courseMap.set(c.maMH, {
            maMH: c.maMH,
            tenMH: c.tenMH || c.maMH,
            soTinChi: c.soTinChi || 3,
          });
        }
      });
      if ((subjects || []).length > 0) {
        const matchingSubs = subjects.filter(
          (mh) =>
            (!mh.hocKy || mh.hocKy === currentActiveSemCode) &&
            (!mh.namHoc || mh.namHoc === currentAcademicYear)
        );
        const targetSubs = matchingSubs.length > 0 ? matchingSubs : subjects;
        targetSubs.forEach((mh) => {
          if (!courseMap.has(mh.maMH)) {
            courseMap.set(mh.maMH, {
              maMH: mh.maMH,
              tenMH: mh.tenMH,
              soTinChi: mh.soTinChi || 3,
            });
          }
        });
      }
      const svAtt = (attendanceList || []).filter(
        (a) => studentCode && a.maSV?.trim().toLowerCase() === studentCode.trim().toLowerCase()
      );
      svAtt.forEach((a) => {
        if (a.maMH && !courseMap.has(a.maMH)) {
          courseMap.set(a.maMH, {
            maMH: a.maMH,
            tenMH: a.tenMH || a.maMH,
            soTinChi: 3,
          });
        }
      });
      if (courseMap.size === 0) {
        (schedule || []).forEach((sch) => {
          if (sch.maMH && !courseMap.has(sch.maMH)) {
            courseMap.set(sch.maMH, {
              maMH: sch.maMH,
              tenMH: sch.tenMH || sch.maMH,
              soTinChi: sch.soTinChi || 3,
            });
          }
        });
      }
      courseMap.forEach((c) => {
        const safeCredits = Number(c.soTinChi) > 0 ? Number(c.soTinChi) : 3;
        const totalPeriods = safeCredits * 15;
        const courseAtt = svAtt.filter((a) => a.maMH === c.maMH);
        const missed = courseAtt.reduce((sum, curr) => sum + Number(curr.soTietNghi || 0), 0);
        const pct = totalPeriods > 0 ? (missed / totalPeriods) * 100 : 0;
        if (pct >= 20) {
          list.push({
            id: `abs-danger-${c.maMH}`,
            type: 'DANGER',
            title: `Cảnh báo cấm thi (vắng 20%)`,
            content: `Môn ${c.tenMH} (${c.maMH}): Đã vắng ${missed}/${totalPeriods} tiết (${pct.toFixed(1)}%). Cấm thi môn học này, cần liên hệ Giảng viên gấp!`,
            time: `Học kỳ ${currentActiveSemCode}`,
            tag: 'CẤM THI',
          });
        } else if (pct >= 10) {
          list.push({
            id: `abs-warn-${c.maMH}`,
            type: 'WARNING',
            title: `Cảnh báo vắng học (>10%)`,
            content: `Môn ${c.tenMH} (${c.maMH}): Đã vắng ${missed}/${totalPeriods} tiết (${pct.toFixed(1)}%). Dưới ngưỡng 20%, cần đi học đầy đủ.`,
            time: `Học kỳ ${currentActiveSemCode}`,
            tag: 'CẢNH BÁO VẮNG',
          });
        }
      });
      const courseCodes = new Set(courseMap.keys());
      (schedule || []).forEach((s) => s.maMH && courseCodes.add(s.maMH));
      (subjects || []).forEach((s) => s.maMH && courseCodes.add(s.maMH));
      svAtt.forEach((a) => a.maMH && courseCodes.add(a.maMH));

      (examNotices || []).forEach((n) => {
        if (!n.maMH || courseCodes.size === 0 || courseCodes.has(n.maMH)) {
          list.push({
            id: `exam-${n.id}`,
            type: 'EXAM',
            title: `Lịch kiểm tra: ${n.tieuDe}`,
            content: `Môn ${n.tenMH || n.maMH} (${n.loai === '15_PHUT' ? 'KT 15 Phút' : 'KT Giữa Kỳ'}). Ngày: ${n.ngayKiemTra || 'Sắp tới'}. ${n.noiDung || ''}`,
            time: `Tuần ${n.tuanKiemTra || 'hiện tại'}`,
            tag: 'LỊCH KIỂM TRA',
          });
        }
      });
      const svRetakes = (retakes || []).filter(
        (r) => studentCode && (r?.maSV || '').trim().toLowerCase() === studentCode.trim().toLowerCase()
      );
      svRetakes.forEach((r) => {
        const fee = Number(r.phiDiem || 0);
        list.push({
          id: `retake-${r.id}`,
          type: 'RETAKE',
          title: `Đơn ${r.loaiDangKy === 'THI_LAI' ? 'Thi lại' : 'Học lại'}: ${r.tenMH}`,
          content: `Môn ${r.tenMH} (${r.maMH}) - Trạng thái: ${!fee ? 'Chờ Admin/Phòng Đào tạo điền lệ phí' : `Lệ phí: ${fee.toLocaleString()} VNĐ`}`,
          time: `${r.hocKy || currentActiveSemCode}`,
          tag: 'THI LẠI',
        });
      });
      if (list.length === 0) {
        list.push({
          id: 'good-status',
          type: 'INFO',
          title: 'Tiến trình chuyên cần tốt',
          content: `Tất cả các môn học thuộc Học kỳ ${currentActiveSemCode} đều đạt tỷ lệ đi học tốt (vắng < 10%). Chúc bạn học tốt!`,
          time: `Học kỳ ${currentActiveSemCode}`,
          tag: 'ĐẢM BẢO',
        });
      }
    } else {
      (retakes || []).forEach((r) => {
        list.push({
          id: `admin-retake-${r.id}`,
          type: 'RETAKE',
          title: `Đơn đăng ký: ${r.hoTenSV || r.maSV}`,
          content: `Sinh viên ${r.hoTenSV || r.maSV} (${r.maSV}) đã đăng ký ${r.loaiDangKy === 'THI_LAI' ? 'thi lại' : 'học lại'} môn ${r.tenMH} (${r.maMH}). ${!r.phiDiem || r.phiDiem === 0 ? 'Trạng thái: Chờ Admin bổ sung lệ phí.' : `Lệ phí: ${r.phiDiem.toLocaleString()} VNĐ`}`,
          time: r.ngayDangKy || `${r.hocKy || currentActiveSemCode}`,
          tag: r.loaiDangKy === 'THI_LAI' ? 'THI LẠI' : 'HỌC LẠI',
        });
      });
      if (list.length === 0) {
        list.push({
          id: 'admin-empty-retake',
          type: 'INFO',
          title: 'Không có đơn mới',
          content: 'Hiện chưa có sinh viên nào đăng ký thi lại hoặc học lại.',
          time: 'Hệ thống',
          tag: 'THÔNG BÁO',
        });
      }
    }
    return list;
  }, [currentUser, studentCode, schedule, attendanceList, examNotices, retakes, currentActiveSemCode, currentAcademicYear, subjects]);

  const unreadNotifications = React.useMemo(() => {
    return notifications.filter((n) => !readNotiIds.includes(n.id) && n.type !== 'INFO');
  }, [notifications, readNotiIds]);
  const unreadCount = unreadNotifications.length;

  const handleToggleNotifications = () => {
    if (!isNotificationOpen) {
      const allCurrentIds = notifications.map((n) => n.id);
      setReadNotiIds((prev) => {
        const merged = Array.from(new Set([...prev, ...allCurrentIds]));
        try {
          const key = `read_noti_${currentUser?.id || currentUser?.username || 'guest'}`;
          localStorage.setItem(key, JSON.stringify(merged));
        } catch {
          // ignore
        }
        return merged;
      });
    }
    setIsNotificationOpen((prev) => !prev);
  };

  const handleGoToDashboard = () => {
    onSwitchView('dashboard');
    try {
      localStorage.setItem('app_current_view', 'dashboard');
    } catch {
      // ignore
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const renderUserAvatar = (sizeClass: string, textClass: string) =>
    hasValidAvatar ? (
      <img
        src={rawAvatarUrl}
        alt={currentUser?.fullName || 'Tài khoản'}
        referrerPolicy="no-referrer"
        onError={() => setAvatarFailed(true)}
        className={`${sizeClass} rounded-lg object-cover border border-slate-200 dark:border-slate-700 shrink-0`}
      />
    ) : (
      <div
        aria-hidden="true"
        className={`${sizeClass} ${textClass} rounded-lg bg-blue-50 dark:bg-blue-950/70 border border-blue-200 dark:border-blue-800/80 text-blue-700 dark:text-blue-300 font-bold flex items-center justify-center shrink-0`}
      >
        {getNameInitials(currentUser?.fullName || currentUser?.username)}
      </div>
    );

  return (
    <header
      id="app-header"
      className="sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200/90 dark:border-slate-800 h-14 px-4 lg:px-6 transition-colors"
    >
      <div className="flex items-center justify-between gap-6 h-full max-w-full">
        {/* Zone 1: Brand Wordmark */}
        <div
          id="header-brand-logo"
          onClick={handleGoToDashboard}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              handleGoToDashboard();
            }
          }}
          role="button"
          tabIndex={0}
          title="Về trang tổng quan"
          aria-label="Về trang tổng quan"
          className="flex items-center gap-2.5 cursor-pointer select-none group shrink-0 outline-hidden focus-visible:ring-2 focus-visible:ring-blue-600 rounded-lg py-1"
        >
          <img
            src="/logo-truong.svg"
            alt="Logo Trường ĐH Trần Đại Nghĩa"
            className="w-7 h-7 object-contain shrink-0"
            referrerPolicy="no-referrer"
          />
          <span className="inline-flex items-baseline gap-1 text-base font-extrabold tracking-tight text-slate-900 dark:text-white whitespace-nowrap">
            <span>TDNU</span>
            <span className="text-blue-700 dark:text-blue-400">EDU</span>
          </span>
        </div>

        {/* Zone 2: Clean Academic Period Context */}
        <div className="hidden md:flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 font-medium">
          <Calendar className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
          <span>Học kỳ hiện hành</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
            {currentActiveSemCode}
          </span>
          {currentAcademicYear && (
            <>
              <span aria-hidden="true">/</span>
              <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                {currentAcademicYear}
              </span>
            </>
          )}
        </div>

        <input
          type="file"
          ref={avatarInputRef}
          accept="image/*"
          className="hidden"
          onChange={handleAvatarFileSelect}
        />

        {/* Zone 3: Actions */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            id="btn-theme-toggle"
            type="button"
            onClick={toggleTheme}
            className="w-9 h-9 inline-flex items-center justify-center text-slate-600 hover:text-slate-900 dark:text-amber-300 dark:hover:text-amber-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
            title={`Chuyển chế độ ${isDark ? 'Sáng' : 'Tối'}`}
            aria-label="Chuyển chế độ giao diện Sáng / Tối"
          >
            {isDark ? (
              <Sun className="w-4 h-4 text-amber-400" />
            ) : (
              <Moon className="w-4 h-4" />
            )}
          </button>

          {/* Notifications */}
          <div className="relative" ref={notificationRef}>
            <button
              type="button"
              onClick={handleToggleNotifications}
              className="relative w-9 h-9 inline-flex items-center justify-center text-slate-600 hover:text-slate-900 dark:text-slate-200 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
              title="Thông báo hệ thống"
              aria-label="Thông báo hệ thống"
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute top-1 right-1 px-1 text-[9px] font-bold text-white bg-rose-600 rounded-full min-w-[15px] h-[15px] inline-flex items-center justify-center tabular-nums">
                  {unreadCount}
                </span>
              )}
            </button>
            {isNotificationOpen && (
              <div className="absolute right-0 mt-2 w-80 sm:w-96 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl dark:shadow-black/60 z-50 overflow-hidden">
                <div className="px-4 py-3 bg-slate-50/80 dark:bg-slate-800/80 flex items-center justify-between border-b border-slate-200 dark:border-slate-700">
                  <span className="font-semibold text-xs text-slate-900 dark:text-white">
                    {currentUser?.role === 'STUDENT'
                      ? `Thông báo (${currentActiveSemCode})`
                      : 'Đơn đăng ký Thi lại / Học lại'}
                  </span>
                  <span className="text-[11px] font-mono font-semibold text-slate-500 dark:text-slate-300 tabular-nums">
                    {notifications.length} mục
                  </span>
                </div>
                <div className="max-h-80 overflow-y-auto p-2.5 space-y-1.5">
                  {notifications.map((noti) => {
                    const isRead = readNotiIds.includes(noti.id);
                    return (
                      <div
                        key={noti.id}
                        className={`p-3 rounded-lg border text-xs space-y-1 transition-colors ${
                          isRead
                            ? 'opacity-80 bg-slate-50/60 dark:bg-slate-800/40 border-slate-200/80 dark:border-slate-800 text-slate-600 dark:text-slate-300'
                            : 'bg-white dark:bg-slate-800/90 border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 font-semibold">
                          <span className="line-clamp-1 flex items-center gap-1.5 text-xs text-slate-900 dark:text-slate-100">
                            {noti.type === 'DANGER' && <ShieldAlert className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />}
                            {noti.type === 'WARNING' && <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />}
                            {noti.type === 'EXAM' && <BookOpen className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />}
                            {noti.type === 'INFO' && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />}
                            {noti.title}
                          </span>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400 font-normal shrink-0 tabular-nums">
                            {noti.time}
                          </span>
                        </div>
                        <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">{noti.content}</p>
                      </div>
                    );
                  })}
                </div>
                <div className="p-2.5 bg-slate-50/80 dark:bg-slate-800/80 border-t border-slate-200 dark:border-slate-700 text-center">
                  <button
                    type="button"
                    onClick={() => {
                      setIsNotificationOpen(false);
                      onSwitchView('dashboard');
                    }}
                    className="w-full py-1.5 text-xs text-blue-700 dark:text-blue-300 hover:underline font-semibold flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <span>Xem toàn bộ thông báo trong Báo cáo</span>
                    <ArrowRight className="w-3 h-3" />
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* User Profile */}
          {currentUser ? (
            <div className="flex items-center gap-2 pl-2 border-l border-slate-200 dark:border-slate-800 relative" ref={dropdownRef}>
              <button
                type="button"
                onClick={() => setIsDropdownOpen(!isDropdownOpen)}
                className="flex items-center gap-2.5 py-1 px-1.5 rounded-xl hover:bg-slate-100/80 dark:hover:bg-slate-800 transition-colors cursor-pointer focus:outline-none"
                title="Tùy chọn tài khoản"
              >
                {renderUserAvatar('w-8 h-8', 'text-xs')}
                <div className="hidden sm:flex flex-col items-start text-left leading-tight">
                  <span className="text-xs font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                    {currentUser.fullName}
                  </span>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    {getRoleLabel(currentUser.role)}
                  </span>
                </div>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 dark:text-slate-400" />
              </button>

              {isDropdownOpen && (
                <div className="absolute right-0 top-12 w-64 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl dark:shadow-black/60 py-1.5 z-50 overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50">
                    <div className="flex items-center gap-3">
                      {renderUserAvatar('w-9 h-9', 'text-xs')}
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          {currentUser.fullName}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {currentUser.email || currentUser.username} · {getRoleLabel(currentUser.role)}
                        </p>
                      </div>
                    </div>
                  </div>
                  <div className="py-1 text-xs font-medium">
                    {currentUser.role === 'ADMIN' && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setIsDropdownOpen(false);
                            onSwitchView('admin');
                          }}
                          className="w-full text-left px-4 py-2.5 flex items-center gap-2.5 text-blue-700 dark:text-blue-400 hover:bg-blue-50/80 dark:hover:bg-blue-950/40 transition-colors cursor-pointer"
                        >
                          <ShieldAlert className="w-4 h-4 shrink-0" />
                          <div className="min-w-0">
                            <span className="font-semibold block">Admin Console</span>
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                              Người dùng, import & sao lưu
                            </span>
                          </div>
                        </button>
                        <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        avatarInputRef.current?.click();
                      }}
                      className="w-full text-left px-4 py-2 flex items-center gap-2.5 text-slate-700 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800/80 hover:text-blue-700 dark:hover:text-blue-300 transition-colors cursor-pointer"
                    >
                      <Camera className="w-4 h-4 text-slate-400" />
                      <div>
                        <span className="font-medium block">Đổi hình đại diện</span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          Tải ảnh từ thiết bị
                        </span>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setIsDropdownOpen(false);
                        setErrorMsg(null);
                        setOldPassword('');
                        setNewPassword('');
                        setConfirmPassword('');
                        setIsChangePasswordModalOpen(true);
                      }}
                      className="w-full text-left px-4 py-2 flex items-center gap-2.5 text-slate-700 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800/80 hover:text-blue-700 dark:hover:text-blue-300 transition-colors cursor-pointer"
                    >
                      <KeyRound className="w-4 h-4 text-slate-400" />
                      <div>
                        <span className="font-medium block">Đổi mật khẩu</span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          Yêu cầu mật khẩu cũ
                        </span>
                      </div>
                    </button>

                    <div className="my-1 border-t border-slate-100 dark:border-slate-800" />

                    {/* Theme Selector Section */}
                    <div className="px-4 py-2">
                      <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 block mb-1.5">
                        Giao diện hiển thị
                      </span>
                      <div className="grid grid-cols-3 gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg">
                        <button
                          type="button"
                          onClick={() => setTheme('light')}
                          className={`flex items-center justify-center gap-1 py-1.5 px-2 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                            theme === 'light'
                              ? 'bg-white dark:bg-slate-700 text-blue-700 dark:text-blue-300 shadow-xs'
                              : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                          }`}
                          title="Chế độ Sáng"
                        >
                          <Sun className="w-3.5 h-3.5" />
                          <span>Sáng</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setTheme('dark')}
                          className={`flex items-center justify-center gap-1 py-1.5 px-2 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                            theme === 'dark'
                              ? 'bg-white dark:bg-slate-700 text-blue-700 dark:text-blue-300 shadow-xs'
                              : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                          }`}
                          title="Chế độ Tối"
                        >
                          <Moon className="w-3.5 h-3.5" />
                          <span>Tối</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setTheme('system')}
                          className={`flex items-center justify-center gap-1 py-1.5 px-2 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                            theme === 'system'
                              ? 'bg-white dark:bg-slate-700 text-blue-700 dark:text-blue-300 shadow-xs'
                              : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                          }`}
                          title="Theo hệ điều hành"
                        >
                          <Monitor className="w-3.5 h-3.5" />
                          <span>Tự động</span>
                        </button>
                      </div>
                    </div>

                    <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                    <button
                      type="button"
                      onClick={() => {
                        setIsDropdownOpen(false);
                        onLogout();
                      }}
                      className="w-full text-left px-4 py-2.5 flex items-center gap-2.5 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition-colors cursor-pointer font-medium"
                    >
                      <LogOut className="w-4 h-4" />
                      <span>Đăng xuất</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <button
              id="btn-login-open"
              type="button"
              onClick={onOpenLoginModal}
              className="inline-flex items-center gap-2 text-xs font-semibold bg-blue-700 hover:bg-blue-800 text-white px-4 py-2 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Đăng nhập
            </button>
          )}
        </div>
      </div>

      {isChangePasswordModalOpen &&
        currentUser &&
        createPortal(
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="modal-change-password-title"
          >
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-6 shadow-xl relative">
              <button
                type="button"
                onClick={() => setIsChangePasswordModalOpen(false)}
                aria-label="Đóng hộp thoại đổi mật khẩu"
                className="absolute top-4 right-4 p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
              <h3 id="modal-change-password-title" className="text-base font-bold text-slate-900 dark:text-white mb-4">
                Đổi mật khẩu tài khoản
              </h3>
              {errorMsg && (
                <div className="mb-4 p-3 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 text-xs flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
                  <span>{errorMsg}</span>
                </div>
              )}
              <form onSubmit={handleChangePasswordSubmit} className="space-y-4 text-xs">
                <div>
                  <label className="font-medium block mb-1.5 text-slate-700 dark:text-slate-300">
                    Mật khẩu hiện tại <span className="text-rose-600">*</span>
                  </label>
                  <div className="relative">
                    <input
                      type={showOldPw ? 'text' : 'password'}
                      value={oldPassword}
                      onChange={(e) => setOldPassword(e.target.value)}
                      placeholder="Nhập mật khẩu hiện tại"
                      className="w-full h-10 px-3 pr-9 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowOldPw(!showOldPw)}
                      aria-label={showOldPw ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                      className="absolute right-3 top-3 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                    >
                      {showOldPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                <div>
                  <label className="font-medium block mb-1.5 text-slate-700 dark:text-slate-300">
                    Mật khẩu mới <span className="text-rose-600">*</span>
                  </label>
                  <div className="relative">
                    <input
                      type={showNewPw ? 'text' : 'password'}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="Nhập mật khẩu mới (ít nhất 4 ký tự)"
                      className="w-full h-10 px-3 pr-9 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPw(!showNewPw)}
                      aria-label={showNewPw ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                      className="absolute right-3 top-3 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                    >
                      {showNewPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                <div>
                  <label className="font-medium block mb-1.5 text-slate-700 dark:text-slate-300">
                    Xác nhận mật khẩu mới <span className="text-rose-600">*</span>
                  </label>
                  <div className="relative">
                    <input
                      type={showConfirmPw ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Nhập lại mật khẩu mới"
                      className="w-full h-10 px-3 pr-9 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPw(!showConfirmPw)}
                      aria-label={showConfirmPw ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                      className="absolute right-3 top-3 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                    >
                      {showConfirmPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                <div className="pt-3 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => setIsChangePasswordModalOpen(false)}
                    className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium text-xs hover:bg-slate-50 transition-colors cursor-pointer"
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white font-medium text-xs transition-colors cursor-pointer flex items-center gap-1.5"
                  >
                    {isSubmitting ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        <span>Đang lưu...</span>
                      </>
                    ) : (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>Xác nhận đổi mật khẩu</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div>,
          document.body
        )}
    </header>
  );
};
