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

  /**
   * Phát sự kiện SSE cho phân hệ Lớp học phần (course_sections)
   * Giữ nguyên kênh `entity.course_section.synced` để tương thích tuyệt đối với client hiện tại.
   */
  emitCourseSectionEvent(payload: {
    action: 'CREATED' | 'UPDATED' | 'STATUS_CHANGED' | 'DELETED';
    sectionId: string;
    sectionCode: string;
    hocKyId: string;
    status?: string;
    previousStatus?: string;
    lecturerId: string | null;
    previousLecturerId?: string | null;
    actor?: string;
  }): DataSyncEvent {
    const eventNameMap = {
      CREATED: 'COURSE_SECTION_CREATED',
      UPDATED: 'COURSE_SECTION_UPDATED',
      STATUS_CHANGED: 'COURSE_SECTION_STATUS_CHANGED',
      DELETED: 'COURSE_SECTION_DELETED',
    } as const;

    return this.publish({
      type: 'entity.course_section.synced',
      event: eventNameMap[payload.action],
      schemaVersion: 1,
      version: this.nextVersion(),
      timestamp: new Date().toISOString(),
      sectionId: payload.sectionId,
      sectionCode: payload.sectionCode,
      hocKyId: payload.hocKyId,
      action: payload.action,
      status: payload.status,
      previousStatus: payload.previousStatus,
      lecturerId: payload.lecturerId,
      previousLecturerId: payload.previousLecturerId,
      affectedModules: ['COURSE_SECTIONS', 'SCHEDULE', 'CATALOG'],
      actor: payload.actor,
    });
  }

  /**
   * Phát sự kiện SSE đơn cho phân hệ Ghi danh lớp học phần (enrollments).
   */
  emitEnrollmentEvent(payload: {
    action: 'CREATED' | 'UPDATED' | 'STATUS_CHANGED' | 'DELETED';
    enrollmentId: string;
    courseSectionId: string;
    sectionCode?: string;
    hocKyId?: string;
    lecturerId: string | null;
    maSV: string;
    enrollmentStatus?: string;
    previousStatus?: string;
    registrationType?: string;
    actor?: string;
  }): DataSyncEvent {
    const eventNameMap = {
      CREATED: 'ENROLLMENT_CREATED',
      UPDATED: 'ENROLLMENT_UPDATED',
      STATUS_CHANGED: 'ENROLLMENT_STATUS_CHANGED',
      DELETED: 'ENROLLMENT_DELETED',
    } as const;

    return this.publish({
      type: 'entity.enrollment.synced',
      event: eventNameMap[payload.action],
      schemaVersion: 1,
      version: this.nextVersion(),
      timestamp: new Date().toISOString(),
      action: payload.action,
      enrollmentId: payload.enrollmentId,
      courseSectionId: payload.courseSectionId,
      sectionCode: payload.sectionCode,
      hocKyId: payload.hocKyId,
      lecturerId: payload.lecturerId,
      maSV: payload.maSV,
      enrollmentStatus: payload.enrollmentStatus,
      previousStatus: payload.previousStatus,
      registrationType: payload.registrationType,
      affectedModules: ['ENROLLMENTS', 'COURSE_SECTIONS', 'SCHEDULE', 'GRADES'],
      actor: payload.actor,
    });
  }

  /**
   * Phát 1 sự kiện SSE tổng hợp cho thao tác ghi danh hàng loạt (CLASS_BULK).
   * Lưu ý bảo mật: /api/sync/events bắt buộc sanitize payload khi gửi cho STUDENT
   * để tuyệt đối không lộ MSSV/enrollmentId của sinh viên khác.
   */
  emitEnrollmentBulkEvent(payload: {
    courseSectionId: string;
    sectionCode?: string;
    hocKyId?: string;
    lecturerId: string | null;
    enrollmentStatus?: string;
    count: number;
    enrollmentIds: string[];
    studentCodes: string[];
    actor?: string;
  }): DataSyncEvent {
    return this.publish({
      type: 'entity.enrollment.synced',
      event: 'ENROLLMENT_BULK_CREATED',
      schemaVersion: 1,
      version: this.nextVersion(),
      timestamp: new Date().toISOString(),
      action: 'BULK_CREATED',
      courseSectionId: payload.courseSectionId,
      sectionCode: payload.sectionCode,
      hocKyId: payload.hocKyId,
      lecturerId: payload.lecturerId,
      enrollmentStatus: payload.enrollmentStatus,
      count: payload.count,
      enrollmentIds: payload.enrollmentIds,
      studentCodes: payload.studentCodes,
      affectedModules: ['ENROLLMENTS', 'COURSE_SECTIONS', 'SCHEDULE', 'GRADES'],
      actor: payload.actor,
    });
  }

  /**
   * Phát sự kiện SSE đơn cho phân hệ Điểm số chuẩn 3NF (grades - Phase 3.4).
   * Lưu ý bảo mật: không bao giờ đưa điểm chi tiết, ghi chú, hoặc lý do nội bộ vào SSE payload.
   * /api/sync/events tự động lọc theo RBAC (STUDENT chỉ nhận FINALIZED / AMENDED / REOPENED của chính mình).
   */
  emitGradeEvent(payload: {
    action:
      | 'CREATED'
      | 'UPDATED'
      | 'SUBMITTED'
      | 'RETURNED_TO_DRAFT'
      | 'FINALIZED'
      | 'AMENDED'
      | 'REOPENED'
      | 'DELETED';
    gradeId: string;
    enrollmentId: string;
    courseSectionId: string;
    sectionCode?: string;
    hocKyId?: string;
    maMH?: string;
    lecturerId: string | null;
    maSV: string;
    gradeStatus?: string;
    previousGradeStatus?: string;
    resultStatus?: string;
    enrollmentStatus?: string;
    amendmentCount?: number;
    actor?: string;
  }): DataSyncEvent {
    const eventNameMap = {
      CREATED: 'GRADE_CREATED',
      UPDATED: 'GRADE_UPDATED',
      SUBMITTED: 'GRADE_SUBMITTED',
      RETURNED_TO_DRAFT: 'GRADE_RETURNED_TO_DRAFT',
      FINALIZED: 'GRADE_FINALIZED',
      AMENDED: 'GRADE_AMENDED',
      REOPENED: 'GRADE_REOPENED',
      DELETED: 'GRADE_DELETED',
    } as const;

    const syncsEnrollment =
      payload.action === 'FINALIZED' ||
      payload.action === 'AMENDED' ||
      payload.action === 'REOPENED';

    return this.publish({
      type: 'entity.grade.synced',
      event: eventNameMap[payload.action],
      schemaVersion: 1,
      version: this.nextVersion(),
      timestamp: new Date().toISOString(),
      action: payload.action,
      gradeId: payload.gradeId,
      enrollmentId: payload.enrollmentId,
      courseSectionId: payload.courseSectionId,
      sectionCode: payload.sectionCode,
      hocKyId: payload.hocKyId,
      maMH: payload.maMH,
      lecturerId: payload.lecturerId,
      maSV: payload.maSV,
      gradeStatus: payload.gradeStatus,
      previousGradeStatus: payload.previousGradeStatus,
      resultStatus: payload.resultStatus,
      enrollmentStatus: payload.enrollmentStatus,
      amendmentCount: payload.amendmentCount,
      affectedModules: syncsEnrollment ? ['GRADES', 'ENROLLMENTS'] : ['GRADES'],
      actor: payload.actor,
    });
  }

  /**
   * Phát 1 sự kiện SSE tổng hợp cho thao tác chốt điểm hàng loạt (BULK_FINALIZE - All-or-Nothing).
   * Lưu ý bảo mật: /api/sync/events bắt buộc sanitize payload khi gửi cho STUDENT
   * để tuyệt đối không lộ maSV / gradeId / enrollmentId của sinh viên khác.
   */
  emitGradeBulkFinalizedEvent(payload: {
    courseSectionId: string;
    sectionCode?: string;
    hocKyId?: string;
    maMH?: string;
    lecturerId: string | null;
    count: number;
    gradeIds: string[];
    enrollmentIds: string[];
    studentCodes: string[];
    actor?: string;
  }): DataSyncEvent {
    return this.publish({
      type: 'entity.grade.synced',
      event: 'GRADE_BULK_FINALIZED',
      schemaVersion: 1,
      version: this.nextVersion(),
      timestamp: new Date().toISOString(),
      action: 'BULK_FINALIZED',
      courseSectionId: payload.courseSectionId,
      sectionCode: payload.sectionCode,
      hocKyId: payload.hocKyId,
      maMH: payload.maMH,
      lecturerId: payload.lecturerId,
      gradeStatus: 'FINALIZED',
      count: payload.count,
      gradeIds: payload.gradeIds,
      enrollmentIds: payload.enrollmentIds,
      studentCodes: payload.studentCodes,
      affectedModules: ['GRADES', 'ENROLLMENTS'],
      actor: payload.actor,
    });
  }

  /**
   * Phát sự kiện SSE cho vòng đời buổi điểm danh 3NF (attendance_sessions - Phase 3.5).
   * Decision #6: affectedModules chỉ giới hạn ở ['ATTENDANCE'] (tuyệt đối không chạm GRADES/TRAINING).
   * Tuyệt đối không đưa notes, cancelReason, lastReopenReason vào SSE payload.
   */
  emitAttendanceSessionEvent(payload: {
    action:
      | 'SESSION_CREATED'
      | 'SESSION_UPDATED'
      | 'SESSION_LOCKED'
      | 'SESSION_REOPENED'
      | 'SESSION_CANCELLED'
      | 'SESSION_DELETED';
    sessionId: string;
    courseSectionId: string;
    sectionCode?: string;
    hocKyId?: string;
    maMH?: string;
    lecturerId: string | null;
    sessionDate?: string;
    sessionNumber?: number;
    sessionStatus?: string;
    previousSessionStatus?: string;
    reopenCount?: number;
    studentCodes?: string[];
    actor?: string;
  }): DataSyncEvent {
    const eventNameMap = {
      SESSION_CREATED: 'ATTENDANCE_SESSION_CREATED',
      SESSION_UPDATED: 'ATTENDANCE_SESSION_UPDATED',
      SESSION_LOCKED: 'ATTENDANCE_SESSION_LOCKED',
      SESSION_REOPENED: 'ATTENDANCE_SESSION_REOPENED',
      SESSION_CANCELLED: 'ATTENDANCE_SESSION_CANCELLED',
      SESSION_DELETED: 'ATTENDANCE_SESSION_DELETED',
    } as const;

    return this.publish({
      type: 'entity.attendance.synced',
      event: eventNameMap[payload.action],
      schemaVersion: 1,
      version: this.nextVersion(),
      timestamp: new Date().toISOString(),
      action: payload.action,
      sessionId: payload.sessionId,
      courseSectionId: payload.courseSectionId,
      sectionCode: payload.sectionCode,
      hocKyId: payload.hocKyId,
      maMH: payload.maMH,
      lecturerId: payload.lecturerId,
      sessionDate: payload.sessionDate,
      sessionNumber: payload.sessionNumber,
      sessionStatus: payload.sessionStatus,
      previousSessionStatus: payload.previousSessionStatus,
      reopenCount: payload.reopenCount,
      studentCodes: payload.studentCodes,
      affectedModules: ['ATTENDANCE'],
      actor: payload.actor,
    });
  }

  /**
   * Phát 1 sự kiện SSE tổng hợp cho thao tác điểm danh hàng loạt (BULK_MARKED - All-or-Nothing).
   * /api/sync/events bắt buộc sanitize payload khi gửi cho STUDENT để tuyệt đối
   * không lộ maSV / recordId / enrollmentId của sinh viên khác.
   */
  emitAttendanceBulkMarkedEvent(payload: {
    sessionId: string;
    courseSectionId: string;
    sectionCode?: string;
    hocKyId?: string;
    maMH?: string;
    lecturerId: string | null;
    sessionDate?: string;
    sessionNumber?: number;
    sessionStatus?: string;
    count: number;
    createdCount: number;
    updatedCount: number;
    recordIds: string[];
    enrollmentIds: string[];
    studentCodes: string[];
    actor?: string;
  }): DataSyncEvent {
    return this.publish({
      type: 'entity.attendance.synced',
      event: 'ATTENDANCE_BULK_MARKED',
      schemaVersion: 1,
      version: this.nextVersion(),
      timestamp: new Date().toISOString(),
      action: 'BULK_MARKED',
      sessionId: payload.sessionId,
      courseSectionId: payload.courseSectionId,
      sectionCode: payload.sectionCode,
      hocKyId: payload.hocKyId,
      maMH: payload.maMH,
      lecturerId: payload.lecturerId,
      sessionDate: payload.sessionDate,
      sessionNumber: payload.sessionNumber,
      sessionStatus: payload.sessionStatus,
      count: payload.count,
      createdCount: payload.createdCount,
      updatedCount: payload.updatedCount,
      recordIds: payload.recordIds,
      enrollmentIds: payload.enrollmentIds,
      studentCodes: payload.studentCodes,
      affectedModules: ['ATTENDANCE'],
      actor: payload.actor,
    });
  }

  /**
   * Phát sự kiện SSE đơn cho thao tác cập nhật / xóa 1 bản ghi điểm danh (attendance_records).
   * Tuyệt đối không đưa excuseReason, notes, missedPeriods, lateMinutes vào SSE payload.
   */
  emitAttendanceRecordEvent(payload: {
    action: 'RECORD_UPDATED' | 'RECORD_DELETED';
    recordId: string;
    sessionId: string;
    enrollmentId: string;
    courseSectionId: string;
    sectionCode?: string;
    hocKyId?: string;
    maMH?: string;
    lecturerId: string | null;
    maSV: string;
    sessionDate?: string;
    sessionNumber?: number;
    attendanceStatus?: string;
    actor?: string;
  }): DataSyncEvent {
    const eventNameMap = {
      RECORD_UPDATED: 'ATTENDANCE_RECORD_UPDATED',
      RECORD_DELETED: 'ATTENDANCE_RECORD_DELETED',
    } as const;

    return this.publish({
      type: 'entity.attendance.synced',
      event: eventNameMap[payload.action],
      schemaVersion: 1,
      version: this.nextVersion(),
      timestamp: new Date().toISOString(),
      action: payload.action,
      recordId: payload.recordId,
      sessionId: payload.sessionId,
      enrollmentId: payload.enrollmentId,
      courseSectionId: payload.courseSectionId,
      sectionCode: payload.sectionCode,
      hocKyId: payload.hocKyId,
      maMH: payload.maMH,
      lecturerId: payload.lecturerId,
      maSV: payload.maSV,
      sessionDate: payload.sessionDate,
      sessionNumber: payload.sessionNumber,
      attendanceStatus: payload.attendanceStatus,
      affectedModules: ['ATTENDANCE'],
      actor: payload.actor,
    });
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
