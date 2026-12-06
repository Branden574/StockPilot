// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The platform admin's network note: a daily source hash, noted after the
 * response, at most once in 15 minutes for a source, never an address.
 */

type Answer = { data: unknown; error: unknown };

const h = vi.hoisted(() => ({
  headers: new Headers(),
  hash: 'a'.repeat(32) as string | null,
  rpc: vi.fn<(name: string, args: unknown, signal: AbortSignal) => Promise<Answer>>(),
  createAdminClient: vi.fn(),
  reportError: vi.fn(async (_e: unknown, _c: unknown) => undefined),
  after: vi.fn(),
}));

vi.mock('next/headers', () => ({ headers: async () => h.headers }));
vi.mock('next/server', () => ({ after: h.after }));
vi.mock('@/lib/client-ip', () => ({ clientSourceHash: () => h.hash }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.reportError }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: h.createAdminClient }));

import {
  ADMIN_NETWORK_NOTE_EVERY_MS,
  __resetAdminNetworkNoteForTests,
  noteAdminNetworkAfterConsoleGate,
} from './admin-network';

beforeEach(() => {
  __resetAdminNetworkNoteForTests();
  vi.useRealTimers();
  h.hash = 'a'.repeat(32);
  h.rpc.mockReset();
  h.rpc.mockImplementation(async () => ({
    data: { noted: true, refused: null, day: '2026-01-03', first: true },
    error: null,
  }));
  h.createAdminClient.mockReset();
  h.createAdminClient.mockImplementation(() => ({
    rpc: (name: string, args?: unknown) => ({
      abortSignal: (signal: AbortSignal) => h.rpc(name, args, signal),
    }),
  }));
  h.reportError.mockClear();
  h.after.mockReset();
});

async function runAfterWork() {
  for (const [work] of h.after.mock.calls) await (work as () => Promise<void>)();
}

describe('noteAdminNetworkAfterConsoleGate', () => {
  it('notes the daily source hash after the response, never inline', async () => {
    await noteAdminNetworkAfterConsoleGate();
    expect(h.rpc).not.toHaveBeenCalled();
    expect(h.after).toHaveBeenCalledTimes(1);
    await runAfterWork();
    expect(h.rpc).toHaveBeenCalledWith(
      'platform_admin_network_note',
      { p_source_hash: 'a'.repeat(32) },
      expect.any(AbortSignal),
    );
  });

  it('notes a source at most once in 15 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-03T00:00:00.000Z'));
    await noteAdminNetworkAfterConsoleGate();
    await noteAdminNetworkAfterConsoleGate();
    expect(h.after).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date(Date.now() + ADMIN_NETWORK_NOTE_EVERY_MS));
    await noteAdminNetworkAfterConsoleGate();
    expect(h.after).toHaveBeenCalledTimes(2);
  });

  it('another source is noted on its own', async () => {
    await noteAdminNetworkAfterConsoleGate();
    h.hash = 'b'.repeat(32);
    await noteAdminNetworkAfterConsoleGate();
    expect(h.after).toHaveBeenCalledTimes(2);
  });

  it('notes nothing without a source', async () => {
    h.hash = null;
    await noteAdminNetworkAfterConsoleGate();
    expect(h.after).not.toHaveBeenCalled();
  });

  it('a note that failed is tried again on the next page, and reported without the hash', async () => {
    h.rpc.mockImplementation(async () => ({ data: null, error: { code: '55P03' } }));
    await noteAdminNetworkAfterConsoleGate();
    await runAfterWork();
    await noteAdminNetworkAfterConsoleGate();
    expect(h.after).toHaveBeenCalledTimes(2);
    expect(h.reportError).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.reportError.mock.calls)).not.toContain('a'.repeat(32));
  });

  it('never throws, even outside a request', async () => {
    h.after.mockImplementation(() => {
      throw new Error('outside a request scope');
    });
    await expect(noteAdminNetworkAfterConsoleGate()).resolves.toBeUndefined();
  });
});
