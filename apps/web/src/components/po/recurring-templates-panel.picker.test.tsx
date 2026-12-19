// @vitest-environment happy-dom
/**
 * Recurring purchase order templates with more items than the page loads
 * (docket F11 piece 1): a line's item is found by the server, a saved line
 * pointing past the loaded rows keeps its label, the request asks for the set
 * a purchase order offers, and the first-N-of-more sentence shows only when
 * there are more.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/server/actions/recurring-pos', () => ({
  setRecurringTemplateEnabledAction: vi.fn(),
  createRecurringTemplateAction: vi.fn(),
  updateRecurringTemplateAction: vi.fn(),
  deleteRecurringTemplateAction: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));

import { RecurringTemplatesPanel, type RecurringTemplateRow } from './recurring-templates-panel';

const ALL = Array.from({ length: 1200 }, (_, i) => {
  const n = String(i).padStart(4, '0');
  return { id: `item-${n}`, sku: `SKU-${n}`, name: `Sample item ${n}`, unit_cost: 3 };
});
const LOADED = ALL.slice(0, 1000);
const PAST = ALL[1150]!;

const TEMPLATE: RecurringTemplateRow = {
  id: 'tpl-1',
  name: 'Weekly Supplies',
  supplier_id: null,
  destination_location_id: null,
  enabled: true,
  cadence: 'weekly',
  custom_days: null,
  send_mode: 'draft',
  max_auto_send_cents: null,
  line_items: [{ itemId: PAST.id, quantityOrdered: 2, unitCost: 10 }],
  notes: null,
  last_run_at: null,
  next_run_at: new Date().toISOString(),
};

const PROPS = {
  initial: [TEMPLATE],
  items: LOADED,
  itemsTotal: 1200,
  suppliers: [],
  locations: [],
  entitled: true,
  seed: null,
};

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
        group_id: null,
        variant_size: null,
      }));
      return { ok: true, json: async () => ({ items, total: items.length }) } as unknown as Response;
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('RecurringTemplatesPanel with more items than the page loads', () => {
  it('a saved line whose item is past the loaded rows shows the label the page resolved by id', () => {
    render(
      <RecurringTemplatesPanel
        {...PROPS}
        lineLabels={[{ id: PAST.id, name: PAST.name, sku: PAST.sku, deleted: false, kitStock: false }]}
      />,
    );
    fireEvent.click(screen.getByText('Edit'));
    expect(screen.getByLabelText('Item')).toHaveTextContent(`${PAST.name} (${PAST.sku})`);
  });

  it('finds an item past the cut, chooses it, takes its cost, and asks for the purchase order set', async () => {
    const user = userEvent.setup();
    render(<RecurringTemplatesPanel {...PROPS} />);
    await user.click(screen.getByText('Edit'));
    await user.click(screen.getByLabelText('Item'));
    // One change, not eight keystrokes: 1,000 loaded rows redraw on each.
    fireEvent.change(screen.getByRole('combobox', { name: /search items/i }), {
      target: { value: 'SKU-1150' },
    });
    await user.click(await screen.findByRole('option', { name: /SKU-1150/ }));
    expect(screen.getByLabelText('Item')).toHaveTextContent(`${PAST.name} — ${PAST.sku}`);
    expect(screen.getByLabelText('Unit cost')).toHaveValue(3);
    const p = new URL(requests.at(-1)!, 'https://x.test').searchParams;
    expect(p.getAll('type')).toEqual(['product', 'book']);
    expect(p.get('expected')).toBe('any');
    expect(p.get('bundles')).toBe('exclude');
  });

  it('says the empty-box list is the first 1,000 of 1,200, and nothing when it is all of them', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<RecurringTemplatesPanel {...PROPS} />);
    await user.click(screen.getByText('Edit'));
    await user.click(screen.getByLabelText('Item'));
    expect(screen.getByText(/Showing the first 1,000 of 1,200 items\./)).toBeInTheDocument();
    unmount();
    render(<RecurringTemplatesPanel {...PROPS} itemsTotal={1000} />);
    await user.click(screen.getByText('Edit'));
    await user.click(screen.getByLabelText('Item'));
    expect(screen.queryByText(/Showing the first/)).toBeNull();
  });
});
