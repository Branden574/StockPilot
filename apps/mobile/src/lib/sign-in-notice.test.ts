import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { setMonotonicClockForTests } from './monotonic-clock';
import {
  beginSignInVisit,
  clearSignInNotice,
  noteSignInNotice,
  SIGN_IN_NOTICE_SEEN_MS,
  signInNotice,
  subscribeSignInNotice,
} from './sign-in-notice';

/**
 * Why the phone was signed out, said on the sign-in screen (walk N Unexpected
 * 6). When it is kept is account-disabled-sign-out.test.ts; how long it lasts
 * on the screen, run, is sign-in-notice.lifetime.test.ts; here, the store,
 * and the screen and the session wired to it.
 */

describe('the sign-in notice store', () => {
  it('kept, read, cleared; each change told once', () => {
    clearSignInNotice();
    const heard = vi.fn();
    const stop = subscribeSignInNotice(heard);
    expect(signInNotice()).toBeNull();
    noteSignInNotice('Made-up reason.');
    expect(signInNotice()).toBe('Made-up reason.');
    // The same words again: nothing new to tell.
    noteSignInNotice('Made-up reason.');
    expect(heard).toHaveBeenCalledTimes(1);
    clearSignInNotice();
    expect(signInNotice()).toBeNull();
    clearSignInNotice();
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    noteSignInNotice('Another made-up reason.');
    expect(heard).toHaveBeenCalledTimes(2);
    clearSignInNotice();
  });

  it('a listener that throws never stops the others', () => {
    const after = vi.fn();
    const stopA = subscribeSignInNotice(() => {
      throw new Error('boom');
    });
    const stopB = subscribeSignInNotice(after);
    noteSignInNotice('Made-up reason.');
    expect(after).toHaveBeenCalledTimes(1);
    stopA();
    stopB();
    clearSignInNotice();
  });
});

describe('a visit of the sign-in screen', () => {
  // Mutation caught: a visit timed from its own start alone, so a notice
  // kept while the screen was already open ends before it could be read.
  it('counts from when the notice was there to see, and ends once', () => {
    let now = 50_000;
    setMonotonicClockForTests(() => now);
    try {
      clearSignInNotice();
      const end = beginSignInVisit();
      now += 10_000;
      noteSignInNotice('Made-up reason.');
      now += SIGN_IN_NOTICE_SEEN_MS - 1;
      end();
      expect(signInNotice()).toBe('Made-up reason.');
      // Ended already: a second end (blur, then unmount) changes nothing.
      now += 60_000;
      end();
      expect(signInNotice()).toBe('Made-up reason.');
      const next = beginSignInVisit();
      now += SIGN_IN_NOTICE_SEEN_MS;
      next();
      expect(signInNotice()).toBeNull();
      // No notice: a visit ending tells nobody anything.
      const heard = vi.fn();
      const stop = subscribeSignInNotice(heard);
      const empty = beginSignInVisit();
      now += 60_000;
      empty();
      expect(heard).not.toHaveBeenCalled();
      stop();
    } finally {
      setMonotonicClockForTests(null);
      clearSignInNotice();
    }
  });
});

const MOBILE_ROOT = path.resolve(__dirname, '../..');
/** Source with comments stripped and whitespace collapsed. */
const code = (file: string) =>
  readFileSync(path.join(MOBILE_ROOT, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s+/g, ' ');

describe('the sign-in screen says it, and stops when the person signs in again', () => {
  const signIn = code('app/(auth)/sign-in.tsx');

  // Mutation caught: the notice never drawn, or drawn over the screen's own error.
  it("drawn where the errors are, after any error of the screen's own, and said aloud", () => {
    expect(signIn).toContain(
      'const notice = React.useSyncExternalStore(subscribeSignInNotice, signInNotice); const shownError = error ?? notice;',
    );
    expect(signIn).toContain(
      '{shownError ? ( <Body size={13} color={c.critText}> {shownError} </Body> ) : null}',
    );
    expect(signIn).toContain('if (shownError) AccessibilityInfo.announceForAccessibility(shownError); }, [shownError]);');
  });

  // Mutation caught: a stale "disabled" over a new attempt or a new session.
  it('cleared by Sign in, Face ID and any new session', () => {
    expect(signIn).toContain('async function submit() { clearBiometricOffer(); setError(null); clearSignInNotice();');
    expect(signIn).toContain('async function signInWithBiometric() { clearBiometricOffer(); setError(null); clearSignInNotice();');
    const auth = code('src/lib/auth-context.tsx');
    expect(auth).toContain("if (event === 'SIGNED_IN') { clearSignInNotice();");
  });

  // Mutation caught: the sentence outliving the person's visit (review
  // ruling 1), or Forgot password's own setError(null) bringing it back.
  // Run in sign-in-notice.lifetime.test.ts.
  it('ended by leaving the screen and by Forgot password', () => {
    expect(signIn).toContain('useFocusEffect(React.useCallback(() => beginSignInVisit(), []));');
    expect(signIn).toContain('async function forgotPassword() { clearSignInNotice(); const target = email.trim();');
  });

  // Mutation caught: the sentence set on a path that cannot know the account
  // is disabled (a wrong password must never say so).
  it('kept only by the disabled sign-out', () => {
    const files = [
      'src/lib/account-disabled-sign-out.ts',
      'src/lib/auth-context.tsx',
      'app/(auth)/sign-in.tsx',
      'src/lib/session-refusal.ts',
      'src/lib/supabase.ts',
    ];
    const setters = files.filter((f) => code(f).includes('noteSignInNotice('));
    expect(setters).toEqual(['src/lib/account-disabled-sign-out.ts']);
    expect(code('src/lib/account-disabled-sign-out.ts')).toContain(
      "signOutLocal: async () => { noteSignInNotice(ACCOUNT_DISABLED_MESSAGE); await supabase.auth.signOut({ scope: 'local' }); },",
    );
    // ...and the check made when the auth server refuses the session, which
    // decides in session-refusal.ts (run in session-refusal.test.ts).
    expect(code('src/lib/account-disabled-sign-out.ts')).toContain(
      'note: () => noteSignInNotice(ACCOUNT_DISABLED_MESSAGE),',
    );
  });
});

// S151: a forced sign-out says so on the sign-in form, in the web's own words.
describe('the session-ended sentence', () => {
  const read = (rel: string) => readFileSync(path.join(__dirname, rel), 'utf8');

  it('is the web sign-in form notice, word for word', async () => {
    const { SESSION_ENDED_MESSAGE } = await import('./sign-in-notice');
    const web = read('../../../web/src/lib/auth/auth-page-notices.ts');
    expect(web).toContain(`text: '${SESSION_ENDED_MESSAGE}'`);
    expect(SESSION_ENDED_MESSAGE).toBe('You were signed out on this device. Sign in again to continue.');
  });

  it('is kept for a forced sign-out, replaces nothing owed, and clears like the other notice', async () => {
    const { noteSessionEndedNotice, SESSION_ENDED_MESSAGE } = await import('./sign-in-notice');
    clearSignInNotice();
    noteSessionEndedNotice();
    expect(signInNotice()).toBe(SESSION_ENDED_MESSAGE);
    clearSignInNotice();
    // A sentence already kept (the disabled account's) or on its way stays.
    noteSignInNotice('Made-up reason.');
    noteSessionEndedNotice();
    expect(signInNotice()).toBe('Made-up reason.');
    clearSignInNotice();
    const { expectSignInNotice } = await import('./sign-in-notice');
    expectSignInNotice(true);
    noteSessionEndedNotice();
    expect(signInNotice()).toBeNull();
    clearSignInNotice();
  });

  it('is wired: kept at an involuntary SIGNED_OUT, withdrawn with the latch at a deliberate one, cleared at sign-in', () => {
    const auth = read('./auth-context.tsx');
    expect(auth).toMatch(/if \(involuntary\) void forgetSetUpInputs\(\);\s*\/\/[^\n]*\s*if \(involuntary\) noteSessionEndedNotice\(\);/);
    const helper = auth.slice(auth.indexOf('async function signOutDeliberately('));
    expect(helper.slice(0, 400)).toMatch(
      /if \(!error\) \{\s*clearSessionEnded\(\);\s*\/\/[^\n]*\s*clearSignInNotice\(\);\s*\}/,
    );
    expect(auth).toMatch(/if \(event === 'SIGNED_IN'\) \{[\s\S]*?clearSignInNotice\(\);/);
  });
});
