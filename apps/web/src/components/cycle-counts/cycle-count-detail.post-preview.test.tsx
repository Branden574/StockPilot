import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// F8-1: the Post confirm lists each line with a difference and the place its
// stock lands, so the person posting sees where the adjustments go before
// anything is posted. Made-up data only.

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/dashboard/cycle-counts/cc-1',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/cycle-counts', () => ({
  addCycleCountNoteAction: vi.fn(),
  assignCycleCountAction: vi.fn(),
  cancelCycleCountAction: vi.fn(),
  clearCycleCountLineAction: vi.fn(),
  postCycleCountAction: vi.fn(),
  recordCycleCountLineAction: vi.fn(),
}));

import { CycleCountDetail } from './cycle-count-detail';

import type {
  CycleCountLineWithItem,
  CycleCountPostPreview,
  CycleCountRow,
  CycleCountSummary,
} from '@/server/services/cycle-counts';

const header = {
  id: 'cc-1',
  status: 'in_progress',
  warehouse_id: null,
  notes: null,
  assigned_to: null,
  started_at: '2026-07-01T00:00:00Z',
  completed_at: null,
} as unknown as CycleCountRow;

const lines = [
  {
    id: 'line-1',
    counted_quantity: 4,
    expected_quantity: 5,
    item: { name: 'Widget', sku: 'W-1', barcode: null },
  },
] as unknown as CycleCountLineWithItem[];

const summary = { total: 3, counted: 3, varianceCount: 3, netDelta: 2 } as CycleCountSummary;

const base = {
  header,
  lines,
  summary,
  page: 1,
  pageSize: 50,
  total: 1,
  search: '',
  filter: 'all' as const,
  canAdjust: true,
  canAssign: true,
  role: 'manager' as const,
};

function openPost() {
  fireEvent.click(screen.getByRole('button', { name: 'Review & post' }));
  return screen.findByRole('dialog', { name: 'Post this count?' });
}

describe('Post this count? shows where the stock goes', () => {
  const postPreview: CycleCountPostPreview = {
    total: 3,
    lines: [
      { lineId: 'l1', name: 'Widget', sku: 'W-1', delta: 3, lands: { type: 'rack', name: 'Rack A-12' } },
      { lineId: 'l2', name: 'Gadget', sku: 'G-1', delta: 2, lands: { type: 'staging' } },
      { lineId: 'l3', name: 'Gizmo', sku: 'Z-1', delta: -3, lands: { type: 'staging' } },
    ],
  };

  it('lists each line with its difference and where it lands', async () => {
    render(<CycleCountDetail {...base} postPreview={postPreview} />);
    const dialog = await openPost();
    const list = within(dialog).getByRole('list', { name: 'Where the adjustments land' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent('Widget');
    expect(rows[0]).toHaveTextContent('W-1');
    expect(rows[0]).toHaveTextContent('+3');
    expect(rows[0]).toHaveTextContent('Rack A-12');
    expect(rows[1]).toHaveTextContent('+2');
    expect(rows[1]).toHaveTextContent('Staging');
    expect(rows[2]).toHaveTextContent('-3');
    expect(rows[2]).toHaveTextContent('Staging first, then racks');
  });

  it('says how many more adjustments are not listed', async () => {
    render(
      <CycleCountDetail {...base} postPreview={{ ...postPreview, total: 120 }} />,
    );
    const dialog = await openPost();
    expect(dialog).toHaveTextContent('and 117 more adjustments not shown');
  });

  it('draws no list when the page gave none, and the dialog reads as before', async () => {
    render(<CycleCountDetail {...base} />);
    const dialog = await openPost();
    expect(within(dialog).queryByRole('list', { name: 'Where the adjustments land' })).toBeNull();
    expect(dialog).toHaveTextContent('This will post 3 adjustments');
  });

  it('a line with no known place says nothing about one', async () => {
    render(
      <CycleCountDetail
        {...base}
        postPreview={{
          total: 1,
          lines: [{ lineId: 'l1', name: 'Widget', sku: 'W-1', delta: 1, lands: null }],
        }}
      />,
    );
    const dialog = await openPost();
    const row = within(dialog).getAllByRole('listitem')[0]!;
    expect(row).toHaveTextContent('Widget');
    expect(row).not.toHaveTextContent('Staging');
  });
});
