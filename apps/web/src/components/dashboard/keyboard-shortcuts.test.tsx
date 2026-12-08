import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  __TEST__,
  KeyboardShortcutsProvider,
  openKeyboardShortcutsOverlay,
  shellAccessFilter,
  type ShellAccess,
} from './keyboard-shortcuts';

const pushMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, refresh: vi.fn(), replace: vi.fn() }),
}));

beforeEach(() => {
  vi.useFakeTimers();
  pushMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Every module these lead into, switched on. */
const MODULES = ['books', 'purchase_orders', 'cycle_counts', 'orders', 'suppliers', 'procedures'];
/** Someone who can open everything: the owner of an organization with every module. */
const OWNER: ShellAccess = { role: 'owner', enabledModules: MODULES };
const as = (role: ShellAccess['role'], more: Partial<ShellAccess> = {}): ShellAccess => ({
  role,
  enabledModules: MODULES,
  ...more,
});

function dispatch(key: string, opts: Partial<KeyboardEventInit> = {}) {
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...opts }));
  });
}

describe('KeyboardShortcutsProvider', () => {
  it('the scrolling list is a focusable region named by the dialog title', () => {
    render(<KeyboardShortcutsProvider access={OWNER} />);
    dispatch('?');
    const region = screen.getByRole('region', { name: 'Keyboard shortcuts' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(region.className).toContain('overflow-y-auto');
  });

  it('opens the overlay when "?" is pressed', () => {
    render(<KeyboardShortcutsProvider access={OWNER} />);
    expect(screen.queryByText('Keyboard shortcuts')).not.toBeInTheDocument();
    dispatch('?');
    expect(screen.getByText('Keyboard shortcuts')).toBeInTheDocument();
  });

  it('opens the overlay via the openKeyboardShortcutsOverlay helper', () => {
    render(<KeyboardShortcutsProvider access={OWNER} />);
    act(() => {
      openKeyboardShortcutsOverlay();
    });
    expect(screen.getByText('Keyboard shortcuts')).toBeInTheDocument();
  });

  it('navigates to /dashboard/inventory on "g" then "i"', () => {
    render(<KeyboardShortcutsProvider access={OWNER} />);
    dispatch('g');
    dispatch('i');
    expect(pushMock).toHaveBeenCalledWith('/dashboard/inventory');
  });

  it('navigates to /dashboard/settings on "g" then ","', () => {
    render(<KeyboardShortcutsProvider access={OWNER} />);
    dispatch('g');
    dispatch(',');
    expect(pushMock).toHaveBeenCalledWith('/dashboard/settings');
  });

  it('navigates to /dashboard/inventory/new on "n" then "i"', () => {
    render(<KeyboardShortcutsProvider access={OWNER} />);
    dispatch('n');
    dispatch('i');
    expect(pushMock).toHaveBeenCalledWith('/dashboard/inventory/new');
  });

  it('clears the prefix after the 1.5s timeout', () => {
    render(<KeyboardShortcutsProvider access={OWNER} />);
    dispatch('g');
    act(() => {
      vi.advanceTimersByTime(1600);
    });
    dispatch('i');
    expect(pushMock).not.toHaveBeenCalled();
  });

  it('resets the prefix and does not navigate on an unknown completion key', () => {
    render(<KeyboardShortcutsProvider access={OWNER} />);
    dispatch('g');
    dispatch('x'); // not a registered second key
    expect(pushMock).not.toHaveBeenCalled();
    // Subsequent "i" alone should NOT trigger inventory either (prefix was cleared)
    dispatch('i');
    expect(pushMock).not.toHaveBeenCalled();
  });

  it('does not navigate when focus is in an input', () => {
    render(
      <>
        <input data-testid="text-input" />
        <KeyboardShortcutsProvider access={OWNER} />
      </>,
    );
    const input = screen.getByTestId('text-input') as HTMLInputElement;
    input.focus();
    dispatch('g');
    dispatch('i');
    expect(pushMock).not.toHaveBeenCalled();
  });

  it('does not open the overlay from "?" while typing in an input', () => {
    render(
      <>
        <input data-testid="text-input" />
        <KeyboardShortcutsProvider access={OWNER} />
      </>,
    );
    const input = screen.getByTestId('text-input') as HTMLInputElement;
    input.focus();
    // Many browsers fire keydown with key='?' when shift+/ is pressed inside
    // an input. The provider must NOT open the overlay in that case.
    dispatch('?');
    expect(screen.queryByText('Keyboard shortcuts')).not.toBeInTheDocument();
  });

  it('ignores chords with modifier keys so it does not steal ⌘K', () => {
    render(<KeyboardShortcutsProvider access={OWNER} />);
    dispatch('k', { metaKey: true });
    expect(pushMock).not.toHaveBeenCalled();
    // "?" with ctrl should also be ignored (browser shortcuts).
    dispatch('?', { ctrlKey: true });
    expect(screen.queryByText('Keyboard shortcuts')).not.toBeInTheDocument();
  });

  it('renders every nav shortcut row in the overlay', () => {
    render(<KeyboardShortcutsProvider access={OWNER} />);
    dispatch('?');
    // A representative sample — keeps the test resilient while still
    // covering each section.
    expect(screen.getByText('Inventory items')).toBeInTheDocument();
    expect(screen.getByText('New item')).toBeInTheDocument();
    expect(screen.getByText('Settings')).toBeInTheDocument();
    expect(screen.getByText(/Open command palette/)).toBeInTheDocument();
  });

  it('cleans up the listener on unmount', () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const { unmount } = render(<KeyboardShortcutsProvider access={OWNER} />);
    unmount();
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function));
  });

  it('clears the pending prefix when focus moves into an input', () => {
    render(
      <>
        <input data-testid="text-input" />
        <KeyboardShortcutsProvider access={OWNER} />
      </>,
    );
    dispatch('g'); // arm
    const input = screen.getByTestId('text-input') as HTMLInputElement;
    input.focus();
    // The next keystroke happens inside the input; the listener should
    // clear the prefix and NOT navigate when focus later returns.
    dispatch('i');
    expect(pushMock).not.toHaveBeenCalled();
    input.blur();
    dispatch('i');
    expect(pushMock).not.toHaveBeenCalled();
  });
});

// The overlay showed ⌘ "then" K: a chord read as a sequence. Chords are
// pressed together and say "+"; only the g / n sequences say "then".
describe('keyboard shortcuts overlay: chords and sequences', () => {
  it('joins a chord with "+" and a sequence with "then"', () => {
    render(<KeyboardShortcutsProvider access={OWNER} />);
    dispatch('?');
    const rowOf = (description: RegExp) => screen.getByText(description).closest('li')!;
    expect(rowOf(/Open command palette/).textContent).toContain('⌘+K');
    expect(rowOf(/Open command palette/).textContent).not.toContain('then');
    expect(rowOf(/Hide\/show the sidebar/).textContent).toContain('⌘+\\');
    expect(rowOf(/^Inventory items$/).textContent).toContain('gtheni');
  });
});

/**
 * B11 part 4d: the g / n sequences led everyone to every page, and the page
 * then sent them away. A sequence now works, and is listed in the overlay,
 * only for someone who can open where it leads.
 */
describe('keyboard shortcuts follow what the person can open', () => {
  const press = (first: string, second: string) => {
    dispatch(first);
    dispatch(second);
  };
  const overlayRows = () => {
    dispatch('?');
    return [...document.querySelectorAll('[role="dialog"] li')].map(
      (li) => li.lastElementChild?.textContent,
    );
  };
  const overlaySections = () =>
    [...document.querySelectorAll('[role="dialog"] h3')].map((h) => h.textContent);

  it('a view-only member: no Team, Reports, Cycle counts or New things', () => {
    render(<KeyboardShortcutsProvider access={as('viewer')} />);
    for (const [a, b] of [
      ['g', 't'],
      ['g', 'r'],
      ['g', 'c'],
      ['n', 'i'],
      ['n', 'p'],
      ['n', 'c'],
    ] as const) {
      press(a, b);
    }
    expect(pushMock).not.toHaveBeenCalled();

    press('g', 'i');
    press('g', 'p');
    press('g', ',');
    expect(pushMock.mock.calls.map((c) => c[0])).toEqual([
      '/dashboard/inventory',
      '/dashboard/purchase-orders',
      '/dashboard/settings',
    ]);

    expect(overlayRows().slice(0, 5)).toEqual([
      'Inventory items',
      'Books',
      'Purchase orders',
      'Orders',
      'Settings',
    ]);
    expect(overlaySections()).toEqual(['Navigation', 'Search', 'View', 'Help']);
  });

  it('staff: New item, but no New purchase order, New cycle count or Team', () => {
    render(<KeyboardShortcutsProvider access={as('staff')} />);
    press('n', 'p');
    press('n', 'c');
    press('g', 't');
    expect(pushMock).not.toHaveBeenCalled();
    press('n', 'i');
    press('g', 'c');
    press('g', 'r');
    expect(pushMock.mock.calls.map((c) => c[0])).toEqual([
      '/dashboard/inventory/new',
      '/dashboard/cycle-counts',
      '/dashboard/reports',
    ]);
    const rows = overlayRows();
    expect(rows).toContain('New item');
    expect(rows).not.toContain('New purchase order');
    expect(rows).not.toContain('New cycle count');
    expect(rows).not.toContain('Team');
  });

  it('a manager: everything but Team', () => {
    render(<KeyboardShortcutsProvider access={as('manager')} />);
    press('g', 't');
    expect(pushMock).not.toHaveBeenCalled();
    press('n', 'p');
    press('n', 'c');
    expect(pushMock.mock.calls.map((c) => c[0])).toEqual([
      '/dashboard/purchase-orders/new',
      '/dashboard/cycle-counts/new',
    ]);
    expect(overlayRows()).not.toContain('Team');
  });

  it('a module that is off: its pages are not offered, even to the owner', () => {
    render(<KeyboardShortcutsProvider access={as('owner', { enabledModules: [] })} />);
    for (const [a, b] of [
      ['g', 'b'],
      ['g', 'p'],
      ['g', 'c'],
      ['g', 'o'],
      ['n', 'p'],
      ['n', 'c'],
    ] as const) {
      press(a, b);
    }
    expect(pushMock).not.toHaveBeenCalled();
    const rows = overlayRows();
    for (const gone of [
      'Books',
      'Purchase orders',
      'Cycle counts',
      'Orders',
      'New purchase order',
      'New cycle count',
    ]) {
      expect(rows).not.toContain(gone);
    }
    expect(rows).toContain('New item');
    expect(rows).toContain('Team');
  });

  it("follows the person's own permissions, not the role's defaults", () => {
    // A manager given Team, and an admin whose purchase orders were taken away.
    const { unmount } = render(
      <KeyboardShortcutsProvider
        access={as('manager', { permissions: ['members:invite', 'items:read'] })}
      />,
    );
    press('g', 't');
    expect(pushMock).toHaveBeenCalledWith('/dashboard/team');
    pushMock.mockReset();
    press('g', 'r');
    press('n', 'i');
    expect(pushMock).not.toHaveBeenCalled();
    unmount();

    render(
      <KeyboardShortcutsProvider
        access={as('admin', { permissions: ['purchase_orders:manage'] })}
      />,
    );
    press('g', 'p');
    press('n', 'p');
    expect(pushMock).not.toHaveBeenCalled();
  });

  it('a sequence that is not offered leaves the key press to the page', () => {
    render(<KeyboardShortcutsProvider access={as('viewer')} />);
    dispatch('g');
    const ev = new KeyboardEvent('keydown', { key: 't', bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(ev);
    });
    expect(ev.defaultPrevented).toBe(false);
  });
});

describe('shellAccessFilter', () => {
  it('has a rule for every page a shortcut leads to, and offers nothing it has no rule for', () => {
    const canOpen = shellAccessFilter(OWNER);
    for (const s of __TEST__.NAV_SHORTCUTS) expect(canOpen(s.href), s.href).toBe(true);
    for (const row of __TEST__.SHORTCUT_ROWS) {
      if (row.href) expect(canOpen(row.href), row.href).toBe(true);
    }
    expect(canOpen('/dashboard/somewhere-new')).toBe(false);
  });

  it('gives every g / n row of the overlay the page its sequence opens', () => {
    for (const s of __TEST__.NAV_SHORTCUTS) {
      const row = __TEST__.SHORTCUT_ROWS.find(
        (r) => !r.chord && r.keys[0] === s.prefix && r.keys[1] === s.key,
      );
      expect(row?.href, `${s.prefix} ${s.key}`).toBe(s.href);
    }
  });

  it('Procedures is offered to a view-only member: the page is read by everyone', () => {
    expect(shellAccessFilter(as('viewer'))('/dashboard/procedures')).toBe(true);
    expect(shellAccessFilter(as('viewer', { enabledModules: [] }))('/dashboard/procedures')).toBe(
      false,
    );
  });

  it.each([
    ['/dashboard/inventory', 'items:read'],
    ['/dashboard/categories', 'categories:read'],
    ['/dashboard/locations', 'locations:read'],
    ['/dashboard/suppliers', 'suppliers:read'],
  ])('%s asks %s, as its page and its sidebar link do', (href, permission) => {
    expect(shellAccessFilter(as('staff', { permissions: [permission] }))(href)).toBe(true);
    expect(shellAccessFilter(as('staff', { permissions: [] }))(href)).toBe(false);
    // Every default role holds it.
    for (const role of ['owner', 'admin', 'manager', 'staff', 'viewer'] as const) {
      expect(shellAccessFilter(as(role))(href), role).toBe(true);
    }
  });

  it('Suppliers still asks for its module', () => {
    expect(shellAccessFilter(as('owner', { enabledModules: [] }))('/dashboard/suppliers')).toBe(
      false,
    );
  });

  it('New cycle count follows the start rule: a manager with the module, never staff', () => {
    const href = '/dashboard/cycle-counts/new';
    expect(shellAccessFilter(as('manager'))(href)).toBe(true);
    expect(shellAccessFilter(as('staff'))(href)).toBe(false);
    expect(shellAccessFilter(as('manager', { enabledModules: [] }))(href)).toBe(false);
    expect(
      shellAccessFilter(as('manager', { permissions: ['stock:adjust', 'cycle_counts:read'] }))(
        href,
      ),
    ).toBe(false);
  });
});
