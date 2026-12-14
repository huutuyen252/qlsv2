import express, { Request, Response } from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { trainingPointRouter } from './src/routes/trainingPointRoutes';
import {
  seedInitialDataIfNeeded,
  getAllUsers,
  getUserById,
  getUserByUsername,
  createUser,
  updateUser,
  deleteUser,
  getAllSinhVien,
  getSinhVienByMaSV,
  createSinhVien,
  updateSinhVien,
  deleteSinhVien,
  upsertSinhVien,
  getAllMonHoc,
  getMonHocByMaMH,
  upsertMonHoc,
  deleteMonHoc,
  getAllDiem,
  upsertDiem,
  deleteDiem,
  getAllRenLuyen,
  upsertRenLuyen,
  getAllThoiKhoaBieu,
  createThoiKhoaBieu,
  updateThoiKhoaBieu,
  deleteThoiKhoaBieu,
  deleteThoiKhoaBieuByYear,
  getAllThiLaiHocLai,
  getThiLaiHocLaiById,
  createThiLaiHocLai,
  updateThiLaiHocLai,
  deleteThiLaiHocLai,
  getAllNamHoc,
  upsertNamHoc,
  deleteNamHoc,
  getAllHocKy,
  upsertHocKy,
  deleteHocKy,
  getAllLop,
  upsertLop,
  deleteLop,
  getAllDiemDanh,
  createDiemDanh,
  deleteDiemDanh,
  getAllThongBaoKiemTra,
  createThongBaoKiemTra,
  deleteThongBaoKiemTra,
  getAllNghiLe,
  createNghiLe,
  updateNghiLe,
  deleteNghiLe,
  clearAllOperationalData,
  deleteRenLuyen,
  deleteClassRenLuyen,
  syncTrainingPointFromAttendance,
  syncAllTrainingPointsFromAttendance,
  getAllAuditLogs,
  createAuditLog,
  getAllIdMappings,
  getAllMigrationConflicts,
  executeDataBackfill,
  getSystemConfig,
  updateSystemConfig,
  getAllFaculties,
  upsertFaculty,
  deleteFaculty,
  resolveAndRegisterUnifiedFaculty,
} from './src/db/dbOperations';
import { dataSyncService, dataSyncEventBus } from './src/services/dataSyncService';
import type { DataSyncEvent } from './src/types/sync';
import { SinhVien, Diem, RenLuyen, ThoiKhoaBieu, ThiLaiHocLai, NamHoc, HocKy, Lop, DiemDanh, ThongBaoKiemTra, MonHoc, NghiLe, AuditLogEntry } from './src/types/index';
import { uploadToCloudStorage, getStorageStatus } from './src/lib/cloudStorage';
import {
  hashPassword,
  verifyPassword,
  isBcryptHash,
  validatePasswordPolicy,
  generateSecurePassword,
} from './src/utils/security';
import {
  sanitizeUserResponse,
  sanitizeUserListResponse,
  rejectForbiddenCredentialFields,
  redactSensitiveText,
  SecurityGuardError,
} from './src/utils/safeUserDto';
import {
  normalizeClassName,
  normalizeFacultyName,
} from './src/utils/classHelper';
import {
  requirePortalAuth,
  requirePortalRoles,
  requirePortalPermission,
  issueSignedPortalToken,
  hasPortalPermission,
  assertProductionAuthSecretsConfigured,
  setSessionCookies,
  clearSessionCookies,
  requireCsrfProtection,
  resolveAuthUser,
  PortalAuthRequest,
} from './src/middleware/portalAuth';
import {
  assertProductionDatabaseConfigured,
  getDatabaseTransportSecurityInfo,
  getPoolMetrics,
  isProductionStrictDbMode,
  isRawPostgresError,
  isServiceUnavailableError,
  pool as pgPool,
  SERVICE_UNAVAILABLE_RESPONSE,
  ServiceUnavailableError,
} from './src/db/index';
import { studentProfileRouter } from './src/routes/studentProfileRoutes';
import {
  ensureProfileExpansionSchema,
  cleanupStudentExpansionData,
  clearAllStudentExpansionData,
} from './src/db/profileExpansionStore';
import {
  clearOperationalTrainingStudentData,
  initTrainingEnginePersistence,
} from './src/db/trainingDbOperations';
const failedLoginAttempts: Record<string, number> = {};

function getReqIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded) {
    return forwarded.split(',')[0].trim();
  }
  if (Array.isArray(forwarded) && forwarded.length > 0) {
    return forwarded[0].split(',')[0].trim();
  }
  return req.socket.remoteAddress || '127.0.0.1';
}

function sendServerError(res: Response, error: any, fallbackMessage?: string) {
  if (error instanceof SecurityGuardError) {
    return res.status(error.statusCode).json({
      success: false,
      code: error.code,
      message: error.message,
    });
  }
  if (isServiceUnavailableError(error)) {
    return res.status(503).json(SERVICE_UNAVAILABLE_RESPONSE);
  }
  const safeMessage =
    process.env.NODE_ENV === 'production' || isRawPostgresError(error)
      ? fallbackMessage || 'Lỗi nội bộ máy chủ.'
      : redactSensitiveText(error?.message || fallbackMessage || 'Lỗi nội bộ máy chủ.');
  return res.status(500).json({
    success: false,
    message: safeMessage,
  });
}

export async function createApp(options: { enableVite?: boolean; skipBootDb?: boolean } = {}) {
  // Production fail-fast guards: abort startup if mandatory secrets or DB config are missing
  assertProductionAuthSecretsConfigured();
  assertProductionDatabaseConfigured();

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  if (!options.skipBootDb) {
    const MAX_BOOT_DB_ATTEMPTS = 3;
    for (let attempt = 1; attempt <= MAX_BOOT_DB_ATTEMPTS; attempt++) {
      try {
        await seedInitialDataIfNeeded();
        await initTrainingEnginePersistence();
        await ensureProfileExpansionSchema();
        await dataSyncService.reconcileAllModules('SERVER_BOOT');
        break;
      } catch (err: any) {
        if (isProductionStrictDbMode()) {
          if (attempt < MAX_BOOT_DB_ATTEMPTS && isServiceUnavailableError(err)) {
            const delayMs = attempt * 2000;
            console.warn(
              `[Server] PostgreSQL boot initialization attempt ${attempt}/${MAX_BOOT_DB_ATTEMPTS} timed out/unavailable; retrying in ${delayMs}ms...`
            );
            await new Promise((resolve) => setTimeout(resolve, delayMs));
            continue;
          }
          throw err;
        }
        console.warn('[DB] Seeding/expansion/reconcile skipped:', redactSensitiveText(err?.message));
        break;
      }
    }
  }
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));

  // Strict CORS allowlist + Security Headers (iframe-safe: no X-Frame-Options)
  const configuredOrigins = new Set(
    [
      ...(process.env.CORS_ORIGIN || '').split(','),
      process.env.APP_URL || '',
      process.env.SHARED_APP_URL || '',
    ]
      .map((o) => o.trim().replace(/\/+$/, ''))
      .filter(Boolean)
  );

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (req.secure || String(req.headers['x-forwarded-proto'] || '').includes('https')) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim().replace(/\/+$/, '') : '';
    const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim();
    let originAllowed = false;
    if (origin) {
      if (configuredOrigins.has(origin)) {
        originAllowed = true;
      } else {
        try {
          const parsed = new URL(origin);
          if (reqHost && parsed.host === reqHost) {
            originAllowed = true;
          } else if (
            process.env.NODE_ENV !== 'production' &&
            (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
          ) {
            originAllowed = true;
          }
        } catch {
          originAllowed = false;
        }
      }
    }

    if (origin && originAllowed) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Origin, X-Requested-With, Content-Type, Accept, Authorization, X-CSRF-Token'
    );
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      return res.sendStatus(origin && !originAllowed ? 403 : 204);
    }
    next();
  });

  // CSRF double-submit / same-origin protection for cookie-authenticated mutations
  app.use('/api', requireCsrfProtection);

  // Guaranteed audit coverage for every authenticated mutating /api/* request
  const EXPLICITLY_AUDITED_PATHS = new Set([
    '/auth/login',
    '/auth/logout',
    '/auth/register',
    '/audit-logs',
    '/users',
    '/students',
    '/students/import',
    '/grades',
    '/grades/import',
    '/admin/clear-all-data',
    '/migration/backfill',
    '/sync/reconcile',
  ]);
  app.use('/api', (req: PortalAuthRequest, res: Response, next) => {
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      return next();
    }
    res.on('finish', () => {
      if (res.statusCode >= 400 || res.locals.audited) return;
      const actor = req.authUser;
      if (!actor) return;
      if (EXPLICITLY_AUDITED_PATHS.has(req.path)) return;
      void createAuditLog({
        user: actor.username,
        role: actor.role,
        actorUserId: actor.id,
        action: `${method}_${req.path.replace(/^\/+/, '').split('/')[0]?.toUpperCase() || 'API'}`,
        target: req.originalUrl.split('?')[0],
        details: `${method} ${req.originalUrl.split('?')[0]} (HTTP ${res.statusCode})`,
        status: 'SUCCESS',
        ip: getReqIp(req),
      }).catch(() => {});
    });
    next();
  });

  // Health check endpoint with live PostgreSQL connectivity & pool metrics
  app.get('/api/health', async (_req: Request, res: Response) => {
    const transportInfo = getDatabaseTransportSecurityInfo();
    let dbConnected = false;
    let dbLatencyMs: number | null = null;
    if (pgPool) {
      const t0 = performance.now();
      try {
        await pgPool.query('SELECT 1');
        dbConnected = true;
        dbLatencyMs = Number((performance.now() - t0).toFixed(2));
      } catch {
        dbConnected = false;
      }
    }
    res.status(dbConnected || !transportInfo.strictProductionNoFallback ? 200 : 503).json({
      status: dbConnected ? 'ok' : 'degraded',
      timestamp: new Date().toISOString(),
      database: {
        connected: dbConnected,
        latencyMs: dbLatencyMs,
        transport: transportInfo.transport,
        strictProductionNoFallback: transportInfo.strictProductionNoFallback,
        pool: getPoolMetrics(),
      },
    });
  });

  // Phân hệ Mở rộng Hồ sơ Sinh viên (Địa chỉ 2 cấp, Gia đình, Dân tộc/Tôn giáo, Đoàn/Đảng, Custom Fields, List Builder)
  app.use('/api', studentProfileRouter);

  // Phân hệ Quản lý Điểm Rèn luyện Sinh viên (REST & Realtime SSE)
  app.use('/api/training-points', trainingPointRouter);

  // ============================================================================
  // DATA SYNCHRONIZATION SERVICE ENDPOINTS (REALTIME SSE & RECONCILIATION)
  // ============================================================================
  app.get('/api/sync/events', requirePortalAuth, (req: PortalAuthRequest, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const authUser = req.authUser;
    const isStudent = authUser?.role === 'STUDENT';
    const ownCode = (authUser?.studentCode || authUser?.username || '').trim().toLowerCase();

    res.write(
      `data: ${JSON.stringify({
        type: 'CONNECTED',
        status: dataSyncService.getStatus(),
        timestamp: new Date().toISOString(),
      })}\n\n`
    );

    const onSyncEvent = (event: DataSyncEvent) => {
      if (isStudent) {
        if (event.type === 'entity.student.synced' || event.type === 'entity.student.deleted') {
          if (event.maSV.trim().toLowerCase() !== ownCode) return;
        } else if (event.type === 'entity.user.synced') {
          const isSelf =
            event.userId === authUser?.id ||
            event.username.trim().toLowerCase() === ownCode ||
            (event.studentCode && event.studentCode.trim().toLowerCase() === ownCode);
          if (!isSelf) {
            // Nếu giảng viên/CB đổi họ tên, chỉ gửi staffRename (không gửi email/thông tin riêng)
            if (event.staffRename) {
              const sanitized: DataSyncEvent = {
                ...event,
                patch: {},
                studentCode: undefined,
              };
              res.write(`data: ${JSON.stringify(sanitized)}\n\n`);
            }
            return;
          }
        }
      }
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    dataSyncEventBus.on('sync.event', onSyncEvent);

    const pingInterval = setInterval(() => {
      res.write(': ping\n\n');
    }, 25000);

    req.on('close', () => {
      clearInterval(pingInterval);
      dataSyncEventBus.off('sync.event', onSyncEvent);
    });
  });

  app.get('/api/sync/status', requirePortalRoles('ADMIN'), (_req: PortalAuthRequest, res: Response) => {
    return res.json({
      success: true,
      data: dataSyncService.getStatus(),
    });
  });

  app.post('/api/sync/reconcile', requirePortalRoles('ADMIN'), async (req: PortalAuthRequest, res: Response) => {
    try {
      const result = await dataSyncService.reconcileAllModules('ADMIN_TRIGGERED');
      await createAuditLog({
        user: req.authUser?.username || 'admin',
        role: req.authUser?.role || 'ADMIN',
        action: 'DATA_SYNC_RECONCILE',
        target: 'Toàn bộ CSDL hệ thống',
        details: `Đối soát đồng bộ ${result.studentsChecked} sinh viên và ${result.subjectsChecked} môn học; tự động cập nhật ${result.totalRepaired} bản ghi lệch`,
        status: 'SUCCESS',
        ip: getReqIp(req),
      });
      return res.json({
        success: true,
        message: `Đã đồng bộ toàn bộ cơ sở dữ liệu (${result.totalRepaired} bản ghi được cập nhật).`,
        data: result,
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });

  app.post('/api/auth/login', async (req: Request, res: Response) => {
    try {
      const { username, password } = req.body;
      if (!username || !password) {
        return res.status(400).json({ success: false, message: 'Vui lòng nhập tên đăng nhập/mđã sinh viên và mật khẩu' });
      }
      const key = username.trim().toLowerCase();
      const user = await getUserByUsername(key);
      if (!user) {
        return res.status(401).json({ success: false, message: 'Tên đăng nhập hoặc mã số sinh viên không tồn tại trên hệ thống PostgreSQL. Vui lòng kiểm tra lại!' });
      }
      if (user.status === 'LOCKED') {
        return res.status(403).json({
          success: false,
          message: 'Tài khoản này đã bị KHÓA! Do nhập sai thông tin quá 5 lần hoặc bị Quản trị viên khóa. Chỉ có Quản trị viên (Admin) mới có quyền mở khóa tài khoản này.',
        });
      }
      // SEC-01: Chỉ cho phép đăng nhập bằng bcrypt hash hợp lệ (fail-closed, không fallback plaintext)
      const isPasswordCorrect =
        typeof user.password === 'string' &&
        isBcryptHash(user.password) &&
        (await verifyPassword(String(password).trim(), user.password));
      if (!isPasswordCorrect) {
        failedLoginAttempts[key] = (failedLoginAttempts[key] || 0) + 1;
        const count = failedLoginAttempts[key];
        await createAuditLog({
          user: key,
          role: 'GUEST',
          action: 'LOGIN',
          target: 'Cổng xác thực',
          details: `Đăng nhập thất bại: Mật khẩu không chính xác (Lần ${count}/5)`,
          status: 'FAILED',
          ip: getReqIp(req),
        });
        if (count >= 5) {
          await updateUser(user.id, { status: 'LOCKED' });
          await createAuditLog({
            user: user.username,
            role: user.role,
            action: 'LOGIN',
            target: 'Tài khoản người dùng',
            details: `Tài khoản [${user.username}] đã bị khóa do nhập sai thông tin quá 5 lần`,
            status: 'WARNING',
            ip: getReqIp(req),
          });
          return res.status(403).json({
            success: false,
            message: `Tài khoản [${user.username}] đã bị KHÓA do nhập sai thông tin quá 5 lần! Chỉ có Quản trị viên (Admin) mới có thể mở khóa tài khoản này.`,
          });
        }
        return res.status(401).json({
          success: false,
          message: `Thông tin đăng nhập không chính xác! Cảnh báo: Bạn đã nhập sai ${count}/5 lần. Còn ${5 - count} lần thử trước khi tài khoản bị khóa.`,
        });
      }
      failedLoginAttempts[key] = 0;

      await createAuditLog({
        user: user.username,
        role: user.role,
        actorUserId: user.id,
        action: 'LOGIN',
        target: 'Hệ thống Quản trị & Đào tạo',
        details: `Đăng nhập thành công vào hệ thống với vai trò ${user.role} (${user.fullName})`,
        status: 'SUCCESS',
        ip: getReqIp(req),
      });
      res.locals.audited = true;
      const signedToken = issueSignedPortalToken(user);
      const csrfToken = setSessionCookies(req, res, signedToken);
      return res.json({
        success: true,
        message: 'Đăng nhập thành công',
        accessToken: signedToken,
        csrfToken,
        user: sanitizeUserResponse(user),
      });
    } catch (error: any) {
      console.error('Login error:', redactSensitiveText(error));
      return sendServerError(res, error, 'Lỗi xử lý đăng nhập');
    }
  });
  app.post('/api/auth/logout', async (req: PortalAuthRequest, res: Response) => {
    try {
      const actor = await resolveAuthUser(req);
      if (actor) {
        await createAuditLog({
          user: actor.username,
          role: actor.role,
          actorUserId: actor.id,
          action: 'LOGOUT',
          target: 'Cổng xác thực',
          details: `Người dùng [${actor.username}] đã đăng xuất khỏi hệ thống`,
          status: 'SUCCESS',
          ip: getReqIp(req),
        });
      }
      res.locals.audited = true;
      clearSessionCookies(req, res);
      return res.json({ success: true, message: 'Đã đăng xuất thành công.' });
    } catch {
      clearSessionCookies(req, res);
      return res.json({ success: true, message: 'Đã đăng xuất thành công.' });
    }
  });
  app.post('/api/auth/register', async (req: Request, res: Response) => {
    try {
      const fieldCheck = rejectForbiddenCredentialFields(req.body);
      if (!fieldCheck.valid) {
        return res.status(400).json({ success: false, message: fieldCheck.message });
      }
      const { username, fullName, email, password, studentCode, faculty } = req.body;
      // Public self-registration ALWAYS assigns least-privilege STUDENT role (privileged roles require ADMIN via POST /api/users)
      const assignedRole = 'STUDENT' as const;
      if (
        !username?.trim() ||
        !fullName?.trim() ||
        !email?.trim() ||
        !password?.trim() ||
        !faculty?.trim()
      ) {
        return res.status(400).json({
          success: false,
          message: 'Bắt buộc điền đầy đủ tất cả các ô thông tin, không được bỏ trống bất kỳ ô nào!',
        });
      }
      const policy = validatePasswordPolicy(password);
      if (!policy.valid) {
        return res.status(400).json({
          success: false,
          message: policy.message,
        });
      }
      const existing = await getUserByUsername(username.trim());
      if (existing) {
        return res.status(400).json({ success: false, message: 'Tên đăng nhập / Mã SV này đã tồn tại trên hệ thống PostgreSQL' });
      }
      const rawPass = password.trim();
      const newUser = {
        id: `u-${Date.now()}`,
        username: username.trim(),
        fullName: fullName.trim(),
        role: assignedRole,
        email: email.trim() || `${username}@tdnu.edu.vn`,
        password: hashPassword(rawPass),
        studentCode: (studentCode || username).trim(),
        faculty: faculty ? normalizeFacultyName(faculty) : '',
        status: 'ACTIVE' as const,
        createdAt: new Date().toISOString().split('T')[0],
        permissions: {
          canManageUsers: false,
          canManageStudents: false,
          canEditGrades: false,
          canImportExcel: false,
          canEvaluateTraining: false,
          canApproveRetakes: false,
          canManageSchedule: false,
        },
      };
      const created = await createUser(newUser);
      await createAuditLog({
        user: created.username,
        role: created.role,
        actorUserId: created.id,
        action: 'REGISTER',
        target: `User: ${created.username}`,
        details: `Đăng ký mới tài khoản sinh viên [${created.username}] (${created.fullName})`,
        status: 'SUCCESS',
        ip: getReqIp(req),
      });
      res.locals.audited = true;
      return res.status(201).json({
        success: true,
        message: 'Đăng ký tài khoản sinh viên thành công! Bạn có thể đăng nhập ngay.',
        user: sanitizeUserResponse(created),
      });
    } catch (error: any) {
      console.error('Register error:', redactSensitiveText(error));
      return sendServerError(res, error, 'Lỗi đăng ký tài khoản');
    }
  });
  app.get('/api/auth/me', requirePortalAuth, async (req: PortalAuthRequest, res: Response) => {
    try {
      const fresh = await getUserById(req.authUser!.id);
      if (!fresh) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản hiện tại' });
      }
      return res.json({ success: true, data: sanitizeUserResponse(fresh) });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.get('/api/users', requirePortalRoles('ADMIN'), async (_req: Request, res: Response) => {
    try {
      const userList = await getAllUsers();
      const sanitized = sanitizeUserListResponse(userList);
      return res.json({ success: true, data: sanitized, total: sanitized.length });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.post('/api/users/:id/reset-password', requirePortalRoles('ADMIN'), async (req: PortalAuthRequest, res: Response) => {
    try {
      const fieldCheck = rejectForbiddenCredentialFields(req.body);
      if (!fieldCheck.valid) {
        return res.status(400).json({ success: false, message: fieldCheck.message });
      }
      const { id } = req.params;
      const existingUser = await getUserById(id);
      if (!existingUser) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy người dùng' });
      }
      const requestedPassword =
        typeof req.body?.newPassword === 'string' && req.body.newPassword.trim() !== ''
          ? req.body.newPassword.trim()
          : typeof req.body?.password === 'string' && req.body.password.trim() !== ''
            ? req.body.password.trim()
            : '';

      let temporaryPassword: string | undefined;
      let nextPassword: string;
      if (requestedPassword) {
        const policy = validatePasswordPolicy(requestedPassword);
        if (!policy.valid) {
          return res.status(400).json({ success: false, message: policy.message });
        }
        nextPassword = requestedPassword;
      } else {
        temporaryPassword = generateSecurePassword(12);
        nextPassword = temporaryPassword;
      }

      const updated = await updateUser(id, {
        password: hashPassword(nextPassword),
      });
      failedLoginAttempts[existingUser.username.toLowerCase()] = 0;

      await createAuditLog({
        user: req.authUser?.username || 'admin',
        role: req.authUser?.role || 'ADMIN',
        actorUserId: req.authUser?.id,
        action: 'RESET_PASSWORD',
        target: `User: ${existingUser.username}`,
        details: `Quản trị viên đã đặt lại mật khẩu cho tài khoản [${existingUser.username}]`,
        status: 'SUCCESS',
        ip: getReqIp(req),
      });
      res.locals.audited = true;
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Pragma', 'no-cache');
      return res.json({
        success: true,
        message: temporaryPassword
          ? `Đã tạo mật khẩu tạm một lần cho tài khoản [${existingUser.username}].`
          : `Đã đặt lại mật khẩu mới cho tài khoản [${existingUser.username}].`,
        data: sanitizeUserResponse(updated),
        ...(temporaryPassword ? { temporaryPassword, oneTimeDisplay: true } : {}),
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.post('/api/users', requirePortalRoles('ADMIN'), async (req: PortalAuthRequest, res: Response) => {
    try {
      const fieldCheck = rejectForbiddenCredentialFields(req.body);
      if (!fieldCheck.valid) {
        return res.status(400).json({ success: false, message: fieldCheck.message });
      }
      const { username, fullName, role, email, password, studentCode, faculty, permissions } = req.body;
      if (!username || !fullName || !role) {
        return res.status(400).json({ success: false, message: 'Thiếu thông tin người dùng bắt buộc' });
      }
      const existing = await getUserByUsername(username.trim());
      if (existing) {
        return res.status(400).json({ success: false, message: 'Tên đăng nhập đã tồn tại trong CSDL PostgreSQL' });
      }

      let rawPassword: string;
      let generatedTemporaryPassword: string | undefined;
      if (typeof password === 'string' && password.trim() !== '') {
        const policy = validatePasswordPolicy(password);
        if (!policy.valid) {
          return res.status(400).json({ success: false, message: policy.message });
        }
        rawPassword = password.trim();
      } else {
        generatedTemporaryPassword = generateSecurePassword(12);
        rawPassword = generatedTemporaryPassword;
      }

      const newUser = {
        id: `u-${Date.now()}`,
        username: username.trim(),
        fullName: fullName.trim(),
        role,
        email: email || `${username}@tdnu.edu.vn`,
        password: hashPassword(rawPassword),
        studentCode: role === 'STUDENT' ? (studentCode || username).trim() : undefined,
        faculty: faculty || 'Bộ môn Đào tạo',
        status: 'ACTIVE' as const,
        createdAt: new Date().toISOString().split('T')[0],
        permissions: permissions || {
          canManageUsers: role === 'ADMIN',
          canManageStudents: role === 'ADMIN' || role === 'LECTURER',
          canEditGrades: role === 'ADMIN' || role === 'LECTURER',
          canImportExcel: role === 'ADMIN' || role === 'LECTURER',
          canEvaluateTraining: role === 'ADMIN' || role === 'LECTURER',
          canApproveRetakes: role === 'ADMIN',
          canManageSchedule: role === 'ADMIN' || role === 'LECTURER',
        },
      };
      const created = await createUser(newUser);
      await createAuditLog({
        user: req.authUser?.username || 'admin',
        role: req.authUser?.role || 'ADMIN',
        actorUserId: req.authUser?.id,
        action: 'CREATE_USER',
        target: `User: ${created.username}`,
        details: `Tạo tài khoản mới [${created.username}] - Vai trò ${created.role} (${created.fullName})`,
        status: 'SUCCESS',
        ip: getReqIp(req),
      });
      res.locals.audited = true;
      if (generatedTemporaryPassword) {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Pragma', 'no-cache');
      }
      return res.status(201).json({
        success: true,
        message: 'Đã tạo tài khoản và cấp quyền thành công trong PostgreSQL',
        data: sanitizeUserResponse(created),
        ...(generatedTemporaryPassword ? { temporaryPassword: generatedTemporaryPassword, oneTimeDisplay: true } : {}),
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.put('/api/users/:id', requirePortalAuth, async (req: PortalAuthRequest, res: Response) => {
    try {
      const fieldCheck = rejectForbiddenCredentialFields(req.body);
      if (!fieldCheck.valid) {
        return res.status(400).json({ success: false, message: fieldCheck.message });
      }
      const { id } = req.params;
      const authUser = req.authUser;
      const isSelf = authUser?.id === id;
      if (!authUser || (authUser.role !== 'ADMIN' && !isSelf)) {
        return res.status(403).json({ success: false, message: 'Bạn không có quyền chỉnh sửa tài khoản này.' });
      }
      const { username, fullName, email, currentPassword, password, faculty, studentCode, role, status, permissions, avatar } = req.body;
      if (authUser.role !== 'ADMIN' && (role !== undefined || status !== undefined || permissions !== undefined)) {
        return res.status(403).json({ success: false, message: 'Chỉ Quản trị viên mới có quyền thay đổi vai trò hoặc trạng thái.' });
      }
      const existingUser = await getUserById(id);
      if (!existingUser) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy người dùng' });
      }
      if (username && username.trim().toLowerCase() !== existingUser.username.toLowerCase()) {
        const checkDupl = await getUserByUsername(username.trim());
        if (checkDupl && checkDupl.id !== id) {
          return res.status(400).json({ success: false, message: 'Tên đăng nhập đã được sử dụng bởi tài khoản khác' });
        }
      }
      const updateData: any = {};
      if (username !== undefined) updateData.username = username.trim();
      if (fullName !== undefined) updateData.fullName = fullName.trim();
      if (email !== undefined) updateData.email = email.trim();
      let passwordChanged = false;
      if (password !== undefined && String(password).trim() !== '') {
        const policy = validatePasswordPolicy(String(password));
        if (!policy.valid) {
          return res.status(400).json({
            success: false,
            message: policy.message,
          });
        }
        // SEC-07: Self password change ALWAYS requires verifying currentPassword via bcrypt (no bypass)
        if (isSelf) {
          if (typeof currentPassword !== 'string' || !currentPassword.trim()) {
            return res.status(400).json({
              success: false,
              message: 'Vui lòng nhập mật khẩu hiện tại để xác thực trước khi đổi mật khẩu.',
            });
          }
          const isCurrentValid = await verifyPassword(currentPassword.trim(), existingUser.password);
          if (!isCurrentValid) {
            return res.status(400).json({
              success: false,
              message: 'Mật khẩu cũ không chính xác. Vui lòng kiểm tra lại!',
            });
          }
        }
        updateData.password = hashPassword(String(password).trim());
        passwordChanged = true;
      }
      if (faculty !== undefined) updateData.faculty = faculty.trim();
      if (studentCode !== undefined) updateData.studentCode = studentCode.trim();
      if (role !== undefined) updateData.role = role;
      if (status !== undefined) {
        updateData.status = status;
        if (status === 'ACTIVE') {
          failedLoginAttempts[existingUser.username.toLowerCase()] = 0;
        }
      }
      if (permissions !== undefined) {
        updateData.permissions = { ...((existingUser.permissions as any) || {}), ...permissions };
      }
      if (avatar !== undefined) updateData.avatar = avatar;
      const updated = await updateUser(id, updateData);
      if (passwordChanged) {
        await createAuditLog({
          user: authUser.username,
          role: authUser.role,
          actorUserId: authUser.id,
          action: isSelf ? 'CHANGE_PASSWORD' : 'ADMIN_RESET_PASSWORD',
          target: `User: ${existingUser.username}`,
          details: isSelf
            ? `Người dùng [${existingUser.username}] đã đổi mật khẩu cá nhân`
            : `Quản trị viên [${authUser.username}] đã cập nhật mật khẩu cho tài khoản [${existingUser.username}]`,
          status: 'SUCCESS',
          ip: getReqIp(req),
        });
        res.locals.audited = true;
      }
      if (updated) {
        await dataSyncService.syncUserPersonalInfo(
          updated,
          existingUser,
          {
            username: updateData.username,
            fullName: updateData.fullName,
            email: updateData.email,
            faculty: updateData.faculty,
            avatar: updateData.avatar,
            studentCode: updateData.studentCode,
            role: updateData.role,
            status: updateData.status,
          },
          { actor: authUser.username }
        );
      }
      return res.json({
        success: true,
        message: `Đã cập nhật và đồng bộ thông tin tài khoản [${updated?.username}] trên toàn hệ thống!`,
        data: sanitizeUserResponse(updated),
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.put('/api/users/:id/role', requirePortalRoles('ADMIN'), async (req: PortalAuthRequest, res: Response) => {
    try {
      const fieldCheck = rejectForbiddenCredentialFields(req.body);
      if (!fieldCheck.valid) {
        return res.status(400).json({ success: false, message: fieldCheck.message });
      }
      const { id } = req.params;
      const { role, permissions } = req.body;
      const existingUser = await getUserById(id);
      if (!existingUser) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy người dùng' });
      }
      const updateData: any = {};
      if (role) updateData.role = role;
      if (permissions) {
        updateData.permissions = { ...((existingUser.permissions as any) || {}), ...permissions };
      }
      const updated = await updateUser(id, updateData);
      await createAuditLog({
        user: req.authUser?.username || 'admin',
        role: req.authUser?.role || 'ADMIN',
        actorUserId: req.authUser?.id,
        action: 'RBAC',
        target: `User: ${existingUser.username}`,
        details: `Thay đổi vai trò người dùng [${existingUser.username}] từ ${existingUser.role} sang ${updated?.role}`,
        status: 'SUCCESS',
        ip: getReqIp(req),
      });
      res.locals.audited = true;
      return res.json({
        success: true,
        message: `Đã cập nhật role thành ${updated?.role} và phân quyền`,
        data: sanitizeUserResponse(updated),
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.put('/api/users/:id/permissions', requirePortalRoles('ADMIN'), async (req: PortalAuthRequest, res: Response) => {
    try {
      const fieldCheck = rejectForbiddenCredentialFields(req.body);
      if (!fieldCheck.valid) {
        return res.status(400).json({ success: false, message: fieldCheck.message });
      }
      const { id } = req.params;
      const { permissions } = req.body;
      const existingUser = await getUserById(id);
      if (!existingUser) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy người dùng' });
      }
      const updated = await updateUser(id, {
        permissions: { ...((existingUser.permissions as any) || {}), ...permissions },
      });
      return res.json({
        success: true,
        message: 'Đã cập nhật chi tiết phân quyền người dùng',
        data: sanitizeUserResponse(updated),
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.put('/api/users/:id/status', requirePortalRoles('ADMIN'), async (req: PortalAuthRequest, res: Response) => {
    try {
      const fieldCheck = rejectForbiddenCredentialFields(req.body);
      if (!fieldCheck.valid) {
        return res.status(400).json({ success: false, message: fieldCheck.message });
      }
      const { id } = req.params;
      const { status } = req.body;
      const existingUser = await getUserById(id);
      if (!existingUser) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy người dùng' });
      }
      const newStatus = status || 'ACTIVE';
      const updated = await updateUser(id, { status: newStatus });
      if (newStatus === 'ACTIVE') {
        failedLoginAttempts[existingUser.username.toLowerCase()] = 0;
      }
      return res.json({
        success: true,
        message: `Trạng thái tài khoản đã chuyển sang: ${updated?.status}`,
        data: sanitizeUserResponse(updated),
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.delete('/api/users/:id', requirePortalRoles('ADMIN'), async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const targetUser = await getUserById(id);
      await deleteUser(id);
      await createAuditLog({
        user: 'admin',
        role: 'ADMIN',
        action: 'DELETE_USER',
        target: `User ID: ${targetUser ? targetUser.username : id}`,
        details: `Xóa tài khoản người dùng [${targetUser ? targetUser.username : id}] khỏi hệ thống`,
        status: 'SUCCESS',
        ip: (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1',
      });
      return res.json({ success: true, message: 'Đã xóa tài khoản thành công khỏi CSDL PostgreSQL' });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.get('/api/students', requirePortalAuth, async (req: PortalAuthRequest, res: Response) => {
    try {
      const { search, khoa, lop } = req.query;
      let list = await getAllSinhVien(search as string, khoa as string, lop as string);
      if (req.authUser?.role === 'STUDENT') {
        const ownCode = (req.authUser.studentCode || req.authUser.username || '').toLowerCase();
        list = list.filter((s) => s.maSV.toLowerCase() === ownCode);
      }
      return res.json({ success: true, data: list, total: list.length });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.get('/api/students/profile', requirePortalAuth, async (req: PortalAuthRequest, res: Response) => {
    try {
      const maSV = req.query.maSV as string;
      if (!maSV) {
        return res.status(400).json({ success: false, message: 'Thiếu maSV' });
      }
      const actor = req.authUser!;
      if (actor.role === 'STUDENT') {
        const ownCode = (actor.studentCode || actor.username || '').toLowerCase();
        if (maSV.toLowerCase() !== ownCode) {
          return res.status(403).json({ success: false, message: 'Bạn chỉ được phép xem hồ sơ của chính mình.' });
        }
      } else if (actor.role !== 'ADMIN' && !hasPortalPermission(actor, 'canManageStudents')) {
        return res.status(403).json({ success: false, message: 'Bạn không có quyền truy cập hồ sơ sinh viên.' });
      }
      const student = await getSinhVienByMaSV(maSV);
      if (!student) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy sinh viên trong PostgreSQL' });
      }
      return res.json({ success: true, data: student });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.post('/api/students', requirePortalPermission('canManageStudents'), async (req: Request, res: Response) => {
    try {
      const newStudent: SinhVien = req.body;
      if (!newStudent.maSV || !newStudent.hoTen) {
        return res.status(400).json({ success: false, message: 'MaSV và HoTen là bắt buộc' });
      }
      newStudent.maSV = newStudent.maSV.trim();
      newStudent.hoTen = newStudent.hoTen.trim();
      newStudent.lop = normalizeClassName(newStudent.lop);
      newStudent.khoa = normalizeFacultyName(newStudent.khoa, newStudent.lop);
      const existing = await getSinhVienByMaSV(newStudent.maSV);
      if (existing) {
        return res.status(400).json({ success: false, message: 'Mã sinh viên đã tồn tại' });
      }
      const created = await createSinhVien(newStudent);
      const actor = (req as PortalAuthRequest).authUser;
      await createAuditLog({
        user: actor?.username || 'admin',
        role: actor?.role || 'ADMIN',
        actorUserId: actor?.id,
        action: 'CREATE_STUDENT',
        target: `Sinh viên: ${created.maSV}`,
        details: `Thêm mới hồ sơ sinh viên ${created.hoTen} (${created.maSV}) - Lớp ${created.lop}`,
        status: 'SUCCESS',
        ip: getReqIp(req),
      });
      res.locals.audited = true;
      return res.status(201).json({ success: true, message: 'Thêm hồ sơ sinh viên thành công vào PostgreSQL', data: created });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.put('/api/students/:maSV', requirePortalAuth, async (req: PortalAuthRequest, res: Response) => {
    try {
      const { maSV } = req.params;
      const authUser = req.authUser;
      const ownCode = (authUser?.studentCode || authUser?.username || '').toLowerCase();
      const canManage = authUser?.role === 'ADMIN' || (authUser?.role === 'LECTURER' && authUser?.permissions?.canManageStudents !== false);
      const isSelfStudent = authUser?.role === 'STUDENT' && ownCode === maSV.toLowerCase();
      if (!canManage && !isSelfStudent) {
        return res.status(403).json({ success: false, message: 'Bạn không có quyền cập nhật hồ sơ sinh viên này.' });
      }
      const existing = await getSinhVienByMaSV(maSV);
      if (!existing) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy sinh viên' });
      }
      const updateData = { ...req.body };
      delete updateData.maSV;
      if (isSelfStudent && !canManage) {
        delete updateData.lop;
        delete updateData.lopId;
        delete updateData.khoa;
        delete updateData.trangThai;
      }
      if (updateData.hoTen !== undefined) {
        updateData.hoTen = String(updateData.hoTen).trim();
      }
      if (updateData.email !== undefined) {
        updateData.email = String(updateData.email).trim();
      }
      if (updateData.lop) {
        updateData.lop = normalizeClassName(updateData.lop);
      }
      if (updateData.khoa || updateData.lop) {
        updateData.khoa = normalizeFacultyName(updateData.khoa, updateData.lop);
      }
      const updated = await updateSinhVien(maSV, updateData);
      await dataSyncService.syncStudentPersonalInfo(
        maSV,
        {
          hoTen: updateData.hoTen,
          lop: updateData.lop,
          lopId: updateData.lopId,
          khoa: updateData.khoa,
          email: updateData.email,
          soDienThoai: updateData.soDienThoai,
          diaChi: updateData.diaChi,
          avatar: updateData.avatar,
          ngaySinh: updateData.ngaySinh,
          gioiTinh: updateData.gioiTinh,
          trangThai: updateData.trangThai,
        },
        { actor: authUser?.username, sourceModule: 'PROFILE' }
      );
      return res.json({ success: true, message: 'Cập nhật và đồng bộ thông tin sinh viên thành công', data: updated });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.delete('/api/students/:maSV', requirePortalRoles('ADMIN'), async (req: PortalAuthRequest, res: Response) => {
    try {
      const { maSV } = req.params;
      await dataSyncService.syncStudentDeletion(maSV, {
        actor: req.authUser?.username || 'admin',
        cleanupExpansion: cleanupStudentExpansionData,
      });
      await createAuditLog({
        user: req.authUser?.username || 'admin',
        role: 'ADMIN',
        action: 'DELETE_STUDENT',
        target: `Sinh viên: ${maSV}`,
        details: `Xóa hồ sơ sinh viên mã ${maSV} và toàn bộ dữ liệu liên kết khỏi CSDL`,
        status: 'SUCCESS',
        ip: (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1',
      });
      return res.json({ success: true, message: 'Xóa sinh viên thành công khỏi PostgreSQL' });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.post('/api/students/import', requirePortalPermission('canManageStudents'), async (req: Request, res: Response) => {
    try {
      const { students } = req.body;
      if (!Array.isArray(students) || students.length === 0) {
        return res.status(400).json({ success: false, message: 'Dữ liệu danh sách sinh viên từ Excel không hợp lệ' });
      }
      let importedCount = 0;
      let newUsersCreated = 0;
      for (const st of students) {
        if (st.maSV && st.hoTen) {
          const normLop = normalizeClassName(st.lop);
          const normKhoa = normalizeFacultyName(st.khoa, normLop);
          const studentObj = {
            maSV: st.maSV.trim(),
            hoTen: st.hoTen.trim(),
            ngaySinh: st.ngaySinh || '2007-01-01',
            gioiTinh: st.gioiTinh || 'Nam',
            lop: normLop,
            khoa: normKhoa,
            soDienThoai: st.soDienThoai || '0900000000',
            email: st.email || `${st.maSV.trim().toLowerCase()}@tdnu.edu.vn`,
            diaChi: st.diaChi || 'TP. Hồ Chí Minh',
            ngayNhapHoc: st.ngayNhapHoc || '2025-09-05',
            trangThai: st.trangThai || 'Đang học',
            hoSoFile: st.hoSoFile || null,
            hoSoFileName: st.hoSoFileName || null,
            hoSoFiles: st.hoSoFiles || null,
          };
          await upsertSinhVien(studentObj);
          importedCount++;
          const existingUser = await getUserByUsername(st.maSV.trim());
          if (!existingUser) {
            await createUser({
              id: `u-${st.maSV.trim().toLowerCase()}`,
              username: st.maSV.trim(),
              fullName: st.hoTen.trim(),
              email: st.email || `${st.maSV.trim().toLowerCase()}@tdnu.edu.vn`,
              password: hashPassword(generateSecurePassword(12)),
              studentCode: st.maSV.trim(),
              faculty: normKhoa,
              role: 'STUDENT',
              status: 'ACTIVE',
              createdAt: new Date().toISOString().split('T')[0],
              permissions: { canImportExcel: false },
            });
            newUsersCreated++;
          } else {
            await updateUser(existingUser.id, {
              fullName: st.hoTen.trim(),
              email: st.email || existingUser.email,
              faculty: normKhoa,
            });
          }
          await dataSyncService.syncStudentPersonalInfo(
            studentObj.maSV,
            {
              hoTen: studentObj.hoTen,
              lop: studentObj.lop,
              khoa: studentObj.khoa,
              email: studentObj.email,
              soDienThoai: studentObj.soDienThoai,
              diaChi: studentObj.diaChi,
            },
            { actor: (req as PortalAuthRequest).authUser?.username, sourceModule: 'IMPORT', skipUserSync: true }
          );
        }
      }
      await createAuditLog({
        user: 'admin',
        role: 'ADMIN',
        action: 'IMPORT',
        target: 'Hồ sơ Sinh viên',
        details: `Import thành công ${importedCount} sinh viên từ file Excel, đồng bộ ${newUsersCreated} tài khoản người dùng`,
        status: 'SUCCESS',
        ip: (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1',
      });
      return res.json({
        success: true,
        message: `Đã import thành công ${importedCount} hồ sơ sinh viên vào PostgreSQL và đồng bộ ${newUsersCreated} tài khoản người dùng!`,
        importedCount,
        newUsersCreated,
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.get('/api/storage/status', requirePortalAuth, (req: Request, res: Response) => {
    return res.json({
      success: true,
      data: getStorageStatus(),
    });
  });
  app.post('/api/students/upload-avatar', requirePortalAuth, async (req: PortalAuthRequest, res: Response) => {
    try {
      const { maSV, fileData } = req.body;
      if (!fileData) {
        return res.status(400).json({ success: false, message: 'Dữ liệu ảnh không được để trống' });
      }
      if (maSV) {
        const authUser = req.authUser;
        const ownCode = (authUser?.studentCode || authUser?.username || '').toLowerCase();
        const canManage =
          authUser?.role === 'ADMIN' ||
          (authUser?.role === 'LECTURER' && authUser?.permissions?.canManageStudents !== false);
        const isSelfStudent = authUser?.role === 'STUDENT' && ownCode === String(maSV).trim().toLowerCase();
        if (!canManage && !isSelfStudent) {
          return res.status(403).json({ success: false, message: 'Bạn không có quyền cập nhật ảnh đại diện cho sinh viên này.' });
        }
      }

      const uploadResult = await uploadToCloudStorage(fileData, {
        folder: 'qlsv_students/avatars',
        publicId: `avatar_${maSV || 'temp'}_${Date.now()}`,
        resourceType: 'image',
        tags: ['avatar', maSV || 'student'],
      });

      if (maSV) {
        const student = await getSinhVienByMaSV(maSV);
        if (student) {
          await updateSinhVien(maSV, { avatar: uploadResult.url });
        }
        await dataSyncService.syncStudentPersonalInfo(
          maSV,
          { avatar: uploadResult.url },
          { actor: req.authUser?.username, sourceModule: 'AVATAR' }
        );
      }

      return res.json({
        success: true,
        message: `Tải ảnh đại diện lên ${uploadResult.provider === 'cloudinary' ? 'Cloudinary Storage' : 'Hệ thống'} thành công`,
        avatarUrl: uploadResult.url,
        provider: uploadResult.provider,
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.post('/api/students/upload-hoso', requirePortalAuth, async (req: PortalAuthRequest, res: Response) => {
    try {
      const { maSV, fileName, fileData } = req.body;
      if (maSV) {
        const authUser = req.authUser;
        const ownCode = (authUser?.studentCode || authUser?.username || '').toLowerCase();
        const canManage =
          authUser?.role === 'ADMIN' ||
          (authUser?.role === 'LECTURER' && authUser?.permissions?.canManageStudents !== false);
        const isSelfStudent = authUser?.role === 'STUDENT' && ownCode === String(maSV).trim().toLowerCase();
        if (!canManage && !isSelfStudent) {
          return res.status(403).json({ success: false, message: 'Bạn không có quyền tải hồ sơ cho sinh viên này.' });
        }
      }
      let finalFileUrl = fileData || `https://s3.ap-southeast-1.amazonaws.com/huce-student-files/hoso_${maSV}_${Date.now()}.pdf`;
      let uploadProvider = 'local';

      if (fileData) {
        const uploadResult = await uploadToCloudStorage(fileData, {
          folder: `qlsv_students/hoso/${maSV || 'general'}`,
          publicId: `hoso_${maSV || 'doc'}_${Date.now()}`,
          resourceType: 'auto',
          tags: ['hoso', maSV || 'student'],
        });
        finalFileUrl = uploadResult.url;
        uploadProvider = uploadResult.provider;
      }

      if (maSV) {
        const student = await getSinhVienByMaSV(maSV);
        if (student) {
          await updateSinhVien(maSV, {
            hoSoFile: finalFileUrl,
            hoSoFileName: fileName || `HoSo_${maSV}_Scan.pdf`,
          });
        }
      }
      return res.json({
        success: true,
        message: `Upload hồ sơ lên ${uploadProvider === 'cloudinary' ? 'Cloudinary Cloud Storage' : 'Cloud Storage'} thành công và lưu vào PostgreSQL`,
        fileUrl: finalFileUrl,
        fileName: fileName || `HoSo_${maSV}_Scan.pdf`,
        provider: uploadProvider,
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.get('/api/grades', requirePortalAuth, async (req: PortalAuthRequest, res: Response) => {
    try {
      const { maSV, hocKy, namHoc } = req.query;
      const targetMaSV =
        req.authUser?.role === 'STUDENT'
          ? (req.authUser.studentCode || req.authUser.username)
          : (maSV as string);
      const list = await getAllDiem(targetMaSV, hocKy as string, namHoc as string);
      return res.json({ success: true, data: list });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.post('/api/grades', requirePortalPermission('canEditGrades'), async (req: Request, res: Response) => {
    try {
      const newGrade: Diem = req.body;
      const student = await getSinhVienByMaSV(newGrade.maSV);
      if (student) {
        newGrade.hoTenSV = student.hoTen;
      }
      const monHoc = await getMonHocByMaMH(newGrade.maMH);
      if (monHoc) {
        if (monHoc.hocKy) newGrade.hocKy = monHoc.hocKy;
        if (monHoc.namHoc) newGrade.namHoc = monHoc.namHoc;
        if (monHoc.tenMH) newGrade.tenMH = monHoc.tenMH;
        if (monHoc.soTinChi) newGrade.soTinChi = monHoc.soTinChi;
      }
      if (!newGrade.id) {
        newGrade.id = `d-${newGrade.maSV}-${newGrade.maMH}-${newGrade.hocKy || 'HK1'}-${newGrade.namHoc || '2025-2026'}`.replace(/\s+/g, '');
      }
      const saved = await upsertDiem(newGrade);
      await createAuditLog({
        user: req.body.nguoiNhap || 'admin',
        role: 'LECTURER',
        action: 'ĐIỂM SỐ',
        target: `Môn: ${newGrade.tenMH || newGrade.maMH}`,
        details: `Cập nhật điểm môn ${newGrade.tenMH || newGrade.maMH} (${newGrade.maMH}) cho sinh viên ${newGrade.maSV} - TK10: ${newGrade.diemTongKet10}`,
        status: 'SUCCESS',
        ip: (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1',
      });
      return res.json({ success: true, message: 'Cập nhật điểm thành công vào PostgreSQL', data: saved });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.delete('/api/grades/:id', requirePortalPermission('canEditGrades'), async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const deleted = await deleteDiem(id);
      if (deleted) {
        return res.json({ success: true, message: 'Đã xóa bản ghi điểm thành công' });
      }
      return res.status(404).json({ success: false, message: 'Không tìm thấy bản ghi điểm để xóa' });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.post('/api/grades/import', requirePortalPermission('canEditGrades'), async (req: Request, res: Response) => {
    try {
      const { grades } = req.body;
      if (!Array.isArray(grades) || grades.length === 0) {
        return res.status(400).json({ success: false, message: 'Dữ liệu Excel không hợp lệ' });
      }
      let importedCount = 0;
      for (const g of grades) {
        if (g.maSV && g.maMH) {
          const student = await getSinhVienByMaSV(g.maSV);
          const hoTenSV = student ? student.hoTen : g.hoTenSV || '';
          const monHoc = await getMonHocByMaMH(g.maMH);
          const hocKy = monHoc?.hocKy || g.hocKy || 'HK1';
          const namHoc = monHoc?.namHoc || g.namHoc || '2025-2026';
          const tenMH = monHoc?.tenMH || g.tenMH || 'Môn học';
          const soTinChi = monHoc?.soTinChi || Number(g.soTinChi || 3);

          const cc = Number(g.diemChuyenCan || 0);
          const gk = Number(g.diemGiuaKy || 0);
          const ck = Number(g.diemCuoiKy || 0);
          const tk10 = Math.round((cc * 0.1 + gk * 0.3 + ck * 0.6) * 10) / 10;
          let thang4 = 0;
          let chu = 'F';
          let trangThai: 'PASSED' | 'FAILED' = 'FAILED';
          if (tk10 >= 8.5) { thang4 = 4.0; chu = 'A'; trangThai = 'PASSED'; }
          else if (tk10 >= 8.0) { thang4 = 3.5; chu = 'B+'; trangThai = 'PASSED'; }
          else if (tk10 >= 7.0) { thang4 = 3.0; chu = 'B'; trangThai = 'PASSED'; }
          else if (tk10 >= 6.5) { thang4 = 2.5; chu = 'C+'; trangThai = 'PASSED'; }
          else if (tk10 >= 5.5) { thang4 = 2.0; chu = 'C'; trangThai = 'PASSED'; }
          else if (tk10 >= 5.0) { thang4 = 1.5; chu = 'D+'; trangThai = 'PASSED'; }
          else if (tk10 >= 4.0) { thang4 = 1.0; chu = 'D'; trangThai = 'PASSED'; }
          else { thang4 = 0.0; chu = 'F'; trangThai = 'FAILED'; }
          const item: Diem = {
            id: g.id || `d-${g.maSV}-${g.maMH}-${hocKy}-${namHoc}`.replace(/\s+/g, ''),
            maSV: g.maSV,
            hoTenSV,
            maMH: g.maMH,
            tenMH,
            soTinChi,
            hocKy,
            namHoc,
            diemChuyenCan: cc,
            diemGiuaKy: gk,
            diemCuoiKy: ck,
            diemTongKet10: tk10,
            diemThang4: thang4,
            diemChu: chu,
            trangThai,
          };
          await upsertDiem(item);
          importedCount++;
        }
      }
      await createAuditLog({
        user: 'admin',
        role: 'ADMIN',
        action: 'IMPORT',
        target: 'Bảng Điểm Sinh Viên',
        details: `Import thành công ${importedCount} đầu điểm sinh viên từ file Excel vào PostgreSQL`,
        status: 'SUCCESS',
        ip: (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1',
      });
      return res.json({
        success: true,
        message: `Đã import thành công ${importedCount} đầu điểm sinh viên theo học kỳ & năm học của môn học vào cơ sở dữ liệu`,
        importedCount,
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.get('/api/grades/gpa/:maSV', requirePortalAuth, async (req: PortalAuthRequest, res: Response) => {
    try {
      const { maSV } = req.params;
      if (req.authUser?.role === 'STUDENT') {
        const ownCode = (req.authUser.studentCode || req.authUser.username || '').toLowerCase();
        if (ownCode && ownCode !== maSV.toLowerCase()) {
          return res.status(403).json({ success: false, message: 'Bạn chỉ được phép xem GPA của chính mình.' });
        }
      }
      const student = await getSinhVienByMaSV(maSV);
      if (!student) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy sinh viên' });
      }
      const studentGrades = await getAllDiem(maSV);
      if (studentGrades.length === 0) {
        return res.json({
          success: true,
          data: {
            maSV,
            hoTen: student.hoTen,
            tongTinChiTichLuy: 0,
            diemTBTichLuyThang10: 0,
            diemTBTichLuyThang4: 0,
            xepLoaiHocLuc: 'Chưa có điểm',
            soMonNoTinChi: 0,
          },
        });
      }
      let totalCredits = 0;
      let totalWeighted10 = 0;
      let totalWeighted4 = 0;
      let failedCourses = 0;
      studentGrades.forEach((g: Diem) => {
        const tc = g.soTinChi || 3;
        totalCredits += tc;
        totalWeighted10 += g.diemTongKet10 * tc;
        totalWeighted4 += g.diemThang4 * tc;
        if (g.trangThai === 'FAILED') {
          failedCourses++;
        }
      });
      const gpa10 = Math.round((totalWeighted10 / totalCredits) * 100) / 100;
      const gpa4 = Math.round((totalWeighted4 / totalCredits) * 100) / 100;
      let ranking = 'Trung bình';
      if (totalCredits === 0) ranking = 'Chưa có điểm';
      else if (gpa4 >= 3.60) ranking = 'Xuất sắc';
      else if (gpa4 >= 3.20) ranking = 'Giỏi';
      else if (gpa4 >= 2.80) ranking = 'Khá';
      else if (gpa4 >= 2.00) ranking = 'Trung bình';
      else ranking = 'Yếu';
      return res.json({
        success: true,
        data: {
          maSV,
          hoTen: student.hoTen,
          lop: student.lop,
          tongTinChiTichLuy: totalCredits,
          diemTBTichLuyThang10: gpa10,
          diemTBTichLuyThang4: gpa4,
          xepLoaiHocLuc: ranking,
          soMonNoTinChi: failedCourses,
        },
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.get('/api/training', requirePortalAuth, async (req: PortalAuthRequest, res: Response) => {
    try {
      const { maSV, thang, nam } = req.query;
      const targetMaSV =
        req.authUser?.role === 'STUDENT'
          ? (req.authUser.studentCode || req.authUser.username)
          : (maSV as string);
      const list = await getAllRenLuyen(
        targetMaSV,
        thang ? Number(thang) : undefined,
        nam ? Number(nam) : undefined
      );
      return res.json({ success: true, data: list });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.put('/api/training/comment', requirePortalPermission('canEvaluateTraining'), async (req: Request, res: Response) => {
    try {
      const { id, maSV, thang, nam, namHoc, diemRL, nhanXet, nguoiDanhGia, diemMuc1, diemMuc2, diemMuc3, hocKy } = req.body;
      if (!maSV) {
        return res.status(400).json({ success: false, message: 'Mã sinh viên là bắt buộc' });
      }
      const m1 = Number(diemMuc1) || 0;
      const m2 = Number(diemMuc2) || 0;
      const m3 = Number(diemMuc3) || 0;
      const points = (m1 + m2 + m3 > 0) ? (m1 + m2 + m3) : Number(diemRL || 80);
      const finalPoints = Math.min(100, Math.max(0, points));
      
      // Xếp loại theo Điều 16 Quy chế 1519/QC-TĐN
      let xepLoai = 'Kém';
      if (finalPoints >= 90) xepLoai = 'Xuất sắc';
      else if (finalPoints >= 80) xepLoai = 'Tốt';
      else if (finalPoints >= 65) xepLoai = 'Khá';
      else if (finalPoints >= 50) xepLoai = 'Trung bình';
      else if (finalPoints >= 35) xepLoai = 'Yếu';
      else xepLoai = 'Kém';

      const student = await getSinhVienByMaSV(maSV);
      const recordId = id || `rl-${maSV}-${thang || 11}-${nam || 2026}`;
      const record: RenLuyen = {
        id: recordId,
        maSV,
        hoTenSV: student ? student.hoTen : 'Sinh viên',
        lop: student ? normalizeClassName(student.lop) : normalizeClassName(req.body.lop),
        thang: Number(thang || 11),
        nam: Number(nam || 2026),
        namHoc: namHoc || (Number(nam) >= 2026 ? '2026-2027' : `${nam}-${Number(nam)+1}`),
        diemRL: finalPoints,
        xepLoai,
        nhanXet: nhanXet || 'Giảng viên đã duyệt đánh giá.',
        nguoiDanhGia: nguoiDanhGia || 'Giảng viên Chủ nhiệm',
        ngayDanhGia: new Date().toISOString().split('T')[0],
        diemMuc1: m1 || undefined,
        diemMuc2: m2 || undefined,
        diemMuc3: m3 || undefined,
        hocKy: hocKy || 'HK1',
      };
      const saved = await upsertRenLuyen(record);
      return res.json({ success: true, message: 'Đã cập nhật nhận xét và điểm rèn luyện vào cơ sở dữ liệu', data: saved });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });

  // PUT /api/training/:id - Chỉnh sửa thông tin điểm rèn luyện cá nhân
  app.put('/api/training/:id', requirePortalPermission('canEvaluateTraining'), async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const data = req.body;
      const m1 = Number(data.diemMuc1) || 0;
      const m2 = Number(data.diemMuc2) || 0;
      const m3 = Number(data.diemMuc3) || 0;
      const points = (m1 + m2 + m3 > 0) ? (m1 + m2 + m3) : Number(data.diemRL ?? 80);
      const finalPoints = Math.min(100, Math.max(0, points));

      let xepLoai = 'Kém';
      if (finalPoints >= 90) xepLoai = 'Xuất sắc';
      else if (finalPoints >= 80) xepLoai = 'Tốt';
      else if (finalPoints >= 65) xepLoai = 'Khá';
      else if (finalPoints >= 50) xepLoai = 'Trung bình';
      else if (finalPoints >= 35) xepLoai = 'Yếu';
      else xepLoai = 'Kém';

      const student = data.maSV ? await getSinhVienByMaSV(data.maSV) : null;
      const updatedRecord: RenLuyen = {
        id,
        maSV: data.maSV,
        hoTenSV: student ? student.hoTen : (data.hoTenSV || 'Sinh viên'),
        lop: student ? normalizeClassName(student.lop) : normalizeClassName(data.lop),
        thang: Number(data.thang || 8),
        nam: Number(data.nam || 2026),
        namHoc: data.namHoc || '2026-2027',
        diemRL: finalPoints,
        xepLoai: data.xepLoai && data.xepLoai !== 'Tt' ? data.xepLoai : xepLoai,
        nhanXet: data.nhanXet || 'Đã cập nhật thông tin đánh giá.',
        nguoiDanhGia: data.nguoiDanhGia || 'Hội đồng Quản lý sinh viên',
        ngayDanhGia: data.ngayDanhGia || new Date().toISOString().split('T')[0],
        diemMuc1: m1 || undefined,
        diemMuc2: m2 || undefined,
        diemMuc3: m3 || undefined,
        hocKy: data.hocKy || 'HK1',
      };
      const saved = await upsertRenLuyen(updatedRecord);
      return res.json({ success: true, message: 'Đã cập nhật điểm rèn luyện cá nhân thành công', data: saved });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });

  // DELETE /api/training/:id - Xóa điểm rèn luyện của một cá nhân
  app.delete('/api/training/:id', requirePortalPermission('canEvaluateTraining'), async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      if (!id) {
        return res.status(400).json({ success: false, message: 'Thiếu ID bản ghi cần xóa' });
      }
      await deleteRenLuyen(id);
      return res.json({ success: true, message: 'Đã xóa bản ghi điểm rèn luyện thành công' });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });

  // DELETE /api/training/class - Xóa điểm rèn luyện của cả lớp (có thể lọc theo tháng, năm, học kỳ)
  app.delete('/api/training-class/delete', requirePortalPermission('canEvaluateTraining'), async (req: Request, res: Response) => {
    try {
      const { lop, thang, nam, hocKy } = req.query;
      if (!lop) {
        return res.status(400).json({ success: false, message: 'Vui lòng cung cấp mã lớp cần xóa' });
      }
      const count = await deleteClassRenLuyen(
        lop as string,
        thang ? Number(thang) : undefined,
        nam ? Number(nam) : undefined,
        hocKy as string
      );
      return res.json({
        success: true,
        message: `Đã xóa thành công ${count} bản ghi điểm rèn luyện của lớp ${lop}`,
        deletedCount: count,
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });

  app.post('/api/training/import', requirePortalPermission('canEvaluateTraining'), async (req: Request, res: Response) => {
    try {
      const { training } = req.body;
      if (!Array.isArray(training) || training.length === 0) {
        return res.status(400).json({ success: false, message: 'Dữ liệu điểm rèn luyện từ Excel không hợp lệ' });
      }
      let importedCount = 0;
      const skippedStudentCodes: string[] = [];

      for (const t of training) {
        const cleanMaSV = String(t?.maSV ?? '').trim();
        if (!cleanMaSV) continue;

        const student = await getSinhVienByMaSV(cleanMaSV);
        if (!student) {
          skippedStudentCodes.push(cleanMaSV);
          continue;
        }

        const m1 = Number(t.diemMuc1) || 0;
        const m2 = Number(t.diemMuc2) || 0;
        const m3 = Number(t.diemMuc3) || 0;
        const points = m1 + m2 + m3 > 0 ? m1 + m2 + m3 : Number(t.diemRL ?? 80);
        const finalPoints = Math.min(100, Math.max(0, Number.isFinite(points) ? points : 80));

        // Xếp loại chuẩn Điều 16 Quy chế 1519/QC-TĐN
        let xepLoai = 'Kém';
        if (finalPoints >= 90) xepLoai = 'Xuất sắc';
        else if (finalPoints >= 80) xepLoai = 'Tốt';
        else if (finalPoints >= 65) xepLoai = 'Khá';
        else if (finalPoints >= 50) xepLoai = 'Trung bình';
        else if (finalPoints >= 35) xepLoai = 'Yếu';
        else xepLoai = 'Kém';

        // Bóc tách tháng chuẩn xác (1..12)
        let thangVal = new Date().getMonth() + 1;
        if (t.thang !== undefined && t.thang !== null && t.thang !== '') {
          const matchMonth = String(t.thang).match(/(\d+)/);
          if (matchMonth) {
            const parsedM = parseInt(matchMonth[1], 10);
            if (parsedM >= 1 && parsedM <= 12) {
              thangVal = parsedM;
            }
          }
        }

        // Xử lý năm học và năm dương lịch
        let namHocVal = t.namHoc ? String(t.namHoc).trim() : '';
        const namStr = String(t.nam || '').trim();
        if (!namHocVal && namStr.includes('-')) {
          namHocVal = namStr;
        }

        const currentYear = new Date().getFullYear();
        let namVal = currentYear;
        if (namHocVal) {
          const startYearMatch = namHocVal.match(/(\d{4})/);
          const startYear = startYearMatch ? parseInt(startYearMatch[1], 10) : currentYear;
          namVal = thangVal >= 8 ? startYear : startYear + 1;
        } else if (!Number.isNaN(Number(namStr)) && Number(namStr) > 2000) {
          namVal = Number(namStr);
          namHocVal = thangVal >= 8 ? `${namVal}-${namVal + 1}` : `${namVal - 1}-${namVal}`;
        } else {
          namVal = currentYear;
          namHocVal = thangVal >= 8 ? `${namVal}-${namVal + 1}` : `${namVal - 1}-${namVal}`;
        }

        const canonicalMaSV = student.maSV.trim();
        const record: RenLuyen = {
          id: `rl-${canonicalMaSV}-${thangVal}-${namVal}`,
          maSV: canonicalMaSV,
          hoTenSV: student.hoTen,
          lop: normalizeClassName(student.lop),
          thang: thangVal,
          nam: namVal,
          namHoc: namHocVal,
          hocKy: (t.hocKy ? String(t.hocKy).trim() : '') || (thangVal >= 8 ? 'HK1' : 'HK2'),
          diemRL: finalPoints,
          diemMuc1: m1 || undefined,
          diemMuc2: m2 || undefined,
          diemMuc3: m3 || undefined,
          xepLoai,
          nhanXet: t.nhanXet ? String(t.nhanXet).trim() : 'Đã import từ file Excel.',
          nguoiDanhGia: t.nguoiDanhGia ? String(t.nguoiDanhGia).trim() : 'Hội đồng Quản lý sinh viên',
          ngayDanhGia: new Date().toISOString().split('T')[0],
        };
        await upsertRenLuyen(record);
        importedCount++;
      }

      if (importedCount === 0 && skippedStudentCodes.length > 0) {
        return res.status(400).json({
          success: false,
          message: `Không có bản ghi nào được lưu: ${skippedStudentCodes.length} mã sinh viên chưa tồn tại trong danh sách sinh viên. Vui lòng import danh sách sinh viên trước.`,
          importedCount: 0,
          skippedCount: skippedStudentCodes.length,
          skippedStudentCodes,
        });
      }

      const skippedSuffix =
        skippedStudentCodes.length > 0
          ? ` (bỏ qua ${skippedStudentCodes.length} mã SV chưa có trong danh sách sinh viên)`
          : '';

      return res.json({
        success: true,
        message: `Đã import thành công ${importedCount} đánh giá điểm rèn luyện vào cơ sở dữ liệu${skippedSuffix}!`,
        importedCount,
        skippedCount: skippedStudentCodes.length,
        skippedStudentCodes: skippedStudentCodes.length > 0 ? skippedStudentCodes : undefined,
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.get(['/api/hocky', '/hocky'], requirePortalAuth, async (req: Request, res: Response) => {
    try {
      const list = await getAllHocKy();
      return res.json({ success: true, data: list });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.post(['/api/hocky', '/hocky'], requirePortalRoles('ADMIN', 'LECTURER'), async (req: Request, res: Response) => {
    try {
      const { tenHocKy, namHocID, hocKyID, ngayBatDau, ngayKetThuc } = req.body;
      if (!tenHocKy || !namHocID) {
        return res.status(400).json({ success: false, message: 'Tên học kỳ và ID năm học là bắt buTc' });
      }
      const newId = hocKyID || `HK${Date.now()}`;
      const newItem: HocKy = {
        hocKyID: newId,
        tenHocKy,
        namHocID,
        ngayBatDau,
        ngayKetThuc,
      };
      const created = await upsertHocKy(newItem);
      return res.status(201).json({ success: true, message: 'Thêm học kỳ mới thành công vào PostgreSQL', data: created });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.put(['/api/hocky/:id', '/hocky/:id'], requirePortalRoles('ADMIN', 'LECTURER'), async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { tenHocKy, namHocID, ngayBatDau, ngayKetThuc } = req.body;
      const existingList = await getAllHocKy();
      const oldItem = existingList.find((h: any) => h.hocKyID === id);
      const updated = await upsertHocKy({ hocKyID: id, tenHocKy, namHocID, ngayBatDau, ngayKetThuc });
      if (tenHocKy) {
        await dataSyncService.syncAcademicPeriod('HOC_KY', id, oldItem?.tenHocKy, tenHocKy, {
          actor: (req as PortalAuthRequest).authUser?.username,
        });
      }
      return res.json({ success: true, message: 'Cập nhật thông tin học kỳ thành công trong PostgreSQL', data: updated });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.delete(['/api/hocky/:id', '/hocky/:id'], requirePortalRoles('ADMIN', 'LECTURER'), async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await deleteHocKy(id);
      return res.json({ success: true, message: 'Đã xóa học kỳ khỏi CSDL PostgreSQL' });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.get(['/api/namhoc', '/namhoc'], requirePortalAuth, async (req: Request, res: Response) => {
    try {
      const list = await getAllNamHoc();
      return res.json({ success: true, data: list });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.post(['/api/namhoc', '/namhoc'], requirePortalRoles('ADMIN', 'LECTURER'), async (req: Request, res: Response) => {
    try {
      const { tenNamHoc, namHocID } = req.body;
      if (!tenNamHoc) {
        return res.status(400).json({ success: false, message: 'Tên năm học là bắt buộc' });
      }
      const newId = namHocID || `NH${tenNamHoc.replace(/\s+/g, '')}`;
      const newItem: NamHoc = {
        namHocID: newId,
        tenNamHoc,
      };
      const created = await upsertNamHoc(newItem);
      return res.status(201).json({ success: true, message: 'Thêm năm học mới thành công vào PostgreSQL', data: created });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.put(['/api/namhoc/:id', '/namhoc/:id'], requirePortalRoles('ADMIN', 'LECTURER'), async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { tenNamHoc } = req.body;
      const existingList = await getAllNamHoc();
      const oldItem = existingList.find((n: any) => n.namHocID === id);
      const updated = await upsertNamHoc({ namHocID: id, tenNamHoc });
      if (tenNamHoc) {
        await dataSyncService.syncAcademicPeriod('NAM_HOC', id, oldItem?.tenNamHoc, tenNamHoc, {
          actor: (req as PortalAuthRequest).authUser?.username,
        });
      }
      return res.json({ success: true, message: 'Cập nhật năm học thành công trong PostgreSQL', data: updated });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.delete(['/api/namhoc/:id', '/namhoc/:id'], requirePortalRoles('ADMIN', 'LECTURER'), async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { deleteSchedule } = req.query;
      await deleteNamHoc(id);
      if (deleteSchedule === 'true' || deleteSchedule === '1') {
        await deleteThoiKhoaBieuByYear(id);
      }
      return res.json({ success: true, message: 'Đã xóa năm học khỏi CSDL PostgreSQL' });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.get(['/api/schedule', '/api/tkb', '/tkb'], requirePortalAuth, async (req: Request, res: Response) => {
    try {
      const { maSV, lop, hocKy, namHoc, week } = req.query;
      let list = await getAllThoiKhoaBieu(maSV as string, lop as string, hocKy as string, namHoc as string);
      if (week) {
        const wNum = Number(week);
        list = list.filter((t: { tuanTu?: number; tuanDen?: number; danhSachTuan?: number[] }) => (t.tuanTu && t.tuanDen ? wNum >= t.tuanTu && wNum <= t.tuanDen : true) || (t.danhSachTuan && t.danhSachTuan.includes(wNum)));
      }
      return res.json({ success: true, data: list });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.post(['/api/schedule', '/api/tkb', '/tkb'], requirePortalPermission('canManageSchedule'), async (req: Request, res: Response) => {
    try {
      const {
        maSV,
        lop,
        lopID,
        applyToClass,
        hocKy,
        hocKyID,
        namHoc,
        namHocID,
        tuanTu,
        tuanDen,
        tuan,
        danhSachTuan,
        maMH,
        tenMH,
        soTinChi,
        giangVien,
        phongHoc,
        thu,
        tietBatDau,
        soTiet,
        coSo,
        lichHoc
      } = req.body;
      if (!tenMH || !maMH) {
        return res.status(400).json({ success: false, message: 'Vui lòng nhập tên môn học và mã học phần' });
      }
      const createdItems: any[] = [];
      const targetClass = normalizeClassName(lop || lopID);
      const parsedThu = Number(thu);
      const parsedTietBatDau = Number(tietBatDau);
      const parsedSoTiet = Number(soTiet);
      const resolvedLichHoc =
        Array.isArray(lichHoc) && lichHoc.length > 0
          ? lichHoc
          : [
              {
                thu: Number.isFinite(parsedThu) && parsedThu >= 2 && parsedThu <= 8 ? parsedThu : 2,
                tietBatDau: Number.isFinite(parsedTietBatDau) && parsedTietBatDau >= 1 ? parsedTietBatDau : 1,
                soTiet: Number.isFinite(parsedSoTiet) && parsedSoTiet >= 1 ? parsedSoTiet : 3,
                phong: phongHoc || 'A2-201',
                coSo: coSo || 'Cơ sở chính',
              },
            ];

      if (applyToClass && targetClass) {
        const allStudents = await getAllSinhVien(undefined, undefined, targetClass);
        const studentCodes = allStudents.length > 0 ? allStudents.map((s: any) => s.maSV) : (maSV ? [maSV] : []);
        for (let idx = 0; idx < studentCodes.length; idx++) {
          const studentCode = studentCodes[idx];
          const idVal = `tkb-${Date.now()}-${idx}-${Math.floor(Math.random() * 1000)}`;
          const newItem = {
            id: idVal,
            tkbID: idVal,
            maSV: studentCode,
            lop: targetClass,
            lopID: targetClass,
            hocKy: hocKy || 'HK1',
            hocKyID: hocKyID || hocKy || 'HK1-2025-2026',
            namHoc: namHoc || '2025-2026',
            namHocID: namHocID || namHoc || 'NH2025-2026',
            tuanTu: Number(tuanTu || tuan || 1),
            tuanDen: Number(tuanDen || 15),
            tuan: Number(tuan || tuanTu || 1),
            danhSachTuan: danhSachTuan || Array.from({ length: (Number(tuanDen) || 15) - (Number(tuanTu || tuan || 1)) + 1 }, (_, i) => (Number(tuanTu || tuan || 1)) + i),
            maMH,
            tenMH,
            soTinChi: soTinChi !== undefined && soTinChi !== null && soTinChi !== '' ? Number(soTinChi) : 0,
            giangVien: giangVien || 'Giảng viên bộ môn',
            phongHoc: phongHoc || 'A2-201',
            lichHoc: resolvedLichHoc
          };
          const saved = await createThoiKhoaBieu(newItem);
          createdItems.push(saved);
        }
      } else {
        const idVal = `tkb-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
        const newItem = {
          id: idVal,
          tkbID: idVal,
          maSV: maSV || '',
          lop: targetClass,
          lopID: targetClass,
          hocKy: hocKy || 'HK1',
          hocKyID: hocKyID || hocKy || 'HK1-2025-2026',
          namHoc: namHoc || '2025-2026',
          namHocID: namHocID || namHoc || 'NH2025-2026',
          tuanTu: Number(tuanTu || tuan || 1),
          tuanDen: Number(tuanDen || 15),
          tuan: Number(tuan || tuanTu || 1),
          danhSachTuan: danhSachTuan || Array.from({ length: (Number(tuanDen) || 15) - (Number(tuanTu || tuan || 1)) + 1 }, (_, i) => (Number(tuanTu || tuan || 1)) + i),
          maMH,
          tenMH,
          soTinChi: soTinChi !== undefined && soTinChi !== null && soTinChi !== '' ? Number(soTinChi) : 0,
          giangVien: giangVien || 'Giảng viên bộ môn',
          phongHoc: phongHoc || 'A2-201',
          lichHoc: resolvedLichHoc
        };
        const saved = await createThoiKhoaBieu(newItem);
        createdItems.push(saved);
      }
      return res.json({
        success: true,
        message: `Đã thêm mới thời khóa biểu thành công (${createdItems.length} bản ghi) vào PostgreSQL!`,
        data: createdItems
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.put(['/api/schedule/:id', '/api/tkb/:id', '/tkb/:id'], requirePortalPermission('canManageSchedule'), async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const updated = await updateThoiKhoaBieu(id, req.body);
      return res.json({
        success: true,
        message: 'Cập nhật thời khóa biểu thành công trong PostgreSQL',
        data: updated
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.delete(['/api/schedule/by-year', '/api/tkb/by-year'], requirePortalPermission('canManageSchedule'), async (req: Request, res: Response) => {
    try {
      const namHoc = (req.query.namHoc as string) || (req.body?.namHoc as string);
      const hocKy = (req.query.hocKy as string) || (req.body?.hocKy as string);
      const lop = (req.query.lop as string) || (req.body?.lop as string);

      const result = await deleteThoiKhoaBieuByYear(namHoc, hocKy, lop);
      const yearLabel = !namHoc || namHoc === 'ALL' ? 'tất cả năm học' : `năm học ${namHoc}`;
      const hkLabel = hocKy && hocKy !== 'ALL' ? ` (HK: ${hocKy})` : '';
      return res.json({
        success: true,
        message: `Đã xóa thành công ${result.count || 0} mục thời khóa biểu của ${yearLabel}${hkLabel} khỏi PostgreSQL`,
        count: result.count || 0,
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.delete(['/api/schedule/:id', '/api/tkb/:id', '/tkb/:id'], requirePortalPermission('canManageSchedule'), async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { maMH } = req.query;
      await deleteThoiKhoaBieu(id, maMH as string);
      return res.json({ success: true, message: 'Đã xóa lịch học khỏi PostgreSQL' });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.get('/api/retakes', requirePortalAuth, async (req: PortalAuthRequest, res: Response) => {
    try {
      const { maSV } = req.query;
      const targetMaSV =
        req.authUser?.role === 'STUDENT'
          ? (req.authUser.studentCode || req.authUser.username)
          : (maSV as string);
      const list = await getAllThiLaiHocLai(targetMaSV);
      return res.json({ success: true, data: list });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.post('/api/retakes/register', requirePortalAuth, async (req: PortalAuthRequest, res: Response) => {
    try {
      const { maSV, maMH, tenMH, soTinChi, loaiDangKy, lanThi, hocKy, namHoc, phiDiem } = req.body;
      if (!maSV || !maMH || !loaiDangKy) {
        return res.status(400).json({ success: false, message: 'Thiếu thông tin đăng ký bắt buộc' });
      }
      if (req.authUser?.role === 'STUDENT') {
        const ownCode = (req.authUser.studentCode || req.authUser.username || '').toLowerCase();
        if (ownCode && ownCode !== String(maSV).trim().toLowerCase()) {
          return res.status(403).json({ success: false, message: 'Sinh viên chỉ được đăng ký thi lại / học lại cho chính mình.' });
        }
      }
      const student = await getSinhVienByMaSV(maSV);
      const monHocObj = await getMonHocByMaMH(maMH);
      const finalTenMH = monHocObj?.tenMH || tenMH || 'Môn học';
      const finalSoTinChi = monHocObj?.soTinChi || Number(soTinChi || 3);
      let resolvedPhiDiem = 0;
      if (req.authUser?.role !== 'STUDENT') {
        if (phiDiem !== undefined && phiDiem !== null && phiDiem !== '') {
          const parsedFee = Number(phiDiem);
          if (!Number.isFinite(parsedFee) || parsedFee < 0 || parsedFee > 2147483647) {
            return res.status(400).json({ success: false, message: 'Mức lệ phí không hợp lệ.' });
          }
          resolvedPhiDiem = Math.round(parsedFee);
        } else {
          resolvedPhiDiem = loaiDangKy === 'THI_LAI' ? 150000 : (finalSoTinChi * 350000);
        }
      }
      const newRetake: ThiLaiHocLai = {
        id: `dk-${Date.now()}`,
        maSV,
        hoTenSV: student ? student.hoTen : 'Sinh viên',
        maMH,
        tenMH: finalTenMH,
        soTinChi: finalSoTinChi,
        loaiDangKy,
        lanThi: Number(lanThi || 1),
        hocKy: hocKy || 'HK1',
        namHoc: namHoc || '2025-2026',
        phiDiem: resolvedPhiDiem,
        trangThai: 'CHO_DUYET',
        ketQua: 'CHUA_CO_DIEM',
        ngayDangKy: new Date().toISOString().split('T')[0],
      };
      const created = await createThiLaiHocLai(newRetake);
      return res.status(201).json({ success: true, message: 'Gửi yêu cầu đăng ký thi lại/học lại thành công vào PostgreSQL', data: created });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.put('/api/retakes/:id/approve', requirePortalPermission('canApproveRetakes'), async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { trangThai, ketQua, phiDiem } = req.body;
      const updatePayload: Record<string, any> = {};

      if (trangThai !== undefined && trangThai !== null && String(trangThai).trim() !== '') {
        const cleanStatus = String(trangThai).trim();
        if (!['CHO_DUYET', 'DA_DUYET', 'TU_CHOI'].includes(cleanStatus)) {
          return res.status(400).json({ success: false, message: 'Trạng thái duyệt không hợp lệ.' });
        }
        updatePayload.trangThai = cleanStatus;
      }

      if (ketQua !== undefined && ketQua !== null && String(ketQua).trim() !== '') {
        updatePayload.ketQua = String(ketQua).trim();
      }

      if (phiDiem !== undefined && phiDiem !== null && phiDiem !== '') {
        const parsedFee = Number(phiDiem);
        if (!Number.isFinite(parsedFee) || parsedFee < 0 || parsedFee > 2147483647) {
          return res.status(400).json({ success: false, message: 'Mức lệ phí phải là số nguyên không âm hợp lệ.' });
        }
        updatePayload.phiDiem = Math.round(parsedFee);
      }

      if (Object.keys(updatePayload).length === 0) {
        updatePayload.trangThai = 'DA_DUYET';
      }

      const updated = await updateThiLaiHocLai(id, updatePayload);
      if (!updated) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy đơn đăng ký thi lại/học lại.' });
      }
      return res.json({
        success: true,
        message:
          phiDiem !== undefined
            ? 'Đã cập nhật lệ phí và hồ sơ đăng ký thành công'
            : 'Duyệt yêu cầu đăng ký thành công trong PostgreSQL',
        data: updated,
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.delete('/api/retakes/:id', requirePortalAuth, async (req: PortalAuthRequest, res: Response) => {
    try {
      const { id } = req.params;
      const existing = await getThiLaiHocLaiById(id);
      if (!existing) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy đơn đăng ký thi lại/học lại.' });
      }

      const canManageRetakes = hasPortalPermission(req.authUser, 'canApproveRetakes');
      if (!canManageRetakes) {
        if (req.authUser?.role === 'STUDENT') {
          const ownCode = (req.authUser.studentCode || req.authUser.username || '').trim().toLowerCase();
          if (!ownCode || ownCode !== String(existing.maSV || '').trim().toLowerCase()) {
            return res.status(403).json({
              success: false,
              message: 'Sinh viên chỉ được hủy đơn đăng ký thi lại/học lại của chính mình.',
            });
          }
          if (existing.trangThai !== 'CHO_DUYET') {
            return res.status(403).json({
              success: false,
              message: 'Đơn đăng ký đã được duyệt, sinh viên không thể tự hủy.',
            });
          }
        } else {
          return res.status(403).json({
            success: false,
            message: 'Tài khoản của bạn chưa được cấp quyền xóa đơn đăng ký thi lại/học lại.',
          });
        }
      }

      const deleted = await deleteThiLaiHocLai(id);
      if (!deleted) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy đơn đăng ký thi lại/học lại để xóa.' });
      }
      return res.json({ success: true, message: 'Đã xóa đơn đăng ký thi lại/học lại thành công.' });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.get(['/api/attendance', '/api/diemdanh'], requirePortalAuth, async (req: PortalAuthRequest, res: Response) => {
    try {
      const { maSV, maMH } = req.query;
      const targetMaSV =
        req.authUser?.role === 'STUDENT'
          ? (req.authUser.studentCode || req.authUser.username)
          : (maSV as string);
      const list = await getAllDiemDanh(targetMaSV, maMH as string);
      return res.json({ success: true, data: list });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.post(['/api/attendance', '/api/diemdanh'], requirePortalRoles('ADMIN', 'LECTURER'), async (req: Request, res: Response) => {
    try {
      const { id, maSV, hoTenSV, maMH, tenMH, lop, ngay, soTietNghi, coPhep, ghiChu, nguoiDiemDanh } = req.body;
      if (!maSV || !maMH || !ngay) {
        return res.status(400).json({ success: false, message: 'Thiếu thông tin điểm danh bắt buộc' });
      }
      const student = await getSinhVienByMaSV(maSV);
      const monHocObj = await getMonHocByMaMH(maMH);
      const item = {
        id: id || `dd-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        maSV,
        hoTenSV: student?.hoTen || hoTenSV || '',
        maMH,
        tenMH: monHocObj?.tenMH || tenMH || '',
        lop: student?.lop || lop || '',
        ngay,
        soTietNghi: soTietNghi === undefined || soTietNghi === null ? 1 : Number(soTietNghi),
        coPhep: Boolean(coPhep),
        ghiChu: ghiChu || '',
        nguoiDiemDanh: nguoiDiemDanh || 'Giảng viên',
        createdAt: new Date().toISOString(),
      };
      const saved = await createDiemDanh(item);
      return res.status(201).json({
        success: true,
        message: 'Ghi nhận điểm danh thành công',
        data: saved,
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.delete(['/api/attendance/:id', '/api/diemdanh/:id'], requirePortalRoles('ADMIN', 'LECTURER'), async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await deleteDiemDanh(id);
      return res.json({ success: true, message: 'Đã xóa bản ghi điểm danh thành công' });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.post(['/api/attendance/sync-training-points', '/api/diemdanh/sync-training-points'], requirePortalRoles('ADMIN', 'LECTURER'), async (req: Request, res: Response) => {
    try {
      const results = await syncAllTrainingPointsFromAttendance();
      return res.json({
        success: true,
        message: `Đã đồng bộ điểm rèn luyện chuyên cần cho ${results.length} sinh viên`,
        count: results.length,
        data: results,
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.get(['/api/exam-notices', '/api/thongbao-kiemtra'], requirePortalAuth, async (req: Request, res: Response) => {
    try {
      const { maMH } = req.query;
      const list = await getAllThongBaoKiemTra(maMH as string);
      return res.json({ success: true, data: list });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.post(['/api/exam-notices', '/api/thongbao-kiemtra'], requirePortalRoles('ADMIN', 'LECTURER'), async (req: Request, res: Response) => {
    try {
      const { maMH, tenMH, loai, tieuDe, noiDung, ngayKiemTra, tuanKiemTra, giangVienTao } = req.body;
      if (!maMH || !tieuDe || !noiDung) {
        return res.status(400).json({ success: false, message: 'Thiếu thông tin thông báo kiểm tra' });
      }
      const monHocObj = await getMonHocByMaMH(maMH);
      const item = {
        id: `tbkt-${Date.now()}`,
        maMH,
        tenMH: monHocObj?.tenMH || tenMH || 'Môn học',
        loai: loai || '15_PHUT',
        tieuDe,
        noiDung,
        ngayKiemTra,
        tuanKiemTra: Number(tuanKiemTra || 1),
        giangVienTao: giangVienTao || 'Giảng viên BT môn',
        createdAt: new Date().toISOString(),
      };
      const created = await createThongBaoKiemTra(item);
      return res.status(201).json({ success: true, message: 'Tạo thông báo kiểm tra thành công trong PostgreSQL', data: created });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.delete(['/api/exam-notices/:id', '/api/thongbao-kiemtra/:id'], requirePortalRoles('ADMIN', 'LECTURER'), async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await deleteThongBaoKiemTra(id);
      return res.json({ success: true, message: 'Đã xóa thông báo kiểm tra khỏi PostgreSQL' });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  // Holidays (Nghỉ Lễ)
  app.get(['/api/holidays', '/api/nghile'], requirePortalAuth, async (req: Request, res: Response) => {
    try {
      const list = await getAllNghiLe();
      return res.json({ success: true, data: list });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.post(['/api/holidays', '/api/nghile'], requirePortalRoles('ADMIN', 'LECTURER'), async (req: Request, res: Response) => {
    try {
      const { dipLe, tuNgay, denNgay, ghiChu, lop, hocKy, namHoc } = req.body;
      if (!dipLe || !tuNgay || !denNgay) {
        return res.status(400).json({ success: false, message: 'Vui lòng nhập tên dịp nghỉ lễ và khoảng ngày nghỉ lễ' });
      }
      const item: Partial<NghiLe> = {
        id: `holiday_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        dipLe: dipLe.trim(),
        tuNgay: tuNgay.trim(),
        denNgay: denNgay.trim(),
        ghiChu: ghiChu ? ghiChu.trim() : '',
        lop: lop || 'ALL',
        hocKy: hocKy || 'ALL',
        namHoc: namHoc || 'ALL',
        createdAt: new Date().toISOString(),
      };
      const created = await createNghiLe(item);
      return res.status(201).json({ success: true, message: `Thêm lịch nghỉ lễ "${dipLe}" thành công!`, data: created });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.put(['/api/holidays/:id', '/api/nghile/:id'], requirePortalRoles('ADMIN', 'LECTURER'), async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const updated = await updateNghiLe(id, req.body);
      return res.json({ success: true, message: 'Cập nhật lịch nghỉ lễ thành công', data: updated });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.delete(['/api/holidays/:id', '/api/nghile/:id'], requirePortalRoles('ADMIN', 'LECTURER'), async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await deleteNghiLe(id);
      return res.json({ success: true, message: 'Đã xóa lịch nghỉ lễ thành công' });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  // ============================================================
  // UNIFIED FACULTY MASTER CATALOG (CSDL KHOA THỐNG NHẤT)
  // ============================================================
  app.get(['/api/faculties', '/api/khoa'], requirePortalAuth, async (req: Request, res: Response) => {
    try {
      const activeOnly = String(req.query.activeOnly || '').toLowerCase() === 'true';
      const list = await getAllFaculties({ activeOnly });
      return res.json({ success: true, data: list, total: list.length });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.post(['/api/faculties', '/api/khoa'], requirePortalRoles('ADMIN'), async (req: PortalAuthRequest, res: Response) => {
    try {
      const { code, name, shortName, description, isActive } = req.body;
      if (!name || !String(name).trim()) {
        return res.status(400).json({ success: false, message: 'Tên khoa là bắt buộc.' });
      }
      const result = await upsertFaculty(
        { code, name, shortName, description, isActive },
        req.authUser?.username || 'admin'
      );
      return res.status(201).json({
        success: true,
        message: `Đã thêm khoa "${result.faculty.name}" vào CSDL thống nhất.`,
        data: result.faculty,
      });
    } catch (error: any) {
      if (isServiceUnavailableError(error) || isRawPostgresError(error)) {
        return sendServerError(res, error, 'Lỗi hệ thống khi thêm khoa.');
      }
      return res.status(400).json({ success: false, message: error?.message || 'Không thể thêm khoa.' });
    }
  });
  app.put(['/api/faculties/:id', '/api/khoa/:id'], requirePortalRoles('ADMIN'), async (req: PortalAuthRequest, res: Response) => {
    try {
      const { id } = req.params;
      const { code, name, shortName, description, isActive } = req.body;
      if (!name || !String(name).trim()) {
        return res.status(400).json({ success: false, message: 'Tên khoa là bắt buộc.' });
      }
      const result = await upsertFaculty(
        { id, code, name, shortName, description, isActive },
        req.authUser?.username || 'admin'
      );
      return res.json({
        success: true,
        message: result.cascaded
          ? `Đã cập nhật khoa "${result.faculty.name}" và đồng bộ ${result.cascaded.subjects} môn học, ${result.cascaded.students} sinh viên, ${result.cascaded.classes} lớp.`
          : `Đã cập nhật khoa "${result.faculty.name}" thành công.`,
        data: result.faculty,
        cascaded: result.cascaded,
      });
    } catch (error: any) {
      if (isServiceUnavailableError(error) || isRawPostgresError(error)) {
        return sendServerError(res, error, 'Lỗi hệ thống khi cập nhật khoa.');
      }
      return res.status(400).json({ success: false, message: error?.message || 'Không thể cập nhật khoa.' });
    }
  });
  app.delete(['/api/faculties/:id', '/api/khoa/:id'], requirePortalRoles('ADMIN'), async (req: PortalAuthRequest, res: Response) => {
    try {
      const { id } = req.params;
      const result = await deleteFaculty(id, req.authUser?.username || 'admin');
      return res.json({
        success: true,
        message: `Đã xóa khoa "${result.deleted.name}" khỏi CSDL thống nhất.`,
        data: result.deleted,
      });
    } catch (error: any) {
      if (isServiceUnavailableError(error) || isRawPostgresError(error)) {
        return sendServerError(res, error, 'Lỗi hệ thống khi xóa khoa.');
      }
      return res.status(400).json({ success: false, message: error?.message || 'Không thể xóa khoa.' });
    }
  });

  app.get(['/api/subjects', '/api/monhoc'], requirePortalAuth, async (req: Request, res: Response) => {
    try {
      const { khoa, lop, hocKy, namHoc } = req.query;
      const list = await getAllMonHoc(khoa as string, lop as string, hocKy as string, namHoc as string);
      return res.json({ success: true, data: list, total: list.length });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.post(['/api/subjects', '/api/monhoc'], requirePortalRoles('ADMIN', 'LECTURER'), async (req: PortalAuthRequest, res: Response) => {
    try {
      const { maMH, tenMH, soTinChi, khoa, khoaPhuTrach, loaiMon, hocKy, namHoc, lop, lePhiThiLai, lePhiHocLai } = req.body;
      if (!maMH || !tenMH) {
        return res.status(400).json({ success: false, message: 'Mã môn học và Tên môn học là bắt buộc' });
      }
      const canonicalFaculty = await resolveAndRegisterUnifiedFaculty(khoaPhuTrach || khoa, {
        allowAutoRegister: req.authUser?.role === 'ADMIN',
        actor: req.authUser?.username || 'admin',
      });
      const item: MonHoc = {
        maMH: maMH.trim(),
        tenMH: tenMH.trim(),
        soTinChi: Number(soTinChi || 3),
        khoa: canonicalFaculty,
        khoaPhuTrach: canonicalFaculty,
        loaiMon: loaiMon || 'Bắt buộc',
        hocKy: hocKy || 'HK1',
        namHoc: namHoc || '2025-2026',
        lop: lop || 'ALL',
        lePhiThiLai: Number(lePhiThiLai || 150000),
        lePhiHocLai: Number(lePhiHocLai || 1050000),
      };
      const saved = await upsertMonHoc(item);
      await dataSyncService.syncSubjectCatalog(
        item.maMH,
        { tenMH: item.tenMH, soTinChi: item.soTinChi },
        { actor: req.authUser?.username }
      );
      return res.status(201).json({ success: true, message: 'Lưu môn học thành công vào PostgreSQL', data: saved });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.put(['/api/subjects/:maMH', '/api/monhoc/:maMH'], requirePortalRoles('ADMIN', 'LECTURER'), async (req: PortalAuthRequest, res: Response) => {
    try {
      const { maMH } = req.params;
      const existing = await getMonHocByMaMH(maMH);
      if (!existing) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy môn học' });
      }
      const rawFaculty =
        req.body.khoaPhuTrach !== undefined
          ? req.body.khoaPhuTrach
          : req.body.khoa !== undefined
            ? req.body.khoa
            : existing.khoaPhuTrach || existing.khoa;
      const canonicalFaculty = await resolveAndRegisterUnifiedFaculty(rawFaculty, {
        allowAutoRegister: req.authUser?.role === 'ADMIN',
        actor: req.authUser?.username || 'admin',
      });
      const item: MonHoc = {
        maMH,
        tenMH: req.body.tenMH || existing.tenMH,
        soTinChi: req.body.soTinChi !== undefined ? Number(req.body.soTinChi) : existing.soTinChi,
        khoa: canonicalFaculty,
        khoaPhuTrach: canonicalFaculty,
        loaiMon: req.body.loaiMon || existing.loaiMon,
        hocKy: req.body.hocKy || existing.hocKy,
        namHoc: req.body.namHoc || existing.namHoc,
        lop: req.body.lop || existing.lop,
        lePhiThiLai: req.body.lePhiThiLai !== undefined ? Number(req.body.lePhiThiLai) : existing.lePhiThiLai,
        lePhiHocLai: req.body.lePhiHocLai !== undefined ? Number(req.body.lePhiHocLai) : existing.lePhiHocLai,
      };
      const updated = await upsertMonHoc(item);
      await dataSyncService.syncSubjectCatalog(
        item.maMH,
        { tenMH: item.tenMH, soTinChi: item.soTinChi },
        { actor: req.authUser?.username }
      );
      return res.json({ success: true, message: 'Cập nhật môn học thành công trong PostgreSQL', data: updated });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.delete(['/api/subjects/:maMH', '/api/monhoc/:maMH'], requirePortalRoles('ADMIN', 'LECTURER'), async (req: Request, res: Response) => {
    try {
      const { maMH } = req.params;
      await deleteMonHoc(maMH);
      return res.json({ success: true, message: 'Đã xóa môn học khỏi PostgreSQL' });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.post(['/api/subjects/import', '/api/monhoc/import'], requirePortalRoles('ADMIN', 'LECTURER'), async (req: PortalAuthRequest, res: Response) => {
    try {
      const { subjects } = req.body;
      if (!Array.isArray(subjects) || subjects.length === 0) {
        return res.status(400).json({ success: false, message: 'Dữ liệu danh sách môn học không hợp lệ' });
      }
      let count = 0;
      for (const s of subjects) {
        if (s.maMH && s.tenMH) {
          const canonicalFaculty = await resolveAndRegisterUnifiedFaculty(s.khoaPhuTrach || s.khoa, {
            allowAutoRegister: req.authUser?.role === 'ADMIN',
            actor: req.authUser?.username || 'admin',
          });
          const item: MonHoc = {
            maMH: s.maMH.trim(),
            tenMH: s.tenMH.trim(),
            soTinChi: Number(s.soTinChi || 3),
            khoa: canonicalFaculty,
            khoaPhuTrach: canonicalFaculty,
            loaiMon: s.loaiMon || 'Bắt buộc',
            hocKy: s.hocKy || 'HK1',
            namHoc: s.namHoc || '2025-2026',
            lop: s.lop || 'ALL',
            lePhiThiLai: Number(s.lePhiThiLai || 150000),
            lePhiHocLai: Number(s.lePhiHocLai || 1050000),
          };
          await upsertMonHoc(item);
          await dataSyncService.syncSubjectCatalog(
            item.maMH,
            { tenMH: item.tenMH, soTinChi: item.soTinChi },
            { actor: req.authUser?.username }
          );
          count++;
        }
      }
      return res.json({ success: true, message: `Import thành công ${count} môn học vào PostgreSQL!`, importedCount: count });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.get('/api/reports/summary', requirePortalAuth, async (req: Request, res: Response) => {
    try {
      const { khoa, lop: lopFilter, hocKy, namHoc } = req.query;
      const students = await getAllSinhVien(undefined, khoa as string, lopFilter as string);
      const grades = await getAllDiem(undefined, hocKy as string, namHoc as string);
      const training = await getAllRenLuyen(undefined);
      const totalStudents = students.length;
      const totalPassedGrades = grades.filter((g: Diem) => g.trangThai === 'PASSED').length;
      const totalFailedGrades = grades.filter((g: Diem) => g.trangThai === 'FAILED').length;
      return res.json({
        success: true,
        data: {
          totalStudents,
          totalPassedGrades,
          totalFailedGrades,
          totalGrades: grades.length,
          totalTrainingRecords: training.length,
        },
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  app.post('/api/admin/clear-all-data', requirePortalRoles('ADMIN'), async (req: PortalAuthRequest, res: Response) => {
    try {
      await clearAllOperationalData();
      await clearAllStudentExpansionData();
      await clearOperationalTrainingStudentData(req.authUser?.username || 'admin');
      await createAuditLog({
        user: req.authUser?.username || 'admin',
        role: req.authUser?.role || 'ADMIN',
        actorUserId: req.authUser?.id,
        action: 'CLEAR_DATA',
        target: 'Toàn bộ CSDL',
        details: 'Đã làm sạch toàn bộ dữ liệu nghiệp vụ trên hệ thống CSDL TDNU EDU',
        status: 'WARNING',
        ip: (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1',
      });
      return res.json({
        success: true,
        message: 'Đã làm sạch toàn bộ dữ liệu nghiệp vụ thành công trên CSDL PostgreSQL! Hệ thống giữ nguyên các tài khoản Quản trị viên (Admin).',
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });

  // Real Audit Logs Endpoints
  app.get('/api/audit-logs', requirePortalRoles('ADMIN'), async (req: Request, res: Response) => {
    try {
      const limit = req.query.limit ? Number(req.query.limit) : 300;
      const logs = await getAllAuditLogs(limit);
      return res.json({ success: true, data: logs });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });

  app.post('/api/audit-logs', requirePortalAuth, async (req: PortalAuthRequest, res: Response) => {
    try {
      const { action, target, details, status, ip } = req.body;
      const clientIp = ip || (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1';
      const created = await createAuditLog({
        user: req.authUser!.username,
        role: req.authUser!.role,
        actorUserId: req.authUser!.id,
        action: action || 'OPERATION',
        target: target || 'Hệ thống Quản trị',
        details: details || '',
        status: status || 'SUCCESS',
        ip: clientIp,
      });
      return res.status(201).json({ success: true, data: created });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });

  app.delete('/api/audit-logs', requirePortalRoles('ADMIN'), async (req: PortalAuthRequest, res: Response) => {
    try {
      await createAuditLog({
        user: req.authUser?.username || 'admin',
        role: req.authUser?.role || 'ADMIN',
        actorUserId: req.authUser?.id,
        action: 'CLEAR_LOGS_BLOCKED',
        target: 'Nhật ký Audit Logs',
        details: 'Yêu cầu xóa nhật ký hệ thống bị chặn theo chính sách bất biến nhật ký kiểm toán (append-only).',
        status: 'WARNING',
        ip: getReqIp(req),
      });
      res.locals.audited = true;
      return res.status(403).json({
        success: false,
        code: 'AUDIT_LOG_IMMUTABLE',
        message: 'Nhật ký kiểm toán (Audit Logs) là bất biến và không được phép xóa.',
      });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });

  // Endpoints Chuẩn hóa Dữ liệu & Migration Expand-and-Contract
  app.get('/api/migration/id-mappings', requirePortalRoles('ADMIN'), async (_req: Request, res: Response) => {
    try {
      const mappings = await getAllIdMappings();
      return res.json({ success: true, data: mappings, count: mappings.length });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });

  app.get('/api/migration/conflicts', requirePortalRoles('ADMIN'), async (_req: Request, res: Response) => {
    try {
      const conflicts = await getAllMigrationConflicts();
      return res.json({ success: true, data: conflicts, count: conflicts.length });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });

  app.post('/api/migration/backfill', requirePortalRoles('ADMIN'), async (req: PortalAuthRequest, res: Response) => {
    try {
      const batchTag = req.body?.batchTag || `BATCH_${Date.now()}`;
      const result = await executeDataBackfill(batchTag);
      await createAuditLog({
        user: req.authUser?.username || 'admin',
        role: req.authUser?.role || 'ADMIN',
        actorUserId: req.authUser?.id,
        action: 'MIGRATION_BACKFILL',
        target: 'Hệ thống CSDL Chuẩn hóa',
        details: `Thực hiện backfill dữ liệu chuẩn hóa đợt ${batchTag}. Kết quả: Sinh viên (${result.students.mapped}/${result.students.total}), Xung đột (${result.conflictsLogged})`,
        status: 'SUCCESS',
        ip: getReqIp(req),
      });
      res.locals.audited = true;
      return res.json({ success: true, data: result });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });

  app.get('/api/system-config', async (_req: Request, res: Response) => {
    try {
      const cfg = await getSystemConfig();
      return res.json({ success: true, data: cfg });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });

  app.put('/api/system-config', requirePortalRoles('ADMIN'), async (req: PortalAuthRequest, res: Response) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const sanitizeUrl = (val: unknown, fallback: string): string => {
        if (typeof val !== 'string') return fallback;
        const trimmed = val.trim();
        if (!trimmed) return '';
        if (/^https?:\/\//i.test(trimmed)) return trimmed;
        return fallback;
      };
      const cleanStr = (val: unknown, maxLen = 200): string | undefined =>
        typeof val === 'string' ? val.trim().slice(0, maxLen) : undefined;

      const ALLOWED_HOLIDAY_MODES = new Set([
        'AUTO',
        'DEFAULT',
        'TET',
        'FOUNDING_PARTY',
        'WOMEN_DAY',
        'LIBERATION_LABOR',
        'NATIONAL_DAY',
        'VIETNAMESE_WOMEN',
        'TEACHERS_DAY',
        'MILITARY_DAY',
      ]);

      const patch: Record<string, any> = {};
      const stringFields = [
        'schoolName',
        'schoolCode',
        'schoolShortName',
        'systemTitle',
        'systemSubtitle',
        'campusAddress',
        'contactAddress',
        'adminName',
        'adminUnit',
        'hotline',
        'contactPhone',
        'contactEmail',
        'supportHours',
        'currentAcademicYear',
        'currentSemester',
      ];
      for (const field of stringFields) {
        const cleaned = cleanStr(body[field]);
        if (cleaned !== undefined) patch[field] = cleaned;
      }
      if (body.absenceWarningThreshold !== undefined) {
        const val = Number(body.absenceWarningThreshold);
        if (!Number.isFinite(val) || val < 1 || val > 100) {
          return res.status(400).json({
            success: false,
            message: 'Ngưỡng cảnh báo vắng học phải nằm trong khoảng 1–100%.',
          });
        }
        patch.absenceWarningThreshold = Math.round(val);
      }
      if (body.examBanThreshold !== undefined) {
        const val = Number(body.examBanThreshold);
        if (!Number.isFinite(val) || val < 1 || val > 100) {
          return res.status(400).json({
            success: false,
            message: 'Ngưỡng cấm thi phải nằm trong khoảng 1–100%.',
          });
        }
        patch.examBanThreshold = Math.round(val);
      }
      if (typeof body.maintenanceMode === 'boolean') {
        patch.maintenanceMode = body.maintenanceMode;
      }
      if (typeof body.holidayThemeMode === 'string') {
        const mode = body.holidayThemeMode.trim().toUpperCase();
        if (ALLOWED_HOLIDAY_MODES.has(mode)) {
          patch.holidayThemeMode = mode;
        }
      }
      if (body.holidayBannerText !== undefined) {
        const cleanedBanner = cleanStr(body.holidayBannerText, 260);
        if (cleanedBanner !== undefined) patch.holidayBannerText = cleanedBanner;
      }
      if (body.facebookUrl !== undefined) patch.facebookUrl = sanitizeUrl(body.facebookUrl, 'https://www.facebook.com');
      if (body.tiktokUrl !== undefined) patch.tiktokUrl = sanitizeUrl(body.tiktokUrl, 'https://www.tiktok.com');
      if (body.zaloUrl !== undefined) patch.zaloUrl = sanitizeUrl(body.zaloUrl, 'https://zalo.me');

      const updated = await updateSystemConfig(patch, req.authUser?.username || 'admin');
      return res.json({ success: true, data: updated, message: 'Đã lưu cấu hình hệ thống vào PostgreSQL' });
    } catch (error: any) {
      return sendServerError(res, error);
    }
  });
  // Fail-closed 404 for unmatched /api/* routes
  app.all('/api/*', (_req: Request, res: Response) => {
    return res.status(404).json({ success: false, message: 'API endpoint not found' });
  });

  // SEC-02 & SEC-11: Block source maps, server bundle artifacts, and internal aistudio assets
  app.use((req: Request, res: Response, next) => {
    let decodedPath = req.path;
    try {
      decodedPath = decodeURIComponent(req.path);
    } catch {
      return res.status(400).json({ success: false, message: 'Invalid path' });
    }
    const lowerPath = decodedPath.toLowerCase();
    if (
      lowerPath.endsWith('.map') ||
      lowerPath === '/server.cjs' ||
      lowerPath.endsWith('/server.cjs') ||
      lowerPath === '/server.cjs.map' ||
      lowerPath.endsWith('/server.cjs.map') ||
      lowerPath === '/assets/aistudio' ||
      lowerPath.startsWith('/assets/aistudio/') ||
      lowerPath.includes('/assets/aistudio/')
    ) {
      return res.status(404).json({ success: false, message: 'Not Found' });
    }
    next();
  });

  const shouldUseVite =
    options.enableVite !== undefined
      ? options.enableVite
      : process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test';

  if (shouldUseVite) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distClientPath = path.join(process.cwd(), 'dist', 'client');
    app.use(express.static(distClientPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distClientPath, 'index.html'));
    });
  }

  // Centralized error middleware (maps ServiceUnavailableError & PG availability errors -> 503)
  app.use((err: any, _req: Request, res: Response, _next: express.NextFunction) => {
    if (err instanceof SecurityGuardError) {
      return res.status(err.statusCode).json({
        success: false,
        code: err.code,
        message: err.message,
      });
    }
    if (isServiceUnavailableError(err)) {
      return res.status(503).json(SERVICE_UNAVAILABLE_RESPONSE);
    }
    console.error('[Server] Unhandled error:', redactSensitiveText(err?.message || err));
    return res.status(500).json({
      success: false,
      message:
        process.env.NODE_ENV === 'production' || isRawPostgresError(err)
          ? 'Lỗi nội bộ máy chủ.'
          : redactSensitiveText(err?.message || 'Lỗi nội bộ máy chủ.'),
    });
  });

  return app;
}

async function startServer() {
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
  const app = await createApp();
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Server] Express + PostgreSQL backend running on http://localhost:${PORT}`);
  });
}

if (process.env.NODE_ENV !== 'test' && process.env.SKIP_SERVER_LISTEN !== 'true') {
  startServer().catch((error) => {
    const msg = error instanceof Error ? error.message : String(error);
    console.error('[Server] Khởi động thất bại:', redactSensitiveText(msg));
    process.exit(1);
  });
}


