import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  BILL_TO_LABEL,
  BILL_TO_UNREADABLE,
  PO_BILL_TO_WAIT_MS,
  poBillToLine,
  readPoBillToCharter,
} from './po-bill-to';

/**
 * B56: the phone's purchase order screen names the charter the order is billed
 * to (purchase_orders.charter_id), as the web page does. The read is a label:
 * the organization's charter by id at any status, bounded, and it never
 * rejects, so a failed or slow charter read can never hold or fail the order.
 */

const ORG = 'org-a';
const C = '0b000000-0000-4000-8000-0000000000c1';
const D = '0b000000-0000-4000-8000-0000000000d1';

type Answer = { data: unknown; error: { message: string } | null };

function fakeClient(answer: () => PromiseLike<Answer>) {
  const calls: [string, unknown[]][] = [];
  const chain = {
    select(...args: unknown[]) {
      calls.push(['select', args]);
      return chain;
    },
    eq(...args: unknown[]) {
      calls.push(['eq', args]);
      return chain;
    },
    maybeSingle() {
      calls.push(['maybeSingle', []]);
      return answer();
    },
  };
  const from = vi.fn((table: string) => {
    calls.push(['from', [table]]);
    return chain;
  });
  return { client: { from }, from, calls };
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  vi.useRealTimers();
});

describe('the words match the web page (drift check)', () => {
  const webPath = path.resolve(
    __dirname,
    '../../../web/src/app/(dashboard)/dashboard/purchase-orders/[id]/page.tsx',
  );
  const web = readFileSync(webPath, 'utf8');

  it('uses the web label and its unreadable sentence', () => {
    expect(web).toContain(`<KeyValueRow label="${BILL_TO_LABEL}">`);
    expect(web).toContain(`text: '${BILL_TO_UNREADABLE}'`);
  });

  it('uses the web marks: the status in brackets after the name, for archived and inactive only', () => {
    expect(web).toContain("row.status === 'archived' || row.status === 'inactive'");
    expect(web).toContain('` (${row.status})`');
    expect(web).toContain('`${row.name}${mark}`');
  });

  it('the phone builds exactly the web texts', () => {
    const found = (status: string) => ({
      state: 'found' as const,
      charter: { id: C, name: 'North Campus', status },
    });
    expect(poBillToLine(C, found('active'))).toBe('Bill to: North Campus');
    expect(poBillToLine(C, found('archived'))).toBe('Bill to: North Campus (archived)');
    expect(poBillToLine(C, found('inactive'))).toBe('Bill to: North Campus (inactive)');
    expect(poBillToLine(C, { state: 'unreadable', charterId: C })).toBe(
      'Bill to: Could not be loaded',
    );
  });
});

describe('readPoBillToCharter', () => {
  it('answers none, and reads nothing, for an order billed to no charter', async () => {
    const fake = fakeClient(async () => ({ data: null, error: null }));
    await expect(readPoBillToCharter(fake.client, ORG, null)).resolves.toEqual({ state: 'none' });
    expect(fake.from).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("reads the organization's charter by id, at any status, as a plain read", async () => {
    const row = { id: C, name: 'North Campus', status: 'archived' };
    const fake = fakeClient(async () => ({ data: row, error: null }));
    await expect(readPoBillToCharter(fake.client, ORG, C)).resolves.toEqual({
      state: 'found',
      charter: row,
    });
    expect(fake.calls).toEqual([
      ['from', ['charters']],
      ['select', ['id, name, status']],
      ['eq', ['organization_id', ORG]],
      ['eq', ['id', C]],
      ['maybeSingle', []],
    ]);
  });

  it.each<[string, () => PromiseLike<Answer>]>([
    ['an error', async () => ({ data: null, error: { message: 'permission denied' } })],
    ['no row', async () => ({ data: null, error: null })],
    [
      'a row for another charter',
      async () => ({ data: { id: D, name: 'X', status: 'active' }, error: null }),
    ],
    ['a rejection', () => Promise.reject(new Error('Network request failed'))],
  ])('%s is unreadable, warned once, never a rejection', async (_why, answer) => {
    const fake = fakeClient(answer);
    await expect(readPoBillToCharter(fake.client, ORG, C)).resolves.toEqual({
      state: 'unreadable',
      charterId: C,
    });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a client that throws is unreadable, warned once', async () => {
    const client = {
      from: () => {
        throw new Error('no client');
      },
    };
    await expect(readPoBillToCharter(client, ORG, C)).resolves.toEqual({
      state: 'unreadable',
      charterId: C,
    });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a read that never answers gives up at the bound: unreadable, warned once', async () => {
    vi.useFakeTimers();
    expect(PO_BILL_TO_WAIT_MS).toBe(8_000);
    const fake = fakeClient(() => new Promise<Answer>(() => {}));
    let settled: unknown = 'pending';
    void readPoBillToCharter(fake.client, ORG, C).then((v) => {
      settled = v;
    });
    await vi.advanceTimersByTimeAsync(PO_BILL_TO_WAIT_MS - 1);
    expect(settled).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toEqual({ state: 'unreadable', charterId: C });
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('poBillToLine', () => {
  it('shows nothing for an order billed to no charter, or with no read', () => {
    const found = { state: 'found' as const, charter: { id: C, name: 'N', status: 'active' } };
    expect(poBillToLine(null, found)).toBeNull();
    expect(poBillToLine(null, { state: 'unreadable', charterId: C })).toBeNull();
    expect(poBillToLine(C, { state: 'none' })).toBeNull();
  });

  it("never names another order's charter (a read for another id)", () => {
    const found = { state: 'found' as const, charter: { id: C, name: 'N', status: 'active' } };
    expect(poBillToLine(D, found)).toBeNull();
    expect(poBillToLine(D, { state: 'unreadable', charterId: C })).toBeNull();
  });
});
