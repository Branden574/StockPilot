import { describe, expect, it, vi } from 'vitest';

import {
  parsePolicyText,
  POLICY_MEMBER_COPY,
  POLICY_PAGE_COPY,
  POLICY_PHONE_COPY,
  policyCannotShowEveryCharacter,
} from '@stockpilot/core';

import { HASH, listEntry, ORG, POL, POL2, policyAnswer, VER } from './__fixtures__/policy-fixtures';
import { parsePolicyList, parsePolicyRead, type MobilePolicyText } from './policies-api';
import {
  acknowledgeBody,
  acknowledgeOutcomeWords,
  networkSaysOffline,
  policyAgreeOffer,
  policyConfirmWords,
  policyDayLabel,
  policyListItems,
  policyMetaLine,
  policyNotes,
  policyPromptFootGap,
  policyPromptFor,
  policyPromptShownOn,
  policyRowBadges,
  policyRowState,
  policyScreenPath,
  policyTextItems,
  readFailureWords,
} from './policy-view';

// policies-api.ts imports ./api (expo-constants, AsyncStorage, Supabase) and
// ./outbox-scope at module load; only its pure parsers are used here.
vi.mock('./api', () => ({ api: vi.fn(), ApiError: class extends Error {} }));
vi.mock('./outbox-scope', () => ({ OutboxSessionChangedError: class extends Error {} }));

function policy(over: Record<string, unknown> = {}): MobilePolicyText {
  const read = parsePolicyRead(policyAnswer(over));
  if (!read) throw new Error('fixture did not parse');
  return read.policy;
}

/** U+0378 is unassigned in every Unicode version: every engine counts it as a mark (PHONE-BRIEF.md). */
const marks = (n: number) => '͸'.repeat(n);

describe('the words, from core\'s parser only, as plain strings', () => {
  it('headings, paragraphs (lines joined by line feeds) and bullets, exactly the parser\'s words', () => {
    const body = '# Scope\nLine one\nLine two\n\n- First\n- Second\n\nAfter';
    const items = policyTextItems(body);
    expect(items.map((i) => i.kind)).toEqual(['heading', 'paragraph', 'bullets', 'paragraph']);
    expect(items[1]).toMatchObject({ kind: 'paragraph', text: 'Line one\nLine two' });
    expect(items[2]).toMatchObject({ kind: 'bullets', items: ['First', 'Second'] });
    // Item for item the parser's blocks.
    expect(items.length).toBe(parsePolicyText(body).length);
  });

  // Part of RED CHECK R3 (never a link): a URL, markdown, HTML and a script
  // scheme stay characters in the items the screen draws; nothing becomes a
  // link object, a tag or a target. Mutation caught: an item kind that
  // carries a link (`href`) or markup.
  it('a URL, a markdown link, HTML and a script scheme stay characters', () => {
    const body = 'See [the site](https://example.test/a) or <b>this</b>\nhttps://example.test/b javascript:alert(1)\n\n- mailto:someone@example.test';
    const items = policyTextItems(body);
    for (const item of items) {
      expect(Object.keys(item).sort()).toEqual(
        item.kind === 'bullets' ? ['items', 'key', 'kind'] : ['key', 'kind', 'text'],
      );
    }
    expect(items[0]).toMatchObject({
      kind: 'paragraph',
      text: 'See [the site](https://example.test/a) or <b>this</b>\nhttps://example.test/b javascript:alert(1)',
    });
    expect(items[1]).toMatchObject({ kind: 'bullets', items: ['mailto:someone@example.test'] });
  });
});

describe('"I have read and agree": offered only when this device can show every character', () => {
  it('the button for an owed, current, published policy the device can show', () => {
    expect(policyAgreeOffer(policy())).toEqual({ kind: 'button' });
  });

  // RED CHECK R1 (part 8 phone): the button is hidden when the device check is
  // true. 31 unassigned code points in a row: no button, the brief's words;
  // 30: the button. Mutation caught: the check removed (canAcknowledge alone
  // decides), or done on the parsed words instead of the stored ones.
  it('31 marks in a row in the body: no button, the words say to open it on the web; 30: the button', () => {
    const p31 = policy({ body: `Read this${marks(31)}x` });
    expect(policyCannotShowEveryCharacter(p31.title, p31.body)).toBe(true);
    expect(p31.canAcknowledge).toBe(true);
    expect(policyAgreeOffer(p31)).toEqual({ kind: 'cannot_show_all', words: POLICY_PAGE_COPY.cannotShowAllPhone });
    expect(POLICY_PAGE_COPY.cannotShowAllPhone).toBe(
      'This device cannot show every character of this policy. Open it on the web to read and agree.',
    );
    const p30 = policy({ body: `Read this${marks(30)}x` });
    expect(policyAgreeOffer(p30)).toEqual({ kind: 'button' });
  });

  it('the same for the title', () => {
    expect(policyAgreeOffer(policy({ title: `Rules${marks(31)}` })).kind).toBe('cannot_show_all');
  });

  // RED CHECK R2 (part 8 phone): the boolean is never sent as false when the
  // check is true. No body can be built for such words, so no request.
  // Mutation caught: acknowledgeBody built from canAcknowledge alone, or with
  // a constant `false`.
  it('no acknowledgement body when the device check is true; false exactly when it is false', () => {
    for (const p of [policy({ body: `x${marks(31)}` }), policy({ title: `T${marks(40)}` }), policy({ body: marks(31) })]) {
      expect(policyCannotShowEveryCharacter(p.title, p.body)).toBe(true);
      expect(acknowledgeBody(p)).toBeNull();
    }
    const ok = policy({ body: `x${marks(30)}` });
    expect(policyCannotShowEveryCharacter(ok.title, ok.body)).toBe(false);
    expect(acknowledgeBody(ok)).toEqual({ versionId: VER, textHash: HASH, cannotShowEveryCharacter: false });
  });

  it('sends the hash that came with the words, never one made on the phone', () => {
    const p = policy({ body: 'Changed words', textHash: 'b'.repeat(64) });
    expect(acknowledgeBody(p)?.textHash).toBe('b'.repeat(64));
  });

  it('no button and no body when the route says the member cannot acknowledge', () => {
    for (const over of [{ canAcknowledge: false }, { owed: false, canAcknowledge: false }, { isCurrent: false }]) {
      const p = policy(over);
      expect(policyAgreeOffer(p).kind).not.toBe('button');
      expect(acknowledgeBody(p)).toBeNull();
    }
  });

  it('acknowledged: when, where and which version', () => {
    const p = policy({
      owed: false,
      canAcknowledge: false,
      acknowledgedInCurrentRound: true,
      acknowledgedVersionNumber: 3,
      acknowledgedAt: '2026-11-22T16:00:00.000Z',
      acknowledgedMethod: 'phone',
      myAcknowledgementOfThisVersion: { acknowledgedAt: '2026-11-22T16:00:00.000Z', method: 'phone' },
    });
    const offer = policyAgreeOffer(p);
    expect(offer.kind).toBe('acknowledged');
    expect(offer.kind === 'acknowledged' && offer.line).toMatch(
      /^You acknowledged this on Nov 2[23], 2026, in the phone app\. You acknowledged version 3\.$/,
    );
  });

  it('an older version: it cannot be acknowledged', () => {
    const p = policy({ isCurrent: false, owed: false, canAcknowledge: false, versionNumber: 2 });
    expect(policyAgreeOffer(p)).toEqual({ kind: 'not_current', words: POLICY_MEMBER_COPY.notCurrent });
  });

  it('the confirm step\'s words are core\'s, with this version and the stored title', () => {
    const w = policyConfirmWords(policy());
    expect(w.title).toBe(POLICY_PAGE_COPY.confirmTitle);
    expect(w.line).toBe('You are confirming version 3 of “Handling order records”.');
    expect(w.records).toBe(POLICY_PAGE_COPY.whatItRecordsMember);
  });
});

describe('notes above the words', () => {
  it('a correction since the member acknowledged: the note, its date, and the way to what they agreed to', () => {
    const p = policy({
      owed: false,
      canAcknowledge: false,
      acknowledgedInCurrentRound: true,
      acknowledgedVersionNumber: 2,
      versionNumber: 3,
      needsAcknowledgement: false,
      correctedSinceAcknowledged: true,
      lastCorrectedAt: '2026-11-24T12:00:00.000Z',
    });
    const notes = policyNotes(p);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.lines[0]).toBe(POLICY_MEMBER_COPY.correctedSince);
    expect(notes[0]!.lines[1]).toMatch(/^Corrected on Nov 2[45], 2026\.$/);
    expect(notes[0]!.action).toEqual({ label: POLICY_MEMBER_COPY.readAgain, version: 2 });
    expect(policyMetaLine(p)).toMatch(/^Data handling · Version 3 \(a correction\) · Nov 2[01], 2026$/);
  });

  it('the version the member agreed to: says so, with the way to the current text', () => {
    const p = policy({
      isCurrent: false,
      versionNumber: 2,
      owed: false,
      canAcknowledge: false,
      myAcknowledgementOfThisVersion: { acknowledgedAt: '2026-11-22T16:00:00.000Z', method: 'web' },
    });
    expect(policyNotes(p)).toEqual([
      { lines: ['This is version 2, the text you agreed to.'], action: { label: POLICY_PAGE_COPY.readCurrent, version: null } },
    ]);
  });

  it('retired: the retired note, and no way to a current text', () => {
    const p = policy({
      status: 'retired',
      owed: false,
      canAcknowledge: false,
      myAcknowledgementOfThisVersion: { acknowledgedAt: '2026-11-22T16:00:00.000Z', method: 'web' },
    });
    const notes = policyNotes(p);
    expect(notes[0]!.lines).toEqual([POLICY_MEMBER_COPY.retiredNote]);
    expect(notes.every((n) => n.action === null)).toBe(true);
  });
});

describe('the list', () => {
  it('owed first, then acknowledged, then other published, then retired, each under its heading', () => {
    const list = parsePolicyList({
      organizationId: ORG,
      owedCount: 1,
      policies: [
        listEntry({ policyId: POL2, owed: false, acknowledged: true, acknowledgedAt: '2026-11-21T10:00:00.000Z', acknowledgedMethod: 'web', acknowledgedVersionNumber: 1 }),
        listEntry(),
        listEntry({ policyId: VER, status: 'retired', owed: false, acknowledged: true, acknowledgedAt: '2026-11-21T10:00:00.000Z', acknowledgedMethod: 'web' }),
      ],
    })!;
    const items = policyListItems(list);
    expect(items.map((i) => (i.kind === 'policy' ? i.entry.policyId : i.kind === 'heading' ? i.text : 'note'))).toEqual([
      POLICY_PAGE_COPY.listHeadingOwed,
      POL,
      POLICY_PAGE_COPY.listHeadingDone,
      POL2,
      POLICY_PAGE_COPY.listHeadingRetired,
      VER,
    ]);
    expect(policyRowBadges(list.policies[1]!).map((b) => b.text)).toEqual([POLICY_MEMBER_COPY.owedBadge]);
    expect(policyRowState(list.policies[1]!)).toBe(POLICY_PAGE_COPY.notAcknowledgedYet);
    expect(policyRowState(list.policies[2]!)).toBe(POLICY_MEMBER_COPY.retiredNote);
  });

  it('all acknowledged: says so above them', () => {
    const list = parsePolicyList({
      organizationId: ORG,
      owedCount: 0,
      policies: [listEntry({ owed: false, acknowledged: true, acknowledgedAt: '2026-11-21T10:00:00.000Z', acknowledgedMethod: 'phone' })],
    })!;
    expect(policyListItems(list)[0]).toEqual({ key: 'n:none-owed', kind: 'note', text: POLICY_MEMBER_COPY.noneOwed });
  });

  it('none published: no rows (the screen says so)', () => {
    expect(policyListItems(parsePolicyList({ organizationId: ORG, owedCount: 0, policies: [] })!)).toEqual([]);
  });
});

describe('the prompt after sign-in', () => {
  const list = (n: number) =>
    parsePolicyList({
      organizationId: ORG,
      owedCount: n,
      policies: [listEntry(), listEntry({ policyId: POL2 })].slice(0, n),
    });

  it('one owed opens that policy; more open the list; none, or another workspace\'s answer, draws nothing', () => {
    expect(policyPromptFor(list(1), ORG)).toMatchObject({
      title: 'A policy needs your acknowledgement',
      action: 'Read the policy',
      hide: 'Hide for now',
      href: `/policies/${POL}`,
    });
    expect(policyPromptFor(list(2), ORG)).toMatchObject({ title: '2 policies need your acknowledgement', href: '/policies' });
    expect(policyPromptFor(list(0), ORG)).toBeNull();
    expect(policyPromptFor(list(1), POL2)).toBeNull();
    expect(policyPromptFor(null, ORG)).toBeNull();
  });

  // Found on the simulator walk: the card sat over the bottom tab bar, so a
  // member could not change tab until they hid it. Mutation caught: a gap that
  // ignores the bar on a tabs screen.
  it('sits above the bottom tab bar on a tabs screen, and clears the home indicator elsewhere', () => {
    expect(policyPromptFootGap(['(drawer)', '(tabs)'], 84, 34)).toBe(92);
    expect(policyPromptFootGap(['(drawer)', '(tabs)', 'inventory'], 86, 34)).toBe(94);
    expect(policyPromptFootGap(['(drawer)', 'suppliers'], 84, 34)).toBe(42);
    expect(policyPromptFootGap(['item', '[id]'], 84, 0)).toBe(20);
  });
});

describe('what the screens say', () => {
  // Review 8-web S2 on the phone. Mutation caught: a lost answer said as
  // "nothing was saved", or offered as a plain retry.
  it('an answer that did not arrive is checked, never said to be unsaved', () => {
    const lost = acknowledgeOutcomeWords({ kind: 'answer_lost' });
    expect(lost).toEqual({ words: POLICY_PHONE_COPY.answerLost, next: 'check', stepUp: false });
    expect(lost.words).not.toMatch(/nothing was saved/i);
  });

  it('changed words are read again; the step-up asks for the second step; a refusal offers nothing', () => {
    expect(acknowledgeOutcomeWords({ kind: 'reload', refusal: 'policy_text_changed' })).toEqual({
      words: POLICY_MEMBER_COPY.textChanged,
      next: 'reload',
      stepUp: false,
    });
    expect(acknowledgeOutcomeWords({ kind: 'step_up' })).toEqual({
      words: POLICY_MEMBER_COPY.secondStepNeeded,
      next: 'again',
      stepUp: true,
    });
    expect(acknowledgeOutcomeWords({ kind: 'refused', why: 'act_as_read_only' }).next).toBeNull();
    expect(acknowledgeOutcomeWords({ kind: 'not_sent', why: 'offline' }).words).toBe(POLICY_PHONE_COPY.offlineAgree);
    expect(acknowledgeOutcomeWords({ kind: 'retry', why: 'busy' }).words).toBe(POLICY_PAGE_COPY.busy);
  });

  it('a failed read in plain words, never "no policies"', () => {
    expect(readFailureWords('could_not_check', 'list')).toBe(POLICY_PAGE_COPY.couldNotCheck);
    expect(readFailureWords('offline', 'list')).toBe(POLICY_PHONE_COPY.offlineList);
    expect(readFailureWords('offline', 'policy')).toBe(POLICY_PHONE_COPY.offlinePolicy);
    expect(readFailureWords('not_found', 'policy')).toBe(POLICY_PAGE_COPY.notFound);
    for (const s of ['could_not_check', 'offline', 'signed_out', 'authenticator', 'not_found'] as const) {
      expect(readFailureWords(s, 'list')).not.toBe(POLICY_MEMBER_COPY.noPolicies);
    }
  });

  it('dates: a day in words, an unreadable instant never guessed', () => {
    expect(policyDayLabel('2026-11-20T15:00:00.000Z')).toMatch(/^Nov (19|20|21), 2026$/);
    expect(policyDayLabel('nope')).toBe('an unknown date');
    expect(policyDayLabel(null)).toBe('an unknown date');
  });

  it('only a definite "not connected" is offline', () => {
    expect(networkSaysOffline({ isConnected: false })).toBe(true);
    expect(networkSaysOffline({ isInternetReachable: false })).toBe(true);
    expect(networkSaysOffline({ isConnected: null })).toBe(false);
    expect(networkSaysOffline(undefined)).toBe(false);
  });

  it('the native paths', () => {
    expect(policyScreenPath(POL)).toBe(`/policies/${POL}`);
    expect(policyScreenPath(POL, 2)).toBe(`/policies/${POL}?version=2`);
  });
});

// S1 of the review: the prompt is drawn only over the side-menu screens, never
// over a pushed screen's pinned footer, and a route nobody listed is not shown on.
describe('where the prompt is drawn', () => {
  it('the bottom tabs and the menu\'s own screens: yes', () => {
    for (const segs of [
      ['(drawer)', '(tabs)'],
      ['(drawer)', '(tabs)', 'index'],
      ['(drawer)', '(tabs)', 'inventory'],
      ['(drawer)', '(tabs)', 'receive'],
      ['(drawer)', 'settings'],
      ['(drawer)', 'orders'],
      ['(drawer)', 'notifications'],
      ['(drawer)', 'team'],
    ]) {
      expect(policyPromptShownOn(segs), segs.join('/')).toBe(true);
    }
  });

  it('pushed screens with a pinned footer, the policy screens, sign-in and anything unknown: no', () => {
    for (const segs of [
      [],
      ['po', '[id]'],
      ['cycle-count', '[id]'],
      ['ai', 'chat'],
      ['policies'],
      ['policies', '[id]'],
      ['(auth)', 'sign-in'],
      ['item', 'new'],
      ['(drawer)'],
      ['(drawer)', '(tabs)', 'scan'],
      ['(drawer)', 'settings', 'appearance'],
      ['(drawer)', 'admin', 'users'],
      ['(drawer)', 'some-new-screen'],
      ['some-new-root-route'],
    ]) {
      expect(policyPromptShownOn(segs), segs.join('/')).toBe(false);
    }
  });

  it('the list route\'s 404 reads "could not check", not the single policy\'s words', () => {
    expect(readFailureWords('not_found', 'list')).toBe(POLICY_PAGE_COPY.couldNotCheck);
    expect(readFailureWords('not_found', 'policy')).toBe(POLICY_PAGE_COPY.notFound);
  });
});
