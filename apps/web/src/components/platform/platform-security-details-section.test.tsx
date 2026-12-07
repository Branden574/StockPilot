import { render, screen, within } from '@testing-library/react';
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { MemberSecurityDetails } from '@/server/services/platform/member-security';
import type { OrganizationSecurityDetails } from '@/server/services/platform/org-security';

/**
 * The console's security details section (S5-R2a, T1): one view in its
 * order (the lookup, then the ONE viewed_org row, then the blocks, each only
 * after the one before), which view a page asks, what each stop shows (a
 * refusal: nothing), every block on its own ("Could not load" for one, the
 * rest still shown), the API key prefix as the organization's own admins see
 * it, times in the viewer's zone on the 12-hour clock, links never
 * prefetched, no control that changes anything but the console's tools (the
 * session tools on a member's view; the key tools and the authenticator
 * rule's tools on an organization's, S5-R2b part 2), and rows that wrap rather
 * than widen the page. The reads are stubbed here; their own tests cover them,
 * and security-details.real-gate.test.ts runs the views through the real
 * gate. Made-up people only.
 */

const ORG = '0d000000-0000-4000-8000-000000000001';
const MEMBER = '0d000000-0000-4000-8000-0000000000b1';
const KEY_A = '0d000000-0000-4000-8000-0000000000a1';
const KEY_B = '0d000000-0000-4000-8000-0000000000a2';

const ADMIN = {
  userId: '0d000000-0000-4000-8000-0000000000ad',
  email: 'console-admin@example.test',
};

const h = vi.hoisted(() => ({
  findMember: vi.fn(),
  memberBlocks: vi.fn(),
  findOrg: vi.fn(),
  orgBlocks: vi.fn(),
  record: vi.fn(async (_row: unknown) => true),
  session: vi.fn(),
  zone: vi.fn(async () => 'America/Los_Angeles' as string | null),
}));

vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: ({
      href,
      prefetch,
      children,
      ...rest
    }: {
      href: string;
      prefetch?: boolean | null;
      children?: ReactNode;
    } & AnchorHTMLAttributes<HTMLAnchorElement>) =>
      React.createElement('a', { href, 'data-prefetch': String(prefetch), ...rest }, children),
  };
});
vi.mock('@/server/services/platform/member-security', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/platform/member-security')>()),
  findSecurityDetailsMember: h.findMember,
  readMemberSecurityBlocks: h.memberBlocks,
}));
vi.mock('@/server/services/platform/org-security', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/platform/org-security')>()),
  findSecurityDetailsOrganization: h.findOrg,
  readOrganizationSecurityBlocks: h.orgBlocks,
}));
vi.mock('@/server/services/platform/audit', () => ({ recordPlatformAudit: h.record }));
vi.mock('@/lib/auth/session', () => ({ getServerSession: h.session }));
vi.mock('@/lib/platform/viewer-time-zone', () => ({ readPlatformViewerTimeZone: h.zone }));
// The session tools' client half (its own test: member-session-tools.test.tsx).
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/auth/step-up-modal', () => ({
  useStepUp: () => ({ ensure: vi.fn(async () => true), modal: null }),
}));
vi.mock('@/server/actions/platform/session-tools', () => ({
  endMemberSessionAction: vi.fn(),
  endAllMemberSessionsAction: vi.fn(),
  forceMemberPasswordResetAction: vi.fn(),
}));
// The organization tools' client half (its own test: organization-tools.test.tsx).
vi.mock('@/server/actions/platform/organization-tools', () => ({
  pauseOrgApiKeyAction: vi.fn(),
  releaseOrgApiKeyAction: vi.fn(),
  revokeOrgApiKeyAction: vi.fn(),
  requireOrgAuthenticatorAction: vi.fn(),
  restoreOrgAuthenticatorRuleAction: vi.fn(),
}));

import {
  MemberView,
  OrganizationView,
  PlatformSecurityDetailsSection,
  readMemberSecurityView,
  readOrganizationSecurityView,
} from './platform-security-details-section';

function memberRead(over: Partial<MemberSecurityDetails> = {}): MemberSecurityDetails {
  return {
    state: 'read',
    readAt: '2026-11-29T21:30:00.000Z',
    organization: { id: ORG, name: 'Example Learning Co' },
    member: {
      userId: MEMBER,
      name: 'Riley Example',
      email: 'riley@example.test',
      role: 'staff',
      disabled: false,
    },
    signInEmail: 'riley@example.test',
    sessions: {
      state: 'ok',
      rows: [
        {
          ref: '5e550001',
          device: 'Chrome on macOS',
          customName: 'Work laptop',
          ip: '203.0.113.7',
          signedInAt: '2026-11-28T17:00:00+00:00',
          lastActiveAt: '2026-11-29T20:00:00+00:00',
          secondStep: true,
          endsAt: null,
        },
        {
          ref: '5e550002',
          device: 'StockPilot app on iOS',
          customName: null,
          ip: null,
          signedInAt: '2026-11-20T17:00:00+00:00',
          lastActiveAt: '2026-11-20T17:00:00+00:00',
          secondStep: false,
          endsAt: '2026-12-20T17:00:00+00:00',
        },
      ],
      capped: false,
    },
    factors: {
      state: 'ok',
      rows: [
        {
          type: 'totp',
          name: null,
          bridge: true,
          verified: true,
          createdAt: '2026-11-01T18:00:00Z',
        },
        {
          type: 'totp',
          name: 'Work phone',
          bridge: false,
          verified: false,
          createdAt: '2026-10-01T18:00:00Z',
        },
      ],
      capped: false,
    },
    passkeys: {
      state: 'ok',
      rows: [
        { name: 'Laptop', createdAt: '2026-11-02T18:00:00Z', lastUsedAt: null, backedUp: true },
      ],
      capped: false,
    },
    recoveryCodes: { state: 'ok', total: 10, unused: 7 },
    signInAlerts: {
      state: 'ok',
      rows: [
        {
          newDevice: true,
          newCountry: true,
          client: 'web',
          deviceLabel: 'Chrome on macOS',
          country: 'CA',
          city: 'Example Falls',
          status: 'not_me',
          resolvedAt: '2026-11-28T10:00:00Z',
          createdAt: '2026-11-28T09:00:00Z',
        },
      ],
      capped: false,
    },
    ...over,
  };
}

function orgRead(over: Partial<OrganizationSecurityDetails> = {}): OrganizationSecurityDetails {
  return {
    state: 'read',
    readAt: '2026-11-29T21:30:00.000Z',
    organization: { id: ORG, name: 'Example Learning Co' },
    apiKeys: {
      state: 'ok',
      rows: [
        {
          id: KEY_A,
          name: 'Warehouse sync',
          keyPrefix: 'sk_live_00000000',
          scopes: ['inventory:read', 'orders:read'],
          createdAt: '2026-11-01T18:00:00Z',
          lastUsedAt: null,
          expiresAt: null,
          status: 'active',
          platformHold: null,
          platformPause: null,
        },
        {
          id: KEY_B,
          name: 'Old export',
          keyPrefix: 'sk_live_11111111',
          scopes: [],
          createdAt: '2026-10-01T18:00:00Z',
          lastUsedAt: '2026-10-02T18:00:00Z',
          expiresAt: null,
          status: 'revoked',
          platformHold: null,
          platformPause: null,
        },
      ],
      capped: false,
      pauseRecords: 'read',
    },
    authenticatorRule: { state: 'ok', rule: { policy: 'optional', raise: { state: 'none' } } },
    audit: {
      state: 'ok',
      rows: [
        {
          event: 'api_key.created',
          createdAt: '2026-11-01T18:00:00Z',
          actorName: 'Riley Example',
          actorEmail: 'riley@example.test',
          actorDeleted: false,
          entityType: 'api_key',
          ip: '203.0.113.7',
        },
        {
          event: 'stock.adjusted',
          createdAt: '2026-10-31T18:00:00Z',
          actorName: null,
          actorEmail: null,
          actorDeleted: true,
          entityType: null,
          ip: null,
        },
        {
          event: 'item.updated',
          createdAt: '2026-10-30T18:00:00Z',
          actorName: null,
          actorEmail: null,
          actorDeleted: false,
          entityType: null,
          ip: null,
        },
      ],
      capped: true,
    },
    signInAlerts: {
      state: 'ok',
      rows: [
        {
          memberName: 'Riley Example',
          memberEmail: 'riley@example.test',
          newDevice: true,
          newCountry: false,
          client: 'phone',
          deviceFamily: 'StockPilot app on iPhone',
          country: null,
          city: null,
          status: 'open',
          resolvedAt: null,
          createdAt: '2026-11-28T09:00:00Z',
        },
      ],
      capped: false,
      membersCapped: false,
    },
    ...over,
  };
}

const sectionOf = (name: string) =>
  screen.getByRole('heading', { name }).closest('section') as HTMLElement;

/** A whole read, split into what the lookup answers and what the blocks answer. */
function splitMember(read: MemberSecurityDetails) {
  const { state: _read, organization, member, ...blocks } = read;
  return {
    target: { state: 'found' as const, organization, member },
    blocks: { state: 'blocks' as const, ...blocks },
  };
}
function splitOrg(read: OrganizationSecurityDetails) {
  const { state: _read, organization, ...blocks } = read;
  return {
    target: { state: 'found' as const, organization },
    blocks: { state: 'blocks' as const, ...blocks },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  const member = splitMember(memberRead());
  h.findMember.mockResolvedValue(member.target);
  h.memberBlocks.mockResolvedValue(member.blocks);
  const org = splitOrg(orgRead());
  h.findOrg.mockResolvedValue(org.target);
  h.orgBlocks.mockResolvedValue(org.blocks);
  h.record.mockResolvedValue(true);
  h.session.mockResolvedValue(ADMIN);
  h.zone.mockResolvedValue('America/Los_Angeles');
});

describe('one view, in its order: the lookup, the ONE viewed_org row, the blocks', () => {
  it("a member's view: lookup, then the row (with the member as its target user), then the account's blocks", async () => {
    const order: string[] = [];
    h.findMember.mockImplementation(async () => {
      order.push('find');
      return splitMember(memberRead()).target;
    });
    h.record.mockImplementation(async () => {
      order.push('record');
      return true;
    });
    h.memberBlocks.mockImplementation(async () => {
      order.push('blocks');
      return splitMember(memberRead()).blocks;
    });
    const answer = await readMemberSecurityView({ organizationId: ORG, userId: MEMBER });
    expect(order).toEqual(['find', 'record', 'blocks']);
    expect(h.findMember).toHaveBeenCalledWith({ organizationId: ORG, userId: MEMBER });
    expect(h.record).toHaveBeenCalledTimes(1);
    expect(h.record).toHaveBeenCalledWith({
      actorUserId: ADMIN.userId,
      actorEmail: ADMIN.email,
      action: 'viewed_org',
      targetOrganizationId: ORG,
      targetUserId: MEMBER,
      detail: { name: 'Example Learning Co', tab: 'security', view: 'member' },
    });
    expect(h.memberBlocks).toHaveBeenCalledWith({ userId: MEMBER }, expect.any(Number));
    expect(answer).toEqual({ ...memberRead(), readAt: expect.any(String) });
  });

  it("an organization's view: lookup, then the row, then its blocks", async () => {
    const order: string[] = [];
    h.findOrg.mockImplementation(async () => {
      order.push('find');
      return splitOrg(orgRead()).target;
    });
    h.record.mockImplementation(async () => {
      order.push('record');
      return true;
    });
    h.orgBlocks.mockImplementation(async () => {
      order.push('blocks');
      return splitOrg(orgRead()).blocks;
    });
    const answer = await readOrganizationSecurityView({ organizationId: ORG });
    expect(order).toEqual(['find', 'record', 'blocks']);
    expect(h.record).toHaveBeenCalledTimes(1);
    expect(h.record).toHaveBeenCalledWith({
      actorUserId: ADMIN.userId,
      actorEmail: ADMIN.email,
      action: 'viewed_org',
      targetOrganizationId: ORG,
      detail: { name: 'Example Learning Co', tab: 'security', view: 'organization' },
    });
    expect(h.orgBlocks).toHaveBeenCalledWith({ organizationId: ORG }, expect.any(Number));
    expect(answer).toEqual({ ...orgRead(), readAt: expect.any(String) });
  });

  it('a lookup that stops writes no row and reads no block', async () => {
    for (const stop of [{ state: 'refused' }, { state: 'not_found' }, { state: 'failed' }]) {
      vi.clearAllMocks();
      h.findMember.mockResolvedValue(stop);
      h.findOrg.mockResolvedValue(stop);
      await expect(
        readMemberSecurityView({ organizationId: ORG, userId: MEMBER }),
      ).resolves.toEqual(stop);
      await expect(readOrganizationSecurityView({ organizationId: ORG })).resolves.toEqual(stop);
      expect(h.record).not.toHaveBeenCalled();
      expect(h.memberBlocks).not.toHaveBeenCalled();
      expect(h.orgBlocks).not.toHaveBeenCalled();
    }
  });

  it('no session behind a passed lookup: refused, no row, no block', async () => {
    h.session.mockResolvedValue(null);
    await expect(readMemberSecurityView({ organizationId: ORG, userId: MEMBER })).resolves.toEqual({
      state: 'refused',
    });
    h.session.mockRejectedValue(new Error('cookies unavailable'));
    await expect(readOrganizationSecurityView({ organizationId: ORG })).resolves.toEqual({
      state: 'refused',
    });
    expect(h.record).not.toHaveBeenCalled();
    expect(h.memberBlocks).not.toHaveBeenCalled();
    expect(h.orgBlocks).not.toHaveBeenCalled();
  });

  it('a row that could not be written: not shown, and no block read', async () => {
    h.record.mockResolvedValue(false);
    await expect(readMemberSecurityView({ organizationId: ORG, userId: MEMBER })).resolves.toEqual({
      state: 'not_recorded',
      name: 'Example Learning Co',
    });
    await expect(readOrganizationSecurityView({ organizationId: ORG })).resolves.toEqual({
      state: 'not_recorded',
      name: 'Example Learning Co',
    });
    expect(h.memberBlocks).not.toHaveBeenCalled();
    expect(h.orgBlocks).not.toHaveBeenCalled();
  });

  it('blocks that refuse (the rule changed between the steps) show nothing', async () => {
    h.memberBlocks.mockResolvedValue({ state: 'refused' });
    h.orgBlocks.mockResolvedValue({ state: 'refused' });
    await expect(readMemberSecurityView({ organizationId: ORG, userId: MEMBER })).resolves.toEqual({
      state: 'refused',
    });
    await expect(readOrganizationSecurityView({ organizationId: ORG })).resolves.toEqual({
      state: 'refused',
    });
  });

  it('a rendered page writes the row once per view', async () => {
    render(await PlatformSecurityDetailsSection({ organizationId: ORG, memberId: MEMBER }));
    expect(h.record).toHaveBeenCalledTimes(1);
  });
});

describe('PlatformSecurityDetailsSection: which read, and what a stop shows', () => {
  it('no member: the organization read, never the member read', async () => {
    render(await PlatformSecurityDetailsSection({ organizationId: ORG, memberId: null }));
    expect(h.findOrg).toHaveBeenCalledWith({ organizationId: ORG });
    expect(h.findMember).not.toHaveBeenCalled();
    expect(h.memberBlocks).not.toHaveBeenCalled();
    expect(
      screen.getByRole('heading', { name: 'Security details: Example Learning Co' }),
    ).toBeInTheDocument();
  });

  it('a member: the member read in this organization, never the organization read', async () => {
    render(await PlatformSecurityDetailsSection({ organizationId: ORG, memberId: MEMBER }));
    expect(h.findMember).toHaveBeenCalledWith({ organizationId: ORG, userId: MEMBER });
    expect(h.findOrg).not.toHaveBeenCalled();
    expect(h.orgBlocks).not.toHaveBeenCalled();
    expect(
      screen.getByRole('heading', { name: 'Security details: Riley Example' }),
    ).toBeInTheDocument();
  });

  it('a refusal shows nothing at all, writes nothing, and asks for no zone', async () => {
    h.findOrg.mockResolvedValue({ state: 'refused' });
    render(await PlatformSecurityDetailsSection({ organizationId: ORG, memberId: null }));
    const section = screen.getByRole('region', { name: 'Security details' });
    expect(section).toBeEmptyDOMElement();
    expect(h.zone).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
  });

  it('a view that could not be recorded says so and shows nothing of the account', async () => {
    h.record.mockResolvedValue(false);
    render(await PlatformSecurityDetailsSection({ organizationId: ORG, memberId: MEMBER }));
    const section = screen.getByRole('region', { name: 'Security details' });
    expect(section).toHaveTextContent(
      'This view could not be recorded in the platform audit trail, so it is not shown.',
    );
    expect(section).not.toHaveTextContent('Authenticators');
    expect(h.memberBlocks).not.toHaveBeenCalled();
  });

  it('not found and failed have their own words', async () => {
    h.findMember.mockResolvedValue({ state: 'not_found' });
    const first = render(
      await PlatformSecurityDetailsSection({ organizationId: ORG, memberId: MEMBER }),
    );
    expect(first.container).toHaveTextContent('That member of this organization was not found.');
    first.unmount();
    h.findOrg.mockResolvedValue({ state: 'failed' });
    render(await PlatformSecurityDetailsSection({ organizationId: ORG, memberId: null }));
    expect(screen.getByRole('region', { name: 'Security details' })).toHaveTextContent(
      'Could not check this organization. Reload this page to try again.',
    );
  });
});

describe("MemberView: one member's details", () => {
  it('every block; the only buttons are the session tools under Active sessions; no form', () => {
    render(<MemberView read={memberRead()} timeZone="America/Los_Angeles" />);
    const sessions = sectionOf('Active sessions');
    expect(sessions).toHaveTextContent('Work laptop');
    expect(sessions).toHaveTextContent('Chrome on macOS');
    expect(sessions).toHaveTextContent('Second step');
    expect(sessions).toHaveTextContent('203.0.113.7');
    expect(sessions).toHaveTextContent('Session 5e550001');
    expect(sessions).toHaveTextContent('StockPilot app on iOS');
    expect(sessions).toHaveTextContent('unknown IP');
    expect(sessions).toHaveTextContent('Session 5e550002');
    expect(sessions).toHaveTextContent('Newest activity first');
    // Every button on the view is a session tool, inside Active sessions.
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual([
      'End this session',
      'End this session',
      'End all sessions',
      'Sign out everywhere and require a new password',
    ]);
    for (const b of buttons) expect(sessions).toContainElement(b);
    expect(document.querySelector('form')).toBeNull();
    for (const title of ['Authenticators', 'Passkeys', 'Recovery codes', 'Sign-in alerts']) {
      expect(within(sectionOf(title)).queryAllByRole('button')).toEqual([]);
    }
    const factors = sectionOf('Authenticators');
    expect(factors).toHaveTextContent("Under the passkey second step's reserved name");
    expect(factors).toHaveTextContent('Work phone');
    expect(factors).toHaveTextContent('Not finished');
    expect(factors).toHaveTextContent('Authenticator app');
    expect(sectionOf('Passkeys')).toHaveTextContent('Laptop');
    expect(sectionOf('Passkeys')).toHaveTextContent('Last used never');
    expect(sectionOf('Recovery codes')).toHaveTextContent('7 of 10 unused.');
    const alerts = sectionOf('Sign-in alerts');
    expect(alerts).toHaveTextContent('New device and new country');
    expect(alerts).toHaveTextContent('Chrome on macOS');
    expect(alerts).toHaveTextContent('Example Falls, Canada');
    expect(alerts).toHaveTextContent('Reported: not them');
  });

  it("sessions: times in the viewer's zone, signed in, last active and an end time when set", () => {
    render(<MemberView read={memberRead()} timeZone="America/Los_Angeles" />);
    const sessions = sectionOf('Active sessions');
    expect(sessions).toHaveTextContent('Signed in 28 Nov 2026, 9:00 AM PST');
    expect(sessions).toHaveTextContent('Last active 29 Nov 2026, 12:00 PM PST');
    expect(sessions).toHaveTextContent('Ends 20 Dec 2026, 9:00 AM PST');
  });

  it('sessions that could not be read: "Could not load" for that block alone; End all sessions stays offered', () => {
    render(<MemberView read={memberRead({ sessions: { state: 'failed' } })} timeZone={null} />);
    const sessions = sectionOf('Active sessions');
    expect(sessions).toHaveTextContent('Could not load. Reload this page to try again.');
    expect(sectionOf('Authenticators')).toHaveTextContent('Work phone');
    expect(within(sessions).queryByRole('button', { name: 'End this session' })).toBeNull();
    expect(within(sessions).getByRole('button', { name: 'End all sessions' })).toBeEnabled();
    expect(
      within(sessions).getByRole('button', {
        name: 'Sign out everywhere and require a new password',
      }),
    ).toBeEnabled();
  });

  it('no session: said, and End all sessions is disabled with its reason (the new password still offered)', () => {
    render(
      <MemberView
        read={memberRead({ sessions: { state: 'ok', rows: [], capped: false } })}
        timeZone={null}
      />,
    );
    const sessions = sectionOf('Active sessions');
    expect(sessions).toHaveTextContent('No active sessions.');
    expect(within(sessions).getByRole('button', { name: 'End all sessions' })).toBeDisabled();
    expect(sessions).toHaveTextContent('No active sessions to end.');
    expect(
      within(sessions).getByRole('button', {
        name: 'Sign out everywhere and require a new password',
      }),
    ).toBeEnabled();
  });

  it('exactly 50 sessions back: "Showing the 50 most recent sessions."', () => {
    const base = memberRead().sessions;
    if (base.state !== 'ok') throw new Error('fixture');
    render(
      <MemberView read={memberRead({ sessions: { ...base, capped: true } })} timeZone={null} />,
    );
    expect(sectionOf('Active sessions')).toHaveTextContent('Showing the 50 most recent sessions.');
  });

  it("a platform administrator's account: no End this session, and the tools disabled with the reason", () => {
    render(<MemberView read={memberRead()} timeZone={null} protectedAdmin />);
    const sessions = sectionOf('Active sessions');
    expect(within(sessions).queryByRole('button', { name: 'End this session' })).toBeNull();
    expect(within(sessions).getByRole('button', { name: 'End all sessions' })).toBeDisabled();
    expect(
      within(sessions).getByRole('button', {
        name: 'Sign out everywhere and require a new password',
      }),
    ).toBeDisabled();
    expect(sessions).toHaveTextContent("Not offered for a platform administrator's account.");
  });

  it('no email on file: the typed-email tools are disabled with the reason; End this session stays', () => {
    const read = memberRead();
    render(
      <MemberView
        read={{ ...read, signInEmail: null, member: { ...read.member, email: null } }}
        timeZone={null}
      />,
    );
    const sessions = sectionOf('Active sessions');
    expect(within(sessions).getAllByRole('button', { name: 'End this session' })).toHaveLength(2);
    expect(within(sessions).getByRole('button', { name: 'End all sessions' })).toBeDisabled();
    expect(sessions).toHaveTextContent('no sign-in email to type');
  });

  it('session rows wrap instead of widening a phone screen (390 px)', () => {
    const { container } = render(<MemberView read={memberRead()} timeZone={null} />);
    const items = sectionOf('Active sessions').querySelectorAll('li');
    expect(items).toHaveLength(2);
    for (const li of items) {
      expect(li.className).toContain('flex-wrap');
      expect(li.className).toContain('[overflow-wrap:anywhere]');
      expect(li.className).toContain('min-w-0');
    }
    expect(container.querySelector('table')).toBeNull();
    expect(container.querySelector('[style*="min-width"]')).toBeNull();
    // The tools' buttons wrap their words instead of holding one line.
    for (const b of within(sectionOf('Active sessions')).getAllByRole('button')) {
      expect(b.className).toContain('whitespace-normal');
    }
  });

  it('the read time comes from the server (taken once), not the browser clock', async () => {
    const now = Date.parse('2026-11-29T21:30:00Z');
    const m = await readMemberSecurityView({ organizationId: ORG, userId: MEMBER }, now);
    const o = await readOrganizationSecurityView({ organizationId: ORG }, now);
    expect(m.state === 'read' && m.readAt).toBe('2026-11-29T21:30:00.000Z');
    expect(o.state === 'read' && o.readAt).toBe('2026-11-29T21:30:00.000Z');
  });

  it("both views say when they were read, in the viewer's zone on the 12-hour clock", () => {
    const { unmount } = render(<MemberView read={memberRead()} timeZone="America/Los_Angeles" />);
    expect(screen.getByText(/Read at/)).toHaveTextContent('Read at 29 Nov 2026, 1:30 PM PST');
    unmount();
    render(<OrganizationView read={orgRead()} timeZone="America/Los_Angeles" />);
    expect(screen.getByText(/Read at/)).toHaveTextContent('Read at 29 Nov 2026, 1:30 PM PST');
  });

  it("times are in the viewer's zone on the 12-hour clock, with the exact UTC in the title", () => {
    render(<MemberView read={memberRead()} timeZone="America/Los_Angeles" />);
    const alerts = sectionOf('Sign-in alerts');
    const time = within(alerts).getByText('28 Nov 2026, 1:00 AM PST');
    expect(time.closest('time')).toHaveAttribute('title', '28 Nov 2026, 09:00 UTC');
    // The zone is named once, at the top.
    expect(sectionOf('Security details: Riley Example')).toHaveTextContent(
      /In Pacific (Standard|Daylight) Time \(America\/Los_Angeles\)\./,
    );
  });

  it('a block that failed says "Could not load" and the others still show', () => {
    render(
      <MemberView
        read={memberRead({ passkeys: { state: 'failed' }, recoveryCodes: { state: 'failed' } })}
        timeZone={null}
      />,
    );
    expect(sectionOf('Passkeys')).toHaveTextContent(
      'Could not load. Reload this page to try again.',
    );
    expect(sectionOf('Recovery codes')).toHaveTextContent('Could not load.');
    expect(sectionOf('Authenticators')).toHaveTextContent('Work phone');
    expect(sectionOf('Sign-in alerts')).toHaveTextContent('Chrome on macOS');
  });

  it('a member with no authenticator, passkey, codes or alerts: each block says so', () => {
    render(
      <MemberView
        read={memberRead({
          factors: { state: 'ok', rows: [], capped: false },
          passkeys: { state: 'ok', rows: [], capped: false },
          recoveryCodes: { state: 'ok', total: 0, unused: 0 },
          signInAlerts: { state: 'ok', rows: [], capped: false },
        })}
        timeZone={null}
      />,
    );
    expect(sectionOf('Authenticators')).toHaveTextContent('No authenticator.');
    expect(sectionOf('Passkeys')).toHaveTextContent('No passkey.');
    expect(sectionOf('Recovery codes')).toHaveTextContent('None made.');
    expect(sectionOf('Sign-in alerts')).toHaveTextContent('No sign-in alert in the last 90 days.');
  });

  it('a block the cap cut says so', () => {
    const base = memberRead().signInAlerts;
    if (base.state !== 'ok') throw new Error('fixture');
    render(
      <MemberView read={memberRead({ signInAlerts: { ...base, capped: true } })} timeZone={null} />,
    );
    expect(sectionOf('Sign-in alerts')).toHaveTextContent('Showing the newest 50.');
  });

  it('its links go back to Users and to the organization, never prefetched', () => {
    render(<MemberView read={memberRead()} timeZone={null} />);
    const links = screen.getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      `/platform/orgs/${ORG}?tab=users`,
      `/platform/orgs/${ORG}?tab=security`,
    ]);
    for (const a of links) expect(a).toHaveAttribute('data-prefetch', 'false');
  });
});

describe("OrganizationView: one organization's details", () => {
  it('API keys: the prefix as the organization sees it, scopes, status; no hash', () => {
    const { container } = render(
      <OrganizationView read={orgRead()} timeZone="America/Los_Angeles" />,
    );
    const keys = sectionOf('API keys');
    expect(keys).toHaveTextContent('Warehouse sync');
    expect(keys).toHaveTextContent('sk_live_00000000…··· · inventory:read, orders:read');
    expect(keys).toHaveTextContent('sk_live_11111111…··· · no scopes');
    expect(within(keys).getByText('Active')).toBeInTheDocument();
    expect(within(keys).getByText('Revoked')).toBeInTheDocument();
    expect(container.innerHTML).not.toMatch(/key_hash|hash/i);
  });

  it("sign-in alerts with the member, the organization's device words, and the answer", () => {
    render(<OrganizationView read={orgRead()} timeZone={null} />);
    const alerts = sectionOf('Sign-in alerts');
    expect(alerts).toHaveTextContent('Riley Example');
    expect(alerts).toHaveTextContent('riley@example.test');
    expect(alerts).toHaveTextContent('StockPilot app on iPhone');
    expect(alerts).toHaveTextContent('Phone app');
    expect(alerts).toHaveTextContent('Place not known');
    expect(alerts).toHaveTextContent('No answer yet');
  });

  it('audit: the event in words, the person, System and Deleted user told apart, the address, the fixed cap said', () => {
    render(<OrganizationView read={orgRead()} timeZone={null} />);
    const audit = sectionOf('Audit log');
    expect(audit).toHaveTextContent('API key · Created');
    expect(audit).toHaveTextContent('Riley Example');
    expect(audit).toHaveTextContent('203.0.113.7');
    expect(audit).toHaveTextContent('Deleted user');
    expect(audit).toHaveTextContent('System');
    expect(audit).toHaveTextContent('Showing the newest 50 only.');
  });

  it('a block that failed says "Could not load" and the others still show', () => {
    render(<OrganizationView read={orgRead({ apiKeys: { state: 'failed' } })} timeZone={null} />);
    expect(sectionOf('API keys')).toHaveTextContent(
      'Could not load. Reload this page to try again.',
    );
    expect(sectionOf('Audit log')).toHaveTextContent('API key · Created');
    expect(sectionOf('Sign-in alerts')).toHaveTextContent('Riley Example');
  });

  it('an organization with no keys says so', () => {
    render(
      <OrganizationView
        read={orgRead({ apiKeys: { state: 'ok', rows: [], capped: false } })}
        timeZone={null}
      />,
    );
    expect(sectionOf('API keys')).toHaveTextContent('No API keys.');
  });

  it('the member cap is said when it was reached', () => {
    const base = orgRead().signInAlerts;
    if (base.state !== 'ok') throw new Error('fixture');
    render(
      <OrganizationView
        read={orgRead({ signInAlerts: { ...base, membersCapped: true } })}
        timeZone={null}
      />,
    );
    expect(
      screen.getByText('Showing alerts for the 1,000 most recently added members.'),
    ).toBeInTheDocument();
  });

  it('read only but for the tools, links never prefetched, and rows that wrap instead of widening a phone screen', () => {
    const { container } = render(<OrganizationView read={orgRead()} timeZone={null} />);
    // The only buttons: the key tools on the active key's row, and the rule's tool.
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual([
      'Pause key',
      'Revoke key',
      'Require authenticator for everyone',
    ]);
    const activeRow = within(sectionOf('API keys')).getByText('Warehouse sync').closest('li');
    expect(activeRow).toContainElement(buttons[0]!);
    expect(activeRow).toContainElement(buttons[1]!);
    expect(sectionOf('Authenticator rule')).toContainElement(buttons[2]!);
    for (const title of ['Sign-in alerts', 'Audit log']) {
      expect(within(sectionOf(title)).queryAllByRole('button')).toEqual([]);
    }
    expect(document.querySelector('form')).toBeNull();
    for (const b of buttons) expect(b.className).toContain('whitespace-normal');
    expect(sectionOf('Security details: Example Learning Co')).toHaveTextContent(
      "Read only, except the key tools on each API key and the authenticator rule's tools, which ask for your authenticator code and a confirmation, and are recorded in the platform audit trail.",
    );
    for (const a of screen.getAllByRole('link'))
      expect(a).toHaveAttribute('data-prefetch', 'false');
    // No table with a minimum width, no nowrap row: every row wraps and breaks long words.
    expect(container.querySelector('table')).toBeNull();
    expect(container.querySelector('[style*="min-width"]')).toBeNull();
    const items = container.querySelectorAll('li');
    expect(items.length).toBeGreaterThan(0);
    for (const li of items) {
      expect(li.className).toContain('flex-wrap');
      expect(li.className).toContain('[overflow-wrap:anywhere]');
      expect(li.className).toContain('min-w-0');
    }
  });

  it('a key the platform paused on its row: Paused, since when and until when, overdue when its end passed, and Release key', () => {
    const base = orgRead().apiKeys;
    if (base.state !== 'ok') throw new Error('fixture');
    render(
      <OrganizationView
        read={orgRead({
          apiKeys: {
            ...base,
            rows: [
              {
                ...base.rows[0]!,
                status: 'paused',
                platformHold: {
                  since: '2026-11-29T20:00:01.000Z',
                  until: '2026-11-29T21:00:00.000Z',
                  releaseOverdue: true,
                },
              },
              {
                ...base.rows[0]!,
                id: KEY_B,
                name: 'Second',
                status: 'paused',
                platformHold: {
                  since: '2026-11-29T20:00:01.000Z',
                  until: null,
                  releaseOverdue: false,
                },
              },
            ],
          },
        })}
        timeZone="America/Los_Angeles"
      />,
    );
    const keys = sectionOf('API keys');
    expect(within(keys).getAllByText('Paused')).toHaveLength(2);
    expect(keys).toHaveTextContent(
      'Paused by the platform since 29 Nov 2026, 12:00 PM PST (29 Nov 2026, 20:00 UTC), until 29 Nov 2026, 1:00 PM PST',
    );
    expect(keys).toHaveTextContent(
      'Paused by the platform since 29 Nov 2026, 12:00 PM PST (29 Nov 2026, 20:00 UTC), until released',
    );
    expect(within(keys).getAllByText('Release overdue')).toHaveLength(1);
    expect(
      within(keys)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Release key', 'Revoke key', 'Release key', 'Revoke key']);
  });

  it('a key the platform paused the earlier way: Paused, since when, and Release key; its expiry is not shown as its own', () => {
    const base = orgRead().apiKeys;
    if (base.state !== 'ok') throw new Error('fixture');
    render(
      <OrganizationView
        read={orgRead({
          apiKeys: {
            ...base,
            rows: [
              {
                ...base.rows[0]!,
                status: 'paused',
                expiresAt: '2026-11-29T20:00:00.000Z',
                platformPause: {
                  since: '2026-11-29T20:00:01.000Z',
                  pausedAt: '2026-11-29T20:00:01.000Z',
                  previousExpiresAt: null,
                },
              },
            ],
          },
        })}
        timeZone="America/Los_Angeles"
      />,
    );
    const keys = sectionOf('API keys');
    expect(within(keys).getByText('Paused')).toBeInTheDocument();
    expect(keys).toHaveTextContent(
      'Paused by the platform the earlier way (by its expiry) since 29 Nov 2026, 12:00 PM PST',
    );
    expect(keys).not.toHaveTextContent('Expires');
    expect(
      within(keys)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Release key', 'Revoke key']);
  });

  it('a key with its own expiry says it; an expired key offers only Revoke; a row with no id offers no tool', () => {
    const base = orgRead().apiKeys;
    if (base.state !== 'ok') throw new Error('fixture');
    render(
      <OrganizationView
        read={orgRead({
          apiKeys: {
            ...base,
            rows: [
              { ...base.rows[0]!, expiresAt: '2027-01-01T08:00:00.000Z' },
              {
                ...base.rows[0]!,
                id: KEY_B,
                name: 'Expired export',
                status: 'expired',
                expiresAt: '2026-11-01T08:00:00.000Z',
              },
              { ...base.rows[0]!, id: null, name: 'Odd row' },
            ],
          },
        })}
        timeZone="America/Los_Angeles"
      />,
    );
    const keys = sectionOf('API keys');
    expect(keys).toHaveTextContent('Expires 1 Jan 2027, 12:00 AM PST');
    expect(keys).toHaveTextContent('Expired 1 Nov 2026, 1:00 AM PDT');
    const expiredRow = within(keys).getByText('Expired export').closest('li') as HTMLElement;
    expect(
      within(expiredRow)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Revoke key']);
    const oddRow = within(keys).getByText('Odd row').closest('li') as HTMLElement;
    expect(within(oddRow).queryAllByRole('button')).toEqual([]);
  });

  it('a key whose pause records were not read in full says so on its own row', () => {
    const base = orgRead().apiKeys;
    if (base.state !== 'ok') throw new Error('fixture');
    render(
      <OrganizationView
        read={orgRead({
          apiKeys: {
            ...base,
            pauseRecords: 'capped',
            rows: [{ ...base.rows[0]!, pauseUnread: true }, base.rows[1]!],
          },
        })}
        timeZone={null}
      />,
    );
    const keys = sectionOf('API keys');
    const first = within(keys).getByText(base.rows[0]!.name).closest('li') as HTMLElement;
    expect(first).toHaveTextContent('could not be read in full, so Release key is not offered');
    const second = within(keys).getByText(base.rows[1]!.name).closest('li') as HTMLElement;
    expect(second).not.toHaveTextContent('could not be read in full');
  });

  it('the pause records: cut says the cap, unread says no Release is offered; read says nothing', () => {
    const base = orgRead().apiKeys;
    if (base.state !== 'ok') throw new Error('fixture');
    const capped = render(
      <OrganizationView
        read={orgRead({ apiKeys: { ...base, pauseRecords: 'capped' } })}
        timeZone={null}
      />,
    );
    expect(sectionOf('API keys')).toHaveTextContent(
      "The platform's pause records were not read in full for some keys. Those keys say so below and show no Release key.",
    );
    capped.unmount();
    const failed = render(
      <OrganizationView
        read={orgRead({ apiKeys: { ...base, pauseRecords: 'failed' } })}
        timeZone={null}
      />,
    );
    expect(sectionOf('API keys')).toHaveTextContent(
      'Whether a key was paused by the platform could not be read, so Release key is not offered. Reload this page to try again.',
    );
    failed.unmount();
    render(<OrganizationView read={orgRead()} timeZone={null} />);
    expect(sectionOf('API keys')).not.toHaveTextContent('pause and release records');
    expect(sectionOf('API keys')).not.toHaveTextContent('could not be read');
  });

  it('the authenticator rule in plain words, each rule; the raise, open or changed since', () => {
    const rule = (r: OrganizationSecurityDetails['authenticatorRule']) =>
      render(
        <OrganizationView
          read={orgRead({ authenticatorRule: r })}
          timeZone="America/Los_Angeles"
        />,
      );
    let v = rule({ state: 'ok', rule: { policy: 'optional', raise: { state: 'none' } } });
    expect(sectionOf('Authenticator rule')).toHaveTextContent(
      'Now: Optional. Members choose whether to use an authenticator.',
    );
    v.unmount();
    v = rule({ state: 'ok', rule: { policy: 'admins_required', raise: { state: 'none' } } });
    expect(sectionOf('Authenticator rule')).toHaveTextContent(
      'Now: Required for admins. Owners and admins must use an authenticator; other members choose.',
    );
    v.unmount();
    v = rule({
      state: 'ok',
      rule: {
        policy: 'all_required',
        raise: {
          state: 'open',
          since: '2026-11-29T20:00:00.000Z',
          previousPolicy: 'admins_required',
          pressId: '0d000000-0000-4000-8000-000000000001',
        },
      },
    });
    let block = sectionOf('Authenticator rule');
    expect(block).toHaveTextContent(
      'Now: Required for everyone. Every member must use an authenticator.',
    );
    expect(block).toHaveTextContent(
      'Raised to Required for everyone by the platform on 29 Nov 2026, 12:00 PM PST (29 Nov 2026, 20:00 UTC); before that it was Required for admins.',
    );
    expect(
      within(block)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Restore previous rule (Required for admins)']);
    v.unmount();
    v = rule({
      state: 'ok',
      rule: {
        policy: 'all_required',
        raise: {
          state: 'changed_by_org',
          since: '2026-11-29T20:00:00.000Z',
          previousPolicy: 'optional',
          pressId: '0d000000-0000-4000-8000-000000000001',
        },
      },
    });
    block = sectionOf('Authenticator rule');
    expect(block).toHaveTextContent(
      'The platform raised this rule on 29 Nov 2026, 12:00 PM PST (29 Nov 2026, 20:00 UTC), and it has been changed in the organization since (see the audit log below), so Restore is not offered.',
    );
    expect(within(block).queryAllByRole('button')).toEqual([]);
    v.unmount();
    rule({ state: 'failed' });
    block = sectionOf('Authenticator rule');
    expect(block).toHaveTextContent('Could not load. Reload this page to try again.');
    expect(within(block).queryAllByRole('button')).toEqual([]);
    expect(sectionOf('API keys')).toHaveTextContent('Warehouse sync');
  });
});
