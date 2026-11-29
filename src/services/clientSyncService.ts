// src/services/clientSyncService.ts
// Client-side Data Synchronization Service
// Quản lý kết nối SSE realtime (/api/sync/events), tự động kết nối lại có backoff + resync,
// đồng thời cung cấp các hàm cập nhật bất biến (idempotent patchers) cho toàn bộ các module.

import { getAuthToken } from './apiService';
import {
  SinhVien,
  User,
  Diem,
  RenLuyen,
  ThoiKhoaBieu,
  ThiLaiHocLai,
  DiemDanh,
  ThongBaoKiemTra,
} from '../types';
import {
  AttendanceSyncEvent,
  DataSyncEvent,
  StudentPersonalPatch,
  UserPersonalPatch,
} from '../types/sync';

export function isAttendanceSyncEvent(event: DataSyncEvent): event is AttendanceSyncEvent {
  return event.type === 'entity.attendance.synced';
}

export type SyncEventListener = (event: DataSyncEvent) => void;
export type ReconnectListener = () => void;

class ClientDataSyncService {
  private eventSource: EventSource | null = null;
  private listeners = new Set<SyncEventListener>();
  private reconnectListeners = new Set<ReconnectListener>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private connectedOnce = false;
  private active = false;
  private lastAppliedVersion = 0;

  connect(): void {
    if (typeof window === 'undefined' || !window.EventSource) return;
    const token = getAuthToken();
    if (!token) return;

    this.active = true;
    this.openStream(token);
  }

  private openStream(token: string): void {
    if (!this.active) return;
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }

    const url = `/api/sync/events?token=${encodeURIComponent(token)}`;
    const es = new EventSource(url);
    this.eventSource = es;

    es.onopen = () => {
      const wasReconnect = this.connectedOnce && this.reconnectAttempt > 0;
      this.connectedOnce = true;
      this.reconnectAttempt = 0;
      if (wasReconnect) {
        this.reconnectListeners.forEach((cb) => {
          try {
            cb();
          } catch {
            // ignore listener error
          }
        });
      }
    };

    es.onmessage = (msg) => {
      try {
        const parsed = JSON.parse(msg.data);
        if (!parsed || typeof parsed !== 'object') return;
        if (parsed.type === 'CONNECTED') return;

        const evt = parsed as DataSyncEvent;
        if (typeof evt.version === 'number' && evt.version > 0) {
          if (evt.version <= this.lastAppliedVersion) return;
          this.lastAppliedVersion = evt.version;
        }
        this.notifyListeners(evt);
      } catch {
        // ignore malformed SSE frame
      }
    };

    es.onerror = () => {
      es.close();
      if (this.eventSource === es) {
        this.eventSource = null;
      }
      if (!this.active) return;

      const latestToken = getAuthToken();
      if (!latestToken) {
        this.disconnect();
        return;
      }

      const delay = Math.min(30000, 1000 * Math.pow(2, this.reconnectAttempt));
      this.reconnectAttempt += 1;
      if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => {
        const refreshedToken = getAuthToken();
        if (this.active && refreshedToken) {
          this.openStream(refreshedToken);
        }
      }, delay);
    };
  }

  disconnect(): void {
    this.active = false;
    this.connectedOnce = false;
    this.reconnectAttempt = 0;
    this.lastAppliedVersion = 0;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
  }

  subscribe(listener: SyncEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onReconnect(listener: ReconnectListener): () => void {
    this.reconnectListeners.add(listener);
    return () => {
      this.reconnectListeners.delete(listener);
    };
  }

  /**
   * Phát sự kiện cục bộ ngay lập tức cho tất cả các module đang mở trong cùng phiên,
   * trước khi máy chủ phản hồi SSE (hàm patch đều idempotent nên không gây trùng lặp).
   */
  emitLocal(event: DataSyncEvent): void {
    this.notifyListeners(event);
  }

  private notifyListeners(event: DataSyncEvent): void {
    this.listeners.forEach((listener) => {
      try {
        listener(event);
      } catch {
        // isolate individual module listener failure
      }
    });
  }
}

export const clientSyncService = new ClientDataSyncService();

// ============================================================================
// PURE IDEMPOTENT MODULE STATE PATCHERS
// ============================================================================

export function applyStudentSyncToStudents(
  list: SinhVien[],
  maSV: string,
  patch: StudentPersonalPatch
): SinhVien[] {
  const clean = maSV.trim().toLowerCase();
  return list.map((s) => {
    if (s.maSV.trim().toLowerCase() !== clean) return s;
    return {
      ...s,
      ...(patch.hoTen !== undefined ? { hoTen: patch.hoTen } : {}),
      ...(patch.email !== undefined ? { email: patch.email } : {}),
      ...(patch.lop !== undefined ? { lop: patch.lop } : {}),
      ...(patch.lopId !== undefined ? { lopId: patch.lopId } : {}),
      ...(patch.khoa !== undefined ? { khoa: patch.khoa } : {}),
      ...(patch.soDienThoai !== undefined ? { soDienThoai: patch.soDienThoai } : {}),
      ...(patch.diaChi !== undefined ? { diaChi: patch.diaChi } : {}),
      ...(patch.avatar !== undefined ? { avatar: patch.avatar } : {}),
      ...(patch.ngaySinh !== undefined ? { ngaySinh: patch.ngaySinh } : {}),
      ...(patch.gioiTinh !== undefined ? { gioiTinh: patch.gioiTinh as SinhVien['gioiTinh'] } : {}),
      ...(patch.trangThai !== undefined ? { trangThai: patch.trangThai as SinhVien['trangThai'] } : {}),
    };
  });
}

export function applyStudentSyncToUsers(
  list: User[],
  maSV: string,
  patch: StudentPersonalPatch
): User[] {
  const clean = maSV.trim().toLowerCase();
  return list.map((u) => {
    const matches =
      u.username.trim().toLowerCase() === clean ||
      u.studentCode?.trim().toLowerCase() === clean;
    if (!matches) return u;
    return {
      ...u,
      ...(patch.hoTen !== undefined ? { fullName: patch.hoTen } : {}),
      ...(patch.email !== undefined ? { email: patch.email } : {}),
      ...(patch.khoa !== undefined ? { faculty: patch.khoa } : {}),
      ...(patch.avatar !== undefined ? { avatar: patch.avatar } : {}),
    };
  });
}

export function applyStudentSyncToGrades(
  list: Diem[],
  maSV: string,
  patch: StudentPersonalPatch
): Diem[] {
  if (patch.hoTen === undefined) return list;
  const clean = maSV.trim().toLowerCase();
  return list.map((g) =>
    g.maSV.trim().toLowerCase() === clean ? { ...g, hoTenSV: patch.hoTen } : g
  );
}

export function applyStudentSyncToTraining(
  list: RenLuyen[],
  maSV: string,
  patch: StudentPersonalPatch
): RenLuyen[] {
  if (patch.hoTen === undefined && patch.lop === undefined) return list;
  const clean = maSV.trim().toLowerCase();
  return list.map((r) => {
    if (r.maSV.trim().toLowerCase() !== clean) return r;
    return {
      ...r,
      ...(patch.hoTen !== undefined ? { hoTenSV: patch.hoTen } : {}),
      ...(patch.lop !== undefined ? { lop: patch.lop } : {}),
    };
  });
}

export function applyStudentSyncToSchedule(
  list: ThoiKhoaBieu[],
  maSV: string,
  patch: StudentPersonalPatch
): ThoiKhoaBieu[] {
  if (patch.lop === undefined && patch.lopId === undefined) return list;
  const clean = maSV.trim().toLowerCase();
  return list.map((t) => {
    if (t.maSV.trim().toLowerCase() !== clean) return t;
    return {
      ...t,
      ...(patch.lop !== undefined ? { lop: patch.lop } : {}),
      ...(patch.lopId !== undefined ? { lopID: patch.lopId } : patch.lop !== undefined ? { lopID: patch.lop } : {}),
    };
  });
}

export function applyStudentSyncToRetakes(
  list: ThiLaiHocLai[],
  maSV: string,
  patch: StudentPersonalPatch
): ThiLaiHocLai[] {
  if (patch.hoTen === undefined) return list;
  const clean = maSV.trim().toLowerCase();
  return list.map((r) =>
    r.maSV.trim().toLowerCase() === clean ? { ...r, hoTenSV: patch.hoTen } : r
  );
}

export function applyStudentSyncToAttendance(
  list: DiemDanh[],
  maSV: string,
  patch: StudentPersonalPatch
): DiemDanh[] {
  if (patch.hoTen === undefined && patch.lop === undefined) return list;
  const clean = maSV.trim().toLowerCase();
  return list.map((a) => {
    if (a.maSV.trim().toLowerCase() !== clean) return a;
    return {
      ...a,
      ...(patch.hoTen !== undefined ? { hoTenSV: patch.hoTen } : {}),
      ...(patch.lop !== undefined ? { lop: patch.lop } : {}),
    };
  });
}

export function applyStaffRenameToSchedule(
  list: ThoiKhoaBieu[],
  oldFullName: string,
  newFullName: string
): ThoiKhoaBieu[] {
  const cleanOld = oldFullName.trim().toLowerCase();
  return list.map((t) =>
    t.giangVien?.trim().toLowerCase() === cleanOld ? { ...t, giangVien: newFullName } : t
  );
}

export function applyStaffRenameToTraining(
  list: RenLuyen[],
  oldFullName: string,
  newFullName: string
): RenLuyen[] {
  const cleanOld = oldFullName.trim().toLowerCase();
  return list.map((r) =>
    r.nguoiDanhGia?.trim().toLowerCase() === cleanOld ? { ...r, nguoiDanhGia: newFullName } : r
  );
}

export function applyStaffRenameToAttendance(
  list: DiemDanh[],
  oldFullName: string,
  newFullName: string
): DiemDanh[] {
  const cleanOld = oldFullName.trim().toLowerCase();
  return list.map((a) =>
    a.nguoiDiemDanh?.trim().toLowerCase() === cleanOld ? { ...a, nguoiDiemDanh: newFullName } : a
  );
}

export function applyStaffRenameToExamNotices(
  list: ThongBaoKiemTra[],
  oldFullName: string,
  newFullName: string
): ThongBaoKiemTra[] {
  const cleanOld = oldFullName.trim().toLowerCase();
  return list.map((n) =>
    n.giangVienTao?.trim().toLowerCase() === cleanOld ? { ...n, giangVienTao: newFullName } : n
  );
}

export function applyUserSyncToUsers(
  list: User[],
  userId: string,
  username: string,
  patch: UserPersonalPatch
): User[] {
  return list.map((u) => {
    if (u.id !== userId && u.username.toLowerCase() !== username.toLowerCase()) return u;
    return {
      ...u,
      ...(patch.username !== undefined ? { username: patch.username } : {}),
      ...(patch.fullName !== undefined ? { fullName: patch.fullName } : {}),
      ...(patch.email !== undefined ? { email: patch.email } : {}),
      ...(patch.faculty !== undefined ? { faculty: patch.faculty } : {}),
      ...(patch.avatar !== undefined ? { avatar: patch.avatar } : {}),
      ...(patch.studentCode !== undefined ? { studentCode: patch.studentCode } : {}),
      ...(patch.role !== undefined ? { role: patch.role as User['role'] } : {}),
      ...(patch.status !== undefined ? { status: patch.status as User['status'] } : {}),
    };
  });
}

export function applySubjectSyncToGrades(
  list: Diem[],
  maMH: string,
  patch: { tenMH?: string; soTinChi?: number }
): Diem[] {
  const clean = maMH.trim().toLowerCase();
  return list.map((g) => {
    if (g.maMH.trim().toLowerCase() !== clean) return g;
    return {
      ...g,
      ...(patch.tenMH !== undefined ? { tenMH: patch.tenMH } : {}),
      ...(patch.soTinChi !== undefined ? { soTinChi: patch.soTinChi } : {}),
    };
  });
}

export function applySubjectSyncToSchedule(
  list: ThoiKhoaBieu[],
  maMH: string,
  patch: { tenMH?: string; soTinChi?: number }
): ThoiKhoaBieu[] {
  const clean = maMH.trim().toLowerCase();
  return list.map((t) => {
    if (t.maMH.trim().toLowerCase() !== clean) return t;
    return {
      ...t,
      ...(patch.tenMH !== undefined ? { tenMH: patch.tenMH } : {}),
      ...(patch.soTinChi !== undefined ? { soTinChi: patch.soTinChi } : {}),
    };
  });
}

export function applySubjectSyncToRetakes(
  list: ThiLaiHocLai[],
  maMH: string,
  patch: { tenMH?: string; soTinChi?: number }
): ThiLaiHocLai[] {
  const clean = maMH.trim().toLowerCase();
  return list.map((r) => {
    if (r.maMH.trim().toLowerCase() !== clean) return r;
    return {
      ...r,
      ...(patch.tenMH !== undefined ? { tenMH: patch.tenMH } : {}),
      ...(patch.soTinChi !== undefined ? { soTinChi: patch.soTinChi } : {}),
    };
  });
}

export function applySubjectSyncToAttendance(
  list: DiemDanh[],
  maMH: string,
  patch: { tenMH?: string }
): DiemDanh[] {
  if (patch.tenMH === undefined) return list;
  const clean = maMH.trim().toLowerCase();
  return list.map((a) =>
    a.maMH.trim().toLowerCase() === clean ? { ...a, tenMH: patch.tenMH } : a
  );
}

export function applySubjectSyncToExamNotices(
  list: ThongBaoKiemTra[],
  maMH: string,
  patch: { tenMH?: string }
): ThongBaoKiemTra[] {
  if (patch.tenMH === undefined) return list;
  const clean = maMH.trim().toLowerCase();
  return list.map((n) =>
    n.maMH.trim().toLowerCase() === clean ? { ...n, tenMH: patch.tenMH } : n
  );
}
