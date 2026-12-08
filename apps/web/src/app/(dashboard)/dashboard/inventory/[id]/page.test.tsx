import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The item page route: the browser tab's title (CONFLICTS D16) and what it
 * hands the shared ItemDetail (the validated `?return=`, `?tab=` and the back
 * link's words). ItemDetail itself is tested on its own; here it is a spy.
 */
const itemDetail = vi.hoisted(() => vi.fn((_props: Record<string, unknown>) => null));
vi.mock('@/components/inventory/item-detail', () => ({ ItemDetail: itemDetail }));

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

import ItemDetailPage, { metadata } from './page';

const ID = '11111111-1111-4111-8111-111111111111';

beforeEach(() => {
  itemDetail.mockClear();
  session.ctx = { organizationId: 'org-1', userId: 'u-1', role: 'staff' };
});

async function render(search: { tab?: string; return?: string }) {
  const tree = (await ItemDetailPage({
    params: Promise.resolve({ id: ID }),
    searchParams: Promise.resolve(search),
  })) as { type: unknown; props: Record<string, unknown> };
  expect(tree.type).toBe(itemDetail);
  return tree.props;
}

describe('/dashboard/inventory/[id]', () => {
  it('has a title of its own, which the dashboard template makes "Item · StockPilot"', () => {
    expect(metadata.title).toBe('Item');
  });

  it('defaults the back link to the Items list', async () => {
    const props = await render({});
    expect(props).toMatchObject({
      id: ID,
      backHref: '/dashboard/inventory',
      backLabel: 'Back to inventory',
      returnParam: undefined,
    });
    expect(props.editHref).toBeUndefined();
  });

  it('keeps a validated ?return= for the back link and the Edit round trip, and passes ?tab=', async () => {
    const props = await render({ return: '/dashboard/inventory?q=hvac', tab: 'movements' });
    expect(props).toMatchObject({
      backHref: '/dashboard/inventory?q=hvac',
      returnParam: '/dashboard/inventory?q=hvac',
      tab: 'movements',
    });
  });

  it('never trusts a ?return= that leaves the app', async () => {
    for (const bad of ['//evil.example', 'https://evil.example/dashboard']) {
      const props = await render({ return: bad });
      expect(props.backHref).toBe('/dashboard/inventory');
      expect(props.returnParam).toBeUndefined();
    }
  });
});

// B63: a mistyped or cut-off link is Page not found before ItemDetail starts
// its reads (the item's read answered an invalid-uuid error, which reached
// the error boundary as "Something broke loading this page").
describe('/dashboard/inventory/[id]: an id that is not a uuid', () => {
  it('is the not-found page: no ItemDetail is handed the id', async () => {
    for (const id of ['not-a-uuid', ID.slice(0, -1)]) {
      await expect(
        ItemDetailPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }),
        id,
      ).rejects.toBeInstanceOf(NotFound);
    }
  });
});

// The page asks what the Items list asks (items:read), however it was reached.
describe('/dashboard/inventory/[id]: only for a member who holds items:read', () => {
  const open = (search: Record<string, string> = {}) =>
    ItemDetailPage({ params: Promise.resolve({ id: ID }), searchParams: Promise.resolve(search) });

  it.each(['manager', 'staff', 'viewer'] as const)(
    'a %s without it is sent to the dashboard, and the item is not read',
    async (role) => {
      session.ctx = {
        organizationId: 'org-1',
        userId: 'u-2',
        role,
        permissions: effectivePermissions(role, [], [{ permission: 'items:read', granted: false }]),
      };
      // With a return link and a tab too, as a link from an order line carries.
      const links: Array<Record<string, string>> = [
        {},
        { return: '/dashboard/orders', tab: 'movements' },
      ];
      for (const search of links) {
        const err = await open(search).then(
          () => null,
          (e: unknown) => e,
        );
        expect(err).toBeInstanceOf(Redirected);
        expect((err as Redirected).to).toBe('/dashboard');
      }
      expect(itemDetail).not.toHaveBeenCalled();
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
      const tree = (await open()) as { type: unknown };
      expect(tree.type).toBe(itemDetail);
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
    await expect(
      ItemDetailPage({
        params: Promise.resolve({ id: 'not-a-uuid' }),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toBeInstanceOf(NotFound);
  });
});
