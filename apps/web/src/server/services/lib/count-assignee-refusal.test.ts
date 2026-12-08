import { describe, expect, it } from 'vitest';

import {
  ASSIGNEE_REFUSAL_REASONS,
  assigneeRefusalError,
  assigneeRefusalReason,
  assigneeRefusalSentence,
} from './count-assignee-refusal';

// The one sentence the app already shows for a refused assignee
// (cycle-counts.ts, exception-recount.ts, count-start-preflight.ts).
const GENERAL = 'That user is not an active member of this organization.';

describe('assigneeRefusalReason (the HINT migration 0524 answers with)', () => {
  it.each(ASSIGNEE_REFUSAL_REASONS)('reads %s', (reason) => {
    expect(assigneeRefusalReason({ message: 'invalid_assignee', hint: reason })).toBe(reason);
  });

  it('reads an unknown, empty or missing hint as not_member (an older database)', () => {
    expect(assigneeRefusalReason({ message: 'invalid_assignee', hint: 'something_else' })).toBe('not_member');
    expect(assigneeRefusalReason({ message: 'invalid_assignee', hint: '' })).toBe('not_member');
    expect(assigneeRefusalReason({ message: 'invalid_assignee' })).toBe('not_member');
    expect(assigneeRefusalReason(null)).toBe('not_member');
  });
});

// Approved by the owner 2026-12-07 (WORDING-APPROVALS-2026-12-07.md, item 19
// lines 212-217, "Entries 1 to 20: approved as written" at line 289).
const APPROVED = {
  not_member: GENERAL,
  act_as: "That is a StockPilot support session, not someone on your team, so it can't be assigned a count.",
  disabled: "That account is disabled, so it can't be assigned a count.",
  view_only:
    "That member is view-only, so they can't count. Choose someone else, or ask an admin to change their role.",
  no_stock_adjust:
    "That member doesn't have the Adjust on-hand permission, so they can't count. Choose someone else, or ask an admin to turn it on.",
  needs_manager:
    'This count includes items with no warehouse, which only a manager can count. Choose a manager.',
  no_warehouse_access:
    "That member doesn't work in every warehouse this count includes, so they can't count all of it. Choose someone else, or ask an admin to give them the warehouse.",
} as const;

describe('assigneeRefusalSentence', () => {
  it.each(ASSIGNEE_REFUSAL_REASONS)('%s reads its approved sentence', (reason) => {
    expect(assigneeRefusalSentence(reason)).toBe(APPROVED[reason]);
  });

  it('an unknown or missing hint reads the general sentence', () => {
    for (const hint of ['something_else', '', undefined]) {
      const reason = assigneeRefusalReason({ message: 'invalid_assignee', hint });
      expect(assigneeRefusalSentence(reason)).toBe(GENERAL);
    }
  });
});

describe('assigneeRefusalError', () => {
  it('is a validation_error carrying the reason, with its approved sentence', () => {
    const e = assigneeRefusalError({ message: 'invalid_assignee', hint: 'view_only' });
    expect(e.code).toBe('validation_error');
    expect(e.message).toBe(APPROVED.view_only);
    expect(e.details).toEqual({ reason: 'assignee_view_only' });
  });
});
