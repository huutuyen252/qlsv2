// src/db/trainingDbOperations.ts
// Engine tính toán, cơ sở dữ liệu và nghiệp vụ Phân hệ Quản lý Điểm Rèn luyện

import fs from 'fs';
import path from 'path';
import { EventEmitter } from 'events';
import * as dbModule from './index';
import {
  ScorePolicy,
  ScoreCategory,
  BaseScoreConfig,
  ScoreClassification,
  ClassOfficerRole,
  ClassOfficerAssignment,
  ScoreCriterion,
  TrainingMonth,
  ScoreTransaction,
  ScoreTransactionRevision,
  MonthlyScoreAccount,
  ScoreAppeal,
  SemesterScoreSummary,
  YearScoreSummary,
  TransactionStatus,
  MonthStatus,
} from '../types/trainingPoint';

// Global Event Emitter cho Server-Sent Events (SSE) Realtime
export const trainingEventBus = new EventEmitter();

const TRAINING_STORE_PATH = path.join(process.cwd(), '.training_point_storage.json');
const TRAINING_CONFIG_KEY_PREFIX = 'training_engine:';

export const TRAINING_ENTITY_KEYS = [
  'policies',
  'categories',
  'baseConfigs',
  'classifications',
  'officerRoles',
  'officerAssignments',
  'criteria',
  'trainingMonths',
  'scoreTransactions',
  'transactionRevisions',
  'monthlyAccounts',
  'appeals',
  'semesterSummaries',
  'yearSummaries',
] as const;

export type TrainingEntityKey = (typeof TRAINING_ENTITY_KEYS)[number];

const CATALOG_ENTITY_KEYS: ReadonlySet<TrainingEntityKey> = new Set([
  'policies',
  'categories',
  'baseConfigs',
  'classifications',
  'officerRoles',
  'criteria',
]);

// Runtime cache hydrated from authoritative PostgreSQL system_config rows (training_engine:*)
let policies: ScorePolicy[] = [];
let categories: ScoreCategory[] = [];
let baseConfigs: BaseScoreConfig[] = [];
let classifications: ScoreClassification[] = [];
let officerRoles: ClassOfficerRole[] = [];
let officerAssignments: ClassOfficerAssignment[] = [];
let criteria: ScoreCriterion[] = [];
let trainingMonths: TrainingMonth[] = [];
let scoreTransactions: ScoreTransaction[] = [];
let transactionRevisions: ScoreTransactionRevision[] = [];
let monthlyAccounts: MonthlyScoreAccount[] = [];
let appeals: ScoreAppeal[] = [];
let semesterSummaries: SemesterScoreSummary[] = [];
let yearSummaries: YearScoreSummary[] = [];

let hydratedFromPostgres = false;
const entityVersions = new Map<TrainingEntityKey, number>();
let persistQueue: Promise<void> = Promise.resolve();
let renLuyenSyncHandler: ((account: MonthlyScoreAccount) => Promise<void>) | null = null;

export function registerRenLuyenSyncHandler(
  handler: ((account: MonthlyScoreAccount) => Promise<void>) | null
): void {
  renLuyenSyncHandler = handler;
}

function getEntityStoreMap(): Record<TrainingEntityKey, any[]> {
  return {
    policies,
    categories,
    baseConfigs,
    classifications,
    officerRoles,
    officerAssignments,
    criteria,
    trainingMonths,
    scoreTransactions,
    transactionRevisions,
    monthlyAccounts,
    appeals,
    semesterSummaries,
    yearSummaries,
  };
}

function setEntityStore(key: TrainingEntityKey, items: any[]): void {
  switch (key) {
    case 'policies': policies = items; break;
    case 'categories': categories = items; break;
    case 'baseConfigs': baseConfigs = items; break;
    case 'classifications': classifications = items; break;
    case 'officerRoles': officerRoles = items; break;
    case 'officerAssignments': officerAssignments = items; break;
    case 'criteria': criteria = items; break;
    case 'trainingMonths': trainingMonths = items; break;
    case 'scoreTransactions': scoreTransactions = items; break;
    case 'transactionRevisions': transactionRevisions = items; break;
    case 'monthlyAccounts': monthlyAccounts = items; break;
    case 'appeals': appeals = items; break;
    case 'semesterSummaries': semesterSummaries = items; break;
    case 'yearSummaries': yearSummaries = items; break;
  }
}

function snapshotEntities(keys: TrainingEntityKey[]): Record<string, any[]> {
  const map = getEntityStoreMap();
  const snap: Record<string, any[]> = {};
  for (const key of keys) {
    snap[key] = structuredClone(map[key]);
  }
  return snap;
}

function restoreEntities(snap: Record<string, any[]>): void {
  for (const [key, items] of Object.entries(snap)) {
    setEntityStore(key as TrainingEntityKey, items);
  }
}

// Seed Data mẫu chuẩn mực
export function initSeedData() {
  const now = new Date().toISOString();

  // 1. Quy chế
  policies = [
    {
      id: 'POL-2025-2026',
      code: 'QC-TDN-2025',
      name: 'Quy chế Đánh giá Rèn luyện Sinh viên 2025-2026',
      academicYearId: '2025-2026',
      effectiveFrom: '2025-08-01',
      isDefault: true,
      roundingPrecision: 1,
      officerBaseRule: 'FIRST_DAY_OF_MONTH',
      isActive: true,
      createdAt: now,
      updatedAt: now,
    },
  ];

  // 2. 3 Nhóm nội dung (Học tập max 35, Kỷ luật max 35, Hoạt động max 30)
  categories = [
    {
      id: 'CAT_STUDY',
      policyId: 'POL-2025-2026',
      code: 'CAT_STUDY',
      name: 'Nội dung I: Học tập & Nghiên cứu khoa học',
      maxPoints: 35,
      displayOrder: 1,
      description: 'Ý thức, kết quả học tập, NCKH, tham gia câu lạc bộ học thuật',
      isActive: true,
    },
    {
      id: 'CAT_DISCIPLINE',
      policyId: 'POL-2025-2026',
      code: 'CAT_DISCIPLINE',
      name: 'Nội dung II: Kỷ luật & Ý thức chấp hành nội quy',
      maxPoints: 35,
      displayOrder: 2,
      description: 'Chấp hành nội quy trường lớp, pháp luật, đạo đức, lối sống',
      isActive: true,
    },
    {
      id: 'CAT_ACTIVITY',
      policyId: 'POL-2025-2026',
      code: 'CAT_ACTIVITY',
      name: 'Nội dung III: Hoạt động, cộng đồng & phong trào',
      maxPoints: 30,
      displayOrder: 3,
      description: 'Phong trào tình nguyện, văn thể mỹ, công tác xã hội, kỹ năng mềm',
      isActive: true,
    },
  ];

  // 3. Cấu hình điểm nền (Sinh viên thường: 70, Cán bộ lớp: 75)
  baseConfigs = [
    // Sinh viên thường: Tổng 70 (25 + 25 + 20)
    { id: 'BASE-REG-1', policyId: 'POL-2025-2026', categoryId: 'CAT_STUDY', isOfficer: false, basePoints: 25, createdAt: now, updatedAt: now },
    { id: 'BASE-REG-2', policyId: 'POL-2025-2026', categoryId: 'CAT_DISCIPLINE', isOfficer: false, basePoints: 25, createdAt: now, updatedAt: now },
    { id: 'BASE-REG-3', policyId: 'POL-2025-2026', categoryId: 'CAT_ACTIVITY', isOfficer: false, basePoints: 20, createdAt: now, updatedAt: now },

    // Cán bộ lớp: Tổng 75 (25 + 25 + 25)
    { id: 'BASE-OFF-1', policyId: 'POL-2025-2026', categoryId: 'CAT_STUDY', isOfficer: true, basePoints: 25, createdAt: now, updatedAt: now },
    { id: 'BASE-OFF-2', policyId: 'POL-2025-2026', categoryId: 'CAT_DISCIPLINE', isOfficer: true, basePoints: 25, createdAt: now, updatedAt: now },
    { id: 'BASE-OFF-3', policyId: 'POL-2025-2026', categoryId: 'CAT_ACTIVITY', isOfficer: true, basePoints: 25, createdAt: now, updatedAt: now },
  ];

  // 4. Xếp loại rèn luyện
  classifications = [
    { id: 'CLS-XS', policyId: 'POL-2025-2026', code: 'EXCELLENT', name: 'Xuất sắc', minScore: 90, maxScore: 100, displayOrder: 1, colorBadge: 'purple' },
    { id: 'CLS-TOT', policyId: 'POL-2025-2026', code: 'GOOD', name: 'Tốt', minScore: 80, maxScore: 89.99, displayOrder: 2, colorBadge: 'emerald' },
    { id: 'CLS-KHA', policyId: 'POL-2025-2026', code: 'FAIR', name: 'Khá', minScore: 65, maxScore: 79.99, displayOrder: 3, colorBadge: 'blue' },
    { id: 'CLS-TB', policyId: 'POL-2025-2026', code: 'AVERAGE', name: 'Trung bình', minScore: 50, maxScore: 64.99, displayOrder: 4, colorBadge: 'amber' },
    { id: 'CLS-YEU', policyId: 'POL-2025-2026', code: 'WEAK', name: 'Yếu', minScore: 35, maxScore: 49.99, displayOrder: 5, colorBadge: 'orange' },
    { id: 'CLS-KEM', policyId: 'POL-2025-2026', code: 'POOR', name: 'Kém', minScore: 0, maxScore: 34.99, displayOrder: 6, colorBadge: 'red' },
  ];

  // 5. Chức vụ cán bộ lớp
  officerRoles = [
    { id: 'ROLE-LT', code: 'MONITOR', name: 'Lớp trưởng', baseScoreBonus: 5, isActive: true },
    { id: 'ROLE-LP', code: 'VICE_MONITOR', name: 'Lớp phó học tập', baseScoreBonus: 5, isActive: true },
    { id: 'ROLE-BT', code: 'SECRETARY', name: 'Bí thư Chi đoàn', baseScoreBonus: 5, isActive: true },
    { id: 'ROLE-PBT', code: 'VICE_SECRETARY', name: 'Phó Bí thư Chi đoàn', baseScoreBonus: 5, isActive: true },
    { id: 'ROLE-UV', code: 'MEMBER', name: 'Ủy viên Ban cán sự', baseScoreBonus: 5, isActive: true },
  ];

  // 6. Tiêu chí cộng / trừ chuẩn mực (hỗ trợ cả 4 kiểu tính: FIXED, PER_OCCURRENCE, SELECT_LEVEL, MANUAL_RANGE)
  criteria = [
    // Nhóm I: Học tập
    {
      id: 'CRI-HT-01',
      policyId: 'POL-2025-2026',
      categoryId: 'CAT_STUDY',
      categoryCode: 'CAT_STUDY',
      categoryName: 'Học tập',
      code: 'HT_CLB',
      name: 'Thành viên tham gia tích cực Câu lạc bộ học thuật',
      direction: 'ADD',
      calculationType: 'FIXED',
      defaultPoints: 2,
      minPoints: 2,
      maxPoints: 2,
      requireNote: false,
      requireEvidence: false,
      requireApproval: true,
      allowBatch: true,
      effectiveFrom: '2025-08-01',
      isActive: true,
    },
    {
      id: 'CRI-HT-02',
      policyId: 'POL-2025-2026',
      categoryId: 'CAT_STUDY',
      categoryCode: 'CAT_STUDY',
      categoryName: 'Học tập',
      code: 'HT_NCKH',
      name: 'Đạt giải hoặc có báo cáo Nghiên cứu khoa học sinh viên',
      direction: 'ADD',
      calculationType: 'SELECT_LEVEL',
      defaultPoints: 5,
      requireNote: true,
      requireEvidence: true,
      requireApproval: true,
      allowBatch: false,
      effectiveFrom: '2025-08-01',
      isActive: true,
      levels: [
        { id: 'LV-NCKH-1', criterionId: 'CRI-HT-02', levelName: 'Cấp Khoa / Bộ môn', points: 3, displayOrder: 1 },
        { id: 'LV-NCKH-2', criterionId: 'CRI-HT-02', levelName: 'Cấp Trường', points: 5, displayOrder: 2 },
        { id: 'LV-NCKH-3', criterionId: 'CRI-HT-02', levelName: 'Cấp Bộ / Thành phố / Quốc gia', points: 8, displayOrder: 3 },
      ],
    },
    {
      id: 'CRI-HT-03',
      policyId: 'POL-2025-2026',
      categoryId: 'CAT_STUDY',
      categoryCode: 'CAT_STUDY',
      categoryName: 'Học tập',
      code: 'HT_HOITHAO',
      name: 'Tham gia hội thảo chuyên đề học thuật / Tọa đàm công nghệ',
      direction: 'ADD',
      calculationType: 'PER_OCCURRENCE',
      defaultPoints: 2,
      maxOccurrencesPerMonth: 3,
      requireNote: false,
      requireEvidence: true,
      requireApproval: true,
      allowBatch: true,
      effectiveFrom: '2025-08-01',
      isActive: true,
    },
    {
      id: 'CRI-HT-04',
      policyId: 'POL-2025-2026',
      categoryId: 'CAT_STUDY',
      categoryCode: 'CAT_STUDY',
      categoryName: 'Học tập',
      code: 'HT_MUON_BT',
      name: 'Nộp bài tập / đồ án muộn hạn',
      direction: 'SUBTRACT',
      calculationType: 'PER_OCCURRENCE',
      defaultPoints: -1,
      maxOccurrencesPerMonth: 5,
      requireNote: true,
      requireEvidence: false,
      requireApproval: false,
      allowBatch: true,
      effectiveFrom: '2025-08-01',
      isActive: true,
    },

    // Nhóm II: Kỷ luật
    {
      id: 'CRI-KL-01',
      policyId: 'POL-2025-2026',
      categoryId: 'CAT_DISCIPLINE',
      categoryCode: 'CAT_DISCIPLINE',
      categoryName: 'Kỷ luật',
      code: 'KL_DI_TRE',
      name: 'Đi học muộn / Ra về trước giờ quy định',
      direction: 'SUBTRACT',
      calculationType: 'PER_OCCURRENCE',
      defaultPoints: -1,
      maxOccurrencesPerMonth: 10,
      requireNote: false,
      requireEvidence: false,
      requireApproval: false,
      allowBatch: true,
      effectiveFrom: '2025-08-01',
      isActive: true,
    },
    {
      id: 'CRI-KL-02',
      policyId: 'POL-2025-2026',
      categoryId: 'CAT_DISCIPLINE',
      categoryCode: 'CAT_DISCIPLINE',
      categoryName: 'Kỷ luật',
      code: 'KL_VANG_KP',
      name: 'Vắng học không phép (Bỏ tiết / trốn điểm danh)',
      direction: 'SUBTRACT',
      calculationType: 'PER_OCCURRENCE',
      defaultPoints: -5,
      maxOccurrencesPerMonth: 6,
      requireNote: true,
      requireEvidence: false,
      requireApproval: true,
      allowBatch: true,
      effectiveFrom: '2025-08-01',
      isActive: true,
    },
    {
      id: 'CRI-KL-03',
      policyId: 'POL-2025-2026',
      categoryId: 'CAT_DISCIPLINE',
      categoryCode: 'CAT_DISCIPLINE',
      categoryName: 'Kỷ luật',
      code: 'KL_DONG_PHUC',
      name: 'Không đeo thẻ sinh viên / Vi phạm trang phục, tác phong',
      direction: 'SUBTRACT',
      calculationType: 'PER_OCCURRENCE',
      defaultPoints: -2,
      maxOccurrencesPerMonth: 5,
      requireNote: false,
      requireEvidence: false,
      requireApproval: false,
      allowBatch: true,
      effectiveFrom: '2025-08-01',
      isActive: true,
    },
    {
      id: 'CRI-KL-04',
      policyId: 'POL-2025-2026',
      categoryId: 'CAT_DISCIPLINE',
      categoryCode: 'CAT_DISCIPLINE',
      categoryName: 'Kỷ luật',
      code: 'KL_KHEN_THUONG',
      name: 'Gương người tốt việc tốt / Nhặt được của rơi trả người đánh mất',
      direction: 'ADD',
      calculationType: 'MANUAL_RANGE',
      defaultPoints: 3,
      minPoints: 2,
      maxPoints: 5,
      requireNote: true,
      requireEvidence: true,
      requireApproval: true,
      allowBatch: false,
      effectiveFrom: '2025-08-01',
      isActive: true,
    },
    {
      id: 'CRI-CC-01',
      policyId: 'POL-2025-2026',
      categoryId: 'CAT_DISCIPLINE',
      categoryCode: 'CAT_DISCIPLINE',
      categoryName: 'Kỷ luật',
      code: 'CC_CHUYEN_CAN',
      name: 'Chuyên cần đi học đầy đủ trong tháng (không vắng buổi nào theo sổ Điểm danh)',
      direction: 'ADD',
      calculationType: 'FIXED',
      defaultPoints: 2,
      minPoints: 2,
      maxPoints: 2,
      maxOccurrencesPerMonth: 1,
      requireNote: false,
      requireEvidence: false,
      requireApproval: false,
      allowBatch: true,
      effectiveFrom: '2025-08-01',
      isActive: true,
    },
    {
      id: 'CRI-CC-02',
      policyId: 'POL-2025-2026',
      categoryId: 'CAT_DISCIPLINE',
      categoryCode: 'CAT_DISCIPLINE',
      categoryName: 'Kỷ luật',
      code: 'CC_VANG_CP',
      name: 'Nghỉ học có phép (tổng hợp từ sổ Điểm danh)',
      direction: 'SUBTRACT',
      calculationType: 'PER_OCCURRENCE',
      defaultPoints: -1,
      maxOccurrencesPerMonth: 6,
      requireNote: false,
      requireEvidence: false,
      requireApproval: false,
      allowBatch: true,
      effectiveFrom: '2025-08-01',
      isActive: true,
    },

    // Nhóm III: Hoạt động, cộng đồng & phong trào
    {
      id: 'CRI-HD-01',
      policyId: 'POL-2025-2026',
      categoryId: 'CAT_ACTIVITY',
      categoryCode: 'CAT_ACTIVITY',
      categoryName: 'Hoạt động',
      code: 'HD_TINH_NGUYEN',
      name: 'Tham gia Chiến dịch Mùa hè xanh / Tiếp sức mùa thi / Hiến máu nhân đạo',
      direction: 'ADD',
      calculationType: 'PER_OCCURRENCE',
      defaultPoints: 4,
      maxOccurrencesPerMonth: 3,
      requireNote: false,
      requireEvidence: true,
      requireApproval: true,
      allowBatch: true,
      effectiveFrom: '2025-08-01',
      isActive: true,
    },
    {
      id: 'CRI-HD-02',
      policyId: 'POL-2025-2026',
      categoryId: 'CAT_ACTIVITY',
      categoryCode: 'CAT_ACTIVITY',
      categoryName: 'Hoạt động',
      code: 'HD_VAN_THE',
      name: 'Đạt giải Hội thao, Văn nghệ các cấp',
      direction: 'ADD',
      calculationType: 'SELECT_LEVEL',
      defaultPoints: 3,
      requireNote: true,
      requireEvidence: true,
      requireApproval: true,
      allowBatch: false,
      effectiveFrom: '2025-08-01',
      isActive: true,
      levels: [
        { id: 'LV-HD-1', criterionId: 'CRI-HD-02', levelName: 'Cấp Khoa', points: 2, displayOrder: 1 },
        { id: 'LV-HD-2', criterionId: 'CRI-HD-02', levelName: 'Cấp Trường', points: 4, displayOrder: 2 },
        { id: 'LV-HD-3', criterionId: 'CRI-HD-02', levelName: 'Cấp Thành phố / Toàn quốc', points: 6, displayOrder: 3 },
      ],
    },
    {
      id: 'CRI-HD-03',
      policyId: 'POL-2025-2026',
      categoryId: 'CAT_ACTIVITY',
      categoryCode: 'CAT_ACTIVITY',
      categoryName: 'Hoạt động',
      code: 'HD_CONG_TAC_TRUONG',
      name: 'Hỗ trợ công tác tổ chức sự kiện của Nhà trường / Khoa',
      direction: 'ADD',
      calculationType: 'MANUAL_RANGE',
      defaultPoints: 3,
      minPoints: 2,
      maxPoints: 5,
      requireNote: true,
      requireEvidence: false,
      requireApproval: true,
      allowBatch: true,
      effectiveFrom: '2025-08-01',
      isActive: true,
    },
    {
      id: 'CRI-HD-04',
      policyId: 'POL-2025-2026',
      categoryId: 'CAT_ACTIVITY',
      categoryCode: 'CAT_ACTIVITY',
      categoryName: 'Hoạt động',
      code: 'HD_KHONG_THAM_GIA',
      name: 'Vắng mặt không lý do các hoạt động tập thể bắt buộc',
      direction: 'SUBTRACT',
      calculationType: 'PER_OCCURRENCE',
      defaultPoints: -3,
      maxOccurrencesPerMonth: 4,
      requireNote: true,
      requireEvidence: false,
      requireApproval: true,
      allowBatch: true,
      effectiveFrom: '2025-08-01',
      isActive: true,
    },
  ];

  // 7. Kỳ đánh giá tháng khởi tạo trống (chỉ sinh khi người dùng/admin mở sổ tháng từ năm học & học kỳ thật)
  trainingMonths = [];

  // 8. Phân công Cán bộ lớp (khởi tạo trống - phân công chỉ thực hiện với sinh viên thật)
  officerAssignments = [];

  // 9. Giao dịch điểm (khởi tạo trống - chỉ ghi nhận từ giao dịch thực tế)
  scoreTransactions = [];
  transactionRevisions = [];

  // 10. Khiếu nại (khởi tạo trống)
  appeals = [];
  monthlyAccounts = [];
  semesterSummaries = [];
  yearSummaries = [];

  if (!dbModule.pool && !dbModule.isProductionStrictDbMode()) {
    saveToDisk();
  }
}

// Lưu trữ cục bộ CHỈ dùng khi không có PostgreSQL ở môi trường dev
export function saveToDisk() {
  if (dbModule.isProductionStrictDbMode() || dbModule.pool) {
    return;
  }
  try {
    const payload = {
      policies,
      categories,
      baseConfigs,
      classifications,
      officerRoles,
      officerAssignments,
      criteria,
      trainingMonths,
      scoreTransactions,
      transactionRevisions,
      monthlyAccounts,
      appeals,
      semesterSummaries,
      yearSummaries,
    };
    fs.writeFileSync(TRAINING_STORE_PATH, JSON.stringify(payload, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[TrainingStorage] Error writing storage:', err);
  }
}

// Tải dữ liệu từ đĩa CHỈ dùng khi không có PostgreSQL ở môi trường dev
export function loadFromDisk() {
  if (dbModule.isProductionStrictDbMode() || dbModule.pool) {
    return;
  }
  try {
    if (fs.existsSync(TRAINING_STORE_PATH)) {
      const raw = fs.readFileSync(TRAINING_STORE_PATH, 'utf-8');
      const data = JSON.parse(raw);
      if (Array.isArray(data.policies) && data.policies.length > 0) policies = data.policies;
      if (Array.isArray(data.categories) && data.categories.length > 0) categories = data.categories;
      if (Array.isArray(data.baseConfigs) && data.baseConfigs.length > 0) baseConfigs = data.baseConfigs;
      if (Array.isArray(data.classifications) && data.classifications.length > 0) classifications = data.classifications;
      if (Array.isArray(data.officerRoles) && data.officerRoles.length > 0) officerRoles = data.officerRoles;
      if (Array.isArray(data.officerAssignments)) officerAssignments = data.officerAssignments;
      if (Array.isArray(data.criteria) && data.criteria.length > 0) criteria = data.criteria;
      if (Array.isArray(data.trainingMonths)) trainingMonths = data.trainingMonths;
      if (Array.isArray(data.scoreTransactions)) scoreTransactions = data.scoreTransactions;
      if (Array.isArray(data.transactionRevisions)) transactionRevisions = data.transactionRevisions;
      if (Array.isArray(data.monthlyAccounts)) monthlyAccounts = data.monthlyAccounts;
      if (Array.isArray(data.appeals)) appeals = data.appeals;
      if (Array.isArray(data.semesterSummaries)) semesterSummaries = data.semesterSummaries;
      if (Array.isArray(data.yearSummaries)) yearSummaries = data.yearSummaries;
      ensureStandardAttendanceCriteriaInMemory();
      console.log(`[TrainingStorage] Loaded local dev store: ${policies.length} policies, ${criteria.length} criteria, ${scoreTransactions.length} transactions, ${trainingMonths.length} months`);
    } else {
      initSeedData();
    }
  } catch (err) {
    console.warn('[TrainingStorage] Error loading store, re-seeding:', err);
    initSeedData();
  }
}

export function ensureStandardAttendanceCriteriaInMemory(): boolean {
  const existingCodes = new Set(criteria.map((c) => (c.code || '').trim().toUpperCase()));
  const existingIds = new Set(criteria.map((c) => c.id));
  const defaultPolicyId = policies.find((p) => p.isDefault)?.id || 'POL-2025-2026';
  let added = false;

  if (!existingCodes.has('CC_CHUYEN_CAN') && !existingIds.has('CRI-CC-01')) {
    criteria.push({
      id: 'CRI-CC-01',
      policyId: defaultPolicyId,
      categoryId: 'CAT_DISCIPLINE',
      categoryCode: 'CAT_DISCIPLINE',
      categoryName: 'Kỷ luật',
      code: 'CC_CHUYEN_CAN',
      name: 'Chuyên cần đi học đầy đủ trong tháng (không vắng buổi nào theo sổ Điểm danh)',
      direction: 'ADD',
      calculationType: 'FIXED',
      defaultPoints: 2,
      minPoints: 2,
      maxPoints: 2,
      maxOccurrencesPerMonth: 1,
      requireNote: false,
      requireEvidence: false,
      requireApproval: false,
      allowBatch: true,
      effectiveFrom: '2025-08-01',
      isActive: true,
    });
    added = true;
  }

  if (!existingCodes.has('CC_VANG_CP') && !existingIds.has('CRI-CC-02')) {
    criteria.push({
      id: 'CRI-CC-02',
      policyId: defaultPolicyId,
      categoryId: 'CAT_DISCIPLINE',
      categoryCode: 'CAT_DISCIPLINE',
      categoryName: 'Kỷ luật',
      code: 'CC_VANG_CP',
      name: 'Nghỉ học có phép (tổng hợp từ sổ Điểm danh)',
      direction: 'SUBTRACT',
      calculationType: 'PER_OCCURRENCE',
      defaultPoints: -1,
      maxOccurrencesPerMonth: 6,
      requireNote: false,
      requireEvidence: false,
      requireApproval: false,
      allowBatch: true,
      effectiveFrom: '2025-08-01',
      isActive: true,
    });
    added = true;
  }

  return added;
}

function buildDefaultEntityMap(): Record<TrainingEntityKey, any[]> {
  const prev = snapshotEntities([...TRAINING_ENTITY_KEYS]);
  try {
    initSeedData();
    return snapshotEntities([...TRAINING_ENTITY_KEYS]) as Record<TrainingEntityKey, any[]>;
  } finally {
    restoreEntities(prev);
  }
}

export async function initTrainingEnginePersistence(options?: {
  forceReload?: boolean;
}): Promise<{
  source: 'postgres' | 'local';
  seededKeys: TrainingEntityKey[];
  loadedCounts: Record<TrainingEntityKey, number>;
}> {
  const activePool = dbModule.pool;
  if (!activePool) {
    dbModule.assertNoJsonFallbackInProduction('trainingEngine:initPersistence:no_pool');
    if (policies.length === 0) {
      loadFromDisk();
      if (policies.length === 0) initSeedData();
    }
    const storeMap = getEntityStoreMap();
    const loadedCounts = Object.fromEntries(
      TRAINING_ENTITY_KEYS.map((k) => [k, storeMap[k].length])
    ) as Record<TrainingEntityKey, number>;
    return { source: 'local', seededKeys: [], loadedCounts };
  }

  if (hydratedFromPostgres && !options?.forceReload) {
    const storeMap = getEntityStoreMap();
    const loadedCounts = Object.fromEntries(
      TRAINING_ENTITY_KEYS.map((k) => [k, storeMap[k].length])
    ) as Record<TrainingEntityKey, number>;
    return { source: 'postgres', seededKeys: [], loadedCounts };
  }

  try {
    const res = await activePool.query(
      `SELECT config_key, config_json, version
       FROM system_config
       WHERE config_key LIKE $1`,
      [`${TRAINING_CONFIG_KEY_PREFIX}%`]
    );

    const existingRows = new Map<string, { items: any[]; version: number }>();
    for (const row of res.rows) {
      const jsonVal = row.config_json;
      const items = Array.isArray(jsonVal?.items) ? jsonVal.items : Array.isArray(jsonVal) ? jsonVal : null;
      if (items !== null) {
        existingRows.set(row.config_key, { items, version: Number(row.version) || 1 });
      }
    }

    let defaults: Record<TrainingEntityKey, any[]> | null = null;
    const seededKeys: TrainingEntityKey[] = [];

    for (const entityKey of TRAINING_ENTITY_KEYS) {
      const dbKey = `${TRAINING_CONFIG_KEY_PREFIX}${entityKey}`;
      const existing = existingRows.get(dbKey);
      if (existing && (!CATALOG_ENTITY_KEYS.has(entityKey) || existing.items.length > 0)) {
        setEntityStore(entityKey, structuredClone(existing.items));
        entityVersions.set(entityKey, existing.version);
      } else {
        if (!defaults) defaults = buildDefaultEntityMap();
        const seedItems = structuredClone(defaults[entityKey]);
        const nowIso = new Date().toISOString();
        const payload = {
          entity: entityKey,
          schemaVersion: 1,
          items: seedItems,
          updatedAt: nowIso,
        };

        await activePool.query(
          `INSERT INTO system_config (config_key, config_json, version, updated_by, updated_at)
           VALUES ($1, $2::jsonb, 1, $3, NOW())
           ON CONFLICT (config_key) DO NOTHING`,
          [dbKey, JSON.stringify(payload), 'system_seed']
        );

        // Re-read authoritative row so concurrent boot never overwrites
        const verifyRes = await activePool.query(
          `SELECT config_json, version FROM system_config WHERE config_key = $1 LIMIT 1`,
          [dbKey]
        );
        const verifyRow = verifyRes.rows[0];
        const persistedItems = Array.isArray(verifyRow?.config_json?.items)
          ? verifyRow.config_json.items
          : seedItems;
        setEntityStore(entityKey, structuredClone(persistedItems));
        entityVersions.set(entityKey, Number(verifyRow?.version) || 1);
        seededKeys.push(entityKey);
      }
    }

    ensureStandardAttendanceCriteriaInMemory();
    hydratedFromPostgres = true;
    const storeMap = getEntityStoreMap();
    const loadedCounts = Object.fromEntries(
      TRAINING_ENTITY_KEYS.map((k) => [k, storeMap[k].length])
    ) as Record<TrainingEntityKey, number>;
    console.log(
      `[TrainingPersistence] Hydrated 14 entities from PostgreSQL system_config (policies=${loadedCounts.policies}, criteria=${loadedCounts.criteria}, transactions=${loadedCounts.scoreTransactions}, months=${loadedCounts.trainingMonths}, seeded=${seededKeys.length})`
    );
    return { source: 'postgres', seededKeys, loadedCounts };
  } catch (err) {
    dbModule.assertNoJsonFallbackInProduction('trainingEngine:initPersistence', err);
    console.warn('[TrainingPersistence] PostgreSQL hydration failed (non-prod fallback):', (err as any)?.message);
    if (policies.length === 0) {
      loadFromDisk();
      if (policies.length === 0) initSeedData();
    }
    const storeMap = getEntityStoreMap();
    const loadedCounts = Object.fromEntries(
      TRAINING_ENTITY_KEYS.map((k) => [k, storeMap[k].length])
    ) as Record<TrainingEntityKey, number>;
    return { source: 'local', seededKeys: [], loadedCounts };
  }
}

export async function ensureTrainingEngineFresh(): Promise<void> {
  const activePool = dbModule.pool;
  if (!activePool) {
    dbModule.assertNoJsonFallbackInProduction('trainingEngine:ensureFresh:no_pool');
    if (policies.length === 0) {
      loadFromDisk();
      if (policies.length === 0) initSeedData();
    }
    return;
  }

  if (!hydratedFromPostgres) {
    await initTrainingEnginePersistence();
    return;
  }

  try {
    const versionRes = await activePool.query(
      `SELECT config_key, version FROM system_config WHERE config_key LIKE $1`,
      [`${TRAINING_CONFIG_KEY_PREFIX}%`]
    );

    const staleDbKeys: string[] = [];
    for (const row of versionRes.rows) {
      const entityKey = String(row.config_key).slice(TRAINING_CONFIG_KEY_PREFIX.length) as TrainingEntityKey;
      if (!TRAINING_ENTITY_KEYS.includes(entityKey)) continue;
      const dbVer = Number(row.version) || 1;
      if (entityVersions.get(entityKey) !== dbVer) {
        staleDbKeys.push(row.config_key);
      }
    }

    if (staleDbKeys.length > 0) {
      const reloadRes = await activePool.query(
        `SELECT config_key, config_json, version FROM system_config WHERE config_key = ANY($1)`,
        [staleDbKeys]
      );
      for (const row of reloadRes.rows) {
        const entityKey = String(row.config_key).slice(TRAINING_CONFIG_KEY_PREFIX.length) as TrainingEntityKey;
        if (!TRAINING_ENTITY_KEYS.includes(entityKey)) continue;
        const items = Array.isArray(row.config_json?.items) ? row.config_json.items : [];
        setEntityStore(entityKey, structuredClone(items));
        entityVersions.set(entityKey, Number(row.version) || 1);
      }
    }
  } catch (err) {
    dbModule.assertNoJsonFallbackInProduction('trainingEngine:ensureFresh', err);
    console.warn('[TrainingPersistence] Freshness check failed (non-prod fallback):', (err as any)?.message);
  }
}

export async function persistTrainingEntities(
  keys: TrainingEntityKey[],
  updatedBy: string = 'system'
): Promise<void> {
  const uniqueKeys = Array.from(new Set(keys));
  if (uniqueKeys.length === 0) return;

  const activePool = dbModule.pool;
  if (!activePool) {
    dbModule.assertNoJsonFallbackInProduction('trainingEngine:persist:no_pool');
    saveToDisk();
    return;
  }

  const runPersist = async () => {
    const client = await activePool.connect();
    try {
      await client.query('BEGIN');
      const storeMap = getEntityStoreMap();
      const nowIso = new Date().toISOString();
      for (const entityKey of uniqueKeys) {
        const dbKey = `${TRAINING_CONFIG_KEY_PREFIX}${entityKey}`;
        const payload = {
          entity: entityKey,
          schemaVersion: 1,
          items: storeMap[entityKey],
          updatedAt: nowIso,
        };
        const res = await client.query(
          `INSERT INTO system_config (config_key, config_json, version, updated_by, updated_at)
           VALUES ($1, $2::jsonb, 1, $3, NOW())
           ON CONFLICT (config_key) DO UPDATE
           SET config_json = EXCLUDED.config_json,
               version = system_config.version + 1,
               updated_by = EXCLUDED.updated_by,
               updated_at = NOW()
           RETURNING version`,
          [dbKey, JSON.stringify(payload), updatedBy]
        );
        if (res.rows[0]?.version !== undefined) {
          entityVersions.set(entityKey, Number(res.rows[0].version));
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    } finally {
      client.release();
    }
  };

  const next = persistQueue.then(runPersist, runPersist);
  persistQueue = next.catch(() => {});
  await next;
}

async function runAtomicTrainingMutation<T>(
  affectedKeys: TrainingEntityKey[],
  updatedBy: string,
  mutator: () => T
): Promise<T> {
  await ensureTrainingEngineFresh();
  const prevSnap = snapshotEntities(affectedKeys);
  const result = mutator();
  try {
    await persistTrainingEntities(affectedKeys, updatedBy);
    return result;
  } catch (err) {
    restoreEntities(prevSnap);
    dbModule.assertNoJsonFallbackInProduction(`trainingEngine:persist(${affectedKeys.join(',')})`, err);
    throw err;
  }
}

export function resetTrainingEngineRuntimeCacheForTest(): void {
  hydratedFromPostgres = false;
  entityVersions.clear();
  for (const key of TRAINING_ENTITY_KEYS) {
    setEntityStore(key, []);
  }
}

// Chỉ nạp từ file cục bộ ở môi trường dev khi không có PostgreSQL; khi có PostgreSQL sẽ hydrate từ system_config khi khởi động
if (!dbModule.pool && !dbModule.isProductionStrictDbMode()) {
  loadFromDisk();
}

// ==========================================
// THUẬT TOÁN TÍNH ĐIỂM CHUẨN MỰC
// ==========================================

/**
 * Kiểm tra xem sinh viên có đang giữ chức vụ cán bộ lớp trong tháng cụ thể hay không
 */
export function isStudentClassOfficerInMonth(studentCode: string, month: number, year: number): { isOfficer: boolean; roleName?: string } {
  const targetDateStr = `${year}-${String(month).padStart(2, '0')}-01`;
  const activeAssignment = officerAssignments.find((a) => {
    if (a.studentCode.toLowerCase() !== studentCode.toLowerCase() || a.status !== 'ACTIVE') return false;
    if (a.validFrom && a.validFrom > targetDateStr) return false;
    if (a.validTo && a.validTo < targetDateStr) return false;
    return true;
  });

  if (activeAssignment) {
    return { isOfficer: true, roleName: activeAssignment.roleName || 'Cán bộ lớp' };
  }
  return { isOfficer: false };
}

/**
 * Lấy điểm nền theo quy chế cho sinh viên thường (70) hoặc cán bộ lớp (75)
 */
export function getBaseScoreConfig(isOfficer: boolean, policyId?: string): { cat1: number; cat2: number; cat3: number; total: number } {
  const pId = policyId || policies.find((p) => p.isDefault)?.id || 'POL-2025-2026';
  const c1 = baseConfigs.find((b) => b.policyId === pId && b.categoryId === 'CAT_STUDY' && b.isOfficer === isOfficer)?.basePoints ?? (isOfficer ? 25 : 25);
  const c2 = baseConfigs.find((b) => b.policyId === pId && b.categoryId === 'CAT_DISCIPLINE' && b.isOfficer === isOfficer)?.basePoints ?? (isOfficer ? 25 : 25);
  const c3 = baseConfigs.find((b) => b.policyId === pId && b.categoryId === 'CAT_ACTIVITY' && b.isOfficer === isOfficer)?.basePoints ?? (isOfficer ? 25 : 20);
  return {
    cat1: c1,
    cat2: c2,
    cat3: c3,
    total: c1 + c2 + c3,
  };
}

/**
 * Tìm mức xếp loại từ tổng điểm dựa trên bảng cấu hình trong DB
 */
export function getClassificationForScore(score: number, policyId?: string): string {
  const pId = policyId || policies.find((p) => p.isDefault)?.id || 'POL-2025-2026';
  const policyClasses = classifications.filter((c) => c.policyId === pId).sort((a, b) => b.minScore - a.minScore);
  const rounded = Math.round(score * 10) / 10;
  for (const c of policyClasses) {
    if (rounded >= c.minScore) {
      return c.name;
    }
  }
  return 'Kém';
}

/**
 * TÍNH TOÁN ĐIỂM RÈN LUYỆN THÁNG CHO MỘT SINH VIÊN
 * Công thức:
 * Điểm thô của nhóm = Điểm nền nhóm + Tổng các giao dịch APPROVED trong nhóm
 * Điểm được công nhận của nhóm = MIN(Điểm tối đa nhóm, MAX(0, Điểm thô của nhóm))
 * Tổng điểm tháng = MIN(100, Cat1_Recognized + Cat2_Recognized + Cat3_Recognized)
 */
export function computeStudentMonthlyScoreReadOnly(
  studentCode: string,
  month: number,
  year: number,
  studentName?: string,
  classId?: string
): MonthlyScoreAccount {
  const monthStr = `M-${year}-${String(month).padStart(2, '0')}`;
  const tMonth = trainingMonths.find((m) => m.month === month && m.year === year) || {
    id: monthStr,
    month,
    year,
    semester: month >= 8 ? 'HK1' : 'HK2',
    academicYear: month >= 8 ? `${year}-${year + 1}` : `${year - 1}-${year}`,
    status: 'OPEN' as MonthStatus,
    isApplied: true,
  };

  // 1. Kiểm tra chức vụ cán bộ lớp
  const { isOfficer, roleName } = isStudentClassOfficerInMonth(studentCode, month, year);
  const base = getBaseScoreConfig(isOfficer);

  // 2. Tìm tất cả giao dịch của sinh viên trong tháng này
  const sCodeClean = studentCode.trim().toLowerCase();
  const txList = scoreTransactions.filter((tx) => {
    return tx.studentCode.trim().toLowerCase() === sCodeClean && tx.month === month && tx.year === year;
  });

  // Chỉ giao dịch APPROVED mới tính vào điểm chính thức
  const approvedTxs = txList.filter((tx) => tx.status === 'APPROVED');
  const pendingTxs = txList.filter((tx) => tx.status === 'SUBMITTED' || tx.status === 'DRAFT');

  let cat1Delta = 0;
  let cat2Delta = 0;
  let cat3Delta = 0;

  for (const tx of approvedTxs) {
    if (tx.categoryId === 'CAT_STUDY') cat1Delta += tx.totalPointsDelta;
    else if (tx.categoryId === 'CAT_DISCIPLINE') cat2Delta += tx.totalPointsDelta;
    else if (tx.categoryId === 'CAT_ACTIVITY') cat3Delta += tx.totalPointsDelta;
  }

  // Chặn giới hạn cho từng nhóm:
  const cat1Raw = base.cat1 + cat1Delta;
  const cat1Recognized = Math.min(35, Math.max(0, cat1Raw));

  const cat2Raw = base.cat2 + cat2Delta;
  const cat2Recognized = Math.min(35, Math.max(0, cat2Raw));

  const cat3Raw = base.cat3 + cat3Delta;
  const cat3Recognized = Math.min(30, Math.max(0, cat3Raw));

  const totalOfficial = Math.min(100, Math.max(0, cat1Recognized + cat2Recognized + cat3Recognized));
  const classification = getClassificationForScore(totalOfficial);

  const accountId = `ACC-${studentCode}-${year}-${month}`;
  const existingAcc = monthlyAccounts.find((a) => a.id === accountId);

  return {
    id: accountId,
    studentCode,
    studentName: studentName || existingAcc?.studentName || studentCode,
    classId: classId || existingAcc?.classId || 'Chưa phân lớp',
    monthId: tMonth.id,
    month,
    year,
    semester: tMonth.semester,
    academicYear: tMonth.academicYear,
    isOfficer,
    officerRoleName: roleName,
    cat1BasePoints: base.cat1,
    cat1RawDelta: cat1Delta,
    cat1Recognized,
    cat2BasePoints: base.cat2,
    cat2RawDelta: cat2Delta,
    cat2Recognized,
    cat3BasePoints: base.cat3,
    cat3RawDelta: cat3Delta,
    cat3Recognized,
    totalBasePoints: base.total,
    totalRawScore: cat1Raw + cat2Raw + cat3Raw,
    totalOfficialScore: totalOfficial,
    classification,
    pendingTransactionsCount: pendingTxs.length,
    monthStatus: tMonth.status,
    lastCalculatedAt: existingAcc?.lastCalculatedAt || new Date().toISOString(),
  };
}

export async function calculateStudentMonthlyScore(
  studentCode: string,
  month: number,
  year: number,
  studentName?: string,
  classId?: string,
  updatedBy: string = 'system'
): Promise<MonthlyScoreAccount> {
  const account = await runAtomicTrainingMutation(['monthlyAccounts'], updatedBy, () => {
    const computed = {
      ...computeStudentMonthlyScoreReadOnly(studentCode, month, year, studentName, classId),
      lastCalculatedAt: new Date().toISOString(),
    };
    const idx = monthlyAccounts.findIndex((a) => a.id === computed.id);
    if (idx >= 0) {
      monthlyAccounts[idx] = computed;
    } else {
      monthlyAccounts.push(computed);
    }
    return computed;
  });

  // Đồng bộ sang bảng PostgreSQL ren_luyen CHỈ khi phát sinh ghi nhận/thay đổi điểm chính thức
  if (renLuyenSyncHandler) {
    await renLuyenSyncHandler(account);
  }

  // Phát tín hiệu Realtime SSE
  trainingEventBus.emit('score.monthly.updated', account);

  return account;
}

// ==========================================
// CÁC HÀM TRUY VẤN VÀ THAO TÁC NGHIỆP VỤ
// ==========================================

export function getPolicies(): ScorePolicy[] {
  return [...policies];
}

export function getCategories(policyId?: string): ScoreCategory[] {
  if (policyId) return categories.filter((c) => c.policyId === policyId);
  return [...categories];
}

export function getBaseConfigs(policyId?: string): BaseScoreConfig[] {
  if (policyId) return baseConfigs.filter((b) => b.policyId === policyId);
  return [...baseConfigs];
}

export function getClassifications(policyId?: string): ScoreClassification[] {
  if (policyId) return classifications.filter((c) => c.policyId === policyId);
  return [...classifications];
}

export function getOfficerRoles(): ClassOfficerRole[] {
  return [...officerRoles];
}

export function getOfficerAssignments(params?: { classId?: string; studentCode?: string; academicYear?: string }): ClassOfficerAssignment[] {
  let list = [...officerAssignments];
  if (params?.classId) list = list.filter((a) => a.classId.toLowerCase() === params.classId!.toLowerCase());
  if (params?.studentCode) list = list.filter((a) => a.studentCode.toLowerCase() === params.studentCode!.toLowerCase());
  if (params?.academicYear) list = list.filter((a) => a.academicYear === params.academicYear);
  return list;
}

export function getSemesterSummaries(): SemesterScoreSummary[] {
  return [...semesterSummaries];
}

export function getYearSummaries(): YearScoreSummary[] {
  return [...yearSummaries];
}

export function getTransactionRevisions(transactionId?: string): ScoreTransactionRevision[] {
  if (transactionId) return transactionRevisions.filter((r) => r.transactionId === transactionId);
  return [...transactionRevisions];
}

export async function createOfficerAssignment(
  data: Partial<ClassOfficerAssignment>
): Promise<ClassOfficerAssignment> {
  return runAtomicTrainingMutation(['officerAssignments'], data.assignedBy || 'admin', () => {
    const role = officerRoles.find((r) => r.id === data.roleId || r.code === data.roleCode);
    const now = new Date().toISOString();
    const newAssignment: ClassOfficerAssignment = {
      id: `ASSIGN-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      studentCode: data.studentCode!,
      studentName: data.studentName || data.studentCode,
      classId: data.classId || 'Chưa phân lớp',
      roleId: role?.id || 'ROLE-UV',
      roleCode: role?.code || 'MEMBER',
      roleName: role?.name || 'Ủy viên Ban cán sự',
      academicYear: data.academicYear || '2026-2027',
      validFrom: data.validFrom || new Date().toISOString().split('T')[0],
      validTo: data.validTo,
      assignedBy: data.assignedBy || 'admin',
      status: 'ACTIVE',
      note: data.note,
      createdAt: now,
      updatedAt: now,
    };
    officerAssignments.push(newAssignment);
    return newAssignment;
  });
}

export function getCriteria(params?: { categoryId?: string; activeOnly?: boolean }): ScoreCriterion[] {
  let list = [...criteria];
  if (params?.categoryId) list = list.filter((c) => c.categoryId === params.categoryId);
  if (params?.activeOnly) list = list.filter((c) => c.isActive);
  return list;
}

export interface UpsertCriterionInput {
  categoryId: string;
  code: string;
  name: string;
  direction: 'ADD' | 'SUBTRACT';
  calculationType: 'FIXED' | 'PER_OCCURRENCE' | 'SELECT_LEVEL' | 'MANUAL_RANGE';
  defaultPoints: number;
  minPoints?: number;
  maxPoints?: number;
  maxOccurrencesPerDay?: number;
  maxOccurrencesPerMonth?: number;
  requireNote?: boolean;
  requireEvidence?: boolean;
  requireApproval?: boolean;
  allowBatch?: boolean;
  effectiveFrom?: string;
  effectiveTo?: string;
  isActive?: boolean;
  levels?: Array<{ id?: string; levelName: string; points: number; displayOrder?: number }>;
}

function normalizeAndValidateCriterionInput(
  input: UpsertCriterionInput,
  existingId?: string
): Omit<ScoreCriterion, 'id'> {
  const category = categories.find((cat) => cat.id === input.categoryId);
  if (!category) {
    throw new Error('Nhóm nội dung rèn luyện không hợp lệ.');
  }

  const cleanCode = String(input.code || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_');
  if (!cleanCode || cleanCode.length > 40 || !/^[A-Z0-9_-]+$/.test(cleanCode)) {
    throw new Error('Mã tiêu chí chỉ gồm chữ cái không dấu, số, dấu gạch dưới (_) hoặc gạch nối (-), tối đa 40 ký tự.');
  }

  const duplicate = criteria.find(
    (c) => c.code.toUpperCase() === cleanCode && c.id !== existingId
  );
  if (duplicate) {
    throw new Error(`Mã tiêu chí "${cleanCode}" đã tồn tại. Vui lòng chọn mã khác.`);
  }

  const cleanName = String(input.name || '').trim();
  if (!cleanName || cleanName.length > 250) {
    throw new Error('Tên tiêu chí không được để trống và tối đa 250 ký tự.');
  }

  const direction = input.direction === 'SUBTRACT' ? 'SUBTRACT' : input.direction === 'ADD' ? 'ADD' : null;
  if (!direction) {
    throw new Error('Loại điểm phải là Cộng điểm (ADD) hoặc Trừ điểm (SUBTRACT).');
  }

  const allowedCalcTypes = ['FIXED', 'PER_OCCURRENCE', 'SELECT_LEVEL', 'MANUAL_RANGE'] as const;
  if (!allowedCalcTypes.includes(input.calculationType)) {
    throw new Error('Kiểu tính điểm không hợp lệ.');
  }

  const rawDefaultMag = Math.abs(Number(input.defaultPoints));
  if (!Number.isFinite(rawDefaultMag) || rawDefaultMag <= 0 || rawDefaultMag > 100) {
    throw new Error('Điểm mặc định phải lớn hơn 0 và không vượt quá 100.');
  }

  const signedDefaultPoints = direction === 'SUBTRACT' ? -rawDefaultMag : rawDefaultMag;

  let minPoints: number | undefined;
  let maxPoints: number | undefined;
  if (input.calculationType === 'MANUAL_RANGE') {
    const minMag = Math.abs(Number(input.minPoints));
    const maxMag = Math.abs(Number(input.maxPoints));
    if (!Number.isFinite(minMag) || !Number.isFinite(maxMag) || minMag <= 0 || maxMag > 100 || minMag > maxMag) {
      throw new Error('Khoảng điểm phải hợp lệ (0 < Điểm tối thiểu <= Điểm tối đa <= 100).');
    }
    minPoints = minMag;
    maxPoints = maxMag;
  } else if (input.calculationType === 'FIXED') {
    minPoints = rawDefaultMag;
    maxPoints = rawDefaultMag;
  }

  let maxOccurrencesPerMonth: number | undefined;
  if (input.maxOccurrencesPerMonth !== undefined && input.maxOccurrencesPerMonth !== null && String(input.maxOccurrencesPerMonth) !== '') {
    const cap = Math.floor(Number(input.maxOccurrencesPerMonth));
    if (!Number.isFinite(cap) || cap < 1 || cap > 100) {
      throw new Error('Số lần tối đa/tháng phải từ 1 đến 100.');
    }
    maxOccurrencesPerMonth = cap;
  }

  let maxOccurrencesPerDay: number | undefined;
  if (input.maxOccurrencesPerDay !== undefined && input.maxOccurrencesPerDay !== null && String(input.maxOccurrencesPerDay) !== '') {
    const capDay = Math.floor(Number(input.maxOccurrencesPerDay));
    if (!Number.isFinite(capDay) || capDay < 1 || capDay > 50) {
      throw new Error('Số lần tối đa/ngày phải từ 1 đến 50.');
    }
    maxOccurrencesPerDay = capDay;
  }

  let normalizedLevels: ScoreCriterion['levels'];
  if (input.calculationType === 'SELECT_LEVEL') {
    if (!Array.isArray(input.levels) || input.levels.length === 0) {
      throw new Error('Tiêu chí chọn theo cấp độ cần ít nhất 1 mức điểm.');
    }
    const targetCriterionId = existingId || 'PENDING';
    normalizedLevels = input.levels.map((lv, idx) => {
      const lvName = String(lv.levelName || '').trim();
      const lvPoints = Math.abs(Number(lv.points));
      if (!lvName || lvName.length > 120) {
        throw new Error(`Tên cấp độ thứ ${idx + 1} không hợp lệ.`);
      }
      if (!Number.isFinite(lvPoints) || lvPoints <= 0 || lvPoints > 100) {
        throw new Error(`Điểm của cấp độ "${lvName}" phải từ 0.5 đến 100.`);
      }
      return {
        id: lv.id && String(lv.id).trim() ? String(lv.id).trim() : `LV-${Date.now()}-${idx + 1}`,
        criterionId: targetCriterionId,
        levelName: lvName,
        points: lvPoints,
        displayOrder: idx + 1,
      };
    });
  }

  const shortCategoryName =
    category.id === 'CAT_STUDY'
      ? 'Học tập'
      : category.id === 'CAT_DISCIPLINE'
        ? 'Kỷ luật'
        : category.id === 'CAT_ACTIVITY'
          ? 'Hoạt động'
          : category.name;

  return {
    policyId: category.policyId || policies.find((p) => p.isDefault)?.id || 'POL-2025-2026',
    categoryId: category.id,
    categoryCode: category.code,
    categoryName: shortCategoryName,
    code: cleanCode,
    name: cleanName,
    direction,
    calculationType: input.calculationType,
    defaultPoints: signedDefaultPoints,
    minPoints,
    maxPoints,
    maxOccurrencesPerDay,
    maxOccurrencesPerMonth,
    requireNote: Boolean(input.requireNote),
    requireEvidence: Boolean(input.requireEvidence),
    requireApproval: input.requireApproval !== undefined ? Boolean(input.requireApproval) : true,
    allowBatch: Boolean(input.allowBatch),
    effectiveFrom: input.effectiveFrom || new Date().toISOString().split('T')[0],
    effectiveTo: input.effectiveTo || undefined,
    isActive: input.isActive !== undefined ? Boolean(input.isActive) : true,
    levels: normalizedLevels,
  };
}

export async function createCriterion(
  input: UpsertCriterionInput,
  updatedBy: string = 'admin'
): Promise<ScoreCriterion> {
  const newCriterion = await runAtomicTrainingMutation(['criteria'], updatedBy, () => {
    const validated = normalizeAndValidateCriterionInput(input);
    const id = `CRI-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const created: ScoreCriterion = {
      id,
      ...validated,
      levels: validated.levels?.map((lv, idx) => ({
        ...lv,
        id: `LV-${id}-${idx + 1}`,
        criterionId: id,
      })),
    };
    criteria.push(created);
    return created;
  });

  trainingEventBus.emit('score.criteria.updated', { action: 'CREATE', criterion: newCriterion });
  return newCriterion;
}

export async function updateCriterion(
  id: string,
  input: UpsertCriterionInput,
  updatedBy: string = 'admin'
): Promise<ScoreCriterion> {
  const updated = await runAtomicTrainingMutation(['criteria'], updatedBy, () => {
    const idx = criteria.findIndex((c) => c.id === id);
    if (idx === -1) {
      throw new Error('Không tìm thấy tiêu chí rèn luyện cần chỉnh sửa.');
    }
    const validated = normalizeAndValidateCriterionInput(input, id);
    const next: ScoreCriterion = {
      id,
      ...validated,
      effectiveFrom: input.effectiveFrom || criteria[idx].effectiveFrom,
      levels: validated.levels?.map((lv, lIdx) => ({
        ...lv,
        id: lv.id || `LV-${id}-${lIdx + 1}`,
        criterionId: id,
      })),
    };
    criteria[idx] = next;
    return next;
  });

  trainingEventBus.emit('score.criteria.updated', { action: 'UPDATE', criterion: updated });
  return updated;
}

export async function deleteCriterion(
  id: string,
  updatedBy: string = 'admin'
): Promise<{ deleted: ScoreCriterion }> {
  const deleted = await runAtomicTrainingMutation(['criteria'], updatedBy, () => {
    const idx = criteria.findIndex((c) => c.id === id);
    if (idx === -1) {
      throw new Error('Không tìm thấy tiêu chí rèn luyện cần xóa.');
    }
    const isUsedInTransactions = scoreTransactions.some((tx) => tx.criterionId === id);
    if (isUsedInTransactions) {
      throw new Error(
        'Tiêu chí này đã phát sinh giao dịch điểm của sinh viên nên không thể xóa. Vui lòng chỉnh sửa và tắt trạng thái "Đang áp dụng".'
      );
    }
    const [removed] = criteria.splice(idx, 1);
    return removed;
  });

  trainingEventBus.emit('score.criteria.updated', { action: 'DELETE', criterionId: id });
  return { deleted };
}

export function getTrainingMonths(academicYear?: string): TrainingMonth[] {
  if (academicYear) return trainingMonths.filter((m) => m.academicYear === academicYear);
  return [...trainingMonths];
}

export function getTransactions(params?: {
  studentCode?: string;
  classId?: string;
  month?: number;
  year?: number;
  status?: TransactionStatus;
}): ScoreTransaction[] {
  let list = [...scoreTransactions];
  if (params?.studentCode) {
    const clean = params.studentCode.trim().toLowerCase();
    list = list.filter((t) => t.studentCode.toLowerCase() === clean);
  }
  if (params?.classId) {
    const clean = params.classId.trim().toLowerCase();
    list = list.filter((t) => t.classId.toLowerCase() === clean);
  }
  if (params?.month !== undefined) {
    list = list.filter((t) => t.month === Number(params.month));
  }
  if (params?.year !== undefined) {
    list = list.filter((t) => t.year === Number(params.year));
  }
  if (params?.status) {
    list = list.filter((t) => t.status === params.status);
  }
  // Sắp xếp thời gian mới nhất lên đầu
  return list.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

export async function createTransaction(data: {
  studentCode: string;
  studentName?: string;
  classId: string;
  month: number;
  year: number;
  semester?: string;
  academicYear?: string;
  criterionId: string;
  occurredAt?: string;
  occurrences?: number;
  pointsPerOccurrence?: number;
  selectedLevelId?: string;
  note?: string;
  evidenceUrl?: string;
  evidenceFileName?: string;
  createdBy: string;
  createdByName?: string;
  autoSubmit?: boolean;
  forceApprove?: boolean;
}): Promise<ScoreTransaction> {
  const newTx = await runAtomicTrainingMutation(
    ['scoreTransactions', 'transactionRevisions'],
    data.createdBy || 'admin',
    () => {
      const criterion = criteria.find((c) => c.id === data.criterionId);
      if (!criterion || !criterion.isActive) {
        throw new Error('Tiêu chí rèn luyện không tồn tại hoặc đã bị ngừng sử dụng');
      }

      const tMonth = trainingMonths.find((m) => m.month === data.month && m.year === data.year);
      if (tMonth && tMonth.status === 'LOCKED') {
        throw new Error(`Tháng ${data.month}/${data.year} đã được Khóa sổ (LOCKED). Không thể tạo giao dịch mới!`);
      }

      const occurrences = data.occurrences && data.occurrences > 0 ? Number(data.occurrences) : 1;
      let pointsPerOccurrence = criterion.defaultPoints;

      if (criterion.calculationType === 'SELECT_LEVEL' && data.selectedLevelId && criterion.levels) {
        const level = criterion.levels.find((l) => l.id === data.selectedLevelId);
        if (level) {
          pointsPerOccurrence = criterion.direction === 'SUBTRACT' ? -Math.abs(level.points) : Math.abs(level.points);
        }
      } else if (criterion.calculationType === 'MANUAL_RANGE' && data.pointsPerOccurrence !== undefined) {
        const rawVal = Number(data.pointsPerOccurrence);
        const minVal = criterion.minPoints !== undefined ? criterion.minPoints : -100;
        const maxVal = criterion.maxPoints !== undefined ? criterion.maxPoints : 100;
        const clamped = Math.min(maxVal, Math.max(minVal, rawVal));
        pointsPerOccurrence = criterion.direction === 'SUBTRACT' ? -Math.abs(clamped) : Math.abs(clamped);
      } else {
        pointsPerOccurrence = criterion.direction === 'SUBTRACT' ? -Math.abs(pointsPerOccurrence) : Math.abs(pointsPerOccurrence);
      }

      const totalPointsDelta = occurrences * pointsPerOccurrence;
      const now = new Date().toISOString();

      const initialStatus: TransactionStatus = data.forceApprove
        ? 'APPROVED'
        : criterion.requireApproval
        ? data.autoSubmit
          ? 'SUBMITTED'
          : 'DRAFT'
        : 'APPROVED';

      const created: ScoreTransaction = {
        id: `TX-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        studentCode: data.studentCode.trim(),
        studentName: data.studentName || data.studentCode,
        classId: data.classId,
        monthId: `M-${data.year}-${String(data.month).padStart(2, '0')}`,
        month: data.month,
        year: data.year,
        semester: data.semester || (data.month >= 8 ? 'HK1' : 'HK2'),
        academicYear: data.academicYear || (data.month >= 8 ? `${data.year}-${data.year + 1}` : `${data.year - 1}-${data.year}`),
        categoryId: criterion.categoryId,
        categoryCode: criterion.categoryCode,
        categoryName: criterion.categoryName,
        criterionId: criterion.id,
        criterionCode: criterion.code,
        criterionName: criterion.name,
        occurredAt: data.occurredAt || now.replace('T', ' ').substring(0, 16),
        occurrences,
        pointsPerOccurrence,
        totalPointsDelta,
        note: data.note,
        evidenceUrl: data.evidenceUrl,
        evidenceFileName: data.evidenceFileName,
        createdBy: data.createdBy,
        createdByName: data.createdByName || data.createdBy,
        ...(initialStatus === 'APPROVED'
          ? {
              approvedBy: data.createdBy,
              approvedByName: data.createdByName || data.createdBy,
              approvedAt: now,
            }
          : {}),
        status: initialStatus,
        version: 1,
        createdAt: now,
        updatedAt: now,
      };

      scoreTransactions.push(created);

      transactionRevisions.push({
        id: `REV-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        transactionId: created.id,
        revisedBy: data.createdBy,
        action: 'CREATE',
        newData: created,
        timestamp: now,
      });

      return created;
    }
  );

  // Nếu giao dịch được tự động duyệt, tính lại điểm và đồng bộ PostgreSQL ren_luyen ngay
  if (newTx.status === 'APPROVED') {
    await calculateStudentMonthlyScore(
      newTx.studentCode,
      newTx.month,
      newTx.year,
      newTx.studentName,
      newTx.classId,
      data.createdBy || 'admin'
    );
  }

  trainingEventBus.emit('score.transaction.created', newTx);

  return newTx;
}

export async function approveTransaction(
  transactionId: string,
  approvedBy: string,
  approvedByName?: string
): Promise<ScoreTransaction> {
  const tx = await runAtomicTrainingMutation(
    ['scoreTransactions', 'transactionRevisions'],
    approvedBy || 'admin',
    () => {
      const found = scoreTransactions.find((t) => t.id === transactionId);
      if (!found) throw new Error('Không tìm thấy giao dịch');
      if (found.status === 'APPROVED') throw new Error('Giao dịch đã được duyệt trước đó');
      if (found.status === 'CANCELLED') throw new Error('Không thể duyệt giao dịch đã bị hủy');

      const now = new Date().toISOString();
      found.status = 'APPROVED';
      found.approvedBy = approvedBy;
      found.approvedByName = approvedByName || approvedBy;
      found.approvedAt = now;
      found.updatedAt = now;
      found.version += 1;

      transactionRevisions.push({
        id: `REV-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        transactionId: found.id,
        revisedBy: approvedBy,
        action: 'APPROVE',
        newData: found,
        timestamp: now,
      });

      return found;
    }
  );

  await calculateStudentMonthlyScore(tx.studentCode, tx.month, tx.year, tx.studentName, tx.classId, approvedBy);

  trainingEventBus.emit('score.transaction.approved', tx);

  return tx;
}

export async function rejectTransaction(
  transactionId: string,
  rejectedBy: string,
  reason: string
): Promise<ScoreTransaction> {
  const { tx, wasApproved } = await runAtomicTrainingMutation(
    ['scoreTransactions', 'transactionRevisions'],
    rejectedBy || 'admin',
    () => {
      const found = scoreTransactions.find((t) => t.id === transactionId);
      if (!found) throw new Error('Không tìm thấy giao dịch');

      const previouslyApproved = found.status === 'APPROVED';
      const now = new Date().toISOString();
      found.status = 'REJECTED';
      found.rejectionReason = reason;
      found.updatedAt = now;
      found.version += 1;

      transactionRevisions.push({
        id: `REV-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        transactionId: found.id,
        revisedBy: rejectedBy,
        action: 'REJECT',
        reason,
        timestamp: now,
      });

      return { tx: found, wasApproved: previouslyApproved };
    }
  );

  // Chỉ tính lại và đồng bộ ren_luyen nếu giao dịch trước đó đã APPROVED
  if (wasApproved) {
    await calculateStudentMonthlyScore(tx.studentCode, tx.month, tx.year, tx.studentName, tx.classId, rejectedBy);
  }

  trainingEventBus.emit('score.transaction.rejected', tx);

  return tx;
}

export async function cancelTransaction(
  transactionId: string,
  cancelledBy: string,
  reason: string,
  createReversal: boolean = false
): Promise<{ transaction: ScoreTransaction; reversal?: ScoreTransaction }> {
  const { tx, reversalTx, wasApproved } = await runAtomicTrainingMutation(
    ['scoreTransactions', 'transactionRevisions'],
    cancelledBy || 'admin',
    () => {
      const found = scoreTransactions.find((t) => t.id === transactionId);
      if (!found) throw new Error('Không tìm thấy giao dịch');

      const previouslyApproved = found.status === 'APPROVED';
      const now = new Date().toISOString();

      found.status = 'CANCELLED';
      found.cancellationReason = reason;
      found.updatedAt = now;
      found.version += 1;

      transactionRevisions.push({
        id: `REV-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        transactionId: found.id,
        revisedBy: cancelledBy,
        action: 'CANCEL',
        reason,
        timestamp: now,
      });

      let reversal: ScoreTransaction | undefined;
      if (createReversal && previouslyApproved) {
        reversal = {
          id: `TX-REV-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
          studentCode: found.studentCode,
          studentName: found.studentName,
          classId: found.classId,
          monthId: found.monthId,
          month: found.month,
          year: found.year,
          semester: found.semester,
          academicYear: found.academicYear,
          categoryId: found.categoryId,
          categoryCode: found.categoryCode,
          categoryName: found.categoryName,
          criterionId: found.criterionId,
          criterionCode: found.criterionCode,
          criterionName: `[Giao dịch đảo] ${found.criterionName}`,
          occurredAt: now.replace('T', ' ').substring(0, 16),
          occurrences: found.occurrences,
          pointsPerOccurrence: -found.pointsPerOccurrence,
          totalPointsDelta: -found.totalPointsDelta,
          note: `Đảo giao dịch #${found.id}: ${reason}`,
          createdBy: cancelledBy,
          approvedBy: cancelledBy,
          approvedAt: now,
          status: 'APPROVED',
          isReversal: true,
          reversesTransactionId: found.id,
          version: 1,
          createdAt: now,
          updatedAt: now,
        };
        scoreTransactions.push(reversal);
      }

      return { tx: found, reversalTx: reversal, wasApproved: previouslyApproved };
    }
  );

  if (wasApproved) {
    await calculateStudentMonthlyScore(tx.studentCode, tx.month, tx.year, tx.studentName, tx.classId, cancelledBy);
  }

  trainingEventBus.emit('score.transaction.cancelled', { original: tx, reversal: reversalTx });

  return { transaction: tx, reversal: reversalTx };
}

export async function updateMonthStatus(
  month: number,
  year: number,
  status: MonthStatus,
  user: string,
  reopenReason?: string
): Promise<TrainingMonth> {
  const mObj = await runAtomicTrainingMutation(['trainingMonths'], user || 'admin', () => {
    let found = trainingMonths.find((m) => m.month === month && m.year === year);
    const now = new Date().toISOString();

    if (!found) {
      found = {
        id: `M-${year}-${String(month).padStart(2, '0')}`,
        month,
        year,
        semester: month >= 8 ? 'HK1' : 'HK2',
        academicYear: month >= 8 ? `${year}-${year + 1}` : `${year - 1}-${year}`,
        status,
        isApplied: true,
      };
      trainingMonths.push(found);
    }

    found.status = status;
    if (status === 'PUBLISHED') found.publishedAt = now;
    if (status === 'LOCKED') {
      found.lockedAt = now;
      found.lockedBy = user;
    }
    if (reopenReason) {
      found.reopenReason = reopenReason;
    }
    return found;
  });

  trainingEventBus.emit(status === 'LOCKED' ? 'score.month.locked' : 'score.month.published', mObj);

  return mObj;
}

export function getAppeals(params?: { studentCode?: string; status?: string }): ScoreAppeal[] {
  let list = [...appeals];
  if (params?.studentCode) {
    const clean = params.studentCode.trim().toLowerCase();
    list = list.filter((a) => a.studentCode.toLowerCase() === clean);
  }
  if (params?.status) {
    list = list.filter((a) => a.status === params.status);
  }
  return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function createAppeal(data: Partial<ScoreAppeal>): Promise<ScoreAppeal> {
  const appeal = await runAtomicTrainingMutation(['appeals'], data.studentCode || 'student', () => {
    const now = new Date().toISOString();
    const created: ScoreAppeal = {
      id: `APP-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      studentCode: data.studentCode!,
      studentName: data.studentName || data.studentCode,
      transactionId: data.transactionId,
      monthId: data.monthId || `M-${data.year || 2026}-${String(data.month || 11).padStart(2, '0')}`,
      month: data.month || 11,
      year: data.year || 2026,
      title: data.title || 'Khiếu nại điểm rèn luyện',
      reason: data.reason || '',
      evidenceUrl: data.evidenceUrl,
      status: 'PENDING',
      createdAt: now,
      updatedAt: now,
    };
    appeals.push(created);
    return created;
  });

  trainingEventBus.emit('score.appeal.updated', appeal);

  return appeal;
}

export async function resolveAppeal(
  appealId: string,
  status: 'ACCEPTED' | 'REJECTED',
  replyNote: string,
  reviewedBy: string
): Promise<ScoreAppeal> {
  const app = await runAtomicTrainingMutation(['appeals'], reviewedBy || 'admin', () => {
    const found = appeals.find((a) => a.id === appealId);
    if (!found) throw new Error('Không tìm thấy khiếu nại');

    const now = new Date().toISOString();
    found.status = status;
    found.replyNote = replyNote;
    found.reviewedBy = reviewedBy;
    found.reviewedAt = now;
    found.updatedAt = now;
    return found;
  });

  trainingEventBus.emit('score.appeal.updated', app);

  return app;
}

export async function syncStudentInTrainingStore(
  maSV: string,
  patch: { hoTen?: string; lop?: string }
): Promise<{ updatedCount: number }> {
  const clean = maSV.trim().toLowerCase();
  if (!clean) return { updatedCount: 0 };

  await ensureTrainingEngineFresh();
  const changedKeys: TrainingEntityKey[] = [];
  const affectedKeys: TrainingEntityKey[] = ['officerAssignments', 'scoreTransactions', 'monthlyAccounts', 'appeals'];
  const prevSnap = snapshotEntities(affectedKeys);
  let updatedCount = 0;

  let assignmentsChanged = false;
  for (const a of officerAssignments) {
    if (a.studentCode?.trim().toLowerCase() === clean) {
      let rowChanged = false;
      if (patch.hoTen !== undefined && a.studentName !== patch.hoTen) {
        a.studentName = patch.hoTen;
        rowChanged = true;
      }
      if (patch.lop !== undefined && a.classId !== patch.lop) {
        a.classId = patch.lop;
        rowChanged = true;
      }
      if (rowChanged) {
        updatedCount++;
        assignmentsChanged = true;
      }
    }
  }
  if (assignmentsChanged) changedKeys.push('officerAssignments');

  let txChanged = false;
  for (const tx of scoreTransactions) {
    if (tx.studentCode?.trim().toLowerCase() === clean) {
      let rowChanged = false;
      if (patch.hoTen !== undefined && tx.studentName !== patch.hoTen) {
        tx.studentName = patch.hoTen;
        rowChanged = true;
      }
      if (patch.lop !== undefined && tx.classId !== patch.lop) {
        tx.classId = patch.lop;
        rowChanged = true;
      }
      if (rowChanged) {
        updatedCount++;
        txChanged = true;
      }
    }
  }
  if (txChanged) changedKeys.push('scoreTransactions');

  let accChanged = false;
  for (const acc of monthlyAccounts) {
    if (acc.studentCode?.trim().toLowerCase() === clean) {
      let rowChanged = false;
      if (patch.hoTen !== undefined && acc.studentName !== patch.hoTen) {
        acc.studentName = patch.hoTen;
        rowChanged = true;
      }
      if (patch.lop !== undefined && acc.classId !== patch.lop) {
        acc.classId = patch.lop;
        rowChanged = true;
      }
      if (rowChanged) {
        updatedCount++;
        accChanged = true;
      }
    }
  }
  if (accChanged) changedKeys.push('monthlyAccounts');

  let appealsChanged = false;
  for (const ap of appeals) {
    if (ap.studentCode?.trim().toLowerCase() === clean) {
      if (patch.hoTen !== undefined && ap.studentName !== patch.hoTen) {
        ap.studentName = patch.hoTen;
        updatedCount++;
        appealsChanged = true;
      }
    }
  }
  if (appealsChanged) changedKeys.push('appeals');

  if (updatedCount > 0 && changedKeys.length > 0) {
    try {
      await persistTrainingEntities(changedKeys, 'system_sync');
      trainingEventBus.emit('score.student.synced', { maSV: maSV.trim(), patch, updatedCount });
    } catch (err) {
      restoreEntities(prevSnap);
      dbModule.assertNoJsonFallbackInProduction('trainingEngine:syncStudent', err);
      throw err;
    }
  }
  return { updatedCount };
}

export async function syncStaffNameInTrainingStore(
  oldName: string,
  newName: string
): Promise<{ updatedCount: number }> {
  const cleanOld = oldName.trim().toLowerCase();
  const cleanNew = newName.trim();
  if (!cleanOld || !cleanNew || cleanOld === cleanNew.toLowerCase()) {
    return { updatedCount: 0 };
  }

  await ensureTrainingEngineFresh();
  const prevSnap = snapshotEntities(['scoreTransactions', 'appeals']);
  const changedKeys: TrainingEntityKey[] = [];
  let updatedCount = 0;

  let txChanged = false;
  for (const tx of scoreTransactions) {
    let rowChanged = false;
    if (tx.createdByName?.trim().toLowerCase() === cleanOld && tx.createdByName !== cleanNew) {
      tx.createdByName = cleanNew;
      rowChanged = true;
    }
    if (tx.approvedByName?.trim().toLowerCase() === cleanOld && tx.approvedByName !== cleanNew) {
      tx.approvedByName = cleanNew;
      rowChanged = true;
    }
    if (rowChanged) {
      updatedCount++;
      txChanged = true;
    }
  }
  if (txChanged) changedKeys.push('scoreTransactions');

  let appealsChanged = false;
  for (const ap of appeals) {
    if (ap.reviewedBy?.trim().toLowerCase() === cleanOld && ap.reviewedBy !== cleanNew) {
      ap.reviewedBy = cleanNew;
      updatedCount++;
      appealsChanged = true;
    }
  }
  if (appealsChanged) changedKeys.push('appeals');

  if (updatedCount > 0 && changedKeys.length > 0) {
    try {
      await persistTrainingEntities(changedKeys, 'system_sync');
      trainingEventBus.emit('score.student.synced', {
        staffRename: { oldName: oldName.trim(), newName: cleanNew },
        updatedCount,
      });
    } catch (err) {
      restoreEntities(prevSnap);
      dbModule.assertNoJsonFallbackInProduction('trainingEngine:syncStaffName', err);
      throw err;
    }
  }

  return { updatedCount };
}

export async function reconcileTrainingStoreWithStudents(
  students: Array<{ maSV: string; hoTen: string; lop: string }>
): Promise<{ updatedCount: number }> {
  await ensureTrainingEngineFresh();
  const map = new Map<string, { hoTen: string; lop: string }>();
  for (const s of students) {
    if (s.maSV) {
      map.set(s.maSV.trim().toLowerCase(), { hoTen: s.hoTen, lop: s.lop });
    }
  }

  const prevSnap = snapshotEntities(['officerAssignments', 'scoreTransactions', 'monthlyAccounts', 'appeals']);
  const changedKeys: TrainingEntityKey[] = [];
  let updatedCount = 0;

  let assignChanged = false;
  for (const a of officerAssignments) {
    const canon = map.get(a.studentCode?.trim().toLowerCase() || '');
    if (!canon) continue;
    let changed = false;
    if (canon.hoTen && a.studentName !== canon.hoTen) {
      a.studentName = canon.hoTen;
      changed = true;
    }
    if (canon.lop && a.classId !== canon.lop) {
      a.classId = canon.lop;
      changed = true;
    }
    if (changed) {
      updatedCount++;
      assignChanged = true;
    }
  }
  if (assignChanged) changedKeys.push('officerAssignments');

  let txChanged = false;
  for (const tx of scoreTransactions) {
    const canon = map.get(tx.studentCode?.trim().toLowerCase() || '');
    if (!canon) continue;
    let changed = false;
    if (canon.hoTen && tx.studentName !== canon.hoTen) {
      tx.studentName = canon.hoTen;
      changed = true;
    }
    if (canon.lop && tx.classId !== canon.lop) {
      tx.classId = canon.lop;
      changed = true;
    }
    if (changed) {
      updatedCount++;
      txChanged = true;
    }
  }
  if (txChanged) changedKeys.push('scoreTransactions');

  let accChanged = false;
  for (const acc of monthlyAccounts) {
    const canon = map.get(acc.studentCode?.trim().toLowerCase() || '');
    if (!canon) continue;
    let changed = false;
    if (canon.hoTen && acc.studentName !== canon.hoTen) {
      acc.studentName = canon.hoTen;
      changed = true;
    }
    if (canon.lop && acc.classId !== canon.lop) {
      acc.classId = canon.lop;
      changed = true;
    }
    if (changed) {
      updatedCount++;
      accChanged = true;
    }
  }
  if (accChanged) changedKeys.push('monthlyAccounts');

  let appealsChanged = false;
  for (const ap of appeals) {
    const canon = map.get(ap.studentCode?.trim().toLowerCase() || '');
    if (!canon) continue;
    if (canon.hoTen && ap.studentName !== canon.hoTen) {
      ap.studentName = canon.hoTen;
      updatedCount++;
      appealsChanged = true;
    }
  }
  if (appealsChanged) changedKeys.push('appeals');

  if (updatedCount > 0 && changedKeys.length > 0) {
    try {
      await persistTrainingEntities(changedKeys, 'system_reconcile');
    } catch (err) {
      restoreEntities(prevSnap);
      dbModule.assertNoJsonFallbackInProduction('trainingEngine:reconcileStudents', err);
      throw err;
    }
  }
  return { updatedCount };
}

export async function cleanupStudentInTrainingStore(maSV: string): Promise<void> {
  const clean = maSV.trim().toLowerCase();
  if (!clean) return;
  await ensureTrainingEngineFresh();
  const keys: TrainingEntityKey[] = ['officerAssignments', 'scoreTransactions', 'monthlyAccounts', 'appeals'];
  const prevSnap = snapshotEntities(keys);

  const prevLen =
    officerAssignments.length +
    scoreTransactions.length +
    monthlyAccounts.length +
    appeals.length;

  officerAssignments = officerAssignments.filter((a) => a.studentCode?.trim().toLowerCase() !== clean);
  scoreTransactions = scoreTransactions.filter((tx) => tx.studentCode?.trim().toLowerCase() !== clean);
  monthlyAccounts = monthlyAccounts.filter((acc) => acc.studentCode?.trim().toLowerCase() !== clean);
  appeals = appeals.filter((ap) => ap.studentCode?.trim().toLowerCase() !== clean);

  const nextLen =
    officerAssignments.length +
    scoreTransactions.length +
    monthlyAccounts.length +
    appeals.length;

  if (nextLen !== prevLen) {
    try {
      await persistTrainingEntities(keys, 'system_cleanup');
    } catch (err) {
      restoreEntities(prevSnap);
      dbModule.assertNoJsonFallbackInProduction('trainingEngine:cleanupStudent', err);
      throw err;
    }
  }
}

export async function clearOperationalTrainingStudentData(updatedBy: string = 'admin'): Promise<void> {
  await runAtomicTrainingMutation(
    [
      'officerAssignments',
      'scoreTransactions',
      'transactionRevisions',
      'monthlyAccounts',
      'appeals',
      'semesterSummaries',
      'yearSummaries',
    ],
    updatedBy,
    () => {
      officerAssignments = [];
      scoreTransactions = [];
      transactionRevisions = [];
      monthlyAccounts = [];
      appeals = [];
      semesterSummaries = [];
      yearSummaries = [];
    }
  );
}

