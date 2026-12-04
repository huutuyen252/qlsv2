import { sql } from 'drizzle-orm';
import { pgTable, text, integer, doublePrecision, boolean, jsonb, timestamp, index, uniqueIndex, AnyPgColumn } from 'drizzle-orm/pg-core';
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

// ==================== PHASE 3 RECONCILED CLOUD SQL TABLES ====================

export const systemConfig = pgTable('system_config', {
  configKey: text('config_key').primaryKey(),
  configJson: jsonb('config_json').notNull().default({}),
  version: integer('version').notNull().default(1),
  updatedBy: text('updated_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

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
    lopId: text('lop_id').references(() => lop.lopID, { onUpdate: 'cascade', onDelete: 'set null' }),
    lecturerId: text('lecturer_id').references(() => users.id, { onUpdate: 'cascade', onDelete: 'restrict' }),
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
  (t) => [
    index('idx_course_sections_hoc_ky').on(t.hocKyId),
    index('idx_course_sections_lecturer').on(t.lecturerId),
    index('idx_course_sections_lop').on(t.lopId),
    index('idx_course_sections_ma_mh').on(t.maMH),
    index('idx_course_sections_status').on(t.status),
    index('idx_course_sections_type').on(t.sectionType),
    uniqueIndex('uq_course_sections_hocky_code').on(t.hocKyId, t.sectionCode),
  ],
);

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
    previousEnrollmentId: text('previous_enrollment_id').references((): AnyPgColumn => enrollments.id, {
      onUpdate: 'cascade',
      onDelete: 'set null',
    }),
    registrationSource: text('registration_source').notNull().default('ADMIN_ASSIGN'),
    registrationDate: text('registration_date').notNull(),
    enrolledAt: text('enrolled_at'),
    enrolledBy: text('enrolled_by').references(() => users.id, { onUpdate: 'cascade', onDelete: 'set null' }),
    droppedAt: text('dropped_at'),
    droppedBy: text('dropped_by').references(() => users.id, { onUpdate: 'cascade', onDelete: 'set null' }),
    dropReason: text('drop_reason'),
    completedAt: text('completed_at'),
    notes: text('notes'),
    createdBy: text('created_by').notNull(),
    updatedBy: text('updated_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    index('idx_enrollments_prev').on(t.previousEnrollmentId),
    index('idx_enrollments_reg_type').on(t.registrationType),
    index('idx_enrollments_section_status').on(t.courseSectionId, t.enrollmentStatus),
    index('idx_enrollments_student_status').on(t.maSV, t.enrollmentStatus),
    uniqueIndex('uq_enrollments_active_section_student')
      .on(t.courseSectionId, t.maSV)
      .where(sql`${t.enrollmentStatus} <> ALL (ARRAY['DROPPED'::text, 'REJECTED'::text])`),
  ],
);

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
    weightCc: doublePrecision('weight_cc').notNull().default(0.1),
    weightGk: doublePrecision('weight_gk').notNull().default(0.3),
    weightCk: doublePrecision('weight_ck').notNull().default(0.6),
    diemTongKet10: doublePrecision('diem_tong_ket_10'),
    diemThang4: doublePrecision('diem_thang_4'),
    diemChu: text('diem_chu'),
    isDatn: boolean('is_datn').notNull().default(false),
    excludeFromGpa: boolean('exclude_from_gpa').notNull().default(false),
    resultStatus: text('result_status').notNull().default('PENDING'),
    gradeStatus: text('grade_status').notNull().default('DRAFT'),
    notes: text('notes'),
    enteredBy: text('entered_by').references(() => users.id, { onUpdate: 'cascade', onDelete: 'set null' }),
    submittedBy: text('submitted_by').references(() => users.id, { onUpdate: 'cascade', onDelete: 'set null' }),
    submittedAt: text('submitted_at'),
    finalizedBy: text('finalized_by').references(() => users.id, { onUpdate: 'cascade', onDelete: 'restrict' }),
    finalizedAt: text('finalized_at'),
    amendmentCount: integer('amendment_count').notNull().default(0),
    lastAmendedBy: text('last_amended_by').references(() => users.id, { onUpdate: 'cascade', onDelete: 'set null' }),
    lastAmendedAt: text('last_amended_at'),
    lastAmendmentReason: text('last_amendment_reason'),
    createdBy: text('created_by').notNull(),
    updatedBy: text('updated_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    index('idx_grades_finalized_at').on(t.finalizedAt),
    index('idx_grades_gpa_eligible')
      .on(t.enrollmentId)
      .where(sql`(${t.gradeStatus} = 'FINALIZED'::text) AND (${t.excludeFromGpa} = false)`),
    index('idx_grades_result_status').on(t.resultStatus),
    index('idx_grades_status').on(t.gradeStatus),
    uniqueIndex('uq_grades_enrollment_id').on(t.enrollmentId),
  ],
);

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
    takenBy: text('taken_by').references(() => users.id, { onUpdate: 'cascade', onDelete: 'set null' }),
    lockedBy: text('locked_by').references(() => users.id, { onUpdate: 'cascade', onDelete: 'restrict' }),
    lockedAt: text('locked_at'),
    cancelledBy: text('cancelled_by').references(() => users.id, { onUpdate: 'cascade', onDelete: 'set null' }),
    cancelledAt: text('cancelled_at'),
    cancelReason: text('cancel_reason'),
    reopenCount: integer('reopen_count').notNull().default(0),
    lastReopenedBy: text('last_reopened_by').references(() => users.id, { onUpdate: 'cascade', onDelete: 'set null' }),
    lastReopenedAt: text('last_reopened_at'),
    lastReopenReason: text('last_reopen_reason'),
    notes: text('notes'),
    createdBy: text('created_by').notNull(),
    updatedBy: text('updated_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    index('idx_att_sessions_date').on(t.sessionDate),
    index('idx_att_sessions_section_date').on(t.courseSectionId, t.sessionDate),
    index('idx_att_sessions_status').on(t.sessionStatus),
    uniqueIndex('uq_att_sessions_active_slot')
      .on(t.courseSectionId, t.sessionDate, t.sessionNumber)
      .where(sql`${t.sessionStatus} <> 'CANCELLED'::text`),
  ],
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
    markedBy: text('marked_by').references(() => users.id, { onUpdate: 'cascade', onDelete: 'set null' }),
    markedAt: text('marked_at').notNull(),
    createdBy: text('created_by').notNull(),
    updatedBy: text('updated_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    index('idx_att_records_enrollment').on(t.enrollmentId),
    index('idx_att_records_session_status').on(t.sessionId, t.attendanceStatus),
    index('idx_att_records_status').on(t.attendanceStatus),
    uniqueIndex('uq_att_records_session_enrollment').on(t.sessionId, t.enrollmentId),
  ],
);

export const academicInterventions = pgTable(
  'academic_interventions',
  {
    id: text('id').primaryKey(),
    interventionCode: text('intervention_code').notNull().unique(),
    maSV: text('ma_sv').notNull(),
    hoTen: text('ho_ten').notNull(),
    lop: text('lop').notNull().default(''),
    khoa: text('khoa').notNull().default(''),
    facultyKey: text('faculty_key').notNull().default(''),
    nganh: text('nganh').notNull().default(''),
    riskAssessmentRef: text('risk_assessment_ref').notNull(),
    evaluationFingerprint: text('evaluation_fingerprint').notNull(),
    policyVersion: integer('policy_version').notNull(),
    policyHash: text('policy_hash').notNull(),
    riskTierSnapshot: text('risk_tier_snapshot').notNull(),
    riskScoreSnapshot: doublePrecision('risk_score_snapshot').notNull(),
    triggeredRulesJson: jsonb('triggered_rules_json').notNull().default([]),
    evidenceSnapshotJson: jsonb('evidence_snapshot_json').notNull().default([]),
    hocKyId: text('hoc_ky_id'),
    namHocId: text('nam_hoc_id'),
    courseSectionId: text('course_section_id'),
    sectionCode: text('section_code'),
    interventionType: text('intervention_type').notNull(),
    status: text('status').notNull(),
    summary: text('summary').notNull(),
    actionPlan: text('action_plan').notNull().default(''),
    assignedLecturerId: text('assigned_lecturer_id'),
    assignedLecturerName: text('assigned_lecturer_name'),
    assignedAdvisorId: text('assigned_advisor_id'),
    assignedAdvisorName: text('assigned_advisor_name'),
    escalatedToFaculty: boolean('escalated_to_faculty').notNull().default(false),
    escalatedAt: timestamp('escalated_at', { withTimezone: true }),
    escalatedBy: text('escalated_by'),
    escalationReason: text('escalation_reason'),
    outcomeStatus: text('outcome_status').notNull().default('PENDING'),
    outcomeSummary: text('outcome_summary').notNull().default(''),
    assessmentNature: text('assessment_nature').notNull().default('OBSERVED_FACTS_ONLY'),
    advisoryOnly: boolean('advisory_only').notNull().default(true),
    isDisciplinaryAction: boolean('is_disciplinary_action').notNull().default(false),
    humanInTheLoop: boolean('human_in_the_loop').notNull().default(true),
    createdBy: text('created_by').notNull(),
    createdByName: text('created_by_name').notNull(),
    createdByRole: text('created_by_role').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
  },
  (t) => [
    index('idx_interventions_advisor').on(t.assignedAdvisorId),
    index('idx_interventions_created_at').on(t.createdAt),
    index('idx_interventions_faculty_key').on(t.facultyKey),
    index('idx_interventions_faculty_status_updated').on(t.facultyKey, t.status, t.updatedAt),
    index('idx_interventions_fingerprint').on(t.evaluationFingerprint),
    index('idx_interventions_lecturer').on(t.assignedLecturerId),
    index('idx_interventions_ma_sv').on(t.maSV),
    index('idx_interventions_status').on(t.status),
  ],
);

export const academicInterventionNotes = pgTable(
  'academic_intervention_notes',
  {
    id: text('id').primaryKey(),
    interventionId: text('intervention_id')
      .notNull()
      .references(() => academicInterventions.id, { onDelete: 'cascade' }),
    authorId: text('author_id').notNull(),
    authorUsername: text('author_username').notNull(),
    authorName: text('author_name').notNull(),
    authorRole: text('author_role').notNull(),
    noteType: text('note_type').notNull(),
    content: text('content').notNull(),
    visibleToStudent: boolean('visible_to_student').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_intervention_notes_parent').on(t.interventionId, t.createdAt)],
);

export const academicInterventionAuditLogs = pgTable(
  'academic_intervention_audit_logs',
  {
    id: text('id').primaryKey(),
    interventionId: text('intervention_id')
      .notNull()
      .references(() => academicInterventions.id, { onDelete: 'cascade' }),
    action: text('action').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    actorId: text('actor_id').notNull(),
    actorUsername: text('actor_username').notNull(),
    actorName: text('actor_name').notNull(),
    actorRole: text('actor_role').notNull(),
    reason: text('reason').notNull(),
    evaluationFingerprint: text('evaluation_fingerprint').notNull(),
    metadataJson: jsonb('metadata_json').notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_intervention_audit_parent').on(t.interventionId, t.createdAt)],
);

export const academicCommunications = pgTable(
  'academic_communications',
  {
    notificationId: text('notification_id').primaryKey(),
    notificationCode: text('notification_code').notNull().unique(),
    linkedRiskAssessmentId: text('linked_risk_assessment_id').notNull(),
    linkedInterventionId: text('linked_intervention_id'),
    linkedInterventionCode: text('linked_intervention_code'),
    evaluationFingerprint: text('evaluation_fingerprint').notNull(),
    policyVersion: integer('policy_version').notNull(),
    policyHash: text('policy_hash').notNull(),
    maSV: text('ma_sv').notNull(),
    hoTen: text('ho_ten').notNull(),
    lop: text('lop').notNull().default(''),
    khoa: text('khoa').notNull().default(''),
    facultyKey: text('faculty_key').notNull().default(''),
    riskTierSnapshot: text('risk_tier_snapshot').notNull(),
    riskScoreSnapshot: doublePrecision('risk_score_snapshot').notNull(),
    triggeredRulesJson: jsonb('triggered_rules_json').notNull().default([]),
    evidenceSnapshotJson: jsonb('evidence_snapshot_json').notNull().default([]),
    communicationType: text('communication_type').notNull(),
    objective: text('objective').notNull(),
    channelsJson: jsonb('channels_json').notNull().default(['IN_APP']),
    channelDispatchesJson: jsonb('channel_dispatches_json').notNull().default([]),
    recipientUserId: text('recipient_user_id'),
    recipientUsername: text('recipient_username'),
    recipientName: text('recipient_name').notNull(),
    recipientRole: text('recipient_role').notNull(),
    subject: text('subject').notNull(),
    messageBody: text('message_body').notNull(),
    hocKyId: text('hoc_ky_id'),
    namHocId: text('nam_hoc_id'),
    deliveryStatus: text('delivery_status').notNull(),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    viewedAt: timestamp('viewed_at', { withTimezone: true }),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    acknowledgmentNote: text('acknowledgment_note'),
    followUpReason: text('follow_up_reason'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedBy: text('closed_by'),
    assessmentNature: text('assessment_nature').notNull().default('OBSERVED_FACTS_ONLY'),
    advisoryOnly: boolean('advisory_only').notNull().default(true),
    humanInTheLoop: boolean('human_in_the_loop').notNull().default(true),
    isDisciplinaryMessage: boolean('is_disciplinary_message').notNull().default(false),
    createdBy: text('created_by').notNull(),
    createdByUsername: text('created_by_username').notNull(),
    createdByName: text('created_by_name').notNull(),
    createdByRole: text('created_by_role').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_comm_created_at').on(t.createdAt),
    index('idx_comm_delivery_status').on(t.deliveryStatus),
    index('idx_comm_faculty_key').on(t.facultyKey),
    index('idx_comm_faculty_status_created').on(t.facultyKey, t.deliveryStatus, t.createdAt),
    index('idx_comm_fingerprint').on(t.evaluationFingerprint),
    index('idx_comm_intervention').on(t.linkedInterventionId),
    index('idx_comm_ma_sv').on(t.maSV),
    index('idx_comm_recipient_user').on(t.recipientUserId),
    index('idx_comm_type').on(t.communicationType),
  ],
);

export const academicCommunicationAuditLogs = pgTable(
  'academic_communication_audit_logs',
  {
    id: text('id').primaryKey(),
    notificationId: text('notification_id')
      .notNull()
      .references(() => academicCommunications.notificationId, { onDelete: 'restrict' }),
    action: text('action').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status').notNull(),
    actorId: text('actor_id').notNull(),
    actorUsername: text('actor_username').notNull(),
    actorName: text('actor_name').notNull(),
    actorRole: text('actor_role').notNull(),
    reason: text('reason').notNull(),
    evaluationFingerprint: text('evaluation_fingerprint').notNull(),
    metadataJson: jsonb('metadata_json').notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_comm_audit_notification').on(t.notificationId, t.createdAt)],
);




