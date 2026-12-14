import * as dbModule from './index';
import fs from 'fs';
import path from 'path';

const db = (dbModule as any).db;
const pool = (dbModule as any).pool;
import {
  users,
  sinhVien,
  monHoc,
  diem,
  renLuyen,
  thoiKhoaBieu,
  thiLaiHocLai,
  namHoc,
  hocKy,
  lop,
  diemDanh,
  thongBaoKiemTra,
  nghiLe,
  auditLogs,
  systemConfig,
} from './schema';
import { eq, and, sql, ilike, or } from 'drizzle-orm';
import { INITIAL_SINH_VIEN } from '../data/initialData';
import {
  assertSafeUserPersistencePayload,
  redactSensitiveText,
  stripForbiddenCredentialFields,
} from '../utils/safeUserDto';
import { FACULTY_KTCS, FACULTY_O_TO, normalizeFacultyName } from '../utils/classHelper';
import type { FacultyCatalogItem } from '../types';

// Persistent storage file for non-production local fallback only
const DATA_STORE_PATH = path.join(process.cwd(), '.app_data_storage.json');

export const DEFAULT_SYSTEM_CONFIG: Record<string, any> = {
  schoolName: 'Trường Đại học Trần Đại Nghĩa (TDNU)',
  schoolCode: 'TDNU',
  campusAddress: '189 Nguyễn Oanh, Phường 10, Quận Gò Vấp, TP. Hồ Chí Minh',
  adminName: 'Dương Hữu Tuyến',
  adminUnit: 'Quản trị hệ thống · Phòng Đào tạo',
  hotline: '028.3894.1234',
  contactEmail: 'admin@tdnu.edu.vn',
  supportHours: 'Thứ 2 – Thứ 6 · 07:30 – 17:00',
  facebookUrl: 'https://www.facebook.com',
  tiktokUrl: 'https://www.tiktok.com',
  zaloUrl: 'https://zalo.me/02838941234',
  holidayThemeMode: 'AUTO',
  holidayBannerText: '',
  absenceWarningThreshold: 10,
  absenceBanThreshold: 20,
  minPassGrade10: 4.0,
  minPassGrade4: 1.0,
  regularStudentBaseRL: 70,
  classOfficerBaseRL: 75,
  sessionTimeoutMinutes: 10,
  maxPasswordRetries: 5,
  maintenanceMode: false,
};

// In-memory fallback repositories (strictly disabled in production via assertNoJsonFallbackInProduction)
let memoryUsers: any[] = [];
let memorySinhVien: any[] = [...INITIAL_SINH_VIEN];
let memoryMonHoc: any[] = [];
let memoryDiem: any[] = [];
let memoryRenLuyen: any[] = [];
let memoryThoiKhoaBieu: any[] = [];
let memoryThiLaiHocLai: any[] = [];
let memoryNamHoc: any[] = [];
let memoryHocKy: any[] = [];
let memoryLop: any[] = [];
let memoryDiemDanh: any[] = [];
let memoryThongBaoKiemTra: any[] = [];
let memoryNghiLe: any[] = [];
let memoryAuditLogs: any[] = [];
let memoryIdMapping: any[] = [];
let memoryMigrationConflictLog: any[] = [];
let memorySystemConfig: Record<string, any> = { ...DEFAULT_SYSTEM_CONFIG };

export function saveToDisk() {
  if (dbModule.isProductionStrictDbMode() || process.env.NODE_ENV === 'test') {
    return;
  }
  try {
    const payload = {
      memoryUsers,
      memorySinhVien,
      memoryMonHoc,
      memoryDiem,
      memoryRenLuyen,
      memoryThoiKhoaBieu,
      memoryThiLaiHocLai,
      memoryNamHoc,
      memoryHocKy,
      memoryLop,
      memoryDiemDanh,
      memoryThongBaoKiemTra,
      memoryNghiLe,
      memoryAuditLogs,
      memoryIdMapping,
      memoryMigrationConflictLog,
      memorySystemConfig,
    };
    fs.writeFileSync(DATA_STORE_PATH, JSON.stringify(payload, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[Storage] Error persisting data store to disk:', redactSensitiveText(err));
  }
}

export function loadFromDisk() {
  if (dbModule.isProductionStrictDbMode() || process.env.NODE_ENV === 'test') {
    return;
  }
  try {
    if (fs.existsSync(DATA_STORE_PATH)) {
      const raw = fs.readFileSync(DATA_STORE_PATH, 'utf-8');
      const data = JSON.parse(raw);
      if (Array.isArray(data.memoryUsers) && data.memoryUsers.length > 0) {
        memoryUsers = data.memoryUsers.map((u: any) => stripForbiddenCredentialFields(u));
      }
      if (Array.isArray(data.memorySinhVien)) {
        memorySinhVien = data.memorySinhVien;
      } else {
        memorySinhVien = [...INITIAL_SINH_VIEN];
      }
      if (Array.isArray(data.memoryMonHoc)) memoryMonHoc = data.memoryMonHoc;
      if (Array.isArray(data.memoryDiem)) memoryDiem = data.memoryDiem;
      if (Array.isArray(data.memoryRenLuyen)) memoryRenLuyen = data.memoryRenLuyen;
      if (Array.isArray(data.memoryThoiKhoaBieu)) memoryThoiKhoaBieu = data.memoryThoiKhoaBieu;
      if (Array.isArray(data.memoryThiLaiHocLai)) memoryThiLaiHocLai = data.memoryThiLaiHocLai;
      if (Array.isArray(data.memoryNamHoc)) memoryNamHoc = data.memoryNamHoc;
      if (Array.isArray(data.memoryHocKy)) memoryHocKy = data.memoryHocKy;
      if (Array.isArray(data.memoryLop)) memoryLop = data.memoryLop;
      if (Array.isArray(data.memoryDiemDanh)) memoryDiemDanh = data.memoryDiemDanh;
      if (Array.isArray(data.memoryThongBaoKiemTra)) memoryThongBaoKiemTra = data.memoryThongBaoKiemTra;
      if (Array.isArray(data.memoryNghiLe)) memoryNghiLe = data.memoryNghiLe;
      if (Array.isArray(data.memoryAuditLogs)) memoryAuditLogs = data.memoryAuditLogs;
      if (Array.isArray(data.memoryIdMapping)) memoryIdMapping = data.memoryIdMapping;
      if (Array.isArray(data.memoryMigrationConflictLog)) memoryMigrationConflictLog = data.memoryMigrationConflictLog;
      if (data.memorySystemConfig && typeof data.memorySystemConfig === 'object') {
        memorySystemConfig = { ...memorySystemConfig, ...data.memorySystemConfig };
      }
      console.log(`[Storage] Loaded persistent store: ${memorySinhVien.length} SV, ${memoryDiemDanh.length} điểm danh, ${memoryThongBaoKiemTra.length} thông báo KT, ${memoryAuditLogs.length} audit logs, ${memoryIdMapping.length} ID mappings`);
    }

    if (memoryAuditLogs.length === 0) {
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const formatTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
      memoryAuditLogs = [
        {
          id: `LOG-INIT-${Date.now()}-1`,
          timestamp: formatTime(new Date(now.getTime() - 60000)),
          user: 'system',
          role: 'SYSTEM',
          action: 'LOGIN',
          target: 'Hệ thống Quản trị & CSDL',
          details: 'Khởi động máy chủ cơ sở dữ liệu TDNU EDU và nạp toàn bộ cấu hình hệ thống',
          status: 'SUCCESS',
          ip: '127.0.0.1',
          createdAt: new Date(now.getTime() - 60000).toISOString(),
        },
        {
          id: `LOG-INIT-${Date.now()}-2`,
          timestamp: formatTime(now),
          user: 'system',
          role: 'SYSTEM',
          action: 'RBAC',
          target: 'Phân quyền Role-Based Access Control',
          details: 'Kích hoạt chính sách bảo mật RBAC và xác thực quyền hạn tài khoản Quản trị viên',
          status: 'SUCCESS',
          ip: '127.0.0.1',
          createdAt: now.toISOString(),
        },
      ];
      saveToDisk();
    }
  } catch (err) {
    console.warn('[Storage] Error reading persistent store:', err);
  }
}

// Automatically load from disk on boot
loadFromDisk();

export async function ensureDatabaseSchema() {
  if (!pool) return;
  try {
    const client = await pool.connect();
    try {
      const requiredTables = [
        'users',
        'sinh_vien',
        'mon_hoc',
        'diem',
        'ren_luyen',
        'thoi_khoa_bieu',
        'thi_lai_hoc_lai',
        'nam_hoc',
        'hoc_ky',
        'lop',
        'diem_danh',
        'thong_bao_kiem_tra',
        'nghi_le',
        'audit_logs',
        'id_mapping',
        'migration_conflict_log',
        'system_config',
      ];
      const checkRes = await client.query(
        `SELECT
           has_schema_privilege(current_user, 'public', 'CREATE') AS can_create,
           (
             SELECT COUNT(*)::int
             FROM information_schema.tables
             WHERE table_schema = 'public' AND table_name = ANY($1)
           ) AS existing_count`,
        [requiredTables]
      );
      const { can_create: canCreate, existing_count: existingCount } = (checkRes.rows[0] as {
        can_create: boolean;
        existing_count: number;
      }) || {
        can_create: false,
        existing_count: 0,
      };
      if (existingCount === requiredTables.length) {
        console.log('[DB] PostgreSQL core schema verified (all required tables present).');
        return;
      }
      if (!canCreate) {
        console.warn(
          `[DB] Core schema check: ${existingCount}/${requiredTables.length} tables present; skipping runtime DDL because current DB role has no CREATE privilege on schema public.`
        );
        return;
      }
      await client.query(`
        CREATE TABLE IF NOT EXISTS "system_config" (
          "config_key" text PRIMARY KEY NOT NULL,
          "config_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
          "version" integer NOT NULL DEFAULT 1,
          "updated_by" text,
          "updated_at" timestamptz NOT NULL DEFAULT now()
        );

        CREATE TABLE IF NOT EXISTS "users" (
          "id" text PRIMARY KEY NOT NULL,
          "username" text NOT NULL UNIQUE,
          "full_name" text NOT NULL,
          "role" text NOT NULL,
          "email" text NOT NULL,
          "password" text,
          "avatar" text,
          "student_code" text,
          "faculty" text,
          "status" text DEFAULT 'ACTIVE',
          "permissions" jsonb,
          "created_at" text
        );

        CREATE TABLE IF NOT EXISTS "sinh_vien" (
          "ma_sv" text PRIMARY KEY NOT NULL,
          "ho_ten" text NOT NULL,
          "avatar" text,
          "ngay_sinh" text NOT NULL,
          "gioi_tinh" text NOT NULL,
          "lop" text NOT NULL,
          "khoa" text NOT NULL,
          "so_dien_thoai" text NOT NULL,
          "email" text NOT NULL,
          "dia_chi" text NOT NULL,
          "ho_so_file" text,
          "ho_so_file_name" text,
          "ho_so_files" jsonb,
          "ngay_nhap_hoc" text NOT NULL,
          "trang_thai" text NOT NULL DEFAULT 'Đang học'
        );

        CREATE TABLE IF NOT EXISTS "mon_hoc" (
          "ma_mh" text PRIMARY KEY NOT NULL,
          "ten_mh" text NOT NULL,
          "so_tin_chi" integer NOT NULL,
          "khoa_phu_trach" text,
          "khoa" text,
          "loai_mon" text,
          "hoc_ky" text,
          "nam_hoc" text,
          "lop" text,
          "le_phi_thi_lai" integer,
          "le_phi_hoc_lai" integer
        );

        CREATE TABLE IF NOT EXISTS "diem" (
          "id" text PRIMARY KEY NOT NULL,
          "ma_sv" text NOT NULL,
          "ho_ten_sv" text,
          "ma_mh" text NOT NULL,
          "ten_mh" text,
          "so_tin_chi" integer,
          "hoc_ky" text NOT NULL,
          "nam_hoc" text NOT NULL,
          "diem_chuyen_can" double precision NOT NULL DEFAULT 0,
          "diem_giua_ky" double precision NOT NULL DEFAULT 0,
          "diem_cuoi_ky" double precision NOT NULL DEFAULT 0,
          "diem_tong_ket_10" double precision NOT NULL DEFAULT 0,
          "diem_thang_4" double precision NOT NULL DEFAULT 0,
          "diem_chu" text NOT NULL DEFAULT 'F',
          "trang_thai" text NOT NULL DEFAULT 'FAILED'
        );

        CREATE TABLE IF NOT EXISTS "ren_luyen" (
          "id" text PRIMARY KEY NOT NULL,
          "ma_sv" text NOT NULL,
          "ho_ten_sv" text,
          "lop" text,
          "thang" integer NOT NULL,
          "nam" integer NOT NULL,
          "diem_rl" integer NOT NULL DEFAULT 0,
          "xep_loai" text NOT NULL,
          "nhan_xet" text,
          "nguoi_danh_gia" text,
          "ngay_danh_gia" text,
          "diem_muc_1" integer,
          "diem_muc_2" integer,
          "diem_muc_3" integer,
          "hoc_ky" text
        );

        CREATE TABLE IF NOT EXISTS "thoi_khoa_bieu" (
          "id" text PRIMARY KEY NOT NULL,
          "tkb_id" text,
          "ma_sv" text NOT NULL,
          "lop" text,
          "lop_id" text,
          "hoc_ky" text NOT NULL,
          "hoc_ky_id" text,
          "nam_hoc" text NOT NULL,
          "nam_hoc_id" text,
          "tuan_tu" integer DEFAULT 1,
          "tuan_den" integer DEFAULT 15,
          "tuan" integer DEFAULT 1,
          "danh_sach_tuan" jsonb,
          "ma_mh" text NOT NULL,
          "ten_mh" text NOT NULL,
          "so_tin_chi" integer NOT NULL DEFAULT 0,
          "giang_vien" text,
          "phong_hoc" text,
          "lich_hoc" jsonb NOT NULL,
          "thong_bao_kiem_tra" jsonb
        );

        CREATE TABLE IF NOT EXISTS "thi_lai_hoc_lai" (
          "id" text PRIMARY KEY NOT NULL,
          "ma_sv" text NOT NULL,
          "ho_ten_sv" text,
          "ma_mh" text NOT NULL,
          "ten_mh" text NOT NULL,
          "so_tin_chi" integer NOT NULL,
          "loai_dang_ky" text NOT NULL,
          "lan_thi" integer NOT NULL DEFAULT 1,
          "hoc_ky" text NOT NULL,
          "nam_hoc" text NOT NULL,
          "phi_diem" integer NOT NULL DEFAULT 0,
          "trang_thai" text NOT NULL DEFAULT 'CHO_DUYET',
          "ket_qua" text DEFAULT 'CHUA_CO_DIEM',
          "ngay_dang_ky" text NOT NULL
        );

        CREATE TABLE IF NOT EXISTS "nam_hoc" (
          "nam_hoc_id" text PRIMARY KEY NOT NULL,
          "ten_nam_hoc" text NOT NULL
        );

        CREATE TABLE IF NOT EXISTS "hoc_ky" (
          "hoc_ky_id" text PRIMARY KEY NOT NULL,
          "ten_hoc_ky" text NOT NULL,
          "nam_hoc_id" text NOT NULL,
          "ngay_bat_dau" text,
          "ngay_ket_thuc" text
        );

        CREATE TABLE IF NOT EXISTS "lop" (
          "lop_id" text PRIMARY KEY NOT NULL,
          "ten_lop" text NOT NULL,
          "khoa" text NOT NULL,
          "nam_nhap_hoc" integer NOT NULL
        );

        CREATE TABLE IF NOT EXISTS "diem_danh" (
          "id" text PRIMARY KEY NOT NULL,
          "ma_sv" text NOT NULL,
          "ho_ten_sv" text,
          "ma_mh" text NOT NULL,
          "ten_mh" text,
          "lop" text,
          "ngay" text NOT NULL,
          "so_tiet_nghi" integer NOT NULL DEFAULT 0,
          "co_phep" boolean NOT NULL DEFAULT false,
          "ghi_chu" text,
          "nguoi_diem_danh" text,
          "created_at" text
        );

        CREATE TABLE IF NOT EXISTS "thong_bao_kiem_tra" (
          "id" text PRIMARY KEY NOT NULL,
          "ma_mh" text NOT NULL,
          "ten_mh" text,
          "loai" text NOT NULL,
          "tieu_de" text NOT NULL,
          "noi_dung" text NOT NULL,
          "ngay_kiem_tra" text,
          "tuan_kiem_tra" integer,
          "giang_vien_tao" text,
          "created_at" text
        );

        CREATE TABLE IF NOT EXISTS "nghi_le" (
          "id" text PRIMARY KEY NOT NULL,
          "dip_le" text NOT NULL,
          "tu_ngay" text NOT NULL,
          "den_ngay" text NOT NULL,
          "ghi_chu" text,
          "lop" text,
          "hoc_ky" text,
          "nam_hoc" text,
          "created_at" text
        );

        CREATE TABLE IF NOT EXISTS "audit_logs" (
          "id" text PRIMARY KEY NOT NULL,
          "timestamp" text NOT NULL,
          "user" text NOT NULL,
          "role" text NOT NULL,
          "action" text NOT NULL,
          "target" text NOT NULL,
          "details" text NOT NULL,
          "status" text NOT NULL DEFAULT 'SUCCESS',
          "ip" text,
          "created_at" text
        );

        ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "permissions" jsonb;
        ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "avatar" text;
        ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "student_code" text;
        ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "faculty" text;
        ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'ACTIVE';
        ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "created_at" text;

        ALTER TABLE "sinh_vien" ADD COLUMN IF NOT EXISTS "avatar" text;
        ALTER TABLE "sinh_vien" ADD COLUMN IF NOT EXISTS "lop_id" text;
        ALTER TABLE "sinh_vien" ADD COLUMN IF NOT EXISTS "ho_so_file" text;
        ALTER TABLE "sinh_vien" ADD COLUMN IF NOT EXISTS "ho_so_file_name" text;
        ALTER TABLE "sinh_vien" ADD COLUMN IF NOT EXISTS "ho_so_files" jsonb;

        ALTER TABLE "diem" ADD COLUMN IF NOT EXISTS "hoc_ky_id" text;
        ALTER TABLE "diem" ADD COLUMN IF NOT EXISTS "nam_hoc_id" text;
        ALTER TABLE "diem" ADD COLUMN IF NOT EXISTS "diem_chuyen_can_num" double precision;
        ALTER TABLE "diem" ADD COLUMN IF NOT EXISTS "diem_giua_ky_num" double precision;
        ALTER TABLE "diem" ADD COLUMN IF NOT EXISTS "diem_cuoi_ky_num" double precision;
        ALTER TABLE "diem" ADD COLUMN IF NOT EXISTS "diem_tong_ket_10_num" double precision;
        ALTER TABLE "diem" ADD COLUMN IF NOT EXISTS "diem_thang_4_num" double precision;

        ALTER TABLE "thi_lai_hoc_lai" ADD COLUMN IF NOT EXISTS "hoc_ky_id" text;
        ALTER TABLE "thi_lai_hoc_lai" ADD COLUMN IF NOT EXISTS "nam_hoc_id" text;

        ALTER TABLE "ren_luyen" ADD COLUMN IF NOT EXISTS "diem_muc_1" integer;
        ALTER TABLE "ren_luyen" ADD COLUMN IF NOT EXISTS "diem_muc_2" integer;
        ALTER TABLE "ren_luyen" ADD COLUMN IF NOT EXISTS "diem_muc_3" integer;
        ALTER TABLE "ren_luyen" ADD COLUMN IF NOT EXISTS "hoc_ky" text;

        ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "actor_user_id" text;
        ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "entity_type" text;
        ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "entity_id" text;
        ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "before_json" jsonb;
        ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "after_json" jsonb;
        ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "reason" text;

        CREATE TABLE IF NOT EXISTS "id_mapping" (
          "id" text PRIMARY KEY NOT NULL,
          "entity_type" text NOT NULL,
          "source_table" text NOT NULL,
          "source_id" text NOT NULL,
          "canonical_table" text NOT NULL,
          "canonical_id" text NOT NULL,
          "mapping_reason" text NOT NULL,
          "migration_status" text DEFAULT 'MIGRATED',
          "conflict_details" text,
          "migrated_at" text
        );

        CREATE TABLE IF NOT EXISTS "migration_conflict_log" (
          "id" text PRIMARY KEY NOT NULL,
          "migration_batch" text NOT NULL,
          "table_name" text NOT NULL,
          "record_id" text NOT NULL,
          "column_name" text NOT NULL,
          "conflict_type" text NOT NULL,
          "raw_value" text,
          "expected_reference" text,
          "notes" text,
          "created_at" text
        );

        ALTER TABLE "thoi_khoa_bieu" ADD COLUMN IF NOT EXISTS "tkb_id" text;
        ALTER TABLE "thoi_khoa_bieu" ADD COLUMN IF NOT EXISTS "lop_id" text;
        ALTER TABLE "thoi_khoa_bieu" ADD COLUMN IF NOT EXISTS "hoc_ky_id" text;
        ALTER TABLE "thoi_khoa_bieu" ADD COLUMN IF NOT EXISTS "nam_hoc_id" text;
        ALTER TABLE "thoi_khoa_bieu" ADD COLUMN IF NOT EXISTS "tuan_tu" integer DEFAULT 1;
        ALTER TABLE "thoi_khoa_bieu" ADD COLUMN IF NOT EXISTS "tuan_den" integer DEFAULT 15;
        ALTER TABLE "thoi_khoa_bieu" ADD COLUMN IF NOT EXISTS "tuan" integer DEFAULT 1;
        ALTER TABLE "thoi_khoa_bieu" ADD COLUMN IF NOT EXISTS "danh_sach_tuan" jsonb;
        ALTER TABLE "thoi_khoa_bieu" ADD COLUMN IF NOT EXISTS "giang_vien" text;
        ALTER TABLE "thoi_khoa_bieu" ADD COLUMN IF NOT EXISTS "phong_hoc" text;
        ALTER TABLE "thoi_khoa_bieu" ADD COLUMN IF NOT EXISTS "thong_bao_kiem_tra" jsonb;

        CREATE TABLE IF NOT EXISTS "score_policies" (
          "id" text PRIMARY KEY NOT NULL,
          "code" text NOT NULL UNIQUE,
          "name" text NOT NULL,
          "academic_year_id" text NOT NULL,
          "effective_from" text NOT NULL,
          "effective_to" text,
          "is_default" boolean DEFAULT false,
          "rounding_precision" integer DEFAULT 1,
          "officer_base_rule" text DEFAULT 'FIRST_DAY_OF_MONTH',
          "is_active" boolean DEFAULT true,
          "created_at" text,
          "updated_at" text
        );

        CREATE TABLE IF NOT EXISTS "score_categories" (
          "id" text PRIMARY KEY NOT NULL,
          "policy_id" text NOT NULL,
          "code" text NOT NULL,
          "name" text NOT NULL,
          "max_points" double precision NOT NULL,
          "display_order" integer DEFAULT 1,
          "description" text,
          "is_active" boolean DEFAULT true,
          "created_at" text,
          "updated_at" text
        );

        CREATE TABLE IF NOT EXISTS "base_score_configs" (
          "id" text PRIMARY KEY NOT NULL,
          "policy_id" text NOT NULL,
          "category_id" text NOT NULL,
          "is_officer" boolean DEFAULT false,
          "base_points" double precision NOT NULL,
          "created_at" text,
          "updated_at" text
        );

        CREATE TABLE IF NOT EXISTS "score_classifications" (
          "id" text PRIMARY KEY NOT NULL,
          "policy_id" text NOT NULL,
          "code" text NOT NULL,
          "name" text NOT NULL,
          "min_score" double precision NOT NULL,
          "max_score" double precision NOT NULL,
          "display_order" integer DEFAULT 1,
          "color_badge" text DEFAULT 'blue',
          "created_at" text,
          "updated_at" text
        );

        CREATE TABLE IF NOT EXISTS "class_officer_roles" (
          "id" text PRIMARY KEY NOT NULL,
          "code" text NOT NULL UNIQUE,
          "name" text NOT NULL,
          "base_score_bonus" double precision DEFAULT 5,
          "is_active" boolean DEFAULT true,
          "created_at" text,
          "updated_at" text
        );

        CREATE TABLE IF NOT EXISTS "class_officer_assignments" (
          "id" text PRIMARY KEY NOT NULL,
          "student_code" text NOT NULL,
          "student_name" text,
          "class_id" text NOT NULL,
          "role_id" text NOT NULL,
          "academic_year" text NOT NULL,
          "valid_from" text NOT NULL,
          "valid_to" text,
          "assigned_by" text NOT NULL,
          "status" text DEFAULT 'ACTIVE',
          "note" text,
          "created_at" text,
          "updated_at" text
        );

        CREATE TABLE IF NOT EXISTS "score_criteria" (
          "id" text PRIMARY KEY NOT NULL,
          "policy_id" text NOT NULL,
          "category_id" text NOT NULL,
          "code" text NOT NULL,
          "name" text NOT NULL,
          "direction" text NOT NULL,
          "calculation_type" text NOT NULL,
          "default_points" double precision NOT NULL,
          "min_points" double precision,
          "max_points" double precision,
          "max_occurrences_per_day" integer,
          "max_occurrences_per_month" integer,
          "require_note" boolean DEFAULT false,
          "require_evidence" boolean DEFAULT false,
          "require_approval" boolean DEFAULT true,
          "allow_batch" boolean DEFAULT true,
          "effective_from" text NOT NULL,
          "effective_to" text,
          "is_active" boolean DEFAULT true,
          "created_at" text,
          "updated_at" text
        );

        CREATE TABLE IF NOT EXISTS "training_months" (
          "id" text PRIMARY KEY NOT NULL,
          "month" integer NOT NULL,
          "year" integer NOT NULL,
          "semester" text NOT NULL,
          "academic_year" text NOT NULL,
          "status" text DEFAULT 'DRAFT',
          "opened_at" text,
          "published_at" text,
          "locked_at" text,
          "locked_by" text,
          "reopen_reason" text,
          "is_applied" boolean DEFAULT true,
          "created_at" text,
          "updated_at" text
        );

        CREATE TABLE IF NOT EXISTS "score_transactions" (
          "id" text PRIMARY KEY NOT NULL,
          "student_code" text NOT NULL,
          "student_name" text,
          "class_id" text NOT NULL,
          "month_id" text NOT NULL,
          "month" integer NOT NULL,
          "year" integer NOT NULL,
          "semester" text NOT NULL,
          "academic_year" text NOT NULL,
          "category_id" text NOT NULL,
          "criterion_id" text NOT NULL,
          "occurred_at" text NOT NULL,
          "occurrences" integer DEFAULT 1,
          "points_per_occurrence" double precision NOT NULL,
          "total_points_delta" double precision NOT NULL,
          "note" text,
          "evidence_url" text,
          "evidence_file_name" text,
          "batch_id" text,
          "created_by" text NOT NULL,
          "approved_by" text,
          "approved_at" text,
          "status" text DEFAULT 'DRAFT',
          "rejection_reason" text,
          "cancellation_reason" text,
          "is_reversal" boolean DEFAULT false,
          "reverses_transaction_id" text,
          "version" integer DEFAULT 1,
          "created_at" text,
          "updated_at" text
        );

        CREATE TABLE IF NOT EXISTS "score_appeals" (
          "id" text PRIMARY KEY NOT NULL,
          "student_code" text NOT NULL,
          "student_name" text,
          "transaction_id" text,
          "month_id" text NOT NULL,
          "month" integer NOT NULL,
          "year" integer NOT NULL,
          "title" text NOT NULL,
          "reason" text NOT NULL,
          "evidence_url" text,
          "status" text DEFAULT 'PENDING',
          "reply_note" text,
          "reviewed_by" text,
          "reviewed_at" text,
          "created_at" text,
          "updated_at" text
        );
      `);
      console.log('[DB] PostgreSQL schema checked & initialized successfully.');
    } finally {
      client.release();
    }
  } catch (err: any) {
    console.warn('[DB] Auto-migration check:', redactSensitiveText(err?.message));
  }
}

export async function seedInitialDataIfNeeded() {
  // SEC-06: Never seed default credentials in production
  if (process.env.NODE_ENV === 'production') {
    if (db) {
      await ensureDatabaseSchema();
    }
    return;
  }
  if (!db) {
    dbModule.assertNoJsonFallbackInProduction('seedInitialDataIfNeeded:no_db');
    return;
  }
  try {
    await ensureDatabaseSchema();
  } catch (error) {
    dbModule.assertNoJsonFallbackInProduction('seedInitialDataIfNeeded', error);
    console.warn('[DB] Fallback in-memory state will be used:', redactSensitiveText((error as any)?.message));
  }
}

export async function getAllUsers() {
  if (db) {
    try {
      return await db.select().from(users);
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getAllUsers', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getAllUsers:no_db');
  }
  return [...memoryUsers];
}

export async function getUserById(id: string) {
  if (db) {
    try {
      const res = await db.select().from(users).where(eq(users.id, id));
      return res[0] || null;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getUserById', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getUserById:no_db');
  }
  return memoryUsers.find((u) => u.id === id) || null;
}

export async function getUserByUsername(username: string) {
  const clean = username.trim().toLowerCase();
  if (db) {
    try {
      const res = await db.select().from(users).where(ilike(users.username, clean));
      return res[0] || null;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getUserByUsername', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getUserByUsername:no_db');
  }
  return memoryUsers.find((u) => u.username?.toLowerCase() === clean) || null;
}

export async function createUser(userData: any) {
  const safePayload = assertSafeUserPersistencePayload(userData, { requirePassword: true });
  if (db) {
    try {
      const res = await db.insert(users).values(safePayload).returning();
      return res[0];
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('createUser', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('createUser:no_db');
  }
  const newUser = { ...safePayload, id: safePayload.id || `u-${Date.now()}` };
  memoryUsers.push(newUser);
  saveToDisk();
  return newUser;
}

export async function updateUser(id: string, updateData: any) {
  const safePayload = assertSafeUserPersistencePayload(updateData, { requirePassword: false });
  if (db) {
    try {
      const res = await db.update(users).set(safePayload).where(eq(users.id, id)).returning();
      return res[0] || null;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('updateUser', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('updateUser:no_db');
  }
  const idx = memoryUsers.findIndex((u) => u.id === id || u.username === id);
  if (idx !== -1) {
    memoryUsers[idx] = { ...memoryUsers[idx], ...safePayload };
    saveToDisk();
    return memoryUsers[idx];
  }
  return null;
}

export async function deleteUser(id: string) {
  if (db) {
    try {
      await db.delete(users).where(eq(users.id, id));
      return true;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('deleteUser', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('deleteUser:no_db');
  }
  memoryUsers = memoryUsers.filter((u) => u.id !== id);
  saveToDisk();
  return true;
}

export async function getAllSinhVien(search?: string, khoaFilter?: string, lopFilter?: string) {
  if (db) {
    try {
      let query = db.select().from(sinhVien);
      const conditions = [];
      if (search && search.trim()) {
        const q = `%${search.trim()}%`;
        conditions.push(or(ilike(sinhVien.maSV, q), ilike(sinhVien.hoTen, q)));
      }
      if (khoaFilter && khoaFilter.trim()) {
        conditions.push(eq(sinhVien.khoa, khoaFilter.trim()));
      }
      if (lopFilter && lopFilter.trim()) {
        conditions.push(eq(sinhVien.lop, lopFilter.trim()));
      }
      if (conditions.length > 0) {
        return await query.where(and(...conditions));
      }
      return await query;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getAllSinhVien', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getAllSinhVien:no_db');
  }
  return memorySinhVien.filter((sv) => {
    if (search && search.trim()) {
      const s = search.trim().toLowerCase();
      const match = sv.maSV?.toLowerCase().includes(s) || sv.hoTen?.toLowerCase().includes(s);
      if (!match) return false;
    }
    if (khoaFilter && khoaFilter.trim() && sv.khoa !== khoaFilter.trim()) return false;
    if (lopFilter && lopFilter.trim() && sv.lop !== lopFilter.trim()) return false;
    return true;
  });
}

export async function getSinhVienByMaSV(maSV: string) {
  const clean = maSV.trim().toLowerCase();
  if (db) {
    try {
      const res = await db.select().from(sinhVien).where(ilike(sinhVien.maSV, clean));
      return res[0] || null;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getSinhVienByMaSV', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getSinhVienByMaSV:no_db');
  }
  return memorySinhVien.find((sv) => sv.maSV?.toLowerCase() === clean) || null;
}

export async function createSinhVien(data: any) {
  if (db) {
    try {
      const res = await db.insert(sinhVien).values(data).returning();
      return res[0];
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('createSinhVien', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('createSinhVien:no_db');
  }
  const idx = memorySinhVien.findIndex((s) => s.maSV?.toLowerCase() === data.maSV?.toLowerCase());
  if (idx !== -1) {
    memorySinhVien[idx] = { ...memorySinhVien[idx], ...data };
    saveToDisk();
    return memorySinhVien[idx];
  }
  memorySinhVien.push(data);
  saveToDisk();
  return data;
}

export async function updateSinhVien(maSV: string, data: any) {
  const clean = maSV.trim().toLowerCase();
  if (db) {
    try {
      const res = await db.update(sinhVien).set(data).where(ilike(sinhVien.maSV, clean)).returning();
      return res[0] || null;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('updateSinhVien', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('updateSinhVien:no_db');
  }
  const idx = memorySinhVien.findIndex((s) => s.maSV?.toLowerCase() === clean);
  if (idx !== -1) {
    memorySinhVien[idx] = { ...memorySinhVien[idx], ...data };
    saveToDisk();
    return memorySinhVien[idx];
  }
  return null;
}

export async function deleteSinhVien(maSV: string) {
  const clean = maSV.trim().toLowerCase();
  if (db) {
    try {
      await db.delete(sinhVien).where(ilike(sinhVien.maSV, clean));
      return true;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('deleteSinhVien', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('deleteSinhVien:no_db');
  }
  memorySinhVien = memorySinhVien.filter((s) => s.maSV?.toLowerCase() !== clean);
  saveToDisk();
  return true;
}

export async function upsertSinhVien(data: any) {
  if (db) {
    try {
      const res = await db.insert(sinhVien)
        .values(data)
        .onConflictDoUpdate({ target: sinhVien.maSV, set: data })
        .returning();
      return res[0];
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('upsertSinhVien', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('upsertSinhVien:no_db');
  }
  return createSinhVien(data);
}

export async function getAllMonHoc(khoa?: string, lop?: string, hocKy?: string, namHoc?: string) {
  if (db) {
    try {
      let query = db.select().from(monHoc);
      const conditions = [];
      if (khoa && khoa.trim()) conditions.push(eq(monHoc.khoa, khoa.trim()));
      if (lop && lop.trim()) conditions.push(eq(monHoc.lop, lop.trim()));
      if (hocKy && hocKy.trim()) conditions.push(eq(monHoc.hocKy, hocKy.trim()));
      if (namHoc && namHoc.trim()) conditions.push(eq(monHoc.namHoc, namHoc.trim()));
      if (conditions.length > 0) return await query.where(and(...conditions));
      return await query;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getAllMonHoc', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getAllMonHoc:no_db');
  }
  return memoryMonHoc.filter((m) => {
    if (khoa && khoa.trim() && m.khoa !== khoa.trim()) return false;
    if (lop && lop.trim() && m.lop !== lop.trim()) return false;
    if (hocKy && hocKy.trim() && m.hocKy !== hocKy.trim()) return false;
    if (namHoc && namHoc.trim() && m.namHoc !== namHoc.trim()) return false;
    return true;
  });
}

export async function getMonHocByMaMH(maMH: string) {
  const clean = maMH.trim().toLowerCase();
  if (db) {
    try {
      const res = await db.select().from(monHoc).where(ilike(monHoc.maMH, clean));
      return res[0] || null;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getMonHocByMaMH', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getMonHocByMaMH:no_db');
  }
  return memoryMonHoc.find((m) => m.maMH?.toLowerCase() === clean) || null;
}

export async function upsertMonHoc(data: any) {
  if (db) {
    try {
      const res = await db.insert(monHoc)
        .values(data)
        .onConflictDoUpdate({ target: monHoc.maMH, set: data })
        .returning();
      return res[0];
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('upsertMonHoc', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('upsertMonHoc:no_db');
  }
  const idx = memoryMonHoc.findIndex((m) => m.maMH?.toLowerCase() === data.maMH?.toLowerCase());
  if (idx !== -1) {
    memoryMonHoc[idx] = { ...memoryMonHoc[idx], ...data };
    saveToDisk();
    return memoryMonHoc[idx];
  }
  memoryMonHoc.push(data);
  saveToDisk();
  return data;
}

export async function deleteMonHoc(maMH: string) {
  const clean = maMH.trim().toLowerCase();
  if (db) {
    try {
      await db.delete(monHoc).where(ilike(monHoc.maMH, clean));
      return true;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('deleteMonHoc', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('deleteMonHoc:no_db');
  }
  memoryMonHoc = memoryMonHoc.filter((m) => m.maMH?.toLowerCase() !== clean);
  saveToDisk();
  return true;
}

export async function getAllDiem(maSV?: string, hocKy?: string, namHoc?: string) {
  if (db) {
    try {
      let query = db.select().from(diem);
      const conditions = [];
      if (maSV && maSV.trim()) conditions.push(ilike(diem.maSV, maSV.trim()));
      if (hocKy && hocKy.trim()) conditions.push(eq(diem.hocKy, hocKy.trim()));
      if (namHoc && namHoc.trim()) conditions.push(eq(diem.namHoc, namHoc.trim()));
      if (conditions.length > 0) return await query.where(and(...conditions));
      return await query;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getAllDiem', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getAllDiem:no_db');
  }
  return memoryDiem.filter((d) => {
    if (maSV && maSV.trim() && d.maSV?.toLowerCase() !== maSV.trim().toLowerCase()) return false;
    if (hocKy && hocKy.trim() && d.hocKy !== hocKy.trim()) return false;
    if (namHoc && namHoc.trim() && d.namHoc !== namHoc.trim()) return false;
    return true;
  });
}

export async function upsertDiem(data: any) {
  const recordId = data.id || `diem-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
  const record = { ...data, id: recordId };
  if (db) {
    try {
      const res = await db.insert(diem)
        .values(record)
        .onConflictDoUpdate({ target: diem.id, set: record })
        .returning();
      return res[0];
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('upsertDiem', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('upsertDiem:no_db');
  }
  const idx = memoryDiem.findIndex((d) => d.id === record.id);
  if (idx !== -1) {
    memoryDiem[idx] = { ...memoryDiem[idx], ...record };
    saveToDisk();
    return memoryDiem[idx];
  }
  memoryDiem.push(record);
  saveToDisk();
  return record;
}

export async function deleteDiem(id: string) {
  if (db) {
    try {
      await db.delete(diem).where(eq(diem.id, id));
      return true;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('deleteDiem', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('deleteDiem:no_db');
  }
  memoryDiem = memoryDiem.filter((d) => d.id !== id);
  saveToDisk();
  return true;
}

export async function getAllRenLuyen(maSV?: string, thang?: number, nam?: number) {
  if (db) {
    try {
      let query = db.select().from(renLuyen);
      const conditions = [];
      if (maSV && maSV.trim()) conditions.push(ilike(renLuyen.maSV, maSV.trim()));
      if (thang !== undefined && !isNaN(thang)) conditions.push(eq(renLuyen.thang, thang));
      if (nam !== undefined && !isNaN(nam)) conditions.push(eq(renLuyen.nam, nam));
      if (conditions.length > 0) return await query.where(and(...conditions));
      return await query;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getAllRenLuyen', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getAllRenLuyen:no_db');
  }
  return memoryRenLuyen.filter((r) => {
    if (maSV && maSV.trim() && r.maSV?.toLowerCase() !== maSV.trim().toLowerCase()) return false;
    if (thang !== undefined && !isNaN(thang) && r.thang !== thang) return false;
    if (nam !== undefined && !isNaN(nam) && r.nam !== nam) return false;
    return true;
  });
}

export async function upsertRenLuyen(data: any) {
  const recordId = data.id || `rl-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
  const record = { ...data, id: recordId };
  if (db) {
    try {
      const res = await db.insert(renLuyen)
        .values(record)
        .onConflictDoUpdate({ target: renLuyen.id, set: record })
        .returning();
      return res[0];
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('upsertRenLuyen', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('upsertRenLuyen:no_db');
  }
  const idx = memoryRenLuyen.findIndex((r) => r.id === record.id);
  if (idx !== -1) {
    memoryRenLuyen[idx] = { ...memoryRenLuyen[idx], ...record };
    saveToDisk();
    return memoryRenLuyen[idx];
  }
  memoryRenLuyen.push(record);
  saveToDisk();
  return record;
}

export async function deleteRenLuyen(id: string): Promise<boolean> {
  if (db) {
    try {
      await db.delete(renLuyen).where(eq(renLuyen.id, id));
      return true;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('deleteRenLuyen', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('deleteRenLuyen:no_db');
  }
  memoryRenLuyen = memoryRenLuyen.filter((r) => r.id !== id);
  saveToDisk();
  return true;
}

export async function deleteClassRenLuyen(
  lop: string,
  thang?: number,
  nam?: number,
  hocKy?: string
): Promise<number> {
  const normLop = lop.trim().toLowerCase();
  if (db) {
    try {
      const conditions = [ilike(renLuyen.lop, `%${normLop}%`)];
      if (thang !== undefined && !isNaN(thang)) conditions.push(eq(renLuyen.thang, thang));
      if (nam !== undefined && !isNaN(nam)) conditions.push(eq(renLuyen.nam, nam));
      if (hocKy && hocKy.trim() && hocKy !== 'ALL') conditions.push(eq(renLuyen.hocKy, hocKy.trim()));
      const deleted = await db.delete(renLuyen).where(and(...conditions)).returning({ id: renLuyen.id });
      return deleted.length;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('deleteClassRenLuyen', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('deleteClassRenLuyen:no_db');
  }
  let deletedCount = 0;
  const prevCount = memoryRenLuyen.length;
  memoryRenLuyen = memoryRenLuyen.filter((r) => {
    const matchLop = !lop || (r.lop && r.lop.toLowerCase().includes(normLop));
    const matchThang = thang === undefined || isNaN(thang) || r.thang === thang;
    const matchNam = nam === undefined || isNaN(nam) || r.nam === nam;
    const matchHocKy = !hocKy || hocKy === 'ALL' || r.hocKy === hocKy;
    if (matchLop && matchThang && matchNam && matchHocKy) {
      deletedCount++;
      return false;
    }
    return true;
  });
  saveToDisk();
  return Math.max(deletedCount, prevCount - memoryRenLuyen.length);
}

export async function getAllThoiKhoaBieu(maSV?: string, lop?: string, hocKy?: string, namHoc?: string) {
  if (db) {
    try {
      let query = db.select().from(thoiKhoaBieu);
      const conditions = [];
      if (maSV && maSV.trim()) {
        conditions.push(or(ilike(thoiKhoaBieu.maSV, maSV.trim()), lop ? ilike(thoiKhoaBieu.lop, lop.trim()) : sql`FALSE`));
      } else if (lop && lop.trim()) {
        conditions.push(ilike(thoiKhoaBieu.lop, lop.trim()));
      }
      if (hocKy && hocKy.trim()) conditions.push(eq(thoiKhoaBieu.hocKy, hocKy.trim()));
      if (namHoc && namHoc.trim()) conditions.push(eq(thoiKhoaBieu.namHoc, namHoc.trim()));
      if (conditions.length > 0) return await query.where(and(...conditions));
      return await query;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getAllThoiKhoaBieu', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getAllThoiKhoaBieu:no_db');
  }
  return memoryThoiKhoaBieu.filter((tkb) => {
    if (maSV && maSV.trim()) {
      const match = tkb.maSV?.toLowerCase() === maSV.trim().toLowerCase() || (lop && tkb.lop?.toLowerCase() === lop.trim().toLowerCase());
      if (!match) return false;
    } else if (lop && lop.trim() && tkb.lop?.toLowerCase() !== lop.trim().toLowerCase()) {
      return false;
    }
    if (hocKy && hocKy.trim() && tkb.hocKy !== hocKy.trim()) return false;
    if (namHoc && namHoc.trim() && tkb.namHoc !== namHoc.trim()) return false;
    return true;
  });
}

export async function createThoiKhoaBieu(data: any) {
  const item = { ...data, id: data.id || `tkb-${Date.now()}-${Math.random().toString(36).substring(2, 7)}` };
  if (db) {
    try {
      const res = await db.insert(thoiKhoaBieu).values(item).returning();
      return res[0];
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('createThoiKhoaBieu', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('createThoiKhoaBieu:no_db');
  }
  memoryThoiKhoaBieu.push(item);
  saveToDisk();
  return item;
}

export async function updateThoiKhoaBieu(id: string, data: any) {
  if (db) {
    try {
      const res = await db.update(thoiKhoaBieu).set(data).where(eq(thoiKhoaBieu.id, id)).returning();
      return res[0] || null;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('updateThoiKhoaBieu', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('updateThoiKhoaBieu:no_db');
  }
  const idx = memoryThoiKhoaBieu.findIndex((t) => t.id === id);
  if (idx !== -1) {
    memoryThoiKhoaBieu[idx] = { ...memoryThoiKhoaBieu[idx], ...data };
    saveToDisk();
    return memoryThoiKhoaBieu[idx];
  }
  return null;
}

export async function deleteThoiKhoaBieu(id: string, maMH?: string) {
  if (db) {
    try {
      const matchConditions = [
        eq(thoiKhoaBieu.id, id),
        eq(thoiKhoaBieu.tkbID, id),
      ];
      if (maMH && maMH.trim()) {
        matchConditions.push(eq(thoiKhoaBieu.maMH, maMH.trim()));
      } else {
        matchConditions.push(eq(thoiKhoaBieu.maMH, id));
      }
      await db.delete(thoiKhoaBieu).where(or(...matchConditions));
      return true;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('deleteThoiKhoaBieu', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('deleteThoiKhoaBieu:no_db');
  }
  memoryThoiKhoaBieu = memoryThoiKhoaBieu.filter(
    (t) =>
      t.id !== id &&
      t.tkbID !== id &&
      t.maMH !== id &&
      (!maMH || t.maMH !== maMH)
  );
  saveToDisk();
  return true;
}

export async function deleteThoiKhoaBieuByYear(namHoc?: string, hocKy?: string, lop?: string) {
  const isAllYears = !namHoc || namHoc === 'ALL';
  const normYear = (!isAllYears && namHoc)
    ? namHoc
        .replace(/^Năm\s*học\s*/i, '')
        .replace(/\s+/g, ' ')
        .replace(/\s*-\s*/g, '-')
        .trim()
    : '';

  if (db) {
    try {
      const conditions: any[] = [];

      if (!isAllYears && namHoc) {
        const yearConditions = [
          eq(thoiKhoaBieu.namHoc, namHoc),
          eq(thoiKhoaBieu.namHoc, normYear),
          eq(thoiKhoaBieu.namHocID, namHoc),
          eq(thoiKhoaBieu.namHocID, normYear),
        ];
        if (normYear) {
          yearConditions.push(ilike(thoiKhoaBieu.namHoc, `%${normYear}%`));
        }
        conditions.push(or(...yearConditions));
      }

      if (hocKy && hocKy !== 'ALL') {
        conditions.push(
          or(
            eq(thoiKhoaBieu.hocKy, hocKy),
            eq(thoiKhoaBieu.hocKyID, hocKy),
            ilike(thoiKhoaBieu.hocKy, `%${hocKy}%`)
          )
        );
      }
      if (lop && lop !== 'ALL') {
        conditions.push(
          or(
            eq(thoiKhoaBieu.lop, lop),
            eq(thoiKhoaBieu.lopID, lop)
          )
        );
      }

      let res;
      if (conditions.length > 0) {
        res = await db.delete(thoiKhoaBieu).where(and(...conditions)).returning();
      } else {
        res = await db.delete(thoiKhoaBieu).returning();
      }
      return { success: true, count: res.length };
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('deleteThoiKhoaBieuByYear', err);
      console.error('Error deleting schedule from PostgreSQL by year/semester:', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('deleteThoiKhoaBieuByYear:no_db');
  }

  const beforeLen = memoryThoiKhoaBieu.length;
  memoryThoiKhoaBieu = memoryThoiKhoaBieu.filter((t) => {
    const tYear = (t.namHoc || '')
      .replace(/^Năm\s*học\s*/i, '')
      .replace(/\s+/g, ' ')
      .replace(/\s*-\s*/g, '-')
      .trim();
    const matchYear =
      isAllYears ||
      tYear === normYear ||
      t.namHoc === namHoc ||
      t.namHocID === namHoc ||
      t.namHocID === normYear;
    const matchSemester =
      !hocKy ||
      hocKy === 'ALL' ||
      t.hocKy === hocKy ||
      t.hocKyID === hocKy;
    const matchLop =
      !lop ||
      lop === 'ALL' ||
      t.lop === lop ||
      t.lopID === lop;

    if (matchYear && matchSemester && matchLop) {
      return false; // delete this item
    }
    return true; // keep
  });

  const memoryDeleted = beforeLen - memoryThoiKhoaBieu.length;
  if (memoryDeleted > 0) {
    saveToDisk();
  }
  return { success: true, count: memoryDeleted };
}

export async function getAllThiLaiHocLai(maSV?: string) {
  if (db) {
    try {
      if (maSV && maSV.trim()) {
        return await db.select().from(thiLaiHocLai).where(ilike(thiLaiHocLai.maSV, maSV.trim()));
      }
      return await db.select().from(thiLaiHocLai);
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getAllThiLaiHocLai', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getAllThiLaiHocLai:no_db');
  }
  if (maSV && maSV.trim()) {
    return memoryThiLaiHocLai.filter((t) => t.maSV?.toLowerCase() === maSV.trim().toLowerCase());
  }
  return [...memoryThiLaiHocLai];
}

export async function getThiLaiHocLaiById(id: string) {
  if (db) {
    try {
      const res = await db.select().from(thiLaiHocLai).where(eq(thiLaiHocLai.id, id));
      return res[0] || null;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getThiLaiHocLaiById', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getThiLaiHocLaiById:no_db');
  }
  return memoryThiLaiHocLai.find((t) => t.id === id) || null;
}

export async function createThiLaiHocLai(data: any) {
  const item = { ...data, id: data.id || `tl-${Date.now()}-${Math.random().toString(36).substring(2, 7)}` };
  if (db) {
    try {
      const res = await db.insert(thiLaiHocLai).values(item).returning();
      return res[0];
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('createThiLaiHocLai', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('createThiLaiHocLai:no_db');
  }
  memoryThiLaiHocLai.push(item);
  saveToDisk();
  return item;
}

export async function updateThiLaiHocLai(id: string, data: any) {
  if (db) {
    try {
      const res = await db.update(thiLaiHocLai).set(data).where(eq(thiLaiHocLai.id, id)).returning();
      return res[0] || null;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('updateThiLaiHocLai', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('updateThiLaiHocLai:no_db');
  }
  const idx = memoryThiLaiHocLai.findIndex((t) => t.id === id);
  if (idx !== -1) {
    memoryThiLaiHocLai[idx] = { ...memoryThiLaiHocLai[idx], ...data };
    saveToDisk();
    return memoryThiLaiHocLai[idx];
  }
  return null;
}

export async function deleteThiLaiHocLai(id: string) {
  if (db) {
    try {
      const deleted = await db
        .delete(thiLaiHocLai)
        .where(eq(thiLaiHocLai.id, id))
        .returning({ id: thiLaiHocLai.id });
      return deleted.length > 0;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('deleteThiLaiHocLai', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('deleteThiLaiHocLai:no_db');
  }
  const prevLen = memoryThiLaiHocLai.length;
  memoryThiLaiHocLai = memoryThiLaiHocLai.filter((t) => t.id !== id);
  if (memoryThiLaiHocLai.length !== prevLen) {
    saveToDisk();
    return true;
  }
  return false;
}

export async function getAllNamHoc() {
  if (db) {
    try {
      return await db.select().from(namHoc);
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getAllNamHoc', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getAllNamHoc:no_db');
  }
  return [...memoryNamHoc];
}

export async function upsertNamHoc(data: any) {
  if (db) {
    try {
      const res = await db.insert(namHoc)
        .values(data)
        .onConflictDoUpdate({ target: namHoc.namHocID, set: data })
        .returning();
      return res[0];
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('upsertNamHoc', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('upsertNamHoc:no_db');
  }
  const idx = memoryNamHoc.findIndex((n) => n.namHocID === data.namHocID);
  if (idx !== -1) {
    memoryNamHoc[idx] = { ...memoryNamHoc[idx], ...data };
    saveToDisk();
    return memoryNamHoc[idx];
  }
  memoryNamHoc.push(data);
  saveToDisk();
  return data;
}

export async function deleteNamHoc(namHocID: string) {
  if (db) {
    try {
      await db.delete(namHoc).where(eq(namHoc.namHocID, namHocID));
      return true;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('deleteNamHoc', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('deleteNamHoc:no_db');
  }
  memoryNamHoc = memoryNamHoc.filter((n) => n.namHocID !== namHocID);
  saveToDisk();
  return true;
}

export async function getAllHocKy() {
  if (db) {
    try {
      return await db.select().from(hocKy);
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getAllHocKy', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getAllHocKy:no_db');
  }
  return [...memoryHocKy];
}

export async function upsertHocKy(data: any) {
  if (db) {
    try {
      const res = await db.insert(hocKy)
        .values(data)
        .onConflictDoUpdate({ target: hocKy.hocKyID, set: data })
        .returning();
      return res[0];
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('upsertHocKy', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('upsertHocKy:no_db');
  }
  const idx = memoryHocKy.findIndex((h) => h.hocKyID === data.hocKyID);
  if (idx !== -1) {
    memoryHocKy[idx] = { ...memoryHocKy[idx], ...data };
    saveToDisk();
    return memoryHocKy[idx];
  }
  memoryHocKy.push(data);
  saveToDisk();
  return data;
}

export async function deleteHocKy(hocKyID: string) {
  if (db) {
    try {
      await db.delete(hocKy).where(eq(hocKy.hocKyID, hocKyID));
      return true;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('deleteHocKy', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('deleteHocKy:no_db');
  }
  memoryHocKy = memoryHocKy.filter((h) => h.hocKyID !== hocKyID);
  saveToDisk();
  return true;
}

export async function getAllLop() {
  if (db) {
    try {
      return await db.select().from(lop);
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getAllLop', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getAllLop:no_db');
  }
  return [...memoryLop];
}

export async function upsertLop(data: any) {
  if (db) {
    try {
      const res = await db.insert(lop)
        .values(data)
        .onConflictDoUpdate({ target: lop.lopID, set: data })
        .returning();
      return res[0];
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('upsertLop', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('upsertLop:no_db');
  }
  const idx = memoryLop.findIndex((l) => l.lopID === data.lopID);
  if (idx !== -1) {
    memoryLop[idx] = { ...memoryLop[idx], ...data };
    saveToDisk();
    return memoryLop[idx];
  }
  memoryLop.push(data);
  saveToDisk();
  return data;
}

export async function deleteLop(lopID: string) {
  if (db) {
    try {
      await db.delete(lop).where(eq(lop.lopID, lopID));
      return true;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('deleteLop', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('deleteLop:no_db');
  }
  memoryLop = memoryLop.filter((l) => l.lopID !== lopID);
  saveToDisk();
  return true;
}

export async function getAllDiemDanh(maSV?: string, maMH?: string) {
  if (db) {
    try {
      let query = db.select().from(diemDanh);
      const conditions = [];
      if (maSV) conditions.push(ilike(diemDanh.maSV, maSV.trim()));
      if (maMH) conditions.push(ilike(diemDanh.maMH, maMH.trim()));
      if (conditions.length > 0) return await query.where(and(...conditions));
      return await query;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getAllDiemDanh', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getAllDiemDanh:no_db');
  }
  return memoryDiemDanh.filter((d) => {
    if (maSV && d.maSV?.toLowerCase() !== maSV.trim().toLowerCase()) return false;
    if (maMH && d.maMH?.toLowerCase() !== maMH.trim().toLowerCase()) return false;
    return true;
  });
}

export async function createDiemDanh(data: any) {
  const item = { ...data, id: data.id || `dd-${Date.now()}-${Math.random().toString(36).substring(2, 7)}` };
  if (db) {
    try {
      const res = await db.insert(diemDanh)
        .values(item)
        .onConflictDoUpdate({ target: diemDanh.id, set: item })
        .returning();
      return res[0];
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('createDiemDanh', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('createDiemDanh:no_db');
  }
  const idx = memoryDiemDanh.findIndex((d) => d.id === item.id);
  if (idx !== -1) {
    memoryDiemDanh[idx] = { ...memoryDiemDanh[idx], ...item };
    saveToDisk();
    return memoryDiemDanh[idx];
  }
  memoryDiemDanh.push(item);
  saveToDisk();
  return item;
}

export async function deleteDiemDanh(id: string) {
  if (db) {
    try {
      await db.delete(diemDanh).where(eq(diemDanh.id, id));
      return true;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('deleteDiemDanh', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('deleteDiemDanh:no_db');
  }
  memoryDiemDanh = memoryDiemDanh.filter((d) => d.id !== id);
  saveToDisk();
  return true;
}

export async function getAllThongBaoKiemTra(maMH?: string) {
  if (db) {
    try {
      if (maMH) return await db.select().from(thongBaoKiemTra).where(ilike(thongBaoKiemTra.maMH, maMH.trim()));
      return await db.select().from(thongBaoKiemTra);
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getAllThongBaoKiemTra', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getAllThongBaoKiemTra:no_db');
  }
  if (maMH) {
    return memoryThongBaoKiemTra.filter((t) => t.maMH?.toLowerCase() === maMH.trim().toLowerCase());
  }
  return [...memoryThongBaoKiemTra];
}

export async function createThongBaoKiemTra(data: any) {
  const item = { ...data, id: data.id || `tb-${Date.now()}-${Math.random().toString(36).substring(2, 7)}` };
  if (db) {
    try {
      const res = await db.insert(thongBaoKiemTra).values(item).returning();
      return res[0];
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('createThongBaoKiemTra', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('createThongBaoKiemTra:no_db');
  }
  memoryThongBaoKiemTra.push(item);
  saveToDisk();
  return item;
}

export async function deleteThongBaoKiemTra(id: string) {
  if (db) {
    try {
      await db.delete(thongBaoKiemTra).where(eq(thongBaoKiemTra.id, id));
      return true;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('deleteThongBaoKiemTra', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('deleteThongBaoKiemTra:no_db');
  }
  memoryThongBaoKiemTra = memoryThongBaoKiemTra.filter((t) => t.id !== id);
  saveToDisk();
  return true;
}

export async function getAllNghiLe() {
  if (db) {
    try {
      const rows = await db.select().from(nghiLe);
      return rows;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getAllNghiLe', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getAllNghiLe:no_db');
  }
  return memoryNghiLe;
}

export async function createNghiLe(data: any) {
  const item = {
    id: data.id || `holiday_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    dipLe: data.dipLe || '',
    tuNgay: data.tuNgay || '',
    denNgay: data.denNgay || '',
    ghiChu: data.ghiChu || '',
    lop: data.lop || 'ALL',
    hocKy: data.hocKy || 'ALL',
    namHoc: data.namHoc || 'ALL',
    createdAt: data.createdAt || new Date().toISOString(),
  };
  if (db) {
    try {
      await db.insert(nghiLe).values(item);
      return item;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('createNghiLe', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('createNghiLe:no_db');
  }
  memoryNghiLe = [item, ...memoryNghiLe.filter((h) => h.id !== item.id)];
  saveToDisk();
  return item;
}

export async function updateNghiLe(id: string, data: any) {
  if (db) {
    try {
      await db.update(nghiLe).set(data).where(eq(nghiLe.id, id));
      const found = await db.select().from(nghiLe).where(eq(nghiLe.id, id)).limit(1);
      return found[0] || null;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('updateNghiLe', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('updateNghiLe:no_db');
  }
  const idx = memoryNghiLe.findIndex((h) => h.id === id);
  if (idx !== -1) {
    memoryNghiLe[idx] = { ...memoryNghiLe[idx], ...data };
    saveToDisk();
    return memoryNghiLe[idx];
  }
  return null;
}

export async function deleteNghiLe(id: string) {
  if (db) {
    try {
      await db.delete(nghiLe).where(eq(nghiLe.id, id));
      return true;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('deleteNghiLe', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('deleteNghiLe:no_db');
  }
  memoryNghiLe = memoryNghiLe.filter((h) => h.id !== id);
  saveToDisk();
  return true;
}

// Automatically sync and calculate training points (Mục I: Ý thức học tập & kỷ luật chuyên cần) from attendance
export async function syncTrainingPointFromAttendance(maSV: string, lop?: string, dateStr?: string) {
  if (!maSV) return null;
  try {
    const studentRecords = await getAllDiemDanh(maSV);
    const date = dateStr ? new Date(dateStr) : new Date();
    const thang = isNaN(date.getTime()) ? new Date().getMonth() + 1 : date.getMonth() + 1;
    const nam = isNaN(date.getTime()) ? new Date().getFullYear() : date.getFullYear();
    const namHoc = thang >= 8 ? `${nam}-${nam + 1}` : `${nam - 1}-${nam}`;
    const hocKy = (thang >= 8 || thang <= 1) ? 'HK1' : 'HK2';

    // Filter attendance records for this month
    const monthRecords = studentRecords.filter((r) => {
      if (!r.ngay) return false;
      const d = new Date(r.ngay);
      return d.getMonth() + 1 === thang && d.getFullYear() === nam;
    });

    const targetRecords = monthRecords.length > 0 ? monthRecords : studentRecords;
    let unexcusedCount = 0;
    let excusedCount = 0;
    let totalMissedPeriods = 0;

    targetRecords.forEach((r) => {
      const missed = Number(r.soTietNghi) || 0;
      totalMissedPeriods += missed;
      if (missed > 0) {
        if (r.coPhep) {
          excusedCount += 1;
        } else {
          unexcusedCount += 1;
        }
      }
    });

    // Muc 1: Ý thức học tập & kỷ luật chuyên cần (Tối đa 40 điểm)
    // Chuẩn: 40 điểm nếu không vắng. Trừ 4 điểm mỗi lần vắng không phép, trừ 1.5 điểm mỗi lần vắng có phép
    let diemMuc1 = 40 - (unexcusedCount * 4 + excusedCount * 1.5);
    diemMuc1 = Math.max(10, Math.min(40, Math.round(diemMuc1)));

    // Look for existing training point record for this student and month
    const existingList = await getAllRenLuyen(maSV, thang, nam);
    const existing = existingList && existingList.length > 0 ? existingList[0] : null;

    const diemMuc2 = existing?.diemMuc2 !== undefined ? Number(existing.diemMuc2) : 30; // Max 35
    const diemMuc3 = existing?.diemMuc3 !== undefined ? Number(existing.diemMuc3) : 20; // Max 25
    const diemRL = Math.min(100, Math.max(0, diemMuc1 + diemMuc2 + diemMuc3));

    let xepLoai = 'Xuất sắc';
    if (diemRL < 35) xepLoai = 'Kém';
    else if (diemRL < 50) xepLoai = 'Yếu';
    else if (diemRL < 65) xepLoai = 'Trung bình';
    else if (diemRL < 80) xepLoai = 'Khá';
    else if (diemRL < 90) xepLoai = 'Tốt';

    const note = totalMissedPeriods === 0
      ? 'Chuyên cần tốt, tham gia đầy đủ các buổi học theo TKB (Điểm chuyên cần: 40/40).'
      : `Điểm danh: Vắng ${totalMissedPeriods} tiết (${excusedCount} có phép, ${unexcusedCount} không phép). Điểm ý thức học tập & chuyên cần: ${diemMuc1}/40.`;

    const payload = {
      id: existing?.id || `rl-att-${maSV}-${thang}-${nam}`,
      maSV,
      lop: lop || existing?.lop || '',
      thang,
      nam,
      namHoc: existing?.namHoc || namHoc,
      hocKy: existing?.hocKy || hocKy,
      diemMuc1,
      diemMuc2,
      diemMuc3,
      diemRL,
      xepLoai,
      nhanXet: note,
      nguoiDanhGia: existing?.nguoiDanhGia || 'Hệ thống Điểm danh (Tự động)',
      ngayDanhGia: new Date().toISOString().split('T')[0],
    };

    const saved = await upsertRenLuyen(payload);
    return saved;
  } catch (err) {
    if (dbModule.isServiceUnavailableError(err)) throw err;
    console.warn('[SyncTrainingPoint] Error:', err);
    return null;
  }
}

export async function syncAllTrainingPointsFromAttendance() {
  const allAtt = await getAllDiemDanh();
  const studentsWithAtt = Array.from(new Set(allAtt.map((a) => String(a.maSV)))) as string[];
  const results = [];
  for (const maSV of studentsWithAtt) {
    const studentRecords = allAtt.filter((a) => a.maSV === maSV);
    const first = studentRecords[0];
    const synced = await syncTrainingPointFromAttendance(
      maSV,
      first?.lop ? String(first.lop) : undefined,
      first?.ngay ? String(first.ngay) : undefined
    );
    if (synced) results.push(synced);
  }
  return results;
}

export async function clearAllOperationalData() {
  if (db) {
    try {
      await db.delete(diem);
      await db.delete(renLuyen);
      await db.delete(thoiKhoaBieu);
      await db.delete(thiLaiHocLai);
      await db.delete(diemDanh);
      await db.delete(thongBaoKiemTra);
      await db.delete(monHoc);
      await db.delete(sinhVien);
      await db.delete(hocKy);
      await db.delete(namHoc);
      await db.delete(lop);
      await db.delete(users).where(sql`${users.role} != 'ADMIN'`);
      return true;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('clearAllOperationalData', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('clearAllOperationalData:no_db');
  }
  memoryDiem = [];
  memoryRenLuyen = [];
  memoryThoiKhoaBieu = [];
  memoryThiLaiHocLai = [];
  memoryDiemDanh = [];
  memoryThongBaoKiemTra = [];
  memoryMonHoc = [];
  memorySinhVien = [];
  memoryHocKy = [];
  memoryNamHoc = [];
  memoryLop = [];
  memoryUsers = memoryUsers.filter((u) => u.role === 'ADMIN');
  saveToDisk();
  return true;
}

export async function getAllAuditLogs(limit: number = 300): Promise<any[]> {
  if (pool) {
    try {
      const res = await pool.query(`SELECT * FROM "audit_logs" ORDER BY "created_at" DESC LIMIT $1`, [limit]);
      return (res?.rows || []).map((row: any) => ({
        id: row.id,
        timestamp: row.timestamp,
        user: row.user,
        role: row.role,
        action: row.action,
        target: row.target,
        details: row.details,
        status: row.status,
        ip: row.ip,
        createdAt: row.created_at,
        actorUserId: row.actor_user_id,
        entityType: row.entity_type,
        entityId: row.entity_id,
        beforeJson: row.before_json,
        afterJson: row.after_json,
        reason: row.reason,
      }));
    } catch (e) {
      dbModule.assertNoJsonFallbackInProduction('getAllAuditLogs', e);
      console.warn('[DB] Could not fetch audit_logs from postgres, using memory fallback:', e);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getAllAuditLogs:no_db');
  }
  return [...memoryAuditLogs].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')).slice(0, limit);
}

export async function createAuditLog(entry: {
  id?: string;
  user?: string;
  role?: string;
  action: string;
  target: string;
  details: string;
  status?: string;
  ip?: string;
  actorUserId?: string;
  entityType?: string;
  entityId?: string;
  beforeJson?: any;
  afterJson?: any;
  reason?: string;
}): Promise<any> {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const hours = pad(now.getHours());
  const minutes = pad(now.getMinutes());
  const seconds = pad(now.getSeconds());
  const day = pad(now.getDate());
  const month = pad(now.getMonth() + 1);
  const year = now.getFullYear();
  const formattedTime = `${hours}:${minutes}:${seconds} ${day}/${month}/${year}`;

  const newLog = {
    id: entry.id || `LOG-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    timestamp: formattedTime,
    user: entry.user || 'system',
    role: entry.role || 'SYSTEM',
    action: entry.action || 'OPERATION',
    target: entry.target || 'Hệ thống',
    details: entry.details || '',
    status: entry.status || 'SUCCESS',
    ip: entry.ip || '127.0.0.1',
    createdAt: now.toISOString(),
    actorUserId: entry.actorUserId || null,
    entityType: entry.entityType || null,
    entityId: entry.entityId || null,
    beforeJson: entry.beforeJson ?? null,
    afterJson: entry.afterJson ?? null,
    reason: entry.reason || null,
  };

  if (pool) {
    try {
      await pool.query(
        `INSERT INTO "audit_logs" (
           "id", "timestamp", "user", "role", "action", "target", "details", "status", "ip", "created_at",
           "actor_user_id", "entity_type", "entity_id", "before_json", "after_json", "reason"
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15::jsonb, $16)
         ON CONFLICT ("id") DO NOTHING`,
        [
          newLog.id,
          newLog.timestamp,
          newLog.user,
          newLog.role,
          newLog.action,
          newLog.target,
          newLog.details,
          newLog.status,
          newLog.ip,
          newLog.createdAt,
          newLog.actorUserId,
          newLog.entityType,
          newLog.entityId,
          newLog.beforeJson !== null ? JSON.stringify(newLog.beforeJson) : null,
          newLog.afterJson !== null ? JSON.stringify(newLog.afterJson) : null,
          newLog.reason,
        ]
      );
      return newLog;
    } catch (e) {
      dbModule.assertNoJsonFallbackInProduction('createAuditLog', e);
      console.warn('[DB] Error writing audit log to postgres:', e);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('createAuditLog:no_db');
  }

  memoryAuditLogs.unshift(newLog);
  if (memoryAuditLogs.length > 1000) {
    memoryAuditLogs = memoryAuditLogs.slice(0, 1000);
  }
  saveToDisk();

  return newLog;
}

export interface TrainingStoreSyncHooks {
  syncStudent: (maSV: string, patch: { hoTen?: string; lop?: string }) => Promise<{ updatedCount: number }> | { updatedCount: number };
  syncStaffName: (oldFullName: string, newFullName: string) => Promise<{ updatedCount: number }> | { updatedCount: number };
  cleanupStudent: (maSV: string) => Promise<void> | void;
  reconcileStudents: (students: Array<{ maSV: string; hoTen?: string; lop?: string }>) => Promise<{ updatedCount: number }> | { updatedCount: number };
}

let trainingStoreSyncHooks: TrainingStoreSyncHooks | null = null;

export function registerTrainingStoreSyncHooks(hooks: TrainingStoreSyncHooks): void {
  trainingStoreSyncHooks = hooks;
}

// ============================================================================
// CHUẨN HÓA DỮ LIỆU & MIGRATION EXPAND-AND-CONTRACT OPERATIONS
// ============================================================================

export async function getAllIdMappings() {
  if (pool) {
    try {
      const res = await pool.query(`SELECT * FROM "id_mapping" ORDER BY "migrated_at" DESC`);
      return res.rows;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getAllIdMappings', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getAllIdMappings:no_db');
  }
  return [...memoryIdMapping];
}

export async function createIdMapping(entry: {
  entityType: string;
  sourceTable: string;
  sourceId: string;
  canonicalTable: string;
  canonicalId: string;
  mappingReason: string;
  migrationStatus?: string;
  conflictDetails?: string;
}) {
  const newMapping = {
    id: `map-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    entityType: entry.entityType,
    sourceTable: entry.sourceTable,
    sourceId: entry.sourceId,
    canonicalTable: entry.canonicalTable,
    canonicalId: entry.canonicalId,
    mappingReason: entry.mappingReason,
    migrationStatus: entry.migrationStatus || 'MIGRATED',
    conflictDetails: entry.conflictDetails || null,
    migratedAt: new Date().toISOString(),
  };

  if (pool) {
    try {
      await pool.query(
        `INSERT INTO "id_mapping" ("id", "entity_type", "source_table", "source_id", "canonical_table", "canonical_id", "mapping_reason", "migration_status", "conflict_details", "migrated_at")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT ("entity_type", "source_table", "source_id") DO UPDATE
         SET "canonical_id" = EXCLUDED."canonical_id", "migrated_at" = EXCLUDED."migrated_at"`,
        [newMapping.id, newMapping.entityType, newMapping.sourceTable, newMapping.sourceId, newMapping.canonicalTable, newMapping.canonicalId, newMapping.mappingReason, newMapping.migrationStatus, newMapping.conflictDetails, newMapping.migratedAt]
      );
      return newMapping;
    } catch (e) {
      dbModule.assertNoJsonFallbackInProduction('createIdMapping', e);
      console.warn('[DB] Error writing id_mapping to postgres:', e);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('createIdMapping:no_db');
  }

  const existingIdx = memoryIdMapping.findIndex(
    (m) => m.entityType === entry.entityType && m.sourceTable === entry.sourceTable && m.sourceId === entry.sourceId
  );
  if (existingIdx !== -1) {
    memoryIdMapping[existingIdx] = { ...memoryIdMapping[existingIdx], ...newMapping };
  } else {
    memoryIdMapping.push(newMapping);
  }
  saveToDisk();
  return newMapping;
}

export async function getAllMigrationConflicts() {
  if (pool) {
    try {
      const res = await pool.query(`SELECT * FROM "migration_conflict_log" ORDER BY "created_at" DESC`);
      return res.rows;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getAllMigrationConflicts', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getAllMigrationConflicts:no_db');
  }
  return [...memoryMigrationConflictLog];
}

export async function logMigrationConflict(conflict: {
  migrationBatch: string;
  tableName: string;
  recordId: string;
  columnName: string;
  conflictType: string;
  rawValue?: string;
  expectedReference?: string;
  notes?: string;
}) {
  const newLog = {
    id: `conf-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    migrationBatch: conflict.migrationBatch,
    tableName: conflict.tableName,
    recordId: conflict.recordId,
    columnName: conflict.columnName,
    conflictType: conflict.conflictType,
    rawValue: conflict.rawValue || '',
    expectedReference: conflict.expectedReference || '',
    notes: conflict.notes || '',
    createdAt: new Date().toISOString(),
  };

  if (pool) {
    try {
      await pool.query(
        `INSERT INTO "migration_conflict_log" ("id", "migration_batch", "table_name", "record_id", "column_name", "conflict_type", "raw_value", "expected_reference", "notes", "created_at")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [newLog.id, newLog.migrationBatch, newLog.tableName, newLog.recordId, newLog.columnName, newLog.conflictType, newLog.rawValue, newLog.expectedReference, newLog.notes, newLog.createdAt]
      );
      return newLog;
    } catch (e) {
      dbModule.assertNoJsonFallbackInProduction('logMigrationConflict', e);
      console.warn('[DB] Error writing conflict log to postgres:', e);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('logMigrationConflict:no_db');
  }

  memoryMigrationConflictLog.push(newLog);
  saveToDisk();
  return newLog;
}

export async function executeDataBackfill(batchTag: string = 'BATCH_20261108_APPLET') {
  let mappedStudents = 0;
  let unmappedStudents = 0;
  let mappedGrades = 0;
  let unmappedGrades = 0;
  let mappedRenLuyen = 0;

  // 1. Backfill sinh_vien -> lop_id
  for (const sv of memorySinhVien) {
    const matchedLop = memoryLop.find((l) => l.tenLop === sv.lop || l.lopID === sv.lop);
    if (matchedLop) {
      sv.lopId = matchedLop.lopID;
      await createIdMapping({
        entityType: 'CLASS_REFERENCE',
        sourceTable: 'sinh_vien',
        sourceId: `${sv.maSV}::${sv.lop}`,
        canonicalTable: 'lop',
        canonicalId: matchedLop.lopID,
        mappingReason: 'Tự động ánh xạ tên chuỗi lớp sang canonical lop_id',
      });
      mappedStudents++;
    } else {
      unmappedStudents++;
      await logMigrationConflict({
        migrationBatch: batchTag,
        tableName: 'sinh_vien',
        recordId: sv.maSV,
        columnName: 'lop',
        conflictType: 'UNRESOLVED_FOREIGN_KEY',
        rawValue: sv.lop,
        expectedReference: 'lop.lop_id',
        notes: `Lớp "${sv.lop}" của sinh viên ${sv.hoTen} (${sv.maSV}) chưa có bản ghi trong bảng danh mục lop`,
      });
    }
  }

  // 2. Backfill diem -> hocKyId, namHocId, numeric scores
  for (const d of memoryDiem) {
    const matchedYear = memoryNamHoc.find((y) => y.tenNamHoc === d.namHoc || y.namHocID === d.namHoc);
    const matchedSem = memoryHocKy.find((s) => s.tenHocKy === d.hocKy || s.hocKyID === d.hocKy);

    if (matchedYear) d.namHocId = matchedYear.namHocID;
    if (matchedSem) d.hocKyId = matchedSem.hocKyID;

    d.diemChuyenCanNum = Number(Number(d.diemChuyenCan || 0).toFixed(2));
    d.diemGiuaKyNum = Number(Number(d.diemGiuaKy || 0).toFixed(2));
    d.diemCuoiKyNum = Number(Number(d.diemCuoiKy || 0).toFixed(2));
    d.diemTongKet10Num = Number(Number(d.diemTongKet10 || 0).toFixed(2));
    d.diemThang4Num = Number(Number(d.diemThang4 || 0).toFixed(2));

    if (matchedYear && matchedSem) {
      mappedGrades++;
    } else {
      unmappedGrades++;
      await logMigrationConflict({
        migrationBatch: batchTag,
        tableName: 'diem',
        recordId: d.id,
        columnName: 'hoc_ky_nam_hoc',
        conflictType: 'UNRESOLVED_FOREIGN_KEY',
        rawValue: `${d.namHoc} / ${d.hocKy}`,
        expectedReference: 'nam_hoc.nam_hoc_id / hoc_ky.hoc_ky_id',
        notes: `Bản ghi điểm môn ${d.maMH} của SV ${d.maSV} chứa chuỗi năm/kỳ chưa đăng ký trong danh mục`,
      });
    }
  }

  // 3. Sáp nhập ren_luyen cũ sang id_mapping
  for (const rl of memoryRenLuyen) {
    const canonicalAccId = `acc-${rl.maSV}-${rl.thang}-${rl.nam}`;
    await createIdMapping({
      entityType: 'TRAINING_SCORE',
      sourceTable: 'ren_luyen',
      sourceId: rl.id,
      canonicalTable: 'monthly_score_accounts',
      canonicalId: canonicalAccId,
      mappingReason: 'Sáp nhập bản ghi điểm rèn luyện cũ sang tài khoản điểm tháng chuẩn',
    });
    mappedRenLuyen++;
  }

  saveToDisk();

  return {
    success: true,
    batchTag,
    students: { total: memorySinhVien.length, mapped: mappedStudents, unmapped: unmappedStudents },
    grades: { total: memoryDiem.length, mapped: mappedGrades, unmapped: unmappedGrades },
    renLuyen: { total: memoryRenLuyen.length, mapped: mappedRenLuyen },
    conflictsLogged: memoryMigrationConflictLog.length,
    idMappingsCount: memoryIdMapping.length,
  };
}

const SYSTEM_CONFIG_DEFAULT_KEY = 'default';

export async function getSystemConfig(): Promise<Record<string, any>> {
  if (db) {
    try {
      const rows = await db
        .select()
        .from(systemConfig)
        .where(eq(systemConfig.configKey, SYSTEM_CONFIG_DEFAULT_KEY))
        .limit(1);

      if (rows[0]) {
        const storedJson =
          rows[0].configJson && typeof rows[0].configJson === 'object'
            ? (rows[0].configJson as Record<string, any>)
            : {};
        return {
          ...DEFAULT_SYSTEM_CONFIG,
          ...storedJson,
          configVersion: rows[0].version,
          updatedBy: rows[0].updatedBy || 'system',
          updatedAt:
            rows[0].updatedAt instanceof Date
              ? rows[0].updatedAt.toISOString()
              : rows[0].updatedAt || undefined,
        };
      }

      const initialPayload = { ...DEFAULT_SYSTEM_CONFIG, configVersion: 1 };
      await db
        .insert(systemConfig)
        .values({
          configKey: SYSTEM_CONFIG_DEFAULT_KEY,
          configJson: initialPayload,
          version: 1,
          updatedBy: 'system',
          updatedAt: new Date(),
        })
        .onConflictDoNothing();

      return { ...initialPayload, updatedBy: 'system' };
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('getSystemConfig', err);
      console.warn('[DB] getSystemConfig PostgreSQL error (non-prod fallback):', (err as any)?.message);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('getSystemConfig:no_db');
  }
  return { ...DEFAULT_SYSTEM_CONFIG, ...memorySystemConfig };
}

export async function updateSystemConfig(
  partial: Record<string, any>,
  updatedBy: string = 'admin'
): Promise<Record<string, any>> {
  const sanitizedPartial = { ...partial };
  delete sanitizedPartial.configVersion;
  delete sanitizedPartial.updatedBy;
  delete sanitizedPartial.updatedAt;

  if (db) {
    try {
      const existingRows = await db
        .select()
        .from(systemConfig)
        .where(eq(systemConfig.configKey, SYSTEM_CONFIG_DEFAULT_KEY))
        .limit(1);

      const existingRow = existingRows[0];
      const existingJson =
        existingRow?.configJson && typeof existingRow.configJson === 'object'
          ? (existingRow.configJson as Record<string, any>)
          : {};
      const nextVersion = (existingRow?.version ?? 0) + 1;
      const now = new Date();
      const mergedPayload: Record<string, any> = {
        ...DEFAULT_SYSTEM_CONFIG,
        ...existingJson,
        ...sanitizedPartial,
        configVersion: nextVersion,
      };

      await db
        .insert(systemConfig)
        .values({
          configKey: SYSTEM_CONFIG_DEFAULT_KEY,
          configJson: mergedPayload,
          version: nextVersion,
          updatedBy,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: systemConfig.configKey,
          set: {
            configJson: mergedPayload,
            version: nextVersion,
            updatedBy,
            updatedAt: now,
          },
        });

      return {
        ...mergedPayload,
        updatedBy,
        updatedAt: now.toISOString(),
      };
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('updateSystemConfig', err);
      console.warn('[DB] updateSystemConfig PostgreSQL error (non-prod fallback):', (err as any)?.message);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('updateSystemConfig:no_db');
  }

  memorySystemConfig = { ...DEFAULT_SYSTEM_CONFIG, ...memorySystemConfig, ...sanitizedPartial };
  saveToDisk();
  return { ...memorySystemConfig };
}

// ============================================================================
// ĐỒNG BỘ THỐNG NHẤT DỮ LIỆU LIÊN BẢNG TOÀN HỆ THỐNG (CROSS-DATABASE SYNC)
// ============================================================================

export interface StudentSyncCounts {
  users: number;
  grades: number;
  training: number;
  schedule: number;
  retakes: number;
  attendance: number;
  trainingEngine: number;
}

export interface StaffSyncCounts {
  schedule: number;
  examNotices: number;
  attendance: number;
  training: number;
  trainingEngine: number;
}

export async function syncStudentAcrossTables(
  maSV: string,
  patch: {
    hoTen?: string;
    lop?: string;
    lopId?: string;
    khoa?: string;
    email?: string;
    avatar?: string;
  },
  options?: { skipUserSync?: boolean }
): Promise<StudentSyncCounts> {
  const counts: StudentSyncCounts = {
    users: 0,
    grades: 0,
    training: 0,
    schedule: 0,
    retakes: 0,
    attendance: 0,
    trainingEngine: 0,
  };

  const clean = maSV.trim().toLowerCase();
  if (!clean) return counts;

  const hasHoTen = patch.hoTen !== undefined;
  const hasLop = patch.lop !== undefined;
  const hasLopId = patch.lopId !== undefined;
  const hasKhoa = patch.khoa !== undefined;
  const hasEmail = patch.email !== undefined;
  const hasAvatar = patch.avatar !== undefined;

  if (!hasHoTen && !hasLop && !hasLopId && !hasKhoa && !hasEmail && !hasAvatar) {
    return counts;
  }

  // 1. Sync users table (unless caller already updated users)
  if (!options?.skipUserSync && (hasHoTen || hasEmail || hasKhoa || hasAvatar)) {
    const userPatch: Record<string, any> = {};
    if (hasHoTen) userPatch.fullName = patch.hoTen;
    if (hasEmail) userPatch.email = patch.email;
    if (hasKhoa) userPatch.faculty = patch.khoa;
    if (hasAvatar) userPatch.avatar = patch.avatar;

    const allUsers = await getAllUsers();
    const matchedUsers = allUsers.filter(
      (u: any) =>
        u.username?.trim().toLowerCase() === clean ||
        u.studentCode?.trim().toLowerCase() === clean
    );
    for (const u of matchedUsers) {
      const needsUpdate =
        (hasHoTen && u.fullName !== patch.hoTen) ||
        (hasEmail && u.email !== patch.email) ||
        (hasKhoa && u.faculty !== patch.khoa) ||
        (hasAvatar && u.avatar !== patch.avatar);
      if (needsUpdate) {
        await updateUser(u.id, userPatch);
        counts.users++;
      }
    }
  }

  // 2. Sync denormalized student fields in PostgreSQL (when connected)
  let pgSynced = false;
  if (db) {
    try {
      if (hasHoTen) {
        const gRes = await db.update(diem).set({ hoTenSV: patch.hoTen }).where(ilike(diem.maSV, clean)).returning({ id: diem.id });
        counts.grades += gRes.length;
        const rRes = await db.update(thiLaiHocLai).set({ hoTenSV: patch.hoTen }).where(ilike(thiLaiHocLai.maSV, clean)).returning({ id: thiLaiHocLai.id });
        counts.retakes += rRes.length;
      }
      if (hasHoTen || hasLop) {
        const rlPatch: Record<string, any> = {};
        if (hasHoTen) rlPatch.hoTenSV = patch.hoTen;
        if (hasLop) rlPatch.lop = patch.lop;
        const rlRes = await db.update(renLuyen).set(rlPatch).where(ilike(renLuyen.maSV, clean)).returning({ id: renLuyen.id });
        counts.training += rlRes.length;

        const ddPatch: Record<string, any> = {};
        if (hasHoTen) ddPatch.hoTenSV = patch.hoTen;
        if (hasLop) ddPatch.lop = patch.lop;
        const ddRes = await db.update(diemDanh).set(ddPatch).where(ilike(diemDanh.maSV, clean)).returning({ id: diemDanh.id });
        counts.attendance += ddRes.length;
      }
      if (hasLop || hasLopId) {
        const tkbPatch: Record<string, any> = {};
        if (hasLop) tkbPatch.lop = patch.lop;
        if (hasLopId) tkbPatch.lopID = patch.lopId;
        else if (hasLop) tkbPatch.lopID = patch.lop;
        const tkbRes = await db.update(thoiKhoaBieu).set(tkbPatch).where(ilike(thoiKhoaBieu.maSV, clean)).returning({ id: thoiKhoaBieu.id });
        counts.schedule += tkbRes.length;
      }
      pgSynced = true;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('syncStudentAcrossTables', err);
      console.warn('[SyncStudent] Error syncing PostgreSQL tables:', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('syncStudentAcrossTables:no_db');
  }

  // 3. Sync in-memory fallback repositories + persist to disk (ONLY when PG did not handle it)
  if (!pgSynced) {
    let memChanged = false;
    if (hasHoTen) {
      for (const d of memoryDiem) {
        if (d.maSV?.trim().toLowerCase() === clean && d.hoTenSV !== patch.hoTen) {
          d.hoTenSV = patch.hoTen;
          memChanged = true;
          counts.grades++;
        }
      }
      for (const tl of memoryThiLaiHocLai) {
        if (tl.maSV?.trim().toLowerCase() === clean && tl.hoTenSV !== patch.hoTen) {
          tl.hoTenSV = patch.hoTen;
          memChanged = true;
          counts.retakes++;
        }
      }
    }
    if (hasHoTen || hasLop) {
      for (const rl of memoryRenLuyen) {
        if (rl.maSV?.trim().toLowerCase() === clean) {
          let rowChanged = false;
          if (hasHoTen && rl.hoTenSV !== patch.hoTen) {
            rl.hoTenSV = patch.hoTen;
            rowChanged = true;
          }
          if (hasLop && rl.lop !== patch.lop) {
            rl.lop = patch.lop;
            rowChanged = true;
          }
          if (rowChanged) {
            memChanged = true;
            counts.training++;
          }
        }
      }
      for (const dd of memoryDiemDanh) {
        if (dd.maSV?.trim().toLowerCase() === clean) {
          let rowChanged = false;
          if (hasHoTen && dd.hoTenSV !== patch.hoTen) {
            dd.hoTenSV = patch.hoTen;
            rowChanged = true;
          }
          if (hasLop && dd.lop !== patch.lop) {
            dd.lop = patch.lop;
            rowChanged = true;
          }
          if (rowChanged) {
            memChanged = true;
            counts.attendance++;
          }
        }
      }
    }
    if (hasLop || hasLopId) {
      for (const tkb of memoryThoiKhoaBieu) {
        if (tkb.maSV?.trim().toLowerCase() === clean) {
          let rowChanged = false;
          if (hasLop && tkb.lop !== patch.lop) {
            tkb.lop = patch.lop;
            rowChanged = true;
          }
          const nextLopId = hasLopId ? patch.lopId : patch.lop;
          if (nextLopId !== undefined && tkb.lopID !== nextLopId) {
            tkb.lopID = nextLopId;
            rowChanged = true;
          }
          if (rowChanged) {
            memChanged = true;
            counts.schedule++;
          }
        }
      }
    }
    if (memChanged) {
      saveToDisk();
    }
  }

  // 4. Sync Training Point module storage via decoupled hook
  if ((hasHoTen || hasLop) && trainingStoreSyncHooks) {
    try {
      const res = await trainingStoreSyncHooks.syncStudent(maSV, { hoTen: patch.hoTen, lop: patch.lop });
      counts.trainingEngine = res.updatedCount;
    } catch (err) {
      if (dbModule.isServiceUnavailableError(err)) throw err;
      console.warn('[SyncStudent] Error syncing training store:', err);
    }
  }

  return counts;
}

export async function syncStaffNameAcrossTables(
  oldFullName: string,
  newFullName: string
): Promise<StaffSyncCounts> {
  const counts: StaffSyncCounts = {
    schedule: 0,
    examNotices: 0,
    attendance: 0,
    training: 0,
    trainingEngine: 0,
  };

  const cleanOld = oldFullName.trim();
  const cleanNew = newFullName.trim();
  if (!cleanOld || !cleanNew || cleanOld.toLowerCase() === cleanNew.toLowerCase()) {
    return counts;
  }

  let pgSynced = false;
  if (db) {
    try {
      const tkbRes = await db
        .update(thoiKhoaBieu)
        .set({ giangVien: cleanNew })
        .where(ilike(thoiKhoaBieu.giangVien, cleanOld))
        .returning({ id: thoiKhoaBieu.id });
      counts.schedule += tkbRes.length;

      const noticeRes = await db
        .update(thongBaoKiemTra)
        .set({ giangVienTao: cleanNew })
        .where(ilike(thongBaoKiemTra.giangVienTao, cleanOld))
        .returning({ id: thongBaoKiemTra.id });
      counts.examNotices += noticeRes.length;

      const ddRes = await db
        .update(diemDanh)
        .set({ nguoiDiemDanh: cleanNew })
        .where(ilike(diemDanh.nguoiDiemDanh, cleanOld))
        .returning({ id: diemDanh.id });
      counts.attendance += ddRes.length;

      const rlRes = await db
        .update(renLuyen)
        .set({ nguoiDanhGia: cleanNew })
        .where(ilike(renLuyen.nguoiDanhGia, cleanOld))
        .returning({ id: renLuyen.id });
      counts.training += rlRes.length;
      pgSynced = true;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('syncStaffNameAcrossTables', err);
      console.warn('[SyncStaff] Error syncing PostgreSQL tables:', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('syncStaffNameAcrossTables:no_db');
  }

  if (!pgSynced) {
    const oldLower = cleanOld.toLowerCase();
    let memChanged = false;

    for (const tkb of memoryThoiKhoaBieu) {
      if (tkb.giangVien?.trim().toLowerCase() === oldLower && tkb.giangVien !== cleanNew) {
        tkb.giangVien = cleanNew;
        memChanged = true;
        counts.schedule++;
      }
    }
    for (const tb of memoryThongBaoKiemTra) {
      if (tb.giangVienTao?.trim().toLowerCase() === oldLower && tb.giangVienTao !== cleanNew) {
        tb.giangVienTao = cleanNew;
        memChanged = true;
        counts.examNotices++;
      }
    }
    for (const dd of memoryDiemDanh) {
      if (dd.nguoiDiemDanh?.trim().toLowerCase() === oldLower && dd.nguoiDiemDanh !== cleanNew) {
        dd.nguoiDiemDanh = cleanNew;
        memChanged = true;
        counts.attendance++;
      }
    }
    for (const rl of memoryRenLuyen) {
      if (rl.nguoiDanhGia?.trim().toLowerCase() === oldLower && rl.nguoiDanhGia !== cleanNew) {
        rl.nguoiDanhGia = cleanNew;
        memChanged = true;
        counts.training++;
      }
    }

    if (memChanged) {
      saveToDisk();
    }
  }

  if (trainingStoreSyncHooks) {
    try {
      const trRes = await trainingStoreSyncHooks.syncStaffName(cleanOld, cleanNew);
      counts.trainingEngine = trRes.updatedCount;
    } catch (err) {
      if (dbModule.isServiceUnavailableError(err)) throw err;
      console.warn('[SyncStaff] Error syncing training store:', err);
    }
  }

  return counts;
}

export async function deleteStudentCascadeCore(maSV: string): Promise<void> {
  const clean = maSV.trim().toLowerCase();
  if (!clean) return;

  await deleteSinhVien(maSV);

  let pgDeleted = false;
  if (db) {
    try {
      await db.delete(diem).where(ilike(diem.maSV, clean));
      await db.delete(renLuyen).where(ilike(renLuyen.maSV, clean));
      await db.delete(thiLaiHocLai).where(ilike(thiLaiHocLai.maSV, clean));
      await db.delete(diemDanh).where(ilike(diemDanh.maSV, clean));
      await db.delete(thoiKhoaBieu).where(ilike(thoiKhoaBieu.maSV, clean));
      pgDeleted = true;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('deleteStudentCascadeCore', err);
      console.warn('[DeleteStudentCascade] Error deleting related PostgreSQL rows:', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('deleteStudentCascadeCore:no_db');
  }

  if (!pgDeleted) {
    memoryDiem = memoryDiem.filter((d) => d.maSV?.trim().toLowerCase() !== clean);
    memoryRenLuyen = memoryRenLuyen.filter((r) => r.maSV?.trim().toLowerCase() !== clean);
    memoryThiLaiHocLai = memoryThiLaiHocLai.filter((t) => t.maSV?.trim().toLowerCase() !== clean);
    memoryDiemDanh = memoryDiemDanh.filter((d) => d.maSV?.trim().toLowerCase() !== clean);
    memoryThoiKhoaBieu = memoryThoiKhoaBieu.filter((t) => t.maSV?.trim().toLowerCase() !== clean);
    saveToDisk();
  }

  if (trainingStoreSyncHooks) {
    try {
      await trainingStoreSyncHooks.cleanupStudent(maSV);
    } catch (err) {
      if (dbModule.isServiceUnavailableError(err)) throw err;
      console.warn('[DeleteStudentCascade] Error cleaning up training store:', err);
    }
  }
}

export async function syncSubjectAcrossTables(
  maMH: string,
  patch: { tenMH?: string; soTinChi?: number }
): Promise<{ grades: number; schedule: number; retakes: number; attendance: number; examNotices: number }> {
  const counts = { grades: 0, schedule: 0, retakes: 0, attendance: 0, examNotices: 0 };
  const clean = maMH.trim().toLowerCase();
  if (!clean) return counts;
  const hasTen = patch.tenMH !== undefined;
  const hasTc = patch.soTinChi !== undefined;
  if (!hasTen && !hasTc) return counts;

  if (db) {
    try {
      const fullPatch: Record<string, any> = {};
      if (hasTen) fullPatch.tenMH = patch.tenMH;
      if (hasTc) fullPatch.soTinChi = patch.soTinChi;
      const gRes = await db.update(diem).set(fullPatch).where(ilike(diem.maMH, clean)).returning({ id: diem.id });
      counts.grades += gRes.length;
      const tkbRes = await db.update(thoiKhoaBieu).set(fullPatch).where(ilike(thoiKhoaBieu.maMH, clean)).returning({ id: thoiKhoaBieu.id });
      counts.schedule += tkbRes.length;
      const tlRes = await db.update(thiLaiHocLai).set(fullPatch).where(ilike(thiLaiHocLai.maMH, clean)).returning({ id: thiLaiHocLai.id });
      counts.retakes += tlRes.length;
      if (hasTen) {
        const ddRes = await db.update(diemDanh).set({ tenMH: patch.tenMH }).where(ilike(diemDanh.maMH, clean)).returning({ id: diemDanh.id });
        counts.attendance += ddRes.length;
        const tbRes = await db.update(thongBaoKiemTra).set({ tenMH: patch.tenMH }).where(ilike(thongBaoKiemTra.maMH, clean)).returning({ id: thongBaoKiemTra.id });
        counts.examNotices += tbRes.length;
      }
      return counts;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('syncSubjectAcrossTables', err);
      console.warn('[SyncSubject] Error syncing PostgreSQL tables:', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('syncSubjectAcrossTables:no_db');
  }

  let changed = false;
  const updateList = (list: any[], key: 'grades' | 'schedule' | 'retakes') => {
    for (const row of list) {
      if (row.maMH?.trim().toLowerCase() === clean) {
        let rowChanged = false;
        if (hasTen && row.tenMH !== patch.tenMH) {
          row.tenMH = patch.tenMH;
          rowChanged = true;
        }
        if (hasTc && row.soTinChi !== patch.soTinChi) {
          row.soTinChi = patch.soTinChi;
          rowChanged = true;
        }
        if (rowChanged) {
          changed = true;
          counts[key]++;
        }
      }
    }
  };
  updateList(memoryDiem, 'grades');
  updateList(memoryThoiKhoaBieu, 'schedule');
  updateList(memoryThiLaiHocLai, 'retakes');

  if (hasTen) {
    for (const row of memoryDiemDanh) {
      if (row.maMH?.trim().toLowerCase() === clean && row.tenMH !== patch.tenMH) {
        row.tenMH = patch.tenMH;
        changed = true;
        counts.attendance++;
      }
    }
    for (const row of memoryThongBaoKiemTra) {
      if (row.maMH?.trim().toLowerCase() === clean && row.tenMH !== patch.tenMH) {
        row.tenMH = patch.tenMH;
        changed = true;
        counts.examNotices++;
      }
    }
  }
  if (changed) {
    saveToDisk();
  }
  return counts;
}

export async function syncNamHocAcrossTables(
  namHocID: string,
  oldTenNamHoc: string | undefined,
  newTenNamHoc: string
): Promise<number> {
  if (!newTenNamHoc || oldTenNamHoc === newTenNamHoc) return 0;
  let updated = 0;

  if (db) {
    try {
      const diemConds = [eq(diem.namHocId, namHocID)];
      if (oldTenNamHoc) diemConds.push(eq(diem.namHoc, oldTenNamHoc));
      const gRes = await db.update(diem).set({ namHoc: newTenNamHoc }).where(or(...diemConds)).returning({ id: diem.id });
      updated += gRes.length;

      const tkbConds = [eq(thoiKhoaBieu.namHocID, namHocID)];
      if (oldTenNamHoc) tkbConds.push(eq(thoiKhoaBieu.namHoc, oldTenNamHoc));
      const tRes = await db.update(thoiKhoaBieu).set({ namHoc: newTenNamHoc }).where(or(...tkbConds)).returning({ id: thoiKhoaBieu.id });
      updated += tRes.length;

      const tlConds = [eq(thiLaiHocLai.namHocId, namHocID)];
      if (oldTenNamHoc) tlConds.push(eq(thiLaiHocLai.namHoc, oldTenNamHoc));
      const rRes = await db.update(thiLaiHocLai).set({ namHoc: newTenNamHoc }).where(or(...tlConds)).returning({ id: thiLaiHocLai.id });
      updated += rRes.length;
      return updated;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('syncNamHocAcrossTables', err);
      console.warn('[SyncNamHoc] Error syncing PostgreSQL tables:', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('syncNamHocAcrossTables:no_db');
  }

  let changed = false;
  for (const row of memoryDiem) {
    if (row.namHocId === namHocID || (oldTenNamHoc && row.namHoc === oldTenNamHoc)) {
      if (row.namHoc !== newTenNamHoc) {
        row.namHoc = newTenNamHoc;
        changed = true;
        updated++;
      }
    }
  }
  for (const row of memoryThoiKhoaBieu) {
    if (row.namHocID === namHocID || (oldTenNamHoc && row.namHoc === oldTenNamHoc)) {
      if (row.namHoc !== newTenNamHoc) {
        row.namHoc = newTenNamHoc;
        changed = true;
        updated++;
      }
    }
  }
  for (const row of memoryThiLaiHocLai) {
    if (row.namHocId === namHocID || (oldTenNamHoc && row.namHoc === oldTenNamHoc)) {
      if (row.namHoc !== newTenNamHoc) {
        row.namHoc = newTenNamHoc;
        changed = true;
        updated++;
      }
    }
  }
  for (const row of memoryRenLuyen) {
    if (oldTenNamHoc && row.namHoc === oldTenNamHoc && row.namHoc !== newTenNamHoc) {
      row.namHoc = newTenNamHoc;
      changed = true;
      updated++;
    }
  }
  if (changed) saveToDisk();
  return updated;
}

export async function syncHocKyAcrossTables(
  hocKyID: string,
  oldTenHocKy: string | undefined,
  newTenHocKy: string
): Promise<number> {
  if (!newTenHocKy || oldTenHocKy === newTenHocKy) return 0;
  let updated = 0;

  if (db) {
    try {
      const diemConds = [eq(diem.hocKyId, hocKyID)];
      if (oldTenHocKy) diemConds.push(eq(diem.hocKy, oldTenHocKy));
      const gRes = await db.update(diem).set({ hocKy: newTenHocKy }).where(or(...diemConds)).returning({ id: diem.id });
      updated += gRes.length;

      const tkbConds = [eq(thoiKhoaBieu.hocKyID, hocKyID)];
      if (oldTenHocKy) tkbConds.push(eq(thoiKhoaBieu.hocKy, oldTenHocKy));
      const tRes = await db.update(thoiKhoaBieu).set({ hocKy: newTenHocKy }).where(or(...tkbConds)).returning({ id: thoiKhoaBieu.id });
      updated += tRes.length;

      const tlConds = [eq(thiLaiHocLai.hocKyId, hocKyID)];
      if (oldTenHocKy) tlConds.push(eq(thiLaiHocLai.hocKy, oldTenHocKy));
      const rRes = await db.update(thiLaiHocLai).set({ hocKy: newTenHocKy }).where(or(...tlConds)).returning({ id: thiLaiHocLai.id });
      updated += rRes.length;
      return updated;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('syncHocKyAcrossTables', err);
      console.warn('[SyncHocKy] Error syncing PostgreSQL tables:', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('syncHocKyAcrossTables:no_db');
  }

  let changed = false;
  for (const row of memoryDiem) {
    if (row.hocKyId === hocKyID || (oldTenHocKy && row.hocKy === oldTenHocKy)) {
      if (row.hocKy !== newTenHocKy) {
        row.hocKy = newTenHocKy;
        changed = true;
        updated++;
      }
    }
  }
  for (const row of memoryThoiKhoaBieu) {
    if (row.hocKyID === hocKyID || (oldTenHocKy && row.hocKy === oldTenHocKy)) {
      if (row.hocKy !== newTenHocKy) {
        row.hocKy = newTenHocKy;
        changed = true;
        updated++;
      }
    }
  }
  for (const row of memoryThiLaiHocLai) {
    if (row.hocKyId === hocKyID || (oldTenHocKy && row.hocKy === oldTenHocKy)) {
      if (row.hocKy !== newTenHocKy) {
        row.hocKy = newTenHocKy;
        changed = true;
        updated++;
      }
    }
  }
  for (const row of memoryRenLuyen) {
    if (oldTenHocKy && row.hocKy === oldTenHocKy && row.hocKy !== newTenHocKy) {
      row.hocKy = newTenHocKy;
      changed = true;
      updated++;
    }
  }
  if (changed) saveToDisk();
  return updated;
}

export async function reconcileCoreTablesWithCanonical(): Promise<{
  studentsChecked: number;
  subjectsChecked: number;
  repaired: {
    users: number;
    grades: number;
    training: number;
    schedule: number;
    retakes: number;
    attendance: number;
    examNotices: number;
    trainingEngine: number;
  };
}> {
  const repaired = {
    users: 0,
    grades: 0,
    training: 0,
    schedule: 0,
    retakes: 0,
    attendance: 0,
    examNotices: 0,
    trainingEngine: 0,
  };

  const [students, subjects] = await Promise.all([getAllSinhVien(), getAllMonHoc()]);

  // Reconcile every canonical student across users, grades, training, schedule, retakes, attendance
  for (const sv of students) {
    if (!sv.maSV) continue;
    const c = await syncStudentAcrossTables(sv.maSV, {
      hoTen: sv.hoTen,
      lop: sv.lop,
      lopId: sv.lopId,
      khoa: sv.khoa,
      email: sv.email,
      avatar: sv.avatar,
    });
    repaired.users += c.users;
    repaired.grades += c.grades;
    repaired.training += c.training;
    repaired.schedule += c.schedule;
    repaired.retakes += c.retakes;
    repaired.attendance += c.attendance;
    repaired.trainingEngine += c.trainingEngine;
  }

  // Reconcile training engine storage in bulk via decoupled hook
  if (trainingStoreSyncHooks) {
    try {
      const tr = await trainingStoreSyncHooks.reconcileStudents(
        students.map((s: any) => ({ maSV: s.maSV, hoTen: s.hoTen, lop: s.lop }))
      );
      repaired.trainingEngine += tr.updatedCount;
    } catch (err) {
      if (dbModule.isServiceUnavailableError(err)) throw err;
      console.warn('[Reconcile] Training store reconciliation skipped:', err);
    }
  }

  // Reconcile every canonical subject across grades, schedule, retakes, attendance, examNotices
  for (const mh of subjects) {
    if (!mh.maMH) continue;
    const sc = await syncSubjectAcrossTables(mh.maMH, {
      tenMH: mh.tenMH,
      soTinChi: mh.soTinChi,
    });
    repaired.grades += sc.grades;
    repaired.schedule += sc.schedule;
    repaired.retakes += sc.retakes;
    repaired.attendance += sc.attendance;
    repaired.examNotices += sc.examNotices;
  }

  return {
    studentsChecked: students.length,
    subjectsChecked: subjects.length,
    repaired,
  };
}

// ============================================================
// UNIFIED FACULTY MASTER DATABASE (CSDL KHOA THỐNG NHẤT)
// ============================================================
const UNIFIED_FACULTIES_CONFIG_KEY = 'master_catalog:faculties';

function buildDefaultFaculties(): FacultyCatalogItem[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'fac-ktcs',
      code: 'KTCS',
      name: FACULTY_KTCS,
      shortName: 'KTCS',
      description: 'Khoa chuyên ngành Kỹ thuật cơ sở',
      isActive: true,
      isSystemDefault: true,
      createdBy: 'system',
      updatedBy: 'system',
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'fac-oto',
      code: 'OTO',
      name: FACULTY_O_TO,
      shortName: 'Ô tô',
      description: 'Khoa chuyên ngành Công nghệ Kỹ thuật Ô tô',
      isActive: true,
      isSystemDefault: true,
      createdBy: 'system',
      updatedBy: 'system',
      createdAt: now,
      updatedAt: now,
    },
  ];
}

let memoryFacultiesCatalog: FacultyCatalogItem[] = buildDefaultFaculties();

function generateFacultyCodeFromName(name: string, existingCodes: Set<string>): string {
  const clean = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'D')
    .replace(/^khoa\s+/i, '')
    .trim();
  const words = clean.split(/[^A-Za-z0-9]+/).filter(Boolean);
  let base =
    words.length >= 2
      ? words.map((w) => w[0]).join('').toUpperCase().slice(0, 8)
      : clean.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8);
  if (!base) base = 'KHOA';
  let candidate = base;
  let seq = 2;
  while (existingCodes.has(candidate)) {
    candidate = `${base}${seq++}`;
  }
  return candidate;
}

async function readStoredFacultiesRaw(): Promise<FacultyCatalogItem[] | null> {
  if (db) {
    try {
      const rows = await db
        .select()
        .from(systemConfig)
        .where(eq(systemConfig.configKey, UNIFIED_FACULTIES_CONFIG_KEY))
        .limit(1);
      if (rows[0]?.configJson && Array.isArray(rows[0].configJson)) {
        return rows[0].configJson as FacultyCatalogItem[];
      }
      return null;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('readStoredFacultiesRaw', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('readStoredFacultiesRaw:no_db');
  }
  return memoryFacultiesCatalog;
}

async function writeStoredFacultiesRaw(
  list: FacultyCatalogItem[],
  updatedBy: string = 'admin'
): Promise<FacultyCatalogItem[]> {
  if (db) {
    try {
      const existingRows = await db
        .select()
        .from(systemConfig)
        .where(eq(systemConfig.configKey, UNIFIED_FACULTIES_CONFIG_KEY))
        .limit(1);
      const nextVersion = (existingRows[0]?.version ?? 0) + 1;
      const now = new Date();
      await db
        .insert(systemConfig)
        .values({
          configKey: UNIFIED_FACULTIES_CONFIG_KEY,
          configJson: list,
          version: nextVersion,
          updatedBy,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: systemConfig.configKey,
          set: {
            configJson: list,
            version: nextVersion,
            updatedBy,
            updatedAt: now,
          },
        });
      memoryFacultiesCatalog = list;
      return list;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('writeStoredFacultiesRaw', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('writeStoredFacultiesRaw:no_db');
  }
  memoryFacultiesCatalog = [...list];
  return memoryFacultiesCatalog;
}

export async function getAllFaculties(options?: { activeOnly?: boolean }): Promise<FacultyCatalogItem[]> {
  const [stored, subjects, students, classes] = await Promise.all([
    readStoredFacultiesRaw(),
    getAllMonHoc(),
    getAllSinhVien(),
    getAllLop(),
  ]);

  let list: FacultyCatalogItem[] =
    stored && stored.length > 0 ? stored.map((f) => ({ ...f })) : buildDefaultFaculties();

  // Discover any existing faculties in DB tables that haven't been registered yet (read-only hydration)
  const knownLower = new Set(list.map((f) => f.name.trim().toLowerCase()));
  const existingCodes = new Set(list.map((f) => f.code.trim().toUpperCase()));
  const discoveredNames: string[] = [];

  const collect = (raw?: string | null) => {
    const clean = (raw || '').trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!knownLower.has(key)) {
      knownLower.add(key);
      discoveredNames.push(clean);
    }
  };

  subjects.forEach((s: any) => {
    collect(s.khoaPhuTrach);
    collect(s.khoa);
  });
  students.forEach((sv: any) => collect(sv.khoa));
  classes.forEach((c: any) => collect(c.khoa));

  if (discoveredNames.length > 0) {
    const now = new Date().toISOString();
    for (const name of discoveredNames) {
      const code = generateFacultyCodeFromName(name, existingCodes);
      existingCodes.add(code);
      list.push({
        id: `fac-${code.toLowerCase()}`,
        code,
        name,
        shortName: code,
        description: 'Đồng bộ từ dữ liệu môn học / sinh viên hiện có',
        isActive: true,
        isSystemDefault: false,
        createdBy: 'system',
        updatedBy: 'system',
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  // Persist initial seed once if not stored yet in PostgreSQL
  if (!stored && db) {
    try {
      await writeStoredFacultiesRaw(list, 'system');
    } catch {
      // Non-fatal on read path
    }
  }

  const subjectCountMap = new Map<string, number>();
  const studentCountMap = new Map<string, number>();
  const classCountMap = new Map<string, number>();

  for (const s of subjects as any[]) {
    const key = (s.khoaPhuTrach || s.khoa || '').trim().toLowerCase();
    if (key) subjectCountMap.set(key, (subjectCountMap.get(key) || 0) + 1);
  }
  for (const sv of students as any[]) {
    const key = (sv.khoa || '').trim().toLowerCase();
    if (key) studentCountMap.set(key, (studentCountMap.get(key) || 0) + 1);
  }
  for (const c of classes as any[]) {
    const key = (c.khoa || '').trim().toLowerCase();
    if (key) classCountMap.set(key, (classCountMap.get(key) || 0) + 1);
  }

  const enriched = list
    .map((f) => {
      const key = f.name.trim().toLowerCase();
      return {
        ...f,
        isActive: f.isActive !== false,
        subjectCount: subjectCountMap.get(key) || 0,
        studentCount: studentCountMap.get(key) || 0,
        classCount: classCountMap.get(key) || 0,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'vi'));

  if (options?.activeOnly) {
    return enriched.filter((f) => f.isActive);
  }
  return enriched;
}

async function cascadeFacultyRenameAcrossTables(
  oldName: string,
  newName: string
): Promise<{ subjects: number; students: number; classes: number; users: number }> {
  const counts = { subjects: 0, students: 0, classes: 0, users: 0 };
  const cleanOld = oldName.trim();
  const cleanNew = newName.trim();
  if (!cleanOld || !cleanNew || cleanOld === cleanNew) return counts;

  if (db) {
    try {
      const sRes1 = await db
        .update(monHoc)
        .set({ khoaPhuTrach: cleanNew })
        .where(ilike(monHoc.khoaPhuTrach, cleanOld))
        .returning({ maMH: monHoc.maMH });
      const sRes2 = await db
        .update(monHoc)
        .set({ khoa: cleanNew })
        .where(ilike(monHoc.khoa, cleanOld))
        .returning({ maMH: monHoc.maMH });
      counts.subjects = Math.max(sRes1.length, sRes2.length);

      const svRes = await db
        .update(sinhVien)
        .set({ khoa: cleanNew })
        .where(ilike(sinhVien.khoa, cleanOld))
        .returning({ maSV: sinhVien.maSV });
      counts.students = svRes.length;

      const cRes = await db
        .update(lop)
        .set({ khoa: cleanNew })
        .where(ilike(lop.khoa, cleanOld))
        .returning({ lopID: lop.lopID });
      counts.classes = cRes.length;

      const uRes = await db
        .update(users)
        .set({ faculty: cleanNew })
        .where(ilike(users.faculty, cleanOld))
        .returning({ id: users.id });
      counts.users = uRes.length;
    } catch (err) {
      dbModule.assertNoJsonFallbackInProduction('cascadeFacultyRenameAcrossTables', err);
    }
  } else {
    dbModule.assertNoJsonFallbackInProduction('cascadeFacultyRenameAcrossTables:no_db');
  }

  const oldLower = cleanOld.toLowerCase();
  memoryMonHoc.forEach((m) => {
    let changed = false;
    if ((m.khoaPhuTrach || '').trim().toLowerCase() === oldLower) {
      m.khoaPhuTrach = cleanNew;
      changed = true;
    }
    if ((m.khoa || '').trim().toLowerCase() === oldLower) {
      m.khoa = cleanNew;
      changed = true;
    }
    if (changed && !db) counts.subjects++;
  });
  memorySinhVien.forEach((sv) => {
    if ((sv.khoa || '').trim().toLowerCase() === oldLower) {
      sv.khoa = cleanNew;
      if (!db) counts.students++;
    }
  });
  memoryLop.forEach((l) => {
    if ((l.khoa || '').trim().toLowerCase() === oldLower) {
      l.khoa = cleanNew;
      if (!db) counts.classes++;
    }
  });
  memoryUsers.forEach((u) => {
    if ((u.faculty || '').trim().toLowerCase() === oldLower) {
      u.faculty = cleanNew;
      if (!db) counts.users++;
    }
  });
  saveToDisk();

  return counts;
}

export async function upsertFaculty(
  input: {
    id?: string;
    code?: string;
    name: string;
    shortName?: string;
    description?: string;
    isActive?: boolean;
  },
  actor: string = 'admin'
): Promise<{ faculty: FacultyCatalogItem; cascaded?: { subjects: number; students: number; classes: number; users: number } }> {
  const cleanName = String(input.name || '').trim().replace(/\s+/g, ' ');
  if (!cleanName || cleanName.length > 150) {
    throw new Error('Tên khoa không được để trống và tối đa 150 ký tự.');
  }

  const current = await getAllFaculties();
  const baseList: FacultyCatalogItem[] = current.map(({ subjectCount, studentCount, classCount, ...rest }) => rest);

  const existingById = input.id ? baseList.find((f) => f.id === input.id) : undefined;
  const existingCodes = new Set(
    baseList.filter((f) => f.id !== existingById?.id).map((f) => f.code.trim().toUpperCase())
  );

  let cleanCode = String(input.code || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_');
  if (!cleanCode) {
    cleanCode = existingById?.code || generateFacultyCodeFromName(cleanName, existingCodes);
  }
  if (!/^[A-Z0-9_-]{2,24}$/.test(cleanCode)) {
    throw new Error('Mã khoa chỉ gồm chữ cái không dấu, số, gạch dưới hoặc gạch nối (2–24 ký tự).');
  }
  if (existingCodes.has(cleanCode)) {
    throw new Error(`Mã khoa "${cleanCode}" đã tồn tại trong CSDL thống nhất.`);
  }

  const duplicateName = baseList.find(
    (f) => f.name.trim().toLowerCase() === cleanName.toLowerCase() && f.id !== existingById?.id
  );
  if (duplicateName) {
    throw new Error(`Tên khoa "${cleanName}" đã tồn tại trong CSDL thống nhất.`);
  }

  const now = new Date().toISOString();
  let cascaded: { subjects: number; students: number; classes: number; users: number } | undefined;

  if (existingById) {
    const oldName = existingById.name;
    const updatedItem: FacultyCatalogItem = {
      ...existingById,
      code: cleanCode,
      name: cleanName,
      shortName: input.shortName !== undefined ? String(input.shortName).trim() : existingById.shortName,
      description: input.description !== undefined ? String(input.description).trim() : existingById.description,
      isActive: input.isActive !== undefined ? Boolean(input.isActive) : existingById.isActive,
      updatedBy: actor,
      updatedAt: now,
    };
    const nextList = baseList.map((f) => (f.id === existingById.id ? updatedItem : f));
    await writeStoredFacultiesRaw(nextList, actor);
    if (oldName.trim().toLowerCase() !== cleanName.toLowerCase()) {
      cascaded = await cascadeFacultyRenameAcrossTables(oldName, cleanName);
    }
    return { faculty: updatedItem, cascaded };
  }

  const createdItem: FacultyCatalogItem = {
    id: `fac-${cleanCode.toLowerCase()}-${Date.now().toString(36)}`,
    code: cleanCode,
    name: cleanName,
    shortName: input.shortName ? String(input.shortName).trim() : cleanCode,
    description: input.description ? String(input.description).trim() : '',
    isActive: input.isActive !== undefined ? Boolean(input.isActive) : true,
    isSystemDefault: false,
    createdBy: actor,
    updatedBy: actor,
    createdAt: now,
    updatedAt: now,
  };
  await writeStoredFacultiesRaw([...baseList, createdItem], actor);
  return { faculty: createdItem };
}

export async function deleteFaculty(id: string, actor: string = 'admin'): Promise<{ deleted: FacultyCatalogItem }> {
  const current = await getAllFaculties();
  const target = current.find((f) => f.id === id);
  if (!target) {
    throw new Error('Không tìm thấy khoa trong danh mục thống nhất.');
  }

  const totalRefs = (target.subjectCount || 0) + (target.studentCount || 0) + (target.classCount || 0);
  if (totalRefs > 0) {
    throw new Error(
      `Không thể xóa "${target.name}" vì đang được sử dụng bởi ${target.subjectCount || 0} môn học, ${target.studentCount || 0} sinh viên, ${target.classCount || 0} lớp.`
    );
  }

  const nextList = current
    .filter((f) => f.id !== id)
    .map(({ subjectCount, studentCount, classCount, ...rest }) => rest);
  await writeStoredFacultiesRaw(nextList, actor);
  return { deleted: target };
}

export async function resolveAndRegisterUnifiedFaculty(
  rawFaculty: string | undefined | null,
  options?: { allowAutoRegister?: boolean; actor?: string }
): Promise<string> {
  const normalized = normalizeFacultyName(rawFaculty);
  if (!normalized) return '';
  const all = await getAllFaculties();
  const matched = all.find(
    (f) =>
      f.name.trim().toLowerCase() === normalized.toLowerCase() ||
      f.code.trim().toLowerCase() === normalized.toLowerCase()
  );
  if (matched) return matched.name;

  if (options?.allowAutoRegister) {
    const { faculty } = await upsertFaculty(
      {
        name: normalized,
        description: 'Tạo tự động từ CSDL môn học bởi quản trị viên',
      },
      options.actor || 'admin'
    );
    return faculty.name;
  }
  return normalized;
}





