import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getAccountGateState, setAccountGateState } from './account-disabled-state';
import { signOutDisabledAccount } from './account-disabled-sign-out';
import {
  __resetSessionEndedForTests,
  AUTH_SIGN_IN_ROUTE,
  signedOutRoute,
} from './account-eviction';

/**
 * The device side of a "this account is disabled" answer (a 401 that says
 * so for the request's own verified token, or the account check's own
 * profile row): a local sign-out onto sign-in, the gate as a session that
 * ended leaves it, one at a time, and only for the account still signed in.
 */

const device = vi.hoisted(() => ({
  storedUser: 'u1' as string | null,
  signOuts: [] as string[],
  release: null as null | (() => void),
}));

vi.mock('./supabase', () => ({
  supabase: {
    auth: {
      signOut: async (opts: { scope?: string }) => {
        device.signOuts.push(opts.scope ?? 'global');
        if (device.release === null) {
          await new Promise<void>((resolve) => (device.release = resolve));
        }
        device.storedUser = null;
      },
    },
  },
  readDeviceAuthSession: async () => ({
    present: device.storedUser !== null,
    userId: device.storedUser,
    stepUpOwed: false,
  }),
}));

beforeEach(() => {
  __resetSessionEndedForTests();
  setAccountGateState('ok');
  device.storedUser = 'u1';
  device.signOuts = [];
  device.release = () => {};
});

describe('signOutDisabledAccount', () => {
  it('signs the account still signed in out locally, onto sign-in', async () => {
    await expect(signOutDisabledAccount('u1')).resolves.toBe(true);
    expect(device.signOuts).toEqual(['local']);
    expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
    expect(getAccountGateState()).toBe('ok');
  });

  it('a gate held unverified is released, as a session that ended releases it', async () => {
    setAccountGateState('unverified');
    await signOutDisabledAccount('u1');
    expect(getAccountGateState()).toBe('ok');
  });

  it('another account signed in: nobody is signed out', async () => {
    device.storedUser = 'u2';
    await expect(signOutDisabledAccount('u1')).resolves.toBe(false);
    expect(device.signOuts).toEqual([]);
  });

  it('one at a time: a second answer while one signs out gets its result', async () => {
    device.release = null;
    const first = signOutDisabledAccount('u1');
    const second = signOutDisabledAccount('u1');
    expect(second).toBe(first);
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Set by the sign-out the first answer is waiting on.
    const release = device.release as (() => void) | null;
    expect(release).not.toBeNull();
    release?.();
    await expect(first).resolves.toBe(true);
    expect(device.signOuts).toEqual(['local']);
    // Ended: the next one runs (and finds nobody signed in).
    await expect(signOutDisabledAccount('u1')).resolves.toBe(false);
    expect(device.signOuts).toEqual(['local']);
  });
});
