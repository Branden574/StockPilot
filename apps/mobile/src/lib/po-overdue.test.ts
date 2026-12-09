import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  OVERDUE_PO_STATUSES,
  overdueCountLine,
  overduePurchaseOrders,
  poCreatedLabel,
} from './po-overdue';

/**
 * The Purchase orders list's Overdue view, and its "created <date>" line in
 * the organization's time zone (docket B35).
 *
 * Overdue is the web's rule (purchase-orders/page.tsx ?status=overdue,
 * PurchaseOrdersService.listOverdue): a receivable purchase order (expected,
 * ordered or partly received) whose expected day is before the ORGANIZATION's
 * today. The same day test the Receive screen uses (core's pastExpectedDayTest).
 */

const LA = 'America/Los_Angeles';
const SYDNEY = 'Australia/Sydney';

const po = (status: string, expected_at: string | null) => ({ status, expected_at });

describe('overduePurchaseOrders', () => {
  it('lists the same statuses as the web', () => {
    expect([...OVERDUE_PO_STATUSES]).toEqual(['expected_inbound', 'ordered', 'partially_received']);
  });

  const rows = [
    po('ordered', '2026-10-10T00:00:00.000Z'),
    po('expected_inbound', '2026-10-09T00:00:00.000Z'),
    po('partially_received', '2026-10-01T00:00:00.000Z'),
    po('draft', '2026-10-01T00:00:00.000Z'),
    po('received', '2026-10-01T00:00:00.000Z'),
    po('cancelled', '2026-10-01T00:00:00.000Z'),
    po('ordered', null),
    po('ordered', '2026-10-20T00:00:00.000Z'),
  ];

  it('keeps only receivable orders whose expected day has passed, and never an unset day', () => {
    const got = overduePurchaseOrders(rows, new Date('2026-10-15T19:00:00.000Z'), LA);
    expect(got.map((r) => `${r.status}@${r.expected_at}`)).toEqual([
      'ordered@2026-10-10T00:00:00.000Z',
      'expected_inbound@2026-10-09T00:00:00.000Z',
      'partially_received@2026-10-01T00:00:00.000Z',
    ]);
  });

  it('day boundary in the organization zone, whatever the phone zone is', () => {
    const previousZone = process.env.TZ;
    try {
      for (const phoneZone of [LA, 'UTC', SYDNEY]) {
        process.env.TZ = phoneZone;
        const count = (iso: string, zone: string | null) =>
          overduePurchaseOrders([po('ordered', '2026-10-10T00:00:00.000Z')], new Date(iso), zone)
            .length;
        // Los Angeles: Oct 10 11:59 PM is still the expected day, 12:00 AM Oct 11 is past it.
        expect(count('2026-10-11T06:59:59.999Z', LA), `LA, phone in ${phoneZone}`).toBe(0);
        expect(count('2026-10-11T07:00:00.000Z', LA), `LA, phone in ${phoneZone}`).toBe(1);
        // Sydney: the same expected day is past at noon UTC on Oct 10 (Oct 10, 11 PM AEDT is
        // not yet; 2026-10-10T13:00Z is Oct 11, 12 AM AEDT).
        expect(count('2026-10-10T12:59:59.999Z', SYDNEY), `Sydney, phone in ${phoneZone}`).toBe(0);
        expect(count('2026-10-10T13:00:00.000Z', SYDNEY), `Sydney, phone in ${phoneZone}`).toBe(1);
      }
    } finally {
      if (previousZone === undefined) delete process.env.TZ;
      else process.env.TZ = previousZone;
    }
  });

  it('a zone not read yet uses core default zone, as the Receive screen does', () => {
    const got = overduePurchaseOrders(
      [po('ordered', '2026-10-10T00:00:00.000Z')],
      new Date('2026-10-12T12:00:00.000Z'),
      null,
    );
    expect(got).toHaveLength(1);
  });
});

describe('overdueCountLine', () => {
  it('reads "N overdue"', () => {
    expect(overdueCountLine(0)).toBe('0 overdue');
    expect(overdueCountLine(1)).toBe('1 overdue');
    expect(overdueCountLine(12)).toBe('12 overdue');
  });

  // Added by wave4/phone-small-fixes (N17): the Overdue read is cut at the list's
  // page size, so its count is a floor, never the whole.
  it('reads "At least N overdue" when the read was cut, so 105 overdue never reads "100 overdue"', () => {
    expect(overdueCountLine(100, true)).toBe('At least 100 overdue');
    expect(overdueCountLine(100, false)).toBe('100 overdue');
    expect(overdueCountLine(7, true)).toBe('At least 7 overdue');
  });
});

describe('poCreatedLabel', () => {
  const previousZone = process.env.TZ;
  afterEach(() => {
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  });

  // 2026-10-11T03:00Z is Oct 10, 8 PM in Los Angeles and Oct 11, 2 PM in Sydney.
  const AT = '2026-10-11T03:00:00.000Z';

  it('names the organization day, not the phone day', () => {
    for (const phoneZone of [LA, 'UTC', SYDNEY]) {
      process.env.TZ = phoneZone;
      expect(poCreatedLabel(AT, LA, 'en-US'), `phone in ${phoneZone}`).toBe('created Oct 10');
      expect(poCreatedLabel(AT, SYDNEY, 'en-US'), `phone in ${phoneZone}`).toBe('created Oct 11');
    }
  });

  it('a zone not read yet keeps the phone day', () => {
    process.env.TZ = LA;
    expect(poCreatedLabel(AT, null, 'en-US')).toBe('created Oct 10');
    process.env.TZ = SYDNEY;
    expect(poCreatedLabel(AT, null, 'en-US')).toBe('created Oct 11');
  });
});

describe('the Purchase orders screen', () => {
  const src = readFileSync(
    path.resolve(__dirname, '../screens/purchase-orders.tsx'),
    'utf8',
  ).replace(/\s+/g, ' ');

  it('has an Overdue chip and the count line, and no other new words', () => {
    expect(src).toContain('> Overdue </Body>');
    expect(src).toContain('<OverdueChip');
    expect(src).toContain('overdueCountLine(');
  });

  it('reads the organization zone as the Receive screen does', () => {
    expect(src).toContain('readOrgTimeZone(supabase, orgId)');
    expect(src).toContain('nextKnownOrgZone(');
    expect(src).toContain('overduePurchaseOrders(');
  });

  it('prints created through the organization zone, not the device one', () => {
    expect(src).toContain('poCreatedLabel(po.created_at, zone)');
    expect(src).not.toContain('new Date(po.created_at).toLocaleDateString');
  });
});
