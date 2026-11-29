import { Router, Response, NextFunction } from 'express';
import { PortalAuthRequest, resolveAuthUser } from '../middleware/portalAuth';
import {
  listEnrollments,
  getEnrollmentById,
  createEnrollment,
  bulkEnrollByClass,
  updateEnrollment,
  changeEnrollmentStatus,
  deleteEnrollment,
} from '../db/enrollmentStore';
import { dataSyncService } from '../services/dataSyncService';
import {
  BulkEnrollByClassInput,
  ChangeEnrollmentStatusInput,
  CreateEnrollmentInput,
  ENROLLMENT_REGISTRATION_SOURCES,
  ENROLLMENT_REGISTRATION_TYPES,
  ENROLLMENT_STATUSES,
  EnrollmentActorContext,
  EnrollmentFilterQuery,
  EnrollmentRegistrationSource,
  EnrollmentRegistrationType,
  EnrollmentRepositoryResult,
  EnrollmentStatus,
  UpdateEnrollmentInput,
  UserRole,
} from '../types';
import { MAX_ENROLLMENT_REASON_LENGTH } from '../utils/enrollmentValidation';

export const enrollmentRouter = Router();

const MAX_BULK_STUDENT_CODES = 500;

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

function buildActorContext(req: PortalAuthRequest): EnrollmentActorContext {
  const user = req.authUser!;
  return {
    userId: user.id,
    username: user.username,
    role: user.role,
    studentCode: user.studentCode ?? null,
    ip: getClientIp(req),
  };
}

function requireEnrollmentRoles(...allowedRoles: UserRole[]) {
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
              ? 'Sinh viên chỉ được xem danh sách ghi danh của chính mình.'
              : 'Bạn không có quyền thực hiện thao tác này trên phân hệ Ghi danh (Enrollments).',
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

function sendRepositoryError(res: Response, result: EnrollmentRepositoryResult<any>) {
  return res.status(result.httpStatus).json({
    success: false,
    code: result.errorCode || 'STORAGE_PERSISTENCE_ERROR',
    message: result.message || 'Thao tác trên bản ghi ghi danh thất bại.',
    ...(result.errors && result.errors.length > 0 ? { errors: result.errors } : {}),
  });
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * GET /api/enrollments
 * - ADMIN: xem tất cả bản ghi ghi danh, hỗ trợ đầy đủ bộ lọc (bao gồm namHocId qua 3NF join).
 * - LECTURER: READ ONLY, tự động giới hạn theo lớp học phần được phân công (lecturerId === authUser.id).
 * - STUDENT: READ ONLY, tự động giới hạn theo chính mình (maSV === studentCode || username).
 */
enrollmentRouter.get(
  '/',
  requireEnrollmentRoles('ADMIN', 'LECTURER', 'STUDENT'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildActorContext(req);
      const q = req.query;

      const rawStatus =
        typeof q.enrollmentStatus === 'string' && q.enrollmentStatus.trim()
          ? q.enrollmentStatus.trim()
          : undefined;
      if (rawStatus && !(ENROLLMENT_STATUSES as readonly string[]).includes(rawStatus)) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_ENROLLMENT_STATUS',
          message: `Trạng thái ghi danh không hợp lệ: "${rawStatus}". Chỉ chấp nhận: ${ENROLLMENT_STATUSES.join(', ')}.`,
          errors: [
            {
              field: 'enrollmentStatus',
              code: 'INVALID_ENROLLMENT_STATUS',
              message: `Trạng thái ghi danh không hợp lệ: "${rawStatus}".`,
            },
          ],
        });
      }

      const rawRegType =
        typeof q.registrationType === 'string' && q.registrationType.trim()
          ? q.registrationType.trim()
          : undefined;
      if (
        rawRegType &&
        !(ENROLLMENT_REGISTRATION_TYPES as readonly string[]).includes(rawRegType)
      ) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_REGISTRATION_TYPE',
          message: `Loại đăng ký không hợp lệ: "${rawRegType}". Chỉ chấp nhận: ${ENROLLMENT_REGISTRATION_TYPES.join(', ')}.`,
          errors: [
            {
              field: 'registrationType',
              code: 'INVALID_REGISTRATION_TYPE',
              message: `Loại đăng ký không hợp lệ: "${rawRegType}".`,
            },
          ],
        });
      }

      const rawRegSource =
        typeof q.registrationSource === 'string' && q.registrationSource.trim()
          ? q.registrationSource.trim()
          : undefined;
      if (
        rawRegSource &&
        !(ENROLLMENT_REGISTRATION_SOURCES as readonly string[]).includes(rawRegSource)
      ) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_REGISTRATION_SOURCE',
          message: `Nguồn đăng ký không hợp lệ: "${rawRegSource}". Chỉ chấp nhận: ${ENROLLMENT_REGISTRATION_SOURCES.join(', ')}.`,
          errors: [
            {
              field: 'registrationSource',
              code: 'INVALID_REGISTRATION_SOURCE',
              message: `Nguồn đăng ký không hợp lệ: "${rawRegSource}".`,
            },
          ],
        });
      }

      const filter: EnrollmentFilterQuery = {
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
        enrollmentStatus: rawStatus as EnrollmentStatus | undefined,
        registrationType: rawRegType as EnrollmentRegistrationType | undefined,
        registrationSource: rawRegSource as EnrollmentRegistrationSource | undefined,
        search: typeof q.search === 'string' && q.search.trim() ? q.search.trim() : undefined,
      };

      const result = await listEnrollments(filter, actor);
      if (!result.success) {
        return sendRepositoryError(res, result);
      }

      const rows = result.data || [];
      return res.status(200).json({
        success: true,
        data: rows,
        total: rows.length,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi tải danh sách ghi danh.',
      });
    }
  }
);

/**
 * POST /api/enrollments/bulk
 * - Đăng ký TRƯỚC /:id để tránh xung đột route param.
 * - ADMIN only.
 * - All-or-nothing atomic transaction (1 sinh viên lỗi => rollback toàn bộ).
 * - Giới hạn tối đa 500 sinh viên/request.
 * - Phát 1 sự kiện SSE tổng hợp ENROLLMENT_BULK_CREATED (được sanitize theo từng STUDENT tại /api/sync/events).
 */
enrollmentRouter.post(
  '/bulk',
  requireEnrollmentRoles('ADMIN'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Dữ liệu ghi danh hàng loạt không hợp lệ.',
        });
      }

      const body = req.body;
      if (body.studentCodes !== undefined && body.studentCodes !== null) {
        if (!Array.isArray(body.studentCodes)) {
          return res.status(400).json({
            success: false,
            code: 'MISSING_REQUIRED_FIELD',
            message: 'Danh sách studentCodes phải là mảng mã sinh viên.',
            errors: [
              {
                field: 'studentCodes',
                code: 'MISSING_REQUIRED_FIELD',
                message: 'Danh sách studentCodes phải là mảng mã sinh viên.',
              },
            ],
          });
        }
        if (body.studentCodes.length > MAX_BULK_STUDENT_CODES) {
          return res.status(400).json({
            success: false,
            code: 'INVALID_TEXT_LENGTH',
            message: `Ghi danh hàng loạt chỉ hỗ trợ tối đa ${MAX_BULK_STUDENT_CODES} sinh viên mỗi yêu cầu.`,
            errors: [
              {
                field: 'studentCodes',
                code: 'INVALID_TEXT_LENGTH',
                message: `Số lượng sinh viên (${body.studentCodes.length}) vượt quá giới hạn ${MAX_BULK_STUDENT_CODES}.`,
              },
            ],
          });
        }
      }

      const input: BulkEnrollByClassInput = {
        courseSectionId: body.courseSectionId,
        lopId: body.lopId,
        studentCodes: body.studentCodes,
        enrollmentStatus: body.enrollmentStatus,
        registrationType: body.registrationType,
        notes: body.notes,
      };

      const actor = buildActorContext(req);
      const result = await bulkEnrollByClass(input, actor);
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const createdList = result.data;
      const sample = createdList[0];
      if (sample) {
        dataSyncService.emitEnrollmentBulkEvent({
          courseSectionId: sample.courseSectionId,
          sectionCode: sample.sectionCode,
          hocKyId: sample.hocKyId,
          lecturerId: sample.lecturerId ?? null,
          enrollmentStatus: sample.enrollmentStatus,
          count: createdList.length,
          enrollmentIds: createdList.map((e) => e.id),
          studentCodes: createdList.map((e) => e.maSV),
          actor: actor.username,
        });
      }

      return res.status(201).json({
        success: true,
        data: createdList,
        total: createdList.length,
        message: `Đã ghi danh hàng loạt thành công ${createdList.length} sinh viên vào lớp học phần${
          sample?.sectionCode ? ` ${sample.sectionCode}` : ''
        }.`,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi ghi danh hàng loạt.',
      });
    }
  }
);

/**
 * GET /api/enrollments/:id
 * - ADMIN: xem chi tiết bất kỳ bản ghi ghi danh nào.
 * - LECTURER: chỉ xem ghi danh thuộc lớp học phần mình giảng dạy; khác => 403 FORBIDDEN_ROLE.
 * - STUDENT: chỉ xem ghi danh của chính mình; khác => 403 FORBIDDEN_ROLE.
 */
enrollmentRouter.get(
  '/:id',
  requireEnrollmentRoles('ADMIN', 'LECTURER', 'STUDENT'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildActorContext(req);
      const result = await getEnrollmentById(req.params.id, actor);
      if (!result.success) {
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
        message: err?.message || 'Lỗi máy chủ khi tải chi tiết bản ghi ghi danh.',
      });
    }
  }
);

/**
 * POST /api/enrollments
 * - ADMIN only.
 * - Ghi audit log CREATE_ENROLLMENT trong cùng transaction (PG) hoặc safeJsonAuditLog (JSON).
 * - Phát SSE `entity.enrollment.synced` (event: ENROLLMENT_CREATED).
 */
enrollmentRouter.post(
  '/',
  requireEnrollmentRoles('ADMIN'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Dữ liệu tạo bản ghi ghi danh không hợp lệ.',
        });
      }

      const body = req.body;
      const input: CreateEnrollmentInput = {
        courseSectionId: body.courseSectionId,
        maSV: body.maSV,
        enrollmentStatus: body.enrollmentStatus,
        registrationType: body.registrationType,
        attemptNumber: body.attemptNumber,
        previousEnrollmentId: body.previousEnrollmentId,
        registrationSource: body.registrationSource,
        notes: body.notes,
      };

      const actor = buildActorContext(req);
      const result = await createEnrollment(input, actor);
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const created = result.data;
      dataSyncService.emitEnrollmentEvent({
        action: 'CREATED',
        enrollmentId: created.id,
        courseSectionId: created.courseSectionId,
        sectionCode: created.sectionCode,
        hocKyId: created.hocKyId,
        lecturerId: created.lecturerId ?? null,
        maSV: created.maSV,
        enrollmentStatus: created.enrollmentStatus,
        registrationType: created.registrationType,
        actor: actor.username,
      });

      return res.status(201).json({
        success: true,
        data: created,
        message: `Đã ghi danh sinh viên ${created.maSV} vào lớp học phần${
          created.sectionCode ? ` ${created.sectionCode}` : ''
        } thành công.`,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi tạo bản ghi ghi danh.',
      });
    }
  }
);

/**
 * PUT /api/enrollments/:id
 * - ADMIN only.
 * - Chỉ cho phép cập nhật metadata (`notes`). Mọi trường cấu trúc hoặc trạng thái sẽ trả 400 IMMUTABLE_FIELD_UPDATE.
 * - Khóa chỉnh sửa ở trạng thái kết thúc (REJECTED/DROPPED/COMPLETED/FAILED => 409 ENROLLMENT_TERMINAL_IMMUTABLE).
 * - Ghi audit log UPDATE_ENROLLMENT và phát SSE ENROLLMENT_UPDATED.
 */
enrollmentRouter.put(
  '/:id',
  requireEnrollmentRoles('ADMIN'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Dữ liệu cập nhật bản ghi ghi danh không hợp lệ.',
        });
      }

      const actor = buildActorContext(req);
      const result = await updateEnrollment(
        req.params.id,
        req.body as UpdateEnrollmentInput & Record<string, unknown>,
        actor
      );
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const updated = result.data;
      dataSyncService.emitEnrollmentEvent({
        action: 'UPDATED',
        enrollmentId: updated.id,
        courseSectionId: updated.courseSectionId,
        sectionCode: updated.sectionCode,
        hocKyId: updated.hocKyId,
        lecturerId: updated.lecturerId ?? null,
        maSV: updated.maSV,
        enrollmentStatus: updated.enrollmentStatus,
        registrationType: updated.registrationType,
        actor: actor.username,
      });

      return res.status(200).json({
        success: true,
        data: updated,
        message: `Đã cập nhật ghi chú ghi danh cho sinh viên ${updated.maSV} thành công.`,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi cập nhật bản ghi ghi danh.',
      });
    }
  }
);

/**
 * PATCH /api/enrollments/:id/status
 * - ADMIN only.
 * - Option B State Machine (6 trạng thái, không dùng APPROVED).
 * - PENDING -> ENROLLED kiểm tra sĩ số (occupied < maxCapacity) dưới khóa course_sections FOR UPDATE.
 * - Chuyển sang REJECTED bắt buộc reason; DROPPED cho phép reason = null.
 * - Ghi audit log CHANGE_ENROLLMENT_STATUS và phát SSE ENROLLMENT_STATUS_CHANGED.
 */
enrollmentRouter.patch(
  '/:id/status',
  requireEnrollmentRoles('ADMIN'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Dữ liệu chuyển trạng thái ghi danh không hợp lệ.',
        });
      }

      const body = req.body;
      let reason: string | null | undefined;
      if (body.reason !== undefined) {
        if (body.reason === null) {
          reason = null;
        } else if (typeof body.reason !== 'string') {
          return res.status(400).json({
            success: false,
            code: 'INVALID_TEXT_LENGTH',
            message: 'Lý do chuyển trạng thái phải là chuỗi ký tự.',
            errors: [
              {
                field: 'reason',
                code: 'INVALID_TEXT_LENGTH',
                message: 'Lý do chuyển trạng thái phải là chuỗi ký tự.',
              },
            ],
          });
        } else {
          const trimmed = body.reason.trim();
          if (trimmed.length > MAX_ENROLLMENT_REASON_LENGTH) {
            return res.status(400).json({
              success: false,
              code: 'INVALID_TEXT_LENGTH',
              message: `Lý do chuyển trạng thái không được vượt quá ${MAX_ENROLLMENT_REASON_LENGTH} ký tự.`,
              errors: [
                {
                  field: 'reason',
                  code: 'INVALID_TEXT_LENGTH',
                  message: `Lý do chuyển trạng thái không được vượt quá ${MAX_ENROLLMENT_REASON_LENGTH} ký tự.`,
                },
              ],
            });
          }
          reason = trimmed.length > 0 ? trimmed : null;
        }
      }

      const actor = buildActorContext(req);
      const beforeRes = await getEnrollmentById(req.params.id, actor);
      const previousStatus =
        beforeRes.success && beforeRes.data ? beforeRes.data.enrollmentStatus : undefined;

      const input: ChangeEnrollmentStatusInput = {
        status: body.status,
        ...(reason !== undefined ? { reason } : {}),
      };

      const result = await changeEnrollmentStatus(req.params.id, input, actor);
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const updated = result.data;
      dataSyncService.emitEnrollmentEvent({
        action: 'STATUS_CHANGED',
        enrollmentId: updated.id,
        courseSectionId: updated.courseSectionId,
        sectionCode: updated.sectionCode,
        hocKyId: updated.hocKyId,
        lecturerId: updated.lecturerId ?? null,
        maSV: updated.maSV,
        enrollmentStatus: updated.enrollmentStatus,
        previousStatus,
        registrationType: updated.registrationType,
        actor: actor.username,
      });

      return res.status(200).json({
        success: true,
        data: updated,
        message: `Đã chuyển trạng thái ghi danh của sinh viên ${updated.maSV} sang ${updated.enrollmentStatus}.`,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi chuyển trạng thái ghi danh.',
      });
    }
  }
);

/**
 * DELETE /api/enrollments/:id
 * - ADMIN only.
 * - Chỉ cho phép xóa cứng ở trạng thái PENDING hoặc REJECTED (ENROLLED/DROPPED/COMPLETED/FAILED => 409 DELETE_FORBIDDEN_IN_STATUS).
 * - Ghi audit log DELETE_ENROLLMENT và phát SSE ENROLLMENT_DELETED.
 */
enrollmentRouter.delete(
  '/:id',
  requireEnrollmentRoles('ADMIN'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildActorContext(req);
      const beforeRes = await getEnrollmentById(req.params.id, actor);
      const beforeEnrollment = beforeRes.success ? beforeRes.data : undefined;

      const result = await deleteEnrollment(req.params.id, actor);
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      if (beforeEnrollment) {
        dataSyncService.emitEnrollmentEvent({
          action: 'DELETED',
          enrollmentId: beforeEnrollment.id,
          courseSectionId: beforeEnrollment.courseSectionId,
          sectionCode: beforeEnrollment.sectionCode,
          hocKyId: beforeEnrollment.hocKyId,
          lecturerId: beforeEnrollment.lecturerId ?? null,
          maSV: beforeEnrollment.maSV,
          enrollmentStatus: beforeEnrollment.enrollmentStatus,
          registrationType: beforeEnrollment.registrationType,
          actor: actor.username,
        });
      }

      return res.status(200).json({
        success: true,
        data: result.data,
        message: beforeEnrollment
          ? `Đã xóa bản ghi ghi danh của sinh viên ${beforeEnrollment.maSV} thành công.`
          : 'Đã xóa bản ghi ghi danh thành công.',
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi xóa bản ghi ghi danh.',
      });
    }
  }
);
