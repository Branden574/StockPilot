
import { NextResponse } from 'next/server';

import { policyNotice } from '@stockpilot/core';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { POLICY_NOTICE_TYPES, policyMemberPath } from '@/lib/policies/policy-links';
import { createAdminClient } from '@/lib/supabase/admin';
import { mapWithConcurrency } from '@/lib/supabase/in-filter';
import { secretsEqual } from '@/server/services/lib/system-context';
import { createNotification } from '@/server/services/notifications';
import { policyCorrectionNoticeFor } from '@/server/services/policies';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/** The hard limit, far above the run's own deadline below. */
export const maxDuration = 300;

/** The run claims nothing new after this; a claimed batch is always sent in full. */
const RUN_DEADLINE_MS = 240_000;
/** Rows per claim (the functions hold it to 1..1000). */
const CLAIM_LIMIT = 200;
/** At most this many claims of each kind in one run. */
const MAX_CLAIMS = 25;
/** Notices written at once. */
const SEND_CONCURRENCY = 8;

const isString = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

interface Claimed {
  organizationId: string;
  policyId: string;
  title: string;
  versionId: string | null;
  versionNumber: number | null;
  userId: string;
  /** The reminder's number (reminders), or the corrected version (correction notices). */
  extra: Record<string, unknown>;
}

function claimedOf(raw: unknown, kind: 'reminder' | 'correction'): Claimed | null {
  if (raw === null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!isString(r.organization_id) || !isString(r.policy_id) || !isString(r.user_id)) return null;
  return {
    organizationId: r.organization_id,
    policyId: r.policy_id,
    title: typeof r.title === 'string' ? r.title : '',
    versionId: isString(r.version_id) ? r.version_id : null,
    versionNumber: typeof r.version_number === 'number' ? r.version_number : null,
    userId: r.user_id,
    extra:
      kind === 'reminder'
        ? { reminder_number: typeof r.reminder_number === 'number' ? r.reminder_number : null }
        : {
            corrected_at: isString(r.corrected_at) ? r.corrected_at : null,
            acknowledged_version_number:
              typeof r.acknowledged_version_number === 'number' ? r.acknowledged_version_number : null,
          },
  };
}

type Stop = 'done' | 'busy' | 'claims' | 'deadline' | 'claim_failed';

interface KindCounts {
  claimed: number;
  sent: number;
  notSent: number;
  stoppedBy: Stop;
}

/**
 * POLICY REMINDERS (policy sign-off, part 8 of the security tools; daily at
 * 19:00 UTC, vercel.json). In the shape of maintenance-draft-reminders: the
 * cron secret (fail closed: no secret set is no run), a try/catch per row, and
 * its own deadline. Every call is the service role's (createAdminClient): the
 * two claims are granted to service_role only (0482).
 *
 * THE ORDER (CONTRACT.md, the reminder job):
 *   1. CLAIM FIRST: org_policy_reminders_claim stamps each due reminder
 *      (sent_count + 1) before it hands it out. Each reminder is handed out
 *      once however many runs overlap; `busy` (another run holds the claim):
 *      this run stops claiming reminders, the next run takes them.
 *   2. SEND: one notice (createNotification, whose database trigger pushes)
 *      to that member, link /dashboard/policies/<policy id>, then forget it.
 *      A send that fails is lost, never repeated (the stamp is written).
 *      Who is due is the database's: never someone who acknowledged, left,
 *      was disabled or is a support seat. Nothing here filters it again
 *      (createNotification writes nothing for anyone who is not a current
 *      member, its own rule for every notice).
 *   3. Again while `more` is true, at most MAX_CLAIMS times, and never past
 *      the deadline: the deadline is looked at only BEFORE a claim, so a
 *      batch that was claimed (stamped) is always sent in full.
 *   4. THE CORRECTION NOTICES, after the reminders, the same way with
 *      org_policy_correction_notices_claim (its own lock): one notice per
 *      correction to each member who agreed to an earlier text of the round
 *      (policyCorrectionNotice: it asks nothing).
 *
 * No email is sent by this job (the notice and its push only).
 */
export async function GET(req: Request) {
  if (!env.CRON_SECRET) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const auth = req.headers.get('authorization') ?? '';
  if (!secretsEqual(auth, `Bearer ${env.CRON_SECRET}`)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const deadlineAt = Date.now() + RUN_DEADLINE_MS;
  const admin = createAdminClient();

  type ClaimFn = 'org_policy_reminders_claim' | 'org_policy_correction_notices_claim';
  type ClaimAnswer = { data: unknown; error: { code?: string | null } | null };
  // Each claim names its function as a literal (the guards read the name).
  const claims: Record<ClaimFn, () => PromiseLike<ClaimAnswer>> = {
    org_policy_reminders_claim: () => admin.rpc('org_policy_reminders_claim', { p_limit: CLAIM_LIMIT }),
    org_policy_correction_notices_claim: () =>
      admin.rpc('org_policy_correction_notices_claim', { p_limit: CLAIM_LIMIT }),
  };

  const run = async (fn: ClaimFn, kind: 'reminder' | 'correction'): Promise<KindCounts> => {
    const counts: KindCounts = { claimed: 0, sent: 0, notSent: 0, stoppedBy: 'claims' };
    for (let n = 0; n < MAX_CLAIMS; n++) {
      if (Date.now() >= deadlineAt) {
        counts.stoppedBy = 'deadline';
        break;
      }
      let answer: ClaimAnswer;
      try {
        answer = await claims[fn]();
      } catch {
        answer = { data: null, error: { code: 'threw' } };
      }
      const data =
        answer.data !== null && typeof answer.data === 'object' && !Array.isArray(answer.data)
          ? (answer.data as Record<string, unknown>)
          : null;
      if (answer.error || !data || !Array.isArray(data.claimed)) {
        void reportError(new Error(`${fn} failed (${answer.error?.code || 'not an answer'})`), {
          tag: 'cron.policy-reminders',
          extra: { fn, code: answer.error?.code ?? null, claim: n },
        });
        counts.stoppedBy = 'claim_failed';
        break;
      }
      if (data.busy === true) {
        counts.stoppedBy = 'busy';
        break;
      }
      const rows = data.claimed
        .map((raw) => claimedOf(raw, kind))
        .filter((r): r is Claimed => r !== null);
      counts.claimed += data.claimed.length;
      counts.notSent += data.claimed.length - rows.length;

      // Every claimed row is sent, deadline or not: it is already stamped.
      const results = await mapWithConcurrency(rows, SEND_CONCURRENCY, async (row) => {
        try {
          const words =
            kind === 'reminder'
              ? { ...policyNotice(row.title, 'reminder'), link: policyMemberPath(row.policyId), type: POLICY_NOTICE_TYPES.reminder }
              : policyCorrectionNoticeFor(row.policyId, row.title);
          const id = await createNotification({
            organizationId: row.organizationId,
            userId: row.userId,
            type: words.type,
            title: words.title,
            body: words.body,
            link: words.link,
            metadata: {
              policy_id: row.policyId,
              version_id: row.versionId,
              version_number: row.versionNumber,
              ...row.extra,
            },
          });
          return typeof id === 'string';
        } catch (e) {
          void reportError(e, {
            tag: 'cron.policy-reminders',
            organizationId: row.organizationId,
            extra: { fn, policyId: row.policyId },
          });
          return false;
        }
      });
      for (const ok of results) {
        if (ok) counts.sent++;
        else counts.notSent++;
      }
      if (data.more !== true) {
        counts.stoppedBy = 'done';
        break;
      }
    }
    return counts;
  };

  const reminders = await run('org_policy_reminders_claim', 'reminder');
  const corrections = await run('org_policy_correction_notices_claim', 'correction');

  for (const [name, c] of [
    ['reminders', reminders],
    ['corrections', corrections],
  ] as const) {
    if (c.stoppedBy === 'deadline' || c.stoppedBy === 'claims') {
      void reportError(new Error(`Policy ${name} stopped (${c.stoppedBy})`), {
        tag: 'cron.policy-reminders.stopped',
        level: 'warning',
        extra: { stoppedBy: c.stoppedBy, sent: c.sent },
      });
    }
  }
  const failed = reminders.stoppedBy === 'claim_failed' || corrections.stoppedBy === 'claim_failed';
  // A run that ended before the database ran out of due rows is partial (as supplier-risk-reminders).
  const partial = [reminders, corrections].some((c) => c.stoppedBy === 'deadline' || c.stoppedBy === 'claims');
  return NextResponse.json({ ok: !failed, partial, reminders, corrections }, { status: failed ? 500 : 200 });
}
