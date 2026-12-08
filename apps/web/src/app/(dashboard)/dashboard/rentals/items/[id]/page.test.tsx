import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The rental item page: the shared ItemDetail, with what is out on rental
 * (the item's active reservations) read before it renders. A failed read of
 * that number leaves it out rather than failing the page. A link whose id is
 * not a uuid is Page not found before anything is read (B63). The page asks
 * items:read, as the item and book pages do, before that read.
 */
const itemDetail = vi.hoisted(() => vi.fn((_props: Record<string, unknown>) => null));
vi.mock('@/components/inventory/item-detail', () => ({ ItemDetail: itemDetail }));

const reservedQuantityByItemIds = vi.fn(async (_ids: string[]) => new Map<string, number>());
const forCurrentUser = vi.fn(async () => ({ reservedQuantityByItemIds }));
vi.mock('@/server/services/inventory', () => ({
  InventoryService: { forCurrentUser: () => forCurrentUser() },
}));

class NotFound extends Error {}
class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new NotFound('notFound');
  },
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));
const session = vi.hoisted(() => ({
  ctx: { organizationId: 'org-1', userId: 'u-1', role: 'staff' } as Record<string, unknown>,
}));
vi.mock('@/lib/auth/session', () => ({ requireOrgContext: vi.fn(async () => session.ctx) }));

import { effectivePermissions } from '@stockpilot/core';

import RentalItemDetailPage from './page';

const ID = '5eed0000-0000-4000-8000-0000000000a1';

async function open(id = ID, search: { tab?: string; return?: string } = {}) {
  return (await RentalItemDetailPage({
    params: Promise.resolve({ id }),
    searchParams: Promise.resolve(search),
  })) as { type: unknown; props: Record<string, unknown> };
}

beforeEach(() => {
  vi.clearAllMocks();
  session.ctx = { organizationId: 'org-1', userId: 'u-1', role: 'staff' };
  reservedQuantityByItemIds.mockResolvedValue(new Map([[ID, 3]]));
});

describe('/dashboard/rentals/items/[id]', () => {
  it('hands ItemDetail the item and what is out on rental', async () => {
    const tree = await open();
    expect(tree.type).toBe(itemDetail);
    expect(tree.props).toMatchObject({
      id: ID,
      backHref: '/dashboard/rentals/items',
      backLabel: 'Back to rental items',
      reservedQuantity: 3,
    });
    expect(reservedQuantityByItemIds).toHaveBeenCalledWith([ID]);
  });

  it('a failed read of what is out on rental leaves the number out, never a failed page', async () => {
    reservedQuantityByItemIds.mockRejectedValue(new Error('gateway timeout'));
    const tree = await open();
    expect(tree.type).toBe(itemDetail);
    expect(tree.props.reservedQuantity).toBeUndefined();
  });

  // B63: a mistyped or cut-off link read the reserved stock with the id (a
  // failed read, quietly dropped) and then ItemDetail's reads crashed the page.
  it('an id that is not a uuid is the not-found page, with nothing read', async () => {
    for (const id of ['not-a-uuid', ID.slice(0, -1)]) {
      await expect(open(id), id).rejects.toBeInstanceOf(NotFound);
    }
    expect(forCurrentUser).not.toHaveBeenCalled();
    expect(reservedQuantityByItemIds).not.toHaveBeenCalled();
  });
});

// The page asks what the item and book pages ask (items:read).
describe('/dashboard/rentals/items/[id]: only for a member who holds items:read', () => {
  it.each(['manager', 'staff', 'viewer'] as const)(
    'a %s without it is sent to the dashboard, and nothing is read',
    async (role) => {
      session.ctx = {
        organizationId: 'org-1',
        userId: 'u-2',
        role,
        permissions: effectivePermissions(role, [], [{ permission: 'items:read', granted: false }]),
      };
      const links: Array<{ tab?: string; return?: string }> = [
        {},
        { return: '/dashboard/rentals', tab: 'movements' },
      ];
      for (const search of links) {
        const err = await open(ID, search).then(
          () => null,
          (e: unknown) => e,
        );
        expect(err).toBeInstanceOf(Redirected);
        expect((err as Redirected).to).toBe('/dashboard');
      }
      expect(itemDetail).not.toHaveBeenCalled();
      expect(forCurrentUser).not.toHaveBeenCalled();
      expect(reservedQuantityByItemIds).not.toHaveBeenCalled();
    },
  );

  it.each(['manager', 'staff', 'viewer'] as const)(
    'a %s with the defaults of their role opens it',
    async (role) => {
      session.ctx = {
        organizationId: 'org-1',
        userId: 'u-2',
        role,
        permissions: effectivePermissions(role, [], []),
      };
      const tree = await open();
      expect(tree.type).toBe(itemDetail);
      expect(tree.props.reservedQuantity).toBe(3);
    },
  );

  it('an id that is not a uuid is still Page not found, for anyone', async () => {
    session.ctx = {
      organizationId: 'org-1',
      userId: 'u-2',
      role: 'staff',
      permissions: effectivePermissions(
        'staff',
        [],
        [{ permission: 'items:read', granted: false }],
      ),
    };
    await expect(open('not-a-uuid')).rejects.toBeInstanceOf(NotFound);
    expect(forCurrentUser).not.toHaveBeenCalled();
  });
});
