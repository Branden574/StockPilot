import { callArgs, servedLikePostgrest, type MockCall, type QueryResult } from '@/test/supabase-mock';

/** Whether the chain asked for a count only (select(..., { head: true })). */
export function isHeadRequest(call: MockCall): boolean {
  const opts = callArgs(call, 'select')?.[1] as { head?: boolean } | undefined;
  return opts?.head === true;
}

/**
 * What the data API answers for a table of rows: a head request gets the exact
 * number of rows its `eq` filters keep, no rows; any other read is cut at
 * 1,000 rows and honours eq, gt, order and limit.
 */
export function servedWithCounts(
  rows: ReadonlyArray<Record<string, unknown>>,
  onHead?: (call: MockCall) => void,
): (call: MockCall) => QueryResult {
  const page = servedLikePostgrest(rows.slice().reverse());
  return (call) => {
    if (!isHeadRequest(call)) return page(call);
    onHead?.(call);
    const eqs = call.methods.flatMap((m, i) => (m === 'eq' ? [call.args[i] as [string, unknown]] : []));
    const n = rows.filter((r) => eqs.every(([col, v]) => r[col] === v)).length;
    return { data: null, error: null, count: n };
  };
}
