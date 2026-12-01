import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  checkManualStockReason,
  CONTEXT_UNAVAILABLE_COPY,
  contextUnavailableBody,
  MANUAL_STOCK_REASON_ADD_ONLY_COPY,
  MANUAL_STOCK_REASON_OTHER_COPY,
  MANUAL_STOCK_REASON_REQUIRED_COPY,
} from '@stockpilot/core';

import {
  buildItemAdjustBody,
  classifyAdjustFailure,
  submitItemAdjust,
  type SubmitItemAdjustOptions,
} from './item-adjust';
import { OutboxWorkspaceLoadingError } from './outbox-scope';
import { UNCONFIRMED_SETTLE_MS, unconfirmedStock } from './unconfirmed-stock';

// ./api reaches for expo-constants, AsyncStorage and the Supabase client at
// import time, none of which exist under the node test environment. Same idiom
// as cycle-counts-api.test.ts. The status-bearing errors below are shaped like
// ApiError (status / code / details) because that is all the classifier reads.
const apiMock = vi.hoisted(() => ({ api: vi.fn(async (..._args: unknown[]) => ({}) as unknown) }));
vi.mock('./api', () => apiMock);

beforeEach(() => {
  apiMock.api.mockReset();
  unconfirmedStock.resetForTests();
});

// The store schedules a timer per item in doubt; never leave one running.
afterEach(() => unconfirmedStock.resetForTests());

/**
 * What the sheet passes: the total on screen when the operator tapped, and the
 * reason chosen (one offered both ways, so it fits every delta below).
 */
const SHOWN = { shownTotal: 5, reason: { code: 'correction' } } as const;
/** The words the server stores for that reason. */
const CORRECTION = 'Correction of an earlier entry';

function apiError(status: number, message: string, details?: unknown) {
  return Object.assign(new Error(message), { name: 'ApiError', status, details });
}

describe('submitItemAdjust — the item screen goes through the server route', () => {
  it('POSTs a +1 to /api/v1/items/<id>/adjust as an add, with the chosen reason and its code', async () => {
    apiMock.api.mockResolvedValueOnce({ ok: true, quantityOnHand: 6 });

    await submitItemAdjust('item-1', 1, SHOWN);

    expect(apiMock.api).toHaveBeenCalledTimes(1);
    expect(apiMock.api).toHaveBeenCalledWith('/api/v1/items/item-1/adjust', {
      method: 'POST',
      body: {
        quantityChange: 1,
        movementType: 'add',
        reason: CORRECTION,
        reasonCode: 'correction',
      },
      // api() calls it as the request is handed to fetch (see below).
      onSend: expect.any(Function),
    });
  });

  it.each([
    [-5, 'remove'],
    [-1, 'remove'],
    [1, 'add'],
    [5, 'add'],
  ] as const)('the %i button sends that delta as a %s', async (delta, kind) => {
    apiMock.api.mockResolvedValueOnce({ ok: true, quantityOnHand: 10 });

    await submitItemAdjust('item-1', delta, SHOWN);

    expect(apiMock.api.mock.calls[0]?.[1]).toEqual({
      method: 'POST',
      body: {
        quantityChange: delta,
        movementType: kind,
        reason: CORRECTION,
        reasonCode: 'correction',
      },
      onSend: expect.any(Function),
    });
  });

  it('carries the chosen reason and the typed details, trimmed', async () => {
    apiMock.api.mockResolvedValueOnce({ ok: true, quantityOnHand: 3 });

    await submitItemAdjust('item-1', -3, {
      ...SHOWN,
      reason: { code: 'damaged_or_lost', details: '  Dropped from a shelf  ' },
    });

    expect(apiMock.api.mock.calls[0]?.[1]).toEqual({
      method: 'POST',
      body: {
        quantityChange: -3,
        movementType: 'remove',
        reason: 'Damaged or lost: Dropped from a shelf',
        reasonCode: 'damaged_or_lost',
        reasonText: 'Dropped from a shelf',
      },
      onSend: expect.any(Function),
    });
  });

  // Every by-hand change needs a reason (core manual-stock-reason.ts). The
  // sheet offers Confirm only once it passes; this is the same check again,
  // so no screen can send one without it.
  it.each([
    [
      'no reason at all',
      1,
      { shownTotal: 5 } as unknown as SubmitItemAdjustOptions,
      MANUAL_STOCK_REASON_REQUIRED_COPY,
    ],
    [
      'a code that is not on the list',
      1,
      { shownTotal: 5, reason: { code: 'mobile_detail' } } as unknown as SubmitItemAdjustOptions,
      MANUAL_STOCK_REASON_REQUIRED_COPY,
    ],
    [
      'an add-only reason on a removal',
      -1,
      { shownTotal: 5, reason: { code: 'found_in_count' } } as SubmitItemAdjustOptions,
      MANUAL_STOCK_REASON_ADD_ONLY_COPY,
    ],
    [
      'Other with too few words',
      1,
      { shownTotal: 5, reason: { code: 'other', details: ' abcd ' } } as SubmitItemAdjustOptions,
      MANUAL_STOCK_REASON_OTHER_COPY,
    ],
  ])('refuses %s before anything is sent or queued', async (_label, delta, opts, message) => {
    const enqueue = vi.fn();
    const out = await submitItemAdjust('item-1', delta, {
      ...opts,
      offline: { isOnline: async () => false, enqueue, itemLabel: null, now: () => 0 },
    });

    expect(out).toEqual({ kind: 'refused', alert: { title: 'Could not adjust', message } });
    expect(apiMock.api).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    expect(unconfirmedStock.writes('item-1').size).toBe(0);
  });

  it('shows the total the SERVER returned, not the old total plus the delta', async () => {
    // Someone else adjusted the item since this screen loaded: local
    // arithmetic would say 6; the atomic RPC says 42.
    apiMock.api.mockResolvedValueOnce({ ok: true, quantityOnHand: 42 });

    const out = await submitItemAdjust('item-1', 1, SHOWN);

    expect(out).toEqual({ kind: 'saved', quantityOnHand: 42 });
  });

  it('reports a saved write WITHOUT a total as null, so the screen re-reads instead of guessing', async () => {
    apiMock.api.mockResolvedValueOnce({ ok: true });

    expect(await submitItemAdjust('item-1', 1, SHOWN)).toEqual({
      kind: 'saved',
      quantityOnHand: null,
    });
  });

  it('never sends a zero or non-finite delta', async () => {
    for (const d of [0, Number.NaN, Number.POSITIVE_INFINITY]) {
      const out = await submitItemAdjust('item-1', d, SHOWN);
      expect(out.kind).toBe('refused');
    }
    expect(apiMock.api).not.toHaveBeenCalled();
  });

  it('never rejects, even when the transport throws a non-Error', async () => {
    apiMock.api.mockRejectedValueOnce(null);

    await expect(submitItemAdjust('item-1', 1, SHOWN)).resolves.toMatchObject({
      kind: 'unconfirmed',
    });
  });
});

describe('submitItemAdjust — errors surface, and say whether anything was written', () => {
  it('a 400 from the service is a refusal carrying the server sentence, and says nothing changed', async () => {
    apiMock.api.mockRejectedValueOnce(
      apiError(400, 'Cannot adjust stock on an archived item. Unarchive it first.'),
    );

    const out = await submitItemAdjust('item-1', -1, SHOWN);

    expect(out).toEqual({
      kind: 'refused',
      alert: {
        title: 'Could not adjust',
        message:
          'Cannot adjust stock on an archived item. Unarchive it first. Nothing was changed.',
      },
    });
  });

  it('a 403 for a missing permission is a clear refusal: not allowed, nothing changed', async () => {
    apiMock.api.mockRejectedValueOnce(apiError(403, 'Missing permission: stock:adjust'));

    const out = await submitItemAdjust('item-1', 1, SHOWN);

    expect(out).toEqual({
      kind: 'refused',
      alert: {
        title: 'Not allowed to adjust',
        message: 'Missing permission: stock:adjust. Nothing was changed.',
      },
    });
  });

  // The route answered this as a 500 until 2026-09-22, which this file had to
  // report as "may or may not have been saved" on a write refused before it
  // ran. It is now the 403 it is, and must read as a refusal.
  it("a 403 warehouse-write refusal is a refusal, never 'may or may not have been saved'", async () => {
    apiMock.api.mockRejectedValueOnce(
      apiError(403, "You do not have write access to this item's warehouse."),
    );

    const out = await submitItemAdjust('item-1', 1, SHOWN);

    expect(out.kind).toBe('refused');
    if (out.kind !== 'refused') return;
    expect(out.alert.title).toBe('Not allowed to adjust');
    expect(out.alert.message).toBe(
      "You do not have write access to this item's warehouse. Nothing was changed.",
    );
    expect(out.alert.message).not.toMatch(/may or may not/);
    // A refusal leaves no doubt over the total on screen.
    expect(unconfirmedStock.get('item-1')).toBeNull();
  });

  it('a 403 MFA step-up refusal tells the operator to sign in again with their code', async () => {
    apiMock.api.mockRejectedValueOnce(
      apiError(403, 'Re-authenticate with MFA before performing this action.', {
        reason: 'aal2_required',
      }),
    );

    const out = await submitItemAdjust('item-1', 1, SHOWN);

    expect(out.kind).toBe('refused');
    if (out.kind !== 'refused') return;
    expect(out.alert.title).toBe('Sign in again to adjust stock');
    expect(out.alert.message).toMatch(/authenticator app/);
    expect(out.alert.message).toMatch(/Nothing was changed/);
  });

  it('a 401 never puts the code word "unauthenticated" on screen', async () => {
    apiMock.api.mockRejectedValueOnce(apiError(401, 'unauthenticated'));

    const out = await submitItemAdjust('item-1', 1, SHOWN);

    expect(out.kind).toBe('refused');
    if (out.kind !== 'refused') return;
    expect(out.alert.message).not.toMatch(/unauthenticated/);
    expect(out.alert.message).toMatch(/Sign in again/);
  });

  it.each([
    ['a network failure', new TypeError('Network request failed')],
    ['the api() timeout', new Error('Request timed out. Check your connection and try again.')],
    ['a 500', apiError(500, 'internal_error')],
    [
      'a 504 gateway timeout (can land after the commit)',
      apiError(504, 'The server had a problem.'),
    ],
  ])(
    '%s is UNCONFIRMED — it may have been written, so it is never called a failure',
    async (_l, err) => {
      apiMock.api.mockRejectedValueOnce(err);

      const out = await submitItemAdjust('item-1', 1, SHOWN);

      expect(out.kind).toBe('unconfirmed');
      if (out.kind !== 'unconfirmed') return;
      expect(out.alert.message).toMatch(/may or may not have been saved/);
      expect(out.alert.message).toMatch(/may still be saving/);
      expect(out.alert.message).toMatch(/not queued/);
      // Never the raw code word a bare 500 body carries.
      expect(out.alert.message).not.toMatch(/internal_error/);
    },
  );
});

describe('submitItemAdjust — records what the answer means for the total on screen', () => {
  // Review finding: the window was started before post(), but api() first
  // awaits the session (a token refresh can take seconds), so it could close
  // while the write could still land. It starts at api()'s hand-off to fetch.
  it('an unconfirmed write puts the item in doubt, bounded from when api() HANDED IT TO fetch', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000_000);
      // A 5 s token refresh, then the hand-off, then api()'s 20 s timeout.
      apiMock.api.mockImplementationOnce(async (..._args: unknown[]) => {
        const opts = _args[1] as { onSend?: () => void };
        vi.setSystemTime(1_005_000);
        opts.onSend?.();
        vi.setSystemTime(1_025_000);
        throw new Error('Request timed out. Check your connection and try again.');
      });

      const out = await submitItemAdjust('item-1', 3, {
        shownTotal: 10,
        reason: { code: 'correction' },
      });

      expect(out.kind).toBe('unconfirmed');
      expect(unconfirmedStock.get('item-1')).toEqual({
        expectedTotal: 13,
        settlesAt: 1_005_000 + UNCONFIRMED_SETTLE_MS,
        mayStillLand: true,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('with no hand-off reported, the window starts at the failure: later, never earlier', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000_000);
      apiMock.api.mockImplementationOnce(async () => {
        vi.setSystemTime(1_020_000);
        throw new TypeError('Network request failed');
      });

      await submitItemAdjust('item-1', 3, { shownTotal: 10, reason: { code: 'correction' } });

      expect(unconfirmedStock.get('item-1')?.settlesAt).toBe(1_020_000 + UNCONFIRMED_SETTLE_MS);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a refusal leaves no write behind, in flight or in doubt', async () => {
    apiMock.api.mockRejectedValueOnce(apiError(422, 'Not enough stock.'));

    await submitItemAdjust('item-1', -3, { shownTotal: 1, reason: { code: 'correction' } });

    expect(unconfirmedStock.writes('item-1').size).toBe(0);
  });

  it('a saved write with a total leaves no doubt', async () => {
    apiMock.api.mockResolvedValueOnce({ ok: true, quantityOnHand: 6 });

    await submitItemAdjust('item-1', 1, SHOWN);

    expect(unconfirmedStock.get('item-1')).toBeNull();
  });

  it('a saved write WITHOUT a total marks the number old until a later read', async () => {
    apiMock.api.mockResolvedValueOnce({ ok: true });

    await submitItemAdjust('item-1', 1, SHOWN);

    expect(unconfirmedStock.get('item-1')).toMatchObject({
      expectedTotal: null,
      mayStillLand: false,
    });
  });

  it('a saved write while an earlier one is in doubt keeps the doubt, without its shortcut', async () => {
    apiMock.api.mockRejectedValueOnce(apiError(504, 'The server had a problem.'));
    await submitItemAdjust('item-1', 1, { shownTotal: 10, reason: { code: 'correction' } });
    apiMock.api.mockResolvedValueOnce({ ok: true, quantityOnHand: 12 });

    await submitItemAdjust('item-1', 1, { shownTotal: 10, reason: { code: 'correction' } });

    // The earlier write may still land on top of 12; "10 + 1" proves nothing now.
    expect(unconfirmedStock.get('item-1')).toMatchObject({
      expectedTotal: null,
      mayStillLand: true,
    });
  });

  // Review finding: a second write sent while a first was unconfirmed only
  // switched off the first's "base + delta" proof when its answer arrived, so
  // a read landing while it was in flight could clear the first write's label.
  it('a read while a second write is IN FLIGHT cannot clear the first one in doubt', async () => {
    apiMock.api.mockRejectedValueOnce(apiError(504, 'The server had a problem.'));
    await submitItemAdjust('item-1', 1, { shownTotal: 10, reason: { code: 'correction' } });
    expect(unconfirmedStock.get('item-1')).toMatchObject({ expectedTotal: 11 });

    let answer!: (r: unknown) => void;
    apiMock.api.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const second = submitItemAdjust('item-1', 1, {
      shownTotal: 10,
      reason: { code: 'correction' },
    });

    // 11 may be the SECOND write landing with the first still running.
    unconfirmedStock.recordRead('item-1', 11, Date.now());
    expect(unconfirmedStock.get('item-1')).not.toBeNull();

    answer({ ok: true, quantityOnHand: 11 });
    await second;
    unconfirmedStock.recordRead('item-1', 11, Date.now());
    expect(unconfirmedStock.get('item-1')).toMatchObject({
      expectedTotal: null,
      mayStillLand: true,
    });
  });

  it('a second write that is REFUSED gives the first its proof back', async () => {
    apiMock.api.mockRejectedValueOnce(apiError(504, 'The server had a problem.'));
    await submitItemAdjust('item-1', 1, { shownTotal: 10, reason: { code: 'correction' } });
    apiMock.api.mockRejectedValueOnce(apiError(403, 'Missing permission: stock:adjust'));
    await submitItemAdjust('item-1', 1, { shownTotal: 10, reason: { code: 'correction' } });

    unconfirmedStock.recordRead('item-1', 11, Date.now());

    expect(unconfirmedStock.get('item-1')).toBeNull();
  });

  it('Add by hand anyway sends the same change with the ids of the orders the warning showed', async () => {
    apiMock.api.mockResolvedValueOnce({ ok: true, quantityOnHand: 26 });

    await submitItemAdjust('item-1', 25, {
      shownTotal: 1,
      reason: { code: 'delivery_without_po' },
      acknowledgedPurchaseOrderIds: ['aaaaaaaa-0000-4000-8000-000000001001'],
    });

    expect(apiMock.api.mock.calls[0]?.[1]).toEqual({
      method: 'POST',
      body: {
        quantityChange: 25,
        movementType: 'add',
        reason: 'Delivery received without a purchase order',
        reasonCode: 'delivery_without_po',
        acknowledgedPurchaseOrderIds: ['aaaaaaaa-0000-4000-8000-000000001001'],
      },
      onSend: expect.any(Function),
    });
  });

  it('a first send carries no acknowledgement at all', async () => {
    apiMock.api.mockResolvedValueOnce({ ok: true, quantityOnHand: 2 });
    await submitItemAdjust('item-1', 1, { ...SHOWN, acknowledgedPurchaseOrderIds: [] });
    const body = (apiMock.api.mock.calls[0]?.[1] as { body: Record<string, unknown> }).body;
    expect(body).not.toHaveProperty('acknowledgedPurchaseOrderIds');
    expect(body).not.toHaveProperty('acknowledgeOpenPo');
  });
});

describe('submitItemAdjust — the open purchase order warning', () => {
  const WARNING = {
    purchaseOrders: [
      { id: 'po-1', poNumber: 'PO-1001', supplierName: 'Sample Supply Co', quantityExpected: 12 },
    ],
    canReceive: false,
  };

  it('a 409 naming the orders is its own outcome: nothing written, nothing in doubt', async () => {
    apiMock.api.mockRejectedValueOnce(
      apiError(409, 'This item is on an open purchase order (PO-1001).', {
        reason: 'open_purchase_order',
        ...WARNING,
      }),
    );

    const out = await submitItemAdjust('item-1', 12, {
      shownTotal: 0,
      reason: { code: 'delivery_without_po' },
    });

    expect(out).toEqual({ kind: 'open_po', warning: WARNING });
    expect(unconfirmedStock.writes('item-1').size).toBe(0);
    expect(unconfirmedStock.get('item-1')).toBeNull();
    // Shown, never sent again behind the person's back.
    expect(apiMock.api).toHaveBeenCalledTimes(1);
  });

  it('any other 409 stays a refusal with the server sentence', async () => {
    apiMock.api.mockRejectedValueOnce(
      apiError(409, 'Someone else changed this item.', { reason: 'other' }),
    );

    const out = await submitItemAdjust('item-1', 1, SHOWN);

    expect(out).toEqual({
      kind: 'refused',
      alert: {
        title: 'Could not adjust',
        message: 'Someone else changed this item. Nothing was changed.',
      },
    });
  });

  it('a 409 whose orders are malformed is a refusal, never a warning with nothing in it', () => {
    expect(
      classifyAdjustFailure(
        apiError(409, 'x', { reason: 'open_purchase_order', purchaseOrders: [] }),
      ).kind,
    ).toBe('refused');
    expect(
      classifyAdjustFailure(
        apiError(409, 'x', { reason: 'open_purchase_order', purchaseOrders: 'po' }),
      ).kind,
    ).toBe('refused');
  });

  it('the same details on a status other than 409 are not read as the warning', () => {
    const details = { reason: 'open_purchase_order', ...WARNING };
    expect(classifyAdjustFailure(apiError(400, 'x', details)).kind).toBe('refused');
    expect(classifyAdjustFailure(apiError(500, 'x', details)).kind).toBe('unconfirmed');
  });
});

describe('classifyAdjustFailure — decided on the HTTP status alone', () => {
  it('treats every 4xx as a refusal (nothing written) and everything else as unconfirmed', () => {
    for (const status of [400, 401, 403, 404, 408, 409, 422, 429]) {
      expect(classifyAdjustFailure(apiError(status, 'x')).kind).toBe('refused');
    }
    for (const status of [500, 502, 503, 504]) {
      expect(classifyAdjustFailure(apiError(status, 'x')).kind).toBe('unconfirmed');
    }
    expect(classifyAdjustFailure(new Error('boom')).kind).toBe('unconfirmed');
    expect(classifyAdjustFailure(undefined).kind).toBe('unconfirmed');
  });
});

// Docket S26. The server could not check the caller's access (its backup
// reads could not read the account status or the permission overrides) and
// refused the adjustment before doing anything. It answers a 503 marked as
// written-nothing (core contextUnavailableBody, sent only by the API context
// gate). Before, that refusal was a bare 500: "Adjustment not confirmed" and
// the on-hand labelled "Not confirmed" for up to 90 seconds, for a change the
// server never started.
describe('a refusal before any write (the access check could not answer) is NOT SAVED, never unconfirmed', () => {
  /** What api() throws for the marker: an ApiError's status, code and details. */
  function marker(overrides: { status?: number; code?: unknown; details?: unknown } = {}) {
    const body = contextUnavailableBody();
    return Object.assign(new Error(body.message), {
      name: 'ApiError',
      status: 503,
      code: body.error,
      details: { ...body.details },
      ...overrides,
    });
  }

  it('classifies the marker as refused: "Adjustment not saved", with the core sentence', () => {
    expect(classifyAdjustFailure(marker())).toEqual({
      kind: 'refused',
      alert: { title: 'Adjustment not saved', message: CONTEXT_UNAVAILABLE_COPY },
    });
    expect(CONTEXT_UNAVAILABLE_COPY).toMatch(/nothing was changed/i);
    expect(CONTEXT_UNAVAILABLE_COPY).not.toMatch(/may or may not/);
  });

  it('submitItemAdjust returns refused and leaves nothing in flight or in doubt', async () => {
    apiMock.api.mockRejectedValueOnce(marker());

    const out = await submitItemAdjust('item-1', 1, SHOWN);

    expect(out).toEqual({
      kind: 'refused',
      alert: { title: 'Adjustment not saved', message: CONTEXT_UNAVAILABLE_COPY },
    });
    expect(unconfirmedStock.writes('item-1').size).toBe(0);
    expect(unconfirmedStock.get('item-1')).toBeNull();
    // Online it is said, never sent again behind the operator's back.
    expect(apiMock.api).toHaveBeenCalledTimes(1);
  });

  // Every near miss is a 5xx that proves nothing: it may follow a write.
  it.each([
    ['the same body with a 500', { status: 500 }],
    ['the same body with a 502', { status: 502 }],
    ['the same body with a 504', { status: 504 }],
    [
      'check_failed with no details (unreadable warehouse access, account delete)',
      { details: undefined },
    ],
    [
      'nothingWritten false',
      { details: { reason: 'context_unavailable', retryable: true, nothingWritten: false } },
    ],
    [
      'a reason the phone was not built to trust',
      { details: { reason: 'other', retryable: true, nothingWritten: true } },
    ],
    ['another code', { code: 'internal_error' }],
  ])('%s stays unconfirmed', async (_label, overrides) => {
    expect(classifyAdjustFailure(marker(overrides)).kind).toBe('unconfirmed');
    apiMock.api.mockRejectedValueOnce(marker(overrides));
    expect((await submitItemAdjust('item-1', 1, SHOWN)).kind).toBe('unconfirmed');
  });
});

describe('buildItemAdjustBody', () => {
  it('stores the reason words, and sends details only when some were typed', () => {
    expect(buildItemAdjustBody(2, { code: 'found_in_count', details: '   ' })).toEqual({
      quantityChange: 2,
      movementType: 'add',
      reason: 'Found during a count',
      reasonCode: 'found_in_count',
    });
    expect(buildItemAdjustBody(-2, { code: 'other', details: ' Given to the art room ' })).toEqual({
      quantityChange: -2,
      movementType: 'remove',
      reason: 'Other: Given to the art room',
      reasonCode: 'other',
      reasonText: 'Given to the art room',
    });
  });

  it('the type of change it sends always goes the way of the quantity (the server refuses one that does not)', () => {
    for (const delta of [-25, -5, -1, 1, 5, 25]) {
      const body = buildItemAdjustBody(delta, { code: 'correction' });
      expect(checkManualStockReason({ ...body, reasonText: body.reasonText })).toMatchObject({
        ok: true,
      });
    }
  });

  it('never sends a locationId — the service picks the rack/Unplaced, never Staging', () => {
    expect(
      Object.keys(
        buildItemAdjustBody(1, { code: 'correction', details: 'x' }, [
          'aaaaaaaa-0000-4000-8000-000000001001',
        ]),
      ).sort(),
    ).toEqual([
      'acknowledgedPurchaseOrderIds',
      'movementType',
      'quantityChange',
      'reason',
      'reasonCode',
      'reasonText',
    ]);
  });
});

describe('submitItemAdjust — offline (the item screen): queued only when nothing was sent', () => {
  const NOW = Date.UTC(2026, 8, 25, 17, 2, 3);

  function offlineQueue(online: boolean | (() => Promise<boolean>)) {
    const enqueue = vi.fn(async (_payload: Record<string, unknown>) => ({ id: 1 }));
    return {
      enqueue,
      offline: {
        isOnline: typeof online === 'function' ? online : async () => online,
        enqueue,
        itemLabel: 'Polo S (POLO-S)',
        now: () => NOW,
      },
    };
  }

  it('with no connection it sends NOTHING and saves the row in the outbox', async () => {
    const q = offlineQueue(false);

    const outcome = await submitItemAdjust('item-1', -1, { ...SHOWN, offline: q.offline });

    expect(outcome.kind).toBe('queued');
    expect(apiMock.api).not.toHaveBeenCalled();
    expect(q.enqueue).toHaveBeenCalledTimes(1);
    expect(q.enqueue).toHaveBeenCalledWith({
      itemId: 'item-1',
      quantityChange: -1,
      movementType: 'remove',
      reason: CORRECTION,
      reasonCode: 'correction',
      notes: 'Queued offline on the phone at 2026-09-25T17:02:03.000Z (phone clock).',
      itemLabel: 'Polo S (POLO-S)',
    });
  });

  it('keeps the chosen reason and details on the queued row, so the server checks them when it is sent', async () => {
    const q = offlineQueue(false);

    await submitItemAdjust('item-1', 4, {
      ...SHOWN,
      reason: { code: 'found_in_count', details: ' On the top shelf ' },
      offline: q.offline,
    });

    expect(q.enqueue.mock.calls[0]?.[0]).toMatchObject({
      quantityChange: 4,
      movementType: 'add',
      reason: 'Found during a count: On the top shelf',
      reasonCode: 'found_in_count',
      reasonText: 'On the top shelf',
    });
    expect(q.enqueue.mock.calls[0]?.[0]).not.toHaveProperty('acknowledgedPurchaseOrderIds');
  });

  it('"Add by hand anyway" with no connection queues the orders the person was shown', async () => {
    const q = offlineQueue(false);

    await submitItemAdjust('item-1', 6, {
      ...SHOWN,
      reason: { code: 'delivery_without_po' },
      acknowledgedPurchaseOrderIds: ['aaaaaaaa-0000-4000-8000-000000001001'],
      offline: q.offline,
    });

    // When the row is sent, an order not among these brings the warning back
    // (409), and the drain parks the row in Unsent work with that sentence.
    expect(q.enqueue.mock.calls[0]?.[0]).toMatchObject({
      quantityChange: 6,
      reasonCode: 'delivery_without_po',
      acknowledgedPurchaseOrderIds: ['aaaaaaaa-0000-4000-8000-000000001001'],
    });
    expect(q.enqueue.mock.calls[0]?.[0]).not.toHaveProperty('acknowledgeOpenPo');
  });

  it('a queued change puts nothing in doubt: nothing is in flight', async () => {
    const q = offlineQueue(false);

    await submitItemAdjust('item-1', 1, { ...SHOWN, offline: q.offline });

    expect(unconfirmedStock.writes('item-1').size).toBe(0);
    expect(unconfirmedStock.get('item-1')).toBeNull();
  });

  it('says it was saved offline and that the total changes only once it is sent', async () => {
    const q = offlineQueue(false);

    const outcome = await submitItemAdjust('item-1', -5, { ...SHOWN, offline: q.offline });

    expect(outcome).toMatchObject({ kind: 'queued', alert: { title: 'Saved offline' } });
    const message = (outcome as { alert: { message: string } }).alert.message;
    expect(message).toContain('−5');
    expect(message).toMatch(/sent when it is back online/);
    expect(message).toMatch(/Unsent work/);
  });

  it('with a connection it POSTs as before and queues nothing', async () => {
    const q = offlineQueue(true);
    apiMock.api.mockResolvedValueOnce({ ok: true, quantityOnHand: 6 });

    const outcome = await submitItemAdjust('item-1', 1, { ...SHOWN, offline: q.offline });

    expect(outcome).toEqual({ kind: 'saved', quantityOnHand: 6 });
    expect(q.enqueue).not.toHaveBeenCalled();
  });

  it('a request that was SENT and failed is never queued: it may have landed', async () => {
    const q = offlineQueue(true);
    apiMock.api.mockRejectedValueOnce(new Error('Network request failed'));

    const outcome = await submitItemAdjust('item-1', 1, { ...SHOWN, offline: q.offline });

    expect(outcome.kind).toBe('unconfirmed');
    expect(q.enqueue).not.toHaveBeenCalled();
  });

  it('a connection check that throws means "try online" (the rule sync.ts isOnline keeps)', async () => {
    const q = offlineQueue(async () => {
      throw new Error('expo-network unavailable');
    });
    apiMock.api.mockResolvedValueOnce({ ok: true, quantityOnHand: 6 });

    await submitItemAdjust('item-1', 1, { ...SHOWN, offline: q.offline });

    expect(apiMock.api).toHaveBeenCalledTimes(1);
    expect(q.enqueue).not.toHaveBeenCalled();
  });

  it('when the outbox refuses (no account to own the row) it says nothing was saved or changed', async () => {
    const q = offlineQueue(false);
    q.enqueue.mockRejectedValueOnce(
      new Error('No signed-in account to queue this change for. Sign in and try again.'),
    );

    const outcome = await submitItemAdjust('item-1', 1, { ...SHOWN, offline: q.offline });

    expect(outcome).toMatchObject({ kind: 'refused', alert: { title: 'Could not save offline' } });
    const message = (outcome as { alert: { message: string } }).alert.message;
    expect(message).toMatch(/No signed-in account/);
    expect(message).toMatch(/Nothing was changed\.$/);
    expect(apiMock.api).not.toHaveBeenCalled();
  });

  // docket B10: the outbox also refuses while the saved workspace is another
  // account's (the moment after a different account signs in). Said the same
  // way, in the outbox's own sentence.
  it('while the workspace is still loading it says so, and that nothing was changed', async () => {
    const q = offlineQueue(false);
    q.enqueue.mockRejectedValueOnce(new OutboxWorkspaceLoadingError());

    const outcome = await submitItemAdjust('item-1', 1, { ...SHOWN, offline: q.offline });

    expect(outcome).toEqual({
      kind: 'refused',
      alert: {
        title: 'Could not save offline',
        message:
          'There is no connection, and this adjustment could not be saved on the phone: ' +
          'Your workspace is still loading. Try again in a moment. Nothing was changed.',
      },
    });
    expect(apiMock.api).not.toHaveBeenCalled();
  });

  it('a zero is refused before the connection is even checked', async () => {
    const isOnline = vi.fn(async () => false);
    const q = offlineQueue(isOnline);

    const outcome = await submitItemAdjust('item-1', 0, { ...SHOWN, offline: q.offline });

    expect(outcome.kind).toBe('refused');
    expect(isOnline).not.toHaveBeenCalled();
    expect(q.enqueue).not.toHaveBeenCalled();
  });

  it('without `offline` (the scan tab) a tap is always attempted, never queued', async () => {
    apiMock.api.mockRejectedValueOnce(new Error('Network request failed'));

    const outcome = await submitItemAdjust('item-1', 1, SHOWN);

    expect(outcome.kind).toBe('unconfirmed');
    expect(apiMock.api).toHaveBeenCalledTimes(1);
  });
});
