import { User, CreateUserPayload, UpdateUserPayload, FacultyCatalogItem, SinhVien, Diem, RenLuyen, ThoiKhoaBieu, ThiLaiHocLai, GpaSummary, HocKy, NamHoc, Lop, DiemDanh, ThongBaoKiemTra, MonHoc, NghiLe } from '../types';
const API_BASE = '/api';

// In-memory only auth & CSRF tokens (zero auth tokens stored in localStorage/sessionStorage)
let inMemoryAuthToken: string | null = null;
let inMemoryCsrfToken: string | null = null;

export const getCsrfToken = (): string | null => {
  if (inMemoryCsrfToken) return inMemoryCsrfToken;
  if (typeof document === 'undefined') return null;
  try {
    const match = document.cookie.match(/(?:^|;\s*)tdnu_csrf=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
};

export const getAuthToken = (): string | null => inMemoryAuthToken;

export const setAuthToken = (token: string | null): void => {
  inMemoryAuthToken = token || null;
  try {
    // Purge any legacy localStorage token left from earlier versions
    localStorage.removeItem('app_auth_token');
  } catch {
    // ignore storage error
  }
};

export const clearAuthToken = (): void => {
  inMemoryAuthToken = null;
  inMemoryCsrfToken = null;
  try {
    localStorage.removeItem('app_auth_token');
  } catch {
    // ignore storage error
  }
};

export const getAuthHeaders = (extra?: HeadersInit): HeadersInit => {
  const token = getAuthToken();
  const csrf = getCsrfToken();
  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest',
  };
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
  if (csrf && !headers['X-CSRF-Token']) {
    headers['X-CSRF-Token'] = csrf;
  }
  return headers;
};

const authFetch = (input: RequestInfo | URL, init: RequestInit = {}) => {
  return fetch(input, {
    ...init,
    credentials: 'include',
    headers: getAuthHeaders(init.headers),
  });
};

export const apiService = {
  async login(username: string, password: string): Promise<{ success: boolean; user?: User; accessToken?: string; csrfToken?: string; message?: string }> {
    try {
      const res = await fetch(`${API_BASE}/auth/login`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ username, password }),
      });
      const data = await res.json();
      if (data?.success) {
        if (data?.accessToken) setAuthToken(data.accessToken);
        if (data?.csrfToken) inMemoryCsrfToken = data.csrfToken;
      }
      return data;
    } catch {
      return { success: false, message: 'Lỗi kết nối máy chủ API' };
    }
  },
  async logout(): Promise<{ success: boolean; message?: string }> {
    try {
      const res = await authFetch(`${API_BASE}/auth/logout`, { method: 'POST' });
      clearAuthToken();
      return await res.json();
    } catch {
      clearAuthToken();
      return { success: true };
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
  async resetUserPassword(
    id: string,
    newPassword?: string
  ): Promise<{ success: boolean; message: string; data?: User; temporaryPassword?: string; oneTimeDisplay?: boolean }> {
    try {
      const res = await authFetch(`${API_BASE}/users/${id}/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newPassword ? { newPassword } : {}),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể đặt lại mật khẩu người dùng' };
    }
  },
  async createUser(userData: CreateUserPayload): Promise<{ success: boolean; message: string; data?: User; temporaryPassword?: string; oneTimeDisplay?: boolean }> {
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
  async updateUser(id: string, userData: UpdateUserPayload): Promise<{ success: boolean; message: string; data?: User }> {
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
      const items = Array.isArray(payload.schedules) ? payload.schedules : [];
      if (items.length === 0) {
        return { success: false, message: 'Không có bản ghi thời khóa biểu hợp lệ để nhập' };
      }
      const created: ThoiKhoaBieu[] = [];
      let failedCount = 0;
      for (const item of items) {
        const thu = Number(item.thu || 2);
        const tietBatDau = Number(item.tietBatDau || 1);
        const soTiet = Number(item.soTiet || 3);
        const phongHoc = item.phongHoc || item.phong || 'A2-201';
        const body = {
          ...item,
          lop: item.lop || payload.lop || '',
          hocKy: item.hocKy || payload.hocKy || 'HK1',
          namHoc: item.namHoc || payload.namHoc || '2025-2026',
          applyToClass: Boolean(item.lop || payload.lop) && !item.maSV,
          phongHoc,
          lichHoc:
            Array.isArray(item.lichHoc) && item.lichHoc.length > 0
              ? item.lichHoc
              : [{ thu, tietBatDau, soTiet, phong: phongHoc }],
        };
        const res = await authFetch(`${API_BASE}/schedule`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const json = await res.json();
        if (res.ok && json?.success) {
          if (Array.isArray(json.data)) created.push(...json.data);
          else if (json.data) created.push(json.data);
        } else {
          failedCount++;
        }
      }
      if (created.length === 0) {
        return { success: false, message: 'Không thể lưu thời khóa biểu lên máy chủ' };
      }
      return {
        success: true,
        message:
          failedCount > 0
            ? `Đã nhập ${created.length} bản ghi thời khóa biểu (${failedCount} mục bỏ qua)`
            : `Đã nhập thành công ${created.length} bản ghi thời khóa biểu vào PostgreSQL`,
        parsedCount: created.length,
        data: created,
      };
    } catch {
      return { success: false, message: 'Upload & parse file thời khóa biểu thất bại' };
    }
  },
  async importScheduleExcel(schedules: any[]): Promise<{ success: boolean; message: string; importedCount?: number }> {
    try {
      if (!Array.isArray(schedules) || schedules.length === 0) {
        return { success: false, message: 'Danh sách thời khóa biểu trống' };
      }
      let importedCount = 0;
      for (const item of schedules) {
        if (!item?.maMH || !item?.tenMH) continue;
        const res = await authFetch(`${API_BASE}/schedule`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(item),
        });
        const json = await res.json();
        if (res.ok && json?.success) {
          importedCount += Array.isArray(json.data) ? json.data.length : 1;
        }
      }
      if (importedCount === 0) {
        return { success: false, message: 'Import thời khóa biểu từ Excel thất bại' };
      }
      return {
        success: true,
        message: `Import thành công ${importedCount} bản ghi thời khóa biểu vào PostgreSQL!`,
        importedCount,
      };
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
  async approveRetake(id: string, status: string, phiDiem?: number): Promise<{ success: boolean; message: string; data?: ThiLaiHocLai }> {
    try {
      const res = await authFetch(`${API_BASE}/retakes/${encodeURIComponent(id)}/approve`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trangThai: status, ...(phiDiem !== undefined ? { phiDiem } : {}) }),
      });
      const json = await res.json().catch(() => null);
      if (json && typeof json.success === 'boolean') return json;
      return { success: false, message: 'Cập nhật hồ sơ đăng ký thất bại' };
    } catch {
      return { success: false, message: 'Cập nhật hồ sơ đăng ký thất bại' };
    }
  },
  async getAttendance(params?: { maSV?: string; maMH?: string; lop?: string }): Promise<{ success: boolean; data: DiemDanh[]; code?: string; message?: string }> {
    try {
      try {
        localStorage.removeItem('cached_attendance_list');
      } catch {
        // ignore storage restrictions
      }
      const query = new URLSearchParams(params as Record<string, string>).toString();
      const res = await authFetch(`${API_BASE}/attendance?${query}`);
      const data = await res.json().catch(() => null);
      if (res.status === 503 || data?.code === 'SERVICE_UNAVAILABLE') {
        return {
          success: false,
          code: 'SERVICE_UNAVAILABLE',
          message: data?.message || 'Cơ sở dữ liệu hiện không khả dụng. Vui lòng thử lại sau.',
          data: [],
        };
      }
      if (res.ok && data?.success && Array.isArray(data.data)) {
        return data;
      }
      return {
        success: false,
        code: data?.code,
        message: data?.message || 'Không thể tải danh sách điểm danh từ máy chủ.',
        data: [],
      };
    } catch {
      return {
        success: false,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Không thể kết nối máy chủ điểm danh. Vui lòng thử lại sau.',
        data: [],
      };
    }
  },
  async saveAttendance(data: Partial<DiemDanh>): Promise<{ success: boolean; message: string; code?: string; data?: DiemDanh; trainingPoint?: any }> {
    try {
      const res = await authFetch(`${API_BASE}/attendance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      const result = await res.json().catch(() => null);
      if (res.status === 503 || result?.code === 'SERVICE_UNAVAILABLE') {
        return {
          success: false,
          code: 'SERVICE_UNAVAILABLE',
          message: result?.message || 'Cơ sở dữ liệu hiện không khả dụng. Vui lòng thử lại sau.',
        };
      }
      if (result?.success && result?.data) {
        window.dispatchEvent(new CustomEvent('app-data-updated'));
        window.dispatchEvent(new CustomEvent('attendance-updated'));
      }
      return result || { success: false, message: 'Không thể lưu thông tin điểm danh' };
    } catch {
      return { success: false, code: 'SERVICE_UNAVAILABLE', message: 'Không thể lưu thông tin điểm danh do lỗi kết nối máy chủ.' };
    }
  },
  async deleteAttendance(id: string): Promise<{ success: boolean; message: string; code?: string }> {
    try {
      const res = await authFetch(`${API_BASE}/attendance/${id}`, { method: 'DELETE' });
      const result = await res.json().catch(() => null);
      if (res.status === 503 || result?.code === 'SERVICE_UNAVAILABLE') {
        return {
          success: false,
          code: 'SERVICE_UNAVAILABLE',
          message: result?.message || 'Cơ sở dữ liệu hiện không khả dụng. Vui lòng thử lại sau.',
        };
      }
      if (result?.success) {
        window.dispatchEvent(new CustomEvent('app-data-updated'));
        window.dispatchEvent(new CustomEvent('attendance-updated'));
      }
      return result || { success: false, message: 'Xóa điểm danh thất bại' };
    } catch {
      return { success: false, code: 'SERVICE_UNAVAILABLE', message: 'Xóa điểm danh thất bại do lỗi kết nối máy chủ.' };
    }
  },
  async syncAttendanceTrainingPoints(): Promise<{ success: boolean; message: string; count?: number; data?: any[] }> {
    try {
      const res = await authFetch(`${API_BASE}/attendance/sync-training-points`, { method: 'POST' });
      const result = await res.json();
      window.dispatchEvent(new CustomEvent('app-data-updated'));
      return result;
    } catch {
      return { success: false, message: 'Không thể kết nối đồng bộ điểm rèn luyện' };
    }
  },
  async getExamNotices(maMH?: string): Promise<{ success: boolean; data: ThongBaoKiemTra[]; code?: string; message?: string }> {
    try {
      try {
        localStorage.removeItem('cached_exam_notices');
      } catch {
        // ignore storage restrictions
      }
      const query = maMH ? `?maMH=${encodeURIComponent(maMH)}` : '';
      const res = await authFetch(`${API_BASE}/exam-notices${query}`);
      const data = await res.json().catch(() => null);
      if (res.status === 503 || data?.code === 'SERVICE_UNAVAILABLE') {
        return {
          success: false,
          code: 'SERVICE_UNAVAILABLE',
          message: data?.message || 'Cơ sở dữ liệu hiện không khả dụng. Vui lòng thử lại sau.',
          data: [],
        };
      }
      if (res.ok && data?.success && Array.isArray(data.data)) {
        return data;
      }
      return {
        success: false,
        code: data?.code,
        message: data?.message || 'Không thể tải thông báo kiểm tra từ máy chủ.',
        data: [],
      };
    } catch {
      return {
        success: false,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Không thể kết nối máy chủ thông báo kiểm tra. Vui lòng thử lại sau.',
        data: [],
      };
    }
  },
  async saveExamNotice(notice: Partial<ThongBaoKiemTra>): Promise<{ success: boolean; message: string; code?: string; data?: ThongBaoKiemTra }> {
    try {
      const res = await authFetch(`${API_BASE}/exam-notices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(notice),
      });
      const result = await res.json().catch(() => null);
      if (res.status === 503 || result?.code === 'SERVICE_UNAVAILABLE') {
        return {
          success: false,
          code: 'SERVICE_UNAVAILABLE',
          message: result?.message || 'Cơ sở dữ liệu hiện không khả dụng. Vui lòng thử lại sau.',
        };
      }
      if (result?.success && result?.data) {
        window.dispatchEvent(new CustomEvent('app-data-updated'));
        window.dispatchEvent(new CustomEvent('exam-notices-updated'));
      }
      return result || { success: false, message: 'Đăng thông báo kiểm tra thất bại' };
    } catch {
      return { success: false, code: 'SERVICE_UNAVAILABLE', message: 'Đăng thông báo kiểm tra thất bại do lỗi kết nối máy chủ.' };
    }
  },
  async deleteExamNotice(id: string): Promise<{ success: boolean; message: string; code?: string }> {
    try {
      const res = await authFetch(`${API_BASE}/exam-notices/${id}`, { method: 'DELETE' });
      const result = await res.json().catch(() => null);
      if (res.status === 503 || result?.code === 'SERVICE_UNAVAILABLE') {
        return {
          success: false,
          code: 'SERVICE_UNAVAILABLE',
          message: result?.message || 'Cơ sở dữ liệu hiện không khả dụng. Vui lòng thử lại sau.',
        };
      }
      if (result?.success) {
        window.dispatchEvent(new CustomEvent('app-data-updated'));
        window.dispatchEvent(new CustomEvent('exam-notices-updated'));
      }
      return result || { success: false, message: 'Xóa thông báo kiểm tra thất bại' };
    } catch {
      return { success: false, code: 'SERVICE_UNAVAILABLE', message: 'Xóa thông báo kiểm tra thất bại do lỗi kết nối máy chủ.' };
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
      const res = await authFetch(`${API_BASE}/retakes/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const json = await res.json().catch(() => null);
      if (json && typeof json.success === 'boolean') return json;
      return { success: false, message: 'Xóa đơn thi lại thất bại' };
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
  async getHolidays(): Promise<{ success: boolean; data: NghiLe[]; code?: string; message?: string }> {
    try {
      try {
        localStorage.removeItem('cached_holidays_list');
      } catch {
        // ignore storage restrictions
      }
      const res = await authFetch(`${API_BASE}/holidays`);
      const json = await res.json().catch(() => null);
      if (res.status === 503 || json?.code === 'SERVICE_UNAVAILABLE') {
        return {
          success: false,
          code: 'SERVICE_UNAVAILABLE',
          message: json?.message || 'Cơ sở dữ liệu hiện không khả dụng. Vui lòng thử lại sau.',
          data: [],
        };
      }
      if (res.ok && json?.success && Array.isArray(json.data)) {
        return json;
      }
      return {
        success: false,
        code: json?.code,
        message: json?.message || 'Không thể tải lịch nghỉ lễ từ máy chủ.',
        data: [],
      };
    } catch {
      return {
        success: false,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Không thể kết nối máy chủ lịch nghỉ lễ. Vui lòng thử lại sau.',
        data: [],
      };
    }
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
      return { success: false, message: 'Không thể lưu lịch nghỉ lễ do lỗi kết nối máy chủ.' };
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
      return { success: false, message: 'Không thể cập nhật lịch nghỉ lễ do lỗi kết nối máy chủ.' };
    }
  },
  async deleteHoliday(id: string): Promise<{ success: boolean; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/holidays/${id}`, { method: 'DELETE' });
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể xóa lịch nghỉ lễ do lỗi kết nối máy chủ.' };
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
  async getSystemConfig(): Promise<{ success: boolean; data?: Record<string, any>; code?: string; message?: string }> {
    try {
      const res = await fetch(`${API_BASE}/system-config`);
      const json = await res.json();
      if (!res.ok) {
        return {
          success: false,
          code: json?.code || (res.status === 503 ? 'SERVICE_UNAVAILABLE' : undefined),
          message: json?.message || 'Cơ sở dữ liệu hiện không khả dụng. Vui lòng thử lại sau.',
        };
      }
      return json;
    } catch {
      return {
        success: false,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Cơ sở dữ liệu hiện không khả dụng. Vui lòng thử lại sau.',
      };
    }
  },
  async updateSystemConfig(config: Record<string, any>): Promise<{ success: boolean; data?: Record<string, any>; code?: string; message?: string }> {
    try {
      const res = await authFetch(`${API_BASE}/system-config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      return await res.json();
    } catch {
      return {
        success: false,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Cơ sở dữ liệu hiện không khả dụng. Vui lòng thử lại sau.',
      };
    }
  },
  async getFaculties(activeOnly?: boolean): Promise<{ success: boolean; data: FacultyCatalogItem[]; message?: string }> {
    try {
      const qs = activeOnly ? '?activeOnly=true' : '';
      const res = await authFetch(`${API_BASE}/faculties${qs}`);
      const json = await res.json().catch(() => null);
      if (json && json.success && Array.isArray(json.data)) return json;
      return { success: false, data: [], message: json?.message || 'Không thể tải danh mục khoa thống nhất' };
    } catch {
      return { success: false, data: [], message: 'Lỗi kết nối khi tải danh mục khoa' };
    }
  },
  async createFaculty(data: {
    code?: string;
    name: string;
    shortName?: string;
    description?: string;
    isActive?: boolean;
  }): Promise<{ success: boolean; message: string; data?: FacultyCatalogItem }> {
    try {
      const res = await authFetch(`${API_BASE}/faculties`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể thêm khoa mới' };
    }
  },
  async updateFaculty(
    id: string,
    data: {
      code?: string;
      name: string;
      shortName?: string;
      description?: string;
      isActive?: boolean;
    }
  ): Promise<{ success: boolean; message: string; data?: FacultyCatalogItem }> {
    try {
      const res = await authFetch(`${API_BASE}/faculties/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể cập nhật thông tin khoa' };
    }
  },
  async deleteFaculty(id: string): Promise<{ success: boolean; message: string }> {
    try {
      const res = await authFetch(`${API_BASE}/faculties/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      return await res.json();
    } catch {
      return { success: false, message: 'Không thể xóa khoa' };
    }
  },
};


