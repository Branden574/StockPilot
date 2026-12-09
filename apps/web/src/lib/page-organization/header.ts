/**
 * The organization a dashboard page was drawn for, as the page tells the
 * server on its own requests.
 *
 * WHY. The active organization is one value per account
 * (user_profiles.default_organization_id), shared by every tab, window and
 * device. A page drawn for one organization stays on screen when the same
 * account switches to another one somewhere else, and its next request is
 * answered for the organization that is active at that moment: an action
 * that looks up something from the page is refused as "not found", and one
 * that creates something is carried out in the organization the page is not
 * showing.
 *
 * So the page names the organization it was drawn for
 * (lib/page-organization/client.ts adds this header to its Server Action
 * calls and to its calls to the app's own /api routes, and the parameter
 * below to its links and windows to them), and the server
 * compares it with the organization the request resolves to, before anything
 * else runs (lib/auth/page-organization.ts for pages' actions,
 * lib/auth/api-context.ts for the API).
 *
 * A CONSISTENCY CHECK, NEVER AN AUTHORITY. The server never chooses, switches
 * or widens the organization from this header. It only compares it with the
 * organization it resolved from the caller's own membership, so the one thing
 * a caller can do by sending another value is have their own request refused.
 * A request WITHOUT the header (the phone app, a public page, a scheduled
 * job, the customer portal, a tab opened before this shipped) is answered
 * exactly as it was before.
 *
 * No imports: the browser module and the server checks both read this file.
 */

/** The request header. Lower case, as Headers reports names. */
export const PAGE_ORGANIZATION_HEADER = 'x-stockpilot-page-organization';

/**
 * The same value, as a query parameter, on a link or a window the page opens
 * to the app's own /api routes (a report file, an export, a print page). The
 * browser loads those itself, so they carry no header; the page writes the
 * parameter on them instead (lib/page-organization/client.ts), and
 * withApiContext compares it exactly as it compares the header. Like the
 * header, it is only ever compared: it never chooses an organization, and a
 * link without it is answered as before.
 */
export const PAGE_ORGANIZATION_PARAM = 'page_organization';

/**
 * The one line the server logs when it refuses a request from a page drawn
 * for another organization: an action or a page's call
 * (lib/auth/page-organization.ts) and an /api call, a download included
 * (lib/auth/api-context.ts, which adds the method and the path). Counting
 * this line counts every refusal.
 */
export const PAGE_ORGANIZATION_REFUSED_LOG =
  '[page-organization] refused a request from a page drawn for another organization';

/** `details.reason` of the refusal: the word the order screens already read. */
export const PAGE_ORGANIZATION_CHANGED_REASON = 'organization_changed';

/**
 * What the person reads when a request from a page drawn for another
 * organization is refused: the one sentence for it, on a save, a read and an
 * export alike. It says what happened and the two ways on from here: switch
 * back in the other tab (what was typed here is kept, and the next press goes
 * through), or reload (the page is then drawn for the organization that is
 * active now). True in both halves: the refusal comes before anything is
 * read or written.
 *
 * The order screens do not show it: they word a refusal by its reason and
 * keep their own sentence for this one (core ORDER_ORGANIZATION_CHANGED_COPY,
 * "... so it wasn't sent ...").
 */
export const PAGE_ORGANIZATION_CHANGED_COPY =
  'You switched to another organization in another tab or window, so nothing was changed. Switch back, or reload the page.';

/**
 * The organization the header names, trimmed and lower-cased (a uuid compares
 * without case), or null when the request names none: no header, or an empty
 * one.
 */
export function pageOrganizationNamed(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const named = value.trim().toLowerCase();
  return named === '' ? null : named;
}

/**
 * True when the request names an organization and it is not the one the
 * request resolved to.
 *
 * Absent is never a difference. Anything else that is not exactly the
 * resolved organization is one: another organization of the caller's, an
 * organization the caller does not belong to, or a value that is not an id at
 * all. All of them get the same answer, which says nothing about any
 * organization but the caller's own.
 */
export function pageOrganizationDiffers(
  headerValue: string | null | undefined,
  resolvedOrganizationId: string,
): boolean {
  const named = pageOrganizationNamed(headerValue);
  if (named === null) return false;
  return named !== resolvedOrganizationId.trim().toLowerCase();
}
