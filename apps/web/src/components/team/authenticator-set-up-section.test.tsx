// apps/web/src/components/team/authenticator-set-up-section.test.tsx
//
// The Team page's read-only "Authenticator set-up" section (0628): the members
// who have not set up an authenticator, each with the name and email the page
// already shows for the member (matched by member id from the member list the
// page loaded), their role, and whether the organization's setting asks it of
// them. Four states: rows, empty, failed, and absent (nothing passed, so
// nothing is drawn).
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock('@/server/actions/team', () => ({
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

import { AuthenticatorSetUpSection } from './authenticator-set-up-section';
import { TeamManager } from './team-manager';

import type { Role } from '@stockpilot/core';

const PEOPLE = [
  { id: 'm-1', fullName: 'Pat Example', email: 'pat@example.test', role: 'admin' as Role },
  { id: 'm-2', fullName: null, email: 'sam@example.test', role: 'staff' as Role },
  { id: 'm-3', fullName: 'Lee Example', email: 'lee@example.test', role: 'viewer' as Role },
];

describe('the section', () => {
  it('lists each member with name, email, role and the setting status, under its heading and lead line', () => {
    render(
      <AuthenticatorSetUpSection
        people={PEOPLE}
        state={{
          kind: 'ok',
          rows: [
            { memberId: 'm-1', userId: 'u-1', role: 'admin', acceptedAt: '2026-11-01T00:00:00Z', asked: true },
            { memberId: 'm-2', userId: 'u-2', role: 'staff', acceptedAt: '2026-11-02T00:00:00Z', asked: false },
          ],
        }}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Authenticator set-up' })).toBeInTheDocument();
    expect(screen.getByText('These members have not set up an authenticator.')).toBeInTheDocument();

    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText('Pat Example')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('pat@example.test')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('Admin')).toBeInTheDocument();
    expect(within(rows[0]!).getAllByText('Needed by your setting').length).toBeGreaterThan(0);
    // No name on file: the email stands in, as on the member list.
    expect(within(rows[1]!).getAllByText('sam@example.test').length).toBeGreaterThan(0);
    expect(within(rows[1]!).getByText('Staff')).toBeInTheDocument();
    expect(within(rows[1]!).getAllByText('Not needed by your setting').length).toBeGreaterThan(0);
    // Read only: no button, no link.
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('a row whose member is not in the loaded list still shows its role and status, with a dash for the person', () => {
    render(
      <AuthenticatorSetUpSection
        people={PEOPLE}
        state={{
          kind: 'ok',
          rows: [{ memberId: 'm-9', userId: 'u-9', role: 'manager', acceptedAt: null, asked: true }],
        }}
      />,
    );
    const row = screen.getAllByRole('row')[1]!;
    expect(within(row).getByText('—')).toBeInTheDocument();
    expect(within(row).getByText('Manager')).toBeInTheDocument();
    expect(within(row).getAllByText('Needed by your setting').length).toBeGreaterThan(0);
  });

  // Re-pinned by feat/admins-list-members-without-authenticator (the status is also a second line under the person below sm)
  it('narrow width: the status is a second line under the person (shown below sm), and the Status column is hidden below sm', () => {
    render(
      <AuthenticatorSetUpSection
        people={PEOPLE}
        state={{
          kind: 'ok',
          rows: [{ memberId: 'm-1', userId: 'u-1', role: 'admin', acceptedAt: null, asked: true }],
        }}
      />,
    );
    const row = screen.getAllByRole('row')[1]!;
    const [personCell, , statusCell] = Array.from(row.querySelectorAll('td'));
    const line = within(personCell as HTMLElement).getByText('Needed by your setting');
    expect(line.className).toContain('sm:hidden');
    expect(line.className).toContain('text-muted-foreground');
    expect(statusCell!.className).toContain('hidden');
    expect(statusCell!.className).toContain('sm:table-cell');
    const head = screen.getByRole('columnheader', { name: 'Status' });
    expect(head.className).toContain('hidden');
    expect(head.className).toContain('sm:table-cell');
    // No sideways scroll below sm: the minimum width starts at sm.
    expect(screen.getByRole('table').className).toContain('sm:min-w-[560px]');
    expect(screen.getByRole('table').className).not.toMatch(/(^|\s)min-w-\[560px\]/);
  });

  it('empty: says every member has set up an authenticator, with no table', () => {
    render(<AuthenticatorSetUpSection people={PEOPLE} state={{ kind: 'ok', rows: [] }} />);
    expect(screen.getByRole('heading', { name: 'Authenticator set-up' })).toBeInTheDocument();
    expect(screen.getByText('Every member has set up an authenticator.')).toBeInTheDocument();
    expect(screen.queryByText('These members have not set up an authenticator.')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('failed: says the list could not be loaded, with no table and no list', () => {
    render(<AuthenticatorSetUpSection people={PEOPLE} state={{ kind: 'failed' }} />);
    expect(screen.getByRole('heading', { name: 'Authenticator set-up' })).toBeInTheDocument();
    expect(screen.getByText('Could not load this list. Reload the page to try again.')).toBeInTheDocument();
    expect(screen.queryByText('Every member has set up an authenticator.')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('absent: nothing is drawn when no state is passed', () => {
    const { container } = render(<AuthenticatorSetUpSection people={PEOPLE} state={undefined} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('on the Team page', () => {
  const base = {
    currentUserRole: 'admin' as Role,
    currentUserId: 'u-me',
    members: [
      {
        id: 'm-1',
        userId: 'u-1',
        role: 'admin' as Role,
        invitedAt: null,
        acceptedAt: '2026-01-01T00:00:00.000Z',
        email: 'pat@example.test',
        fullName: 'Pat Example',
        avatarUrl: null,
        warehouseId: null,
        charterIds: [],
        allWarehouses: false,
        isDriver: false,
        disabledAt: null,
      },
    ],
    pendingInvites: [],
    charters: [],
    warehouses: [],
    warehouseCharters: [],
    allCategories: [],
    grantsByUser: {},
    charterSingular: 'Charter',
    warehouseSingular: 'Warehouse',
    timeZone: 'America/Los_Angeles',
  };

  it('draws the section from the page state, matching the member by id', () => {
    render(
      <TeamManager
        {...base}
        authenticatorSetUp={{
          kind: 'ok',
          rows: [{ memberId: 'm-1', userId: 'u-1', role: 'admin', acceptedAt: null, asked: true }],
        }}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Authenticator set-up' })).toBeInTheDocument();
    expect(screen.getAllByText('Needed by your setting').length).toBeGreaterThan(0);
  });

  it('draws nothing of it when the page passes no state', () => {
    render(<TeamManager {...base} />);
    expect(screen.queryByText('Authenticator set-up')).toBeNull();
  });
});
