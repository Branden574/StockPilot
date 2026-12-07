import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// B40: the Team page's writes set a busy state (or none), awaited the action
// with no catch and cleared the state only when the action answered. A call
// that got no answer (offline, a dropped connection) left the dialog spinning
// for good (several refuse to close while busy) and said nothing; the menu
// items and the Invite form let the rejection escape. Each now says one
// sentence. Those that change who has access and cannot be told to have
// happened or not (invite, resend, revoke, remove, transfer) say to look at
// the Team page first.

const h = vi.hoisted(() => ({ refresh: vi.fn() }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: h.refresh, back: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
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

import { toast } from 'sonner';

import {
  getMemberOpenWorkAction,
  inviteMemberAction,
  removeMemberAction,
  resendInviteAction,
  revokeInviteAction,
  setMemberChartersAction,
  setMemberDriverAction,
  setMemberWarehouseAccessAction,
  transferOwnershipAction,
  updateMemberRoleAction,
} from '@/server/actions/team';
import { setUserCategoryAccessAction } from '@/server/actions/user-categories';
import { offline, outOfDate, recordEscapedRejections } from '@/test/rejected-request';

import { CategoryAccessCard } from './category-access-card';
import { TeamManager } from './team-manager';

import type { Role } from '@stockpilot/core';

// Radix DropdownMenu and Select lean on Pointer Capture, absent in the test DOM.
beforeAll(() => {
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false;
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {};
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {};
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

const escaped = recordEscapedRejections();

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getMemberOpenWorkAction).mockResolvedValue({
    ok: true,
    data: { kind: 'failed' },
  } as never);
});

function renderTeam(currentUserRole: Role = 'admin') {
  return render(
    <TeamManager
      currentUserRole={currentUserRole}
      members={[
        {
          id: 'm-1',
          userId: 'u-1',
          role: 'staff' as Role,
          invitedAt: null,
          acceptedAt: '2026-01-01T00:00:00.000Z',
          email: 'staff@example.com',
          fullName: 'Sam Example',
          avatarUrl: null,
          warehouseId: 'wh-1',
          charterIds: [],
          allWarehouses: false,
          isDriver: false,
          disabledAt: null,
        },
      ]}
      pendingInvites={[
        {
          id: 'inv-1',
          email: 'new.person@example.com',
          role: 'staff' as Role,
          expiresAt: '2030-01-01T00:00:00.000Z',
          acceptUrl: 'https://app.example.com/i/abc',
        },
      ]}
      charters={[{ id: 'ch-1', name: 'Harbor' }]}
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

async function openMenu() {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  await user.click(screen.getByRole('button', { name: 'Actions for Sam Example' }));
  await screen.findByRole('menu');
  return user;
}

/** The toast said exactly this, nothing claimed success, and no refresh ran. */
async function expectSaid(sentence: string) {
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence));
  expect(toast.success).not.toHaveBeenCalled();
  expect(h.refresh).not.toHaveBeenCalled();
}

/** A timer turn, so a rejection nobody handled has been reported. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('Team member actions when the request gets no answer', () => {
  it('Change role says to try again, and nothing escapes', async () => {
    vi.mocked(updateMemberRoleAction).mockRejectedValueOnce(offline());
    renderTeam();
    const user = await openMenu();
    await user.click(screen.getByRole('menuitem', { name: 'Manager' }));
    await expectSaid("We couldn't change the role. Check your connection and try again.");
    await settle();
    expect(escaped).toEqual([]);
  });

  it('Mark as delivery driver says to try again, and nothing escapes', async () => {
    vi.mocked(setMemberDriverAction).mockRejectedValueOnce(offline());
    renderTeam();
    const user = await openMenu();
    await user.click(screen.getByRole('menuitem', { name: /Mark as delivery driver/ }));
    await expectSaid(
      "We couldn't mark Sam Example as a delivery driver. Check your connection and try again.",
    );
    await settle();
    expect(escaped).toEqual([]);
  });

  it('Remove says, inside the dialog, to check the Team page before trying again', async () => {
    vi.mocked(removeMemberAction).mockRejectedValueOnce(offline());
    renderTeam();
    const user = await openMenu();
    await user.click(screen.getByRole('menuitem', { name: /Remove/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    const sentence =
      "We couldn't confirm that the member was removed. Check the Team page before trying again.";
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(sentence);
    await expectSaid(sentence);
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Remove' })).toBeEnabled(),
    );
  });

  it('Remove on a page older than the server says nothing was changed and to reload', async () => {
    vi.mocked(removeMemberAction).mockRejectedValueOnce(outOfDate());
    renderTeam();
    const user = await openMenu();
    await user.click(screen.getByRole('menuitem', { name: /Remove/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await expectSaid(
      'StockPilot was updated since this page was opened, so nothing was changed. Reload the page, then try again.',
    );
  });

  it('Transfer ownership says to check the Team page before trying again, and stays open', async () => {
    vi.mocked(transferOwnershipAction).mockRejectedValueOnce(offline());
    renderTeam('owner');
    const user = await openMenu();
    await user.click(screen.getByRole('menuitem', { name: /Transfer ownership/ }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Confirm your password'), 'not-a-real-password');
    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(within(dialog).getByRole('button', { name: 'Transfer ownership' }));
    await expectSaid(
      "We couldn't confirm that ownership was transferred. Check the Team page before trying again.",
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Transfer ownership' })).toBeEnabled(),
    );
  });

  it('Site access: Save says to try again, and the dialog can be closed again', async () => {
    vi.mocked(setMemberWarehouseAccessAction).mockRejectedValueOnce(offline());
    renderTeam();
    const user = await openMenu();
    await user.click(screen.getByRole('menuitem', { name: /Site access/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await expectSaid("We couldn't save the site access. Check your connection and try again.");
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Save' })).toBeEnabled());
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('Charters: Save says to try again, and the dialog can be closed again', async () => {
    vi.mocked(setMemberChartersAction).mockRejectedValueOnce(offline());
    renderTeam();
    const user = await openMenu();
    await user.click(screen.getByRole('menuitem', { name: /Charters/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await expectSaid("We couldn't save the charter access. Check your connection and try again.");
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Save' })).toBeEnabled());
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });
});

describe('Pending invites when the request gets no answer', () => {
  it('Resend says to check Pending invites before trying again, and can be pressed again', async () => {
    vi.mocked(resendInviteAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderTeam();
    await user.click(screen.getByRole('button', { name: /Resend/ }));
    await expectSaid(
      "We couldn't confirm that the invite was resent. Check Pending invites before trying again.",
    );
    await waitFor(() => expect(screen.getByRole('button', { name: /Resend/ })).toBeEnabled());
  });

  it('Revoke invite says to check Pending invites before trying again, and stays open', async () => {
    vi.mocked(revokeInviteAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderTeam();
    await user.click(
      screen.getByRole('button', { name: 'Revoke invite for new.person@example.com' }),
    );
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Revoke invite' }));
    await expectSaid(
      "We couldn't confirm that the invite was revoked. Check Pending invites before trying again.",
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Revoke invite' })).toBeEnabled(),
    );
  });

  it('Send invite says to check Pending invites before trying again, and keeps the form', async () => {
    vi.mocked(inviteMemberAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderTeam();
    await user.click(screen.getByRole('button', { name: /Invite member/ }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Email'), 'another.person@example.com');
    await user.click(document.getElementById('invite-warehouse')!);
    await user.click(await screen.findByRole('option', { name: 'Main' }));
    await user.click(within(dialog).getByRole('button', { name: 'Send invite' }));
    await expectSaid(
      "We couldn't confirm that the invite was sent. Check Pending invites before trying again.",
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Email')).toHaveValue('another.person@example.com');
    await settle();
    expect(escaped).toEqual([]);
  });
});

describe('CategoryAccessCard when the request gets no answer', () => {
  it('Save changes says to try again, keeps the ticks, and can be pressed again', async () => {
    vi.mocked(setUserCategoryAccessAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(
      <CategoryAccessCard
        targetUserId="u-9"
        targetUserName="Vera Example"
        allCategories={[{ id: 'c-1', name: 'Tech' }]}
        initiallyGranted={[]}
      />,
    );
    await user.click(screen.getByRole('checkbox', { name: 'Tech' }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await expectSaid("We couldn't save category access. Check your connection and try again.");
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled());
    expect(screen.getByRole('checkbox', { name: 'Tech' })).toHaveAttribute('aria-checked', 'true');
    await settle();
    expect(escaped).toEqual([]);
  });
});
