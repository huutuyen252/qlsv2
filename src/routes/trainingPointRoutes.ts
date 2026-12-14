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
  ensureStandardAttendanceCriteriaInMemory,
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
  getAllDiemDanh,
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
import { DiemDanh, RenLuyen } from '../types';
import {
  MonthlyActivitySummary,
  MonthlyAttendanceSummary,
  MonthlyScoreAccount,
  PeriodMonthlyBreakdownItem,
  PeriodSemesterRollup,
  QuarterlyScoreSummary,
  ScoreTransaction,
  StudentPeriodSummaryRow,
  TrainingMonth,
} from '../types/trainingPoint';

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

const ATTENDANCE_CRITERIA_CODES = new Set([
  'KL_VANG_KP',
  'KL_DI_TRE',
  'CC_VANG_CP',
  'CC_CHUYEN_CAN',
]);

const parseDateMonthYear = (dateStr?: string): { month: number; year: number } | null => {
  if (!dateStr) return null;
  const isoMatch = String(dateStr).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    return { year: parseInt(isoMatch[1], 10), month: parseInt(isoMatch[2], 10) };
  }
  const parsed = new Date(dateStr);
  if (isNaN(parsed.getTime())) return null;
  return { month: parsed.getMonth() + 1, year: parsed.getFullYear() };
};

const round1 = (val: number): number => Math.round(val * 10) / 10;

const buildAttendanceAndActivitySummaries = (
  studentAttendanceRecords: DiemDanh[],
  studentTransactions: ScoreTransaction[]
): {
  attendanceSummary: MonthlyAttendanceSummary;
  activitySummary: MonthlyActivitySummary;
} => {
  let unexcusedCount = 0;
  let excusedCount = 0;
  let totalMissedPeriods = 0;

  const cleanRecords = studentAttendanceRecords
    .filter((r) => (Number(r.soTietNghi) || 0) > 0)
    .map((r) => {
      const missed = Number(r.soTietNghi) || 0;
      totalMissedPeriods += missed;
      if (r.coPhep) {
        excusedCount += 1;
      } else {
        unexcusedCount += 1;
      }
      return {
        id: r.id,
        maMH: r.maMH || '',
        tenMH: r.tenMH || r.maMH || '',
        ngay: r.ngay || '',
        soTietNghi: missed,
        coPhep: Boolean(r.coPhep),
        ghiChu: r.ghiChu || undefined,
      };
    })
    .sort((a, b) => (b.ngay || '').localeCompare(a.ngay || ''));

  const attendanceDelta = studentTransactions
    .filter(
      (tx) =>
        tx.status === 'APPROVED' &&
        (ATTENDANCE_CRITERIA_CODES.has((tx.criterionCode || '').toUpperCase()) ||
          (tx.note || '').includes('[SYNC-DIEMDANH:'))
    )
    .reduce((sum, tx) => sum + (Number(tx.totalPointsDelta) || 0), 0);

  const activityTxs = studentTransactions.filter(
    (tx) =>
      (tx.categoryId === 'CAT_ACTIVITY' || tx.categoryCode === 'CAT_ACTIVITY') &&
      tx.status !== 'CANCELLED' &&
      tx.status !== 'REJECTED'
  );
  const approvedActivityTxs = activityTxs.filter((tx) => tx.status === 'APPROVED');

  return {
    attendanceSummary: {
      unexcusedCount,
      excusedCount,
      totalMissedPeriods,
      attendanceDelta: round1(attendanceDelta),
      records: cleanRecords,
    },
    activitySummary: {
      activityCount: activityTxs.length,
      approvedCount: approvedActivityTxs.length,
      approvedOccurrences: approvedActivityTxs.reduce((s, tx) => s + (Number(tx.occurrences) || 1), 0),
      activityDelta: round1(approvedActivityTxs.reduce((s, tx) => s + (Number(tx.totalPointsDelta) || 0), 0)),
      items: activityTxs.map((tx) => ({
        id: tx.id,
        criterionCode: tx.criterionCode,
        criterionName: tx.criterionName,
        occurredAt: tx.occurredAt,
        occurrences: Number(tx.occurrences) || 1,
        totalPointsDelta: Number(tx.totalPointsDelta) || 0,
        note: tx.note,
        status: tx.status,
      })),
    },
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

    const [dbRenLuyen, allAttendance] = await Promise.all([
      getAllRenLuyen(undefined, m, y),
      getAllDiemDanh(),
    ]);
    const renLuyenByCode = new Map<string, RenLuyen>();
    for (const rl of dbRenLuyen) {
      if (rl.maSV) {
        renLuyenByCode.set(rl.maSV.trim().toLowerCase(), rl);
      }
    }

    const attendanceByCode = new Map<string, DiemDanh[]>();
    for (const att of allAttendance) {
      const parsed = parseDateMonthYear(att.ngay);
      if (!parsed || parsed.month !== m || parsed.year !== y || !att.maSV) continue;
      const key = att.maSV.trim().toLowerCase();
      const arr = attendanceByCode.get(key) || [];
      arr.push(att);
      attendanceByCode.set(key, arr);
    }

    const monthTxs = getTransactions({ month: m, year: y });
    const txsByCode = new Map<string, ScoreTransaction[]>();
    const studentsWithApprovedTxs = new Set<string>();
    for (const tx of monthTxs) {
      const key = (tx.studentCode || '').trim().toLowerCase();
      if (!key) continue;
      const arr = txsByCode.get(key) || [];
      arr.push(tx);
      txsByCode.set(key, arr);
      if (tx.status === 'APPROVED') {
        studentsWithApprovedTxs.add(key);
      }
    }

    const accounts = studentList.map((st) => {
      const baseAccount = computeStudentMonthlyScoreReadOnly(st.maSV, m, y, st.hoTen, st.lop);
      const codeKey = st.maSV.trim().toLowerCase();
      const reconciled = reconcileAccountWithRenLuyen(
        baseAccount,
        renLuyenByCode.get(codeKey),
        studentsWithApprovedTxs.has(codeKey)
      );
      const summaries = buildAttendanceAndActivitySummaries(
        attendanceByCode.get(codeKey) || [],
        txsByCode.get(codeKey) || []
      );
      return {
        ...reconciled,
        ...summaries,
      };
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

    const [studentObj, dbRecords, studentAttendance] = await Promise.all([
      getSinhVienByMaSV(studentCode),
      getAllRenLuyen(studentCode, m, y),
      getAllDiemDanh(studentCode),
    ]);

    const monthAttendance = studentAttendance.filter((att) => {
      const parsed = parseDateMonthYear(att.ngay);
      return parsed && parsed.month === m && parsed.year === y;
    });

    const baseAccount = computeStudentMonthlyScoreReadOnly(
      studentCode,
      m,
      y,
      studentObj?.hoTen,
      studentObj?.lop
    );

    const transactions = getTransactions({ studentCode, month: m, year: y });
    const hasApprovedTxs = transactions.some((tx) => tx.status === 'APPROVED');
    const reconciled = reconcileAccountWithRenLuyen(baseAccount, dbRecords[0], hasApprovedTxs);
    const summaries = buildAttendanceAndActivitySummaries(monthAttendance, transactions);
    const account: MonthlyScoreAccount = {
      ...reconciled,
      ...summaries,
    };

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
// 3B. ĐỒNG BỘ CHUYÊN CẦN / ĐIỂM DANH VÀO ĐIỂM RÈN LUYỆN (IDEMPOTENT, TUÂN THỦ QUY CHẾ)
// ==========================================
trainingPointRouter.post(
  '/sync-attendance',
  requirePortalPermission('canEvaluateTraining'),
  async (req: PortalAuthRequest, res: Response) => {
    try {
      await ensureTrainingEngineFresh();
      ensureStandardAttendanceCriteriaInMemory();

      const month = Number(req.body?.month);
      const year = Number(req.body?.year);
      const classId = typeof req.body?.classId === 'string' ? req.body.classId.trim() : '';
      const awardPerfectAttendance = Boolean(req.body?.awardPerfectAttendance);

      if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(year) || year < 2000 || year > 2100) {
        return res.status(400).json({ success: false, message: 'Tháng/Năm đồng bộ điểm danh không hợp lệ.' });
      }

      const monthMeta = getTrainingMonths().find((item) => item.month === month && item.year === year);
      if (monthMeta?.status === 'LOCKED') {
        return res.status(400).json({
          success: false,
          message: `Tháng ${month}/${year} đã bị khóa sổ (LOCKED). Không thể đồng bộ điểm chuyên cần.`,
        });
      }

      const allCriteria = getCriteria({ activeOnly: false });
      const unexcusedCriterion = allCriteria.find((c) => c.code === 'KL_VANG_KP' || c.id === 'CRI-KL-02');
      const excusedCriterion = allCriteria.find((c) => c.code === 'CC_VANG_CP' || c.id === 'CRI-CC-02');
      const perfectCriterion = allCriteria.find((c) => c.code === 'CC_CHUYEN_CAN' || c.id === 'CRI-CC-01');

      if (!unexcusedCriterion || !excusedCriterion) {
        return res.status(400).json({
          success: false,
          message: 'Không tìm thấy bộ tiêu chí chuyên cần (KL_VANG_KP / CC_VANG_CP) trong quy chế hiện hành.',
        });
      }

      const [allStudents, allAttendance] = await Promise.all([
        getAllSinhVien(),
        getAllDiemDanh(),
      ]);

      const scopedStudents = classId
        ? allStudents.filter((s) => (s.lop || '').trim().toLowerCase() === classId.toLowerCase())
        : allStudents;

      const attByStudent = new Map<string, DiemDanh[]>();
      for (const rec of allAttendance) {
        const parsed = parseDateMonthYear(rec.ngay);
        if (!parsed || parsed.month !== month || parsed.year !== year || !rec.maSV) continue;
        const key = rec.maSV.trim().toLowerCase();
        const arr = attByStudent.get(key) || [];
        arr.push(rec);
        attByStudent.set(key, arr);
      }

      const mm = String(month).padStart(2, '0');
      const actor = req.authUser?.username || 'admin';
      const actorName = req.authUser?.fullName || actor;
      const semester = month >= 8 ? 'HK1' : 'HK2';
      const academicYear = month >= 8 ? `${year}-${year + 1}` : `${year - 1}-${year}`;
      const occurredAt = `${year}-${mm}-28 17:00`;

      let createdCount = 0;
      let updatedCount = 0;
      let skippedCount = 0;
      const syncedStudents: string[] = [];

      const syncOneKind = async (params: {
        student: { maSV: string; hoTen: string; lop: string };
        marker: string;
        targetOccurrences: number;
        criterion: { id: string; maxOccurrencesPerMonth?: number };
        noteText: string;
        existingMonthTxs: ScoreTransaction[];
      }) => {
        const cappedOccurrences =
          params.criterion.maxOccurrencesPerMonth && params.targetOccurrences > 0
            ? Math.min(params.targetOccurrences, params.criterion.maxOccurrencesPerMonth)
            : params.targetOccurrences;

        const existing = params.existingMonthTxs.filter(
          (tx) =>
            tx.status !== 'CANCELLED' &&
            tx.status !== 'REJECTED' &&
            (tx.note || '').includes(params.marker)
        );

        if (cappedOccurrences <= 0) {
          for (const oldTx of existing) {
            await cancelTransaction(oldTx.id, actor, 'Cập nhật lại dữ liệu đồng bộ điểm danh', false);
            updatedCount += 1;
          }
          return;
        }

        const alreadyExact = existing.find(
          (tx) => tx.status === 'APPROVED' && Number(tx.occurrences) === cappedOccurrences
        );
        if (alreadyExact && existing.length === 1) {
          skippedCount += 1;
          return;
        }

        for (const oldTx of existing) {
          await cancelTransaction(oldTx.id, actor, 'Cập nhật lại số buổi vắng từ sổ Điểm danh', false);
        }

        await createTransaction({
          studentCode: params.student.maSV,
          studentName: params.student.hoTen,
          classId: params.student.lop || 'Chưa phân lớp',
          month,
          year,
          semester,
          academicYear,
          criterionId: params.criterion.id,
          occurredAt,
          occurrences: cappedOccurrences,
          note: `${params.marker} ${params.noteText}`,
          createdBy: actor,
          createdByName: actorName,
          forceApprove: true,
        });

        if (existing.length > 0) {
          updatedCount += 1;
        } else {
          createdCount += 1;
        }
        syncedStudents.push(params.student.maSV);
      };

      for (const st of scopedStudents) {
        const codeKey = st.maSV.trim().toLowerCase();
        const records = (attByStudent.get(codeKey) || []).filter((r) => (Number(r.soTietNghi) || 0) > 0);
        const unexcusedCount = records.filter((r) => !r.coPhep).length;
        const excusedCount = records.filter((r) => Boolean(r.coPhep)).length;
        const totalMissedPeriods = records.reduce((s, r) => s + (Number(r.soTietNghi) || 0), 0);

        const existingMonthTxs = getTransactions({ studentCode: st.maSV, month, year });

        await syncOneKind({
          student: st,
          marker: `[SYNC-DIEMDANH:${year}-${mm}:UNEXCUSED]`,
          targetOccurrences: unexcusedCount,
          criterion: unexcusedCriterion,
          noteText: `Đồng bộ điểm danh tháng ${month}/${year}: ${unexcusedCount} buổi vắng không phép (${totalMissedPeriods} tiết nghỉ).`,
          existingMonthTxs,
        });

        await syncOneKind({
          student: st,
          marker: `[SYNC-DIEMDANH:${year}-${mm}:EXCUSED]`,
          targetOccurrences: excusedCount,
          criterion: excusedCriterion,
          noteText: `Đồng bộ điểm danh tháng ${month}/${year}: ${excusedCount} buổi nghỉ có phép.`,
          existingMonthTxs,
        });

        if (perfectCriterion) {
          const shouldAwardPerfect = awardPerfectAttendance && unexcusedCount === 0 && excusedCount === 0;
          await syncOneKind({
            student: st,
            marker: `[SYNC-DIEMDANH:${year}-${mm}:PERFECT]`,
            targetOccurrences: shouldAwardPerfect ? 1 : 0,
            criterion: perfectCriterion,
            noteText: `Chuyên cần đầy đủ tháng ${month}/${year} (0 buổi vắng theo sổ Điểm danh).`,
            existingMonthTxs,
          });
        }
      }

      return res.json({
        success: true,
        message: `Đã đồng bộ chuyên cần tháng ${month}/${year}: thêm mới ${createdCount}, cập nhật ${updatedCount}, giữ nguyên ${skippedCount} mục đã khớp.`,
        data: {
          month,
          year,
          classId: classId || 'ALL',
          totalStudentsScanned: scopedStudents.length,
          createdCount,
          updatedCount,
          skippedCount,
          syncedStudents: Array.from(new Set(syncedStudents)),
        },
      });
    } catch (error: any) {
      return sendTrainingRouteError(res, error, 400, 'Lỗi khi đồng bộ chuyên cần từ sổ Điểm danh.');
    }
  }
);

// ==========================================
// 3C. TỔNG HỢP ĐIỂM THEO THÁNG · QUÝ (Q1-Q4) · HỌC KỲ (HK1/HK2) · NĂM HỌC (100% READ-ONLY)
// ==========================================
trainingPointRouter.get('/period-summary', async (req: PortalAuthRequest, res: Response) => {
  try {
    await ensureTrainingEngineFresh();

    const now = new Date();
    const defaultStartYear = now.getMonth() + 1 >= 8 ? now.getFullYear() : now.getFullYear() - 1;
    const defaultAcademicYear = `${defaultStartYear}-${defaultStartYear + 1}`;
    const requestedYear = cleanQueryParam(req.query.academicYear) || defaultAcademicYear;
    const classId = cleanQueryParam(req.query.classId);
    const studentCode = cleanQueryParam(req.query.studentCode);

    const yearMatch = requestedYear.match(/^(\d{4})-(\d{4})$/);
    if (!yearMatch) {
      return res.status(400).json({
        success: false,
        message: 'Định dạng năm học không hợp lệ (ví dụ: 2025-2026).',
      });
    }
    const startYear = parseInt(yearMatch[1], 10);
    const endYear = parseInt(yearMatch[2], 10);

    const isStudent = req.authUser?.role === 'STUDENT';
    const ownCode = (req.authUser?.studentCode || req.authUser?.username || '').trim().toLowerCase();

    const [allStudents, allRenLuyen, allAttendance] = await Promise.all([
      getAllSinhVien(),
      getAllRenLuyen(),
      getAllDiemDanh(),
    ]);

    let studentList = allStudents;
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

    const storedMonths = getTrainingMonths();
    const allTransactions = getTransactions();

    // Collect available academic years dynamically
    const availableYearsSet = new Set<string>([defaultAcademicYear, requestedYear]);
    storedMonths.forEach((m) => m.academicYear && availableYearsSet.add(m.academicYear));
    allRenLuyen.forEach((r) => {
      const m = Number(r.thang);
      const y = Number(r.nam);
      if (r.namHoc) availableYearsSet.add(r.namHoc);
      else if (m >= 1 && m <= 12 && y >= 2000) {
        availableYearsSet.add(m >= 8 ? `${y}-${y + 1}` : `${y - 1}-${y}`);
      }
    });
    allTransactions.forEach((tx) => tx.academicYear && availableYearsSet.add(tx.academicYear));

    // Academic year month schedule: HK1 (T8-T12 startYear), HK2 (T1-T7 endYear)
    const academicMonthSlots: Array<{
      month: number;
      year: number;
      semester: 'HK1' | 'HK2';
      quarterKey: 'Q3' | 'Q4' | 'Q1' | 'Q2';
    }> = [
      { month: 8, year: startYear, semester: 'HK1', quarterKey: 'Q3' },
      { month: 9, year: startYear, semester: 'HK1', quarterKey: 'Q3' },
      { month: 10, year: startYear, semester: 'HK1', quarterKey: 'Q4' },
      { month: 11, year: startYear, semester: 'HK1', quarterKey: 'Q4' },
      { month: 12, year: startYear, semester: 'HK1', quarterKey: 'Q4' },
      { month: 1, year: endYear, semester: 'HK2', quarterKey: 'Q1' },
      { month: 2, year: endYear, semester: 'HK2', quarterKey: 'Q1' },
      { month: 3, year: endYear, semester: 'HK2', quarterKey: 'Q1' },
      { month: 4, year: endYear, semester: 'HK2', quarterKey: 'Q2' },
      { month: 5, year: endYear, semester: 'HK2', quarterKey: 'Q2' },
      { month: 6, year: endYear, semester: 'HK2', quarterKey: 'Q2' },
      { month: 7, year: endYear, semester: 'HK2', quarterKey: 'Q2' },
    ];

    const storedMonthMap = new Map<string, TrainingMonth>();
    for (const tm of storedMonths) {
      storedMonthMap.set(`${tm.year}-${tm.month}`, tm);
    }

    const renLuyenMap = new Map<string, RenLuyen>();
    for (const rl of allRenLuyen) {
      if (!rl.maSV || !rl.thang || !rl.nam) continue;
      renLuyenMap.set(`${rl.maSV.trim().toLowerCase()}|${rl.nam}-${rl.thang}`, rl);
    }

    const attMap = new Map<string, DiemDanh[]>();
    for (const att of allAttendance) {
      const parsed = parseDateMonthYear(att.ngay);
      if (!parsed || !att.maSV) continue;
      const key = `${att.maSV.trim().toLowerCase()}|${parsed.year}-${parsed.month}`;
      const arr = attMap.get(key) || [];
      arr.push(att);
      attMap.set(key, arr);
    }

    const txMap = new Map<string, ScoreTransaction[]>();
    for (const tx of allTransactions) {
      const key = `${(tx.studentCode || '').trim().toLowerCase()}|${tx.year}-${tx.month}`;
      const arr = txMap.get(key) || [];
      arr.push(tx);
      txMap.set(key, arr);
    }

    const aggregateMonths = (items: PeriodMonthlyBreakdownItem[]) => {
      const active = items.filter((it) => it.hasData && it.totalOfficialScore !== null);
      const count = active.length;
      const totalUnexcused = items.reduce((s, it) => s + it.unexcusedCount, 0);
      const totalExcused = items.reduce((s, it) => s + it.excusedCount, 0);
      const totalMissedPeriods = items.reduce((s, it) => s + it.totalMissedPeriods, 0);
      const totalActivities = items.reduce((s, it) => s + it.activityCount, 0);

      if (count === 0) {
        return {
          monthsCount: 0,
          averageScore: null as number | null,
          avgStudy: null as number | null,
          avgAttendanceDiscipline: null as number | null,
          avgActivity: null as number | null,
          totalUnexcused,
          totalExcused,
          totalMissedPeriods,
          totalActivities,
          classification: 'Chưa có dữ liệu',
        };
      }

      const avgScore = Math.min(
        100,
        Math.max(0, round1(active.reduce((s, it) => s + (it.totalOfficialScore || 0), 0) / count))
      );
      const avgStudy = round1(active.reduce((s, it) => s + (it.cat1Recognized || 0), 0) / count);
      const avgAttendanceDiscipline = round1(active.reduce((s, it) => s + (it.cat2Recognized || 0), 0) / count);
      const avgActivity = round1(active.reduce((s, it) => s + (it.cat3Recognized || 0), 0) / count);

      return {
        monthsCount: count,
        averageScore: avgScore,
        avgStudy,
        avgAttendanceDiscipline,
        avgActivity,
        totalUnexcused,
        totalExcused,
        totalMissedPeriods,
        totalActivities,
        classification: classifyTrainingScore(avgScore),
      };
    };

    const quarterDefs: Array<{
      quarterKey: 'Q3' | 'Q4' | 'Q1' | 'Q2';
      label: string;
      monthsLabel: string;
      semester: 'HK1' | 'HK2';
    }> = [
      { quarterKey: 'Q3', label: `Quý 3 (${startYear})`, monthsLabel: `T8–T9/${startYear}`, semester: 'HK1' },
      { quarterKey: 'Q4', label: `Quý 4 (${startYear})`, monthsLabel: `T10–T12/${startYear}`, semester: 'HK1' },
      { quarterKey: 'Q1', label: `Quý 1 (${endYear})`, monthsLabel: `T1–T3/${endYear}`, semester: 'HK2' },
      { quarterKey: 'Q2', label: `Quý 2 (${endYear})`, monthsLabel: `T4–T7/${endYear}`, semester: 'HK2' },
    ];

    const rows: StudentPeriodSummaryRow[] = studentList.map((st) => {
      const codeKey = st.maSV.trim().toLowerCase();
      let isOfficerAny = false;
      let officerRoleName: string | undefined;

      const months: PeriodMonthlyBreakdownItem[] = academicMonthSlots.map((slot) => {
        const ymKey = `${slot.year}-${slot.month}`;
        const studentYmKey = `${codeKey}|${ymKey}`;
        const tm = storedMonthMap.get(ymKey);
        const rl = renLuyenMap.get(studentYmKey);
        const txs = txMap.get(studentYmKey) || [];
        const atts = attMap.get(studentYmKey) || [];

        const hasApprovedTxs = txs.some((tx) => tx.status === 'APPROVED');
        const hasAnyRelevantTx = txs.some((tx) => tx.status === 'APPROVED' || tx.status === 'SUBMITTED');
        const hasAppliedMonth = Boolean(tm && tm.isApplied !== false);
        const hasData = Boolean(rl || hasAnyRelevantTx || hasAppliedMonth);

        const { attendanceSummary, activitySummary } = buildAttendanceAndActivitySummaries(atts, txs);

        if (!hasData) {
          return {
            month: slot.month,
            year: slot.year,
            semester: slot.semester,
            quarterKey: slot.quarterKey,
            hasData: false,
            cat1Recognized: null,
            cat2Recognized: null,
            cat3Recognized: null,
            totalOfficialScore: null,
            classification: 'Chưa có dữ liệu',
            unexcusedCount: attendanceSummary.unexcusedCount,
            excusedCount: attendanceSummary.excusedCount,
            totalMissedPeriods: attendanceSummary.totalMissedPeriods,
            attendanceDelta: attendanceSummary.attendanceDelta,
            activityCount: activitySummary.activityCount,
            activityDelta: activitySummary.activityDelta,
            monthStatus: tm?.status,
          };
        }

        const baseAcc = computeStudentMonthlyScoreReadOnly(st.maSV, slot.month, slot.year, st.hoTen, st.lop);
        const reconciled = reconcileAccountWithRenLuyen(baseAcc, rl, hasApprovedTxs);
        if (reconciled.isOfficer) {
          isOfficerAny = true;
          if (!officerRoleName && reconciled.officerRoleName) {
            officerRoleName = reconciled.officerRoleName;
          }
        }

        return {
          month: slot.month,
          year: slot.year,
          semester: slot.semester,
          quarterKey: slot.quarterKey,
          hasData: true,
          cat1Recognized: reconciled.cat1Recognized,
          cat2Recognized: reconciled.cat2Recognized,
          cat3Recognized: reconciled.cat3Recognized,
          totalOfficialScore: reconciled.totalOfficialScore,
          classification: reconciled.classification,
          unexcusedCount: attendanceSummary.unexcusedCount,
          excusedCount: attendanceSummary.excusedCount,
          totalMissedPeriods: attendanceSummary.totalMissedPeriods,
          attendanceDelta: attendanceSummary.attendanceDelta,
          activityCount: activitySummary.activityCount,
          activityDelta: activitySummary.activityDelta,
          monthStatus: tm?.status || 'OPEN',
        };
      });

      const quarters: QuarterlyScoreSummary[] = quarterDefs.map((qd) => {
        const qMonths = months.filter((m) => m.quarterKey === qd.quarterKey);
        const agg = aggregateMonths(qMonths);
        return {
          quarterKey: qd.quarterKey,
          label: qd.label,
          monthsLabel: qd.monthsLabel,
          semester: qd.semester,
          ...agg,
        };
      });

      const hk1Agg = aggregateMonths(months.filter((m) => m.semester === 'HK1'));
      const hk2Agg = aggregateMonths(months.filter((m) => m.semester === 'HK2'));

      const hk1Summary: PeriodSemesterRollup = {
        semester: 'HK1',
        label: `Học kỳ 1 (${requestedYear})`,
        ...hk1Agg,
      };
      const hk2Summary: PeriodSemesterRollup = {
        semester: 'HK2',
        label: `Học kỳ 2 (${requestedYear})`,
        ...hk2Agg,
      };

      const activeSemesters = [hk1Summary, hk2Summary].filter((s) => s.monthsCount > 0 && s.averageScore !== null);
      const allYearAgg = aggregateMonths(months);
      const yearAvgScore =
        activeSemesters.length === 0
          ? null
          : Math.min(
              100,
              Math.max(
                0,
                round1(
                  activeSemesters.reduce((sum, s) => sum + (s.averageScore || 0), 0) / activeSemesters.length
                )
              )
            );

      return {
        studentCode: st.maSV,
        studentName: st.hoTen,
        classId: st.lop || 'Chưa phân lớp',
        isOfficer: isOfficerAny,
        officerRoleName,
        academicYear: requestedYear,
        months,
        quarters,
        semesters: {
          HK1: hk1Summary,
          HK2: hk2Summary,
        },
        yearSummary: {
          semestersCount: activeSemesters.length,
          monthsCount: allYearAgg.monthsCount,
          averageScore: yearAvgScore,
          avgStudy: allYearAgg.avgStudy,
          avgAttendanceDiscipline: allYearAgg.avgAttendanceDiscipline,
          avgActivity: allYearAgg.avgActivity,
          totalUnexcused: allYearAgg.totalUnexcused,
          totalExcused: allYearAgg.totalExcused,
          totalMissedPeriods: allYearAgg.totalMissedPeriods,
          totalActivities: allYearAgg.totalActivities,
          classification: yearAvgScore !== null ? classifyTrainingScore(yearAvgScore) : 'Chưa có dữ liệu',
        },
      };
    });

    const availableAcademicYears = Array.from(availableYearsSet).sort((a, b) => b.localeCompare(a));

    return res.json({
      success: true,
      data: {
        academicYear: requestedYear,
        availableAcademicYears,
        students: rows,
        total: rows.length,
      },
    });
  } catch (error: any) {
    return sendTrainingRouteError(res, error, 500, 'Lỗi khi tổng hợp điểm rèn luyện theo tháng/quý/học kỳ/năm học.');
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
