import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The console's held files actions (part 6, stage 6b). Pinned: a press asks
 * checkPlatformAdmin({ requireStepUp: true }) FIRST, and a refused gate
 * presses nothing; a stale step-up answers details.reason 'aal2_required'
 * (so the page asks for the code in place); a session whose id is not the id
 * Auth verified is refused; the input is strict and the typed word exact
 * (REMOVE, RELEASE); the press is handed the verified pair; the answer is
 * the outcome word and its sentence. Reads ask the console read gate first.
 * Made-up ids only.
 */

const ADMIN = '0a000000-0000-4000-8000-000000000001';
const ID = '0d000000-0000-4000-8000-000000000001';

const h = vi.hoisted(() => ({
  order: [] as string[],
  gate: vi.fn(),
  readGate: vi.fn(),
  release: vi.fn(),
  remove: vi.fn(),
  read: vi.fn(),
  history: vi.fn(),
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
vi.mock('@/server/services/platform/held-uploads', () => ({
  releaseHeldUpload: (...a: unknown[]) => {
    h.order.push('release');
    return h.release(...a);
  },
  removeHeldUpload: (...a: unknown[]) => {
    h.order.push('remove');
    return h.remove(...a);
  },
  readHeldUploads: (...a: unknown[]) => h.read(...a),
  readHeldUploadHistoryView: (...a: unknown[]) => h.history(...a),
}));

import {
  readHeldUploadHistoryAction,
  readHeldUploadsAction,
  releaseHeldUploadAction,
  removeHeldUploadAction,
} from './held-uploads';

const passed = {
  ok: true,
  session: { userId: ADMIN, email: 'profile@example.test' },
  verifiedUserId: ADMIN,
  verifiedEmail: 'operator@example.test',
};

beforeEach(() => {
  h.order = [];
  h.gate.mockResolvedValue(passed);
  h.readGate.mockResolvedValue({ ok: true });
  h.release.mockResolvedValue('released');
  h.remove.mockResolvedValue('removed');
  h.read.mockResolvedValue({ ok: true, view: { counts: null, page: { items: [] }, names: {} } });
  h.history.mockResolvedValue({ ok: false, notFound: true });
});

describe('the presses', () => {
  it('Remove: the step-up gate first, then the press with the verified pair; the outcome and its sentence', async () => {
    const res = await removeHeldUploadAction({ id: ID, confirm: 'REMOVE' });
    expect(h.gate).toHaveBeenCalledWith({ requireStepUp: true });
    expect(h.order).toEqual(['gate', 'remove']);
    expect(h.remove).toHaveBeenCalledWith({ userId: ADMIN, email: 'operator@example.test' }, ID);
    expect(res).toMatchObject({ ok: true, data: { outcome: 'removed' } });
    if (res.ok) expect(res.data.message).toMatch(/^Removed\./);
  });

  it('Release: the same gate, its own word, and its outcome sentence', async () => {
    h.release.mockResolvedValueOnce('still_fails');
    const res = await releaseHeldUploadAction({ id: ID, confirm: 'RELEASE' });
    expect(h.order).toEqual(['gate', 'release']);
    expect(res).toMatchObject({ ok: true, data: { outcome: 'still_fails' } });
    if (res.ok) expect(res.data.message).toMatch(/still fails the checks/);
  });

  it('a stale step-up answers aal2_required, and nothing is pressed', async () => {
    h.gate.mockResolvedValueOnce({ ok: false, reason: 'aal2_required' });
    const res = await removeHeldUploadAction({ id: ID, confirm: 'REMOVE' });
    expect(res).toMatchObject({
      ok: false,
      error: { code: 'forbidden', details: { reason: 'aal2_required' } },
    });
    expect(h.remove).not.toHaveBeenCalled();
  });

  it('a refused gate presses nothing and reads no input', async () => {
    h.gate.mockResolvedValueOnce({ ok: false, reason: 'forbidden' });
    const res = await releaseHeldUploadAction({ id: 'not even a uuid', confirm: '' });
    expect(res).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(h.release).not.toHaveBeenCalled();
  });

  it('a session whose id is not the one Auth verified is refused and reported', async () => {
    h.gate.mockResolvedValueOnce({
      ...passed,
      verifiedUserId: '0a000000-0000-4000-8000-000000000002',
    });
    const res = await removeHeldUploadAction({ id: ID, confirm: 'REMOVE' });
    expect(res).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(h.remove).not.toHaveBeenCalled();
    expect(h.report).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the other word', { id: ID, confirm: 'RELEASE' }, 'remove'],
    ['lower case', { id: ID, confirm: 'remove' }, 'remove'],
    ['a word with a space', { id: ID, confirm: 'REMOVE ' }, 'remove'],
    ['Remove for a release', { id: ID, confirm: 'REMOVE' }, 'release'],
  ] as const)('%s: the word does not match, nothing pressed', async (_what, input, which) => {
    const res =
      which === 'remove'
        ? await removeHeldUploadAction(input)
        : await releaseHeldUploadAction(input);
    expect(res).toMatchObject({
      ok: false,
      error: { code: 'validation_error', message: 'The word you typed does not match.' },
    });
    expect(h.remove).not.toHaveBeenCalled();
    expect(h.release).not.toHaveBeenCalled();
  });

  it.each([
    ['an id that is not a uuid', { id: 'abc', confirm: 'REMOVE' }],
    ['an extra field', { id: ID, confirm: 'REMOVE', path: 'x/y' }],
    ['no word', { id: ID }],
  ])('%s is refused as invalid', async (_what, input) => {
    const res = await removeHeldUploadAction(input as { id: string; confirm: string });
    expect(res).toMatchObject({ ok: false, error: { code: 'validation_error' } });
    expect(h.remove).not.toHaveBeenCalled();
  });
});

describe('the reads', () => {
  it('ask the console read gate first; a refusal reads nothing', async () => {
    h.readGate.mockResolvedValueOnce({ ok: false });
    expect(await readHeldUploadsAction({ state: 'held', cursor: null })).toEqual({ ok: false });
    expect(h.read).not.toHaveBeenCalled();
    expect(h.order).toEqual(['read-gate']);
  });

  it('the first page brings the summary; a next page does not', async () => {
    await readHeldUploadsAction({ state: 'held', cursor: null });
    expect(h.read).toHaveBeenLastCalledWith({ state: 'held', cursor: null, withCounts: true });
    const cursor = `2026-11-28T12:00:00.123456Z|${ID}`;
    await readHeldUploadsAction({ state: 'all', cursor });
    expect(h.read).toHaveBeenLastCalledWith({ state: 'all', cursor, withCounts: false });
  });

  it.each([
    { state: 'purged', cursor: null },
    { state: 'held', cursor: 'not a cursor' },
    { state: 'held', cursor: null, limit: 5000 },
  ])('an input outside the strict shape reads nothing (%o)', async (input) => {
    expect(await readHeldUploadsAction(input)).toEqual({ ok: false });
    expect(h.read).not.toHaveBeenCalled();
  });

  it('a history: the read gate, then a uuid only', async () => {
    expect(await readHeldUploadHistoryAction({ id: 'x' })).toEqual({ ok: false, notFound: false });
    expect(h.history).not.toHaveBeenCalled();
    await readHeldUploadHistoryAction({ id: ID });
    expect(h.history).toHaveBeenCalledWith(ID);
  });
});
