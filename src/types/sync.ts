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
  | 'CATALOG'
  | 'COURSE_SECTIONS'
  | 'ENROLLMENTS';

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

export interface MasterCatalogSyncEvent {
  type: 'entity.catalog.synced';
  version: number;
  timestamp: string;
  entity: 'LOP' | 'NAM_HOC' | 'HOC_KY' | 'MON_HOC';
  entityId: string;
  action: 'CREATED' | 'UPDATED' | 'DELETED';
  affectedModules: SyncModuleName[];
  actor?: string;
}

export type CourseSectionSseEventName =
  | 'COURSE_SECTION_CREATED'
  | 'COURSE_SECTION_UPDATED'
  | 'COURSE_SECTION_STATUS_CHANGED'
  | 'COURSE_SECTION_DELETED';

export interface CourseSectionSyncEvent {
  type: 'entity.course_section.synced';
  event: CourseSectionSseEventName;
  schemaVersion: 1;
  version: number;
  timestamp: string;
  sectionId: string;
  sectionCode: string;
  hocKyId: string;
  action: 'CREATED' | 'UPDATED' | 'STATUS_CHANGED' | 'DELETED';
  status?: string;
  previousStatus?: string;
  lecturerId: string | null;
  previousLecturerId?: string | null;
  affectedModules: SyncModuleName[];
  actor?: string;
}

export type EnrollmentSseEventName =
  | 'ENROLLMENT_CREATED'
  | 'ENROLLMENT_BULK_CREATED'
  | 'ENROLLMENT_UPDATED'
  | 'ENROLLMENT_STATUS_CHANGED'
  | 'ENROLLMENT_DELETED';

export interface EnrollmentSyncEvent {
  type: 'entity.enrollment.synced';
  event: EnrollmentSseEventName;
  schemaVersion: 1;
  version: number;
  timestamp: string;
  action: 'CREATED' | 'BULK_CREATED' | 'UPDATED' | 'STATUS_CHANGED' | 'DELETED';
  courseSectionId: string;
  sectionCode?: string;
  hocKyId?: string;
  lecturerId: string | null;
  enrollmentId?: string;
  maSV?: string;
  enrollmentStatus?: string;
  previousStatus?: string;
  registrationType?: string;
  count?: number;
  enrollmentIds?: string[];
  studentCodes?: string[];
  affectedModules: SyncModuleName[];
  actor?: string;
}

export type GradeSseEventName =
  | 'GRADE_CREATED'
  | 'GRADE_UPDATED'
  | 'GRADE_SUBMITTED'
  | 'GRADE_RETURNED_TO_DRAFT'
  | 'GRADE_FINALIZED'
  | 'GRADE_BULK_FINALIZED'
  | 'GRADE_AMENDED'
  | 'GRADE_REOPENED'
  | 'GRADE_DELETED';

export type GradeSseAction =
  | 'CREATED'
  | 'UPDATED'
  | 'SUBMITTED'
  | 'RETURNED_TO_DRAFT'
  | 'FINALIZED'
  | 'BULK_FINALIZED'
  | 'AMENDED'
  | 'REOPENED'
  | 'DELETED';

export interface GradeSyncEvent {
  type: 'entity.grade.synced';
  event: GradeSseEventName;
  schemaVersion: 1;
  version: number;
  timestamp: string;
  action: GradeSseAction;
  courseSectionId: string;
  sectionCode?: string;
  hocKyId?: string;
  maMH?: string;
  lecturerId: string | null;
  gradeId?: string;
  enrollmentId?: string;
  maSV?: string;
  gradeStatus?: string;
  previousGradeStatus?: string;
  resultStatus?: string;
  enrollmentStatus?: string;
  amendmentCount?: number;
  count?: number;
  gradeIds?: string[];
  enrollmentIds?: string[];
  studentCodes?: string[];
  affectedModules: SyncModuleName[];
  actor?: string;
}

export type AttendanceSseEventName =
  | 'ATTENDANCE_SESSION_CREATED'
  | 'ATTENDANCE_SESSION_UPDATED'
  | 'ATTENDANCE_SESSION_LOCKED'
  | 'ATTENDANCE_SESSION_REOPENED'
  | 'ATTENDANCE_SESSION_CANCELLED'
  | 'ATTENDANCE_SESSION_DELETED'
  | 'ATTENDANCE_BULK_MARKED'
  | 'ATTENDANCE_RECORD_UPDATED'
  | 'ATTENDANCE_RECORD_DELETED';

export type AttendanceSseAction =
  | 'SESSION_CREATED'
  | 'SESSION_UPDATED'
  | 'SESSION_LOCKED'
  | 'SESSION_REOPENED'
  | 'SESSION_CANCELLED'
  | 'SESSION_DELETED'
  | 'BULK_MARKED'
  | 'RECORD_UPDATED'
  | 'RECORD_DELETED';

/**
 * Sự kiện SSE chuẩn cho phân hệ Điểm danh 3NF (Phase 3.5).
 * Tuyệt đối KHÔNG chứa dữ liệu nhạy cảm: excuseReason, notes, cancelReason,
 * lastReopenReason, missedPeriods, lateMinutes.
 */
export interface AttendanceSyncEvent {
  type: 'entity.attendance.synced';
  event: AttendanceSseEventName;
  schemaVersion: 1;
  version: number;
  timestamp: string;
  action: AttendanceSseAction;
  courseSectionId: string;
  sectionCode?: string;
  hocKyId?: string;
  maMH?: string;
  lecturerId: string | null;
  sessionId: string;
  sessionDate?: string;
  sessionNumber?: number;
  sessionStatus?: string;
  previousSessionStatus?: string;
  reopenCount?: number;
  recordId?: string;
  enrollmentId?: string;
  maSV?: string;
  attendanceStatus?: string;
  count?: number;
  createdCount?: number;
  updatedCount?: number;
  recordIds?: string[];
  enrollmentIds?: string[];
  studentCodes?: string[];
  affectedModules: SyncModuleName[];
  actor?: string;
}

export type DataSyncEvent =
  | StudentSyncEvent
  | StudentDeletedSyncEvent
  | UserSyncEvent
  | SubjectSyncEvent
  | AcademicPeriodSyncEvent
  | MasterCatalogSyncEvent
  | CourseSectionSyncEvent
  | EnrollmentSyncEvent
  | GradeSyncEvent
  | AttendanceSyncEvent
  | ReconciledSyncEvent;

export interface DataSyncStatusSummary {
  version: number;
  lastSyncAt: string | null;
  lastEventType: DataSyncEvent['type'] | null;
  totalSyncedEvents: number;
  lastReconciledAt: string | null;
}
