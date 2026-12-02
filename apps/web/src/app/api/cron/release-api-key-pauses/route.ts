import { NextResponse } from 'next/server';

import { isUuid } from '@stockpilot/core';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
import { recordPlatformAudit } from '@/server/services/platform/audit';
import { secretsEqual } from '@/server/services/lib/system-context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/**
 * The hard limit, explicit. No call starts after RUN_BUDGET_MS (20 s); a
 * call waits at most 2 s for a key another change holds (the function's
 * lock_timeout) and releases at most 200 keys; each released key's record
 * is one insert, RECORD_CONCURRENCY at a time. A run ends well inside 60 s.
 */
export const maxDuration = 60;

// Route files export only what Next reads (route.test.ts pins these values).

/** Calls in one run, at most (a busy turn counts as a call). */
const MAX_CALLS = 10;
/** No call starts after this long into the run. */
const RUN_BUDGET_MS = 20_000;
/** The wait after a call that found a key busy (55P03). */
const BUSY_RETRY_MS = 500;
/** Busy calls in a row that end the run, reported. */
const BUSY_STOP_AFTER = 3;
/** Records written at once. */
const RECORD_CONCURRENCY = 10;

/** A function the database does not have (Postgres, then PostgREST's schema cache). */
const MISSING_FUNCTION_CODES = new Set(['42883', 'PGRST202']);

const TAG = 'cron.release-api-key-pauses';

type StopReason = 'call_limit' | 'time_limit' | 'busy';

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** One key the function released, as its answer names it. */
interface Released {
  keyId: string;
  organizationId: string;
  prefix: string | null;
  pausedAt: string | null;
  pausedUntil: string | null;
  pausedBy: string;
}

function textOf(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

/** One entry of the function's `released` list, or null when it is not one. */
function releasedOf(v: unknown): Released | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const e = v as Record<string, unknown>;
  const keyId = textOf(e.key_id);
  const organizationId = textOf(e.organization_id);
  const pausedBy = textOf(e.paused_by);
  if (!keyId || !organizationId || !pausedBy) return null;
  if (!isUuid(keyId) || !isUuid(organizationId) || !isUuid(pausedBy)) return null;
  return {
    keyId: keyId.toLowerCase(),
    organizationId: organizationId.toLowerCase(),
    prefix: textOf(e.key_prefix),
    pausedAt: textOf(e.paused_at),
    pausedUntil: textOf(e.paused_until),
    pausedBy: pausedBy.toLowerCase(),
  };
}

/** A fixed sentence, reported once, with counts and a code only. */
async function report(
  sentence: string,
  level: 'warning' | 'error',
  extra: Record<string, string | number | boolean | null>,
): Promise<void> {
  // Awaited: an answer sent first could leave the report's POST in flight on
  // a suspended instance. reportError never throws.
  await reportError(new Error(sentence), { tag: TAG, level, extra });
}

/**
 * THE TIMED RELEASE OF THE PLATFORM'S API KEY PAUSES (migration 0486;
 * part-6x NOTES, CONTRACT section 5), every 5 minutes (vercel.json
 * `*\/5 * * * *`: on minutes ending 0 and 5, as every cron of this project
 * runs at a minute ending 0, 5 or 7, so the migration kits' push slots, at
 * minutes ending 2, 3, 7 and 8, stay clear of it).
 *
 * Calls admin_release_due_api_key_pauses(), which clears the pause of every
 * key whose end has come (not revoked), at most 200 a call, oldest end first,
 * skipping a key another call holds, and answers `{ released: [...], count,
 * more, swept_at }`; again while `more` is true, at most MAX_CALLS calls and
 * RUN_BUDGET_MS a run. What a run leaves, the next one takes. With nothing
 * due, a run is one cheap call. Two runs at once release each key once (the
 * function's row locks), and each writes only its own keys' records.
 *
 * The public API refuses a paused key until this runs (no clock check in
 * withApiKey), so a pause ends up to about 5 minutes after its end: it never
 * ends early.
 *
 * Every key released gets ONE record in the platform audit trail,
 * `api_key_released { key_id, prefix, paused_at, paused_until, by: 'schedule' }`,
 * with the platform admin who paused it as the actor (there is no system
 * actor in the trail; the email is read from their profile). A record that
 * cannot be written (the account gone, the trail refusing) is reported once
 * per run with a count; the key stays released.
 *
 * NEVER THROWS. A call that waits 2 s for a busy key (55P03) is tried again
 * BUSY_RETRY_MS later; BUSY_STOP_AFTER in a row end the run. The function
 * missing (42883, PGRST202) ends the run with `missing: true`, reported as a
 * warning, answer 200 (nothing could be released). Any other failure is
 * reported and answered 500. Every report is a fixed sentence with counts
 * and a code; never a key, a prefix, an organization or an account.
 *
 * Auth: Bearer ${CRON_SECRET}, compared in constant time, FAIL-CLOSED when
 * CRON_SECRET is unset: an unauthenticated GET must never reach the
 * service-role client.
 */
export async function GET(req: Request) {
  if (!env.CRON_SECRET) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const auth = req.headers.get('authorization') ?? '';
  if (!secretsEqual(auth, `Bearer ${env.CRON_SECRET}`)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const started = Date.now();
  let calls = 0;
  let released = 0;
  let busyInARow = 0;
  let stop: StopReason | null = null;
  let missing = false;
  let failed: string | null = null;
  const due: Released[] = [];
  let unreadable = 0;

  let admin: ReturnType<typeof createAdminClient> | null = null;
  try {
    admin = createAdminClient();
  } catch {
    failed = 'client';
  }

  while (admin && failed === null) {
    if (calls >= MAX_CALLS) {
      stop = 'call_limit';
      break;
    }
    if (Date.now() - started >= RUN_BUDGET_MS) {
      stop = 'time_limit';
      break;
    }
    calls += 1;
    let data: unknown;
    let error: unknown;
    try {
      ({ data, error } = await admin.rpc('admin_release_due_api_key_pauses'));
    } catch {
      failed = 'no_answer';
      break;
    }
    if (error) {
      const code = String((error as { code?: unknown }).code ?? '');
      if (MISSING_FUNCTION_CODES.has(code)) {
        missing = true;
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
      failed = code.length > 0 ? code : 'no_code';
      break;
    }
    busyInARow = 0;
    const answer = (data ?? null) as { released?: unknown; count?: unknown; more?: unknown } | null;
    if (!answer || !Array.isArray(answer.released) || typeof answer.more !== 'boolean') {
      failed = 'answer_unreadable';
      break;
    }
    // The keys are released by now, whatever their records do.
    released += answer.released.length;
    for (const entry of answer.released) {
      const r = releasedOf(entry);
      if (r) due.push(r);
      else unreadable += 1;
    }
    if (!answer.more) break;
  }

  const records = admin ? await recordReleases(admin, due) : { written: 0, notWritten: due.length };
  const notRecorded = records.notWritten + unreadable;

  if (failed !== null) {
    await report('API key pause release: a call of the release function failed.', 'error', {
      code: failed,
      calls,
      released,
    });
  }
  if (missing) {
    await report('API key pause release: the release function is missing.', 'warning', {
      calls,
    });
  }
  if (stop !== null) {
    await report(
      stop === 'busy'
        ? 'API key pause release stopped: the keys stayed busy.'
        : stop === 'call_limit'
          ? 'API key pause release stopped: more was due than one run takes.'
          : 'API key pause release stopped: the run reached its time limit.',
      'warning',
      { calls, released, stop },
    );
  }
  if (notRecorded > 0) {
    await report(
      'API key pause release: released keys whose record could not be written.',
      'warning',
      { released, notRecorded },
    );
  }

  const summary = {
    released,
    recorded: records.written,
    notRecorded,
    calls,
    stoppedEarly: stop !== null,
    stop,
    missing,
  };
  console.info(`[${TAG}]`, JSON.stringify(summary));
  if (failed !== null) {
    return NextResponse.json({ error: 'internal_error', ...summary }, { status: 500 });
  }
  return NextResponse.json({ ok: !missing, ...summary });
}

/**
 * ONE record per released key, with the admin who paused it as the actor:
 * their email read once for the run from their profiles (the accounts are
 * the few platform admins). Never throws: a profile read that fails, or a
 * record the trail refuses, counts as not written.
 */
async function recordReleases(
  admin: ReturnType<typeof createAdminClient>,
  due: readonly Released[],
): Promise<{ written: number; notWritten: number }> {
  if (due.length === 0) return { written: 0, notWritten: 0 };
  const emails = new Map<string, string>();
  try {
    const ids = [...new Set(due.map((r) => r.pausedBy))];
    const { data, error } = await admin
      .from('user_profiles')
      .select('id, email')
      // in-list-bound: the platform admins who paused the keys of one run (at most MAX_CALLS x 200 keys, a handful of accounts)
      .in('id', ids);
    if (!error && Array.isArray(data)) {
      for (const row of data as Array<{ id?: unknown; email?: unknown }>) {
        const id = textOf(row.id);
        const email = textOf(row.email);
        if (id && email) emails.set(id.toLowerCase(), email);
      }
    }
  } catch {
    // Counted below: every record without an email is not written.
  }

  let written = 0;
  let notWritten = 0;
  for (let i = 0; i < due.length; i += RECORD_CONCURRENCY) {
    const batch = due.slice(i, i + RECORD_CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (r) => {
        const email = emails.get(r.pausedBy);
        if (!email) return false;
        return recordPlatformAudit({
          actorUserId: r.pausedBy,
          actorEmail: email,
          action: 'api_key_released',
          targetOrganizationId: r.organizationId,
          detail: {
            key_id: r.keyId,
            prefix: r.prefix,
            paused_at: r.pausedAt,
            paused_until: r.pausedUntil,
            by: 'schedule',
          },
        });
      }),
    );
    for (const ok of results) {
      if (ok) written += 1;
      else notWritten += 1;
    }
  }
  return { written, notWritten };
}
