/**
 * A small in-memory stand-in for the PostgREST client, for tests of loaders
 * that read whole tables page by page. It honours the filters those reads use
 * (eq, neq, is null, in, gt, gte, lt, lte), the order calls, range windows
 * and the head-count form, so a loader's answer can be compared across
 * different ways of reading the same rows. A column an embed would supply
 * (`charter:charters!inner(...)`) is simply a field of the fixture row.
 *
 * It answers at most 1000 rows per request, like PostgREST's `max_rows`,
 * whatever range is asked for. Tests only: nothing in the app imports it.
 */
type Row = Record<string, unknown>;
type Result = { data: Row[] | null; error: { message: string } | null; count?: number | null };

export interface FakeRead {
  table: string;
  filters: Array<[string, string, unknown]>;
  range: [number, number] | null;
  head: boolean;
}

/** The keys a select list names: plain columns, and an embed's alias or relation name. */
function selectedKeys(cols: string | undefined): string[] | null {
  if (cols === undefined || cols.trim() === '*' || cols.trim() === '') return null;
  const keys: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of `${cols},`) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      const token = cur.trim();
      cur = '';
      if (token === '') continue;
      const head = token.split('(')[0]!.trim();
      keys.push(head.includes(':') ? head.split(':')[0]!.trim() : head.split('!')[0]!.trim());
    } else cur += ch;
  }
  return keys;
}

function compare(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  return String(a) < String(b) ? -1 : 1;
}

export function createFakePostgrest(tables: Record<string, Row[]>) {
  const reads: FakeRead[] = [];
  /** A table name mapped to an error message: every read of it fails. */
  const failing = new Map<string, string>();

  function from(table: string) {
    const filters: FakeRead['filters'] = [];
    const orders: Array<[string, boolean]> = [];
    let range: [number, number] | null = null;
    let head = false;
    let wantCount = false;
    let keys: string[] | null = null;
    const builder: Record<string, unknown> = {};
    const add = (op: string) => (col: string, val?: unknown) => {
      filters.push([op, col, val]);
      return builder;
    };
    builder.select = (cols?: string, opts?: { count?: string; head?: boolean }) => {
      keys = selectedKeys(cols);
      head = opts?.head === true;
      wantCount = opts?.count !== undefined;
      return builder;
    };
    for (const op of ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in']) builder[op] = add(op);
    builder.is = (col: string, val: unknown) => {
      filters.push(['is', col, val]);
      return builder;
    };
    builder.order = (col: string, o?: { ascending?: boolean }) => {
      orders.push([col, o?.ascending !== false]);
      return builder;
    };
    builder.range = (from_: number, to: number) => {
      range = [from_, to];
      return builder;
    };
    builder.limit = () => builder;
    builder.then = (ok?: (v: Result) => unknown, bad?: (e: unknown) => unknown) => {
      reads.push({ table, filters: [...filters], range, head });
      const message = failing.get(table);
      if (message) {
        return Promise.resolve({ data: null, error: { message } } as Result).then(ok, bad);
      }
      let rows = (tables[table] ?? []).filter((r) =>
        filters.every(([op, col, val]) => {
          const v = r[col];
          switch (op) {
            case 'eq':
              return v === val;
            case 'neq':
              return v !== val;
            case 'is':
              return val === null ? v === null || v === undefined : v === val;
            case 'in':
              return (val as unknown[]).includes(v);
            case 'gt':
              return compare(v, val) > 0;
            case 'gte':
              return compare(v, val) >= 0;
            case 'lt':
              return compare(v, val) < 0;
            case 'lte':
              return compare(v, val) <= 0;
            default:
              return true;
          }
        }),
      );
      const total = rows.length;
      for (const [col, asc] of [...orders].reverse()) {
        rows = [...rows].sort((a, b) => (asc ? 1 : -1) * compare(a[col], b[col]));
      }
      if (head) {
        return Promise.resolve({ data: null, error: null, count: wantCount ? total : null } as Result).then(ok, bad);
      }
      const [lo, hi] = range ?? [0, 999];
      let page = rows.slice(lo, Math.min(hi, lo + 999) + 1);
      // Only the columns the select names, as PostgREST answers.
      if (keys) {
        const wanted = keys;
        page = page.map((r) => Object.fromEntries(wanted.filter((k) => k in r).map((k) => [k, r[k]])));
      }
      return Promise.resolve({ data: page, error: null, count: wantCount ? total : null } as Result).then(ok, bad);
    };
    return builder;
  }

  return { client: { from }, reads, failing, tables };
}
