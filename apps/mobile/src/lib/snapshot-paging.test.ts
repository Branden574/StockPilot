import { describe, expect, it } from 'vitest';

import {
  ITEMS_PAGE_LIMIT,
  pageOneCursor,
  parseProgress,
  PROGRESS_MAX_AGE_MS,
  progressUsable,
  readLaterPage,
  serializeProgress,
  snapshotPath,
  type PullProgress,
} from './snapshot-paging';

const A = '00000000-0000-4000-8000-000000000010';
const B = '00000000-0000-4000-8000-000000000020';

const rec = (over: Partial<PullProgress> = {}): PullProgress => ({
  v: 1,
  t0: '2026-12-15T10:00:00.000Z',
  stamp: 1_800_000_000_000,
  afterId: A,
  userId: 'u1',
  orgId: 'org-1',
  generation: 2,
  epoch: 3,
  startedAt: 1_800_000_000_000,
  mode: 'full',
  since: null,
  sweepBundles: true,
  stored: 10,
  ...over,
});

describe('snapshotPath', () => {
  it('asks for pages on a full pull and a delta', () => {
    expect(ITEMS_PAGE_LIMIT).toBe(2000);
    expect(snapshotPath(null, null)).toBe('/api/v1/mobile/snapshot?itemsLimit=2000');
    expect(snapshotPath('2026-12-15T09:00:00.000Z', null)).toBe(
      '/api/v1/mobile/snapshot?since=2026-12-15T09%3A00%3A00.000Z&itemsLimit=2000',
    );
  });
  it('names the cursor of a later page, and keeps since', () => {
    expect(snapshotPath(null, A)).toBe(`/api/v1/mobile/snapshot?itemsLimit=2000&itemsAfter=${A}`);
    expect(snapshotPath('2026-12-15T09:00:00.000Z', A)).toBe(
      `/api/v1/mobile/snapshot?since=2026-12-15T09%3A00%3A00.000Z&itemsLimit=2000&itemsAfter=${A}`,
    );
  });
});

describe('the progress record', () => {
  it('round-trips', () => {
    expect(parseProgress(serializeProgress(rec()))).toEqual(rec());
    const d = rec({ mode: 'delta', since: '2026-12-15T09:00:00.000Z' });
    expect(parseProgress(serializeProgress(d))).toEqual(d);
  });
  it.each([
    ['empty', ''],
    ['null', null],
    ['not json', '{'],
    ['an array', '[]'],
    ['another version', JSON.stringify({ ...rec(), v: 2 })],
    ['no afterId', JSON.stringify({ ...rec(), afterId: '' })],
    ['a delta with no since', JSON.stringify(rec({ mode: 'delta', since: null }))],
    ['a full pull with a since', JSON.stringify(rec({ mode: 'full', since: 'x' }))],
    ['a negative count', JSON.stringify({ ...rec(), stored: -1 })],
    ['a bad mode', JSON.stringify({ ...rec(), mode: 'both' })],
  ])('reads %s as none', (_n, raw) => {
    expect(parseProgress(raw)).toBeNull();
  });
});

describe('progressUsable', () => {
  const scope = (over = {}) => ({
    userId: 'u1',
    orgId: 'org-1',
    generation: 2,
    epoch: 3,
    now: 1_800_000_000_000 + 1000,
    ...over,
  });
  it('is this account, workspace, generation and epoch, and young', () => {
    expect(progressUsable(rec(), scope())).toBe(true);
  });
  it.each([
    ['user', { userId: 'u2' }],
    ['workspace', { orgId: 'org-2' }],
    ['no workspace', { orgId: null }],
    ['generation', { generation: 3 }],
    ['epoch', { epoch: 4 }],
    ['age: 60 minutes', { now: 1_800_000_000_000 + PROGRESS_MAX_AGE_MS }],
    ['age: a clock that went back', { now: 1_800_000_000_000 - 1 }],
  ])('is not when the %s differs', (_n, over) => {
    expect(progressUsable(rec(), scope(over))).toBe(false);
  });
  it('is when it is a second short of 60 minutes', () => {
    expect(progressUsable(rec(), scope({ now: 1_800_000_000_000 + PROGRESS_MAX_AGE_MS - 1 }))).toBe(
      true,
    );
  });
});

describe('pageOneCursor', () => {
  it('no cursor is a complete answer', () => {
    expect(pageOneCursor({})).toEqual({ kind: 'complete' });
    expect(pageOneCursor({ itemsNextCursor: null })).toEqual({ kind: 'complete' });
  });
  it('an id is more pages', () => {
    expect(pageOneCursor({ itemsNextCursor: A })).toEqual({ kind: 'more', cursor: A });
  });
  it.each([[''], [7], [{}], [true]])('%j cannot be read', (c) => {
    expect(pageOneCursor({ itemsNextCursor: c })).toEqual({ kind: 'invalid' });
  });
});

describe('readLaterPage', () => {
  const item = (id: string) => ({ id });
  it('a page of items after the cursor, with or without more', () => {
    expect(readLaterPage({ items: [item(B)] }, A)).toEqual({ kind: 'page', next: null });
    expect(readLaterPage({ items: [item(B)], itemsNextCursor: B }, A)).toEqual({
      kind: 'page',
      next: B,
    });
    expect(readLaterPage({ items: [] }, A)).toEqual({ kind: 'page', next: null });
  });
  it.each([
    ['warehouses', { warehouses: [], items: [item(B)] }],
    ['items not a list', { items: {} }],
    ['no items', {}],
    ['a first item at the cursor', { items: [item(A)] }],
    ['a first item before the cursor', { items: [item('00000000-0000-4000-8000-000000000001')] }],
    ['an item with no id', { items: [{}] }],
    ['a cursor that does not move on', { items: [item(B)], itemsNextCursor: A }],
    ['an unreadable cursor', { items: [item(B)], itemsNextCursor: 5 }],
    ['an empty cursor', { items: [item(B)], itemsNextCursor: '' }],
  ])('%s is not a later page', (_n, answer) => {
    expect(readLaterPage(answer as never, A)).toEqual({ kind: 'not-a-page' });
  });
});
