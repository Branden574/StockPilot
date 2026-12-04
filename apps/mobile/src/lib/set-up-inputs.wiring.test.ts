import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * The queued-work hold for authenticator set-up, WIRED. The rule and the
 * drains are executed in set-up-inputs.test.ts, outbox-scope.test.ts,
 * drain-failure.test.ts, sync.drain.test.ts and cycle-count-sync.drain.test.ts;
 * this pins where the inputs come from and that both drains use them.
 */

const read = (rel: string) => readFileSync(path.resolve(__dirname, rel), 'utf8');
/** Code only (comments dropped), one space per run of whitespace. */
const code = (rel: string) =>
  read(rel)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s+/g, ' ');

describe('the inputs: policy and role from the membership read, factors from every server read of the user', () => {
  it('set-up-inputs.ts is a leaf: core and the monotonic clock only, so the drains import nothing native through it', () => {
    const importsOf = (rel: string) =>
      [...read(rel).matchAll(/^import [\s\S]*? from '([^']+)';/gm)].map((m) => m[1]);
    expect(importsOf('set-up-inputs.ts')).toEqual(['@stockpilot/core', './monotonic-clock']);
    expect(importsOf('monotonic-clock.ts')).toEqual([]);
  });

  it('the workspace load reads each workspace policy in the same select and hands the rows over', () => {
    const load = code('use-workspace.ts');
    const fn = load.slice(
      load.indexOf('export async function loadOrgs('),
      load.indexOf('async function loadWarehouses('),
    );
    expect(fn).toContain(
      ".select('role, organization_id, organizations:organization_id (name, mfa_policy)')",
    );
    const started = fn.indexOf('const readSeq = beginSetUpRead();');
    const request = fn.indexOf('await supabase');
    const handed = fn.indexOf('recordMembershipInputs( userId,');
    expect(started).toBeGreaterThan(-1);
    expect(request).toBeGreaterThan(started);
    // Only after the error return: a failed read hands over nothing.
    expect(handed).toBeGreaterThan(fn.indexOf('return null;'));
    expect(fn).toContain(
      'organization: r.organizations, })), readSeq, { signInId: sent.sessionId, startedAt }, );',
    );
    // Only under the user's own token (review of docket B170): a session of
    // this user's with an unexpired token before the read, the read sent with
    // it, and the same session still signed in after it; anything else
    // records no answer.
    const before = fn.indexOf(
      'const sent = await readSessionForMembership(userId); if (!sent) { noteMembershipReadFailed(userId, readSeq, false); return null; }',
    );
    expect(before).toBeGreaterThan(started);
    expect(request).toBeGreaterThan(before);
    expect(fn).toContain(".setHeader('Authorization', `Bearer ${sent.accessToken}`)");
    const after = fn.indexOf(
      'if ((await signedInSessionId(userId)) !== sent.sessionId) { noteMembershipReadFailed(userId, readSeq, false); return null; }',
    );
    expect(after).toBeGreaterThan(request);
    expect(handed).toBeGreaterThan(after);
    // No workspace at all: could not check until the account check has run.
    expect(
      fn.indexOf('if (!membershipAnswerStands(userId)) { requestAccountCheck(); return null; }'),
    ).toBeGreaterThan(handed);
  });

  it('every user read from the server reaches the store through the code gate reconcile', () => {
    const reconcile = code('mfa-reconcile.ts');
    expect(reconcile).toContain("import { noteServerReadUser } from './set-up-inputs';");
    expect(reconcile).toContain(
      'return (liveUser) => { noteServerReadUser(liveUser); running ??= run(liveUser)',
    );
  });

  it('the app connects the store at start: saved inputs and the bounded read', () => {
    expect(code('use-sync.ts')).toContain(
      "import { connectSetUpInputs } from './set-up-inputs-source';",
    );
    expect(code('use-sync.ts')).toMatch(
      /import type \{ User \} from '@supabase\/supabase-js'; connectSetUpInputs\(\);/,
    );
    const source = code('set-up-inputs-source.ts');
    expect(source).toContain(
      'registerSetUpInputsSource({ storage: AsyncStorage, read: readSetUpInputsNow });',
    );
    expect(source).toContain(
      'supabase.auth.getUser().then(handOverLiveUser), PROBE_TIMEOUT_MS, null,',
    );
    expect(source).toContain(
      'await withTimeout(loadOrgs(user.id), MEMBERSHIP_READ_TIMEOUT_MS, null);',
    );
  });
});

describe('both drains: the hold, the check after a kept 403, and the read that releases a held row', () => {
  it.each([
    [
      'sync.ts',
      'action',
      'markFailed(action.id, msg, refused)',
      'await markRejected(action.id, parked); forgetRowRefusal(action.idempotencyKey); rejected += 1;',
    ],
    [
      'cycle-count-sync.ts',
      'row',
      'outboxBumpFailure(row.id, msg, answeredWithRefusal(e))',
      'anyRejected = true; await outboxReject(row.id, parked); forgetRowRefusal(row.idempotencyKey);',
    ],
  ])('%s', (file, rowName, keep, park) => {
    const src = code(file);
    // A row of a workspace the membership answer no longer lists (docket
    // B170 N7) is never sent: parked with its true sentence, or left as it is.
    expect(src).toContain(
      `const decision = outboxSendDecision(${rowName}, await liveOutboxScope()); if (!decision.send) { if (decision.reason === 'set-up-owed') requestSetUpInputsRead(); if (decision.reason === 'workspace-removed') { if (!decision.park) { if (removalRecheckDue(decision.userId, decision.orgId)) requestSetUpInputsRead(); continue; } const parked = removedWorkspaceParkedMessage(${rowName}, decision.userId); if (parked !== null) { ${park} } } continue; }`,
    );
    expect(src).toContain(
      `classifyDrainFailure(e, { accountDisabled: getAccountDisabled(), setUp: setUpAnswerAfterRefusal(decision.userId, decision.orgId, ${rowName}.idempotencyKey), });`,
    );
    const kept = src.indexOf(
      `if (keptForSetUpCheck(e)) { noteKeptRefusal(decision.userId, decision.orgId, ${rowName}.idempotencyKey); }`,
    );
    expect(kept).toBeGreaterThan(-1);
    expect(src.indexOf(keep, kept)).toBeGreaterThan(kept);
  });

  it('sync.ts sends a kept row again only once its backoff has passed, and a waiting adjustment holds its scope', () => {
    const src = code('sync.ts');
    const decided = src.indexOf(
      'const decision = outboxSendDecision(action, await liveOutboxScope());',
    );
    const waits = src.indexOf(
      'if ( keptRefusalNoted(decision.userId, decision.orgId, action.idempotencyKey) && !keptRowDue(action.attempts, action.lastAttemptAt, Date.now()) ) { if (action.kind === ADJUST_STOCK_KIND) heldScopes.add(scopeOf(decision)); continue; }',
    );
    expect(decided).toBeGreaterThan(-1);
    expect(waits).toBeGreaterThan(decided);
    expect(src.indexOf('await markSending(action.id', waits)).toBeGreaterThan(waits);
  });

  it('the adjustment verdict carries the same answer, and a kept one holds its scope', () => {
    const src = code('sync.ts');
    expect(src).toContain(
      'handedOff: handedOffAt !== null, setUp: setUpAnswerAfterRefusal(decision.userId, decision.orgId, action.idempotencyKey), });',
    );
    expect(src).toContain(
      "} else if (verdict === 'held-for-set-up') { noteKeptRefusal(decision.userId, decision.orgId, action.idempotencyKey); heldScopes.add(scopeOf(decision)); await markFailed(action.id, msg, refused); failed += 1; }",
    );
  });

  it('the count drain settles nothing it holds', () => {
    expect(code('cycle-count-sync.ts')).toContain(
      'for (const stale of canSettleOutbox(staleScope) ? superseded : []) { if (heldForSetUp(stale, staleScope)) continue;',
    );
  });
});

describe('the sign-out and the eviction forget the inputs beside the wipe of the account keys', () => {
  it.each(['auth-context.tsx', 'use-account-gate.ts'])('%s', (file) => {
    const src = code(file);
    expect(src).toContain("import { forgetSetUpInputs } from './set-up-inputs';");
    const step = src.slice(src.indexOf('clearAccountStorage: async () => {'));
    const forget = step.indexOf('await forgetSetUpInputs();');
    const wipe = step.indexOf(
      'const keys = accountScopedStorageKeys(await AsyncStorage.getAllKeys()); if (keys.length > 0) await AsyncStorage.multiRemove(keys);',
    );
    expect(forget).toBeGreaterThan(-1);
    expect(wipe).toBeGreaterThan(forget);
    // auth-context.tsx forgets them at an involuntary sign-out too (the
    // SIGNED_OUT branch), as the deliberate one does.
    const involuntary = src.match(/if \(involuntary\) void forgetSetUpInputs\(\);/g) ?? [];
    expect(involuntary).toHaveLength(file === 'auth-context.tsx' ? 1 : 0);
    expect(src.match(/forgetSetUpInputs\(\)/g)).toHaveLength(1 + involuntary.length);
  });

  it('every key the store writes is under the account-scoped prefix and names its account', () => {
    const store = code('set-up-inputs.ts');
    expect(store).toContain(
      "export const SET_UP_INPUTS_STORAGE_PREFIX = 'workspace.setUpInputs.';",
    );
    expect(store).toContain(
      'export function setUpInputsStorageKey(userId: string): string { return `${SET_UP_INPUTS_STORAGE_PREFIX}${userId}`; }',
    );
    expect(store.match(/\.setItem\(/g)).toHaveLength(1);
    expect(store).toContain('.setItem(setUpInputsStorageKey(userId),');
  });
});
