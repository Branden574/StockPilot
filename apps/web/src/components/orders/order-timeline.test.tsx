import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// F2-2: the order's timeline names a hold by what started it (an approver
// adding items or raising a line tops up the WHOLE order at once, so the label
// says what started it, never that only the new units were held; "Hold
// available stock" is the manual one) and says what was held in core's words.
// No costs, no raw metadata.

const auditRows = vi.hoisted(() => ({ current: [] as unknown[] }));

/** How many times the timeline built a Supabase client (L89: none when the
 *  viewer cannot see activity). A plain counter: the global afterEach resets
 *  every mock's implementation. */
const clientBuilds = vi.hoisted(() => ({ count: 0 }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => {
    clientBuilds.count += 1;
    const chain = (data: unknown) => {
      const self: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'or', 'filter', 'order', 'in']) self[m] = () => self;
      self.then = (resolve: (v: unknown) => void) => resolve({ data, error: null });
      return self;
    };
    return {
      from: (table: string) =>
        table === 'audit_logs' ? chain(auditRows.current) : chain([{ id: 'u1', full_name: 'Dana Diaz', email: 'd@x.test' }]),
      auth: { getUser: async () => ({ data: { user: { email: 'd@x.test' } } }) },
    };
  }),
}));
/** Whether the viewer is a platform admin (the raw metadata disclosure). A
 *  plain flag, not a mock implementation, for the reason above. */
const platformAdmin = vi.hoisted(() => ({ on: false }));
vi.mock('@/lib/auth/platform-admin', () => ({ isPlatformAdmin: () => platformAdmin.on }));
vi.mock('@/components/ui/local-datetime', () => ({ LocalDateTime: () => null }));

import { OrderTimeline } from './order-timeline';

function stockHeld(id: string, after: Record<string, unknown>) {
  return {
    id,
    event: 'order.stock_held',
    created_at: '2026-09-28T17:00:00Z',
    user_id: 'u1',
    metadata: { entity_type: 'order_request', entity_id: 'order-1', after },
  };
}

async function renderTimeline(rows: unknown[]) {
  auditRows.current = rows;
  render(await OrderTimeline({ orderId: 'order-1', organizationId: 'org-1', canReadActivity: true }));
}

describe('OrderTimeline — stock held (F2-2)', () => {
  it('names the hold by what started it, and says what was held and what is still short', async () => {
    await renderTimeline([
      stockHeld('a', {
        trigger: 'lines_added',
        held: [{ itemId: 'i1', added: 8 }],
        stillShort: [{ itemId: 'i2', quantity: 6 }],
        hiddenHeldItems: 0,
        hiddenShortItems: 0,
      }),
      stockHeld('b', { trigger: 'line_raised', held: [{ itemId: 'i1', added: 1 }], stillShort: [], hiddenHeldItems: 0, hiddenShortItems: 0 }),
      stockHeld('c', {
        trigger: 'manual',
        held: [{ itemId: 'i1', added: 2 }, { itemId: 'i2', added: 3 }],
        stillShort: [],
        hiddenHeldItems: 0,
        hiddenShortItems: 0,
      }),
    ]);

    // What started it, not a claim that only the added or raised units were
    // held: the top-up holds anything on the order not yet held.
    expect(screen.getByText('Stock held after items were added')).toBeInTheDocument();
    expect(
      screen.getByText('Held 8 more units for this order. 6 units are still short: there is no free stock to hold for them.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Stock held after a quantity was raised')).toBeInTheDocument();
    expect(screen.queryByText(/for added items|for a raised quantity/)).toBeNull();
    expect(screen.getByText('Held 1 more unit for this order.')).toBeInTheDocument();
    expect(screen.getByText('Stock held')).toBeInTheDocument();
    expect(screen.getByText('Held 5 more units for this order.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/cost|itemId|\{/i);
  });

  it("items the holder couldn't see are counted, never numbered", async () => {
    await renderTimeline([
      stockHeld('a', { trigger: 'manual', held: [], stillShort: [], hiddenHeldItems: 1, hiddenShortItems: 1 }),
    ]);
    expect(
      screen.getByText("Stock was held for 1 item that isn't visible to you. 1 item that isn't visible to you is still short."),
    ).toBeInTheDocument();
  });

  it('an entry it cannot read is described without numbers, never guessed', async () => {
    await renderTimeline([stockHeld('a', { trigger: 'surprise', held: 'nope' })]);

    expect(screen.getByText('Stock held')).toBeInTheDocument();
    expect(screen.getByText('Stock was held for this order.')).toBeInTheDocument();
  });
});

// F2-4: a needed-by change reads as core's label, both dates in the ORG's zone
// (the page's, never the server's UTC), and the reason the approver gave, as
// OrderRequestsService.reviseNeededBy writes it (metadata from, to, reason).
describe('OrderTimeline — needed-by date changed (F2-4)', () => {
  function revised(id: string, md: Record<string, unknown>) {
    return {
      id,
      event: 'order_request.needed_by_revised',
      created_at: '2026-09-29T17:00:00Z',
      user_id: 'u1',
      metadata: { entity_type: 'order_request', entity_id: 'order-1', ...md },
    };
  }

  async function renderIn(rows: unknown[], timeZone?: string) {
    auditRows.current = rows;
    render(
      await OrderTimeline({ orderId: 'order-1', organizationId: 'org-1', timeZone, canReadActivity: true }),
    );
  }

  it("says what changed, from and to, in the org's zone, with the reason", async () => {
    await renderIn(
      [
        revised('a', {
          from: '2026-10-01T21:00:00.000Z',
          to: '2026-10-03T21:00:00.000Z',
          reason: 'The school pushed the event back',
          schedule: 'moved',
          event_id: 'ev-1',
        }),
      ],
      'America/New_York',
    );

    expect(screen.getByText('Needed-by date changed')).toBeInTheDocument();
    // 21:00Z is 5:00 PM in New York (the zone passed), not 9:00 PM UTC.
    expect(screen.getByText('Thu, Oct 1, 5:00 PM → Sat, Oct 3, 5:00 PM')).toBeInTheDocument();
    expect(screen.getByText('Reason: The school pushed the event back')).toBeInTheDocument();
    // Internal ids and the Schedule outcome's code are not shown.
    expect(document.body.textContent).not.toMatch(/ev-1|moved\b|\{/);
  });

  it('an order that had no date: "Set to"; with no zone, core\'s default', async () => {
    await renderIn([revised('a', { from: null, to: '2026-10-03T21:00:00.000Z', reason: 'First date' })]);
    expect(screen.getByText('Set to Sat, Oct 3, 2:00 PM')).toBeInTheDocument();
  });

  it('an entry it cannot read says only the label and the reason, never a guessed date', async () => {
    await renderIn([revised('a', { from: 'soon', to: 42, reason: 'Moved' })], 'America/Los_Angeles');
    expect(screen.getByText('Needed-by date changed')).toBeInTheDocument();
    expect(screen.getByText('Reason: Moved')).toBeInTheDocument();
    expect(screen.queryByText(/→|Set to/)).toBeNull();
  });
});

// F2-5: draft POs made for what the order was short read as core's label and
// say which drafts, for how many items and units, as
// OrderReadinessService.draftShortfallPos writes the entry (purchase_order_ids,
// po_numbers, lines {item_id, quantity, purchase_order_id}; never a cost).
describe('OrderTimeline — draft PO created for the shortfall (F2-5)', () => {
  function drafted(id: string, md: Record<string, unknown>) {
    return {
      id,
      event: 'order_request.shortfall_po_drafted',
      created_at: '2026-09-30T17:00:00Z',
      user_id: 'u1',
      metadata: { entity_type: 'order_request', entity_id: 'order-1', ...md },
    };
  }

  it("names the drafts, how many items and units, and that drafts are not sent", async () => {
    await renderTimeline([
      drafted('a', {
        purchase_order_ids: ['po-1', 'po-2'],
        po_numbers: ['PO-2026-0050', 'PO-2026-0051'],
        lines: [
          { item_id: 'i1', quantity: 8, purchase_order_id: 'po-1' },
          { item_id: 'i2', quantity: 2.5, purchase_order_id: 'po-1' },
          { item_id: 'i3', quantity: 5, purchase_order_id: 'po-2' },
        ],
      }),
      drafted('b', {
        purchase_order_ids: ['po-3'],
        po_numbers: ['PO-2026-0052'],
        lines: [{ item_id: 'i4', quantity: 1, purchase_order_id: 'po-3' }],
      }),
    ]);

    expect(screen.getAllByText('Draft PO created for the shortfall')).toHaveLength(2);
    expect(
      screen.getByText('2 draft POs for 3 items, 15.5 units: PO-2026-0050, PO-2026-0051. Drafts are not sent.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Draft PO-2026-0052 for 1 item, 1 unit. Drafts are not sent.')).toBeInTheDocument();
    // No ids, costs or raw metadata.
    expect(document.body.textContent).not.toMatch(/po-1|i1\b|cost|\{/i);
  });

  it('an entry it cannot read says only the label, never a guessed number', async () => {
    await renderTimeline([drafted('a', { po_numbers: 'PO-1', lines: [{ item_id: 'i1', quantity: 'many' }] })]);
    expect(screen.getByText('Draft PO created for the shortfall')).toBeInTheDocument();
    expect(screen.queryByText(/Drafts are not sent/)).toBeNull();
  });
});

// L89: audit_logs is readable only with activity_logs:read, which staff and
// viewers lack by default, so a requester without it saw "No events yet." on
// an order with a full history. The timeline now says why it is empty, and
// reads nothing it cannot see.
describe('OrderTimeline — a viewer who cannot see activity (L89)', () => {
  // Review (2026-10-05): the permission is named "View audit log" on the
  // roles page and the page is "Audit log" in the sidebar; nothing is called
  // "activity", so a requester had nothing to ask an admin for.
  it('says only people who can view the audit log can see the history, and reads nothing', async () => {
    clientBuilds.count = 0;
    auditRows.current = [stockHeld('a', { trigger: 'manual', held: [], stillShort: [], hiddenHeldItems: 0, hiddenShortItems: 0 })];
    render(await OrderTimeline({ orderId: 'order-1', organizationId: 'org-1', canReadActivity: false }));

    expect(
      screen.getByText("Only people who can view the audit log can see this order's history."),
    ).toBeInTheDocument();
    expect(screen.queryByText('No events yet.')).toBeNull();
    expect(clientBuilds.count).toBe(0);
  });

  it('someone who can see activity still gets "No events yet." on an order with no history', async () => {
    await renderTimeline([]);
    expect(screen.getByText('No events yet.')).toBeInTheDocument();
  });
});

// Small fixes slice 2 review: approve_partial records order_request.approved
// too, and may have reserved only part of the order, or nothing at all. The
// line under every approval said "Stock reserved — ...", so a partial approval
// that reserved nothing read as reserved to anyone reading the timeline.
describe('OrderTimeline — an approval claims no reservation', () => {
  it('says the order was approved, not that stock was reserved', async () => {
    await renderTimeline([
      {
        id: 'ap',
        event: 'order_request.approved',
        created_at: '2026-10-05T17:00:00Z',
        user_id: 'u1',
        metadata: { entity_type: 'order_request', entity_id: 'order-1' },
      },
    ]);
    expect(screen.getByText('Approved — the order entered the fulfillment pipeline.')).toBeInTheDocument();
    expect(screen.queryByText(/Stock reserved/)).not.toBeInTheDocument();
  });
});

describe('OrderTimeline — an exchange replacement (returns RX-2)', () => {
  const row = (id: string, event: string, extra: Record<string, unknown>) => ({
    id,
    event,
    created_at: '2026-10-05T17:00:00Z',
    user_id: 'u1',
    metadata: { entity_type: 'order_request', entity_id: 'order-1', ...extra },
  });

  it('names its RMA: created at a revision, approved with the exchange, released, received, cancelled from the RMA', async () => {
    const link = { replacementForReturnId: 'rma-1', returnNumber: 'RMA-20261005-ABC123', originalOrderId: 'orig' };
    await renderTimeline([
      row('a', 'order_request.created', { ...link, revision: 2 }),
      row('b', 'order_request.approved', { ...link, revision: 2 }),
      row('c', 'order_request.released_early', { ...link, reason: 'Swap at delivery: the driver collects the returned item.' }),
      row('d', 'order_request.return_received', link),
      row('e', 'order_request.cancelled', { ...link, via: 'return.replacement_cancelled' }),
    ]);
    // Re-pinned by fix round 1 (verification L6; claim kept): a changed or
    // re-issued replacement says so, never the internal revision number.
    expect(screen.getByText('Created as exchange replacement for RMA-20261005-ABC123 (after a change)')).toBeInTheDocument();
    expect(screen.getByText('Created by the exchange approval; its items come from the RMA.')).toBeInTheDocument();
    expect(screen.getByText('Approved with the exchange (RMA-20261005-ABC123)')).toBeInTheDocument();
    expect(screen.getByText('Released before the return')).toBeInTheDocument();
    expect(screen.getByText('Returned item received')).toBeInTheDocument();
    expect(screen.getByText('Cancelled from RMA-20261005-ABC123')).toBeInTheDocument();
    expect(screen.queryByText('Waiting for a manager to review and approve.')).toBeNull();
  });

  it('a first revision says no revision', async () => {
    await renderTimeline([row('a', 'order_request.created', { replacementForReturnId: 'rma-1', returnNumber: 'RMA-1', revision: 1 })]);
    expect(screen.getByText('Created as exchange replacement for RMA-1')).toBeInTheDocument();
  });

  // RX-4 fix round 1 (desk check people L3): "Close the rest" and the RMA
  // cancel's close write order.closed_partial on the replacement; it names
  // its RMA like the other entries, and says what the close means.
  it('a rest closed from the RMA names it and says what was kept; an ordinary close-partial is unchanged', async () => {
    const link = { replacementForReturnId: 'rma-1', returnNumber: 'RMA-20261005-ABC123' };
    await renderTimeline([
      row('a', 'order.closed_partial', { ...link, via: 'return.replacement_closed' }),
      row('b', 'order.closed_partial', { replacementForReturnId: 'rma-2', via: 'return.cancelled' }),
    ]);
    expect(screen.getByText('Rest closed from RMA-20261005-ABC123')).toBeInTheDocument();
    expect(screen.getByText('Rest closed from its RMA')).toBeInTheDocument();
    expect(screen.getAllByText('What was handed over stays. The rest will not be sent.')).toHaveLength(2);
    expect(screen.queryByText('Closed partial')).toBeNull();
  });

  it('an ordinary order closed as delivered-partial keeps its label and no exchange words', async () => {
    await renderTimeline([row('a', 'order.closed_partial', {})]);
    expect(screen.getByText('Closed partial')).toBeInTheDocument();
    expect(screen.queryByText('What was handed over stays. The rest will not be sent.')).toBeNull();
  });
});

// Redesign P4.B1: the history sits on the shared rail (Timeline +
// TimelineEntry): each event one entry with its label, who did it and its
// detail lines, in the order the audit log returned them.
describe('OrderTimeline — on the shared history rail (P4.B1)', () => {
  it('draws one rail entry per event with the label, the actor and the detail lines', async () => {
    await renderTimeline([
      {
        id: 'e1',
        event: 'order_request.created',
        created_at: '2026-09-28T17:00:00Z',
        user_id: 'u1',
        metadata: { entity_type: 'order_request', entity_id: 'order-1' },
      },
      stockHeld('e2', { trigger: 'manual', held: 4, requested: 4, items: 1 }),
    ]);
    const rail = document.querySelector('[data-slot="timeline"]');
    expect(rail).not.toBeNull();
    expect(rail!.tagName).toBe('OL');
    const entries = rail!.querySelectorAll('[data-slot="timeline-entry"]');
    expect(entries).toHaveLength(2);
    expect(entries[0]).toHaveTextContent('Dana Diaz');
    expect(entries[1]).toHaveTextContent('Dana Diaz');
    // No raw metadata for anyone who is not a platform admin.
    expect(screen.queryByText(/Raw event/)).toBeNull();
  });

  it('a viewer who cannot see activity still gets the sentence alone, outside any rail', async () => {
    render(
      await OrderTimeline({ orderId: 'order-1', organizationId: 'org-1', canReadActivity: false }),
    );
    expect(document.querySelector('[data-slot="timeline"]')).toBeNull();
  });

  it("a platform admin's raw event sits inside its entry, its summary in the muted ink at full strength", async () => {
    platformAdmin.on = true;
    try {
      await renderTimeline([
        stockHeld('e1', { trigger: 'manual', held: 4, requested: 4, items: 1 }),
      ]);
      const summary = screen.getByText('Raw event · platform admin');
      expect(summary.tagName).toBe('SUMMARY');
      expect(summary.closest('[data-slot="timeline-entry"]')).not.toBeNull();
      // A 70 % opacity on the muted ink fell under the 4.5:1 text contrast.
      expect(summary.className).not.toMatch(/(^|\s)opacity-/);
      expect(summary.closest('details')!.className).toContain('text-muted-foreground');
    } finally {
      platformAdmin.on = false;
    }
  });
});

// B22: the only writer of order_request.status_changed since 2026-07-09 is the
// paper hand-over (OrderRequestsService.confirmPhysicalSignature, for the web
// and the phone): its row carries signatureMethod 'physical', signerName and
// the status the hand-over left, with before and after null. The entry read
// "Status changed" with no detail, because the detail branch looked for
// before.status and after.status, which no writer ever wrote. The legacy
// setStatus (deleted 2026-05-15) wrote after.from and after.to.
describe('OrderTimeline — a paper hand-over and the legacy status change (B22)', () => {
  const statusChanged = (id: string, md: Record<string, unknown>) => ({
    id,
    event: 'order_request.status_changed',
    created_at: '2026-10-05T17:00:00Z',
    user_id: 'u1',
    metadata: {
      entity_type: 'order_request',
      entity_id: 'order-1',
      warehouse_id: null,
      before: null,
      after: null,
      reason: null,
      ...md,
    },
  });
  const paper = (id: string, status: unknown, signerName: unknown = 'Pat Receiver') =>
    statusChanged(id, { signatureMethod: 'physical', signerName, status });

  it('says a physical signature was recorded, who signed the paper, and that the order is completed', async () => {
    await renderTimeline([paper('a', 'completed')]);
    expect(screen.getByText('Physical signature recorded')).toBeInTheDocument();
    expect(screen.getByText('Signed on paper by Pat Receiver.')).toBeInTheDocument();
    expect(screen.getByText('The order is marked completed.')).toBeInTheDocument();
    expect(screen.queryByText('Status changed')).toBeNull();
    // The one who recorded it is the entry's actor.
    expect(document.querySelector('[data-slot="timeline-entry"]')).toHaveTextContent('Dana Diaz');
  });

  it("a short paper hand-over says the rest stays on backorder, in the sign page's words", async () => {
    await renderTimeline([paper('a', 'backordered')]);
    expect(screen.getByText('Physical signature recorded')).toBeInTheDocument();
    expect(
      screen.getByText('What was handed over is recorded. The rest stays on backorder.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('The order is marked completed.')).toBeNull();
  });

  it('a signer whose name ends with a full stop gets no second one', async () => {
    await renderTimeline([paper('a', 'completed', '  Pat Receiver Jr. ')]);
    expect(screen.getByText('Signed on paper by Pat Receiver Jr.')).toBeInTheDocument();
  });

  it('a status or a signer it cannot read claims nothing beyond the paper signature', async () => {
    await renderTimeline([paper('a', 'surprise', '   '), paper('b', null, 42)]);
    expect(screen.getAllByText('Physical signature recorded')).toHaveLength(2);
    expect(screen.getAllByText('Signed on paper.')).toHaveLength(2);
    expect(screen.queryByText(/marked completed|on backorder|surprise|42/)).toBeNull();
  });

  it('a legacy status change says from and to in the status words', async () => {
    await renderTimeline([
      statusChanged('a', { after: { from: 'approved', to: 'packing_slip_generated' } }),
      statusChanged('b', { after: { from: 'packing_slip_generated', to: 'staged_for_delivery' } }),
    ]);
    expect(screen.getAllByText('Status changed')).toHaveLength(2);
    expect(screen.getByText('Approved → Packaging.')).toBeInTheDocument();
    expect(screen.getByText('Packaging → Ready.')).toBeInTheDocument();
  });

  it('a status change with nothing it can read stays a bare Status changed, never a guessed detail', async () => {
    await renderTimeline([statusChanged('a', {})]);
    expect(screen.getByText('Status changed')).toBeInTheDocument();
    expect(screen.queryByText(/→|Signed on paper/)).toBeNull();
  });

  it('a digital signature keeps its own entry', async () => {
    await renderTimeline([
      {
        id: 'd',
        event: 'order.signature_collected',
        created_at: '2026-10-05T17:00:00Z',
        user_id: null,
        metadata: {
          entity_type: 'order_request',
          entity_id: 'order-1',
          signatureMethod: 'digital',
          via: 'link',
        },
      },
    ]);
    expect(screen.getByText('Signature collected')).toBeInTheDocument();
    expect(screen.getByText('Signature captured at hand-over.')).toBeInTheDocument();
    expect(screen.queryByText('Physical signature recorded')).toBeNull();
  });
});
// B94 (migration 0515): removing a member releases the orders they were picking
// and the deliveries assigned to them, and the release writes the order's
// history rows itself: order.picking_released and order.delivery_unassigned,
// with metadata.cause (member_removed, member_left or act_as_seat_ended) and
// reason null. The history says why in words, never the slug; a delivery says
// who can move it on from where it stands; and the support session's rows,
// which name no actor, read "System", never "Public".
describe('OrderTimeline — work released when a member leaves (B94)', () => {
  function released(
    id: string,
    event: 'order.picking_released' | 'order.delivery_unassigned',
    md: Record<string, unknown>,
    userId: string | null = 'u1',
  ) {
    return {
      id,
      event,
      created_at: '2026-11-02T17:00:00Z',
      user_id: userId,
      metadata: { entity_type: 'order_request', entity_id: 'order-1', reason: null, ...md },
    };
  }

  it('names a cleared driver, and says a manager can assign one while the order is staged for delivery', async () => {
    await renderTimeline([
      released('a', 'order.delivery_unassigned', {
        cause: 'member_removed',
        status: 'staged_for_delivery',
      }),
    ]);
    expect(screen.getByText('Delivery driver cleared')).toBeInTheDocument();
    expect(
      screen.getByText(
        'No driver is assigned now. A manager can assign one while the order is staged for delivery.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Released because the person was removed from the organization.'),
    ).toBeInTheDocument();
  });

  it('for a delivery already on its way, says who can finish the hand-over instead', async () => {
    await renderTimeline([
      released('a', 'order.delivery_unassigned', { cause: 'member_removed', status: 'in_transit' }),
    ]);
    expect(screen.getByText('No driver is assigned now.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'A manager, or anyone who can approve orders here, can finish the hand-over.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/while the order is staged for delivery/)).toBeNull();
  });

  it('says why a pick was released, for each cause, in words', async () => {
    await renderTimeline([
      released('a', 'order.picking_released', { cause: 'member_removed' }),
      released('b', 'order.picking_released', { cause: 'member_left' }),
      released('c', 'order.picking_released', { cause: 'act_as_seat_ended' }, null),
    ]);
    expect(screen.getAllByText('Picking released')).toHaveLength(3);
    expect(
      screen.getByText('Released because the person was removed from the organization.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Released because the person left the organization.')).toBeInTheDocument();
    expect(
      screen.getByText('Released when a StockPilot support session ended.'),
    ).toBeInTheDocument();
  });

  it('says why reopening picking released a picker who has left the workspace (0521)', async () => {
    await renderTimeline([
      released('a', 'order.picking_released', { cause: 'picker_not_member' }),
    ]);
    expect(
      screen.getByText(
        'Released when picking was reopened, because the picker is no longer in this workspace.',
      ),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/picker_not_member|Reason:/);
  });

  it('never prints the cause slug or a Reason line, and the support session reads System, not Public', async () => {
    await renderTimeline([
      released('a', 'order.picking_released', { cause: 'member_removed' }),
      released(
        'b',
        'order.delivery_unassigned',
        { cause: 'act_as_seat_ended', status: 'staged_for_delivery' },
        null,
      ),
    ]);
    expect(document.body.textContent).not.toMatch(/member_removed|act_as_seat_ended|Reason:/);
    const entries = document.querySelectorAll('[data-slot="timeline-entry"]');
    expect(entries[1]).toHaveTextContent('System');
    expect(entries[1]).not.toHaveTextContent('Public');
  });

  it('an ordinary release by a picker keeps its one line, with no cause line', async () => {
    await renderTimeline([
      {
        id: 'a',
        event: 'order.picking_released',
        created_at: '2026-11-02T17:00:00Z',
        user_id: 'u1',
        metadata: { entity_type: 'order_request', entity_id: 'order-1' },
      },
    ]);
    expect(
      screen.getByText('The picking lock was released — any teammate can claim it now.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Released (because|when)/)).toBeNull();
  });
});

describe('OrderTimeline — return request drafted (F14)', () => {
  function drafted(id: string, md: Record<string, unknown>) {
    return {
      id,
      event: 'order.return_request_drafted',
      created_at: '2026-11-10T17:00:00Z',
      user_id: 'u1',
      metadata: { entity_type: 'order_request', entity_id: 'order-1', ...md },
    };
  }

  it('says a draft was opened for the return, and that StockPilot did not send it', async () => {
    await renderTimeline([
      drafted('a', { return_number: 'RMA-20261110-AB12CD', is_condensed: false, surface: 'order' }),
    ]);
    expect(screen.getByText('Return request drafted')).toBeInTheDocument();
    expect(
      screen.getByText('A prefilled draft was opened for RMA-20261110-AB12CD — StockPilot did not send it.'),
    ).toBeInTheDocument();
    // Never the raw metadata, and never a claim that anything was sent.
    expect(document.body.textContent).not.toMatch(/is_condensed|surface|\{|ticket/i);
  });

  it('an entry with no return number says only that a draft was opened', async () => {
    await renderTimeline([drafted('a', {})]);
    expect(screen.getByText('A prefilled draft was opened — StockPilot did not send it.')).toBeInTheDocument();
  });
});
