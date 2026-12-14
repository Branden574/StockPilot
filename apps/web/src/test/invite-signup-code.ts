import { signInviteSignupChallenge } from '@/lib/auth/invite-signup-code';

/**
 * The key a test mocks as env.SUPABASE_SERVICE_ROLE_KEY when it runs the real
 * invite sign-up code check, and a code with its challenge signed under it
 * for one invite and address. A test computes the code with the pure module;
 * the action's check is never weakened for a test.
 */
export const INVITE_CODE_TEST_SIGNER = 'example-service-key-for-tests';

export function inviteCodeFor(inviteId: string, email: string): { code: string; challenge: string } {
  const signed = signInviteSignupChallenge(INVITE_CODE_TEST_SIGNER, {
    inviteId,
    email,
    code: '123456',
    now: new Date(),
  });
  if (!signed) throw new Error('the test code could not be signed');
  return { code: '123456', challenge: signed.challenge };
}
