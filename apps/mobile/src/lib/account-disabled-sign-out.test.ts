import { ACCOUNT_DISABLED_MESSAGE } from '@stockpilot/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getAccountGateState, setAccountGateState } from './account-disabled-state';
import { signOutDisabledAccount } from './account-disabled-sign-out';
import {
  __resetSessionEndedForTests,
  AUTH_SIGN_IN_ROUTE,
  signedOutRoute,
} from './account-eviction';
import { clearSignInNotice, signInNotice } from './sign-in-notice';

/**
 * The device side of a "this account is disabled" answer (a 401 that says
 * so for the request's own verified token, or the account check's own
 * profile row): a local sign-out onto sign-in, the gate as a session that
 * ended leaves it, one at a time, and only for the account still signed in.
 * The sign-in screen it lands on says why (sign-in-notice.ts), and only then.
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
  clearSignInNotice();
});

describe('signOutDisabledAccount', () => {
  it('signs the account still signed in out locally, onto sign-in', async () => {
    await expect(signOutDisabledAccount('u1')).resolves.toBe(true);
    expect(device.signOuts).toEqual(['local']);
    expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
    expect(getAccountGateState()).toBe('ok');
  });

  it("the sign-in screen it lands on says why, in core's words for a disabled account", async () => {
    let atSignOut: string | null = 'not signed out';
    device.release = null;
    const run = signOutDisabledAccount('u1');
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Kept before the sign-out that routes to the sign-in screen.
    atSignOut = signInNotice();
    (device.release as (() => void) | null)?.();
    await run;
    expect(atSignOut).toBe(ACCOUNT_DISABLED_MESSAGE);
    expect(signInNotice()).toBe(
      'Your StockPilot account has been temporarily disabled. Please contact your system administrator for assistance.',
    );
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
    // ...and nothing is said to the account signed in now.
    expect(signInNotice()).toBeNull();
  });

  it('nobody signed in (already signed out): nothing is said', async () => {
    device.storedUser = null;
    await expect(signOutDisabledAccount('u1')).resolves.toBe(false);
    expect(signInNotice()).toBeNull();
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
