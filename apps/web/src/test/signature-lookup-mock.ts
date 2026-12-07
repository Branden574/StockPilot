import { sha256Hex } from '@/lib/token-hash';

import type { MockCall, QueryResult } from './supabase-mock';

/** The slice of an order row the signature lookup reads. */
export interface SignatureLookupOrder {
  id: string;
  signature_token: string | null;
}

/**
 * `rpc:order_for_signature_token` answered as the database function answers
 * it (migration 0516; supabase/tests/0516_*.test.sql proves the function
 * itself): for the presented `p_token`, `{ orderId, via: 'link' }` when its
 * sha256 is an order's column, else `{ orderId, via: 'member' }` when the
 * value itself is, else null. A value that is not 64 hex characters is null.
 * Pass the rows, or a function for rows that change during the test.
 */
export function signatureLookupLikeDatabase(
  orders: ReadonlyArray<SignatureLookupOrder> | (() => ReadonlyArray<SignatureLookupOrder>),
): (call: MockCall) => QueryResult {
  return (call) => {
    const presented = (call.args[0]?.[0] as { p_token?: unknown } | undefined)?.p_token;
    if (typeof presented !== 'string' || !/^[0-9a-fA-F]{64}$/.test(presented)) {
      return { data: null, error: null };
    }
    const rows = (typeof orders === 'function' ? orders() : orders).filter((o) => o.signature_token !== null);
    const digest = sha256Hex(presented);
    const link = rows.find((o) => o.signature_token === digest);
    if (link) return { data: { orderId: link.id, via: 'link' }, error: null };
    const member = rows.find((o) => o.signature_token === presented);
    if (member) return { data: { orderId: member.id, via: 'member' }, error: null };
    return { data: null, error: null };
  };
}
