import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AdministrativeUnit } from '../../types';
import { Check, ChevronDown, Loader2, Search, X } from 'lucide-react';

export interface CatalogSelectOption {
  id: string;
  officialCode: string;
  name: string;
  shortName?: string;
  fullName?: string;
}

interface CatalogSearchSelectProps {
  id: string;
  label: string;
  placeholder: string;
  searchPlaceholder: string;
  options: CatalogSelectOption[];
  value: string;
  onChange: (nextId: string) => void;
  disabled?: boolean;
  loading?: boolean;
  error?: string | null;
  emptyMessage?: string;
  required?: boolean;
  size?: 'sm' | 'md';
}

function normalizeSearchText(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .replace(/[’‘`´ʼ']/g, "'")
    .toLowerCase()
    .trim();
}

function normalizeLooseSearchText(input: string): string {
  return normalizeSearchText(input).replace(/['-\s]+/g, '');
}

/**
 * Strict catalog-only searchable select.
 * Typing only filters items from the loaded administrative unit list.
 * Arbitrary free-text input is NEVER accepted or committed as a value.
 */
export const CatalogSearchSelect: React.FC<CatalogSearchSelectProps> = ({
  id,
  label,
  placeholder,
  searchPlaceholder,
  options,
  value,
  onChange,
  disabled = false,
  loading = false,
  error = null,
  emptyMessage = 'Không có đơn vị hành chính phù hợp.',
  required = false,
  size = 'md',
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listboxId = `${id}-listbox`;

  const selectedOption = useMemo(
    () => options.find((opt) => opt.id === value) || null,
    [options, value]
  );

  const filteredOptions = useMemo(() => {
    const q = query.trim();
    if (!q) return options;
    const normQ = normalizeSearchText(q);
    const looseQ = normalizeLooseSearchText(q);
    const rawNfcLower = q.normalize('NFC').replace(/[’‘`´ʼ']/g, "'").toLowerCase();
    return options.filter((opt) => {
      if (opt.officialCode.toLowerCase().includes(rawNfcLower)) return true;
      const optNameNfc = opt.name.normalize('NFC').replace(/[’‘`´ʼ']/g, "'").toLowerCase();
      if (optNameNfc.includes(rawNfcLower)) return true;
      if (opt.shortName) {
        const shortNfc = opt.shortName.normalize('NFC').replace(/[’‘`´ʼ']/g, "'").toLowerCase();
        if (shortNfc.includes(rawNfcLower)) return true;
      }
      if (normalizeSearchText(opt.name).includes(normQ)) return true;
      if (looseQ && normalizeLooseSearchText(opt.name).includes(looseQ)) return true;
      if (opt.shortName && normalizeSearchText(opt.shortName).includes(normQ)) return true;
      if (opt.shortName && looseQ && normalizeLooseSearchText(opt.shortName).includes(looseQ)) return true;
      return false;
    });
  }, [options, query]);

  useEffect(() => {
    if (!open) return;
    setActiveIndex(0);
    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 10);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [open]);

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
      setQuery('');
    }
  }, [disabled, open]);

  const commitSelection = (nextId: string) => {
    onChange(nextId);
    setOpen(false);
    setQuery('');
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!open) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
        e.preventDefault();
        if (!disabled && !loading) setOpen(true);
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      setQuery('');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => Math.min(prev + 1, Math.max(0, filteredOptions.length - 1)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => Math.max(prev - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = filteredOptions[activeIndex];
      if (target) {
        commitSelection(target.id);
      }
    }
  };

  const triggerHeight = size === 'sm' ? 'min-h-[34px] px-2.5 py-1.5 text-xs rounded' : 'min-h-[42px] px-3 py-2 text-sm rounded-xl';
  const labelCls =
    size === 'sm'
      ? 'font-medium text-slate-700 dark:text-slate-300 text-xs'
      : 'text-xs font-medium text-slate-600 dark:text-slate-300';

  return (
    <div ref={containerRef} className="relative">
      <div className="flex items-baseline justify-between gap-2 mb-1">
        <label htmlFor={id} className={labelCls}>
          {label} {required && <span className="text-rose-600">*</span>}
        </label>
      </div>

      <div className="relative">
        <button
          id={id}
          type="button"
          disabled={disabled || loading}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={listboxId}
          onClick={() => {
            if (!disabled && !loading) setOpen((prev) => !prev);
          }}
          onKeyDown={handleKeyDown}
          className={`w-full ${triggerHeight} bg-white dark:bg-slate-900 border text-left flex items-center justify-between gap-2 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/30 focus-visible:border-blue-600 disabled:cursor-not-allowed disabled:bg-slate-100 dark:disabled:bg-slate-800/70 disabled:text-slate-400 dark:disabled:text-slate-500 ${
            error
              ? 'border-rose-400 dark:border-rose-700'
              : open
              ? 'border-blue-600 dark:border-blue-500 ring-1 ring-blue-600/20'
              : 'border-slate-300 dark:border-slate-700 hover:border-slate-400 dark:hover:border-slate-600'
          }`}
        >
          <span className="flex-1 min-w-0 flex items-center justify-between gap-2">
            {loading ? (
              <span className="inline-flex items-center gap-1.5 text-slate-500 dark:text-slate-400 truncate">
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span>Đang tải danh sách...</span>
              </span>
            ) : selectedOption ? (
              <>
                <span className="truncate font-medium text-slate-900 dark:text-slate-100">
                  {selectedOption.name}
                </span>
                <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                  {selectedOption.officialCode}
                </span>
              </>
            ) : (
              <span className="truncate text-slate-400 dark:text-slate-500">{placeholder}</span>
            )}
          </span>

          <span className="flex items-center gap-1 shrink-0">
            {value && !disabled && !loading && (
              <span
                role="button"
                tabIndex={-1}
                aria-label={`Bỏ chọn ${label}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onChange('');
                  setQuery('');
                }}
                className="p-0.5 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <X className="w-3.5 h-3.5" />
              </span>
            )}
            <ChevronDown
              className={`w-4 h-4 text-slate-400 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
            />
          </span>
        </button>

        {open && (
          <div
            className="absolute left-0 right-0 mt-1 z-50 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg overflow-hidden"
            onKeyDown={handleKeyDown}
          >
            <div className="p-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setActiveIndex(0);
                  }}
                  placeholder={searchPlaceholder}
                  aria-label={searchPlaceholder}
                  className="w-full pl-8 pr-7 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-600"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      setActiveIndex(0);
                      searchInputRef.current?.focus();
                    }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                    aria-label="Xóa từ khóa tìm kiếm"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            <ul
              id={listboxId}
              role="listbox"
              aria-label={label}
              className="max-h-96 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80 py-0.5"
            >
              {filteredOptions.length === 0 ? (
                <li className="px-3 py-4 text-center text-xs text-slate-500 dark:text-slate-400">
                  {emptyMessage}
                </li>
              ) : (
                filteredOptions.map((opt, idx) => {
                  const isSelected = opt.id === value;
                  const isHighlighted = idx === activeIndex;
                  return (
                    <li
                      key={opt.id}
                      role="option"
                      aria-selected={isSelected}
                      title={opt.fullName || opt.name}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => commitSelection(opt.id)}
                      className={`px-3 py-1.5 text-xs flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-800 dark:text-blue-200 font-semibold'
                          : isHighlighted
                          ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                          : 'text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                      }`}
                    >
                      <span className="flex items-center gap-1.5 min-w-0 flex-1">
                        <span className="truncate">{opt.name}</span>
                      </span>
                      <span className="flex items-center gap-1.5 shrink-0">
                        <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {opt.officialCode}
                        </span>
                        {isSelected && <Check className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />}
                      </span>
                    </li>
                  );
                })
              )}
            </ul>
          </div>
        )}
      </div>

      {error && <p className="text-[11px] text-rose-600 dark:text-rose-400 mt-1">{error}</p>}
    </div>
  );
};

export interface AdministrativeAddressSelectorProps {
  provinces: AdministrativeUnit[];
  communes: AdministrativeUnit[];
  provinceUnitId: string;
  communeUnitId: string;
  addressDetail?: string;
  onProvinceChange: (provinceUnitId: string) => void;
  onCommuneChange: (communeUnitId: string) => void;
  onAddressDetailChange?: (addressDetail: string) => void;
  loadingProvinces?: boolean;
  loadingCommunes?: boolean;
  communeError?: string | null;
  disabled?: boolean;
  required?: boolean;
  showDetailInput?: boolean;
  detailLabel?: string;
  detailPlaceholder?: string;
  layout?: 'stacked' | 'two-col';
  size?: 'sm' | 'md';
  showSummaryPreview?: boolean;
}

/**
 * Standard 2-level Vietnamese Administrative Address selector:
 *   1. Tỉnh/Thành phố (Level = 1)
 *   2. Xã/Phường/Đặc khu (Level = 2, strictly filtered by ParentID = selected Province)
 *   3. Optional sub-commune detail (house number, street, hamlet)
 *
 * Strictly forbids free-text entry of province or commune names.
 */
export const AdministrativeAddressSelector: React.FC<AdministrativeAddressSelectorProps> = ({
  provinces,
  communes,
  provinceUnitId,
  communeUnitId,
  addressDetail = '',
  onProvinceChange,
  onCommuneChange,
  onAddressDetailChange,
  loadingProvinces = false,
  loadingCommunes = false,
  communeError = null,
  disabled = false,
  required = false,
  showDetailInput = true,
  detailLabel = 'Địa chỉ chi tiết (số nhà, đường, thôn/tổ)',
  detailPlaceholder = 'Nhập số nhà, đường, thôn/tổ (không nhập lại tên xã/tỉnh)...',
  layout = 'stacked',
  size = 'md',
  showSummaryPreview = false,
}) => {
  const uid = useId();

  const selectedProvince = useMemo(
    () => provinces.find((p) => p.id === provinceUnitId) || null,
    [provinces, provinceUnitId]
  );
  const selectedCommune = useMemo(
    () => communes.find((c) => c.id === communeUnitId) || null,
    [communes, communeUnitId]
  );

  const detailInputCls =
    size === 'sm'
      ? 'w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-600 disabled:bg-slate-100 dark:disabled:bg-slate-800 disabled:text-slate-500'
      : 'w-full h-[42px] px-3 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 disabled:bg-slate-100 dark:disabled:bg-slate-800/70 disabled:text-slate-500 transition-colors';

  const detailLabelCls =
    size === 'sm'
      ? 'font-medium text-slate-700 dark:text-slate-300 block mb-1 text-xs'
      : 'block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5';

  const summaryParts = [
    addressDetail.trim(),
    selectedCommune?.name,
    selectedProvince?.name,
  ].filter(Boolean);

  return (
    <div className={size === 'sm' ? 'space-y-2.5' : 'space-y-4'}>
      <div className={layout === 'two-col' ? 'grid grid-cols-1 sm:grid-cols-2 gap-3' : 'space-y-4'}>
        <CatalogSearchSelect
          id={`${uid}-province`}
          label="Tỉnh / Thành phố"
          placeholder="-- Chọn Tỉnh/Thành phố --"
          searchPlaceholder="Tìm Tỉnh/Thành phố theo tên hoặc mã..."
          options={provinces}
          value={provinceUnitId}
          onChange={onProvinceChange}
          disabled={disabled}
          loading={loadingProvinces}
          required={required}
          size={size}
        />

        <CatalogSearchSelect
          id={`${uid}-commune`}
          label="Xã / Phường / Đặc khu"
          placeholder={
            !provinceUnitId
              ? 'Chọn Tỉnh/Thành phố trước'
              : '-- Chọn Xã/Phường/Đặc khu --'
          }
          searchPlaceholder="Tìm Xã/Phường/Đặc khu theo tên hoặc mã..."
          options={communes}
          value={communeUnitId}
          onChange={onCommuneChange}
          disabled={disabled || !provinceUnitId}
          loading={loadingCommunes}
          error={communeError}
          required={required}
          size={size}
        />
      </div>

      {showDetailInput && onAddressDetailChange && (
        <div>
          <label htmlFor={`${uid}-detail`} className={detailLabelCls}>
            {detailLabel}
          </label>
          <input
            id={`${uid}-detail`}
            type="text"
            disabled={disabled}
            value={addressDetail}
            onChange={(e) => onAddressDetailChange(e.target.value)}
            placeholder={detailPlaceholder}
            className={detailInputCls}
          />
        </div>
      )}

      {showSummaryPreview && selectedProvince && selectedCommune && (
        <div className="px-3 py-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 text-xs text-slate-700 dark:text-slate-300 flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 truncate">
            <span className="text-slate-500 dark:text-slate-400">Địa chỉ chuẩn: </span>
            <span className="font-medium text-slate-900 dark:text-slate-100">
              {summaryParts.join(', ')}
            </span>
          </span>
          <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
            Mã: {selectedProvince.officialCode} / {selectedCommune.officialCode}
          </span>
        </div>
      )}
    </div>
  );
};
