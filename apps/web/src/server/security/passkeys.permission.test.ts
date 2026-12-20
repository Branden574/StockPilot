import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SoftAuthenticator } from '@/test/fixtures/soft-authenticator';
import { world } from '@/test/passkey-world';

/**
 * Security invariant: the server's permission for a confirmation
 * (server/security/factor-confirm-permission.ts) is written only for a
 * bridge factor this request enrolled, only after the register challenge was
 * taken, the device answer verified, the gate read again and the passkey
 * record written (a first passkey), or after the passkey answer, the gate and
 * the raise record (Finish setup), and just before the factor is answered;
 * what is left of it goes after the answer. It is never written where an
 * existing, already confirmed factor is answered (the passkey sign-in and the
 * password reset). A permission that cannot be written is a failed answer,
 * which each site undoes as it undoes any failed answer: nothing is left half
 * made. The world's gate (knobs.permissionGate) confirms an unconfirmed
 * factor only while a live permission names it and its account.
 */

vi.mock('@/lib/env', async () => ({ env: (await import('@/test/passkey-world')).world.env }));
vi.mock('@/lib/supabase/admin', async () => {
  const { world: w } = await import('@/test/passkey-world');
  return { createAdminClient: () => w.admin };
});
vi.mock('@/lib/supabase/server', async () => {
  const { world: w } = await import('@/test/passkey-world');
  return { createClient: async () => w.cookieClient };
});
vi.mock('next/headers', async () => {
  const { world: w } = await import('@/test/passkey-world');
  return { cookies: async () => w.cookieStore, headers: async () => w.requestHeaders };
});
vi.mock('@/lib/auth/account-status', async () => {
  const { world: w } = await import('@/test/passkey-world');
  return { loadAccountStatus: vi.fn(async () => w.accountStatus) };
});
vi.mock('@/lib/rate-limit', async () => {
  const { world: w } = await import('@/test/passkey-world');
  return { checkRateLimit: vi.fn(async () => ({ allowed: w.limiterAllows })) };
});
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/server/services/auth-audit', () => ({
  emitAuthAudit: vi.fn(async () => true),
  resolveDefaultOrgAndRole: vi.fn(async () => ({ organizationId: null, role: null })),
}));
vi.mock('@/server/services/lib/defer', () => ({
  defer: (fn: () => Promise<unknown>) => void fn(),
  keepAlive: () => undefined,
}));
vi.mock('./events', () => ({ recordSecurityEvent: vi.fn(async () => undefined) }));
vi.mock('./passkey-emails', () => ({
  sendPasskeyAddedEmail: vi.fn(async () => undefined),
  sendPasskeyRemovedEmail: vi.fn(),
}));
vi.mock('@/server/services/sessions', () => ({
  listMySessionIds: vi.fn(async () => []),
  broadcastEndedSessions: vi.fn(async () => undefined),
}));
vi.mock('@/lib/supabase/access-token-client', () => ({
  createAccessTokenClient: () => ({ rpc: vi.fn(async () => ({ data: null, error: null })) }),
}));
vi.mock('@/lib/auth/mfa-code-attempts', () => ({ checkMfaCode: vi.fn() }));
vi.mock('@/lib/auth/verify-password', () => ({
  verifyPasswordSideChannel: vi.fn(async () => ({ ok: true })),
}));
vi.mock('@/lib/auth/platform-admin', () => ({ isPlatformAdmin: () => false }));

const { checkRateLimit } = await import('@/lib/rate-limit');
const { emitAuthAudit } = await import('@/server/services/auth-audit');
const pk = await import('./passkeys');

/** A dull value under a neutral name (secret-shaped-fixtures guard). */
const ACCOUNT_VALUE = 'sample-account-value-not-real';

type Start = Awaited<ReturnType<typeof pk.startSecondStep>>;
function optionsOf(start: Start) {
  if (!start.ok || start.start.kind !== 'options')
    throw new Error(`no options: ${JSON.stringify(start)}`);
  return {
    challengeId: start.start.challengeId,
    options: start.start.optionsJSON as { challenge: string; rpId?: string },
  };
}

async function startAdd() {
  const start = await pk.startAddPasskey({ proof: { kind: 'password', password: ACCOUNT_VALUE } });
  if (!start.ok) throw new Error(`start add refused: ${start.reason}`);
  return start;
}
async function addFirstPasskey(soft: SoftAuthenticator) {
  const start = await startAdd();
  return pk.finishAddPasskey({
    challengeId: start.challengeId,
    response: soft.create(start.optionsJSON as never),
    name: 'Work laptop',
  });
}

const permissionOps = () => world.calls.timeline.filter((e) => e.startsWith('permission:'));
const at = (entry: string, from = 0) => world.calls.timeline.indexOf(entry, from);
const lastAt = (entry: string) => world.calls.timeline.lastIndexOf(entry);
const VERIFY = 'auth:POST /factors/:id/verify';

beforeEach(() => {
  world.reset();
  delete process.env.VERCEL;
  delete process.env.VERCEL_ENV;
  vi.stubGlobal('fetch', world.fetch);
  vi.clearAllMocks();
  vi.mocked(emitAuthAudit).mockImplementation(async (event: { event?: string }) => {
    world.calls.timeline.push(`audit:${event.event}`);
    return true;
  });
  vi.mocked(checkRateLimit).mockImplementation(
    async () => ({ allowed: world.limiterAllows }) as Awaited<ReturnType<typeof checkRateLimit>>,
  );
  world.knobs.permissionGate = true;
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a first passkey (finishAddPasskey)', () => {
  it('writes the permission after the challenge, the gate, the record and the raise, and before the answer; removes it after', async () => {
    const userId = world.addAccount('first@example.test');
    world.signIn(userId, 'aal1');
    const start = await startAdd();
    world.calls.timeline.length = 0;
    const added = await pk.finishAddPasskey({
      challengeId: start.challengeId,
      response: new SoftAuthenticator().create(start.optionsJSON as never),
      name: 'Work laptop',
    });
    expect(added).toMatchObject({ ok: true, firstPasskey: true });

    const insert = at('permission:insert');
    expect(insert).toBeGreaterThan(-1);
    expect(insert).toBeGreaterThan(at('rpc:take_passkey_challenge'));
    expect(insert).toBeGreaterThan(lastAt('rpc:passkey_add_allowed'));
    expect(insert).toBeGreaterThan(at('rpc:passkey_register'));
    expect(insert).toBeGreaterThan(at('audit:passkey.bridge_raise'));
    expect(insert).toBeLessThan(at(VERIFY));
    expect(lastAt('permission:delete')).toBeGreaterThan(at(VERIFY));
    expect(permissionOps().filter((e) => e === 'permission:insert')).toHaveLength(1);
    // The gate spent it and nothing is left over.
    expect(world.permissions).toEqual([]);
    const bridge = world.bridges.get(userId)!;
    expect(world.factors.find((f) => f.id === bridge.factor_id)?.status).toBe('verified');
  });

  it('names the factor this request enrolled and the account, living 90 seconds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const userId = world.addAccount('named@example.test');
      world.signIn(userId, 'aal1');
      const start = await startAdd();
      const rows: Array<{ factor_id: string; user_id: string; expires_at: string }> = [];
      const original = world.admin.from;
      world.admin.from = ((table: string) => {
        const t = original(table) as { insert?: (r: never) => Promise<unknown> };
        if (table === 'factor_confirm_permissions' && t.insert) {
          const insert = t.insert.bind(t);
          t.insert = async (row: never) => {
            rows.push(row);
            return insert(row);
          };
        }
        return t;
      }) as typeof world.admin.from;
      const now = Date.now();
      try {
        await pk.finishAddPasskey({
          challengeId: start.challengeId,
          response: new SoftAuthenticator().create(start.optionsJSON as never),
          name: 'Work laptop',
        });
      } finally {
        world.admin.from = original;
      }
      expect(rows).toHaveLength(1);
      const bridge = world.bridges.get(userId)!;
      expect(rows[0]).toEqual({
        factor_id: bridge.factor_id,
        user_id: userId,
        expires_at: new Date(now + 90_000).toISOString(),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes nothing when the register challenge is not taken', async () => {
    const userId = world.addAccount('nochallenge@example.test');
    world.signIn(userId, 'aal1');
    const start = await startAdd();
    const response = new SoftAuthenticator().create(start.optionsJSON as never);
    const r = await pk.finishAddPasskey({
      challengeId: crypto.randomUUID(),
      response,
      name: 'Work laptop',
    });
    expect(r.ok).toBe(false);
    expect(permissionOps()).toEqual([]);
  });

  it('writes nothing when the device answer is refused', async () => {
    const userId = world.addAccount('device@example.test');
    world.signIn(userId, 'aal1');
    const start = await startAdd();
    const r = await pk.finishAddPasskey({
      challengeId: start.challengeId,
      response: new SoftAuthenticator().create(start.optionsJSON as never, { uv: false }),
      name: 'Work laptop',
    });
    expect(r.ok).toBe(false);
    expect(permissionOps()).toEqual([]);
  });

  it('writes nothing when the gate is closed on the second read', async () => {
    const userId = world.addAccount('gate@example.test');
    world.signIn(userId, 'aal1');
    const start = await startAdd();
    world.addAllowed = 'organization_off';
    const r = await pk.finishAddPasskey({
      challengeId: start.challengeId,
      response: new SoftAuthenticator().create(start.optionsJSON as never),
      name: 'Work laptop',
    });
    expect(r.ok).toBe(false);
    expect(permissionOps()).toEqual([]);
  });

  it('writes nothing when the passkey record is not written', async () => {
    const userId = world.addAccount('record@example.test');
    world.signIn(userId, 'aal1');
    const start = await startAdd();
    world.knobs.failFns = ['passkey_register'];
    const r = await pk.finishAddPasskey({
      challengeId: start.challengeId,
      response: new SoftAuthenticator().create(start.optionsJSON as never),
      name: 'Work laptop',
    });
    expect(r.ok).toBe(false);
    expect(permissionOps()).toEqual([]);
  });

  it('a permission that cannot be written is a failed answer: the answer is not asked for and the add is undone', async () => {
    const userId = world.addAccount('failed@example.test');
    world.signIn(userId, 'aal1');
    world.knobs.permissionInsertError = '23505';
    const added = await addFirstPasskey(new SoftAuthenticator());
    expect(added).toMatchObject({
      ok: false,
      message: pk.PASSKEY_WORDS.addNotFinished,
      reason: 'permission_not_written',
    });
    expect(world.calls.timeline).not.toContain(VERIFY);
    expect(world.passkeys[0]!.removed_reason).toBe('setup_failed');
    expect(world.bridges.has(userId)).toBe(false);
    expect(world.factors.filter((f) => f.user_id === userId)).toEqual([]);
    expect(world.permissions).toEqual([]);
  });

  it('goes on to the answer when the table is not there', async () => {
    const userId = world.addAccount('absent@example.test');
    world.signIn(userId, 'aal1');
    world.knobs.permissionInsertError = 'PGRST205';
    world.knobs.permissionGate = false;
    const added = await addFirstPasskey(new SoftAuthenticator());
    expect(added).toMatchObject({ ok: true, firstPasskey: true });
    expect(world.calls.timeline).toContain(VERIFY);
  });

  it('removes what is left of the permission when the answer fails', async () => {
    const userId = world.addAccount('refused@example.test');
    world.signIn(userId, 'aal1');
    world.knobs.verifyError = 'mfa_verification_failed';
    const added = await addFirstPasskey(new SoftAuthenticator());
    expect(added.ok).toBe(false);
    expect(permissionOps().filter((e) => e === 'permission:insert')).toHaveLength(1);
    expect(lastAt('permission:delete')).toBeGreaterThan(lastAt(VERIFY));
    expect(world.permissions).toEqual([]);
  });
});

describe('Finish setup (finishPasskeySetup)', () => {
  async function unfinished() {
    const userId = world.addAccount('finish@example.test');
    world.signIn(userId, 'aal1');
    const soft = new SoftAuthenticator();
    const added = await addFirstPasskey(soft);
    if (!added.ok) throw new Error('add refused');
    const old = world.bridges.get(userId)!;
    world.bridges.delete(userId);
    world.factors = world.factors.filter((f) => f.id !== old.factor_id);
    world.signIn(userId, 'aal2');
    return { userId, soft };
  }

  it('writes the permission after the passkey answer, the gate and the raise record, and before the answer', async () => {
    const { userId, soft } = await unfinished();
    const { challengeId, options } = optionsOf(await pk.startFinishSetup());
    world.calls.timeline.length = 0;
    expect(await pk.finishPasskeySetup({ challengeId, response: soft.get(options) })).toEqual({
      ok: true,
    });
    const insert = at('permission:insert');
    expect(insert).toBeGreaterThan(at('rpc:take_passkey_challenge'));
    expect(insert).toBeGreaterThan(at('audit:passkey.bridge_raise'));
    expect(insert).toBeLessThan(at(VERIFY));
    expect(lastAt('permission:delete')).toBeGreaterThan(at(VERIFY));
    expect(insert).toBeLessThan(at('rpc:passkey_replace_bridge'));
    expect(world.permissions).toEqual([]);
    const now = world.bridges.get(userId)!;
    expect(world.factors.find((f) => f.id === now.factor_id)?.status).toBe('verified');
  });

  it('writes nothing when the passkey answer is refused', async () => {
    const { soft } = await unfinished();
    const { options } = optionsOf(await pk.startFinishSetup());
    world.calls.timeline.length = 0;
    const r = await pk.finishPasskeySetup({
      challengeId: crypto.randomUUID(),
      response: soft.get(options),
    });
    expect(r.ok).toBe(false);
    expect(permissionOps()).toEqual([]);
  });

  it('a permission that cannot be written is a failed answer: the new factor is deleted, nothing is recorded', async () => {
    const { userId, soft } = await unfinished();
    const { challengeId, options } = optionsOf(await pk.startFinishSetup());
    world.knobs.permissionInsertError = '23505';
    world.calls.timeline.length = 0;
    const r = await pk.finishPasskeySetup({ challengeId, response: soft.get(options) });
    expect(r).toMatchObject({ ok: false, reason: 'permission_not_written' });
    expect(world.calls.timeline).not.toContain(VERIFY);
    expect(world.calls.timeline).not.toContain('rpc:passkey_replace_bridge');
    expect(world.calls.deleteFactor).toHaveLength(1);
    expect(world.bridges.has(userId)).toBe(false);
    expect(world.factors.filter((f) => f.user_id === userId)).toEqual([]);
  });
});

describe('where a factor that is already confirmed is answered', () => {
  it('the passkey sign-in step writes no permission', async () => {
    const userId = world.addAccount('signin@example.test');
    world.signIn(userId, 'aal1');
    const soft = new SoftAuthenticator();
    const added = await addFirstPasskey(soft);
    if (!added.ok) throw new Error('add refused');
    world.signIn(userId, 'aal1');
    world.calls.timeline.length = 0;
    const { challengeId, options } = optionsOf(await pk.startSecondStep());
    expect(await pk.completeSecondStep({ challengeId, response: soft.get(options) })).toEqual({
      ok: true,
    });
    expect(world.calls.timeline).toContain(VERIFY);
    expect(permissionOps()).toEqual([]);
  });

  it('the password reset answer writes no permission', async () => {
    const userId = world.addAccount('reset@example.test');
    world.signIn(userId, 'aal1');
    const soft = new SoftAuthenticator();
    const added = await addFirstPasskey(soft);
    if (!added.ok) throw new Error('add refused');
    world.openResetLink(userId);
    world.calls.timeline.length = 0;
    const { challengeId, options } = optionsOf(await pk.startResetPasskey());
    const r = await pk.answerResetPasskey(
      world.cookieClient as never,
      userId,
      { challengeId, response: soft.get(options) },
      false,
    );
    expect(r).toMatchObject({ ok: true });
    expect(world.calls.timeline).toContain(VERIFY);
    expect(permissionOps()).toEqual([]);
  });
});
