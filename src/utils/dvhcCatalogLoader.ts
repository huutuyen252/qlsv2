import { parseDvhcBytes, StandardDvhcRecord } from './dvhcParser';
import { AdministrativeUnit } from '../types';

export const STANDARD_DVHC_PUBLIC_URL = '/assets/aistudio/DVHC_95b9a10f.csv';

export interface LoadedDvhcCatalog {
  provinces: AdministrativeUnit[];
  communesByProvince: Map<string, AdministrativeUnit[]>;
  unitById: Map<string, AdministrativeUnit>;
  total: number;
}

let cachedCatalogPromise: Promise<LoadedDvhcCatalog> | null = null;

function toAdministrativeUnit(rec: StandardDvhcRecord): AdministrativeUnit {
  return {
    id: rec.id,
    officialCode: rec.officialCode,
    unitLevel: rec.unitLevel,
    levelCode: rec.levelCode,
    name: rec.name,
    fullName: rec.fullName,
    shortName: rec.shortName,
    unitType: rec.unitType,
    parentId: rec.parentId,
    effectiveFrom: rec.effectiveFrom || '2025-07-01',
    effectiveTo: null,
    status: rec.status || 'ACTIVE',
    successorUnitId: null,
  };
}

/**
 * Loads the standard 2-level administrative units catalog directly from the provided CSV file.
 * Strictly preserves exact codes (`Mã`, `ParentID`) and exact names without fabricating or modifying data.
 */
export function loadStandardDvhcCatalog(
  fileUrl: string = STANDARD_DVHC_PUBLIC_URL
): Promise<LoadedDvhcCatalog> {
  if (fileUrl === STANDARD_DVHC_PUBLIC_URL && cachedCatalogPromise) {
    return cachedCatalogPromise;
  }

  const promise = (async () => {
    const response = await fetch(fileUrl);
    if (!response.ok) {
      throw new Error(`Không thể tải file danh mục đơn vị hành chính (${response.status}).`);
    }
    const buffer = await response.arrayBuffer();
    const parsed = parseDvhcBytes(new Uint8Array(buffer));
    if (parsed.records.length === 0) {
      throw new Error(parsed.errors[0]?.message || 'File dữ liệu đơn vị hành chính không hợp lệ.');
    }

    const provinces: AdministrativeUnit[] = [];
    const communesByProvince = new Map<string, AdministrativeUnit[]>();
    const unitById = new Map<string, AdministrativeUnit>();

    for (const rec of parsed.records) {
      const unit = toAdministrativeUnit(rec);
      unitById.set(unit.id, unit);
      if (unit.unitLevel === 'PROVINCE') {
        provinces.push(unit);
      } else if (unit.parentId) {
        const list = communesByProvince.get(unit.parentId);
        if (list) {
          list.push(unit);
        } else {
          communesByProvince.set(unit.parentId, [unit]);
        }
      }
    }

    provinces.sort((a, b) => a.name.localeCompare(b.name, 'vi') || a.officialCode.localeCompare(b.officialCode, undefined, { numeric: true }));
    for (const list of communesByProvince.values()) {
      list.sort((a, b) => a.name.localeCompare(b.name, 'vi') || a.officialCode.localeCompare(b.officialCode, undefined, { numeric: true }));
    }

    return {
      provinces,
      communesByProvince,
      unitById,
      total: parsed.records.length,
    };
  })().catch((err) => {
    if (fileUrl === STANDARD_DVHC_PUBLIC_URL) {
      cachedCatalogPromise = null;
    }
    throw err;
  });

  if (fileUrl === STANDARD_DVHC_PUBLIC_URL) {
    cachedCatalogPromise = promise;
  }
  return promise;
}
