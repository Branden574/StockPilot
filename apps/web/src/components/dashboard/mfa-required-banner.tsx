'use client';

import { ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import * as React from 'react';

import { AUTHENTICATOR_SET_UP_URL } from '@/lib/auth/authenticator-set-up';
import { useWarmRoute } from '@/lib/hooks/use-warm-route';

/** Where the banner sends someone to enroll: where requireOrgContext() sends them too. */
const ENROLL_PAGE = AUTHENTICATOR_SET_UP_URL;

/**
 * The banner above the page when the org's MFA policy requires the current
 * user to set up an authenticator and they have none verified. Such a member
 * is sent to the security settings page from every other dashboard page
 * (requireOrgContext() and the dashboard layout), so this shows on the pages
 * open to them before set-up: the security page and the profile page
 * (lib/auth/authenticator-set-up).
 *
 * A caution strip in the redesign's language: the warning wash with a hairline,
 * the icon in the warning tone beside the words (never colour alone), and the
 * one action as a small ink button (44px tall wherever a finger is the pointer).
 *
 * The button never prefetches its page on sight (PLAN 0.6): the banner is on
 * each of those page views until the person enrolls, and a default <Link> fetched the
 * security page on each one (two requests, a full dynamic render). It warms
 * that page when the person comes to it, as the top bar's links do.
 */
/**
 * FOLLOWS THE LIVE POLICY (B158 f). The dashboard layout draws this banner,
 * and a link inside the dashboard draws the new page but not the layout, so a
 * banner drawn before an admin turned the policy off stayed above every page
 * the member then opened, until a full page load. When the page changes this
 * asks for the layout again (router.refresh), which draws the banner from the
 * policy as it is now: gone once nothing is owed, still there when set-up is
 * owed (such a member is only let onto the set-up pages). It asks nothing when
 * it is first drawn, and only while it is shown.
 */
function useLayoutFollowsPage() {
  const router = useRouter();
  const pathname = usePathname();
  const shownOn = React.useRef(pathname);
  React.useEffect(() => {
    if (shownOn.current === pathname) return;
    shownOn.current = pathname;
    router.refresh();
  }, [pathname, router]);
}

export function MfaRequiredBanner() {
  useLayoutFollowsPage();
  const warmRoute = useWarmRoute();
  const warm = () => warmRoute(ENROLL_PAGE);
  return (
    <div
      role="status"
      className="border-warning/30 bg-warning-wash text-foreground flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-2.5 text-[13.5px] sm:px-8"
    >
      <ShieldAlert className="text-warning size-4 shrink-0" strokeWidth={1.8} aria-hidden />
      <p className="min-w-0 flex-1 font-medium">An authenticator is required for your account.</p>
      <Link
        href={ENROLL_PAGE}
        prefetch={false}
        onFocus={warm}
        onPointerEnter={warm}
        onPointerDown={warm}
        className="bg-primary text-primary-foreground hover:bg-primary/90 inline-flex min-h-11 shrink-0 items-center rounded-md px-3 text-[12.5px] font-medium transition-colors sm:min-h-7 sm:px-2.5 [@media(pointer:coarse)]:min-h-11"
      >
        Enroll now
      </Link>
    </div>
  );
}
