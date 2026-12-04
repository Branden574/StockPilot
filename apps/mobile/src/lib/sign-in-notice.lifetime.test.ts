import { ACCOUNT_DISABLED_MESSAGE } from '@stockpilot/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { focusEffectCallback, screenFunction } from './__fixtures__/screen-functions';
import { signOutDisabledAccount } from './account-disabled-sign-out';
import { __resetSessionEndedForTests } from './account-eviction';
import { setMonotonicClockForTests } from './monotonic-clock';
import {
  beginSignInVisit,
  clearSignInNotice,
  SIGN_IN_NOTICE_SEEN_MS,
  signInNotice,
} from './sign-in-notice';

/**
 * HOW LONG THE SIGN-IN SCREEN SAYS THE ACCOUNT WAS DISABLED (review ruling 1),
 * RUN. The real disabled sign-out keeps the sentence; the sign-in screen's own
 * focus effect and Forgot password are read from app/(auth)/sign-in.tsx and
 * run (screen-functions.ts); what the screen draws is its `error ?? notice`
 * (pinned in sign-in-notice.test.ts). A visit of the screen is its focus
 * effect: it starts when the screen comes into focus and ends when it loses
 * focus or unmounts.
 *
 * Made-up data only (the repository is public).
 */

const SIGN_IN = 'app/(auth)/sign-in.tsx';

const device = vi.hoisted(() => ({ storedUser: 'u1' as string | null }));

vi.mock('./supabase', () => ({
  supabase: {
    auth: {
      signOut: async () => {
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

let now = 0;
/** Time passes on the phone (the clock the notice reads). */
function wait(ms: number) {
  now += ms;
}

beforeEach(() => {
  now = 10_000;
  setMonotonicClockForTests(() => now);
  __resetSessionEndedForTests();
  device.storedUser = 'u1';
  clearSignInNotice();
});

afterEach(() => {
  setMonotonicClockForTests(null);
  clearSignInNotice();
});

/**
 * The sign-in screen, mounted and in focus: its own state (a new screen
 * starts with no error of its own and an empty email), its focus effect
 * started, and what it draws.
 */
function openSignIn(opts: { resetAnswer?: () => Promise<{ ok: boolean }> } = {}) {
  let error: string | null = null;
  let email = '';
  const setError = (v: string | null) => {
    error = v;
  };
  const Alert = { alert: vi.fn() };
  const fetch = vi.fn(opts.resetAnswer ?? (async () => ({ ok: true })));
  const visit = focusEffectCallback<() => () => void>(SIGN_IN, { beginSignInVisit })();
  const screen = {
    /** What the screen draws where its errors are (null: nothing). */
    shown: (): string | null => error ?? signInNotice(),
    type(text: string) {
      email = text;
    },
    /** Forgot? tapped (the screen's own forgotPassword, with what is typed now). */
    forgot: () =>
      screenFunction<() => Promise<void>>(SIGN_IN, 'forgotPassword', {
        email,
        setError,
        clearSignInNotice,
        fetch,
        API_BASE: 'https://api.example.test',
        Alert,
      })(),
    /** It loses focus or unmounts (Back to Welcome, replaced, the app's own way elsewhere). */
    leave: () => visit(),
    Alert,
    fetch,
  };
  return screen;
}

async function disabledSignOut() {
  await expect(signOutDisabledAccount('u1')).resolves.toBe(true);
}

describe("the disabled-account sentence lasts the person's visit to the sign-in screen", () => {
  it('shown on the first arrival after the disabled sign-out, and while they stay', async () => {
    await disabledSignOut();
    const screen = openSignIn();
    expect(screen.shown()).toBe(ACCOUNT_DISABLED_MESSAGE);
    wait(60_000);
    expect(screen.shown()).toBe(ACCOUNT_DISABLED_MESSAGE);
  });

  it("the sign-out's own way there mounting the screen and replacing it at once: the screen that stays says it", async () => {
    await disabledSignOut();
    const first = openSignIn();
    wait(30);
    first.leave();
    const second = openSignIn();
    expect(second.shown()).toBe(ACCOUNT_DISABLED_MESSAGE);
    // Unmounting the first screen a second time changes nothing.
    wait(5_000);
    first.leave();
    expect(second.shown()).toBe(ACCOUNT_DISABLED_MESSAGE);
  });

  it('gone after leaving the screen and opening it again', async () => {
    await disabledSignOut();
    const screen = openSignIn();
    expect(screen.shown()).toBe(ACCOUNT_DISABLED_MESSAGE);
    wait(SIGN_IN_NOTICE_SEEN_MS);
    // Back to Welcome...
    screen.leave();
    expect(signInNotice()).toBeNull();
    // ...and Sign in again.
    expect(openSignIn().shown()).toBeNull();
  });

  it('gone after Forgot password and back, even when Forgot first asks for the email', async () => {
    await disabledSignOut();
    const screen = openSignIn();
    expect(screen.shown()).toBe(ACCOUNT_DISABLED_MESSAGE);
    // No email typed: the screen's own error, over the sentence.
    await screen.forgot();
    expect(screen.shown()).toBe('Enter your email above first, then tap “Forgot?”.');
    expect(screen.fetch).not.toHaveBeenCalled();
    // An email typed and Forgot again: clearing the screen's own error does
    // not bring the sentence back.
    screen.type('member@example.test');
    await screen.forgot();
    expect(screen.fetch).toHaveBeenCalledTimes(1);
    expect(screen.Alert.alert).toHaveBeenCalledWith(
      'Check your email',
      'If an account exists for member@example.test, we’ve sent a link to reset your password.',
    );
    // Back on the screen from the alert: nothing said.
    expect(screen.shown()).toBeNull();
    wait(SIGN_IN_NOTICE_SEEN_MS);
    screen.leave();
    expect(openSignIn().shown()).toBeNull();
  });

  it('gone after Forgot password tapped at once, with an email typed', async () => {
    await disabledSignOut();
    const screen = openSignIn();
    screen.type('member@example.test');
    await screen.forgot();
    expect(screen.shown()).toBeNull();
  });

  it('a reset request that fails says its own sentence, and the disabled one does not come back', async () => {
    await disabledSignOut();
    const screen = openSignIn({
      resetAnswer: async () => {
        throw new TypeError('Network request failed');
      },
    });
    screen.type('member@example.test');
    await screen.forgot();
    expect(screen.shown()).toBe('Could not request a reset right now. Check your connection.');
    expect(signInNotice()).toBeNull();
  });

  it('gone for a different person opening Sign in', async () => {
    await disabledSignOut();
    const disabled = openSignIn();
    expect(disabled.shown()).toBe(ACCOUNT_DISABLED_MESSAGE);
    wait(2 * 60_000);
    // The disabled person goes back to Welcome and hands the phone on.
    disabled.leave();
    wait(10 * 60_000);
    // Someone else taps Sign in.
    const someoneElse = openSignIn();
    expect(someoneElse.shown()).toBeNull();
  });

  it('a person who leaves before it could be read meets it on the next visit', async () => {
    await disabledSignOut();
    const screen = openSignIn();
    wait(SIGN_IN_NOTICE_SEEN_MS - 1);
    screen.leave();
    expect(openSignIn().shown()).toBe(ACCOUNT_DISABLED_MESSAGE);
  });
});
