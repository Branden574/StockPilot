import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import { decideSetUpHold } from './set-up-hold';
import {
  beginSetUpRead,
  forgetSetUpInputs,
  recordMembershipInputs,
  resetSetUpInputsForTests,
  setUpInputsView,
  workspaceAccessIn,
} from './set-up-inputs';

/**
 * A SESSION TAKEN AWAY forgets what a deliberate sign-out forgets (review of
 * docket B170): the membership answers, the removed state and the
 * authenticator inputs held this run. Before, only the deliberate sign-out
 * and the eviction forgot them, so an account signed out by the server (a
 * refused refresh, a revoked session) that signed back in on the same phone
 * still read the answer taken under the ended session: a workspace it had
 * been removed from stayed "removed" with no read under the new session.
 */

const authContext = readFileSync(path.resolve(__dirname, 'auth-context.tsx'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

const listed = (orgId: string) => ({
  organizationId: orgId,
  role: 'staff',
  organization: { name: orgId, mfa_policy: 'optional' },
});

describe('an involuntary sign-out forgets the membership answer and the removed state', () => {
  beforeEach(() => {
    resetSetUpInputsForTests();
  });

  it('auth-context forgets them on the involuntary end, beside the latch, as the deliberate sign-out does', () => {
    expect(authContext).toMatch(
      /const involuntary = isInvoluntarySessionEnd\(event, Boolean\(s\?\.user\)\);\s*if \(involuntary\) markSessionEnded\(\);\s*if \(involuntary\) void removeOrderCachesAtRest\(AsyncStorage\);\s*if \(involuntary\) void forgetSetUpInputs\(\);/,
    );
    // The deliberate sign-out still forgets them before its keys go.
    expect(authContext).toMatch(/await forgetSetUpInputs\(\);\s*forgetPoliciesState\(\);/);
  });

  it('the same account signing back in starts from "could not check", not from the old answer', async () => {
    // u1 was removed from org-a under the session that then ended.
    recordMembershipInputs('u1', [listed('org-b')], beginSetUpRead());
    expect(workspaceAccessIn('u1', 'org-a')).toBe('removed');

    await forgetSetUpInputs(); // what the involuntary sign-out now calls

    // Signed back in, nothing read yet under the new session.
    expect(workspaceAccessIn('u1', 'org-a')).toBe('unknown');
    const view = setUpInputsView('u1', 'org-a');
    expect(view).toMatchObject({
      inputs: null,
      membershipsFrom: null,
      lastRead: null,
      access: 'unknown',
    });
    expect(
      decideSetUpHold({
        inputs: view.inputs,
        membershipsFrom: view.membershipsFrom,
        access: view.access,
        hasVerified: false,
      }),
    ).toBeNull();
  });
});
