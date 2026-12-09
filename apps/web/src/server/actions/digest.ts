'use server';

import { requireOrgContext } from '@/lib/auth/session';
import { getCachedOrgTimezone } from '@/lib/dashboard/cached-org';
import { env } from '@/lib/env';
import {
  DIGEST_FROM,
  renderWeeklyDigestHtml,
  weeklyDigestPreviewSubject,
  weeklyDigestText,
} from '@/lib/email/es/families/digest';
import { memberUnsubscribeDelivery } from '@/lib/email/member-unsubscribe';
import { sendEmail } from '@/lib/email/resend';
import { reportError } from '@/lib/error-reporter';
import { createClient } from '@/lib/supabase/server';
import { EMAIL_NOT_SENT_MESSAGE } from '@/server/lib/action-error-result';
import { contextOrPageRefusal } from '@/server/lib/page-organization-refusal';
import { applySectionOptIns, getDigestData } from '@/server/services/digest';
import {
  digestPrefsUpdate,
  writeDigestPrefs,
  type DigestPrefs,
} from '@/server/services/notification-preferences';

/**
 * Update any subset of the calling user's digest preferences:
 * - master opt-in (email_digest_optin)
 * - per-section flags (digest_section_*).
 *
 * Pass only the keys you want to change. RLS only lets the user update
 * their own profile row. The write is shared with the email's one-click
 * unsubscribe (services/notification-preferences.ts), so the link turns off
 * this same switch.
 */
export async function setDigestPrefsAction(prefs: DigestPrefs) {
  // A page drawn for another organization: answered with its own sentence.
  const held = await contextOrPageRefusal(requireOrgContext);
  if (held.refused !== null) return held.refused;
  const ctx = held.ctx;
  const supabase = await createClient();
  const update = digestPrefsUpdate(prefs);
  if (Object.keys(update).length === 0) {
    return { ok: true as const, data: { changed: 0 } };
  }
  const { error } = await writeDigestPrefs(supabase, ctx.userId, update);
  if (error) {
    // The database's text goes to the report, never to the browser (S31).
    void reportError(new Error(error.message), {
      tag: 'actions.digest.prefs',
      organizationId: ctx.organizationId,
    });
    return {
      ok: false as const,
      error: {
        code: 'internal_error',
        message: 'Could not save your digest settings. Try again.',
      },
    };
  }
  return { ok: true as const, data: { changed: Object.keys(update).length } };
}

/**
 * Backwards-compat wrapper for the master toggle. Still imported by
 * older call sites; new code should call setDigestPrefsAction directly.
 */
export async function setDigestOptinAction(optIn: boolean) {
  return setDigestPrefsAction({ optIn });
}

/**
 * Send a one-shot preview of the weekly digest to the calling user's
 * email address. Honors the user's per-section opt-ins so the preview
 * matches what they'll actually receive on Monday. Bypasses the
 * empty-skip rule (so the user gets confirmation the pipeline works
 * even when nothing's flagged — template renders an "all clear" panel).
 */
export async function sendDigestPreviewAction() {
  // A page drawn for another organization: answered with its own sentence.
  const held = await contextOrPageRefusal(requireOrgContext);
  if (held.refused !== null) return held.refused;
  const ctx = held.ctx;
  if (!ctx.email) {
    return {
      ok: false as const,
      error: { code: 'validation_error', message: 'Your account has no email on file.' },
    };
  }
  const supabase = await createClient();
  // The zone is read with the profile, before the digest's own reads: the
  // preview flags OVERDUE in the workspace's zone, as the Monday email does
  // (services/digest.ts DigestClock), and its footer names the send time in
  // the same zone.
  const [{ data: profile }, timeZone] = await Promise.all([
    supabase
      .from('user_profiles')
      .select(
        'digest_section_low_stock, digest_section_open_pos, digest_section_cycle_counts',
      )
      .eq('id', ctx.userId)
      .maybeSingle(),
    getCachedOrgTimezone(ctx.organizationId),
  ]);
  const sections = {
    lowStock: (profile as { digest_section_low_stock?: boolean } | null)
      ?.digest_section_low_stock ?? true,
    openPos: (profile as { digest_section_open_pos?: boolean } | null)
      ?.digest_section_open_pos ?? true,
    cycleCounts: (profile as { digest_section_cycle_counts?: boolean } | null)
      ?.digest_section_cycle_counts ?? true,
  };
  // One moment for the whole preview: its OVERDUE flags, its subject's
  // dateline, its "As of" pill and its days, all in the workspace's zone
  // (small fixes slice 8: a preview sent after 5 PM in Los Angeles carried
  // tomorrow's UTC date).
  const now = new Date();
  const fullPayload = await getDigestData(supabase, ctx.organizationId, {
    timeZone,
    now,
  });
  const payload = applySectionOptIns(fullPayload, sections);
  const appUrl = (env.NEXT_PUBLIC_APP_URL ?? '').replace(/\/$/, '');
  const settingsUrl = `${appUrl}/dashboard/settings/notifications`;
  // The Monday email's unsubscribe, for the caller in this workspace: a
  // signed one-click link that works signed out, with its List-Unsubscribe
  // and List-Unsubscribe-Post headers (the settings page, without the POST
  // header, when no link can be signed). Same as the cron, so a preview
  // behaves in the inbox as the real email does; dated today (UTC), it
  // works for 90 days.
  const unsubscribe = memberUnsubscribeDelivery({
    appUrl,
    settingsUrl,
    claim: { userId: ctx.userId, organizationId: ctx.organizationId, kind: 'weekly_digest' },
    issuedAt: new Date(),
  });
  const opts = {
    orgName: ctx.organizationName,
    appUrl,
    settingsUrl,
    unsubscribeUrl: unsubscribe.url,
  };
  // Registry subject: "[Preview] StockPilot weekly digest — {date}".
  const subject = weeklyDigestPreviewSubject(now, timeZone);
  // Preview variant: purple preview strip, no motion, all-clear state
  // renders as an intentional "All clear." banner (never looks broken).
  const html = renderWeeklyDigestHtml(payload, {
    ...opts,
    recipientName: ctx.fullName,
    preview: true,
    now,
    // The days it prints, and the next Monday run the footer names, in the
    // workspace's zone.
    timeZone,
  });
  const text = weeklyDigestText(payload, { ...opts, now, timeZone });
  const res = await sendEmail({
    to: ctx.email,
    subject,
    html,
    text,
    from: DIGEST_FROM,
    headers: unsubscribe.headers,
  });
  if (!res.ok) {
    // sendEmail's `error` is the provider's own response body (or a failed
    // request's text): it can name the vendor, the sending domain's state, a
    // rate limit or a refused key. The report keeps it; the person reads one
    // sentence (S31).
    void reportError(new Error(res.error ?? 'send failed'), {
      tag: 'actions.digest.preview',
      organizationId: ctx.organizationId,
    });
    return {
      ok: false as const,
      error: { code: 'internal_error', message: EMAIL_NOT_SENT_MESSAGE },
    };
  }
  return { ok: true as const, data: { sentTo: ctx.email } };
}
