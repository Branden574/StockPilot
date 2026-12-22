import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * What the server sends, on which channel, with which key.
 *
 * Per-person channels (`user:<id>:sessions`, `user:<id>:perms`) are PRIVATE:
 * only their owner can receive and only the server (service role key) sends.
 * Until the phone listens on them too, the same message also goes out on the
 * previous channel names with no `reason` and no permission label.
 */

const h = vi.hoisted(() => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: 'https://proj.supabase.test',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'service-key' as string | undefined,
  },
  reportError: vi.fn(async (..._a: unknown[]) => {}),
  members: { rows: [] as Array<{ user_id: string }>, error: null as unknown },
  memberQuery: [] as Array<[string, unknown[]]>,
}));

vi.mock('@/lib/env', () => ({ env: h.env }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.reportError }));
vi.mock('@/server/services/lib/defer', () => ({ keepAlive: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => {
  const chain: Record<string, unknown> = {};
  const record = (name: string) => (...args: unknown[]) => {
    h.memberQuery.push([name, args]);
    return chain;
  };
  for (const m of ['select', 'eq', 'not', 'limit', 'order']) chain[m] = record(m);
  chain.then = (ok: (v: unknown) => unknown) =>
    Promise.resolve({ data: h.members.rows, error: h.members.error }).then(ok);
  return {
    createAdminClient: () => ({
      from: (table: string) => {
        h.memberQuery.push(['from', [table]]);
        return chain;
      },
    }),
  };
});

import {
  broadcastPermissionsChanged,
  broadcastSessionsRevoked,
  SEND_PUBLIC_COPIES,
} from './broadcast';

const USER = '11111111-1111-4111-8111-111111111111';
const ORG = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';

interface Sent {
  url: string;
  headers: Record<string, string>;
  messages: Array<{ topic: string; event: string; payload: Record<string, unknown>; private: boolean }>;
}
let sent: Sent[] = [];
let status = 202;
let failFetch = false;

beforeEach(() => {
  sent = [];
  status = 202;
  failFetch = false;
  h.reportError.mockClear();
  h.memberQuery.length = 0;
  h.members.rows = [];
  h.members.error = null;
  h.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { headers: Record<string, string>; body: string }) => {
      if (failFetch) throw new Error('network down');
      sent.push({
        url,
        headers: init.headers,
        messages: (JSON.parse(init.body) as Sent).messages,
      });
      return new Response('{}', { status });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const priv = () => sent.filter((s) => s.messages.every((m) => m.private));
const pub = () => sent.filter((s) => s.messages.every((m) => !m.private));

describe('broadcastSessionsRevoked', () => {
  it('sends the full payload privately with the service role key, and a copy without the reason on the previous channel with the public key', async () => {
    await broadcastSessionsRevoked(USER, { keepId: null, reason: 'account_disabled' });

    expect(sent).toHaveLength(2);
    const [p] = priv();
    expect(p!.url).toBe('https://proj.supabase.test/realtime/v1/api/broadcast');
    expect(p!.headers.apikey).toBe('service-key');
    expect(p!.headers.Authorization).toBe('Bearer service-key');
    expect(p!.messages).toEqual([
      {
        topic: `user:${USER}:sessions`,
        event: 'revoked',
        payload: { keepId: null, reason: 'account_disabled' },
        private: true,
      },
    ]);

    const [q] = pub();
    expect(q!.headers.apikey).toBe('anon-key');
    expect(q!.headers.Authorization).toBe('Bearer anon-key');
    expect(q!.messages).toEqual([
      { topic: `user:${USER}:sessions`, event: 'revoked', payload: { keepId: null }, private: false },
    ]);
    expect(JSON.stringify(q)).not.toContain('reason');
    expect(JSON.stringify(q)).not.toContain('account_disabled');
  });

  it('a payload naming ended sessions goes out unchanged on both', async () => {
    await broadcastSessionsRevoked(USER, { sessionIds: ['s1', 's2'] });
    expect(priv()[0]!.messages[0]!.payload).toEqual({ sessionIds: ['s1', 's2'] });
    expect(pub()[0]!.messages[0]!.payload).toEqual({ sessionIds: ['s1', 's2'] });
  });

  it('the previous-channel copy is behind one constant', () => {
    expect(SEND_PUBLIC_COPIES).toBe(true);
  });

  it('a non-202 answer is reported once per copy and the call still resolves', async () => {
    status = 502;
    await expect(broadcastSessionsRevoked(USER, { keepId: null })).resolves.toBeUndefined();
    expect(h.reportError).toHaveBeenCalledTimes(2);
    const calls = h.reportError.mock.calls.map((c) => c[1] as { tag: string; level: string; extra: { copy: string; status: number } });
    expect(calls.every((c) => c.tag === 'realtime.sessions-broadcast' && c.level === 'warning')).toBe(true);
    expect(calls.map((c) => c.extra.copy).sort()).toEqual(['private', 'public']);
    expect(calls.every((c) => c.extra.status === 502)).toBe(true);
  });

  it('a thrown send is reported once per copy and the call still resolves', async () => {
    failFetch = true;
    await expect(broadcastSessionsRevoked(USER, { sessionIds: ['s1'] })).resolves.toBeUndefined();
    expect(h.reportError).toHaveBeenCalledTimes(2);
  });

  it('no service role key: the private copy is skipped and reported once, the other copy still goes', async () => {
    h.env.SUPABASE_SERVICE_ROLE_KEY = undefined;
    await expect(broadcastSessionsRevoked(USER, { keepId: null })).resolves.toBeUndefined();
    expect(priv()).toHaveLength(0);
    expect(pub()).toHaveLength(1);
    expect(h.reportError).toHaveBeenCalledTimes(1);
  });
});

describe('broadcastPermissionsChanged', () => {
  it('one member: the full payload on that member\'s private channel, and a reduced copy on the organization channel', async () => {
    await broadcastPermissionsChanged(ORG, { userId: USER, permission: 'orders:manage', granted: true });

    expect(priv()).toHaveLength(1);
    expect(priv()[0]!.headers.apikey).toBe('service-key');
    expect(priv()[0]!.messages).toEqual([
      {
        topic: `user:${USER}:perms`,
        event: 'changed',
        payload: { userId: USER, permission: 'orders:manage', granted: true, organizationId: ORG },
        private: true,
      },
    ]);
    expect(pub()).toHaveLength(1);
    expect(pub()[0]!.headers.apikey).toBe('anon-key');
    expect(pub()[0]!.messages).toEqual([
      { topic: `perms:${ORG}`, event: 'changed', payload: { userId: USER }, private: false },
    ]);
    // A single member needs no member lookup.
    expect(h.memberQuery).toEqual([]);
  });

  it('a role: one private message per accepted member of that role in the organization, in one send', async () => {
    h.members.rows = [{ user_id: USER }, { user_id: OTHER }];
    await broadcastPermissionsChanged(ORG, { role: 'viewer', granted: true });

    expect(h.memberQuery).toContainEqual(['from', ['organization_members']]);
    expect(h.memberQuery).toContainEqual(['eq', ['organization_id', ORG]]);
    expect(h.memberQuery).toContainEqual(['eq', ['role', 'viewer']]);
    expect(h.memberQuery).toContainEqual(['not', ['accepted_at', 'is', null]]);

    expect(priv()).toHaveLength(1);
    expect(priv()[0]!.messages.map((m) => m.topic)).toEqual([`user:${USER}:perms`, `user:${OTHER}:perms`]);
    expect(priv()[0]!.messages[0]!.payload).toEqual({ role: 'viewer', granted: true, organizationId: ORG });
    expect(pub()[0]!.messages).toEqual([
      { topic: `perms:${ORG}`, event: 'changed', payload: { role: 'viewer' }, private: false },
    ]);
  });

  it('a role with no members, or a member list that cannot be read: no private send, the other copy still goes, a failed read is reported', async () => {
    await broadcastPermissionsChanged(ORG, { role: 'viewer' });
    expect(priv()).toHaveLength(0);
    expect(pub()).toHaveLength(1);
    expect(h.reportError).not.toHaveBeenCalled();

    sent = [];
    h.members.error = { message: 'boom' };
    await expect(broadcastPermissionsChanged(ORG, { role: 'viewer' })).resolves.toBeUndefined();
    expect(priv()).toHaveLength(0);
    expect(pub()).toHaveLength(1);
    expect(h.reportError).toHaveBeenCalledTimes(1);
  });

  it('a very large role is sent in batches and capped, and the cap is reported', async () => {
    h.members.rows = Array.from({ length: 1200 }, (_, i) => ({
      user_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    }));
    await broadcastPermissionsChanged(ORG, { role: 'viewer', granted: true });
    const total = priv().reduce((n, s) => n + s.messages.length, 0);
    expect(total).toBe(1000);
    expect(priv().every((s) => s.messages.length <= 100)).toBe(true);
    expect(h.reportError).toHaveBeenCalledTimes(1);
    expect((h.reportError.mock.calls[0]![1] as { tag: string }).tag).toBe('realtime.perms-broadcast');
  });

  it('a non-202 is reported per copy and never rejects; no service role key skips the private copies', async () => {
    status = 500;
    await expect(
      broadcastPermissionsChanged(ORG, { userId: USER, permission: 'a:b', granted: false }),
    ).resolves.toBeUndefined();
    expect(h.reportError).toHaveBeenCalledTimes(2);

    sent = [];
    h.reportError.mockClear();
    status = 202;
    h.env.SUPABASE_SERVICE_ROLE_KEY = undefined;
    await broadcastPermissionsChanged(ORG, { userId: USER });
    expect(priv()).toHaveLength(0);
    expect(pub()).toHaveLength(1);
    expect(h.reportError).toHaveBeenCalledTimes(1);
  });
});
