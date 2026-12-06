import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The Product groups page in the redesign (P4.A1, matrix W-IT-08): the shared
// page header with the archived view and the review tool as its actions, the
// roll-up list, its three empty states, and both gates (the sports module,
// then sports:manage). Two reads for the whole page: one page of 100 groups
// with its total, then their roll-ups. Past 100 groups the shared pager says
// which rows show of how many and links to the other pages (docket B90, part
// 3: it stopped at 100 silently).

const ctxHolder = vi.hoisted(() => ({
  current: { role: 'manager' as 'owner' | 'manager' | 'staff' },
  moduleOn: true,
}));
vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({
    organizationId: 'org-1',
    userId: 'u-1',
    role: ctxHolder.current.role,
  })),
}));
vi.mock('@/lib/modules/module-gate', () => ({
  checkModuleAccess: vi.fn(async () => ({ enabled: ctxHolder.moduleOn, canManage: true })),
}));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: ({ href, children }: { href: string; children: React.ReactNode }) =>
      React.createElement('a', { href }, children),
  };
});
vi.mock('@/server/services/context', () => ({ withContext: vi.fn(async () => ({})) }));
const { listPage, rollups, listProps } = vi.hoisted(() => ({
  listPage: vi.fn(),
  rollups: vi.fn(async () => new Map()),
  listProps: vi.fn(),
}));
vi.mock('@/server/services/product-groups', () => ({
  ProductGroupsService: class {
    listPage = listPage;
    rollups = rollups;
  },
}));
vi.mock('@/components/inventory/product-group-rollup-list', () => ({
  ProductGroupRollupList: (props: Record<string, unknown>) => {
    listProps(props);
    return <p data-testid="rollup-list" />;
  },
}));
vi.mock('@/components/dashboard/module-not-enabled', () => ({
  ModuleNotEnabled: ({ moduleId }: { moduleId: string }) => <h1>{`${moduleId} is off`}</h1>,
}));

import ProductGroupsPage, { metadata } from './page';

const GROUP = {
  id: 'g-1',
  name: 'Nike Pegasus 41',
  brand: 'Nike',
  model: 'Pegasus',
  style_number: null,
  team: null,
  subcategory_key: 'shoes',
  tracking_mode: 'QUANTITY',
  default_counting_unit: 'pair',
};

const page = (params: { q?: string; status?: string; page?: string } = {}) =>
  ProductGroupsPage({ searchParams: Promise.resolve(params) });

const onePage = (groups: unknown[], total = groups.length, n = 1) => ({
  groups,
  total,
  page: n,
  pageSize: 100,
});

beforeEach(() => {
  vi.clearAllMocks();
  ctxHolder.current = { role: 'manager' };
  ctxHolder.moduleOn = true;
  listPage.mockResolvedValue(onePage([GROUP]));
});

describe('Product groups page', () => {
  it('keeps its tab title', () => {
    expect(metadata.title).toBe('Product groups');
  });

  it('has the heading, its sentence and both actions, and reads the first 100 active groups', async () => {
    render(await page());
    expect(screen.getByRole('heading', { level: 1, name: 'Product groups' })).toBeInTheDocument();
    expect(screen.getByText(/One row per product\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View archived' })).toHaveAttribute(
      'href',
      '/dashboard/product-groups?status=archived',
    );
    expect(screen.getByRole('link', { name: 'Review suggested families' })).toHaveAttribute(
      'href',
      '/dashboard/product-groups/link',
    );
    expect(listPage).toHaveBeenCalledWith({ search: undefined, status: 'active', page: 1 });
    expect(rollups).toHaveBeenCalledWith(['g-1']);
    expect(listProps).toHaveBeenCalledWith(
      expect.objectContaining({
        archived: false,
        groups: [expect.objectContaining({ id: 'g-1' })],
      }),
    );
  });

  it('the archived view keeps the search in its way back', async () => {
    render(await page({ status: 'archived', q: 'peg' }));
    expect(
      screen.getByRole('heading', { level: 1, name: 'Archived product groups' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to active groups' })).toHaveAttribute(
      'href',
      '/dashboard/product-groups?status=active&q=peg',
    );
    expect(listPage).toHaveBeenCalledWith({ search: 'peg', status: 'archived', page: 1 });
  });

  it('shows each empty state in its own words', async () => {
    listPage.mockResolvedValue(onePage([]));
    const { unmount } = render(await page());
    expect(screen.getByText('No product groups yet')).toBeInTheDocument();
    unmount();
    const second = render(await page({ q: 'zzz' }));
    expect(screen.getByText('No product groups match that search')).toBeInTheDocument();
    second.unmount();
    render(await page({ status: 'archived' }));
    expect(screen.getByText('No archived product groups')).toBeInTheDocument();
  });

  it('past 100 groups, the pager says which rows show of how many and links to the other pages', async () => {
    listPage.mockResolvedValue(onePage([GROUP], 340));
    render(await page({ q: 'peg' }));
    // The pager's own line is the only one (owner, #775): no separate
    // "Showing the first 100 product groups." line under the list.
    expect(screen.queryByText('Showing the first 100 product groups.')).toBeNull();
    // The shared pager: its own range line and links that keep the search.
    const pager = document.querySelector('[data-glass="pager"]') as HTMLElement;
    expect(pager.textContent).toMatch(/Showing\s*1–100\s*of\s*340/);
    const next = screen.getByRole('link', { name: /Next/ });
    expect(next).toHaveAttribute('href', '/dashboard/product-groups?q=peg&page=2');
  });

  it('the archived view pages keep status=archived', async () => {
    listPage.mockResolvedValue(onePage([GROUP], 340, 2));
    render(await page({ status: 'archived', page: '2' }));
    expect(listPage).toHaveBeenCalledWith({ search: undefined, status: 'archived', page: 2 });
    const next = screen.getByRole('link', { name: /Next/ });
    expect(next).toHaveAttribute('href', '/dashboard/product-groups?status=archived&page=3');
    const pager = document.querySelector('[data-glass="pager"]') as HTMLElement;
    expect(pager.textContent).toMatch(/Showing\s*101–200\s*of\s*340/);
  });

  it('shows no pager at 100 groups or fewer', async () => {
    listPage.mockResolvedValue(onePage([GROUP], 100));
    render(await page());
    expect(document.querySelector('[data-glass="pager"]')).toBeNull();
  });

  it('reads a hand-typed page that is not a number as page 1', async () => {
    render(await page({ page: 'abc' }));
    expect(listPage).toHaveBeenCalledWith({ search: undefined, status: 'active', page: 1 });
  });

  it('keeps both gates: the module, then sports:manage', async () => {
    ctxHolder.moduleOn = false;
    render(await page());
    expect(screen.getByRole('heading', { name: 'sports is off' })).toBeInTheDocument();
    ctxHolder.moduleOn = true;
    ctxHolder.current = { role: 'staff' };
    await expect(page()).rejects.toThrow('redirect:/dashboard');
  });
});
