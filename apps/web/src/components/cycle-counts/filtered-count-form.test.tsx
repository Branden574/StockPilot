// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The "Filter inventory" scope of Start a count (F14-5): the filter form, the
// preview's distinct states, the start (with its retry key), and the panel
// that replaces the form once the count is saved. All data here is made up.

const { startMock, assignMock, holderMock, ensureMock } = vi.hoisted(() => ({
  startMock: vi.fn(),
  assignMock: vi.fn(),
  holderMock: vi.fn(),
  ensureMock: vi.fn(),
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children: React.ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));
vi.mock('@/server/actions/cycle-counts', () => ({
  startCycleCountAction: startMock,
  assignCycleCountAction: assignMock,
  cycleCountAssigneeAction: holderMock,
}));
vi.mock('@/components/auth/step-up-modal', () => ({
  useStepUp: () => ({ ensure: ensureMock, modal: null }),
}));
// Radix Select does not open in happy-dom: a native select stands in, in the
// order the form draws them (warehouse first, then the assignee).
vi.mock('@/components/ui/select', () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value?: string;
    onValueChange?: (v: string) => void;
    children: React.ReactNode;
  }) => (
    <select data-testid="select" value={value ?? ''} onChange={(e) => onValueChange?.(e.target.value)}>
      <option value="">(none)</option>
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

import { FilteredCountForm } from './filtered-count-form';

const W1 = { id: '11111111-1111-4111-8111-111111111111', name: 'Main DC' };
const W2 = { id: '22222222-2222-4222-8222-222222222222', name: 'North DC' };
const DANA = { id: '33333333-3333-4333-8333-333333333333', name: 'Dana Reyes', email: 'dana@example.com' };
const LEO = { id: '44444444-4444-4444-8444-444444444444', name: 'Leo Park', email: 'leo@example.com' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function rows(n: number, from = 0) {
  return Array.from({ length: n }, (_, i) => ({
    id: `item-${from + i}`,
    name: `Example record ${from + i + 1}`,
    sku: `EX-${from + i + 1}`,
    itemType: i % 2 === 0 ? 'book' : 'product',
    quantityOnHand: i % 10,
    location: i === 0 ? null : 'A-01',
  }));
}

function page(over: Partial<Record<string, unknown>> = {}) {
  return {
    organizationId: 'org-1',
    total: 18,
    books: 7,
    items: 11,
    offset: 0,
    pageSize: 25,
    maxOffset: 100000,
    rows: rows(18),
    ...over,
  };
}

function json(body: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }),
  );
}

const fetchMock = vi.fn();

function previewCalls(): URL[] {
  return fetchMock.mock.calls
    .map((c) => new URL(String(c[0]), 'https://app.example.test'))
    .filter((u) => u.pathname === '/api/v1/cycle-counts/filter-preview');
}

function renderForm(props: Partial<React.ComponentProps<typeof FilteredCountForm>> = {}) {
  return render(
    <FilteredCountForm
      warehouses={[W1]}
      members={[DANA, LEO]}
      canAssign
      booksEnabled
      {...props}
    />,
  );
}

function preview() {
  return screen.getByTestId('count-filter-preview');
}

function startButton() {
  return screen.getByRole('button', { name: 'Start count' });
}

function okStart(over: Record<string, unknown> = {}) {
  return {
    ok: true,
    data: {
      id: 'cc-1',
      countNumber: 123,
      lineCount: 18,
      skipped: 0,
      assignedTo: null,
      criteria: { v: 1, kind: 'filter', warehouseId: W1.id, warehouseName: W1.name, types: 'both', below: 10 },
      books: 7,
      items: 11,
      replay: false,
      ...over,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('FilteredCountForm: the filters', () => {
  it('asks for a warehouse first and reads nothing until one is chosen', async () => {
    fetchMock.mockImplementation(() => json(page()));
    renderForm({ warehouses: [W1, W2] });
    expect(within(preview()).getByText('Choose a warehouse to see what will be counted.')).toBeTruthy();
    expect(startButton()).toBeDisabled();
    expect(previewCalls()).toHaveLength(0);
    fireEvent.change(screen.getAllByTestId('select')[0]!, { target: { value: W2.id } });
    await within(preview()).findByText('18 records to count · 7 books and 11 items.');
    expect(previewCalls()[0]!.searchParams.get('warehouseId')).toBe(W2.id);
  });

  it('starts at Items and books, Less than 10, and sends exactly those filters', async () => {
    fetchMock.mockImplementation(() => json(page()));
    renderForm();
    expect(screen.getByRole('radio', { name: 'Items and books' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Less than' })).toBeChecked();
    const units = screen.getByRole('textbox', { name: 'Units' });
    expect(units).toHaveValue('10');
    expect(units.getAttribute('inputmode')).toBe('numeric');
    await within(preview()).findByText('18 records to count · 7 books and 11 items.');
    const q = previewCalls()[0]!.searchParams;
    expect(q.get('warehouseId')).toBe(W1.id);
    expect(q.get('types')).toBe('both');
    expect(q.get('below')).toBe('10');
    expect(q.get('offset')).toBe('0');
  });

  it('sends no threshold for Any quantity, and the number field is off', async () => {
    fetchMock.mockImplementation(() => json(page()));
    const user = userEvent.setup();
    renderForm();
    await within(preview()).findByText(/records to count/);
    await user.click(screen.getByRole('radio', { name: 'Any quantity' }));
    expect(screen.getByRole('textbox', { name: 'Units' })).toBeDisabled();
    await waitFor(() => expect(previewCalls().at(-1)!.searchParams.has('below')).toBe(false));
  });

  it('sends Books only and Items only as chosen', async () => {
    fetchMock.mockImplementation(() => json(page()));
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole('radio', { name: 'Books only' }));
    await waitFor(() => expect(previewCalls().at(-1)!.searchParams.get('types')).toBe('books'));
    await user.click(screen.getByRole('radio', { name: 'Items only' }));
    await waitFor(() => expect(previewCalls().at(-1)!.searchParams.get('types')).toBe('items'));
  });

  it('with books off, offers no type choice and counts items', async () => {
    fetchMock.mockImplementation(() => json(page({ total: 11, books: 0, items: 11 })));
    renderForm({ booksEnabled: false });
    expect(screen.queryByRole('radio', { name: 'Books only' })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Items and books' })).toBeNull();
    expect(screen.getByText('Counts items in this warehouse.')).toBeTruthy();
    await within(preview()).findByText('11 records to count.');
    expect(previewCalls()[0]!.searchParams.get('types')).toBe('items');
  });

  it("gives the phone's notes example", () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    renderForm();
    expect(screen.getByLabelText(/Notes/).getAttribute('placeholder')).toBe(
      'e.g. Low-stock check · Warehouse A books',
    );
  });

  it('explains what the quantity filter leaves out', () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    renderForm();
    expect(
      screen.getByText(
        'Each record is checked on its own. A record at exactly this number is left out. Archived items are left out, including items archived automatically after they ran out. Items still waiting for their first delivery are left out too; Whole warehouse includes them.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('The count covers records in this warehouse only.')).toBeTruthy();
  });
});

describe('FilteredCountForm: the preview states are distinct', () => {
  it('invalid threshold: marks the field, says why, and sends no request', async () => {
    fetchMock.mockImplementation(() => json(page()));
    renderForm();
    await within(preview()).findByText(/records to count/);
    const before = previewCalls().length;
    for (const bad of ['abc', '0', '1000001', '9.5']) {
      fireEvent.change(screen.getByRole('textbox', { name: 'Units' }), { target: { value: bad } });
      const units = screen.getByRole('textbox', { name: 'Units' });
      expect(units.getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByText('Enter a whole number from 1 to 1,000,000.')).toBeTruthy();
      expect(within(preview()).getByText('Fix the quantity above to see what will be counted.')).toBeTruthy();
      expect(within(preview()).queryByRole('table')).toBeNull();
      expect(startButton()).toBeDisabled();
    }
    await new Promise((r) => setTimeout(r, 450));
    expect(previewCalls().length).toBe(before);
  });

  it('loading: a spinner and a sentence, no table, Start off', async () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    renderForm();
    expect(within(preview()).getByText('Finding matching records…')).toBeTruthy();
    expect(within(preview()).queryByRole('table')).toBeNull();
    expect(startButton()).toBeDisabled();
  });

  it('loading removes the earlier table when a filter changes', async () => {
    let n = 0;
    fetchMock.mockImplementation(() => (n++ === 0 ? json(page()) : new Promise(() => {})));
    const user = userEvent.setup();
    renderForm();
    await within(preview()).findByRole('table');
    await user.click(screen.getByRole('radio', { name: 'Books only' }));
    expect(within(preview()).queryByRole('table')).toBeNull();
    expect(within(preview()).getByText('Finding matching records…')).toBeTruthy();
  });

  it('failed: says so with Try again, which reads again', async () => {
    let n = 0;
    fetchMock.mockImplementation(() => (n++ === 0 ? Promise.reject(new TypeError('offline')) : json(page())));
    const user = userEvent.setup();
    renderForm();
    await within(preview()).findByText('Could not load the preview.');
    expect(within(preview()).getByText('Check your connection and try again.')).toBeTruthy();
    expect(startButton()).toBeDisabled();
    await user.click(within(preview()).getByRole('button', { name: 'Try again' }));
    await within(preview()).findByText('18 records to count · 7 books and 11 items.');
  });

  it("failed with the server's own sentence in place of the first one", async () => {
    fetchMock.mockImplementation(() =>
      json({ error: 'forbidden', message: 'You cannot count that warehouse.' }, 403),
    );
    renderForm();
    await within(preview()).findByText('You cannot count that warehouse.');
    expect(within(preview()).queryByText('Could not load the preview.')).toBeNull();
  });

  it("a changed workspace (409) shows the server's sentence, not a connection problem", async () => {
    fetchMock.mockImplementation(() =>
      json({ error: 'conflict', message: 'Your workspace changed in another tab. Reload this page.' }, 409),
    );
    renderForm();
    await within(preview()).findByText('Your workspace changed in another tab. Reload this page.');
    expect(within(preview()).queryByText('Check your connection and try again.')).toBeNull();
  });

  it('a signed-out session (401) says so, not a connection problem', async () => {
    fetchMock.mockImplementation(() => json({ error: 'unauthenticated' }, 401));
    renderForm();
    await within(preview()).findByText('Your session has ended. Sign in again to see what will be counted.');
    expect(within(preview()).queryByText('Check your connection and try again.')).toBeNull();
  });

  it('step-up owed: Confirm opens the step-up, and a confirmed session reads again', async () => {
    let n = 0;
    fetchMock.mockImplementation(() =>
      n++ === 0
        ? json(
            { error: 'forbidden', message: 'Re-authenticate.', details: { reason: 'aal2_required' } },
            403,
          )
        : json(page()),
    );
    ensureMock.mockResolvedValue(true);
    const user = userEvent.setup();
    renderForm();
    await within(preview()).findByText("Confirm it's you to see what will be counted.");
    expect(startButton()).toBeDisabled();
    await user.click(within(preview()).getByRole('button', { name: 'Confirm' }));
    expect(ensureMock).toHaveBeenCalledTimes(1);
    await within(preview()).findByText('18 records to count · 7 books and 11 items.');
  });

  it('set-up owed: links to setting up two-step verification', async () => {
    fetchMock.mockImplementation(() =>
      json({ error: 'forbidden', message: 'Set up.', details: { reason: 'mfa_required' } }, 403),
    );
    renderForm();
    await within(preview()).findByText('Set up two-step verification to see what will be counted.');
    expect(
      within(preview()).getByRole('link', { name: 'Set up two-step verification' }).getAttribute('href'),
    ).toBe('/dashboard/settings/security?enroll=1');
  });

  it('zero: names the warehouse and filters, and Start stays off', async () => {
    fetchMock.mockImplementation(() => json(page({ total: 0, books: 0, items: 0, rows: [] })));
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole('radio', { name: 'Books only' }));
    await within(preview()).findByText('Nothing to count');
    expect(
      within(preview()).getByText(
        'No records in Main DC match Books only · Under 10 units. Change the filters above, or choose another warehouse.',
      ),
    ).toBeTruthy();
    expect(startButton()).toBeDisabled();
  });

  it('results: the count of records, the table and the footnote, and Start on', async () => {
    fetchMock.mockImplementation(() => json(page()));
    renderForm();
    await within(preview()).findByText('18 records to count · 7 books and 11 items.');
    const table = within(preview()).getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Name',
      'SKU',
      'On hand',
      'Location',
    ]);
    const first = within(table).getAllByRole('row')[1]!;
    expect(within(first).getAllByRole('cell').map((c) => c.textContent)).toEqual([
      'Example record 1',
      'EX-1',
      '0',
      '—',
    ]);
    expect(
      within(preview()).getByText(
        'Quantities can change before you start. The count uses the quantities at the moment you select Start count.',
      ),
    ).toBeTruthy();
    expect(startButton()).toBeEnabled();
    expect(screen.getByTestId('count-filter-footer-total').textContent).toBe('18 records to count');
  });

  it('each state reads differently from every other', async () => {
    const answers: Array<() => Promise<Response>> = [
      () => json(page()),
      () => Promise.reject(new TypeError('offline')),
      () => json({ error: 'forbidden', message: 'x', details: { reason: 'aal2_required' } }, 403),
      () => json(page({ total: 0, books: 0, items: 0, rows: [] })),
      () => new Promise(() => {}),
    ];
    const seen = new Set<string>();
    for (const answer of answers) {
      fetchMock.mockReset();
      fetchMock.mockImplementation(answer);
      const { unmount } = renderForm();
      await new Promise((r) => setTimeout(r, 400));
      seen.add(preview().textContent ?? '');
      if (answer === answers[0]) {
        fireEvent.change(screen.getByRole('textbox', { name: 'Units' }), { target: { value: 'abc' } });
        seen.add(preview().textContent ?? '');
      }
      unmount();
    }
    expect(seen.size).toBe(6);
  });
});

describe('FilteredCountForm: paging', () => {
  it('pages 25 at a time with Previous and Next', async () => {
    fetchMock.mockImplementation((url: string) => {
      const offset = Number(new URL(url, 'https://x.test').searchParams.get('offset'));
      return json(page({ total: 48, offset, rows: rows(offset === 0 ? 25 : 23, offset) }));
    });
    const user = userEvent.setup();
    renderForm();
    await within(preview()).findByText('Showing 1–25 of 48');
    expect(within(preview()).getByRole('button', { name: 'Previous' })).toBeDisabled();
    await user.click(within(preview()).getByRole('button', { name: 'Next' }));
    await within(preview()).findByText('Showing 26–48 of 48');
    expect(previewCalls().at(-1)!.searchParams.get('offset')).toBe('25');
    expect(within(preview()).getByRole('button', { name: 'Next' })).toBeDisabled();
    await user.click(within(preview()).getByRole('button', { name: 'Previous' }));
    await within(preview()).findByText('Showing 1–25 of 48');
  });

  it('goes back to the first page when the set shrank below the page on screen', async () => {
    let total = 48;
    fetchMock.mockImplementation((url: string) => {
      const offset = Number(new URL(url, 'https://x.test').searchParams.get('offset'));
      const left = Math.max(0, Math.min(25, total - offset));
      return json(page({ total, offset, rows: rows(left, offset) }));
    });
    startMock.mockResolvedValue({ ok: false, error: { code: 'validation_error', message: 'Nothing matched.' } });
    const user = userEvent.setup();
    renderForm();
    await within(preview()).findByText('Showing 1–25 of 48');
    await user.click(within(preview()).getByRole('button', { name: 'Next' }));
    await within(preview()).findByText('Showing 26–48 of 48');
    total = 20;
    // A refused start reads the preview again, at the page on screen.
    await user.click(startButton());
    await within(preview()).findByText('20 records to count · 7 books and 11 items.');
    expect(within(preview()).queryByText(/Showing 26/)).toBeNull();
    expect(within(within(preview()).getByRole('table')).getAllByRole('row')).toHaveLength(21);
    expect(previewCalls().at(-1)!.searchParams.get('offset')).toBe('0');
  });

  it('stops at the furthest page and says every record will still be counted', async () => {
    fetchMock.mockImplementation((url: string) => {
      const offset = Number(new URL(url, 'https://x.test').searchParams.get('offset'));
      return json(page({ total: 100030, books: 30, items: 100000, offset, maxOffset: 25, rows: rows(25, offset) }));
    });
    const user = userEvent.setup();
    renderForm();
    await within(preview()).findByText('Showing 1–25 of 100,030');
    expect(within(preview()).queryByText(/The preview stops here/)).toBeNull();
    await user.click(within(preview()).getByRole('button', { name: 'Next' }));
    await within(preview()).findByText('Showing 26–50 of 100,030');
    expect(within(preview()).getByRole('button', { name: 'Next' })).toBeDisabled();
    expect(
      within(preview()).getByText('The preview stops here. All 100,030 records will still be counted.'),
    ).toBeTruthy();
  });
});

describe('FilteredCountForm: starting', () => {
  async function ready(props: Partial<React.ComponentProps<typeof FilteredCountForm>> = {}) {
    fetchMock.mockImplementation(() => json(page()));
    const utils = renderForm(props);
    await within(preview()).findByText('18 records to count · 7 books and 11 items.');
    return utils;
  }

  it('sends the filter, notes, assignee and a retry key', async () => {
    startMock.mockResolvedValue(okStart({ assignedTo: DANA.id }));
    const user = userEvent.setup();
    await ready();
    fireEvent.change(screen.getAllByTestId('select')[1]!, { target: { value: DANA.id } });
    await user.type(screen.getByLabelText(/Notes/), 'Low-stock check');
    await user.click(startButton());
    expect(startMock).toHaveBeenCalledTimes(1);
    const body = startMock.mock.calls[0]![0];
    expect(body).toEqual({
      scope: 'filter',
      filter: { warehouseId: W1.id, types: 'both', below: 10 },
      notes: 'Low-stock check',
      assignedTo: DANA.id,
      idempotencyKey: expect.stringMatching(UUID),
    });
  });

  it('a double click starts one count', async () => {
    let resolve!: (v: unknown) => void;
    startMock.mockImplementation(() => new Promise((r) => (resolve = r)));
    await ready();
    const button = startButton();
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start count' }));
    expect(startMock).toHaveBeenCalledTimes(1);
    await act(async () => resolve(okStart()));
    await screen.findByRole('heading', { name: 'Count CC-000123 started' });
    expect(startMock).toHaveBeenCalledTimes(1);
  });

  it('replaces the form with what was saved, who holds it, and the sheet', async () => {
    startMock.mockResolvedValue(okStart({ assignedTo: DANA.id }));
    const user = userEvent.setup();
    await ready();
    fireEvent.change(screen.getAllByTestId('select')[1]!, { target: { value: DANA.id } });
    await user.click(startButton());
    const panel = await screen.findByTestId('count-filter-started');
    expect(within(panel).getByRole('heading', { name: 'Count CC-000123 started' })).toBeTruthy();
    expect(within(panel).getByText('Main DC · Items and books · Under 10 units at start')).toBeTruthy();
    expect(within(panel).getByText('18 records saved.')).toBeTruthy();
    expect(within(panel).getByText('Assigned to Dana Reyes.')).toBeTruthy();
    expect(within(panel).getByRole('link', { name: 'Print count sheet' }).getAttribute('href')).toBe(
      '/api/cycle-counts/cc-1/pdf',
    );
    expect(within(panel).getByRole('link', { name: 'Open count' }).getAttribute('href')).toBe(
      '/dashboard/cycle-counts/cc-1',
    );
    expect(screen.queryByRole('button', { name: 'Start count' })).toBeNull();
  });

  // The 0042/0358 trigger sends the notification only when the assignee has
  // cycle count notifications on, so the panel never claims one was sent.
  it('never says the assignee was notified', async () => {
    startMock.mockResolvedValue(okStart({ assignedTo: DANA.id }));
    const user = userEvent.setup();
    await ready();
    fireEvent.change(screen.getAllByTestId('select')[1]!, { target: { value: DANA.id } });
    await user.click(startButton());
    const panel = await screen.findByTestId('count-filter-started');
    expect(within(panel).getByText('Assigned to Dana Reyes.')).toBeTruthy();
    expect(within(panel).queryByText(/notified/)).toBeNull();
  });

  // N75: the Assign to help, shared with Selected items, says the one case
  // the 0042/0358 trigger sends nothing.
  it('says under Assign to that the assignee is notified unless they turned that off', async () => {
    await ready();
    expect(
      screen.getByText(
        'The assignee is notified to start the count, unless they turned off cycle count notifications.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText('The assignee gets a notification to start the count.')).toBeNull();
  });

  it('says Unassigned when nobody was asked for', async () => {
    startMock.mockResolvedValue(okStart());
    const user = userEvent.setup();
    await ready();
    await user.click(startButton());
    const panel = await screen.findByTestId('count-filter-started');
    expect(within(panel).getByText('Unassigned.')).toBeTruthy();
  });

  it('says when stock moved between the preview and the start', async () => {
    startMock.mockResolvedValue(okStart({ lineCount: 17 }));
    const user = userEvent.setup();
    await ready();
    await user.click(startButton());
    const panel = await screen.findByTestId('count-filter-started');
    expect(
      within(panel).getByText(
        'The preview showed 18. Stock changed before the count started, so 17 records were saved.',
      ),
    ).toBeTruthy();
    expect(within(panel).queryByText('17 records saved.')).toBeNull();
  });

  it('offers the sheet in parts when the count is longer than one part', async () => {
    startMock.mockResolvedValue(okStart({ lineCount: 2500 }));
    fetchMock.mockImplementation(() => json(page({ total: 2500, books: 0, items: 2500 })));
    const user = userEvent.setup();
    renderForm();
    await within(preview()).findByText('2,500 records to count · 2,500 items.');
    await user.click(startButton());
    const panel = await screen.findByTestId('count-filter-started');
    expect(within(panel).queryByRole('link', { name: 'Print count sheet' })).toBeNull();
    expect(within(panel).getByRole('button', { name: /Print count sheet/ })).toBeTruthy();
  });

  it('a lost answer keeps the retry key, so starting again replays the same count', async () => {
    startMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    startMock.mockResolvedValueOnce(okStart({ replay: true }));
    const user = userEvent.setup();
    await ready();
    await user.click(startButton());
    expect(toast.error).toHaveBeenCalledWith(
      'We could not confirm the count started. Select Start count again: it will not make a second count.',
    );
    await user.click(startButton());
    const [first, second] = startMock.mock.calls.map((c) => c[0].idempotencyKey);
    expect(first).toMatch(UUID);
    expect(second).toBe(first);
    expect(await screen.findByRole('heading', { name: 'Count CC-000123 started' })).toBeTruthy();
  });

  it('still starting keeps the key; a changed filter or note makes a new one', async () => {
    startMock.mockResolvedValue({
      ok: false,
      error: {
        code: 'conflict',
        message:
          'The count is still starting. Wait a moment, then select Start count again: it will not make a second count.',
      },
    });
    const user = userEvent.setup();
    await ready();
    await user.click(startButton());
    expect(toast.error).toHaveBeenCalledWith(
      'The count is still starting. Wait a moment, then select Start count again: it will not make a second count.',
    );
    await user.click(startButton());
    await user.type(screen.getByLabelText(/Notes/), 'x');
    await user.click(startButton());
    const keys = startMock.mock.calls.map((c) => c[0].idempotencyKey);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('nothing matched at start: the sentence, the form kept, the preview read again', async () => {
    startMock.mockResolvedValue({
      ok: false,
      error: { code: 'validation_error', message: 'Nothing matched when the count started: Main DC.' },
    });
    const user = userEvent.setup();
    await ready();
    const before = previewCalls().length;
    await user.click(startButton());
    expect(toast.error).toHaveBeenCalledWith('Nothing matched when the count started: Main DC.');
    await waitFor(() => expect(previewCalls().length).toBeGreaterThan(before));
    expect(screen.getByRole('button', { name: 'Start count' })).toBeTruthy();
  });

  it('a start that owes a step-up asks for it, then starts with the same key', async () => {
    startMock.mockResolvedValueOnce({
      ok: false,
      error: { code: 'forbidden', message: 'Re-authenticate.', details: { reason: 'aal2_required' } },
    });
    startMock.mockResolvedValueOnce(okStart());
    ensureMock.mockResolvedValue(true);
    const user = userEvent.setup();
    await ready();
    await user.click(startButton());
    await screen.findByTestId('count-filter-started');
    expect(ensureMock).toHaveBeenCalledTimes(1);
    const [a, b] = startMock.mock.calls.map((c) => c[0].idempotencyKey);
    expect(b).toBe(a);
  });

  it('Start another count opens a fresh form with a new key', async () => {
    startMock.mockResolvedValue(okStart());
    const user = userEvent.setup();
    await ready();
    await user.click(startButton());
    await user.click(await screen.findByRole('button', { name: 'Start another count' }));
    await within(preview()).findByText('18 records to count · 7 books and 11 items.');
    await user.click(startButton());
    const [a, b] = startMock.mock.calls.map((c) => c[0].idempotencyKey);
    expect(b).not.toBe(a);
  });
});

describe('FilteredCountForm: assignment after the count is saved', () => {
  it('a failed assignment keeps the count and offers Try assigning again', async () => {
    fetchMock.mockImplementation(() => json(page()));
    startMock.mockResolvedValue(
      okStart({ assignedTo: null, assignError: 'That member cannot count this warehouse.' }),
    );
    assignMock.mockResolvedValue({ ok: true, data: { id: 'cc-1', assignedTo: DANA.id } });
    const user = userEvent.setup();
    renderForm();
    await within(preview()).findByText(/records to count/);
    fireEvent.change(screen.getAllByTestId('select')[1]!, { target: { value: DANA.id } });
    await user.click(startButton());
    const panel = await screen.findByTestId('count-filter-started');
    expect(
      within(panel).getByText(
        'The count was saved, but it could not be assigned to Dana Reyes. That member cannot count this warehouse. Nobody was notified.',
      ),
    ).toBeTruthy();
    // The choice is kept for the retry.
    expect(within(panel).getByTestId('select')).toHaveValue(DANA.id);
    await user.click(within(panel).getByRole('button', { name: 'Try assigning again' }));
    expect(assignMock).toHaveBeenCalledWith({ id: 'cc-1', assignedTo: DANA.id, expectedAssignee: null });
    await within(panel).findByText('Assigned to Dana Reyes.');
    expect(within(panel).queryByRole('button', { name: 'Try assigning again' })).toBeNull();
  });

  it('a retry that is refused says why and keeps the retry', async () => {
    fetchMock.mockImplementation(() => json(page()));
    startMock.mockResolvedValue(okStart({ assignedTo: null, assignError: 'First reason.' }));
    assignMock.mockResolvedValue({ ok: false, error: { code: 'validation_error', message: 'Second reason.' } });
    holderMock.mockResolvedValue({ ok: true, data: { assignedTo: null } });
    const user = userEvent.setup();
    renderForm();
    await within(preview()).findByText(/records to count/);
    fireEvent.change(screen.getAllByTestId('select')[1]!, { target: { value: DANA.id } });
    await user.click(startButton());
    const panel = await screen.findByTestId('count-filter-started');
    await user.click(within(panel).getByRole('button', { name: 'Try assigning again' }));
    await within(panel).findByText(
      'The count was saved, but it could not be assigned to Dana Reyes. Second reason. Nobody was notified.',
    );
    expect(within(panel).getByRole('button', { name: 'Try assigning again' })).toBeEnabled();
  });

  // REVIEW-1031 finding 1: a failed or unanswered assignment is not proof that
  // nobody holds the count. The panel asks who does before it says "Nobody was
  // notified." or offers another try.
  async function failedPanel(over: Record<string, unknown> = {}) {
    fetchMock.mockImplementation(() => json(page()));
    startMock.mockResolvedValue(okStart({ assignedTo: null, assignError: 'First reason.', ...over }));
    const user = userEvent.setup();
    renderForm();
    await within(preview()).findByText(/records to count/);
    fireEvent.change(screen.getAllByTestId('select')[1]!, { target: { value: DANA.id } });
    await user.click(startButton());
    return { user, panel: await screen.findByTestId('count-filter-started') };
  }

  it('a retry whose answer was lost shows who holds the count, with no retry', async () => {
    assignMock.mockRejectedValue(new TypeError('Failed to fetch'));
    holderMock.mockResolvedValue({ ok: true, data: { assignedTo: DANA.id } });
    const { user, panel } = await failedPanel();
    await user.click(within(panel).getByRole('button', { name: 'Try assigning again' }));
    await within(panel).findByText('Assigned to Dana Reyes.');
    expect(holderMock).toHaveBeenCalledWith({ id: 'cc-1' });
    expect(within(panel).queryByText(/Nobody was notified/)).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Try assigning again' })).toBeNull();
  });

  it('a retry refused because another manager assigned it shows that person', async () => {
    assignMock.mockResolvedValue({
      ok: false,
      error: { code: 'validation_error', message: 'Cycle count not found, or its assignee changed since you opened this page.' },
    });
    holderMock.mockResolvedValue({ ok: true, data: { assignedTo: LEO.id } });
    const { user, panel } = await failedPanel();
    await user.click(within(panel).getByRole('button', { name: 'Try assigning again' }));
    await within(panel).findByText('Assigned to Leo Park.');
    expect(within(panel).queryByText(/Nobody was notified/)).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Try assigning again' })).toBeNull();
  });

  it('when who holds it cannot be read, says neither and offers no retry', async () => {
    assignMock.mockRejectedValue(new TypeError('Failed to fetch'));
    holderMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const { user, panel } = await failedPanel();
    await user.click(within(panel).getByRole('button', { name: 'Try assigning again' }));
    await within(panel).findByText(
      'The count was saved, but we could not check who it is assigned to. Open the count to see who holds it before assigning it again.',
    );
    expect(within(panel).queryByText(/Nobody was notified/)).toBeNull();
    expect(within(panel).queryByText(/^Assigned to/)).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Try assigning again' })).toBeNull();
  });

  it('a start that could not confirm the assignment says neither', async () => {
    const { panel } = await failedPanel({ assignError: undefined, assignUnconfirmed: true });
    expect(
      within(panel).getByText(
        'The count was saved, but we could not check who it is assigned to. Open the count to see who holds it before assigning it again.',
      ),
    ).toBeTruthy();
    expect(within(panel).queryByText(/Nobody was notified/)).toBeNull();
    expect(within(panel).queryByText('Unassigned.')).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Try assigning again' })).toBeNull();
  });

  it('names someone outside the list truthfully', async () => {
    fetchMock.mockImplementation(() => json(page()));
    startMock.mockResolvedValue(okStart({ assignedTo: '55555555-5555-4555-8555-555555555555' }));
    const user = userEvent.setup();
    renderForm();
    await within(preview()).findByText(/records to count/);
    await user.click(startButton());
    const panel = await screen.findByTestId('count-filter-started');
    expect(within(panel).getByText('Assigned to a member of your organization.')).toBeTruthy();
  });
});
