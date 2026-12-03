import { describe, expect, it } from 'vitest';

import {
  PARKED_NOT_A_MEMBER,
  PARKED_SENT_NOT_CONFIRMED,
  PARKED_SERVER_REFUSED,
  removedWorkspaceSentence,
  sendHistory,
} from './parked-access-words';

/**
 * The parked words claim only what the row records (docket B170 N7). "Nothing
 * was changed" only when every send was answered with a refusal; any send
 * that went out without one, or a row that does not record enough to tell,
 * is "sent but not confirmed".
 */
describe('sendHistory: what a row records about its sends', () => {
  it.each([
    ['recorded, never sent', { attempts: 0, sendsOpen: 0, sendsRefused: 0 }, 'never-sent'],
    [
      'recorded, sent and held back before it left the device (its attempt taken off)',
      { attempts: 0, lastAttemptAt: 5, sendsOpen: 0, sendsRefused: 0 },
      'never-sent',
    ],
    [
      'recorded at 0 and 0, then sent by an older build after a rollback (attempts only)',
      { attempts: 1, lastAttemptAt: 5, sendsOpen: 0, sendsRefused: 0 },
      'not-confirmed',
    ],
    [
      'recorded at 0 and 0 with an attempt and no send time',
      { attempts: 2, lastAttemptAt: null, sendsOpen: 0, sendsRefused: 0 },
      'not-confirmed',
    ],
    [
      'recorded, every send refused (a 4xx answer)',
      { attempts: 2, lastAttemptAt: 5, sendsOpen: 0, sendsRefused: 2 },
      'refused',
    ],
    [
      'recorded, no answer, a timeout or a 5xx',
      { attempts: 1, lastAttemptAt: 5, sendsOpen: 1, sendsRefused: 0 },
      'not-confirmed',
    ],
    [
      'recorded, refused once and unanswered once, in either order',
      { attempts: 2, lastAttemptAt: 5, sendsOpen: 1, sendsRefused: 1 },
      'not-confirmed',
    ],
    [
      'recorded, a count sent and cut off (attempts not bumped at the send)',
      { attempts: 0, lastAttemptAt: 5, sendsOpen: 1, sendsRefused: 0 },
      'not-confirmed',
    ],
    [
      'recorded at 0 and 0, no attempt, marked in flight by an older build after a rollback',
      { attempts: 0, lastAttemptAt: 5, sendsOpen: 0, sendsRefused: 0, status: 'sending' },
      'not-confirmed',
    ],
    [
      'recorded, refused once, then marked in flight by an older build',
      { attempts: 1, lastAttemptAt: 5, sendsOpen: 0, sendsRefused: 1, status: 'sending' },
      'not-confirmed',
    ],
    [
      'recorded at 0 and 0, no attempt, back in the queue (not in flight)',
      { attempts: 0, lastAttemptAt: 5, sendsOpen: 0, sendsRefused: 0, status: 'pending' },
      'never-sent',
    ],
    [
      'not recorded, marked in flight with nothing else',
      { attempts: 0, lastAttemptAt: null, status: 'sending' },
      'not-confirmed',
    ],
    ['not recorded, nothing shows a send', { attempts: 0, lastAttemptAt: null }, 'never-sent'],
    ['not recorded, attempts', { attempts: 2, lastAttemptAt: 5 }, 'not-confirmed'],
    [
      'not recorded, a send time and no attempt',
      { attempts: 0, lastAttemptAt: 5 },
      'not-confirmed',
    ],
    [
      'half recorded is not recorded',
      { attempts: 1, sendsOpen: 0, sendsRefused: null },
      'not-confirmed',
    ],
  ] as const)('%s', (_name, row, expected) => {
    expect(sendHistory(row)).toBe(expected);
  });
});

describe('removedWorkspaceSentence: the true sentence per row', () => {
  const REFUSED = { attempts: 1, lastAttemptAt: 5, sendsOpen: 0, sendsRefused: 1 };
  const UNANSWERED = { attempts: 1, lastAttemptAt: 5, sendsOpen: 1, sendsRefused: 0 };
  const LEGACY_SENT = { attempts: 3, lastAttemptAt: 5 };
  const NEVER = { attempts: 0, lastAttemptAt: null, sendsOpen: 0, sendsRefused: 0 };

  it('a recorded refusal says nothing was changed, whatever is known of the account', () => {
    expect(removedWorkspaceSentence(REFUSED, true)).toBe(PARKED_SERVER_REFUSED);
    expect(removedWorkspaceSentence(REFUSED, false)).toBe(PARKED_SERVER_REFUSED);
  });

  it('a send with no refusal answer, or a row that cannot tell, is sent but not confirmed', () => {
    const ROLLED_BACK = { attempts: 1, lastAttemptAt: 5, sendsOpen: 0, sendsRefused: 0 };
    for (const row of [UNANSWERED, LEGACY_SENT, ROLLED_BACK]) {
      expect(removedWorkspaceSentence(row, true)).toBe(PARKED_SENT_NOT_CONFIRMED);
      expect(removedWorkspaceSentence(row, false)).toBe(PARKED_SENT_NOT_CONFIRMED);
    }
  });

  it('a change never sent says so once the account is known live, and waits until then', () => {
    expect(removedWorkspaceSentence(NEVER, true)).toBe(PARKED_NOT_A_MEMBER);
    expect(removedWorkspaceSentence(NEVER, false)).toBeNull();
  });

  it('the words, as drafted for the owner', () => {
    expect(PARKED_SERVER_REFUSED).toBe('The server refused this change. Nothing was changed.');
    expect(PARKED_SENT_NOT_CONFIRMED).toBe(
      'This change was sent but not confirmed. Check the item before entering it again.',
    );
  });
});
