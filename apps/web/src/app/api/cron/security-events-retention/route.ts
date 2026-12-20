import { NextResponse } from 'next/server';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
import { runAutoResponsePurge } from '@/server/security/auto-response/upkeep';
import { sweepFactorConfirmPermissions } from '@/server/security/factor-confirm-permission';
import { runPasskeyMaintenance } from '@/server/security/passkey-maintenance';
import { runHeldUploadsRetention } from '@/server/services/platform/held-uploads';
import { secretsEqual } from '@/server/services/lib/system-context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/**
 * The hard limit, explicit. The first loop starts no call after RUN_BUDGET_MS
 * (45 s), the sign-in alerts loop none after SIGN_IN_ALERTS_BUDGET_MS (30 s)
 * of its own, the event samples loop none after EVENT_SAMPLES_BUDGET_MS
 * (15 s) of its own and the security alerts loop none after
 * SECURITY_ALERTS_BUDGET_MS (5 s) of its own; in each, the call in flight then
 * waits at most 2 s for its turn (each function's lock_timeout) and removes
 * at most 5,000 rows (and clears at most 5,000 hashes), so a run ends inside
 * 120 s (95 s of budgets and four calls in flight). The held files' step
 * (part 6, stage 6b) runs beside those loops from the start, not after them:
 * no call of it starts after its own 40 s, and it ends within about 72 s
 * (server/services/platform/held-uploads.ts). Automatic response's purge
 * (part 5, stage 5) also runs beside them from the start: no call of it
 * starts after its own 15 s, and each call is cut at 5 s
 * (server/security/auto-response/upkeep.ts). The upload scans' purge (part
 * 6, stage 6e-2) also runs beside them from the start, not after them, so
 * the four loops' sum above is unchanged: no call of it starts after its own
 * UPLOAD_SCANS_BUDGET_MS (5 s), and its call in flight waits at most 2 s for
 * its turn and removes at most 5,000 rows.
 */
export const maxDuration = 120;

// Route files export only what Next reads (route.test.ts pins these values).

/** What one purge_security_events() call handles of each kind, at most. */
const PURGE_BATCH = 5000;
/** Calls in one run, at most (a busy turn counts as a call). */
const MAX_CALLS = 40;
/** No call starts after this long into the run. */
const RUN_BUDGET_MS = 45_000;
/** The wait after a call that found the table busy (55P03). */
const BUSY_RETRY_MS = 500;
/** Busy calls in a row that end the run, reported. */
const BUSY_STOP_AFTER = 3;

/** No sign-in alerts call starts after this long into that loop (part 3). */
const SIGN_IN_ALERTS_BUDGET_MS = 30_000;

/** No event samples call starts after this long into that loop (part 5, stage 3). */
const EVENT_SAMPLES_BUDGET_MS = 15_000;

/**
 * No security alerts call starts after this long into that loop (part 5,
 * stage 4). The alerts are a few rows a day; a call removes those claimed
 * more than 400 days ago, so this loop is one cheap call on every day there
 * is.
 */
const SECURITY_ALERTS_BUDGET_MS = 5_000;

/**
 * No upload scans call starts after this long into that loop (part 6, stage
 * 6e-2). At most about 3,000 rows a day become due (0488's daily bounds), so
 * this loop is one cheap call on every day there is.
 */
const UPLOAD_SCANS_BUDGET_MS = 5_000;

/** A function the database does not have (Postgres, then PostgREST's schema cache). */
const MISSING_FUNCTION_CODES = new Set(['42883', 'PGRST202']);

const TAG = 'cron.security-events-retention';

type StopReason = 'call_limit' | 'time_limit' | 'busy';

/** A count from the function's answer: a whole number from 0 up, or null. */
function countOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * SECURITY EVENTS RETENTION, four times a day at 35 minutes past the hour,
 * every sixth hour UTC (vercel.json; five minutes clear of the security alert
 * job, which runs every ten minutes and holds automatic response's upkeep
 * lock for its sweep, so the two never meet on the same minute): calls purge_security_events() (migration
 * security_events), which deletes rows older than 90 days and clears the
 * source hash from rows older than 24 hours, at most 5,000 of each per call,
 * until both counts come back under 5,000: at most MAX_CALLS calls and
 * RUN_BUDGET_MS a run, whichever comes first. What a run leaves, the next one
 * takes. With nothing to do, a run is one cheap call.
 *
 * Four runs a day clear up to 800,000 hashes, more than the writer admits
 * with no organization in a day (200 rows a minute). A run that stops on
 * MAX_CALLS or RUN_BUDGET_MS still had work left, which means the purge is
 * being outrun; that stop is reported (warning), once per run.
 *
 * The function runs one call at a time with the recorder (an advisory lock);
 * a call that waits 2 s for its turn ends with 55P03. One such call is tried
 * again on the next turn of the loop, BUSY_RETRY_MS later; BUSY_STOP_AFTER in
 * a row end the run, and that stop is reported the same way. Any other error
 * is reported and answered 500.
 *
 * The answer: the summed counts, the number of calls, and whether the run
 * stopped before the work was done, and why. Never a row.
 *
 * SIGN-IN ALERTS (part 3 of the security tools): the same run then calls
 * purge_sign_in_alerts() (migration sign_in_alerts), which deletes alerts
 * older than 90 days, at most 5,000 a call, by the same rule: again while a
 * call removes 5,000, at most MAX_CALLS calls, a busy call (55P03) tried again
 * BUSY_RETRY_MS later and BUSY_STOP_AFTER in a row ending it, and no call
 * after SIGN_IN_ALERTS_BUDGET_MS of its own. It runs whether or not the first
 * loop failed: the two tables are apart. The first loop's early stop and
 * summary line are given as soon as that loop ends, before this one starts,
 * so a failure here never hides them. This loop's early stop and its errors
 * are reported the same way, once, marked with the table; an error in either
 * loop answers 500.
 *
 * EVENT SAMPLES (part 5, stage 3: what scanners asked for): then
 * purge_security_event_samples() (migration 0479), which deletes samples whose
 * hour began more than 90 days ago, at most 5,000 a call and answers
 * {"deleted": n}, by the same rule again, with EVENT_SAMPLES_BUDGET_MS of its
 * own, whether or not an earlier loop failed. The function missing (42883,
 * PGRST202) ends this loop only: this code ships after migration 0479 is
 * live, so a missing function means the migration was rolled back or
 * something is wrong. It is reported once per run (warning, marked with the
 * table, the code and nothing else) and said in the answer as
 * `eventSamples: { ok: false, missing: true, ... }` and in the summary line;
 * the other purges' work and answer are unchanged. Its early stop and its
 * errors are reported like the others', marked with its table; an error
 * answers 500.
 *
 * SECURITY ALERTS (part 5, stage 4): last, platform_security_alert_purge()
 * (migration 0480), which deletes alerts claimed more than 400 days ago (the
 * change rows are kept), at most 5,000 a call, and answers {"deleted": n}, by
 * the same rule as the event samples, with SECURITY_ALERTS_BUDGET_MS of its
 * own, whether or not an earlier loop failed, and with the same tolerance:
 * the function missing (42883, PGRST202; this code ships after 0480 is live)
 * ends this loop only, reported once per run as a warning marked with the
 * table and the code, and said as `securityAlerts: { ok: false, missing:
 * true, ... }`; its early stop and its errors are reported the same way; an
 * error answers 500.
 *
 * The passkey upkeep (server/security/passkey-maintenance.ts: the purge of
 * old challenges and removed passkeys, the sweep, the counts, the Auth
 * version check) runs alongside, started after the secret check. It never
 * throws and never changes this answer.
 *
 * HELD FILES (part 6, stage 6b; runHeldUploadsRetention in server/services/
 * platform/held-uploads.ts) also run alongside, started after the secret
 * check, in their own time budget: the purge's two steps (claim the rows due,
 * delete their held copies, confirm ONLY the ones storage confirmed gone),
 * then the sweep of the held bucket for copies no held row leads to (stable
 * pages, every page listed before anything is deleted, folder entries and
 * objects younger than 15 minutes skipped, asked of the primary). It never
 * throws. Its answer is `heldUploads`, counts only, with `partial` when it
 * stopped with work left; its functions missing is `heldUploads: { ok: false,
 * missing: true, ... }` (reported once as a warning) and leaves the answer
 * 200; any other failure is reported and answers 500, like the loops above.
 *
 * AUTOMATIC RESPONSE (part 5, stage 5; runAutoResponsePurge in
 * server/security/auto-response/upkeep.ts) also runs alongside, started after
 * the secret check: platform_auto_response_purge() while it says there is
 * more, within its own budget, stopping at once when the sweep holds their
 * shared lock (once more after a short pause, within its budget). It never
 * throws. Its answer is `autoResponse`, counts only, with why it stopped. ITS
 * OWN FAILURE IS CONTAINED (review S6): busy, slow, its function missing or an
 * error is reported inside and carried in `autoResponse` (ok, stop, missing);
 * it never turns this job's answer 500, so it can never hide or be mistaken
 * for a failure of the purges above.
 *
 * UPLOAD SCANS (part 6, stage 6e-2: the known-malware scan's record) also
 * run beside the loops, started after the secret check: purge_upload_scans()
 * (migration 0488), which deletes rows recorded more than 90 days ago, at
 * most 5,000 a call, and answers {"deleted": n}, by the event samples' rule,
 * with UPLOAD_SCANS_BUDGET_MS of its own. This code may ship before 0488:
 * the function missing (42883, PGRST202) ends this loop only, reported once
 * per run as a warning marked with the table and the code, and said as
 * `uploadScans: { ok: false, missing: true, ... }`; the answer stays 200.
 * Its early stop and its errors are reported the same way; an error answers
 * 500. It is awaited after the security alerts, so its summary line comes
 * after theirs.
 *
 * PERMISSIONS (server/security/factor-confirm-permission.ts) also run beside
 * the loops, started after the secret check: the rows of the table the server
 * writes before a confirmation, a day past their expiry, go. A table that is
 * not there is tolerated and any other failure is reported inside; neither
 * changes this job's answer, and it does not depend on the passkey upkeep.
 *
 * Auth: Bearer ${CRON_SECRET}, compared in constant time, FAIL-CLOSED when
 * CRON_SECRET is unset (as purge-ai-chat-history): an unauthenticated GET must
 * never reach the service-role client.
 */
export async function GET(req: Request) {
  if (!env.CRON_SECRET) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const auth = req.headers.get('authorization') ?? '';
  if (!secretsEqual(auth, `Bearer ${env.CRON_SECRET}`)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const passkeyUpkeep = runPasskeyMaintenance();
  // Started now, beside the loops below; awaited before the answer.
  const heldUploadsStep = runHeldUploadsRetention();
  const autoResponseStep = runAutoResponsePurge();
  const uploadScansStep = purgeUploadScans();
  const factorPermissionsStep = sweepFactorConfirmPermissions().catch(() => null);
  const started = Date.now();
  let deleted = 0;
  let hashesCleared = 0;
  let calls = 0;
  let busyInARow = 0;
  let stop: StopReason | null = null;
  let failed = false;

  try {
    const admin = createAdminClient();
    for (;;) {
      if (calls >= MAX_CALLS) {
        stop = 'call_limit';
        break;
      }
      if (Date.now() - started >= RUN_BUDGET_MS) {
        stop = 'time_limit';
        break;
      }
      calls += 1;
      const { data, error } = await admin.rpc('purge_security_events');
      if (error) {
        if ((error as { code?: unknown }).code === '55P03') {
          busyInARow += 1;
          if (busyInARow >= BUSY_STOP_AFTER) {
            stop = 'busy';
            break;
          }
          await pause(BUSY_RETRY_MS);
          continue;
        }
        const code = String((error as { code?: unknown }).code ?? 'no code');
        throw new Error(`purge_security_events failed (${code})`);
      }
      busyInARow = 0;
      const answer = (data ?? {}) as { deleted?: unknown; hashes_cleared?: unknown };
      const removed = countOf(answer.deleted);
      const cleared = countOf(answer.hashes_cleared);
      if (removed === null || cleared === null) {
        throw new Error('purge_security_events answered without its two counts');
      }
      deleted += removed;
      hashesCleared += cleared;
      if (removed < PURGE_BATCH && cleared < PURGE_BATCH) break;
    }
  } catch (err) {
    // Awaited: an answer sent first could leave the report's POST in flight
    // on a suspended instance. reportError never throws.
    await reportError(err, { tag: TAG, extra: { calls, deleted, hashesCleared } });
    failed = true;
  }

  // The security events purge is reported and summed up as soon as its loop
  // ends, before the sign-in alerts purge runs, so a stopped or failed
  // sign-in alerts purge never hides what this one did.
  const events = { deleted, hashesCleared, calls, stoppedEarly: stop !== null, stop };
  if (!failed) {
    if (stop !== null) {
      // The run ended with work left: the table stayed busy, or there was more
      // to purge than one run takes (a sustained flood can write faster than
      // this job removes). Said once per run, with counts only, so a purge
      // that is being outrun is seen before the 24-hour rule stops holding.
      const why =
        stop === 'busy'
          ? 'the table stayed busy'
          : stop === 'call_limit'
            ? 'more was left than one run takes'
            : 'the run reached its time limit';
      await reportError(new Error(`Security events retention stopped: ${why}`), {
        tag: TAG,
        level: 'warning',
        extra: { calls, deleted, hashesCleared, stop },
      });
    }
    console.info(`[${TAG}]`, JSON.stringify(events));
  }

  // Part 3: the sign-in alerts, whether or not the first loop failed. Its own
  // failure or early stop is reported inside, once, marked with its table.
  const signInAlerts = await purgeSignInAlerts();
  if (signInAlerts !== null) {
    console.info(`[${TAG}]`, JSON.stringify({ table: 'sign_in_alerts', ...signInAlerts }));
  }
  // Part 5, stage 3: the event samples, whether or not an earlier loop failed.
  const eventSamples = await purgeEventSamples();
  if (eventSamples !== null) {
    console.info(`[${TAG}]`, JSON.stringify({ table: 'security_event_samples', ...eventSamples }));
  }
  // Part 5, stage 4: the security alerts, whether or not an earlier loop failed.
  const securityAlerts = await purgeSecurityAlerts();
  if (securityAlerts !== null) {
    console.info(
      `[${TAG}]`,
      JSON.stringify({ table: 'platform_security_alerts', ...securityAlerts }),
    );
  }
  // Part 6, stage 6e-2: the upload scans' record, started beside the loops above.
  const uploadScans = await uploadScansStep;
  if (uploadScans !== null) {
    console.info(`[${TAG}]`, JSON.stringify({ table: 'upload_scans', ...uploadScans }));
  }
  // Part 6, stage 6b: the held files, started beside the loops above.
  const heldUploads = await heldUploadsStep;
  if (heldUploads !== null) {
    console.info(`[${TAG}]`, JSON.stringify({ table: 'held_uploads', ...heldUploads }));
  }
  // The server's short-lived permissions a day past their expiry: started
  // beside the loops above, contained (it never changes this answer), and
  // independent of the passkey upkeep.
  await factorPermissionsStep;
  // Part 5, stage 5: automatic response's purge, started beside the loops above.
  const autoResponse = await autoResponseStep;
  console.info(`[${TAG}]`, JSON.stringify({ table: 'platform_auto_responses', ...autoResponse }));
  if (
    failed ||
    signInAlerts === null ||
    eventSamples === null ||
    securityAlerts === null ||
    uploadScans === null ||
    heldUploads === null
  ) {
    await passkeyUpkeep;
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }

  await passkeyUpkeep;
  return NextResponse.json({
    ok: true,
    ...events,
    signInAlerts,
    eventSamples,
    securityAlerts,
    uploadScans,
    heldUploads,
    autoResponse,
  });
}

/** The sign-in alerts loop's answer, for the run's own answer. */
interface SignInAlertsPurge {
  deleted: number;
  calls: number;
  stoppedEarly: boolean;
  stop: StopReason | null;
}

/**
 * purge_sign_in_alerts() until a call removes fewer than PURGE_BATCH, by the
 * first loop's rule (see GET). Null when it failed (reported, counts only).
 * Never throws.
 */
async function purgeSignInAlerts(): Promise<SignInAlertsPurge | null> {
  const started = Date.now();
  let deleted = 0;
  let calls = 0;
  let busyInARow = 0;
  let stop: StopReason | null = null;
  try {
    const admin = createAdminClient();
    for (;;) {
      if (calls >= MAX_CALLS) {
        stop = 'call_limit';
        break;
      }
      if (Date.now() - started >= SIGN_IN_ALERTS_BUDGET_MS) {
        stop = 'time_limit';
        break;
      }
      calls += 1;
      const { data, error } = await admin.rpc('purge_sign_in_alerts');
      if (error) {
        if ((error as { code?: unknown }).code === '55P03') {
          busyInARow += 1;
          if (busyInARow >= BUSY_STOP_AFTER) {
            stop = 'busy';
            break;
          }
          await pause(BUSY_RETRY_MS);
          continue;
        }
        const code = String((error as { code?: unknown }).code ?? 'no code');
        throw new Error(`purge_sign_in_alerts failed (${code})`);
      }
      busyInARow = 0;
      const removed = countOf(data);
      if (removed === null) throw new Error('purge_sign_in_alerts answered without its count');
      deleted += removed;
      if (removed < PURGE_BATCH) break;
    }
  } catch (err) {
    await reportError(err, { tag: TAG, extra: { table: 'sign_in_alerts', calls, deleted } });
    return null;
  }
  if (stop !== null) {
    const why =
      stop === 'busy'
        ? 'the table stayed busy'
        : stop === 'call_limit'
          ? 'more was left than one run takes'
          : 'the run reached its time limit';
    await reportError(new Error(`Sign-in alerts retention stopped: ${why}`), {
      tag: TAG,
      level: 'warning',
      extra: { table: 'sign_in_alerts', calls, deleted, stop },
    });
  }
  return { deleted, calls, stoppedEarly: stop !== null, stop };
}

/** The event samples loop's answer, for the run's own answer. */
interface EventSamplesPurge {
  /** False when the purge could not run at all (the function missing). */
  ok: boolean;
  deleted: number;
  calls: number;
  stoppedEarly: boolean;
  stop: StopReason | null;
  /** The purge function is not in the database (migration 0479 rolled back?): nothing was purged; reported. */
  missing: boolean;
}

/**
 * purge_security_event_samples() until a call removes fewer than PURGE_BATCH,
 * by the first loop's rule (see GET), within EVENT_SAMPLES_BUDGET_MS. The
 * function missing ends the loop with `ok: false, missing: true`, reported
 * once as a warning. Null when it failed (reported, counts only). Never
 * throws.
 */
async function purgeEventSamples(): Promise<EventSamplesPurge | null> {
  const started = Date.now();
  let deleted = 0;
  let calls = 0;
  let busyInARow = 0;
  let stop: StopReason | null = null;
  let missing: string | null = null;
  try {
    const admin = createAdminClient();
    for (;;) {
      if (calls >= MAX_CALLS) {
        stop = 'call_limit';
        break;
      }
      if (Date.now() - started >= EVENT_SAMPLES_BUDGET_MS) {
        stop = 'time_limit';
        break;
      }
      calls += 1;
      const { data, error } = await admin.rpc('purge_security_event_samples');
      if (error) {
        const code = String((error as { code?: unknown }).code ?? 'no code');
        if (MISSING_FUNCTION_CODES.has(code)) {
          missing = code;
          break;
        }
        if (code === '55P03') {
          busyInARow += 1;
          if (busyInARow >= BUSY_STOP_AFTER) {
            stop = 'busy';
            break;
          }
          await pause(BUSY_RETRY_MS);
          continue;
        }
        throw new Error(`purge_security_event_samples failed (${code})`);
      }
      busyInARow = 0;
      const removed = countOf((data as { deleted?: unknown } | null)?.deleted);
      if (removed === null)
        throw new Error('purge_security_event_samples answered without its count');
      deleted += removed;
      if (removed < PURGE_BATCH) break;
    }
  } catch (err) {
    await reportError(err, {
      tag: TAG,
      extra: { table: 'security_event_samples', calls, deleted },
    });
    return null;
  }
  if (stop !== null) {
    const why =
      stop === 'busy'
        ? 'the table stayed busy'
        : stop === 'call_limit'
          ? 'more was left than one run takes'
          : 'the run reached its time limit';
    await reportError(new Error(`Security event samples retention stopped: ${why}`), {
      tag: TAG,
      level: 'warning',
      extra: { table: 'security_event_samples', calls, deleted, stop },
    });
  }
  if (missing !== null) {
    await reportError(
      new Error('Security event samples retention: the purge function is missing'),
      {
        tag: TAG,
        level: 'warning',
        extra: { table: 'security_event_samples', code: missing },
      },
    );
  }
  return {
    ok: missing === null,
    deleted,
    calls,
    stoppedEarly: stop !== null,
    stop,
    missing: missing !== null,
  };
}

/** The security alerts loop's answer, for the run's own answer. */
interface SecurityAlertsPurge {
  /** False when the purge could not run at all (the function missing). */
  ok: boolean;
  deleted: number;
  calls: number;
  stoppedEarly: boolean;
  stop: StopReason | null;
  /** The purge function is not in the database (migration 0480 rolled back?): nothing was purged; reported. */
  missing: boolean;
}

/**
 * platform_security_alert_purge() until a call removes fewer than PURGE_BATCH,
 * by the first loop's rule (see GET), within SECURITY_ALERTS_BUDGET_MS. The
 * function missing ends the loop with `ok: false, missing: true`, reported
 * once as a warning. Null when it failed (reported, counts only). Never
 * throws.
 */
async function purgeSecurityAlerts(): Promise<SecurityAlertsPurge | null> {
  const started = Date.now();
  let deleted = 0;
  let calls = 0;
  let busyInARow = 0;
  let stop: StopReason | null = null;
  let missing: string | null = null;
  try {
    const admin = createAdminClient();
    for (;;) {
      if (calls >= MAX_CALLS) {
        stop = 'call_limit';
        break;
      }
      if (Date.now() - started >= SECURITY_ALERTS_BUDGET_MS) {
        stop = 'time_limit';
        break;
      }
      calls += 1;
      const { data, error } = await admin.rpc('platform_security_alert_purge');
      if (error) {
        const code = String((error as { code?: unknown }).code ?? 'no code');
        if (MISSING_FUNCTION_CODES.has(code)) {
          missing = code;
          break;
        }
        if (code === '55P03') {
          busyInARow += 1;
          if (busyInARow >= BUSY_STOP_AFTER) {
            stop = 'busy';
            break;
          }
          await pause(BUSY_RETRY_MS);
          continue;
        }
        throw new Error(`platform_security_alert_purge failed (${code})`);
      }
      busyInARow = 0;
      const removed = countOf((data as { deleted?: unknown } | null)?.deleted);
      if (removed === null)
        throw new Error('platform_security_alert_purge answered without its count');
      deleted += removed;
      if (removed < PURGE_BATCH) break;
    }
  } catch (err) {
    await reportError(err, {
      tag: TAG,
      extra: { table: 'platform_security_alerts', calls, deleted },
    });
    return null;
  }
  if (stop !== null) {
    const why =
      stop === 'busy'
        ? 'the table stayed busy'
        : stop === 'call_limit'
          ? 'more was left than one run takes'
          : 'the run reached its time limit';
    await reportError(new Error(`Security alerts retention stopped: ${why}`), {
      tag: TAG,
      level: 'warning',
      extra: { table: 'platform_security_alerts', calls, deleted, stop },
    });
  }
  if (missing !== null) {
    await reportError(new Error('Security alerts retention: the purge function is missing'), {
      tag: TAG,
      level: 'warning',
      extra: { table: 'platform_security_alerts', code: missing },
    });
  }
  return {
    ok: missing === null,
    deleted,
    calls,
    stoppedEarly: stop !== null,
    stop,
    missing: missing !== null,
  };
}

/** The upload scans loop's answer, for the run's own answer. */
interface UploadScansPurge {
  /** False when the purge could not run at all (the function missing). */
  ok: boolean;
  deleted: number;
  calls: number;
  stoppedEarly: boolean;
  stop: StopReason | null;
  /** The purge function is not in the database (migration 0488 not applied yet): nothing was purged; reported. */
  missing: boolean;
}

/**
 * purge_upload_scans() until a call removes fewer than PURGE_BATCH, by the
 * first loop's rule (see GET), within UPLOAD_SCANS_BUDGET_MS. The function
 * missing ends the loop with `ok: false, missing: true`, reported once as a
 * warning. Null when it failed (reported, counts only). Never throws.
 */
async function purgeUploadScans(): Promise<UploadScansPurge | null> {
  const started = Date.now();
  let deleted = 0;
  let calls = 0;
  let busyInARow = 0;
  let stop: StopReason | null = null;
  let missing: string | null = null;
  try {
    const admin = createAdminClient();
    for (;;) {
      if (calls >= MAX_CALLS) {
        stop = 'call_limit';
        break;
      }
      if (Date.now() - started >= UPLOAD_SCANS_BUDGET_MS) {
        stop = 'time_limit';
        break;
      }
      calls += 1;
      const { data, error } = await admin.rpc('purge_upload_scans');
      if (error) {
        const code = String((error as { code?: unknown }).code ?? 'no code');
        if (MISSING_FUNCTION_CODES.has(code)) {
          missing = code;
          break;
        }
        if (code === '55P03') {
          busyInARow += 1;
          if (busyInARow >= BUSY_STOP_AFTER) {
            stop = 'busy';
            break;
          }
          await pause(BUSY_RETRY_MS);
          continue;
        }
        throw new Error(`purge_upload_scans failed (${code})`);
      }
      busyInARow = 0;
      const removed = countOf((data as { deleted?: unknown } | null)?.deleted);
      if (removed === null) throw new Error('purge_upload_scans answered without its count');
      deleted += removed;
      if (removed < PURGE_BATCH) break;
    }
  } catch (err) {
    await reportError(err, {
      tag: TAG,
      extra: { table: 'upload_scans', calls, deleted },
    });
    return null;
  }
  if (stop !== null) {
    const why =
      stop === 'busy'
        ? 'the table stayed busy'
        : stop === 'call_limit'
          ? 'more was left than one run takes'
          : 'the run reached its time limit';
    await reportError(new Error(`Upload scans retention stopped: ${why}`), {
      tag: TAG,
      level: 'warning',
      extra: { table: 'upload_scans', calls, deleted, stop },
    });
  }
  if (missing !== null) {
    await reportError(new Error('Upload scans retention: the purge function is missing'), {
      tag: TAG,
      level: 'warning',
      extra: { table: 'upload_scans', code: missing },
    });
  }
  return {
    ok: missing === null,
    deleted,
    calls,
    stoppedEarly: stop !== null,
    stop,
    missing: missing !== null,
  };
}
