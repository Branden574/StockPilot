import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
  endSession,
  runSignOutFlow,
  SIGN_OUT_DEVICE_STEP_TIMEOUT_MS,
  unsyncedPrompt,
  type SignOutFlowDeps,
  type UnsyncedChoice,
} from './sign-out-flow';

/**
 * The sign-out sequence (S4b, owner decision D5), executed with every effect
 * recorded in order. The React Native auth context cannot load in vitest; the
 * sequence lives in sign-out-flow.ts precisely so it can be run here.
 */

interface Harness {
  deps: SignOutFlowDeps;
  log: string[];
  state: {
    unsynced: number;
    afterDrain: number;
    online: boolean;
    globalError: unknown;
    localError: unknown;
    session: boolean;
    choice: UnsyncedChoice;
  };
}

function harness(overrides: Partial<Harness['state']> = {}): Harness {
  const log: string[] = [];
  const state: Harness['state'] = {
    unsynced: 0,
    afterDrain: 0,
    online: true,
    globalError: null,
    localError: null,
    session: true,
    choice: 'sign-out',
    ...overrides,
  };
  let drained = false;
  const deps: SignOutFlowDeps = {
    countUnsynced: vi.fn(async () => {
      log.push('count');
      return drained ? state.afterDrain : state.unsynced;
    }),
    isOnline: vi.fn(async () => state.online),
    drain: vi.fn(async () => {
      log.push('drain');
      drained = true;
    }),
    confirmUnsynced: vi.fn(async (count: number, opts: { canDiscard: boolean }) => {
      log.push(`confirm:${count}:${opts.canDiscard ? 'can-discard' : 'no-discard'}`);
      return state.choice;
    }),
    holdForAccount: vi.fn(async () => {
      log.push('hold');
    }),
    signOut: vi.fn(async (scope: 'global' | 'local') => {
      log.push(`signOut:${scope}`);
      const error = scope === 'global' ? state.globalError : state.localError;
      if (!error) state.session = false;
      return { error };
    }),
    hasSession: vi.fn(async () => state.session),
    discardUnsynced: vi.fn(async () => {
      log.push('discard');
    }),
    wipeCache: vi.fn(async () => {
      log.push('wipe');
    }),
    // Not in `log`, so the sequences below read as before; its own tests
    // check when it runs.
    clearAccountStorage: vi.fn(async () => {}),
  };
  return { deps, log, state };
}

const OFFLINE = Object.assign(new Error('Network request failed'), {
  name: 'AuthRetryableFetchError',
});

describe('runSignOutFlow — N77: Sign out ends THIS phone only', () => {
  it('the default scope is local: the Auth server is never asked for a global logout', async () => {
    const h = harness();
    expect(await runSignOutFlow(h.deps)).toBe('signed-out');
    expect(h.log).toEqual(['count', 'hold', 'signOut:local', 'wipe']);
    expect(h.deps.signOut).not.toHaveBeenCalledWith('global');
  });

  it('a local sign-out that fails is not widened to a global one', async () => {
    const h = harness({ localError: OFFLINE });
    expect(await runSignOutFlow(h.deps)).toBe('still-signed-in');
    expect(h.log).toEqual(['count', 'hold', 'signOut:local']);
  });

  it('only a caller that asks for scope global (an account deletion) gets one', async () => {
    const h = harness();
    expect(await runSignOutFlow(h.deps, { discardWithoutAsking: true, scope: 'global' })).toBe(
      'signed-out',
    );
    expect(h.log).toEqual(['hold', 'signOut:global', 'discard', 'wipe']);
  });

  it('auth-context: Sign out is local unless the account was just deleted', () => {
    const src = readFileSync(path.resolve(__dirname, './auth-context.tsx'), 'utf8');
    expect(src.replace(/\s+/g, ' ')).toContain(
      "{ discardWithoutAsking: afterAccountDeleted, scope: afterAccountDeleted ? 'global' : 'local', }",
    );
  });

  it('auth-notes: the sign-out note says local, so the server revokes no other session', () => {
    const src = readFileSync(path.resolve(__dirname, './auth-notes.ts'), 'utf8');
    const body = src.slice(src.indexOf('export async function sendSignedOutNote'));
    expect(body).toContain("body: { scope: 'local' }");
  });
});

describe('runSignOutFlow — honour the result of signOut', () => {
  it('(deletion only) a global sign-out error falls back to local; if the session survives NOTHING is wiped or discarded', async () => {
    // Offline: auth-js keeps the session for BOTH scopes (a local sign-out
    // POSTs /logout too). The old code wiped the outbox and cache anyway and
    // left the user signed in on an empty cache.
    const h = harness({ globalError: OFFLINE, localError: OFFLINE });
    expect(await runSignOutFlow(h.deps, { scope: 'global' })).toBe('still-signed-in');
    expect(h.log).toEqual(['count', 'hold', 'signOut:global', 'signOut:local']);
    expect(h.deps.wipeCache).not.toHaveBeenCalled();
    expect(h.deps.discardUnsynced).not.toHaveBeenCalled();
  });

  it('(deletion only) a global-only failure is rescued by the local sign-out, then the cache is cleared', async () => {
    const h = harness({ globalError: new Error('500'), localError: null });
    expect(await runSignOutFlow(h.deps, { scope: 'global' })).toBe('signed-out');
    expect(h.log).toEqual(['count', 'hold', 'signOut:global', 'signOut:local', 'wipe']);
  });

  it('the session is read back, not inferred: a "successful" call that left a session wipes nothing', async () => {
    const h = harness();
    h.deps.signOut = vi.fn(async () => ({ error: null })); // but state.session stays true
    expect(await runSignOutFlow(h.deps)).toBe('still-signed-in');
    expect(h.deps.wipeCache).not.toHaveBeenCalled();
  });

  it('an unreadable session after sign-out fails closed (nothing wiped)', async () => {
    const h = harness();
    h.deps.hasSession = vi.fn(async () => {
      throw new Error('keychain locked');
    });
    expect(await runSignOutFlow(h.deps)).toBe('still-signed-in');
    expect(h.deps.wipeCache).not.toHaveBeenCalled();
  });
});

describe('runSignOutFlow — unsynced work is never lost silently', () => {
  it('nothing unsynced: no drain, no question, straight to sign-out', async () => {
    const h = harness({ unsynced: 0 });
    expect(await runSignOutFlow(h.deps)).toBe('signed-out');
    expect(h.deps.drain).not.toHaveBeenCalled();
    expect(h.deps.confirmUnsynced).not.toHaveBeenCalled();
    expect(h.log).toEqual(['count', 'hold', 'signOut:local', 'wipe']);
  });

  it('online with unsynced work: it tries to send it first; if that empties the queue there is no question', async () => {
    const h = harness({ unsynced: 3, afterDrain: 0 });
    expect(await runSignOutFlow(h.deps)).toBe('signed-out');
    expect(h.log).toEqual(['count', 'drain', 'count', 'hold', 'signOut:local', 'wipe']);
  });

  it('work still unsynced after the drain and the person stays: no sign-out, no hold, no wipe', async () => {
    const h = harness({ unsynced: 3, afterDrain: 2, choice: 'stay' });
    expect(await runSignOutFlow(h.deps)).toBe('stayed');
    expect(h.log).toEqual(['count', 'drain', 'count', 'confirm:2:can-discard']);
    expect(h.deps.signOut).not.toHaveBeenCalled();
    expect(h.deps.wipeCache).not.toHaveBeenCalled();
  });

  it('"Sign out" keeps the work: it is held for this account, never discarded', async () => {
    const h = harness({ unsynced: 2, afterDrain: 2, choice: 'sign-out' });
    expect(await runSignOutFlow(h.deps)).toBe('signed-out');
    expect(h.log).toEqual([
      'count',
      'drain',
      'count',
      'confirm:2:can-discard',
      'hold',
      'signOut:local',
      'wipe',
    ]);
    expect(h.deps.discardUnsynced).not.toHaveBeenCalled();
  });

  it('"Sign out and discard" after a drain: discards only once the session is gone, then clears the cache', async () => {
    const h = harness({ unsynced: 2, afterDrain: 2, choice: 'discard' });
    expect(await runSignOutFlow(h.deps)).toBe('signed-out');
    expect(h.log).toEqual([
      'count',
      'drain',
      'count',
      'confirm:2:can-discard',
      'hold',
      'signOut:local',
      'discard',
      'wipe',
    ]);
  });

  it('discard chosen but the sign-out failed: the work is kept (the person is still signed in)', async () => {
    const h = harness({
      unsynced: 2,
      afterDrain: 2,
      choice: 'discard',
      globalError: OFFLINE,
      localError: OFFLINE,
    });
    expect(await runSignOutFlow(h.deps)).toBe('still-signed-in');
    expect(h.deps.discardUnsynced).not.toHaveBeenCalled();
  });

  it('offline: no drain, and Discard is NOT offered (it exists only after a real attempt to send)', async () => {
    const h = harness({ unsynced: 4, online: false, choice: 'discard' });
    await runSignOutFlow(h.deps);
    expect(h.deps.drain).not.toHaveBeenCalled();
    expect(h.log[1]).toBe('confirm:4:no-discard');
    // Even if a discard answer came back, it is not honoured without a drain.
    expect(h.deps.discardUnsynced).not.toHaveBeenCalled();
  });

  it('a drain that hangs is bounded: the question is still asked', async () => {
    const h = harness({ unsynced: 1 });
    h.deps.drain = vi.fn(() => new Promise<void>(() => undefined));
    h.state.choice = 'stay';
    expect(await runSignOutFlow(h.deps, { drainTimeoutMs: 20 })).toBe('stayed');
    expect(h.deps.confirmUnsynced).toHaveBeenCalledWith(1, { canDiscard: true });
  });

  it('this account’s legacy rows are held for it BEFORE the session goes', async () => {
    const h = harness();
    await runSignOutFlow(h.deps);
    expect(h.log.indexOf('hold')).toBeLessThan(h.log.indexOf('signOut:local'));
  });

  it('after an in-app account deletion: nothing to ask, the queued work is discarded after sign-out', async () => {
    const h = harness({ unsynced: 5 });
    expect(await runSignOutFlow(h.deps, { discardWithoutAsking: true, scope: 'global' })).toBe('signed-out');
    expect(h.deps.confirmUnsynced).not.toHaveBeenCalled();
    expect(h.log).toEqual(['hold', 'signOut:global', 'discard', 'wipe']);
  });
});

describe('endSession (also used by "Use password instead" / "Use a different account")', () => {
  it('local scope, offline: reports the session still exists', async () => {
    const h = harness({ localError: OFFLINE });
    expect(await endSession(h.deps, 'local')).toBe(false);
    expect(h.log).toEqual(['signOut:local']);
  });

  it('local scope, online: ended', async () => {
    const h = harness();
    expect(await endSession(h.deps, 'local')).toBe(true);
  });

  it('a throwing sign-out counts as an error, not a success', async () => {
    const h = harness();
    h.deps.signOut = vi.fn(async () => {
      throw new Error('boom');
    });
    expect(await endSession(h.deps, 'global')).toBe(false);
    expect(h.deps.signOut).toHaveBeenCalledTimes(2); // global, then local
  });
});

describe('unsyncedPrompt', () => {
  it('offers Discard only after a drain attempt', () => {
    expect(unsyncedPrompt(2, false).buttons.map((b) => b.choice)).toEqual(['stay', 'sign-out']);
    expect(unsyncedPrompt(2, true).buttons.map((b) => b.choice)).toEqual([
      'stay',
      'sign-out',
      'discard',
    ]);
    expect(unsyncedPrompt(2, true).buttons.at(-1)).toEqual({
      choice: 'discard',
      label: 'Sign out and discard',
      style: 'destructive',
    });
  });

  it('says how many, and that signing out keeps them', () => {
    expect(unsyncedPrompt(1, true).title).toBe('1 change has not synced');
    expect(unsyncedPrompt(3, false).title).toBe('3 changes have not synced');
    expect(unsyncedPrompt(3, false).message).toContain('stay on this device');
  });
});

// Review 2026-09-26: an ordinary sign-out left the account's saved workspace
// (workspace.activeOrgId) in AsyncStorage. The next account's requests named
// that organization, and its queued rows were stamped with it, until its own
// workspace load succeeded. Only the eviction removed the keys. Mutation
// caught: the flow without the step.
describe('a sign-out forgets the saved workspace, once the session is gone', () => {
  const orderOf = (fn: unknown) => (fn as { mock: { invocationCallOrder: number[] } }).mock.invocationCallOrder;

  it('signed out: the saved workspace is forgotten, after the cache is cleared', async () => {
    const h = harness();
    expect(await runSignOutFlow(h.deps)).toBe('signed-out');
    expect(h.deps.clearAccountStorage).toHaveBeenCalledTimes(1);
    expect(orderOf(h.deps.clearAccountStorage)[0]).toBeGreaterThan(orderOf(h.deps.signOut).at(-1)!);
    expect(orderOf(h.deps.clearAccountStorage)[0]).toBeGreaterThan(orderOf(h.deps.wipeCache)[0]!);
  });

  it('still signed in, or chose to stay: the workspace stays', async () => {
    const failed = harness({ globalError: new Error('offline'), localError: new Error('offline') });
    expect(await runSignOutFlow(failed.deps)).toBe('still-signed-in');
    expect(failed.deps.clearAccountStorage).not.toHaveBeenCalled();

    const stayed = harness({ unsynced: 2, afterDrain: 2, choice: 'stay' });
    expect(await runSignOutFlow(stayed.deps)).toBe('stayed');
    expect(stayed.deps.clearAccountStorage).not.toHaveBeenCalled();
  });

  it('after an in-app account deletion too', async () => {
    const h = harness();
    expect(await runSignOutFlow(h.deps, { discardWithoutAsking: true, scope: 'global' })).toBe('signed-out');
    expect(h.deps.clearAccountStorage).toHaveBeenCalledTimes(1);
  });

  it('a storage failure is reported, and the sign-out still completes', async () => {
    const h = harness();
    const warn = vi.fn();
    h.deps.warn = warn;
    (h.deps.clearAccountStorage as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('disk full'));
    expect(await runSignOutFlow(h.deps)).toBe('signed-out');
    expect(warn).toHaveBeenCalledWith('[auth] could not forget the saved workspace', expect.any(Error));
  });
});

// S5 (plans/S5.md 3.3 step 3): a signed-out phone kept the account's push
// token row, so it kept showing that account's notifications to whoever held
// it next. The phone's own steps (hold registration, delete this phone's row,
// tell the server) run while the session still exists, and the hold is
// released once endSession has answered. Bounded, and a failure is only
// warned: they never decide whether the person is signed out.
describe('runSignOutFlow — this phone’s own steps around the session’s end (S5)', () => {
  function withSteps(state: Partial<Harness['state']> = {}) {
    const h = harness(state);
    const before = vi.fn(async () => {
      h.log.push('before');
    });
    const after = vi.fn(async (ended: boolean) => {
      h.log.push(`after:${ended}`);
    });
    h.deps.beforeSessionEnds = before;
    h.deps.afterSessionEnd = after;
    return { h, before, after };
  }

  it('beforeSessionEnds runs after the hold for this account and before signOut("local"); afterSessionEnd right after it answers', async () => {
    const { h } = withSteps();
    expect(await runSignOutFlow(h.deps)).toBe('signed-out');
    expect(h.log).toEqual(['count', 'hold', 'before', 'signOut:local', 'after:true', 'wipe']);
  });

  it('afterSessionEnd hears false when the session survived and true when it ended', async () => {
    const kept = withSteps({ globalError: OFFLINE, localError: OFFLINE });
    expect(await runSignOutFlow(kept.h.deps)).toBe('still-signed-in');
    expect(kept.after).toHaveBeenCalledTimes(1);
    expect(kept.after).toHaveBeenCalledWith(false);
    expect(kept.h.log).toEqual([
      'count',
      'hold',
      'before',
      'signOut:local',
      'after:false',
    ]);

    const ended = withSteps();
    expect(await runSignOutFlow(ended.h.deps)).toBe('signed-out');
    expect(ended.after).toHaveBeenCalledWith(true);
  });

  it('a step that never answers holds the sign-out no longer than its cap', async () => {
    const { h, before, after } = withSteps();
    before.mockImplementation(() => new Promise<void>(() => undefined));
    after.mockImplementation(() => new Promise<void>(() => undefined));
    expect(await runSignOutFlow(h.deps, { deviceStepTimeoutMs: 20 })).toBe('signed-out');
    expect(h.log).toEqual(['count', 'hold', 'signOut:local', 'wipe']);
  });

  it('the cap is 6 s by default', async () => {
    expect(SIGN_OUT_DEVICE_STEP_TIMEOUT_MS).toBe(6_000);
    vi.useFakeTimers();
    try {
      const { h, before } = withSteps();
      before.mockImplementation(() => new Promise<void>(() => undefined));
      const run = runSignOutFlow(h.deps);
      await vi.advanceTimersByTimeAsync(5_999);
      expect(h.deps.signOut).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(await run).toBe('signed-out');
      expect(h.deps.signOut).toHaveBeenCalledWith('local');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a step that fails, or throws before it returns a promise, never stops the sign-out, and is warned', async () => {
    const { h, before, after } = withSteps();
    const warn = vi.fn();
    h.deps.warn = warn;
    before.mockRejectedValueOnce(new Error('offline'));
    after.mockImplementationOnce(() => {
      throw new Error('boom');
    });
    expect(await runSignOutFlow(h.deps)).toBe('signed-out');
    expect(h.deps.wipeCache).toHaveBeenCalledTimes(1);
    expect(h.deps.clearAccountStorage).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      '[auth] this phone could not finish its steps before signing out',
      expect.any(Error),
    );
    expect(warn).toHaveBeenCalledWith(
      '[auth] this phone could not finish its steps after signing out',
      expect.any(Error),
    );
  });

  it('"Stay signed in" runs neither step; neither does the sign-out after an account deletion', async () => {
    const stayed = withSteps({ unsynced: 2, afterDrain: 2, choice: 'stay' });
    expect(await runSignOutFlow(stayed.h.deps)).toBe('stayed');
    expect(stayed.before).not.toHaveBeenCalled();
    expect(stayed.after).not.toHaveBeenCalled();

    const deleted = withSteps({ unsynced: 3 });
    expect(await runSignOutFlow(deleted.h.deps, { discardWithoutAsking: true, scope: 'global' })).toBe('signed-out');
    expect(deleted.before).not.toHaveBeenCalled();
    expect(deleted.after).not.toHaveBeenCalled();
    expect(deleted.h.log).toEqual(['hold', 'signOut:global', 'discard', 'wipe']);
  });
});

describe('auth-context wiring', () => {
  const src = readFileSync(path.resolve(__dirname, './auth-context.tsx'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const fn = (name: string) =>
    code.slice(code.indexOf(`const ${name}: AuthState['${name}']`)).split('\n  };\n')[0] ?? '';

  it('signOut runs the sequence, with the outbox-keeping wipe as its cache wipe', () => {
    const body = fn('signOut');
    expect(body).toContain('runSignOutFlow(');
    // The SQLite cache, then the photos this account saw, whether or not the
    // SQLite wipe succeeded (photo-cache-wipe.ts).
    expect(body).toMatch(/wipeCache: \(\) => wipeWithPhotoCaches\(wipeForSignOut\),/);
    // The keys an eviction removes (account-eviction.ts accountScopedStorageKeys),
    // after the authenticator policy inputs held this run are forgotten, so
    // nothing saves them back (set-up-inputs.ts).
    expect(body).toMatch(
      /clearAccountStorage: async \(\) => \{\s*await forgetSetUpInputs\(\);\s*forgetPoliciesState\(\);\s*const keys = accountScopedStorageKeys\(await AsyncStorage\.getAllKeys\(\)\);\s*if \(keys\.length > 0\) await AsyncStorage\.multiRemove\(keys\);\s*\},/,
    );
    expect(body).toContain('countUnsynced: () => totalPendingCount()');
    expect(body).toContain('await cycleCountSync.forceSync()');
    expect(body).not.toMatch(/await supabase\.auth\.signOut\(/);
  });

  it('signOutToFallback lifts the biometric lock / MFA gate only once the session is really gone', () => {
    const body = fn('signOutToFallback');
    const ended = body.indexOf('if (!ended)');
    const unlock = body.indexOf('setLocked(false)');
    // runFallbackSignOut ends the session (endSession, 'local') and answers
    // whether it ended (sign-out-fallback.sqlite.test.ts).
    expect(body).toContain('runFallbackSignOut(');
    expect(ended).toBeGreaterThan(-1);
    expect(unlock).toBeGreaterThan(ended);
    expect(body.slice(ended, unlock)).toContain('return false;');
  });

  it('the disabled screen clears its gate only after a sign-out that ended the session', () => {
    const screen = readFileSync(
      path.resolve(__dirname, '../components/account-disabled-screen.tsx'),
      'utf8',
    );
    const ended = screen.indexOf('const ended = await signOutToFallback();');
    expect(ended).toBeGreaterThan(-1);
    expect(screen.indexOf('setAccountDisabled(false);')).toBeGreaterThan(ended);
  });

  it('no button hands its press event to signOut as options', () => {
    for (const rel of ['../components/drawer-content.tsx', '../../app/(drawer)/settings.tsx']) {
      const screen = readFileSync(path.resolve(__dirname, rel), 'utf8');
      expect(screen, rel).not.toMatch(/onPress=\{signOut\}/);
      expect(screen, rel).toContain('onPress={() => void signOut()}');
    }
  });

  // S5: the phone's own steps (push-unbind.ts deviceSignOutSteps).
  it('signOut: unbinds and notes the sign-out before the session ends, releases the hold after, and clears Notification Center once signed out', () => {
    const body = fn('signOut');
    expect(body).toMatch(
      /const deviceSteps = deviceSignOutSteps\(\{\s*user: session\?\.user \?\? null,\s*unbindTimeoutMs: SIGN_OUT_UNBIND_TIMEOUT_MS,\s*note: sendSignedOutNote,\s*\}\);/,
    );
    expect(body).toMatch(
      /beforeSessionEnds: deviceSteps\.beforeSessionEnds,\s*afterSessionEnd: deviceSteps\.afterSessionEnd,/,
    );
    expect(body).toContain("if (outcome === 'signed-out') await clearDeliveredNotifications();");
    // The backstop: the finally releases a hold the flow did not.
    const fin = body.indexOf('} finally {');
    expect(fin).toBeGreaterThan(-1);
    expect(body.indexOf('deviceSteps.release();')).toBeGreaterThan(fin);
  });

  it('the sign-out after an account deletion runs neither step (its token rows went with the account)', () => {
    const body = fn('signOut');
    expect(body).toContain('const afterAccountDeleted = opts?.afterAccountDeleted === true;');
    expect(body).toMatch(
      /\.\.\.\(afterAccountDeleted\s*\?\s*\{\}\s*:\s*\{\s*beforeSessionEnds: deviceSteps\.beforeSessionEnds,/,
    );
    expect(body.replace(/\s+/g, ' ')).toContain(
      "{ discardWithoutAsking: afterAccountDeleted, scope: afterAccountDeleted ? 'global' : 'local', }",
    );
  });

  it('signOutToFallback unbinds before the local sign-out (runFallbackSignOut), registers again when the session survives, and writes no Audit log row', () => {
    const body = fn('signOutToFallback');
    expect(body).toMatch(
      /const deviceSteps = deviceSignOutSteps\(\{\s*user: session\?\.user \?\? null,\s*unbindTimeoutMs: FALLBACK_UNBIND_TIMEOUT_MS,\s*\}\);/,
    );
    const before = body.indexOf('await deviceSteps.beforeSessionEnds();');
    const end = body.indexOf('runFallbackSignOut(');
    const after = body.indexOf('await deviceSteps.afterSessionEnd(ended);');
    const kept = body.indexOf('if (!ended)');
    expect(before).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(before);
    expect(after).toBeGreaterThan(end);
    expect(kept).toBeGreaterThan(after);
    expect(body).not.toContain('sendSignedOutNote');
    expect(body.indexOf('deviceSteps.release();')).toBeGreaterThan(body.indexOf('} finally {'));
  });

  it('signIn sends the signed-in note detached, and only once the password grant succeeded', () => {
    const body = fn('signIn');
    const refused = body.indexOf('return { error: signInErrorMessage(error) };');
    const note = body.indexOf('void sendSignedInNote();');
    expect(refused).toBeGreaterThan(-1);
    expect(note).toBeGreaterThan(refused);
    // The note goes on the password step, before the code. Sign-in waits on
    // nothing after it: the code gate is worked out from the session the
    // grant stored (docket S43b, code-gate-wiring.test.ts).
    expect(body).not.toMatch(/checkMfa|listFactors|getAuthenticatorAssuranceLevel/);
    expect(body.slice(note)).not.toMatch(/\bawait\b/);
    expect(body.split('sendSignedInNote').length - 1).toBe(1);
    expect(body).not.toMatch(/await sendSignedInNote/);
  });
});

// Phone ordering PO-4 (plan 3.6): an order request sent but not confirmed is
// settled by its key, which the sign-out removes with the account's drafts.
describe('runSignOutFlow — order requests sent but not confirmed', () => {
  function withOrders(
    o: { before: number; afterSettle: number; afterWithdraw?: number; placed?: string[]; settledPlaced?: (string | null)[] },
    state: Partial<Harness['state']> = {},
  ) {
    const h = harness(state);
    let stage: 'before' | 'settled' | 'withdrawn' = 'before';
    const orders = {
      count: vi.fn(async () => {
        h.log.push('orders:count');
        return stage === 'before' ? o.before : stage === 'settled' ? o.afterSettle : (o.afterWithdraw ?? 0);
      }),
      settle: vi.fn(async () => {
        h.log.push('orders:settle');
        stage = 'settled';
        return { placed: o.settledPlaced ?? [] };
      }),
      withdraw: vi.fn(async () => {
        h.log.push('orders:withdraw');
        stage = 'withdrawn';
        return { placed: o.placed ?? [] };
      }),
      hold: vi.fn(async () => {
        h.log.push('orders:hold');
      }),
      holdDevice: vi.fn(async () => {
        h.log.push('orders:holdDevice');
      }),
      report: vi.fn(async (r: { placed: string[]; unanswered: number }) => {
        h.log.push(`orders:report:${r.placed.join(',')}:${r.unanswered}`);
      }),
      reportPlaced: vi.fn(async (labels: (string | null)[]) => {
        h.log.push(`orders:reportPlaced:${labels.join(',')}`);
      }),
    };
    h.deps.orderSubmissions = orders;
    return { h, orders };
  }

  // PO-4 review: another account's live key, left by a session revoked from
  // another device, was removed with every workspace key and never held.
  it('before the device’s workspace keys go, every account’s live order request is held, once the session has ended', async () => {
    const { h, orders } = withOrders({ before: 0, afterSettle: 0 });
    const clear = h.deps.clearAccountStorage as ReturnType<typeof vi.fn>;
    clear.mockImplementation(async () => {
      h.log.push('clearAccountStorage');
    });
    expect(await runSignOutFlow(h.deps)).toBe('signed-out');
    expect(orders.holdDevice).toHaveBeenCalledTimes(1);
    expect(h.log.indexOf('orders:holdDevice')).toBeGreaterThan(h.log.indexOf('signOut:local'));
    expect(h.log.indexOf('orders:holdDevice')).toBeLessThan(h.log.indexOf('clearAccountStorage'));
  });

  it('that step failing never stops the sign-out; a session that survives holds nothing more', async () => {
    const { h, orders } = withOrders({ before: 0, afterSettle: 0 });
    orders.holdDevice.mockRejectedValueOnce(new Error('disk full'));
    expect(await runSignOutFlow(h.deps)).toBe('signed-out');
    expect(h.deps.clearAccountStorage).toHaveBeenCalledTimes(1);
    const kept = withOrders({ before: 0, afterSettle: 0 }, { globalError: OFFLINE, localError: OFFLINE });
    expect(await runSignOutFlow(kept.h.deps)).toBe('still-signed-in');
    expect(kept.orders.holdDevice).not.toHaveBeenCalled();
  });

  it('none: the sequence is exactly as before', async () => {
    const { h, orders } = withOrders({ before: 0, afterSettle: 0 });
    expect(await runSignOutFlow(h.deps)).toBe('signed-out');
    expect(orders.settle).not.toHaveBeenCalled();
    expect(orders.hold).not.toHaveBeenCalled();
    expect(h.deps.confirmUnsynced).not.toHaveBeenCalled();
  });

  it('online: their status is read first (never a send); settled ones ask nothing', async () => {
    const { h, orders } = withOrders({ before: 1, afterSettle: 0 });
    expect(await runSignOutFlow(h.deps)).toBe('signed-out');
    expect(orders.settle).toHaveBeenCalledTimes(1);
    expect(h.deps.drain).not.toHaveBeenCalled();
    expect(h.deps.confirmUnsynced).not.toHaveBeenCalled();
    expect(orders.hold).not.toHaveBeenCalled();
  });

  it('F5.1 a status read that finds one placed: said before the session ends, never held', async () => {
    const { h, orders } = withOrders({ before: 1, afterSettle: 0, settledPlaced: ['SO-000123'] });
    expect(await runSignOutFlow(h.deps)).toBe('signed-out');
    expect(h.log).toContain('orders:reportPlaced:SO-000123');
    expect(h.log.indexOf('orders:reportPlaced:SO-000123')).toBeLessThan(h.log.indexOf('signOut:local'));
    expect(orders.hold).not.toHaveBeenCalled();
  });

  it('nothing found placed: nothing said', async () => {
    const { h, orders } = withOrders({ before: 1, afterSettle: 0 });
    await runSignOutFlow(h.deps);
    expect(orders.reportPlaced).not.toHaveBeenCalled();
  });

  it('still unknown: the prompt says so; Stay changes nothing', async () => {
    const { h, orders } = withOrders({ before: 1, afterSettle: 1 }, { choice: 'stay' });
    expect(await runSignOutFlow(h.deps)).toBe('stayed');
    expect(h.deps.confirmUnsynced).toHaveBeenCalledWith(0, { canDiscard: false, unconfirmedOrders: 1 });
    expect(orders.hold).not.toHaveBeenCalled();
    expect(h.deps.signOut).not.toHaveBeenCalled();
  });

  it('Sign out: a marker is kept BEFORE the session goes, never a withdraw', async () => {
    const { h, orders } = withOrders({ before: 1, afterSettle: 1 }, { choice: 'sign-out' });
    expect(await runSignOutFlow(h.deps)).toBe('signed-out');
    expect(orders.withdraw).not.toHaveBeenCalled();
    expect(h.log.indexOf('orders:hold')).toBeLessThan(h.log.indexOf('signOut:local'));
  });

  it('Don’t send it and sign out: withdraws first, reports what was already placed, holds only what stayed unknown', async () => {
    const { h, orders } = withOrders({ before: 2, afterSettle: 2, afterWithdraw: 0, placed: ['SO-000123'] }, { choice: 'withdraw-orders' });
    expect(await runSignOutFlow(h.deps)).toBe('signed-out');
    expect(h.log).toContain('orders:report:SO-000123:0');
    expect(orders.hold).not.toHaveBeenCalled();
    expect(h.log.indexOf('orders:withdraw')).toBeLessThan(h.log.indexOf('signOut:local'));
  });

  it('a withdraw that could not reach the server: reported, and held like Sign out', async () => {
    const { h, orders } = withOrders({ before: 1, afterSettle: 1, afterWithdraw: 1 }, { choice: 'withdraw-orders' });
    expect(await runSignOutFlow(h.deps)).toBe('signed-out');
    expect(h.log).toContain('orders:report::1');
    expect(orders.hold).toHaveBeenCalledTimes(1);
  });

  it('offline: no status read, the question is asked, and the marker is kept on Sign out', async () => {
    const { h, orders } = withOrders({ before: 1, afterSettle: 1 }, { online: false });
    expect(await runSignOutFlow(h.deps)).toBe('signed-out');
    expect(orders.settle).not.toHaveBeenCalled();
    expect(orders.hold).toHaveBeenCalledTimes(1);
  });

  it('with queued changes too: both drains run, Discard only for the outbox', async () => {
    const { h, orders } = withOrders({ before: 1, afterSettle: 1 }, { unsynced: 2, afterDrain: 2, choice: 'discard' });
    expect(await runSignOutFlow(h.deps)).toBe('signed-out');
    expect(h.deps.drain).toHaveBeenCalledTimes(1);
    expect(orders.settle).toHaveBeenCalledTimes(1);
    expect(h.deps.confirmUnsynced).toHaveBeenCalledWith(2, { canDiscard: true, unconfirmedOrders: 1 });
    expect(h.deps.discardUnsynced).toHaveBeenCalledTimes(1);
    expect(orders.hold).toHaveBeenCalledTimes(1);
  });

  it('the prompt: core’s words, and Don’t send it and sign out beside Stay and Sign out', () => {
    const p = unsyncedPrompt(0, false, 1);
    expect(p.title).toBe('Sign out?');
    expect(p.message).toBe(
      '1 order request was sent but not confirmed. If you sign out, its cart is cleared from this phone. Sign back in here to find out whether it was placed.',
    );
    expect(p.buttons.map((b) => [b.choice, b.label])).toEqual([
      ['stay', 'Stay signed in'],
      ['withdraw-orders', "Don't send it and sign out"],
      ['sign-out', 'Sign out'],
    ]);
    const both = unsyncedPrompt(2, true, 2);
    expect(both.title).toBe('2 changes have not synced');
    expect(both.message).toContain('2 order requests were sent but not confirmed.');
    expect(both.buttons.map((b) => b.choice)).toEqual(['stay', 'withdraw-orders', 'sign-out', 'discard']);
  });
});
