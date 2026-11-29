// @vitest-environment node
import {
  AUTO_RESPONSE_KINDS,
  AUTO_RESPONSE_KIND_CAP_DEFAULTS,
  AUTO_RESPONSE_STATE_CAP_DEFAULTS,
} from '@stockpilot/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A production build can load the decision module twice in one web instance
 * (a server action's copy and a route handler's copy). The kept kinds read and
 * the report times live on globalThis, so the second copy reuses what the
 * first one read and does not report again what the first one reported.
 */

const h = vi.hoisted(() => ({
  rpc: vi.fn<(name: string) => Promise<{ data: unknown; error: unknown }>>(),
  reportError: vi.fn(async (_e: unknown, _c: unknown) => undefined),
  after: vi.fn(),
}));

vi.mock('next/server', () => ({ after: h.after }));
vi.mock('@/lib/env', () => ({ env: { CRON_SECRET: 'test-only-cron-secret-0123456789' } }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.reportError }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    rpc: (name: string) => ({ abortSignal: () => h.rpc(name) }),
    auth: {
      admin: { getUserById: async () => ({ data: { user: { factors: [] } }, error: null }) },
    },
  }),
}));
vi.mock('./armed', () => ({ isArmed: () => false }));

const ID = '00000000-0000-4000-8000-000000000001';
const ask = {
  kind: 'hold_invites_after_not_me',
  signalReason: 'sign_in_not_me',
  signalRef: ID,
  targetUserId: ID,
  targetOrgId: ID,
  lifeSeconds: 3_600,
} as const;

function kindsAllRecordOnly() {
  return {
    refused: null,
    generated_at: '2026-01-03T00:00:00.000Z',
    cluster_epoch: '7000000000000000001:1',
    state: {
      all_off: false,
      all_off_at: null,
      all_off_via: null,
      all_off_released_at: null,
      caps: { ...AUTO_RESPONSE_STATE_CAP_DEFAULTS },
      last_sweep_at: null,
    },
    kinds: AUTO_RESPONSE_KINDS.map((kind) => ({
      kind,
      mode: 'record_only',
      mode_changed_at: null,
      mode_changed_by: null,
      mode_change_id: null,
      mode_signature: null,
      mode_epoch: null,
      signed_payload: null,
      review_ref: null,
      record_only_since: '2025-12-01T00:00:00.000Z',
      tripped_at: null,
      tripped_cap: null,
      runaway_at: null,
      caps: { ...AUTO_RESPONSE_KIND_CAP_DEFAULTS[kind] },
    })),
  };
}

type Module = typeof import('./decide');

/** A fresh copy of the module, as a second bundle would evaluate it. */
async function loadCopy(): Promise<Module> {
  vi.resetModules();
  return import('./decide');
}

async function decide(copy: Module): Promise<void> {
  const before = h.after.mock.calls.length;
  copy.scheduleAutoResponseDecision(ask);
  const work = h.after.mock.calls[before]?.[0] as (() => Promise<unknown>) | undefined;
  if (work === undefined) throw new Error('the decision was not handed to after()');
  await work();
}

const readsOfKinds = () =>
  h.rpc.mock.calls.filter(([name]) => name === 'platform_auto_response_kinds_read').length;

beforeEach(() => {
  h.rpc.mockReset();
  h.reportError.mockClear();
  h.after.mockReset();
  h.rpc.mockImplementation(async (name) =>
    name === 'platform_auto_response_kinds_read'
      ? { data: kindsAllRecordOnly(), error: null }
      : { data: null, error: { code: 'PGRST202' } },
  );
});

afterEach(async () => {
  (await import('./decide')).__resetAutoResponseDecideForTests();
});

describe('two copies of the decision module in one instance', () => {
  it("the second copy reuses the first copy's kinds read", async () => {
    const first = await loadCopy();
    const second = await loadCopy();
    expect(second).not.toBe(first);
    await decide(first);
    expect(readsOfKinds()).toBe(1);
    await decide(second);
    expect(readsOfKinds()).toBe(1);
  });

  it('a report made by one copy is not repeated by the other inside the interval', async () => {
    const first = await loadCopy();
    const second = await loadCopy();
    h.after.mockImplementation(() => {
      throw new Error('after() was called outside a request scope');
    });
    first.scheduleAutoResponseDecision(ask);
    second.scheduleAutoResponseDecision(ask);
    expect(h.reportError).toHaveBeenCalledTimes(1);
  });

  it('the reset clears the state every copy shares', async () => {
    const first = await loadCopy();
    const second = await loadCopy();
    await decide(first);
    second.__resetAutoResponseDecideForTests();
    await decide(first);
    expect(readsOfKinds()).toBe(2);
  });
});
