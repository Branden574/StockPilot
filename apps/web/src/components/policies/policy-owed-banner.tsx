'use client';

import { FileText, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import * as React from 'react';

import { POLICY_PAGE_COPY, policyOwedBanner } from '@stockpilot/core';

import { POLICIES_CHANGED_EVENT, POLICY_MEMBER_PATH, policyMemberPath } from '@/lib/policies/policy-links';

/** Where the list is read from: the same route the phone reads. */
export const POLICY_LIST_URL = '/api/v1/policies';

const HIDDEN_KEY = 'stockpilot.policies-banner-hidden:';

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
 */
export function PolicyOwedBanner({ organizationId }: { organizationId: string }) {
  const pathname = usePathname() ?? '';
  const [owed, setOwed] = React.useState<{ count: number; firstId: string | null } | null>(null);
  const [hidden, setHidden] = React.useState(true);

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the browser session's choice is only known after hydration
    setHidden(hiddenFor(organizationId));
    let live = true;
    const read = async () => {
      try {
        const res = await fetch(POLICY_LIST_URL, { credentials: 'same-origin', cache: 'no-store' });
        if (!res.ok) {
          if (live) setOwed(null);
          return;
        }
        const answer = owedOf(await res.json());
        if (live) setOwed(answer);
      } catch {
        if (live) setOwed(null);
      }
    };
    void read();
    const again = () => void read();
    window.addEventListener(POLICIES_CHANGED_EVENT, again);
    return () => {
      live = false;
      window.removeEventListener(POLICIES_CHANGED_EVENT, again);
    };
  }, [organizationId]);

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
