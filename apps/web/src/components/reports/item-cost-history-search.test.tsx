// @vitest-environment happy-dom
/**
 * The item cost history picker with more items than the page loads (docket
 * F11 piece 1): an item past the loaded rows is found by the server and
 * opened, the request asks for every type, status and rental, and the
 * first-N-of-more sentence shows only when there are more.
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => new URLSearchParams('since=2026-01-01'),
}));

import { ItemCostHistorySearch } from './item-cost-history-search';

const ALL = Array.from({ length: 1200 }, (_, i) => {
  const n = String(i).padStart(4, '0');
  return { id: `item-${n}`, sku: `SKU-${n}`, name: `Sample item ${n}` };
});
const LOADED = ALL.slice(0, 1000);
const PAST = ALL[1100]!;

let requests: string[];
beforeEach(() => {
  push.mockClear();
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

describe('ItemCostHistorySearch with more items than the page loads', () => {
  it('finds an item past the cut, opens it, and keeps the date window', async () => {
    const user = userEvent.setup();
    render(<ItemCostHistorySearch items={LOADED} itemsTotal={1200} selectedItem={null} />);
    await user.click(screen.getByRole('button', { name: /search by sku or name/i }));
    await user.type(screen.getByRole('combobox', { name: /search items/i }), 'SKU-1100');
    await user.click(await screen.findByRole('option', { name: /SKU-1100/ }));
    expect(push).toHaveBeenCalledWith(
      `/dashboard/reports/item-cost-history?itemId=${PAST.id}&since=2026-01-01`,
    );
    const p = new URL(requests.at(-1)!, 'https://x.test').searchParams;
    expect(p.getAll('type')).toEqual(['all']);
    expect(p.get('status')).toBe('all');
    expect(p.get('includeRentals')).toBe('1');
  });

  it('shows the item the page was opened on, even one past the loaded rows', () => {
    render(<ItemCostHistorySearch items={LOADED} itemsTotal={1200} selectedItem={PAST} />);
    expect(screen.getByRole('button', { name: /SKU-1100 · Sample item 1100/ })).toBeInTheDocument();
  });

  it('says the empty-box list is the first 1,000 of 1,200, and nothing when it is all of them', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<ItemCostHistorySearch items={LOADED} itemsTotal={1200} selectedItem={null} />);
    await user.click(screen.getByRole('button', { name: /search by sku or name/i }));
    expect(screen.getByText(/Showing the first 1,000 of 1,200 items\./)).toBeInTheDocument();
    unmount();
    render(<ItemCostHistorySearch items={LOADED} itemsTotal={1000} selectedItem={null} />);
    await user.click(screen.getByRole('button', { name: /search by sku or name/i }));
    expect(screen.queryByText(/Showing the first/)).toBeNull();
  });
});
