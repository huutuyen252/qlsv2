import { Router, Response, NextFunction } from 'express';
import { PortalAuthRequest, resolveAuthUser } from '../middleware/portalAuth';
import {
  archiveLegacyAttendanceData,
  executeAttendanceMigration,
  getAttendanceMigrationCompletionReport,
  getAttendanceMigrationStatus,
  getAttendanceRetirementReadiness,
  isValidAttendanceConflictType,
  listAttendanceMigrationConflicts,
  listAttendanceMigrationMappings,
  resolveAttendanceMigrationConflict,
  rollbackAttendanceMigrationBatch,
  runAttendanceMigrationDryRun,
} from '../services/attendanceMigrationService';
import {
  ATTENDANCE_MIGRATION_CONFLICT_TYPES,
  ATTENDANCE_MIGRATION_ENTITY_TYPES,
  AttendanceActorContext,
  AttendanceArchiveInput,
  AttendanceMigrationRunInput,
  MIGRATION_CONFLICT_RESOLUTION_STATUSES,
  ResolveMigrationConflictInput,
} from '../types';

export const attendanceMigrationRouter = Router();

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

function buildAdminActor(req: PortalAuthRequest): AttendanceActorContext {
  const user = req.authUser!;
  return {
    userId: user.id,
    username: user.username,
    role: user.role,
    studentCode: user.studentCode ?? null,
    ip: getClientIp(req),
  };
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * STRICT ADMIN-ONLY guard for all Phase 3.6.1 Migration Framework endpoints.
 */
async function requireMigrationAdmin(
  req: PortalAuthRequest,
  res: Response,
  next: NextFunction
) {
  try {
    const user = await resolveAuthUser(req);
    if (!user) {
      return res.status(401).json({
        success: false,
        code: 'UNAUTHORIZED',
        message: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.',
      });
    }
    if (user.role !== 'ADMIN') {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_ROLE',
        message: 'Chỉ Quản trị viên (ADMIN) mới có quyền truy cập công cụ chuyển đổi dữ liệu Điểm danh.',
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
}

function parseMigrationRunInput(body: unknown): {
  valid: boolean;
  data?: AttendanceMigrationRunInput;
  message?: string;
} {
  if (body === undefined || body === null) {
    return { valid: true, data: {} };
  }
  if (!isPlainObject(body)) {
    return { valid: false, message: 'Dữ liệu đầu vào phải là JSON object hợp lệ.' };
  }

  if (body.batchId !== undefined && typeof body.batchId !== 'string') {
    return { valid: false, message: 'batchId phải là chuỗi ký tự hợp lệ.' };
  }
  if (body.batchId && body.batchId.trim().length > 80) {
    return { valid: false, message: 'batchId không được vượt quá 80 ký tự.' };
  }
  if (body.lockAfterMigrate !== undefined && typeof body.lockAfterMigrate !== 'boolean') {
    return { valid: false, message: 'lockAfterMigrate phải là boolean (true/false).' };
  }
  if (body.maSV !== undefined && typeof body.maSV !== 'string') {
    return { valid: false, message: 'maSV phải là chuỗi ký tự.' };
  }
  if (body.maMH !== undefined && typeof body.maMH !== 'string') {
    return { valid: false, message: 'maMH phải là chuỗi ký tự.' };
  }

  return {
    valid: true,
    data: {
      batchId: body.batchId?.trim() || undefined,
      lockAfterMigrate: Boolean(body.lockAfterMigrate),
      maSV: body.maSV?.trim() || undefined,
      maMH: body.maMH?.trim() || undefined,
    },
  };
}

// ============================================================================
// PHASE 3.6.1: 7 ADMIN-ONLY ATTENDANCE MIGRATION FRAMEWORK ENDPOINTS
// Mounted at /api/v2/attendance/migration
// ============================================================================

/**
 * 1. POST /api/v2/attendance/migration/dry-run
 * Mô phỏng 100% quy trình backfill (0 ghi DB), trả báo cáo đối soát & danh sách xung đột dự kiến.
 */
attendanceMigrationRouter.post(
  '/dry-run',
  requireMigrationAdmin,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const parsed = parseMigrationRunInput(req.body);
      if (!parsed.valid || !parsed.data) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_MIGRATION_INPUT',
          message: parsed.message || 'Tham số dry-run không hợp lệ.',
        });
      }

      const actor = buildAdminActor(req);
      const data = await runAttendanceMigrationDryRun(parsed.data, actor);
      return res.status(200).json({
        success: true,
        message: 'Hoàn tất mô phỏng chuyển đổi dữ liệu điểm danh (DRY_RUN — 0 bản ghi thay đổi).',
        data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'MIGRATION_EXECUTION_ERROR',
        message: err?.message || 'Lỗi máy chủ khi chạy dry-run chuyển đổi điểm danh.',
      });
    }
  }
);

/**
 * 2. POST /api/v2/attendance/migration/execute
 * Thực thi backfill idempotent từ diem_danh -> attendance_sessions + attendance_records.
 */
attendanceMigrationRouter.post(
  '/execute',
  requireMigrationAdmin,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const parsed = parseMigrationRunInput(req.body);
      if (!parsed.valid || !parsed.data) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_MIGRATION_INPUT',
          message: parsed.message || 'Tham số execute không hợp lệ.',
        });
      }

      const actor = buildAdminActor(req);
      const data = await executeAttendanceMigration(parsed.data, actor);
      return res.status(200).json({
        success: true,
        message: `Hoàn tất đợt chuyển đổi ${data.metadata.batchId}: đã chuyển ${data.parity.migratedNow} bản ghi, bỏ qua ${data.parity.alreadyMigrated} đã chuyển, ghi nhận ${data.parity.conflictSkipped} xung đột.`,
        data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'MIGRATION_EXECUTION_ERROR',
        message: err?.message || 'Lỗi máy chủ khi thực thi chuyển đổi điểm danh.',
      });
    }
  }
);

/**
 * 3. GET /api/v2/attendance/migration/status
 * Báo cáo trạng thái tổng thể, parity readiness, thống kê xung đột và lịch sử batch snapshots.
 */
attendanceMigrationRouter.get(
  '/status',
  requireMigrationAdmin,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildAdminActor(req);
      const data = await getAttendanceMigrationStatus(actor);
      return res.status(200).json({
        success: true,
        data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'MIGRATION_STATUS_ERROR',
        message: err?.message || 'Lỗi máy chủ khi lấy trạng thái migration điểm danh.',
      });
    }
  }
);

/**
 * 4. GET /api/v2/attendance/migration/conflicts
 * Danh sách xung đột điểm danh trong migration_conflict_log.
 */
attendanceMigrationRouter.get(
  '/conflicts',
  requireMigrationAdmin,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const q = req.query;
      const batchId =
        typeof q.batchId === 'string' && q.batchId.trim() ? q.batchId.trim() : undefined;
      const conflictType =
        typeof q.conflictType === 'string' && q.conflictType.trim()
          ? q.conflictType.trim()
          : undefined;
      const resolutionStatus =
        typeof q.resolutionStatus === 'string' && q.resolutionStatus.trim()
          ? q.resolutionStatus.trim().toUpperCase()
          : undefined;

      if (conflictType && !isValidAttendanceConflictType(conflictType)) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_CONFLICT_TYPE',
          message: `Loại xung đột không hợp lệ: "${conflictType}". Chỉ chấp nhận: ${ATTENDANCE_MIGRATION_CONFLICT_TYPES.join(', ')}.`,
        });
      }

      if (
        resolutionStatus &&
        !(MIGRATION_CONFLICT_RESOLUTION_STATUSES as readonly string[]).includes(resolutionStatus)
      ) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_RESOLUTION_STATUS',
          message: `Trạng thái xử lý xung đột không hợp lệ: "${resolutionStatus}". Chỉ chấp nhận: ${MIGRATION_CONFLICT_RESOLUTION_STATUSES.join(', ')}.`,
        });
      }

      const data = await listAttendanceMigrationConflicts({
        batchId,
        conflictType,
        resolutionStatus,
      });

      return res.status(200).json({
        success: true,
        data,
        total: data.length,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'MIGRATION_STATUS_ERROR',
        message: err?.message || 'Lỗi máy chủ khi truy vấn danh sách xung đột migration.',
      });
    }
  }
);

/**
 * 5. PATCH /api/v2/attendance/migration/conflicts/:id
 * Đánh dấu xử lý xung đột (RESOLVED / IGNORED) kèm ghi chú bắt buộc & audit log.
 */
attendanceMigrationRouter.patch(
  '/conflicts/:id',
  requireMigrationAdmin,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_REQUIRED_FIELD',
          message: 'Dữ liệu đầu vào phải là JSON object gồm resolutionStatus và resolutionNote.',
        });
      }

      const actor = buildAdminActor(req);
      const result = await resolveAttendanceMigrationConflict(
        req.params.id,
        req.body as ResolveMigrationConflictInput,
        actor
      );
      if (!result.success || !result.data) {
        return res.status(result.httpStatus).json({
          success: false,
          code: result.code || 'CONFLICT_RESOLUTION_ERROR',
          message: result.message || 'Không thể xử lý bản ghi xung đột.',
        });
      }

      return res.status(200).json({
        success: true,
        message: 'Đã cập nhật trạng thái xử lý xung đột migration thành công.',
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'CONFLICT_RESOLUTION_ERROR',
        message: err?.message || 'Lỗi máy chủ khi cập nhật xung đột migration.',
      });
    }
  }
);

/**
 * 6. GET /api/v2/attendance/migration/mappings
 * Danh sách ánh xạ id_mapping cho phân hệ điểm danh (ATTENDANCE_SESSION, ATTENDANCE_RECORD, ATTENDANCE_MIGRATION_BATCH).
 */
attendanceMigrationRouter.get(
  '/mappings',
  requireMigrationAdmin,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const q = req.query;
      const entityType =
        typeof q.entityType === 'string' && q.entityType.trim() ? q.entityType.trim() : undefined;
      const migrationStatus =
        typeof q.migrationStatus === 'string' && q.migrationStatus.trim()
          ? q.migrationStatus.trim().toUpperCase()
          : undefined;
      const batchId =
        typeof q.batchId === 'string' && q.batchId.trim() ? q.batchId.trim() : undefined;

      if (
        entityType &&
        !(ATTENDANCE_MIGRATION_ENTITY_TYPES as readonly string[]).includes(entityType)
      ) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_ENTITY_TYPE',
          message: `entityType không hợp lệ: "${entityType}". Chỉ chấp nhận: ${ATTENDANCE_MIGRATION_ENTITY_TYPES.join(', ')}.`,
        });
      }

      const data = await listAttendanceMigrationMappings({
        entityType,
        migrationStatus,
        batchId,
      });

      return res.status(200).json({
        success: true,
        data,
        total: data.length,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'MIGRATION_STATUS_ERROR',
        message: err?.message || 'Lỗi máy chủ khi truy vấn danh sách id_mapping điểm danh.',
      });
    }
  }
);

/**
 * 7. POST /api/v2/attendance/migration/rollback/:batchId
 * Rollback chọn lọc toàn bộ bản ghi và buổi học do đợt migration `batchId` tạo ra.
 */
attendanceMigrationRouter.post(
  '/rollback/:batchId',
  requireMigrationAdmin,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildAdminActor(req);
      const result = await rollbackAttendanceMigrationBatch(req.params.batchId, actor);
      if (!result.success || !result.data) {
        return res.status(result.httpStatus).json({
          success: false,
          code: result.code || 'MIGRATION_ROLLBACK_ERROR',
          message: result.message || 'Không thể rollback đợt migration.',
        });
      }

      return res.status(200).json({
        success: true,
        message: `Đã rollback đợt migration ${result.data.batchId}: xóa ${result.data.recordsDeleted} bản ghi, ${result.data.sessionsDeleted} buổi học.`,
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'MIGRATION_ROLLBACK_ERROR',
        message: err?.message || 'Lỗi máy chủ khi rollback đợt migration.',
      });
    }
  }
);

// ============================================================================
// PHASE 3.6.4: 3 ADMIN-ONLY LEGACY RETIREMENT, ARCHIVE & COMPLETION ENDPOINTS
// ============================================================================

/**
 * 8. GET /api/v2/attendance/migration/retirement-readiness
 * Đánh giá định lượng 5 Retirement Gates, Legacy Telemetry và trạng thái Archive.
 */
attendanceMigrationRouter.get(
  '/retirement-readiness',
  requireMigrationAdmin,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildAdminActor(req);
      const data = await getAttendanceRetirementReadiness(actor);
      return res.status(200).json({
        success: true,
        data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'RETIREMENT_READINESS_ERROR',
        message: err?.message || 'Lỗi máy chủ khi đánh giá điều kiện ngừng hoạt động điểm danh cũ.',
      });
    }
  }
);

/**
 * 9. POST /api/v2/attendance/migration/archive
 * Thực thi Archive-Before-Drop idempotent từ diem_danh -> diem_danh_archive_phase36 kèm xác minh SHA-256.
 * Tuyệt đối KHÔNG xóa bảng nguồn diem_danh.
 */
attendanceMigrationRouter.post(
  '/archive',
  requireMigrationAdmin,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const body = req.body;
      let parsedInput: AttendanceArchiveInput = {};
      if (body !== undefined && body !== null) {
        if (!isPlainObject(body)) {
          return res.status(400).json({
            success: false,
            code: 'INVALID_ARCHIVE_INPUT',
            message: 'Dữ liệu đầu vào phải là JSON object hợp lệ.',
          });
        }
        if (body.reason !== undefined && typeof body.reason !== 'string') {
          return res.status(400).json({
            success: false,
            code: 'INVALID_ARCHIVE_INPUT',
            message: 'Trường reason phải là chuỗi ký tự hợp lệ.',
          });
        }
        if (body.reason && body.reason.trim().length > 500) {
          return res.status(400).json({
            success: false,
            code: 'INVALID_ARCHIVE_INPUT',
            message: 'Trường reason không được vượt quá 500 ký tự.',
          });
        }
        if (body.forceReverify !== undefined && typeof body.forceReverify !== 'boolean') {
          return res.status(400).json({
            success: false,
            code: 'INVALID_ARCHIVE_INPUT',
            message: 'Trường forceReverify phải là boolean (true/false).',
          });
        }
        parsedInput = {
          reason: body.reason?.trim() || undefined,
          forceReverify: Boolean(body.forceReverify),
        };
      }

      const actor = buildAdminActor(req);
      const result = await archiveLegacyAttendanceData(parsedInput, actor);
      if (!result.success || !result.data) {
        return res.status(result.httpStatus).json({
          success: false,
          code: result.code || 'ARCHIVE_EXECUTION_ERROR',
          message: result.message || 'Không thể archive dữ liệu điểm danh cũ.',
        });
      }

      return res.status(200).json({
        success: true,
        message: result.data.alreadyArchived
          ? `Dữ liệu diem_danh đã được lưu trữ & xác minh SHA-256 trước đó (${result.data.archiveBatchId}).`
          : `Đã lưu trữ & xác minh SHA-256 cho ${result.data.archivedRowCount} bản ghi diem_danh sang diem_danh_archive_phase36 (${result.data.archiveBatchId}).`,
        data: result.data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'ARCHIVE_EXECUTION_ERROR',
        message: err?.message || 'Lỗi máy chủ khi thực thi archive dữ liệu điểm danh cũ.',
      });
    }
  }
);

/**
 * 10. GET /api/v2/attendance/migration/completion-report
 * Xuất hồ sơ tổng kết chính thức của chương trình Phase 3.6 Attendance Migration Program.
 */
attendanceMigrationRouter.get(
  '/completion-report',
  requireMigrationAdmin,
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = buildAdminActor(req);
      const data = await getAttendanceMigrationCompletionReport(actor);
      return res.status(200).json({
        success: true,
        data,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'COMPLETION_REPORT_ERROR',
        message: err?.message || 'Lỗi máy chủ khi xuất báo cáo hoàn tất migration điểm danh.',
      });
    }
  }
);

