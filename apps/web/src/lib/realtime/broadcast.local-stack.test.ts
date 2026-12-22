// @vitest-environment node
import { randomUUID } from 'node:crypto';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * LOCAL-STACK PROOF (opt-in) that the per-person channels are private and that
 * the server's sends reach exactly who they should, through the real
 * broadcast.ts against a real Realtime and the two read rules of migration 0570.
 *
 * Run (local scratch stack only, with the two rules of 0570 applied; the keys
 * are the stack's own and are read from the environment, never written down):
 *   RTWEB_STACK_URL=http://127.0.0.1:PORT RTWEB_STACK_ANON_KEY=... \
 *   RTWEB_STACK_SERVICE_KEY=... npx vitest run src/lib/realtime/broadcast.local-stack.test.ts
 * Skipped otherwise. Synthetic data only (*.test addresses, random ids).
 */

const URL_ = process.env.RTWEB_STACK_URL ?? '';
const ANON = process.env.RTWEB_STACK_ANON_KEY ?? '';
const SERVICE = process.env.RTWEB_STACK_SERVICE_KEY ?? '';
const ENABLED = /^http:\/\/127\.0\.0\.1:\d+$/.test(URL_) && !!ANON && !!SERVICE;

const h = vi.hoisted(() => ({ members: [] as Array<{ user_id: string }> }));
vi.mock('@/lib/env', () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: process.env.RTWEB_STACK_URL ?? '',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.RTWEB_STACK_ANON_KEY ?? '',
    SUPABASE_SERVICE_ROLE_KEY: process.env.RTWEB_STACK_SERVICE_KEY ?? '',
  },
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/server/services/lib/defer', () => ({ keepAlive: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => {
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'not', 'limit']) chain[m] = () => chain;
  chain.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: h.members, error: null }).then(ok);
  return { createAdminClient: () => ({ from: () => chain }) };
});

import { broadcastPermissionsChanged, broadcastSessionsRevoked } from './broadcast';

const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const WAIT_MS = 4000;

interface Joined {
  got: Array<Record<string, unknown>>;
  status: string;
  error?: string;
}

async function join(
  client: SupabaseClient,
  topic: string,
  event: string,
  isPrivate: boolean | undefined,
): Promise<Joined> {
  const out: Joined = { got: [], status: 'TIMEOUT' };
  const ch = client.channel(topic, isPrivate === undefined ? undefined : { config: { private: isPrivate } });
  ch.on('broadcast', { event }, (m) => out.got.push(m.payload as Record<string, unknown>));
  await new Promise<void>((resolve) => {
    const to = setTimeout(resolve, 8000);
    ch.subscribe((status, err) => {
      out.status = status;
      out.error = err ? String(err.message ?? err) : undefined;
      clearTimeout(to);
      resolve();
    });
  });
  return out;
}

describe.skipIf(!ENABLED)('private per-person channels on a local Realtime', () => {
  const admin = ENABLED ? createClient(URL_, SERVICE, opts) : (null as never);
  const orgId = randomUUID();
  const clients: SupabaseClient[] = [];
  let a: { id: string; client: SupabaseClient };
  let b: { id: string; client: SupabaseClient };

  async function member(tag: string) {
    const email = `rtweb-${tag}-${Date.now()}@example.test`;
    const password = 'Lab-Pass-1234';
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error) throw error;
    const client = createClient(URL_, ANON, opts);
    clients.push(client);
    const signed = await client.auth.signInWithPassword({ email, password });
    if (signed.error) throw signed.error;
    await client.realtime.setAuth(signed.data.session!.access_token);
    return { id: data.user!.id, client };
  }

  beforeAll(async () => {
    a = await member('a');
    b = await member('b');
    h.members = [{ user_id: a.id }, { user_id: b.id }];
  }, 60000);

  // A client keeps one channel object per name: leave the earlier test's joins.
  beforeEach(async () => {
    for (const c of clients) await c.removeAllChannels();
  });

  afterAll(async () => {
    for (const c of clients) await c.removeAllChannels();
    for (const u of [a, b]) if (u) await admin.auth.admin.deleteUser(u.id);
  });

  it('the member\'s own client joins its private channels and receives the server\'s messages; the earlier-name copy reaches a client that listens the old way, without the reason', async () => {
    const ownSessions = await join(a.client, `user:${a.id}:sessions`, 'revoked', true);
    const ownPerms = await join(a.client, `user:${a.id}:perms`, 'changed', true);
    expect(ownSessions.status).toBe('SUBSCRIBED');
    expect(ownPerms.status).toBe('SUBSCRIBED');

    const oldClient = createClient(URL_, ANON, opts);
    clients.push(oldClient);
    const oldSessions = await join(oldClient, `user:${a.id}:sessions`, 'revoked', undefined);
    const oldPerms = await join(oldClient, `perms:${orgId}`, 'changed', undefined);
    expect(oldSessions.status).toBe('SUBSCRIBED');
    expect(oldPerms.status).toBe('SUBSCRIBED');

    await broadcastSessionsRevoked(a.id, { keepId: null, reason: 'account_disabled' });
    await broadcastPermissionsChanged(orgId, { userId: a.id, permission: 'orders:manage', granted: true });
    await sleep(WAIT_MS);

    expect(ownSessions.got).toEqual([{ keepId: null, reason: 'account_disabled' }]);
    expect(ownPerms.got).toEqual([
      { userId: a.id, permission: 'orders:manage', granted: true, organizationId: orgId },
    ]);
    expect(oldSessions.got).toEqual([{ keepId: null }]);
    expect(oldPerms.got).toEqual([{ userId: a.id }]);
  }, 60000);

  it('another member\'s client and a signed-out client are refused a person\'s private channel', async () => {
    const other = await join(b.client, `user:${a.id}:sessions`, 'revoked', true);
    expect(other.status).toBe('CHANNEL_ERROR');
    expect(other.error ?? '').toMatch(/Unauthorized/);
    const otherPerms = await join(b.client, `user:${a.id}:perms`, 'changed', true);
    expect(otherPerms.status).toBe('CHANNEL_ERROR');

    const signedOut = createClient(URL_, ANON, opts);
    clients.push(signedOut);
    const anon = await join(signedOut, `user:${a.id}:sessions`, 'revoked', true);
    expect(anon.status).toBe('CHANNEL_ERROR');
    const anonPerms = await join(signedOut, `user:${a.id}:perms`, 'changed', true);
    expect(anonPerms.status).toBe('CHANNEL_ERROR');
  }, 60000);

  it('a role-wide change reaches each member on their own channel only', async () => {
    const aOwn = await join(a.client, `user:${a.id}:perms`, 'changed', true);
    const bOwn = await join(b.client, `user:${b.id}:perms`, 'changed', true);
    expect(aOwn.status).toBe('SUBSCRIBED');
    expect(bOwn.status).toBe('SUBSCRIBED');

    await broadcastPermissionsChanged(orgId, { role: 'viewer', granted: true });
    await sleep(WAIT_MS);

    expect(aOwn.got).toEqual([{ role: 'viewer', granted: true, organizationId: orgId }]);
    expect(bOwn.got).toEqual([{ role: 'viewer', granted: true, organizationId: orgId }]);
  }, 60000);

  it('a send with the public key on a private name is not seen by the private subscriber', async () => {
    const own = await join(a.client, `user:${a.id}:sessions`, 'revoked', true);
    expect(own.status).toBe('SUBSCRIBED');
    const res = await fetch(`${URL_}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: { apikey: ANON, Authorization: `Bearer ${ANON}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [{ topic: `user:${a.id}:sessions`, event: 'revoked', payload: { keepId: null }, private: false }],
      }),
    });
    expect(res.status).toBe(202);
    await sleep(5000);
    expect(own.got).toEqual([]);
  }, 60000);
});
