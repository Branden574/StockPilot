// apps/web/src/components/team/team-manager.invite-email-alert.test.tsx
//
// Invite a member (B8): sending the form with no email shows "Email is
// required." under the field. It was a plain paragraph, so a screen reader
// said nothing when it appeared. It is now an alert: the same words, read
// aloud as they appear. Nothing is sent.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ invite: vi.fn() }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/server/actions/team', () => ({
  inviteMemberAction: h.invite,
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

beforeEach(() => {
  vi.clearAllMocks();
});

function renderTeam() {
  return render(
    <TeamManager
      currentUserRole="admin"
      currentUserId="u-viewer"
      members={[
        {
          id: 'm-owner',
          userId: 'u-owner',
          role: 'owner',
          invitedAt: null,
          acceptedAt: '2026-01-01T00:00:00.000Z',
          email: 'owner@example.com',
          fullName: 'Olive Owner',
          avatarUrl: null,
          warehouseId: null,
          charterIds: [],
          allWarehouses: false,
          isDriver: false,
          disabledAt: null,
        },
      ]}
      pendingInvites={[]}
      charters={[]}
      warehouses={[{ id: 'wh-1', name: 'Main' }]}
      warehouseCharters={[]}
      allCategories={[]}
      grantsByUser={{}}
      charterSingular="Charter"
      warehouseSingular="Warehouse"
      timeZone="America/Los_Angeles"
    />,
  );
}

describe('Invite a member: the missing email note', () => {
  it('is read aloud when the form is sent with no email, and nothing is sent', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderTeam();
    await user.click(screen.getByRole('button', { name: /Invite member/ }));
    await screen.findByRole('dialog');
    // No note before the form is sent.
    expect(screen.queryByText('Email is required.')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Send invite' }));

    const note = await screen.findByText('Email is required.');
    expect(note).toHaveAttribute('role', 'alert');
    expect(h.invite).not.toHaveBeenCalled();
  });

  it('goes away once an email is typed', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderTeam();
    await user.click(screen.getByRole('button', { name: /Invite member/ }));
    await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: 'Send invite' }));
    await screen.findByRole('alert');

    await user.type(screen.getByLabelText('Email'), 'new.person@example.com');
    expect(screen.queryByText('Email is required.')).toBeNull();
  });
});
