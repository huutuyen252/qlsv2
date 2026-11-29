import { Router, Response, NextFunction } from 'express';
import { PortalAuthRequest, resolveAuthUser } from '../middleware/portalAuth';
import {
  listCourseSections,
  getCourseSectionById,
  createCourseSection,
  updateCourseSection,
  changeCourseSectionStatus,
  deleteCourseSection,
} from '../db/courseSectionStore';
import { dataSyncService } from '../services/dataSyncService';
import {
  COURSE_SECTION_STATUSES,
  COURSE_SECTION_TYPES,
  CourseSectionActorContext,
  CourseSectionFilterQuery,
  CourseSectionRepositoryResult,
  CourseSectionStatus,
  CourseSectionType,
  CreateCourseSectionInput,
  UpdateCourseSectionInput,
  ChangeCourseSectionStatusInput,
  UserRole,
} from '../types';

export const courseSectionRouter = Router();

const MAX_STATUS_REASON_LENGTH = 500;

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

function buildActorContext(req: PortalAuthRequest): CourseSectionActorContext {
  const user = req.authUser!;
  return {
    userId: user.id,
    username: user.username,
    role: user.role,
    ip: getClientIp(req),
  };
}

function requireCourseSectionRoles(...allowedRoles: UserRole[]) {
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
              ? 'Sinh viên không có quyền truy cập phân hệ Quản lý Lớp học phần.'
              : 'Bạn không có quyền thực hiện thao tác này trên Lớp học phần.',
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

function sendRepositoryError(res: Response, result: CourseSectionRepositoryResult<any>) {
  return res.status(result.httpStatus).json({
    success: false,
    code: result.errorCode || 'STORAGE_PERSISTENCE_ERROR',
    message: result.message || 'Thao tác trên lớp học phần thất bại.',
    ...(result.errors && result.errors.length > 0 ? { errors: result.errors } : {}),
  });
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * GET /api/course-sections
 * - ADMIN: xem tất cả lớp học phần, hỗ trợ bộ lọc đầy đủ (bao gồm namHocId qua 3NF join).
 * - LECTURER: READ ONLY, tự động giới hạn theo lecturerId === authUser.id.
 * - STUDENT: 403 FORBIDDEN_ROLE.
 */
courseSectionRouter.get(
  '/',
  requireCourseSectionRoles('ADMIN', 'LECTURER'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildActorContext(req);
      const q = req.query;

      const rawSectionType =
        typeof q.sectionType === 'string' && q.sectionType.trim() ? q.sectionType.trim() : undefined;
      if (rawSectionType && !(COURSE_SECTION_TYPES as readonly string[]).includes(rawSectionType)) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_SECTION_TYPE',
          message: `Loại lớp học phần không hợp lệ: "${rawSectionType}". Chỉ chấp nhận: ${COURSE_SECTION_TYPES.join(', ')}.`,
          errors: [
            {
              field: 'sectionType',
              code: 'INVALID_SECTION_TYPE',
              message: `Loại lớp học phần không hợp lệ: "${rawSectionType}".`,
            },
          ],
        });
      }

      const rawStatus =
        typeof q.status === 'string' && q.status.trim() ? q.status.trim() : undefined;
      if (rawStatus && !(COURSE_SECTION_STATUSES as readonly string[]).includes(rawStatus)) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_STATUS',
          message: `Trạng thái lớp học phần không hợp lệ: "${rawStatus}". Chỉ chấp nhận: ${COURSE_SECTION_STATUSES.join(', ')}.`,
          errors: [
            {
              field: 'status',
              code: 'INVALID_STATUS',
              message: `Trạng thái lớp học phần không hợp lệ: "${rawStatus}".`,
            },
          ],
        });
      }

      const filter: CourseSectionFilterQuery = {
        hocKyId: typeof q.hocKyId === 'string' && q.hocKyId.trim() ? q.hocKyId.trim() : undefined,
        namHocId:
          typeof q.namHocId === 'string' && q.namHocId.trim() ? q.namHocId.trim() : undefined,
        maMH: typeof q.maMH === 'string' && q.maMH.trim() ? q.maMH.trim() : undefined,
        lopId: typeof q.lopId === 'string' && q.lopId.trim() ? q.lopId.trim() : undefined,
        lecturerId:
          typeof q.lecturerId === 'string' && q.lecturerId.trim() ? q.lecturerId.trim() : undefined,
        sectionType: rawSectionType as CourseSectionType | undefined,
        status: rawStatus as CourseSectionStatus | undefined,
        search: typeof q.search === 'string' && q.search.trim() ? q.search.trim() : undefined,
      };

      const result = await listCourseSections(filter, actor);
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
        message: err?.message || 'Lỗi máy chủ khi tải danh sách lớp học phần.',
      });
    }
  }
);

/**
 * GET /api/course-sections/:id
 * - ADMIN: xem chi tiết bất kỳ lớp học phần nào.
 * - LECTURER: chỉ xem lớp học phần được phân công (lecturerId === authUser.id); khác => 403 FORBIDDEN_ROLE.
 * - STUDENT: 403 FORBIDDEN_ROLE.
 */
courseSectionRouter.get(
  '/:id',
  requireCourseSectionRoles('ADMIN', 'LECTURER'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildActorContext(req);
      const result = await getCourseSectionById(req.params.id, actor);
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
        message: err?.message || 'Lỗi máy chủ khi tải chi tiết lớp học phần.',
      });
    }
  }
);

/**
 * POST /api/course-sections
 * - ADMIN only.
 * - Ghi audit log CREATE_COURSE_SECTION trong cùng transaction.
 * - Phát SSE `entity.course_section.synced` (event: COURSE_SECTION_CREATED).
 */
courseSectionRouter.post(
  '/',
  requireCourseSectionRoles('ADMIN'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Dữ liệu tạo lớp học phần không hợp lệ.',
        });
      }

      const body = req.body;
      const input: CreateCourseSectionInput = {
        sectionCode: body.sectionCode,
        sectionName: body.sectionName,
        maMH: body.maMH,
        hocKyId: body.hocKyId,
        lopId: body.lopId,
        lecturerId: body.lecturerId,
        sectionType: body.sectionType,
        status: body.status,
        maxCapacity: body.maxCapacity,
        minCapacity: body.minCapacity,
        startDate: body.startDate,
        endDate: body.endDate,
        notes: body.notes,
      };

      const actor = buildActorContext(req);
      const result = await createCourseSection(input, actor);
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const created = result.data;
      dataSyncService.emitCourseSectionEvent({
        action: 'CREATED',
        sectionId: created.id,
        sectionCode: created.sectionCode,
        hocKyId: created.hocKyId,
        status: created.status,
        lecturerId: created.lecturerId,
        actor: actor.username,
      });

      return res.status(201).json({
        success: true,
        data: created,
        message: `Đã tạo lớp học phần ${created.sectionCode} thành công.`,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi tạo lớp học phần.',
      });
    }
  }
);

/**
 * PUT /api/course-sections/:id
 * - ADMIN only.
 * - Không cho phép truyền `status` qua PUT (phải dùng PATCH /:id/status).
 * - Khóa chỉnh sửa ở trạng thái kết thúc (COMPLETED / CANCELLED).
 * - Ghi audit log UPDATE_COURSE_SECTION trong cùng transaction.
 * - Phát SSE `entity.course_section.synced` (event: COURSE_SECTION_UPDATED) kèm `previousLecturerId`.
 */
courseSectionRouter.put(
  '/:id',
  requireCourseSectionRoles('ADMIN'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Dữ liệu cập nhật lớp học phần không hợp lệ.',
        });
      }

      const body = req.body;
      if (Object.prototype.hasOwnProperty.call(body, 'status') && body.status !== undefined) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_STATUS',
          message:
            'Không được thay đổi trạng thái qua PUT. Vui lòng sử dụng PATCH /api/course-sections/:id/status.',
          errors: [
            {
              field: 'status',
              code: 'INVALID_STATUS',
              message:
                'Không được thay đổi trạng thái qua PUT. Vui lòng sử dụng PATCH /api/course-sections/:id/status.',
            },
          ],
        });
      }

      const actor = buildActorContext(req);
      const beforeRes = await getCourseSectionById(req.params.id, actor);
      const previousLecturerId = beforeRes.success && beforeRes.data ? beforeRes.data.lecturerId : null;

      const input: UpdateCourseSectionInput = {};
      if (Object.prototype.hasOwnProperty.call(body, 'sectionCode')) input.sectionCode = body.sectionCode;
      if (Object.prototype.hasOwnProperty.call(body, 'sectionName')) input.sectionName = body.sectionName;
      if (Object.prototype.hasOwnProperty.call(body, 'maMH')) input.maMH = body.maMH;
      if (Object.prototype.hasOwnProperty.call(body, 'hocKyId')) input.hocKyId = body.hocKyId;
      if (Object.prototype.hasOwnProperty.call(body, 'lopId')) input.lopId = body.lopId;
      if (Object.prototype.hasOwnProperty.call(body, 'lecturerId')) input.lecturerId = body.lecturerId;
      if (Object.prototype.hasOwnProperty.call(body, 'sectionType')) input.sectionType = body.sectionType;
      if (Object.prototype.hasOwnProperty.call(body, 'maxCapacity')) input.maxCapacity = body.maxCapacity;
      if (Object.prototype.hasOwnProperty.call(body, 'minCapacity')) input.minCapacity = body.minCapacity;
      if (Object.prototype.hasOwnProperty.call(body, 'startDate')) input.startDate = body.startDate;
      if (Object.prototype.hasOwnProperty.call(body, 'endDate')) input.endDate = body.endDate;
      if (Object.prototype.hasOwnProperty.call(body, 'notes')) input.notes = body.notes;

      const result = await updateCourseSection(req.params.id, input, actor);
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const updated = result.data;
      dataSyncService.emitCourseSectionEvent({
        action: 'UPDATED',
        sectionId: updated.id,
        sectionCode: updated.sectionCode,
        hocKyId: updated.hocKyId,
        status: updated.status,
        lecturerId: updated.lecturerId,
        previousLecturerId,
        actor: actor.username,
      });

      return res.status(200).json({
        success: true,
        data: updated,
        message: `Đã cập nhật lớp học phần ${updated.sectionCode} thành công.`,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi cập nhật lớp học phần.',
      });
    }
  }
);

/**
 * PATCH /api/course-sections/:id/status
 * - ADMIN only (LECTURER không được chuyển trạng thái hay đánh dấu COMPLETED).
 * - COMPLETED và CANCELLED là trạng thái kết thúc (Terminal State): không mở lại, không rollback.
 * - Chuyển sang ACTIVE bắt buộc lecturerId IS NOT NULL và tài khoản giảng viên ACTIVE.
 * - Ghi audit log CHANGE_COURSE_SECTION_STATUS trong cùng transaction.
 * - Phát SSE `entity.course_section.synced` (event: COURSE_SECTION_STATUS_CHANGED).
 */
courseSectionRouter.patch(
  '/:id/status',
  requireCourseSectionRoles('ADMIN'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Dữ liệu chuyển trạng thái không hợp lệ.',
        });
      }

      const body = req.body;
      let reason: string | undefined;
      if (body.reason !== undefined && body.reason !== null) {
        if (typeof body.reason !== 'string') {
          return res.status(400).json({
            success: false,
            code: 'INVALID_STATUS',
            message: 'Lý do chuyển trạng thái phải là chuỗi ký tự.',
            errors: [
              {
                field: 'reason',
                code: 'INVALID_STATUS',
                message: 'Lý do chuyển trạng thái phải là chuỗi ký tự.',
              },
            ],
          });
        }
        const trimmedReason = body.reason.trim();
        if (trimmedReason.length > MAX_STATUS_REASON_LENGTH) {
          return res.status(400).json({
            success: false,
            code: 'INVALID_STATUS',
            message: `Lý do chuyển trạng thái không được vượt quá ${MAX_STATUS_REASON_LENGTH} ký tự.`,
            errors: [
              {
                field: 'reason',
                code: 'INVALID_STATUS',
                message: `Lý do chuyển trạng thái không được vượt quá ${MAX_STATUS_REASON_LENGTH} ký tự.`,
              },
            ],
          });
        }
        reason = trimmedReason || undefined;
      }

      const actor = buildActorContext(req);
      const beforeRes = await getCourseSectionById(req.params.id, actor);
      const previousStatus = beforeRes.success && beforeRes.data ? beforeRes.data.status : undefined;

      const input: ChangeCourseSectionStatusInput = {
        status: body.status,
        ...(reason !== undefined ? { reason } : {}),
      };

      const result = await changeCourseSectionStatus(req.params.id, input, actor);
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const updated = result.data;
      dataSyncService.emitCourseSectionEvent({
        action: 'STATUS_CHANGED',
        sectionId: updated.id,
        sectionCode: updated.sectionCode,
        hocKyId: updated.hocKyId,
        status: updated.status,
        previousStatus,
        lecturerId: updated.lecturerId,
        actor: actor.username,
      });

      return res.status(200).json({
        success: true,
        data: updated,
        message: `Đã chuyển trạng thái lớp học phần ${updated.sectionCode} sang ${updated.status}.`,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi chuyển trạng thái lớp học phần.',
      });
    }
  }
);

/**
 * DELETE /api/course-sections/:id
 * - ADMIN only.
 * - Chỉ được phép xóa ở trạng thái DRAFT hoặc CANCELLED (OPEN/ACTIVE/COMPLETED => 409 DELETE_FORBIDDEN_IN_STATUS).
 * - TODO(STEP_3.3): Khi sang Bước 3.3 (enrollments), nếu tồn tại enrollments tham chiếu lớp học phần này
 *   => bắt buộc trả về 409 COURSE_SECTION_HAS_ENROLLMENTS, không được xóa.
 * - Ghi audit log DELETE_COURSE_SECTION trong cùng transaction.
 * - Phát SSE `entity.course_section.synced` (event: COURSE_SECTION_DELETED).
 */
courseSectionRouter.delete(
  '/:id',
  requireCourseSectionRoles('ADMIN'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildActorContext(req);
      const beforeRes = await getCourseSectionById(req.params.id, actor);
      const beforeSection = beforeRes.success ? beforeRes.data : undefined;

      const result = await deleteCourseSection(req.params.id, actor);
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      if (beforeSection) {
        dataSyncService.emitCourseSectionEvent({
          action: 'DELETED',
          sectionId: beforeSection.id,
          sectionCode: beforeSection.sectionCode,
          hocKyId: beforeSection.hocKyId,
          status: beforeSection.status,
          lecturerId: beforeSection.lecturerId,
          actor: actor.username,
        });
      }

      return res.status(200).json({
        success: true,
        data: result.data,
        message: beforeSection
          ? `Đã xóa lớp học phần ${beforeSection.sectionCode} thành công.`
          : 'Đã xóa lớp học phần thành công.',
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi xóa lớp học phần.',
      });
    }
  }
);
