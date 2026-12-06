import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * B30: the account menu carries Keyboard shortcuts. The top bar's own
 * Keyboard shortcuts button is left out of a narrow bar (topbar.tsx, under
 * 680px), and the account menu is there at every width. It opens the same
 * keyboard-shortcuts overlay the top-bar button and "?" open
 * (openKeyboardShortcutsOverlay).
 */

const h = vi.hoisted(() => ({ openShortcuts: vi.fn() }));

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next-themes', () => ({ useTheme: () => ({ setTheme: vi.fn(), theme: 'light' }) }));
vi.mock('@/lib/analytics', () => ({ reset: vi.fn() }));
vi.mock('@/lib/onboarding/tour-state-cache', () => ({ forgetTourState: vi.fn() }));
vi.mock('@/server/actions/auth', () => ({ signOutAction: vi.fn() }));
vi.mock('@/components/dashboard/keyboard-shortcuts', () => ({
  openKeyboardShortcutsOverlay: () => h.openShortcuts(),
}));

import { UserMenu } from './user-menu';

beforeEach(() => h.openShortcuts.mockReset());

describe('the account menu: Keyboard shortcuts', () => {
  it('is an item that opens the keyboard-shortcuts overlay', async () => {
    const user = userEvent.setup();
    render(
      <UserMenu
        email="demo@example.com"
        fullName="Demo User"
        avatarUrl={null}
        organizationName="Demo Co"
      />,
    );
    await user.click(screen.getByRole('button', { name: /^Account menu/ }));
    const item = await screen.findByRole('menuitem', { name: 'Keyboard shortcuts' });
    // With Help & Learning and Support & feedback, the other help items (and
    // after What's New in a build that shows it).
    const items = screen.getAllByRole('menuitem').map((el) => el.textContent?.trim());
    expect(items.indexOf('Keyboard shortcuts')).toBe(items.indexOf('Support & feedback') + 1);
    expect(items.indexOf('Help & Learning')).toBe(items.indexOf('Support & feedback') - 1);
    await user.click(item);
    await waitFor(() => expect(h.openShortcuts).toHaveBeenCalledTimes(1));
  });
});
