import { timingSafeEqual } from 'node:crypto';

import { NextResponse } from 'next/server';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
import { internalErrorResponse } from '@/server/lib/api-error-response';
import { scheduleAutoResponseDecision } from '@/server/security/auto-response/decide';
import { runPasskeyDetector } from '@/server/security/passkey-detector';
import { alertOnPolicyLoweredOutsideTheApp } from '@/server/security/policy-change-alert';
import {
  detectExportAbuse,
  detectFailedLoginBursts,
  detectMassMutations,
  detectPasswordResetBursts,
  detectPrivilegeEscalations,
  detectRefusedCodeBursts,
  type AuditRow,
} from '@/server/security/monitors';

import { autoResponseMinuteRef } from '@stockpilot/core';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Look-back window. Equals the cron interval (hourly) so windows don't overlap
 *  and each audit row is evaluated exactly once — no repeat-alert spam. */
const WINDOW_MINUTES = 60;

/** PostgREST max_rows cap; mirrors server/services/lib/paginate.ts PAGE_SIZE. */
const PAGE_SIZE = 1000;

/** Default thresholds (per WINDOW_MINUTES). Tunable here as traffic grows. */
const THRESHOLDS = {
  failedLoginEmail: 8,
  failedLoginIp: 15,
  passwordReset: 5,
  privilegeEscalation: 3,
  massMutation: 25,
  exportAbuse: 3,
  refusedCodeUser: 5,
  refusedCodeIp: 15,
} as const;

/** Audit events the detectors consume — the only rows we pull. */
const WATCHED_EVENTS = [
  'user.sign_in_failed',
  'user.password.reset_requested',
  'user.role.changed',
  'inventory.item.deleted',
  'inventory.item.archived',
  'security.export_rate_limited',
  'mfa.code_refused',
  'mfa.recovery.failed',
] as const;

/** The delete and archive events detectMassMutations counts. */
const MASS_MUTATION_EVENTS = new Set(['inventory.item.deleted', 'inventory.item.archived']);

/**
 * Automatic response, record only (stage 5, release S5-R3a): for each
 * organization with a mass delete or archive this run, what the decision
 * module would do: pause its archive clean-up (pause_auto_delete) and keep
 * its newest restore point from before the burst (keep_restore_point; the
 * decision module reads which one, and asks nothing when there is none).
 * Decided after the response through scheduleAutoResponseDecision alone.
 * Before the burst means first before the START OF THIS RUN'S WINDOW: always
 * the older, safe choice, which also covers a burst that began in the hour
 * before. When the organization has no restore point from before that, the
 * decision module falls back to the newest before the organization's
 * EARLIEST COUNTED delete or archive (a scheduled job's rows are not counted,
 * as detectMassMutations leaves them out). That time is found in ONE pass
 * over the rows already read, for all flagged people at once. Never throws
 * and returns at once.
 */
function askAutoResponseAboutMassMutations(
  found: Array<{ organizationId: string; userId: string }>,
  rows: AuditRow[],
  windowStart: string,
): void {
  try {
    const flagged = new Set<string>();
    const earliest = new Map<string, number>();
    for (const f of found) {
      flagged.add(`${f.organizationId}|${f.userId}`);
      earliest.set(f.organizationId, Number.POSITIVE_INFINITY);
    }
    for (const r of rows) {
      if (
        MASS_MUTATION_EVENTS.has(r.event) &&
        r.organization_id !== null &&
        r.metadata?.is_system !== true &&
        flagged.has(`${r.organization_id}|${r.user_id}`)
      ) {
        const at = Date.parse(r.created_at);
        const first = earliest.get(r.organization_id);
        if (Number.isFinite(at) && first !== undefined && at < first) {
          earliest.set(r.organization_id, at);
        }
      }
    }
    const before = new Date(windowStart).toISOString();
    const signalRef = autoResponseMinuteRef('mass_mutation', new Date());
    for (const [organizationId, first] of earliest) {
      try {
        scheduleAutoResponseDecision({
          kind: 'pause_auto_delete',
          signalReason: 'mass_mutation',
          signalRef,
          targetOrgId: organizationId,
          lifeSeconds: 604_800,
        });
      } catch {
        // A decision that could not be asked is none; the next is still asked.
      }
      try {
        scheduleAutoResponseDecision({
          kind: 'keep_restore_point',
          signalReason: 'mass_mutation',
          signalRef,
          targetOrgId: organizationId,
          restorePointBefore: before,
          ...(Number.isFinite(first)
            ? { restorePointFallbackBefore: new Date(first).toISOString() }
            : {}),
          lifeSeconds: 2_592_000,
        });
      } catch {
        // As above.
      }
    }
  } catch {
    // The run's answer and reports are as they were.
  }
}

/** Constant-time secret compare. Matches cron/auth-anomalies. */
function secretsEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * Audit-anomaly monitor (Cybersecurity Phase 2). Pulls the watched audit_logs
 * events from the last hour and runs six pure detectors over them, alerting the
 * platform #alerts feed (via reportError → ERROR_WEBHOOK_URL) for each finding:
 *   - failed-login bursts (per email / per IP) — brute force / cred stuffing
 *   - password-reset bursts (per email) — account-takeover recon
 *   - privilege escalations (per org) — role elevations to admin/owner
 *   - mass deletes/archives (per actor) — insider / compromise / accident
 *   - export abuse (per actor) — sustained data scraping
 *   - refused-code bursts (per account / per IP) — authenticator and recovery
 *     code guessing (mfa.code_refused, mfa.recovery.failed)
 *
 * Every run that reads the window logs one summary line of counts (never a
 * row), so the logs show the detectors ran also in an hour with no finding.
 *
 * The passkey detector (server/security/passkey-detector.ts: sessions
 * raised by a passkey bridge with no raise row of ours; it reports and
 * records a security event, and only while
 * platform_settings.passkey_check_ends_sessions is on (off by default) ends
 * that one session; turning it on affects raises found from then on) runs
 * alongside, started after the secret check. It never throws and never
 * changes this answer.
 *
 * The same run sends the sign-in policy alert for a policy lowered outside
 * the app's own action (server/security/policy-change-alert.ts), once per
 * change, to the organization's own endpoints only.
 *
 * Each mass delete or archive also asks automatic response (record only) what
 * it would do for that organization, after everything above and after the
 * response (askAutoResponseAboutMassMutations); it changes nothing here.
 *
 * Schedule: "0 *\/1 * * *" (hourly) — see apps/web/vercel.json.
 * Auth: Bearer ${CRON_SECRET} — fail-closed.
 */
export async function GET(req: Request) {
  if (!env.CRON_SECRET) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const auth = req.headers.get('authorization') ?? '';
  if (!secretsEqual(auth, `Bearer ${env.CRON_SECRET}`)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const passkeyCheck = runPasskeyDetector();
  const admin = createAdminClient();
  const windowStart = new Date(Date.now() - WINDOW_MINUTES * 60 * 1000).toISOString();
  const rows: AuditRow[] = [];

  try {
    // Paginate — a plain .select() is silently capped at PostgREST's 1000-row
    // max, which would drop events on a busy/under-attack hour.
    for (let from = 0; ; from += PAGE_SIZE) {
      const to = from + PAGE_SIZE - 1;
      const { data, error } = await admin
        .from('audit_logs')
        .select('event, user_id, organization_id, ip, metadata, created_at')
        .in('event', WATCHED_EVENTS as unknown as string[])
        .gte('created_at', windowStart)
        .order('id', { ascending: true })
        .range(from, to);

      if (error) {
        void reportError(new Error(`audit-anomalies query: ${error.message}`), {
          tag: 'cron.audit-anomaly',
        });
        await passkeyCheck;
        return NextResponse.json({ error: 'query_failed' }, { status: 500 });
      }

      const page = (data ?? []) as AuditRow[];
      for (const r of page) rows.push(r);
      if (page.length < PAGE_SIZE) break;
    }

    const failedLogins = detectFailedLoginBursts(rows, {
      emailThreshold: THRESHOLDS.failedLoginEmail,
      ipThreshold: THRESHOLDS.failedLoginIp,
    });
    const passwordResets = detectPasswordResetBursts(rows, THRESHOLDS.passwordReset);
    const escalations = detectPrivilegeEscalations(rows, THRESHOLDS.privilegeEscalation);
    const massMutations = detectMassMutations(rows, THRESHOLDS.massMutation);
    const exportAbuse = detectExportAbuse(rows, THRESHOLDS.exportAbuse);
    const refusedCodes = detectRefusedCodeBursts(rows, {
      userThreshold: THRESHOLDS.refusedCodeUser,
      ipThreshold: THRESHOLDS.refusedCodeIp,
    });

    for (const f of failedLogins.byEmail) {
      void reportError(new Error('Security anomaly: failed-login burst (account)'), {
        tag: 'cron.audit-anomaly',
        level: 'warning',
        extra: { kind: 'failed_login_email', email: f.email, count: f.count, windowMinutes: WINDOW_MINUTES },
      });
    }
    for (const f of failedLogins.byIp) {
      void reportError(new Error('Security anomaly: failed-login burst (IP)'), {
        tag: 'cron.audit-anomaly',
        level: 'warning',
        extra: { kind: 'failed_login_ip', ip: f.ip, count: f.count, windowMinutes: WINDOW_MINUTES },
      });
    }
    for (const f of passwordResets) {
      void reportError(new Error('Security anomaly: password-reset burst'), {
        tag: 'cron.audit-anomaly',
        level: 'warning',
        extra: { kind: 'password_reset', email: f.email, count: f.count, windowMinutes: WINDOW_MINUTES },
      });
    }
    for (const f of escalations) {
      void reportError(new Error('Security anomaly: privilege-escalation burst'), {
        tag: 'cron.audit-anomaly',
        level: 'warning',
        extra: { kind: 'privilege_escalation', organizationId: f.organizationId, count: f.count, windowMinutes: WINDOW_MINUTES },
      });
    }
    for (const f of massMutations) {
      void reportError(new Error('Security anomaly: mass item delete/archive'), {
        tag: 'cron.audit-anomaly',
        level: 'warning',
        extra: { kind: 'mass_mutation', organizationId: f.organizationId, userId: f.userId, count: f.count, windowMinutes: WINDOW_MINUTES },
      });
    }
    for (const f of exportAbuse) {
      void reportError(new Error('Security anomaly: sustained export abuse'), {
        tag: 'cron.audit-anomaly',
        level: 'warning',
        extra: { kind: 'export_abuse', organizationId: f.organizationId, userId: f.userId, count: f.count, windowMinutes: WINDOW_MINUTES },
      });
    }
    for (const f of refusedCodes.byUser) {
      void reportError(new Error('Security anomaly: refused-code burst (account)'), {
        tag: 'cron.audit-anomaly',
        level: 'warning',
        extra: { kind: 'refused_code_user', userId: f.userId, count: f.count, windowMinutes: WINDOW_MINUTES },
      });
    }
    for (const f of refusedCodes.byIp) {
      void reportError(new Error('Security anomaly: refused-code burst (IP)'), {
        tag: 'cron.audit-anomaly',
        level: 'warning',
        extra: { kind: 'refused_code_ip', ip: f.ip, count: f.count, windowMinutes: WINDOW_MINUTES },
      });
    }

    const byDetector = {
      failedLoginEmail: failedLogins.byEmail.length,
      failedLoginIp: failedLogins.byIp.length,
      passwordReset: passwordResets.length,
      privilegeEscalation: escalations.length,
      massMutation: massMutations.length,
      exportAbuse: exportAbuse.length,
      refusedCodeUser: refusedCodes.byUser.length,
      refusedCodeIp: refusedCodes.byIp.length,
    };
    const flagged = Object.values(byDetector).reduce((sum, n) => sum + n, 0);
    const summary = { windowMinutes: WINDOW_MINUTES, rowsScanned: rows.length, flagged, byDetector };

    // Counts only, never a row: one line per run, so the runtime logs show the
    // detectors ran (the JSON body below is read by nobody).
    console.info('[cron.audit-anomaly] summary', JSON.stringify(summary));

    // Last: automatic response, record only (after the response).
    askAutoResponseAboutMassMutations(massMutations, rows, windowStart);

    // A sign-in policy lowered outside the app's own action: the same alert the
    // app sends for its own change (never throws; the answer is as it was).
    await alertOnPolicyLoweredOutsideTheApp(admin);

    await passkeyCheck;
    return NextResponse.json(summary);
  } catch (err) {
    await passkeyCheck;
    return internalErrorResponse(err, 'cron.audit-anomaly');
  }
}
