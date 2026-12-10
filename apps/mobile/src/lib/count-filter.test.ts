import { describe, expect, it } from 'vitest';

import { COUNT_FILTER_THRESHOLD_COPY, COUNT_START_MANAGER_ONLY_COPY } from '@stockpilot/core';

import { REQUEST_TIMED_OUT_COPY } from './connection-copy';
import {
  COUNT_FILTER_CHOOSE_WAREHOUSE_COPY,
  COUNT_FILTER_FIX_QUANTITY_COPY,
  COUNT_FILTER_LOADING_COPY,
  COUNT_FILTER_NEEDS_CONNECTION_COPY,
  COUNT_FILTER_PHONE_AAL2_COPY,
  COUNT_FILTER_PHONE_MFA_COPY,
  COUNT_FILTER_PREVIEW_FAILED_COPY,
  COUNT_FILTER_SESSION_COPY,
  COUNT_FILTER_UNCONFIRMED_COPY,
  appendCountFilterRows,
  countFilterCanStart,
  countFilterFooterText,
  countFilterOnHandText,
  countFilterPlan,
  countFilterPreviewPath,
  countFilterPreviewView,
  countFilterStartBody,
  countFilterStartFailure,
  countFilterStartKey,
  countFilterStartSignature,
  countFilterThresholdAlert,
  describeCountFilterPreviewError,
  filterStartNotice,
  initialCountFilterDraft,
  preselectCountWarehouse,
  rememberFilterStartNotice,
  takeFilterStartNotice,
  type CountFilterDraft,
  type CountFilterPreviewStored,
} from './count-filter';

const W1 = '11111111-1111-4111-8111-111111111111';
const W2 = '22222222-2222-4222-8222-222222222222';
const ORG = '33333333-3333-4333-8333-333333333333';
const ME = '44444444-4444-4444-8444-444444444444';
const SAM = '55555555-5555-4555-8555-555555555555';
const OTHER = '66666666-6666-4666-8666-666666666666';
const COUNT = '77777777-7777-4777-8777-777777777777';

function draft(over: Partial<CountFilterDraft> = {}): CountFilterDraft {
  return { ...initialCountFilterDraft(W1), ...over };
}

function apiError(message: string, status: number, code?: string, details?: unknown) {
  const e = new Error(message) as Error & { status: number; code?: string; details?: unknown };
  e.name = 'ApiError';
  e.status = status;
  e.code = code;
  e.details = details;
  return e;
}

describe('the draft a filtered count starts from', () => {
  it('starts with Items and books, Less than 10 (the editable example), and the given warehouse', () => {
    expect(initialCountFilterDraft(W1)).toEqual({
      warehouseId: W1,
      types: 'both',
      quantity: 'below',
      belowText: '10',
    });
    expect(initialCountFilterDraft(null).warehouseId).toBeNull();
  });

  it("preselects the drawer's active warehouse, or the only one, never a warehouse not in the list", () => {
    const list = [
      { id: W1, name: 'Warehouse A' },
      { id: W2, name: 'Warehouse B' },
    ];
    expect(preselectCountWarehouse(W2, list)).toBe(W2);
    expect(preselectCountWarehouse(null, list)).toBeNull();
    expect(preselectCountWarehouse('gone', list)).toBeNull();
    expect(preselectCountWarehouse(null, list.slice(0, 1))).toBe(W1);
    expect(preselectCountWarehouse(null, [])).toBeNull();
  });
});

describe('what the preview asks for', () => {
  const ctx = { booksOffered: true, offline: false };

  it('asks nothing until a warehouse is chosen', () => {
    expect(countFilterPlan(draft({ warehouseId: null }), ctx)).toEqual({ kind: 'no-warehouse' });
  });

  it('asks nothing while the quantity is not a whole number from 1 to 1,000,000', () => {
    for (const belowText of ['', 'abc', '0', '1000001', '9.5', '1e3', '1,000', '-1']) {
      expect(countFilterPlan(draft({ belowText }), ctx), belowText).toEqual({ kind: 'invalid' });
    }
    // Any quantity needs no number at all.
    expect(countFilterPlan(draft({ quantity: 'any', belowText: 'abc' }), ctx).kind).toBe('request');
  });

  it('asks nothing offline', () => {
    expect(countFilterPlan(draft(), { ...ctx, offline: true })).toEqual({ kind: 'offline' });
  });

  it('asks for the chosen warehouse, types and threshold, keyed by them', () => {
    const plan = countFilterPlan(draft({ types: 'books', belowText: ' 5 ' }), ctx);
    expect(plan).toEqual({
      kind: 'request',
      key: `${W1}|books|5`,
      filter: { warehouseId: W1, types: 'books', below: 5 },
    });
    const any = countFilterPlan(draft({ quantity: 'any' }), ctx);
    expect(any).toMatchObject({ key: `${W1}|both|any`, filter: { below: null } });
  });

  it('with books turned off, counts items only whatever the draft says', () => {
    const plan = countFilterPlan(draft({ types: 'books' }), { ...ctx, booksOffered: false });
    expect(plan).toMatchObject({ filter: { types: 'items' } });
  });

  it('builds the preview path with each value encoded, and no offset on page 1', () => {
    expect(countFilterPreviewPath({ warehouseId: W1, types: 'both', below: 10 }, 0)).toBe(
      `/api/v1/cycle-counts/filter-preview?warehouseId=${W1}&types=both&below=10`,
    );
    expect(countFilterPreviewPath({ warehouseId: W1, types: 'items', below: null }, 25)).toBe(
      `/api/v1/cycle-counts/filter-preview?warehouseId=${W1}&types=items&offset=25`,
    );
    expect(countFilterPreviewPath({ warehouseId: 'a b&c', types: 'books', below: null }, 0)).toBe(
      '/api/v1/cycle-counts/filter-preview?warehouseId=a%20b%26c&types=books',
    );
  });

  it('says the threshold sentence under the field only when Less than holds something wrong', () => {
    expect(countFilterThresholdAlert(draft({ belowText: 'abc' }))).toBe(COUNT_FILTER_THRESHOLD_COPY);
    expect(countFilterThresholdAlert(draft({ belowText: '10' }))).toBeNull();
    expect(countFilterThresholdAlert(draft({ quantity: 'any', belowText: 'abc' }))).toBeNull();
  });
});

describe('what the preview shows: each state distinct', () => {
  const ctx = { warehouseName: 'Warehouse A', booksOffered: true };
  const plan = countFilterPlan(draft(), { booksOffered: true, offline: false });
  const key = plan.kind === 'request' ? plan.key : '';
  const row = (i: number) => ({
    id: `id-${i}`,
    name: `Record ${i}`,
    sku: `SKU-${i}`,
    itemType: i % 2 ? 'book' : 'product',
    quantityOnHand: i,
    location: i === 1 ? 'A-01' : null,
  });
  const ready = (total: number, rows: number, maxOffset = 100_000): CountFilterPreviewStored => ({
    key,
    kind: 'ready',
    answer: { total, books: 7, items: total - 7, maxOffset },
    rows: Array.from({ length: rows }, (_, i) => row(i)),
    loadingMore: false,
    moreError: null,
  });

  it('no warehouse, an invalid quantity and offline each say their own sentence, with no request', () => {
    expect(countFilterPreviewView({ kind: 'no-warehouse' }, null, ctx)).toEqual({
      kind: 'notice',
      text: COUNT_FILTER_CHOOSE_WAREHOUSE_COPY,
    });
    expect(countFilterPreviewView({ kind: 'invalid' }, null, ctx)).toEqual({
      kind: 'notice',
      text: COUNT_FILTER_FIX_QUANTITY_COPY,
    });
    expect(countFilterPreviewView({ kind: 'offline' }, null, ctx)).toEqual({
      kind: 'notice',
      text: COUNT_FILTER_NEEDS_CONNECTION_COPY,
    });
    expect(COUNT_FILTER_CHOOSE_WAREHOUSE_COPY).toBe('Choose a warehouse to see what will be counted.');
    expect(COUNT_FILTER_FIX_QUANTITY_COPY).toBe('Fix the quantity above to see what will be counted.');
    expect(COUNT_FILTER_NEEDS_CONNECTION_COPY).toBe('Starting a count needs a connection.');
  });

  it('loading while nothing has answered for THESE filters (an answer for other filters is never shown)', () => {
    expect(countFilterPreviewView(plan, null, ctx)).toEqual({ kind: 'loading', text: COUNT_FILTER_LOADING_COPY });
    expect(countFilterPreviewView(plan, { key, kind: 'loading' }, ctx).kind).toBe('loading');
    expect(countFilterPreviewView(plan, { ...ready(3, 3), key: 'other' }, ctx).kind).toBe('loading');
    expect(COUNT_FILTER_LOADING_COPY).toBe('Finding matching records…');
  });

  it('a failure keeps its kind: a step-up owed has no Try again, a failed read has one', () => {
    expect(
      countFilterPreviewView(plan, { key, kind: 'failed', error: { kind: 'failed', text: 'x y' } }, ctx),
    ).toEqual({ kind: 'failed', text: 'x y' });
    expect(
      countFilterPreviewView(plan, { key, kind: 'failed', error: { kind: 'step-up', text: 'a b' } }, ctx),
    ).toEqual({ kind: 'step-up', text: 'a b' });
  });

  it('zero names the warehouse and the filters applied', () => {
    const v = countFilterPreviewView(plan, ready(0, 0), ctx);
    expect(v).toEqual({
      kind: 'zero',
      title: 'Nothing to count',
      text: 'No records in Warehouse A match Items and books · Under 10 units. Change the filters above, or choose another warehouse.',
    });
  });

  it('results: the headline, the rows, Show more while rows remain', () => {
    const v = countFilterPreviewView(plan, ready(18, 18), ctx);
    expect(v).toMatchObject({
      kind: 'results',
      key,
      total: 18,
      headline: '18 records to count · 7 books and 11 items.',
      more: 'none',
      footnote:
        'Quantities can change before you start. The count uses the quantities at the moment you select Start count.',
    });
    expect(countFilterPreviewView(plan, ready(48, 25), ctx)).toMatchObject({ more: 'more' });
  });

  it('results: the headline names no types with books off', () => {
    const v = countFilterPreviewView(plan, ready(11, 11), { ...ctx, booksOffered: false });
    expect(v).toMatchObject({ headline: '11 records to count.' });
  });

  it('stops paging past the furthest offset and says every record will still be counted', () => {
    const v = countFilterPreviewView(plan, ready(250_000, 26, 25), ctx);
    expect(v).toMatchObject({
      more: 'stop',
      stopText: 'The preview stops here. All 250,000 records will still be counted.',
    });
    // Exactly at the furthest offset the next page is still asked for.
    expect(countFilterPreviewView(plan, ready(250_000, 25, 25), ctx)).toMatchObject({ more: 'more' });
  });

  it('the on-hand figure keeps fractions and groups thousands', () => {
    expect(countFilterOnHandText(4)).toBe('On hand 4');
    expect(countFilterOnHandText(9.5)).toBe('On hand 9.5');
    expect(countFilterOnHandText(12000)).toBe('On hand 12,000');
  });

  it('Show more appends a page without repeating a row', () => {
    const a = [row(1), row(2)];
    expect(appendCountFilterRows(a, [row(2), row(3)]).map((r) => r.id)).toEqual(['id-1', 'id-2', 'id-3']);
  });
});

describe('why a preview failed, in words', () => {
  it('a step-up owed says what to do on the phone (no in-place step-up)', () => {
    expect(
      describeCountFilterPreviewError(apiError('x', 403, 'forbidden', { reason: 'aal2_required' })),
    ).toEqual({ kind: 'step-up', text: COUNT_FILTER_PHONE_AAL2_COPY });
    expect(
      describeCountFilterPreviewError(apiError('x', 403, 'forbidden', { reason: 'mfa_required' })),
    ).toEqual({ kind: 'step-up', text: COUNT_FILTER_PHONE_MFA_COPY });
  });

  it("the server's own sentence for a refusal, the busy answer and the rate limit", () => {
    for (const [msg, status] of [
      ['You cannot count that warehouse.', 403],
      ['Enter a whole number from 1 to 1,000,000.', 400],
      ['The preview took too long to load. Wait a moment, then try again.', 503],
      ['Too many previews in a short time. Wait a moment, then try again.', 429],
    ] as const) {
      expect(describeCountFilterPreviewError(apiError(msg, status))).toEqual({ kind: 'failed', text: msg });
    }
  });

  // A session that owes its code is answered 401 on the Bearer path (the phone raises its code screen);
  // coming back, the card must not blame the connection (review of #1032, finding 4).
  it('a 401 says the session needs signing in again or the code, with Try again', () => {
    expect(describeCountFilterPreviewError(apiError('unauthenticated', 401))).toEqual({
      kind: 'failed',
      text: COUNT_FILTER_SESSION_COPY,
    });
    expect(COUNT_FILTER_SESSION_COPY).toBe(
      'This session needs you to sign in again or enter your authenticator code. Then try again.',
    );
  });

  it('a lone code, a 500, no answer at all: the one plain sentence; a timeout says so', () => {
    expect(describeCountFilterPreviewError(apiError('not_found', 404))).toEqual({
      kind: 'failed',
      text: COUNT_FILTER_PREVIEW_FAILED_COPY,
    });
    expect(describeCountFilterPreviewError(apiError('Internal error here', 500)).text).toBe(
      COUNT_FILTER_PREVIEW_FAILED_COPY,
    );
    expect(describeCountFilterPreviewError(new TypeError('Network request failed')).text).toBe(
      COUNT_FILTER_PREVIEW_FAILED_COPY,
    );
    expect(describeCountFilterPreviewError(new Error(REQUEST_TIMED_OUT_COPY)).text).toBe(
      REQUEST_TIMED_OUT_COPY,
    );
    expect(COUNT_FILTER_PREVIEW_FAILED_COPY).toBe(
      'Could not load the preview. Check your connection and try again.',
    );
  });
});

describe('Start count in filter mode', () => {
  const plan = countFilterPlan(draft(), { booksOffered: true, offline: false });
  const ctx = { warehouseName: 'Warehouse A', booksOffered: true };
  const results = countFilterPreviewView(
    plan,
    {
      key: plan.kind === 'request' ? plan.key : '',
      kind: 'ready',
      answer: { total: 18, books: 7, items: 11, maxOffset: 100_000 },
      rows: [],
      loadingMore: false,
      moreError: null,
    },
    ctx,
  );

  it('is on only with results for the current filters, not while starting, and only for a manager', () => {
    expect(countFilterCanStart(results, { busy: false, managerOnly: false })).toBe(true);
    expect(countFilterCanStart(results, { busy: true, managerOnly: false })).toBe(false);
    expect(countFilterCanStart(results, { busy: false, managerOnly: true })).toBe(false);
    for (const v of [
      countFilterPreviewView({ kind: 'offline' }, null, ctx),
      countFilterPreviewView(plan, null, ctx),
      countFilterPreviewView(
        plan,
        { key: plan.kind === 'request' ? plan.key : '', kind: 'ready', answer: { total: 0, books: 0, items: 0, maxOffset: 1 }, rows: [], loadingMore: false, moreError: null },
        ctx,
      ),
    ]) {
      expect(countFilterCanStart(v, { busy: false, managerOnly: false }), v.kind).toBe(false);
    }
  });

  it('the footer says how many records will be counted, only with results', () => {
    expect(countFilterFooterText(results)).toBe('18 records to count');
    expect(countFilterFooterText(countFilterPreviewView({ kind: 'offline' }, null, ctx))).toBeNull();
  });

  it('keeps one retry key across retries of the same start, and makes a new one when anything sent changes', () => {
    let n = 0;
    const mint = () => `key-${++n}`;
    const filter = { warehouseId: W1, types: 'both' as const, below: 10 };
    const sig = countFilterStartSignature(ORG, filter, 'Low stock');
    const k1 = countFilterStartKey(null, sig, mint);
    expect(k1).toEqual({ sig, key: 'key-1' });
    expect(countFilterStartKey(k1, sig, mint)).toBe(k1);
    for (const other of [
      countFilterStartSignature(ORG, { ...filter, below: 5 }, 'Low stock'),
      countFilterStartSignature(ORG, { ...filter, types: 'books' }, 'Low stock'),
      countFilterStartSignature(ORG, { ...filter, warehouseId: W2 }, 'Low stock'),
      countFilterStartSignature(ORG, filter, 'Other notes'),
      countFilterStartSignature(OTHER, filter, 'Low stock'),
    ]) {
      expect(countFilterStartKey(k1, other, mint).key).not.toBe('key-1');
    }
    // Spaces around the notes are not a change (the server trims them).
    expect(countFilterStartSignature(ORG, filter, '  Low stock ')).toBe(sig);
  });

  it('sends scope filter, the filter, the notes, the counter and the key', () => {
    expect(
      countFilterStartBody({
        filter: { warehouseId: W1, types: 'books', below: null },
        notes: '  ',
        assignedTo: SAM,
        idempotencyKey: 'k',
      }),
    ).toEqual({
      scope: 'filter',
      filter: { warehouseId: W1, types: 'books', below: null },
      notes: null,
      assignedTo: SAM,
      idempotencyKey: 'k',
    });
  });

  it('a start with no answer says it could not be confirmed and that trying again makes no second count', () => {
    expect(countFilterStartFailure(new TypeError('Network request failed'))).toEqual({
      message: COUNT_FILTER_UNCONFIRMED_COPY,
      reloadPreview: false,
    });
    expect(countFilterStartFailure(new Error(REQUEST_TIMED_OUT_COPY)).message).toBe(
      COUNT_FILTER_UNCONFIRMED_COPY,
    );
    expect(COUNT_FILTER_UNCONFIRMED_COPY).toBe(
      'We could not confirm the count started. Select Start count again: it will not make a second count.',
    );
  });

  it("still starting (409) is the server's sentence; nothing matched (400) reloads the preview", () => {
    const still =
      'The count is still starting. Wait a moment, then select Start count again: it will not make a second count.';
    expect(countFilterStartFailure(apiError(still, 409, 'conflict'))).toEqual({
      message: still,
      reloadPreview: false,
    });
    const none = 'Nothing matched when the count started: Warehouse A · Books only · Under 10 units. Stock may have changed since the preview. Change the filters and try again.';
    expect(countFilterStartFailure(apiError(none, 400, 'validation_error'))).toEqual({
      message: none,
      reloadPreview: true,
    });
    expect(
      countFilterStartFailure(apiError('Missing permission: cycle_counts:assign', 403)).message,
    ).toBe(COUNT_START_MANAGER_ONLY_COPY);
  });
});

describe('what the phone says once a filtered count started', () => {
  const criteria = {
    v: 1 as const,
    kind: 'filter' as const,
    warehouseId: W1,
    warehouseName: 'Warehouse A',
    types: 'books' as const,
    below: 10,
  };
  const base = {
    id: COUNT,
    countNumber: 123,
    lineCount: 18,
    skipped: 0,
    assignedTo: SAM,
    criteria,
    books: 18,
    items: 0,
    replay: false,
  };
  const ctx = { asked: SAM, askedName: 'Sam Taylor', meId: ME, previewTotal: 18 };

  it('names the count, the records saved, the filter and the counter', () => {
    expect(filterStartNotice(base, ctx)).toEqual({
      countId: COUNT,
      title: 'Count CC-000123 started',
      message: '18 records saved · Warehouse A · Books only · Under 10 units at start. Assigned to Sam Taylor.',
      lineCount: 18,
      reference: 'CC-000123',
    });
  });

  it('the warehouse is named by the filter’s own id, from the current list when it is there', () => {
    const n = filterStartNotice(base, { ...ctx, warehouseNameById: (id) => (id === W1 ? 'Warehouse A North' : null) });
    expect(n.message).toContain('18 records saved · Warehouse A North · Books only');
  });

  it('says when stock changed between the preview and the start', () => {
    const n = filterStartNotice({ ...base, lineCount: 1 }, { ...ctx, previewTotal: 19 });
    expect(n.message).toBe(
      '1 record saved · Warehouse A · Books only · Under 10 units at start. The preview showed 19. Stock changed before the count started, so 1 record was saved. Assigned to Sam Taylor.',
    );
    // A replay of an earlier start does not compare with this preview.
    expect(filterStartNotice({ ...base, replay: true }, { ...ctx, previewTotal: 19 }).message).not.toContain(
      'The preview showed',
    );
  });

  it('me, unassigned, and someone else holding it after a replay', () => {
    expect(filterStartNotice({ ...base, assignedTo: ME }, { ...ctx, asked: ME, askedName: 'Me' }).message).toMatch(
      / Assigned to you\.$/,
    );
    expect(filterStartNotice({ ...base, assignedTo: null }, { ...ctx, asked: null, askedName: null }).message).toMatch(
      / Unassigned\.$/,
    );
    expect(filterStartNotice({ ...base, assignedTo: OTHER, replay: true }, ctx).message).toMatch(
      / Assigned to another team member\.$/,
    );
  });

  it('an assignment that failed after the count was saved says why and that nobody was notified', () => {
    const n = filterStartNotice(
      { ...base, assignedTo: null, assignError: 'That person cannot count this warehouse' },
      ctx,
    );
    expect(n.message).toBe(
      '18 records saved · Warehouse A · Books only · Under 10 units at start. It could not be assigned to Sam Taylor. That person cannot count this warehouse. Nobody was notified. Assign it from the count.',
    );
  });

  it('a count with no number yet is still said truthfully', () => {
    expect(filterStartNotice({ ...base, countNumber: null }, ctx)).toMatchObject({
      title: 'Count started',
      reference: null,
    });
  });

  it('is handed to the count screen once, for that count only', () => {
    const n = filterStartNotice(base, ctx);
    rememberFilterStartNotice(n);
    expect(takeFilterStartNotice('another')).toBeNull();
    expect(takeFilterStartNotice(COUNT)).toEqual(n);
    expect(takeFilterStartNotice(COUNT)).toBeNull();
  });
});
