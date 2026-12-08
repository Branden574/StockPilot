import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { classicFlat, flatNorm } from './__fixtures__/classic-projection';
import { cancelReasonForPost, phoneOrderCancel } from './order-cancel-action';

/**
 * L93: on the phone a requester could not cancel their own order while it
 * waited for approval (the web could), and an approver could cancel only a
 * backordered order. The phone now offers Cancel by core's orderCancelOffer,
 * the web order page's rule (and the service's): an approver at every open
 * status, the requester only while their order waits for approval. Both go
 * through /api/v1/orders/[id]/transition with the web's optional reason.
 */

const OPEN = [
  'pending_approval',
  'approved',
  'pick_slip_generated',
  'picking_in_progress',
  'picking_complete',
  'packing_slip_generated',
  'staged_for_pickup',
  'staged_for_delivery',
  'in_transit',
  'backordered',
];

describe('phoneOrderCancel', () => {
  it('the requester: Cancel request, only while their order waits for approval, in the web words', () => {
    const c = phoneOrderCancel({ status: 'pending_approval', canApproveOrders: false, writesOrderWarehouse: true, isOwnRequest: true, canRequestOrders: true });
    expect(c).toEqual({
      label: 'Cancel request',
      confirmTitle: 'Cancel this order request?',
      confirmMessage:
        'The request is marked cancelled and any stock reservations attached to it are released back to available stock. The request stays on the record for the audit trail. Reason (optional):',
      confirmLabel: 'Cancel request',
      keepLabel: 'Keep request',
    });
    for (const status of OPEN.filter((s) => s !== 'pending_approval')) {
      expect(phoneOrderCancel({ status, canApproveOrders: false, writesOrderWarehouse: true, isOwnRequest: true, canRequestOrders: true })).toBeNull();
    }
  });

  it('an approver: Cancel order at every open status, never on a closed one', () => {
    for (const status of OPEN) {
      const c = phoneOrderCancel({ status, canApproveOrders: true, writesOrderWarehouse: true, isOwnRequest: false, canRequestOrders: true });
      expect(c?.label).toBe('Cancel order');
      expect(c?.keepLabel).toBe('Keep order');
    }
    for (const status of ['completed', 'denied', 'cancelled']) {
      expect(phoneOrderCancel({ status, canApproveOrders: true, writesOrderWarehouse: true, isOwnRequest: true, canRequestOrders: true })).toBeNull();
    }
  });

  it('a backordered order keeps its own words: delivered items are not restocked', () => {
    expect(phoneOrderCancel({ status: 'backordered', canApproveOrders: true, writesOrderWarehouse: true, isOwnRequest: false, canRequestOrders: true, anythingDelivered: true })?.confirmMessage).toBe(
      'The order is voided. Already-delivered items are NOT restocked; the hold on the remaining items is released. Reason (optional):',
    );
  });

  // Approver cancel words (web #930): the delivered sentence follows what was
  // delivered (any line's quantity_fulfilled above zero), not the status. A
  // cancel never restocks delivered items at any status.
  describe('the delivered sentence follows what was delivered', () => {
    const base = { canApproveOrders: true, writesOrderWarehouse: true, isOwnRequest: false, canRequestOrders: true };
    const DEFAULT_WORDS =
      'The order is marked cancelled and the stock held for it is released. Anything already picked goes back into stock. The order stays on the record. Reason (optional):';
    const DELIVERED_WORDS =
      'The order is marked cancelled and the stock held for it is released. Anything already picked goes back into stock. Already-delivered items are NOT restocked. The order stays on the record. Reason (optional):';
    const VOIDED_WORDS =
      'The order is voided. Already-delivered items are NOT restocked; the hold on the remaining items is released. Reason (optional):';

    it('an order with items delivered at any other open status says they are not restocked', () => {
      for (const status of OPEN.filter((s) => s !== 'backordered')) {
        expect(phoneOrderCancel({ ...base, status, anythingDelivered: true })?.confirmMessage, status).toBe(DELIVERED_WORDS);
      }
    });
    it('a backordered order with items delivered keeps its voided words', () => {
      expect(phoneOrderCancel({ ...base, status: 'backordered', anythingDelivered: true })?.confirmMessage).toBe(VOIDED_WORDS);
    });
    it('a backordered order with nothing delivered gets the default words', () => {
      expect(phoneOrderCancel({ ...base, status: 'backordered', anythingDelivered: false })?.confirmMessage).toBe(DEFAULT_WORDS);
      expect(phoneOrderCancel({ ...base, status: 'backordered' })?.confirmMessage).toBe(DEFAULT_WORDS);
    });
    it('an order with nothing delivered never mentions delivered items', () => {
      for (const status of OPEN.filter((s) => s !== 'pending_approval')) {
        expect(phoneOrderCancel({ ...base, status, anythingDelivered: false })?.confirmMessage, status).toBe(DEFAULT_WORDS);
      }
    });
    it('the requester is never told about delivered items', () => {
      const c = phoneOrderCancel({ ...base, canApproveOrders: false, isOwnRequest: true, status: 'pending_approval', anythingDelivered: true });
      expect(c?.confirmMessage).not.toContain('delivered');
    });
    it('the screen passes the delivered fact from the order lines, not the status', () => {
      const screen = readFileSync(path.resolve(__dirname, '../../app/order/[id].tsx'), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      expect(screen).toMatch(/anythingDelivered: \(order\?\.totalFulfilled \?\? 0\) > 0,/);
    });
  });

  // Desk check F3: every cancel needs orders:request (svc.cancel asserts it
  // before any rule), so without it nothing is offered, to anyone.
  it('without orders:request: nothing, for an approver or the requester', () => {
    for (const status of OPEN) {
      expect(
        phoneOrderCancel({ status, canApproveOrders: true, writesOrderWarehouse: true, isOwnRequest: true, canRequestOrders: false }),
      ).toBeNull();
    }
    expect(
      phoneOrderCancel({
        status: 'pending_approval',
        canApproveOrders: false,
        writesOrderWarehouse: true,
        isOwnRequest: true,
        canRequestOrders: false,
      }),
    ).toBeNull();
  });

  // Security slice E (0416): an approver's cancel asks write access to the
  // order's warehouse (the service and cancel_order_request), so an approver
  // outside it is offered nothing on someone else's order, and keeps the
  // requester's Cancel request on their own pending one. Mutation caught: the
  // warehouse input dropped on the way to core.
  it("an approver outside the order's warehouse: nothing on someone else's order, Cancel request on their own pending one", () => {
    for (const status of OPEN) {
      expect(
        phoneOrderCancel({ status, canApproveOrders: true, writesOrderWarehouse: false, isOwnRequest: false, canRequestOrders: true }),
        status,
      ).toBeNull();
    }
    expect(
      phoneOrderCancel({ status: 'pending_approval', canApproveOrders: true, writesOrderWarehouse: false, isOwnRequest: true, canRequestOrders: true })?.label,
    ).toBe('Cancel request');
    expect(
      phoneOrderCancel({ status: 'approved', canApproveOrders: true, writesOrderWarehouse: false, isOwnRequest: true, canRequestOrders: true }),
    ).toBeNull();
  });

  it('someone else, or no status yet: nothing', () => {
    expect(phoneOrderCancel({ status: 'pending_approval', canApproveOrders: false, writesOrderWarehouse: true, isOwnRequest: false, canRequestOrders: true })).toBeNull();
    expect(phoneOrderCancel({ status: null, canApproveOrders: true, writesOrderWarehouse: true, isOwnRequest: true, canRequestOrders: true })).toBeNull();
  });
});

describe('cancelReasonForPost', () => {
  it('trimmed, left out when empty, at most 500 characters (the route takes 500)', () => {
    expect(cancelReasonForPost('  wrong items  ')).toBe('wrong items');
    expect(cancelReasonForPost('   ')).toBeUndefined();
    expect(cancelReasonForPost(undefined)).toBeUndefined();
    expect(cancelReasonForPost('x'.repeat(600))).toHaveLength(500);
  });
});

describe('order/[id].tsx wiring (L93)', () => {
  const screen = readFileSync(path.resolve(__dirname, '../../app/order/[id].tsx'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  // Mutation caught: the offer decided on the screen again (by status or
  // role), the effective orders:request left out (desk check F3), or the
  // order's warehouse left out (security slice E).
  it('offers Cancel through the tested rule, with the effective approve, the order warehouse, request and the requester', () => {
    expect(screen).toMatch(
      // Returns RX-2: a replacement order gets no offer (it is cancelled
      // from its RMA), as on the web.
      /const cancelOffer = isReplacementOrder \? null : phoneOrderCancel\(\{\s*status: st,\s*canApproveOrders: rpApprove,\s*writesOrderWarehouse: writesHere,\s*isOwnRequest: !!order\?\.requesterUserId && order\.requesterUserId === userId,\s*canRequestOrders: role !== null && can\(\{ role: role as Role, permissions \}, 'orders:request'\),\s*anythingDelivered: \(order\?\.totalFulfilled \?\? 0\) > 0,\s*\}\);/,
    );
    expect(screen).toMatch(/\{cancelOffer \? \(/);
    expect(screen).toContain("actionBtn(cancelOffer.label, 'cancelorder', () => promptCancel(cancelOffer), 'danger')");
  });

  // B30 6.4 / B170 row 2 (simulator walk 2026-12-08, F2): an open order kept
  // its old row heights after a live text-size change. Its parts are keyed on
  // the text size so a change measures them afresh, in three fragments that
  // leave out the picking block (DigitalPick holds typed quantities, which a
  // remount would discard) and the returns section, and never the scroller
  // (its place is kept). NEEDS A RUN: only a simulator proves the relayout.
  it('the open order is keyed on the text size in three fragments, never the scroller, picking or returns', () => {
    expect(screen).toContain("import { fontScaleKey, shouldStackRow } from '@/lib/dynamic-type-layout';");
    expect(screen).toContain('const scaleKey = fontScaleKey(fontScale);');
    const keyed = screen.match(/<React\.Fragment key=\{`order-[a-z]+-\$\{scaleKey\}`\}>/g) ?? [];
    expect(keyed).toEqual([
      '<React.Fragment key={`order-top-${scaleKey}`}>',
      '<React.Fragment key={`order-actions-${scaleKey}`}>',
      '<React.Fragment key={`order-tail-${scaleKey}`}>',
    ]);
    // The scroller itself is not keyed.
    expect(screen).toMatch(/<ScrollView\s+ref=\{scrollRef\}/);
    // Nothing keyed holds the pick workspace or the return request section.
    const open = (name: string) => screen.indexOf(`<React.Fragment key={\`order-${name}-\${scaleKey}\`}>`);
    const spans = ['top', 'actions', 'tail'].map((n) => {
      const start = open(n);
      return [start, screen.indexOf('</React.Fragment>', start)] as const;
    });
    for (const marker of ['<DigitalPick', '<ReturnRequestSection']) {
      const at = screen.indexOf(marker);
      expect(at, marker).toBeGreaterThan(-1);
      for (const [a, b] of spans) expect(at > a && at < b, marker).toBe(false);
    }
  });

  // Mutation caught: the reason dropped, or a second Cancel left in the backordered block.
  it('confirms with the optional reason and posts the transition once', () => {
    expect(screen).toMatch(/action: 'cancel', reason: cancelReasonForPost\(reason\)/);
    expect(screen.match(/action: 'cancel'/g)).toHaveLength(1);
  });

  // Review (2026-10-05, Medium): at AX5 the new Cancel request read "Cancel
  // reque" on the iPhone, with the lower half of every glyph cut on both
  // devices (s1-test AX5 shots), and Add items above it the same. actionBtn
  // draws every order action through styles.addBtn, which had a FIXED
  // `height: 44` around an uncapped Mono label. The Dynamic Type policy pairs
  // text with a minimum height, never a fixed one, and lets the label wrap.
  it('the order action buttons grow with the text: a minimum height, never a fixed one, and a label that wraps', () => {
    const addBtn = screen.match(/\n {2}addBtn: \{[^}]*\}/)?.[0] ?? '';
    expect(addBtn).toMatch(/minHeight: 44,/);
    expect(addBtn).toMatch(/paddingVertical: 10,/);
    expect(addBtn).not.toMatch(/[^A-Za-z]height: 44/);
    // Classic's helper, read off the Classic projection (Liquid Glass lays
    // the iOS button over the same entries in branches of its own).
    const classic = classicFlat(screen, 'app/order/[id].tsx');
    const helper = classic.slice(
      classic.indexOf(flatNorm('const actionBtn = (')),
      classic.indexOf(flatNorm('async function uploadOne(')),
    );
    expect(helper).toContain('styles.addBtn');
    // Re-pinned by the redesign (P5.7a, look only): the label is the shared
    // Button's display face (styles.actionLabel) in place of mono; it is
    // still uncapped and still wraps (flexShrink, centred).
    expect(helper).toContain(
      flatNorm('<Text style={[styles.actionLabel, { color: fg }]}>{label}</Text>'),
    );
    // Liquid Glass keeps the same button and words, with no cap of its own.
    const glass = screen.slice(screen.indexOf('const actionBtn = ('), screen.indexOf('async function uploadOne('));
    expect(glass).toContain('lg && glassOrderStyles(lg).addBtn,');
    expect(glass).toContain('lg && glassOrderStyles(lg).actionLabel,');
    expect(glass).not.toMatch(/numberOfLines|maxFontSizeMultiplier/);
    const label = screen.match(/\n {2}actionLabel: \{[^}]*\}/)?.[0] ?? '';
    expect(label).toMatch(/flexShrink: 1/);
    expect(label).toMatch(/textAlign: 'center'/);
    expect(label).not.toMatch(/numberOfLines|height:/);
  });
});
