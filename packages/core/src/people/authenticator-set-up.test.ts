import { describe, expect, it } from 'vitest';

import {
  AUTHENTICATOR_SET_UP_ASKED,
  AUTHENTICATOR_SET_UP_EMPTY,
  AUTHENTICATOR_SET_UP_FAILED_PHONE,
  AUTHENTICATOR_SET_UP_FAILED_WEB,
  AUTHENTICATOR_SET_UP_HEADING,
  AUTHENTICATOR_SET_UP_LEAD,
  AUTHENTICATOR_SET_UP_NOT_ASKED,
  canSeeAuthenticatorSetUp,
  readAuthenticatorSetUpRows,
} from './authenticator-set-up';

const ROW = {
  member_id: '11111111-1111-4111-8111-111111111111',
  user_id: '22222222-2222-4222-8222-222222222222',
  role: 'staff',
  accepted_at: '2026-11-20T10:15:00+00:00',
  asked: false,
};

// Re-pinned by feat/admins-list-members-without-authenticator (the failed sentence is now one for the web and one for the phone, each saying how to try again)
describe('the words', () => {
  it('are the ones the web and the phone show (the failed sentence has one for each, since each surface retries its own way)', () => {
    expect([
      AUTHENTICATOR_SET_UP_HEADING,
      AUTHENTICATOR_SET_UP_LEAD,
      AUTHENTICATOR_SET_UP_ASKED,
      AUTHENTICATOR_SET_UP_NOT_ASKED,
      AUTHENTICATOR_SET_UP_EMPTY,
      AUTHENTICATOR_SET_UP_FAILED_WEB,
      AUTHENTICATOR_SET_UP_FAILED_PHONE,
    ]).toEqual([
      'Authenticator set-up',
      'These members have not set up an authenticator.',
      'Needed by your setting',
      'Not needed by your setting',
      'Every member has set up an authenticator.',
      'Could not load this list. Reload the page to try again.',
      'Could not load this list. Pull down to try again.',
    ]);
  });
});

describe('readAuthenticatorSetUpRows', () => {
  it('reads well-formed rows in order', () => {
    const second = { ...ROW, member_id: '33333333-3333-4333-8333-333333333333', role: 'owner', asked: true, accepted_at: null };
    expect(readAuthenticatorSetUpRows([ROW, second])).toEqual([
      { memberId: ROW.member_id, userId: ROW.user_id, role: 'staff', acceptedAt: ROW.accepted_at, asked: false },
      { memberId: second.member_id, userId: ROW.user_id, role: 'owner', acceptedAt: null, asked: true },
    ]);
  });

  it('an empty or missing answer is an empty list', () => {
    expect(readAuthenticatorSetUpRows([])).toEqual([]);
    expect(readAuthenticatorSetUpRows(null)).toEqual([]);
    expect(readAuthenticatorSetUpRows(undefined)).toEqual([]);
  });

  it.each([
    ['an object', { rows: [] }],
    ['a string', 'x'],
    ['a row that is not an object', [null]],
    ['no member id', [{ ...ROW, member_id: '' }]],
    ['no account id', [{ ...ROW, user_id: undefined }]],
    ['an unknown role', [{ ...ROW, role: 'writer' }]],
    ['asked that is not a boolean', [{ ...ROW, asked: 1 }]],
    ['an acceptance time that is not text', [{ ...ROW, accepted_at: 5 }]],
    ['one bad row among good ones', [ROW, { ...ROW, role: 'root' }]],
  ])('%s is not a list (null: the whole read failed)', (_n, data) => {
    expect(readAuthenticatorSetUpRows(data)).toBeNull();
  });
});

describe('canSeeAuthenticatorSetUp', () => {
  it('an owner or admin holding Invite members sees it', () => {
    expect(canSeeAuthenticatorSetUp('owner', undefined)).toBe(true);
    expect(canSeeAuthenticatorSetUp('admin', undefined)).toBe(true);
    expect(canSeeAuthenticatorSetUp('admin', new Set(['members:invite']))).toBe(true);
  });

  it('an admin whose saved set lacks Invite members does not, nor does anyone below admin, nor an unknown role', () => {
    expect(canSeeAuthenticatorSetUp('admin', new Set(['members:read']))).toBe(false);
    expect(canSeeAuthenticatorSetUp('admin', new Set())).toBe(false);
    expect(canSeeAuthenticatorSetUp('manager', new Set(['members:invite']))).toBe(false);
    expect(canSeeAuthenticatorSetUp('staff', undefined)).toBe(false);
    expect(canSeeAuthenticatorSetUp('viewer', undefined)).toBe(false);
    expect(canSeeAuthenticatorSetUp(null, new Set(['members:invite']))).toBe(false);
    expect(canSeeAuthenticatorSetUp(null, undefined)).toBe(false);
  });
});
