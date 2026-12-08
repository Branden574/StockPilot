import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandPalette } from './command-palette';
import type { ShellAccess } from './keyboard-shortcuts';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, prefetch: vi.fn() }),
}));

/** Every module these lead into, switched on. */
const MODULES = ['books', 'purchase_orders', 'cycle_counts', 'orders', 'suppliers', 'procedures'];
/** Someone who can open everything: the owner of an organization with every module. */
const OWNER: ShellAccess = { role: 'owner', enabledModules: MODULES };
const as = (role: ShellAccess['role'], more: Partial<ShellAccess> = {}): ShellAccess => ({
  role,
  enabledModules: MODULES,
  ...more,
});

/**
 * CONFLICTS D10: a purchase order found by the palette printed its raw status
 * key, capitalised ("Expected_inbound", "Partially_received"). It now says what
 * the PO list says ("Expected", "Partial").
 */
describe('CommandPalette purchase-order hits', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              items: [],
              purchaseOrders: [
                { id: 'p1', poNumber: 'PO-1042', status: 'expected_inbound' },
                { id: 'p2', poNumber: 'PO-1043', status: 'partially_received' },
              ],
              suppliers: [],
              warehouses: [],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    push.mockReset();
  });

  it('shows each PO status in its label, never the raw key, and opens the PO', async () => {
    render(<CommandPalette open onOpenChange={() => {}} access={OWNER} />);
    fireEvent.change(screen.getByPlaceholderText(/Search items, POs, suppliers/), {
      target: { value: 'PO-10' },
    });
    expect(await screen.findByText('PO-1042', undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByText('Expected')).toBeInTheDocument();
    expect(screen.getByText('Partial')).toBeInTheDocument();
    expect(screen.queryByText(/expected_inbound|partially_received/i)).toBeNull();

    fireEvent.click(screen.getByText('PO-1042'));
    expect(push).toHaveBeenCalledWith('/dashboard/purchase-orders/p1');
  });
});

/**
 * A member who must set up an authenticator first: /api/search answers 403
 * (mfa_required) and the palette shows no results, only its navigation, and
 * nothing breaks.
 */
describe('CommandPalette when the search is refused', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: 'mfa_required' }), {
            status: 403,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows no search results and keeps the dialog working', async () => {
    render(<CommandPalette open onOpenChange={() => {}} access={OWNER} />);
    const input = screen.getByPlaceholderText(/Search items, POs, suppliers/);
    fireEvent.change(input, { target: { value: 'kettle' } });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1), { timeout: 3000 });
    // The spinner stops: the refusal ends the search, it does not hang it.
    await waitFor(() => expect(document.querySelector('.animate-spin')).toBeNull());
    const headings = [...document.querySelectorAll('[cmdk-group-heading]')].map(
      (h) => h.textContent,
    );
    for (const hits of ['Items', 'Purchase orders', 'Suppliers', 'Warehouses']) {
      expect(headings).not.toContain(hits);
    }
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(input).toHaveValue('kettle');
  });
});

/**
 * B8: the search box had only its grey hint, which a screen reader does not
 * treat as a name. It is now named.
 */
describe('CommandPalette search box', () => {
  it('is named "Search StockPilot" for a screen reader, and keeps its hint', () => {
    render(<CommandPalette open onOpenChange={() => {}} access={OWNER} />);
    const input = screen.getByRole('combobox', { name: 'Search StockPilot' });
    expect(input).toBe(screen.getByPlaceholderText(/Search items, POs, suppliers/));
  });
});

/**
 * B11 part 4d: "Jump to" and "Quick actions" were two fixed lists, the same
 * for everyone, and a page then sent away the people it does not let in. The
 * lists now hold only what the person can open.
 */
describe('CommandPalette lists only what the person can open', () => {
  const group = (heading: string) => {
    const h = [...document.querySelectorAll('[cmdk-group-heading]')].find(
      (el) => el.textContent === heading,
    );
    if (!h) return null;
    return [...h.parentElement!.querySelectorAll('[cmdk-item]')].map((el) => el.textContent);
  };
  const show = (access: ShellAccess) =>
    render(<CommandPalette open onOpenChange={() => {}} access={access} />);

  const ALL_PAGES = [
    'Overview',
    'Inventory items',
    'Books',
    'Categories',
    'Movements',
    'Purchase orders',
    'Suppliers',
    'Locations',
    'Cycle counts',
    'Procedures',
    'Reports',
    'Team',
    'Settings',
  ];

  it('an owner with every module sees every page and action', () => {
    show(OWNER);
    expect(group('Jump to')).toEqual(ALL_PAGES);
    expect(group('Quick actions')).toEqual(['New item', 'New purchase order', 'New cycle count']);
  });

  it('a view-only member: no Movements, Cycle counts, Reports or Team, and no Quick actions', () => {
    show(as('viewer'));
    expect(group('Jump to')).toEqual([
      'Overview',
      'Inventory items',
      'Books',
      'Categories',
      'Purchase orders',
      'Suppliers',
      'Locations',
      'Procedures',
      'Settings',
    ]);
    expect(group('Quick actions')).toBeNull();
  });

  it('staff: no Movements or Team, and New item alone', () => {
    show(as('staff'));
    expect(group('Jump to')).toEqual(
      ALL_PAGES.filter((label) => label !== 'Movements' && label !== 'Team'),
    );
    expect(group('Quick actions')).toEqual(['New item']);
  });

  it('a manager: everything but Team', () => {
    show(as('manager'));
    expect(group('Jump to')).toEqual(ALL_PAGES.filter((label) => label !== 'Team'));
    expect(group('Quick actions')).toEqual(['New item', 'New purchase order', 'New cycle count']);
  });

  it('a module that is off: its pages and actions are not listed, even for the owner', () => {
    show(as('owner', { enabledModules: [] }));
    expect(group('Jump to')).toEqual([
      'Overview',
      'Inventory items',
      'Categories',
      'Movements',
      'Locations',
      'Reports',
      'Team',
      'Settings',
    ]);
    expect(group('Quick actions')).toEqual(['New item']);
  });

  it("follows the person's own permissions, not the role's defaults", () => {
    show(as('staff', { permissions: ['activity_logs:read', 'purchase_orders:read'] }));
    const pages = group('Jump to')!;
    expect(pages).toContain('Movements');
    expect(pages).toContain('Purchase orders');
    expect(pages).not.toContain('Reports');
    expect(pages).not.toContain('Cycle counts');
    expect(group('Quick actions')).toBeNull();
  });

  it.each([
    ['categories:read', 'Categories'],
    ['locations:read', 'Locations'],
    ['suppliers:read', 'Suppliers'],
  ])('a member without %s is not offered %s, and one who holds it is', (permission, label) => {
    const held = ['items:read', 'categories:read', 'locations:read', 'suppliers:read'];
    const first = show(as('staff', { permissions: held.filter((p) => p !== permission) }));
    expect(group('Jump to')).not.toContain(label);
    first.unmount();
    show(as('staff', { permissions: held }));
    expect(group('Jump to')).toContain(label);
  });
});

/**
 * B8: "No matches." was drawn but never announced: cmdk's empty state is not
 * a live region. The same words are now in a status region that is on the
 * page before the list empties.
 */
describe('CommandPalette "No matches."', () => {
  it('is read aloud when nothing matches, once, and is silent otherwise', () => {
    render(<CommandPalette open onOpenChange={() => {}} access={OWNER} />);
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveTextContent('');
    expect(screen.queryByText('No matches.')).toBeNull();

    const input = screen.getByPlaceholderText(/Search items, POs, suppliers/);
    // One letter: the lists are filtered in the browser, and nothing matches.
    fireEvent.change(input, { target: { value: '~' } });
    expect(status).toHaveTextContent('No matches.');
    // The words on screen are unchanged, and hidden from a screen reader so
    // they are not read a second time.
    const shown = screen.getAllByText('No matches.').filter((el) => el !== status);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toHaveAttribute('aria-hidden', 'true');
    expect(shown[0]!.closest('[cmdk-empty]')).not.toBeNull();

    fireEvent.change(input, { target: { value: '' } });
    expect(status).toHaveTextContent('');
  });
});
