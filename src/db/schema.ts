import { sql } from 'drizzle-orm';
import {
  pgTable,
  text,
  integer,
  doublePrecision,
  boolean,
  jsonb,
  timestamp,
  unique,
  uniqueIndex,
  index,
  check,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
export const users = pgTable('users', {
  id: text('id').primaryKey(),
  username: text('username').notNull().unique(),
  fullName: text('full_name').notNull(),
  role: text('role').notNull(),
  email: text('email').notNull(),
  password: text('password'),
  plainPassword: text('plain_password'),
  avatar: text('avatar'),
  studentCode: text('student_code'),
  faculty: text('faculty'),
  status: text('status').default('ACTIVE'),
  permissions: jsonb('permissions'),
  createdAt: text('created_at'),
});
export const sinhVien = pgTable('sinh_vien', {
  maSV: text('ma_sv').primaryKey(),
  hoTen: text('ho_ten').notNull(),
  avatar: text('avatar'),
  ngaySinh: text('ngay_sinh').notNull(),
  gioiTinh: text('gioi_tinh').notNull(),
  lop: text('lop').notNull(),
  khoa: text('khoa').notNull(),
  soDienThoai: text('so_dien_thoai').notNull(),
  email: text('email').notNull(),
  diaChi: text('dia_chi').notNull(),
  lopId: text('lop_id'),
  hoSoFile: text('ho_so_file'),
  hoSoFileName: text('ho_so_file_name'),
  hoSoFiles: jsonb('ho_so_files'),
  ngayNhapHoc: text('ngay_nhap_hoc').notNull(),
  trangThai: text('trang_thai').notNull().default('Đang học'),
});
export const monHoc = pgTable('mon_hoc', {
  maMH: text('ma_mh').primaryKey(),
  tenMH: text('ten_mh').notNull(),
  soTinChi: integer('so_tin_chi').notNull(),
  khoaPhuTrach: text('khoa_phu_trach'),
  khoa: text('khoa'),
  loaiMon: text('loai_mon'),
  hocKy: text('hoc_ky'),
  namHoc: text('nam_hoc'),
  lop: text('lop'),
  lePhiThiLai: integer('le_phi_thi_lai'),
  lePhiHocLai: integer('le_phi_hoc_lai'),
});
export const diem = pgTable('diem', {
  id: text('id').primaryKey(),
  maSV: text('ma_sv').notNull(),
  hoTenSV: text('ho_ten_sv'),
  maMH: text('ma_mh').notNull(),
  tenMH: text('ten_mh'),
  soTinChi: integer('so_tin_chi'),
  hocKy: text('hoc_ky').notNull(),
  hocKyId: text('hoc_ky_id'),
  namHoc: text('nam_hoc').notNull(),
  namHocId: text('nam_hoc_id'),
  diemChuyenCan: doublePrecision('diem_chuyen_can').notNull().default(0),
  diemGiuaKy: doublePrecision('diem_giua_ky').notNull().default(0),
  diemCuoiKy: doublePrecision('diem_cuoi_ky').notNull().default(0),
  diemTongKet10: doublePrecision('diem_tong_ket_10').notNull().default(0),
  diemThang4: doublePrecision('diem_thang_4').notNull().default(0),
  diemChuyenCanNum: doublePrecision('diem_chuyen_can_num'),
  diemGiuaKyNum: doublePrecision('diem_giua_ky_num'),
  diemCuoiKyNum: doublePrecision('diem_cuoi_ky_num'),
  diemTongKet10Num: doublePrecision('diem_tong_ket_10_num'),
  diemThang4Num: doublePrecision('diem_thang_4_num'),
  diemChu: text('diem_chu').notNull().default('F'),
  trangThai: text('trang_thai').notNull().default('FAILED'),
});
export const renLuyen = pgTable('ren_luyen', {
  id: text('id').primaryKey(),
  maSV: text('ma_sv').notNull(),
  hoTenSV: text('ho_ten_sv'),
  lop: text('lop'),
  thang: integer('thang').notNull(),
  nam: integer('nam').notNull(),
  diemRL: integer('diem_rl').notNull().default(0),
  xepLoai: text('xep_loai').notNull(),
  nhanXet: text('nhan_xet'),
  nguoiDanhGia: text('nguoi_danh_gia'),
  ngayDanhGia: text('ngay_danh_gia'),
  diemMuc1: integer('diem_muc_1'),
  diemMuc2: integer('diem_muc_2'),
  diemMuc3: integer('diem_muc_3'),
  hocKy: text('hoc_ky'),
});
export const thoiKhoaBieu = pgTable('thoi_khoa_bieu', {
  id: text('id').primaryKey(),
  tkbID: text('tkb_id'),
  maSV: text('ma_sv').notNull(),
  lop: text('lop'),
  lopID: text('lop_id'),
  hocKy: text('hoc_ky').notNull(),
  hocKyID: text('hoc_ky_id'),
  namHoc: text('nam_hoc').notNull(),
  namHocID: text('nam_hoc_id'),
  tuanTu: integer('tuan_tu').default(1),
  tuanDen: integer('tuan_den').default(15),
  tuan: integer('tuan').default(1),
  danhSachTuan: jsonb('danh_sach_tuan'),
  maMH: text('ma_mh').notNull(),
  tenMH: text('ten_mh').notNull(),
  soTinChi: integer('so_tin_chi').notNull().default(0),
  giangVien: text('giang_vien'),
  phongHoc: text('phong_hoc'),
  lichHoc: jsonb('lich_hoc').notNull(),
  thongBaoKiemTra: jsonb('thong_bao_kiem_tra'),
});
export const thiLaiHocLai = pgTable('thi_lai_hoc_lai', {
  id: text('id').primaryKey(),
  maSV: text('ma_sv').notNull(),
  hoTenSV: text('ho_ten_sv'),
  maMH: text('ma_mh').notNull(),
  tenMH: text('ten_mh').notNull(),
  soTinChi: integer('so_tin_chi').notNull(),
  loaiDangKy: text('loai_dang_ky').notNull(),
  lanThi: integer('lan_thi').notNull().default(1),
  hocKy: text('hoc_ky').notNull(),
  hocKyId: text('hoc_ky_id'),
  namHoc: text('nam_hoc').notNull(),
  namHocId: text('nam_hoc_id'),
  phiDiem: integer('phi_diem').notNull().default(0),
  trangThai: text('trang_thai').notNull().default('CHO_DUYET'),
  ketQua: text('ket_qua').default('CHUA_CO_DIEM'),
  ngayDangKy: text('ngay_dang_ky').notNull(),
});
export const namHoc = pgTable('nam_hoc', {
  namHocID: text('nam_hoc_id').primaryKey(),
  tenNamHoc: text('ten_nam_hoc').notNull(),
});
export const hocKy = pgTable('hoc_ky', {
  hocKyID: text('hoc_ky_id').primaryKey(),
  tenHocKy: text('ten_hoc_ky').notNull(),
  namHocID: text('nam_hoc_id').notNull(),
  ngayBatDau: text('ngay_bat_dau'),
  ngayKetThuc: text('ngay_ket_thuc'),
});
export const lop = pgTable('lop', {
  lopID: text('lop_id').primaryKey(),
  tenLop: text('ten_lop').notNull(),
  khoa: text('khoa').notNull(),
  namNhapHoc: integer('nam_nhap_hoc').notNull(),
});
export const diemDanh = pgTable('diem_danh', {
  id: text('id').primaryKey(),
  maSV: text('ma_sv').notNull(),
  hoTenSV: text('ho_ten_sv'),
  maMH: text('ma_mh').notNull(),
  tenMH: text('ten_mh'),
  lop: text('lop'),
  ngay: text('ngay').notNull(),
  soTietNghi: integer('so_tiet_nghi').notNull().default(0),
  coPhep: boolean('co_phep').notNull().default(false),
  ghiChu: text('ghi_chu'),
  nguoiDiemDanh: text('nguoi_diem_danh'),
  createdAt: text('created_at'),
});
export const thongBaoKiemTra = pgTable('thong_bao_kiem_tra', {
  id: text('id').primaryKey(),
  maMH: text('ma_mh').notNull(),
  tenMH: text('ten_mh'),
  loai: text('loai').notNull(),
  tieuDe: text('tieu_de').notNull(),
  noiDung: text('noi_dung').notNull(),
  ngayKiemTra: text('ngay_kiem_tra'),
  tuanKiemTra: integer('tuan_kiem_tra'),
  giangVienTao: text('giang_vien_tao'),
  createdAt: text('created_at'),
});

export const nghiLe = pgTable('nghi_le', {
  id: text('id').primaryKey(),
  dipLe: text('dip_le').notNull(),
  tuNgay: text('tu_ngay').notNull(),
  denNgay: text('den_ngay').notNull(),
  ghiChu: text('ghi_chu'),
  lop: text('lop'),
  hocKy: text('hoc_ky'),
  namHoc: text('nam_hoc'),
  createdAt: text('created_at'),
});

export const auditLogs = pgTable('audit_logs', {
  id: text('id').primaryKey(),
  timestamp: text('timestamp').notNull(),
  user: text('user').notNull(),
  role: text('role').notNull(),
  action: text('action').notNull(),
  target: text('target').notNull(),
  details: text('details').notNull(),
  status: text('status').notNull().default('SUCCESS'),
  ip: text('ip'),
  createdAt: text('created_at'),
  actorUserId: text('actor_user_id'),
  entityType: text('entity_type'),
  entityId: text('entity_id'),
  beforeJson: jsonb('before_json'),
  afterJson: jsonb('after_json'),
  isSensitiveRead: boolean('is_sensitive_read').default(false),
  reason: text('reason'),
});

export const idMapping = pgTable('id_mapping', {
  id: text('id').primaryKey(),
  entityType: text('entity_type').notNull(),
  sourceTable: text('source_table').notNull(),
  sourceId: text('source_id').notNull(),
  canonicalTable: text('canonical_table').notNull(),
  canonicalId: text('canonical_id').notNull(),
  mappingReason: text('mapping_reason').notNull(),
  migrationStatus: text('migration_status').notNull().default('MIGRATED'),
  conflictDetails: text('conflict_details'),
  migratedAt: text('migrated_at'),
});

export const migrationConflictLog = pgTable('migration_conflict_log', {
  id: text('id').primaryKey(),
  migrationBatch: text('migration_batch').notNull(),
  tableName: text('table_name').notNull(),
  recordId: text('record_id').notNull(),
  columnName: text('column_name').notNull(),
  conflictType: text('conflict_type').notNull(),
  rawValue: text('raw_value'),
  expectedReference: text('expected_reference'),
  notes: text('notes'),
  createdAt: text('created_at'),
  resolutionStatus: text('resolution_status').notNull().default('OPEN'),
  resolvedBy: text('resolved_by'),
  resolvedAt: text('resolved_at'),
  resolutionNote: text('resolution_note'),
});

// ==================== PHASE 2: PROFILE EXPANSION TABLES ====================

export const administrativeUnits = pgTable('administrative_units', {
  id: text('id').primaryKey(),
  officialCode: text('official_code').notNull(),
  unitLevel: text('unit_level').notNull(), // PROVINCE | COMMUNE
  levelCode: integer('level_code'), // 1 = Tỉnh/TP, 2 = Xã/Phường/Đặc khu
  name: text('name').notNull(),
  fullName: text('full_name'),
  shortName: text('short_name'),
  unitType: text('unit_type').default(''),
  parentId: text('parent_id'),
  effectiveFrom: text('effective_from').notNull(),
  effectiveTo: text('effective_to'),
  status: text('status').notNull().default('ACTIVE'),
  successorUnitId: text('successor_unit_id'),
  createdAt: text('created_at'),
  updatedAt: text('updated_at'),
});

export const administrativeUnitHistory = pgTable('administrative_unit_history', {
  id: text('id').primaryKey(),
  sourceUnitId: text('source_unit_id').notNull(),
  targetUnitId: text('target_unit_id'),
  changeType: text('change_type').notNull(),
  resolutionNo: text('resolution_no'),
  effectiveDate: text('effective_date').notNull(),
  notes: text('notes'),
  createdBy: text('created_by'),
  createdAt: text('created_at'),
});

export const studentAddresses = pgTable('student_addresses', {
  id: text('id').primaryKey(),
  maSV: text('ma_sv').notNull(),
  addressType: text('address_type').notNull(), // PERMANENT | CURRENT | TEMPORARY
  provinceUnitId: text('province_unit_id').notNull(),
  communeUnitId: text('commune_unit_id').notNull(),
  addressDetail: text('address_detail').notNull().default(''),
  isPrimary: boolean('is_primary').notNull().default(false),
  validFrom: text('valid_from').notNull(),
  validTo: text('valid_to'),
  verificationStatus: text('verification_status').notNull().default('UNVERIFIED'),
  verifiedBy: text('verified_by'),
  verifiedAt: text('verified_at'),
  source: text('source').notNull().default('STAFF_ENTRY'),
  createdBy: text('created_by').notNull(),
  updatedBy: text('updated_by').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const ethnicities = pgTable('ethnicities', {
  id: text('id').primaryKey(),
  officialCode: text('official_code').notNull().unique(),
  name: text('name').notNull().unique(),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const religions = pgTable('religions', {
  id: text('id').primaryKey(),
  officialCode: text('official_code').notNull().unique(),
  name: text('name').notNull().unique(),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const studentDemographics = pgTable('student_demographics', {
  maSV: text('ma_sv').primaryKey(),
  ethnicityId: text('ethnicity_id'),
  ethnicityStatus: text('ethnicity_status').notNull().default('NOT_DECLARED'),
  religionId: text('religion_id'),
  religionStatus: text('religion_status').notNull().default('NOT_DECLARED'),
  verificationStatus: text('verification_status').notNull().default('UNVERIFIED'),
  verifiedBy: text('verified_by'),
  verifiedAt: text('verified_at'),
  source: text('source').notNull().default('STAFF_ENTRY'),
  createdBy: text('created_by').notNull(),
  updatedBy: text('updated_by').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const relationshipTypes = pgTable('relationship_types', {
  id: text('id').primaryKey(),
  code: text('code').notNull().unique(),
  labelVi: text('label_vi').notNull(),
  isParental: boolean('is_parental').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const studentFamilyProfiles = pgTable('student_family_profiles', {
  id: text('id').primaryKey(),
  maSV: text('ma_sv').notNull().unique(),
  familyStructureStatus: text('family_structure_status').notNull().default('NOT_DECLARED'),
  dataCompletenessState: text('data_completeness_state').notNull().default('NOT_ENTERED'),
  verificationStatus: text('verification_status').notNull().default('UNVERIFIED'),
  verifiedBy: text('verified_by'),
  verifiedAt: text('verified_at'),
  notes: text('notes'),
  createdBy: text('created_by').notNull(),
  updatedBy: text('updated_by').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const studentFamilyMembers = pgTable('student_family_members', {
  id: text('id').primaryKey(),
  familyProfileId: text('family_profile_id').notNull(),
  maSV: text('ma_sv').notNull(),
  relationshipTypeId: text('relationship_type_id').notNull(),
  fullName: text('full_name').notNull(),
  birthYear: integer('birth_year'),
  isDeceased: boolean('is_deceased').notNull().default(false),
  occupation: text('occupation'),
  workplace: text('workplace'),
  provinceUnitId: text('province_unit_id'),
  communeUnitId: text('commune_unit_id'),
  addressDetail: text('address_detail'),
  isGuardian: boolean('is_guardian').notNull().default(false),
  isPrimaryContact: boolean('is_primary_contact').notNull().default(false),
  isEmergencyContact: boolean('is_emergency_contact').notNull().default(false),
  notes: text('notes'),
  createdBy: text('created_by').notNull(),
  updatedBy: text('updated_by').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const familyMemberContacts = pgTable('family_member_contacts', {
  id: text('id').primaryKey(),
  familyMemberId: text('family_member_id').notNull(),
  contactType: text('contact_type').notNull(),
  contactValue: text('contact_value').notNull(),
  isPrimary: boolean('is_primary').notNull().default(false),
  isEmergency: boolean('is_emergency').notNull().default(false),
  canReceiveSms: boolean('can_receive_sms').notNull().default(true),
  verificationStatus: text('verification_status').notNull().default('UNVERIFIED'),
  createdBy: text('created_by').notNull(),
  updatedBy: text('updated_by').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const organizations = pgTable('organizations', {
  id: text('id').primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull().unique(),
  isActive: boolean('is_active').notNull().default(true),
});

export const studentOrganizationMemberships = pgTable('student_organization_memberships', {
  id: text('id').primaryKey(),
  maSV: text('ma_sv').notNull(),
  organizationId: text('organization_id').notNull(),
  membershipStatus: text('membership_status').notNull().default('NOT_MEMBER'),
  joinDate: text('join_date'),
  officialDate: text('official_date'),
  membershipCode: text('membership_code'),
  unitName: text('unit_name'),
  evidenceFileUrl: text('evidence_file_url'),
  verificationStatus: text('verification_status').notNull().default('UNVERIFIED'),
  verifiedBy: text('verified_by'),
  verifiedAt: text('verified_at'),
  createdBy: text('created_by').notNull(),
  updatedBy: text('updated_by').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const customFieldDefinitions = pgTable('custom_field_definitions', {
  id: text('id').primaryKey(),
  fieldKey: text('field_key').notNull().unique(),
  label: text('label').notNull(),
  description: text('description'),
  sectionGroup: text('section_group').notNull().default('ADDITIONAL'),
  dataType: text('data_type').notNull(),
  isRequired: boolean('is_required').notNull().default(false),
  isFilterable: boolean('is_filterable').notNull().default(true),
  isReportable: boolean('is_reportable').notNull().default(true),
  isSensitive: boolean('is_sensitive').notNull().default(false),
  validationRules: jsonb('validation_rules'),
  visibilityRoles: jsonb('visibility_roles').notNull(),
  editableRoles: jsonb('editable_roles').notNull(),
  effectiveFrom: text('effective_from'),
  effectiveTo: text('effective_to'),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdBy: text('created_by').notNull(),
  updatedBy: text('updated_by').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const customFieldOptions = pgTable('custom_field_options', {
  id: text('id').primaryKey(),
  fieldId: text('field_id').notNull(),
  optionValue: text('option_value').notNull(),
  optionLabel: text('option_label').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
});

export const studentCustomFieldValues = pgTable('student_custom_field_values', {
  id: text('id').primaryKey(),
  maSV: text('ma_sv').notNull(),
  fieldId: text('field_id').notNull(),
  valueText: text('value_text'),
  valueNumber: doublePrecision('value_number'),
  valueDate: text('value_date'),
  valueBoolean: boolean('value_boolean'),
  valueJson: jsonb('value_json'),
  verificationStatus: text('verification_status').notNull().default('UNVERIFIED'),
  createdBy: text('created_by').notNull(),
  updatedBy: text('updated_by').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const savedFilterPresets = pgTable('saved_filter_presets', {
  id: text('id').primaryKey(),
  ownerUserId: text('owner_user_id').notNull(),
  ownerName: text('owner_name'),
  name: text('name').notNull(),
  description: text('description'),
  visibility: text('visibility').notNull().default('PRIVATE'),
  targetRoles: jsonb('target_roles').notNull(),
  filterAst: jsonb('filter_ast').notNull(),
  selectedColumns: jsonb('selected_columns').notNull(),
  sortConfig: jsonb('sort_config'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

// ==================== PHASE 3.2: COURSE SECTIONS (3NF) ====================

export const courseSections = pgTable(
  'course_sections',
  {
    id: text('id').primaryKey(),
    sectionCode: text('section_code').notNull(),
    sectionName: text('section_name'),
    maMH: text('ma_mh')
      .notNull()
      .references(() => monHoc.maMH, { onUpdate: 'cascade', onDelete: 'restrict' }),
    hocKyId: text('hoc_ky_id')
      .notNull()
      .references(() => hocKy.hocKyID, { onUpdate: 'cascade', onDelete: 'restrict' }),
    lopId: text('lop_id').references(() => lop.lopID, {
      onUpdate: 'cascade',
      onDelete: 'set null',
    }),
    lecturerId: text('lecturer_id').references(() => users.id, {
      onUpdate: 'cascade',
      onDelete: 'restrict',
    }),
    sectionType: text('section_type').notNull().default('REGULAR'),
    status: text('status').notNull().default('DRAFT'),
    maxCapacity: integer('max_capacity').notNull().default(60),
    minCapacity: integer('min_capacity').notNull().default(1),
    startDate: text('start_date'),
    endDate: text('end_date'),
    notes: text('notes'),
    createdBy: text('created_by').notNull(),
    updatedBy: text('updated_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    unique('uq_course_sections_hocky_code').on(table.hocKyId, table.sectionCode),
    check(
      'chk_course_sections_type',
      sql`${table.sectionType} IN ('REGULAR', 'RETAKE', 'IMPROVE')`
    ),
    check(
      'chk_course_sections_status',
      sql`${table.status} IN ('DRAFT', 'OPEN', 'ACTIVE', 'COMPLETED', 'CANCELLED')`
    ),
    check(
      'chk_course_sections_active_requires_lecturer',
      sql`${table.status} <> 'ACTIVE' OR ${table.lecturerId} IS NOT NULL`
    ),
    check(
      'chk_course_sections_capacity',
      sql`${table.maxCapacity} > 0 AND ${table.minCapacity} >= 0 AND ${table.minCapacity} <= ${table.maxCapacity}`
    ),
    check(
      'chk_course_sections_dates',
      sql`${table.startDate} IS NULL OR ${table.endDate} IS NULL OR ${table.startDate} <= ${table.endDate}`
    ),
    index('idx_course_sections_ma_mh').on(table.maMH),
    index('idx_course_sections_hoc_ky').on(table.hocKyId),
    index('idx_course_sections_lop').on(table.lopId),
    index('idx_course_sections_lecturer').on(table.lecturerId),
    index('idx_course_sections_status').on(table.status),
    index('idx_course_sections_type').on(table.sectionType),
  ]
);

// ==================== PHASE 3.3: ENROLLMENTS (3NF) ====================

export const enrollments = pgTable(
  'enrollments',
  {
    id: text('id').primaryKey(),
    courseSectionId: text('course_section_id')
      .notNull()
      .references(() => courseSections.id, { onUpdate: 'cascade', onDelete: 'restrict' }),
    maSV: text('ma_sv')
      .notNull()
      .references(() => sinhVien.maSV, { onUpdate: 'cascade', onDelete: 'restrict' }),
    enrollmentStatus: text('enrollment_status').notNull().default('PENDING'),
    registrationType: text('registration_type').notNull().default('REGULAR'),
    attemptNumber: integer('attempt_number').notNull().default(1),
    previousEnrollmentId: text('previous_enrollment_id').references(
      (): AnyPgColumn => enrollments.id,
      { onUpdate: 'cascade', onDelete: 'set null' }
    ),
    registrationSource: text('registration_source').notNull().default('ADMIN_ASSIGN'),
    registrationDate: text('registration_date').notNull(),
    enrolledAt: text('enrolled_at'),
    enrolledBy: text('enrolled_by').references(() => users.id, {
      onUpdate: 'cascade',
      onDelete: 'set null',
    }),
    droppedAt: text('dropped_at'),
    droppedBy: text('dropped_by').references(() => users.id, {
      onUpdate: 'cascade',
      onDelete: 'set null',
    }),
    dropReason: text('drop_reason'),
    completedAt: text('completed_at'),
    notes: text('notes'),
    createdBy: text('created_by').notNull(),
    updatedBy: text('updated_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_enrollments_active_section_student')
      .on(table.courseSectionId, table.maSV)
      .where(sql`${table.enrollmentStatus} NOT IN ('DROPPED', 'REJECTED')`),
    check(
      'chk_enrollments_status',
      sql`${table.enrollmentStatus} IN ('PENDING', 'ENROLLED', 'REJECTED', 'DROPPED', 'COMPLETED', 'FAILED')`
    ),
    check(
      'chk_enrollments_reg_type',
      sql`${table.registrationType} IN ('REGULAR', 'RETAKE', 'IMPROVE')`
    ),
    check(
      'chk_enrollments_source',
      sql`${table.registrationSource} IN ('ADMIN_ASSIGN', 'CLASS_BULK', 'MIGRATION', 'STUDENT_SELF')`
    ),
    check(
      'chk_enrollments_attempt_bounds',
      sql`(${table.registrationType} = 'REGULAR' AND ${table.attemptNumber} = 1) OR (${table.registrationType} IN ('RETAKE', 'IMPROVE') AND ${table.attemptNumber} >= 2)`
    ),
    check(
      'chk_enrollments_regular_no_prev',
      sql`${table.registrationType} <> 'REGULAR' OR ${table.previousEnrollmentId} IS NULL`
    ),
    check(
      'chk_enrollments_no_self_prev',
      sql`${table.previousEnrollmentId} IS NULL OR ${table.previousEnrollmentId} <> ${table.id}`
    ),
    check(
      'chk_enrollments_enrolled_at',
      sql`${table.enrollmentStatus} NOT IN ('ENROLLED', 'COMPLETED', 'FAILED') OR ${table.enrolledAt} IS NOT NULL`
    ),
    check(
      'chk_enrollments_dropped_at',
      sql`${table.enrollmentStatus} NOT IN ('DROPPED', 'REJECTED') OR ${table.droppedAt} IS NOT NULL`
    ),
    check(
      'chk_enrollments_completed_at',
      sql`${table.enrollmentStatus} NOT IN ('COMPLETED', 'FAILED') OR ${table.completedAt} IS NOT NULL`
    ),
    index('idx_enrollments_section_status').on(table.courseSectionId, table.enrollmentStatus),
    index('idx_enrollments_student_status').on(table.maSV, table.enrollmentStatus),
    index('idx_enrollments_prev').on(table.previousEnrollmentId),
    index('idx_enrollments_reg_type').on(table.registrationType),
  ]
);

// ==================== PHASE 3.4: GRADES (3NF) ====================

export const grades = pgTable(
  'grades',
  {
    id: text('id').primaryKey(),
    enrollmentId: text('enrollment_id')
      .notNull()
      .references(() => enrollments.id, { onUpdate: 'cascade', onDelete: 'restrict' }),
    diemChuyenCan: doublePrecision('diem_chuyen_can'),
    diemGiuaKy: doublePrecision('diem_giua_ky'),
    diemCuoiKy: doublePrecision('diem_cuoi_ky'),
    weightCC: doublePrecision('weight_cc').notNull().default(0.1),
    weightGK: doublePrecision('weight_gk').notNull().default(0.3),
    weightCK: doublePrecision('weight_ck').notNull().default(0.6),
    diemTongKet10: doublePrecision('diem_tong_ket_10'),
    diemThang4: doublePrecision('diem_thang_4'),
    diemChu: text('diem_chu'),
    isDatn: boolean('is_datn').notNull().default(false),
    excludeFromGpa: boolean('exclude_from_gpa').notNull().default(false),
    resultStatus: text('result_status').notNull().default('PENDING'),
    gradeStatus: text('grade_status').notNull().default('DRAFT'),
    notes: text('notes'),
    enteredBy: text('entered_by').references(() => users.id, {
      onUpdate: 'cascade',
      onDelete: 'set null',
    }),
    submittedBy: text('submitted_by').references(() => users.id, {
      onUpdate: 'cascade',
      onDelete: 'set null',
    }),
    submittedAt: text('submitted_at'),
    finalizedBy: text('finalized_by').references(() => users.id, {
      onUpdate: 'cascade',
      onDelete: 'restrict',
    }),
    finalizedAt: text('finalized_at'),
    amendmentCount: integer('amendment_count').notNull().default(0),
    lastAmendedBy: text('last_amended_by').references(() => users.id, {
      onUpdate: 'cascade',
      onDelete: 'set null',
    }),
    lastAmendedAt: text('last_amended_at'),
    lastAmendmentReason: text('last_amendment_reason'),
    createdBy: text('created_by').notNull(),
    updatedBy: text('updated_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    unique('uq_grades_enrollment_id').on(table.enrollmentId),
    check(
      'chk_grades_cc_range',
      sql`${table.diemChuyenCan} IS NULL OR (${table.diemChuyenCan} >= 0 AND ${table.diemChuyenCan} <= 10)`
    ),
    check(
      'chk_grades_gk_range',
      sql`${table.diemGiuaKy} IS NULL OR (${table.diemGiuaKy} >= 0 AND ${table.diemGiuaKy} <= 10)`
    ),
    check(
      'chk_grades_ck_range',
      sql`${table.diemCuoiKy} IS NULL OR (${table.diemCuoiKy} >= 0 AND ${table.diemCuoiKy} <= 10)`
    ),
    check(
      'chk_grades_tk10_range',
      sql`${table.diemTongKet10} IS NULL OR (${table.diemTongKet10} >= 0 AND ${table.diemTongKet10} <= 10)`
    ),
    check(
      'chk_grades_thang4_values',
      sql`${table.diemThang4} IS NULL OR ${table.diemThang4} IN (0.0, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0)`
    ),
    check(
      'chk_grades_letter_values',
      sql`${table.diemChu} IS NULL OR ${table.diemChu} IN ('A', 'B+', 'B', 'C+', 'C', 'D+', 'D', 'F')`
    ),
    check(
      'chk_grades_weights_valid',
      sql`${table.weightCC} >= 0 AND ${table.weightCC} <= 1 AND ${table.weightGK} >= 0 AND ${table.weightGK} <= 1 AND ${table.weightCK} >= 0 AND ${table.weightCK} <= 1 AND ABS((${table.weightCC} + ${table.weightGK} + ${table.weightCK}) - 1.0) < 0.0001`
    ),
    check(
      'chk_grades_status',
      sql`${table.gradeStatus} IN ('DRAFT', 'SUBMITTED', 'FINALIZED')`
    ),
    check(
      'chk_grades_result_status',
      sql`${table.resultStatus} IN ('PENDING', 'PASSED', 'FAILED')`
    ),
    check(
      'chk_grades_submitted_complete',
      sql`${table.gradeStatus} NOT IN ('SUBMITTED', 'FINALIZED') OR (${table.diemChuyenCan} IS NOT NULL AND ${table.diemGiuaKy} IS NOT NULL AND ${table.diemCuoiKy} IS NOT NULL AND ${table.diemTongKet10} IS NOT NULL AND ${table.diemThang4} IS NOT NULL AND ${table.diemChu} IS NOT NULL AND ${table.resultStatus} IN ('PASSED', 'FAILED'))`
    ),
    check(
      'chk_grades_finalized_meta',
      sql`${table.gradeStatus} <> 'FINALIZED' OR (${table.finalizedAt} IS NOT NULL AND ${table.finalizedBy} IS NOT NULL)`
    ),
    check(
      'chk_grades_amendment_meta',
      sql`${table.amendmentCount} >= 0 AND (${table.amendmentCount} = 0 OR (${table.lastAmendedAt} IS NOT NULL AND ${table.lastAmendmentReason} IS NOT NULL))`
    ),
    index('idx_grades_status').on(table.gradeStatus),
    index('idx_grades_result_status').on(table.resultStatus),
    index('idx_grades_finalized_at').on(table.finalizedAt),
    index('idx_grades_gpa_eligible')
      .on(table.enrollmentId)
      .where(sql`${table.gradeStatus} = 'FINALIZED' AND ${table.excludeFromGpa} = false`),
  ]
);

// ==================== PHASE 3.5: ATTENDANCE (3NF) ====================

export const attendanceSessions = pgTable(
  'attendance_sessions',
  {
    id: text('id').primaryKey(),
    courseSectionId: text('course_section_id')
      .notNull()
      .references(() => courseSections.id, { onUpdate: 'cascade', onDelete: 'restrict' }),
    sessionDate: text('session_date').notNull(),
    sessionNumber: integer('session_number').notNull().default(1),
    periodsCount: integer('periods_count').notNull().default(3),
    topic: text('topic'),
    room: text('room'),
    sessionStatus: text('session_status').notNull().default('OPEN'),
    takenBy: text('taken_by').references(() => users.id, {
      onUpdate: 'cascade',
      onDelete: 'set null',
    }),
    lockedBy: text('locked_by').references(() => users.id, {
      onUpdate: 'cascade',
      onDelete: 'restrict',
    }),
    lockedAt: text('locked_at'),
    cancelledBy: text('cancelled_by').references(() => users.id, {
      onUpdate: 'cascade',
      onDelete: 'set null',
    }),
    cancelledAt: text('cancelled_at'),
    cancelReason: text('cancel_reason'),
    reopenCount: integer('reopen_count').notNull().default(0),
    lastReopenedBy: text('last_reopened_by').references(() => users.id, {
      onUpdate: 'cascade',
      onDelete: 'set null',
    }),
    lastReopenedAt: text('last_reopened_at'),
    lastReopenReason: text('last_reopen_reason'),
    notes: text('notes'),
    createdBy: text('created_by').notNull(),
    updatedBy: text('updated_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    check('chk_att_sessions_date_format', sql`${table.sessionDate} ~ '^\\d{4}-\\d{2}-\\d{2}$'`),
    check(
      'chk_att_sessions_number_range',
      sql`${table.sessionNumber} >= 1 AND ${table.sessionNumber} <= 10`
    ),
    check(
      'chk_att_sessions_periods_range',
      sql`${table.periodsCount} >= 1 AND ${table.periodsCount} <= 15`
    ),
    check(
      'chk_att_sessions_status',
      sql`${table.sessionStatus} IN ('OPEN', 'LOCKED', 'CANCELLED')`
    ),
    check(
      'chk_att_sessions_locked_meta',
      sql`(${table.sessionStatus} = 'LOCKED' AND ${table.lockedBy} IS NOT NULL AND ${table.lockedAt} IS NOT NULL) OR (${table.sessionStatus} <> 'LOCKED' AND ${table.lockedBy} IS NULL AND ${table.lockedAt} IS NULL)`
    ),
    check(
      'chk_att_sessions_cancelled_meta',
      sql`(${table.sessionStatus} = 'CANCELLED' AND ${table.cancelledAt} IS NOT NULL AND ${table.cancelReason} IS NOT NULL AND LENGTH(BTRIM(${table.cancelReason})) >= 3) OR (${table.sessionStatus} <> 'CANCELLED' AND ${table.cancelledAt} IS NULL AND ${table.cancelledBy} IS NULL AND ${table.cancelReason} IS NULL)`
    ),
    check(
      'chk_att_sessions_reopen_meta',
      sql`${table.reopenCount} >= 0 AND (${table.reopenCount} = 0 OR (${table.lastReopenedAt} IS NOT NULL AND ${table.lastReopenReason} IS NOT NULL AND LENGTH(BTRIM(${table.lastReopenReason})) >= 3))`
    ),
    uniqueIndex('uq_att_sessions_active_slot')
      .on(table.courseSectionId, table.sessionDate, table.sessionNumber)
      .where(sql`${table.sessionStatus} <> 'CANCELLED'`),
    index('idx_att_sessions_section_date').on(table.courseSectionId, table.sessionDate),
    index('idx_att_sessions_status').on(table.sessionStatus),
    index('idx_att_sessions_date').on(table.sessionDate),
  ]
);

export const attendanceRecords = pgTable(
  'attendance_records',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => attendanceSessions.id, { onUpdate: 'cascade', onDelete: 'restrict' }),
    enrollmentId: text('enrollment_id')
      .notNull()
      .references(() => enrollments.id, { onUpdate: 'cascade', onDelete: 'restrict' }),
    attendanceStatus: text('attendance_status').notNull(),
    missedPeriods: integer('missed_periods').notNull().default(0),
    lateMinutes: integer('late_minutes').notNull().default(0),
    excuseReason: text('excuse_reason'),
    notes: text('notes'),
    markedBy: text('marked_by').references(() => users.id, {
      onUpdate: 'cascade',
      onDelete: 'set null',
    }),
    markedAt: text('marked_at').notNull(),
    createdBy: text('created_by').notNull(),
    updatedBy: text('updated_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    unique('uq_att_records_session_enrollment').on(table.sessionId, table.enrollmentId),
    check(
      'chk_att_records_status',
      sql`${table.attendanceStatus} IN ('PRESENT', 'ABSENT', 'EXCUSED', 'LATE')`
    ),
    check(
      'chk_att_records_missed_range',
      sql`${table.missedPeriods} >= 0 AND ${table.missedPeriods} <= 15`
    ),
    check(
      'chk_att_records_late_range',
      sql`${table.lateMinutes} >= 0 AND ${table.lateMinutes} <= 300`
    ),
    check(
      'chk_att_records_status_metrics',
      sql`(${table.attendanceStatus} = 'PRESENT' AND ${table.missedPeriods} = 0 AND ${table.lateMinutes} = 0) OR (${table.attendanceStatus} = 'ABSENT' AND ${table.missedPeriods} >= 1 AND ${table.lateMinutes} = 0) OR (${table.attendanceStatus} = 'EXCUSED' AND ${table.missedPeriods} >= 1 AND ${table.lateMinutes} = 0) OR (${table.attendanceStatus} = 'LATE' AND ${table.lateMinutes} >= 1)`
    ),
    check(
      'chk_att_records_excuse_required',
      sql`${table.attendanceStatus} <> 'EXCUSED' OR (${table.excuseReason} IS NOT NULL AND LENGTH(BTRIM(${table.excuseReason})) >= 3)`
    ),
    index('idx_att_records_enrollment').on(table.enrollmentId),
    index('idx_att_records_session_status').on(table.sessionId, table.attendanceStatus),
    index('idx_att_records_status').on(table.attendanceStatus),
  ]
);






