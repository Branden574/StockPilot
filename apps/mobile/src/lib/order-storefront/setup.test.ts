import { describe, expect, it } from 'vitest';

import { CHECKOUT_REQUESTERS_NONE_COPY, CHECKOUT_REQUESTERS_NO_MATCH_COPY, type OrderCatalogAnswer } from '@stockpilot/core';

import {
  PHOTO_REFRESH_MS,
  catalogIsStale,
  catalogItems,
  clockLabel,
  orderClockLabel,
  earmarkLabel,
  initialShipFrom,
  matchRequesters,
  PHOTO_VISIT_REREAD_MS,
  photosDueOnVisit,
  photosNeedRefresh,
  quantityFromField,
  requesterListNote,
  requesterRowValue,
  siteAddressLines,
  siteLabel,
} from './setup';

const W = [
  { id: 'w-a', name: 'Annex' },
  { id: 'w-b', name: 'Warehouse A' },
  { id: 'w-c', name: 'East' },
];

describe('Ship from when the storefront opens (plan decision 3)', () => {
  it('a locked cart’s warehouse first', () => {
    expect(initialShipFrom({ warehouses: W, lockedWarehouseIds: ['w-c'], lastUsedId: 'w-b', activeWarehouseId: 'w-a' })).toBe('w-c');
  });
  it('a locked cart’s warehouse even when no longer listed (its send must still be settled)', () => {
    expect(initialShipFrom({ warehouses: W, lockedWarehouseIds: ['w-gone'], lastUsedId: 'w-b', activeWarehouseId: null })).toBe('w-gone');
  });
  it('then the last used for ordering on this phone', () => {
    expect(initialShipFrom({ warehouses: W, lockedWarehouseIds: [], lastUsedId: 'w-b', activeWarehouseId: 'w-a' })).toBe('w-b');
  });
  it('then the workspace’s active warehouse, if it may be ordered from', () => {
    expect(initialShipFrom({ warehouses: W, lockedWarehouseIds: [], lastUsedId: 'w-gone', activeWarehouseId: 'w-c' })).toBe('w-c');
    expect(initialShipFrom({ warehouses: W, lockedWarehouseIds: [], lastUsedId: null, activeWarehouseId: 'w-hidden' })).toBe('w-a');
  });
  it('then the first by name; none when there is none', () => {
    expect(initialShipFrom({ warehouses: W, lockedWarehouseIds: [], lastUsedId: null, activeWarehouseId: null })).toBe('w-a');
    expect(initialShipFrom({ warehouses: [], lockedWarehouseIds: [], lastUsedId: null, activeWarehouseId: null })).toBeNull();
  });
});

describe('the catalog rows', () => {
  const answer = {
    items: [
      { id: 'i1', sku: 'S', name: 'Planner', categoryId: 'c1', charterId: 'ch', rackLabel: '1-A', quantityOnHand: 4, reservedQuantity: 1, reorderPoint: 2 },
      { id: 'i2', sku: 'T', name: 'Mug', categoryId: null, charterId: null, rackLabel: null, quantityOnHand: 0, reservedQuantity: 0, reorderPoint: 0 },
    ],
    aisles: [{ id: 'c1', name: 'Paper', itemCount: 1 }, { id: null, name: 'Uncategorized', itemCount: 1 }],
    charters: { ch: { name: 'North Campus', code: 'NC' } },
  } as unknown as OrderCatalogAnswer;

  it('names the category and the earmark, field by field', () => {
    const [a, b] = catalogItems(answer);
    expect(a).toEqual({
      id: 'i1',
      sku: 'S',
      name: 'Planner',
      quantityOnHand: 4,
      reservedQuantity: 1,
      categoryId: 'c1',
      categoryName: 'Paper',
      charterId: 'ch',
      charterName: 'North Campus',
      charterCode: 'NC',
      rackLabel: '1-A',
      reorderPoint: 2,
    });
    expect(b).toMatchObject({ categoryName: null, charterName: null });
    expect(earmarkLabel(a!)).toBe('NC');
    expect(earmarkLabel({ charterCode: null, charterName: 'North' })).toBe('North');
    expect(earmarkLabel(b!)).toBeNull();
  });
});

describe('sites and requesters', () => {
  it('an address prints its lines, and nothing for none', () => {
    expect(siteAddressLines({ line1: '1 Main St', line2: '', city: 'Ashton', region: 'CA', postalCode: '93701' })).toEqual([
      '1 Main St',
      'Ashton, CA 93701',
    ]);
    expect(siteAddressLines(null)).toEqual([]);
    expect(siteAddressLines({})).toEqual([]);
    expect(siteLabel({ name: 'North', code: 'N' })).toBe('North (N)');
    expect(siteLabel({ name: 'North', code: null })).toBe('North');
  });

  it('recent requesters: every word in the name or email', () => {
    const people = [
      { name: 'Pixie Quill', email: 'pixie@example.org', lastOrderedAt: '', orders: 1, lastFulfillment: null, lastSiteId: null },
      { name: null, email: 'sam@school.org', lastOrderedAt: '', orders: 2, lastFulfillment: null, lastSiteId: null },
    ];
    expect(matchRequesters(people, 'pixie').map((p) => p.email)).toEqual(['pixie@example.org']);
    expect(matchRequesters(people, 'school sam').map((p) => p.email)).toEqual(['sam@school.org']);
    expect(matchRequesters(people, '  ')).toHaveLength(2);
  });

  it('the For row', () => {
    expect(requesterRowValue(null)).toBe('Myself');
    expect(requesterRowValue({ name: 'Pixie', email: 'p@x.org' })).toBe('Pixie · p@x.org');
    expect(requesterRowValue({ name: '', email: '' })).toBe('Myself');
  });
});

describe('freshness (never on a timer)', () => {
  it('the catalog is read again once older than its stale time', () => {
    expect(catalogIsStale(null, 1000)).toBe(true);
    expect(catalogIsStale(0, 59_999)).toBe(false);
    expect(catalogIsStale(0, 60_000)).toBe(true);
    expect(catalogIsStale(0, 10_000, 5)).toBe(true);
  });

  it('photos after 4 hours, near expiry, or after a failed image', () => {
    const signedAt = '2026-10-04T00:00:00.000Z';
    const expiresAt = '2026-11-03T00:00:00.000Z';
    const t0 = Date.parse(signedAt);
    expect(photosNeedRefresh(null, t0, false)).toBe(true);
    expect(photosNeedRefresh({ signedAt, expiresAt }, t0 + 1000, false)).toBe(false);
    expect(photosNeedRefresh({ signedAt, expiresAt }, t0 + 1000, true)).toBe(true);
    expect(photosNeedRefresh({ signedAt, expiresAt }, t0 + PHOTO_REFRESH_MS, false)).toBe(true);
    expect(photosNeedRefresh({ signedAt: 'x', expiresAt }, t0, false)).toBe(true);
  });

  it('a visit re-reads the photo map when this phone has not read it in the last minute, or has never read it', () => {
    expect(PHOTO_VISIT_REREAD_MS).toBe(60_000);
    const t = Date.parse('2026-10-04T12:00:00.000Z');
    expect(photosDueOnVisit(null, t)).toBe(true);
    expect(photosDueOnVisit(Number.NaN, t)).toBe(true);
    expect(photosDueOnVisit(t, t)).toBe(false);
    expect(photosDueOnVisit(t - 59_999, t)).toBe(false);
    expect(photosDueOnVisit(t - 60_000, t)).toBe(true);
    // A clock that went back is not a reason to read on every visit.
    expect(photosDueOnVisit(t + 5_000, t)).toBe(false);
  });

  it('"9:41 AM" on the phone’s clock', () => {
    const d = new Date(2026, 9, 4, 9, 41);
    expect(clockLabel(d.getTime())).toBe('9:41 AM');
    expect(clockLabel(new Date(2026, 9, 4, 0, 5).getTime())).toBe('12:05 AM');
    expect(clockLabel(new Date(2026, 9, 4, 13, 0).getTime())).toBe('1:00 PM');
  });
});

// PO-4 review: the quantity sheet opens with its text selected, so one
// backspace and Set quantity sent 0 and removed the line ("Removed X from
// your cart."). The web's quantity field keeps the quantity for a blank one
// (storefront-cards.tsx QtyField).
describe('the quantity sheet’s field (PO-4 review)', () => {
  it('blank keeps the quantity (nothing to set)', () => {
    expect(quantityFromField('', 10)).toBeNull();
  });
  it('0 removes the line; a number is clamped to what is available', () => {
    expect(quantityFromField('0', 10)).toBe(0);
    expect(quantityFromField('7', 10)).toBe(7);
    expect(quantityFromField('007', 10)).toBe(7);
    expect(quantityFromField('99', 10)).toBe(10);
  });
});

// PO-4 review: "Nobody yet. Enter someone new." also showed when a search
// matched nobody, untrue when recent requesters exist.
describe('the For sheet’s recent list says what is true (PO-4 review)', () => {
  it('nobody yet only when there is nobody; a search with no match says so; matches say nothing', () => {
    expect(requesterListNote({ people: 0, matched: 0 })).toBe(CHECKOUT_REQUESTERS_NONE_COPY);
    expect(requesterListNote({ people: 5, matched: 0 })).toBe(CHECKOUT_REQUESTERS_NO_MATCH_COPY);
    expect(requesterListNote({ people: 5, matched: 2 })).toBeNull();
  });

  it('the same-order time is the organization zone\'s clock, in the same form (N46)', () => {
    // 08:53 UTC on 2026-10-04 (daylight time) is 4:53 AM Eastern and 1:53 AM Pacific, whatever this
    // phone's own zone is.
    const at = Date.UTC(2026, 9, 4, 8, 53);
    expect(orderClockLabel(at, 'America/New_York')).toBe('4:53 AM');
    expect(orderClockLabel(at, 'America/Los_Angeles')).toBe('1:53 AM');
    expect(orderClockLabel(Date.UTC(2026, 9, 4, 4, 5), 'America/New_York')).toBe('12:05 AM');
    expect(orderClockLabel(Date.UTC(2026, 9, 4, 17, 0), 'America/New_York')).toBe('1:00 PM');
  });

  it('with no readable zone the time stays the phone\'s clock, as before (N46)', () => {
    const at = new Date(2026, 9, 4, 9, 41).getTime();
    expect(orderClockLabel(at, null)).toBe(clockLabel(at));
  });
});
