// apps/web/src/components/team/team-manager.own-row.test.tsx
//
// The row menu on the signed-in member's own row. The service refuses a change
// of one's own role and one's own removal (server/services/team.ts
// updateMemberRole and removeMember), so the list does not offer either there.
// Everything else on the row stays, and every other row is unchanged.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/server/actions/team', () => ({
  getMemberOpenWorkAction: vi.fn(),
  inviteMemberAction: vi.fn(),
  removeMemberAction: vi.fn(),
  resendInviteAction: vi.fn(),
  revokeInviteAction: vi.fn(),
  sendMemberPasswordResetAction: vi.fn(),
  setMemberChartersAction: vi.fn(),
  setMemberDriverAction: vi.fn(),
  setMemberWarehouseAccessAction: vi.fn(),
  transferOwnershipAction: vi.fn(),
  updateMemberRoleAction: vi.fn(),
}));
vi.mock('@/server/actions/user-categories', () => ({ setUserCategoryAccessAction: vi.fn() }));

import { TeamManager } from './team-manager';

import type { Role } from '@stockpilot/core';

// Radix DropdownMenu leans on Pointer Capture, absent in the test DOM.
beforeAll(() => {
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false;
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {};
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {};
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  vi.clearAllMocks();
});

function member(id: string, role: Role, fullName: string, over: Record<string, unknown> = {}) {
  return {
    id: `m-${id}`,
    userId: `u-${id}`,
    role,
    invitedAt: null,
    acceptedAt: '2026-01-01T00:00:00.000Z' as string | null,
    email: `${id}@example.com`,
    fullName,
    avatarUrl: null,
    warehouseId: null as string | null,
    charterIds: [] as string[],
    allWarehouses: false,
    isDriver: false,
    disabledAt: null,
    ...over,
  };
}

const MEMBERS = [
  member('owner', 'owner', 'Olive Owner'),
  member('ada', 'admin', 'Ada Admin'),
  member('ben', 'admin', 'Ben Admin'),
  member('sam', 'staff', 'Sam Staff'),
];

function renderTeam(
  currentUserRole: Role,
  currentUserId: string,
  members: ReturnType<typeof member>[] = MEMBERS,
) {
  return render(
    <TeamManager
      currentUserRole={currentUserRole}
      currentUserId={currentUserId}
      members={members}
      pendingInvites={[]}
      charters={[{ id: 'ch-1', name: 'North' }]}
      warehouses={[{ id: 'wh-1', name: 'Main' }]}
      warehouseCharters={[{ warehouse_id: 'wh-1', charter_id: 'ch-1' }]}
      allCategories={[]}
      grantsByUser={{}}
      charterSingular="Charter"
      warehouseSingular="Site"
      timeZone="America/Los_Angeles"
    />,
  );
}

async function openMenu(name: string) {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  await user.click(screen.getByRole('button', { name: `Actions for ${name}` }));
  return screen.findByRole('menu');
}

const ROLE_ITEMS = ['Admin', 'Manager', 'Staff', 'Viewer'];

function names(menu: HTMLElement) {
  return within(menu)
    .getAllByRole('menuitem')
    .map((el) => el.textContent?.trim());
}

describe("Team: an admin's own row", () => {
  it('offers neither Change role nor Remove, and keeps the rest of the menu', async () => {
    renderTeam('admin', 'u-ada');
    const menu = await openMenu('Ada Admin');

    expect(within(menu).queryByText('Change role')).toBeNull();
    expect(names(menu)).toEqual(['Mark as delivery driver', 'Send password reset…']);
    // The line that sat under the role list goes with it.
    expect(within(menu).queryByRole('separator')).toBeNull();
  });

  it('keeps the Charters entry when the admin has a warehouse', async () => {
    renderTeam('admin', 'u-ada', [member('ada', 'admin', 'Ada Admin', { warehouseId: 'wh-1' })]);
    const menu = await openMenu('Ada Admin');
    expect(names(menu)).toEqual(['Mark as delivery driver', 'Charters…', 'Send password reset…']);
  });

  it('shows no menu button when nothing would be left in it', () => {
    renderTeam('admin', 'u-ada', [member('ada', 'admin', 'Ada Admin', { acceptedAt: null })]);
    expect(screen.queryByRole('button', { name: 'Actions for Ada Admin' })).toBeNull();
  });
});

describe('Team: every other row is as before', () => {
  it("another admin's row still offers Change role and Remove to an admin", async () => {
    renderTeam('admin', 'u-ada');
    const menu = await openMenu('Ben Admin');

    expect(within(menu).getByText('Change role')).toBeInTheDocument();
    expect(names(menu)).toEqual([
      ...ROLE_ITEMS,
      'Mark as delivery driver',
      'Send password reset…',
      'Remove',
    ]);
    expect(within(menu).getByRole('separator')).toBeInTheDocument();
  });

  it("a staff member's row still offers both to an admin", async () => {
    renderTeam('admin', 'u-ada');
    const menu = await openMenu('Sam Staff');
    expect(within(menu).getByText('Change role')).toBeInTheDocument();
    expect(names(menu)).toEqual([
      ...ROLE_ITEMS,
      'Mark as delivery driver',
      'Site access…',
      'Send password reset…',
      'Remove',
    ]);
  });

  it("the owner's row has no menu for an admin or for the owner, as before", () => {
    const admin = renderTeam('admin', 'u-ada');
    expect(screen.queryByRole('button', { name: 'Actions for Olive Owner' })).toBeNull();
    admin.unmount();

    renderTeam('owner', 'u-owner');
    expect(screen.queryByRole('button', { name: 'Actions for Olive Owner' })).toBeNull();
  });

  it('the owner still gets Change role, Transfer ownership and Remove on an admin row', async () => {
    renderTeam('owner', 'u-owner');
    const menu = await openMenu('Ada Admin');
    expect(within(menu).getByText('Change role')).toBeInTheDocument();
    expect(names(menu)).toEqual([
      ...ROLE_ITEMS,
      'Mark as delivery driver',
      'Send password reset…',
      'Transfer ownership…',
      'Remove',
    ]);
  });

  it.each(['manager', 'staff', 'viewer'] as const)(
    'a %s still gets no row menu, their own row included',
    (role) => {
      renderTeam(role, 'u-sam');
      expect(screen.queryAllByRole('button', { name: /^Actions for / })).toHaveLength(0);
    },
  );
});
