import { readFileSync } from 'node:fs';
import path from 'node:path';

import { fireEvent, render, screen, within } from '@testing-library/react';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The settings layout (W-ST-01a): the grouped sub-nav on every settings page
 * except the hub, from the hub's own gate table, with no data read of its own
 * and nothing that holds the page (or settings/loading.tsx) back.
 */

const ctxHolder = vi.hoisted(() => ({
  current: { role: 'owner' as 'owner' | 'admin' | 'manager' | 'staff' | 'viewer' },
}));
const pathHolder = vi.hoisted(() => ({ current: '/dashboard/settings/profile' }));

const requireOrgContextForLayout = vi.hoisted(() =>
  vi.fn(async () => ({
    organizationId: 'org-1',
    userId: 'u-1',
    organizationName: 'Org',
    role: ctxHolder.current.role,
  })),
);
vi.mock('@/lib/auth/session', () => ({ requireOrgContextForLayout }));

const moduleAccess = vi.hoisted(() => ({
  current: { enabled: true, canManage: true } as {
    enabled: boolean;
    canManage: boolean;
    checkFailed?: boolean;
  },
}));
const publicRequestsAccess = vi.hoisted(() => ({
  current: { enabled: true, canManage: true } as {
    enabled: boolean;
    canManage: boolean;
    checkFailed?: boolean;
  },
}));
const checkModuleAccessFor = vi.hoisted(() =>
  vi.fn(async (moduleId: string) => {
    if (moduleId === 'public_requests') return publicRequestsAccess.current;
    if (moduleId !== 'maintenance_requests') throw new Error(`unexpected module ${moduleId}`);
    return moduleAccess.current;
  }),
);
vi.mock('@/lib/modules/module-gate', () => ({ checkModuleAccessFor }));

// Any Supabase client made while the layout renders is a new read: it must not happen.
const createClient = vi.hoisted(() => vi.fn());
const createAdminClient = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({ createClient }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient }));

const prefetch = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  usePathname: () => pathHolder.current,
  useRouter: () => ({ prefetch, push: vi.fn(), replace: vi.fn(), refresh }),
}));

import SettingsLayout from './layout';

type El = React.ReactElement<Record<string, unknown>>;

/** The layout's own tree, then the sub-nav its Suspense'd slot resolves to. */
async function resolveLayout(children: React.ReactNode = <h1>Profile</h1>) {
  const frame = SettingsLayout({ children }) as El;
  const suspense = frame.props.nav as El;
  expect(suspense.type).toBe(React.Suspense);
  const slot = suspense.props.children as El;
  const slotFn = slot.type as (props: unknown) => Promise<El>;
  const subNav = await slotFn(slot.props);
  return { frame, subNav };
}

async function renderLayout(children?: React.ReactNode) {
  const { frame, subNav } = await resolveLayout(children);
  const Frame = frame.type as React.ComponentType<{
    nav: React.ReactNode;
    children: React.ReactNode;
  }>;
  return render(<Frame nav={subNav}>{frame.props.children as React.ReactNode}</Frame>);
}

beforeEach(() => {
  vi.clearAllMocks();
  ctxHolder.current = { role: 'owner' };
  pathHolder.current = '/dashboard/settings/profile';
  moduleAccess.current = { enabled: true, canManage: true };
  publicRequestsAccess.current = { enabled: true, canManage: true };
});

describe('settings layout', () => {
  it('is synchronous, so settings/loading.tsx is never held back behind it', () => {
    const result = SettingsLayout({ children: null });
    expect(result).not.toBeInstanceOf(Promise);
  });

  it('makes no data read of its own: only the request-cached context and module set', async () => {
    await resolveLayout();
    expect(requireOrgContextForLayout).toHaveBeenCalledTimes(1);
    expect(checkModuleAccessFor).toHaveBeenCalledTimes(2);
    expect(createClient).not.toHaveBeenCalled();
    expect(createAdminClient).not.toHaveBeenCalled();
    const source = readFileSync(path.join(__dirname, 'layout.tsx'), 'utf8');
    expect(source).not.toMatch(/supabase|\.from\(|\.rpc\(|fetch\(/);
  });

  it('renders the page inside the frame with the sub-nav, and keeps one h1', async () => {
    await renderLayout();
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    expect(within(nav).queryAllByRole('heading')).toHaveLength(0);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(within(nav).getByRole('link', { name: 'Profile' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(nav).getByRole('link', { name: 'Security' })).not.toHaveAttribute('aria-current');
    expect(prefetch).not.toHaveBeenCalled();
  });

  it('draws no sub-nav on the hub, which is the grouped index itself', async () => {
    pathHolder.current = '/dashboard/settings';
    await renderLayout(<h1>Settings</h1>);
    expect(screen.queryByRole('navigation', { name: 'Settings' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Settings');
  });

  it('marks Integrations current on the Sage 50 migration it leads to', async () => {
    pathHolder.current = '/dashboard/settings/migrate/sage50';
    await renderLayout();
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    expect(within(nav).getByRole('link', { name: 'Integrations' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('offers a staff member only the destinations the hub offers them', async () => {
    ctxHolder.current = { role: 'staff' };
    await renderLayout();
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    const hrefs = within(nav)
      .getAllByRole('link')
      .map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual([
      '/dashboard/settings',
      '/dashboard/settings/profile',
      '/dashboard/settings/security',
      '/dashboard/settings/notifications',
      '/dashboard/settings/roles',
    ]);
  });

  // B11 part d: the same rules as the hub.
  it('offers Organization to an admin, and to no one below an admin', async () => {
    for (const role of ['admin', 'manager', 'viewer'] as const) {
      ctxHolder.current = { role };
      const { unmount } = await renderLayout();
      const nav = screen.getByRole('navigation', { name: 'Settings' });
      expect(!!within(nav).queryByRole('link', { name: 'Organization' })).toBe(role === 'admin');
      unmount();
    }
  });

  it('hides Public requests while its module is off, and links it while on', async () => {
    publicRequestsAccess.current = { enabled: false, canManage: true };
    const off = await renderLayout();
    expect(
      within(screen.getByRole('navigation', { name: 'Settings' })).queryByRole('link', {
        name: 'Public requests',
      }),
    ).toBeNull();
    off.unmount();
    publicRequestsAccess.current = { enabled: true, canManage: true };
    await renderLayout();
    expect(
      within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('link', {
        name: 'Public requests',
      }),
    ).toHaveAttribute('href', '/dashboard/settings/public-requests');
  });

  it('hides Maintenance requests while the module is off, even for the owner', async () => {
    moduleAccess.current = { enabled: false, canManage: true };
    await renderLayout();
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    expect(within(nav).queryByRole('link', { name: 'Maintenance requests' })).toBeNull();
    expect(within(nav).queryByText('Maintenance requests')).toBeNull();
    expect(within(nav).queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(within(nav).getByRole('link', { name: 'Email routing' })).toBeInTheDocument();
  });

  it('links Maintenance requests for the owner while the module is on', async () => {
    await renderLayout();
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    expect(within(nav).getByRole('link', { name: 'Maintenance requests' })).toHaveAttribute(
      'href',
      '/dashboard/settings/maintenance',
    );
    expect(within(nav).queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  // Docket R7: a module set that could not be read is not "off".
  it('when the module could not be checked, shows the owner that it could not, with Try again, and no link', async () => {
    moduleAccess.current = { enabled: false, canManage: true, checkFailed: true };
    await renderLayout();
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    // Still closed: no link to the destination on an unknown answer.
    expect(within(nav).queryByRole('link', { name: 'Maintenance requests' })).toBeNull();
    const row = nav.querySelector('[data-slot="settings-entry-unchecked"]') as HTMLElement;
    expect(row).toHaveTextContent('Maintenance requests');
    expect(row).toHaveTextContent("We couldn't check whether this module is on.");
    const retry = within(row).getByRole('button', { name: 'Try again' });
    expect(retry).toHaveAccessibleDescription(
      "Maintenance requests We couldn't check whether this module is on.",
    );
    fireEvent.click(retry);
    expect(refresh).toHaveBeenCalledTimes(1);
    // Everything else is as it was.
    expect(within(nav).getByRole('link', { name: 'Email routing' })).toBeInTheDocument();
  });

  it('when the module could not be checked, a member without the configure grant sees nothing of it', async () => {
    ctxHolder.current = { role: 'staff' };
    moduleAccess.current = { enabled: false, canManage: false, checkFailed: true };
    await renderLayout();
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    expect(within(nav).queryByText('Maintenance requests')).toBeNull();
    expect(within(nav).queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('never marks the unchecked entry as the current page, even on its own path', async () => {
    pathHolder.current = '/dashboard/settings/maintenance';
    moduleAccess.current = { enabled: false, canManage: true, checkFailed: true };
    await renderLayout();
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    expect(nav.querySelector('[aria-current]')).toBeNull();
    expect(within(nav).getByRole('button', { name: 'Settings' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });
});
