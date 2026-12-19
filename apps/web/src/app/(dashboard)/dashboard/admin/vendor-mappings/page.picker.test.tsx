import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Vendor mappings with more items than the page loads (docket F11 piece 1):
 * the page passes how many items there are and the labels, read by id as the
 * member, of the mapped items the loaded rows do not hold.
 */

vi.mock('@/lib/auth/session', () => ({ requireOrgContext: vi.fn(async () => ({ organizationId: 'org-1' })) }));
const state = vi.hoisted(() => ({
  mappings: [] as Array<{ id: string; item_id: string }>,
  props: [] as Array<Record<string, unknown>>,
  list: vi.fn(),
  labels: vi.fn(),
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({
    from: () => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        limit: async () => ({ data: state.mappings, error: null, count: state.mappings.length }),
      };
      return chain;
    },
  })),
}));
vi.mock('@/server/services/suppliers', () => ({
  SuppliersService: { forCurrentUser: async () => ({ listForLookups: async () => [] }) },
}));
vi.mock('@/server/services/inventory', () => ({
  InventoryService: { forCurrentUser: async () => ({ list: state.list, lineLabelsByIds: state.labels }) },
}));
vi.mock('@/lib/nav-labels', () => ({ effectiveNavLabel: vi.fn(async (_h: string, f: string) => f) }));
vi.mock('@/components/admin/vendor-mappings-manager', () => ({
  VendorMappingsManager: (props: Record<string, unknown>) => {
    state.props.push(props);
    return null;
  },
}));

import VendorMappingsPage from './page';

const LOADED = Array.from({ length: 500 }, (_, i) => ({ id: `item-${i}`, sku: `SKU-${i}`, name: `Sample ${i}` }));

beforeEach(() => {
  vi.clearAllMocks();
  state.props.length = 0;
  state.list.mockResolvedValue({ items: LOADED, total: 1200 });
  state.labels.mockResolvedValue([{ id: 'item-1100', sku: 'SKU-1100', name: 'Sample 1100' }]);
  state.mappings = [
    { id: 'm1', item_id: 'item-3' },
    { id: 'm2', item_id: 'item-1100' },
    { id: 'm3', item_id: 'item-1100' },
  ];
});

describe('VendorMappingsPage items', () => {
  it('reads the same set as before, passes the total, and labels the mapped items past the loaded rows by id', async () => {
    render(await VendorMappingsPage());
    expect(state.list).toHaveBeenCalledWith({ limit: 500, expected: 'any' });
    expect(state.labels).toHaveBeenCalledWith(['item-1100'], { itemType: 'all' });
    expect(state.props[0]).toMatchObject({
      itemsTotal: 1200,
      itemLabels: [{ id: 'item-1100', sku: 'SKU-1100', name: 'Sample 1100' }],
    });
  });

  it('asks for no labels when every mapped item is already loaded', async () => {
    state.mappings = [{ id: 'm1', item_id: 'item-3' }];
    render(await VendorMappingsPage());
    expect(state.labels).not.toHaveBeenCalled();
    expect(state.props[0]).toMatchObject({ itemLabels: [] });
  });

  it('a failed label read leaves the rows unlabelled, never an error page', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    state.labels.mockRejectedValue(new Error('statement timeout'));
    render(await VendorMappingsPage());
    expect(state.props[0]).toMatchObject({ itemLabels: [], itemsTotal: 1200 });
  });
});
