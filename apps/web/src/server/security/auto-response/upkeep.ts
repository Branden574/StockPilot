import 'server-only';

import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';

import {
  AUTO_RESPONSE_KIND_FACTS,
  autoResponseEpochState,
  autoResponseRunawayState,
  readAutoResponseKindsRead,
  readAutoResponsePurgeAnswer,
  readAutoResponseSweepAnswer,
} from '@stockpilot/core';

import { callAutoResponse } from './calls';

/**
 * AUTOMATIC RESPONSE'S UPKEEP, run by two existing jobs (no new cron):
 *
 *   - runAutoResponseSweep, beside the security alert job every 10 minutes
 *     (app/api/cron/security-alerts): platform_auto_response_sweep (lapses
 *     ended actions, clears kept source hashes past their day, purges old
 *     admin network notes) while it says there is more, within its own
 *     budget; then one read of the kinds (platform_auto_response_kinds_read),
 *     which reports a runaway flag under an hour old, a runaway flag in the
 *     future (an error), a tripped kind, and an on whose epoch changed
 *     (CONTRACT 4, requirement 14).
 *   - runAutoResponsePurge, beside the retention purges four times a day
 *     (app/api/cron/security-events-retention):
 *     platform_auto_response_purge while it says there is more, within its
 *     own budget.
 *
 * Both take the sweep's own lock in the database (4840002, a try-lock: a run
 * that finds the other holding it answers busy at once and does nothing),
 * never the decisions'. Their answers hold counts and fixed words only:
 * never an id, a hash, an email or a name. Neither ever throws.
 *
 * THE TWO NEVER MEET ON THE SAME MINUTE (review S6): the sweep runs at minutes
 * 0, 10, 20, 30, 40 and 50 and is done within its budget (seconds); the
 * retention job runs at minute 35 (apps/web/vercel.json, pinned by both
 * routes' tests). Should one ever still find the lock held, the purge waits
 * AUTO_RESPONSE_PURGE_BUSY_PAUSE_MS once and tries again, within its budget.
 * A purge that is busy or slow is a STOP, never a failure: the retention
 * job's answer carries its counts and why it stopped, and never turns 500
 * for it.
 */

/** No sweep call starts after this long (the alert job's run ends within 60 s). */
export const AUTO_RESPONSE_SWEEP_BUDGET_MS = 8_000;
/** No purge call starts after this long. */
export const AUTO_RESPONSE_PURGE_BUDGET_MS = 15_000;
/** One call's time limit (each function's lock wait is 2 s). */
export const AUTO_RESPONSE_UPKEEP_CALL_MS = 5_000;
/** Calls a run makes at most. */
export const AUTO_RESPONSE_UPKEEP_MAX_CALLS = 10;
/** A busy purge waits this long, once, and tries again (within its budget). */
export const AUTO_RESPONSE_PURGE_BUSY_PAUSE_MS = 2_000;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const TAG = 'auto-response.upkeep';

type Stop = 'call_limit' | 'time_limit' | 'busy' | 'timeout' | null;

export interface AutoResponseSweepRun {
  /** False when the sweep could not run (the function missing, or a failure). */
  ok: boolean;
  lapsed: number;
  hashesCleared: number;
  networksPurged: number;
  calls: number;
  stop: Stop;
  missing: boolean;
  /** How many things the kinds read showed that someone should look at (each reported by its fixed words). */
  findings: number;
}

export interface AutoResponsePurgeRun {
  /** False only when the purge could not run at all (no database, its function missing, an error). */
  ok: boolean;
  deleted: number;
  overflowDeleted: number;
  calls: number;
  stop: Stop;
  missing: boolean;
}

type AdminClient = ReturnType<typeof createAdminClient>;

/** The fixed words of what the kinds read shows that someone should look at. */
async function kindsFindings(admin: AdminClient): Promise<string[] | null> {
  const call = await callAutoResponse(AUTO_RESPONSE_UPKEEP_CALL_MS, (signal) =>
    admin.rpc('platform_auto_response_kinds_read').abortSignal(signal),
  );
  if (!call.ok) return null;
  const read = readAutoResponseKindsRead(call.data);
  if (read === null) return null;
  // Judged against the database's own now, not this server's clock.
  const now = Date.parse(read.generatedAt);
  const findings: string[] = [];
  for (const k of read.kinds) {
    const label = AUTO_RESPONSE_KIND_FACTS[k.kind].label;
    const runaway = autoResponseRunawayState(k.runawayAt, now);
    if (runaway === 'recent') findings.push(`runaway:${label}`);
    if (runaway === 'future') findings.push(`runaway_in_future:${label}`);
    if (k.trippedAt !== null) findings.push(`tripped:${label}`);
    if (k.mode === 'on') {
      const epoch = autoResponseEpochState(k.modeEpoch, read.clusterEpoch);
      if (epoch === 'changed' || epoch === 'unreadable') findings.push(`epoch_${epoch}:${label}`);
    }
  }
  return findings;
}

/** The sweep, then the kinds read. Never throws. */
export async function runAutoResponseSweep(): Promise<AutoResponseSweepRun> {
  const started = Date.now();
  const run: AutoResponseSweepRun = {
    ok: true,
    lapsed: 0,
    hashesCleared: 0,
    networksPurged: 0,
    calls: 0,
    stop: null,
    missing: false,
    findings: 0,
  };
  let admin: AdminClient;
  try {
    admin = createAdminClient();
  } catch {
    await reportError(new Error('Automatic response upkeep could not reach the database'), {
      tag: TAG,
      level: 'warning',
      extra: { step: 'sweep' },
    });
    return { ...run, ok: false };
  }

  for (;;) {
    if (run.calls >= AUTO_RESPONSE_UPKEEP_MAX_CALLS) {
      run.stop = 'call_limit';
      break;
    }
    if (Date.now() - started >= AUTO_RESPONSE_SWEEP_BUDGET_MS) {
      run.stop = 'time_limit';
      break;
    }
    run.calls += 1;
    const call = await callAutoResponse(AUTO_RESPONSE_UPKEEP_CALL_MS, (signal) =>
      admin.rpc('platform_auto_response_sweep').abortSignal(signal),
    );
    if (!call.ok) {
      if (call.failure === 'busy') {
        run.stop = 'busy';
        break;
      }
      run.ok = false;
      run.missing = call.failure === 'missing';
      await reportError(new Error('Automatic response sweep failed'), {
        tag: TAG,
        level: 'warning',
        extra: { step: 'sweep', code: call.code },
      });
      break;
    }
    const answer = readAutoResponseSweepAnswer(call.data);
    if (answer === null) {
      run.ok = false;
      await reportError(
        new Error('Automatic response sweep answered in a shape this build does not read'),
        {
          tag: TAG,
          level: 'warning',
          extra: { step: 'sweep' },
        },
      );
      break;
    }
    run.lapsed += answer.lapsed;
    run.hashesCleared += answer.hashesCleared;
    run.networksPurged += answer.networksPurged;
    if (answer.busy) {
      run.stop = 'busy';
      break;
    }
    if (!answer.more) break;
  }

  const findings = await kindsFindings(admin);
  if (findings === null) {
    await reportError(new Error('Automatic response kinds could not be read by the upkeep'), {
      tag: TAG,
      level: 'warning',
      extra: { step: 'kinds' },
    });
  } else {
    run.findings = findings.length;
    for (const finding of findings) {
      const [what, label] = finding.split(':');
      const error = what === 'runaway' || what === 'runaway_in_future';
      await reportError(new Error(`Automatic response needs a look: ${what}`), {
        tag: TAG,
        level: error ? 'error' : 'warning',
        extra: { what, kind: label },
      });
    }
  }
  return run;
}

/** The purge of old decisions. Never throws. */
export async function runAutoResponsePurge(): Promise<AutoResponsePurgeRun> {
  const started = Date.now();
  let pausedOnce = false;
  /** Busy: one pause and one more try, while the budget allows. */
  const waitOnceWhenBusy = async (): Promise<boolean> => {
    if (pausedOnce) return false;
    if (Date.now() - started + AUTO_RESPONSE_PURGE_BUSY_PAUSE_MS >= AUTO_RESPONSE_PURGE_BUDGET_MS) {
      return false;
    }
    pausedOnce = true;
    await pause(AUTO_RESPONSE_PURGE_BUSY_PAUSE_MS);
    return true;
  };
  const run: AutoResponsePurgeRun = {
    ok: true,
    deleted: 0,
    overflowDeleted: 0,
    calls: 0,
    stop: null,
    missing: false,
  };
  let admin: AdminClient;
  try {
    admin = createAdminClient();
  } catch {
    await reportError(new Error('Automatic response upkeep could not reach the database'), {
      tag: TAG,
      level: 'warning',
      extra: { step: 'purge' },
    });
    return { ...run, ok: false };
  }
  for (;;) {
    if (run.calls >= AUTO_RESPONSE_UPKEEP_MAX_CALLS) {
      run.stop = 'call_limit';
      break;
    }
    if (Date.now() - started >= AUTO_RESPONSE_PURGE_BUDGET_MS) {
      run.stop = 'time_limit';
      break;
    }
    run.calls += 1;
    const call = await callAutoResponse(AUTO_RESPONSE_UPKEEP_CALL_MS, (signal) =>
      admin.rpc('platform_auto_response_purge').abortSignal(signal),
    );
    if (!call.ok) {
      if (call.failure === 'busy') {
        if (await waitOnceWhenBusy()) continue;
        run.stop = 'busy';
        break;
      }
      if (call.failure === 'timeout') {
        // Slow is a stop: what is left, the next run takes.
        run.stop = 'timeout';
        break;
      }
      run.ok = false;
      run.missing = call.failure === 'missing';
      await reportError(new Error('Automatic response purge failed'), {
        tag: TAG,
        level: 'warning',
        extra: { step: 'purge', code: call.code },
      });
      break;
    }
    const answer = readAutoResponsePurgeAnswer(call.data);
    if (answer === null) {
      run.ok = false;
      await reportError(
        new Error('Automatic response purge answered in a shape this build does not read'),
        {
          tag: TAG,
          level: 'warning',
          extra: { step: 'purge' },
        },
      );
      break;
    }
    run.deleted += answer.deleted;
    run.overflowDeleted += answer.overflowDeleted;
    if (answer.busy) {
      if (await waitOnceWhenBusy()) continue;
      run.stop = 'busy';
      break;
    }
    if (!answer.more) break;
  }
  if (run.stop !== null) {
    await reportError(new Error('Automatic response purge stopped with work left'), {
      tag: TAG,
      level: 'warning',
      extra: { step: 'purge', stop: run.stop, deleted: run.deleted },
    });
  }
  return run;
}
