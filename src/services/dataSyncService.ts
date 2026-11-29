// src/services/dataSyncService.ts
// Centralized Event-Driven Data Synchronization Service (Backend)
// Tự động đồng bộ mọi thay đổi thông tin cá nhân & danh mục liên kết sang toàn bộ CSDL và phát sự kiện realtime tới các module.

import { EventEmitter } from 'events';
import {
  getSinhVienByMaSV,
  updateSinhVien,
  syncStudentAcrossTables,
  syncStaffNameAcrossTables,
  deleteStudentCascadeCore,
  syncSubjectAcrossTables,
  syncNamHocAcrossTables,
  syncHocKyAcrossTables,
  reconcileCoreTablesWithCanonical,
  StudentSyncCounts,
  StaffSyncCounts,
} from '../db/dbOperations';
import {
  DataSyncEvent,
  DataSyncStatusSummary,
  StudentPersonalPatch,
  UserPersonalPatch,
  SyncModuleName,
} from '../types/sync';

export const dataSyncEventBus = new EventEmitter();
dataSyncEventBus.setMaxListeners(200);

function stripUndefined<T extends Record<string, any>>(obj: T): Partial<T> {
  const result: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      result[k] = v;
    }
  }
  return result as Partial<T>;
}

class DataSynchronizationService {
  private version = 0;
  private totalSyncedEvents = 0;
  private lastSyncAt: string | null = null;
  private lastEventType: DataSyncEvent['type'] | null = null;
  private lastReconciledAt: string | null = null;

  private publish(event: DataSyncEvent): DataSyncEvent {
    this.lastSyncAt = event.timestamp;
    this.lastEventType = event.type;
    this.totalSyncedEvents += 1;
    dataSyncEventBus.emit('sync.event', event);
    dataSyncEventBus.emit(event.type, event);
    return event;
  }

  private nextVersion(): number {
    this.version += 1;
    return this.version;
  }

  /**
   * Đồng bộ thay đổi thông tin cá nhân sinh viên từ bất kỳ nguồn nào (Hồ sơ, Tài khoản, Import, Upload ảnh, Địa chỉ)
   * sang toàn bộ các module liên quan: Profile, Users, Grades, Training, Schedule, Retakes, Attendance.
   */
  async syncStudentPersonalInfo(
    maSV: string,
    patch: StudentPersonalPatch,
    options?: {
      actor?: string;
      sourceModule?: string;
      skipUserSync?: boolean;
    }
  ): Promise<{
    event: DataSyncEvent | null;
    counts: StudentSyncCounts;
    affectedModules: SyncModuleName[];
  }> {
    const cleanPatch = stripUndefined(patch);
    const cleanMaSV = String(maSV || '').trim();
    if (!cleanMaSV || Object.keys(cleanPatch).length === 0) {
      return {
        event: null,
        counts: {
          users: 0,
          grades: 0,
          training: 0,
          schedule: 0,
          retakes: 0,
          attendance: 0,
          trainingEngine: 0,
        },
        affectedModules: [],
      };
    }

    const counts = await syncStudentAcrossTables(
      cleanMaSV,
      {
        hoTen: cleanPatch.hoTen,
        lop: cleanPatch.lop,
        lopId: cleanPatch.lopId,
        khoa: cleanPatch.khoa,
        email: cleanPatch.email,
        avatar: cleanPatch.avatar,
      },
      { skipUserSync: options?.skipUserSync }
    );

    const affectedModules = new Set<SyncModuleName>(['PROFILE']);
    if (counts.users > 0 || cleanPatch.hoTen !== undefined || cleanPatch.email !== undefined || cleanPatch.khoa !== undefined || cleanPatch.avatar !== undefined) {
      affectedModules.add('USERS');
    }
    if (counts.grades > 0 || cleanPatch.hoTen !== undefined) {
      affectedModules.add('GRADES');
    }
    if (counts.training > 0 || counts.trainingEngine > 0 || cleanPatch.hoTen !== undefined || cleanPatch.lop !== undefined) {
      affectedModules.add('TRAINING');
    }
    if (counts.schedule > 0 || cleanPatch.lop !== undefined || cleanPatch.lopId !== undefined) {
      affectedModules.add('SCHEDULE');
    }
    if (counts.attendance > 0 || cleanPatch.hoTen !== undefined || cleanPatch.lop !== undefined) {
      affectedModules.add('ATTENDANCE');
      affectedModules.add('SCHEDULE');
    }
    if (counts.retakes > 0 || cleanPatch.hoTen !== undefined) {
      affectedModules.add('RETAKES');
    }

    const modulesList = Array.from(affectedModules);
    const event = this.publish({
      type: 'entity.student.synced',
      version: this.nextVersion(),
      timestamp: new Date().toISOString(),
      maSV: cleanMaSV,
      patch: cleanPatch,
      affectedModules: modulesList,
      actor: options?.actor,
      sourceModule: options?.sourceModule,
    });

    return { event, counts, affectedModules: modulesList };
  }

  /**
   * Đồng bộ thay đổi tài khoản người dùng (Admin / Giảng viên / Sinh viên):
   * - Nếu tài khoản gắn với Sinh viên -> cập nhật sinh_vien và toàn bộ Grades / Training / Schedule / Retakes / Attendance.
   * - Nếu tài khoản là Giảng viên / Admin đổi họ tên -> cập nhật giangVien trong TKB, người tạo thông báo KT, người điểm danh, người đánh giá rèn luyện.
   */
  async syncUserPersonalInfo(
    updatedUser: {
      id: string;
      username: string;
      fullName?: string;
      email?: string;
      faculty?: string;
      avatar?: string;
      studentCode?: string;
      role?: string;
      status?: string;
    },
    previousUser: {
      id: string;
      username: string;
      fullName?: string;
      email?: string;
      faculty?: string;
      avatar?: string;
      studentCode?: string;
      role?: string;
      status?: string;
    } | null,
    patch: UserPersonalPatch,
    options?: { actor?: string }
  ): Promise<{
    event: DataSyncEvent;
    studentCounts?: StudentSyncCounts;
    staffCounts?: StaffSyncCounts;
    affectedModules: SyncModuleName[];
  }> {
    const cleanPatch = stripUndefined(patch);
    const affectedModules = new Set<SyncModuleName>(['USERS']);
    let studentCounts: StudentSyncCounts | undefined;
    let staffCounts: StaffSyncCounts | undefined;
    let staffRename: { oldFullName: string; newFullName: string } | undefined;

    // 1. Sync linked student profile + all academic modules if linked to sinh_vien
    const codeToSync = updatedUser.studentCode || updatedUser.username;
    if (codeToSync) {
      const student = await getSinhVienByMaSV(codeToSync);
      if (student) {
        const svUpdate: StudentPersonalPatch = {};
        if (cleanPatch.fullName !== undefined) svUpdate.hoTen = cleanPatch.fullName;
        if (cleanPatch.email !== undefined) svUpdate.email = cleanPatch.email;
        if (cleanPatch.faculty !== undefined) svUpdate.khoa = cleanPatch.faculty;
        if (cleanPatch.avatar !== undefined) svUpdate.avatar = cleanPatch.avatar;

        if (Object.keys(svUpdate).length > 0) {
          await updateSinhVien(student.maSV, svUpdate);
          const svSyncRes = await this.syncStudentPersonalInfo(student.maSV, svUpdate, {
            actor: options?.actor,
            sourceModule: 'USERS',
            skipUserSync: true,
          });
          studentCounts = svSyncRes.counts;
          for (const mod of svSyncRes.affectedModules) {
            affectedModules.add(mod);
          }
        }
      }
    }

    // 2. Sync lecturer/admin fullName across Schedule, Exam Notices, Attendance, Training
    const oldName = previousUser?.fullName?.trim();
    const newName = cleanPatch.fullName?.trim();
    if (
      oldName &&
      newName &&
      oldName.toLowerCase() !== newName.toLowerCase() &&
      (updatedUser.role === 'LECTURER' || updatedUser.role === 'ADMIN')
    ) {
      staffRename = { oldFullName: oldName, newFullName: newName };
      staffCounts = await syncStaffNameAcrossTables(oldName, newName);
      if (staffCounts.schedule > 0 || staffCounts.examNotices > 0) {
        affectedModules.add('SCHEDULE');
      }
      if (staffCounts.attendance > 0) {
        affectedModules.add('ATTENDANCE');
        affectedModules.add('SCHEDULE');
      }
      if (staffCounts.training > 0 || staffCounts.trainingEngine > 0) {
        affectedModules.add('TRAINING');
      }
    }

    const modulesList = Array.from(affectedModules);
    const event = this.publish({
      type: 'entity.user.synced',
      version: this.nextVersion(),
      timestamp: new Date().toISOString(),
      userId: updatedUser.id,
      username: updatedUser.username,
      studentCode: updatedUser.studentCode || undefined,
      patch: cleanPatch,
      staffRename,
      affectedModules: modulesList,
      actor: options?.actor,
    });

    return { event, studentCounts, staffCounts, affectedModules: modulesList };
  }

  /**
   * Xóa dây chuyền toàn bộ dữ liệu liên kết sinh viên và phát sự kiện tới tất cả module.
   */
  async syncStudentDeletion(
    maSV: string,
    options?: { actor?: string; cleanupExpansion?: (code: string) => Promise<void> }
  ): Promise<DataSyncEvent | null> {
    const cleanMaSV = String(maSV || '').trim();
    if (!cleanMaSV) return null;

    await deleteStudentCascadeCore(cleanMaSV);
    if (options?.cleanupExpansion) {
      await options.cleanupExpansion(cleanMaSV);
    }

    return this.publish({
      type: 'entity.student.deleted',
      version: this.nextVersion(),
      timestamp: new Date().toISOString(),
      maSV: cleanMaSV,
      affectedModules: ['PROFILE', 'GRADES', 'TRAINING', 'SCHEDULE', 'RETAKES', 'ATTENDANCE'],
      actor: options?.actor,
    });
  }

  /**
   * Đồng bộ thay đổi danh mục môn học (Tên môn, Số tín chỉ) sang Grades, Schedule, Retakes, Attendance, Exam Notices.
   */
  async syncSubjectCatalog(
    maMH: string,
    patch: { tenMH?: string; soTinChi?: number },
    options?: { actor?: string }
  ): Promise<DataSyncEvent | null> {
    const cleanMaMH = String(maMH || '').trim();
    const cleanPatch = stripUndefined(patch);
    if (!cleanMaMH || Object.keys(cleanPatch).length === 0) return null;

    await syncSubjectAcrossTables(cleanMaMH, cleanPatch);

    return this.publish({
      type: 'entity.subject.synced',
      version: this.nextVersion(),
      timestamp: new Date().toISOString(),
      maMH: cleanMaMH,
      patch: cleanPatch,
      affectedModules: ['CATALOG', 'GRADES', 'SCHEDULE', 'RETAKES', 'ATTENDANCE'],
      actor: options?.actor,
    });
  }

  /**
   * Đồng bộ thay đổi tên Năm học / Học kỳ sang Grades, Schedule, Retakes, Training.
   */
  async syncAcademicPeriod(
    periodType: 'NAM_HOC' | 'HOC_KY',
    id: string,
    oldName: string | undefined,
    newName: string,
    options?: { actor?: string }
  ): Promise<DataSyncEvent | null> {
    const cleanNew = String(newName || '').trim();
    if (!cleanNew || oldName === cleanNew) return null;

    if (periodType === 'NAM_HOC') {
      await syncNamHocAcrossTables(id, oldName, cleanNew);
    } else {
      await syncHocKyAcrossTables(id, oldName, cleanNew);
    }

    return this.publish({
      type: 'entity.period.synced',
      version: this.nextVersion(),
      timestamp: new Date().toISOString(),
      periodType,
      id,
      oldName,
      newName: cleanNew,
      affectedModules: ['CATALOG', 'GRADES', 'SCHEDULE', 'RETAKES', 'TRAINING'],
      actor: options?.actor,
    });
  }

  /**
   * Rà soát và tự động khắc phục toàn bộ dữ liệu lệch giữa bảng gốc (sinh_vien, mon_hoc)
   * và các phân hệ (users, diem, ren_luyen, thoi_khoa_bieu, thi_lai_hoc_lai, diem_danh, thong_bao_kiem_tra, training engine).
   */
  async reconcileAllModules(reason: string = 'MANUAL'): Promise<{
    studentsChecked: number;
    subjectsChecked: number;
    repaired: {
      users: number;
      grades: number;
      training: number;
      schedule: number;
      retakes: number;
      attendance: number;
      examNotices: number;
      trainingEngine: number;
    };
    totalRepaired: number;
    event: DataSyncEvent;
  }> {
    const result = await reconcileCoreTablesWithCanonical();
    const totalRepaired = Object.values(result.repaired).reduce((acc, n) => acc + n, 0);
    const now = new Date().toISOString();
    this.lastReconciledAt = now;

    const event = this.publish({
      type: 'entity.reconciled',
      version: this.nextVersion(),
      timestamp: now,
      reason,
      studentsChecked: result.studentsChecked,
      subjectsChecked: result.subjectsChecked,
      totalRepaired,
      affectedModules: ['PROFILE', 'USERS', 'GRADES', 'TRAINING', 'SCHEDULE', 'RETAKES', 'ATTENDANCE', 'CATALOG'],
    });

    if (totalRepaired > 0) {
      console.log(
        `[DataSyncService] Reconciled (${reason}): ${result.studentsChecked} SV, ${result.subjectsChecked} MH, repaired ${totalRepaired} records`,
        result.repaired
      );
    }

    return {
      ...result,
      totalRepaired,
      event,
    };
  }

  getStatus(): DataSyncStatusSummary {
    return {
      version: this.version,
      lastSyncAt: this.lastSyncAt,
      lastEventType: this.lastEventType,
      totalSyncedEvents: this.totalSyncedEvents,
      lastReconciledAt: this.lastReconciledAt,
    };
  }
}

export const dataSyncService = new DataSynchronizationService();
