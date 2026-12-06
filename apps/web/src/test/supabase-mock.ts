/**
 * Lightweight mock builder for the Supabase JS client used inside tests.
 *
 * The real client is a chainable query builder — `from('x').select('y')
 * .eq(...).order(...).limit(...)` — that resolves to `{ data, error }`.
 * Tests want to verify behavior without a real DB, but mocking every
 * possible chain by hand becomes its own bug surface.
 *
 * `makeQueryStub(rows)` returns a recursive Proxy whose every method
 * call returns itself, except `then` (which makes the chain awaitable
 * and resolves to the configured rows). `count: 'exact'` queries get
 * the same shape.
 *
 * Use cases:
 *   const supabase = makeSupabaseStub({
 *     'inventory_items.select': { data: [{ id: 'a' }], error: null },
 *     'organization_members.select': { data: [{ role: 'admin' }], error: null },
 *   });
 *   const result = await supabase.from('inventory_items').select('*').eq('x', 1);
 *
 * Each tablename.select|insert|update|delete|rpc key maps to a result.
 */

import { vi } from 'vitest';

import { DEFAULT_MODULE_IDS, type ModuleId, type Permission } from '@stockpilot/core';

export interface QueryResult<T = unknown> {
  data: T;
  /** `hint` carries PostgREST's error hint (a function's `using hint = …`),
   *  `details` its DETAIL (`using detail = …`). */
  error: { message: string; code?: string; hint?: string; details?: string } | null;
  count?: number | null;
}

export interface SupabaseStub {
  /** The actual mock object — typed loosely on purpose. */
  client: any;  
  /** Records every from(table) call. */
  fromCalls: string[];
  /** Records every rpc(name, args) call. */
  rpcCalls: Array<{ name: string; args: unknown }>;
  /** Records the LAST chain of method names per (table, op) — useful
   *  to assert filter logic when a service makes a single query. When
   *  a service issues multiple queries to the same (table, op) within
   *  one call (e.g. paginated list + parallel aggregate), this only
   *  reflects the LAST one to finish recording. For multi-query
   *  assertions, use `chainsAll` below. */
  chains: Map<string, string[]>;
  /** Args passed to each chain method, in order. */
  chainArgs: Map<string, unknown[][]>;
  /** Every chain ever started against a (table, op), in declaration
   *  order. The first chain in each list matches the service's first
   *  `from(table).select(...)` call within a method, the second one
   *  the next, etc. Use this when a test needs to assert about a
   *  specific query in a multi-query method. */
  chainsAll: Map<string, string[][]>;
  /** Args matching chainsAll, same shape. */
  chainArgsAll: Map<string, unknown[][][]>;
}

/** What a function result receives: the chain that is being resolved. Lets a
 *  test answer per call (return rows filtered by the `.in` values, slice by the
 *  `.range` window, fail the Nth batch). Existing zero-argument functions
 *  ignore it. */
export interface MockCall {
  table: string;
  op: 'select' | 'insert' | 'update' | 'delete' | 'rpc';
  /** Method names in call order, e.g. ['select', 'eq', 'in', 'order', 'range']. */
  methods: string[];
  /** Arguments per method, same order as `methods`. */
  args: unknown[][];
}

type ResultMap = Record<string, QueryResult | ((call: MockCall) => QueryResult)>;

/** The arguments of the FIRST call to `method` in a mock chain, or undefined. */
export function callArgs(call: MockCall, method: string): unknown[] | undefined {
  const i = call.methods.indexOf(method);
  return i === -1 ? undefined : call.args[i];
}

/** Every `.in(column, values)` in a mock chain, as [column, values] pairs. */
export function inFilters(call: MockCall): Array<[string, unknown[]]> {
  const out: Array<[string, unknown[]]> = [];
  call.methods.forEach((m, i) => {
    if (m === 'in') out.push([call.args[i]?.[0] as string, call.args[i]?.[1] as unknown[]]);
  });
  return out;
}

/**
 * A select result that answers like PostgREST: it applies the query's OWN
 * filters (`eq`, `neq`, `is`, `gt`, `gte`, `lt`, `lte`, `in`, and
 * `.not(col, 'is', null)`, the archived-only lists' filter), its `.order()`
 * calls and its `.range()`/`.limit()` window (capped at max_rows, 1000) to
 * `rows`. Several `.order()` calls sort as PostgREST's `order=a,b` does: the
 * FIRST is the primary key and each later one only breaks its ties.
 * An `.or()` is evaluated too, for the logic-tree forms `col.op.value` with
 * op eq, neq, gt, gte, lt, lte or is (null, true, false), a value in double
 * quotes, and nested `and(...)` / `or(...)` (see evaluateLogicTree).
 * So a test fails when the code under test forgets a filter, instead of the
 * stub handing back every row whatever was asked. Any other method in the
 * chain (any other `.not()`, or an `.or()` form it cannot evaluate) throws, so
 * nothing is ignored silently. `rows` may be a function, to change the data
 * between calls.
 */
export function servedLikePostgrest(
  rows: ReadonlyArray<Record<string, unknown>> | (() => ReadonlyArray<Record<string, unknown>>),
): (call: MockCall) => QueryResult {
  return (call) => {
    const aborted = abortedAnswer(call);
    if (aborted) return aborted;
    const { out, from, to } = evaluateLikePostgrest(rows, call);
    return { data: out.slice(from, Math.min(to, from + 999) + 1), error: null };
  };
}

/** As supabase-js answers a request whose `.abortSignal(signal)` has
 *  fired: no rows and an AbortError (the fetch was aborted). Null when the
 *  chain has no signal, or it has not fired. */
function abortedAnswer(call: MockCall): QueryResult | null {
  const signal = callArgs(call, 'abortSignal')?.[0] as AbortSignal | undefined;
  if (!signal?.aborted) return null;
  return { data: null, error: { message: 'AbortError: This operation was aborted', code: '' }, count: null };
}

/** servedLikePostgrest's filters and order, with the window it asked for
 *  (not applied): every row the query's own filters keep, in its order. */
function evaluateLikePostgrest(
  rows: ReadonlyArray<Record<string, unknown>> | (() => ReadonlyArray<Record<string, unknown>>),
  call: MockCall,
): { out: Array<Record<string, unknown>>; from: number; to: number } {
  {
    let out = [...(typeof rows === 'function' ? rows() : rows)];
    let from = 0;
    let to = 999;
    const cmp = (a: unknown, b: unknown) => (a as number | string) < (b as number | string);
    /** Sort keys in call order; applied once, after the filters. */
    const orderKeys: Array<{ col: string; ascending: boolean }> = [];
    call.methods.forEach((method, i) => {
      const [col, value] = (call.args[i] ?? []) as [string, unknown];
      switch (method) {
        case 'select':
        case 'rpc':
        case 'abortSignal':
          break;
        case 'eq':
          out = out.filter((r) => r[col] === value);
          break;
        case 'neq':
          out = out.filter((r) => r[col] !== value);
          break;
        case 'is':
          out = out.filter((r) => (r[col] ?? null) === value);
          break;
        case 'gt':
          out = out.filter((r) => r[col] !== null && r[col] !== undefined && cmp(value, r[col]));
          break;
        case 'gte':
          out = out.filter((r) => r[col] !== null && r[col] !== undefined && !cmp(r[col], value));
          break;
        case 'lt':
          out = out.filter((r) => r[col] !== null && r[col] !== undefined && cmp(r[col], value));
          break;
        case 'lte':
          out = out.filter((r) => r[col] !== null && r[col] !== undefined && !cmp(value, r[col]));
          break;
        case 'in':
          out = out.filter((r) => (value as unknown[]).includes(r[col]));
          break;
        case 'or': {
          if ((value as { referencedTable?: unknown; foreignTable?: unknown } | undefined)?.referencedTable
            || (value as { foreignTable?: unknown } | undefined)?.foreignTable) {
            throw new Error('servedLikePostgrest cannot evaluate an .or() on a referenced table');
          }
          const terms = splitLogicTerms(col);
          out = out.filter((r) => terms.some((t) => evaluateLogicTree(t, r)));
          break;
        }
        case 'not': {
          // Only `.not(col, 'is', null)`: the rows whose col is set.
          const operand = call.args[i]?.[2];
          if (value !== 'is' || operand !== null) {
            throw new Error(
              `servedLikePostgrest cannot evaluate .not(${col}, ${String(value)}, ${String(operand)})`,
            );
          }
          out = out.filter((r) => (r[col] ?? null) !== null);
          break;
        }
        case 'order':
          // Collected, not applied here: re-sorting per call would make the
          // LAST .order() the primary key (a stable sort keeps only the
          // earlier keys as tiebreaks), the reverse of PostgREST.
          orderKeys.push({
            col,
            ascending: (value as { ascending?: boolean } | undefined)?.ascending !== false,
          });
          break;
        case 'range':
          from = Number(col);
          to = Number(value);
          break;
        case 'limit':
          to = from + Number(col) - 1;
          break;
        default:
          throw new Error(`servedLikePostgrest cannot evaluate .${method}()`);
      }
    });
    if (orderKeys.length > 0) {
      out.sort((a, b) => {
        for (const { col, ascending } of orderKeys) {
          const c = cmp(a[col], b[col]) ? -1 : cmp(b[col], a[col]) ? 1 : 0;
          if (c !== 0) return ascending ? c : -c;
        }
        return 0;
      });
    }
    return { out, from, to };
  }
}

/** Splits a PostgREST logic-tree list (`a.eq.1,and(b.gt.2,c.is.null)`) at
 *  its top-level commas, leaving commas inside parentheses or double quotes. */
function splitLogicTerms(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quoted = false;
  let current = '';
  for (const ch of list) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && ch === '(') depth += 1;
    if (!quoted && ch === ')') depth -= 1;
    if (!quoted && depth === 0 && ch === ',') {
      out.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.length > 0) out.push(current);
  return out;
}

/**
 * One term of a PostgREST logic tree against one row: `and(...)`, `or(...)`
 * or `col.op.value`, with op eq, neq, gt, gte, lt, lte or is. A
 * double-quoted value has its quotes taken off; the comparison follows the
 * row value's type (compareLogicValue); `is` takes null, true or false.
 * Anything else throws.
 */
function evaluateLogicTree(term: string, row: Record<string, unknown>): boolean {
  const nested = /^(and|or)\((.*)\)$/s.exec(term);
  if (nested) {
    const parts = splitLogicTerms(nested[2] as string);
    return nested[1] === 'and'
      ? parts.every((p) => evaluateLogicTree(p, row))
      : parts.some((p) => evaluateLogicTree(p, row));
  }
  const m = /^([A-Za-z0-9_]+)\.(eq|neq|gt|gte|lt|lte|is|ilike)\.(.*)$/s.exec(term);
  if (!m) throw new Error(`servedLikePostgrest cannot evaluate the .or() term ${term}`);
  const [, col, op, raw] = m as unknown as [string, string, string, string];
  const value = raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2 ? raw.slice(1, -1) : raw;
  const cell = row[col] ?? null;
  if (op === 'ilike') {
    // `%` is any run of characters, `_` any one; case ignored. Other pattern
    // syntax (a backslash escape) is refused.
    if (value.includes('\\')) throw new Error(`servedLikePostgrest cannot evaluate ${term}`);
    if (typeof cell !== 'string') return false;
    const re = new RegExp(
      `^${value
        .split('')
        .map((ch) => (ch === '%' ? '.*' : ch === '_' ? '.' : ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
        .join('')}$`,
      'is',
    );
    return re.test(cell);
  }
  if (op === 'is') {
    const want = value === 'null' ? null : value === 'true' ? true : value === 'false' ? false : undefined;
    if (want === undefined) throw new Error(`servedLikePostgrest cannot evaluate ${term}`);
    return cell === want;
  }
  if (cell === null) return false;
  const c = compareLogicValue(cell, value, term, op === 'eq' || op === 'neq');
  switch (op) {
    case 'eq':
      return c === 0;
    case 'neq':
      return c !== 0;
    case 'gt':
      return c > 0;
    case 'gte':
      return c >= 0;
    case 'lt':
      return c < 0;
    default:
      return c <= 0;
  }
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;
const NUMERIC = /^-?\d+(\.\d+)?$/;
/** A uuid: the one kind of text whose byte order is the database's order
 *  (a uuid column compares the 128-bit value; a text column's collation may
 *  ignore the hyphens, so other hyphenated text is not ordered here). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Compares a row's value with a logic-tree value the way Postgres would for
 * the column's type, or throws when it cannot tell: a number numerically, a
 * timestamp as a time (so `+00:00` and `Z` agree), a numeric string
 * numerically, and a uuid against a uuid in byte order. A boolean, and any
 * other text, is compared for equality only (`equalityOnly`: the term is eq
 * or neq); an order asked of them is refused, as is a backslash escape.
 */
function compareLogicValue(cell: unknown, value: string, term: string, equalityOnly: boolean): number {
  const refuse = (): never => {
    throw new Error(`servedLikePostgrest cannot compare in the .or() term ${term}`);
  };
  if (value.includes('\\')) refuse();
  const cmp = (a: number, b: number) => (a < b ? -1 : a > b ? 1 : 0);
  if (typeof cell === 'number') {
    const v = Number(value);
    if (!NUMERIC.test(value) || !Number.isFinite(v)) refuse();
    return cmp(cell, v);
  }
  if (typeof cell === 'boolean') {
    // Only eq/neq: false < true in Postgres, which a 0/1 answer cannot say.
    if ((value !== 'true' && value !== 'false') || !equalityOnly) refuse();
    return String(cell) === value ? 0 : 1;
  }
  if (typeof cell !== 'string') return refuse();
  if (ISO_TIMESTAMP.test(cell) || ISO_TIMESTAMP.test(value)) {
    const a = Date.parse(cell);
    const b = Date.parse(value);
    if (!ISO_TIMESTAMP.test(cell) || !ISO_TIMESTAMP.test(value) || Number.isNaN(a) || Number.isNaN(b)) {
      refuse();
    }
    return cmp(a, b);
  }
  if (NUMERIC.test(cell) && NUMERIC.test(value)) return cmp(Number(cell), Number(value));
  if (UUID.test(cell) && UUID.test(value)) return cell < value ? -1 : cell > value ? 1 : 0;
  // Other text: equality only (a collation may order it differently).
  if (!equalityOnly) refuse();
  return cell === value ? 0 : 1;
}

/**
 * servedLikePostgrest, and a HEAD COUNT (`select(cols, { count: 'exact',
 * head: true })`) answered as PostgREST answers one: no rows, and `count` =
 * how many rows the query's own filters keep (`eq`, `neq`, `is`, `in`), with
 * no range and no 1000-row cap, as its Content-Range header carries. Any
 * other method in a counted chain throws, so nothing is ignored silently.
 *
 * A COUNTED READ (`select(cols, { count: 'exact' })`, not head) is answered
 * with its window of rows and `count` = every row its filters keep (before
 * the window). As PostgREST 14 does (RangeQuery.hs): a window that starts
 * PAST the total is refused with 416 / PGRST103 and no rows; one that starts
 * exactly AT the total answers no rows and the count, with no error.
 */
export function countedLikePostgrest(
  rows: ReadonlyArray<Record<string, unknown>> | (() => ReadonlyArray<Record<string, unknown>>),
): (call: MockCall) => QueryResult {
  const served = servedLikePostgrest(rows);
  return (call) => {
    const aborted = abortedAnswer(call);
    if (aborted) return aborted;
    const options = callArgs(call, 'select')?.[1] as { count?: string; head?: boolean } | undefined;
    if (!options?.head && options?.count === 'exact') {
      const { out, from, to } = evaluateLikePostgrest(rows, call);
      if (from > out.length) {
        return {
          data: null,
          error: { code: 'PGRST103', message: 'Requested range not satisfiable' },
          count: null,
        };
      }
      return { data: out.slice(from, Math.min(to, from + 999) + 1), error: null, count: out.length };
    }
    if (!options?.head) return served(call);
    let out = [...(typeof rows === 'function' ? rows() : rows)];
    call.methods.forEach((method, i) => {
      const [col, value] = (call.args[i] ?? []) as [string, unknown];
      switch (method) {
        case 'select':
        case 'abortSignal':
          break;
        case 'eq':
          out = out.filter((r) => r[col] === value);
          break;
        case 'neq':
          out = out.filter((r) => r[col] !== value);
          break;
        case 'is':
          out = out.filter((r) => (r[col] ?? null) === value);
          break;
        case 'in':
          out = out.filter((r) => (value as unknown[]).includes(r[col]));
          break;
        default:
          throw new Error(`countedLikePostgrest cannot evaluate .${method}() in a count`);
      }
    });
    return { data: null, error: null, count: out.length };
  };
}

/** A minimal but GENUINE 26-byte PNG — the 8-byte signature, the IHDR
 *  length + tag, then 2x3 dimensions. Every byte is a literal from the PNG
 *  spec, so `sniffImage` classifies it as a real png. Used as the default
 *  `storage.download()` body (see the storage stub below). */
function MOCK_PNG_BYTES(): Uint8Array {
  const b = new Uint8Array(26);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  b.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
  new DataView(b.buffer).setUint32(16, 2);
  new DataView(b.buffer).setUint32(20, 3);
  return b;
}

function pickResult(
  resultMap: ResultMap,
  key: string,
  fallbackKey: string,
  call: MockCall,
): QueryResult {
  const v = resultMap[key] ?? resultMap[fallbackKey];
  if (!v) return { data: null, error: null };
  return typeof v === 'function' ? v(call) : v;
}

/**
 * Build a fresh Supabase client stub. `results` keys look like:
 *   "<table>.select" | "<table>.insert" | "<table>.update" | "<table>.delete"
 *   "rpc:<function_name>"
 * Missing keys default to `{ data: null, error: null }`.
 */
export function makeSupabaseStub(results: ResultMap = {}): SupabaseStub {
  const fromCalls: string[] = [];
  const rpcCalls: Array<{ name: string; args: unknown }> = [];
  const chains = new Map<string, string[]>();
  const chainArgs = new Map<string, unknown[][]>();
  const chainsAll = new Map<string, string[][]>();
  const chainArgsAll = new Map<string, unknown[][][]>();

  function makeChain(table: string): unknown {
    let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
    const chain: string[] = [];
    const args: unknown[][] = [];
    let registered = false;

    function record(method: string, methodArgs: unknown[]) {
      chain.push(method);
      args.push(methodArgs);
      chains.set(`${table}.${op}`, chain);
      chainArgs.set(`${table}.${op}`, args);
      // Register this chain into chainsAll on first record so callers
      // that issue multiple queries to the same (table, op) get an
      // ordered list. The same `chain`/`args` arrays are mutated as
      // additional methods are recorded, so the entry stays live.
      if (!registered) {
        const all = chainsAll.get(`${table}.${op}`) ?? [];
        all.push(chain);
        chainsAll.set(`${table}.${op}`, all);
        const allArgs = chainArgsAll.get(`${table}.${op}`) ?? [];
        allArgs.push(args);
        chainArgsAll.set(`${table}.${op}`, allArgs);
        registered = true;
      }
    }

    const stub: Record<string, unknown> = {};
    const handler: ProxyHandler<Record<string, unknown>> = {
      get(_target, prop: string) {
        if (prop === 'then') {
          // Resolve the chain when awaited.
          return (resolve: (v: QueryResult) => void) => {
            resolve(
              pickResult(results, `${table}.${op}`, `${table}.select`, {
                table,
                op,
                methods: chain,
                args,
              }),
            );
          };
        }
        if (prop === 'select') {
          return (...callArgs: unknown[]) => {
            // First call after from() locks op = select unless mutation happened.
            if (chain.length === 0) op = 'select';
            record('select', callArgs);
            return new Proxy(stub, handler);
          };
        }
        if (prop === 'insert') {
          op = 'insert';
          return (...callArgs: unknown[]) => {
            record('insert', callArgs);
            return new Proxy(stub, handler);
          };
        }
        if (prop === 'update') {
          op = 'update';
          return (...callArgs: unknown[]) => {
            record('update', callArgs);
            return new Proxy(stub, handler);
          };
        }
        if (prop === 'delete') {
          op = 'delete';
          return (...callArgs: unknown[]) => {
            record('delete', callArgs);
            return new Proxy(stub, handler);
          };
        }
        if (prop === 'upsert') {
          op = 'insert';
          return (...callArgs: unknown[]) => {
            record('upsert', callArgs);
            return new Proxy(stub, handler);
          };
        }
        if (prop === 'maybeSingle' || prop === 'single') {
          return () => {
            const result = pickResult(results, `${table}.${op}.${prop}`, `${table}.${op}`, {
              table,
              op,
              methods: chain,
              args,
            });
            const data =
              Array.isArray(result.data) && result.data.length > 0
                ? result.data[0]
                : Array.isArray(result.data)
                  ? null
                  : result.data;
            return Promise.resolve({ ...result, data });
          };
        }
        // Generic chainable filter: eq, neq, in, is, gt, gte, lt, lte,
        // like, ilike, contains, order, limit, range, etc.
        return (...callArgs: unknown[]) => {
          record(prop, callArgs);
          return new Proxy(stub, handler);
        };
      },
    };

    return new Proxy(stub, handler);
  }

  /**
   * An rpc() result is chainable like supabase-js's (a set-returning function
   * can be paged: `.rpc(fn, args).order('id').range(0, 999)`) and resolves
   * when awaited. The MockCall a result function receives has 'rpc' first,
   * with the call's args object at `args[0][0]` as before, then each chained
   * method and its arguments, so `servedLikePostgrest` can page an rpc too.
   *
   * A plain `await rpc(fn, args)` is answered at CALL time, as it always was:
   * tests that fire several calls concurrently read "the call being answered"
   * from `rpcCalls` at that moment. Only a call that is then chained is
   * answered again when awaited, with the whole chain (so a result function
   * runs twice for a chained call; keep such functions free of counters).
   */
  function makeRpcChain(name: string, rpcArgs: unknown): unknown {
    const methods: string[] = ['rpc'];
    const args: unknown[][] = [[rpcArgs]];
    const call = (): MockCall => ({ table: name, op: 'rpc', methods: [...methods], args: [...args] });
    let eager: { value: QueryResult } | { error: unknown };
    try {
      eager = { value: pickResult(results, `rpc:${name}`, `rpc:${name}`, call()) };
    } catch (e) {
      eager = { error: e };
    }
    let chained = false;
    const target: Record<string, unknown> = {};
    const handler: ProxyHandler<Record<string, unknown>> = {
      get(_t, prop: string) {
        if (prop === 'then') {
          return (resolve: (v: QueryResult) => void, reject?: (e: unknown) => void) => {
            try {
              if (chained) {
                resolve(pickResult(results, `rpc:${name}`, `rpc:${name}`, call()));
              } else if ('value' in eager) {
                resolve(eager.value);
              } else {
                throw eager.error;
              }
            } catch (e) {
              if (reject) reject(e);
              else throw e;
            }
          };
        }
        return (...callArgs: unknown[]) => {
          chained = true;
          methods.push(prop);
          args.push(callArgs);
          return new Proxy(target, handler);
        };
      },
    };
    return new Proxy(target, handler);
  }

  const client = {
    from: vi.fn((table: string) => {
      fromCalls.push(table);
      return makeChain(table);
    }),
    rpc: vi.fn((name: string, args: unknown) => {
      rpcCalls.push({ name, args });
      return makeRpcChain(name, args);
    }),
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: { id: 'test-user-id', email: 'test@example.com' } },
        error: null,
      })),
      mfa: {
        listFactors: vi.fn(async () => ({
          data: { all: [], totp: [] },
          error: null,
        })),
        getAuthenticatorAssuranceLevel: vi.fn(async () => ({
          data: { currentLevel: 'aal1' },
          error: null,
        })),
      },
    },
    storage: {
      from: vi.fn(() => ({
        upload: vi.fn(async () => ({ data: { path: 'mock-path' }, error: null })),
        getPublicUrl: vi.fn(() => ({ data: { publicUrl: 'https://mock/file' } })),
        createSignedUrl: vi.fn(async () => ({
          data: { signedUrl: 'https://mock/signed' },
          error: null,
        })),
        createSignedUrls: vi.fn(async () => ({ data: [], error: null })),
        createSignedUploadUrl: vi.fn(async () => ({
          data: { signedUrl: 'https://mock/upload', token: 'mock-token' },
          error: null,
        })),
        // Defaults to a REAL, minimal PNG rather than an empty blob. The
        // finalize-time magic-byte guard (MED-23) rejects a body whose bytes
        // are not an image and DELETES the object, so a stub serving garbage
        // would make every ordinary "an image was uploaded" test fail for a
        // reason that has nothing to do with what it is testing. Tests that
        // want the rejection path override `download` with their own spy.
        download: vi.fn(async () => ({
          data: { arrayBuffer: async () => MOCK_PNG_BYTES().buffer },
          error: null,
        })),
        // As storage answers: the objects it deleted.
        remove: vi.fn(async (paths: string[]) => ({ data: paths.map((name) => ({ name })), error: null })),
      })),
    },
    channel: vi.fn(() => ({
      on: vi.fn().mockReturnThis(),
      subscribe: vi.fn(),
    })),
    removeChannel: vi.fn(),
  };

  return { client, fromCalls, rpcCalls, chains, chainArgs, chainsAll, chainArgsAll };
}

/**
 * Convenience constructor for a ServiceContext-shaped object pointing
 * at a stub client. Tests pass this directly into Service constructors:
 *   new InventoryService(makeServiceContext(stub.client));
 */
export function makeServiceContext(
  supabase: unknown,
  overrides: Partial<{
    organizationId: string;
    userId: string;
    role: 'owner' | 'admin' | 'manager' | 'staff' | 'viewer';
    mfaRequired: boolean;
    mfaSatisfied: boolean;
    enabledModules: Set<ModuleId>;
    /** EFFECTIVE permission set (matrix overrides applied). When provided,
     *  can(ctx, …) reads it INSTEAD of the static role defaults — pass it to
     *  model a granted/revoked permission (e.g. a viewer granted a read perm).
     *  Omit to keep the static-role fallback most tests rely on. */
    permissions: ReadonlySet<string>;
  }> = {},
) {
  return {
    organizationId: overrides.organizationId ?? 'org-test',
    userId: overrides.userId ?? 'user-test',
    role: overrides.role ?? 'admin',
    // Tests hand plain string sets; ServiceContext types this Set<Permission>.
    ...(overrides.permissions
      ? { permissions: overrides.permissions as Set<Permission> }
      : {}),
    // Default to MFA-not-required so existing tests don't have to opt
    // out. Tests covering the MFA gate explicitly set the flags.
    mfaRequired: overrides.mfaRequired ?? false,
    mfaSatisfied: overrides.mfaSatisfied ?? true,
    // Default to the FULL charter-school module set — existing service
    // tests represent a grandfathered org with everything enabled, so a
    // newly-added assertModuleEnabled gate is a no-op for them. Tests
    // covering the module gate pass an explicit set that EXCLUDES the
    // module under test.
    enabledModules: overrides.enabledModules ?? new Set<ModuleId>(DEFAULT_MODULE_IDS),

    supabase: supabase as any,
  };
}
