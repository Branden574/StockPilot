import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The console's "Make missing thumbnails" (docket B31). Pinned: the press asks
 * checkPlatformAdmin({ requireStepUp: true }) FIRST and a refused gate runs
 * nothing; a stale step-up answers details.reason 'aal2_required' (so the page
 * asks for the code in place); a session whose id is not the id Auth verified
 * is refused; the input is strict (an organization uuid or none, dryRun a
 * boolean, limit 1 to 60, an optional uuid to continue after); the run is
 * handed the verified pair; a refused record is "nothing was done". The count
 * read asks the console read gate first. Made-up ids only.
 */

const ADMIN = '0a000000-0000-4000-8000-000000000001';
const ORG = '0b000000-0000-4000-8000-000000000001';
const ROW = '0c000000-0000-4000-8000-000000000001';

const h = vi.hoisted(() => ({
  order: [] as string[],
  gate: vi.fn(),
  readGate: vi.fn(),
  run: vi.fn(),
  counts: vi.fn(),
  report: vi.fn(async () => undefined),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));
vi.mock('@/lib/auth/platform-admin', () => ({
  checkPlatformAdmin: async (opts: unknown) => {
    h.order.push('gate');
    return h.gate(opts);
  },
  checkPlatformConsoleRead: async () => {
    h.order.push('read-gate');
    return h.readGate();
  },
}));
vi.mock('@/server/services/platform/item-thumbnails-backfill', () => ({
  THUMBNAIL_BATCH_MAX: 60,
  runPlatformThumbnailBatch: (...a: unknown[]) => {
    h.order.push('run');
    return h.run(...a);
  },
  readMissingThumbnailCounts: (...a: unknown[]) => {
    h.order.push('counts');
    return h.counts(...a);
  },
}));

import { makeMissingThumbnailsAction, readMissingThumbnailsAction } from './item-thumbnails';

const passed = {
  ok: true,
  session: { userId: ADMIN, email: 'profile@example.test' },
  verifiedUserId: ADMIN,
  verifiedEmail: 'operator@example.test',
};

const ran = {
  ok: true,
  dryRun: true,
  organizationId: null,
  processed: 2,
  counts: { created: 0, linked: 0, wouldCreate: 2, wouldLink: 0, skipped: 0, failed: 0 },
  remaining: 5,
  remainingAll: 5,
  lastId: ROW,
};

beforeEach(() => {
  h.order = [];
  h.gate.mockReset();
  h.readGate.mockReset();
  h.run.mockReset();
  h.counts.mockReset();
  h.report.mockClear();
  h.gate.mockResolvedValue(passed);
  h.readGate.mockResolvedValue({ ok: true });
  h.run.mockResolvedValue(ran);
  h.counts.mockResolvedValue({ all: 5, organization: null });
});

describe('makeMissingThumbnailsAction: the gate', () => {
  it('asks the platform gate with a fresh step-up, first', async () => {
    await makeMissingThumbnailsAction({ dryRun: true, limit: 40 });
    expect(h.gate).toHaveBeenCalledWith({ requireStepUp: true });
    expect(h.order[0]).toBe('gate');
  });

  it('an account that is not a platform admin is refused, and nothing runs', async () => {
    h.gate.mockResolvedValue({ ok: false, reason: 'forbidden' });
    const res = await makeMissingThumbnailsAction({ dryRun: false, limit: 40 });
    expect(res).toMatchObject({
      ok: false,
      error: { code: 'forbidden', message: 'Not authorized.' },
    });
    expect(res.ok === false && res.error.details?.reason).toBeFalsy();
    expect(h.run).not.toHaveBeenCalled();
  });

  it('a platform admin without a fresh code is asked for it (aal2_required), and nothing runs', async () => {
    h.gate.mockResolvedValue({ ok: false, reason: 'aal2_required' });
    const res = await makeMissingThumbnailsAction({ dryRun: false, limit: 40 });
    expect(res).toMatchObject({
      ok: false,
      error: { code: 'forbidden', details: { reason: 'aal2_required' } },
    });
    expect(h.run).not.toHaveBeenCalled();
  });

  it('a session whose id is not the verified id is refused, and nothing runs', async () => {
    h.gate.mockResolvedValue({ ...passed, verifiedUserId: '0a000000-0000-4000-8000-000000000999' });
    const res = await makeMissingThumbnailsAction({ dryRun: false, limit: 40 });
    expect(res).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(h.run).not.toHaveBeenCalled();
  });

  it('a gate that throws (a redirect, a failed read) is never a pass: nothing runs', async () => {
    h.gate.mockRejectedValue(new Error('auth down'));
    const res = await makeMissingThumbnailsAction({ dryRun: false, limit: 40 }).catch(() => null);
    expect(res === null || res.ok === false).toBe(true);
    expect(h.run).not.toHaveBeenCalled();
  });
});

describe('makeMissingThumbnailsAction: the input', () => {
  it.each([
    ['no dryRun', { limit: 40 }],
    ['dryRun not a boolean', { dryRun: 'yes', limit: 40 }],
    ['limit 0', { dryRun: true, limit: 0 }],
    ['limit 61', { dryRun: true, limit: 61 }],
    ['limit not whole', { dryRun: true, limit: 1.5 }],
    ['organization not a uuid', { dryRun: true, limit: 40, organizationId: 'demo' }],
    ['afterId not a uuid', { dryRun: true, limit: 40, afterId: 'x' }],
    ['an unknown key', { dryRun: true, limit: 40, ids: [ROW] }],
    ['not an object', 'run'],
  ])('%s is refused, and nothing runs', async (_name, input) => {
    const res = await makeMissingThumbnailsAction(input as never);
    expect(res).toMatchObject({ ok: false, error: { code: 'validation_error' } });
    expect(h.run).not.toHaveBeenCalled();
  });

  it('runs one batch with the verified pair, the organization and the dry run as asked', async () => {
    const res = await makeMissingThumbnailsAction({
      organizationId: ORG,
      dryRun: true,
      limit: 60,
      afterId: ROW,
    });
    expect(h.run).toHaveBeenCalledWith({
      actorUserId: ADMIN,
      actorEmail: 'operator@example.test',
      organizationId: ORG,
      dryRun: true,
      limit: 60,
      afterId: ROW,
    });
    expect(res).toEqual({
      ok: true,
      data: expect.objectContaining({ processed: 2, remaining: 5 }),
    });
  });

  it('no organization: every organization (null), from the start', async () => {
    await makeMissingThumbnailsAction({ dryRun: false, limit: 1 });
    expect(h.run).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: null, afterId: null, dryRun: false, limit: 1 }),
    );
  });
});

describe('makeMissingThumbnailsAction: the answers', () => {
  it('a refused record: nothing was done', async () => {
    h.run.mockResolvedValue({ ok: false, code: 'record_refused' });
    const res = await makeMissingThumbnailsAction({ dryRun: false, limit: 40 });
    expect(res).toMatchObject({ ok: false, error: { code: 'internal_error' } });
    expect(res.ok === false && res.error.message).toMatch(/nothing was done/i);
  });

  it('an unreadable list: nothing was done', async () => {
    h.run.mockResolvedValue({ ok: false, code: 'read_failed' });
    const res = await makeMissingThumbnailsAction({ dryRun: false, limit: 40 });
    expect(res.ok === false && res.error.message).toMatch(/nothing was done/i);
  });

  it("a run that throws answers a fixed sentence, never the error's own text, and is reported", async () => {
    h.run.mockRejectedValue(new Error('secret internal detail'));
    const res = await makeMissingThumbnailsAction({ dryRun: false, limit: 40 });
    expect(res.ok).toBe(false);
    expect(JSON.stringify(res)).not.toContain('secret internal detail');
    expect(h.report).toHaveBeenCalled();
  });
});

describe('readMissingThumbnailsAction', () => {
  it('asks the console read gate first, then counts', async () => {
    h.counts.mockResolvedValue({ all: 5, organization: 2 });
    const res = await readMissingThumbnailsAction({ organizationId: ORG });
    expect(h.order).toEqual(['read-gate', 'counts']);
    expect(h.counts).toHaveBeenCalledWith(ORG);
    expect(res).toEqual({ ok: true, data: { all: 5, organization: 2 } });
  });

  it('a refused read gate reads nothing', async () => {
    h.readGate.mockResolvedValue({ ok: false });
    const res = await readMissingThumbnailsAction({ organizationId: null });
    expect(res).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(h.counts).not.toHaveBeenCalled();
  });

  it('a bad organization id reads nothing', async () => {
    const res = await readMissingThumbnailsAction({ organizationId: 'demo' });
    expect(res).toMatchObject({ ok: false, error: { code: 'validation_error' } });
    expect(h.counts).not.toHaveBeenCalled();
  });
});
