/**
 * The phone's success-screen email and the web's are the same message
 * (phone ordering PO-1, plan 3.7).
 *
 * Since PO-2 the web success overlay (ReviewModal, success stage) builds its
 * DeliveryRequestAction input with core's deliveryRequestInputFromSubmission
 * from the PLACED order (its real method and its stored needed-by INSTANT)
 * and the submission, as the phone will. This test renders the REAL overlay,
 * captures the input it passes, and checks it against core's for the same
 * submission: field by field, and as the prepared draft, byte for byte. It
 * also pins that the overlay reads the order's instant, never the cart's
 * wall clock (a browser in another zone than the organization would mail a
 * different time).
 */
import { render } from '@testing-library/react';
import type * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  brandDeliveryRecipients,
  deliveryRequestInputFromSubmission,
  prepareDeliveryRequest as corePrepare,
  wallClockToInstant,
  type DeliveryRequestInput as CoreDeliveryRequestInput,
  type OrderSummary,
} from '@stockpilot/core';

import type { CartLineState, CatalogItem, StorefrontCharter } from '../v2/types';

import type { DeliveryRequestInput } from './storefront-logic';

const captured: Array<{ input: DeliveryRequestInput; recipients: unknown }> = [];

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('./storefront-cards', () => ({
  SfPhoto: () => <div data-testid="sf-photo" />,
  CharterTag: () => <div data-testid="sf-charter-tag" />,
  SfAddControl: () => <div data-testid="sf-add-control" />,
}));
// The overlay's real props reach this stand-in unchanged.
vi.mock('./delivery-request-action', () => ({
  default: (props: { input: DeliveryRequestInput; recipients: unknown }) => {
    captured.push(props);
    return null;
  },
}));

import { ReviewModal } from './storefront-overlays';

const ROUTING = {
  to: 'warehouse@example.org',
  cc: 'ops@example.org',
  toName: 'Warehouse',
  ccName: 'Operations',
};

function item(id: string, name: string, sku: string): CatalogItem {
  return {
    id,
    sku,
    name,
    warehouseId: 'a0a0a0a0-0000-4000-8000-000000000001',
    quantityOnHand: 100,
    reservedQuantity: 0,
    itemType: null,
    categoryId: null,
    categoryName: null,
    charterId: null,
    charterName: null,
    charterCode: null,
    rackLabel: '16-B',
    imageUrl: null,
    lqip: null,
    price: 12.5,
    reorderPoint: 0,
  };
}

const POLO = item('0a0a0a0a-0000-4000-8000-00000000000a', "ACE Polo (Women's)", 'APP-POLO-W');
const PLANNER = item('0b0b0b0b-0000-4000-8000-00000000000b', 'ACE Weekly Planner', 'PLN-001');
const SITE: StorefrontCharter = {
  id: 'c0c0c0c0-0000-4000-8000-000000000001',
  name: 'ALP Elmont',
  code: 'ALP-ELM',
  address: { line1: '1200 Test Ave', city: 'Ashton', region: 'California', postalCode: '93612' },
};
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

interface Submission {
  method: 'pickup' | 'delivery';
  onBehalfOf: { name: string; email: string } | null;
  neededBy: string;
  notes: string;
  lines: CartLineState[];
}

/** The overlay as orders-storefront.tsx renders it for this submission, and
 *  the order the server would answer with. */
function renderBoth(sub: Submission) {
  captured.length = 0;
  const itemMap = new Map([
    [POLO.id, POLO],
    [PLANNER.id, PLANNER],
  ]);
  const viewerLabel = 'Carsten Hartley-Fowler';
  const viewerEmail = 'carsten@example.org';
  const destination = sub.method === 'delivery' ? SITE : null;
  const order = { id: 'b3f1c2d4-1111-4222-8333-444455556666', orderNumber: 49 };
  const unitCount = sub.lines.reduce((s, l) => s + l.quantity, 0);
  const at = sub.neededBy ? wallClockToInstant(sub.neededBy, ZONE) : null;
  const summary: OrderSummary = {
    id: order.id,
    orderNumber: order.orderNumber,
    orderLabel: 'SO-000049',
    status: 'pending_approval',
    warehouseId: POLO.warehouseId,
    fulfillmentType: sub.method,
    deliveryCharterId: destination?.id ?? null,
    neededBy: at === null ? null : new Date(at).toISOString(),
    lineCount: sub.lines.length,
    unitCount,
    createdAt: '2026-10-03T16:00:00.000Z',
    requestedFor: sub.onBehalfOf ? { self: false, ...sub.onBehalfOf } : { self: true },
  };
  const props: React.ComponentProps<typeof ReviewModal> = {
    stage: 'success',
    lines: sub.lines,
    itemMap,
    notes: sub.notes,
    summary: {
      warehouseName: 'Warehouse A',
      method: sub.method,
      deliverTo: sub.method === 'pickup' ? 'Warehouse A will-call desk' : SITE.name,
      requestedFor: sub.onBehalfOf?.name ?? viewerLabel,
      requesterEmail: sub.onBehalfOf?.email ?? viewerEmail,
      orgTimezone: ZONE,
    },
    neededBy: sub.neededBy,
    destination,
    deliveryRecipients: ROUTING,
    submitting: false,
    submitted: { order: summary, replay: false, viaWithdraw: false },
    viewerLabel,
    viewerEmail,
    onClose: vi.fn(),
    onConfirm: vi.fn(),
    onViewOrder: vi.fn(),
    onDone: vi.fn(),
  };
  render(<ReviewModal {...props} />);
  expect(captured).toHaveLength(1);
  const web = captured[0]!;

  const recipients = brandDeliveryRecipients(ROUTING);
  const phone = deliveryRequestInputFromSubmission(
    summary,
    {
      warehouseName: 'Warehouse A',
      destination: SITE,
      viewerLabel,
      viewerEmail,
      orgTimezone: ZONE,
      notes: sub.notes,
      lines: sub.lines,
      itemMap: new Map([...itemMap].map(([id, it]) => [id, { name: it.name, sku: it.sku }])),
    },
    recipients,
  );
  return { web, phone, recipients };
}

function expectSameMessage(
  web: { input: DeliveryRequestInput; recipients: unknown },
  phone: CoreDeliveryRequestInput,
) {
  const recipients = brandDeliveryRecipients(web.recipients as typeof ROUTING);
  // Field by field. The overlay's itemMap holds the whole catalog row; the
  // message reads only name and sku, so those are what is compared.
  const { neededByLocal: webNeeded, itemMap: webItems, ...webRest } = web.input;
  const {
    neededByLocal: phoneNeeded,
    itemMap: phoneItems,
    recipients: phoneRecipients,
    ...phoneRest
  } = phone;
  expect(phoneRest).toEqual(webRest);
  expect(phoneRecipients).toEqual(recipients);
  for (const [id, it] of webItems)
    expect(phoneItems.get(id)).toEqual({ name: it.name, sku: it.sku });
  // The same instant: the overlay's wall clock read as the browser reads it.
  expect(phoneNeeded === '' ? '' : new Date(phoneNeeded).getTime()).toBe(
    webNeeded === '' ? '' : new Date(webNeeded).getTime(),
  );
  // And the same email, byte for byte.
  const a = corePrepare({ ...web.input, recipients });
  const b = corePrepare(phone);
  expect(b.draft.subject).toBe(a.draft.subject);
  expect(b.draft.body).toBe(a.draft.body);
  expect(b).toEqual(a);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('the success email: core deliveryRequestInputFromSubmission matches the web overlay', () => {
  it('a delivery for oneself, with a needed-by and notes', () => {
    const { web, phone } = renderBoth({
      method: 'delivery',
      onBehalfOf: null,
      neededBy: '2026-10-05T10:00',
      notes: 'Please stage these by Friday.',
      lines: [
        { itemId: POLO.id, quantity: 5 },
        { itemId: PLANNER.id, quantity: 2 },
      ],
    });
    expectSameMessage(web, phone);
    expect(phone.fulfillmentType).toBe('delivery');
    expect(phone.destination).toEqual(SITE);
  });

  it('a pickup on behalf of someone, with no needed-by', () => {
    const { web, phone } = renderBoth({
      method: 'pickup',
      onBehalfOf: { name: 'Pixie Quill', email: 'pixie@example.org' },
      neededBy: '',
      notes: '',
      lines: [{ itemId: POLO.id, quantity: 1 }],
    });
    expectSameMessage(web, phone);
    expect(phone.fulfillmentType).toBe('pickup');
    expect(phone.destination).toBeNull();
    expect(phone.requestedFor).toBe('Pixie Quill');
  });

  it('a late-evening needed-by keeps its day', () => {
    const { web, phone } = renderBoth({
      method: 'delivery',
      onBehalfOf: { name: 'Pixie Quill', email: 'pixie@example.org' },
      neededBy: '2026-12-31T23:30',
      notes: 'Last day of the year.',
      lines: [{ itemId: PLANNER.id, quantity: 12 }],
    });
    expectSameMessage(web, phone);
  });
});

describe("the overlay reads the PLACED order, not the cart", () => {
  it('the needed-by is the order instant even when the cart wall clock says otherwise', () => {
    captured.length = 0;
    const itemMap = new Map([[POLO.id, POLO]]);
    const summary: OrderSummary = {
      id: 'b3f1c2d4-1111-4222-8333-444455556666',
      orderNumber: 49,
      orderLabel: 'SO-000049',
      status: 'pending_approval',
      warehouseId: POLO.warehouseId,
      fulfillmentType: 'pickup',
      deliveryCharterId: null,
      neededBy: '2026-10-05T17:00:00.000Z',
      lineCount: 1,
      unitCount: 1,
      createdAt: '2026-10-03T16:00:00.000Z',
      requestedFor: { self: true },
    };
    render(
      <ReviewModal
        stage="success"
        lines={[{ itemId: POLO.id, quantity: 1 }]}
        itemMap={itemMap}
        notes=""
        summary={{
          warehouseName: 'Warehouse A',
          method: 'delivery',
          deliverTo: SITE.name,
          requestedFor: 'Carsten',
          requesterEmail: 'carsten@example.org',
          orgTimezone: 'America/Los_Angeles',
        }}
        neededBy="2026-10-05T03:00"
        destination={SITE}
        deliveryRecipients={ROUTING}
        submitting={false}
        submitted={{ order: summary, replay: false, viaWithdraw: false }}
        viewerLabel="Carsten"
        viewerEmail="carsten@example.org"
        onClose={vi.fn()}
        onConfirm={vi.fn()}
        onViewOrder={vi.fn()}
        onDone={vi.fn()}
      />,
    );
    const web = captured[0]!;
    expect(web.input.neededByLocal).toBe('2026-10-05T17:00:00.000Z');
    // The order is a pickup, whatever the setup bar shows: no destination.
    expect(web.input.fulfillmentType).toBe('pickup');
    expect(web.input.destination).toBeNull();
  });
});

// ── Against the message the page sent BEFORE PO-2 (review round 1) ──────────
//
// The comparison above is core against the overlay, which now builds its input
// WITH core, so it holds by construction. This block compares against the
// input origin/main's overlay built (storefront-overlays.tsx at dcdb7ae8,
// the success stage's DeliveryRequestAction props, with the summary
// orders-storefront.tsx passed it), written out field for field: the cart's
// method, site, requester and WALL CLOCK needed-by, untouched by the server.
// The prepared email must be the same, byte for byte, for every case the
// page can send (the organization's zone being the browser's, as at ACE).
function inputBeforePo2(sub: Submission, viewerLabel: string, viewerEmail: string) {
  const itemMap = new Map([
    [POLO.id, POLO],
    [PLANNER.id, PLANNER],
  ]);
  return {
    orderId: 'b3f1c2d4-1111-4222-8333-444455556666',
    orderNumber: 49,
    fulfillmentType: sub.method,
    warehouseName: 'Warehouse A',
    destination: sub.method === 'delivery' ? SITE : null,
    requestedFor: sub.onBehalfOf?.name ?? viewerLabel,
    requesterEmail: sub.onBehalfOf?.email ?? viewerEmail,
    neededByLocal: sub.neededBy,
    orgTimezone: ZONE,
    notes: sub.notes,
    lines: sub.lines,
    itemMap,
  };
}

describe('the success email is the message the page sent before PO-2', () => {
  const cases: Array<[string, Submission]> = [
    [
      'a delivery for oneself, with a needed-by and notes',
      {
        method: 'delivery',
        onBehalfOf: null,
        neededBy: '2026-10-05T10:00',
        notes: 'Please stage these by Friday.',
        lines: [
          { itemId: POLO.id, quantity: 5 },
          { itemId: PLANNER.id, quantity: 2 },
        ],
      },
    ],
    [
      'a pickup on behalf of someone, with no needed-by',
      {
        method: 'pickup',
        onBehalfOf: { name: 'Pixie Quill', email: 'pixie@example.org' },
        neededBy: '',
        notes: '',
        lines: [{ itemId: POLO.id, quantity: 1 }],
      },
    ],
    [
      'a delivery on behalf of someone, late on the last day of the year',
      {
        method: 'delivery',
        onBehalfOf: { name: 'Pixie Quill', email: 'pixie@example.org' },
        neededBy: '2026-12-31T23:30',
        notes: 'Last day of the year.',
        lines: [{ itemId: PLANNER.id, quantity: 12 }],
      },
    ],
    [
      'a delivery for oneself in the small hours, two lines, notes on two lines',
      {
        method: 'delivery',
        onBehalfOf: null,
        neededBy: '2026-11-02T00:15',
        notes: 'Side door.\nAsk for Ms. Rivera.',
        lines: [
          { itemId: PLANNER.id, quantity: 3 },
          { itemId: POLO.id, quantity: 40 },
        ],
      },
    ],
  ];
  it.each(cases)('%s', (_label, sub) => {
    const { web, recipients } = renderBoth(sub);
    const before = corePrepare({
      ...inputBeforePo2(sub, 'Carsten Hartley-Fowler', 'carsten@example.org'),
      recipients,
    });
    const now = corePrepare({ ...web.input, recipients });
    expect(now.draft.subject).toBe(before.draft.subject);
    expect(now.draft.body).toBe(before.draft.body);
    expect(now).toEqual(before);
  });
});
