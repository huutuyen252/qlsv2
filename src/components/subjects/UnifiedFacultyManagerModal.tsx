import React, { useState } from 'react';
import { Building2, Plus, Edit3, Trash2, X, Check, AlertCircle } from 'lucide-react';
import { FacultyCatalogItem } from '../../types';
import { apiService } from '../../services/apiService';
import { ConfirmDialog, StatusBadge } from '../common';

interface UnifiedFacultyManagerModalProps {
  isOpen: boolean;
  faculties: FacultyCatalogItem[];
  onClose: () => void;
  onRefresh: () => Promise<void> | void;
  showToast: (msg: string) => void;
}

export const UnifiedFacultyManagerModal: React.FC<UnifiedFacultyManagerModalProps> = ({
  isOpen,
  faculties,
  onClose,
  onRefresh,
  showToast,
}) => {
  const [editing, setEditing] = useState<FacultyCatalogItem | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [shortName, setShortName] = useState('');
  const [description, setDescription] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<FacultyCatalogItem | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  if (!isOpen) return null;

  const resetForm = () => {
    setEditing(null);
    setCode('');
    setName('');
    setShortName('');
    setDescription('');
    setIsActive(true);
    setFormError(null);
  };

  const startEdit = (item: FacultyCatalogItem) => {
    setEditing(item);
    setCode(item.code);
    setName(item.name);
    setShortName(item.shortName || '');
    setDescription(item.description || '');
    setIsActive(item.isActive !== false);
    setFormError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError('Vui lòng nhập tên khoa.');
      return;
    }
    setIsSaving(true);
    try {
      const payload = {
        code: code.trim() || undefined,
        name: trimmedName,
        shortName: shortName.trim() || undefined,
        description: description.trim() || undefined,
        isActive,
      };
      const res = editing
        ? await apiService.updateFaculty(editing.id, payload)
        : await apiService.createFaculty(payload);

      if (!res.success) {
        setFormError(res.message || 'Không thể lưu danh mục khoa.');
        return;
      }
      showToast(res.message || 'Đã lưu danh mục khoa thống nhất.');
      resetForm();
      await onRefresh();
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    setFormError(null);
    try {
      const res = await apiService.deleteFaculty(deleteTarget.id);
      setDeleteTarget(null);
      if (!res.success) {
        setFormError(res.message || 'Không thể xóa khoa đang được sử dụng.');
        return;
      }
      showToast(res.message || 'Đã xóa khoa khỏi CSDL thống nhất.');
      if (editing?.id === deleteTarget.id) resetForm();
      await onRefresh();
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md max-w-3xl w-full overflow-hidden my-auto max-h-[90vh] flex flex-col shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900">
          <div className="flex items-center gap-2">
            <Building2 className="w-4 h-4 text-blue-700 dark:text-blue-400" />
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                CSDL Khoa / Đơn Vị Đào Tạo Thống Nhất
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Danh mục chuẩn do Quản trị viên quy định — đồng bộ xuyên suốt Môn học, Sinh viên, Lớp và Tài khoản.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Đóng hộp thoại quản lý khoa"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1 rounded cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto space-y-4 text-xs">
          {formError && (
            <div
              role="alert"
              className="p-2.5 bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 rounded flex items-center gap-2 font-medium"
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          {/* Create / Edit Form */}
          <form
            onSubmit={handleSubmit}
            className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-3"
          >
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wide text-[11px]">
                {editing ? `Chỉnh sửa khoa: ${editing.name}` : 'Thêm mới Khoa vào CSDL thống nhất'}
              </span>
              {editing && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 underline cursor-pointer"
                >
                  Hủy chỉnh sửa
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
              <div className="sm:col-span-3">
                <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Mã khoa (tự sinh nếu trống)
                </label>
                <input
                  type="text"
                  value={code}
                  onChange={(e) => setCode(e.target.value.toUpperCase())}
                  placeholder="VD: CNTT"
                  className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded font-mono font-semibold text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                />
              </div>
              <div className="sm:col-span-6">
                <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Tên khoa chính thức <span className="text-rose-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="VD: Khoa Công nghệ Thông tin"
                  className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                />
              </div>
              <div className="sm:col-span-3">
                <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Tên viết tắt
                </label>
                <input
                  type="text"
                  value={shortName}
                  onChange={(e) => setShortName(e.target.value)}
                  placeholder="VD: CNTT"
                  className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
              <div className="sm:col-span-7">
                <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Mô tả / Quy định phạm vi đào tạo
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Mô tả ngắn về khoa / đơn vị phụ trách..."
                  className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                />
              </div>
              <div className="sm:col-span-2 flex items-center gap-2 pb-1.5">
                <input
                  id="faculty-active-toggle"
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 cursor-pointer"
                />
                <label htmlFor="faculty-active-toggle" className="text-[11px] font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                  Đang áp dụng
                </label>
              </div>
              <div className="sm:col-span-3 flex justify-end">
                <button
                  type="submit"
                  disabled={isSaving}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white font-semibold cursor-pointer transition-colors"
                >
                  {editing ? <Check className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                  <span>{isSaving ? 'Đang lưu...' : editing ? 'Lưu thay đổi' : 'Thêm Khoa'}</span>
                </button>
              </div>
            </div>
            {editing && (
              <p className="text-[11px] text-amber-700 dark:text-amber-400">
                Lưu ý: Đổi tên khoa sẽ tự động đồng bộ tên mới sang toàn bộ Môn học, Sinh viên, Lớp và Tài khoản đang liên kết.
              </p>
            )}
          </form>

          {/* Unified Faculties Table */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-md overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead className="bg-slate-100 dark:bg-slate-800/80 text-[11px] uppercase text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
                <tr>
                  <th className="py-2 px-3">Mã</th>
                  <th className="py-2 px-3">Tên khoa thống nhất</th>
                  <th className="py-2 px-3 text-center">Môn học</th>
                  <th className="py-2 px-3 text-center">Sinh viên</th>
                  <th className="py-2 px-3 text-center">Trạng thái</th>
                  <th className="py-2 px-3 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {faculties.map((f) => {
                  const totalUsage = (f.subjectCount || 0) + (f.studentCount || 0) + (f.classCount || 0);
                  return (
                    <tr key={f.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2 px-3 font-mono font-bold text-blue-700 dark:text-blue-400 whitespace-nowrap">
                        {f.code}
                      </td>
                      <td className="py-2 px-3">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">{f.name}</div>
                        {f.description && (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">{f.description}</div>
                        )}
                      </td>
                      <td className="py-2 px-3 text-center font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-300">
                        {f.subjectCount || 0}
                      </td>
                      <td className="py-2 px-3 text-center font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-300">
                        {f.studentCount || 0}
                      </td>
                      <td className="py-2 px-3 text-center">
                        <StatusBadge
                          label={f.isActive !== false ? 'Áp dụng' : 'Ngưng'}
                          variant={f.isActive !== false ? 'success' : 'neutral'}
                        />
                      </td>
                      <td className="py-2 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => startEdit(f)}
                            className="p-1 rounded text-slate-500 hover:text-blue-700 dark:hover:text-blue-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            title="Sửa thông tin khoa"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={totalUsage > 0}
                            onClick={() => setDeleteTarget(f)}
                            className="p-1 rounded text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                            title={
                              totalUsage > 0
                                ? 'Không thể xóa khoa đang có môn học / sinh viên / lớp liên kết'
                                : 'Xóa khoa khỏi danh mục'
                            }
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {faculties.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-slate-400">
                      Chưa có khoa nào trong CSDL thống nhất.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        title="Xác Nhận Xóa Khoa"
        message={
          deleteTarget
            ? `Bạn có chắc chắn muốn xóa "${deleteTarget.name}" (${deleteTarget.code}) khỏi CSDL Khoa thống nhất?`
            : ''
        }
        confirmLabel="Xóa Khoa"
        variant="danger"
        isSubmitting={isDeleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => {
          if (!isDeleting) setDeleteTarget(null);
        }}
      />
    </div>
  );
};
