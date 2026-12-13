import { headers } from 'next/headers';

import {
  ExternalHeader,
  ExternalShell,
  ExternalStatusCard,
} from '@/components/auth/external-shell';
import { RequesterTracking } from '@/components/returns/requester-tracking';
import { clientIpFromHeaders } from '@/lib/client-ip';
import { checkRateLimit } from '@/lib/rate-limit';
import { exchangeCreateEnabled } from '@/lib/returns/exchange-switch';
import {
  RETURN_PAGE_VIEWS_PER_IP_PER_HOUR,
  returnPageIpBucketKey,
} from '@/lib/returns/public-limits';
import { createAdminClient } from '@/lib/supabase/admin';
import { loadRequesterReturnSheet } from '@/server/services/returns-requester';
// Liquid Glass for the pages people open from a link (stage 4:
// styles/liquid-glass/pages/links.css): every rule is scoped to the inert
// data-glass-page="links" root on the external frame (ExternalShell glassPage="links") and to glass, so Classic never
// matches it (styles/liquid-glass/glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/links.css';

import { requesterEntryLabel, RETURNS_COPY } from '@stockpilot/core';

import { NewLinkForm } from './new-link-form';
import { RequesterReturnForm } from './requester-return-form';

/**
 * Public requester-initiated return portal (Returns Phase B, B4).
 *
 * URL: `/returns/request/<token>` — anonymous, no auth. The token is the
 * per-order return token (0156; in order_request_secrets since 0389/0392); it is the ONLY auth the
 * visitor carries, and it scopes to EXACTLY ONE order. We resolve it with the
 * service-role admin client (the visitor has no JWT) and render ONLY that
 * order's still-returnable lines. No cross-order data is ever loaded or exposed.
 *
 * Returns RX-3: the page is the requester's "Return or exchange" sheet
 * (loadRequesterReturnSheet: names, sizes and photos signed for the order's
 * own items, never a SKU), each line Return only or Exchange for another
 * size (the sizes come from a POST with the token in the body, on the first
 * Exchange), and "Your requests on this order" below it (the requester's own
 * requests in core's sentences; never a rack, Staging, a disposition, a
 * cost, a note, a reason or a staff name).
 *
 * An unknown/expired token, a non-returnable order, or an org with the returns
 * module disabled all 404 silently (loadRequesterReturnSheet returns null) so
 * we never leak which tokens are live. That one page offers "Email me a new
 * link" (docket S24; POST /api/v1/public/returns/new-link): the same button
 * and the same words for every one of those cases.
 *
 * Mirrors the public order-request landing page (`/r/[token]`): bare layout,
 * noindex, force-dynamic, service-role read, token-as-auth.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function generateMetadata() {
  return {
    title: requesterEntryLabel(exchangeCreateEnabled()),
    robots: { index: false, follow: false },
  };
}

export default async function RequesterReturnPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  if (!token) return <ReturnLinkInvalid token={null} />;

  // Per-IP limit on the page itself (returns RX-1), fail-closed like the
  // submit: a token-guessing crawl stops here before any lookup.
  const h = await headers();
  const ip = clientIpFromHeaders(h);
  const limit = await checkRateLimit(
    returnPageIpBucketKey(ip),
    RETURN_PAGE_VIEWS_PER_IP_PER_HOUR,
    60 * 60 * 1000,
    'closed',
  );
  if (!limit.allowed) return <ReturnLinkBusy />;

  const admin = createAdminClient();
  const sheet = await loadRequesterReturnSheet(admin, token);
  // Unknown, expired, non-returnable, and module-off all render the SAME
  // return-branded dead-end (owner report 2026-07-20: the generic global 404
  // is too blunt for a page people reach from an email link). Deliberately
  // ONE message for every failure mode — no oracle about whether a token
  // ever existed. notFound() is not used so the copy can be return-specific.
  if (!sheet) return <ReturnLinkInvalid token={token} />;

  const exchanges = sheet.exchangesEnabled;
  return (
    <ExternalShell glassPage="links" width="xl" poweredBy>
      <ExternalHeader
        align="start"
        divided
        className="mb-8"
        eyebrow={<>Return request{sheet.orderNumber ? ` · Order ${sheet.orderNumber}` : ''}</>}
        title={requesterEntryLabel(exchanges)}
        description={
          exchanges ? (
            <>
              Choose the items you&apos;re sending back and how many of each. For each one, choose{' '}
              {RETURNS_COPY.returnOnly} or {RETURNS_COPY.exchangeRequester}. The warehouse team
              reviews every request before anything happens, and this page shows where each request
              stands.
            </>
          ) : (
            <>
              Pick the items you&apos;d like to return and how many of each. The warehouse team
              reviews every request before anything is processed — you&apos;ll hear back once
              it&apos;s approved.
            </>
          )
        }
      />

      <RequesterReturnForm
        token={token}
        lines={sheet.lines}
        exchangesEnabled={exchanges}
        requesterName={sheet.requesterName}
        hasRequests={sheet.tracking.length > 0}
      />

      <RequesterTracking requests={sheet.tracking} className="mt-10" id="your-requests" />
    </ExternalShell>
  );
}

/**
 * Return-branded dead-end for an unusable link (unknown/expired token,
 * returns module off). Matches the live page's chrome so the requester
 * knows they reached the right SYSTEM, just with a dead link — and tells
 * them what to actually do next (contact whoever sent the order), which
 * the generic global 404 didn't.
 */
function ReturnLinkInvalid({ token }: { token: string | null }) {
  return (
    <ExternalShell glassPage="links" width="xl" poweredBy>
      <ExternalStatusCard
        eyebrow="Return request"
        title="This return link isn't active"
        body={
          <>
            The link may have been mistyped, or it&apos;s no longer available. A return link opens
            for 90 days after it is sent. To get a new one, choose &ldquo;Email me a new link&rdquo;
            and we&apos;ll send it to the email address on the order. You can also reply to the email
            you received or contact the team that fulfilled your order — they can start the return
            for you.
          </>
        }
        action={token ? <NewLinkForm token={token} /> : undefined}
      />
    </ExternalShell>
  );
}

/** Too many page views from one address in an hour (its own words). */
function ReturnLinkBusy() {
  return (
    <ExternalShell glassPage="links" width="xl">
      <ExternalStatusCard
        eyebrow="Return request"
        title="Too many requests"
        body={
          <>
            This page was opened too many times from your network in the last hour. Wait a while and
            open your return link again.
          </>
        }
      />
    </ExternalShell>
  );
}
