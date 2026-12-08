import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ state: vi.fn(), ctx: vi.fn(), modules: vi.fn() }));

vi.mock('@/lib/onboarding/actions', () => ({ getTourStateAction: () => h.state() }));
vi.mock('@/lib/auth/session', () => ({ requireOrgContext: () => h.ctx() }));
vi.mock('@/lib/dashboard/request-cache', () => ({
  getModulesForRequest: (organizationId: string) => h.modules(organizationId),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { TOUR_ROUTES, WORKFLOW_GUIDES } from '@/lib/onboarding/workflows';
import { SUPPORT_EMAIL } from '@/lib/site';

import { UnreadableModuleSet } from '@/lib/modules/module-state';

import type { ModuleId, Permission, Role } from '@stockpilot/core';

import HelpPage, { ALL_TOURS } from './page';

const ORGANIZATION_ID = '00000000-0000-4000-8000-000000000001';
/** The modules the tour pages ask for, all switched on. */
const MODULES: ModuleId[] = ['orders', 'po_imports', 'ai', 'maintenance_requests'];

/** Who opens the page: a role (its default permissions, or the ones given). */
function signedInAs(role: Role, permissions?: Permission[]) {
  h.ctx.mockResolvedValue({
    organizationId: ORGANIZATION_ID,
    role,
    permissions: permissions ? new Set(permissions) : undefined,
  });
}

async function listedTours(): Promise<(string | null)[]> {
  const { unmount } = render(await HelpPage());
  const tours = screen.getByRole('heading', { name: 'Page tours' }).closest('section')!;
  const ids = within(tours)
    .getAllByRole('listitem')
    .map((r) => r.getAttribute('data-tour-id'));
  unmount();
  return ids;
}

const without = (...hidden: string[]) =>
  ALL_TOURS.map((t) => t.id).filter((id) => !hidden.includes(id));

beforeEach(() => {
  vi.clearAllMocks();
  h.state.mockResolvedValue({ completed: { dashboard: true, 'ai-assistant': true } });
  signedInAs('owner');
  h.modules.mockResolvedValue(new Set<ModuleId>(MODULES));
});

describe('Help & Learning', () => {
  it('lists every tour in ALL_TOURS order with its steps and replay link', async () => {
    render(await HelpPage());
    expect(screen.getByRole('heading', { level: 1, name: 'Help & Learning' })).toBeInTheDocument();
    const tours = screen.getByRole('heading', { name: 'Page tours' }).closest('section')!;
    const rows = within(tours).getAllByRole('listitem');
    expect(rows.map((r) => r.getAttribute('data-tour-id'))).toEqual(ALL_TOURS.map((t) => t.id));
    ALL_TOURS.forEach((t, i) => {
      const row = rows[i]!;
      expect(row).toHaveTextContent(t.name);
      expect(row).toHaveTextContent(`${t.steps.length} steps`);
      const route = TOUR_ROUTES[t.id];
      if (route) {
        expect(within(row).getByRole('link', { name: 'Start →' })).toHaveAttribute(
          'href',
          `${route}?tour=${t.id}`,
        );
      } else {
        expect(within(row).getByText('Via the Tour pill on any record')).toBeInTheDocument();
      }
    });
  });

  it('checks the completed tours, and only those', async () => {
    render(await HelpPage());
    const done = screen.getAllByLabelText('Completed');
    expect(done).toHaveLength(2);
    expect(done[0]!.closest('li')).toHaveAttribute('data-tour-id', 'dashboard');
    expect(done[1]!.closest('li')).toHaveAttribute('data-tour-id', 'ai-assistant');
  });

  it('keeps the workflow guides as disclosures with their step links', async () => {
    const { container } = render(await HelpPage());
    const details = container.querySelectorAll('details');
    expect(details).toHaveLength(WORKFLOW_GUIDES.length);
    WORKFLOW_GUIDES.forEach((g, i) => {
      const d = details[i]!;
      expect(d.open).toBe(false);
      expect(d.querySelector('summary')).toHaveTextContent(g.name);
      const links = g.steps.filter((s) => s.href);
      expect(within(d as HTMLElement).getAllByRole('link', { hidden: true })).toHaveLength(
        links.length,
      );
    });
  });

  it('links the release history, the shortcuts and the support email', async () => {
    render(await HelpPage());
    expect(screen.getByRole('link', { name: /Release history/ })).toHaveAttribute(
      'href',
      '/dashboard/whats-new',
    );
    expect(screen.getByRole('heading', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: SUPPORT_EMAIL })).toHaveAttribute(
      'href',
      `mailto:${SUPPORT_EMAIL}`,
    );
  });

  describe('lists only the tours whose pages the member can open', () => {
    it.each(['owner', 'admin'] as const)('%s: every tour', async (role) => {
      signedInAs(role);
      expect(await listedTours()).toEqual(without());
    });

    it('manager: every tour but Navigation settings', async () => {
      signedInAs('manager');
      expect(await listedTours()).toEqual(without('nav-settings'));
    });

    it('staff: not Navigation settings, not PO imports', async () => {
      signedInAs('staff');
      expect(await listedTours()).toEqual(without('nav-settings', 'po-imports'));
    });

    it('viewer: not New item, PO imports, Navigation settings, Reports or the AI assistant', async () => {
      signedInAs('viewer');
      expect(await listedTours()).toEqual(
        without('new-item-form', 'po-imports', 'nav-settings', 'reports', 'ai-assistant'),
      );
    });

    it.each([
      ['orders', ['orders-page', 'order-create', 'order-detail']],
      ['po_imports', ['po-imports']],
      ['ai', ['ai-assistant']],
      ['maintenance_requests', ['maintenance-requests']],
    ] as const)(
      'module %s off: its tours are not listed, to an owner either',
      async (id, hidden) => {
        h.modules.mockResolvedValue(new Set<ModuleId>(MODULES.filter((m) => m !== id)));
        expect(await listedTours()).toEqual(without(...hidden));
      },
    );

    it('follows the permissions a member holds, not the role name', async () => {
      // A view-only role granted Reports, with reading items taken away.
      signedInAs('viewer', ['reports:read', 'orders:request']);
      expect(await listedTours()).toEqual([
        'dashboard',
        'orders-page',
        'order-create',
        'order-detail',
        'settings-hub',
        'reports',
      ]);
    });

    it('asks for the modules of the organization the member is in', async () => {
      await listedTours();
      expect(h.modules).toHaveBeenCalledWith(ORGANIZATION_ID);
    });

    it.each([
      ['could not be read', () => Promise.resolve(new UnreadableModuleSet([]))],
      ['read failed', () => Promise.reject(new Error('read failed'))],
    ])('a module state that %s lists no tour behind a module', async (_name, answer) => {
      h.modules.mockImplementation(answer);
      expect(await listedTours()).toEqual(
        without(
          'orders-page',
          'order-create',
          'order-detail',
          'po-imports',
          'ai-assistant',
          'maintenance-requests',
        ),
      );
    });

    it('a workflow step keeps its words but not its tour link when the member cannot open the page', async () => {
      signedInAs('viewer');
      const { container } = render(await HelpPage());
      const hrefs = [...container.querySelectorAll('details a')].map((a) => a.getAttribute('href'));
      expect(hrefs).not.toContain('/dashboard/settings/navigation?tour=nav-settings');
      expect(hrefs).not.toContain('/dashboard/purchase-orders/imports?tour=po-imports');
      expect(hrefs).toContain('/dashboard/inventory/staging?tour=staging-page');
      expect(hrefs).toContain('/dashboard/orders/new?tour=order-create');
      expect(screen.getByText('Rename what things are called')).toBeInTheDocument();
    });
  });
});
