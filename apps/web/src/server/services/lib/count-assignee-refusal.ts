import { ServiceError } from '../context';

/**
 * Why the database refused a cycle count's assignee (migration 0524).
 * assign_cycle_count and force_reassign_cycle_count raise P0001
 * `invalid_assignee` with one of these as the error's HINT.
 */
export const ASSIGNEE_REFUSAL_REASONS = [
  'not_member',
  'act_as',
  'disabled',
  'view_only',
  'no_stock_adjust',
  'needs_manager',
  'no_warehouse_access',
] as const;

export type AssigneeRefusalReason = (typeof ASSIGNEE_REFUSAL_REASONS)[number];

/**
 * The sentence the app has always shown for a refused assignee
 * (cycle-counts.ts assign and forceReassign, exception-recount.ts,
 * count-start-preflight.ts).
 */
export const ASSIGNEE_REFUSED_GENERAL_COPY = 'That user is not an active member of this organization.';

/**
 * The sentence per reason, as the owner approved them on 2026-12-07
 * (WORDING-APPROVALS-2026-12-07, item 19). not_member keeps the general
 * sentence. Only a manager can assign a count, so these reach managers.
 */
const SENTENCES: Record<AssigneeRefusalReason, string> = {
  not_member: ASSIGNEE_REFUSED_GENERAL_COPY,
  act_as: "That is a StockPilot support session, not someone on your team, so it can't be assigned a count.",
  disabled: "That account is disabled, so it can't be assigned a count.",
  view_only: "That member is view-only, so they can't count. Choose someone else, or ask an admin to change their role.",
  no_stock_adjust:
    "That member doesn't have the Adjust on-hand permission, so they can't count. Choose someone else, or ask an admin to turn it on.",
  needs_manager: 'This count includes items with no warehouse, which only a manager can count. Choose a manager.',
  no_warehouse_access:
    "That member doesn't work in every warehouse this count includes, so they can't count all of it. Choose someone else, or ask an admin to give them the warehouse.",
};

/**
 * The reason in a refusal's HINT. A missing or unknown hint (a database
 * before 0524, or a reason this build does not know) reads as not_member.
 */
export function assigneeRefusalReason(
  error: { message?: string | null; hint?: string | null } | null | undefined,
): AssigneeRefusalReason {
  const hint = (error?.hint ?? '').trim();
  return (ASSIGNEE_REFUSAL_REASONS as readonly string[]).includes(hint)
    ? (hint as AssigneeRefusalReason)
    : 'not_member';
}

export function assigneeRefusalSentence(reason: AssigneeRefusalReason): string {
  return SENTENCES[reason];
}

/** The ServiceError for a refused assignee, from the RPC's error. */
export function assigneeRefusalError(
  error: { message?: string | null; hint?: string | null } | null | undefined,
): ServiceError {
  const reason = assigneeRefusalReason(error);
  return new ServiceError('validation_error', assigneeRefusalSentence(reason), {
    reason: `assignee_${reason}`,
  });
}
