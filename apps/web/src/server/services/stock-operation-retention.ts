import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';

/**
 * STOCK OPERATION RETENTION (F11-4), run by the daily purge-ai-chat-history
 * cron (apps/web/vercel.json, 0 4 * * * UTC) after its own work and after the
 * retry key retention: it takes no cron entry of its own. Calls
 * purge_stock_operations() (migration 0630), which deletes the records of
 * applied quick adjustments (public.stock_operations) older than their type's
 * floor (400 days), oldest first, at most 5,000 a call, and answers
 * {"deleted": n, "by_type": {...}}, until a call removes fewer than 5,000:
 * at most MAX_CALLS calls and RUN_BUDGET_MS a run, whichever comes first.
 * What a run leaves, the next one takes. With nothing to do, a run is one
 * cheap call.
 *
 * DEFAULT OFF. It runs only when STOCK_OPERATION_RETENTION_FLAG is exactly "on"
 * (any case, spaces ignored). Unset, empty or any other value, it does
 * nothing and never calls the database: a job that deletes stored rows must
 * not start because a setting is missing or misspelled, and the deploy order
 * (web before the migration, the release kit's counts first) is then safe
 * with no setting at all. To switch it off again, set the flag to anything
 * else or remove it: no migration, no deploy of code.
 * Another way: `revoke execute on function public.purge_stock_operations() from
 * service_role` (a call then answers 42501: the run stops, reported).
 *
 * A run that stops with work left (MAX_CALLS, RUN_BUDGET_MS or a table that
 * stayed busy) is reported once, as a warning, with counts only. The function
 * missing (42883, PGRST202: this code may ship before migration 0630) is
 * reported once as a warning. Any other error is reported. It never throws:
 * the cron it rides on is never failed by it. The answer is counts only,
 * never a row, an operation id or an organization.
 */

/** What one purge_stock_operations() call removes, at most (the function's batch). */
const PURGE_BATCH = 5000;
/** Calls in one run, at most (a busy call counts as a call): 100,000 rows. */
const MAX_CALLS = 20;
/** No call starts after this long into the run. */
const RUN_BUDGET_MS = 20_000;
/** The wait after a call that found the table busy (55P03). */
const BUSY_RETRY_MS = 500;
/** Busy calls in a row that end the run, reported. */
const BUSY_STOP_AFTER = 3;

/** A function the database does not have (Postgres, then PostgREST's schema cache). */
const MISSING_FUNCTION_CODES = new Set(['42883', 'PGRST202']);
/** The service role may not run the function (its grant was taken away on purpose). */
const NOT_ALLOWED_CODE = '42501';

const TAG = 'cron.stock-operation-retention';

export type StockOperationStop = 'call_limit' | 'time_limit' | 'busy' | 'missing' | 'not_allowed';

export interface StockOperationRetentionResult {
  /** False when the flag is not "on". Nothing was called. */
  enabled: boolean;
  /** False when the run could not do its work (missing function, grant gone, error). */
  ok: boolean;
  deleted: number;
  byType: Record<string, number>;
  calls: number;
  stoppedEarly: boolean;
  stop: StockOperationStop | null;
  /** Only when the run failed: true for an error other than the stops above. */
  failed: boolean;
}

/** A count from the function's answer: a whole number from 0 up, or null. */
function countOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function stockOperationRetentionEnabled(): boolean {
  return (env.STOCK_OPERATION_RETENTION_FLAG ?? '').trim().toLowerCase() === 'on';
}

export async function runStockOperationRetention(): Promise<StockOperationRetentionResult> {
  const result: StockOperationRetentionResult = {
    enabled: false,
    ok: true,
    deleted: 0,
    byType: {},
    calls: 0,
    stoppedEarly: false,
    stop: null,
    failed: false,
  };
  if (!stockOperationRetentionEnabled()) return result;
  result.enabled = true;

  const started = Date.now();
  let busyInARow = 0;
  let code: string | null = null;

  try {
    const admin = createAdminClient();
    for (;;) {
      if (result.calls >= MAX_CALLS) {
        result.stop = 'call_limit';
        break;
      }
      if (Date.now() - started >= RUN_BUDGET_MS) {
        result.stop = 'time_limit';
        break;
      }
      result.calls += 1;
      const { data, error } = await admin.rpc('purge_stock_operations');
      if (error) {
        const errCode = String((error as { code?: unknown }).code ?? 'no code');
        if (MISSING_FUNCTION_CODES.has(errCode)) {
          result.stop = 'missing';
          code = errCode;
          break;
        }
        if (errCode === NOT_ALLOWED_CODE) {
          result.stop = 'not_allowed';
          code = errCode;
          break;
        }
        if (errCode === '55P03') {
          busyInARow += 1;
          if (busyInARow >= BUSY_STOP_AFTER) {
            result.stop = 'busy';
            break;
          }
          await pause(BUSY_RETRY_MS);
          continue;
        }
        throw new Error(`purge_stock_operations failed (${errCode})`);
      }
      busyInARow = 0;
      const answer = (data ?? {}) as { deleted?: unknown; by_type?: unknown };
      const removed = countOf(answer.deleted);
      if (removed === null) throw new Error('purge_stock_operations answered without its count');
      result.deleted += removed;
      if (answer.by_type && typeof answer.by_type === 'object') {
        for (const [scope, n] of Object.entries(answer.by_type as Record<string, unknown>)) {
          const c = countOf(n);
          if (c !== null) result.byType[scope] = (result.byType[scope] ?? 0) + c;
        }
      }
      if (removed < PURGE_BATCH) break;
    }
  } catch (err) {
    // Awaited: an answer sent first could leave the report's POST in flight
    // on a suspended instance. reportError never throws.
    await reportError(err, { tag: TAG, extra: { calls: result.calls, deleted: result.deleted } });
    result.ok = false;
    result.failed = true;
    return result;
  }

  result.stoppedEarly = result.stop !== null;
  if (result.stop === 'missing' || result.stop === 'not_allowed') result.ok = false;
  if (result.stop !== null) {
    const why =
      result.stop === 'busy'
        ? 'the table stayed busy'
        : result.stop === 'call_limit'
          ? 'more was left than one run takes'
          : result.stop === 'missing'
            ? 'the purge function is missing'
            : result.stop === 'not_allowed'
              ? 'the service role may not run the purge function'
              : 'the run reached its time limit';
    await reportError(new Error(`Stock operation retention stopped: ${why}`), {
      tag: TAG,
      level: 'warning',
      extra: {
        calls: result.calls,
        deleted: result.deleted,
        stop: result.stop,
        ...(code ? { code } : {}),
      },
    });
  }
  console.info(
    `[${TAG}]`,
    JSON.stringify({
      deleted: result.deleted,
      byType: result.byType,
      calls: result.calls,
      stop: result.stop,
    }),
  );
  return result;
}
