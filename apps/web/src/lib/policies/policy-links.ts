/**
 * Policy sign-off (part 8 of the security tools): the website's paths and
 * the notice types. A notice's link is a WEB path; the phone turns it into a
 * screen through its one table (apps/mobile/src/lib/web-path-rewrite.ts, the
 * /dashboard/policies rules), so the two must stay these shapes.
 */

/** The member's list. */
export const POLICY_MEMBER_PATH = '/dashboard/policies';

/** The admin's list. */
export const POLICY_ADMIN_PATH = '/dashboard/settings/policies';

/** A new policy (from blank, or ?starter=<kind>). */
export const POLICY_ADMIN_NEW_PATH = `${POLICY_ADMIN_PATH}/new`;

/** One policy as a member reads it: the link of every notice about it. */
export function policyMemberPath(policyId: string): string {
  return `${POLICY_MEMBER_PATH}/${policyId}`;
}

/** One policy as an owner or admin manages it. */
export function policyAdminPath(policyId: string): string {
  return `${POLICY_ADMIN_PATH}/${policyId}`;
}

/** The notices' `type` values (the in-app list and the push carry them). */
export const POLICY_NOTICE_TYPES = {
  published: 'policy.published',
  reminder: 'policy.reminder',
  corrected: 'policy.corrected',
} as const;

/** Said on the window after an acknowledgement, so the shell's banner reads its count again. */
export const POLICIES_CHANGED_EVENT = 'stockpilot:policies-changed';
