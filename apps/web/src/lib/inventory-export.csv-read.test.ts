import { beforeEach, describe, expect, it, vi } from 'vitest';

const firstInSortOrder = vi.fn();
const pageById = vi.fn();
const orderPlan = vi.fn(async () => [] as string[]);
const exportReader = vi.fn();
const listByIdsMock = vi.fn();
const listMock = vi.fn();
const lookup = vi.hoisted(() => vi.fn(async () => [] as Array<{ id: string; name: string }>));

vi.mock('@/server/services/inventory', () => ({
  InventoryService: vi.fn().mockImplementation(function () {
    return { exportReader, listByIdsForExport: listByIdsMock, list: listMock };
  }),
}));
vi.mock('@/server/services/categories', () => ({
  CategoriesService: vi.fn().mockImplementation(function () {
    return { list: lookup };
  }),
}));
vi.mock('@/server/services/locations', () => ({
  LocationsService: vi.fn().mockImplementation(function () {
    return { list: lookup };
  }),
}));
vi.mock('@/server/services/suppliers', () => ({
  SuppliersService: vi.fn().mockImplementation(function () {
    return { list: lookup };
  }),
}));
vi.mock('@/server/services/warehouses', () => ({
  WarehousesService: vi.fn().mockImplementation(function () {
    return { list: lookup };
  }),
}));
vi.mock('@/server/services/charters', () => ({
  ChartersService: vi.fn().mockImplementation(function () {
    return { list: lookup };
  }),
}));

import { InventoryService } from '@/server/services/inventory';
import { CategoriesService } from '@/server/services/categories';
import { LocationsService } from '@/server/services/locations';
import { SuppliersService } from '@/server/services/suppliers';
import { WarehousesService } from '@/server/services/warehouses';
import { ChartersService } from '@/server/services/charters';
import {
  openInventoryExportCsvRead,
  openLegacyInventoryCsvRead,
  buildInventoryExportSourceRows,
} from './inventory-export';
import { EXPORT_FILE_ROW_LIMIT } from './exports/export-limits';

const ctx = {} as never;
const item = (i: number) => ({
  id: `id-${String(i).padStart(5, '0')}`,
  name: `Item ${i}`,
  sku: `SKU-${i}`,
  barcode: null,
  item_type: 'product',
  status: 'active',
  quantity_on_hand: i,
  reorder_point: 0,
  reorder_quantity: 0,
  unit_cost: 1,
  retail_price: 2,
  category_id: null,
  primary_location_id: null,
  supplier_id: null,
  warehouse_id: null,
  charter_id: null,
  tracking_type: 'none',
  custom_fields: {},
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
});
const items = (n: number, from = 0) => Array.from({ length: n }, (_, i) => item(from + i));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(InventoryService).mockImplementation(function () {
    return { exportReader, listByIdsForExport: listByIdsMock, list: listMock } as never;
  });
  for (const S of [CategoriesService, LocationsService, SuppliersService, WarehousesService, ChartersService]) {
    vi.mocked(S).mockImplementation(function () {
      return { list: lookup } as never;
    });
  }
  exportReader.mockResolvedValue({ firstInSortOrder, pageById, orderPlan });
});

describe('openInventoryExportCsvRead', () => {
  it('a view that fits one page is read once, in the list order, and is the whole file', async () => {
    firstInSortOrder.mockResolvedValue({ items: items(40), total: 40 });
    const read = await openInventoryExportCsvRead(ctx, {
      scope: 'filtered',
      itemType: 'all',
      filters: { sort: 'name_asc', status: 'active' },
    });
    expect(exportReader).toHaveBeenCalledWith(expect.objectContaining({ sort: 'name_asc', status: 'active', itemType: 'all' }));
    expect(read.total).toBe(40);
    expect(read.firstPage.rows).toHaveLength(40);
    expect(read.firstPage.rows[0]!.name).toBe('Item 0');
    expect(read.firstPage.next).toBeNull();
    expect(pageById).not.toHaveBeenCalled();
  });

  it('exactly one full page is still the whole file in list order', async () => {
    firstInSortOrder.mockResolvedValue({ items: items(1000), total: 1000 });
    const read = await openInventoryExportCsvRead(ctx, { scope: 'all', itemType: 'all' });
    expect(read.firstPage.next).toBeNull();
    expect(pageById).not.toHaveBeenCalled();
  });

  it('a bigger view is read in id order, the first page before anything is returned', async () => {
    firstInSortOrder.mockResolvedValue({ items: items(1000), total: 25000 });
    pageById.mockResolvedValueOnce({ items: items(1000, 5000), next: 'id-05999' });
    pageById.mockResolvedValueOnce({ items: items(1000, 6000), next: 'id-06999' });
    const read = await openInventoryExportCsvRead(ctx, { scope: 'all', itemType: 'all' });
    expect(read.total).toBe(25000);
    expect(orderPlan).not.toHaveBeenCalled();
    expect(pageById).toHaveBeenCalledTimes(1);
    expect(pageById).toHaveBeenLastCalledWith(null);
    expect(read.firstPage.rows[0]!.name).toBe('Item 5000');
    expect(read.firstPage.next).toBe('id-05999');
    const second = await read.readPage('id-05999');
    expect(pageById).toHaveBeenLastCalledWith('id-05999');
    expect(second.rows).toHaveLength(1000);
    expect(second.next).toBe('id-06999');
  });

  it('a failed first read is thrown, not turned into a short file', async () => {
    firstInSortOrder.mockRejectedValue(new Error('read failed'));
    await expect(openInventoryExportCsvRead(ctx, { scope: 'all', itemType: 'all' })).rejects.toThrow('read failed');
  });

  it('a selection is read in full and handed over in pages of 1,000, in the selection order', async () => {
    listByIdsMock.mockResolvedValue({ items: items(2500), total: 2500 });
    const ids = Array.from({ length: 2500 }, (_, i) => `u-${i}`);
    const read = await openInventoryExportCsvRead(ctx, { scope: 'selected', itemType: 'all', ids });
    expect(listByIdsMock).toHaveBeenCalledWith(ids, { itemType: 'all' });
    expect(read.total).toBe(2500);
    expect(read.firstPage.rows).toHaveLength(1000);
    const p2 = await read.readPage(read.firstPage.next!);
    const p3 = await read.readPage(p2.next!);
    expect(p3.rows).toHaveLength(500);
    expect(p3.next).toBeNull();
    expect([...read.firstPage.rows, ...p2.rows, ...p3.rows].map((r) => r.name)).toEqual(items(2500).map((i) => i.name));
    expect(orderPlan).toHaveBeenCalledWith({ onlyIds: new Set(ids.map((_, i) => `id-${String(i).padStart(5, '0')}`)) });
  });

  it('the legacy read carries the 25 frozen columns', async () => {
    firstInSortOrder.mockResolvedValue({ items: items(2), total: 2 });
    const read = await openLegacyInventoryCsvRead(ctx, { scope: 'all', itemType: 'all' });
    expect(Object.keys(read.firstPage.rows[0]!)).toHaveLength(25);
    expect(read.headers).toHaveLength(25);
  });
});

describe('buildInventoryExportSourceRows (Excel, PDF and the sample)', () => {
  it('asks for the file limit, not a larger number', async () => {
    listMock.mockResolvedValue({ items: items(3), total: 41230 });
    const res = await buildInventoryExportSourceRows(ctx, { scope: 'all', itemType: 'all' });
    expect(listMock).toHaveBeenCalledWith(expect.objectContaining({ limit: EXPORT_FILE_ROW_LIMIT }));
    expect(res.truncated).toBe(true);
    expect(res.total).toBe(41230);
  });

  it('a selection past 1,000 is cut to the file limit and counted in full', async () => {
    listByIdsMock.mockResolvedValue({ items: items(3000), total: 3000 });
    const ids = Array.from({ length: 3000 }, (_, i) => `u-${i}`);
    const res = await buildInventoryExportSourceRows(ctx, { scope: 'selected', itemType: 'all', ids });
    expect(listByIdsMock).toHaveBeenCalledWith(ids, { itemType: 'all' });
    expect(res.rows).toHaveLength(1000);
    expect(res.total).toBe(3000);
    expect(res.truncated).toBe(true);
  });
});
