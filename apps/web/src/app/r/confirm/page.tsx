import Link from 'next/link';

import {
  ExternalCard,
  ExternalHeader,
  ExternalShell,
  ExternalStatusCard,
} from '@/components/auth/external-shell';
import { Button } from '@/components/ui/button';
// Liquid Glass for the pages people open from a link (stage 4:
// styles/liquid-glass/pages/links.css): every rule is scoped to the inert
// data-glass-page="links" root that app/r/layout.tsx draws and to glass, so Classic never
// matches it (styles/liquid-glass/glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/links.css';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// The root layout's title template adds " · StockPilot" (CONFLICTS D15).
export const metadata = {
  title: 'Confirm your order request',
  robots: { index: false, follow: false },
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[0-9a-f]{64}$/i;

/**
 * `/r/confirm?id=<uuid>&t=<hex>` — landing page for the click-to-
 * confirm link emailed to every public order requester.
 *
 * GET must NOT consume the token. Corporate/school email security
 * scanners prefetch links within seconds of delivery (observed live
 * 2026-07-02 on the password-recovery flow: a one-time link consumed by
 * a GET 28s after send, before the human ever clicked). If this render
 * called the confirm RPC, a scanner would "confirm" the request with no
 * human involved — voiding the email-ownership signal the whole
 * pending_confirmation flow exists to capture (the manager queue only
 * sees rows the requester provably confirmed; see migration 0108 and
 * api/v1/public/order-requests). So:
 *   - GET renders a click-through page carrying the token in a hidden
 *     form. Scanners follow GET/HEAD but don't submit forms.
 *   - Only the form's POST (`/r/confirm/submit`) calls the
 *     `confirm_public_order_request` RPC that consumes the token.
 * Same pattern as /auth/confirm, which had the identical problem.
 * `force-dynamic` keeps the response out of any shared cache (no-store)
 * since the page body carries the one-time token; metadata sets noindex.
 *
 * Render states (all side-effect-free GETs):
 *   - id + t valid    → click-through "Confirm" panel.
 *   - ?done=<uuid>    → post-POST success panel (row promoted to
 *     pending_approval). Cosmetic — the real state lives in the DB.
 *   - ?e=1            → post-POST failure panel. Ambiguous on purpose;
 *     invalid / expired / already-used all render the same copy, so a
 *     second POST of a consumed token lands on "already used", not an
 *     error page, and we never tell a probing caller which check failed.
 *   - ?e=busy         → the press was refused by the per-address limit;
 *     the link is good and unused, and the panel says to press it again later.
 *   - malformed query → same generic invalid panel.
 */
export default async function ConfirmOrderRequestPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const done = firstParam(sp.done);
  if (done && UUID_RE.test(done)) {
    return <ConfirmedPanel id={done} />;
  }
  if (firstParam(sp.e) === 'busy') {
    return <BusyPanel />;
  }
  if (firstParam(sp.e) !== null) {
    return <InvalidPanel />;
  }

  const id = firstParam(sp.id);
  const token = firstParam(sp.t);

  if (!id || !token || !UUID_RE.test(id) || !TOKEN_RE.test(token)) {
    return <InvalidPanel />;
  }

  return (
    <ExternalShell frame="column" as="div" width="md">
      <ExternalHeader
        eyebrow="StockPilot"
        title="Confirm your order request"
        description={
          <>
            This link works once. Press the button below and we&apos;ll send your request to the
            team for review.
          </>
        }
      />
      <RequestIdCard id={id} className="mt-6" />
      {/* Plain HTML form POST — zero JS, works in every mail-client
          browser, and (unlike a server action) survives a deploy between
          the email GET and the human's click. */}
      <form method="post" action="/r/confirm/submit" className="mt-6 text-center">
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="t" value={token} />
        <Button type="submit" className="h-11 w-full px-5 sm:w-auto">
          Confirm order request
        </Button>
      </form>
    </ExternalShell>
  );
}

function RequestIdCard({ id, className }: { id: string; className?: string }) {
  return (
    <ExternalCard className={className}>
      <p className="text-muted-foreground text-xs">Request ID</p>
      <p className="break-all font-mono text-[13.5px]">{id}</p>
    </ExternalCard>
  );
}

function ConfirmedPanel({ id }: { id: string }) {
  return (
    <ExternalShell frame="column" as="div" width="md">
      <ExternalStatusCard
        eyebrow="StockPilot"
        title="Request confirmed"
        body={
          <>
            Thanks — your order request has been sent to the team for review. You&apos;ll get
            another email when a manager approves or declines it.
          </>
        }
        action={
          <Button asChild variant="outline">
            <Link href="/r/track" prefetch={false}>
              Track this request
            </Link>
          </Button>
        }
      >
        <RequestIdCard id={id} className="bg-sunk" />
      </ExternalStatusCard>
    </ExternalShell>
  );
}

function BusyPanel() {
  return (
    <ExternalShell frame="column" as="div" width="md">
      <ExternalStatusCard
        eyebrow="StockPilot"
        title="Too many requests"
        body={
          <>
            This page was opened too many times from your network in the last hour. Wait a while and
            press the link in your email again.
          </>
        }
      />
    </ExternalShell>
  );
}

function InvalidPanel() {
  return (
    <ExternalShell frame="column" as="div" width="md">
      <ExternalStatusCard
        eyebrow="StockPilot"
        title={"We couldn't confirm this request"}
        body={
          <>
            This link is either invalid, expired, or already used. If you still need to place the
            order, submit a fresh request from the order page.
          </>
        }
        action={
          <Button asChild variant="outline">
            <Link href="/r/track" prefetch={false}>
              Track an existing request
            </Link>
          </Button>
        }
      />
    </ExternalShell>
  );
}

function firstParam(v: string | string[] | undefined): string | null {
  if (Array.isArray(v)) return v[0] ?? null;
  return v ?? null;
}
