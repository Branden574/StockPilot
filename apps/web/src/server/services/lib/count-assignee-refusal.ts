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
 * The sentence per reason. Only the general sentence is approved so far, so
 * every reason reads it: nobody is told more about another person than the
 * app already said. A per-reason sentence is one line here once the owner
 * approves it (WORDING-APPROVALS-2026-12-07, item 19).
 */
const SENTENCES: Record<AssigneeRefusalReason, string> = {
  not_member: ASSIGNEE_REFUSED_GENERAL_COPY,
  act_as: ASSIGNEE_REFUSED_GENERAL_COPY,
  disabled: ASSIGNEE_REFUSED_GENERAL_COPY,
  view_only: ASSIGNEE_REFUSED_GENERAL_COPY,
  no_stock_adjust: ASSIGNEE_REFUSED_GENERAL_COPY,
  needs_manager: ASSIGNEE_REFUSED_GENERAL_COPY,
  no_warehouse_access: ASSIGNEE_REFUSED_GENERAL_COPY,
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
