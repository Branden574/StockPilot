/**
 * The charter a purchase order is billed to, on the phone's purchase order
 * screen (B56): purchase_orders.charter_id, which the web page shows under
 * "Bill to". The words are copied from the web page
 * (purchase-orders/[id]/page.tsx, billToLabel); po-bill-to.test.ts reads that
 * file and fails if they drift.
 *
 * A label read, kept apart from the order's own read: it is the
 * organization's charter by id at ANY status (a charter archived since still
 * billed the order), it is bounded (the app's client has no fetch timeout),
 * and it never rejects: an error, no row, a rejection or the bound passing is
 * 'unreadable', warned once. The screen does not wait for it.
 *
 * Pure: no React Native import, no Supabase client (the screen passes its own).
 */

import { withTimeout } from './account-eviction';

export const BILL_TO_LABEL = 'Bill to';
export const BILL_TO_UNREADABLE = 'Could not be loaded';

/** How long the read waits before it gives up and reports unreadable. */
export const PO_BILL_TO_WAIT_MS = 8_000;

export interface BillToCharter {
  id: string;
  name: string;
  status: string;
}

export type BillToCharterRead =
  | { state: 'none' }
  | { state: 'found'; charter: BillToCharter }
  | { state: 'unreadable'; charterId: string };

export interface PoBillToClient {
  from(table: string): unknown;
}

interface CharterTable {
  select(columns: string): CharterChain;
}

interface CharterChain {
  eq(column: string, value: unknown): CharterChain;
  maybeSingle(): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

/** None for no charter id (nothing is read), else found or unreadable. Never rejects. */
export async function readPoBillToCharter(
  client: PoBillToClient,
  orgId: string,
  charterId: string | null,
  waitMs: number = PO_BILL_TO_WAIT_MS,
): Promise<BillToCharterRead> {
  if (!charterId) return { state: 'none' };
  const unreadable: BillToCharterRead = { state: 'unreadable', charterId };
  let done = false;
  const fail = (why: unknown): BillToCharterRead => {
    if (!done) {
      done = true;
      console.warn('[po] bill-to charter read failed', why);
    }
    return unreadable;
  };
  const work = (async (): Promise<BillToCharterRead> => {
    try {
      const { data, error } = await (client.from('charters') as CharterTable)
        .select('id, name, status')
        .eq('organization_id', orgId)
        .eq('id', charterId)
        .maybeSingle();
      if (error) return fail(error.message);
      const row = data as BillToCharter | null;
      if (!row || row.id?.toLowerCase() !== charterId.toLowerCase()) return fail('no charter row');
      return { state: 'found', charter: row };
    } catch (e) {
      return fail(e instanceof Error ? e.message : String(e));
    }
  })();
  const answer = await withTimeout<BillToCharterRead | null>(work, waitMs, null);
  if (answer === null) return fail(`no answer in ${waitMs} ms`);
  done = true;
  return answer;
}

/**
 * 'Bill to: North Campus (archived)' or 'Bill to: Could not be loaded'; null
 * when the order on screen has no charter, or when the read is for another
 * charter id, so a read left from another order can never name this one's.
 */
export function poBillToLine(headerCharterId: string | null, read: BillToCharterRead): string | null {
  if (!headerCharterId) return null;
  const same = (a: string) => a.toLowerCase() === headerCharterId.toLowerCase();
  if (read.state === 'found') {
    if (!same(read.charter.id)) return null;
    const { name, status } = read.charter;
    const mark = status === 'archived' || status === 'inactive' ? ` (${status})` : '';
    return `${BILL_TO_LABEL}: ${name}${mark}`;
  }
  if (read.state === 'unreadable' && same(read.charterId)) {
    return `${BILL_TO_LABEL}: ${BILL_TO_UNREADABLE}`;
  }
  return null;
}
