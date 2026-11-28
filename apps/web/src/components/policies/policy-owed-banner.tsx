'use client';

import { FileText, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import * as React from 'react';

import { POLICY_PAGE_COPY, policyOwedBanner } from '@stockpilot/core';

import { POLICIES_CHANGED_EVENT, POLICY_MEMBER_PATH, policyMemberPath } from '@/lib/policies/policy-links';

/** Where the list is read from: the same route the phone reads. */
export const POLICY_LIST_URL = '/api/v1/policies';

/** How long an answer is kept for one person in one organization before it is read again. */
export const POLICY_OWED_FRESH_MS = 5 * 60_000;

const HIDDEN_KEY = 'stockpilot.policies-banner-hidden:';
const OWED_KEY = 'stockpilot.policies-owed:';

type Owed = { count: number; firstId: string | null };

function hiddenFor(organizationId: string): boolean {
  try {
    return window.sessionStorage.getItem(HIDDEN_KEY + organizationId) === '1';
  } catch {
    return false;
  }
}

function hide(organizationId: string): void {
  try {
    window.sessionStorage.setItem(HIDDEN_KEY + organizationId, '1');
  } catch {
    // A browser that keeps nothing: hidden until the next page load.
  }
}

/**
 * The answer kept for this person in this organization, when it is fresh:
 * `{ owed }` (null owed: the read failed or said nothing, kept as nothing), or
 * null when there is none to use (none kept, too old, from the future, or not
 * one this code wrote). Never throws.
 */
function keptFor(scope: string, now: number): { owed: Owed | null } | null {
  try {
    const raw = window.sessionStorage.getItem(OWED_KEY + scope);
    if (!raw) return null;
    const kept = JSON.parse(raw) as { at?: unknown; owed?: unknown };
    if (typeof kept.at !== 'number' || kept.at > now || now - kept.at >= POLICY_OWED_FRESH_MS) return null;
    if (kept.owed === null) return { owed: null };
    const o = kept.owed as { count?: unknown; firstId?: unknown } | undefined;
    if (!o || typeof o !== 'object') return null;
    if (typeof o.count !== 'number' || !Number.isSafeInteger(o.count) || o.count < 0) return null;
    if (o.firstId !== null && typeof o.firstId !== 'string') return null;
    return { owed: { count: o.count, firstId: o.firstId } };
  } catch {
    return null;
  }
}

function keep(scope: string, owed: Owed | null, now: number): void {
  try {
    window.sessionStorage.setItem(OWED_KEY + scope, JSON.stringify({ at: now, owed }));
  } catch {
    // A browser that keeps nothing: read again on the next page load.
  }
}

function forget(scope: string): void {
  try {
    window.sessionStorage.removeItem(OWED_KEY + scope);
  } catch {
    // Nothing kept, nothing to forget.
  }
}

/** The owed policies in an answer of GET /api/v1/policies, or null when it is not one. */
export function owedOf(answer: unknown): { count: number; firstId: string | null } | null {
  if (answer === null || typeof answer !== 'object') return null;
  const policies = (answer as { policies?: unknown }).policies;
  if (!Array.isArray(policies)) return null;
  const owed = policies.filter(
    (p): p is { policyId: string } =>
      p !== null &&
      typeof p === 'object' &&
      (p as { owed?: unknown }).owed === true &&
      typeof (p as { policyId?: unknown }).policyId === 'string',
  );
  return { count: owed.length, firstId: owed[0]?.policyId ?? null };
}

/**
 * A QUIET strip above the page when the member has a policy to acknowledge.
 * Not a blocker (design: a member who has not acknowledged can keep working);
 * hidden for the rest of the browser session with its own button, per
 * organization. It reads after the page has drawn, from the same route the
 * phone reads, so the shell waits for nothing: a read that fails, a route that
 * is not there yet, a member who must set up an authenticator first (403) or
 * a support session (nothing is owed) all draw nothing. Not shown on the
 * policies pages themselves. Read again when an acknowledgement is saved.
 *
 * WHAT IT COSTS (review 8-web S3). Each read is a function call on the server
 * (the session check, the context read and the database function), so:
 *   - HIDDEN FOR THE SESSION costs nothing: no read, on this page load or any
 *     later one, and a saved acknowledgement reads nothing either;
 *   - otherwise the answer is KEPT FOR POLICY_OWED_FRESH_MS in this tab's
 *     sessionStorage, for this person in this organization (the update
 *     store's scope, lib/updates/update-store.ts; like interrupted-run.ts, a
 *     record is used only by the account that wrote it, while it is fresh, and
 *     one it cannot read is ignored). The dashboard layout's own reads are
 *     kept per request (request-cache.ts, React cache()), which cannot hold an
 *     answer from one page load to the next; this can;
 *   - a FAILED read is silent and kept as nothing for the same time, so a
 *     route that answers 503 (0482 not live yet) is not asked on every load;
 *   - a saved acknowledgement (POLICIES_CHANGED_EVENT) drops the kept answer
 *     and reads again.
 * The layout draws it only for a signed-in member who is not a platform
 * admin: an act-as (support) session is only ever a platform admin's, so it
 * never runs for one.
 */
export function PolicyOwedBanner({ organizationId, userId }: { organizationId: string; userId: string }) {
  const pathname = usePathname() ?? '';
  const [owed, setOwed] = React.useState<Owed | null>(null);
  const [hidden, setHidden] = React.useState(true);
  // Hidden in this page even when the browser keeps nothing (hide() could not write).
  const hiddenHere = React.useRef(false);
  const scope = `${userId}:${organizationId}`;

  React.useEffect(() => {
    hiddenHere.current = false;
    const isHidden = hiddenFor(organizationId);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the browser session's choice is only known after hydration
    setHidden(isHidden);
    // Hidden for the session: nothing is read, now or on an acknowledgement.
    if (isHidden) return;
    let live = true;
    const read = async (useKept: boolean) => {
      if (hiddenHere.current || hiddenFor(organizationId)) return;
      if (useKept) {
        const kept = keptFor(scope, Date.now());
        if (kept) {
          if (live) setOwed(kept.owed);
          return;
        }
      }
      let answer: Owed | null = null;
      try {
        const res = await fetch(POLICY_LIST_URL, { credentials: 'same-origin', cache: 'no-store' });
        answer = res.ok ? owedOf(await res.json()) : null;
      } catch {
        answer = null;
      }
      keep(scope, answer, Date.now());
      if (live) setOwed(answer);
    };
    void read(true);
    const again = () => {
      forget(scope);
      void read(false);
    };
    window.addEventListener(POLICIES_CHANGED_EVENT, again);
    return () => {
      live = false;
      window.removeEventListener(POLICIES_CHANGED_EVENT, again);
    };
  }, [organizationId, scope]);

  if (hidden || !owed || owed.count <= 0) return null;
  if (pathname === POLICY_MEMBER_PATH || pathname.startsWith(`${POLICY_MEMBER_PATH}/`)) return null;

  const words = policyOwedBanner(owed.count);
  const href = owed.count === 1 && owed.firstId ? policyMemberPath(owed.firstId) : POLICY_MEMBER_PATH;
  return (
    <div
      role="status"
      data-policy-owed-banner=""
      className="border-border bg-muted/40 text-foreground flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-2.5 text-[13.5px] sm:px-8"
    >
      <FileText className="text-muted-foreground size-4 shrink-0" strokeWidth={1.8} aria-hidden />
      <p className="min-w-0 flex-1">
        <span className="font-medium">{words.title}.</span>{' '}
        <span className="text-[var(--ed-ink-2)]">{words.body}</span>
      </p>
      <Link
        href={href}
        prefetch={false}
        className="bg-primary text-primary-foreground hover:bg-primary/90 inline-flex min-h-11 shrink-0 items-center rounded-md px-3 text-[12.5px] font-medium transition-colors sm:min-h-7 sm:px-2.5 [@media(pointer:coarse)]:min-h-11"
      >
        {words.action}
      </Link>
      <button
        type="button"
        onClick={() => {
          hide(organizationId);
          hiddenHere.current = true;
          setHidden(true);
        }}
        className="text-muted-foreground hover:text-foreground inline-flex min-h-11 shrink-0 items-center gap-1 rounded-md px-2 text-[12.5px] sm:min-h-7 [@media(pointer:coarse)]:min-h-11"
      >
        <X className="size-3.5" aria-hidden />
        {POLICY_PAGE_COPY.hideBanner}
      </button>
    </div>
  );
}
