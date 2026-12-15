import { readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Security invariant (docket S43b): the phone asks for the authenticator code
 * before anything of the account renders or syncs.
 *
 * WIRING, READ AS SOURCE. No test in this suite renders AuthProvider or the
 * root layout (the mobile suite has no React Native renderer), so the rule
 * itself is executed in mfa-level.test.ts and mfa-reconcile.test.ts, the
 * drains' hold in sync.drain.test.ts and cycle-count-sync.drain.test.ts, and
 * this file pins that the app is wired to them:
 *
 *   1. the gate is worked out from the session in render: no request decides
 *      it and none can lower it by failing;
 *   2. RootGate shows the code screen before the navigator whatever `loading`
 *      says, and hands the data hooks nobody until the code is entered;
 *   3. the sync and both outbox drains hold on the same answer, read from the
 *      stored session;
 *   4. the server's own factor list reaches the gate from every place the app
 *      already reads the user;
 *   5. THE WHOLE SET: every file of the phone that reads the assurance level,
 *      the factors or the gate is listed here with what it does. A new one
 *      fails this test until it is listed and reviewed;
 *   6. the server-backed note is read by one rule: the gate, the outbox hold
 *      and push registration cannot disagree about it;
 *   7. the authenticator SET-UP hold (set-up-hold.ts): worked out in render
 *      beside the code gate, after it; RootGate shows the set-up screen after
 *      the lock and hands the data hooks nobody while it holds; push is
 *      unbound once per hold; its reads never wait for the sync.
 */
// Re-pinned by phone/sitting-1215-c: the snapshot request has a second site (later pages), held by both checks first.

const MOBILE_ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => readFileSync(path.join(MOBILE_ROOT, rel), 'utf8');

/** Source with comments stripped, so a comment can never satisfy a pin. */
function codeOnly(src: string): string {
  return src
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

/** One space per run of whitespace, so a reflow never breaks a pin. */
const flat = (src: string) => src.replace(/\s+/g, ' ');

const code = (rel: string) => flat(codeOnly(read(rel)));

/** The text of a top-level `function name(...)`, comments dropped, whitespace flattened. */
function functionText(rel: string, name: string): string {
  const sf = ts.createSourceFile(rel, read(rel), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const fn = sf.statements.find(
    (st): st is ts.FunctionDeclaration => ts.isFunctionDeclaration(st) && st.name?.text === name,
  );
  expect(fn, `function ${name} in ${rel}`).toBeDefined();
  return flat(codeOnly(fn!.getText(sf)));
}

const AUTH = 'src/lib/auth-context.tsx';
const LAYOUT = 'app/_layout.tsx';

/** Every source file of the phone under `dir` that is not a test or a fixture. */
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(path.join(MOBILE_ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '__fixtures__') continue;
      out.push(...sourceFiles(rel));
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(rel);
    }
  }
  return out;
}

describe('1. the gate is worked out from the session, in render', () => {
  const auth = code(AUTH);

  it('mfaRequired is codeGateUp(session, the note), not a piece of state', () => {
    expect(auth).toContain(
      'const stepUpForced = React.useSyncExternalStore(subscribeStepUpForced, stepUpForcedFor);',
    );
    expect(auth).toContain('const mfaRequired = codeGateUp(session, stepUpForced);');
    expect(auth).not.toMatch(/setMfaRequired/);
    expect(auth).not.toMatch(/useState[^;]*mfa/i);
    // Exactly one definition, and it is the one handed to the context.
    expect(auth.match(/\bmfaRequired = /g)).toHaveLength(1);
    expect(auth).toMatch(/biometricEnabled, mfaRequired, verifyMfa,/);
  });

  it('no request decides the gate: the provider reads neither the level nor the factor list', () => {
    expect(auth).not.toContain('getAuthenticatorAssuranceLevel');
    expect(auth).not.toContain('listFactors');
    expect(auth).not.toContain('checkMfa');
  });

  it('nothing in the provider lowers the gate by hand: the note is only ever cleared there', () => {
    const sets = auth.match(/setStepUpForcedFor\([^)]*\)/g) ?? [];
    expect(sets.length).toBeGreaterThanOrEqual(2);
    for (const call of sets) expect(call).toBe('setStepUpForcedFor(null)');
    // Raised in one place: the reconcile, on the server's word (section 6).
    const reconcile = code('src/lib/mfa-reconcile.ts');
    expect(reconcile.match(/setStepUpForcedFor\(userId\)/g)).toHaveLength(1);
  });

  it('sign-in and the cold-launch hydrate wait on nothing for it', () => {
    const signIn = auth.slice(
      auth.indexOf("const signIn: AuthState['signIn']"),
      auth.indexOf("const verifyMfa: AuthState['verifyMfa']"),
    );
    expect(signIn).toContain('void sendSignedInNote(); return {}; };');
    const hydrate = auth.slice(
      auth.indexOf('const { data } = await supabase.auth.getSession();'),
      auth.indexOf('const { data: sub } = supabase.auth.onAuthStateChange('),
    );
    // The session is set before anything else is awaited. After it the
    // hydrate itself waits only for the biometric flag (the other awaits are
    // inside the detached probe's sign-out callback).
    expect(hydrate.indexOf('setSession(s);')).toBeGreaterThan(-1);
    expect(hydrate.slice(hydrate.indexOf('setSession(s);')).match(/\bawait [\w.]+/g)).toEqual([
      'await stillTheSessionProbed',
      'await supabase.auth.signOut',
      'await isBiometricEnabledForUser',
    ]);
    expect(hydrate).toContain('void probeAndSettle(');
  });

  it('every auth event sets the session it carries first, so the gate follows each one', () => {
    expect(auth).toContain('supabase.auth.onAuthStateChange(async (event, s) => { setSession(s);');
  });

  it('the code is checked against the factor the session lists, else the one the server lists', () => {
    const verify = auth.slice(
      auth.indexOf("const verifyMfa: AuthState['verifyMfa']"),
      auth.indexOf('const signingOut = React.useRef(false);'),
    );
    expect(verify).toContain('let factorId = verifiedTotpFactorId(session?.user);');
    expect(verify).toContain('const live = await readLiveUser();');
    expect(verify).toContain('if (!live) return { error: MFA_CANNOT_CHECK_COPY };');
    expect(verify).toContain('factorId = verifiedTotpFactorId(live);');
    expect(verify).toContain('return { error: MFA_NO_AUTHENTICATOR_COPY };');
    // A factor the server no longer has runs the reconcile, for both calls.
    expect(verify.match(/reconcileIfFactorGone\((challengeErr|verifyErr)\);/g)).toEqual([
      'reconcileIfFactorGone(challengeErr);',
      'reconcileIfFactorGone(verifyErr);',
    ]);
    expect(auth).toContain("?.code === 'mfa_factor_not_found'");
  });
});

describe('2. RootGate: the code screen before anything else, and no data hook before the code', () => {
  const gate = functionText(LAYOUT, 'RootGate');

  it('the code screen does not wait for `loading`, and replaces the navigator', () => {
    const mfa = gate.indexOf('if (session && mfaRequired) { return <MfaChallengeScreen />; }');
    expect(mfa).toBeGreaterThan(-1);
    expect(gate).not.toContain('!loading && session && mfaRequired');
    expect(gate.indexOf('<Stack screenOptions=')).toBeGreaterThan(mfa);
    // Still under the disabled-account gate and above the biometric lock.
    expect(mfa).toBeGreaterThan(
      gate.indexOf(
        "if (!loading && accountGate.state === 'disabled') { return <AccountDisabledScreen />;",
      ),
    );
    expect(
      gate.indexOf('if (!loading && session && locked) { return <BiometricLockScreen />;'),
    ).toBeGreaterThan(mfa);
  });

  it('the data hooks are handed nobody until the code is entered', () => {
    // Nor while the authenticator set-up screen holds the app (section 7).
    const dataUser = gate.indexOf(
      'const dataUser = session && !mfaRequired && !setUpHold ? session.user : null;',
    );
    expect(dataUser).toBeGreaterThan(-1);
    for (const hook of [
      'usePushNotifications(dataUser);',
      'useSync(dataUser);',
      'useHeldOrderSubmissions(dataUser?.id ?? null, seeOrders);',
      "useActivityBeacon(dataUser?.id ?? null, segments.join('/'));",
    ]) {
      expect(gate, hook).toContain(hook);
      expect(gate.indexOf(hook), hook).toBeGreaterThan(dataUser);
    }
    // Each of them once, and what it is handed starts from dataUser.
    for (const name of [
      'usePushNotifications',
      'useSync',
      'useHeldOrderSubmissions',
      'useActivityBeacon',
    ]) {
      const calls = gate.match(new RegExp(`\\b${name}\\([^;]*;`, 'g')) ?? [];
      expect(calls, name).toHaveLength(1);
      expect(calls[0], name).toMatch(new RegExp(`^${name}\\(dataUser\\b`));
    }
  });

  it('the push hook does nothing for nobody: no prompt, no registration, no tap handler', () => {
    const hook = functionText('src/lib/use-push-notifications.ts', 'usePushNotifications');
    const first = hook.indexOf('if (!user) return;');
    expect(first).toBeGreaterThan(-1);
    for (const later of ['registerThisDevice(', 'addNotificationResponseReceivedListener(']) {
      expect(hook.indexOf(later), later).toBeGreaterThan(first);
    }
    expect(hook).toContain('}, [user]);');
  });

  it('the session itself reaches only the hooks that must run at the code screen', () => {
    // Every use of the session's user in RootGate, in order. The revocation
    // listener must reach a phone sitting on the code screen; dataUser is the
    // gate above.
    expect(gate.match(/[^;{}]*\bsession\??\.user\b[^;]*;/g)?.map((s) => s.trim())).toEqual([
      'const dataUser = session && !mfaRequired && !setUpHold ? session.user : null;',
      'useSessionRevocation(session?.user?.id ?? null, onForcedSignOut, revocationOptions);',
    ]);
    // The whole session is handed to one function only, and only while the
    // second step is owed: passkeyOnly (app/_layout.tsx), which asks
    // mfa-level's passkeyOnlySession, a pure read of the factor names (both
    // texts pinned by passkey-only-notice-structure.test.ts).
    expect(gate.match(/\b\w+\((?:[^()]*,\s*)?session\s*[,)]/g)).toEqual(['passkeyOnly(session)']);
    expect(gate).toContain('if (session && mfaRequired && passkeyOnly(session))');
    // And every hook RootGate calls is one this test knows about.
    expect([...new Set(gate.match(/(?<!React\.)\buse[A-Z]\w*(?=\()/g))].sort()).toEqual([
      'useAccountGate',
      'useActivityBeacon',
      'useAuth',
      'useHeldOrderSubmissions',
      'usePushNotifications',
      'useRouter',
      'useSegments',
      'useSessionRevocation',
      'useSync',
      'useTheme',
    ]);
  });

  it('the redirect never navigates while the code screen has replaced the navigator', () => {
    // Nor while the set-up screen has (section 7).
    expect(gate).toContain(
      "if (loading || accountGate.state === 'disabled') return; if (session && mfaRequired) return; if (session && setUpHold) return; const inAuthGroup = segments[0] === '(auth)';",
    );
    expect(gate).toContain(
      '}, [session, loading, mfaRequired, setUpHold, segments, router, accountGate.state]);',
    );
  });

  it("What's New and the update pop-up stay in the signed-in shell only", () => {
    expect(gate).toContain(
      '{session && !loading && !mfaRequired && !locked ? <WhatsNew /> : null}',
    );
    expect(gate).toContain(
      '{session && !loading && !mfaRequired && !locked ? ( <UpdatePromptHost segments={segments} /> ) : null}',
    );
  });

  it('inside AuthProvider, the root layout mounts only the appearance bridge and RootGate', () => {
    const layout = functionText(LAYOUT, 'RootLayout');
    const provider = layout.slice(
      layout.indexOf('<AuthProvider>'),
      layout.indexOf('</AuthProvider>'),
    );
    expect(provider.match(/<[A-Z]\w*/g)).toEqual([
      '<AuthProvider',
      '<AppearanceSessionBridge',
      '<StatusBar',
      '<ColdLaunchGateProvider',
      '<AppErrorBoundary',
      '<RootGate',
    ]);
    // The bridge reports nobody while the code is owed.
    expect(code('src/lib/appearance/session-bridge.tsx')).toContain(
      'if (loading || mfaRequired) return; getAppearanceController().setSession(userId);',
    );
  });
});

describe('3. the sync and both outbox drains hold on the same answer', () => {
  it('the stored session says whether the code is owed, in the same read as whose it is', () => {
    const storage = code('src/lib/auth-storage.ts');
    expect(storage).toContain("import { readStoredStepUp } from './mfa-level';");
    expect(storage).toContain(
      'if (head === null) return { present: false, userId: null, stepUpOwed: false, level: null };',
    );
    expect(storage).toContain(
      'return { present: true, userId: storedSessionUserId(raw), ...readStoredStepUp(raw) };',
    );
  });

  it('the live scope carries it, with the server-backed note, and an unreadable store owes it', () => {
    const scope = code('src/lib/session-scope.ts');
    expect(scope).toContain('const { userId, stepUpOwed, level } = await readDeviceAuthSession();');
    expect(scope).toContain('} catch { return { userId: null, stepUpOwed: true, level: null }; }');
    expect(scope).toContain(
      'stepUpOwed: stepUpOwed || stepUpNoteHolds(stepUpForcedFor(), userId, level),',
    );
    // Still never the refreshing getSession() (session-scope.test.ts).
    expect(scope).not.toContain('getSession');
  });

  it('the send decision holds every row while it is owed, before it looks at whose row it is', () => {
    const decision = functionText('src/lib/outbox-scope.ts', 'outboxSendDecision');
    const signedOut = decision.indexOf(
      "if (!live.userId) return { send: false, reason: 'signed-out' };",
    );
    const owed = decision.indexOf(
      "if (live.stepUpOwed) return { send: false, reason: 'step-up-owed' };",
    );
    const owner = decision.indexOf('isOwnedBy(row, live.userId)');
    expect(signedOut).toBeGreaterThan(-1);
    expect(owed).toBeGreaterThan(signedOut);
    expect(owner).toBeGreaterThan(owed);
    expect(decision.slice(owed).match(/send: true/g)).toHaveLength(1);
    // Authenticator SET-UP is decided after whose row it is, per row, by the
    // row's own workspace, before the one send (set-up-inputs.ts).
    const setUp = decision.indexOf(
      "if (setUpOwedIn(live.userId, orgId) === 'owed') return { send: false, reason: 'set-up-owed' };",
    );
    expect(setUp).toBeGreaterThan(owner);
    expect(setUp).toBeLessThan(decision.indexOf('send: true'));
  });

  it('the snapshot pull returns before it reads, resets or asks for anything', () => {
    const pull = functionText('src/lib/sync.ts', 'pullSnapshot');
    const scope = pull.indexOf(
      'const { userId: liveUserId, stepUpOwed } = await liveOutboxScope();',
    );
    const hold = pull.indexOf('if (stepUpOwed) return null;');
    expect(scope).toBeGreaterThan(-1);
    expect(hold).toBeGreaterThan(scope);
    // Nothing between the scope read and the hold.
    expect(pull.slice(scope, hold)).toBe(
      'const { userId: liveUserId, stepUpOwed } = await liveOutboxScope(); ',
    );
    for (const later of [
      'cacheOwnerAction(',
      'deleteOrgData',
      'getMeta(',
      'isOnline()',
      'api<SnapshotResponse>(',
    ]) {
      expect(pull.indexOf(later), later).toBeGreaterThan(hold);
    }
    // The authenticator set-up hold right after it, before the same reads.
    const setUp = pull.indexOf('if (setUpHoldIn(liveUserId)) return null;');
    expect(setUp).toBeGreaterThan(hold);
    expect(pull.slice(hold, setUp)).toBe('if (stepUpOwed) return null; ');
    for (const later of [
      'cacheOwnerAction(',
      'deleteOrgData',
      'getMeta(',
      'isOnline()',
      'api<SnapshotResponse>(',
    ]) {
      expect(pull.indexOf(later), later).toBeGreaterThan(setUp);
    }
    // The one snapshot request in the app is this pull's.
    const pulls = [...sourceFiles('app'), ...sourceFiles('src')].filter((rel) =>
      /api<SnapshotResponse>\(/.test(codeOnly(read(rel))),
    );
    expect(pulls).toEqual(['src/lib/sync.ts']);
    expect(code('src/lib/sync.ts').match(/api<SnapshotResponse>\(/g)).toHaveLength(2);
    expect(pull.match(/api<SnapshotResponse>\(/g)).toHaveLength(1);
    expect(functionText('src/lib/sync.ts', 'continuePagedPull')).toContain(
      'api<SnapshotResponse>(',
    );
    expect(pull.indexOf('continuePagedPull(')).toBeGreaterThan(setUp);
    const later = functionText('src/lib/sync.ts', 'continuePagedPull');
    const heldOne = later.indexOf('if (live.stepUpOwed) return null;');
    const heldTwo = later.indexOf('if (setUpHoldIn(live.userId)) return null;');
    expect(heldOne).toBeGreaterThan(later.indexOf('await liveOutboxScope()'));
    expect(heldTwo).toBeGreaterThan(heldOne);
    expect(later.indexOf('api<SnapshotResponse>(')).toBeGreaterThan(heldTwo);
  });

  it('the count drain settles nothing and sends nothing through the same module', () => {
    const engine = code('src/lib/cycle-count-sync.ts');
    expect(engine).toContain(
      'for (const stale of canSettleOutbox(staleScope) ? superseded : []) {',
    );
    expect(engine).toContain('const decision = outboxSendDecision(row, await liveOutboxScope());');
    expect(functionText('src/lib/outbox-scope.ts', 'canSettleOutbox')).toContain(
      'return Boolean(live.userId) && !live.stepUpOwed;',
    );
    expect(code('src/lib/sync.ts')).toContain(
      'const decision = outboxSendDecision(action, await liveOutboxScope());',
    );
  });

  it('once the gate comes down with a session, the count drain gets a pass at once', () => {
    const auth = code(AUTH);
    expect(auth).toContain(
      'if (!gateWasUp.current) return; gateWasUp.current = false; if (gateUserId) void cycleCountSync.forceSync().catch(() => undefined);',
    );
  });
});

describe("4. the server's own factor list reaches the gate wherever the app already reads the user", () => {
  const auth = code(AUTH);

  it('the cold-launch probe and the probe after a refused request hand over what they read', () => {
    expect(auth).toContain(
      'void probeAndSettle( getAccountGateState(), () => supabase.auth.getUser().then(handOverLiveUser),',
    );
    expect(code('src/lib/use-account-gate.ts')).toContain(
      '() => withTimeout(supabase.auth.getUser().then(handOverLiveUser), PROBE_TIMEOUT_MS, null),',
    );
    expect(auth).toContain(
      'setLiveUserHandler((user) => { void reconcileCodeGate(user); }); return () => setLiveUserHandler(null);',
    );
  });

  it('the return to the foreground reconciles with the user it read, after any address refresh', () => {
    const foreground = auth.slice(
      auth.indexOf("const onChange = (state: AppStateStatus) => { if (state !== 'active') return;"),
      auth.indexOf("const sub = AppState.addEventListener('change', onChange);"),
    );
    expect(foreground).toContain('if (error || !liveUser) return null;');
    const refresh = foreground.indexOf('await supabase.auth.refreshSession();');
    const reconcile = foreground.indexOf('return reconcileCodeGate(liveUser);');
    expect(refresh).toBeGreaterThan(-1);
    expect(reconcile).toBeGreaterThan(refresh);
  });

  it('the gate going up asks once, detached and bounded', () => {
    expect(auth).toContain(
      'if (mfaRequired) { if (gateWasUp.current) return; gateWasUp.current = true; void readLiveUser().then((user) => (user ? reconcileCodeGate(user) : null)); return; }',
    );
    const live = functionText(AUTH, 'readLiveUser');
    expect(live).toContain('return withTimeout(');
    expect(live).toContain('PROBE_TIMEOUT_MS, null,');
  });

  it("the passkey-only notice's Check again is the same bounded user read, handed to the same reconcile, and nothing else", () => {
    expect(auth).toContain(
      "const recheckCodeGate: AuthState['recheckCodeGate'] = async () => { const live = await readLiveUser(); if (!live) return 'no_answer'; await reconcileCodeGate(live); return 'answered'; };",
    );
    // Declared, defined and handed to the context once each: no second path.
    expect(auth.match(/\brecheckCodeGate\b/g)).toHaveLength(4);
    expect(auth).toContain('biometricEnabled, mfaRequired, verifyMfa, recheckCodeGate, signIn,');
  });

  it('the reconcile reads the session auth-js holds and refreshes with a bound; a failure is null', () => {
    expect(auth).toContain(
      'const reconcileCodeGate = createStepUpReconciler({ currentSession: () => supabase.auth.getSession().then( ({ data }) => data.session, () => null, ), refreshSession: () => withTimeout( supabase.auth.refreshSession().then(({ data, error }) => (error ? null : data.session)), PROBE_TIMEOUT_MS, null, ), });',
    );
  });

  it('a verified code and a sign-out settle the note; nothing else in the provider touches it', () => {
    expect(auth).toContain("if (event === 'MFA_CHALLENGE_VERIFIED') { setStepUpForcedFor(null); }");
    const signedOut = auth.slice(
      auth.indexOf("if (event === 'SIGNED_OUT' || !s?.user) {"),
      auth.indexOf("if (event === 'SIGNED_IN') {"),
    );
    expect(signedOut).toContain('setStepUpForcedFor(null); return; }');
    expect(auth.match(/setStepUpForcedFor\(/g)).toHaveLength(2);
  });
});

describe('5. the whole set: every place the phone reads the level, the factors or the gate', () => {
  /** What marks a file as part of the set. Server refusal codes such as aal2_required are not it. */
  const MARK =
    /getAuthenticatorAssuranceLevel|listFactors|\.mfa\.(?:challenge|verify|enroll|unenroll)\b|\bmfaRequired\b|\bstepUpOwed\w*|\bcodeGateUp\b|\btokenAal\b|\bstepUpForcedFor\b|\bsetStepUpForcedFor\b|\bstepUpNoteHolds\b|\breadStoredStepUp\b|\bsetUpHoldFor\b|\bsetUpHoldDetails\b|\bsetUpHoldIn\b/;

  /** The set, and what each file does with the answer. */
  const KNOWN: Record<string, string> = {
    'app/_layout.tsx':
      'RootGate: shows the code screen (or, for an account whose only second step is a passkey, the notice in its place) and hands the data hooks nobody (section 2)',
    'src/lib/appearance/account.ts':
      'peekSignedInUser: the first-paint appearance read is not made for a session that owes its code',
    'src/lib/appearance/session-bridge.tsx':
      'reports nobody to the appearance controller while the code is owed',
    'src/components/authenticator-set-up-screen.tsx':
      "the set-up screen's words, from the same decision the provider reads (section 7)",
    'src/lib/auth-context.tsx':
      'the gate, the code check, the reconcile wiring and the set-up hold (sections 1, 4 and 7)',
    'src/lib/auth-storage.ts': 'the stored session says whether the code is owed (section 3)',
    'src/lib/membership-read-after-live-401.ts':
      'asks for one membership read after a live account probe, and not while the could-not-check hold is up (reads setUpHoldIn)',
    'src/lib/mfa-level.ts': 'the rule, read from a session (mfa-level.test.ts)',
    'src/lib/mfa-reconcile.ts': "the gate against the server's list (mfa-reconcile.test.ts)",
    'src/lib/onboarding.ts':
      'getTourState and recordTourOutcome: the tour reads and saves its state only for the account the snapshot pull reads for, nothing while the code is owed or the set-up hold is up (onboarding-tour-state.test.ts)',
    'src/components/onboarding/mobile-tour.tsx':
      'reads mfaRequired only to ask readTourStateForOffer again when the code is entered (N69); the decision stays in onboarding.ts, which offers nothing while the code is owed',
    'src/lib/outbox-scope.ts':
      'the send decision holds every row while the code is owed (section 3)',
    'src/lib/session-scope.ts':
      'the live scope carries the answer to both drains and the pull (section 3)',
    'src/lib/set-up-hold.ts':
      "the set-up hold: the server's factor list read this run, else the stored session's copy, for the screen only (section 7)",
    'src/lib/sync.ts': 'the snapshot pull holds, for the code and for the set-up hold (section 3)',
    'src/lib/use-push-notifications.ts':
      'registerThisDevice: writes no push token for a session that owes its code, read right before the write, nor while the set-up hold is up (sections 5, 6 and 7)',
    'src/lib/use-workspace.ts':
      'no warehouse read for a workspace the set-up hold holds the account in (section 7)',
  };

  it('is exactly the listed files', { timeout: 60_000 }, () => {
    const found = [...sourceFiles('app'), ...sourceFiles('src')]
      .filter((rel) => MARK.test(codeOnly(read(rel))))
      .sort();
    expect(found).toEqual(Object.keys(KNOWN).sort());
  });

  it('push registration keeps its own hold: fail closed, read after the last wait before the write', () => {
    const push = code('src/lib/use-push-notifications.ts');
    const helper = functionText('src/lib/use-push-notifications.ts', 'owesAuthenticatorCode');
    expect(helper).toContain('if (error || !data?.currentLevel) return true;');
    expect(helper).toContain("return data.currentLevel === 'aal1' && data.nextLevel === 'aal2';");
    expect(helper).toContain('} catch { return true; }');
    const level = push.indexOf('if (await owesAuthenticatorCode(user.id)) return;');
    expect(level).toBeGreaterThan(-1);
    expect(push.indexOf("rpc('register_push_token'")).toBeGreaterThan(level);
    // The set-up hold read after the code check, before the write.
    const setUp = push.indexOf('if (setUpHoldIn(user.id)) return;');
    expect(setUp).toBeGreaterThan(level);
    expect(push.indexOf("rpc('register_push_token'")).toBeGreaterThan(setUp);
    expect(push.match(/setUpHoldIn\(/g)).toHaveLength(1);
    // One write site, behind that one check: the helper's definition and its one call.
    expect(push.match(/owesAuthenticatorCode\(/g)).toHaveLength(2);
    expect(push.match(/rpc\('register_push_token'/g)).toHaveLength(1);
    // Every caller of the registration goes through it: the hook, and the
    // sign-out the session survived.
    const callers = [...sourceFiles('app'), ...sourceFiles('src')].filter((rel) =>
      /\bregisterThisDevice\(/.test(codeOnly(read(rel))),
    );
    expect(callers.sort()).toEqual(['src/lib/push-unbind.ts', 'src/lib/use-push-notifications.ts']);
  });

  it('the tour state is read only after the same questions the snapshot pull asks', () => {
    // getTourState is readTourStateForOffer with "nothing seen" for a failed
    // read; the questions are asked there. Since N69 an unanswered question is
    // null (offer nothing), not "nothing seen".
    expect(functionText('src/lib/onboarding.ts', 'getTourState')).toContain(
      'return (await readTourStateForOffer()) ?? { completed: {}, dismissed: {} };',
    );
    const tour = functionText('src/lib/onboarding.ts', 'readTourStateForOffer');
    const scope = tour.indexOf('const { userId, stepUpOwed } = await liveOutboxScope();');
    const hold = tour.indexOf('if (!userId || stepUpOwed || setUpHoldIn(userId)) return null;');
    expect(scope).toBeGreaterThan(-1);
    expect(hold).toBeGreaterThan(scope);
    expect(tour.indexOf(".from('user_onboarding')")).toBeGreaterThan(hold);
    expect(tour).toContain(".eq('user_id', userId)");
    // No user read of its own: the account is the stored session's.
    expect(tour).not.toContain('getUser');
  });

  it("the tour's outcome is read and saved only after the same questions", () => {
    const save = functionText('src/lib/onboarding.ts', 'recordTourOutcome');
    const scope = save.indexOf('const { userId, stepUpOwed } = await liveOutboxScope();');
    const hold = save.indexOf('if (!userId || stepUpOwed || setUpHoldIn(userId)) return;');
    expect(scope).toBeGreaterThan(-1);
    expect(hold).toBeGreaterThan(scope);
    expect(save.indexOf(".from('user_onboarding')")).toBeGreaterThan(hold);
    expect(save).toContain(".eq('user_id', userId)");
    expect(save).not.toContain('getUser');
  });

  it('the first-paint appearance read is not made for a session that owes its code', () => {
    const peek = functionText('src/lib/appearance/account.ts', 'peekSignedInUser');
    const level = peek.indexOf(
      "if (aal?.currentLevel === 'aal1' && aal?.nextLevel === 'aal2') return null;",
    );
    expect(level).toBeGreaterThan(-1);
    expect(peek.indexOf('return userId;')).toBeGreaterThan(level);
    expect(peek).toContain('} catch { return null; }');
  });

  it('the only code check the phone makes is the code screen answering through verifyMfa', () => {
    const calls = [...sourceFiles('app'), ...sourceFiles('src')].filter((rel) =>
      /\.mfa\.(?:challenge|verify)\b/.test(codeOnly(read(rel))),
    );
    expect(calls).toEqual(['src/lib/auth-context.tsx']);
    expect(code('src/components/mfa-challenge-screen.tsx')).toContain(
      'const { error: err } = await verifyMfa(value);',
    );
  });
});

describe('6. the server-backed note is read by one rule', () => {
  it('the gate is the session owing its code, or stepUpNoteHolds at the level of that session', () => {
    const gate = functionText('src/lib/mfa-level.ts', 'codeGateUp');
    expect(gate).toContain(
      'if (stepUpOwedFor(session)) return true; return stepUpNoteHolds(forcedFor, session.user?.id, tokenAal(session.access_token)); }',
    );
    const rule = functionText('src/lib/mfa-level.ts', 'stepUpNoteHolds');
    expect(rule).toContain(
      "if (!forcedFor || !userId || forcedFor !== userId) return false; return level !== 'aal2'; }",
    );
  });

  it(
    'every reader of the note outside the reconcile asks that rule, with a level',
    { timeout: 60_000 },
    () => {
      const readers: Record<string, string[]> = {};
      for (const rel of [...sourceFiles('app'), ...sourceFiles('src')]) {
        if (rel === 'src/lib/mfa-reconcile.ts') continue;
        const text = flat(codeOnly(read(rel)));
        // Every mention that is not the name inside an import list.
        const uses = (
          text
            .replace(/import \{[^}]*\} from '[^']*';/g, '')
            .match(/[^;{}]*\bstepUpForcedFor\b[^;]*;/g) ?? []
        ).map((use) => use.trim());
        if (uses.length) readers[rel] = uses;
      }
      expect(readers).toEqual({
        // The provider subscribes to it and hands it to codeGateUp (section 1).
        'src/lib/auth-context.tsx': [
          'const stepUpForced = React.useSyncExternalStore(subscribeStepUpForced, stepUpForcedFor);',
        ],
        // The outbox hold: the stored session's level.
        'src/lib/session-scope.ts': [
          'orgId: ownSavedWorkspace(saved, userId ?? lastSeenUserId), userId, stepUpOwed: stepUpOwed || stepUpNoteHolds(stepUpForcedFor(), userId, level), };',
        ],
        // Push registration: the level it just read.
        'src/lib/use-push-notifications.ts': [
          'if (stepUpNoteHolds(stepUpForcedFor(), userId, data.currentLevel)) return true;',
        ],
      });
    },
  );

  it('the reconcile raises the note in one place, then reads the session again and withdraws it at aal2', () => {
    const reconcile = code('src/lib/mfa-reconcile.ts');
    expect(reconcile).toContain(
      "async function raise(userId: string): Promise<StepUpReconcileOutcome> { setStepUpForcedFor(userId); let now: SessionLike | null = null; try { now = await deps.currentSession(); } catch { now = null; } if (now?.user?.id === userId && tokenAal(now.access_token) === 'aal2') { if (forcedFor === userId) setStepUpForcedFor(null); return 'none'; } return forcedFor === userId ? 'forced' : 'none'; }",
    );
    // Both ways a run ends with the gate held up go through it, and the note
    // is set nowhere else: once, before the second read.
    expect(reconcile.match(/return raise\(userId\);/g)).toHaveLength(2);
    expect(reconcile.match(/(?<!function )setStepUpForcedFor\((?!null\))[^)]*\)/g)).toEqual([
      'setStepUpForcedFor(userId)',
    ]);
    // A run that finds the session at aal2 withdraws the note before anything else.
    const run = reconcile.slice(reconcile.indexOf('async function run('));
    const atAal2 = run.indexOf(
      "if (level === 'aal2') { if (forcedFor === userId) setStepUpForcedFor(null); return 'none'; }",
    );
    expect(atAal2).toBeGreaterThan(-1);
    expect(run.indexOf('deps.refreshSession()')).toBeGreaterThan(atAal2);
    // Whether to refresh is mfa-level.ts's comparison, not a second copy.
    expect(run).toContain(
      "if (reconcileStepUp(session, liveUser) === 'none' && !staleNote) return 'none';",
    );
  });
});

describe('7. the authenticator set-up hold', () => {
  const auth = code(AUTH);
  const gate = functionText(LAYOUT, 'RootGate');

  it('is worked out in render after the code gate, and is null while the code is owed', () => {
    const codeGate = auth.indexOf('const mfaRequired = codeGateUp(session, stepUpForced);');
    const hold = auth.indexOf(
      'const heldBy = React.useSyncExternalStore(subscribeSetUpHold, () => setUpHoldFor(session?.user));',
    );
    expect(codeGate).toBeGreaterThan(-1);
    expect(hold).toBeGreaterThan(codeGate);
    expect(auth).toContain('const setUpHold: SetUpHold = session && !mfaRequired ? heldBy : null;');
    expect(auth.match(/\bsetUpHold(?:: SetUpHold)? = /g)).toHaveLength(1);
    expect(auth).toMatch(/enableBiometric, disableBiometric, setUpHold, \}\}/);
    // No request decides it here either.
    expect(auth).not.toMatch(/setSetUpHold|useState[^;]*setUp/);
  });

  it("the stored session's factor list goes to the decision only, never to the store the queue asks", () => {
    const store = code('src/lib/set-up-inputs.ts');
    expect(store).not.toMatch(/session/i);
    for (const rel of [...sourceFiles('app'), ...sourceFiles('src')]) {
      const text = flat(codeOnly(read(rel)));
      const calls = text.match(/noteServerReadUser\([^;]*;/g) ?? [];
      for (const call of calls) expect(call, rel).not.toMatch(/session/);
    }
  });

  it('RootGate: the set-up screen after the lock, before the navigator, without waiting for `loading`', () => {
    expect(gate).toContain(
      'const { session, loading, locked, mfaRequired, setUpHold } = useAuth();',
    );
    const lock = gate.indexOf(
      'if (!loading && session && locked) { return <BiometricLockScreen />; }',
    );
    const held = gate.indexOf(
      "if (session && setUpHold) { const { AuthenticatorSetUpScreen } = require('@/components/authenticator-set-up-screen') as typeof import('@/components/authenticator-set-up-screen'); return <AuthenticatorSetUpScreen state={setUpHold} />; }",
    );
    expect(lock).toBeGreaterThan(-1);
    expect(held).toBeGreaterThan(lock);
    expect(gate.indexOf('<Stack screenOptions=')).toBeGreaterThan(held);
    expect(gate).not.toContain('!loading && session && setUpHold');
    // Off the launch path: the screen is not imported at the top of the layout.
    expect(read(LAYOUT)).not.toMatch(/^import [^;]*authenticator-set-up-screen/m);
  });

  it('the data hooks are handed nobody while held, and the push hook registers again on release', () => {
    expect(gate).toContain(
      'const dataUser = session && !mfaRequired && !setUpHold ? session.user : null;',
    );
    expect(gate).toContain('usePushNotifications(dataUser);');
    const hook = functionText('src/lib/use-push-notifications.ts', 'usePushNotifications');
    expect(hook).toContain('void registerThisDevice(user, { isCancelled: () => cancelled });');
    expect(hook).toContain('}, [user]);');
  });

  it('push is unbound each time the hold comes up for an account, and tried again at each change while held', () => {
    expect(auth).toContain(
      'const [holdPush] = React.useState(() => createHoldPushUnbinder(() => unbindThisDevice({ timeoutMs: SIGN_OUT_UNBIND_TIMEOUT_MS })), );',
    );
    expect(auth).toContain('const heldUserId = setUpHold ? (session?.user?.id ?? null) : null;');
    expect(auth).toContain(
      'React.useEffect(() => { holdPush.update(heldUserId); if (!heldUserId) return; return subscribeSetUpHold(() => holdPush.retry()); }, [holdPush, heldUserId]);',
    );
  });

  it("the session's user is noted for the hold's callers outside React, before any screen's effects", () => {
    expect(auth).toContain(
      'React.useLayoutEffect(() => { noteHoldSessionUser(session?.user ?? null); }, [session]);',
    );
    expect(auth.match(/noteHoldSessionUser\(/g)).toHaveLength(1);
  });

  it('re-checked every 30 s while nothing answered this run, and while could-not-check is up', () => {
    expect(auth).toContain(
      'const recheckDue = React.useSyncExternalStore(subscribeSetUpHold, () => setUpRecheckDue(session?.user), );',
    );
    expect(auth).toContain('const recheckFor = setUpReadFor && recheckDue ? setUpReadFor : null;');
    expect(auth).toContain(
      'React.useEffect(() => { if (!recheckFor) return; const timer = setInterval(() => { void readSetUpInputsForHold(recheckFor); }, SET_UP_RECHECK_INTERVAL_MS); return () => clearInterval(timer); }, [recheckFor]);',
    );
  });

  it('released with a session, the count drain gets a pass at once', () => {
    expect(auth).toContain(
      'if (setUpHold) { holdWasUp.current = true; return; } if (!holdWasUp.current) return; holdWasUp.current = false; if (holdSessionUserId) void cycleCountSync.forceSync().catch(() => undefined); }, [setUpHold, holdSessionUserId]);',
    );
  });

  it('the workspace load tells the hold its choice before the save, and neither it nor a switch reads warehouses while held', () => {
    const load = functionText('src/lib/use-workspace.ts', 'loadWorkspace');
    const chosen = load.indexOf('const activeOrgId = choice.activeOrgId;');
    const told = load.indexOf('noteHoldWorkspace(userId, activeOrgId);');
    expect(told).toBeGreaterThan(chosen);
    expect(load.indexOf('await saveWorkspace(')).toBeGreaterThan(told);
    expect(load.indexOf('await loadWarehousesBounded(activeOrgId)')).toBeGreaterThan(
      load.indexOf('if (activeOrgId && !setUpHoldIn(userId, activeOrgId)) {'),
    );
    const sw = functionText('src/lib/use-workspace.ts', 'switchActiveOrg');
    expect(sw).toContain(
      'setUpHoldIn(ownerId, orgId) ? { warehouses: [], activeWarehouseId: null, unread: false } : await resolveWarehouses(orgId, ownerId, await loadWarehousesBounded(orgId));',
    );
    // The two warehouse reads are these, and the hold is told in publish before the screens.
    expect(code('src/lib/use-workspace.ts').match(/loadWarehousesBounded\(/g)).toHaveLength(3);
    expect(functionText('src/lib/use-workspace.ts', 'publish')).toContain(
      'noteHoldWorkspace(epochUserId ?? null, cached.activeOrgId); for (const fn of listeners) fn(cached);',
    );
  });

  it('its reads never wait for the sync: sign-in, the foreground, the connection back', () => {
    expect(auth).toContain(
      'const setUpReadFor = session && !mfaRequired ? (session.user?.id ?? null) : null;',
    );
    const effect = auth.slice(
      auth.indexOf('React.useEffect(() => { if (!setUpReadFor) return;'),
      auth.indexOf('}, [setUpReadFor]);'),
    );
    expect(effect).toContain('void readSetUpInputsForHold(setUpReadFor); const appSub');
    expect(effect).toContain("if (state === 'active') void readSetUpInputsForHold(setUpReadFor);");
    expect(effect).toContain(
      'if (!offline && wasOffline !== false) void readSetUpInputsForHold(setUpReadFor);',
    );
    expect(code('src/lib/use-sync.ts')).not.toContain('readSetUpInputsForHold');
  });

  it('an authenticator answer from any route asks for a read and never raises the hold itself', () => {
    const api = code('src/lib/api.ts');
    const probe = api.indexOf(
      'notifyUnauthorized({ status: res.status, reason, userId: auth.userId });',
    );
    expect(probe).toBeGreaterThan(-1);
    const ask = api.indexOf('askForSetUpReadOnRefusal(res.status, details);');
    expect(ask).toBeGreaterThan(probe);
    expect(api.indexOf('throw new ApiError(message, res.status, code, details);')).toBeGreaterThan(
      ask,
    );
    // Screens never touch the queue's refusal marks.
    for (const rel of [...sourceFiles('app'), ...sourceFiles('src/components')]) {
      expect(code(rel), rel).not.toMatch(/noteKeptRefusal|setUpAnswerAfterRefusal/);
    }
  });
});
