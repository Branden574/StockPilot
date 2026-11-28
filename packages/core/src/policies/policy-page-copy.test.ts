import { describe, expect, it } from 'vitest';

import {
  POLICY_PAGE_COPY,
  policyAgreedVersionNote,
  policyBodyCounter,
  policyConfirmLine,
  policyCorrectedOnLine,
  policyPublishedLine,
  policyPublishedNoticeLine,
  policyPublishOutcomeLine,
  policyPublishWho,
  policyRemindedNowLine,
  policyRemindOutcomeLine,
  policyTitleCounter,
  policyYouAcknowledgedVersion,
} from './policy-page-copy';

function everyWord(): string[] {
  const out: string[] = [...Object.values(POLICY_PAGE_COPY)];
  for (const change of ['new_version', 'correction'] as const) {
    for (const n of [0, 1, 2, 1234]) {
      out.push(policyPublishWho({ change, members: n, invited: n, acknowledged: n }));
    }
    out.push(policyPublishWho({ change, members: 'unknown', invited: 'unknown', acknowledged: 'unknown' }));
  }
  out.push(
    policyConfirmLine('T', 2),
    policyPublishedLine(1, 'd'),
    policyAgreedVersionNote(1),
    policyCorrectedOnLine('d'),
    policyYouAcknowledgedVersion(3),
    policyBodyCounter(1, 1),
    policyTitleCounter(1),
    policyPublishedNoticeLine(1, 2),
    policyPublishedNoticeLine(0, 0),
    policyRemindedNowLine(1, 1),
  );
  for (const n of [0, 1, 3]) {
    out.push(
      policyPublishOutcomeLine({ asked: 3, sent: 3 - n, failed: n, pending: 0 }),
      policyPublishOutcomeLine({ asked: 3, sent: 0, failed: 0, pending: n }),
      policyRemindOutcomeLine({ recipients: 3, sent: 3 - n, failed: n, pending: 0 }),
      policyRemindOutcomeLine({ recipients: 3, sent: 0, failed: n, pending: n }),
    );
  }
  return out;
}

describe('the page words', () => {
  it('have no exclamation mark, no emoji, and never "book"', () => {
    for (const w of everyWord()) {
      expect(w, w).not.toMatch(/!/);
      expect(w, w).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(w, w).not.toMatch(/\bbooks?\b/i);
      expect(w.length, w).toBeGreaterThan(0);
    }
  });

  it('never say a notice was sent without the count the caller knows', () => {
    expect(policyPublishedNoticeLine(3, 4)).toBe('Published. 3 of 4 members were sent a notice.');
    expect(policyPublishedNoticeLine(1, 1)).toBe('Published. 1 of 1 member was sent a notice.');
    expect(policyPublishedNoticeLine(0, 0)).toBe('Published.');
    expect(policyRemindedNowLine(0, 2)).toBe('0 of 2 members were sent a reminder.');
  });

  // Review 8-web S2: the answer after a publish or Remind now is truthful in
  // every case: everything sent, some still being sent after the answer, some
  // that could not be sent.
  it('say what happened to the notices of a publish', () => {
    expect(policyPublishOutcomeLine({ asked: 4, sent: 4, failed: 0, pending: 0 })).toBe(
      'Published. 4 of 4 members were sent a notice.',
    );
    expect(policyPublishOutcomeLine({ asked: 0, sent: 0, failed: 0, pending: 0 })).toBe('Published.');
    expect(policyPublishOutcomeLine({ asked: 300, sent: 64, failed: 0, pending: 236 })).toBe(
      'Published. Notices are still being sent.',
    );
    expect(policyPublishOutcomeLine({ asked: 300, sent: 298, failed: 2, pending: 0 })).toBe(
      'Published. Some notices could not be sent. Anyone who has not read the policy is reminded from the third day.',
    );
    expect(policyPublishOutcomeLine({ asked: 300, sent: 60, failed: 4, pending: 236 })).toBe(
      'Published. Notices are still being sent. Some notices could not be sent. Anyone who has not read the policy is reminded from the third day.',
    );
  });

  it('say what happened to the reminders of Remind now', () => {
    expect(policyRemindOutcomeLine({ recipients: 2, sent: 2, failed: 0, pending: 0 })).toBe(
      '2 of 2 members were sent a reminder.',
    );
    expect(policyRemindOutcomeLine({ recipients: 40, sent: 8, failed: 0, pending: 32 })).toBe(
      'Reminders are still being sent.',
    );
    expect(policyRemindOutcomeLine({ recipients: 5, sent: 3, failed: 2, pending: 0 })).toBe(
      '3 of 5 members were sent a reminder. Some reminders could not be sent.',
    );
    expect(policyRemindOutcomeLine({ recipients: 40, sent: 6, failed: 2, pending: 32 })).toBe(
      'Reminders are still being sent. Some reminders could not be sent.',
    );
  });

  it('a write whose answer never arrived says it cannot tell, never "nothing was saved"', () => {
    expect(POLICY_PAGE_COPY.answerLost).toBe(
      'The answer did not arrive, so this page cannot tell whether it was saved. Reload the page to see.',
    );
    expect(POLICY_PAGE_COPY.answerLost).not.toMatch(/Nothing was saved/);
  });

  it('say who a publish asks, before it is pressed', () => {
    expect(policyPublishWho({ change: 'new_version', members: 12, invited: 2, acknowledged: 0 })).toBe(
      'All 12 current members are asked to read it and press “I have read and agree”, and each gets a notice now. The 2 invited people are asked once they join.',
    );
    expect(policyPublishWho({ change: 'new_version', members: 1, invited: 0, acknowledged: 0 })).toBe(
      'The 1 current member is asked to read it and press “I have read and agree”, and gets a notice now.',
    );
    expect(policyPublishWho({ change: 'new_version', members: 0, invited: 1, acknowledged: 0 })).toBe(
      'No current member is asked yet. The 1 invited person is asked once they join.',
    );
    expect(policyPublishWho({ change: 'correction', members: 9, invited: 3, acknowledged: 5 })).toBe(
      'Nobody is asked to acknowledge it again. The 5 members who have acknowledged it each get one notice that it was corrected.',
    );
    expect(policyPublishWho({ change: 'correction', members: 9, invited: 0, acknowledged: 1 })).toBe(
      'Nobody is asked to acknowledge it again. The 1 member who has acknowledged it gets one notice that it was corrected.',
    );
    expect(policyPublishWho({ change: 'correction', members: 9, invited: 0, acknowledged: 0 })).toBe(
      'Nobody is asked to acknowledge it again.',
    );
  });

  // Review 8-web M2: a first publish whose count is not known never says that
  // nobody is asked (the publish then asks and notifies every current member).
  it('a count that is not known: every current member, and no number', () => {
    const unknownAll = policyPublishWho({
      change: 'new_version',
      members: 'unknown',
      invited: 'unknown',
      acknowledged: 'unknown',
    });
    expect(unknownAll).toBe(
      'Every current member of the organization will be asked. Each gets a notice now to read it and press “I have read and agree”. Invited people are asked once they join.',
    );
    expect(unknownAll).not.toMatch(/[0-9]/);
    expect(unknownAll).not.toMatch(/No current member/);
    expect(policyPublishWho({ change: 'new_version', members: 'unknown', invited: 2, acknowledged: 0 })).toBe(
      'Every current member of the organization will be asked. Each gets a notice now to read it and press “I have read and agree”. The 2 invited people are asked once they join.',
    );
    expect(policyPublishWho({ change: 'new_version', members: 7, invited: 'unknown', acknowledged: 'unknown' })).toBe(
      'All 7 current members are asked to read it and press “I have read and agree”, and each gets a notice now. Invited people are asked once they join.',
    );
    expect(policyPublishWho({ change: 'correction', members: 'unknown', invited: 'unknown', acknowledged: 'unknown' })).toBe(
      'Nobody is asked to acknowledge it again. Those who have acknowledged it each get one notice that it was corrected.',
    );
  });

  it('count the editor against the limits', () => {
    expect(policyBodyCounter(1204, 18)).toBe('1,204 of 30,000 characters, 18 of 600 lines.');
    expect(policyBodyCounter(Number.NaN, -1)).toBe('0 of 30,000 characters, 0 of 600 lines.');
    expect(policyTitleCounter(14)).toBe('14 of 120 characters.');
  });

  it('pin the sentences that make a claim', () => {
    expect(POLICY_PAGE_COPY.whatItRecordsMember).toBe(
      'This records that you pressed “I have read and agree” while signed in as yourself, for this version of the policy. It is kept as a record your organization can see.',
    );
    expect(POLICY_PAGE_COPY.starterBadge).toBe('A starting point, not legal advice');
    // Review 8-web S1: the method is the kind of session the server saw, never an attested device.
    expect(POLICY_PAGE_COPY.whereExplain).toBe(
      'Where says which sign-in pressed the button: the website, or the phone app. It is the kind of session the server saw, not proof of the device.',
    );
    expect(POLICY_PAGE_COPY.couldNotCheck).not.toMatch(/no polic/i);
    expect(policyConfirmLine('Acceptable use', 3)).toBe('You are confirming version 3 of “Acceptable use”.');
  });
});
