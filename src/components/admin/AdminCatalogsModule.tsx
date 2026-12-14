import React, { useEffect, useMemo, useState } from 'react';
import { exportSheetsToXlsx, readSpreadsheetToJson } from '../../utils/spreadsheetUtils';
import {
  AdministrativeUnit,
  AdministrativeUnitHistory,
  EthnicityCatalog,
  FacultyCatalogItem,
  ReligionCatalog,
} from '../../types';
import { apiService } from '../../services/apiService';
import { profileService } from '../../services/profileService';
import { UnifiedFacultyManagerModal } from '../subjects/UnifiedFacultyManagerModal';
import { parseDvhcBytes, parseDvhcSheetRows } from '../../utils/dvhcParser';
import { parseEthnicityBytes, parseEthnicitySheetRows } from '../../utils/ethnicityParser';
import { parseReligionBytes, parseReligionSheetRows } from '../../utils/religionParser';
import {
  ConfirmDialog,
  EmptyState,
  ErrorBanner,
  LoadingState,
  PageHeader,
  PaginationBar,
  StatusBadge,
} from '../common';
import { Building2, Download, Layers, Plus, RefreshCw, Search, Trash2, Upload } from 'lucide-react';

interface AdminCatalogsModuleProps {
  showToast?: (msg: string) => void;
  faculties?: FacultyCatalogItem[];
  onRefreshAllData?: () => Promise<void> | void;
}

type CatalogTab = 'ADMIN_UNITS' | 'ETHNICITY_RELIGION';

export const AdminCatalogsModule: React.FC<AdminCatalogsModuleProps> = ({
  showToast,
  faculties: facultiesProp,
  onRefreshAllData,
}) => {
  const [activeTab, setActiveTab] = useState<CatalogTab>('ADMIN_UNITS');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [localFaculties, setLocalFaculties] = useState<FacultyCatalogItem[]>([]);
  const [isFacultyModalOpen, setIsFacultyModalOpen] = useState(false);

  const [units, setUnits] = useState<AdministrativeUnit[]>([]);
  const [unitHistory, setUnitHistory] = useState<AdministrativeUnitHistory[]>([]);
  const [ethnicities, setEthnicities] = useState<EthnicityCatalog[]>([]);
  const [religions, setReligions] = useState<ReligionCatalog[]>([]);

  const effectiveFaculties = facultiesProp && facultiesProp.length > 0 ? facultiesProp : localFaculties;

  // Unit form
  const [unitForm, setUnitForm] = useState({
    officialCode: '',
    unitLevel: 'PROVINCE' as 'PROVINCE' | 'COMMUNE',
    name: '',
    unitType: 'Tỉnh',
    parentId: '',
    effectiveFrom: new Date().toISOString().split('T')[0],
  });
  const [mergeState, setMergeState] = useState<{
    source: AdministrativeUnit;
    targetUnitId: string;
    resolutionNo: string;
    effectiveDate: string;
    notes: string;
  } | null>(null);

  // Simple catalog forms
  const [ethForm, setEthForm] = useState({ officialCode: '', name: '' });
  const [relForm, setRelForm] = useState({ officialCode: '', name: '' });

  const [deleteTarget, setDeleteTarget] = useState<{
    kind: 'UNIT' | 'ETH' | 'REL';
    id: string;
    label: string;
  } | null>(null);

  const [unitSearch, setUnitSearch] = useState('');
  const [unitLevelFilter, setUnitLevelFilter] = useState<'ALL' | 'PROVINCE' | 'COMMUNE'>('ALL');
  const [unitParentFilter, setUnitParentFilter] = useState('');
  const [unitPage, setUnitPage] = useState(1);
  const [reloadingStandard, setReloadingStandard] = useState(false);
  const [reloadingEthnicities, setReloadingEthnicities] = useState(false);
  const [reloadingReligions, setReloadingReligions] = useState(false);
  const UNIT_PAGE_SIZE = 50;

  const loadAll = async () => {
    setLoading(true);
    setError(null);
    const [uRes, catRes, facRes] = await Promise.all([
      profileService.getAdminUnits(),
      profileService.getCatalogs(),
      apiService.getFaculties(),
    ]);
    if (uRes.success && uRes.data) {
      setUnits(uRes.data.units);
      setUnitHistory(uRes.data.history);
    }
    if (catRes.success && catRes.data) {
      setEthnicities(catRes.data.ethnicities);
      setReligions(catRes.data.religions);
    }
    if (facRes.success && Array.isArray(facRes.data)) {
      setLocalFaculties(facRes.data);
    }
    setLoading(false);
  };

  useEffect(() => {
    loadAll();
  }, []);

  const provinces = useMemo(
    () =>
      units
        .filter((u) => u.unitLevel === 'PROVINCE')
        .sort((a, b) => a.officialCode.localeCompare(b.officialCode, undefined, { numeric: true })),
    [units]
  );

  const provinceMap = useMemo(() => new Map(provinces.map((p) => [p.id, p])), [provinces]);

  const communeCount = useMemo(
    () => units.filter((u) => u.unitLevel === 'COMMUNE').length,
    [units]
  );

  const filteredUnits = useMemo(() => {
    const norm = (s: string) =>
      s
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[đĐ]/g, 'd')
        .replace(/[’‘`´ʼ']/g, "'")
        .toLowerCase()
        .trim();
    const q = unitSearch.trim();
    const qNorm = norm(q);
    const qLoose = qNorm.replace(/'/g, '');
    return units.filter((u) => {
      if (unitLevelFilter !== 'ALL' && u.unitLevel !== unitLevelFilter) return false;
      if (unitParentFilter && u.parentId !== unitParentFilter && u.id !== unitParentFilter) return false;
      if (q) {
        const rawHay = `${u.officialCode} ${u.parentId || ''} ${u.name} ${u.fullName || ''} ${u.shortName || ''}`;
        const hayNorm = norm(rawHay);
        if (!hayNorm.includes(qNorm) && !(qLoose && hayNorm.replace(/'/g, '').includes(qLoose))) {
          return false;
        }
      }
      return true;
    });
  }, [units, unitLevelFilter, unitParentFilter, unitSearch]);

  const unitTotalPages = Math.max(1, Math.ceil(filteredUnits.length / UNIT_PAGE_SIZE));
  const pagedUnits = useMemo(() => {
    const safePage = Math.min(unitPage, unitTotalPages);
    const start = (safePage - 1) * UNIT_PAGE_SIZE;
    return filteredUnits.slice(start, start + UNIT_PAGE_SIZE);
  }, [filteredUnits, unitPage, unitTotalPages]);

  const handleReloadStandardDvhc = async () => {
    setError(null);
    setReloadingStandard(true);
    try {
      const res = await profileService.reloadStandardAdminUnits();
      if (!res.success || !res.data) {
        setError(res.message || 'Không thể đồng bộ danh mục ĐVHC từ file chuẩn.');
      } else {
        showToast?.(
          `Đã đồng bộ ${res.data.loaded} ĐVHC chuẩn (${res.data.provinces} Tỉnh/TP, ${res.data.communes} Xã/Phường/Đặc khu).`
        );
        await loadAll();
      }
    } finally {
      setReloadingStandard(false);
    }
  };

  const handleReloadStandardEthnicities = async () => {
    setError(null);
    setReloadingEthnicities(true);
    try {
      const res = await profileService.reloadStandardEthnicities();
      if (!res.success || !res.data) {
        setError(res.message || 'Không thể đồng bộ danh mục dân tộc từ file chuẩn.');
      } else {
        showToast?.(`Đã đồng bộ ${res.data.loaded} dân tộc chuẩn từ file CSV gốc.`);
        await loadAll();
      }
    } finally {
      setReloadingEthnicities(false);
    }
  };

  const handleReloadStandardReligions = async () => {
    setError(null);
    setReloadingReligions(true);
    try {
      const res = await profileService.reloadStandardReligions();
      if (!res.success || !res.data) {
        setError(res.message || 'Không thể đồng bộ danh mục tôn giáo từ file chuẩn.');
      } else {
        showToast?.(`Đã đồng bộ ${res.data.loaded} tôn giáo chuẩn từ file CSV gốc.`);
        await loadAll();
      }
    } finally {
      setReloadingReligions(false);
    }
  };

  const handleSaveUnit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const res = await profileService.saveAdminUnit({
      ...unitForm,
      parentId: unitForm.unitLevel === 'COMMUNE' ? unitForm.parentId : null,
    });
    if (!res.success) {
      setError(res.message || 'Không thể lưu đơn vị hành chính.');
      return;
    }
    setUnitForm({ ...unitForm, officialCode: '', name: '' });
    showToast?.('Đã lưu đơn vị hành chính 2 cấp.');
    await loadAll();
  };

  const handleDownloadAdminUnitsTemplate = () => {
    const templateRows = [
      {
        'Mã': '',
        ParentID: '',
        Name: '',
        FullName: '',
        ShortName: '',
        Level: '',
      },
    ];
    const guideRows = [
      {
        'Cột dữ liệu': 'Mã',
        'Bắt buộc': 'Có (Khóa chính)',
        'Quy tắc định dạng': 'Định dạng Text (@) để giữ nguyên chính xác mã theo file chuẩn (VD: 1, 4, 8, 100004, 79, 7926734). Không tự thêm/bớt số 0 hay thay đổi mã.',
      },
      {
        'Cột dữ liệu': 'ParentID',
        'Bắt buộc': 'Có nếu Level = 2',
        'Quy tắc định dạng': 'Để trống nếu Level = 1 (Tỉnh/TP). Nhập đúng Mã của Tỉnh/TP trực thuộc nếu Level = 2 (định dạng Text).',
      },
      {
        'Cột dữ liệu': 'Name',
        'Bắt buộc': 'Có',
        'Quy tắc định dạng': 'Tên đơn vị hành chính theo file chuẩn (không tự sửa hoặc suy luận).',
      },
      {
        'Cột dữ liệu': 'FullName',
        'Bắt buộc': 'Tùy chọn',
        'Quy tắc định dạng': 'Tên đầy đủ phân cấp (VD: Tên Xã/Tên Tỉnh).',
      },
      {
        'Cột dữ liệu': 'ShortName',
        'Bắt buộc': 'Tùy chọn',
        'Quy tắc định dạng': 'Tên rút gọn từ file chuẩn.',
      },
      {
        'Cột dữ liệu': 'Level',
        'Bắt buộc': 'Có',
        'Quy tắc định dạng': 'Chỉ nhập 1 (Tỉnh/Thành phố) hoặc 2 (Xã/Phường/Đặc khu).',
      },
    ];

    void exportSheetsToXlsx(
      [
        { name: 'DVHC', rows: templateRows },
        { name: 'HuongDan', rows: guideRows },
      ],
      'Mau_Import_DVHC_Chuan_6_Cot.xlsx'
    );
    showToast?.('Đã tải file Excel mẫu ĐVHC chuẩn 6 cột.');
  };

  const handleDownloadSimpleTemplate = (kind: 'ETH' | 'REL') => {
    const isEth = kind === 'ETH';
    const sheetName = isEth ? 'DanToc' : 'TonGiao';
    const fileName = isEth ? 'Mau_Import_Dan_Toc.xlsx' : 'Mau_Import_Ton_Giao.xlsx';

    const templateRows = isEth
      ? [{ ID: '', Name: '', TT: '' }]
      : [{ 'Mã': '', 'Tên tôn giáo': '' }];
    const guideRows = isEth
      ? [
          {
            'Cột dữ liệu': 'ID',
            'Bắt buộc': 'Có (Khóa định danh)',
            'Quy tắc định dạng': 'Định dạng Text (@) để giữ nguyên số 0 ở đầu (VD: 00, 01, 02... 56).',
          },
          {
            'Cột dữ liệu': 'Name',
            'Bắt buộc': 'Có',
            'Quy tắc định dạng': 'Tên hiển thị dân tộc nguyên văn theo file chuẩn.',
          },
          {
            'Cột dữ liệu': 'TT',
            'Bắt buộc': 'Có',
            'Quy tắc định dạng': 'Số nguyên dương quy định thứ tự hiển thị (1, 2, 3... 57).',
          },
        ]
      : [
          {
            'Cột dữ liệu': 'Mã',
            'Bắt buộc': 'Có (Khóa định danh)',
            'Quy tắc định dạng': 'Định dạng Text (@) để giữ nguyên chính xác mã theo file chuẩn (VD: 1, 2, ... 16).',
          },
          {
            'Cột dữ liệu': 'Tên tôn giáo',
            'Bắt buộc': 'Có',
            'Quy tắc định dạng': 'Tên hiển thị tôn giáo nguyên văn theo file chuẩn.',
          },
        ];

    void exportSheetsToXlsx(
      [
        { name: sheetName, rows: templateRows },
        { name: 'HuongDan', rows: guideRows },
      ],
      fileName
    );
    showToast?.(`Đã tải file Excel mẫu ${isEth ? 'Dân tộc' : 'Tôn giáo'}.`);
  };

  const handleImportAdminUnitsExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const buf = await file.arrayBuffer();
      const isCsv = file.name.toLowerCase().endsWith('.csv');

      const parsed = isCsv
        ? parseDvhcBytes(new Uint8Array(buf))
        : parseDvhcSheetRows(await readSpreadsheetToJson(buf, { raw: false, defval: '' }));

      if (parsed.records.length === 0) {
        const firstErr = parsed.errors[0]?.message || 'File không có dòng dữ liệu hợp lệ nào.';
        setError(firstErr);
        return;
      }

      const payloadRows = parsed.records.map((rec) => ({
        id: rec.id,
        officialCode: rec.officialCode,
        unitLevel: rec.unitLevel,
        levelCode: rec.levelCode,
        name: rec.name,
        fullName: rec.fullName,
        shortName: rec.shortName,
        unitType: rec.unitType,
        parentId: rec.parentId,
        effectiveFrom: rec.effectiveFrom,
      }));

      const res = await profileService.importAdminUnits(payloadRows);
      if (!res.success || !res.data) {
        setError(res.message || 'Import thất bại.');
      } else {
        const totalErrors = parsed.errors.length + res.data.errors.length;
        showToast?.(
          `Import ${res.data.imported} đơn vị hành chính (${parsed.stats.provinces} Tỉnh/TP, ${parsed.stats.communes} Xã/Phường/Đặc khu; lỗi: ${totalErrors}).`
        );
        if (totalErrors > 0) {
          const sampleErr = parsed.errors[0] || res.data.errors[0];
          setError(`Có ${totalErrors} dòng lỗi. Ví dụ dòng ${sampleErr.row}: ${sampleErr.message}`);
        }
        await loadAll();
      }
    } catch (err: any) {
      setError(err?.message || 'Không thể đọc file ĐVHC.');
    } finally {
      e.target.value = '';
    }
  };

  const handleMergeUnit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mergeState) return;
    setError(null);
    const res = await profileService.mergeAdminUnit(mergeState.source.id, {
      targetUnitId: mergeState.targetUnitId,
      resolutionNo: mergeState.resolutionNo,
      effectiveDate: mergeState.effectiveDate,
      notes: mergeState.notes,
    });
    if (!res.success) {
      setError(res.message || 'Không thể thực hiện sáp nhập.');
      return;
    }
    setMergeState(null);
    showToast?.('Đã ghi nhận sáp nhập và lưu lịch sử địa giới.');
    await loadAll();
  };

  const handleImportSimpleExcel = async (
    e: React.ChangeEvent<HTMLInputElement>,
    kind: 'ETH' | 'REL'
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const buf = await file.arrayBuffer();

      if (kind === 'ETH') {
        const isCsv = file.name.toLowerCase().endsWith('.csv');
        const parsed = isCsv
          ? parseEthnicityBytes(new Uint8Array(buf))
          : parseEthnicitySheetRows(await readSpreadsheetToJson(buf, { raw: false, defval: '' }));

        if (parsed.records.length === 0) {
          setError(parsed.errors[0]?.message || 'File danh mục dân tộc không có dòng dữ liệu hợp lệ.');
          return;
        }
        const res = await profileService.importEthnicities(
          parsed.records.map((rec) => ({
            id: rec.id,
            officialCode: rec.officialCode,
            name: rec.name,
            sortOrder: rec.sortOrder,
          }))
        );
        if (!res.success) {
          setError(res.message || 'Import danh mục Dân tộc thất bại.');
        } else {
          showToast?.(`Import ${parsed.records.length} dân tộc thành công (lỗi: ${parsed.errors.length}).`);
          if (parsed.errors.length > 0) {
            setError(`Có ${parsed.errors.length} dòng lỗi. Ví dụ dòng ${parsed.errors[0].row}: ${parsed.errors[0].message}`);
          }
          await loadAll();
        }
        return;
      }

      const isCsv = file.name.toLowerCase().endsWith('.csv');
      const parsed = isCsv
        ? parseReligionBytes(new Uint8Array(buf))
        : parseReligionSheetRows(await readSpreadsheetToJson(buf, { raw: false, defval: '' }));

      if (parsed.records.length === 0) {
        setError(parsed.errors[0]?.message || 'File danh mục tôn giáo không có dòng dữ liệu hợp lệ.');
        return;
      }

      const res = await profileService.importReligions(
        parsed.records.map((rec) => ({
          id: rec.id,
          officialCode: rec.officialCode,
          name: rec.name,
          sortOrder: rec.sortOrder,
        }))
      );
      if (!res.success) {
        setError(res.message || 'Import danh mục Tôn giáo thất bại.');
      } else {
        showToast?.(`Import ${parsed.records.length} tôn giáo thành công (lỗi: ${parsed.errors.length}).`);
        if (parsed.errors.length > 0) {
          setError(`Có ${parsed.errors.length} dòng lỗi. Ví dụ dòng ${parsed.errors[0].row}: ${parsed.errors[0].message}`);
        }
        await loadAll();
      }
    } catch (err: any) {
      setError(err?.message || 'Không thể đọc file danh mục.');
    } finally {
      e.target.value = '';
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setError(null);
    let res: { success: boolean; message?: string };
    if (deleteTarget.kind === 'UNIT') res = await profileService.deleteAdminUnit(deleteTarget.id);
    else if (deleteTarget.kind === 'ETH') res = await profileService.deleteEthnicity(deleteTarget.id);
    else res = await profileService.deleteReligion(deleteTarget.id);

    setDeleteTarget(null);
    if (!res.success) {
      setError(res.message || 'Không thể xóa bản ghi (đang được tham chiếu).');
      return;
    }
    showToast?.(`Đã xóa "${deleteTarget.label}".`);
    await loadAll();
  };

  if (loading) return <LoadingState rows={6} />;

  const inputCls =
    'w-full h-9 px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition-colors disabled:opacity-50';

  return (
    <div className="space-y-4">
      <PageHeader
        title="Quản trị Danh mục chuẩn"
        icon={Layers}
        actions={
          <button
            type="button"
            onClick={() => setIsFacultyModalOpen(true)}
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded bg-blue-700 hover:bg-blue-800 text-white transition-colors cursor-pointer whitespace-nowrap"
          >
            <Building2 className="w-3.5 h-3.5" />
            <span>Quản lý CSDL Khoa ({effectiveFaculties.length})</span>
          </button>
        }
      />

      <UnifiedFacultyManagerModal
        isOpen={isFacultyModalOpen}
        faculties={effectiveFaculties}
        onClose={() => setIsFacultyModalOpen(false)}
        onRefresh={async () => {
          await loadAll();
          if (onRefreshAllData) await onRefreshAllData();
        }}
        showToast={(msg) => showToast?.(msg)}
      />

      {error && <ErrorBanner message={error} />}

      <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
        <div className="flex overflow-x-auto border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 px-3 gap-1">
          {[
            { id: 'ADMIN_UNITS', label: 'Hành chính 2 cấp & Sáp nhập' },
            { id: 'ETHNICITY_RELIGION', label: 'Dân tộc & Tôn giáo' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id as CatalogTab)}
              className={`px-3.5 py-2.5 text-xs font-medium border-b-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                activeTab === t.id
                  ? 'border-blue-700 text-blue-700 dark:text-blue-400 bg-white dark:bg-slate-900 font-semibold'
                  : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="p-4 sm:p-5 space-y-5">
          {/* TAB 1: ADMINISTRATIVE UNITS (2-TIER) */}
          {activeTab === 'ADMIN_UNITS' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span>Danh mục 2 cấp chuẩn:</span>
                  <span className="font-mono tabular-nums font-medium text-slate-800 dark:text-slate-200">
                    {provinces.length} Tỉnh/TP (Level 1)
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums font-medium text-slate-800 dark:text-slate-200">
                    {communeCount.toLocaleString('vi-VN')} Xã/Phường/Đặc khu (Level 2)
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2 ml-auto">
                  <button
                    type="button"
                    disabled={reloadingStandard}
                    onClick={handleReloadStandardDvhc}
                    className="inline-flex items-center gap-1.5 h-9 px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium cursor-pointer whitespace-nowrap shrink-0 transition-colors disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 text-slate-500 dark:text-slate-400 ${reloadingStandard ? 'animate-spin' : ''}`} />
                    <span>{reloadingStandard ? 'Đang đồng bộ...' : 'Đồng bộ file ĐVHC gốc'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadAdminUnitsTemplate}
                    className="inline-flex items-center gap-1.5 h-9 px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                  >
                    <Download className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                    <span>Tải mẫu 6 cột</span>
                  </button>
                  <label className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium cursor-pointer whitespace-nowrap shrink-0 transition-colors">
                    <Upload className="w-3.5 h-3.5" />
                    <span>Import CSV / Excel ĐVHC</span>
                    <input
                      type="file"
                      accept=".xlsx,.xls,.csv"
                      onChange={handleImportAdminUnitsExcel}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>

              <form
                onSubmit={handleSaveUnit}
                className="border border-slate-200 dark:border-slate-800 rounded-xl p-3.5 bg-slate-50/50 dark:bg-slate-950/30 grid grid-cols-1 md:grid-cols-6 gap-2.5 items-end"
              >
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Cấp (2 cấp)
                  </label>
                  <select
                    value={unitForm.unitLevel}
                    onChange={(e) => setUnitForm({ ...unitForm, unitLevel: e.target.value as any, parentId: '' })}
                    className={inputCls}
                  >
                    <option value="PROVINCE">PROVINCE (Tỉnh/TP)</option>
                    <option value="COMMUNE">COMMUNE (Xã/Phường/Đặc khu)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Mã chính thức *
                  </label>
                  <input
                    required
                    type="text"
                    value={unitForm.officialCode}
                    onChange={(e) => setUnitForm({ ...unitForm, officialCode: e.target.value })}
                    placeholder="VD: 79"
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Tên đơn vị *
                  </label>
                  <input
                    required
                    type="text"
                    value={unitForm.name}
                    onChange={(e) => setUnitForm({ ...unitForm, name: e.target.value })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Loại hình
                  </label>
                  <input
                    required
                    type="text"
                    value={unitForm.unitType}
                    onChange={(e) => setUnitForm({ ...unitForm, unitType: e.target.value })}
                    placeholder="Tỉnh / Thành phố / Phường / Xã / Đặc khu"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Thuộc Tỉnh/TP (nếu COMMUNE)
                  </label>
                  <select
                    disabled={unitForm.unitLevel === 'PROVINCE'}
                    required={unitForm.unitLevel === 'COMMUNE'}
                    value={unitForm.parentId}
                    onChange={(e) => setUnitForm({ ...unitForm, parentId: e.target.value })}
                    className={inputCls}
                  >
                    <option value="">-- Chọn Tỉnh/TP --</option>
                    {provinces.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.officialCode} - {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-1 h-9 px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium cursor-pointer whitespace-nowrap transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Thêm ĐVHC</span>
                </button>
              </form>

              {/* Search & Filter Toolbar for 3,355 DVHC rows */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
                <div className="relative md:col-span-5">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={unitSearch}
                    onChange={(e) => {
                      setUnitSearch(e.target.value);
                      setUnitPage(1);
                    }}
                    placeholder="Tìm theo Mã, ParentID, Name, ShortName..."
                    className={`${inputCls} pl-8`}
                  />
                </div>
                <div className="md:col-span-3">
                  <select
                    value={unitLevelFilter}
                    onChange={(e) => {
                      setUnitLevelFilter(e.target.value as 'ALL' | 'PROVINCE' | 'COMMUNE');
                      setUnitPage(1);
                    }}
                    className={inputCls}
                  >
                    <option value="ALL">Tất cả cấp ({units.length.toLocaleString('vi-VN')})</option>
                    <option value="PROVINCE">Level 1 · Tỉnh/Thành phố ({provinces.length})</option>
                    <option value="COMMUNE">Level 2 · Xã/Phường/Đặc khu ({communeCount.toLocaleString('vi-VN')})</option>
                  </select>
                </div>
                <div className="md:col-span-4">
                  <select
                    value={unitParentFilter}
                    onChange={(e) => {
                      setUnitParentFilter(e.target.value);
                      setUnitPage(1);
                    }}
                    className={inputCls}
                  >
                    <option value="">-- Lọc theo Tỉnh/Thành phố (tất cả) --</option>
                    {provinces.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.officialCode} - {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {filteredUnits.length === 0 ? (
                <EmptyState message="Không tìm thấy đơn vị hành chính phù hợp với điều kiện lọc." />
              ) : (
                <div className="space-y-3">
                  <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="bg-slate-100 dark:bg-slate-800 text-[11px] uppercase text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
                        <tr>
                          <th className="py-2.5 px-3">Mã</th>
                          <th className="py-2.5 px-3">ParentID</th>
                          <th className="py-2.5 px-3">Level</th>
                          <th className="py-2.5 px-3">Name</th>
                          <th className="py-2.5 px-3">FullName</th>
                          <th className="py-2.5 px-3">ShortName</th>
                          <th className="py-2.5 px-3">Trạng thái</th>
                          <th className="py-2.5 px-3 text-right">Thao tác</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-slate-800 dark:text-slate-200">
                        {pagedUnits.map((u) => {
                          const parent = u.parentId ? provinceMap.get(u.parentId) : null;
                          return (
                            <tr key={u.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                              <td className="py-2.5 px-3 font-mono font-semibold tabular-nums whitespace-nowrap">
                                {u.officialCode}
                              </td>
                              <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                                {u.parentId || '—'}
                              </td>
                              <td className="py-2.5 px-3 font-mono tabular-nums whitespace-nowrap">
                                {u.levelCode ?? (u.unitLevel === 'PROVINCE' ? 1 : 2)}
                              </td>
                              <td className="py-2.5 px-3 font-medium">
                                {u.name}
                              </td>
                              <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400">
                                {u.fullName || (parent ? `${u.name}/${parent.name}` : u.name)}
                              </td>
                              <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400">
                                {u.shortName || '—'}
                              </td>
                              <td className="py-2.5 px-3">
                                <StatusBadge
                                  label={u.status}
                                  variant={u.status === 'ACTIVE' ? 'success' : u.status === 'MERGED' ? 'warning' : 'danger'}
                                />
                              </td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-1.5">
                                {u.status === 'ACTIVE' && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setMergeState({
                                        source: u,
                                        targetUnitId: '',
                                        resolutionNo: '',
                                        effectiveDate: new Date().toISOString().split('T')[0],
                                        notes: '',
                                      })
                                    }
                                    className="px-2 py-1 rounded-lg text-[11px] font-medium border border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-950/70 cursor-pointer transition-colors"
                                  >
                                    Sáp nhập
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setDeleteTarget({ kind: 'UNIT', id: u.id, label: u.name })}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer transition-colors"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  <span>Xóa</span>
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <PaginationBar
                    currentPage={Math.min(unitPage, unitTotalPages)}
                    totalItems={filteredUnits.length}
                    pageSize={UNIT_PAGE_SIZE}
                    onPageChange={setUnitPage}
                  />
                </div>
              )}

              {unitHistory.length > 0 && (
                <div className="space-y-1.5">
                  <h4 className="text-xs font-semibold text-slate-600 dark:text-slate-300 uppercase">
                    Lịch sử thay đổi địa giới ({unitHistory.length})
                  </h4>
                  <div className="border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                    {unitHistory.map((h) => (
                      <div key={h.id} className="px-3.5 py-2.5 flex justify-between gap-3">
                        <span className="text-slate-700 dark:text-slate-200">
                          {h.changeType}: {h.sourceUnitId} → {h.targetUnitId || '-'} ({h.resolutionNo || 'Chưa ghi QĐ'})
                        </span>
                        <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                          {h.effectiveDate}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: ETHNICITY & RELIGION */}
          {activeTab === 'ETHNICITY_RELIGION' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Ethnicities */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-200">
                    Danh mục Dân tộc (<span className="font-mono tabular-nums">{ethnicities.length}</span>)
                  </h3>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={reloadingEthnicities}
                      onClick={handleReloadStandardEthnicities}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium cursor-pointer whitespace-nowrap transition-colors disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${reloadingEthnicities ? 'animate-spin' : ''}`} />
                      <span>{reloadingEthnicities ? 'Đang đồng bộ...' : 'Đồng bộ file gốc'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadSimpleTemplate('ETH')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium cursor-pointer whitespace-nowrap transition-colors"
                    >
                      <Download className="w-3 h-3" />
                      <span>Tải mẫu 3 cột</span>
                    </button>
                    <label className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium cursor-pointer whitespace-nowrap transition-colors">
                      <Upload className="w-3 h-3" />
                      <span>Import CSV / Excel</span>
                      <input
                        type="file"
                        accept=".xlsx,.xls,.csv"
                        onChange={(e) => handleImportSimpleExcel(e, 'ETH')}
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setError(null);
                    const res = await profileService.saveEthnicity(ethForm);
                    if (!res.success) setError(res.message || 'Lỗi lưu dân tộc.');
                    else {
                      setEthForm({ officialCode: '', name: '' });
                      showToast?.('Đã thêm dân tộc.');
                      await loadAll();
                    }
                  }}
                  className="flex gap-2"
                >
                  <input
                    required
                    placeholder="Mã (VD: 01)"
                    value={ethForm.officialCode}
                    onChange={(e) => setEthForm({ ...ethForm, officialCode: e.target.value })}
                    className="w-24 h-9 px-2.5 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                  <input
                    required
                    placeholder="Tên dân tộc..."
                    value={ethForm.name}
                    onChange={(e) => setEthForm({ ...ethForm, name: e.target.value })}
                    className="flex-1 h-9 px-2.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                  <button
                    type="submit"
                    className="h-9 px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium cursor-pointer whitespace-nowrap transition-colors"
                  >
                    Thêm
                  </button>
                </form>
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl max-h-72 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                  {ethnicities.length === 0 ? (
                    <div className="p-4 text-center text-slate-400 dark:text-slate-500">
                      Chưa có dữ liệu dân tộc
                    </div>
                  ) : (
                    ethnicities.map((eth) => (
                      <div key={eth.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                        <span className="text-slate-800 dark:text-slate-200">
                          <span className="text-slate-400 dark:text-slate-500 font-mono tabular-nums mr-1.5">#{eth.sortOrder}</span>
                          <strong className="font-mono tabular-nums">{eth.officialCode}</strong> · {eth.name}
                        </span>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget({ kind: 'ETH', id: eth.id, label: eth.name })}
                          className="text-rose-600 dark:text-rose-400 hover:underline text-[11px] font-medium cursor-pointer shrink-0"
                        >
                          Xóa
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Religions */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-200">
                    Danh mục Tôn giáo (<span className="font-mono tabular-nums">{religions.length}</span>)
                  </h3>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={reloadingReligions}
                      onClick={handleReloadStandardReligions}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium cursor-pointer whitespace-nowrap transition-colors disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${reloadingReligions ? 'animate-spin' : ''}`} />
                      <span>{reloadingReligions ? 'Đang đồng bộ...' : 'Đồng bộ file gốc'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadSimpleTemplate('REL')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium cursor-pointer whitespace-nowrap transition-colors"
                    >
                      <Download className="w-3 h-3" />
                      <span>Tải mẫu 2 cột</span>
                    </button>
                    <label className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium cursor-pointer whitespace-nowrap transition-colors">
                      <Upload className="w-3 h-3" />
                      <span>Import CSV / Excel</span>
                      <input
                        type="file"
                        accept=".xlsx,.xls,.csv"
                        onChange={(e) => handleImportSimpleExcel(e, 'REL')}
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setError(null);
                    const res = await profileService.saveReligion(relForm);
                    if (!res.success) setError(res.message || 'Lỗi lưu tôn giáo.');
                    else {
                      setRelForm({ officialCode: '', name: '' });
                      showToast?.('Đã thêm tôn giáo.');
                      await loadAll();
                    }
                  }}
                  className="flex gap-2"
                >
                  <input
                    required
                    placeholder="Mã (VD: 1)"
                    value={relForm.officialCode}
                    onChange={(e) => setRelForm({ ...relForm, officialCode: e.target.value })}
                    className="w-24 h-9 px-2.5 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                  <input
                    required
                    placeholder="Tên tôn giáo..."
                    value={relForm.name}
                    onChange={(e) => setRelForm({ ...relForm, name: e.target.value })}
                    className="flex-1 h-9 px-2.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                  <button
                    type="submit"
                    className="h-9 px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium cursor-pointer whitespace-nowrap transition-colors"
                  >
                    Thêm
                  </button>
                </form>
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl max-h-72 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                  {religions.length === 0 ? (
                    <div className="p-4 text-center text-slate-400 dark:text-slate-500">
                      Chưa có dữ liệu tôn giáo
                    </div>
                  ) : (
                    religions.map((rel) => (
                      <div key={rel.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                        <span className="text-slate-800 dark:text-slate-200">
                          <span className="text-slate-400 dark:text-slate-500 font-mono tabular-nums mr-1.5">#{rel.sortOrder}</span>
                          <strong className="font-mono tabular-nums">{rel.officialCode}</strong> · {rel.name}
                        </span>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget({ kind: 'REL', id: rel.id, label: rel.name })}
                          className="text-rose-600 dark:text-rose-400 hover:underline text-[11px] font-medium cursor-pointer shrink-0"
                        >
                          Xóa
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Merge Unit Modal */}
      {mergeState && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleMergeUnit}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md p-5 space-y-4 shadow-xl"
          >
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Sáp nhập đơn vị hành chính: {mergeState.source.name}
            </h3>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Đơn vị kế nhiệm ({mergeState.source.unitLevel}) *
              </label>
              <select
                required
                value={mergeState.targetUnitId}
                onChange={(e) => setMergeState({ ...mergeState, targetUnitId: e.target.value })}
                className={inputCls}
              >
                <option value="">-- Chọn đơn vị kế nhiệm --</option>
                {units
                  .filter(
                    (u) =>
                      u.unitLevel === mergeState.source.unitLevel &&
                      u.id !== mergeState.source.id &&
                      u.status === 'ACTIVE'
                  )
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.officialCode} - {u.name}
                    </option>
                  ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Số Nghị quyết / QĐ
                </label>
                <input
                  type="text"
                  value={mergeState.resolutionNo}
                  onChange={(e) => setMergeState({ ...mergeState, resolutionNo: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Ngày hiệu lực *
                </label>
                <input
                  required
                  type="date"
                  value={mergeState.effectiveDate}
                  onChange={(e) => setMergeState({ ...mergeState, effectiveDate: e.target.value })}
                  className={`${inputCls} font-mono`}
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setMergeState(null)}
                className="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer"
              >
                Xác nhận Sáp nhập
              </button>
            </div>
          </form>
        </div>
      )}

      {deleteTarget && (
        <ConfirmDialog
          isOpen={Boolean(deleteTarget)}
          title="Xác nhận xóa danh mục"
          message={`Bạn có chắc muốn xóa "${deleteTarget.label}"? Hệ thống sẽ tự động chặn nếu đã có hồ sơ sinh viên sử dụng.`}
          confirmLabel="Xóa"
          variant="danger"
          onCancel={() => setDeleteTarget(null)}
          onConfirm={handleConfirmDelete}
        />
      )}
    </div>
  );
};
