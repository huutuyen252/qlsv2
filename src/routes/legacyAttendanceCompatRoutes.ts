import { Router, Response, NextFunction } from 'express';
import { PortalAuthRequest, resolveAuthUser } from '../middleware/portalAuth';
import {
  createAuditLog,
  createDiemDanh,
  deleteDiemDanh,
  getAllDiemDanh,
  getMonHocByMaMH,
  getSinhVienByMaSV,
  syncAllTrainingPointsFromAttendance,
} from '../db/dbOperations';
import {
  applyLegacyAttendanceHeaders,
  getAttendanceLegacyConfig,
  recordLegacyAttendanceHit,
} from '../config/attendanceLegacyConfig';
import {
  checkLegacyDeleteConflict,
  listProjectedLegacyAttendance,
  syncTrainingPointsFromAttendance3NF,
} from '../services/legacyAttendanceProjectionService';
import {
  AttendanceActorContext,
  SyncTrainingPointsFromAttendanceInput,
  UserRole,
} from '../types';

export const legacyAttendanceCompatRouter = Router();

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

/**
 * AuthN + optional Role Gate strictly BEFORE Mode Gate so unauthenticated callers
 * always receive 401 and unauthorized roles always receive 403 without probing migration state.
 */
function requireLegacyCompatAccess(...allowedRoles: UserRole[]) {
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
      if (allowedRoles.length > 0 && !allowedRoles.includes(user.role)) {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN_ROLE',
          message: 'Bạn không có quyền thực hiện thao tác này trên phân hệ Điểm danh.',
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

function parseSyncTrainingPointsInput(body: unknown): SyncTrainingPointsFromAttendanceInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return {};
  }
  const b = body as Record<string, unknown>;
  const input: SyncTrainingPointsFromAttendanceInput = {};
  if (typeof b.maSV === 'string' && b.maSV.trim()) input.maSV = b.maSV.trim();
  if (typeof b.courseSectionId === 'string' && b.courseSectionId.trim()) {
    input.courseSectionId = b.courseSectionId.trim();
  }
  if (typeof b.hocKyId === 'string' && b.hocKyId.trim()) input.hocKyId = b.hocKyId.trim();
  if (typeof b.namHocId === 'string' && b.namHocId.trim()) input.namHocId = b.namHocId.trim();
  if (b.thang !== undefined && b.thang !== null && b.thang !== '') {
    input.thang = Number(b.thang);
  }
  if (b.nam !== undefined && b.nam !== null && b.nam !== '') {
    input.nam = Number(b.nam);
  }
  return input;
}

async function auditBlockedLegacyMutation(
  req: PortalAuthRequest,
  actor: AttendanceActorContext,
  mode: string,
  successorEndpoint: string,
  actionOverride?: 'LEGACY_ATTENDANCE_WRITE_BLOCKED' | 'LEGACY_ATTENDANCE_RETIRED_ACCESS'
): Promise<void> {
  try {
    const action =
      actionOverride ||
      (mode === 'RETIRED'
        ? 'LEGACY_ATTENDANCE_RETIRED_ACCESS'
        : 'LEGACY_ATTENDANCE_WRITE_BLOCKED');
    await createAuditLog({
      user: actor.username,
      role: actor.role,
      action,
      target: `${req.method} ${req.originalUrl}`,
      details:
        mode === 'RETIRED'
          ? `Từ chối truy cập API điểm danh đã ngừng hoạt động (${mode}). Chuyển hướng sang ${successorEndpoint}.`
          : `Chặn thao tác ghi/xóa điểm danh legacy ở chế độ ${mode}. Chuyển hướng sang ${successorEndpoint}.`,
      status: 'WARNING',
      ip: actor.ip || '127.0.0.1',
      actorUserId: actor.userId,
      entityType: 'ATTENDANCE_LEGACY_COMPAT',
      entityId: req.params?.id || req.originalUrl,
    });
  } catch {
    // Non-blocking audit best-effort
  }
}

// ============================================================================
// 1. GET /api/attendance & GET /api/diemdanh
// ============================================================================
legacyAttendanceCompatRouter.get(
  ['/attendance', '/diemdanh'],
  requireLegacyCompatAccess('ADMIN', 'LECTURER', 'STUDENT'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const config = getAttendanceLegacyConfig();
      const actor = buildActorContext(req);
      const successorPath = '/api/v2/attendance/records';

      if (config.mode === 'RETIRED') {
        recordLegacyAttendanceHit('RETIRED', req.method, req.originalUrl || req.path);
        applyLegacyAttendanceHeaders(res, {
          mode: config.mode,
          dataSource: 'retired',
          successorPath,
          sunsetDate: null,
        });
        await auditBlockedLegacyMutation(
          req,
          actor,
          config.mode,
          successorPath,
          'LEGACY_ATTENDANCE_RETIRED_ACCESS'
        );
        return res.status(410).json({
          success: false,
          code: 'LEGACY_ATTENDANCE_RETIRED',
          message:
            'API điểm danh cũ (/api/attendance, /api/diemdanh) đã ngừng hoạt động (RETIRED). Vui lòng sử dụng API chuẩn 3NF /api/v2/attendance/records.',
          legacyMode: config.mode,
          successorEndpoint: successorPath,
        });
      }

      recordLegacyAttendanceHit('READ', req.method, req.originalUrl || req.path);

      const rawMaSV = typeof req.query.maSV === 'string' ? req.query.maSV.trim() : '';
      const rawMaMH = typeof req.query.maMH === 'string' ? req.query.maMH.trim() : '';
      const rawLop = typeof req.query.lop === 'string' ? req.query.lop.trim() : '';

      // STUDENT Anti-IDOR + Auto-Scope Own Data Only (closes legacy IDOR without breaking Header/UI)
      let effectiveMaSV: string | undefined = rawMaSV || undefined;
      if (actor.role === 'STUDENT') {
        const ownCode = resolveStudentOwnCode(actor);
        if (rawMaSV && (!ownCode || rawMaSV.toLowerCase() !== ownCode.toLowerCase())) {
          applyLegacyAttendanceHeaders(res, {
            mode: config.mode,
            dataSource: config.readSource,
            successorPath,
            sunsetDate: config.sunsetDate,
          });
          return res.status(403).json({
            success: false,
            code: 'FORBIDDEN_ROLE',
            message: 'Sinh viên chỉ được phép xem dữ liệu điểm danh của chính mình.',
          });
        }
        effectiveMaSV = ownCode || undefined;
        if (!effectiveMaSV) {
          applyLegacyAttendanceHeaders(res, {
            mode: config.mode,
            dataSource: config.readSource,
            successorPath,
            sunsetDate: config.sunsetDate,
          });
          return res.status(200).json({ success: true, data: [] });
        }
      }

      if (config.mode === 'LEGACY_PRIMARY') {
        applyLegacyAttendanceHeaders(res, {
          mode: config.mode,
          dataSource: 'legacy_diem_danh',
          successorPath,
          sunsetDate: null,
        });
        let list = await getAllDiemDanh(effectiveMaSV, rawMaMH || undefined);
        if (rawLop) {
          const lopLower = rawLop.toLowerCase();
          list = list.filter((item: any) => String(item.lop || '').trim().toLowerCase() === lopLower);
        }
        return res.status(200).json({ success: true, data: list });
      }

      // DUAL_READ_COMPAT or LEGACY_READ_ONLY -> Projection Adapter
      applyLegacyAttendanceHeaders(res, {
        mode: config.mode,
        dataSource: config.readSource,
        successorPath,
        sunsetDate: config.sunsetDate,
      });
      const list = await listProjectedLegacyAttendance(
        {
          maSV: effectiveMaSV,
          maMH: rawMaMH || undefined,
          lop: rawLop || undefined,
        },
        actor,
        config.mode,
        req.authUser?.fullName
      );
      return res.status(200).json({ success: true, data: list });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: error?.message || 'Lỗi máy chủ.' });
    }
  }
);

// ============================================================================
// 2. POST /api/attendance & POST /api/diemdanh
// ============================================================================
legacyAttendanceCompatRouter.post(
  ['/attendance', '/diemdanh'],
  requireLegacyCompatAccess('ADMIN', 'LECTURER'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const config = getAttendanceLegacyConfig();
      const actor = buildActorContext(req);
      const successorPath = '/api/v2/attendance/sessions';

      if (config.mode === 'RETIRED') {
        recordLegacyAttendanceHit('RETIRED', req.method, req.originalUrl || req.path);
        applyLegacyAttendanceHeaders(res, {
          mode: config.mode,
          dataSource: 'retired',
          successorPath,
          sunsetDate: null,
        });
        await auditBlockedLegacyMutation(
          req,
          actor,
          config.mode,
          successorPath,
          'LEGACY_ATTENDANCE_RETIRED_ACCESS'
        );
        return res.status(410).json({
          success: false,
          code: 'LEGACY_ATTENDANCE_RETIRED',
          message:
            'API điểm danh cũ đã ngừng hoạt động (RETIRED). Vui lòng ghi nhận điểm danh qua API chuẩn 3NF /api/v2/attendance/sessions.',
          legacyMode: config.mode,
          successorEndpoint: successorPath,
        });
      }

      if (config.mode === 'LEGACY_READ_ONLY') {
        recordLegacyAttendanceHit('BLOCKED_WRITE', req.method, req.originalUrl || req.path);
        applyLegacyAttendanceHeaders(res, {
          mode: config.mode,
          dataSource: 'blocked_read_only',
          successorPath,
          sunsetDate: config.sunsetDate,
        });
        await auditBlockedLegacyMutation(req, actor, config.mode, successorPath);
        return res.status(410).json({
          success: false,
          code: 'LEGACY_ATTENDANCE_READ_ONLY',
          message:
            'API điểm danh cũ đang ở chế độ chỉ đọc (LEGACY_READ_ONLY). Vui lòng sử dụng API chuẩn 3NF /api/v2/attendance/sessions.',
          legacyMode: config.mode,
          successorEndpoint: successorPath,
        });
      }

      // LEGACY_PRIMARY or DUAL_READ_COMPAT: write ONLY to legacy diem_danh (ZERO dual-write)
      recordLegacyAttendanceHit('WRITE', req.method, req.originalUrl || req.path);
      applyLegacyAttendanceHeaders(res, {
        mode: config.mode,
        dataSource: 'legacy_diem_danh',
        successorPath,
        sunsetDate: config.sunsetDate,
      });

      const {
        id,
        maSV,
        hoTenSV,
        maMH,
        tenMH,
        lop,
        ngay,
        soTietNghi,
        coPhep,
        ghiChu,
        nguoiDiemDanh,
      } = req.body || {};

      if (!maSV || !maMH || !ngay) {
        return res
          .status(400)
          .json({ success: false, message: 'Thiếu thông tin điểm danh bắt buộc' });
      }

      const student = await getSinhVienByMaSV(String(maSV));
      const monHocObj = await getMonHocByMaMH(String(maMH));
      const item = {
        id: id || `dd-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        maSV: String(maSV),
        hoTenSV: student?.hoTen || hoTenSV || '',
        maMH: String(maMH),
        tenMH: monHocObj?.tenMH || tenMH || '',
        lop: student?.lop || lop || '',
        ngay: String(ngay),
        soTietNghi: soTietNghi === undefined || soTietNghi === null ? 1 : Number(soTietNghi),
        coPhep: Boolean(coPhep),
        ghiChu: ghiChu || '',
        nguoiDiemDanh: nguoiDiemDanh || req.authUser?.fullName || 'Giảng viên',
        createdAt: new Date().toISOString(),
      };

      const saved = await createDiemDanh(item);
      return res.status(201).json({
        success: true,
        message: 'Ghi nhận điểm danh thành công',
        data: saved,
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: error?.message || 'Lỗi máy chủ.' });
    }
  }
);

// ============================================================================
// 3. DELETE /api/attendance/:id & DELETE /api/diemdanh/:id
// ============================================================================
legacyAttendanceCompatRouter.delete(
  ['/attendance/:id', '/diemdanh/:id'],
  requireLegacyCompatAccess('ADMIN', 'LECTURER'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const config = getAttendanceLegacyConfig();
      const actor = buildActorContext(req);
      const targetId = String(req.params.id || '').trim();
      const successorPath = '/api/v2/attendance/records';

      if (config.mode === 'RETIRED') {
        recordLegacyAttendanceHit('RETIRED', req.method, req.originalUrl || req.path);
        applyLegacyAttendanceHeaders(res, {
          mode: config.mode,
          dataSource: 'retired',
          successorPath,
          sunsetDate: null,
        });
        await auditBlockedLegacyMutation(
          req,
          actor,
          config.mode,
          successorPath,
          'LEGACY_ATTENDANCE_RETIRED_ACCESS'
        );
        return res.status(410).json({
          success: false,
          code: 'LEGACY_ATTENDANCE_RETIRED',
          message:
            'API điểm danh cũ đã ngừng hoạt động (RETIRED). Vui lòng xóa bản ghi qua API chuẩn 3NF /api/v2/attendance/records/:id.',
          legacyMode: config.mode,
          successorEndpoint: successorPath,
        });
      }

      if (config.mode === 'LEGACY_READ_ONLY') {
        recordLegacyAttendanceHit('BLOCKED_WRITE', req.method, req.originalUrl || req.path);
        applyLegacyAttendanceHeaders(res, {
          mode: config.mode,
          dataSource: 'blocked_read_only',
          successorPath,
          sunsetDate: config.sunsetDate,
        });
        await auditBlockedLegacyMutation(req, actor, config.mode, successorPath);
        return res.status(410).json({
          success: false,
          code: 'LEGACY_ATTENDANCE_READ_ONLY',
          message:
            'API điểm danh cũ đang ở chế độ chỉ đọc (LEGACY_READ_ONLY). Vui lòng sử dụng API chuẩn 3NF /api/v2/attendance/records/:id.',
          legacyMode: config.mode,
          successorEndpoint: successorPath,
        });
      }

      recordLegacyAttendanceHit('WRITE', req.method, req.originalUrl || req.path);

      // Decision #2A: In DUAL_READ_COMPAT, protect migrated & canonical 3NF records from legacy DELETE
      if (config.mode === 'DUAL_READ_COMPAT') {
        const conflictCheck = await checkLegacyDeleteConflict(targetId, actor);
        if (conflictCheck.conflict) {
          const recordSuccessor = conflictCheck.canonicalId
            ? `/api/v2/attendance/records/${conflictCheck.canonicalId}`
            : successorPath;
          applyLegacyAttendanceHeaders(res, {
            mode: config.mode,
            dataSource: 'dual_read_3nf_plus_unmigrated',
            successorPath: recordSuccessor,
            sunsetDate: config.sunsetDate,
          });
          return res.status(409).json({
            success: false,
            code: 'MIGRATED_RECORD_USE_V2',
            message: conflictCheck.message,
            canonicalId: conflictCheck.canonicalId || null,
            successorEndpoint: recordSuccessor,
          });
        }
      }

      applyLegacyAttendanceHeaders(res, {
        mode: config.mode,
        dataSource: 'legacy_diem_danh',
        successorPath,
        sunsetDate: config.sunsetDate,
      });
      await deleteDiemDanh(targetId);
      return res.status(200).json({
        success: true,
        message: 'Đã xóa bản ghi điểm danh thành công',
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: error?.message || 'Lỗi máy chủ.' });
    }
  }
);

// ============================================================================
// 4. POST /api/attendance/sync-training-points & POST /api/diemdanh/sync-training-points
// ============================================================================
legacyAttendanceCompatRouter.post(
  ['/attendance/sync-training-points', '/diemdanh/sync-training-points'],
  requireLegacyCompatAccess('ADMIN', 'LECTURER'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      const config = getAttendanceLegacyConfig();
      const actor = buildActorContext(req);
      const successorPath = '/api/v2/attendance/sync-training-points';

      if (config.mode === 'RETIRED') {
        recordLegacyAttendanceHit('RETIRED', req.method, req.originalUrl || req.path);
        applyLegacyAttendanceHeaders(res, {
          mode: config.mode,
          dataSource: 'retired',
          successorPath,
          sunsetDate: null,
        });
        await auditBlockedLegacyMutation(
          req,
          actor,
          config.mode,
          successorPath,
          'LEGACY_ATTENDANCE_RETIRED_ACCESS'
        );
        return res.status(410).json({
          success: false,
          code: 'LEGACY_ATTENDANCE_RETIRED',
          message:
            'API đồng bộ điểm rèn luyện điểm danh cũ đã ngừng hoạt động (RETIRED). Vui lòng sử dụng /api/v2/attendance/sync-training-points.',
          legacyMode: config.mode,
          successorEndpoint: successorPath,
        });
      }

      recordLegacyAttendanceHit('SYNC_TRAINING_POINTS', req.method, req.originalUrl || req.path);

      if (config.mode === 'LEGACY_PRIMARY') {
        applyLegacyAttendanceHeaders(res, {
          mode: config.mode,
          dataSource: 'legacy_diem_danh',
          successorPath,
          sunsetDate: null,
        });
        const results = await syncAllTrainingPointsFromAttendance();
        return res.status(200).json({
          success: true,
          message: `Đã đồng bộ điểm rèn luyện chuyên cần cho ${results.length} sinh viên`,
          count: results.length,
          data: results,
        });
      }

      // DUAL_READ_COMPAT or LEGACY_READ_ONLY -> 3NF Projection Adapter
      applyLegacyAttendanceHeaders(res, {
        mode: config.mode,
        dataSource: config.syncTrainingPointsSource,
        successorPath,
        sunsetDate: config.sunsetDate,
      });

      const parsedInput = parseSyncTrainingPointsInput(req.body);
      const syncRes = await syncTrainingPointsFromAttendance3NF(parsedInput, actor, {
        mode: config.mode === 'DUAL_READ_COMPAT' ? 'DUAL_READ_COMPAT' : 'CANONICAL_3NF',
        actorFullName: req.authUser?.fullName,
      });

      if (!syncRes.success || !syncRes.data) {
        return res.status(syncRes.httpStatus).json({
          success: false,
          code: syncRes.code || 'SYNC_TRAINING_POINTS_ERROR',
          message: syncRes.message || 'Đồng bộ điểm rèn luyện chuyên cần thất bại.',
        });
      }

      return res.status(200).json({
        success: true,
        message: `Đã đồng bộ điểm rèn luyện chuyên cần cho ${syncRes.data.count} bản ghi tháng/sinh viên`,
        count: syncRes.data.count,
        source: syncRes.data.source,
        data: syncRes.data.data,
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: error?.message || 'Lỗi máy chủ.' });
    }
  }
);
