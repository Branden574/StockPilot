import { NextResponse } from 'next/server';

import { isUuid } from '@stockpilot/core';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  recordPlatformAudit,
  type PlatformAuditActor,
  type PlatformAuditOutcome,
} from '@/server/services/platform/audit';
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
 * `api_key_released { key_id, prefix, paused_at, paused_until, paused_by,
 * by: 'schedule', reason }`, with the platform admin who paused it as the
 * actor (there is no system actor in the trail; recordReleases says how the
 * actor is found, including an admin whose account is gone). The reason
 * (SCHEDULE_RELEASE_REASON) is what tells a timed release from an admin's
 * press in the console's audit list. A key released without its record is
 * reported once per run with a count and listed by its id in the answer and
 * the log line (`notRecordedKeys`); the key stays released.
 *
 * NEVER THROWS. A call that waits 2 s for a busy key (55P03) is tried again
 * BUSY_RETRY_MS later; BUSY_STOP_AFTER in a row end the run. The function
 * missing (42883, PGRST202) ends the run with `missing: true`, reported as a
 * warning, answer 200 (nothing could be released). Any other failure is
 * reported and answered 500. Every report is a fixed sentence with counts
 * and a code; never a key, a prefix, an organization or an account. Only
 * the answer and the log line name keys, by id alone.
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

  const records: Records = admin
    ? await recordReleases(admin, due)
    : { written: 0, notWritten: due.length, unconfirmed: 0, unattributed: 0, keys: [] };
  const notRecorded = records.notWritten + records.unattributed + unreadable;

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
  if (records.unattributed > 0) {
    await report(
      'API key pause release: released keys with no actor for their record; see the run log for their ids.',
      'error',
      { released, unattributed: records.unattributed },
    );
  }
  if (records.notWritten + unreadable > 0) {
    await report(
      'API key pause release: released keys whose record could not be written.',
      'warning',
      { released, notWritten: records.notWritten, unconfirmed: records.unconfirmed, unreadable },
    );
  }

  const summary = {
    released,
    recorded: records.written,
    notRecorded,
    unattributed: records.unattributed,
    unconfirmed: records.unconfirmed,
    // The released keys left without a record (ids only), to record by hand.
    notRecordedKeys: records.keys,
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

/** The reason the record carries: how the trail tells a timed release from an admin's press. */
const SCHEDULE_RELEASE_REASON =
  'Released by the schedule: the pause this admin set reached its end.';

/** Key ids listed in one run's answer and log line, at most. */
const KEY_LIST_LIMIT = 50;

/** The newest pause records of one key read to find its actor. */
const ACTOR_RECORD_LIMIT = 5;

/** Who the record names: the admin who paused the key, live or gone. */
type Actor = { email: string } & PlatformAuditActor;

interface Records {
  written: number;
  /** Refused by the trail, or no answer came back (it may exist). */
  notWritten: number;
  /** No answer came back: the record may or may not exist. */
  unconfirmed: number;
  /** No actor could be established: nothing was written. */
  unattributed: number;
  /** The keys of the three above, at most KEY_LIST_LIMIT. */
  keys: string[];
}

/** One read, tried once more when it fails; null when both fail. */
async function readTwice<T>(read: () => Promise<T | null>): Promise<T | null> {
  for (let i = 0; i < 2; i += 1) {
    try {
      const v = await read();
      if (v !== null) return v;
    } catch {
      // Tried once more, then counted by the caller.
    }
  }
  return null;
}

/**
 * The actor of the key's own pause record: the newest `api_key_paused`
 * record of the key whose actor is the admin the key names (`paused_by`).
 * A live account matches by its id; a gone one (0393: id null, stamped)
 * matches by the record's `detail.paused_by` and keeps its stamp. Null when
 * no record names them, `'unread'` when the read failed twice.
 */
async function actorFromPauseRecord(
  admin: ReturnType<typeof createAdminClient>,
  r: Released,
): Promise<Actor | null | 'unread'> {
  const rows = await readTwice(async () => {
    const { data, error } = await admin
      .from('platform_admin_audit')
      .select('actor_user_id, actor_email, deleted_users, detail')
      .eq('target_organization_id', r.organizationId)
      .eq('action', 'api_key_paused')
      .eq('detail->>key_id', r.keyId)
      .order('created_at', { ascending: false })
      .limit(ACTOR_RECORD_LIMIT);
    if (error || !Array.isArray(data)) return null;
    return data as Array<Record<string, unknown>>;
  });
  if (rows === null) return 'unread';
  for (const row of rows) {
    const email = textOf(row.actor_email);
    if (!email) continue;
    const id = textOf(row.actor_user_id);
    if (id) {
      if (id.toLowerCase() === r.pausedBy) return { actorUserId: r.pausedBy, email };
      continue;
    }
    const detail =
      row.detail && typeof row.detail === 'object' && !Array.isArray(row.detail)
        ? (row.detail as Record<string, unknown>)
        : null;
    const marks =
      row.deleted_users &&
      typeof row.deleted_users === 'object' &&
      !Array.isArray(row.deleted_users)
        ? (row.deleted_users as Record<string, unknown>)
        : null;
    const by = textOf(detail?.paused_by);
    const gone = textOf(marks?.actor_user_id);
    if (by && by.toLowerCase() === r.pausedBy && gone) {
      return { actorUserId: null, actorDeletedAt: gone, email };
    }
  }
  return null;
}

/**
 * ONE record per released key, with the admin who paused it as the actor
 * (there is no system actor in the trail), taken from the key's own pause
 * record (actorFromPauseRecord), else from the admin's profile (read once
 * for the run, only when needed). Each read is tried once more when it
 * fails. An actor is never made up: a key with none is NOT recorded,
 * counted as `unattributed` and listed by its id in the answer and the log
 * line so it can be found and recorded by hand. Never throws.
 *
 * A record is inserted once: a refusal or a lost answer is counted (and the
 * key listed), never inserted again, so a record that landed with its answer
 * lost is not written twice.
 */
async function recordReleases(
  admin: ReturnType<typeof createAdminClient>,
  due: readonly Released[],
): Promise<Records> {
  const out: Records = { written: 0, notWritten: 0, unconfirmed: 0, unattributed: 0, keys: [] };
  if (due.length === 0) return out;
  const list = (keyId: string) => {
    if (out.keys.length < KEY_LIST_LIMIT) out.keys.push(keyId);
  };

  const fromRecords: Array<Actor | null | 'unread'> = [];
  for (let i = 0; i < due.length; i += RECORD_CONCURRENCY) {
    const batch = due.slice(i, i + RECORD_CONCURRENCY);
    fromRecords.push(...(await Promise.all(batch.map((r) => actorFromPauseRecord(admin, r)))));
  }

  const needProfiles = [
    ...new Set(
      due
        .filter((_, i) => typeof fromRecords[i] !== 'object' || !fromRecords[i])
        .map((r) => r.pausedBy),
    ),
  ];
  const emails = new Map<string, string>();
  if (needProfiles.length > 0) {
    const rows = await readTwice(async () => {
      const { data, error } = await admin
        .from('user_profiles')
        .select('id, email')
        // in-list-bound: the platform admins who paused the keys of one run (at most MAX_CALLS x 200 keys, a handful of accounts)
        .in('id', needProfiles);
      if (error || !Array.isArray(data)) return null;
      return data as Array<{ id?: unknown; email?: unknown }>;
    });
    for (const row of rows ?? []) {
      const id = textOf(row.id);
      const email = textOf(row.email);
      if (id && email) emails.set(id.toLowerCase(), email);
    }
  }

  const actorOf = (r: Released, i: number): Actor | null => {
    const a = fromRecords[i];
    if (a && a !== 'unread') return a;
    const email = emails.get(r.pausedBy);
    return email ? { actorUserId: r.pausedBy, email } : null;
  };

  for (let i = 0; i < due.length; i += RECORD_CONCURRENCY) {
    const batch = due.slice(i, i + RECORD_CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (r, j): Promise<PlatformAuditOutcome | 'unattributed'> => {
        const actor = actorOf(r, i + j);
        if (!actor) return 'unattributed';
        let outcome: PlatformAuditOutcome = 'no_answer';
        const who: PlatformAuditActor =
          actor.actorUserId === null
            ? { actorUserId: null, actorDeletedAt: actor.actorDeletedAt }
            : { actorUserId: actor.actorUserId };
        await recordPlatformAudit({
          ...who,
          actorEmail: actor.email,
          action: 'api_key_released',
          targetOrganizationId: r.organizationId,
          detail: {
            key_id: r.keyId,
            prefix: r.prefix,
            paused_at: r.pausedAt,
            paused_until: r.pausedUntil,
            paused_by: r.pausedBy,
            by: 'schedule',
            reason: SCHEDULE_RELEASE_REASON,
          },
          onOutcome: (o) => {
            outcome = o;
          },
        });
        return outcome;
      }),
    );
    results.forEach((res, j) => {
      const keyId = batch[j]!.keyId;
      if (res === 'written') {
        out.written += 1;
        return;
      }
      list(keyId);
      if (res === 'unattributed') out.unattributed += 1;
      else {
        out.notWritten += 1;
        if (res === 'no_answer') out.unconfirmed += 1;
      }
    });
  }
  return out;
}
