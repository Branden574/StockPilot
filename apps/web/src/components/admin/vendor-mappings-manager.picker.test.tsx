// @vitest-environment happy-dom
/**
 * Vendor mappings with more items than the page loads (docket F11 piece 1):
 * the item is found by the server, a mapping whose item is past the loaded
 * rows still shows its label, the offered set is the one the page always
 * offered, and the first-N-of-more sentence shows only when there are more.
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/vendor-item-mappings', () => ({
  upsertVendorItemMappingAction: vi.fn(),
  deleteVendorItemMappingAction: vi.fn(),
}));

import { VendorMappingsManager } from './vendor-mappings-manager';

const ALL = Array.from({ length: 1200 }, (_, i) => {
  const n = String(i).padStart(4, '0');
  return { id: `item-${n}`, sku: `SKU-${n}`, name: `Sample item ${n}` };
});
const LOADED = ALL.slice(0, 500);
const PAST = ALL[1100]!;

let requests: string[];
beforeEach(() => {
  requests = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      requests.push(input);
      const q = new URL(input, 'https://x.test').searchParams.get('q') ?? '';
      const items = ALL.filter((i) => i.sku.includes(q)).map((i) => ({
        ...i,
        barcode: null,
        item_type: 'product',
        unit_cost: 1,
        group_id: null,
        variant_size: null,
      }));
      return { ok: true, json: async () => ({ items, total: items.length }) } as unknown as Response;
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const MAPPING = {
  id: 'm1',
  vendor_id: 's1',
  item_id: PAST.id,
  vendor_item_number: '867474',
  vendor_product_number: null,
  auxiliary_number: null,
  vendor_description: null,
};

function renderManager(extra: Partial<React.ComponentProps<typeof VendorMappingsManager>> = {}) {
  return render(
    <VendorMappingsManager
      mappings={[MAPPING]}
      suppliers={[{ id: 's1', name: 'Test Supply Co' }]}
      items={LOADED}
      itemsTotal={1200}
      itemLabels={[PAST]}
      {...extra}
    />,
  );
}

describe('VendorMappingsManager with more items than the page loads', () => {
  it('a mapping whose item is past the loaded rows shows its label, not its id', () => {
    renderManager();
    const table = screen.getByRole('table');
    expect(within(table).getByText('SKU-1100 — Sample item 1100')).toBeInTheDocument();
    expect(within(table).queryByText(PAST.id)).toBeNull();
  });

  it('finds an item past the cut and chooses it, asking for the set vendor mappings always offered', async () => {
    const user = userEvent.setup();
    renderManager();
    await user.click(screen.getByLabelText('Internal item'));
    await user.type(screen.getByRole('combobox', { name: /search items/i }), 'SKU-1100');
    await user.click(await screen.findByRole('option', { name: /SKU-1100/ }));
    expect(screen.getByLabelText('Internal item')).toHaveTextContent('SKU-1100 — Sample item 1100');
    const params = new URL(requests.at(-1)!, 'https://x.test').searchParams;
    expect(params.get('expected')).toBe('any');
    expect(params.has('type')).toBe(false);
    expect(params.has('status')).toBe(false);
    expect(params.has('includeRentals')).toBe(false);
  });

  it('says the empty-box list is the first 500 of 1,200, and says nothing when it is all of them', async () => {
    const user = userEvent.setup();
    const { unmount } = renderManager();
    await user.click(screen.getByLabelText('Internal item'));
    expect(screen.getByText(/Showing the first 500 of 1,200 items\./)).toBeInTheDocument();
    unmount();
    renderManager({ items: LOADED, itemsTotal: 500 });
    await user.click(screen.getByLabelText('Internal item'));
    expect(screen.queryByText(/Showing the first/)).toBeNull();
  });
});
