import { describe, expect, it } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

import { SessionsService } from './sessions';

const SESSION_ID = '11111111-1111-4111-8111-111111111111';

const owed = { code: '42501', hint: 'aal2_required', message: 'Enter your authenticator code to continue.' };
const plain = { code: '42501', hint: null, message: 'permission denied for function revoke_my_session' };

function svcWith(name: string, error: unknown) {
  const stub = makeSupabaseStub({ [`rpc:${name}`]: { data: null, error } as never });
  return new SessionsService(makeServiceContext(stub.client));
}

describe('SessionsService: the authenticator-code refusal', () => {
  it('revoke answers the step-up refusal', async () => {
    await expect(svcWith('revoke_my_session', owed).revoke(SESSION_ID)).rejects.toMatchObject({
      code: 'forbidden',
      details: { reason: 'aal2_required' },
    });
  });

  it('revokeOthers answers the step-up refusal', async () => {
    await expect(svcWith('revoke_my_other_sessions', owed).revokeOthers(SESSION_ID)).rejects.toMatchObject({
      code: 'forbidden',
      details: { reason: 'aal2_required' },
    });
  });

  it('a 42501 without the hint stays an internal error (revoke, revokeOthers)', async () => {
    await expect(svcWith('revoke_my_session', plain).revoke(SESSION_ID)).rejects.toMatchObject({
      code: 'internal_error',
      internalDetail: plain.message,
    });
    await expect(svcWith('revoke_my_other_sessions', plain).revokeOthers(SESSION_ID)).rejects.toMatchObject({
      code: 'internal_error',
      internalDetail: plain.message,
    });
  });
});
