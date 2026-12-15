import { timingSafeEqual } from 'node:crypto';

import { NextResponse } from 'next/server';

import { resolveOrgTimezone } from '@stockpilot/core';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import {
  renderSchedHour,
  renderSchedTomorrow,
} from '@/lib/email/families/schedule';
import { memberUnsubscribeDelivery } from '@/lib/email/member-unsubscribe';
import { sendEmail } from '@/lib/email/resend';
import { createAdminClient } from '@/lib/supabase/admin';
import { runAuthenticatorChangeMails } from '@/server/security/authenticator-change-mails';
import { fetchAllRowsByIds, rawErrorText } from '@/server/services/lib/fetch-by-ids';
import { createNotification } from '@/server/services/notifications';

import type { ScheduleReminderParams } from '@/lib/email/families/schedule';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/**
 * The hard limit. 300, far above the soft deadline below: the deadline only
 * stops new events from STARTING, and the event in flight (its recipients'
 * reads, notifications and emails) gets the gap to finish.
 */
export const maxDuration = 300;

/** Stop STARTING events after this long; the rest wait for the next run
 *  (every 10 minutes), are counted, and are reported. */
const RUN_DEADLINE_MS = 240_000;
/** Events read per page. */
const PAGE_SIZE = 200;

function secretsEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * Schedule reminders (every 10 min, vercel.json). Two windows per event:
 *   T-24h — event starts within the next 24h and reminded_24h_at is null
 *   T-1h  — event starts within the next 60min and reminded_1h_at is null
 * Recipients: the event's assigned_user_id (if any, and only while an
 * accepted, non-act-as member of the event's org) + org owners/admins/
 * managers (deduped). Each gets an in-app notification; Expo push fans out
 * from the notifications AFTER INSERT trigger (mig 0028) — never send push
 * from code on top of the insert, that double-pushes (diagnosed 2026-07-14)
 * — and an email resolved via user_profiles.email.
 *
 * Dedupe by stamping reminded_*_at BEFORE sending (crash-safe direction:
 * losing one reminder beats spamming on retry loops). FAIL-OPEN per event.
 *
 * Which events. Only the ones still owed a reminder are read:
 * reminded_1h_at is null, and either reminded_24h_at is null or the start is
 * within the hour (exactly the events the loop below acts on). They are read
 * in start order, soonest first, a page at a time with a (starts_at, id)
 * cursor, until none are left or the run's soft deadline. The read used to be
 * one `.limit(500)` with no order and no stamp filter, so events already
 * reminded filled it as much as due ones, and past 500 events in the next 24
 * hours some reminders were never sent. Events left by the deadline are
 * counted, reported, and go first on the next run (soonest start first).
 *
 * Emails render via the es-layer schedule family (sched-tmrw / sched-hour,
 * lib/email/families/schedule.ts) — this replaced the raw one-line
 * `<p><strong>` body. The dedupe stamps and recipient selection above are
 * unchanged; only the rendering + send envelope (schedule@ sender,
 * List-Unsubscribe header) moved into the family.
 *
 * Each email's unsubscribe is the recipient's own signed one-click link for
 * the event's organization (B15, lib/email/member-unsubscribe.ts): it works
 * signed out and on a mail provider's RFC 8058 POST, and turns off the same
 * email_schedule_reminders switch the settings page shows.
 */

/**
 * THE DISPLAY ZONE IS THE ORG'S, RESOLVED ONCE PER RUN AND THREADED THROUGH.
 *
 * It used to be a file-level `const DISPLAY_TZ = 'America/Los_Angeles'` (plus a
 * second hard-coded copy of the same string on the `when` label), written when
 * the only pilot org was Californian. `organizations.timezone` has existed
 * since 0001_init and is owner/admin-editable in Settings, so that constant was
 * a silent lie for any org that changed it: an event at 00:30 ET on the 25th is
 * 21:30 PT on the 24th, so the reminder named BOTH the wrong hour and the wrong
 * DAY — "today, 9:30 PM" for a delivery that is tomorrow at half past midnight.
 * A reminder that names the wrong day tells someone to stop looking for it
 * today, which is worse than sending nothing.
 *
 * The zone is now a PARAMETER on every helper rather than ambient state, which
 * keeps the invariant the old constant existed to protect: the day WORD and the
 * printed TIME cannot be computed against different zones, because one `tz`
 * value flows into all of them for a given event.
 *
 * Every read goes through `resolveOrgTimezone` (@stockpilot/core) — the ONE
 * expression of "what zone do we print when the org's zone did not arrive" —
 * so a missing org row or an unrecognised stored zone degrades to the
 * documented default instead of throwing a RangeError out of the send loop.
 */

/** Format one field of a date in the org display timezone. */
function tzPart(d: Date, opts: Intl.DateTimeFormatOptions, tz: string): string {
  return d.toLocaleString('en-US', { ...opts, timeZone: tz });
}

/** The calendar date in the display zone as YYYY-MM-DD. en-CA is used purely
 *  because it formats that way; nothing here is locale-facing. */
function tzDateKey(d: Date, tz: string): string {
  return d.toLocaleDateString('en-CA', { timeZone: tz });
}

/**
 * The word that goes after the em dash: "today", "tomorrow", or the weekday.
 *
 * THE BUG THIS REPLACES: the day-ahead reminder said 'tomorrow' unconditionally,
 * because the code assumed "inside the 24h window and more than an hour away"
 * meant tomorrow. It does not — an event at 2:30pm seen at 1:20pm is 70 minutes
 * away and squarely today. A delivery reminder that names the wrong day is
 * worse than none: it tells someone to prepare for the wrong shift.
 *
 * So the word is derived from CALENDAR DATES, not from an elapsed-time bucket.
 * Both keys are whole dates in the display zone, parsed at UTC midnight, so the
 * difference is whole days and a DST boundary cannot shift it.
 */
function dayWordFor(startsAt: Date, now: Date, tz: string): string {
  const nowKey = tzDateKey(now, tz);
  const startKey = tzDateKey(startsAt, tz);
  const days = Math.round(
    (Date.parse(`${startKey}T00:00:00Z`) - Date.parse(`${nowKey}T00:00:00Z`)) / 86_400_000,
  );
  if (days <= 0) return 'today';
  if (days === 1) return 'tomorrow';
  // Unreachable through the 24h query window above, which can span at most one
  // calendar boundary. Named honestly rather than defaulted to a lie, so a
  // future caller with a wider window gets a true word instead of a wrong one.
  return tzPart(startsAt, { weekday: 'long' }, tz);
}
export async function GET(req: Request) {
  if (!env.CRON_SECRET) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const auth = req.headers.get('authorization') ?? '';
  if (!secretsEqual(auth, `Bearer ${env.CRON_SECRET}`)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const admin = createAdminClient();
  const now = Date.now();
  const in1hMs = now + 60 * 60 * 1000;
  const in1h = new Date(in1hMs).toISOString();
  const in24h = new Date(now + 24 * 60 * 60 * 1000).toISOString();
  const nowIso = new Date(now).toISOString();

  type EventRow = {
    id: string;
    organization_id: string;
    title: string;
    starts_at: string;
    ends_at: string | null;
    all_day: boolean | null;
    location_text: string | null;
    details: string | null;
    warehouse_id: string | null;
    assigned_user_id: string | null;
    reminded_24h_at: string | null;
    reminded_1h_at: string | null;
  };

  const startedAt = now;
  // The authenticator change mails (server/security/authenticator-change-mails.ts)
  // ride this run, after its own work is done (or has failed), with what is
  // left of the run's time. They never throw; a failure there cannot change
  // this job's answer.
  const authenticatorChangeMails = async (): Promise<void> => {
    const roomMs = 270_000 - (Date.now() - startedAt);
    if (roomMs < 10_000) return;
    try {
      await runAuthenticatorChangeMails({ budgetMs: Math.min(40_000, roomMs) });
    } catch (e) {
      void reportError(e, { tag: 'cron.schedule-reminders.authenticator-change-mails' });
    }
  };
  const deadlineAt = startedAt + RUN_DEADLINE_MS;
  const eventColumns =
    'id, organization_id, title, starts_at, ends_at, all_day, location_text, details, warehouse_id, assigned_user_id, reminded_24h_at, reminded_1h_at';
  // The events still owed a reminder (see the header): the loop's own rule.
  const owedFilter = `reminded_24h_at.is.null,starts_at.lte."${in1h}"`;

  // The display zone per org, read once per org per run rather than per
  // event: a page carries up to PAGE_SIZE events across many orgs. A long
  // org id list in one `.in()` is past the URL limits (the local gateway
  // refuses ~215, production fails ~395 after ~7 s of retries), so they go
  // 100 per request.
  // Read fails CLOSED to the documented default (see resolveOrgTimezone): a
  // missing row must degrade the printed zone, never skip the reminder.
  const tzByOrg = new Map<string, string>();
  const tzRead = new Set<string>();
  async function readZones(events: EventRow[]): Promise<void> {
    const orgIds = [...new Set(events.map((e) => e.organization_id))].filter((id) => !tzRead.has(id));
    if (orgIds.length === 0) return;
    try {
      const orgs = await fetchAllRowsByIds<{ id: string; timezone: string | null }>(
        orgIds,
        (batch) => (from, to) =>
          admin
            .from('organizations')
            .select('id, timezone')
            .in('id', batch)
            .order('id', { ascending: true })
            .range(from, to),
      );
      // Only the orgs whose row came back are done: after a failed read the
      // next page reads the same orgs again rather than keep the fallback.
      for (const o of orgs) {
        tzByOrg.set(o.id, resolveOrgTimezone(o.timezone));
        tzRead.add(o.id);
      }
    } catch (orgErr) {
      void reportError(new Error(rawErrorText(orgErr)), {
        tag: 'cron.schedule-reminders.org-timezone',
      });
    }
  }

  let sent = 0;
  let read = 0;
  let pages = 0;
  let stoppedAtDeadline = false;
  let cursor: { startsAt: string; id: string } | null = null;
  pageLoop: for (;;) {
    let query = admin
      .from('schedule_events')
      .select(eventColumns)
      .eq('status', 'scheduled')
      .gte('starts_at', nowIso)
      .lte('starts_at', in24h)
      .is('reminded_1h_at', null)
      .or(owedFilter);
    if (cursor) {
      // After the last event of the previous page, in (starts_at, id) order.
      query = query.or(
        `starts_at.gt."${cursor.startsAt}",and(starts_at.eq."${cursor.startsAt}",id.gt.${cursor.id})`,
      );
    }
    const { data, error } = await query
      .order('starts_at', { ascending: true })
      .order('id', { ascending: true })
      .limit(PAGE_SIZE);
    if (error) {
      void reportError(new Error(error.message), { tag: 'cron.schedule-reminders' });
      await authenticatorChangeMails();
      return NextResponse.json({ error: 'internal_error' }, { status: 500 });
    }
    const events = (data ?? []) as EventRow[];
    pages += 1;
    read += events.length;
    await readZones(events);

    for (const ev of events) {
      if (Date.now() >= deadlineAt) {
        stoppedAtDeadline = true;
        break pageLoop;
      }
      try {
        // As times: the database writes the start with an offset (+00:00),
        // in1h is a toISOString() Z value, and as strings the two order
        // wrongly once the offsets or the fraction digits differ.
        const isOneHour = Date.parse(ev.starts_at) <= in1hMs && !ev.reminded_1h_at;
        // 24h reminder is only meaningful BEFORE the 1h one. An event that
        // enters the system already inside the 1h window (or whose 1h notice
        // was sent) must never get a late "tomorrow" notice — the field bug
        // was 'in 1 hour' at 6:20 followed by 'tomorrow' at 6:30 for the
        // same event (owner-reported duplicate, 2026-07-11).
        const isDayAhead = !isOneHour && !ev.reminded_24h_at && !ev.reminded_1h_at;
        if (!isOneHour && !isDayAhead) continue;

        // Stamp FIRST (crash-safe dedupe), and only proceed if we won the write.
        // Also guarded on the start and the status this run READ: the events
        // were read at the top and each is stamped only after the emails for
        // the ones before it, and meanwhile a needed-by change
        // (revise_order_needed_by) or a Schedule edit can move the event, or it
        // can be closed. A move clears both stamps so the NEW time is reminded;
        // a stamp from this stale read would send a reminder naming the old time
        // and then suppress the new time's day-ahead one. Such an event is
        // skipped here, and the next run reads it as it is.
        const stamp = isOneHour ? { reminded_1h_at: nowIso } : { reminded_24h_at: nowIso };
        const guard = isOneHour ? 'reminded_1h_at' : 'reminded_24h_at';
        // Both horizons also require reminded_1h_at null: a day-ahead claim
        // must lose to a 1h claim made since this run read the event (two
        // deliveries of one cron tick, seconds apart, can classify one event
        // both ways). For the 1h claim it is the same filter as its guard.
        const { data: stamped } = await admin
          .from('schedule_events')
          .update(stamp)
          .eq('id', ev.id)
          .eq('starts_at', ev.starts_at)
          .eq('status', 'scheduled')
          .is(guard, null)
          .is('reminded_1h_at', null)
          .select('id')
          .maybeSingle();
        if (!stamped) continue; // another run beat us, or the event moved or closed

        // Recipients: assignee + org managers, deduped.
        const { data: mgrs } = await admin
          .from('organization_members')
          .select('user_id')
          .eq('organization_id', ev.organization_id)
          .in('role', ['owner', 'admin', 'manager'])
          .not('accepted_at', 'is', null)
          // Real memberships, not act-as grants. Platform "act as" inserts a
          // REAL organization_members row (role owner, accepted_at stamped,
          // impersonation_expires_at set — services/platform/impersonation.ts),
          // which matched this query exactly, so for the life of the grant the
          // platform admin's personal account received the org's reminder push
          // AND email every 10 minutes. Ten sibling recipient queries
          // (daily-briefing, auto-reorder, recurring-pos, …) already filter it.
          .is('impersonation_expires_at', null);
        const userIds = new Set<string>((mgrs ?? []).map((m) => m.user_id as string));
        // The assignee only while an accepted, non-act-as member of THIS event's
        // org, read the managers' way (0384 review). assigned_user_id is the
        // order's driver, copied by autoScheduleFromOrder and assignDelivery; a
        // manager or an approver can write any user id as an order's driver
        // straight through PostgREST (only assignDelivery checks membership),
        // and a driver can leave the org after being named. This loop is the one
        // place that contacts the assignee, with the event's title and
        // description, so it checks here, at send time, whatever wrote the id.
        // A failed read skips the assignee (reported): the managers are still
        // reminded, and a stranger is never.
        if (ev.assigned_user_id && !userIds.has(ev.assigned_user_id)) {
          const { data: assignee, error: assigneeErr } = await admin
            .from('organization_members')
            .select('user_id')
            .eq('organization_id', ev.organization_id)
            .eq('user_id', ev.assigned_user_id)
            .not('accepted_at', 'is', null)
            .is('impersonation_expires_at', null)
            .maybeSingle();
          if (assigneeErr) {
            void reportError(new Error(assigneeErr.message), {
              tag: 'cron.schedule-reminders.assignee',
              level: 'warning',
              extra: { eventId: ev.id },
            });
          } else if ((assignee as { user_id?: string } | null)?.user_id === ev.assigned_user_id) {
            userIds.add(ev.assigned_user_id);
          }
        }
        if (userIds.size === 0) continue;

        // ONE zone for this event's every label — see the block above tzPart.
        const tz = tzByOrg.get(ev.organization_id) ?? resolveOrgTimezone(null);
        const startsAt = new Date(ev.starts_at);
        const when = tzPart(
          startsAt,
          {
            weekday: 'short', month: 'short', day: 'numeric',
            hour: 'numeric', minute: '2-digit',
          },
          tz,
        );
        // The day-ahead word is COMPUTED, never assumed — see dayWordFor.
        const dayWord = dayWordFor(startsAt, new Date(now), tz);
        const horizon = isOneHour ? 'in 1 hour' : dayWord;
        const title = `Reminder: ${ev.title} — ${horizon}`;
        const body = `${when}${ev.location_text ? ` · ${ev.location_text}` : ''}`;
        const link = `/dashboard/schedule/${ev.id}`;

        // es-template merge labels, all in the SAME `tz` as `when` and the day
        // word above — one resolved zone per event, never a second copy.
        const startTime = tzPart(startsAt, { hour: 'numeric', minute: '2-digit' }, tz);
        const endTime = ev.ends_at
          ? tzPart(new Date(ev.ends_at), { hour: 'numeric', minute: '2-digit' }, tz)
          : null;
        const timeLabel = ev.all_day
          ? 'All day'
          : endTime
            ? `${startTime} – ${endTime}`
            : startTime;
        const appUrl = env.NEXT_PUBLIC_APP_URL;
        const settingsUrl = `${appUrl}/dashboard/settings/notifications`;
        const sharedParams = {
          eventTitle: ev.title,
          dayWord,
          month: tzPart(startsAt, { month: 'short' }, tz),
          day: tzPart(startsAt, { day: 'numeric' }, tz),
          dow: tzPart(startsAt, { weekday: 'short' }, tz),
          startTime,
          timeLabel,
          whenLabel: when,
          location: ev.location_text,
          details: ev.details,
          scheduleUrl: `${appUrl}${link}`,
        } satisfies Omit<
          ScheduleReminderParams,
          'assignedToYou' | 'firstName' | 'recipientEmail' | 'urls' | 'oneClickUnsubscribe'
        >;

        // Emails need addresses; one batch lookup for all recipients.
        // (full_name feeds the greeting only — recipient selection unchanged.)
        // disabled_at rides along on the SAME lookup: a disabled account must
        // get neither the push nor the email. createNotification refuses a
        // disabled recipient on its own (the single insert choke point), but
        // this loop ALSO calls sendEmail directly below, bypassing that
        // choke point entirely — so the check is repeated here, against data
        // already in hand, no extra round trip.
        //
        // The recipients are every owner, admin and manager of the org, which
        // no cap bounds, so both reads go 100 ids per request. Both were read
        // with their errors ignored; a failure now degrades exactly as before
        // (no profile: no email, and createNotification still refuses a
        // disabled account; no preferences: subscribed), and is reported. The
        // event is already stamped, so skipping it would lose the reminder.
        type ProfileRow = {
          id: string;
          email: string | null;
          full_name: string | null;
          disabled_at: string | null;
        };
        type PrefRow = {
          user_id: string;
          email_schedule_reminders: boolean | null;
          push_schedule_reminders: boolean | null;
        };
        const recipientIds = [...userIds];
        const [profiles, prefRows] = await Promise.all([
          fetchAllRowsByIds<ProfileRow>(recipientIds, (batch) => (from, to) =>
            admin
              .from('user_profiles')
              .select('id, email, full_name, disabled_at')
              .in('id', batch)
              .order('id', { ascending: true })
              .range(from, to),
          ).catch((err: unknown) => {
            void reportError(new Error(rawErrorText(err)), {
              tag: 'cron.schedule-reminders.profiles',
              level: 'warning',
            });
            return [] as ProfileRow[];
          }),
          // Per-user prefs (0258), house fail-open pattern: missing row or null
          // column = subscribed; only an explicit false opts out.
          fetchAllRowsByIds<PrefRow>(recipientIds, (batch) => (from, to) =>
            admin
              .from('notification_preferences')
              .select('user_id, email_schedule_reminders, push_schedule_reminders')
              .in('user_id', batch)
              .order('user_id', { ascending: true })
              .range(from, to),
          ).catch((err: unknown) => {
            void reportError(new Error(rawErrorText(err)), {
              tag: 'cron.schedule-reminders.preferences',
              level: 'warning',
            });
            return [] as PrefRow[];
          }),
        ]);
        const profileById = new Map(profiles.map((p) => [p.id, p]));
        const prefById = new Map(prefRows.map((r) => [r.user_id, r]));

        for (const uid of userIds) {
          const profile = profileById.get(uid);
          if (profile?.disabled_at) continue;
          const pref = prefById.get(uid);
          const wantsPush = pref?.push_schedule_reminders !== false;
          const wantsEmail = pref?.email_schedule_reminders !== false;
          if (!wantsPush && !wantsEmail) continue;
          // In-app + push in one call.
          if (wantsPush) {
            await createNotification({
              organizationId: ev.organization_id,
              userId: uid,
              type: 'schedule_reminder',
              title,
              body,
              link,
              metadata: { scheduleEventId: ev.id, horizon: isOneHour ? '1h' : '24h' },
            });
          }
          const email = profile?.email;
          if (email && wantsEmail) {
            // This recipient's own link, for the event's organization: it
            // turns off their schedule reminder emails and nobody else's.
            // Dated with the run's UTC day: the link works for 90 days.
            const unsubscribe = memberUnsubscribeDelivery({
              appUrl,
              settingsUrl,
              claim: {
                userId: uid,
                organizationId: ev.organization_id,
                kind: 'schedule_reminders',
              },
              issuedAt: new Date(now),
            });
            const params: ScheduleReminderParams = {
              ...sharedParams,
              assignedToYou: uid === ev.assigned_user_id,
              firstName: (profile?.full_name ?? '').trim().split(/\s+/)[0] || null,
              recipientEmail: email,
              urls: {
                manage: settingsUrl,
                unsubscribe: unsubscribe.url,
                support: `${appUrl}/support`,
              },
              oneClickUnsubscribe: unsubscribe.oneClick,
            };
            const rendered = isOneHour
              ? renderSchedHour(params)
              : renderSchedTomorrow(params);
            // rendered.subject === `Reminder: ${ev.title} — ${horizon}` (the
            // registry subject builders reproduce the legacy subject exactly).
            await sendEmail({
              to: email,
              subject: rendered.subject,
              text: rendered.text,
              html: rendered.html,
              from: rendered.from,
              headers: rendered.headers,
            });
          }
        }
        sent++;
      } catch (e) {
        void reportError(e, { tag: 'cron.schedule-reminders', extra: { eventId: ev.id } });
      }
    }

    if (events.length < PAGE_SIZE) break;
    const last = events[events.length - 1] as EventRow;
    cursor = { startsAt: last.starts_at, id: last.id };
  }

  // Events still owed a reminder when the deadline stopped the run (counted
  // only then): reported, and first in line on the next run.
  let leftForNextRun = 0;
  if (stoppedAtDeadline) {
    const { count, error: countErr } = await admin
      .from('schedule_events')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'scheduled')
      .gte('starts_at', nowIso)
      .lte('starts_at', in24h)
      .is('reminded_1h_at', null)
      .or(owedFilter);
    leftForNextRun = countErr ? -1 : (count ?? 0);
    void reportError(new Error('Schedule reminders stopped at the run deadline'), {
      tag: 'cron.schedule-reminders.deadline',
      level: 'warning',
      extra: { read, remindersSent: sent, leftForNextRun },
    });
  }

  await authenticatorChangeMails();

  // One line per run, counts only (no event or org ids). leftForNextRun is
  // -1 when the deadline stopped the run and the count could not be read.
  console.info(
    '[cron.schedule-reminders]',
    JSON.stringify({
      pages,
      read,
      remindersSent: sent,
      stoppedAtDeadline,
      leftForNextRun,
      ms: Date.now() - startedAt,
    }),
  );

  return NextResponse.json({ ok: true, remindersSent: sent, stoppedAtDeadline, leftForNextRun });
}
