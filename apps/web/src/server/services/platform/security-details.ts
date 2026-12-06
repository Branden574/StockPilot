import 'server-only';

import { reportError } from '@/lib/error-reporter';

/**
 * THE CONSOLE'S SECURITY DETAILS (part 5, stage 5, release S5-R2a, tool T1):
 * what the reads share. One member's details are ./member-security.ts, one
 * organization's are ./org-security.ts; the page that shows both is the
 * organization's console page with ?tab=security, whose section
 * (components/platform/platform-security-details-section.tsx) runs one view
 * in this order, each step only after the one before it:
 *   1. the lookup (findSecurityDetailsMember / findSecurityDetailsOrganization):
 *      checkPlatformConsoleRead() first, inside the read itself, the console
 *      page's own rule (a session, the verified email on the allowlist, the
 *      session at aal2 outright, no passkey bridge); a refusal answers
 *      `refused` and nothing is read. Then the target: the organization, and
 *      for a member their accepted membership of it. An id that names
 *      nothing goes no further;
 *   2. the view is written to the platform audit trail as `viewed_org`, the
 *      word every console view of an organization uses, with the view in its
 *      free-form detail, by the section, as the organization page and the
 *      security briefing write theirs. A view that could not be written is
 *      not shown;
 *   3. the blocks (readMemberSecurityBlocks / readOrganizationSecurityBlocks):
 *      checkPlatformConsoleRead() again, inside the read, then the blocks
 *      with the service client, side by side. Each block answers on its own:
 *      one that fails is `failed` (reported once) and the others still show.
 *
 * The reads here write nothing and never throw.
 */

/** One block of a view: its rows, newest first, and whether the cap cut it. */
export type SecurityDetailsBlock<T> =
  { state: 'ok'; rows: T[]; capped: boolean } | { state: 'failed' };

/** How a view of security details ended before its blocks, when it did. */
export type SecurityDetailsStop =
  /** The console's rule said no: nothing was read or written. */
  | { state: 'refused' }
  /** The organization, or the member in it, is not there: nothing was written. */
  | { state: 'not_found' }
  /** The organization or the member could not be checked: nothing was written. */
  | { state: 'failed' }
  /** The view could not be written to the audit trail, so it is not shown. */
  | { state: 'not_recorded'; name: string };

/** Report one block that could not be read, once, by its name and error code only. */
export function reportBlockFailure(view: string, block: string, error: unknown): void {
  const code =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : null;
  void reportError(
    new Error(`security details: ${view} ${block} could not be read (${code ?? 'no code'})`),
    {
      tag: 'platform.security-details',
      level: 'warning',
      extra: { view, block, code },
    },
  );
}

/** A string, or null for anything else (an empty string too). */
export function textOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

/** The ISO instant `days` days before `now`. */
export function daysBefore(now: number, days: number): string {
  return new Date(now - days * 24 * 60 * 60 * 1000).toISOString();
}

/** A query answer that is a list, or null when it is an error or not a list. */
export function rowsOf(
  answer: { data: unknown; error: unknown } | null | undefined,
): Array<Record<string, unknown>> | null {
  if (!answer || answer.error || !Array.isArray(answer.data)) return null;
  return answer.data as Array<Record<string, unknown>>;
}
