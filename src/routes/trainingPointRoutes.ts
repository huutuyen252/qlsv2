// src/routes/trainingPointRoutes.ts
// Bộ định tuyến REST API & Realtime SSE cho Phân hệ Quản lý Điểm Rèn luyện

import { Router, Request, Response } from 'express';
import {
  getPolicies,
  getCategories,
  getBaseConfigs,
  getClassifications,
  getOfficerRoles,
  getOfficerAssignments,
  createOfficerAssignment,
  getCriteria,
  createCriterion,
  updateCriterion,
  deleteCriterion,
  getTrainingMonths,
  getTransactions,
  createTransaction,
  approveTransaction,
  rejectTransaction,
  cancelTransaction,
  updateMonthStatus,
  computeStudentMonthlyScoreReadOnly,
  ensureTrainingEngineFresh,
  registerRenLuyenSyncHandler,
  getAppeals,
  createAppeal,
  resolveAppeal,
  trainingEventBus,
  syncStudentInTrainingStore,
  syncStaffNameInTrainingStore,
  cleanupStudentInTrainingStore,
  reconcileTrainingStoreWithStudents,
} from '../db/trainingDbOperations';
import {
  getAllSinhVien,
  getSinhVienByMaSV,
  getAllRenLuyen,
  upsertRenLuyen,
  registerTrainingStoreSyncHooks,
} from '../db/dbOperations';
import {
  isRawPostgresError,
  isServiceUnavailableError,
  SERVICE_UNAVAILABLE_RESPONSE,
} from '../db/index';
import {
  requirePortalAuth,
  requirePortalPermission,
  requirePortalRoles,
  PortalAuthRequest,
} from '../middleware/portalAuth';
import { RenLuyen } from '../types';
import { MonthlyScoreAccount, TrainingMonth } from '../types/trainingPoint';

// Decoupled adapter bridge: preserves runtime sync between core DB and Training Point store with 0 circular imports
registerTrainingStoreSyncHooks({
  syncStudent: syncStudentInTrainingStore,
  syncStaffName: syncStaffNameInTrainingStore,
  cleanupStudent: cleanupStudentInTrainingStore,
  reconcileStudents: reconcileTrainingStoreWithStudents,
});

const sendTrainingRouteError = (res: Response, error: any, fallbackStatus: number = 500, fallbackMessage?: string) => {
  if (isServiceUnavailableError(error)) {
    return res.status(503).json(SERVICE_UNAVAILABLE_RESPONSE);
  }
  const safeMessage = isRawPostgresError(error)
    ? fallbackMessage || 'Lỗi nội bộ máy chủ khi xử lý dữ liệu.'
    : error?.message || fallbackMessage || 'Đã xảy ra lỗi khi xử lý yêu cầu.';
  return res.status(fallbackStatus).json({
    success: false,
    message: safeMessage,
  });
};

const cleanQueryParam = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed === 'undefined' || trimmed === 'null') return undefined;
  return trimmed;
};

const classifyTrainingScore = (score: number): string => {
  if (score >= 90) return 'Xuất sắc';
  if (score >= 80) return 'Tốt';
  if (score >= 65) return 'Khá';
  if (score >= 50) return 'Trung bình';
  if (score >= 35) return 'Yếu';
  return 'Kém';
};

const VALID_CLASSIFICATIONS = new Set(['Xuất sắc', 'Tốt', 'Khá', 'Trung bình', 'Yếu', 'Kém']);

const reconcileAccountWithRenLuyen = (
  account: MonthlyScoreAccount,
  rlRecord: RenLuyen | undefined,
  hasApprovedTransactions: boolean
): MonthlyScoreAccount => {
  if (!rlRecord || hasApprovedTransactions) {
    return account;
  }

  const officialScore = Math.min(100, Math.max(0, Number(rlRecord.diemRL ?? account.totalOfficialScore)));
  const m1 = Number(rlRecord.diemMuc1) || 0;
  const m2 = Number(rlRecord.diemMuc2) || 0;
  const m3 = Number(rlRecord.diemMuc3) || 0;

  let cat1Recognized: number;
  let cat2Recognized: number;
  let cat3Recognized: number;

  if (m1 + m2 + m3 > 0) {
    cat1Recognized = Math.min(35, Math.max(0, m1));
    cat2Recognized = Math.min(35, Math.max(0, m2));
    cat3Recognized = Math.min(30, Math.max(0, m3));
  } else {
    const caps = [35, 35, 30];
    const values = [account.cat1BasePoints, account.cat2BasePoints, account.cat3BasePoints];
    let remaining = officialScore - (values[0] + values[1] + values[2]);

    for (let i = 0; i < 3 && remaining !== 0; i++) {
      if (remaining > 0) {
        const add = Math.min(caps[i] - values[i], remaining);
        values[i] += add;
        remaining -= add;
      } else {
        const sub = Math.min(values[i], -remaining);
        values[i] -= sub;
        remaining += sub;
      }
    }
    [cat1Recognized, cat2Recognized, cat3Recognized] = values;
  }

  const classification =
    rlRecord.xepLoai && VALID_CLASSIFICATIONS.has(rlRecord.xepLoai)
      ? rlRecord.xepLoai
      : classifyTrainingScore(officialScore);

  return {
    ...account,
    semester: rlRecord.hocKy || account.semester,
    academicYear: rlRecord.namHoc || account.academicYear,
    cat1RawDelta: cat1Recognized - account.cat1BasePoints,
    cat1Recognized,
    cat2RawDelta: cat2Recognized - account.cat2BasePoints,
    cat2Recognized,
    cat3RawDelta: cat3Recognized - account.cat3BasePoints,
    cat3Recognized,
    totalRawScore: officialScore,
    totalOfficialScore: officialScore,
    classification,
  };
};

// Authoritative write-only sync: PostgreSQL ren_luyen is ONLY updated on explicit score-changing writes, NEVER on GET reads
registerRenLuyenSyncHandler(async (account: MonthlyScoreAccount) => {
  if (!account?.studentCode) return;
  await upsertRenLuyen({
    id: `rl-${account.studentCode}-${account.month}-${account.year}`,
    maSV: account.studentCode,
    hoTenSV: account.studentName,
    lop: account.classId,
    thang: account.month,
    nam: account.year,
    namHoc: account.academicYear,
    diemRL: account.totalOfficialScore,
    xepLoai: account.classification,
    nhanXet: `Đánh giá rèn luyện tự động theo quy chế 3 nhóm điểm (I: ${account.cat1Recognized}, II: ${account.cat2Recognized}, III: ${account.cat3Recognized})`,
    nguoiDanhGia: 'Hệ thống Quản lý Rèn luyện TDNU',
    ngayDanhGia: new Date().toISOString().split('T')[0],
    diemMuc1: account.cat1Recognized,
    diemMuc2: account.cat2Recognized,
    diemMuc3: account.cat3Recognized,
    hocKy: account.semester,
  });
});

export const trainingPointRouter = Router();

// Bảo vệ toàn bộ endpoint Điểm rèn luyện (bao gồm SSE stream /events qua Bearer header hoặc ?token=)
trainingPointRouter.use((req: PortalAuthRequest, res: Response, next) => {
  return requirePortalAuth(req, res, next);
});

// ==========================================
// 1. REALTIME SERVER-SENT EVENTS (SSE)
// ==========================================
trainingPointRouter.get('/events', (req: PortalAuthRequest, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const authUser = req.authUser;
  const studentOwnCode =
    authUser?.role === 'STUDENT'
      ? (authUser.studentCode || authUser.username || '').trim().toLowerCase()
      : null;

  const canReceiveForStudent = (code?: string) => {
    if (!studentOwnCode) return true;
    if (!code) return true;
    return code.trim().toLowerCase() === studentOwnCode;
  };

  // Gửi thông điệp kết nối ban đầu
  res.write(`data: ${JSON.stringify({ type: 'CONNECTED', timestamp: new Date().toISOString() })}\n\n`);

  const onCreated = (tx: any) => {
    if (!canReceiveForStudent(tx?.studentCode)) return;
    res.write(`data: ${JSON.stringify({ type: 'TRANSACTION_CREATED', data: tx })}\n\n`);
  };
  const onApproved = (tx: any) => {
    if (!canReceiveForStudent(tx?.studentCode)) return;
    res.write(`data: ${JSON.stringify({ type: 'TRANSACTION_APPROVED', data: tx })}\n\n`);
  };
  const onRejected = (tx: any) => {
    if (!canReceiveForStudent(tx?.studentCode)) return;
    res.write(`data: ${JSON.stringify({ type: 'TRANSACTION_REJECTED', data: tx })}\n\n`);
  };
  const onCancelled = (payload: any) => {
    if (!canReceiveForStudent(payload?.original?.studentCode)) return;
    res.write(`data: ${JSON.stringify({ type: 'TRANSACTION_CANCELLED', data: payload })}\n\n`);
  };
  const onMonthlyUpdated = (acc: any) => {
    if (!canReceiveForStudent(acc?.studentCode)) return;
    res.write(`data: ${JSON.stringify({ type: 'MONTHLY_UPDATED', data: acc })}\n\n`);
  };
  const onMonthLocked = (month: any) => {
    res.write(`data: ${JSON.stringify({ type: 'MONTH_LOCKED', data: month })}\n\n`);
  };
  const onAppealUpdated = (appeal: any) => {
    if (!canReceiveForStudent(appeal?.studentCode)) return;
    res.write(`data: ${JSON.stringify({ type: 'APPEAL_UPDATED', data: appeal })}\n\n`);
  };
  const onCriteriaUpdated = (payload: any) => {
    res.write(`data: ${JSON.stringify({ type: 'CRITERIA_UPDATED', data: payload })}\n\n`);
  };
  const onStudentSynced = (payload: any) => {
    if (payload?.maSV && !canReceiveForStudent(payload.maSV)) return;
    res.write(`data: ${JSON.stringify({ type: 'STUDENT_SYNCED', data: payload })}\n\n`);
  };

  trainingEventBus.on('score.transaction.created', onCreated);
  trainingEventBus.on('score.transaction.approved', onApproved);
  trainingEventBus.on('score.transaction.rejected', onRejected);
  trainingEventBus.on('score.transaction.cancelled', onCancelled);
  trainingEventBus.on('score.monthly.updated', onMonthlyUpdated);
  trainingEventBus.on('score.month.locked', onMonthLocked);
  trainingEventBus.on('score.appeal.updated', onAppealUpdated);
  trainingEventBus.on('score.criteria.updated', onCriteriaUpdated);
  trainingEventBus.on('score.student.synced', onStudentSynced);

  // Heartbeat ping mỗi 25s để giữ kết nối không bị timeout
  const pingInterval = setInterval(() => {
    res.write(': ping\n\n');
  }, 25000);

  req.on('close', () => {
    clearInterval(pingInterval);
    trainingEventBus.off('score.transaction.created', onCreated);
    trainingEventBus.off('score.transaction.approved', onApproved);
    trainingEventBus.off('score.transaction.rejected', onRejected);
    trainingEventBus.off('score.transaction.cancelled', onCancelled);
    trainingEventBus.off('score.monthly.updated', onMonthlyUpdated);
    trainingEventBus.off('score.month.locked', onMonthLocked);
    trainingEventBus.off('score.appeal.updated', onAppealUpdated);
    trainingEventBus.off('score.criteria.updated', onCriteriaUpdated);
    trainingEventBus.off('score.student.synced', onStudentSynced);
  });
});

// ==========================================
// 2. CẤU HÌNH QUY CHẾ, NHÓM ĐIỂM, TIÊU CHÍ
// ==========================================
trainingPointRouter.get('/policies', async (_req: Request, res: Response) => {
  try {
    await ensureTrainingEngineFresh();
    return res.json({ success: true, data: getPolicies() });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 500);
  }
});

trainingPointRouter.get('/categories', async (req: Request, res: Response) => {
  try {
    await ensureTrainingEngineFresh();
    const policyId = cleanQueryParam(req.query.policyId);
    return res.json({ success: true, data: getCategories(policyId) });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 500);
  }
});

trainingPointRouter.get('/base-configs', async (req: Request, res: Response) => {
  try {
    await ensureTrainingEngineFresh();
    const policyId = cleanQueryParam(req.query.policyId);
    return res.json({ success: true, data: getBaseConfigs(policyId) });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 500);
  }
});

trainingPointRouter.get('/classifications', async (req: Request, res: Response) => {
  try {
    await ensureTrainingEngineFresh();
    const policyId = cleanQueryParam(req.query.policyId);
    return res.json({ success: true, data: getClassifications(policyId) });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 500);
  }
});

trainingPointRouter.get('/officer-roles', async (_req: Request, res: Response) => {
  try {
    await ensureTrainingEngineFresh();
    return res.json({ success: true, data: getOfficerRoles() });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 500);
  }
});

trainingPointRouter.get('/officer-assignments', async (req: Request, res: Response) => {
  try {
    await ensureTrainingEngineFresh();
    const classId = cleanQueryParam(req.query.classId);
    const studentCode = cleanQueryParam(req.query.studentCode);
    const academicYear = cleanQueryParam(req.query.academicYear);
    return res.json({
      success: true,
      data: getOfficerAssignments({
        classId,
        studentCode,
        academicYear,
      }),
    });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 500);
  }
});

trainingPointRouter.post('/officer-assignments', requirePortalPermission('canEvaluateTraining'), async (req: PortalAuthRequest, res: Response) => {
  try {
    const { studentCode, classId, roleId, validFrom, validTo, note } = req.body;
    if (!studentCode || !roleId) {
      return res.status(400).json({ success: false, message: 'Thiếu sinh viên hoặc chức vụ được phân công' });
    }
    const created = await createOfficerAssignment({
      studentCode,
      classId,
      roleId,
      validFrom,
      validTo,
      note,
      assignedBy: req.authUser?.username || 'admin',
    });
    return res.status(201).json({ success: true, message: 'Phân công cán bộ lớp thành công', data: created });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 500);
  }
});

trainingPointRouter.get('/criteria', async (req: Request, res: Response) => {
  try {
    await ensureTrainingEngineFresh();
    const categoryId = cleanQueryParam(req.query.categoryId);
    const activeOnly = cleanQueryParam(req.query.activeOnly);
    return res.json({
      success: true,
      data: getCriteria({
        categoryId,
        activeOnly: activeOnly === 'true',
      }),
    });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 500);
  }
});

trainingPointRouter.post('/criteria', requirePortalRoles('ADMIN'), async (req: PortalAuthRequest, res: Response) => {
  try {
    const created = await createCriterion(req.body, req.authUser?.username || 'admin');
    return res.status(201).json({
      success: true,
      message: 'Đã thêm mới tiêu chí rèn luyện thành công.',
      data: created,
    });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 400, 'Không thể thêm tiêu chí.');
  }
});

trainingPointRouter.put('/criteria/:id', requirePortalRoles('ADMIN'), async (req: PortalAuthRequest, res: Response) => {
  try {
    const updated = await updateCriterion(req.params.id, req.body, req.authUser?.username || 'admin');
    return res.json({
      success: true,
      message: 'Đã cập nhật tiêu chí rèn luyện thành công.',
      data: updated,
    });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 400, 'Không thể cập nhật tiêu chí.');
  }
});

trainingPointRouter.delete('/criteria/:id', requirePortalRoles('ADMIN'), async (req: PortalAuthRequest, res: Response) => {
  try {
    const result = await deleteCriterion(req.params.id, req.authUser?.username || 'admin');
    return res.json({
      success: true,
      message: 'Đã xóa tiêu chí rèn luyện thành công.',
      data: result.deleted,
    });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 400, 'Không thể xóa tiêu chí.');
  }
});

trainingPointRouter.get('/months', async (req: Request, res: Response) => {
  try {
    await ensureTrainingEngineFresh();
    const academicYear = cleanQueryParam(req.query.academicYear);
    const storedMonths = getTrainingMonths(academicYear);
    const monthMap = new Map<string, TrainingMonth>();

    for (const item of storedMonths) {
      monthMap.set(`${item.year}-${item.month}`, item);
    }

    const dbRecords = await getAllRenLuyen();
    for (const r of dbRecords) {
      const m = Number(r.thang);
      const y = Number(r.nam);
      if (!m || !y) continue;
      const computedAcademicYear = r.namHoc || (m >= 8 ? `${y}-${y + 1}` : `${y - 1}-${y}`);
      if (academicYear && computedAcademicYear !== academicYear) continue;
      const key = `${y}-${m}`;
      if (!monthMap.has(key)) {
        monthMap.set(key, {
          id: `M-${y}-${String(m).padStart(2, '0')}`,
          month: m,
          year: y,
          semester: r.hocKy || (m >= 8 ? 'HK1' : 'HK2'),
          academicYear: computedAcademicYear,
          status: 'OPEN',
          isApplied: true,
        });
      }
    }

    const merged = Array.from(monthMap.values()).sort((a, b) => b.year - a.year || b.month - a.month);
    return res.json({ success: true, data: merged });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 500);
  }
});

trainingPointRouter.put('/months/:month/:year/status', requirePortalPermission('canEvaluateTraining'), async (req: PortalAuthRequest, res: Response) => {
  try {
    const month = parseInt(req.params.month, 10);
    const year = parseInt(req.params.year, 10);
    const { status, reopenReason } = req.body;
    if (!status) {
      return res.status(400).json({ success: false, message: 'Thiếu trạng thái tháng' });
    }
    const updated = await updateMonthStatus(month, year, status, req.authUser?.username || 'admin', reopenReason);
    return res.json({ success: true, message: `Tháng ${month}/${year} đã chuyển sang trạng thái: ${status}`, data: updated });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 500);
  }
});

// ==========================================
// 3. TỔNG HỢP ĐIỂM THÁNG & CÁ NHÂN (100% READ-ONLY, ZERO WRITE SIDE EFFECTS)
// ==========================================
trainingPointRouter.get('/monthly-accounts', async (req: PortalAuthRequest, res: Response) => {
  try {
    await ensureTrainingEngineFresh();
    const monthStr = cleanQueryParam(req.query.month);
    const yearStr = cleanQueryParam(req.query.year);
    const classId = cleanQueryParam(req.query.classId);
    const studentCode = cleanQueryParam(req.query.studentCode);
    const parsedMonth = monthStr ? parseInt(monthStr, 10) : NaN;
    const parsedYear = yearStr ? parseInt(yearStr, 10) : NaN;
    const m = Number.isFinite(parsedMonth) ? parsedMonth : new Date().getMonth() + 1;
    const y = Number.isFinite(parsedYear) ? parsedYear : new Date().getFullYear();
    const isStudent = req.authUser?.role === 'STUDENT';
    const ownCode = (req.authUser?.studentCode || req.authUser?.username || '').trim().toLowerCase();

    // Lấy danh sách sinh viên phù hợp (Anti-IDOR: sinh viên chỉ xem tài khoản của chính mình)
    let studentList = await getAllSinhVien();
    if (isStudent) {
      studentList = studentList.filter((s) => s.maSV.trim().toLowerCase() === ownCode);
    } else {
      if (classId) {
        const targetClass = classId.toLowerCase();
        studentList = studentList.filter((s) => (s.lop || '').trim().toLowerCase() === targetClass);
      }
      if (studentCode) {
        const targetCode = studentCode.toLowerCase();
        studentList = studentList.filter((s) => s.maSV.trim().toLowerCase() === targetCode);
      }
    }

    const dbRenLuyen = await getAllRenLuyen(undefined, m, y);
    const renLuyenByCode = new Map<string, RenLuyen>();
    for (const rl of dbRenLuyen) {
      if (rl.maSV) {
        renLuyenByCode.set(rl.maSV.trim().toLowerCase(), rl);
      }
    }

    const approvedTxs = getTransactions({ month: m, year: y, status: 'APPROVED' });
    const studentsWithApprovedTxs = new Set(
      approvedTxs.map((tx) => (tx.studentCode || '').trim().toLowerCase())
    );

    const accounts = studentList.map((st) => {
      const baseAccount = computeStudentMonthlyScoreReadOnly(st.maSV, m, y, st.hoTen, st.lop);
      const codeKey = st.maSV.trim().toLowerCase();
      return reconcileAccountWithRenLuyen(
        baseAccount,
        renLuyenByCode.get(codeKey),
        studentsWithApprovedTxs.has(codeKey)
      );
    });

    return res.json({
      success: true,
      data: accounts,
      total: accounts.length,
      month: m,
      year: y,
    });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 500);
  }
});

trainingPointRouter.get('/student-scorecard', async (req: PortalAuthRequest, res: Response) => {
  try {
    await ensureTrainingEngineFresh();
    const studentCode = cleanQueryParam(req.query.studentCode);
    const monthStr = cleanQueryParam(req.query.month);
    const yearStr = cleanQueryParam(req.query.year);
    if (!studentCode) {
      return res.status(400).json({ success: false, message: 'Thiếu mã sinh viên' });
    }
    if (req.authUser?.role === 'STUDENT') {
      const ownCode = (req.authUser.studentCode || req.authUser.username || '').trim().toLowerCase();
      if (studentCode.toLowerCase() !== ownCode) {
        return res.status(403).json({ success: false, message: 'Bạn chỉ được phép xem bảng điểm rèn luyện của chính mình.' });
      }
    }
    const parsedMonth = monthStr ? parseInt(monthStr, 10) : NaN;
    const parsedYear = yearStr ? parseInt(yearStr, 10) : NaN;
    const m = Number.isFinite(parsedMonth) ? parsedMonth : new Date().getMonth() + 1;
    const y = Number.isFinite(parsedYear) ? parsedYear : new Date().getFullYear();

    const [studentObj, dbRecords] = await Promise.all([
      getSinhVienByMaSV(studentCode),
      getAllRenLuyen(studentCode, m, y),
    ]);

    const baseAccount = computeStudentMonthlyScoreReadOnly(
      studentCode,
      m,
      y,
      studentObj?.hoTen,
      studentObj?.lop
    );

    const transactions = getTransactions({ studentCode, month: m, year: y });
    const hasApprovedTxs = transactions.some((tx) => tx.status === 'APPROVED');
    const account = reconcileAccountWithRenLuyen(baseAccount, dbRecords[0], hasApprovedTxs);

    return res.json({
      success: true,
      data: {
        account,
        transactions,
      },
    });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 500);
  }
});

// ==========================================
// 4. GIAO DỊCH ĐIỂM (TẠO, DUYỆT, TỪ CHỐI, HỦY)
// ==========================================
trainingPointRouter.get('/transactions', async (req: PortalAuthRequest, res: Response) => {
  try {
    await ensureTrainingEngineFresh();
    const studentCode = cleanQueryParam(req.query.studentCode);
    const classId = cleanQueryParam(req.query.classId);
    const monthStr = cleanQueryParam(req.query.month);
    const yearStr = cleanQueryParam(req.query.year);
    const status = cleanQueryParam(req.query.status);
    const isStudent = req.authUser?.role === 'STUDENT';
    const ownCode = req.authUser?.studentCode || req.authUser?.username;
    const parsedMonth = monthStr ? parseInt(monthStr, 10) : undefined;
    const parsedYear = yearStr ? parseInt(yearStr, 10) : undefined;
    const list = getTransactions({
      studentCode: isStudent ? ownCode : studentCode,
      classId: isStudent ? undefined : classId,
      month: parsedMonth && Number.isFinite(parsedMonth) ? parsedMonth : undefined,
      year: parsedYear && Number.isFinite(parsedYear) ? parsedYear : undefined,
      status: status as any,
    });
    return res.json({ success: true, data: list, total: list.length });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 500);
  }
});

trainingPointRouter.post('/transactions', requirePortalPermission('canEvaluateTraining'), async (req: PortalAuthRequest, res: Response) => {
  try {
    const tx = await createTransaction({
      ...req.body,
      createdBy: req.authUser?.username || 'admin',
      createdByName: req.authUser?.fullName || req.authUser?.username || 'Quản trị viên',
    });
    return res.status(201).json({
      success: true,
      message: tx.status === 'APPROVED' ? 'Đã cộng/trừ điểm thành công' : 'Đã gửi giao dịch điểm chờ duyệt',
      data: tx,
    });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 400);
  }
});

// Nhập điểm hàng loạt theo sự kiện
trainingPointRouter.post('/transactions/batch', requirePortalPermission('canEvaluateTraining'), async (req: PortalAuthRequest, res: Response) => {
  try {
    const { students, criterionId, month, year, occurredAt, note, evidenceUrl, autoSubmit } = req.body;
    if (!Array.isArray(students) || students.length === 0) {
      return res.status(400).json({ success: false, message: 'Danh sách sinh viên trống' });
    }
    if (!criterionId) {
      return res.status(400).json({ success: false, message: 'Chưa chọn tiêu chí rèn luyện' });
    }

    const createdList: any[] = [];
    const errors: any[] = [];

    for (const s of students) {
      try {
        const tx = await createTransaction({
          studentCode: s.studentCode || s.maSV,
          studentName: s.studentName || s.hoTen,
          classId: s.classId || s.lop || 'Chưa phân lớp',
          month: month || 11,
          year: year || 2026,
          criterionId,
          occurredAt,
          occurrences: s.occurrences || 1,
          pointsPerOccurrence: s.pointsPerOccurrence,
          note: s.note || note,
          evidenceUrl,
          createdBy: req.authUser?.username || 'admin',
          createdByName: req.authUser?.fullName || req.authUser?.username || 'Quản trị viên',
          autoSubmit: autoSubmit !== undefined ? autoSubmit : true,
        });
        createdList.push(tx);
      } catch (err: any) {
        if (isServiceUnavailableError(err)) {
          throw err;
        }
        errors.push({ studentCode: s.studentCode || s.maSV, error: err.message });
      }
    }

    return res.json({
      success: true,
      message: `Đã nhập điểm thành công cho ${createdList.length} sinh viên${errors.length > 0 ? `, ${errors.length} lỗi` : ''}`,
      createdCount: createdList.length,
      data: createdList,
      errors: errors.length > 0 ? errors : undefined,
    });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 500);
  }
});

trainingPointRouter.put('/transactions/:id/approve', requirePortalPermission('canEvaluateTraining'), async (req: PortalAuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const tx = await approveTransaction(id, req.authUser?.username || 'admin', req.authUser?.fullName);
    return res.json({ success: true, message: 'Đã duyệt giao dịch điểm thành công và tính lại điểm tháng', data: tx });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 400);
  }
});

trainingPointRouter.put('/transactions/:id/reject', requirePortalPermission('canEvaluateTraining'), async (req: PortalAuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;
    const tx = await rejectTransaction(id, req.authUser?.username || 'admin', reason || 'Không đủ điều kiện / thiếu minh chứng');
    return res.json({ success: true, message: 'Đã từ chối giao dịch điểm', data: tx });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 400);
  }
});

trainingPointRouter.put('/transactions/:id/cancel', requirePortalPermission('canEvaluateTraining'), async (req: PortalAuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { reason, createReversal } = req.body;
    const result = await cancelTransaction(id, req.authUser?.username || 'admin', reason || 'Hủy giao dịch theo yêu cầu', createReversal);
    return res.json({
      success: true,
      message: result.reversal ? 'Đã hủy giao dịch và tạo giao dịch đảo ngược để bù trừ điểm' : 'Đã hủy giao dịch điểm',
      data: result,
    });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 400);
  }
});

// ==========================================
// 5. KHIẾU NẠI & PHẢN HỒI
// ==========================================
trainingPointRouter.get('/appeals', async (req: PortalAuthRequest, res: Response) => {
  try {
    await ensureTrainingEngineFresh();
    const studentCode = cleanQueryParam(req.query.studentCode);
    const status = cleanQueryParam(req.query.status);
    const isStudent = req.authUser?.role === 'STUDENT';
    const ownCode = req.authUser?.studentCode || req.authUser?.username;
    const list = getAppeals({
      studentCode: isStudent ? ownCode : studentCode,
      status,
    });
    return res.json({ success: true, data: list, total: list.length });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 500);
  }
});

trainingPointRouter.post('/appeals', async (req: PortalAuthRequest, res: Response) => {
  try {
    const { studentCode, title, reason, transactionId, month, year, evidenceUrl } = req.body;
    if (!studentCode || !reason) {
      return res.status(400).json({ success: false, message: 'Thiếu mã sinh viên hoặc lý do khiếu nại' });
    }
    if (req.authUser?.role === 'STUDENT') {
      const ownCode = (req.authUser.studentCode || req.authUser.username || '').trim().toLowerCase();
      if (String(studentCode).trim().toLowerCase() !== ownCode) {
        return res.status(403).json({ success: false, message: 'Sinh viên chỉ được gửi khiếu nại cho chính mình.' });
      }
    }
    const created = await createAppeal({
      studentCode,
      title: title || 'Khiếu nại điểm rèn luyện',
      reason,
      transactionId,
      month: month || 11,
      year: year || 2026,
      evidenceUrl,
    });
    return res.status(201).json({ success: true, message: 'Đã gửi khiếu nại thành công đến Ban cố vấn học tập', data: created });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 500);
  }
});

trainingPointRouter.put('/appeals/:id/resolve', requirePortalPermission('canEvaluateTraining'), async (req: PortalAuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { status, replyNote } = req.body;
    if (!status || (status !== 'ACCEPTED' && status !== 'REJECTED')) {
      return res.status(400).json({ success: false, message: 'Trạng thái giải quyết không hợp lệ' });
    }
    const updated = await resolveAppeal(id, status, replyNote || '', req.authUser?.username || 'admin');
    return res.json({ success: true, message: `Đã phản hồi khiếu nại (${status})`, data: updated });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 400);
  }
});
