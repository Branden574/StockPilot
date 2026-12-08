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

describe('assigneeRefusalSentence', () => {
  // No new sentence is approved yet: every reason reads the existing general
  // one, so a refused person is never described differently from a stranger.
  it.each(ASSIGNEE_REFUSAL_REASONS)('%s reads the existing general sentence', (reason) => {
    expect(assigneeRefusalSentence(reason)).toBe(GENERAL);
  });
});

describe('assigneeRefusalError', () => {
  it('is a validation_error carrying the reason, with the general sentence', () => {
    const e = assigneeRefusalError({ message: 'invalid_assignee', hint: 'view_only' });
    expect(e.code).toBe('validation_error');
    expect(e.message).toBe(GENERAL);
    expect(e.details).toEqual({ reason: 'assignee_view_only' });
  });
});
