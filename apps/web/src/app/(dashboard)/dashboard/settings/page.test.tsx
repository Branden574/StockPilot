import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { effectivePermissions, PERMISSIONS } from '@stockpilot/core';

// Binding constraint 6: the maintenance-requests hub tile must be hidden
// when the module is disabled AND respect the configure-only permission gate
// (C2) — this is the FIRST hub tile in this hand-maintained array gated on
// an off-by-default optional module (registry `defaultOnFor: []`), so
// there's no existing precedent test in this file to extend; this suite is
// scoped to that one tile's visibility matrix.

const ctxHolder = vi.hoisted(() => ({
  current: {
    role: 'owner' as 'owner' | 'admin' | 'manager' | 'staff' | 'viewer',
    permissions: undefined as ReadonlySet<string> | undefined,
  },
}));

function setCtx(role: typeof ctxHolder.current.role, permissions?: string[]) {
  ctxHolder.current = { role, permissions: permissions ? new Set(permissions) : undefined };
}

vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({
    organizationId: 'org-1',
    userId: 'u-1',
    organizationName: 'Org',
    role: ctxHolder.current.role,
    ...(ctxHolder.current.permissions ? { permissions: ctxHolder.current.permissions } : {}),
  })),
}));

const moduleAccess = vi.hoisted(() => ({
  current: { enabled: true, canManage: false } as {
    enabled: boolean;
    canManage: boolean;
    checkFailed?: boolean;
  },
}));
const publicRequestsAccess = vi.hoisted(() => ({
  current: { enabled: true, canManage: false } as {
    enabled: boolean;
    canManage: boolean;
    checkFailed?: boolean;
  },
}));
vi.mock('@/lib/modules/module-gate', () => ({
  checkModuleAccess: vi.fn(async (moduleId: string) => {
    if (moduleId === 'public_requests') return publicRequestsAccess.current;
    if (moduleId !== 'maintenance_requests') throw new Error(`unexpected module ${moduleId}`);
    return moduleAccess.current;
  }),
}));

vi.mock('@/components/onboarding/page-tour', () => ({ PageTour: () => null }));
// The tiles are IntentLinks (real anchors warmed on intent), which read the
// router; the hub never prefetches them on sight.
const prefetch = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard/settings',
  useRouter: () => ({ prefetch, push: vi.fn(), replace: vi.fn(), refresh }),
}));
vi.mock('@/lib/onboarding/tours', () => ({ SETTINGS_TOUR: {} }));

import SettingsPage from './page';

beforeEach(() => {
  vi.clearAllMocks();
  setCtx('owner');
  moduleAccess.current = { enabled: true, canManage: false };
  publicRequestsAccess.current = { enabled: true, canManage: false };
});

describe('Maintenance requests hub tile', () => {
  it('is hidden when the module is disabled, even for the owner', async () => {
    moduleAccess.current = { enabled: false, canManage: true };
    render(await SettingsPage());
    expect(screen.queryByText('Maintenance requests')).not.toBeInTheDocument();
  });

  it('is hidden from an admin who lacks the configure grant, even when the module is enabled', async () => {
    setCtx('admin');
    moduleAccess.current = { enabled: true, canManage: true };
    render(await SettingsPage());
    expect(screen.queryByText('Maintenance requests')).not.toBeInTheDocument();
  });

  it('is visible to the owner when the module is enabled, with the exact href/title/description', async () => {
    render(await SettingsPage());
    const link = screen.getByRole('link', { name: /Maintenance requests/ });
    expect(link).toHaveAttribute('href', '/dashboard/settings/maintenance');
    expect(
      screen.getByText('Categories, notification audiences, and photo link settings.'),
    ).toBeInTheDocument();
  });

  // Docket R7: the hub and the sub-nav share one gate table, and a module set
  // that could not be read is not "off" in either.
  it('says it could not be checked, with Try again and no link, when the module set was unreadable', async () => {
    moduleAccess.current = { enabled: false, canManage: true, checkFailed: true };
    render(await SettingsPage());
    expect(screen.queryByRole('link', { name: /Maintenance requests/ })).toBeNull();
    expect(
      screen.getByRole('heading', { level: 3, name: 'Maintenance requests' }),
    ).toBeInTheDocument();
    expect(screen.getByText("We couldn't check whether this module is on.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('shows nothing of it to an admin without the configure grant when the module set was unreadable', async () => {
    setCtx('admin');
    moduleAccess.current = { enabled: false, canManage: true, checkFailed: true };
    render(await SettingsPage());
    expect(screen.queryByText('Maintenance requests')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it("is visible to an admin who holds an explicit configure override (the Warehouse A lead's real grant path, in reverse)", async () => {
    setCtx('admin', [
      'maintenance_requests:submit',
      'maintenance_requests:read_all',
      'maintenance_requests:manage',
      'maintenance_requests:configure',
    ]);
    render(await SettingsPage());
    expect(screen.getByRole('link', { name: /Maintenance requests/ })).toBeInTheDocument();
  });
});

describe('Email routing hub tile (per-org email routing, migration 0337)', () => {
  it('is visible to roles holding organization:update, with the exact href/title/description', async () => {
    setCtx('admin');
    render(await SettingsPage());
    const link = screen.getByRole('link', { name: /Email routing/ });
    expect(link).toHaveAttribute('href', '/dashboard/settings/email-routing');
    expect(
      screen.getByText(
        'Where delivery and maintenance request emails are addressed for your organization.',
      ),
    ).toBeInTheDocument();
  });

  it('is hidden from a manager — the tile gate matches the RLS floor (organizations_update = admin)', async () => {
    setCtx('manager');
    render(await SettingsPage());
    expect(screen.queryByText('Email routing')).not.toBeInTheDocument();
  });

  it('does NOT depend on the maintenance module: delivery requests are core, and admins of an unconfigured org need the tile to learn why the action is hidden', async () => {
    moduleAccess.current = { enabled: false, canManage: false };
    render(await SettingsPage());
    expect(screen.getByRole('link', { name: /Email routing/ })).toBeInTheDocument();
  });
});

// The redesign groups the hub (W-ST-01). These pin the visibility matrix per
// role and pin that every tile is still a real link the Settings tour can
// target.
describe('grouped hub (redesign W-ST-01)', () => {
  const linkHrefs = () => screen.getAllByRole('link').map((a) => a.getAttribute('href'));

  it('shows a staff member the four base destinations in Account and Access', async () => {
    setCtx('staff');
    render(await SettingsPage());
    expect(new Set(linkHrefs())).toEqual(
      new Set([
        '/dashboard/settings/profile',
        '/dashboard/settings/security',
        '/dashboard/settings/notifications',
        '/dashboard/settings/roles',
      ]),
    );
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Account',
      'Access',
    ]);
  });

  // B11 part 4c: the Public requests page asks for "Manage public links" or
  // "Edit organization details", which a manager does not hold by default, so
  // the tile no longer follows orders:approve.
  it('adds the Audit log for a manager, and nothing else', async () => {
    setCtx('manager');
    render(await SettingsPage());
    expect(linkHrefs()).toHaveLength(5);
    expect(linkHrefs()).toContain('/dashboard/audit');
    expect(linkHrefs()).not.toContain('/dashboard/settings/public-requests');
  });

  it('adds Public requests for a manager given "Manage public links"', async () => {
    setCtx('manager', [...effectivePermissions('manager'), 'public_links:manage']);
    render(await SettingsPage());
    expect(linkHrefs()).toHaveLength(6);
    expect(linkHrefs()).toContain('/dashboard/settings/public-requests');
  });

  it('does not offer Backups & restore to a manager given only "Delete items"', async () => {
    setCtx('manager', [...effectivePermissions('manager'), 'items:delete']);
    render(await SettingsPage());
    expect(linkHrefs()).toContain('/dashboard/settings/recovery');
    expect(linkHrefs()).not.toContain('/dashboard/settings/restore-points');
  });

  // B11 part d: a tile follows its page. The Organization page and its actions
  // ask the owner or admin role; the Public requests page asks its module.
  it('offers Organization to an owner and an admin, and to no one below, even with every permission', async () => {
    for (const role of ['owner', 'admin'] as const) {
      setCtx(role);
      const { unmount } = render(await SettingsPage());
      expect(linkHrefs()).toContain('/dashboard/settings/organization');
      unmount();
    }
    for (const role of ['manager', 'staff', 'viewer'] as const) {
      setCtx(role, [...PERMISSIONS]);
      const { unmount } = render(await SettingsPage());
      expect(linkHrefs()).not.toContain('/dashboard/settings/organization');
      unmount();
    }
  });

  it('hides Organization from an admin whose organization:update was taken away, and from a manager granted it', async () => {
    const adminWithout = [...effectivePermissions('admin')].filter((p) => p !== 'organization:update');
    setCtx('admin', adminWithout);
    const first = render(await SettingsPage());
    expect(linkHrefs()).not.toContain('/dashboard/settings/organization');
    first.unmount();
    setCtx('manager', [...effectivePermissions('manager'), 'organization:update']);
    render(await SettingsPage());
    expect(linkHrefs()).not.toContain('/dashboard/settings/organization');
  });

  it('hides Public requests while its module is off, and shows it while on', async () => {
    publicRequestsAccess.current = { enabled: false, canManage: true };
    const off = render(await SettingsPage());
    expect(linkHrefs()).not.toContain('/dashboard/settings/public-requests');
    off.unmount();
    publicRequestsAccess.current = { enabled: true, canManage: true };
    render(await SettingsPage());
    expect(linkHrefs()).toContain('/dashboard/settings/public-requests');
  });

  it('shows the owner all 21 destinations once each, as plain anchors that are never prefetched on sight', async () => {
    render(await SettingsPage());
    const hrefs = linkHrefs();
    expect(hrefs).toHaveLength(21);
    expect(new Set(hrefs).size).toBe(21);
    for (const tour of ['navigation', 'modules', 'roles', 'order-statuses']) {
      expect(document.querySelector(`a[href="/dashboard/settings/${tour}"]`)).not.toBeNull();
    }
    expect(prefetch).not.toHaveBeenCalled();
  });

  // At base every tile title was a CardTitle (an h3); the grouped hub keeps one
  // heading per destination below its group h2, so screen-reader heading
  // navigation and the e2e hub check (tests/e2e/settings.spec.ts) still find them.
  it('keeps each destination title as a level-3 heading for the owner', async () => {
    render(await SettingsPage());
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(21);
    for (const name of ['Profile', 'Security', 'Organization', 'Billing']) {
      expect(screen.getByRole('heading', { level: 3, name })).toBeInTheDocument();
    }
  });

  it('keeps the one page heading and the tile words', async () => {
    render(await SettingsPage());
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Settings');
    expect(screen.getByText('Manage your workspace and account.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Billing/ })).toHaveTextContent(
      'Plan, invoices, payment method.',
    );
  });
});
