import 'server-only';

import { ServiceError } from '../context';
import { ListReadError } from './list-rows';
import { PAGE_SIZE } from './paginate';
import { postgrestErrorText } from './postgrest-error';

/** What one awaited PostgREST page answers. */
type KeysetPage<Row> = {
  data: Row[] | null;
  error: { message: string } | null;
  status?: number;
  statusText?: string;
};

/**
 * Every row of a read, page by page, for a table the data API cuts at 1,000
 * rows (`max_rows`, supabase/config.toml).
 *
 * KEYSET, not offset: each page asks for the rows whose `key` is greater than
 * the last one of the page before, ordered by `key`, 1,000 at a time. `key`
 * must be unique in the read (a primary key, or a unique column of the parent)
 * and a string that sorts in the database's order (a lower-case uuid does).
 * `buildPage(after)` builds ONE page: apply the filters, then
 * `.gt(key, after)` when `after` is not null, `.order(key)` and
 * `.limit(PAGE_SIZE)`.
 *
 * Never a partial list: a page that errors, or answers no list (an empty body
 * is `data: null, error: null`), or whose last key does not move forward
 * (which would read the same page for ever) throws `ServiceError(
 * 'internal_error')`, with the table named in the detail.
 */
export async function fetchAllRowsKeyset<Row extends object>(
  key: keyof Row & string,
  buildPage: (after: string | null) => PromiseLike<KeysetPage<Row>>,
  table: string,
): Promise<Row[]> {
  const rows: Row[] = [];
  let after: string | null = null;
  for (;;) {
    const res: KeysetPage<Row> = await buildPage(after);
    if (res.error) throw new ServiceError('internal_error', postgrestErrorText(res.error, res));
    if (!Array.isArray(res.data)) {
      throw new ServiceError('internal_error', new ListReadError(table, res.status ?? null).message);
    }
    const page: Row[] = res.data;
    for (const r of page) rows.push(r);
    if (page.length < PAGE_SIZE) return rows;
    const last: unknown = page[page.length - 1]![key];
    if (typeof last !== 'string' || (after !== null && last <= after)) {
      throw new ServiceError('internal_error', `${table} paging did not advance`);
    }
    after = last;
  }
}
