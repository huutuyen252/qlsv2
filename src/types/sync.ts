// src/types/sync.ts
// Định nghĩa kiểu dữ liệu chuẩn cho Data Synchronization Service (Backend & Frontend)

export type SyncModuleName =
  | 'PROFILE'
  | 'USERS'
  | 'GRADES'
  | 'TRAINING'
  | 'SCHEDULE'
  | 'RETAKES'
  | 'ATTENDANCE'
  | 'CATALOG';

export interface StudentPersonalPatch {
  hoTen?: string;
  email?: string;
  lop?: string;
  lopId?: string;
  khoa?: string;
  soDienThoai?: string;
  diaChi?: string;
  avatar?: string;
  ngaySinh?: string;
  gioiTinh?: string;
  trangThai?: string;
}

export interface UserPersonalPatch {
  username?: string;
  fullName?: string;
  email?: string;
  faculty?: string;
  avatar?: string;
  studentCode?: string;
  role?: string;
  status?: string;
}

export interface StudentSyncEvent {
  type: 'entity.student.synced';
  version: number;
  timestamp: string;
  maSV: string;
  patch: StudentPersonalPatch;
  affectedModules: SyncModuleName[];
  actor?: string;
  sourceModule?: string;
}

export interface StudentDeletedSyncEvent {
  type: 'entity.student.deleted';
  version: number;
  timestamp: string;
  maSV: string;
  affectedModules: SyncModuleName[];
  actor?: string;
}

export interface UserSyncEvent {
  type: 'entity.user.synced';
  version: number;
  timestamp: string;
  userId: string;
  username: string;
  studentCode?: string;
  patch: UserPersonalPatch;
  staffRename?: {
    oldFullName: string;
    newFullName: string;
  };
  affectedModules: SyncModuleName[];
  actor?: string;
}

export interface SubjectSyncEvent {
  type: 'entity.subject.synced';
  version: number;
  timestamp: string;
  maMH: string;
  patch: {
    tenMH?: string;
    soTinChi?: number;
  };
  affectedModules: SyncModuleName[];
  actor?: string;
}

export interface AcademicPeriodSyncEvent {
  type: 'entity.period.synced';
  version: number;
  timestamp: string;
  periodType: 'NAM_HOC' | 'HOC_KY';
  id: string;
  oldName?: string;
  newName: string;
  affectedModules: SyncModuleName[];
  actor?: string;
}

export interface ReconciledSyncEvent {
  type: 'entity.reconciled';
  version: number;
  timestamp: string;
  reason: string;
  studentsChecked: number;
  subjectsChecked: number;
  totalRepaired: number;
  affectedModules: SyncModuleName[];
}

export type DataSyncEvent =
  | StudentSyncEvent
  | StudentDeletedSyncEvent
  | UserSyncEvent
  | SubjectSyncEvent
  | AcademicPeriodSyncEvent
  | ReconciledSyncEvent;

export interface DataSyncStatusSummary {
  version: number;
  lastSyncAt: string | null;
  lastEventType: DataSyncEvent['type'] | null;
  totalSyncedEvents: number;
  lastReconciledAt: string | null;
}
