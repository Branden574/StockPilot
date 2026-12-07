import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({
  prefetch: vi.fn(),
  refresh: vi.fn(),
  pathname: '/dashboard/settings/security',
}));

vi.mock('next/navigation', () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ prefetch: nav.prefetch, refresh: nav.refresh }),
}));
// A plain anchor that records the prefetch it was given (data-prefetch).
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    prefetch,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    prefetch?: boolean | null;
  }) => (
    <a href={href} data-prefetch={String(prefetch)} {...rest}>
      {children}
    </a>
  ),
}));

import { MfaRequiredBanner } from './mfa-required-banner';

const ENROLL = '/dashboard/settings/security?enroll=1';

/** A spy's calls with every non-string reduced to its type, safe to print. */
const callsOf = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.map((args) => args.map((a) => (typeof a === 'string' ? a : `<${typeof a}>`)));

beforeEach(() => {
  nav.prefetch.mockReset();
  nav.refresh.mockReset();
  nav.pathname = '/dashboard/settings/security';
});

/**
 * The MFA banner sits above the pages open to a member who must set up an
 * authenticator (W-SH-06a). B158 (f): its words are the authenticator wording
 * ("An authenticator is required for your account."), its one action is
 * unchanged, and it follows the live policy: the dashboard layout draws it and
 * a link inside the dashboard does not draw the layout again, so a banner
 * shown before the policy was turned off stayed until a full page load.
 */
describe('MfaRequiredBanner', () => {
  it('says an authenticator is required, and offers enrolment', () => {
    render(<MfaRequiredBanner />);
    expect(screen.getByRole('status')).toHaveTextContent(
      /^An authenticator is required for your account\.\s*Enroll now$/,
    );
    expect(screen.getByRole('link', { name: 'Enroll now' })).toHaveAttribute('href', ENROLL);
  });

  it('asks for the layout again when the page changes, so it goes once nothing is owed', () => {
    const view = render(<MfaRequiredBanner />);
    // Drawn with the page: nothing to ask yet.
    expect(nav.refresh).not.toHaveBeenCalled();
    // A link to another page: the layout (and so this banner) is drawn again
    // from the policy as it is now.
    nav.pathname = '/dashboard/purchase-orders';
    view.rerender(<MfaRequiredBanner />);
    expect(nav.refresh).toHaveBeenCalledTimes(1);
    // The same page drawn again asks nothing more.
    view.rerender(<MfaRequiredBanner />);
    expect(nav.refresh).toHaveBeenCalledTimes(1);
  });

  // PLAN 0.6, no eager prefetch: a default <Link> prefetched the security page
  // on every page view while the banner showed. Mutation caught: prefetch
  // dropped back to the default.
  it('never prefetches the security page on sight', () => {
    render(<MfaRequiredBanner />);
    expect(screen.getByRole('link', { name: 'Enroll now' })).toHaveAttribute(
      'data-prefetch',
      'false',
    );
    expect(callsOf(nav.prefetch)).toEqual([]);
  });

  // Mutation caught: the link left with no warm-up (the click then waits for
  // the whole page), or a handler that hands the warm-up the event.
  it.each([
    ['hover', (el: Element) => fireEvent.pointerEnter(el)],
    ['keyboard focus', (el: Element) => fireEvent.focus(el)],
    ['pointer-down', (el: Element) => fireEvent.pointerDown(el)],
  ])('%s on Enroll now warms the security page', (_label, approach) => {
    render(<MfaRequiredBanner />);
    approach(screen.getByRole('link', { name: 'Enroll now' }));
    expect(callsOf(nav.prefetch)).toEqual([[ENROLL]]);
  });
});
