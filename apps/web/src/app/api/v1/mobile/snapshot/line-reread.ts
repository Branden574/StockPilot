import 'server-only';

import { reportError } from '@/lib/error-reporter';
import type { ServiceContext } from '@/server/services/context';
import { fetchAllRowsKeyset } from '@/server/services/lib/keyset-rows';
import { PAGE_SIZE } from '@/server/services/lib/paginate';

/**
 * How many lines one snapshot reads again, and why there is a limit.
 *
 * The data API cuts an embedded list at 1,000 rows, so a purchase order or a
 * cycle count whose embedded list is full is read again in full. The snapshot
 * is one function response, and the platform refuses a function response over
 * 4.5 MB: an unbounded re-read of a 50,000-line count (a size the app is built
 * for) would make the whole answer fail, for every phone of the organization,
 * every 60 seconds. A hidden tail of lines is the lesser harm, so the re-read
 * is bounded and a parent that is not read in full says so.
 *
 * Measured on a local stack (2026-12-15, made-up data; notes MEASURE.md): one
 * cycle count line is 122 bytes of JSON as the snapshot sends it, one purchase
 * order line 140. 10,000 re-read lines are at most 1.4 MB.
 */

/** The most lines of ONE count or order that are read again. */
export const MAX_REREAD_LINES_PER_PARENT = 5_000;

/** The most lines read again across every order and count of ONE snapshot. */
export const MAX_REREAD_LINES_PER_SNAPSHOT = 10_000;

/** The lines left to spend in one snapshot, spent in the order parents are sent. */
export type RereadBudget = { remaining: number };

export function newRereadBudget(): RereadBudget {
  return { remaining: MAX_REREAD_LINES_PER_SNAPSHOT };
}

/** A parent whose lines were not read in full: its first 1,000 are all it carries. */
export type CutMark = { linesCut: true; lineCount: number };

type Parent = { id: string };

type CountAnswer = { count: number | null; error: { message: string } | null };
type PageAnswer<Row> = { data: Row[] | null; error: { message: string } | null };

export type RereadSpec<Row extends object> = {
  /** The parent's key for the embedded list in the parent object. */
  listKey: string;
  /** The table's name, for the messages. */
  table: string;
  /** The exact number of lines of one parent: a head request (count only, no
   *  rows) with the filters of the embedded read, on the caller's own client. */
  count: (parentId: string) => PromiseLike<CountAnswer>;
  /** One page of one parent's lines: the same filters, ordered by `rowKey`,
   *  after the last key of the page before when `after` is not null. */
  page: (parentId: string, after: string | null) => PromiseLike<PageAnswer<Row>>;
  /** What the failed read is reported as (reportError tag). */
  tag: string;
  /** What the route answers when a read fails. */
  failure: string;
  /** The unique key the pages follow. */
  rowKey: keyof Row & string;
};

/**
 * Every parent with its whole line list when it can be read in full, and the
 * first 1,000 lines plus `linesCut: true, lineCount: <exact>` when it cannot.
 *
 * A parent whose embedded list is under 1,000 lines is whole and costs nothing.
 * A full one is asked its exact line count first (head request, no rows, the
 * same filters, the caller's own client): a parent whose count equals what it
 * carries is whole; one over MAX_REREAD_LINES_PER_PARENT, or over what is left
 * of MAX_REREAD_LINES_PER_SNAPSHOT, is not read again; any other is read page
 * by page (keyset on the line's id). A failed count or page fails the whole
 * answer: the phone keeps what it had and never takes a short list as whole.
 */
export async function rereadFullParents<P extends Parent, Row extends object>(
  ctx: Pick<ServiceContext, 'organizationId'>,
  parents: P[],
  spec: RereadSpec<Row>,
  budget: RereadBudget,
): Promise<{ parents: P[]; error: null } | { parents: null; error: { message: string } }> {
  const out: P[] = [];
  for (const parent of parents) {
    const embedded = (parent as Record<string, unknown>)[spec.listKey];
    const carried = Array.isArray(embedded) ? embedded.length : 0;
    if (carried < PAGE_SIZE) {
      out.push(parent);
      continue;
    }
    try {
      const counted = await spec.count(parent.id);
      if (counted.error) throw new Error(`${spec.table} count: ${counted.error.message}`);
      if (typeof counted.count !== 'number') throw new Error(`${spec.table} count missing`);
      const total = counted.count;

      if (total <= carried) {
        out.push(parent);
        continue;
      }
      if (total > MAX_REREAD_LINES_PER_PARENT || total > budget.remaining) {
        out.push({ ...parent, linesCut: true, lineCount: total } as P & CutMark);
        continue;
      }
      budget.remaining -= total;
      const rows = await fetchAllRowsKeyset<Row>(spec.rowKey, (after) => spec.page(parent.id, after), spec.table);
      out.push({ ...parent, [spec.listKey]: rows });
    } catch (e) {
      // The cause is reported here; the caller sees only the query's name.
      void reportError(e instanceof Error ? e : new Error(String(e)), {
        tag: spec.tag,
        organizationId: ctx.organizationId,
        extra: { parentId: parent.id },
      });
      return { parents: null, error: { message: spec.failure } };
    }
  }
  return { parents: out, error: null };
}
