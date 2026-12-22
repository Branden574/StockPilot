import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Unit-of-measure conversions with more items than the page loads (docket F11
 * piece 1): the page passes how many items there are and the labels, read by
 * id as the member, of the converted items the loaded rows do not hold.
 */

const state = vi.hoisted(() => ({
  conversions: [] as Array<Record<string, unknown>>,
  props: [] as Array<Record<string, unknown>>,
  list: vi.fn(),
  labels: vi.fn(),
}));
vi.mock('@/server/services/inventory', () => ({
  InventoryService: { forCurrentUser: async () => ({ list: state.list, lineLabelsByIds: state.labels }) },
}));
vi.mock('@/server/services/uom-conversions', () => ({
  UomConversionsService: {
    forCurrentUser: async () => ({
      list: async () => ({ conversions: state.conversions, reachedLimit: false }),
    }),
  },
}));
vi.mock('@/lib/nav-labels', () => ({ effectiveNavLabel: vi.fn(async (_h: string, f: string) => f) }));
vi.mock('@/components/admin/uom-conversions-manager', () => ({
  UomConversionsManager: (props: Record<string, unknown>) => {
    state.props.push(props);
    return null;
  },
}));

import UomConversionsAdminPage from './page';

const LOADED = Array.from({ length: 500 }, (_, i) => ({ id: `item-${i}`, sku: `SKU-${i}`, name: `Sample ${i}` }));
const conv = (id: string, item_id: string) => ({
  id,
  item_id,
  from_uom: 'PK',
  to_uom: 'EA',
  numerator: 24,
  denominator: 1,
  rounding_rule: 'exact',
});

beforeEach(() => {
  vi.clearAllMocks();
  state.props.length = 0;
  state.list.mockResolvedValue({ items: LOADED, total: 1200 });
  state.labels.mockResolvedValue([{ id: 'item-1100', sku: 'SKU-1100', name: 'Sample 1100' }]);
  state.conversions = [conv('u1', 'item-3'), conv('u2', 'item-1100')];
});

describe('UomConversionsAdminPage items', () => {
  it('reads the same set as before, passes the total, and labels converted items past the loaded rows by id', async () => {
    render(await UomConversionsAdminPage());
    expect(state.list).toHaveBeenCalledWith({ limit: 500 });
    expect(state.labels).toHaveBeenCalledWith(['item-1100'], { itemType: 'all' });
    expect(state.props[0]).toMatchObject({
      itemsTotal: 1200,
      itemLabels: [{ id: 'item-1100', sku: 'SKU-1100', name: 'Sample 1100' }],
    });
  });

  it('a failed label read leaves the rows unlabelled, never an error page', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    state.labels.mockRejectedValue(new Error('statement timeout'));
    render(await UomConversionsAdminPage());
    expect(state.props[0]).toMatchObject({ itemLabels: [], itemsTotal: 1200 });
  });
});
