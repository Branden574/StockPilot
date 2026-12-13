import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));

import { reportError } from '@/lib/error-reporter';
import { makeSupabaseStub, servedLikePostgrest } from '@/test/supabase-mock';
import {
  FIXED_NOW,
  FRESH_STATE,
  MINUTE,
  OTHER_MEMBER_ID,
  SESSION_A,
  SESSION_B,
  STARTER_ID,
  connectionRows,
  digestOf,
  stateMadeAgo,
} from '@/test/oauth-state-fixture';
import { verifiedSessionAuth } from '@/test/verified-session-stub';

import {
  OAUTH_STATE_MAX_AGE_MS,
  activateClaimedConnection,
  claimPendingConnection,
  currentSessionBinding,
  findStartedConnection,
  mintOAuthState,
  noteActivationRefused,
  noteStateRefused,
  oauthStateAge,
  oauthStateDigest,
} from './oauth-state';

describe('mintOAuthState', () => {
  it('is 13 digits of the issue time, a dot and 64 hex characters, and differs each time', () => {
    const a = mintOAuthState(FIXED_NOW);
    expect(a).toMatch(/^\d{13}\.[0-9a-f]{64}$/);
    expect(a.slice(0, 13)).toBe(String(FIXED_NOW.getTime()));
    expect(mintOAuthState(FIXED_NOW)).not.toBe(a);
  });
});

describe('oauthStateAge', () => {
  it('is fresh up to 30 minutes, expired after, and expired when dated well into the future', () => {
    expect(OAUTH_STATE_MAX_AGE_MS).toBe(30 * MINUTE);
    expect(oauthStateAge(stateMadeAgo(29 * MINUTE), FIXED_NOW)).toBe('fresh');
    expect(oauthStateAge(stateMadeAgo(31 * MINUTE), FIXED_NOW)).toBe('expired');
    expect(oauthStateAge(stateMadeAgo(-4 * MINUTE), FIXED_NOW)).toBe('fresh');
    expect(oauthStateAge(stateMadeAgo(-6 * MINUTE), FIXED_NOW)).toBe('expired');
  });

  it('calls anything that is not the shape malformed, the old UUID format included', () => {
    expect(oauthStateAge('11111111-1111-4111-8111-111111111111', FIXED_NOW)).toBe('malformed');
    expect(oauthStateAge(`${FRESH_STATE}x`, FIXED_NOW)).toBe('malformed');
    expect(oauthStateAge(FRESH_STATE.toUpperCase(), FIXED_NOW)).toBe('malformed');
    expect(oauthStateAge('', FIXED_NOW)).toBe('malformed');
  });
});

describe('oauthStateDigest', () => {
  const base = { provider: 'quickbooks', userId: STARTER_ID, sessionId: SESSION_A, state: FRESH_STATE } as const;

  it('is v1, the issue time and 64 hex, never contains the state, and is stable', () => {
    const d = oauthStateDigest(base);
    expect(d).toMatch(/^v1:\d{13}:[0-9a-f]{64}$/);
    expect(d).toBe(oauthStateDigest(base));
    expect(d).not.toContain(FRESH_STATE.split('.')[1]);
  });

  it('changes with the provider, the person, the session and the state', () => {
    const d = oauthStateDigest(base);
    expect(oauthStateDigest({ ...base, provider: 'sage_intacct' })).not.toBe(d);
    expect(oauthStateDigest({ ...base, userId: OTHER_MEMBER_ID })).not.toBe(d);
    expect(oauthStateDigest({ ...base, sessionId: SESSION_B })).not.toBe(d);
    expect(oauthStateDigest({ ...base, state: stateMadeAgo(MINUTE) })).not.toBe(d);
    expect(oauthStateDigest({ ...base, state: stateMadeAgo(2 * MINUTE, 'cd'.repeat(32)) })).not.toBe(d);
  });
});

describe('currentSessionBinding', () => {
  function client(session: () => Parameters<typeof verifiedSessionAuth>[0] extends () => infer R ? R : never) {
    return { auth: verifiedSessionAuth(session) } as never;
  }

  it('answers the session id of the verified session of this person', async () => {
    const c = client(() => ({ sub: STARTER_ID, aal: 'aal1', sessionId: SESSION_A }));
    expect(await currentSessionBinding(c, STARTER_ID)).toEqual({ sessionId: SESSION_A });
  });

  it('answers null for no session, another person, or a token with no session id', async () => {
    expect(
      await currentSessionBinding(
        client(() => ({ sub: STARTER_ID, aal: 'aal1', sessionId: SESSION_A, read: 'error' })),
        STARTER_ID,
      ),
    ).toBeNull();
    expect(
      await currentSessionBinding(
        client(() => ({ sub: OTHER_MEMBER_ID, aal: 'aal1', sessionId: SESSION_A })),
        STARTER_ID,
      ),
    ).toBeNull();
    expect(
      await currentSessionBinding(client(() => ({ sub: STARTER_ID, aal: 'aal1' })), STARTER_ID),
    ).toBeNull();
  });
});

describe('findStartedConnection', () => {
  const ROW = { id: 'conn-1', organization_id: 'org-1', provider_id: 'quickbooks', status: 'pending' };

  it('finds the pending row of this provider that holds the digest, and asks for exactly that', async () => {
    const digest = digestOf({ provider: 'quickbooks' });
    const stub = makeSupabaseStub({
      'org_connections.select': servedLikePostgrest([{ ...ROW, oauth_state: digest }]),
    });
    expect(await findStartedConnection(stub.client as never, { provider: 'quickbooks', digest })).toEqual({
      kind: 'found',
      connectionId: 'conn-1',
      organizationId: 'org-1',
    });
  });

  it('finds nothing for another digest, another provider or a row that is no longer pending', async () => {
    const digest = digestOf({ provider: 'quickbooks' });
    for (const [rows, provider, d] of [
      [[{ ...ROW, oauth_state: digest }], 'quickbooks', digestOf({ provider: 'quickbooks', sessionId: SESSION_B })],
      [[{ ...ROW, oauth_state: digest }], 'sage_intacct', digest],
      [[{ ...ROW, status: 'active', oauth_state: digest }], 'quickbooks', digest],
    ] as const) {
      const stub = makeSupabaseStub({ 'org_connections.select': servedLikePostgrest(rows) });
      expect(await findStartedConnection(stub.client as never, { provider, digest: d })).toEqual({ kind: 'none' });
    }
  });

  it('reports a read error as an error', async () => {
    const stub = makeSupabaseStub({
      'org_connections.select': { data: null, error: { message: 'boom' } },
    });
    expect((await findStartedConnection(stub.client as never, { provider: 'quickbooks', digest: 'x' })).kind).toBe('error');
  });
});

describe('claimPendingConnection', () => {
  const digest = digestOf({ provider: 'quickbooks' });
  const pending = { id: 'conn-1', organization_id: 'org-1', provider_id: 'quickbooks', status: 'pending', oauth_state: digest };

  it('clears only the state, filtered by id, provider, pending and the digest', async () => {
    const t = connectionRows([pending]);
    const out = await claimPendingConnection(t.admin as never, { connectionId: 'conn-1', provider: 'quickbooks', digest });
    expect(out).toEqual({ kind: 'claimed' });
    expect(t.writes[0]!.values).toEqual({ oauth_state: null });
    expect(t.writes[0]!.filters).toEqual([
      ['id', 'eq', 'conn-1'],
      ['provider_id', 'eq', 'quickbooks'],
      ['status', 'eq', 'pending'],
      ['oauth_state', 'eq', digest],
    ]);
    expect(t.rows[0]!.oauth_state).toBeNull();
  });

  it('is used once: the second claim changes no row and is not_claimed', async () => {
    const t = connectionRows([pending]);
    const input = { connectionId: 'conn-1', provider: 'quickbooks', digest } as const;
    expect((await claimPendingConnection(t.admin as never, input)).kind).toBe('claimed');
    expect((await claimPendingConnection(t.admin as never, input)).kind).toBe('not_claimed');
  });

  it('reports a write error as an error', async () => {
    const t = connectionRows([pending], { updateError: 'boom' });
    expect(
      (await claimPendingConnection(t.admin as never, { connectionId: 'conn-1', provider: 'quickbooks', digest })).kind,
    ).toBe('error');
  });
});

describe('activateClaimedConnection', () => {
  const claimed = { id: 'conn-1', organization_id: 'org-1', provider_id: 'quickbooks', status: 'pending', oauth_state: null };
  const input = { connectionId: 'conn-1', externalAccountId: '123', secretId: 'secret-1', now: FIXED_NOW };

  it('turns on a pending row whose state was cleared, and sets only what it should', async () => {
    const t = connectionRows([claimed]);
    expect((await activateClaimedConnection(t.admin as never, input)).kind).toBe('activated');
    expect(t.writes[0]!.values).toEqual({
      status: 'active',
      external_account_id: '123',
      secret_id: 'secret-1',
      last_connected_at: FIXED_NOW.toISOString(),
      last_error: null,
    });
    expect(t.writes[0]!.filters).toEqual([
      ['id', 'eq', 'conn-1'],
      ['status', 'eq', 'pending'],
      ['oauth_state', 'is', null],
    ]);
  });

  it('is not_activated when the row was disconnected, or holds a newer state, since the claim', async () => {
    for (const row of [
      { ...claimed, status: 'disconnected' },
      { ...claimed, oauth_state: digestOf({ provider: 'quickbooks', sessionId: SESSION_B }) },
    ]) {
      const t = connectionRows([row]);
      expect((await activateClaimedConnection(t.admin as never, input)).kind).toBe('not_activated');
      expect(t.rows[0]!.status).toBe(row.status);
    }
  });
});

describe('what is reported', () => {
  it('a refusal carries a provider and a reason word only, as a warning', () => {
    noteStateRefused('quickbooks', 'expired');
    noteActivationRefused('sage_intacct');
    const calls = vi.mocked(reportError).mock.calls;
    expect(calls[0]![1]).toEqual({
      tag: 'oauth.callback.state_refused',
      level: 'warning',
      extra: { provider: 'quickbooks', reason: 'expired' },
    });
    expect(calls[1]![1]).toEqual({
      tag: 'oauth.callback.activate_refused',
      level: 'warning',
      extra: { provider: 'sage_intacct' },
    });
  });
});
