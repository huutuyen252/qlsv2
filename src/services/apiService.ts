import {
  User,
  SinhVien,
  Diem,
  RenLuyen,
  ThoiKhoaBieu,
  ThiLaiHocLai,
  GpaSummary,
  HocKy,
  NamHoc,
  Lop,
  DiemDanh,
  ThongBaoKiemTra,
  MonHoc,
  NghiLe,
  CourseSectionView,
  CourseSectionFilterQuery,
  CreateCourseSectionInput,
  UpdateCourseSectionInput,
  ChangeCourseSectionStatusInput,
  CourseSectionValidationError,
  EnrollmentView,
  EnrollmentFilterQuery,
  CreateEnrollmentInput,
  BulkEnrollByClassInput,
  UpdateEnrollmentInput,
  ChangeEnrollmentStatusInput,
  EnrollmentValidationError,
  AttendanceSessionView,
  AttendanceRecordView,
  AttendanceSessionFilterQuery,
  AttendanceRecordFilterQuery,
  CreateAttendanceSessionInput,
  UpdateAttendanceSessionInput,
  LockAttendanceSessionInput,
  ReopenAttendanceSessionInput,
  CancelAttendanceSessionInput,
  BulkMarkAttendanceInput,
  UpdateAttendanceRecordInput,
  AttendanceValidationError,
  SectionAttendanceSummaryReport,
  StudentAttendanceSummaryReport,
  SyncTrainingPointsFromAttendanceInput,
} from '../types';
import { projectAttendanceRecordsToDiemDanhList } from '../utils/attendanceProjection';
const API_BASE = '/api';
const AUTH_TOKEN_KEY = 'app_auth_token';

export const getAuthToken = (): string | null => {
  try {
    return localStorage.getItem(AUTH_TOKEN_KEY);
  } catch {
    return null;
  }
};

export const setAuthToken = (token: string | null): void => {
  try {
    if (token) {
      localStorage.setItem(AUTH_TOKEN_KEY, token);
    } else {
      localStorage.removeItem(AUTH_TOKEN_KEY);
    }
  } catch {
    // ignore storage error
  }
};

export const clearAuthToken = (): void => setAuthToken(null);

export const getAuthHeaders = (extra?: HeadersInit): HeadersInit => {
  const token = getAuthToken();
  const headers: Record<string, string> = {};
  if (extra) {
    if (Array.isArray(extra)) {
      extra.forEach(([k, v]) => {
        headers[k] = v;
      });
    } else if (extra instanceof Headers) {
      extra.forEach((v, k) => {
        headers[k] = v;
      });
    } else {
      Object.assign(headers, extra);
    }
  }
  if (token && !headers.Authorization) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
};

const authFetch = (input: RequestInfo | URL, init: RequestInit = {}) => {
  return fetch(input, {
    ...init,
    headers: getAuthHeaders(init.headers),
  });
};

export const apiService = {
  async login(username: string, password: string): Promise<{ success: boolean; user?: User; accessToken?: string; message?: string }> {
    try {
      const res = await fetch(`${API_BASE}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const data = await res.json();
      if (data?.success && data?.accessToken) {
        setAuthToken(data.accessToken);
      }
      return data;
    } catch {
      return { success: false, message: 'Lỗi kết nối máy chủ API' };
    }
  },
  async register(userData: {
    username: string;
    fullName: string;
    role: 'ADMIN' | 'LECTURER' | 'STUDENT';
    email?: string;
    password?: string;
    studentCode?: string;
    faculty?: string;
  }): Promise<{ success: boolean; user?: User; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(userData),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Lỗi kết nối máy chủ API' };
    }
  },
  async getMe(): Promise<{ success: boolean; data?: User }> {
    try {
      const res = await authFetch(`${API_BASE}/auth/me`);
      return await res.json();
    } catch {
      return { success: false };
    }
  },
  async getUsers(): Promise<{ success: boolean; data: User[] }> {
    try {
      const res = await authFetch(`${API_BASE}/users`);
      return await res.json();
    } catch {
      return { success: false, data: [] };
    }
  },
  async revealUserPasswords(
    userIds?: string[]
  ): Promise<{ success: boolean; data: Record<string, string>; message?: string }> {
    try {
      const res = await authFetch(`${API_BASE}/users/reveal-passwords`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(userIds && userIds.length > 0 ? { userIds } : {}),
      });
      return await res.json();
    } catch {
      return { success: false, data: {}, message: 'Không thể tải mật khẩu người dùng từ máy chủ' };
    }
  },
  async createUser(userData: Partial<User>): Promise<{ success: boolean; message: string; data?: User }> {
    try {
      const res = await authFetch(`${API_BASE}/users`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(userData),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể tạo tài khoản người dùng' };
    }
  },
  async updateUser(id: string, userData: Partial<User>): Promise<{ success: boolean; message: string; data?: User }> {
    try {
      const res = await authFetch(`${API_BASE}/users/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(userData),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Cập nhật tài khoản thất bại' };
    }
  },
  async updateUserRole(id: string, role: string, permissions?: any): Promise<{ success: boolean; message: string; data?: User }> {
    try {
      const res = await authFetch(`${API_BASE}/users/${id}/role`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role, permissions }),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Cập nhật vai trò thất bại' };
    }
  },
  async updateUserPermissions(id: string, permissions: any): Promise<{ success: boolean; message: string; data?: User }> {
    try {
      const res = await authFetch(`${API_BASE}/users/${id}/permissions`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ permissions }),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Cập nhật phân quyền thất bại' };
    }
  },
  async updateUserStatus(id: string, status: 'ACTIVE' | 'LOCKED' | 'PENDING'): Promise<{ success: boolean; message: string; data?: User }> {
    try {
      const res = await authFetch(`${API_BASE}/users/${id}/status`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Cập nhật trạng thái thất bại' };
    }
  },
  async deleteUser(id: string): Promise<{ success: boolean; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/users/${id}`, { method: 'DELETE' });
      return await res.json();
    } catch {
      return { success: false, message: 'Xóa tài khoản thất bại' };
    }
  },
  async getStudents(params?: { search?: string; khoa?: string; lop?: string }): Promise<{ success: boolean; data: SinhVien[] }> {
    try {
      const query = new URLSearchParams(params as Record<string, string>).toString();
      const res = await authFetch(`${API_BASE}/students?${query}`);
      return await res.json();
    } catch {
      return { success: false, data: [] };
    }
  },
  async createStudent(student: SinhVien): Promise<{ success: boolean; message: string; data?: SinhVien }> {
    try {
      const res = await authFetch(`${API_BASE}/students`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(student),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể thêm sinh viên' };
    }
  },
  async updateStudent(maSV: string, student: Partial<SinhVien>): Promise<{ success: boolean; message: string; data?: SinhVien }> {
    try {
      const res = await authFetch(`${API_BASE}/students/${maSV}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(student),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể cập nhật sinh viên' };
    }
  },
  async deleteStudent(maSV: string): Promise<{ success: boolean; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/students/${maSV}`, { method: 'DELETE' });
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể xóa sinh viên' };
    }
  },
  async uploadHoSoFile(maSV: string, fileName: string, fileData?: string): Promise<{ success: boolean; fileUrl: string; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/students/upload-hoso`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maSV, fileName, fileData }),
      });
      return await res.json();
    } catch {
      return { success: false, fileUrl: '', message: 'Upload thất bại' };
    }
  },
  async uploadAvatar(maSV: string, fileData: string): Promise<{ success: boolean; avatarUrl: string; message: string; provider?: string }> {
    try {
      const res = await authFetch(`${API_BASE}/students/upload-avatar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maSV, fileData }),
      });
      return await res.json();
    } catch {
      return { success: false, avatarUrl: '', message: 'Upload ảnh đại diện thất bại' };
    }
  },
  async getStorageStatus(): Promise<{ success: boolean; data: any }> {
    try {
      const res = await authFetch(`${API_BASE}/storage/status`);
      return await res.json();
    } catch {
      return { success: false, data: null };
    }
  },
  async importStudentsExcel(students: Partial<SinhVien>[]): Promise<{ success: boolean; message: string; importedCount?: number; newUsersCreated?: number }> {
    try {
      const res = await authFetch(`${API_BASE}/students/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ students }),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Import danh sách sinh viên Excel thất bại' };
    }
  },
  async getGrades(params?: { maSV?: string; hocKy?: string; namHoc?: string }): Promise<{ success: boolean; data: Diem[] }> {
    try {
      const query = new URLSearchParams(params as Record<string, string>).toString();
      const res = await authFetch(`${API_BASE}/grades?${query}`);
      return await res.json();
    } catch {
      return { success: false, data: [] };
    }
  },
  async saveGrade(grade: Partial<Diem>): Promise<{ success: boolean; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/grades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(grade),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể lưu điểm' };
    }
  },
  async deleteGrade(id: string): Promise<{ success: boolean; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/grades/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể xóa bản ghi điểm' };
    }
  },
  async importGradesExcel(grades: Partial<Diem>[]): Promise<{ success: boolean; message: string; importedCount?: number }> {
    try {
      const res = await authFetch(`${API_BASE}/grades/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grades }),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Import Excel thất bại' };
    }
  },
  async getGpaSummary(maSV: string): Promise<{ success: boolean; data?: GpaSummary; message?: string }> {
    try {
      const res = await authFetch(`${API_BASE}/grades/gpa/${maSV}`);
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể tính GPA' };
    }
  },
  async getTrainingPoints(params?: { maSV?: string; thang?: number; nam?: number }): Promise<{ success: boolean; data: RenLuyen[] }> {
    try {
      const query = new URLSearchParams(params as unknown as Record<string, string>).toString();
      const res = await authFetch(`${API_BASE}/training?${query}`);
      return await res.json();
    } catch {
      return { success: false, data: [] };
    }
  },
  async saveTrainingComment(data: {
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
  }): Promise<{ success: boolean; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/training/comment`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể cập nhật nhận xét' };
    }
  },
  async importTrainingExcel(training: Partial<RenLuyen>[]): Promise<{ success: boolean; message: string; importedCount?: number }> {
    try {
      const res = await authFetch(`${API_BASE}/training/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ training }),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Import điểm rèn luyện từ Excel thất bại' };
    }
  },
  async updateTrainingPoint(id: string, data: Partial<RenLuyen>): Promise<{ success: boolean; message: string; data?: RenLuyen }> {
    try {
      const res = await authFetch(`${API_BASE}/training/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Lỗi cập nhật điểm rèn luyện' };
    }
  },
  async deleteTrainingPoint(id: string): Promise<{ success: boolean; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/training/${id}`, {
        method: 'DELETE',
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Lỗi xóa điểm rèn luyện' };
    }
  },
  async deleteClassTrainingPoints(lop: string, params?: { thang?: number; nam?: number; hocKy?: string }): Promise<{ success: boolean; message: string; deletedCount?: number }> {
    try {
      const queryObj: Record<string, string> = { lop };
      if (params?.thang) queryObj.thang = String(params.thang);
      if (params?.nam) queryObj.nam = String(params.nam);
      if (params?.hocKy && params.hocKy !== 'ALL') queryObj.hocKy = params.hocKy;
      const query = new URLSearchParams(queryObj).toString();
      const res = await authFetch(`${API_BASE}/training-class/delete?${query}`, {
        method: 'DELETE',
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Lỗi xóa điểm rèn luyện của lớp' };
    }
  },
  async getSemesters(): Promise<{ success: boolean; data: HocKy[] }> {
    try {
      const res = await authFetch(`${API_BASE}/hocky`);
      return await res.json();
    } catch {
      return { success: false, data: [] };
    }
  },
  async addSemester(data: Partial<HocKy>): Promise<{ success: boolean; message: string; data?: HocKy }> {
    try {
      const res = await authFetch(`${API_BASE}/hocky`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Thêm học kỳ thất bại' };
    }
  },
  async updateSemester(id: string, data: Partial<HocKy>): Promise<{ success: boolean; message: string; data?: HocKy }> {
    try {
      const res = await authFetch(`${API_BASE}/hocky/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Cập nhật học kỳ thất bại' };
    }
  },
  async deleteSemester(id: string): Promise<{ success: boolean; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/hocky/${id}`, { method: 'DELETE' });
      return await res.json();
    } catch {
      return { success: false, message: 'Xóa học kỳ thất bại' };
    }
  },
  async getAcademicYears(): Promise<{ success: boolean; data: NamHoc[] }> {
    try {
      const res = await authFetch(`${API_BASE}/namhoc`);
      return await res.json();
    } catch {
      return { success: false, data: [] };
    }
  },
  async addAcademicYear(data: Partial<NamHoc>): Promise<{ success: boolean; message: string; data?: NamHoc }> {
    try {
      const res = await authFetch(`${API_BASE}/namhoc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Thêm năm học thất bại' };
    }
  },
  async updateAcademicYear(id: string, data: Partial<NamHoc>): Promise<{ success: boolean; message: string; data?: NamHoc }> {
    try {
      const res = await authFetch(`${API_BASE}/namhoc/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Cập nhật năm học thất bại' };
    }
  },
  async deleteAcademicYear(id: string): Promise<{ success: boolean; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/namhoc/${id}`, { method: 'DELETE' });
      return await res.json();
    } catch {
      return { success: false, message: 'Xóa năm học thất bại' };
    }
  },
  async getSchedule(params?: { maSV?: string; lop?: string; hocKy?: string; namHoc?: string }): Promise<{ success: boolean; data: ThoiKhoaBieu[] }> {
    try {
      const query = new URLSearchParams(params as Record<string, string>).toString();
      const res = await authFetch(`${API_BASE}/schedule?${query}`);
      return await res.json();
    } catch {
      return { success: false, data: [] };
    }
  },
  async addSchedule(data: Record<string, any>): Promise<{ success: boolean; message: string; data?: ThoiKhoaBieu[] }> {
    try {
      const res = await authFetch(`${API_BASE}/schedule`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Lỗi kết nối khi thêm thời khóa biểu' };
    }
  },
  async updateSchedule(id: string, data: Partial<ThoiKhoaBieu>): Promise<{ success: boolean; message: string; data?: ThoiKhoaBieu }> {
    try {
      const res = await authFetch(`${API_BASE}/schedule/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Cập nhật thời khóa biểu thất bại' };
    }
  },
  async uploadScheduleFile(payload: { fileName: string; fileType: string; fileContent?: string; schedules?: any[]; lop?: string; hocKy?: string; namHoc?: string }): Promise<{ success: boolean; message: string; parsedCount?: number; data?: ThoiKhoaBieu[] }> {
    try {
      const res = await authFetch(`${API_BASE}/tkb/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Upload & parse file thời khóa biểu thất bại' };
    }
  },
  async importScheduleExcel(schedules: any[]): Promise<{ success: boolean; message: string; importedCount?: number }> {
    try {
      const res = await authFetch(`${API_BASE}/schedule/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ schedules }),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Import thời khóa biểu từ Excel thất bại' };
    }
  },
  async deleteSchedule(id: string, maMH?: string): Promise<{ success: boolean; message: string }> {
    try {
      const query = maMH ? `?maMH=${encodeURIComponent(maMH)}` : '';
      const res = await authFetch(`${API_BASE}/schedule/${id}${query}`, {
        method: 'DELETE',
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Lỗi kết nối khi xóa thời khóa biểu' };
    }
  },
  async deleteScheduleByYear(namHoc: string, hocKy?: string, lop?: string): Promise<{ success: boolean; message: string; count?: number }> {
    try {
      const params = new URLSearchParams();
      params.append('namHoc', namHoc);
      if (hocKy && hocKy !== 'ALL') params.append('hocKy', hocKy);
      if (lop && lop !== 'ALL') params.append('lop', lop);
      const res = await authFetch(`${API_BASE}/schedule/by-year?${params.toString()}`, {
        method: 'DELETE',
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Lỗi kết nối khi xóa thời khóa biểu theo năm học' };
    }
  },
  async getRetakes(maSV?: string): Promise<{ success: boolean; data: ThiLaiHocLai[] }> {
    try {
      const query = maSV ? `?maSV=${maSV}` : '';
      const res = await authFetch(`${API_BASE}/retakes${query}`);
      return await res.json();
    } catch {
      return { success: false, data: [] };
    }
  },
  async registerRetake(data: { maSV: string; maMH: string; loaiDangKy: 'THI_LAI' | 'HOC_LAI'; hocKy: string; namHoc: string; phiDiem?: number }): Promise<{ success: boolean; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/retakes/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Đăng ký thất bại' };
    }
  },
  async approveRetake(id: string, status: string, phiDiem?: number): Promise<{ success: boolean; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/retakes/${id}/approve`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trangThai: status, phiDiem }),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Duyệt thất bại' };
    }
  },
  /**
   * Canonical 3NF read adapter returning LegacyAttendanceProjection (`DiemDanh`-compatible)
   * sourced 100% from `/api/v2/attendance/records` (Phase 3.6.3 Pure V2 Cutover).
   */
  async getAttendance(params?: { maSV?: string; maMH?: string; lop?: string }): Promise<{ success: boolean; data: DiemDanh[] }> {
    const res = await this.getAttendanceRecords({
      maSV: params?.maSV,
      maMH: params?.maMH,
    });
    if (res.success && Array.isArray(res.data)) {
      let projected = projectAttendanceRecordsToDiemDanhList(res.data);
      if (params?.lop && params.lop.trim()) {
        const lopLower = params.lop.trim().toLowerCase();
        projected = projected.filter((item) => (item.lop || '').trim().toLowerCase() === lopLower);
      }
      return { success: true, data: projected };
    }
    return { success: false, data: [] };
  },
  async deleteAttendance(id: string): Promise<{ success: boolean; code?: string; message: string }> {
    const res = await this.deleteAttendanceRecord(id);
    return {
      success: res.success,
      code: res.code,
      message: res.message || (res.success ? 'Đã xóa bản ghi điểm danh thành công' : 'Xóa điểm danh thất bại'),
    };
  },
  async syncAttendanceTrainingPoints(
    input?: SyncTrainingPointsFromAttendanceInput
  ): Promise<{ success: boolean; message: string; count?: number; source?: string; data?: any[] }> {
    try {
      const res = await authFetch(`${API_BASE}/v2/attendance/sync-training-points`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input || {}),
      });
      const result = await res.json();
      if (result.success) {
        window.dispatchEvent(new CustomEvent('app-data-updated'));
      }
      return result;
    } catch {
      return { success: false, message: 'Không thể kết nối đồng bộ điểm rèn luyện' };
    }
  },
  async getExamNotices(maMH?: string): Promise<{ success: boolean; data: ThongBaoKiemTra[] }> {
    try {
      const query = maMH ? `?maMH=${encodeURIComponent(maMH)}` : '';
      const res = await authFetch(`${API_BASE}/exam-notices${query}`);
      const data = await res.json();
      if (data.success && Array.isArray(data.data)) {
        if (!maMH) {
          localStorage.setItem('cached_exam_notices', JSON.stringify(data.data));
        }
        return data;
      }
    } catch {
      // fallback
    }
    const cached = localStorage.getItem('cached_exam_notices');
    if (cached) {
      try {
        let list: ThongBaoKiemTra[] = JSON.parse(cached);
        if (maMH) list = list.filter((n) => n.maMH?.toLowerCase() === maMH.toLowerCase());
        return { success: true, data: list };
      } catch {}
    }
    return { success: false, data: [] };
  },
  async saveExamNotice(notice: Partial<ThongBaoKiemTra>): Promise<{ success: boolean; message: string; data?: ThongBaoKiemTra }> {
    try {
      const res = await authFetch(`${API_BASE}/exam-notices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(notice),
      });
      const result = await res.json();
      if (result.success && result.data) {
        try {
          const cached = localStorage.getItem('cached_exam_notices');
          let list: ThongBaoKiemTra[] = cached ? JSON.parse(cached) : [];
          list = [result.data, ...list.filter((n) => n.id !== result.data.id)];
          localStorage.setItem('cached_exam_notices', JSON.stringify(list));
        } catch {}
        window.dispatchEvent(new CustomEvent('app-data-updated'));
        window.dispatchEvent(new CustomEvent('exam-notices-updated'));
      }
      return result;
    } catch {
      return { success: false, message: 'Đăng thông báo kiểm tra thất bại' };
    }
  },
  async deleteExamNotice(id: string): Promise<{ success: boolean; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/exam-notices/${id}`, { method: 'DELETE' });
      const result = await res.json();
      try {
        const cached = localStorage.getItem('cached_exam_notices');
        if (cached) {
          let list: ThongBaoKiemTra[] = JSON.parse(cached);
          list = list.filter((n) => n.id !== id);
          localStorage.setItem('cached_exam_notices', JSON.stringify(list));
        }
      } catch {}
      window.dispatchEvent(new CustomEvent('app-data-updated'));
      window.dispatchEvent(new CustomEvent('exam-notices-updated'));
      return result;
    } catch {
      return { success: false, message: 'Xóa thông báo kiểm tra thất bại' };
    }
  },
  async getSummaryReport(): Promise<{ success: boolean; summary: any }> {
    try {
      const res = await authFetch(`${API_BASE}/reports/summary`);
      return await res.json();
    } catch {
      return { success: false, summary: null };
    }
  },
  async getSubjects(): Promise<{ success: boolean; data: MonHoc[] }> {
    try {
      const res = await authFetch(`${API_BASE}/subjects`);
      return await res.json();
    } catch {
      return { success: false, data: [] };
    }
  },
  async addSubject(subject: Partial<MonHoc>): Promise<{ success: boolean; message: string; data?: MonHoc }> {
    try {
      const res = await authFetch(`${API_BASE}/subjects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(subject),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Thêm môn học thất bại' };
    }
  },
  async updateSubject(maMH: string, subject: Partial<MonHoc>): Promise<{ success: boolean; message: string; data?: MonHoc }> {
    try {
      const res = await authFetch(`${API_BASE}/subjects/${encodeURIComponent(maMH)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(subject),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Cập nhật môn học thất bại' };
    }
  },
  async deleteSubject(maMH: string, id?: string, lop?: string): Promise<{ success: boolean; message: string }> {
    try {
      let url = `${API_BASE}/subjects/${encodeURIComponent(maMH)}`;
      const params = new URLSearchParams();
      if (id) params.append('id', id);
      if (lop) params.append('lop', lop);
      if (params.toString()) url += `?${params.toString()}`;
      const res = await authFetch(url, { method: 'DELETE' });
      return await res.json();
    } catch {
      return { success: false, message: 'Xóa môn học thất bại' };
    }
  },
  async importSubjects(subjects: Partial<MonHoc>[]): Promise<{ success: boolean; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/subjects/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subjects }),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Import môn học thất bại' };
    }
  },
  async deleteRetake(id: string): Promise<{ success: boolean; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/retakes/${id}`, { method: 'DELETE' });
      return await res.json();
    } catch {
      return { success: false, message: 'Xóa đơn thi lại thất bại' };
    }
  },
  async deleteClass(id: string): Promise<{ success: boolean; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/classes/${id}`, { method: 'DELETE' });
      return await res.json();
    } catch {
      return { success: false, message: 'Xóa lớp học thất bại' };
    }
  },
  async getHolidays(): Promise<{ success: boolean; data: NghiLe[] }> {
    try {
      const res = await authFetch(`${API_BASE}/holidays`);
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        try {
          localStorage.setItem('cached_holidays_list', JSON.stringify(json.data));
        } catch {
          // ignore
        }
        return json;
      }
    } catch {
      // fallback to localStorage cache
    }
    try {
      const cached = localStorage.getItem('cached_holidays_list');
      if (cached) {
        return { success: true, data: JSON.parse(cached) };
      }
    } catch {
      // ignore
    }
    return { success: true, data: [] };
  },
  async createHoliday(data: Partial<NghiLe>): Promise<{ success: boolean; message: string; data?: NghiLe }> {
    try {
      const res = await authFetch(`${API_BASE}/holidays`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      const json = await res.json();
      return json;
    } catch {
      // Fallback locally
      const item: NghiLe = {
        id: `holiday_${Date.now()}`,
        dipLe: data.dipLe || '',
        tuNgay: data.tuNgay || '',
        denNgay: data.denNgay || '',
        ghiChu: data.ghiChu,
        lop: data.lop || 'ALL',
        hocKy: data.hocKy || 'ALL',
        namHoc: data.namHoc || 'ALL',
        createdAt: new Date().toISOString(),
      };
      try {
        const cached = localStorage.getItem('cached_holidays_list');
        const list = cached ? JSON.parse(cached) : [];
        const next = [item, ...list];
        localStorage.setItem('cached_holidays_list', JSON.stringify(next));
      } catch {
        // ignore
      }
      return { success: true, message: 'Đã lưu lịch nghỉ lễ', data: item };
    }
  },
  async updateHoliday(id: string, data: Partial<NghiLe>): Promise<{ success: boolean; message: string; data?: NghiLe }> {
    try {
      const res = await authFetch(`${API_BASE}/holidays/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      return await res.json();
    } catch {
      try {
        const cached = localStorage.getItem('cached_holidays_list');
        if (cached) {
          const list = JSON.parse(cached);
          const next = list.map((h: NghiLe) => (h.id === id ? { ...h, ...data } : h));
          localStorage.setItem('cached_holidays_list', JSON.stringify(next));
        }
      } catch {
        // ignore
      }
      return { success: true, message: 'Cập nhật lịch nghỉ lễ thành công' };
    }
  },
  async deleteHoliday(id: string): Promise<{ success: boolean; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/holidays/${id}`, { method: 'DELETE' });
      return await res.json();
    } catch {
      try {
        const cached = localStorage.getItem('cached_holidays_list');
        if (cached) {
          const list = JSON.parse(cached);
          const next = list.filter((h: NghiLe) => h.id !== id);
          localStorage.setItem('cached_holidays_list', JSON.stringify(next));
        }
      } catch {
        // ignore
      }
      return { success: true, message: 'Đã xóa lịch nghỉ lễ' };
    }
  },
  async clearAllData(): Promise<{ success: boolean; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/admin/clear-all-data`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Lỗi khi kết nối máy chủ làm sạch dữ liệu' };
    }
  },
  async getAuditLogs(limit: number = 300): Promise<{ success: boolean; data: any[] }> {
    try {
      const res = await authFetch(`${API_BASE}/audit-logs?limit=${limit}`);
      return await res.json();
    } catch {
      return { success: false, data: [] };
    }
  },
  async createAuditLog(log: any): Promise<{ success: boolean; data?: any }> {
    try {
      const res = await authFetch(`${API_BASE}/audit-logs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(log),
      });
      return await res.json();
    } catch {
      return { success: false };
    }
  },
  async clearAuditLogs(): Promise<{ success: boolean; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/audit-logs`, { method: 'DELETE' });
      return await res.json();
    } catch {
      return { success: false, message: 'Lỗi khi xóa nhật ký hệ thống' };
    }
  },
  async getIdMappings(): Promise<{ success: boolean; data: any[]; count: number }> {
    try {
      const res = await authFetch(`${API_BASE}/migration/id-mappings`);
      return await res.json();
    } catch {
      return { success: false, data: [], count: 0 };
    }
  },
  async getMigrationConflicts(): Promise<{ success: boolean; data: any[]; count: number }> {
    try {
      const res = await authFetch(`${API_BASE}/migration/conflicts`);
      return await res.json();
    } catch {
      return { success: false, data: [], count: 0 };
    }
  },
  async runDataBackfill(batchTag?: string): Promise<{ success: boolean; data?: any; message?: string }> {
    try {
      const res = await authFetch(`${API_BASE}/migration/backfill`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ batchTag }),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Lỗi khi chạy migration backfill' };
    }
  },
  async getSystemConfig(): Promise<{ success: boolean; data?: Record<string, any> }> {
    try {
      const res = await fetch(`${API_BASE}/system-config`);
      return await res.json();
    } catch {
      return { success: false };
    }
  },
  async updateSystemConfig(config: Record<string, any>): Promise<{ success: boolean; data?: Record<string, any>; message?: string }> {
    try {
      const res = await authFetch(`${API_BASE}/system-config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Lỗi khi lưu cấu hình hệ thống' };
    }
  },
  // ============================================================================
  // COURSE SECTIONS API (PHASE 3.2.2)
  // ============================================================================
  async getCourseSections(filter?: CourseSectionFilterQuery): Promise<{
    success: boolean;
    data: CourseSectionView[];
    total: number;
    code?: string;
    message?: string;
    errors?: CourseSectionValidationError[];
  }> {
    try {
      const params = new URLSearchParams();
      if (filter?.hocKyId) params.set('hocKyId', filter.hocKyId);
      if (filter?.namHocId) params.set('namHocId', filter.namHocId);
      if (filter?.maMH) params.set('maMH', filter.maMH);
      if (filter?.lopId) params.set('lopId', filter.lopId);
      if (filter?.lecturerId) params.set('lecturerId', filter.lecturerId);
      if (filter?.sectionType) params.set('sectionType', filter.sectionType);
      if (filter?.status) params.set('status', filter.status);
      if (filter?.search) params.set('search', filter.search);
      const qs = params.toString();
      const res = await authFetch(`${API_BASE}/course-sections${qs ? `?${qs}` : ''}`);
      return await res.json();
    } catch {
      return { success: false, data: [], total: 0, message: 'Không thể kết nối máy chủ tải lớp học phần.' };
    }
  },
  async getCourseSectionById(id: string): Promise<{
    success: boolean;
    data?: CourseSectionView;
    code?: string;
    message?: string;
  }> {
    try {
      const res = await authFetch(`${API_BASE}/course-sections/${encodeURIComponent(id)}`);
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể tải thông tin lớp học phần.' };
    }
  },
  async createCourseSection(input: CreateCourseSectionInput): Promise<{
    success: boolean;
    data?: CourseSectionView;
    code?: string;
    message?: string;
    errors?: CourseSectionValidationError[];
  }> {
    try {
      const res = await authFetch(`${API_BASE}/course-sections`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể kết nối máy chủ khi tạo lớp học phần.' };
    }
  },
  async updateCourseSection(
    id: string,
    input: UpdateCourseSectionInput
  ): Promise<{
    success: boolean;
    data?: CourseSectionView;
    code?: string;
    message?: string;
    errors?: CourseSectionValidationError[];
  }> {
    try {
      const res = await authFetch(`${API_BASE}/course-sections/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể kết nối máy chủ khi cập nhật lớp học phần.' };
    }
  },
  async changeCourseSectionStatus(
    id: string,
    input: ChangeCourseSectionStatusInput
  ): Promise<{
    success: boolean;
    data?: CourseSectionView;
    code?: string;
    message?: string;
    errors?: CourseSectionValidationError[];
  }> {
    try {
      const res = await authFetch(`${API_BASE}/course-sections/${encodeURIComponent(id)}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể kết nối máy chủ khi chuyển trạng thái lớp học phần.' };
    }
  },
  async deleteCourseSection(id: string): Promise<{
    success: boolean;
    data?: { id: string };
    code?: string;
    message?: string;
    errors?: CourseSectionValidationError[];
  }> {
    try {
      const res = await authFetch(`${API_BASE}/course-sections/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể kết nối máy chủ khi xóa lớp học phần.' };
    }
  },

  // ==========================================================================
  // ENROLLMENTS (Phase 3.3 - 3NF REST API Client)
  // ==========================================================================
  async getEnrollments(filter?: EnrollmentFilterQuery): Promise<{
    success: boolean;
    data?: EnrollmentView[];
    total?: number;
    code?: string;
    message?: string;
    errors?: EnrollmentValidationError[];
  }> {
    try {
      const params = new URLSearchParams();
      if (filter?.courseSectionId) params.append('courseSectionId', filter.courseSectionId);
      if (filter?.maSV) params.append('maSV', filter.maSV);
      if (filter?.maMH) params.append('maMH', filter.maMH);
      if (filter?.hocKyId) params.append('hocKyId', filter.hocKyId);
      if (filter?.namHocId) params.append('namHocId', filter.namHocId);
      if (filter?.lopId) params.append('lopId', filter.lopId);
      if (filter?.lecturerId) params.append('lecturerId', filter.lecturerId);
      if (filter?.enrollmentStatus) params.append('enrollmentStatus', filter.enrollmentStatus);
      if (filter?.registrationType) params.append('registrationType', filter.registrationType);
      if (filter?.registrationSource) params.append('registrationSource', filter.registrationSource);
      if (filter?.search) params.append('search', filter.search);
      const qs = params.toString();
      const res = await authFetch(`${API_BASE}/enrollments${qs ? `?${qs}` : ''}`);
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể kết nối máy chủ khi tải danh sách ghi danh.' };
    }
  },
  async getEnrollmentById(id: string): Promise<{
    success: boolean;
    data?: EnrollmentView;
    code?: string;
    message?: string;
    errors?: EnrollmentValidationError[];
  }> {
    try {
      const res = await authFetch(`${API_BASE}/enrollments/${encodeURIComponent(id)}`);
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể kết nối máy chủ khi tải chi tiết ghi danh.' };
    }
  },
  async createEnrollment(input: CreateEnrollmentInput): Promise<{
    success: boolean;
    data?: EnrollmentView;
    code?: string;
    message?: string;
    errors?: EnrollmentValidationError[];
  }> {
    try {
      const res = await authFetch(`${API_BASE}/enrollments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể kết nối máy chủ khi tạo bản ghi ghi danh.' };
    }
  },
  async bulkEnrollByClass(input: BulkEnrollByClassInput): Promise<{
    success: boolean;
    data?: EnrollmentView[];
    total?: number;
    code?: string;
    message?: string;
    errors?: EnrollmentValidationError[];
  }> {
    try {
      const res = await authFetch(`${API_BASE}/enrollments/bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể kết nối máy chủ khi ghi danh hàng loạt.' };
    }
  },
  async updateEnrollment(
    id: string,
    input: UpdateEnrollmentInput
  ): Promise<{
    success: boolean;
    data?: EnrollmentView;
    code?: string;
    message?: string;
    errors?: EnrollmentValidationError[];
  }> {
    try {
      const res = await authFetch(`${API_BASE}/enrollments/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể kết nối máy chủ khi cập nhật ghi danh.' };
    }
  },
  async changeEnrollmentStatus(
    id: string,
    input: ChangeEnrollmentStatusInput
  ): Promise<{
    success: boolean;
    data?: EnrollmentView;
    code?: string;
    message?: string;
    errors?: EnrollmentValidationError[];
  }> {
    try {
      const res = await authFetch(`${API_BASE}/enrollments/${encodeURIComponent(id)}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      return await res.json();
    } catch {
      return {
        success: false,
        message: 'Không thể kết nối máy chủ khi chuyển trạng thái ghi danh.',
      };
    }
  },
  async deleteEnrollment(id: string): Promise<{
    success: boolean;
    data?: { id: string };
    code?: string;
    message?: string;
    errors?: EnrollmentValidationError[];
  }> {
    try {
      const res = await authFetch(`${API_BASE}/enrollments/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể kết nối máy chủ khi xóa bản ghi ghi danh.' };
    }
  },

  // ============================================================================
  // ATTENDANCE 3NF CANONICAL APIs (/api/v2/attendance/* & /api/students/:maSV/attendance-summary)
  // ============================================================================
  async getAttendanceSessions(filter?: AttendanceSessionFilterQuery): Promise<{
    success: boolean;
    data: AttendanceSessionView[];
    total?: number;
    code?: string;
    message?: string;
  }> {
    try {
      const params = new URLSearchParams();
      if (filter?.courseSectionId) params.set('courseSectionId', filter.courseSectionId);
      if (filter?.maMH) params.set('maMH', filter.maMH);
      if (filter?.hocKyId) params.set('hocKyId', filter.hocKyId);
      if (filter?.namHocId) params.set('namHocId', filter.namHocId);
      if (filter?.lecturerId) params.set('lecturerId', filter.lecturerId);
      if (filter?.sessionStatus) params.set('sessionStatus', filter.sessionStatus);
      if (filter?.fromDate) params.set('fromDate', filter.fromDate);
      if (filter?.toDate) params.set('toDate', filter.toDate);
      const qs = params.toString();
      const res = await authFetch(`${API_BASE}/v2/attendance/sessions${qs ? `?${qs}` : ''}`);
      return await res.json();
    } catch {
      return { success: false, data: [], message: 'Không thể tải danh sách buổi điểm danh.' };
    }
  },
  async getAttendanceSessionById(id: string): Promise<{
    success: boolean;
    data?: AttendanceSessionView;
    code?: string;
    message?: string;
  }> {
    try {
      const res = await authFetch(`${API_BASE}/v2/attendance/sessions/${encodeURIComponent(id)}`);
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể tải chi tiết buổi điểm danh.' };
    }
  },
  async createAttendanceSession(input: CreateAttendanceSessionInput): Promise<{
    success: boolean;
    data?: AttendanceSessionView;
    code?: string;
    message?: string;
    errors?: AttendanceValidationError[];
  }> {
    try {
      const res = await authFetch(`${API_BASE}/v2/attendance/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const result = await res.json();
      if (result.success) {
        window.dispatchEvent(new CustomEvent('attendance-updated'));
        window.dispatchEvent(new CustomEvent('app-data-updated'));
      }
      return result;
    } catch {
      return { success: false, message: 'Không thể tạo buổi điểm danh.' };
    }
  },
  async updateAttendanceSession(
    id: string,
    input: UpdateAttendanceSessionInput
  ): Promise<{
    success: boolean;
    data?: AttendanceSessionView;
    code?: string;
    message?: string;
    errors?: AttendanceValidationError[];
  }> {
    try {
      const res = await authFetch(`${API_BASE}/v2/attendance/sessions/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const result = await res.json();
      if (result.success) {
        window.dispatchEvent(new CustomEvent('attendance-updated'));
        window.dispatchEvent(new CustomEvent('app-data-updated'));
      }
      return result;
    } catch {
      return { success: false, message: 'Không thể cập nhật buổi điểm danh.' };
    }
  },
  async lockAttendanceSession(
    id: string,
    input?: LockAttendanceSessionInput
  ): Promise<{
    success: boolean;
    data?: AttendanceSessionView;
    code?: string;
    message?: string;
    errors?: AttendanceValidationError[];
  }> {
    try {
      const res = await authFetch(
        `${API_BASE}/v2/attendance/sessions/${encodeURIComponent(id)}/lock`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input || {}),
        }
      );
      const result = await res.json();
      if (result.success) {
        window.dispatchEvent(new CustomEvent('attendance-updated'));
        window.dispatchEvent(new CustomEvent('app-data-updated'));
      }
      return result;
    } catch {
      return { success: false, message: 'Không thể khóa buổi điểm danh.' };
    }
  },
  async reopenAttendanceSession(
    id: string,
    input: ReopenAttendanceSessionInput
  ): Promise<{
    success: boolean;
    data?: AttendanceSessionView;
    code?: string;
    message?: string;
    errors?: AttendanceValidationError[];
  }> {
    try {
      const res = await authFetch(
        `${API_BASE}/v2/attendance/sessions/${encodeURIComponent(id)}/reopen`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        }
      );
      const result = await res.json();
      if (result.success) {
        window.dispatchEvent(new CustomEvent('attendance-updated'));
        window.dispatchEvent(new CustomEvent('app-data-updated'));
      }
      return result;
    } catch {
      return { success: false, message: 'Không thể mở khóa buổi điểm danh.' };
    }
  },
  async cancelAttendanceSession(
    id: string,
    input: CancelAttendanceSessionInput
  ): Promise<{
    success: boolean;
    data?: AttendanceSessionView;
    code?: string;
    message?: string;
    errors?: AttendanceValidationError[];
  }> {
    try {
      const res = await authFetch(
        `${API_BASE}/v2/attendance/sessions/${encodeURIComponent(id)}/cancel`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        }
      );
      const result = await res.json();
      if (result.success) {
        window.dispatchEvent(new CustomEvent('attendance-updated'));
        window.dispatchEvent(new CustomEvent('app-data-updated'));
      }
      return result;
    } catch {
      return { success: false, message: 'Không thể hủy buổi điểm danh.' };
    }
  },
  async deleteAttendanceSession(id: string): Promise<{
    success: boolean;
    data?: { id: string };
    code?: string;
    message?: string;
    errors?: AttendanceValidationError[];
  }> {
    try {
      const res = await authFetch(`${API_BASE}/v2/attendance/sessions/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const result = await res.json();
      if (result.success) {
        window.dispatchEvent(new CustomEvent('attendance-updated'));
        window.dispatchEvent(new CustomEvent('app-data-updated'));
      }
      return result;
    } catch {
      return { success: false, message: 'Không thể xóa buổi điểm danh.' };
    }
  },
  async getAttendanceRecords(filter?: AttendanceRecordFilterQuery): Promise<{
    success: boolean;
    data: AttendanceRecordView[];
    total?: number;
    code?: string;
    message?: string;
  }> {
    try {
      const params = new URLSearchParams();
      if (filter?.sessionId) params.set('sessionId', filter.sessionId);
      if (filter?.enrollmentId) params.set('enrollmentId', filter.enrollmentId);
      if (filter?.courseSectionId) params.set('courseSectionId', filter.courseSectionId);
      if (filter?.maSV) params.set('maSV', filter.maSV);
      if (filter?.maMH) params.set('maMH', filter.maMH);
      if (filter?.hocKyId) params.set('hocKyId', filter.hocKyId);
      if (filter?.namHocId) params.set('namHocId', filter.namHocId);
      if (filter?.lopId) params.set('lopId', filter.lopId);
      if (filter?.lecturerId) params.set('lecturerId', filter.lecturerId);
      if (filter?.attendanceStatus) params.set('attendanceStatus', filter.attendanceStatus);
      if (filter?.fromDate) params.set('fromDate', filter.fromDate);
      if (filter?.toDate) params.set('toDate', filter.toDate);
      if (filter?.search) params.set('search', filter.search);
      const qs = params.toString();
      const res = await authFetch(`${API_BASE}/v2/attendance/records${qs ? `?${qs}` : ''}`);
      return await res.json();
    } catch {
      return { success: false, data: [], message: 'Không thể tải danh sách bản ghi điểm danh.' };
    }
  },
  async getAttendanceRecordById(id: string): Promise<{
    success: boolean;
    data?: AttendanceRecordView;
    code?: string;
    message?: string;
  }> {
    try {
      const res = await authFetch(`${API_BASE}/v2/attendance/records/${encodeURIComponent(id)}`);
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể tải chi tiết bản ghi điểm danh.' };
    }
  },
  async bulkMarkAttendance(
    sessionId: string,
    input: BulkMarkAttendanceInput
  ): Promise<{
    success: boolean;
    data?: {
      session: AttendanceSessionView;
      records: AttendanceRecordView[];
      createdCount: number;
      updatedCount: number;
    };
    code?: string;
    message?: string;
    errors?: AttendanceValidationError[];
  }> {
    try {
      const res = await authFetch(
        `${API_BASE}/v2/attendance/sessions/${encodeURIComponent(sessionId)}/records/bulk`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        }
      );
      const result = await res.json();
      if (result.success) {
        window.dispatchEvent(new CustomEvent('attendance-updated'));
        window.dispatchEvent(new CustomEvent('app-data-updated'));
      }
      return result;
    } catch {
      return { success: false, message: 'Không thể lưu điểm danh hàng loạt.' };
    }
  },
  async updateAttendanceRecord(
    id: string,
    input: UpdateAttendanceRecordInput
  ): Promise<{
    success: boolean;
    data?: AttendanceRecordView;
    code?: string;
    message?: string;
    errors?: AttendanceValidationError[];
  }> {
    try {
      const res = await authFetch(`${API_BASE}/v2/attendance/records/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const result = await res.json();
      if (result.success) {
        window.dispatchEvent(new CustomEvent('attendance-updated'));
        window.dispatchEvent(new CustomEvent('app-data-updated'));
      }
      return result;
    } catch {
      return { success: false, message: 'Không thể cập nhật bản ghi điểm danh.' };
    }
  },
  async deleteAttendanceRecord(id: string): Promise<{
    success: boolean;
    data?: { id: string };
    code?: string;
    message?: string;
    errors?: AttendanceValidationError[];
  }> {
    try {
      const res = await authFetch(`${API_BASE}/v2/attendance/records/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const result = await res.json();
      if (result.success) {
        window.dispatchEvent(new CustomEvent('attendance-updated'));
        window.dispatchEvent(new CustomEvent('app-data-updated'));
      }
      return result;
    } catch {
      return { success: false, message: 'Không thể xóa bản ghi điểm danh.' };
    }
  },
  async getSectionAttendanceSummary(courseSectionId: string): Promise<{
    success: boolean;
    data?: SectionAttendanceSummaryReport;
    code?: string;
    message?: string;
  }> {
    try {
      const res = await authFetch(
        `${API_BASE}/v2/attendance/sections/${encodeURIComponent(courseSectionId)}/summary`
      );
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể tải báo cáo chuyên cần lớp học phần.' };
    }
  },
  async getStudentAttendanceSummary(
    maSV: string,
    params?: { hocKyId?: string; namHocId?: string; courseSectionId?: string }
  ): Promise<{
    success: boolean;
    data?: StudentAttendanceSummaryReport;
    code?: string;
    message?: string;
  }> {
    try {
      const qs = new URLSearchParams();
      if (params?.hocKyId) qs.set('hocKyId', params.hocKyId);
      if (params?.namHocId) qs.set('namHocId', params.namHocId);
      if (params?.courseSectionId) qs.set('courseSectionId', params.courseSectionId);
      const queryStr = qs.toString();
      const res = await authFetch(
        `${API_BASE}/students/${encodeURIComponent(maSV)}/attendance-summary${queryStr ? `?${queryStr}` : ''}`
      );
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể tải tổng hợp chuyên cần sinh viên.' };
    }
  },
};


