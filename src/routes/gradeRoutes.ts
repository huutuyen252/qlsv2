import { Router, Response, NextFunction } from 'express';
import { PortalAuthRequest, resolveAuthUser } from '../middleware/portalAuth';
import { getSinhVienByMaSV } from '../db/dbOperations';
import {
  listGrades,
  getGradeById,
  getGradeByEnrollmentId,
  createGrade,
  updateGrade,
  submitGrade,
  returnGradeToDraft,
  finalizeGrade,
  bulkFinalizeSectionGrades,
  amendGrade,
  reopenGrade,
  deleteGrade,
  getStudentGpaReport,
} from '../db/gradeStore';
import { dataSyncService } from '../services/dataSyncService';
import { toLegacyGpaSummary } from '../utils/gpaEngine';
import {
  AmendGradeInput,
  BulkFinalizeSectionGradesInput,
  CreateGradeInput,
  ENROLLMENT_REGISTRATION_TYPES,
  EnrollmentRegistrationType,
  FinalizeGradeInput,
  GRADE_RESULT_STATUSES,
  GRADE_STATUSES,
  GradeActorContext,
  GradeFilterQuery,
  GradeRepositoryResult,
  GradeResultStatus,
  GradeStatus,
  ReopenGradeInput,
  ReturnGradeToDraftInput,
  SubmitGradeInput,
  UpdateGradeInput,
  UserRole,
} from '../types';

export const gradeRouter = Router();
export const studentGpaRouter = Router();

const MAX_BULK_FINALIZE_ENROLLMENT_IDS = 500;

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

function buildActorContext(req: PortalAuthRequest): GradeActorContext {
  const user = req.authUser!;
  return {
    userId: user.id,
    username: user.username,
    role: user.role,
    studentCode: user.studentCode ?? null,
    ip: getClientIp(req),
  };
}

function resolveStudentOwnCode(actor: GradeActorContext): string {
  return (actor.studentCode || actor.username || '').trim();
}

function requireGradeRoles(...allowedRoles: UserRole[]) {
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
              ? 'Sinh viên chỉ được phép xem điểm đã chốt (FINALIZED) và báo cáo GPA của chính mình.'
              : 'Bạn không có quyền thực hiện thao tác này trên phân hệ Điểm số (Grades).',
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

function sendRepositoryError(res: Response, result: GradeRepositoryResult<any>) {
  return res.status(result.httpStatus).json({
    success: false,
    code: result.errorCode || 'STORAGE_PERSISTENCE_ERROR',
    message: result.message || 'Thao tác trên bản ghi điểm thất bại.',
    ...(result.errors && result.errors.length > 0 ? { errors: result.errors } : {}),
  });
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// ============================================================================
// CANONICAL 3NF GRADE ENDPOINTS (MOUNTED AT /api/v2/grades)
// Static routes (/enrollment/:enrollmentId, /bulk-finalize) MUST precede /:id
// ============================================================================

/**
 * GET /api/v2/grades
 * - ADMIN: toàn bộ bản ghi điểm, hỗ trợ lọc đầy đủ (bao gồm 3NF namHocId, maMH, hocKyId, lopId).
 * - LECTURER: tự động giới hạn theo lớp học phần mình phụ trách (section.lecturerId === user.id).
 * - STUDENT: tự động giới hạn theo chính mình VÀ cưỡng bức gradeStatus = 'FINALIZED' (Recommendation #5:
 *   truyền gradeStatus=DRAFT hoặc SUBMITTED không trả lỗi/403 mà cưỡng bức về FINALIZED).
 */
gradeRouter.get(
  '/',
  requireGradeRoles('ADMIN', 'LECTURER', 'STUDENT'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildActorContext(req);
      const q = req.query;

      const rawGradeStatus =
        typeof q.gradeStatus === 'string' && q.gradeStatus.trim()
          ? q.gradeStatus.trim()
          : undefined;
      if (rawGradeStatus && !(GRADE_STATUSES as readonly string[]).includes(rawGradeStatus)) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_GRADE_STATUS',
          message: `Trạng thái điểm không hợp lệ: "${rawGradeStatus}". Chỉ chấp nhận: ${GRADE_STATUSES.join(', ')}.`,
          errors: [
            {
              field: 'gradeStatus',
              code: 'INVALID_GRADE_STATUS',
              message: `Trạng thái điểm không hợp lệ: "${rawGradeStatus}".`,
            },
          ],
        });
      }

      const rawResultStatus =
        typeof q.resultStatus === 'string' && q.resultStatus.trim()
          ? q.resultStatus.trim()
          : undefined;
      if (
        rawResultStatus &&
        !(GRADE_RESULT_STATUSES as readonly string[]).includes(rawResultStatus)
      ) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_RESULT_STATUS',
          message: `Trạng thái kết quả không hợp lệ: "${rawResultStatus}". Chỉ chấp nhận: ${GRADE_RESULT_STATUSES.join(', ')}.`,
          errors: [
            {
              field: 'resultStatus',
              code: 'INVALID_RESULT_STATUS',
              message: `Trạng thái kết quả không hợp lệ: "${rawResultStatus}".`,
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
          code: 'MISSING_REQUIRED_FIELD',
          message: `Loại đăng ký không hợp lệ: "${rawRegType}". Chỉ chấp nhận: ${ENROLLMENT_REGISTRATION_TYPES.join(', ')}.`,
          errors: [
            {
              field: 'registrationType',
              code: 'MISSING_REQUIRED_FIELD',
              message: `Loại đăng ký không hợp lệ: "${rawRegType}".`,
            },
          ],
        });
      }

      // Recommendation #5: STUDENT querying DRAFT/SUBMITTED is coerced to FINALIZED (no 403/error)
      const effectiveGradeStatus: GradeStatus | undefined =
        actor.role === 'STUDENT'
          ? 'FINALIZED'
          : (rawGradeStatus as GradeStatus | undefined);

      const filter: GradeFilterQuery = {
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
          typeof q.lecturerId === 'string' && q.lecturerId.trim()
            ? q.lecturerId.trim()
            : undefined,
        gradeStatus: effectiveGradeStatus,
        resultStatus: rawResultStatus as GradeResultStatus | undefined,
        registrationType: rawRegType as EnrollmentRegistrationType | undefined,
        search: typeof q.search === 'string' && q.search.trim() ? q.search.trim() : undefined,
      };

      const result = await listGrades(filter, actor);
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
        message: err?.message || 'Lỗi máy chủ khi tải danh sách bảng điểm.',
      });
    }
  }
);

/**
 * GET /api/v2/grades/enrollment/:enrollmentId
 * - Đăng ký TRƯỚC /:id để tránh xung đột route param.
 * - Recommendation #6: STUDENT truy cập bản ghi điểm của chính mình nhưng chưa FINALIZED trả 403 FORBIDDEN_ROLE.
 */
gradeRouter.get(
  '/enrollment/:enrollmentId',
  requireGradeRoles('ADMIN', 'LECTURER', 'STUDENT'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildActorContext(req);
      const result = await getGradeByEnrollmentId(req.params.enrollmentId, actor);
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
        message: err?.message || 'Lỗi máy chủ khi tải bản ghi điểm theo ghi danh.',
      });
    }
  }
);

/**
 * POST /api/v2/grades/bulk-finalize
 * - Đăng ký TRƯỚC /:id để tránh xung đột route param.
 * - ADMIN only.
 * - All-or-Nothing atomic transaction across grades & enrollments.
 * - Phát 1 sự kiện SSE tổng hợp GRADE_BULK_FINALIZED (được sanitize theo từng STUDENT tại /api/sync/events).
 */
gradeRouter.post(
  '/bulk-finalize',
  requireGradeRoles('ADMIN'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Dữ liệu chốt điểm hàng loạt không hợp lệ.',
        });
      }

      const body = req.body;
      if (body.enrollmentIds !== undefined && body.enrollmentIds !== null) {
        if (!Array.isArray(body.enrollmentIds)) {
          return res.status(400).json({
            success: false,
            code: 'MISSING_REQUIRED_FIELD',
            message: 'Danh sách enrollmentIds phải là mảng mã ghi danh.',
            errors: [
              {
                field: 'enrollmentIds',
                code: 'MISSING_REQUIRED_FIELD',
                message: 'Danh sách enrollmentIds phải là mảng mã ghi danh.',
              },
            ],
          });
        }
        if (body.enrollmentIds.length > MAX_BULK_FINALIZE_ENROLLMENT_IDS) {
          return res.status(400).json({
            success: false,
            code: 'MISSING_REQUIRED_FIELD',
            message: `Tối đa ${MAX_BULK_FINALIZE_ENROLLMENT_IDS} ghi danh cho mỗi lượt chốt điểm hàng loạt.`,
            errors: [
              {
                field: 'enrollmentIds',
                code: 'MISSING_REQUIRED_FIELD',
                message: `Số lượng enrollmentIds vượt giới hạn ${MAX_BULK_FINALIZE_ENROLLMENT_IDS}.`,
              },
            ],
          });
        }
      }

      const actor = buildActorContext(req);
      const result = await bulkFinalizeSectionGrades(
        body as BulkFinalizeSectionGradesInput,
        actor
      );
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const finalized = result.data;
      const passedCount = finalized.filter((g) => g.resultStatus === 'PASSED').length;
      const failedCount = finalized.filter((g) => g.resultStatus === 'FAILED').length;

      if (finalized.length > 0) {
        const sample = finalized[0];
        dataSyncService.emitGradeBulkFinalizedEvent({
          courseSectionId: sample.courseSectionId || String(body.courseSectionId || '').trim(),
          sectionCode: sample.sectionCode,
          hocKyId: sample.hocKyId,
          maMH: sample.maMH,
          lecturerId: sample.lecturerId ?? null,
          count: finalized.length,
          gradeIds: finalized.map((g) => g.id),
          enrollmentIds: finalized.map((g) => g.enrollmentId),
          studentCodes: finalized.map((g) => g.maSV || ''),
          actor: actor.username,
        });
      }

      return res.status(200).json({
        success: true,
        data: finalized,
        total: finalized.length,
        summary: {
          finalizedCount: finalized.length,
          passedCount,
          failedCount,
        },
        message: `Đã chốt điểm chính thức cho ${finalized.length} sinh viên (Đạt: ${passedCount}, Không đạt: ${failedCount}).`,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi chốt điểm hàng loạt.',
      });
    }
  }
);

/**
 * GET /api/v2/grades/:id
 * - Recommendation #6: STUDENT truy cập điểm của chính mình nhưng chưa FINALIZED trả 403 FORBIDDEN_ROLE (không dùng 404).
 */
gradeRouter.get(
  '/:id',
  requireGradeRoles('ADMIN', 'LECTURER', 'STUDENT'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildActorContext(req);
      const result = await getGradeById(req.params.id, actor);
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
        message: err?.message || 'Lỗi máy chủ khi tải chi tiết bản ghi điểm.',
      });
    }
  }
);

/**
 * POST /api/v2/grades
 * - ADMIN: tạo điểm DRAFT trên lớp ACTIVE/COMPLETED.
 * - LECTURER: tạo điểm DRAFT chỉ trên lớp học phần mình dạy ở trạng thái ACTIVE.
 * - STUDENT: 403 FORBIDDEN_ROLE.
 */
gradeRouter.post(
  '/',
  requireGradeRoles('ADMIN', 'LECTURER'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Dữ liệu tạo bản ghi điểm không hợp lệ.',
        });
      }

      const actor = buildActorContext(req);
      const result = await createGrade(
        req.body as CreateGradeInput & Record<string, unknown>,
        actor
      );
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const created = result.data;
      dataSyncService.emitGradeEvent({
        action: 'CREATED',
        gradeId: created.id,
        enrollmentId: created.enrollmentId,
        courseSectionId: created.courseSectionId || '',
        sectionCode: created.sectionCode,
        hocKyId: created.hocKyId,
        maMH: created.maMH,
        lecturerId: created.lecturerId ?? null,
        maSV: created.maSV || '',
        gradeStatus: created.gradeStatus,
        resultStatus: created.resultStatus,
        enrollmentStatus: created.enrollmentStatus,
        amendmentCount: created.amendmentCount,
        actor: actor.username,
      });

      return res.status(201).json({
        success: true,
        data: created,
        message: 'Tạo bản ghi điểm nháp (DRAFT) thành công.',
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi tạo bản ghi điểm.',
      });
    }
  }
);

/**
 * PUT /api/v2/grades/:id
 * - ADMIN & LECTURER (chỉ lớp mình ở trạng thái ACTIVE).
 * - Chỉ cho phép cập nhật khi gradeStatus === 'DRAFT'.
 */
gradeRouter.put(
  '/:id',
  requireGradeRoles('ADMIN', 'LECTURER'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Dữ liệu cập nhật bản ghi điểm không hợp lệ.',
        });
      }

      const actor = buildActorContext(req);
      const result = await updateGrade(
        req.params.id,
        req.body as UpdateGradeInput & Record<string, unknown>,
        actor
      );
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const updated = result.data;
      dataSyncService.emitGradeEvent({
        action: 'UPDATED',
        gradeId: updated.id,
        enrollmentId: updated.enrollmentId,
        courseSectionId: updated.courseSectionId || '',
        sectionCode: updated.sectionCode,
        hocKyId: updated.hocKyId,
        maMH: updated.maMH,
        lecturerId: updated.lecturerId ?? null,
        maSV: updated.maSV || '',
        gradeStatus: updated.gradeStatus,
        previousGradeStatus: 'DRAFT',
        resultStatus: updated.resultStatus,
        enrollmentStatus: updated.enrollmentStatus,
        amendmentCount: updated.amendmentCount,
        actor: actor.username,
      });

      return res.status(200).json({
        success: true,
        data: updated,
        message: 'Cập nhật điểm thành công.',
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi cập nhật bản ghi điểm.',
      });
    }
  }
);

/**
 * POST /api/v2/grades/:id/submit
 * - DRAFT -> SUBMITTED.
 * - ADMIN & LECTURER (chỉ lớp mình ở trạng thái ACTIVE).
 */
gradeRouter.post(
  '/:id/submit',
  requireGradeRoles('ADMIN', 'LECTURER'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const body = req.body === undefined || req.body === null ? {} : req.body;
      if (!isPlainObject(body)) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Dữ liệu nộp điểm không hợp lệ.',
        });
      }

      const actor = buildActorContext(req);
      const result = await submitGrade(
        req.params.id,
        body as SubmitGradeInput & Record<string, unknown>,
        actor
      );
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const submitted = result.data;
      dataSyncService.emitGradeEvent({
        action: 'SUBMITTED',
        gradeId: submitted.id,
        enrollmentId: submitted.enrollmentId,
        courseSectionId: submitted.courseSectionId || '',
        sectionCode: submitted.sectionCode,
        hocKyId: submitted.hocKyId,
        maMH: submitted.maMH,
        lecturerId: submitted.lecturerId ?? null,
        maSV: submitted.maSV || '',
        gradeStatus: submitted.gradeStatus,
        previousGradeStatus: 'DRAFT',
        resultStatus: submitted.resultStatus,
        enrollmentStatus: submitted.enrollmentStatus,
        amendmentCount: submitted.amendmentCount,
        actor: actor.username,
      });

      return res.status(200).json({
        success: true,
        data: submitted,
        message: 'Đã nộp bảng điểm (SUBMITTED) chờ phê duyệt chốt điểm.',
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi nộp bảng điểm.',
      });
    }
  }
);

/**
 * POST /api/v2/grades/:id/return-to-draft
 * - SUBMITTED -> DRAFT (ADMIN only, mandatory reason).
 */
gradeRouter.post(
  '/:id/return-to-draft',
  requireGradeRoles('ADMIN'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'REASON_REQUIRED',
          message: 'Vui lòng cung cấp lý do trả lại bảng điểm về DRAFT.',
        });
      }

      const actor = buildActorContext(req);
      const result = await returnGradeToDraft(
        req.params.id,
        req.body as ReturnGradeToDraftInput & Record<string, unknown>,
        actor
      );
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const returned = result.data;
      dataSyncService.emitGradeEvent({
        action: 'RETURNED_TO_DRAFT',
        gradeId: returned.id,
        enrollmentId: returned.enrollmentId,
        courseSectionId: returned.courseSectionId || '',
        sectionCode: returned.sectionCode,
        hocKyId: returned.hocKyId,
        maMH: returned.maMH,
        lecturerId: returned.lecturerId ?? null,
        maSV: returned.maSV || '',
        gradeStatus: returned.gradeStatus,
        previousGradeStatus: 'SUBMITTED',
        resultStatus: returned.resultStatus,
        enrollmentStatus: returned.enrollmentStatus,
        amendmentCount: returned.amendmentCount,
        actor: actor.username,
      });

      return res.status(200).json({
        success: true,
        data: returned,
        message: 'Đã trả bảng điểm về trạng thái nháp (DRAFT).',
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi trả bảng điểm về DRAFT.',
      });
    }
  }
);

/**
 * POST /api/v2/grades/:id/finalize
 * - DRAFT | SUBMITTED -> FINALIZED (ADMIN only).
 * - Đồng bộ nguyên tử enrollments.enrollment_status -> COMPLETED | FAILED.
 */
gradeRouter.post(
  '/:id/finalize',
  requireGradeRoles('ADMIN'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const body = req.body === undefined || req.body === null ? {} : req.body;
      if (!isPlainObject(body)) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Dữ liệu chốt điểm không hợp lệ.',
        });
      }

      const actor = buildActorContext(req);
      const preRes = await getGradeById(req.params.id, actor);
      const previousGradeStatus = preRes.success ? preRes.data?.gradeStatus : undefined;

      const result = await finalizeGrade(
        req.params.id,
        body as FinalizeGradeInput & Record<string, unknown>,
        actor
      );
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const finalized = result.data;
      dataSyncService.emitGradeEvent({
        action: 'FINALIZED',
        gradeId: finalized.id,
        enrollmentId: finalized.enrollmentId,
        courseSectionId: finalized.courseSectionId || '',
        sectionCode: finalized.sectionCode,
        hocKyId: finalized.hocKyId,
        maMH: finalized.maMH,
        lecturerId: finalized.lecturerId ?? null,
        maSV: finalized.maSV || '',
        gradeStatus: finalized.gradeStatus,
        previousGradeStatus,
        resultStatus: finalized.resultStatus,
        enrollmentStatus: finalized.enrollmentStatus,
        amendmentCount: finalized.amendmentCount,
        actor: actor.username,
      });

      return res.status(200).json({
        success: true,
        data: finalized,
        message: 'Đã chốt điểm chính thức (FINALIZED) và đồng bộ trạng thái ghi danh.',
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi chốt điểm.',
      });
    }
  }
);

/**
 * POST /api/v2/grades/:id/amend
 * - FINALIZED -> FINALIZED (ADMIN only, mandatory reason, no subsequent RETAKE/IMPROVE).
 * - Bảo toàn submittedBy/submittedAt (Rec #3) và đồng bộ COMPLETED <-> FAILED nếu đổi kết quả.
 */
gradeRouter.post(
  '/:id/amend',
  requireGradeRoles('ADMIN'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Dữ liệu đính chính điểm không hợp lệ.',
        });
      }

      const actor = buildActorContext(req);
      const result = await amendGrade(
        req.params.id,
        req.body as AmendGradeInput & Record<string, unknown>,
        actor
      );
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const amended = result.data;
      dataSyncService.emitGradeEvent({
        action: 'AMENDED',
        gradeId: amended.id,
        enrollmentId: amended.enrollmentId,
        courseSectionId: amended.courseSectionId || '',
        sectionCode: amended.sectionCode,
        hocKyId: amended.hocKyId,
        maMH: amended.maMH,
        lecturerId: amended.lecturerId ?? null,
        maSV: amended.maSV || '',
        gradeStatus: amended.gradeStatus,
        previousGradeStatus: 'FINALIZED',
        resultStatus: amended.resultStatus,
        enrollmentStatus: amended.enrollmentStatus,
        amendmentCount: amended.amendmentCount,
        actor: actor.username,
      });

      return res.status(200).json({
        success: true,
        data: amended,
        message: 'Đã đính chính điểm đã chốt (AMEND) thành công.',
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi đính chính điểm.',
      });
    }
  }
);

/**
 * POST /api/v2/grades/:id/reopen
 * - FINALIZED -> DRAFT (ADMIN only, mandatory reason, no subsequent RETAKE/IMPROVE).
 * - Rec #2 (xóa submitted/finalized), Rec #4 (resultStatus='PENDING', giữ tk10/t4/chu),
 *   đồng bộ hoàn nguyên enrollment COMPLETED|FAILED -> ENROLLED.
 */
gradeRouter.post(
  '/:id/reopen',
  requireGradeRoles('ADMIN'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'REASON_REQUIRED',
          message: 'Vui lòng cung cấp lý do mở lại bảng điểm.',
        });
      }

      const actor = buildActorContext(req);
      const result = await reopenGrade(
        req.params.id,
        req.body as ReopenGradeInput & Record<string, unknown>,
        actor
      );
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const reopened = result.data;
      dataSyncService.emitGradeEvent({
        action: 'REOPENED',
        gradeId: reopened.id,
        enrollmentId: reopened.enrollmentId,
        courseSectionId: reopened.courseSectionId || '',
        sectionCode: reopened.sectionCode,
        hocKyId: reopened.hocKyId,
        maMH: reopened.maMH,
        lecturerId: reopened.lecturerId ?? null,
        maSV: reopened.maSV || '',
        gradeStatus: reopened.gradeStatus,
        previousGradeStatus: 'FINALIZED',
        resultStatus: reopened.resultStatus,
        enrollmentStatus: reopened.enrollmentStatus,
        amendmentCount: reopened.amendmentCount,
        actor: actor.username,
      });

      return res.status(200).json({
        success: true,
        data: reopened,
        message: 'Đã mở lại bảng điểm (REOPEN -> DRAFT) và hoàn nguyên trạng thái ghi danh.',
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi mở lại bảng điểm.',
      });
    }
  }
);

/**
 * DELETE /api/v2/grades/:id
 * - ADMIN only, strictly DRAFT.
 */
gradeRouter.delete(
  '/:id',
  requireGradeRoles('ADMIN'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildActorContext(req);
      const preRes = await getGradeById(req.params.id, actor);
      const preView = preRes.success ? preRes.data : undefined;

      const result = await deleteGrade(req.params.id, actor);
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      if (preView) {
        dataSyncService.emitGradeEvent({
          action: 'DELETED',
          gradeId: preView.id,
          enrollmentId: preView.enrollmentId,
          courseSectionId: preView.courseSectionId || '',
          sectionCode: preView.sectionCode,
          hocKyId: preView.hocKyId,
          maMH: preView.maMH,
          lecturerId: preView.lecturerId ?? null,
          maSV: preView.maSV || '',
          gradeStatus: preView.gradeStatus,
          previousGradeStatus: preView.gradeStatus,
          resultStatus: preView.resultStatus,
          enrollmentStatus: preView.enrollmentStatus,
          actor: actor.username,
        });
      }

      return res.status(200).json({
        success: true,
        data: result.data,
        message: 'Đã xóa bản ghi điểm nháp (DRAFT) thành công.',
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi xóa bản ghi điểm.',
      });
    }
  }
);

// ============================================================================
// CANONICAL STUDENT GPA ENDPOINT (MOUNTED AT /api/students -> GET /:maSV/gpa)
// ============================================================================

/**
 * GET /api/students/:maSV/gpa
 * - Anti-IDOR ordering:
 *   1. STUDENT requesting another student's maSV -> 403 FORBIDDEN_ROLE BEFORE existence lookup.
 *   2. LECTURER requesting a student they do not teach -> 403 FORBIDDEN_ROLE BEFORE existence lookup.
 *   3. ADMIN (or authorized STUDENT/LECTURER) -> verify student exists (404 STUDENT_NOT_FOUND if missing).
 * - Optional query: ?includeLegacySummary=true to include toLegacyGpaSummary() compatibility view.
 */
studentGpaRouter.get(
  '/:maSV/gpa',
  requireGradeRoles('ADMIN', 'LECTURER', 'STUDENT'),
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

      // 1. STUDENT Anti-IDOR check strictly BEFORE student existence check (403 before 404)
      if (actor.role === 'STUDENT') {
        const ownCode = resolveStudentOwnCode(actor);
        if (!ownCode || ownCode.toLowerCase() !== cleanMaSV.toLowerCase()) {
          return res.status(403).json({
            success: false,
            code: 'FORBIDDEN_ROLE',
            message: 'Sinh viên chỉ được xem báo cáo GPA của chính mình.',
          });
        }
      }

      // 2. For ADMIN & authorized STUDENT, verify student record exists (404 STUDENT_NOT_FOUND)
      //    For LECTURER, delegate to getStudentGpaReport first so unauthorized lecturer gets 403 (anti-enumeration)
      let studentRecord: { maSV: string; hoTen: string; lop?: string } | null = null;
      if (actor.role !== 'LECTURER') {
        studentRecord = (await getSinhVienByMaSV(cleanMaSV)) || null;
        if (!studentRecord) {
          return res.status(404).json({
            success: false,
            code: 'STUDENT_NOT_FOUND',
            message: `Không tìm thấy sinh viên với mã "${cleanMaSV}".`,
          });
        }
      }

      const result = await getStudentGpaReport(cleanMaSV, actor);
      if (!result.success || !result.data) {
        return sendRepositoryError(res, result);
      }

      const includeLegacy =
        String(req.query.includeLegacySummary || '')
          .trim()
          .toLowerCase() === 'true';

      if (includeLegacy) {
        if (!studentRecord) {
          studentRecord = (await getSinhVienByMaSV(cleanMaSV)) || null;
        }
        return res.status(200).json({
          success: true,
          data: result.data,
          legacySummary: toLegacyGpaSummary(result.data.cumulative, {
            hoTen: studentRecord?.hoTen,
            lop: studentRecord?.lop,
          }),
        });
      }

      return res.status(200).json({
        success: true,
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'STORAGE_PERSISTENCE_ERROR',
        message: err?.message || 'Lỗi máy chủ khi tính toán báo cáo GPA.',
      });
    }
  }
);
