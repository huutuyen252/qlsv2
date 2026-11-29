import { Router, Response, NextFunction } from 'express';
import { PortalAuthRequest, resolveAuthUser } from '../middleware/portalAuth';
import { getAllSinhVien, getSinhVienByMaSV } from '../db/dbOperations';
import {
  bulkMarkAttendance,
  cancelAttendanceSession,
  createAttendanceSession,
  deleteAttendanceRecord,
  deleteAttendanceSession,
  getAttendanceRecordById,
  getAttendanceSessionById,
  getSectionAttendanceSummary,
  getStudentAttendanceSummary,
  listAttendanceRecords,
  listAttendanceSessions,
  lockAttendanceSession,
  reopenAttendanceSession,
  updateAttendanceRecord,
  updateAttendanceSession,
} from '../db/attendanceStore';
import { dataSyncService } from '../services/dataSyncService';
import { syncTrainingPointsFromAttendance3NF } from '../services/legacyAttendanceProjectionService';
import {
  isAttendanceSessionStatus,
  isAttendanceStatus,
  isValidIsoDateString,
  MAX_BULK_ATTENDANCE_RECORDS,
} from '../utils/attendanceValidation';
import {
  ATTENDANCE_SESSION_STATUSES,
  ATTENDANCE_STATUSES,
  AttendanceActorContext,
  AttendanceRecordFilterQuery,
  AttendanceRepositoryResult,
  AttendanceSessionFilterQuery,
  AttendanceSessionStatus,
  AttendanceSessionView,
  AttendanceStatus,
  BulkMarkAttendanceInput,
  CancelAttendanceSessionInput,
  CreateAttendanceSessionInput,
  LockAttendanceSessionInput,
  ReopenAttendanceSessionInput,
  SyncTrainingPointsFromAttendanceInput,
  UpdateAttendanceRecordInput,
  UpdateAttendanceSessionInput,
  UserRole,
} from '../types';

export const attendanceRouter = Router();
export const studentAttendanceRouter = Router();

function getClientIp(req: PortalAuthRequest): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded) {
    return forwarded.split(',')[0].trim();
  }
  if (Array.isArray(forwarded) && forwarded.length > 0) {
    return forwarded[0].split(',')[0].trim();
  }
  return req.socket.remoteAddress || '127.0.0.1';
}

function buildActorContext(req: PortalAuthRequest): AttendanceActorContext {
  const user = req.authUser!;
  return {
    userId: user.id,
    username: user.username,
    role: user.role,
    studentCode: user.studentCode ?? null,
    ip: getClientIp(req),
  };
}

function resolveStudentOwnCode(actor: AttendanceActorContext): string {
  return (actor.studentCode || actor.username || '').trim();
}

function requireAttendanceRoles(...allowedRoles: UserRole[]) {
  return async (req: PortalAuthRequest, res: Response, next: NextFunction) => {
    try {
      const user = await resolveAuthUser(req);
      if (!user) {
        return res.status(401).json({
          success: false,
          code: 'UNAUTHORIZED',
          message: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.',
        });
      }
      if (!allowedRoles.includes(user.role)) {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN_ROLE',
          message:
            user.role === 'STUDENT'
              ? 'Sinh viên chỉ được phép xem lịch buổi điểm danh của lớp mình học, bản ghi điểm danh và báo cáo chuyên cần của chính mình.'
              : 'Bạn không có quyền thực hiện thao tác này trên phân hệ Điểm danh (Attendance).',
        });
      }
      return next();
    } catch (err: any) {
      return res.status(401).json({
        success: false,
        code: 'UNAUTHORIZED',
        message: err?.message || 'Lỗi xác thực phiên đăng nhập.',
      });
    }
  };
}

function sendRepositoryError(res: Response, result: AttendanceRepositoryResult<any>) {
  return res.status(result.httpStatus).json({
    success: false,
    code: result.errorCode || 'STORAGE_PERSISTENCE_ERROR',
    message: result.message || 'Thao tác trên phân hệ Điểm danh thất bại.',
    ...(result.errors && result.errors.length > 0 ? { errors: result.errors } : {}),
  });
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Sanitize AttendanceSessionView khi trả về cho STUDENT:
 * - Che toàn bộ lý do/ghi chú nội bộ (notes, cancelReason, lastReopenReason) và nhân sự tác động nội bộ.
 * - Che sĩ số/thống kê điểm danh của cả lớp (recordedCount, presentCount, lateCount, absentCount, excusedCount)
 *   để không lộ thông tin chuyên cần của sinh viên khác.
 * - Giữ nguyên lịch buổi học (sessionDate, sessionNumber, periodsCount, topic, room, sessionStatus, hasRecords)
 *   và metadata lớp học phần / môn học / giảng viên.
 */
function sanitizeSessionViewForStudent(view: AttendanceSessionView): AttendanceSessionView {
  return {
    ...view,
    takenBy: null,
    takenByName: null,
    lockedBy: null,
    lockedByName: null,
    cancelledBy: null,
    cancelledByName: null,
    cancelReason: null,
    lastReopenedBy: null,
    lastReopenedByName: null,
    lastReopenReason: null,
    notes: null,
    recordedCount: 0,
    presentCount: 0,
    lateCount: 0,
    absentCount: 0,
    excusedCount: 0,
  };
}

function validateDateRangeQuery(
  rawFromDate: string | undefined,
  rawToDate: string | undefined,
  res: Response
): boolean {
  if (rawFromDate && !isValidIsoDateString(rawFromDate)) {
    res.status(400).json({
      success: false,
      code: 'INVALID_DATE_FORMAT',
      message: `Ngày bắt đầu (fromDate) không hợp lệ: "${rawFromDate}". Yêu cầu định dạng YYYY-MM-DD.`,
      errors: [
        {
          field: 'fromDate',
          code: 'INVALID_DATE_FORMAT',
          message: `Ngày bắt đầu (fromDate) không hợp lệ: "${rawFromDate}".`,
        },
      ],
    });
    return false;
  }
  if (rawToDate && !isValidIsoDateString(rawToDate)) {
    res.status(400).json({
      success: false,
      code: 'INVALID_DATE_FORMAT',
      message: `Ngày kết thúc (toDate) không hợp lệ: "${rawToDate}". Yêu cầu định dạng YYYY-MM-DD.`,
      errors: [
        {
          field: 'toDate',
          code: 'INVALID_DATE_FORMAT',
          message: `Ngày kết thúc (toDate) không hợp lệ: "${rawToDate}".`,
        },
      ],
    });
    return false;
  }
  if (rawFromDate && rawToDate && rawFromDate > rawToDate) {
    res.status(400).json({
      success: false,
      code: 'INVALID_DATE_FORMAT',
      message: 'Khoảng ngày lọc không hợp lệ: fromDate không được lớn hơn toDate.',
      errors: [
        {
          field: 'fromDate',
          code: 'INVALID_DATE_FORMAT',
          message: 'fromDate không được lớn hơn toDate.',
        },
      ],
    });
    return false;
  }
  return true;
}

async function findStudentCaseInsensitive(
  maSV: string
): Promise<{ maSV: string; hoTen: string; lop?: string } | null> {
  const exact = await getSinhVienByMaSV(maSV);
  if (exact) {
    return exact;
  }
  const lower = maSV.trim().toLowerCase();
  const all = await getAllSinhVien();
  const matched = all.find((s) => s.maSV.trim().toLowerCase() === lower);
  return matched || null;
}

// ============================================================================
// CANONICAL 3NF ATTENDANCE SESSION ENDPOINTS (/api/v2/attendance/sessions)
// ============================================================================

/**
 * 1. GET /api/v2/attendance/sessions
 * - ADMIN: toàn bộ buổi điểm danh.
 * - LECTURER: tự động giới hạn theo các lớp học phần mình phụ trách.
 * - STUDENT: tự động giới hạn theo các lớp học phần mình đã ghi danh + sanitize ẩn nội bộ & tổng hợp lớp.
 */
attendanceRouter.get(
  '/sessions',
  requireAttendanceRoles('ADMIN', 'LECTURER', 'STUDENT'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildActorContext(req);
      const q = req.query;

      const rawSessionStatus =
        typeof q.sessionStatus === 'string' && q.sessionStatus.trim()
          ? q.sessionStatus.trim()
          : undefined;
      if (rawSessionStatus && !isAttendanceSessionStatus(rawSessionStatus)) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_SESSION_STATUS',
          message: `Trạng thái buổi điểm danh không hợp lệ: "${rawSessionStatus}". Chỉ chấp nhận: ${ATTENDANCE_SESSION_STATUSES.join(', ')}.`,
          errors: [
            {
              field: 'sessionStatus',
              code: 'INVALID_SESSION_STATUS',
              message: `Trạng thái buổi điểm danh không hợp lệ: "${rawSessionStatus}".`,
            },
          ],
        });
      }

      const rawFromDate =
        typeof q.fromDate === 'string' && q.fromDate.trim() ? q.fromDate.trim() : undefined;
      const rawToDate =
        typeof q.toDate === 'string' && q.toDate.trim() ? q.toDate.trim() : undefined;
      if (!validateDateRangeQuery(rawFromDate, rawToDate, res)) {
        return;
      }

      const filter: AttendanceSessionFilterQuery = {
        courseSectionId:
          typeof q.courseSectionId === 'string' && q.courseSectionId.trim()
            ? q.courseSectionId.trim()
            : undefined,
        maMH: typeof q.maMH === 'string' && q.maMH.trim() ? q.maMH.trim() : undefined,
        hocKyId: typeof q.hocKyId === 'string' && q.hocKyId.trim() ? q.hocKyId.trim() : undefined,
        namHocId:
          typeof q.namHocId === 'string' && q.namHocId.trim() ? q.namHocId.trim() : undefined,
        lecturerId:
          typeof q.lecturerId === 'string' && q.lecturerId.trim() ? q.lecturerId.trim() : undefined,
        sessionStatus: rawSessionStatus as AttendanceSessionStatus | undefined,
        fromDate: rawFromDate,
        toDate: rawToDate,
      };

      const result = await listAttendanceSessions(filter, actor);
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const data =
        actor.role === 'STUDENT'
          ? result.data.map((row) => sanitizeSessionViewForStudent(row))
          : result.data;

      return res.status(200).json({
        success: true,
        data,
        total: data.length,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi truy vấn danh sách buổi điểm danh.',
      });
    }
  }
);

/**
 * 2. GET /api/v2/attendance/sessions/:id
 */
attendanceRouter.get(
  '/sessions/:id',
  requireAttendanceRoles('ADMIN', 'LECTURER', 'STUDENT'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildActorContext(req);
      const result = await getAttendanceSessionById(req.params.id, actor);
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const data =
        actor.role === 'STUDENT' ? sanitizeSessionViewForStudent(result.data) : result.data;

      return res.status(200).json({
        success: true,
        data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi xem chi tiết buổi điểm danh.',
      });
    }
  }
);

/**
 * 3. POST /api/v2/attendance/sessions
 * Tạo mới buổi điểm danh ở trạng thái OPEN (ADMIN / LECTURER phụ trách lớp ACTIVE).
 */
attendanceRouter.post(
  '/sessions',
  requireAttendanceRoles('ADMIN', 'LECTURER'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Dữ liệu đầu vào phải là JSON object hợp lệ.',
        });
      }

      const actor = buildActorContext(req);
      const result = await createAttendanceSession(
        req.body as CreateAttendanceSessionInput & Record<string, unknown>,
        actor
      );
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const session = result.data;
      dataSyncService.emitAttendanceSessionEvent({
        action: 'SESSION_CREATED',
        sessionId: session.id,
        courseSectionId: session.courseSectionId,
        sectionCode: session.sectionCode,
        hocKyId: session.hocKyId,
        maMH: session.maMH,
        lecturerId: session.lecturerId ?? null,
        sessionDate: session.sessionDate,
        sessionNumber: session.sessionNumber,
        sessionStatus: session.sessionStatus,
        reopenCount: session.reopenCount,
        actor: actor.username,
      });

      return res.status(201).json({
        success: true,
        message: 'Đã tạo buổi điểm danh thành công.',
        data: session,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi tạo buổi điểm danh.',
      });
    }
  }
);

/**
 * 4. PUT /api/v2/attendance/sessions/:id
 * Cập nhật thông tin buổi điểm danh khi đang OPEN.
 */
attendanceRouter.put(
  '/sessions/:id',
  requireAttendanceRoles('ADMIN', 'LECTURER'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Dữ liệu đầu vào phải là JSON object hợp lệ.',
        });
      }

      const actor = buildActorContext(req);
      const result = await updateAttendanceSession(
        req.params.id,
        req.body as UpdateAttendanceSessionInput & Record<string, unknown>,
        actor
      );
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const session = result.data;
      dataSyncService.emitAttendanceSessionEvent({
        action: 'SESSION_UPDATED',
        sessionId: session.id,
        courseSectionId: session.courseSectionId,
        sectionCode: session.sectionCode,
        hocKyId: session.hocKyId,
        maMH: session.maMH,
        lecturerId: session.lecturerId ?? null,
        sessionDate: session.sessionDate,
        sessionNumber: session.sessionNumber,
        sessionStatus: session.sessionStatus,
        reopenCount: session.reopenCount,
        actor: actor.username,
      });

      return res.status(200).json({
        success: true,
        message: 'Đã cập nhật buổi điểm danh thành công.',
        data: session,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi cập nhật buổi điểm danh.',
      });
    }
  }
);

/**
 * 5. POST /api/v2/attendance/sessions/:id/lock
 * Khóa buổi điểm danh (OPEN -> LOCKED).
 * Thu thập danh sách studentCodes đã có bản ghi điểm danh trong buổi để SSE thông báo
 * cho từng sinh viên bị ảnh hưởng (Rec #13: giữ nguyên sessionStatus: 'LOCKED').
 */
attendanceRouter.post(
  '/sessions/:id/lock',
  requireAttendanceRoles('ADMIN', 'LECTURER'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (req.body !== undefined && req.body !== null && !isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Dữ liệu đầu vào phải là JSON object hợp lệ.',
        });
      }

      const actor = buildActorContext(req);
      const input = (isPlainObject(req.body) ? req.body : {}) as LockAttendanceSessionInput;
      const result = await lockAttendanceSession(req.params.id, input, actor);
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const session = result.data;
      const sessionRecordsRes = await listAttendanceRecords({ sessionId: session.id }, actor);
      const sessionRecords =
        sessionRecordsRes.success && Array.isArray(sessionRecordsRes.data)
          ? sessionRecordsRes.data
          : [];
      const studentCodes = Array.from(
        new Set(
          sessionRecords
            .map((r) => (r.maSV || '').trim())
            .filter((code) => code.length > 0)
        )
      );

      dataSyncService.emitAttendanceSessionEvent({
        action: 'SESSION_LOCKED',
        sessionId: session.id,
        courseSectionId: session.courseSectionId,
        sectionCode: session.sectionCode,
        hocKyId: session.hocKyId,
        maMH: session.maMH,
        lecturerId: session.lecturerId ?? null,
        sessionDate: session.sessionDate,
        sessionNumber: session.sessionNumber,
        sessionStatus: session.sessionStatus,
        previousSessionStatus: 'OPEN',
        reopenCount: session.reopenCount,
        studentCodes,
        actor: actor.username,
      });

      return res.status(200).json({
        success: true,
        message: 'Đã khóa buổi điểm danh thành công.',
        data: session,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi khóa buổi điểm danh.',
      });
    }
  }
);

/**
 * 6. POST /api/v2/attendance/sessions/:id/reopen
 * Mở lại buổi điểm danh đã khóa (LOCKED -> OPEN, chỉ ADMIN, bắt buộc reason).
 */
attendanceRouter.post(
  '/sessions/:id/reopen',
  requireAttendanceRoles('ADMIN'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'REASON_REQUIRED',
          message: 'Lý do mở lại buổi điểm danh (reason) là bắt buộc.',
        });
      }

      const actor = buildActorContext(req);
      const result = await reopenAttendanceSession(
        req.params.id,
        req.body as ReopenAttendanceSessionInput,
        actor
      );
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const session = result.data;
      dataSyncService.emitAttendanceSessionEvent({
        action: 'SESSION_REOPENED',
        sessionId: session.id,
        courseSectionId: session.courseSectionId,
        sectionCode: session.sectionCode,
        hocKyId: session.hocKyId,
        maMH: session.maMH,
        lecturerId: session.lecturerId ?? null,
        sessionDate: session.sessionDate,
        sessionNumber: session.sessionNumber,
        sessionStatus: session.sessionStatus,
        previousSessionStatus: 'LOCKED',
        reopenCount: session.reopenCount,
        actor: actor.username,
      });

      return res.status(200).json({
        success: true,
        message: 'Đã mở lại buổi điểm danh thành công.',
        data: session,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi mở lại buổi điểm danh.',
      });
    }
  }
);

/**
 * 7. POST /api/v2/attendance/sessions/:id/cancel
 * Hủy buổi điểm danh (OPEN -> CANCELLED, bắt buộc reason, 0 records).
 */
attendanceRouter.post(
  '/sessions/:id/cancel',
  requireAttendanceRoles('ADMIN', 'LECTURER'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'REASON_REQUIRED',
          message: 'Lý do hủy buổi điểm danh (reason) là bắt buộc.',
        });
      }

      const actor = buildActorContext(req);
      const result = await cancelAttendanceSession(
        req.params.id,
        req.body as CancelAttendanceSessionInput,
        actor
      );
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const session = result.data;
      dataSyncService.emitAttendanceSessionEvent({
        action: 'SESSION_CANCELLED',
        sessionId: session.id,
        courseSectionId: session.courseSectionId,
        sectionCode: session.sectionCode,
        hocKyId: session.hocKyId,
        maMH: session.maMH,
        lecturerId: session.lecturerId ?? null,
        sessionDate: session.sessionDate,
        sessionNumber: session.sessionNumber,
        sessionStatus: session.sessionStatus,
        previousSessionStatus: 'OPEN',
        reopenCount: session.reopenCount,
        actor: actor.username,
      });

      return res.status(200).json({
        success: true,
        message: 'Đã hủy buổi điểm danh thành công.',
        data: session,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi hủy buổi điểm danh.',
      });
    }
  }
);

/**
 * 8. DELETE /api/v2/attendance/sessions/:id
 * Xóa buổi điểm danh (chỉ ADMIN, chỉ khi OPEN/CANCELLED và 0 records).
 */
attendanceRouter.delete(
  '/sessions/:id',
  requireAttendanceRoles('ADMIN'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildActorContext(req);
      const beforeResult = await getAttendanceSessionById(req.params.id, actor);
      const beforeSession = beforeResult.success ? beforeResult.data : null;

      const result = await deleteAttendanceSession(req.params.id, actor);
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      if (beforeSession) {
        dataSyncService.emitAttendanceSessionEvent({
          action: 'SESSION_DELETED',
          sessionId: beforeSession.id,
          courseSectionId: beforeSession.courseSectionId,
          sectionCode: beforeSession.sectionCode,
          hocKyId: beforeSession.hocKyId,
          maMH: beforeSession.maMH,
          lecturerId: beforeSession.lecturerId ?? null,
          sessionDate: beforeSession.sessionDate,
          sessionNumber: beforeSession.sessionNumber,
          previousSessionStatus: beforeSession.sessionStatus,
          actor: actor.username,
        });
      }

      return res.status(200).json({
        success: true,
        message: 'Đã xóa buổi điểm danh thành công.',
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi xóa buổi điểm danh.',
      });
    }
  }
);

/**
 * 9. POST /api/v2/attendance/sessions/:id/records/bulk
 * Điểm danh hàng loạt All-or-Nothing idempotent upsert (tối đa 500 bản ghi/lần).
 * Hỗ trợ tùy chọn `policyVersion` (Rec #12) để ghi vào compact audit log.
 */
attendanceRouter.post(
  '/sessions/:id/records/bulk',
  requireAttendanceRoles('ADMIN', 'LECTURER'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Dữ liệu đầu vào phải là JSON object chứa mảng items.',
        });
      }

      if (!Array.isArray(req.body.items) || req.body.items.length === 0) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Danh sách điểm danh (items) phải là mảng không rỗng.',
          errors: [
            {
              field: 'items',
              code: 'MISSING_REQUIRED_FIELD',
              message: 'Danh sách điểm danh (items) phải là mảng không rỗng.',
            },
          ],
        });
      }

      if (req.body.items.length > MAX_BULK_ATTENDANCE_RECORDS) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_ATTENDANCE_METRICS',
          message: `Một lần điểm danh hàng loạt chỉ hỗ trợ tối đa ${MAX_BULK_ATTENDANCE_RECORDS} sinh viên.`,
          errors: [
            {
              field: 'items',
              code: 'INVALID_ATTENDANCE_METRICS',
              message: `Số lượng bản ghi vượt quá giới hạn ${MAX_BULK_ATTENDANCE_RECORDS}.`,
            },
          ],
        });
      }

      let policyVersion: number | undefined;
      if (req.body.policyVersion !== undefined && req.body.policyVersion !== null) {
        const parsedPolicy = Number(req.body.policyVersion);
        if (!Number.isInteger(parsedPolicy) || parsedPolicy < 1) {
          return res.status(400).json({
            success: false,
            code: 'INVALID_ATTENDANCE_METRICS',
            message: 'policyVersion phải là số nguyên dương (>= 1).',
            errors: [
              {
                field: 'policyVersion',
                code: 'INVALID_ATTENDANCE_METRICS',
                message: 'policyVersion phải là số nguyên dương (>= 1).',
              },
            ],
          });
        }
        policyVersion = parsedPolicy;
      }

      const actor = buildActorContext(req);
      const bulkPayload: BulkMarkAttendanceInput & { policyVersion?: number } = {
        items: req.body.items,
        ...(policyVersion !== undefined ? { policyVersion } : {}),
      };

      const result = await bulkMarkAttendance(req.params.id, bulkPayload, actor);
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const { session, records, createdCount, updatedCount } = result.data;
      dataSyncService.emitAttendanceBulkMarkedEvent({
        sessionId: session.id,
        courseSectionId: session.courseSectionId,
        sectionCode: session.sectionCode,
        hocKyId: session.hocKyId,
        maMH: session.maMH,
        lecturerId: session.lecturerId ?? null,
        sessionDate: session.sessionDate,
        sessionNumber: session.sessionNumber,
        sessionStatus: session.sessionStatus,
        count: records.length,
        createdCount,
        updatedCount,
        recordIds: records.map((r) => r.id),
        enrollmentIds: records.map((r) => r.enrollmentId),
        studentCodes: records.map((r) => r.maSV || ''),
        actor: actor.username,
      });

      return res.status(200).json({
        success: true,
        message: `Đã lưu điểm danh cho ${records.length} sinh viên (tạo mới ${createdCount}, cập nhật ${updatedCount}).`,
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi điểm danh hàng loạt.',
      });
    }
  }
);

// ============================================================================
// CANONICAL 3NF ATTENDANCE RECORD ENDPOINTS (/api/v2/attendance/records)
// ============================================================================

/**
 * 10. GET /api/v2/attendance/records
 * - ADMIN: toàn bộ bản ghi điểm danh.
 * - LECTURER: tự động giới hạn theo các lớp học phần mình phụ trách.
 * - STUDENT: tự động cưỡng bức về chính mình (chống rò rỉ dữ liệu sinh viên khác).
 */
attendanceRouter.get(
  '/records',
  requireAttendanceRoles('ADMIN', 'LECTURER', 'STUDENT'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildActorContext(req);
      const q = req.query;

      const rawAttendanceStatus =
        typeof q.attendanceStatus === 'string' && q.attendanceStatus.trim()
          ? q.attendanceStatus.trim()
          : undefined;
      if (rawAttendanceStatus && !isAttendanceStatus(rawAttendanceStatus)) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_ATTENDANCE_STATUS',
          message: `Trạng thái điểm danh không hợp lệ: "${rawAttendanceStatus}". Chỉ chấp nhận: ${ATTENDANCE_STATUSES.join(', ')}.`,
          errors: [
            {
              field: 'attendanceStatus',
              code: 'INVALID_ATTENDANCE_STATUS',
              message: `Trạng thái điểm danh không hợp lệ: "${rawAttendanceStatus}".`,
            },
          ],
        });
      }

      const rawFromDate =
        typeof q.fromDate === 'string' && q.fromDate.trim() ? q.fromDate.trim() : undefined;
      const rawToDate =
        typeof q.toDate === 'string' && q.toDate.trim() ? q.toDate.trim() : undefined;
      if (!validateDateRangeQuery(rawFromDate, rawToDate, res)) {
        return;
      }

      const filter: AttendanceRecordFilterQuery = {
        sessionId:
          typeof q.sessionId === 'string' && q.sessionId.trim() ? q.sessionId.trim() : undefined,
        enrollmentId:
          typeof q.enrollmentId === 'string' && q.enrollmentId.trim()
            ? q.enrollmentId.trim()
            : undefined,
        courseSectionId:
          typeof q.courseSectionId === 'string' && q.courseSectionId.trim()
            ? q.courseSectionId.trim()
            : undefined,
        maSV: typeof q.maSV === 'string' && q.maSV.trim() ? q.maSV.trim() : undefined,
        maMH: typeof q.maMH === 'string' && q.maMH.trim() ? q.maMH.trim() : undefined,
        hocKyId: typeof q.hocKyId === 'string' && q.hocKyId.trim() ? q.hocKyId.trim() : undefined,
        namHocId:
          typeof q.namHocId === 'string' && q.namHocId.trim() ? q.namHocId.trim() : undefined,
        lopId: typeof q.lopId === 'string' && q.lopId.trim() ? q.lopId.trim() : undefined,
        lecturerId:
          typeof q.lecturerId === 'string' && q.lecturerId.trim() ? q.lecturerId.trim() : undefined,
        attendanceStatus: rawAttendanceStatus as AttendanceStatus | undefined,
        fromDate: rawFromDate,
        toDate: rawToDate,
        search: typeof q.search === 'string' && q.search.trim() ? q.search.trim() : undefined,
      };

      const result = await listAttendanceRecords(filter, actor);
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      return res.status(200).json({
        success: true,
        data: result.data,
        total: result.data.length,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi truy vấn danh sách bản ghi điểm danh.',
      });
    }
  }
);

/**
 * 11. GET /api/v2/attendance/records/:id
 */
attendanceRouter.get(
  '/records/:id',
  requireAttendanceRoles('ADMIN', 'LECTURER', 'STUDENT'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildActorContext(req);
      const result = await getAttendanceRecordById(req.params.id, actor);
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      return res.status(200).json({
        success: true,
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi xem chi tiết bản ghi điểm danh.',
      });
    }
  }
);

/**
 * 12. PUT /api/v2/attendance/records/:id
 * Chỉnh sửa 1 bản ghi điểm danh khi buổi học đang OPEN.
 */
attendanceRouter.put(
  '/records/:id',
  requireAttendanceRoles('ADMIN', 'LECTURER'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Dữ liệu đầu vào phải là JSON object hợp lệ.',
        });
      }

      const actor = buildActorContext(req);
      const result = await updateAttendanceRecord(
        req.params.id,
        req.body as UpdateAttendanceRecordInput & Record<string, unknown>,
        actor
      );
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const record = result.data;
      if (record.courseSectionId && record.maSV) {
        dataSyncService.emitAttendanceRecordEvent({
          action: 'RECORD_UPDATED',
          recordId: record.id,
          sessionId: record.sessionId,
          enrollmentId: record.enrollmentId,
          courseSectionId: record.courseSectionId,
          sectionCode: record.sectionCode,
          hocKyId: record.hocKyId,
          maMH: record.maMH,
          lecturerId: record.lecturerId ?? null,
          maSV: record.maSV,
          sessionDate: record.sessionDate,
          sessionNumber: record.sessionNumber,
          attendanceStatus: record.attendanceStatus,
          actor: actor.username,
        });
      }

      return res.status(200).json({
        success: true,
        message: 'Đã cập nhật bản ghi điểm danh thành công.',
        data: record,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi cập nhật bản ghi điểm danh.',
      });
    }
  }
);

/**
 * 13. DELETE /api/v2/attendance/records/:id
 * Xóa 1 bản ghi điểm danh (chỉ ADMIN, chỉ khi buổi học đang OPEN).
 * Rec #14: SSE RECORD_DELETED giữ recordId + sessionId và che attendanceStatus + actor khi gửi cho STUDENT.
 */
attendanceRouter.delete(
  '/records/:id',
  requireAttendanceRoles('ADMIN'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildActorContext(req);
      const beforeResult = await getAttendanceRecordById(req.params.id, actor);
      const beforeRecord = beforeResult.success ? beforeResult.data : null;

      const result = await deleteAttendanceRecord(req.params.id, actor);
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      if (beforeRecord && beforeRecord.courseSectionId && beforeRecord.maSV) {
        dataSyncService.emitAttendanceRecordEvent({
          action: 'RECORD_DELETED',
          recordId: beforeRecord.id,
          sessionId: beforeRecord.sessionId,
          enrollmentId: beforeRecord.enrollmentId,
          courseSectionId: beforeRecord.courseSectionId,
          sectionCode: beforeRecord.sectionCode,
          hocKyId: beforeRecord.hocKyId,
          maMH: beforeRecord.maMH,
          lecturerId: beforeRecord.lecturerId ?? null,
          maSV: beforeRecord.maSV,
          sessionDate: beforeRecord.sessionDate,
          sessionNumber: beforeRecord.sessionNumber,
          attendanceStatus: beforeRecord.attendanceStatus,
          actor: actor.username,
        });
      }

      return res.status(200).json({
        success: true,
        message: 'Đã xóa bản ghi điểm danh thành công.',
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi xóa bản ghi điểm danh.',
      });
    }
  }
);

// ============================================================================
// CANONICAL SECTION SUMMARY ENDPOINT (/api/v2/attendance/sections/:courseSectionId/summary)
// ============================================================================

/**
 * 14. GET /api/v2/attendance/sections/:courseSectionId/summary
 * - ADMIN: xem tổng hợp chuyên cần của bất kỳ lớp học phần nào.
 * - LECTURER: chỉ xem lớp học phần mình phụ trách (403 FORBIDDEN_ROLE nếu lớp của giảng viên khác).
 * - STUDENT: luôn bị chặn 403 FORBIDDEN_ROLE trước mọi tra cứu tồn tại.
 */
attendanceRouter.get(
  '/sections/:courseSectionId/summary',
  requireAttendanceRoles('ADMIN', 'LECTURER'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildActorContext(req);
      const result = await getSectionAttendanceSummary(req.params.courseSectionId, actor);
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      return res.status(200).json({
        success: true,
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi tính toán tổng hợp chuyên cần lớp học phần.',
      });
    }
  }
);

// ============================================================================
// CANONICAL 3NF TRAINING POINTS SYNC ENDPOINT (Phase 3.6.2 — Decision #4A)
// POST /api/v2/attendance/sync-training-points
// ============================================================================

/**
 * 16. POST /api/v2/attendance/sync-training-points
 * Đồng bộ thủ công (Decision #6 preserved) điểm rèn luyện Mục I từ nguồn chuẩn 3NF
 * (attendance_sessions + attendance_records, loại trừ buổi CANCELLED).
 * - ADMIN: toàn phạm vi (hỗ trợ filter optional maSV, courseSectionId, hocKyId, namHocId, thang, nam).
 * - LECTURER: chỉ đồng bộ sinh viên thuộc các lớp học phần giảng viên phụ trách (403 nếu yêu cầu lớp khác).
 * - STUDENT: 403 FORBIDDEN_ROLE.
 */
attendanceRouter.post(
  '/sync-training-points',
  requireAttendanceRoles('ADMIN', 'LECTURER'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildActorContext(req);
      const body = isPlainObject(req.body) ? req.body : {};
      const input: SyncTrainingPointsFromAttendanceInput = {};
      if (typeof body.maSV === 'string' && body.maSV.trim()) input.maSV = body.maSV.trim();
      if (typeof body.courseSectionId === 'string' && body.courseSectionId.trim()) {
        input.courseSectionId = body.courseSectionId.trim();
      }
      if (typeof body.hocKyId === 'string' && body.hocKyId.trim()) {
        input.hocKyId = body.hocKyId.trim();
      }
      if (typeof body.namHocId === 'string' && body.namHocId.trim()) {
        input.namHocId = body.namHocId.trim();
      }
      if (body.thang !== undefined && body.thang !== null && body.thang !== '') {
        input.thang = Number(body.thang);
      }
      if (body.nam !== undefined && body.nam !== null && body.nam !== '') {
        input.nam = Number(body.nam);
      }

      const result = await syncTrainingPointsFromAttendance3NF(input, actor, {
        mode: 'CANONICAL_3NF',
        actorFullName: req.authUser?.fullName,
      });

      if (!result.success || !result.data) {
        return res.status(result.httpStatus).json({
          success: false,
          code: result.code || 'SYNC_TRAINING_POINTS_ERROR',
          message: result.message || 'Đồng bộ điểm rèn luyện chuyên cần thất bại.',
        });
      }

      return res.status(200).json({
        success: true,
        message: `Đã đồng bộ điểm rèn luyện chuyên cần (3NF) cho ${result.data.count} bản ghi tháng/sinh viên`,
        count: result.data.count,
        source: result.data.source,
        data: result.data.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi đồng bộ điểm rèn luyện chuyên cần từ dữ liệu 3NF.',
      });
    }
  }
);

// ============================================================================
// CANONICAL STUDENT ATTENDANCE SUMMARY ENDPOINT
// MOUNTED AT /api/students -> GET /:maSV/attendance-summary
// ============================================================================

/**
 * 15. GET /api/students/:maSV/attendance-summary
 * Anti-IDOR strict ordering (403 BEFORE 404):
 *  1. STUDENT truy vấn mã sinh viên khác (case-insensitive) -> 403 FORBIDDEN_ROLE TRƯỚC khi kiểm tra tồn tại.
 *  2. LECTURER truy vấn sinh viên không thuộc bất kỳ lớp học phần nào mình dạy -> 403 FORBIDDEN_ROLE
 *     (anti-enumeration: không để lộ sinh viên có tồn tại hay không).
 *  3. ADMIN / STUDENT chính chủ -> kiểm tra tồn tại sinh viên (case-insensitive) -> 404 STUDENT_NOT_FOUND nếu không tồn tại.
 */
studentAttendanceRouter.get(
  '/:maSV/attendance-summary',
  requireAttendanceRoles('ADMIN', 'LECTURER', 'STUDENT'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildActorContext(req);
      const cleanMaSV = String(req.params.maSV || '').trim();
      if (!cleanMaSV) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Mã sinh viên (maSV) là bắt buộc.',
        });
      }

      // 1. STUDENT Anti-IDOR check strictly BEFORE student existence lookup (403 before 404)
      if (actor.role === 'STUDENT') {
        const ownCode = resolveStudentOwnCode(actor);
        if (!ownCode || ownCode.toLowerCase() !== cleanMaSV.toLowerCase()) {
          return res.status(403).json({
            success: false,
            code: 'FORBIDDEN_ROLE',
            message: 'Sinh viên chỉ được phép xem tổng hợp chuyên cần của chính mình.',
          });
        }
      }

      const q = req.query;
      const filter = {
        hocKyId: typeof q.hocKyId === 'string' && q.hocKyId.trim() ? q.hocKyId.trim() : undefined,
        namHocId:
          typeof q.namHocId === 'string' && q.namHocId.trim() ? q.namHocId.trim() : undefined,
        courseSectionId:
          typeof q.courseSectionId === 'string' && q.courseSectionId.trim()
            ? q.courseSectionId.trim()
            : undefined,
      };
      const hasSubFilter = Boolean(filter.hocKyId || filter.namHocId || filter.courseSectionId);

      // 2. ADMIN & authorized STUDENT: verify student exists (case-insensitive)
      let canonicalMaSV = cleanMaSV;
      if (actor.role !== 'LECTURER') {
        const studentRecord = await findStudentCaseInsensitive(cleanMaSV);
        if (!studentRecord) {
          return res.status(404).json({
            success: false,
            code: 'STUDENT_NOT_FOUND',
            message: `Không tìm thấy sinh viên với mã "${cleanMaSV}".`,
          });
        }
        canonicalMaSV = studentRecord.maSV;
      }

      const result = await getStudentAttendanceSummary(canonicalMaSV, actor, filter);
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      // 3. LECTURER Anti-IDOR / Anti-Enumeration:
      //    If lecturer has 0 enrollments for this maSV across all their own sections, return 403 (never 404/200)
      if (actor.role === 'LECTURER' && result.data.totalEnrollments === 0) {
        if (!hasSubFilter) {
          return res.status(403).json({
            success: false,
            code: 'FORBIDDEN_ROLE',
            message: 'Giảng viên chỉ được xem tổng hợp chuyên cần của sinh viên thuộc lớp học phần mình phụ trách.',
          });
        }
        const unfilteredCheck = await getStudentAttendanceSummary(canonicalMaSV, actor);
        if (!unfilteredCheck.success || !unfilteredCheck.data || unfilteredCheck.data.totalEnrollments === 0) {
          return res.status(403).json({
            success: false,
            code: 'FORBIDDEN_ROLE',
            message: 'Giảng viên chỉ được xem tổng hợp chuyên cần của sinh viên thuộc lớp học phần mình phụ trách.',
          });
        }
      }

      return res.status(200).json({
        success: true,
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi tính toán tổng hợp chuyên cần sinh viên.',
      });
    }
  }
);
