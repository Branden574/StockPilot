/**
 * The browser's half of the page organization check (see ./header.ts for why
 * it exists and what the server does with it).
 *
 * The dashboard layout tells this module which organization it was drawn for
 * (components/dashboard/page-organization.tsx). From then on every Server
 * Action call and every call to the app's own /api routes that leaves this
 * tab carries that organization in a header, without any call site passing
 * it: the module wraps `window.fetch` once.
 *
 * WHY fetch. Next's client sends a Server Action as `fetch(url, { method:
 * 'POST', headers: { 'next-action': id, ... } })`, looked up on the global
 * object at the moment of the call
 * (next/dist/client/components/segment-cache/fetch.js, used by
 * router-reducer/reducers/server-action-reducer.js), and the app's own code
 * calls `fetch('/api/...')` the same way. So one wrapper sees both. It lives
 * in this module's memory, not in the router's state, so client navigation,
 * prefetching and the router cache neither carry nor lose it.
 *
 * WHAT IT TOUCHES, AND WHAT IT NEVER DOES.
 *   - Only a request to this page's own origin that is a Server Action call
 *     (it has Next's `next-action` header) or whose path is under /api/.
 *     Another origin (the database, file storage, a map tile), a page read
 *     (navigation, prefetch, refresh), a script, an image and the telemetry
 *     path leave exactly as the caller sent them: same arguments, untouched.
 *   - It adds one request header and nothing else. The answer, a stream
 *     included, is handed back as it is.
 *   - If it cannot read a call (an address or a header it cannot parse), the
 *     call leaves as the caller sent it. It never throws and never drops a
 *     request.
 *   - With no organization set (any page outside the dashboard, and this tab
 *     before the layout has drawn) it adds nothing.
 *
 * NOT COVERED, because they do not go through fetch: a link or a form the
 * browser itself loads (a download, a print page), XMLHttpRequest (used only
 * for uploads to a presigned address on another origin,
 * lib/upload-with-progress.ts) and navigator.sendBeacon (not used). The server
 * answers a request without the header exactly as before.
 * client-entry-points.guard.test.ts fails when dashboard code starts to use
 * one of those for the app's own routes.
 */

import { PAGE_ORGANIZATION_HEADER } from './header';

/**
 * Next's header on a Server Action call (its app-router-headers ACTION_HEADER;
 * client.test.ts holds them equal). After a Next upgrade, see the checklist at
 * the top of lib/auth/page-organization.ts.
 */
export const SERVER_ACTION_HEADER = 'next-action';

/** What the wrapper needs of `window`: so a test can hand it a stand-in. */
export interface FetchHost {
  fetch: typeof fetch;
  location: { origin: string; href: string };
}

/** The organization this tab's dashboard was last drawn for, or null. */
let pageOrganization: string | null = null;

/** Marks the wrapper, so installing again over it does nothing. */
const WRAPPED = Symbol.for('stockpilot.page-organization.fetch');

export function currentPageOrganization(): string | null {
  return pageOrganization;
}

/** The dashboard layout was drawn for this organization. */
export function setPageOrganization(organizationId: string): void {
  pageOrganization = organizationId;
}

/**
 * The layout drawn for this organization went away. Clears only its own
 * value: when the layout is drawn again for another organization, the new one
 * is set before or after the old one is cleaned up, and must stay.
 */
export function clearPageOrganization(organizationId: string): void {
  if (pageOrganization === organizationId) pageOrganization = null;
}

/**
 * For the organization switcher only. The call that switches organization is
 * the one call that is not made FOR the organization on screen, so it names
 * none: a tab left on another organization can still switch. Until the
 * returned function is called this tab names no organization (as before this
 * check existed).
 *
 * Call the returned function when the switch call has settled, whatever its
 * answer. The tab then names the organization it was DRAWN for again, also
 * after a switch that succeeded: the page on screen is still that
 * organization's until the layout is drawn again for the new one
 * (components/dashboard/page-organization.tsx then names it), and anything
 * pressed on the old page in between is refused instead of being carried out
 * in the organization the page is not showing. A layout drawn meanwhile wins.
 */
export function pausePageOrganization(): () => void {
  const before = pageOrganization;
  pageOrganization = null;
  return () => {
    if (pageOrganization === null) pageOrganization = before;
  };
}

function isRequest(input: unknown): input is Request {
  return typeof Request !== 'undefined' && input instanceof Request;
}

/**
 * The same call with the header added, or null when the call is not one of
 * ours (or cannot be read): the caller then sends it untouched.
 */
function withPageOrganization(
  host: FetchHost,
  organizationId: string,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
): RequestInit | null {
  try {
    const address = isRequest(input)
      ? input.url
      : input instanceof URL
        ? input.href
        : String(input);
    const url = new URL(address, host.location.href);
    if (url.origin !== host.location.origin) return null;
    // A copy: the caller's own headers object, or Request, is never changed.
    // `init.headers` replaces a Request's headers when both are given, as
    // fetch itself reads them.
    const headers = new Headers(init?.headers ?? (isRequest(input) ? input.headers : undefined));
    const ours = headers.has(SERVER_ACTION_HEADER) || url.pathname.startsWith('/api/');
    if (!ours) return null;
    headers.set(PAGE_ORGANIZATION_HEADER, organizationId);
    return { ...init, headers };
  } catch {
    return null;
  }
}

/**
 * Wrap `host.fetch` (the window's) once. Safe to call on every mount and from
 * the server render of a client component, where there is no window.
 */
export function installPageOrganizationFetch(
  host: FetchHost | undefined = typeof window === 'undefined' ? undefined : window,
): void {
  if (!host || typeof host.fetch !== 'function') return;
  const current = host.fetch as typeof fetch & { [WRAPPED]?: true };
  if (current[WRAPPED]) return;

  const wrapped = function pageOrganizationFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const organizationId = pageOrganization;
    const named =
      organizationId === null ? null : withPageOrganization(host, organizationId, input, init);
    // `this` is the window: its fetch refuses any other.
    return named === null ? current.call(host, input, init) : current.call(host, input, named);
  } as typeof fetch & { [WRAPPED]?: true };
  wrapped[WRAPPED] = true;
  host.fetch = wrapped;
}
