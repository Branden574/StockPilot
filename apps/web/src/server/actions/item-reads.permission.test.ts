import { ROLE_PERMISSIONS, type Permission, type Role } from '@stockpilot/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The reads the Books page and an item's page make through a server action
 * ask items:read, the permission those pages ask: the Books page's scan
 * lookup, an item's serial numbers and an item's older activity. A member
 * without it gets the refusal an action gives for a missing permission and
 * nothing is read. Every default role holds it.
 */

const state: { role: Role; permissions: Set<Permission> } = {
  role: 'admin',
  permissions: new Set(),
};

const list = vi.fn();
const serialsList = vi.fn();
const forItem = vi.fn();
const locationsList = vi.fn();

function context() {
  return {
    organizationId: 'org-1',
    userId: 'user-1',
    role: state.role,
    permissions: state.permissions,
    supabase: {} as never,
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set(),
  };
}

vi.mock('@/server/services/context', async () => {
  const actual = await vi.importActual<typeof import('@/server/services/context')>(
    '@/server/services/context',
  );
  return { ...actual, withContext: vi.fn(async () => context()) };
});
vi.mock('@/server/services/inventory', () => ({
  InventoryService: Object.assign(
    vi.fn(function () {
      return { list };
    }),
    { forCurrentUser: vi.fn(async () => ({ list })) },
  ),
}));
vi.mock('@/server/services/serials', async () => {
  const actual = await vi.importActual<typeof import('@/server/services/serials')>(
    '@/server/services/serials',
  );
  return {
    ...actual,
    SerialsService: Object.assign(
      vi.fn(function () {
        return { list: serialsList };
      }),
      { forCurrentUser: vi.fn(async () => ({ list: serialsList })) },
    ),
  };
});
vi.mock('@/server/services/activity', async () => {
  const actual = await vi.importActual<typeof import('@/server/services/activity')>(
    '@/server/services/activity',
  );
  return {
    ...actual,
    ActivityService: vi.fn(function () {
      return { forItem };
    }),
  };
});
vi.mock('@/server/services/locations', () => ({
  LocationsService: vi.fn(function () {
    return { list: locationsList };
  }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import { loadOlderItemActivityAction } from './activity';
import { lookupBookByIsbnAction } from './books-lookup';
import { listItemSerialsAction } from './serials';

const ITEM_ID = '11111111-1111-4111-8111-111111111111';
const ROLES: Role[] = ['owner', 'admin', 'manager', 'staff', 'viewer'];
const SERIALS_PAGE = { serials: [], total: 0, page: 1, pageSize: 50 };
const REFUSED = {
  ok: false,
  error: { code: 'forbidden', message: 'You do not have access to do that.' },
};

const READS: Array<{
  name: string;
  run: () => Promise<{ ok: boolean }>;
  read: ReturnType<typeof vi.fn>;
  answer: unknown;
}> = [
  {
    name: 'the Books scan lookup',
    run: () => lookupBookByIsbnAction({ isbn: '9780000000002' }),
    read: list,
    answer: { ok: true, data: { matches: [{ id: 'book-1', name: 'A Sample Book' }] } },
  },
  {
    name: "an item's serial numbers",
    run: () => listItemSerialsAction(ITEM_ID, 1),
    read: serialsList,
    answer: { ok: true, data: SERIALS_PAGE },
  },
  {
    name: "an item's older activity",
    run: () =>
      loadOlderItemActivityAction({
        itemId: ITEM_ID,
        before: {
          movement: {
            createdAt: '2025-06-01T00:00:00.000Z',
            id: '99999999-9999-4999-8999-999999999999',
          },
        },
      }),
    read: forItem,
    answer: {
      ok: true,
      data: { events: [], locationNames: {}, movementsExhausted: true, auditsExhausted: true },
    },
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  list.mockResolvedValue({ items: [{ id: 'book-1', name: 'A Sample Book' }], total: 1 });
  serialsList.mockResolvedValue(SERIALS_PAGE);
  forItem.mockResolvedValue([]);
  locationsList.mockResolvedValue([]);
});

describe.each(READS)('$name asks items:read', ({ run, read, answer }) => {
  it.each(ROLES.filter((r) => r !== 'owner'))(
    'a %s without items:read is refused, and nothing is read',
    async (role) => {
      state.role = role;
      state.permissions = new Set(ROLE_PERMISSIONS[role].filter((p) => p !== 'items:read'));

      expect(await run()).toEqual(REFUSED);
      expect(read).not.toHaveBeenCalled();
    },
  );

  it.each(ROLES)('a %s with the role defaults reads it, as before', async (role) => {
    state.role = role;
    state.permissions = new Set(ROLE_PERMISSIONS[role]);

    expect(await run()).toEqual(answer);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
