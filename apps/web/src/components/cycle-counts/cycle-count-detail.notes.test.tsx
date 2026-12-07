import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Notes on a finished count: every note already written is visible, and a
// person who may write to the count can add one more (append-only). Run in
// both looks: the rollout flag decides Classic or the newer look; the notes
// are the same element in each.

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

import { addCycleCountNoteAction } from '@/server/actions/cycle-counts';

import { CycleCountDetail } from './cycle-count-detail';

import type {
  CycleCountLineWithItem,
  CycleCountRow,
  CycleCountSummary,
} from '@/server/services/cycle-counts';

function header(status: string, notes: string | null) {
  return {
    id: 'cc-1',
    count_number: 7,
    status,
    warehouse_id: null,
    notes,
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
    reason: 'Damaged',
    notes: 'Two boxes crushed <b>not bold</b>',
    counted_at: '2026-07-01T17:05:00Z',
    item: { name: 'Widget', sku: 'W-1', barcode: null },
  },
  {
    id: 'line-2',
    counted_quantity: 2,
    expected_quantity: 2,
    reason: null,
    notes: null,
    counted_at: '2026-07-01T17:06:00Z',
    item: { name: 'Gadget', sku: 'G-1', barcode: null },
  },
] as unknown as CycleCountLineWithItem[];

const summary = { total: 2, counted: 2, varianceCount: 1, netDelta: -1 } as CycleCountSummary;

function props(status: string, notes: string | null, over = {}) {
  return {
    header: header(status, notes),
    lines,
    summary,
    page: 1,
    pageSize: 50,
    total: 2,
    search: '',
    filter: 'all' as const,
    canAssign: false,
    canAdjust: true,
    role: 'manager' as const,
    timeZone: 'America/Los_Angeles',
    titleId: 't',
    ...over,
  };
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllEnvs());

for (const look of ['off', 'default'] as const) {
  describe(`notes on a finished count (look: ${look})`, () => {
    beforeEach(() => vi.stubEnv('NEXT_PUBLIC_LIQUID_GLASS', look));

    for (const status of ['completed', 'canceled']) {
      it(`${status}: the count's notes and each line's reason and note show; a line without any shows nothing extra`, () => {
        render(
          <CycleCountDetail {...props(status, 'First note\n\n[Dec 1, 2026 · Sam] Second note')} />,
        );
        const text = screen.getByTestId('count-notes-text');
        expect(text.textContent).toBe('First note\n\n[Dec 1, 2026 · Sam] Second note');
        const lineNotes = screen.getAllByTestId('count-line-notes');
        expect(lineNotes).toHaveLength(1);
        expect(lineNotes[0]!.textContent).toContain('Reason: Damaged');
        expect(lineNotes[0]!.textContent).toContain('Note: Two boxes crushed <b>not bold</b>');
        expect(lineNotes[0]!.textContent).toContain('Counted');
        expect(lineNotes[0]!.querySelector('b')).toBeNull();
      });
    }

    it('an open count shows no notes card and no line notes', () => {
      render(<CycleCountDetail {...props('in_progress', 'Open note')} />);
      expect(screen.queryByTestId('count-notes')).toBeNull();
      expect(screen.queryByTestId('count-line-notes')).toBeNull();
    });

    it('add control only for a person who may write; a read-only visitor still sees the notes', () => {
      const { unmount } = render(
        <CycleCountDetail {...props('completed', 'Kept', { canAdjust: false })} />,
      );
      expect(screen.getByTestId('count-notes-text').textContent).toBe('Kept');
      expect(screen.queryByLabelText('Add a note')).toBeNull();
      unmount();
      render(<CycleCountDetail {...props('completed', 'Kept')} />);
      expect(screen.getByLabelText('Add a note')).toBeTruthy();
    });

    it('no notes and no right to add: no card at all', () => {
      render(<CycleCountDetail {...props('completed', null, { canAdjust: false })} />);
      expect(screen.queryByTestId('count-notes')).toBeNull();
    });

    it('adding shows the new note at once, clears the box, and sends the trimmed text', async () => {
      vi.mocked(addCycleCountNoteAction).mockResolvedValue({
        ok: true,
        data: { notes: 'Kept\n\n[Dec 1, 2026 · Sam] Late find' },
      } as never);
      render(<CycleCountDetail {...props('completed', 'Kept')} />);
      fireEvent.change(screen.getByLabelText('Add a note'), { target: { value: '  Late find  ' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
      await waitFor(() =>
        expect(screen.getByTestId('count-notes-text').textContent).toContain('Late find'),
      );
      expect(addCycleCountNoteAction).toHaveBeenCalledWith({ id: 'cc-1', text: 'Late find' });
      expect((screen.getByLabelText('Add a note') as HTMLTextAreaElement).value).toBe('');
    });

    it('a refusal is said in a plain sentence and the box keeps the text', async () => {
      vi.mocked(addCycleCountNoteAction).mockResolvedValue({
        ok: false,
        error: { code: 'forbidden', message: 'You cannot modify this count.' },
      } as never);
      render(<CycleCountDetail {...props('canceled', null)} />);
      fireEvent.change(screen.getByLabelText('Add a note'), { target: { value: 'Hello' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
      expect((await screen.findByRole('alert')).textContent).toBe('You cannot modify this count.');
      expect((screen.getByLabelText('Add a note') as HTMLTextAreaElement).value).toBe('Hello');
    });
  });
}
