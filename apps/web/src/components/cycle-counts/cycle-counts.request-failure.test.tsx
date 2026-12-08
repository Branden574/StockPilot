import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// B40: the cycle count screens set a busy state, awaited the action with no
// catch and cleared the state only when the action answered. A call that got
// no answer (offline, a dropped connection, a server failure, a deploy) left
// the spinner on for good and said nothing.

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/dashboard/cycle-counts/cc-1',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() },
}));
vi.mock('@/server/actions/cycle-counts', () => ({
  addCycleCountNoteAction: vi.fn(),
  assignCycleCountAction: vi.fn(),
  cancelCycleCountAction: vi.fn(),
  clearCycleCountLineAction: vi.fn(),
  postCycleCountAction: vi.fn(),
  recordCycleCountLineAction: vi.fn(),
  startCycleCountAction: vi.fn(),
}));
// A plain <select>, so the assignee can be picked without a pointer.
vi.mock('@/components/ui/select', () => ({
  Select: ({
    value,
    onValueChange,
    disabled,
    children,
  }: {
    value?: string;
    onValueChange?: (v: string) => void;
    disabled?: boolean;
    children: React.ReactNode;
  }) => (
    <select
      data-testid="select"
      value={value}
      disabled={disabled}
      onChange={(e) => onValueChange?.(e.target.value)}
    >
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));
// The embedded picker has its own suite; the confirm form is what is tested.
vi.mock('@/components/cycle-counts/count-item-picker', () => ({ CountItemPicker: () => null }));

import { toast } from 'sonner';

import { useCountSelection } from '@/lib/cycle-counts/use-count-selection';
import {
  addCycleCountNoteAction,
  assignCycleCountAction,
  cancelCycleCountAction,
  clearCycleCountLineAction,
  postCycleCountAction,
  recordCycleCountLineAction,
  startCycleCountAction,
} from '@/server/actions/cycle-counts';
import { offline, outOfDate } from '@/test/rejected-request';

import { CycleCountDetail } from './cycle-count-detail';
import { SelectionConfirm } from './selection-confirm';
import { StartCycleCountForm } from './start-cycle-count-form';

import type {
  CycleCountLineWithItem,
  CycleCountRow,
  CycleCountSummary,
} from '@/server/services/cycle-counts';

function header(status: string) {
  return {
    id: 'cc-1',
    count_number: 7,
    status,
    warehouse_id: null,
    notes: status === 'in_progress' ? null : 'Kept',
    assigned_to: null,
    started_at: '2026-07-01T00:00:00Z',
    completed_at: null,
  } as unknown as CycleCountRow;
}

const lines = [
  {
    id: 'line-1',
    counted_quantity: 4,
    expected_quantity: 5,
    item: { name: 'Widget', sku: 'W-1', barcode: null },
  },
  {
    id: 'line-2',
    counted_quantity: null,
    expected_quantity: 2,
    item: { name: 'Gadget', sku: 'G-1', barcode: null },
  },
] as unknown as CycleCountLineWithItem[];

const summary = { total: 2, counted: 1, varianceCount: 1, netDelta: -1 } as CycleCountSummary;

function props(status = 'in_progress') {
  return {
    header: header(status),
    lines,
    summary,
    page: 1,
    pageSize: 50,
    total: 2,
    search: '',
    filter: 'all' as const,
    canAdjust: true,
    canAssign: true,
    role: 'manager' as const,
    timeZone: 'America/Los_Angeles',
    members: [
      { id: '22222222-2222-4222-8222-222222222222', name: 'Pat Example', email: 'pat@example.com' },
    ],
  };
}

function rowFor(name: string): HTMLElement {
  const row = screen.getByText(name).closest('tr');
  if (!row) throw new Error(`no row for ${name}`);
  return row as HTMLElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  useCountSelection.getState().clear();
});

describe('a counted line when the request gets no answer', () => {
  it('saving says to try again on the line, puts the box back, and the box works again', async () => {
    vi.mocked(recordCycleCountLineAction).mockRejectedValueOnce(offline());
    render(<CycleCountDetail {...props()} />);
    const row = rowFor('Gadget');
    const input = within(row).getByPlaceholderText('—') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '7' } });
    fireEvent.blur(input);

    const sentence = "We couldn't save the count. Check your connection and try again.";
    await waitFor(() => expect(within(row).getByRole('alert')).toHaveTextContent(sentence));
    expect(toast.error).toHaveBeenCalledWith(sentence);
    // Back to the server's value (uncounted), and nothing is drawn again.
    await waitFor(() => expect(input.value).toBe(''));
    expect(router.refresh).not.toHaveBeenCalled();
    await waitFor(() => expect(input).toBeEnabled());
  });

  it('a page older than the server says to reload', async () => {
    vi.mocked(recordCycleCountLineAction).mockRejectedValueOnce(outOfDate());
    render(<CycleCountDetail {...props()} />);
    const row = rowFor('Gadget');
    const input = within(row).getByPlaceholderText('—') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '7' } });
    fireEvent.blur(input);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "StockPilot was updated since this page was opened, so we couldn't save the count. Reload the page, then try again.",
      ),
    );
  });

  it('clearing says to try again on the line and keeps the saved count', async () => {
    vi.mocked(clearCycleCountLineAction).mockRejectedValueOnce(offline());
    render(<CycleCountDetail {...props()} />);
    const row = rowFor('Widget');
    fireEvent.click(within(row).getByRole('button', { name: 'Clear count' }));

    const sentence = "We couldn't clear the count. Check your connection and try again.";
    await waitFor(() => expect(within(row).getByRole('alert')).toHaveTextContent(sentence));
    expect(toast.error).toHaveBeenCalledWith(sentence);
    expect((within(row).getByPlaceholderText('—') as HTMLInputElement).value).toBe('4');
    expect(router.refresh).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(within(row).getByRole('button', { name: 'Clear count' })).toBeEnabled(),
    );
  });
});

describe('closing a count when the request gets no answer', () => {
  it('Cancel count says to check the count, inside the open question too', async () => {
    vi.mocked(cancelCycleCountAction).mockRejectedValueOnce(offline());
    render(<CycleCountDetail {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel count' }));
    const dialog = await screen.findByRole('dialog', { name: 'Cancel this cycle count?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel count' }));

    const sentence =
      "We couldn't confirm that the count was cancelled. Check the count before trying again.";
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(sentence));
    expect(toast.error).toHaveBeenCalledWith(sentence);
    expect(toast.success).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Cancel count' })).toBeEnabled(),
    );
  });

  it('Post adjustments says to check the count, inside the open review too', async () => {
    vi.mocked(postCycleCountAction).mockRejectedValueOnce(offline());
    render(<CycleCountDetail {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Review & post' }));
    const dialog = await screen.findByRole('dialog', { name: 'Post this count?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Post adjustments' }));

    const sentence =
      "We couldn't confirm that the count was posted. Check the count before trying again.";
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(sentence));
    expect(toast.error).toHaveBeenCalledWith(sentence);
    expect(toast.success).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Post adjustments' })).toBeEnabled(),
    );
  });
});

describe('assigning a count when the request gets no answer', () => {
  it('says to check the count, and the picker works again', async () => {
    vi.mocked(assignCycleCountAction).mockRejectedValueOnce(offline());
    render(<CycleCountDetail {...props()} />);
    const picker = screen
      .getAllByTestId('select')
      .find((s) => within(s).queryByText('Pat Example'));
    if (!picker) throw new Error('no assignee picker');
    fireEvent.change(picker, { target: { value: '22222222-2222-4222-8222-222222222222' } });
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the count was assigned. Check the count before trying again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    await waitFor(() => expect(picker).toBeEnabled());
  });
});

describe('adding a note to a finished count when the request gets no answer', () => {
  it('says to check the notes, keeps the text, and Add note works again', async () => {
    vi.mocked(addCycleCountNoteAction).mockRejectedValueOnce(offline());
    render(<CycleCountDetail {...props('completed')} />);
    fireEvent.change(screen.getByLabelText('Add a note'), { target: { value: 'Late find' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    expect((await within(screen.getByTestId('count-notes')).findByRole('alert')).textContent).toBe(
      "We couldn't confirm that the note was added. Check the count's notes before trying again.",
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Add a note') as HTMLTextAreaElement).value).toBe('Late find');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add note' })).toBeEnabled());
  });
});

describe('starting a count when the request gets no answer', () => {
  const sentence =
    "We couldn't confirm that the count was started. Check the list of cycle counts before trying again.";

  it('the whole-warehouse form says to check the list, stays, and Start count works again', async () => {
    vi.mocked(startCycleCountAction).mockRejectedValueOnce(offline());
    render(<StartCycleCountForm warehouses={[{ id: 'w1', name: 'Main DC' }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start count' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence));
    expect(router.push).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start count' })).toBeEnabled());
  });

  it('the selected-items form says the same and keeps the picked items', async () => {
    vi.mocked(startCycleCountAction).mockRejectedValueOnce(offline());
    useCountSelection
      .getState()
      .add([{ id: 'a', sku: 'SP-A', name: 'Alpha Charger', itemType: 'product' }]);
    render(
      <SelectionConfirm
        members={[]}
        canAssign={false}
        warehouses={[{ id: 'w1', name: 'Main DC' }]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Start count' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence));
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.getByText('Alpha Charger')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start count' })).toBeEnabled());
  });
});
