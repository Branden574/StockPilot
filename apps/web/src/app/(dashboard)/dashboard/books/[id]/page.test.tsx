import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The book page route: the browser tab's title (CONFLICTS D16: book detail had
 * none) and what it hands the shared ItemDetail (the books edit route, the
 * back link's words, the validated `?return=` and `?tab=`).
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

import BookDetailPage, { metadata } from './page';

const ID = '33333333-3333-4333-8333-333333333333';

beforeEach(() => {
  itemDetail.mockClear();
  session.ctx = { organizationId: 'org-1', userId: 'u-1', role: 'staff' };
});

async function render(search: { tab?: string; return?: string }) {
  const tree = (await BookDetailPage({
    params: Promise.resolve({ id: ID }),
    searchParams: Promise.resolve(search),
  })) as { type: unknown; props: Record<string, unknown> };
  expect(tree.type).toBe(itemDetail);
  return tree.props;
}

describe('/dashboard/books/[id]', () => {
  it('has a title of its own, which the dashboard template makes "Book · StockPilot"', () => {
    expect(metadata.title).toBe('Book');
  });

  it('opens the book edit form and goes back to Books by default', async () => {
    const props = await render({});
    expect(props).toMatchObject({
      id: ID,
      backHref: '/dashboard/books',
      backLabel: 'Back to books',
      editHref: `/dashboard/books/${ID}/edit`,
      returnParam: undefined,
    });
  });

  it('keeps a validated ?return= and passes ?tab=; refuses one that leaves the app', async () => {
    const ok = await render({ return: '/dashboard/books?q=algebra', tab: 'activity' });
    expect(ok).toMatchObject({
      backHref: '/dashboard/books?q=algebra',
      returnParam: '/dashboard/books?q=algebra',
      tab: 'activity',
    });
    const bad = await render({ return: '//evil.example' });
    expect(bad.backHref).toBe('/dashboard/books');
    expect(bad.returnParam).toBeUndefined();
  });
});

// B63: a mistyped or cut-off link is Page not found before ItemDetail starts
// its reads (the book's read answered an invalid-uuid error, which reached
// the error boundary as "Something broke loading this page").
describe('/dashboard/books/[id]: an id that is not a uuid', () => {
  it('is the not-found page: no ItemDetail is handed the id', async () => {
    for (const id of ['not-a-uuid', ID.slice(0, -1)]) {
      await expect(
        BookDetailPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }),
        id,
      ).rejects.toBeInstanceOf(NotFound);
    }
  });
});

// The page asks what the Books list asks (items:read), however it was reached.
describe('/dashboard/books/[id]: only for a member who holds items:read', () => {
  const open = (search: Record<string, string> = {}) =>
    BookDetailPage({ params: Promise.resolve({ id: ID }), searchParams: Promise.resolve(search) });

  it.each(['manager', 'staff', 'viewer'] as const)(
    'a %s without it is sent to the dashboard, and the book is not read',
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
      BookDetailPage({
        params: Promise.resolve({ id: 'not-a-uuid' }),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toBeInstanceOf(NotFound);
  });
});
