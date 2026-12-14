import React, { useState, useEffect, useMemo, useRef } from 'react';
import { User, CreateUserPayload, UpdateUserPayload, SinhVien, Diem, RenLuyen, ThoiKhoaBieu, ThiLaiHocLai, UserRole, UserPermission, GpaSummary, MonHoc, HocKy, NamHoc, FacultyCatalogItem } from './types';
import { apiService, clearAuthToken, getAuthToken } from './services/apiService';
import {
  clientSyncService,
  applyStudentSyncToStudents,
  applyStudentSyncToUsers,
  applyStudentSyncToGrades,
  applyStudentSyncToTraining,
  applyStudentSyncToSchedule,
  applyStudentSyncToRetakes,
  applyUserSyncToUsers,
  applyStaffRenameToSchedule,
  applyStaffRenameToTraining,
  applySubjectSyncToGrades,
  applySubjectSyncToSchedule,
  applySubjectSyncToRetakes,
} from './services/clientSyncService';
import { Header } from './components/Header';
import { Sidebar } from './components/Sidebar';
import { LoginModal } from './components/LoginModal';
import { LoginScreen } from './components/auth/LoginScreen';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { ConfirmDialog } from './components/common';
import { UserManagementModule } from './components/admin/UserManagementModule';
import { StudentProfileModule } from './components/profile/StudentProfileModule';
import { StudentFullProfileView, ProfileTabKey } from './components/profile/StudentFullProfileView';
import { GradeManagementModule } from './components/grades/GradeManagementModule';
import { TrainingPointModule } from './components/training/TrainingPointModule';
import { ScheduleModule } from './components/schedule/ScheduleModule';
import { RetakeModule } from './components/retake/RetakeModule';
import { ReportsModule } from './components/reports/ReportsModule';
import { SubjectListModule } from './components/subjects/SubjectListModule';
import { AdminLayout } from './components/layouts/AdminLayout';
import { AdminOverviewModule } from './components/admin/AdminOverviewModule';
import { AdminCatalogsModule } from './components/admin/AdminCatalogsModule';
import { ImportWizard } from './components/admin/ImportWizard';
import { AdminBackupModule } from './components/admin/AdminBackupModule';
import { AdminAuditLogsModule } from './components/admin/AdminAuditLogsModule';
import { getAcademicPeriod } from './utils/academicCalendar';
import { parseRouteFromPath, getRouteMeta, updateBrowserUrl } from './utils/navigation';
import { normalizeClassName } from './utils/classHelper';
import { motion, AnimatePresence } from 'motion/react';

function persistCurrentUserSafely(user: User | null): void {
  try {
    if (!user) {
      localStorage.removeItem('app_current_user');
      localStorage.removeItem('app_last_activity_time');
      return;
    }
    const avatarVal = typeof user.avatar === 'string' ? user.avatar : undefined;
    const safeUser: User = {
      id: user.id,
      username: user.username,
      fullName: user.fullName,
      role: user.role,
      email: user.email,
      avatar: avatarVal && (avatarVal.length > 4096 || avatarVal.startsWith('data:')) ? undefined : avatarVal,
      studentCode: user.studentCode,
      faculty: user.faculty,
      status: user.status,
      permissions: user.permissions,
      createdAt: user.createdAt,
    };
    localStorage.setItem('app_current_user', JSON.stringify(safeUser));
    localStorage.setItem('app_last_activity_time', String(Date.now()));
  } catch {
    try {
      localStorage.removeItem('app_current_user');
      if (user) {
        localStorage.setItem(
          'app_current_user',
          JSON.stringify({
            id: user.id,
            username: user.username,
            fullName: user.fullName,
            role: user.role,
            studentCode: user.studentCode,
            status: user.status,
          })
        );
        localStorage.setItem('app_last_activity_time', String(Date.now()));
      }
    } catch {
      // ignore storage quota/privacy mode errors
    }
  }
}

export default function App() {
  // Initial route resolution from window.location.pathname
  const initialRoute = typeof window !== 'undefined' ? parseRouteFromPath(window.location.pathname) : { view: 'dashboard' };

  // Restore cached user display profile and verify live HttpOnly cookie session via /api/auth/me
  const [currentUser, setCurrentUser] = useState<User | null>(() => {
    try {
      const savedUserStr = localStorage.getItem('app_current_user');
      const savedActivityStr = localStorage.getItem('app_last_activity_time');
      if (savedUserStr && savedActivityStr) {
        const lastActivity = parseInt(savedActivityStr, 10);
        const now = Date.now();
        const TEN_MINUTES_MS = 10 * 60 * 1000;
        if (now - lastActivity > TEN_MINUTES_MS) {
          localStorage.removeItem('app_current_user');
          localStorage.removeItem('app_last_activity_time');
          clearAuthToken();
          return null;
        }
        localStorage.setItem('app_last_activity_time', String(now));
        return JSON.parse(savedUserStr);
      } else if (savedUserStr) {
        localStorage.setItem('app_last_activity_time', String(Date.now()));
        return JSON.parse(savedUserStr);
      }
    } catch {
      // ignore JSON parse errors
    }
    return null;
  });

  // Track explicit user login during this mount to prevent a slow initial /api/auth/me 401 from wiping a fresh login
  const hasManualLoginRef = useRef<boolean>(false);

  // Verify HttpOnly cookie session with server on initial load
  useEffect(() => {
    let active = true;
    apiService.getMe().then((res) => {
      if (!active) return;
      if (res?.success && res.data) {
        setCurrentUser(res.data);
      } else if (!hasManualLoginRef.current && !getAuthToken()) {
        clearAuthToken();
        setCurrentUser(null);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // Restore current view on F5 / reload or direct URL route
  const [currentView, setCurrentView] = useState<string>(() => {
    const validPersistedViews = new Set([
      'dashboard',
      'students',
      'students-builder',
      'students-quality',
      'schedule',
      'grades',
      'training',
      'subjects',
      'retakes',
      'retake',
      'reports',
      'admin',
      'users',
    ]);
    if (typeof window !== 'undefined' && window.location.pathname !== '/') {
      return validPersistedViews.has(initialRoute.view) ? initialRoute.view : 'dashboard';
    }
    try {
      const savedView = localStorage.getItem('app_current_view');
      if (savedView && validPersistedViews.has(savedView)) {
        return savedView;
      }
      return validPersistedViews.has(initialRoute.view) ? initialRoute.view : 'dashboard';
    } catch {
      return validPersistedViews.has(initialRoute.view) ? initialRoute.view : 'dashboard';
    }
  });

  // Restore admin sub-tab on F5 / reload or direct URL route
  const [adminSubTab, setAdminSubTab] = useState<string>(() => {
    if (initialRoute.adminTab) {
      return initialRoute.adminTab;
    }
    try {
      const savedAdminTab = localStorage.getItem('app_admin_subtab');
      return savedAdminTab || 'admin-overview';
    } catch {
      return 'admin-overview';
    }
  });
  const [activeSemester, setActiveSemester] = useState<string>(() => getAcademicPeriod().code);
  const [isLoginModalOpen, setIsLoginModalOpen] = useState<boolean>(false);
  const [selectedFullProfile, setSelectedFullProfile] = useState<{ maSV: string; tab?: ProfileTabKey } | null>(null);
  const [openAttendanceTrigger, setOpenAttendanceTrigger] = useState<number>(0);

  // Core Database States
  const [users, setUsers] = useState<User[]>([]);
  const [subjects, setSubjects] = useState<MonHoc[]>([]);
  const [students, setStudents] = useState<SinhVien[]>([]);
  const [grades, setGrades] = useState<Diem[]>([]);
  const [trainingPoints, setTrainingPoints] = useState<RenLuyen[]>([]);
  const [schedule, setSchedule] = useState<ThoiKhoaBieu[]>([]);
  const [retakes, setRetakes] = useState<ThiLaiHocLai[]>([]);
  const [semesters, setSemesters] = useState<HocKy[]>([]);
  const [academicYears, setAcademicYears] = useState<NamHoc[]>([]);
  const [faculties, setFaculties] = useState<FacultyCatalogItem[]>([]);
  const [isLoadingData, setIsLoadingData] = useState<boolean>(false);
  const [dataLoadError, setDataLoadError] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel?: string;
    variant?: 'danger' | 'warning' | 'primary';
    onConfirm: () => Promise<void> | void;
  } | null>(null);
  const [isConfirmSubmitting, setIsConfirmSubmitting] = useState<boolean>(false);

  // Toast Notification
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  useEffect(() => {
    if (currentUser) {
      loadAllData();
    }
  }, [currentUser?.id]);

  // Persist Current User (strips large inline avatars to avoid localStorage QuotaExceededError)
  useEffect(() => {
    persistCurrentUserSafely(currentUser);
  }, [currentUser]);

  // Handle navigation across all modules and update browser address bar
  const handleNavigate = (view: string, adminTab?: string) => {
    const isAttendanceRequest = view === 'attendance';
    const canonicalView =
      view === 'retake' ? 'retakes' : isAttendanceRequest ? 'schedule' : view;
    if (canonicalView !== 'student-detail') {
      setSelectedFullProfile(null);
    }
    if (isAttendanceRequest) {
      setOpenAttendanceTrigger((prev) => prev + 1);
    }
    if (adminTab) {
      setAdminSubTab(adminTab);
    }
    setCurrentView(canonicalView);
    updateBrowserUrl(canonicalView === 'student-detail' ? 'students' : canonicalView, adminTab || adminSubTab, false);
  };

  const handleOpenFullProfile = (maSV: string, tab: ProfileTabKey = 'GENERAL') => {
    setSelectedFullProfile({ maSV, tab });
    setCurrentView('student-detail');
  };

  // Browser Back & Forward (popstate) event listener
  useEffect(() => {
    const handlePopState = () => {
      const parsed = parseRouteFromPath(window.location.pathname);
      setCurrentView(parsed.view);
      if (parsed.adminTab) {
        setAdminSubTab(parsed.adminTab);
      }
      const meta = getRouteMeta(parsed.view, parsed.adminTab);
      if (meta.title) {
        document.title = meta.title;
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Persist Current View & Admin Tab on change and update Browser URL Bar
  useEffect(() => {
    updateBrowserUrl(currentView, adminSubTab, false);
    try {
      localStorage.setItem('app_current_view', currentView);
    } catch {
      // ignore
    }
  }, [currentView]);

  useEffect(() => {
    if (currentView === 'admin' || currentView === 'users') {
      updateBrowserUrl(currentView, adminSubTab, false);
    }
    try {
      localStorage.setItem('app_admin_subtab', adminSubTab);
    } catch {
      // ignore
    }
  }, [adminSubTab]);

  // 10-Minute Inactivity Auto-Logout Tracker
  useEffect(() => {
    if (!currentUser) return;

    const TEN_MINUTES_MS = 10 * 60 * 1000;

    const updateActivity = () => {
      try {
        localStorage.setItem('app_last_activity_time', String(Date.now()));
      } catch {
        // ignore storage errors
      }
    };

    // User interaction events to reset the inactivity timer
    const activityEvents = ['mousedown', 'keydown', 'scroll', 'touchstart', 'click'];
    activityEvents.forEach((ev) => {
      window.addEventListener(ev, updateActivity, { passive: true });
    });

    // Check every 10 seconds if 10 minutes of inactivity has passed
    const intervalId = setInterval(() => {
      let savedActivityStr: string | null = null;
      try {
        savedActivityStr = localStorage.getItem('app_last_activity_time');
      } catch {
        savedActivityStr = null;
      }
      if (savedActivityStr) {
        const lastActivity = parseInt(savedActivityStr, 10);
        const diff = Date.now() - lastActivity;
        if (diff >= TEN_MINUTES_MS) {
          hasManualLoginRef.current = false;
          clientSyncService.disconnect();
          void apiService.logout();
          setCurrentUser(null);
          try {
            localStorage.removeItem('app_current_user');
            localStorage.removeItem('app_last_activity_time');
          } catch {
            // ignore storage errors
          }
          showToast('Phiên làm việc đã hết hạn sau 10 phút không thao tác. Vui lòng đăng nhập lại.');
        }
      }
    }, 10000);

    return () => {
      activityEvents.forEach((ev) => {
        window.removeEventListener(ev, updateActivity);
      });
      clearInterval(intervalId);
    };
  }, [currentUser]);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 4000);
  };

  const handleLogout = () => {
    hasManualLoginRef.current = false;
    clientSyncService.disconnect();
    void apiService.logout();
    setCurrentUser(null);
    try {
      localStorage.removeItem('app_current_user');
      localStorage.removeItem('app_last_activity_time');
    } catch {
      // ignore storage errors
    }
    showToast('Đã đăng xuất tài khoản');
  };

  // Data Synchronization Service: Realtime cross-module subscription (Grades, Training, Schedule, Retakes, Profile, Users)
  useEffect(() => {
    if (!currentUser?.id) {
      clientSyncService.disconnect();
      return;
    }

    clientSyncService.connect();

    const unsubEvent = clientSyncService.subscribe((event) => {
      if (event.type === 'entity.student.synced') {
        const { maSV, patch } = event;
        const cleanCode = maSV.trim().toLowerCase();
        setStudents((prev) => applyStudentSyncToStudents(prev, maSV, patch));
        setUsers((prev) => applyStudentSyncToUsers(prev, maSV, patch));
        setGrades((prev) => applyStudentSyncToGrades(prev, maSV, patch));
        setTrainingPoints((prev) => applyStudentSyncToTraining(prev, maSV, patch));
        setSchedule((prev) => applyStudentSyncToSchedule(prev, maSV, patch));
        setRetakes((prev) => applyStudentSyncToRetakes(prev, maSV, patch));

        setCurrentUser((prev) => {
          if (!prev) return null;
          const matchesSelf =
            prev.studentCode?.trim().toLowerCase() === cleanCode ||
            prev.username.trim().toLowerCase() === cleanCode;
          if (!matchesSelf) return prev;
          const nextUser: User = {
            ...prev,
            ...(patch.hoTen !== undefined ? { fullName: patch.hoTen } : {}),
            ...(patch.email !== undefined ? { email: patch.email } : {}),
            ...(patch.khoa !== undefined ? { faculty: patch.khoa } : {}),
            ...(patch.avatar !== undefined ? { avatar: patch.avatar } : {}),
          };
          persistCurrentUserSafely(nextUser);
          return nextUser;
        });
      } else if (event.type === 'entity.student.deleted') {
        const cleanCode = event.maSV.trim().toLowerCase();
        setStudents((prev) => prev.filter((s) => s.maSV.trim().toLowerCase() !== cleanCode));
        setGrades((prev) => prev.filter((g) => g.maSV.trim().toLowerCase() !== cleanCode));
        setTrainingPoints((prev) => prev.filter((r) => r.maSV.trim().toLowerCase() !== cleanCode));
        setSchedule((prev) => prev.filter((t) => t.maSV.trim().toLowerCase() !== cleanCode));
        setRetakes((prev) => prev.filter((r) => r.maSV.trim().toLowerCase() !== cleanCode));
      } else if (event.type === 'entity.user.synced') {
        setUsers((prev) => applyUserSyncToUsers(prev, event.userId, event.username, event.patch));

        if (event.staffRename) {
          const { oldFullName, newFullName } = event.staffRename;
          setSchedule((prev) => applyStaffRenameToSchedule(prev, oldFullName, newFullName));
          setTrainingPoints((prev) => applyStaffRenameToTraining(prev, oldFullName, newFullName));
        }

        setCurrentUser((prev) => {
          if (!prev) return null;
          const isSelf =
            prev.id === event.userId ||
            prev.username.trim().toLowerCase() === event.username.trim().toLowerCase();
          if (!isSelf) return prev;
          const nextUser: User = {
            ...prev,
            ...(event.patch.username !== undefined ? { username: event.patch.username } : {}),
            ...(event.patch.fullName !== undefined ? { fullName: event.patch.fullName } : {}),
            ...(event.patch.email !== undefined ? { email: event.patch.email } : {}),
            ...(event.patch.faculty !== undefined ? { faculty: event.patch.faculty } : {}),
            ...(event.patch.avatar !== undefined ? { avatar: event.patch.avatar } : {}),
            ...(event.patch.studentCode !== undefined ? { studentCode: event.patch.studentCode } : {}),
            ...(event.patch.role !== undefined ? { role: event.patch.role as User['role'] } : {}),
            ...(event.patch.status !== undefined ? { status: event.patch.status as User['status'] } : {}),
          };
          persistCurrentUserSafely(nextUser);
          return nextUser;
        });
      } else if (event.type === 'entity.subject.synced') {
        const { maMH, patch } = event;
        const cleanMaMH = maMH.trim().toLowerCase();
        setSubjects((prev) =>
          prev.map((m) =>
            m.maMH.trim().toLowerCase() === cleanMaMH
              ? {
                  ...m,
                  ...(patch.tenMH !== undefined ? { tenMH: patch.tenMH } : {}),
                  ...(patch.soTinChi !== undefined ? { soTinChi: patch.soTinChi } : {}),
                }
              : m
          )
        );
        setGrades((prev) => applySubjectSyncToGrades(prev, maMH, patch));
        setSchedule((prev) => applySubjectSyncToSchedule(prev, maMH, patch));
        setRetakes((prev) => applySubjectSyncToRetakes(prev, maMH, patch));
      } else if (event.type === 'entity.period.synced' || event.type === 'entity.reconciled') {
        loadAllData();
      }
    });

    const unsubReconnect = clientSyncService.onReconnect(() => {
      loadAllData();
    });

    return () => {
      unsubEvent();
      unsubReconnect();
      clientSyncService.disconnect();
    };
  }, [currentUser?.id]);

  const loadAllData = async () => {
    setIsLoadingData(true);
    setDataLoadError(null);
    try {
      const resMe = await apiService.getMe();
      if (resMe.success && resMe.data) {
        setCurrentUser((prev) => {
          if (!prev) return null;
          return { ...prev, ...resMe.data };
        });
      }

      if (currentUser?.role === 'ADMIN') {
        const resUsers = await apiService.getUsers();
        if (resUsers.success && resUsers.data.length > 0) {
          setUsers(resUsers.data);
          setCurrentUser((prev) => {
            if (!prev) return null;
            const fresh = resUsers.data.find(
              (u) => u.id === prev.id || u.username.toLowerCase() === prev.username.toLowerCase()
            );
            return fresh ? fresh : prev;
          });
        }
      }

      const [
        resSub,
        resSv,
        resDiem,
        resRL,
        resTkb,
        resTl,
        resSemesters,
        resAcademicYears,
        resFaculties,
      ] = await Promise.all([
        apiService.getSubjects(),
        apiService.getStudents(),
        apiService.getGrades(),
        apiService.getTrainingPoints(),
        apiService.getSchedule(),
        apiService.getRetakes(),
        apiService.getSemesters(),
        apiService.getAcademicYears(),
        apiService.getFaculties(),
      ]);

      if (resSub.success) setSubjects(Array.isArray(resSub.data) ? resSub.data : []);
      if (resSv.success) setStudents(Array.isArray(resSv.data) ? resSv.data : []);
      if (resDiem.success) setGrades(Array.isArray(resDiem.data) ? resDiem.data : []);
      if (resRL.success) setTrainingPoints(Array.isArray(resRL.data) ? resRL.data : []);
      if (resTkb.success) setSchedule(Array.isArray(resTkb.data) ? resTkb.data : []);
      if (resTl.success) setRetakes(Array.isArray(resTl.data) ? resTl.data : []);
      if (resSemesters.success) setSemesters(Array.isArray(resSemesters.data) ? resSemesters.data : []);
      if (resAcademicYears.success) setAcademicYears(Array.isArray(resAcademicYears.data) ? resAcademicYears.data : []);
      if (resFaculties.success) setFaculties(Array.isArray(resFaculties.data) ? resFaculties.data : []);
      if (resSemesters.success || resAcademicYears.success) {
        setActiveSemester(
          getAcademicPeriod(
            new Date(),
            Array.isArray(resSemesters.data) ? resSemesters.data : [],
            Array.isArray(resAcademicYears.data) ? resAcademicYears.data : []
          ).code
        );
      }

      if (!resSub.success && !resSv.success && !resDiem.success && !resTkb.success) {
        setDataLoadError('Không thể tải dữ liệu từ máy chủ. Vui lòng thử lại.');
      }
    } catch {
      setDataLoadError('Lỗi kết nối máy chủ khi tải dữ liệu.');
    } finally {
      setIsLoadingData(false);
    }
  };

  // User & Permission Management Operations
  const handleRegisterAccount = async (userData: {
    username: string;
    fullName: string;
    role: UserRole;
    email?: string;
    password?: string;
    studentCode?: string;
    faculty?: string;
  }) => {
    const res = await apiService.register(userData);
    if (res.success) {
      showToast(res.message);
      loadAllData();
    }
    return res;
  };

  const handleCreateUser = async (userData: CreateUserPayload) => {
    const res = await apiService.createUser(userData);
    if (res.success) {
      showToast(res.message);
      loadAllData();
    }
    return res;
  };

  const handleUpdateUser = async (id: string, userData: UpdateUserPayload) => {
    const targetUser =
      users.find((u) => u.id === id || u.username === id) ||
      (currentUser && (currentUser.id === id || currentUser.username === id) ? currentUser : undefined);

    const staffRename =
      targetUser?.fullName &&
      userData.fullName &&
      targetUser.fullName.trim().toLowerCase() !== userData.fullName.trim().toLowerCase() &&
      (targetUser.role === 'LECTURER' || targetUser.role === 'ADMIN')
        ? { oldFullName: targetUser.fullName.trim(), newFullName: userData.fullName.trim() }
        : undefined;

    clientSyncService.emitLocal({
      type: 'entity.user.synced',
      version: 0,
      timestamp: new Date().toISOString(),
      userId: targetUser?.id || id,
      username: targetUser?.username || id,
      studentCode: userData.studentCode || targetUser?.studentCode,
      patch: {
        username: userData.username,
        fullName: userData.fullName,
        email: userData.email,
        faculty: userData.faculty,
        avatar: userData.avatar,
        studentCode: userData.studentCode,
        role: userData.role,
        status: userData.status,
      },
      staffRename,
      affectedModules: ['USERS', 'SCHEDULE', 'TRAINING', 'ATTENDANCE'],
    });

    const code = userData.studentCode || targetUser?.studentCode || targetUser?.username;
    if (code && students.some((s) => s.maSV.toLowerCase() === code.toLowerCase())) {
      clientSyncService.emitLocal({
        type: 'entity.student.synced',
        version: 0,
        timestamp: new Date().toISOString(),
        maSV: code,
        patch: {
          ...(userData.fullName !== undefined ? { hoTen: userData.fullName } : {}),
          ...(userData.email !== undefined ? { email: userData.email } : {}),
          ...(userData.faculty !== undefined ? { khoa: userData.faculty } : {}),
          ...(userData.avatar !== undefined ? { avatar: userData.avatar } : {}),
        },
        affectedModules: ['PROFILE', 'USERS', 'GRADES', 'TRAINING', 'SCHEDULE', 'RETAKES', 'ATTENDANCE'],
      });
    }

    const res = await apiService.updateUser(id, userData);
    if (res.success) {
      showToast(res.message || 'Cập nhật tài khoản thành công');
      if (currentUser && (currentUser.id === id || currentUser.username === id)) {
        const { password: _pwd, currentPassword: _curPwd, ...safePatch } = userData;
        const updated: User = res.data ? res.data : { ...currentUser, ...safePatch };
        setCurrentUser(updated);
        persistCurrentUserSafely(updated);
      }
      loadAllData();
    }
    return res;
  };

  const handleUpdateUserRole = async (id: string, role: UserRole, permissions?: UserPermission) => {
    const res = await apiService.updateUserRole(id, role, permissions);
    if (res.success) {
      showToast(res.message);
      if (currentUser && (currentUser.id === id || currentUser.username === id)) {
        const updated = res.data ? res.data : {
          ...currentUser,
          role,
          permissions: permissions ? { ...currentUser.permissions, ...permissions } : currentUser.permissions,
        };
        setCurrentUser(updated);
      }
      loadAllData();
    }
  };

  const handleUpdateUserPermissions = async (id: string, permissions: UserPermission) => {
    const res = await apiService.updateUserPermissions(id, permissions);
    if (res.success) {
      showToast(res.message);
      if (currentUser && (currentUser.id === id || currentUser.username === id)) {
        const updated = res.data ? res.data : {
          ...currentUser,
          permissions: { ...currentUser.permissions, ...permissions },
        };
        setCurrentUser(updated);
      }
      loadAllData();
    }
  };

  const handleUpdateUserStatus = async (id: string, status: 'ACTIVE' | 'LOCKED' | 'PENDING') => {
    const res = await apiService.updateUserStatus(id, status);
    if (res.success) {
      showToast(res.message);
      if (currentUser && (currentUser.id === id || currentUser.username === id)) {
        const updated = res.data ? res.data : { ...currentUser, status };
        setCurrentUser(updated);
      }
      loadAllData();
    }
  };

  const handleDeleteUserAccount = async (id: string): Promise<void> => {
    setConfirmState({
      title: 'Xác nhận xóa tài khoản',
      message: 'Bạn có chắc chắn muốn xóa tài khoản này khỏi hệ thống?',
      confirmLabel: 'Xóa tài khoản',
      variant: 'danger',
      onConfirm: async () => {
        const res = await apiService.deleteUser(id);
        if (res.success) {
          showToast(res.message);
          loadAllData();
        } else {
          showToast(res.message || 'Không thể xóa tài khoản');
        }
      },
    });
  };

  const handleClearAllData = async () => {
    const res = await apiService.clearAllData();
    if (res.success) {
      showToast(res.message);
      await loadAllData();
    }
    return res;
  };

  // Student CRUD Operations
  const handleAddStudent = async (newSv: SinhVien) => {
    const res = await apiService.createStudent(newSv);
    if (res.success) {
      showToast(res.message || 'Thêm sinh viên thành công');
      loadAllData();
    } else {
      showToast(res.message || 'Không thể thêm sinh viên');
    }
  };

  const handleUpdateStudent = async (maSV: string, updated: Partial<SinhVien>) => {
    // 1. Immediately propagate personal info change across Profile, Users, Grades, Training, Schedule, Retakes, Attendance
    clientSyncService.emitLocal({
      type: 'entity.student.synced',
      version: 0,
      timestamp: new Date().toISOString(),
      maSV,
      patch: {
        hoTen: updated.hoTen,
        email: updated.email,
        lop: updated.lop,
        lopId: updated.lopId,
        khoa: updated.khoa,
        soDienThoai: updated.soDienThoai,
        diaChi: updated.diaChi,
        avatar: updated.avatar,
        ngaySinh: updated.ngaySinh,
        gioiTinh: updated.gioiTinh,
        trangThai: updated.trangThai,
      },
      affectedModules: ['PROFILE', 'USERS', 'GRADES', 'TRAINING', 'SCHEDULE', 'RETAKES', 'ATTENDANCE'],
    });

    const res = await apiService.updateStudent(maSV, updated);
    if (res.success) {
      showToast('Cập nhật và đồng bộ hồ sơ thành công');
      if (res.data) {
        clientSyncService.emitLocal({
          type: 'entity.student.synced',
          version: 0,
          timestamp: new Date().toISOString(),
          maSV,
          patch: {
            hoTen: res.data.hoTen,
            email: res.data.email,
            lop: res.data.lop,
            lopId: res.data.lopId,
            khoa: res.data.khoa,
            soDienThoai: res.data.soDienThoai,
            diaChi: res.data.diaChi,
            avatar: res.data.avatar,
            ngaySinh: res.data.ngaySinh,
            gioiTinh: res.data.gioiTinh,
            trangThai: res.data.trangThai,
          },
          affectedModules: ['PROFILE', 'USERS', 'GRADES', 'TRAINING', 'SCHEDULE', 'RETAKES', 'ATTENDANCE'],
        });
      }
      loadAllData();
    }
  };

  const handleDeleteStudent = (maSV: string) => {
    setConfirmState({
      title: 'Xác nhận xóa hồ sơ sinh viên',
      message: `Bạn có chắc chắn muốn xóa hồ sơ sinh viên ${maSV}?`,
      confirmLabel: 'Xóa hồ sơ',
      variant: 'danger',
      onConfirm: async () => {
        const res = await apiService.deleteStudent(maSV);
        if (res.success) {
          showToast('Xóa hồ sơ sinh viên thành công');
          loadAllData();
        } else {
          showToast(res.message || 'Không thể xóa hồ sơ sinh viên');
        }
      },
    });
  };

  const handleDeleteClassStudents = async (lop: string) => {
    const targetNorm = normalizeClassName(lop).toLowerCase();
    const studentsInClass = students.filter(
      (s) => normalizeClassName(s.lop).toLowerCase() === targetNorm
    );
    for (const s of studentsInClass) {
      await apiService.deleteStudent(s.maSV);
    }
    showToast(`Đã xóa toàn bộ ${studentsInClass.length} sinh viên trong lớp ${lop}.`);
    loadAllData();
  };

  const handleUploadHoSo = async (maSV: string, fileName: string, fileData?: string) => {
    const res = await apiService.uploadHoSoFile(maSV, fileName, fileData);
    if (res.success) {
      showToast(`Đã lưu file ${fileName} vào hồ sơ sinh viên`);
      loadAllData();
    }
  };

  const handleImportStudentsExcel = async (importedStudents: Partial<SinhVien>[]) => {
    const res = await apiService.importStudentsExcel(importedStudents);
    if (res.success) {
      showToast(res.message || `Đã import thành công ${importedStudents.length} sinh viên từ file Excel`);
      loadAllData();
    } else {
      showToast(res.message || 'Import danh sách sinh viên thất bại');
    }
  };

  // Grade & Excel Operations
  const handleSaveGrade = async (grade: Partial<Diem>) => {
    const res = await apiService.saveGrade(grade);
    if (res.success) {
      showToast('Cập nhật điểm thành công');
      loadAllData();
    }
  };

  const handleImportExcelGrades = async (importedGrades: Partial<Diem>[]) => {
    const res = await apiService.importGradesExcel(importedGrades);
    if (res.success) {
      showToast(res.message);
      loadAllData();
    }
  };

  const handleCalculateGpa = async (maSV: string): Promise<GpaSummary | null> => {
    const res = await apiService.getGpaSummary(maSV);
    return res.data || null;
  };

  // Training Points Operation
  const handleSaveTrainingComment = async (data: {
    maSV: string;
    thang: number;
    nam: number;
    diemRL: number;
    nhanXet: string;
    nguoiDanhGia: string;
    diemMuc1?: number;
    diemMuc2?: number;
    diemMuc3?: number;
    hocKy?: string;
  }) => {
    const res = await apiService.saveTrainingComment(data);
    if (res.success) {
      showToast('Đã lưu nhận xét điểm rèn luyện');
      loadAllData();
    }
  };

  const handleImportTrainingExcel = async (trainingData: Partial<RenLuyen>[]) => {
    const res = await apiService.importTrainingExcel(trainingData);
    if (res.success) {
      showToast(res.message || 'Đã import thành công điểm rèn luyện từ Excel');
      loadAllData();
    } else {
      showToast(res.message || 'Import thất bại');
    }
  };

  const handleUpdateTrainingPoint = async (id: string, data: Partial<RenLuyen>) => {
    const res = await apiService.updateTrainingPoint(id, data);
    if (res.success) {
      showToast(res.message || 'Đã cập nhật điểm rèn luyện');
      loadAllData();
    } else {
      showToast(res.message || 'Cập nhật thất bại');
    }
  };

  const handleDeleteTrainingPoint = async (id: string) => {
    const res = await apiService.deleteTrainingPoint(id);
    if (res.success) {
      showToast(res.message || 'Đã xóa điểm rèn luyện');
      loadAllData();
    } else {
      showToast(res.message || 'Xóa thất bại');
    }
  };

  const handleDeleteClassTrainingPoints = async (lop: string, params?: { thang?: number; nam?: number; hocKy?: string }) => {
    const res = await apiService.deleteClassTrainingPoints(lop, params);
    if (res.success) {
      showToast(res.message || `Đã xóa điểm rèn luyện của lớp ${lop}`);
      loadAllData();
    } else {
      showToast(res.message || 'Xóa điểm rèn luyện thất bại');
    }
  };

  // Retake Registration Operations
  const handleRegisterRetake = async (data: { maSV: string; maMH: string; loaiDangKy: 'THI_LAI' | 'HOC_LAI'; hocKy: string; namHoc: string; phiDiem?: number }) => {
    const res = await apiService.registerRetake(data);
    if (res.success) {
      showToast(res.message || 'Đăng ký thi lại / học lại thành công');
      await loadAllData();
    } else {
      showToast(res.message || 'Đăng ký thi lại / học lại thất bại');
    }
  };

  const handleApproveRetake = async (id: string, status: string, phiDiem?: number): Promise<boolean> => {
    const res = await apiService.approveRetake(id, status, phiDiem);
    if (res.success) {
      if (res.data) {
        setRetakes((prev) => prev.map((item) => (item.id === id ? { ...item, ...res.data } : item)));
      }
      showToast(res.message || 'Đã cập nhật hồ sơ đăng ký');
      await loadAllData();
      return true;
    }
    showToast(res.message || 'Cập nhật hồ sơ đăng ký thất bại');
    return false;
  };

  // Schedule Operations
  const handleAddSchedule = async (data: Record<string, any>) => {
    if (data.refreshOnly) {
      loadAllData();
      return;
    }
    const res = await apiService.addSchedule(data);
    if (res.success) {
      showToast(res.message || 'Đã thêm mới thời khóa biểu thành công');
      loadAllData();
    } else {
      showToast(res.message || 'Thêm thời khóa biểu thất bại');
    }
  };

  const handleUpdateSchedule = async (id: string, updated: Partial<ThoiKhoaBieu>) => {
    // Optimistic update in state
    setSchedule((prev) =>
      prev.map((s) => {
        if (s.id === id || s.tkbID === id || s.maMH === id) {
          return { ...s, ...updated };
        }
        return s;
      })
    );
    const res = await apiService.updateSchedule(id, updated);
    if (res.success) {
      showToast(res.message || 'Cập nhật thời khóa biểu thành công');
    } else {
      showToast(res.message || 'Cập nhật thời khóa biểu thất bại');
    }
    loadAllData();
  };

  const handleImportScheduleExcel = async (importedSchedules: any[]) => {
    const res = await apiService.importScheduleExcel(importedSchedules);
    if (res.success) {
      showToast(res.message);
      loadAllData();
    } else {
      showToast(res.message || 'Import thời khóa biểu thất bại');
    }
  };

  const handleDeleteSchedule = async (id: string, maMH?: string) => {
    setSchedule((prev) =>
      prev.filter(
        (s) =>
          s.id !== id &&
          s.tkbID !== id &&
          s.maMH !== id &&
          (!maMH || s.maMH !== maMH)
      )
    );
    const res = await apiService.deleteSchedule(id, maMH);
    if (res.success) {
      showToast(res.message || 'Đã xóa môn học khỏi thời khóa biểu thành công');
    } else {
      showToast(res.message || 'Lịch học đã được gỡ khỏi thời khóa biểu');
    }
    const resTkb = await apiService.getSchedule();
    if (resTkb.success) {
      setSchedule(resTkb.data);
    }
  };

  const handleDeleteScheduleByYear = async (namHoc: string, hocKy?: string, lop?: string) => {
    const res = await apiService.deleteScheduleByYear(namHoc, hocKy, lop);
    if (res.success) {
      showToast(res.message || `Đã xóa thời khóa biểu năm ${namHoc} thành công`);
    } else {
      showToast('Đã xóa thời khóa biểu năm học');
    }
    const resTkb = await apiService.getSchedule();
    if (resTkb.success) {
      setSchedule(resTkb.data);
    }
  };

  const currentStudentCode = (currentUser?.studentCode || currentUser?.username || '').trim();
  const normalizedStudentCode = currentStudentCode.toLowerCase();
  const isStudentRole = currentUser?.role === 'STUDENT';

  const currentStudentObj = useMemo(() => {
    if (!isStudentRole || !normalizedStudentCode) return null;
    return students.find((s) => (s?.maSV || '').trim().toLowerCase() === normalizedStudentCode) || null;
  }, [isStudentRole, normalizedStudentCode, students]);

  const studentClass = currentStudentObj?.lop?.trim();

  // Scope student view strictly to SELF (matches hardened backend /api/students)
  const filteredStudents = useMemo(() => {
    if (!isStudentRole) return students;
    if (!normalizedStudentCode) return [];
    return students.filter((s) => (s?.maSV || '').trim().toLowerCase() === normalizedStudentCode);
  }, [isStudentRole, normalizedStudentCode, students]);

  const classStudentCodes = useMemo(
    () => new Set(filteredStudents.map((s) => (s?.maSV || '').trim().toLowerCase()).filter(Boolean)),
    [filteredStudents]
  );

  const filteredGrades = useMemo(() => {
    if (!isStudentRole) return grades;
    if (normalizedStudentCode) {
      return grades.filter((g) => (g?.maSV || '').trim().toLowerCase() === normalizedStudentCode);
    }
    return grades.filter((g) => classStudentCodes.has((g?.maSV || '').trim().toLowerCase()));
  }, [isStudentRole, normalizedStudentCode, grades, classStudentCodes]);

  const filteredTrainingPoints = useMemo(() => {
    if (!isStudentRole) return trainingPoints;
    if (normalizedStudentCode) {
      return trainingPoints.filter((r) => (r?.maSV || '').trim().toLowerCase() === normalizedStudentCode);
    }
    return trainingPoints.filter((r) => classStudentCodes.has((r?.maSV || '').trim().toLowerCase()));
  }, [isStudentRole, normalizedStudentCode, trainingPoints, classStudentCodes]);

  const filteredSchedule = useMemo(() => {
    if (!isStudentRole) return schedule;
    const normalizedStudentClass = (studentClass || '').toLowerCase();
    return schedule.filter((s) => {
      const matchesMaSV = Boolean(
        normalizedStudentCode && (s?.maSV || '').trim().toLowerCase() === normalizedStudentCode
      );
      const scheduleLop = (s?.lop || '').trim().toLowerCase();
      const matchesLop = Boolean(
        scheduleLop && normalizedStudentClass && scheduleLop === normalizedStudentClass
      );
      return matchesMaSV || matchesLop;
    });
  }, [isStudentRole, normalizedStudentCode, studentClass, schedule]);

  const filteredRetakes = useMemo(() => {
    if (!isStudentRole || !normalizedStudentCode) return retakes;
    return retakes.filter((r) => (r?.maSV || '').trim().toLowerCase() === normalizedStudentCode);
  }, [isStudentRole, normalizedStudentCode, retakes]);

  // MANDATORY AUTHENTICATION GATEKEEPER
  if (!currentUser) {
    return (
      <LoginScreen
        onLoginSuccess={(user) => {
          hasManualLoginRef.current = true;
          setCurrentUser(user);
          setCurrentView('dashboard');
          setAdminSubTab('admin-overview');
          try {
            localStorage.setItem('app_current_view', 'dashboard');
            localStorage.setItem('app_admin_subtab', 'admin-overview');
          } catch {
            // ignore
          }
          updateBrowserUrl('dashboard', 'admin-overview', true);
          showToast(`Đăng nhập thành công với vai trò: ${user.role} - ${user.fullName}`);
        }}
        users={users}
        students={students}
        onRegisterAccount={handleRegisterAccount}
      />
    );
  }

  const effectiveView =
    currentView === 'student-detail' && !selectedFullProfile
      ? 'dashboard'
      : currentView || 'dashboard';

  return (
    <div className="h-screen flex flex-col overflow-hidden bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-sans antialiased">
      {/* Accessible Skip Link for Keyboard & Screen Reader Users */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-3.5 focus:py-1.5 focus:bg-blue-600 focus:text-white focus:font-bold focus:rounded focus:shadow-md focus:outline-none focus:ring-2 focus:ring-white text-xs"
      >
        Chuyển thẳng đến nội dung chính (Skip to content)
      </a>

      {/* Toast Alert */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 right-4 z-50 bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 px-3.5 py-2 rounded border border-slate-800 dark:border-slate-300 shadow-md text-xs font-medium animate-in slide-in-from-bottom-2 duration-150 flex items-center gap-2"
        >
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Conditional Rendering: Admin Console (Full-Width Protected Layout) vs Standard User Portal */}
      {currentView === 'admin' || currentView.startsWith('admin') || currentView === 'users' ? (
        <ProtectedRoute
          currentUser={currentUser}
          allowedRoles={['ADMIN']}
          onGoHome={() => handleNavigate('dashboard')}
          onLogin={() => setIsLoginModalOpen(true)}
        >
          <AdminLayout
            currentUser={currentUser}
            currentAdminTab={currentView === 'users' ? 'admin-users' : adminSubTab}
            onSelectAdminTab={(tab) => {
              setAdminSubTab(tab);
              if (tab === 'admin-users') {
                handleNavigate('users', tab);
              } else {
                handleNavigate('admin', tab);
              }
            }}
            onExitAdminConsole={() => handleNavigate('dashboard')}
            onLogout={handleLogout}
            showToast={showToast}
          >
            {(currentView === 'users' || adminSubTab === 'admin-users') && (
              <UserManagementModule
                currentUser={currentUser}
                users={users}
                students={students}
                faculties={faculties}
                onCreateUser={handleCreateUser}
                onUpdateUser={handleUpdateUser}
                onUpdateRole={handleUpdateUserRole}
                onUpdatePermissions={handleUpdateUserPermissions}
                onUpdateStatus={handleUpdateUserStatus}
                onDeleteUser={handleDeleteUserAccount}
                onClearAllData={handleClearAllData}
              />
            )}

            {currentView !== 'users' && adminSubTab === 'admin-overview' && (
              <AdminOverviewModule
                users={users}
                students={students}
                grades={grades}
                schedule={schedule}
                retakes={retakes}
                subjects={subjects}
                activeSemester={activeSemester}
                onNavigateTab={(tab) => {
                  setAdminSubTab(tab);
                  if (tab === 'admin-users') {
                    handleNavigate('users', tab);
                  } else {
                    handleNavigate('admin', tab);
                  }
                }}
              />
            )}

            {currentView !== 'users' && adminSubTab === 'admin-import' && (
              <ImportWizard
                onSuccess={async () => {
                  await loadAllData();
                }}
                showToast={showToast}
              />
            )}

            {currentView !== 'users' && adminSubTab === 'admin-backup' && (
              <AdminBackupModule
                showToast={showToast}
                onRefreshAllData={loadAllData}
              />
            )}

            {currentView !== 'users' && adminSubTab === 'admin-catalogs' && (
              <AdminCatalogsModule
                showToast={showToast}
                faculties={faculties}
                onRefreshAllData={loadAllData}
              />
            )}

            {currentView !== 'users' && adminSubTab === 'admin-auditlogs' && (
              <AdminAuditLogsModule
                currentUser={currentUser}
              />
            )}
          </AdminLayout>
        </ProtectedRoute>
      ) : (
        <>
          {/* Header */}
          <Header
            currentUser={currentUser}
            onOpenLoginModal={() => setIsLoginModalOpen(true)}
            onLogout={handleLogout}
            activeSemester={activeSemester}
            onChangeSemester={setActiveSemester}
            onSwitchView={handleNavigate}
            onUpdateUser={handleUpdateUser}
            showToast={showToast}
            schedule={filteredSchedule}
            retakes={filteredRetakes}
            trainingPoints={filteredTrainingPoints}
            students={filteredStudents}
            subjects={subjects}
          />

          {/* Main Body */}
          <div className="flex-1 flex flex-col md:flex-row w-full overflow-hidden min-h-0">
            <Sidebar
              currentView={currentView}
              onSelectView={handleNavigate}
              userRole={currentUser?.role}
            />

            <main
              id="main-content"
              tabIndex={-1}
              className="flex-1 p-3 sm:p-4 md:p-6 overflow-y-auto min-w-0 outline-none bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 transition-colors"
            >
              <AnimatePresence mode="wait">
                <motion.div
                  key={currentView === 'retake' ? 'retakes' : currentView}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.22, ease: 'easeOut' }}
                  className="w-full"
                >
                  {(effectiveView === 'dashboard' ||
                    ![
                      'reports',
                      'subjects',
                      'students',
                      'students-builder',
                      'students-quality',
                      'student-detail',
                      'grades',
                      'training',
                      'schedule',
                      'retakes',
                      'retake',
                    ].includes(effectiveView)) && (
                    <ReportsModule
                      userRole={currentUser?.role || 'STUDENT'}
                      currentUser={currentUser}
                      currentStudentCode={currentStudentCode}
                      activeSemester={activeSemester}
                      semesters={semesters}
                      academicYears={academicYears}
                      students={filteredStudents}
                      grades={filteredGrades}
                      schedule={filteredSchedule}
                      subjects={subjects}
                      faculties={faculties}
                      trainingPoints={filteredTrainingPoints}
                      retakes={filteredRetakes}
                      onSwitchView={handleNavigate}
                      onOpenFullProfile={handleOpenFullProfile}
                      initialTab="DASHBOARD"
                      isLoadingData={isLoadingData}
                      loadError={dataLoadError}
                      onRetryLoad={loadAllData}
                    />
                  )}

                  {currentView === 'reports' && (
                    <ProtectedRoute
                      currentUser={currentUser}
                      allowedRoles={['ADMIN', 'LECTURER']}
                      onGoHome={() => handleNavigate('dashboard')}
                      onLogin={() => setIsLoginModalOpen(true)}
                    >
                      <ReportsModule
                        userRole={currentUser?.role || 'STUDENT'}
                        currentUser={currentUser}
                        currentStudentCode={currentStudentCode}
                        activeSemester={activeSemester}
                        semesters={semesters}
                        academicYears={academicYears}
                        students={filteredStudents}
                        grades={filteredGrades}
                        schedule={filteredSchedule}
                        subjects={subjects}
                        faculties={faculties}
                        trainingPoints={filteredTrainingPoints}
                        retakes={filteredRetakes}
                        onSwitchView={handleNavigate}
                        onOpenFullProfile={handleOpenFullProfile}
                        initialTab="QUICK_REPORT"
                        isLoadingData={isLoadingData}
                        loadError={dataLoadError}
                        onRetryLoad={loadAllData}
                      />
                    </ProtectedRoute>
                  )}

                  {currentView === 'subjects' && (
                    <SubjectListModule
                      subjects={subjects}
                      faculties={faculties}
                      students={students}
                      userRole={currentUser?.role || 'STUDENT'}
                      studentClass={studentClass}
                      onRefreshData={loadAllData}
                      showToast={showToast}
                      semesters={semesters}
                      academicYears={academicYears}
                      isLoading={isLoadingData}
                      loadError={dataLoadError}
                      onRetryLoad={loadAllData}
                    />
                  )}

                  {(currentView === 'students' ||
                    currentView === 'students-builder' ||
                    currentView === 'students-quality') && (
                    <StudentProfileModule
                      students={filteredStudents}
                      faculties={faculties}
                      grades={filteredGrades}
                      trainingPoints={filteredTrainingPoints}
                      retakes={filteredRetakes}
                      activeSemester={activeSemester}
                      userRole={currentUser?.role || 'STUDENT'}
                      currentStudentCode={currentStudentCode}
                      currentUser={currentUser}
                      onAddStudent={handleAddStudent}
                      onUpdateStudent={handleUpdateStudent}
                      onDeleteStudent={handleDeleteStudent}
                      onDeleteClassStudents={handleDeleteClassStudents}
                      onUploadHoSo={handleUploadHoSo}
                      onImportStudents={handleImportStudentsExcel}
                      onSwitchView={handleNavigate}
                      onOpenFullProfile={handleOpenFullProfile}
                      isLoading={isLoadingData}
                      loadError={dataLoadError}
                      onRetryLoad={loadAllData}
                    />
                  )}

                  {currentView === 'student-detail' && selectedFullProfile && (
                    <StudentFullProfileView
                      maSV={selectedFullProfile.maSV}
                      initialTab={selectedFullProfile.tab || 'GENERAL'}
                      currentUser={currentUser}
                      grades={filteredGrades}
                      trainingPoints={filteredTrainingPoints}
                      onBack={() => {
                        setSelectedFullProfile(null);
                        handleNavigate('students');
                      }}
                      onProfileSaved={loadAllData}
                      showToast={showToast}
                      onGoToCatalogs={
                        currentUser?.role === 'ADMIN'
                          ? () => handleNavigate('admin', 'admin-catalogs')
                          : undefined
                      }
                    />
                  )}

                  {currentView === 'grades' && (
                    <GradeManagementModule
                      grades={filteredGrades}
                      students={filteredStudents}
                      subjects={subjects}
                      userRole={currentUser?.role || 'STUDENT'}
                      currentStudentCode={currentStudentCode}
                      currentUser={currentUser}
                      onSaveGrade={handleSaveGrade}
                      onImportExcel={handleImportExcelGrades}
                      onCalculateGpa={handleCalculateGpa}
                      onOpenRetakeRegister={() => {
                        handleNavigate('retakes');
                      }}
                      onDeleteGrade={async (id) => {
                        const res = await apiService.deleteGrade(id);
                        showToast(res.message);
                        await loadAllData();
                      }}
                      isLoading={isLoadingData}
                      loadError={dataLoadError}
                      onRetryLoad={loadAllData}
                    />
                  )}

                  {currentView === 'training' && (
                    <TrainingPointModule
                      trainingPoints={filteredTrainingPoints}
                      students={filteredStudents}
                      userRole={currentUser?.role || 'STUDENT'}
                      currentStudentCode={currentStudentCode}
                      currentUser={currentUser}
                      onSaveComment={handleSaveTrainingComment}
                      onImportExcel={handleImportTrainingExcel}
                      onUpdateTrainingPoint={handleUpdateTrainingPoint}
                      onDeleteTrainingPoint={handleDeleteTrainingPoint}
                      onDeleteClassTrainingPoints={handleDeleteClassTrainingPoints}
                      onRefreshData={loadAllData}
                      isLoading={isLoadingData}
                      loadError={dataLoadError}
                      onRetryLoad={loadAllData}
                    />
                  )}

                  {currentView === 'schedule' && (
                    <ScheduleModule
                      schedule={filteredSchedule}
                      students={filteredStudents}
                      subjects={subjects}
                      activeSemester={activeSemester}
                      userRole={currentUser?.role || 'STUDENT'}
                      userPermissions={currentUser?.permissions}
                      currentStudentCode={currentStudentCode}
                      currentUserFullName={currentUser?.fullName}
                      openAttendanceTrigger={openAttendanceTrigger}
                      onAddSchedule={handleAddSchedule}
                      onUpdateSchedule={handleUpdateSchedule}
                      onImportSchedule={handleImportScheduleExcel}
                      onDeleteSchedule={handleDeleteSchedule}
                      onDeleteScheduleByYear={handleDeleteScheduleByYear}
                      isLoading={isLoadingData}
                      loadError={dataLoadError}
                      onRetryLoad={loadAllData}
                    />
                  )}

                  {(currentView === 'retakes' || currentView === 'retake') && (
                    <RetakeModule
                      retakes={filteredRetakes}
                      students={filteredStudents}
                      subjects={subjects}
                      userRole={currentUser?.role || 'STUDENT'}
                      currentStudentCode={currentStudentCode}
                      onRegisterRetake={handleRegisterRetake}
                      onApproveRetake={handleApproveRetake}
                      onDeleteRetake={async (id) => {
                        const res = await apiService.deleteRetake(id);
                        if (res.success) {
                          setRetakes((prev) => prev.filter((item) => item.id !== id));
                          showToast(res.message || 'Đã xóa đơn đăng ký thi lại/học lại');
                          await loadAllData();
                          return true;
                        }
                        showToast(res.message || 'Xóa đơn đăng ký thất bại');
                        return false;
                      }}
                    />
                  )}
                </motion.div>
              </AnimatePresence>
            </main>
          </div>

          {/* Quiet Status Bar Footer */}
          <footer className="border-t border-slate-200 dark:border-slate-800 py-1.5 px-4 text-[11px] text-slate-500 dark:text-slate-400 bg-white dark:bg-slate-900 shrink-0">
            <div className="w-full flex flex-col sm:flex-row items-center justify-between gap-1">
              <span>Trường ĐH Trần Đại Nghĩa • Hệ thống Quản trị Học vụ & Điểm Rèn Luyện</span>
              <span className="font-mono text-slate-600 dark:text-slate-400">TDNU EduAdmin</span>
            </div>
          </footer>
        </>
      )}

      {/* Global Confirm Dialog */}
      <ConfirmDialog
        isOpen={Boolean(confirmState)}
        title={confirmState?.title || ''}
        message={confirmState?.message || ''}
        confirmLabel={confirmState?.confirmLabel}
        variant={confirmState?.variant}
        isSubmitting={isConfirmSubmitting}
        onCancel={() => {
          if (!isConfirmSubmitting) setConfirmState(null);
        }}
        onConfirm={async () => {
          if (!confirmState) return;
          setIsConfirmSubmitting(true);
          try {
            await confirmState.onConfirm();
          } finally {
            setIsConfirmSubmitting(false);
            setConfirmState(null);
          }
        }}
      />

      {/* Login / Role Switch Modal */}
      <LoginModal
        isOpen={isLoginModalOpen}
        onClose={() => setIsLoginModalOpen(false)}
        onLoginSuccess={(user) => {
          hasManualLoginRef.current = true;
          setCurrentUser(user);
          setCurrentView('dashboard');
          setAdminSubTab('admin-overview');
          try {
            localStorage.setItem('app_current_view', 'dashboard');
            localStorage.setItem('app_admin_subtab', 'admin-overview');
          } catch {
            // ignore
          }
          updateBrowserUrl('dashboard', 'admin-overview', true);
          setIsLoginModalOpen(false);
          showToast(`Đã đăng nhập với tư cách: ${user.fullName} (${user.role})`);
        }}
        users={users}
      />
    </div>
  );
}
