import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The Vendor item mappings page header (docket S17): every organization sees
 * its example, so it names no real retailer or item number.
 */

vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({ organizationId: 'org-1' })),
}));
// The mappings read, as the Data API answers a counted read: the window of
// rows the page asked for, and how many rows there are in all.
const mappingsRead = vi.hoisted(() => ({
  total: 0,
  select: [] as unknown[][],
  limit: [] as number[],
  managerProps: [] as Array<Record<string, unknown>>,
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({
    from: () => ({
      select: (...args: unknown[]) => {
        mappingsRead.select.push(args);
        const chain = {
          eq: () => chain,
          order: () => chain,
          limit: async (n: number) => {
            mappingsRead.limit.push(n);
            return {
              data: Array.from({ length: Math.min(n, mappingsRead.total) }, (_, i) => ({
                id: `m-${i}`,
              })),
              error: null,
              count: mappingsRead.total,
            };
          },
        };
        return chain;
      },
    }),
  })),
}));
vi.mock('@/server/services/suppliers', () => ({
  SuppliersService: { forCurrentUser: async () => ({ listForLookups: async () => [] }) },
}));
vi.mock('@/server/services/inventory', () => ({
  InventoryService: { forCurrentUser: async () => ({ list: async () => ({ items: [] }) }) },
}));
vi.mock('@/lib/nav-labels', () => ({
  effectiveNavLabel: vi.fn(async (_href: string, fallback: string) => fallback),
}));
vi.mock('@/components/admin/vendor-mappings-manager', () => ({
  VendorMappingsManager: (props: Record<string, unknown>) => {
    mappingsRead.managerProps.push(props);
    return null;
  },
}));

import VendorMappingsPage from './page';

beforeEach(() => {
  mappingsRead.total = 0;
  mappingsRead.select.length = 0;
  mappingsRead.limit.length = 0;
  mappingsRead.managerProps.length = 0;
});

describe('VendorMappingsPage', () => {
  it('explains a mapping with a generic example', async () => {
    render(await VendorMappingsPage());
    expect(
      screen.getByRole('heading', { level: 1, name: 'Vendor item mappings' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Map vendor product numbers (for example, the item number on a supplier's invoice) to your internal items so future PO uploads auto-resolve.",
      ),
    ).toBeInTheDocument();
  });

  // B55: the unranged read stopped at the Data API's 1,000-row cap and looked
  // complete.
  it('reads 1,000 mappings with an exact count, and a list of exactly 1,000 is whole', async () => {
    mappingsRead.total = 1000;
    render(await VendorMappingsPage());
    expect(mappingsRead.select[0]![1]).toEqual({ count: 'exact' });
    expect(mappingsRead.limit).toEqual([1000]);
    const props = mappingsRead.managerProps[0]!;
    expect(props.mappings).toHaveLength(1000);
    expect(props.reachedLimit).toBe(false);
  });

  it('tells the list it reached its limit when there are more than 1,000', async () => {
    mappingsRead.total = 1001;
    render(await VendorMappingsPage());
    const props = mappingsRead.managerProps[0]!;
    expect(props.mappings).toHaveLength(1000);
    expect(props.reachedLimit).toBe(true);
  });
});
