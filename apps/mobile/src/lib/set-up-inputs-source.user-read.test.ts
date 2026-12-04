import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getAccountGateState, setAccountGateState } from './account-disabled-state';
import {
  __resetSessionEndedForTests,
  AUTH_SIGN_IN_ROUTE,
  AUTH_WELCOME_ROUTE,
  signedOutRoute,
} from './account-eviction';
import { refreshHome } from './home-refresh';
import { readSetUpInputsForHold } from './set-up-inputs';
import { connectSetUpInputs } from './set-up-inputs-source';
import { settleRefusedUserRead } from './account-disabled-sign-out';
import { signInNoticeOwed } from './sign-in-notice';

/**
 * THE PULL ON HOME READS THE USER (docket B159, walk f6). Pull to refresh on
 * Home reads the member's workspaces again (home-refresh.ts refreshHome ->
 * set-up-inputs.ts readSetUpInputsForHold -> set-up-inputs-source.ts
 * readSetUpInputsNow), and that read starts with the user read
 * (GET /auth/v1/user). For a deleted account the Auth server answers it 403
 * user_not_found; the phone recorded a failed read and stayed signed in until
 * a later 401. The answer is now read as the account probe reads it
 * (account-eviction.ts probeAndSettle): a session the Auth server says is
 * gone signs the phone out locally, once, to the sign-in screen, with no
 * sentence. A read with no answer changes nothing.
 */

const device = vi.hoisted(() => ({
  userAnswer: null as unknown,
  userReads: 0,
  signOuts: [] as string[],
  stored: true,
}));

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getAllKeys: async () => [],
    getItem: async () => null,
    setItem: async () => {},
  },
}));
vi.mock('./supabase', () => ({
  supabase: {
    auth: {
      getUser: async () => {
        device.userReads += 1;
        return device.userAnswer;
      },
      signOut: async (opts: { scope?: string }) => {
        device.signOuts.push(opts.scope ?? 'global');
        return { error: null };
      },
    },
  },
  readDeviceAuthSession: async () => ({
    present: device.stored,
    userId: device.stored ? 'u1' : null,
    stepUpOwed: false,
  }),
}));
vi.mock('./membership-read-session', () => ({
  readSessionForMembership: async () => null,
  signedInSessionId: async () => undefined,
}));
vi.mock('./use-workspace', () => ({ loadOrgs: async () => null }));
vi.mock('./mfa-reconcile', () => ({ handOverLiveUser: (answer: unknown) => answer }));
vi.mock('./set-up-hold', () => ({ noteSavedHoldWorkspace: () => {} }));
vi.mock('./workspace-keys', () => ({
  readSavedWorkspace: async () => ({ orgId: null, ownerId: null }),
}));

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Pull to refresh on Home, with a workspace shown, as the screen calls it. */
async function pullOnHome(): Promise<void> {
  await refreshHome({
    workspaceShown: true,
    userId: 'u1',
    reload: async () => undefined,
    rereadWorkspaces: readSetUpInputsForHold,
    retryWorkspace: async () => undefined,
  });
  await settle();
}

beforeEach(async () => {
  connectSetUpInputs();
  await settle();
  __resetSessionEndedForTests();
  setAccountGateState('ok');
  device.userReads = 0;
  device.signOuts = [];
  device.stored = true;
});

describe('the user read of a pull on Home', () => {
  it('a deleted account (403 user_not_found): one local sign-out, to the sign-in screen, no sentence', async () => {
    device.userAnswer = {
      data: { user: null },
      error: { name: 'AuthApiError', status: 403, code: 'user_not_found' },
    };
    await pullOnHome();
    expect(device.userReads).toBe(1);
    expect(device.signOuts).toEqual(['local']);
    expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
    expect(signInNoticeOwed()).toBe(false);
    expect(getAccountGateState()).toBe('ok');
  });

  it('the other session-gone answers: the same one local sign-out', async () => {
    for (const error of [
      { name: 'AuthSessionMissingError', status: 400 },
      { name: 'AuthApiError', status: 400, code: 'refresh_token_not_found' },
      { name: 'AuthApiError', status: 401, code: 'session_expired' },
    ]) {
      __resetSessionEndedForTests();
      device.signOuts = [];
      device.userAnswer = { data: { user: null }, error };
      await pullOnHome();
      expect(device.signOuts).toEqual(['local']);
      expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
    }
  });

  it('no answer (a network failure), or a server failure: nothing is signed out', async () => {
    for (const error of [
      { name: 'AuthRetryableFetchError', status: 0 },
      { name: 'AuthRetryableFetchError', status: 503 },
      { name: 'AuthApiError', status: 500, code: 'unexpected_failure' },
      { name: 'AuthApiError', status: 401, code: 'bad_jwt' },
    ]) {
      device.userAnswer = { data: { user: null }, error };
      await pullOnHome();
    }
    expect(device.signOuts).toEqual([]);
    expect(signedOutRoute()).toBe(AUTH_WELCOME_ROUTE);
    expect(getAccountGateState()).toBe('ok');
  });
});

describe('settleRefusedUserRead: one sign-out, and none for a phone already signed out', () => {
  const GONE = {
    data: { user: null },
    error: { name: 'AuthApiError', status: 403, code: 'user_not_found' },
  };

  it('two refused reads at once: one local sign-out', async () => {
    await Promise.all([settleRefusedUserRead(GONE), settleRefusedUserRead(GONE)]);
    expect(device.signOuts).toEqual(['local']);
  });

  it('no session stored any more (another path signed out): nothing', async () => {
    device.stored = false;
    await settleRefusedUserRead(GONE);
    expect(device.signOuts).toEqual([]);
  });

  it('a live user, or no answer: nothing', async () => {
    await settleRefusedUserRead({ data: { user: { id: 'u1' } }, error: null });
    await settleRefusedUserRead(null);
    expect(device.signOuts).toEqual([]);
  });
});
