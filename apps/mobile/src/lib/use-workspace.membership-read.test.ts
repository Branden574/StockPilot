import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MIN_TOKEN_LIFE_MS } from './membership-read-session';
import {
  beginSetUpRead,
  noteAccountLive,
  registerAccountCheck,
  resetSetUpInputsForTests,
  setUpInputsView,
  workspaceAccessIn,
} from './set-up-inputs';
import { loadOrgs } from './use-workspace';

/**
 * THE MEMBERSHIP READ COUNTS ONLY UNDER THE USER'S OWN TOKEN (review of
 * docket B170, rules 1a and 1b), EXECUTED through the real loadOrgs and the
 * real answers store (set-up-inputs.ts). supabase-js sends the project's
 * public key when auth-js holds no session (a token that expired and could
 * not be renewed), and the public role reads organization_members under a
 * rule that lists rows only to a signed-in member: an answer of no
 * workspace at all, for a member still in every one. Such a read must record
 * nothing, so nothing is ever held or parked on it.
 */

vi.mock('react', () => ({ useState: (v: unknown) => [v, () => {}], useEffect: () => {} }));
vi.mock('./auth-context', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getAllKeys: async () => [],
    getItem: async () => null,
    setItem: async () => {},
    removeItem: async () => {},
  },
}));
vi.mock('./db', () => ({ deleteOrgData: vi.fn(async () => {}) }));
vi.mock('./enabled-modules', () => ({ refreshEnabledModules: vi.fn() }));
vi.mock('./use-effective-permissions', () => ({ refreshEffectivePermissions: async () => {} }));
vi.mock('./warehouse-scope', () => ({ refreshWarehouseScope: async () => {} }));
vi.mock('./use-cache-owner', () => ({ refreshCacheOwner: async () => {} }));
vi.mock('./sync', () => ({
  syncNow: vi.fn(async () => {}),
  syncAfterRunning: vi.fn(async () => {}),
}));
vi.mock('./cycle-count-sync', () => ({ cycleCountSync: { forceSync: vi.fn(async () => {}) } }));

type StoredSession = { access_token: string; expires_at: number; user: { id: string } } | null;
const device = vi.hoisted(() => ({
  /** What auth-js holds now (supabase.auth.getSession). */
  session: null as StoredSession,
  /** The workspaces the server lists for the read. */
  orgs: [] as string[],
  /** Runs while the read is out (a sign-out, another sign-in). */
  duringRead: null as null | (() => void),
  /** The Authorization header each read was sent with. */
  sentWith: [] as (string | null)[],
}));

vi.mock('./supabase', () => {
  const read = () => {
    let authorization: string | null = null;
    const members = {
      select: () => members,
      setHeader: (name: string, value: string) => {
        if (name === 'Authorization') authorization = value;
        return members;
      },
      eq: () => members,
      not: async () => {
        device.sentWith.push(authorization);
        device.duringRead?.();
        return {
          data: device.orgs.map((id) => ({
            role: 'staff',
            organization_id: id,
            organizations: { name: id, mfa_policy: 'optional' },
          })),
          error: null,
          status: 200,
        };
      },
    };
    return members;
  };
  return {
    supabase: {
      from: () => read(),
      auth: {
        getSession: async () => ({ data: { session: device.session }, error: null }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      },
    },
    readDeviceAuthSession: async () => ({ present: !!device.session, userId: null }),
  };
});

/** A made-up access token naming sign-in `sid` (a JWT's payload is base64url JSON). */
function token(sid: string): string {
  const payload = Buffer.from(JSON.stringify({ session_id: sid, sub: 'u1' })).toString('base64url');
  return `h.${payload}.s`;
}
const inAnHour = () => Math.floor(Date.now() / 1000) + 3600;
const signedIn = (sid = 'sign-in-1', expiresAt = inAnHour()): StoredSession => ({
  access_token: token(sid),
  expires_at: expiresAt,
  user: { id: 'u1' },
});

const checks = { count: 0 };
beforeEach(() => {
  resetSetUpInputsForTests();
  device.session = signedIn();
  device.orgs = ['org-a', 'org-b'];
  device.duringRead = null;
  device.sentWith = [];
  checks.count = 0;
  registerAccountCheck(async () => {
    checks.count += 1;
  });
});

describe('a membership answer is recorded only for a read sent under the user’s own token', () => {
  it('the read is sent with the signed-in user’s own access token, and its answer recorded', async () => {
    const orgs = await loadOrgs('u1');
    expect(orgs?.map((o) => o.id)).toEqual(['org-a', 'org-b']);
    expect(device.sentWith).toEqual([`Bearer ${token('sign-in-1')}`]);
    expect(setUpInputsView('u1', 'org-a').membershipsFrom).toBe('this-run');
  });

  it('no session (the token expired and its refresh failed): nothing is sent, nothing recorded, nothing removed', async () => {
    // A member of org-a, then auth-js lost the session.
    await loadOrgs('u1');
    device.session = null;
    // What the public key would read: no workspace at all.
    device.orgs = [];
    expect(await loadOrgs('u1')).toBeNull();
    expect(device.sentWith).toHaveLength(1);
    expect(workspaceAccessIn('u1', 'org-a')).toBe('member');
    expect(checks.count).toBe(0);
  });

  it('a token that has expired, or is about to: not sent, nothing recorded', async () => {
    await loadOrgs('u1');
    device.orgs = [];
    device.session = signedIn('sign-in-1', Math.floor(Date.now() / 1000) - 1);
    expect(await loadOrgs('u1')).toBeNull();
    device.session = signedIn(
      'sign-in-1',
      Math.floor((Date.now() + MIN_TOKEN_LIFE_MS - 2_000) / 1000),
    );
    expect(await loadOrgs('u1')).toBeNull();
    expect(device.sentWith).toHaveLength(1);
    expect(workspaceAccessIn('u1', 'org-a')).toBe('member');
  });

  it('another account’s session: not sent for this one', async () => {
    device.session = { ...signedIn()!, user: { id: 'u2' } };
    expect(await loadOrgs('u1')).toBeNull();
    expect(device.sentWith).toEqual([]);
    expect(setUpInputsView('u1', 'org-a').membershipsFrom).toBeNull();
  });

  it('signed out, or into another sign-in, while the read was out: its answer is not recorded', async () => {
    await loadOrgs('u1');
    device.orgs = ['org-b'];
    device.duringRead = () => {
      device.session = null;
    };
    expect(await loadOrgs('u1')).toBeNull();
    expect(workspaceAccessIn('u1', 'org-a')).toBe('member');
    device.session = signedIn();
    device.duringRead = () => {
      device.session = signedIn('sign-in-2');
    };
    expect(await loadOrgs('u1')).toBeNull();
    expect(workspaceAccessIn('u1', 'org-a')).toBe('member');
    // The same sign-in throughout: recorded.
    device.duringRead = null;
    expect((await loadOrgs('u1'))?.map((o) => o.id)).toEqual(['org-b']);
    expect(workspaceAccessIn('u1', 'org-a')).toBe('removed');
  });

  it('an answer listing no workspace at all is could-not-check until the account check finds the account live', async () => {
    await loadOrgs('u1');
    device.orgs = [];
    expect(await loadOrgs('u1')).toBeNull();
    expect(workspaceAccessIn('u1', 'org-a')).toBe('unknown');
    expect(checks.count).toBe(1);
    // The check found the account live after that answer: it stands.
    noteAccountLive('u1', beginSetUpRead());
    expect(workspaceAccessIn('u1', 'org-a')).toBe('removed');
    expect(await loadOrgs('u1')).toEqual([]);
  });
});
