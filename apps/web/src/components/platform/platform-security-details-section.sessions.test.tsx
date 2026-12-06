import { render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A member's Active sessions, end to end on the server side (S5-R2b): the
 * REAL reads (findSecurityDetailsMember, readMemberSecurityBlocks and the
 * sessions list behind them) into the REAL section, over a service client
 * whose admin_list_user_sessions answers full session ids. What reaches the
 * page must hold no full id: not the rendered markup, not the props handed to
 * the client components (which the server serializes into the page), and not
 * the viewed_org record. Only the gate (asked for yes), the viewer and the
 * actions are stubs. Made-up people only.
 */

const ORG = '0d100000-0000-4000-8000-000000000001';
const MEMBER = '0d100000-0000-4000-8000-0000000000b1';
const ADMIN = {
  userId: '0d100000-0000-4000-8000-0000000000ad',
  email: 'console-admin@example.test',
};
const SESSION_IDS = [
  '5e55e001-8a1b-4c2d-9e3f-0a1b2c3d4e5f',
  '5e55e002-7b2c-4d3e-8f40-1b2c3d4e5f60',
  '5e55e003-6c3d-4e4f-9051-2c3d4e5f6071',
];

type Answer = { data: unknown; error: unknown; count?: number | null };

const h = vi.hoisted(() => ({
  record: vi.fn(async (_row: unknown) => true),
  report: vi.fn(async (_e: unknown, _c: unknown) => undefined),
  clientProps: [] as unknown[],
}));

vi.mock('@/lib/auth/platform-admin', () => ({
  checkPlatformConsoleRead: vi.fn(async () => ({ ok: true })),
  isPlatformAdmin: () => false,
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => fakeAdmin() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));
vi.mock('@/server/services/platform/audit', () => ({ recordPlatformAudit: h.record }));
vi.mock('@/lib/auth/session', () => ({ getServerSession: vi.fn(async () => ADMIN) }));
vi.mock('@/lib/platform/viewer-time-zone', () => ({
  readPlatformViewerTimeZone: vi.fn(async () => 'America/Los_Angeles'),
}));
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
// The real client components, with every prop the server hands them recorded.
vi.mock('@/components/platform/member-session-tools', async (importOriginal) => {
  const real = await importOriginal<typeof import('./member-session-tools')>();
  const { createElement } = await import('react');
  return {
    ...real,
    EndSessionButton: (p: ComponentProps<typeof real.EndSessionButton>) => {
      h.clientProps.push(p);
      return createElement(real.EndSessionButton, p);
    },
    MemberSessionTools: (p: ComponentProps<typeof real.MemberSessionTools>) => {
      h.clientProps.push(p);
      return createElement(real.MemberSessionTools, p);
    },
  };
});

import { PlatformSecurityDetailsSection } from './platform-security-details-section';

const ANSWERS: Record<string, () => Answer> = {
  organizations: () => ({ data: { id: ORG, name: 'Example Learning Co' }, error: null }),
  organization_members: () => ({
    data: {
      role: 'staff',
      user_profiles: { full_name: 'Riley Example', email: 'riley@example.test', disabled_at: null },
    },
    error: null,
  }),
  member_passkeys: () => ({ data: [], error: null }),
  mfa_recovery_codes: () => ({ data: null, error: null, count: 0 }),
  sign_in_alerts: () => ({ data: [], error: null }),
};

let sessionsAnswer: () => Answer;
/** The account's sign-in email as Auth has it (the profile's is riley@example.test). */
let authEmail: string | null;

function fakeAdmin() {
  return {
    from(table: string) {
      const builder: unknown = new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === 'then') {
              return (res: (v: Answer) => unknown, rej: (e: unknown) => unknown) =>
                Promise.resolve()
                  .then(() => (ANSWERS[table] ?? (() => ({ data: [], error: null })))())
                  .then(res, rej);
            }
            return () => builder;
          },
        },
      );
      return builder;
    },
    rpc: async (fn: string) =>
      fn === 'admin_list_user_sessions' ? sessionsAnswer() : { data: null, error: { code: 'x' } },
    auth: {
      admin: {
        mfa: { listFactors: async () => ({ data: { factors: [] }, error: null }) },
        getUserById: async (id: string) => ({
          data: { user: { id, email: authEmail } },
          error: null,
        }),
      },
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.clientProps = [];
  authEmail = 'riley@example.test';
  sessionsAnswer = () => ({
    data: SESSION_IDS.map((id, i) => ({
      id,
      user_agent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Safari/604.1',
      ip: `203.0.113.${10 + i}`,
      created_at: `2026-11-2${i}T17:00:00+00:00`,
      refreshed_at: null,
      aal: i === 0 ? 'aal2' : 'aal1',
      not_after: null,
      custom_name: i === 0 ? 'Riley phone' : null,
    })),
    error: null,
  });
});

/** Every form of a full id a page could carry: the id, and anything past its first 8 characters. */
function expectNoFullSessionId(text: string) {
  for (const id of SESSION_IDS) {
    expect(text).not.toContain(id);
    expect(text.toLowerCase()).not.toContain(id.slice(8).toLowerCase());
    expect(text).not.toContain(id.replace(/-/g, ''));
  }
}

describe('Active sessions, from the real reads to the page', () => {
  it('shows each session by its 8-character ref; the full id is in no markup, no client prop, no record', async () => {
    const { container } = render(
      await PlatformSecurityDetailsSection({ organizationId: ORG, memberId: MEMBER }),
    );
    const sessions = screen.getByRole('heading', { name: 'Active sessions' }).closest('section')!;
    for (const id of SESSION_IDS) {
      expect(sessions).toHaveTextContent(`Session ${id.slice(0, 8)}`);
    }
    expect(sessions).toHaveTextContent('Riley phone');
    expect(sessions).toHaveTextContent('Safari on iOS');
    expect(sessions).toHaveTextContent('203.0.113.10');
    expect(within(sessions).getAllByRole('button', { name: 'End this session' })).toHaveLength(3);

    // The markup, every attribute included.
    expectNoFullSessionId(container.innerHTML);
    // What the server hands the client components (serialized into the page).
    expect(h.clientProps.length).toBe(4);
    expectNoFullSessionId(JSON.stringify(h.clientProps));
    expect(h.clientProps).toContainEqual(
      expect.objectContaining({
        session: { ref: '5e55e001', signedInAt: '2026-11-20T17:00:00+00:00' },
      }),
    );
    // The view's record: never a session, an address or a device (ruling S5).
    expect(h.record).toHaveBeenCalledTimes(1);
    const recorded = JSON.stringify(h.record.mock.calls);
    expectNoFullSessionId(recorded);
    expect(recorded).not.toContain('5e55e00');
    expect(recorded).not.toContain('203.0.113');
    expect(recorded).not.toContain('Riley phone');
    expect(h.report).not.toHaveBeenCalled();
  });

  it('a database older than 0485: the sessions block alone says "Could not load"; the page still renders', async () => {
    sessionsAnswer = () => ({
      data: null,
      error: { code: 'PGRST202', message: 'no such function' },
    });
    render(await PlatformSecurityDetailsSection({ organizationId: ORG, memberId: MEMBER }));
    const sessions = screen.getByRole('heading', { name: 'Active sessions' }).closest('section')!;
    expect(sessions).toHaveTextContent('Could not load. Reload this page to try again.');
    expect(screen.getByRole('heading', { name: 'Passkeys' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Recovery codes' })).toBeInTheDocument();
    expect(h.report).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.report.mock.calls)).not.toContain('no such function');
  });

  it('the sign-in email is read from Auth and handed to the tools; one address is shown when both agree', async () => {
    render(await PlatformSecurityDetailsSection({ organizationId: ORG, memberId: MEMBER }));
    expect(h.clientProps).toContainEqual(
      expect.objectContaining({ signInEmail: 'riley@example.test' }),
    );
    expect(screen.queryByText(/Sign-in email:/)).toBeNull();
    expect(screen.queryByText(/Profile email:/)).toBeNull();
  });

  it('a profile email that differs from the sign-in email: both shown, labeled; the tools get the sign-in email', async () => {
    authEmail = 'riley.signin@example.test';
    render(await PlatformSecurityDetailsSection({ organizationId: ORG, memberId: MEMBER }));
    expect(screen.getByText(/Sign-in email:/).parentElement).toHaveTextContent(
      'riley.signin@example.test',
    );
    expect(screen.getByText(/Profile email:/).parentElement).toHaveTextContent(
      'riley@example.test',
    );
    const tools = h.clientProps.find((p) => p && typeof p === 'object' && 'signInEmail' in p);
    expect(tools).toMatchObject({ signInEmail: 'riley.signin@example.test' });
    expect(JSON.stringify(tools)).not.toContain('riley@example.test');
  });

  it('an account with no sign-in email: the tools are told so (null)', async () => {
    authEmail = null;
    render(await PlatformSecurityDetailsSection({ organizationId: ORG, memberId: MEMBER }));
    expect(h.clientProps).toContainEqual(expect.objectContaining({ signInEmail: null }));
  });
});
