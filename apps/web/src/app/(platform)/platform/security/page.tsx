import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';

import { PageHeader } from '@/components/patterns/page-header';
import { StatePanel } from '@/components/patterns/state-panel';
import { PlatformAutoResponseSection } from '@/components/platform/platform-auto-response-section';
import { PlatformHeldUploadsSection } from '@/components/platform/platform-held-uploads-section';
import { PlatformPage } from '@/components/platform/platform-page';
import { PlatformPasskeysSection } from '@/components/platform/platform-passkeys-section';
import { PlatformSecurityBriefingSection } from '@/components/platform/platform-security-briefing-section';
import { PlatformTable } from '@/components/platform/platform-table';
import { countryName } from '@/components/platform/security-map/map-model';
import { SecurityResponseButton } from '@/components/platform/security-response/security-response-button';
import { SecurityResponseHost } from '@/components/platform/security-response/security-response-host';
import {
  ConsoleMoment,
  consoleZoneNote,
  SECURITY_PAGES_CLOCK,
} from '@/components/platform/zoned-time';
import { Button } from '@/components/ui/button';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { requirePlatformAdmin } from '@/lib/auth/platform-admin';
import { isNextControlFlowError, reportError } from '@/lib/error-reporter';
import { formatMomentInZone } from '@/lib/platform/dates';
import { formatExactUtc } from '@/lib/platform/last-active';
import { readPlatformViewerTimeZone } from '@/lib/platform/viewer-time-zone';
import { notFoundUnlessUuid } from '@/server/lib/path-id';
import {
  listPlatformSecurityEvents,
  PLATFORM_SECURITY_EVENT_LIMIT,
  type PlatformSecurityEventRow,
} from '@/server/services/platform/security-events';

import {
  securityConsoleCategoryLabel,
  securityEventOutcomeLabel,
  securityEventPlaceLabel,
  securityEventReasonLabel,
  securityEventSourceLabel,
  isSecurityProbeKind,
  securityResponseCardIdFor,
  HELD_UPLOADS_WORDS,
  SECURITY_ALERTS_WORDS,
  SECURITY_RESPONSE_WORDS,
} from '@stockpilot/core';

// The Liquid Glass settings and administration composition (stage 4:
// pages/admin.css), then the console's own frame (pages/platform.css): every
// rule is scoped to this area's [data-glass-page] root and to glass, so Classic
// never matches it (glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/admin.css';
import '@/styles/liquid-glass/pages/platform.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Security events · Platform' };

/** Rows that count events past a cap: they have a count and no place. */
const OVER_CAP = new Set(['over_minute_cap', 'over_buffer_cap']);

/**
 * A row's place on its card, as a card opened from the attack map says it:
 * the city, then the country's name (the map's own countryName), "Example
 * Piazza, Italy"; never the two-letter code alone (lab walk 3, F5). The table
 * keeps its short form.
 */
function cardPlaceOf(country: string | null, city: string | null): string {
  const short = securityEventPlaceLabel(country, city);
  if (country === null || !/^[A-Z]{2}$/.test(country)) return short;
  const town = city?.trim() ? city.trim() : null;
  return town ? `${town}, ${countryName(country)}` : countryName(country);
}

/**
 * SECURITY EVENTS across the platform: the newest rows of every organization
 * and the rows with no organization, with the organization's name. Read with
 * the service client (server/services/platform/security-events.ts), so the
 * gate is here, first: requirePlatformAdmin() before anything is read (the
 * layout renders in parallel and cannot stop this body's read). The list is
 * the last part of the page and is read in its own <Suspense> (the function
 * below this one), after the gate has answered: nothing above it waits for
 * it, and when its read fails it shows a notice in the table's place. Until
 * 2026-11-23 the page body awaited that read before it returned anything, so
 * a slow or unreadable events table held the passkey switches back and then
 * answered "Something went wrong" for the whole page.
 *
 * Above the events, PASSKEYS (plan section 4): the kill switch, new passkeys
 * and the organizations with passkeys on (components/platform/
 * platform-passkeys-section.tsx; its presses are the actions in
 * server/actions/platform/passkeys.ts, each re-gated with a fresh step-up).
 * First on the page, so in an incident the kill switch is never below the
 * events list.
 *
 * Between the two, THE SECURITY BRIEFING (components/platform/
 * platform-security-briefing-section.tsx): this week across every
 * organization in counts, and one organization's briefing with ?org=<uuid>.
 * It is after the Passkeys section and inside <Suspense>, so a slow or
 * failed briefing never delays the passkey switches. An ?org= value that is
 * not a uuid is Page not found here, before anything is read with it.
 *
 * After the briefing, HELD FILES (part 6, stage 6b; components/platform/
 * platform-held-uploads-section.tsx): the stored files the upload checks
 * refused and kept for the console, in a <Suspense> of its own. Its presses
 * (Remove; Release for a PO import file only) are the actions in
 * server/actions/platform/held-uploads.ts, each re-gated with a fresh
 * step-up and a typed word. Never a preview, a download or a link.
 *
 * Below the held files, AUTOMATIC RESPONSE (part 5, stage 5;
 * components/platform/platform-auto-response-section.tsx): at its top, drawn
 * with the page and outside any read, "Turn all automatic response off" (one
 * tap, its own route: app/api/platform/auto-response/off); then the state of
 * the automation's three switches, each kind, the record of its decisions and
 * the changes, in the section's own <Suspense>. Its other presses are actions
 * in server/actions/platform/auto-response.ts. In this release nothing acts.
 */
export default async function PlatformSecurityEventsPage({
  searchParams,
}: {
  searchParams: Promise<{ org?: string | string[] }>;
}) {
  const admin = await requirePlatformAdmin();

  // A repeated ?org= arrives as a list: the first one is the one read.
  const { org: orgParam } = await searchParams;
  const org = (Array.isArray(orgParam) ? orgParam[0] : orgParam) ?? null;
  if (org !== null) notFoundUnlessUuid(org);
  // After the gate (and a bad ?org=, which reads nothing): the zone the viewer
  // chose (their organization's Timezone setting), from the load the gate
  // already made. Null: the tables print UTC.
  const timeZone = await readPlatformViewerTimeZone();

  return (
    <PlatformPage>
      <PageHeader
        title="Security events"
        subline={`What the app refused, across every organization and none. The newest ${PLATFORM_SECURITY_EVENT_LIMIT} entries; each counts events of one kind in one minute.`}
        actions={
          // The console's header action: the outline button, as Act as this org
          // on an organization's page (a clear button, not a text link: the owner
          // could not find the map, 2026-11-24). Its focus ring is the button's.
          // The alerts (part 5, stage 4) sit beside it, the same button.
          <>
            <Button asChild variant="outline" className="max-sm:h-11">
              <Link
                href="/platform/security/map"
                // Never prefetched: opening the map reads the whole window.
                prefetch={false}
              >
                Open attack map
              </Link>
            </Button>
            <Button asChild variant="outline" className="max-sm:h-11">
              <Link
                href="/platform/security/alerts"
                // Never prefetched: opening the alerts reads every alert's record.
                prefetch={false}
              >
                {SECURITY_ALERTS_WORDS.openFromSecurity}
              </Link>
            </Button>
            {/* The console's one-off upkeep (Make missing thumbnails, B31):
                a page of its own, reached from here because the console nav's
                Classic DOM is pinned. */}
            <Button asChild variant="outline" className="max-sm:h-11">
              <Link href="/platform/maintenance" prefetch={false}>
                Maintenance
              </Link>
            </Button>
          </>
        }
      />

      {/* The passkey switches (part 2, stage 6): read with the service
          client, after the gate above, like the events. */}
      <PlatformPasskeysSection timeZone={timeZone} />

      {/* The briefing: after the passkey switches, and streamed in on its
          own, so the switches never wait for it. */}
      <Suspense
        fallback={
          <p className="text-muted-foreground text-[13px]">Checking this week&apos;s summary...</p>
        }
      >
        <PlatformSecurityBriefingSection
          organizationId={org}
          actor={{ userId: admin.userId, email: admin.email }}
          timeZone={timeZone}
        />
      </Suspense>

      {/* Held files (part 6, stage 6b): the stored files the upload checks
          refused and kept, with Remove and (a PO import file only) Release.
          Streamed in on its own, so nothing above waits for it. */}
      <Suspense
        fallback={<p className="text-muted-foreground text-[13px]">{HELD_UPLOADS_WORDS.loading}</p>}
      >
        <PlatformHeldUploadsSection timeZone={timeZone} />
      </Suspense>

      {/* Automatic response (part 5, stage 5): below the held files. Its off
          switch is drawn with the page, outside any read (review M1); its
          record streams in inside the section's own <Suspense>, so nothing
          above waits for it. */}
      <PlatformAutoResponseSection timeZone={timeZone} />

      {/* The events list: last, and streamed in on its own too, so the
          switches, the briefing, the held files and automatic response never
          wait for it. */}
      <Suspense
        fallback={<p className="text-muted-foreground text-[13px]">Loading security events...</p>}
      >
        <PlatformSecurityEventsList timeZone={timeZone} />
      </Suspense>
    </PlatformPage>
  );
}

/**
 * The events list, read here and nowhere above: rendered only as part of the
 * tree the gated page body returns, so the gate has answered before this
 * runs. The try/catch is around the one read and nothing else. A read that
 * fails is one warning (the tag and the error's own words, which carry the
 * database's code and no row) and a notice where the table would be; it
 * never takes the passkey switches or the briefing down with it.
 */
async function PlatformSecurityEventsList({ timeZone }: { timeZone: string | null }) {
  let rows: PlatformSecurityEventRow[];
  try {
    rows = await listPlatformSecurityEvents({ limit: PLATFORM_SECURITY_EVENT_LIMIT });
  } catch (err) {
    // Next's own signals (a redirect, Page not found) are never a failed read.
    if (isNextControlFlowError(err)) throw err;
    void reportError(err, {
      tag: 'platform.security-events.list',
      level: 'warning',
    });
    return (
      <p className="text-muted-foreground text-[13px]">
        Security events could not be loaded just now. Refresh to try again.
      </p>
    );
  }

  return (
    // The how-to-respond panel's host: one for the list. Each row's control
    // carries no card text; the panel and the cards load on the first press.
    <SecurityResponseHost>
      <PlatformTable label="Security events" minWidth={1180}>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead title={consoleZoneNote(timeZone)}>When</TableHead>
            <TableHead>What</TableHead>
            <TableHead>Organization</TableHead>
            <TableHead>Where</TableHead>
            <TableHead>Source</TableHead>
            <TableHead className="text-right">Count</TableHead>
            <TableHead>
              <span className="sr-only">{SECURITY_RESPONSE_WORDS.open}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={7} className="p-0">
                <StatePanel
                  kind="empty"
                  surface="plain"
                  headingLevel={null}
                  icon={null}
                  title="No security events recorded yet."
                />
              </TableCell>
            </TableRow>
          ) : (
            rows.map((r) => {
              const cardId = securityResponseCardIdFor(r.reason);
              const place = OVER_CAP.has(r.reason) ? null : cardPlaceOf(r.country, r.city);
              return (
                <TableRow key={r.id}>
                  <TableCell className="text-muted-foreground whitespace-nowrap text-[12.5px]">
                    <ConsoleMoment at={r.lastSeenAt} timeZone={timeZone} />
                  </TableCell>
                  <TableCell>
                    <span className="text-foreground">{securityEventReasonLabel(r.reason)}</span>
                    <span className="text-muted-foreground block text-[12px]">
                      {securityConsoleCategoryLabel(r.category)} ·{' '}
                      {securityEventOutcomeLabel(r.outcome)}
                    </span>
                  </TableCell>
                  <TableCell>
                    {r.organizationId === null ? (
                      <span className="text-muted-foreground">No organization</span>
                    ) : (
                      <Link
                        href={`/platform/orgs/${r.organizationId}`}
                        // Never prefetched: rendering an organization's page
                        // writes a viewed_org row to the audit trail.
                        prefetch={false}
                        className={
                          r.organizationName
                            ? 'text-ink-2 hover:text-foreground'
                            : 'text-muted-foreground hover:text-foreground font-mono text-[12px]'
                        }
                      >
                        {r.organizationName ?? r.organizationId}
                      </Link>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {OVER_CAP.has(r.reason) ? '—' : securityEventPlaceLabel(r.country, r.city)}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {securityEventSourceLabel(r.source)}
                  </TableCell>
                  <TableCell className="text-right font-mono tabular-nums">
                    {r.count.toLocaleString('en-US')}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {cardId !== null ? (
                      <SecurityResponseButton
                        // One line on every row, "Stopped: nothing to do" too (lab walk 3, F4).
                        oneLine
                        request={{
                          cardId,
                          what: securityEventReasonLabel(r.reason),
                          // What this row shows already, and nothing else.
                          context: {
                            kind: securityConsoleCategoryLabel(r.category),
                            place,
                            time: Number.isFinite(Date.parse(r.lastSeenAt))
                              ? formatMomentInZone(
                                  r.lastSeenAt,
                                  timeZone ?? 'UTC',
                                  SECURITY_PAGES_CLOCK,
                                )
                              : null,
                            timeUtc: formatExactUtc(r.lastSeenAt),
                            organization:
                              r.organizationId === null
                                ? 'No organization'
                                : (r.organizationName ?? r.organizationId),
                          },
                          organizationId: r.organizationId,
                          // An exploit attempt of a probe kind: what was asked for in its hour.
                          asked:
                            r.category === 'exploit' && isSecurityProbeKind(r.reason)
                              ? {
                                  reason: r.reason,
                                  at: Date.parse(r.minute),
                                  country: r.country,
                                  timeZone: timeZone ?? 'UTC',
                                }
                              : null,
                        }}
                      />
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })
          )}
        </TableBody>
      </PlatformTable>
    </SecurityResponseHost>
  );
}
