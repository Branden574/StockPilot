import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getAccountGateState,
  getDisableEvidence,
  setAccountGateState,
} from './account-disabled-state';
import {
  __resetSessionEndedForTests,
  AUTH_SIGN_IN_ROUTE,
  AUTH_WELCOME_ROUTE,
  probeAndSettle,
  signedOutRoute,
} from './account-eviction';
import { refreshHome } from './home-refresh';
import { readSetUpInputsForHold } from './set-up-inputs';
import { connectSetUpInputs } from './set-up-inputs-source';
import {
  __resetRefusedUserReadForTests,
  forgetRefusedUserReadSignOut,
  readUserReadSubject,
  settleRefusedUserRead,
  forTheSessionProbed,
  revocationRaisesDisabled,
  stillTheSessionProbed,
  subjectOfSession,
} from './account-disabled-sign-out';
import { supabase } from './supabase';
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

/** A made-up access token naming its account and session (only the payload is read). */
function token(sub: string, sessionId: string): string {
  const b64 = (o: unknown) =>
    Buffer.from(JSON.stringify(o)).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${b64({ alg: 'none' })}.${b64({ sub, session_id: sessionId })}.sig`;
}

const device = vi.hoisted(() => ({
  userAnswer: null as unknown,
  /** Runs while the user read is out (a sign-out and another sign-in, say). */
  duringRead: null as null | (() => void),
  userReads: 0,
  signOuts: [] as string[],
  /** The stored session cannot be read (a locked Keychain). */
  storeFails: false,
  /** Runs at the next read of the stored session. */
  duringTokenRead: null as null | (() => void),
  /** The local sign-out never answers (the auth lock held). */
  signOutHangs: false,
  /** The session stored on the phone: its account and session, or null for none. */
  stored: { userId: 'u1', sessionId: 's1' } as { userId: string; sessionId: string } | null,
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
        const during = device.duringRead;
        device.duringRead = null;
        during?.();
        return device.userAnswer;
      },
      signOut: async (opts: { scope?: string }) => {
        device.signOuts.push(opts.scope ?? 'global');
        if (device.signOutHangs) await new Promise(() => {});
        device.stored = null;
        return { error: null };
      },
    },
  },
  readDeviceAuthSession: async () => ({
    present: device.stored !== null,
    userId: device.stored?.userId ?? null,
    stepUpOwed: false,
  }),
  readDeviceSessionTokens: async () => {
    const during = device.duringTokenRead;
    device.duringTokenRead = null;
    during?.();
    if (device.storeFails) throw new Error('keychain locked');
    return device.stored
      ? {
          userId: device.stored.userId,
          accessToken: token(device.stored.userId, device.stored.sessionId),
          refreshToken: 'r',
        }
      : null;
  },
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
  device.stored = { userId: 'u1', sessionId: 's1' };
  device.duringRead = null;
  device.storeFails = false;
  device.duringTokenRead = null;
  device.signOutHangs = false;
  __resetRefusedUserReadForTests();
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
      device.stored = { userId: 'u1', sessionId: 's1' };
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

describe('settleRefusedUserRead: only for the session the read was made for', () => {
  const GONE = {
    data: { user: null },
    error: { name: 'AuthApiError', status: 403, code: 'user_not_found' },
  };
  const BANNED = {
    data: { user: null },
    error: { name: 'AuthApiError', status: 403, code: 'user_banned' },
  };

  it('a pull for A whose answer lands after A signed out and B signed in: B is not signed out', async () => {
    device.userAnswer = GONE;
    device.duringRead = () => {
      device.stored = { userId: 'u2', sessionId: 's9' };
    };
    await pullOnHome();
    expect(device.userReads).toBe(1);
    expect(device.signOuts).toEqual([]);
    expect(signedOutRoute()).toBe(AUTH_WELCOME_ROUTE);
  });

  it('the same account signed in again (a new session) while the read was out: not signed out', async () => {
    device.userAnswer = GONE;
    device.duringRead = () => {
      device.stored = { userId: 'u1', sessionId: 's2' };
    };
    await pullOnHome();
    expect(device.signOuts).toEqual([]);
  });

  it('two refused reads at once: one local sign-out', async () => {
    const subject = await readUserReadSubject();
    await Promise.all([settleRefusedUserRead(GONE, subject), settleRefusedUserRead(GONE, subject)]);
    expect(device.signOuts).toEqual(['local']);
  });

  it('no session stored any more, or none captured before the read: nothing', async () => {
    const subject = await readUserReadSubject();
    await settleRefusedUserRead(GONE, null);
    device.stored = null;
    await settleRefusedUserRead(GONE, subject);
    expect(device.signOuts).toEqual([]);
  });

  it('a live user, or no answer: nothing', async () => {
    const subject = await readUserReadSubject();
    await settleRefusedUserRead({ data: { user: { id: 'u1' } }, error: null }, subject);
    await settleRefusedUserRead(null, subject);
    expect(device.signOuts).toEqual([]);
  });

  it('a disabled answer for the same session while a signed-out one settles: the disabled gate is still raised, one sign-out', async () => {
    const subject = await readUserReadSubject();
    await Promise.all([
      settleRefusedUserRead(GONE, subject),
      settleRefusedUserRead(BANNED, subject),
    ]);
    expect(device.signOuts).toEqual(['local']);
    expect(getAccountGateState()).toBe('disabled');
  });

  it('a disabled answer for the same session after its signed-out settle: the gate is raised, no second sign-out', async () => {
    const subject = await readUserReadSubject();
    await settleRefusedUserRead(GONE, subject);
    await settleRefusedUserRead(BANNED, subject);
    expect(device.signOuts).toEqual(['local']);
    expect(getAccountGateState()).toBe('disabled');
  });

  it("A signed out as gone, B signs in, then A's late disabled answer: B's gate untouched, nothing for the eviction", async () => {
    const subjectA = await readUserReadSubject();
    // A's "gone" settles and signs A out; B signs in.
    await settleRefusedUserRead(GONE, subjectA);
    expect(device.signOuts).toEqual(['local']);
    device.stored = { userId: 'u2', sessionId: 's9' };
    // A's late "disabled" answer.
    await settleRefusedUserRead(BANNED, subjectA);
    expect(device.signOuts).toEqual(['local']);
    expect(getAccountGateState()).toBe('ok');
    expect(getDisableEvidence()).toBeNull();
  });

  it("B's sign-in forgets A's sign-out: A's late disabled answer after B signed out again raises nothing", async () => {
    const subjectA = await readUserReadSubject();
    await settleRefusedUserRead(GONE, subjectA);
    device.stored = { userId: 'u2', sessionId: 's9' };
    forgetRefusedUserReadSignOut('SIGNED_IN');
    device.stored = null;
    await settleRefusedUserRead(BANNED, subjectA);
    expect(getAccountGateState()).toBe('ok');
  });

  it('the late disabled gate, with nobody signed in, never arms the eviction', async () => {
    const subject = await readUserReadSubject();
    await settleRefusedUserRead(GONE, subject);
    await settleRefusedUserRead(BANNED, subject);
    expect(getAccountGateState()).toBe('disabled');
    expect(getDisableEvidence()).toBe('sign-in');
  });

  it('a disabled answer for another session than the one signed out: nothing', async () => {
    const subject = await readUserReadSubject();
    await settleRefusedUserRead(GONE, subject);
    await settleRefusedUserRead(BANNED, { userId: 'u2', sessionId: 's9' });
    expect(device.signOuts).toEqual(['local']);
    expect(getAccountGateState()).toBe('ok');
  });
});

describe('the account probe acts only for the session it probed (stillTheSessionProbed)', () => {
  it('the same account and session: yes; another account, a new session, none stored or none taken: no', async () => {
    const probed = subjectOfSession({ user: { id: 'u1' }, access_token: token('u1', 's1') });
    expect(probed).toEqual({ userId: 'u1', sessionId: 's1' });
    await expect(stillTheSessionProbed(probed)).resolves.toBe(true);
    device.stored = { userId: 'u2', sessionId: 's9' };
    await expect(stillTheSessionProbed(probed)).resolves.toBe(false);
    device.stored = { userId: 'u1', sessionId: 's2' };
    await expect(stillTheSessionProbed(probed)).resolves.toBe(false);
    device.stored = null;
    await expect(stillTheSessionProbed(probed)).resolves.toBe(false);
    device.stored = { userId: 'u1', sessionId: 's1' };
    await expect(stillTheSessionProbed(null)).resolves.toBe(false);
    expect(subjectOfSession(null)).toBeNull();
  });
});

const GONE_ANSWER = {
  data: { user: null },
  error: { name: 'AuthApiError', status: 403, code: 'user_not_found' },
};
const BANNED_ANSWER = {
  data: { user: null },
  error: { name: 'AuthApiError', status: 403, code: 'user_banned' },
};

/**
 * The account probe as use-account-gate.ts runProbe and the cold-launch probe
 * run it: the session taken first, probeAndSettle with the guarded local
 * sign-out, then forTheSessionProbed before any gate change. `answer` is the
 * user read's answer; `during` runs while it is out.
 */
async function probeAsTheGateDoes(answer: unknown, during?: () => void) {
  const probed = await readUserReadSubject();
  const settled = await probeAndSettle(
    getAccountGateState(),
    async () => {
      during?.();
      return answer;
    },
    async () => {
      if (!(await stillTheSessionProbed(probed))) return;
      await supabase.auth.signOut({ scope: 'local' });
    },
  );
  const { result, gate } = await forTheSessionProbed(probed, settled);
  if (gate) setAccountGateState(gate);
  return { result, probed };
}

describe('the account probe and the revocation broadcast, for a session replaced meanwhile', () => {
  const swapToB = () => {
    device.stored = { userId: 'u2', sessionId: 's9' };
  };

  it("a broadcast for A, B signed in while the probe was out, answered 'disabled': nothing for the eviction, B untouched", async () => {
    const { result, probed } = await probeAsTheGateDoes(BANNED_ANSWER, swapToB);
    expect(result).toBe('unknown');
    await expect(revocationRaisesDisabled(true, result, probed)).resolves.toBe(false);
    expect(device.signOuts).toEqual([]);
    expect(getAccountGateState()).toBe('ok');
    expect(getDisableEvidence()).toBeNull();
    expect(device.stored).toEqual({ userId: 'u2', sessionId: 's9' });
  });

  it("a disable broadcast for A, B signed in while the probe was out, answered 'signed-out': B neither signed out nor evicted", async () => {
    const { result, probed } = await probeAsTheGateDoes(GONE_ANSWER, swapToB);
    expect(result).toBe('unknown');
    await expect(revocationRaisesDisabled(true, result, probed)).resolves.toBe(false);
    expect(device.signOuts).toEqual([]);
    expect(getAccountGateState()).toBe('ok');
    expect(getDisableEvidence()).toBeNull();
  });

  it('the broadcast re-checks the session before it raises the gate, whatever the probe returned', async () => {
    const probed = await readUserReadSubject();
    swapToB();
    await expect(revocationRaisesDisabled(true, 'disabled', probed)).resolves.toBe(false);
    await expect(revocationRaisesDisabled(true, 'signed-out', probed)).resolves.toBe(false);
  });

  it('the same session: a real disable broadcast still raises the gate', async () => {
    const { result, probed } = await probeAsTheGateDoes(GONE_ANSWER);
    expect(result).toBe('signed-out');
    expect(device.signOuts).toEqual(['local']);
    await expect(revocationRaisesDisabled(true, result, probed)).resolves.toBe(true);
  });

  it("an 'active' answer about A landing after B was found disabled does not lower B's disabled screen", async () => {
    const probedA = await readUserReadSubject();
    swapToB();
    setAccountGateState('disabled');
    const settled = await probeAndSettle(
      getAccountGateState(),
      async () => ({ data: { user: { id: 'u1' } }, error: null }),
      async () => {},
    );
    expect(settled.gate).toBe('ok');
    const { gate } = await forTheSessionProbed(probedA, settled);
    expect(gate).toBeNull();
    expect(getAccountGateState()).toBe('disabled');
  });

  it('a stored session that cannot be read after the probe: nothing applied', async () => {
    const probed = await readUserReadSubject();
    device.storeFails = true;
    const { result, gate } = await forTheSessionProbed(probed, { result: 'disabled', gate: 'disabled' });
    expect(result).toBe('unknown');
    expect(gate).toBeNull();
  });
});

describe('the pull never waits on the settle', () => {
  it('the read returns while the local sign-out is still pending', async () => {
    device.signOutHangs = true;
    device.userAnswer = GONE_ANSWER;
    const read = readSetUpInputsForHold('u1').then(() => 'returned');
    const timeout = new Promise((resolve) => setTimeout(() => resolve('still waiting'), 200));
    await expect(Promise.race([read, timeout])).resolves.toBe('returned');
    expect(device.signOuts).toEqual(['local']);
  });
});

describe('the late disabled branch: a session that cannot be read, or a sign-in meanwhile', () => {
  it('the stored session cannot be read: unknown, nothing raised', async () => {
    const subject = await readUserReadSubject();
    await settleRefusedUserRead(GONE_ANSWER, subject);
    device.storeFails = true;
    await settleRefusedUserRead(BANNED_ANSWER, subject);
    expect(getAccountGateState()).toBe('ok');
  });

  it('a sign-in lands while the branch reads the store: nothing raised', async () => {
    const subject = await readUserReadSubject();
    await settleRefusedUserRead(GONE_ANSWER, subject);
    // Two store reads in the late branch's path: the first decides "not the
    // same session", the second "nothing stored"; the sign-in lands in it.
    let reads = 0;
    const arm = () => {
      device.duringTokenRead = () => {
        reads += 1;
        if (reads === 2) forgetRefusedUserReadSignOut('SIGNED_IN');
        else arm();
      };
    };
    arm();
    await settleRefusedUserRead(BANNED_ANSWER, subject);
    expect(getAccountGateState()).toBe('ok');
  });
});
