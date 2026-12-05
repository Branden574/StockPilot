/**
 * What a screen says when a request got no answer (B107): the browser's or
 * Next's own words ("Failed to fetch", "Load failed", "Server Action ... was
 * not found on the server") are never shown.
 *
 * A Server Action answers every refusal with a result, so any rejection of
 * the call itself (outside Next's control flow) is "no answer". A fetch()
 * that got no answer rejects with a TypeError; an error a screen throws on
 * purpose after reading an answer is not one (isNoAnswer).
 */
export const SERVER_UNREACHABLE_COPY =
  "We couldn't reach the server. Check your connection and try again.";

/** Print label: the label image could not be made (B107). */
export const LABEL_NOT_MADE_COPY = 'The label could not be made. Try again.';

/** True for a fetch() that got no answer: the browser rejects it with a TypeError. */
export function isNoAnswer(error: unknown): boolean {
  return error instanceof TypeError;
}
