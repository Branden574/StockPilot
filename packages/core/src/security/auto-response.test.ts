import { describe, expect, it } from 'vitest';

import {
  AUTO_RESPONSE_CAP_LABEL,
  AUTO_RESPONSE_KIND_CAP_NAMES,
  AUTO_RESPONSE_KIND_FACTS,
  AUTO_RESPONSE_KIND_NAME,
  AUTO_RESPONSE_KINDS,
  AUTO_RESPONSE_ORGANIZATION_NAME_MOST,
  AUTO_RESPONSE_SET_REFUSAL_WORDS,
  AUTO_RESPONSE_SET_REFUSALS,
  AUTO_RESPONSE_SKIPPED_WHY,
  AUTO_RESPONSE_STATE_CAP_NAMES,
  AUTO_RESPONSE_UNDO_REFUSAL_WORDS,
  AUTO_RESPONSE_UNDO_REFUSALS,
  AUTO_RESPONSE_WHY_NOT_WORDS,
  AUTO_RESPONSE_WORDS,
  AUTO_RESPONSE_WOULD_HAVE_WHY,
  autoResponseCapChangeNeedsCode,
  autoResponseChangeLabel,
  autoResponseChangeValueWords,
  autoResponseEpochState,
  autoResponseMinuteRef,
  autoResponseModeChangeNeeds,
  autoResponseOutcomeWords,
  autoResponseRunawayState,
  autoResponseSignedPayload,
  autoResponseSignedTime,
  autoResponseTargetWords,
  autoResponseUndoNeedsCode,
  checkAutoResponseAsk,
  isAutoResponseUnreadableRow,
  parseAutoResponseSignedPayload,
  readAutoResponseDecideAnswer,
  readAutoResponseInForceAnswer,
  readAutoResponseKindsRead,
  readAutoResponseList,
  readAutoResponseOffAnswer,
  readAutoResponseSetAnswer,
  readAutoResponseUndoAnswer,
  type AutoResponseKind,
} from './auto-response';

/** Tiny made-up ids and times only. */
const USER = '0a000000-0000-4000-8000-000000000001';
const SESSION = '0b000000-0000-4000-8000-000000000002';
const ORG = '0c000000-0000-4000-8000-000000000003';
const OBJECT = '0d000000-0000-4000-8000-000000000004';
const CHANGE = '0e000000-0000-4000-8000-000000000005';
const REF = '0f000000-0000-4000-8000-000000000006';
const HASH = 'a'.repeat(32);
const NOW = Date.parse('2026-11-28T10:00:30Z');
const EPOCH = '12345:1';

/** A good ask of each kind. */
const GOOD: Record<AutoResponseKind, Record<string, unknown>> = {
  end_unexplained_session: {
    kind: 'end_unexplained_session',
    signalReason: 'passkey_unexplained_sign_in',
    signalRef: REF,
    targetUserId: USER,
    targetSessionId: SESSION,
    lifeSeconds: 0,
  },
  slow_public_source: {
    kind: 'slow_public_source',
    signalReason: 'public_order_paused',
    signalRef: 'public_order_paused|2026-11-28T10:00Z',
    targetSourceHash: HASH,
    family: 'public_order',
    params: { step: 2, minutes: 10 },
    lifeSeconds: 600,
  },
  prove_again_new_place: {
    kind: 'prove_again_new_place',
    signalReason: 'sign_in_new_country',
    signalRef: REF,
    targetUserId: USER,
    targetSessionId: SESSION,
    targetOrgId: ORG,
    lifeSeconds: 86_400,
  },
  prove_again_export_burst: {
    kind: 'prove_again_export_burst',
    signalReason: 'security.export_rate_limited',
    signalRef: REF,
    targetUserId: USER,
    targetOrgId: ORG,
    lifeSeconds: 3_600,
  },
  keep_restore_point: {
    kind: 'keep_restore_point',
    signalReason: 'mass_mutation',
    signalRef: 'mass_mutation|2026-11-28T09:00Z',
    targetOrgId: ORG,
    targetObjectId: OBJECT,
    lifeSeconds: 2_592_000,
  },
  pause_auto_delete: {
    kind: 'pause_auto_delete',
    signalReason: 'mass_mutation',
    signalRef: 'mass_mutation|2026-11-28T09:00Z',
    targetOrgId: ORG,
    lifeSeconds: 604_800,
  },
  hold_invites_after_not_me: {
    kind: 'hold_invites_after_not_me',
    signalReason: 'sign_in_not_me',
    signalRef: REF,
    targetUserId: USER,
    targetOrgId: ORG,
    lifeSeconds: 604_800,
  },
  require_code_after_not_me: {
    kind: 'require_code_after_not_me',
    signalReason: 'sign_in_not_me',
    signalRef: REF,
    targetUserId: USER,
    targetOrgId: ORG,
    lifeSeconds: 604_800,
  },
};

describe('the ask, checked as the database checks it', () => {
  it.each(AUTO_RESPONSE_KINDS)('a good ask of %s passes, in the database names', (kind) => {
    const checked = checkAutoResponseAsk(GOOD[kind], NOW);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.ask.kind).toBe(kind);
    expect(Object.keys(checked.ask).every((k) => /^[a-z_]+$/.test(k))).toBe(true);
    expect(checked.ask.life_seconds).toBe(GOOD[kind].lifeSeconds);
  });

  it('a capitalised id is lowercased, and a source keeps its step', () => {
    const checked = checkAutoResponseAsk(
      { ...GOOD.prove_again_export_burst, targetUserId: USER.toUpperCase() },
      NOW,
    );
    expect(checked.ok && checked.ask.target_user_id).toBe(USER);
    const source = checkAutoResponseAsk(GOOD.slow_public_source, NOW);
    expect(source.ok && source.ask.params).toEqual({ step: 2, minutes: 10 });
  });

  it.each([
    ['not an object', null, 'not_an_ask'],
    ['an unknown key', { ...GOOD.prove_again_export_burst, email: 'x' }, 'not_an_ask'],
    ['an unknown kind', { ...GOOD.prove_again_export_burst, kind: 'lock_account' }, 'not_a_kind'],
    [
      "another kind's signal word",
      { ...GOOD.prove_again_export_burst, signalReason: 'sign_in_not_me' },
      'not_a_signal',
    ],
    ['a ref of no shape', { ...GOOD.prove_again_export_burst, signalRef: 'row 7' }, 'not_a_signal'],
    [
      'a minute ref ahead of now',
      { ...GOOD.slow_public_source, signalRef: 'public_order_paused|2026-11-28T10:05Z' },
      'not_a_signal',
    ],
    [
      'a minute ref that is no minute',
      { ...GOOD.slow_public_source, signalRef: 'public_order_paused|2026-02-30T10:00Z' },
      'not_a_signal',
    ],
    ['a source on a row id', { ...GOOD.slow_public_source, signalRef: REF }, 'not_a_signal'],
    [
      'a source whose word is not its family',
      {
        ...GOOD.slow_public_source,
        family: 'support',
        signalRef: 'public_order_paused|2026-11-28T10:00Z',
      },
      'not_a_signal',
    ],
    [
      'the password reset family',
      { ...GOOD.slow_public_source, family: 'password_reset' },
      'not_a_target',
    ],
    [
      'the sign-in alert family',
      { ...GOOD.slow_public_source, family: 'sign_in_alert' },
      'not_a_target',
    ],
    [
      'a hash of another shape',
      { ...GOOD.slow_public_source, targetSourceHash: 'ABC' },
      'not_a_target',
    ],
    [
      'an id that is not a uuid',
      { ...GOOD.prove_again_export_burst, targetUserId: '7' },
      'not_a_target',
    ],
    [
      'a field the kind does not take',
      { ...GOOD.prove_again_export_burst, targetSessionId: SESSION },
      'not_a_target',
    ],
    [
      'I1 with no organization (requirement 5)',
      { ...GOOD.prove_again_new_place, targetOrgId: null },
      'not_a_target',
    ],
    [
      'H2 with no organization (requirement 5)',
      { ...GOOD.require_code_after_not_me, targetOrgId: undefined },
      'not_a_target',
    ],
    [
      'E4 with no organization (requirement 5)',
      { ...GOOD.hold_invites_after_not_me, targetOrgId: null },
      'not_a_target',
    ],
    [
      'a source with an organization',
      { ...GOOD.slow_public_source, targetOrgId: ORG },
      'not_a_target',
    ],
    [
      'params on a kind that takes none',
      { ...GOOD.pause_auto_delete, params: { step: 1, minutes: 5 } },
      'not_params',
    ],
    [
      'a step that is not one',
      { ...GOOD.slow_public_source, params: { step: 2, minutes: 15 } },
      'not_params',
    ],
    [
      'a life past the longest',
      { ...GOOD.prove_again_export_burst, lifeSeconds: 3_601 },
      'not_a_life',
    ],
    ['a life of a fraction', { ...GOOD.prove_again_export_burst, lifeSeconds: 1.5 }, 'not_a_life'],
    ['a life below zero', { ...GOOD.prove_again_export_burst, lifeSeconds: -1 }, 'not_a_life'],
    [
      "a source's life not its minutes",
      { ...GOOD.slow_public_source, lifeSeconds: 300 },
      'not_a_life',
    ],
    ['a skip word of no meaning', { ...GOOD.prove_again_export_burst, skip: 'busy' }, 'not_web'],
  ])('refused: %s', (_what, ask, refused) => {
    expect(checkAutoResponseAsk(ask, NOW)).toEqual({ ok: false, refused });
  });

  it('a minute ref is the whole UTC minute', () => {
    expect(autoResponseMinuteRef('mass_mutation', new Date('2026-11-28T09:59:59.999Z'))).toBe(
      'mass_mutation|2026-11-28T09:59Z',
    );
  });

  // S5-R3a: the account's organization is read when the decision runs; an
  // account that belongs to none goes in the database's bucket of none.
  it("an account read as belonging to no organization may name none, for a kind whose organization is the account's", () => {
    const none = { organizationReadNone: true };
    for (const kind of [
      'prove_again_new_place',
      'hold_invites_after_not_me',
      'require_code_after_not_me',
    ] as const) {
      const checked = checkAutoResponseAsk({ ...GOOD[kind], targetOrgId: null }, NOW, none);
      expect(checked.ok, kind).toBe(true);
      if (checked.ok) expect('target_org_id' in checked.ask).toBe(false);
      // Without the read, none is still refused (requirement 5).
      expect(checkAutoResponseAsk({ ...GOOD[kind], targetOrgId: null }, NOW)).toEqual({
        ok: false,
        refused: 'not_a_target',
      });
      // The read said none, so an organization named beside it is not one.
      expect(checkAutoResponseAsk(GOOD[kind], NOW, none)).toEqual({
        ok: false,
        refused: 'not_a_target',
      });
    }
    // A preservation's organization is its target, and a source names none at all.
    for (const kind of ['keep_restore_point', 'pause_auto_delete', 'slow_public_source'] as const) {
      expect(
        checkAutoResponseAsk({ ...GOOD[kind], targetOrgId: undefined }, NOW, none),
        kind,
      ).toEqual({ ok: false, refused: 'not_a_target' });
    }
  });

  it('the kinds that ask for the code are the ones an account with no second step is skipped for', () => {
    expect(AUTO_RESPONSE_KINDS.filter((k) => AUTO_RESPONSE_KIND_FACTS[k].secondStepOnly)).toEqual([
      'prove_again_new_place',
      'prove_again_export_burst',
      'require_code_after_not_me',
    ]);
    for (const kind of AUTO_RESPONSE_KINDS) {
      if (AUTO_RESPONSE_KIND_FACTS[kind].secondStepOnly) {
        expect(AUTO_RESPONSE_KIND_FACTS[kind].action, kind).toMatch(/^(prove_again|require_code_7d)$/);
      }
    }
  });
});

describe('the signed text (v2, the epoch now)', () => {
  const fields = {
    kind: 'pause_auto_delete',
    changedAt: '2026-11-28T10:00:00.123Z',
    actorUserId: USER,
    changeId: CHANGE,
    clusterEpoch: EPOCH,
  };

  it('is the database form, and reads back', () => {
    const text = autoResponseSignedPayload(fields);
    expect(text).toBe(
      `auto-response/mode/v2|pause_auto_delete|on|2026-11-28T10:00:00.123Z|${USER}|${CHANGE}|${EPOCH}`,
    );
    expect(parseAutoResponseSignedPayload(text)).toEqual(fields);
  });

  it.each([
    ['an unknown kind', { kind: 'lock_account' }],
    ['a time with no milliseconds', { changedAt: '2026-11-28T10:00:00Z' }],
    ['a time not in UTC', { changedAt: '2026-11-28T10:00:00.123+01:00' }],
    ['an actor in capitals', { actorUserId: USER.toUpperCase() }],
    ['a change id of no shape', { changeId: 'x' }],
    ['no epoch', { clusterEpoch: '' }],
    ['an epoch of another shape', { clusterEpoch: 'abc:1' }],
  ])('is not built from %s', (_what, change) => {
    expect(autoResponseSignedPayload({ ...fields, ...change })).toBeNull();
  });

  it.each([
    'auto-response/mode/v1|pause_auto_delete|on|2026-11-28T10:00:00.123Z|' +
      `${USER}|${CHANGE}|${EPOCH}`,
    `auto-response/mode/v2|pause_auto_delete|off|2026-11-28T10:00:00.123Z|${USER}|${CHANGE}|${EPOCH}`,
    `auto-response/mode/v2|pause_auto_delete|on|2026-11-28T10:00:00.123Z|${USER}|${CHANGE}`,
    `auto-response/mode/v2|pause_auto_delete|on|2026-11-28T10:00:00.123Z|${USER}|${CHANGE}|${EPOCH}|x`,
  ])('does not parse a text of another version or shape: %s', (text) => {
    expect(parseAutoResponseSignedPayload(text)).toBeNull();
  });

  it("reads a database time as the signed text's form, only to the millisecond", () => {
    expect(autoResponseSignedTime('2026-11-28T10:00:00.123+00:00')).toBe(
      '2026-11-28T10:00:00.123Z',
    );
    expect(autoResponseSignedTime('2026-11-28T10:00:00.123000+00:00')).toBe(
      '2026-11-28T10:00:00.123Z',
    );
    expect(autoResponseSignedTime('2026-11-28T10:00:00+00:00')).toBe('2026-11-28T10:00:00.000Z');
    expect(autoResponseSignedTime('2026-11-28T10:00:00.123456+00:00')).toBeNull();
    expect(autoResponseSignedTime('soon')).toBeNull();
    expect(autoResponseSignedTime(null)).toBeNull();
  });
});

describe('what a change needs', () => {
  it('an on: a fresh code, the typed kind and a review, only from record only', () => {
    expect(autoResponseModeChangeNeeds('prove_again_new_place', 'record_only', 'on')).toEqual({
      offered: true,
      freshCode: true,
      typedKind: true,
      review: true,
    });
    expect(autoResponseModeChangeNeeds('prove_again_new_place', 'off', 'on').offered).toBe(false);
    expect(autoResponseModeChangeNeeds('prove_again_new_place', 'on', 'on').offered).toBe(false);
  });

  it('off to record only is one tap', () => {
    for (const kind of AUTO_RESPONSE_KINDS) {
      expect(autoResponseModeChangeNeeds(kind, 'off', 'record_only')).toEqual({
        offered: true,
        freshCode: false,
        typedKind: false,
        review: false,
      });
    }
  });

  it('lowering is one tap, except a preservation, which needs a fresh code (R2-S2)', () => {
    for (const kind of AUTO_RESPONSE_KINDS) {
      const preservation = AUTO_RESPONSE_KIND_FACTS[kind].preservation;
      for (const [from, to] of [
        ['on', 'record_only'],
        ['on', 'off'],
        ['record_only', 'off'],
      ] as const) {
        expect(autoResponseModeChangeNeeds(kind, from, to).freshCode, `${kind} ${from}>${to}`).toBe(
          preservation,
        );
      }
    }
  });

  it('a cap: raising needs a code; lowering only for a preservation or its runaway bound', () => {
    expect(autoResponseCapChangeNeedsCode('prove_again_new_place', 'per_hour', 20, 21)).toBe(true);
    expect(autoResponseCapChangeNeedsCode('prove_again_new_place', 'per_hour', 20, 19)).toBe(false);
    expect(autoResponseCapChangeNeedsCode('keep_restore_point', 'per_hour', 3, 2)).toBe(true);
    expect(
      autoResponseCapChangeNeedsCode('pause_auto_delete', 'life_seconds', 604_800, 86_400),
    ).toBe(true);
    expect(autoResponseCapChangeNeedsCode(null, 'preserve_runaway_per_hour', 100, 50)).toBe(true);
    expect(autoResponseCapChangeNeedsCode(null, 'people_per_hour', 20, 10)).toBe(false);
    expect(autoResponseCapChangeNeedsCode(null, 'people_per_hour', 20, 20)).toBe(false);
  });

  it('an undo: a preservation needs a code; a restriction none', () => {
    expect(AUTO_RESPONSE_KINDS.filter(autoResponseUndoNeedsCode)).toEqual([
      'keep_restore_point',
      'pause_auto_delete',
    ]);
  });
});

/* ───────────────────────────── readers ───────────────────────────── */

const kindRow = (kind: string, over: Record<string, unknown> = {}) => ({
  kind,
  mode: 'off',
  mode_changed_at: null,
  mode_changed_by: null,
  mode_change_id: null,
  mode_signature: null,
  mode_epoch: null,
  signed_payload: null,
  review_ref: null,
  record_only_since: null,
  tripped_at: null,
  tripped_cap: null,
  runaway_at: null,
  caps: { per_hour: 3, per_target_day: 1, life_seconds: 0, rows_per_hour: 200 },
  ...over,
});
const STATE = {
  all_off: false,
  all_off_at: null,
  all_off_via: null,
  all_off_released_at: null,
  caps: {
    source_per_hour: 250,
    people_per_hour: 20,
    org_people_per_day: 10,
    preserve_runaway_per_hour: 100,
  },
  last_sweep_at: null,
};

describe('reading the answers', () => {
  it('kinds_read: the eight in order; refused, a kind missing or out of order, or a word unknown is no read', () => {
    const good = {
      refused: null,
      generated_at: '2026-11-28T10:00:00+00:00',
      cluster_epoch: EPOCH,
      state: STATE,
      kinds: AUTO_RESPONSE_KINDS.map((k) => kindRow(k)),
    };
    const read = readAutoResponseKindsRead(good);
    expect(read?.kinds.map((k) => k.mode)).toEqual(AUTO_RESPONSE_KINDS.map(() => 'off'));
    expect(read?.clusterEpoch).toBe(EPOCH);
    expect(readAutoResponseKindsRead({ ...good, refused: 'no_state' })).toBeNull();
    expect(readAutoResponseKindsRead({ ...good, kinds: good.kinds.slice(1) })).toBeNull();
    expect(readAutoResponseKindsRead({ ...good, kinds: [...good.kinds].reverse() })).toBeNull();
    expect(
      readAutoResponseKindsRead({
        ...good,
        kinds: good.kinds.map((k, i) => (i === 0 ? { ...k, mode: 'armed' } : k)),
      }),
    ).toBeNull();
    expect(
      readAutoResponseKindsRead({
        ...good,
        kinds: good.kinds.map((k, i) => (i === 0 ? { ...k, mode_signature: 'ABC' } : k)),
      }),
    ).toBeNull();
    expect(readAutoResponseKindsRead({ ...good, cluster_epoch: null })?.clusterEpoch).toBeNull();
  });

  const decided = (over: Record<string, unknown>) => ({
    refused: null,
    response_id: null,
    outcome: null,
    why_not: null,
    expires_at: null,
    took_slot: false,
    tripped: null,
    runaway: false,
    written: false,
    overflow: false,
    mode: null,
    shadow: null,
    ...over,
  });

  it('decide: each outcome with its own words; anything else is no read', () => {
    expect(
      readAutoResponseDecideAnswer(
        decided({ outcome: 'skipped', why_not: 'kind_off', mode: 'off' }),
      ),
    ).toMatchObject({
      outcome: 'skipped',
      whyNot: 'kind_off',
    });
    expect(
      readAutoResponseDecideAnswer(
        decided({
          outcome: 'would_have',
          why_not: 'record_only',
          response_id: REF,
          expires_at: '2026-11-28T11:00:00+00:00',
          took_slot: true,
          written: true,
          mode: 'record_only',
          shadow: true,
        }),
      ),
    ).toMatchObject({ outcome: 'would_have', whyNot: 'record_only', shadow: true });
    expect(
      readAutoResponseDecideAnswer(
        decided({ outcome: 'acted', response_id: REF, expires_at: '2026-11-28T11:00:00+00:00' }),
      ),
    ).toMatchObject({ outcome: 'acted', responseId: REF });
    for (const word of ['not_an_ask', 'no_state']) {
      expect(readAutoResponseDecideAnswer(decided({ refused: word }))?.refused).toBe(word);
    }
    // Refused or unreadable shapes.
    expect(
      readAutoResponseDecideAnswer(
        decided({ outcome: 'acted', why_not: 'record_only', response_id: REF }),
      ),
    ).toBeNull();
    expect(
      readAutoResponseDecideAnswer(decided({ outcome: 'acted', response_id: null })),
    ).toBeNull();
    expect(
      readAutoResponseDecideAnswer(decided({ outcome: 'would_have', why_not: 'kind_off' })),
    ).toBeNull();
    expect(
      readAutoResponseDecideAnswer(decided({ outcome: 'skipped', why_not: 'record_only' })),
    ).toBeNull();
    expect(readAutoResponseDecideAnswer(decided({ outcome: 'acted_twice' }))).toBeNull();
    expect(readAutoResponseDecideAnswer(decided({ refused: 'some_new_word' }))).toBeNull();
    expect(readAutoResponseDecideAnswer(decided({}))).toBeNull();
    expect(readAutoResponseDecideAnswer('acted')).toBeNull();
    expect(
      readAutoResponseDecideAnswer(
        decided({ outcome: 'skipped', why_not: 'cap_target', runaway: 'yes' }),
      ),
    ).toBeNull();
  });

  it('in_force: in force needs rows and no why_not; not in force needs a reason', () => {
    const base = {
      refused: null,
      in_force: false,
      why_not: 'none',
      kind: 'pause_auto_delete',
      preservation: true,
      rows: [],
      kind_mode_change_id: null,
      kind_mode_signature: null,
      kind_signed_payload: null,
    };
    expect(readAutoResponseInForceAnswer(base)?.inForce).toBe(false);
    const row = {
      response_id: REF,
      decided_at: '2026-11-28T09:00:00+00:00',
      expires_at: '2026-11-29T09:00:00+00:00',
      object_id: null,
      params: {},
    };
    expect(
      readAutoResponseInForceAnswer({ ...base, in_force: true, why_not: null, rows: [row] })?.rows,
    ).toHaveLength(1);
    expect(readAutoResponseInForceAnswer({ ...base, in_force: true, why_not: null })).toBeNull();
    expect(
      readAutoResponseInForceAnswer({ ...base, in_force: true, why_not: 'none', rows: [row] }),
    ).toBeNull();
    expect(readAutoResponseInForceAnswer({ ...base, why_not: null })).toBeNull();
    expect(readAutoResponseInForceAnswer({ ...base, why_not: 'maybe' })).toBeNull();
  });

  it('set and undo: a change or a refusal word, never both', () => {
    const set = {
      changed: true,
      refused: null,
      name: 'all_off',
      kind: null,
      old_value: false,
      new_value: true,
      changed_at: '2026-11-28T10:00:00+00:00',
      change_id: CHANGE,
    };
    expect(readAutoResponseSetAnswer(set)?.changed).toBe(true);
    expect(
      readAutoResponseSetAnswer({ ...set, changed: false, refused: 'unchanged' })?.refused,
    ).toBe('unchanged');
    expect(readAutoResponseSetAnswer({ ...set, refused: 'unchanged' })).toBeNull();
    expect(readAutoResponseSetAnswer({ ...set, changed: false })).toBeNull();
    expect(readAutoResponseSetAnswer({ ...set, changed: false, refused: 'nope' })).toBeNull();
    const undo = {
      undone: 3,
      refused: null,
      response_id: null,
      kind: null,
      preservation: null,
      was_in_force: null,
    };
    expect(readAutoResponseUndoAnswer(undo)?.undone).toBe(3);
    expect(readAutoResponseUndoAnswer({ ...undo, undone: -1 })).toBeNull();
    expect(readAutoResponseUndoAnswer({ ...undo, refused: 'later' })).toBeNull();
  });

  it('the list: state, kinds, evidence, the record and the changes; a refusal is no read', () => {
    const list = {
      refused: null,
      generated_at: '2026-11-28T10:00:00+00:00',
      cluster_epoch: EPOCH,
      state: {
        ...STATE,
        all_off_by: null,
        last_sweep: { lapsed: 0, hashes_cleared: 1, networks_purged: 2 },
      },
      kinds: AUTO_RESPONSE_KINDS.map((k) => ({
        ...kindRow(k),
        record_only_days: null,
        in_force: 0,
      })),
      evidence: [
        {
          kind: 'slow_public_source',
          rows: 2,
          acted: 0,
          would_have: 2,
          skipped: 0,
          by_why_not: { record_only: 2 },
          targets: 1,
          people: 0,
          busiest_hour: { hour: '2026-11-28T09:00:00+00:00', rows: 2 },
          first_cap_at: null,
          would_have_tripped_at: null,
          overflow_decisions: 0,
        },
      ],
      responses: [
        {
          id: REF,
          decided_at: '2026-11-28T09:30:00+00:00',
          origin: 'automatic',
          kind: 'slow_public_source',
          signal_reason: 'public_order_paused',
          signal_ref: 'public_order_paused|2026-11-28T09:29Z',
          target_kind: 'source',
          target_user_id: null,
          target_session_id: null,
          target_org_id: null,
          organization_name: null,
          target_object_id: null,
          source: 'aaaaaa',
          family: 'public_order',
          action: 'slow_public_source',
          params: { step: 1, minutes: 5 },
          outcome: 'would_have',
          why_not: 'record_only',
          took_slot: true,
          mode_at_decision: 'record_only',
          armed_at_decision: false,
          expires_at: '2026-11-28T09:35:00+00:00',
          actor_user_id: null,
          in_force: false,
          applied_at: null,
          apply_failures: 0,
          undone_at: null,
          undone_by: null,
          lapsed_at: null,
          hash_cleared_at: null,
        },
      ],
      responses_truncated: false,
      changes: [
        {
          id: CHANGE,
          changed_at: '2026-11-28T08:00:00+00:00',
          via: 'console',
          actor_user_id: USER,
          name: 'mode',
          kind: 'slow_public_source',
          old_value: 'off',
          new_value: 'record_only',
          step_up_at: null,
          review_ref: null,
        },
      ],
      changes_truncated: false,
      latest_changes: [],
    };
    const view = readAutoResponseList(list);
    expect(view?.responses[0]).toMatchObject({ source: 'aaaaaa', params: { step: 1, minutes: 5 } });
    expect(view?.evidence[0]?.busiestHour?.rows).toBe(2);
    expect(view?.state.lastSweep).toEqual({ lapsed: 0, hashesCleared: 1, networksPurged: 2 });
    expect(readAutoResponseList({ ...list, refused: 'no_state' })).toBeNull();

    // One row of a shape this build does not read is that row only: the rest
    // of the list reads (an organization's name, typed outside the platform,
    // must never blind the section).
    const row = list.responses[0]!;
    const second = { ...row, id: '00000000-0000-4000-8000-0000000000a2' };
    const oneBad = readAutoResponseList({
      ...list,
      responses: [{ ...row, source: 'a'.repeat(32) }, second],
    });
    expect(oneBad).not.toBeNull();
    expect(oneBad!.responses[0]).toEqual({ unreadable: true, id: REF });
    expect(isAutoResponseUnreadableRow(oneBad!.responses[0])).toBe(true);
    expect(oneBad!.responses[1]).toMatchObject({ id: second.id, source: 'aaaaaa' });
    expect(isAutoResponseUnreadableRow(oneBad!.responses[1])).toBe(false);
    // A field of an unexpected value, or a row that is not an object.
    const odd = readAutoResponseList({
      ...list,
      responses: [{ ...row, outcome: 'exploded' }, 'not a row', second],
    });
    expect(odd!.responses.map((r) => isAutoResponseUnreadableRow(r))).toEqual([true, true, false]);
    expect(odd!.responses[1]).toEqual({ unreadable: true, id: null });
    // A field this build does not know is ignored: the row reads.
    const extra = readAutoResponseList({
      ...list,
      responses: [{ ...row, surprise_field: { nested: true } }],
    });
    expect(isAutoResponseUnreadableRow(extra!.responses[0])).toBe(false);
    // A change and an evidence row: the same, one row only.
    const badChange = readAutoResponseList({
      ...list,
      changes: [{ ...list.changes[0], via: 'telepathy' }, list.changes[0]],
      evidence: [{ ...list.evidence[0], rows: -1 }],
    });
    expect(badChange!.changes.map((c) => isAutoResponseUnreadableRow(c))).toEqual([true, false]);
    expect(badChange!.changes[0]).toEqual({ unreadable: true, id: CHANGE });
    expect(badChange!.evidence).toEqual([]);
  });

  it("an organization's name is counted in characters, as the database counts them, and cut, never refused", () => {
    const base = {
      id: REF,
      decided_at: '2026-11-28T09:30:00+00:00',
      origin: 'automatic',
      kind: 'hold_invites_after_not_me',
      signal_reason: 'sign_in_not_me',
      target_kind: 'invite_set',
      target_user_id: USER,
      target_org_id: '00000000-0000-4000-8000-0000000000b1',
      target_object_id: null,
      source: null,
      family: null,
      params: {},
      outcome: 'would_have',
      why_not: 'record_only',
      mode_at_decision: 'record_only',
      armed_at_decision: false,
      expires_at: '2026-11-29T09:30:00+00:00',
      in_force: false,
      applied_at: null,
      apply_failures: 0,
      undone_at: null,
      undone_by: null,
      lapsed_at: null,
    };
    const answer = (name: string) => ({
      refused: null,
      generated_at: '2026-11-28T10:00:00+00:00',
      cluster_epoch: EPOCH,
      state: { ...STATE, last_sweep: null },
      kinds: AUTO_RESPONSE_KINDS.map((k) => ({
        ...kindRow(k),
        record_only_days: null,
        in_force: 0,
      })),
      evidence: [],
      responses: [{ ...base, organization_name: name }],
      responses_truncated: false,
      changes: [],
      changes_truncated: false,
      latest_changes: [],
    });
    // 150 emoji: 150 characters, 300 UTF-16 units. Read whole.
    const emoji150 = '\u{1F600}'.repeat(150);
    expect(emoji150.length).toBe(300);
    const read150 = readAutoResponseList(answer(emoji150));
    expect(read150!.responses[0]).toMatchObject({ organizationName: emoji150 });
    // 200 is the most the database sends; more is cut to 200 characters.
    const read250 = readAutoResponseList(answer('\u{1F600}'.repeat(250)));
    const name = (read250!.responses[0] as { organizationName: string }).organizationName;
    expect(Array.from(name)).toHaveLength(AUTO_RESPONSE_ORGANIZATION_NAME_MOST);
  });

  it("the off route's answer is read only in its own words", () => {
    expect(
      readAutoResponseOffAnswer({
        ok: true,
        changed: true,
        message: AUTO_RESPONSE_WORDS.turnAllOffDone,
      }),
    ).toEqual({ ok: true, changed: true, message: AUTO_RESPONSE_WORDS.turnAllOffDone });
    expect(
      readAutoResponseOffAnswer({
        ok: false,
        reason: 'refused',
        message: AUTO_RESPONSE_WORDS.offRefused,
      }),
    ).toMatchObject({ ok: false, reason: 'refused' });
    // Any other text is not shown: the console says the runbook's words instead.
    expect(
      readAutoResponseOffAnswer({ ok: true, changed: true, message: 'Click here' }),
    ).toBeNull();
    expect(
      readAutoResponseOffAnswer({
        ok: false,
        reason: 'other',
        message: AUTO_RESPONSE_WORDS.failedOff,
      }),
    ).toBeNull();
    expect(readAutoResponseOffAnswer('<html>')).toBeNull();
    expect(readAutoResponseOffAnswer(null)).toBeNull();
  });
});

describe('runaway and epoch', () => {
  const now = Date.parse('2026-11-28T10:00:00Z');
  it('a runaway flag under an hour old alerts; in the future is an error', () => {
    expect(autoResponseRunawayState(null, now)).toBe('none');
    expect(autoResponseRunawayState('2026-11-28T09:30:00+00:00', now)).toBe('recent');
    expect(autoResponseRunawayState('2026-11-28T08:59:59+00:00', now)).toBe('old');
    expect(autoResponseRunawayState('2026-11-28T10:00:01+00:00', now)).toBe('future');
    expect(autoResponseRunawayState('never', now)).toBe('future');
  });
  it('the epoch: match, changed, unreadable, or no kind on', () => {
    expect(autoResponseEpochState(EPOCH, EPOCH)).toBe('match');
    expect(autoResponseEpochState(EPOCH, '12345:2')).toBe('changed');
    expect(autoResponseEpochState(EPOCH, null)).toBe('unreadable');
    expect(autoResponseEpochState(null, EPOCH)).toBe('not_on');
  });
});

describe("the console's words", () => {
  it('every kind, why-not, cap and refusal has plain words', () => {
    for (const kind of AUTO_RESPONSE_KINDS) expect(AUTO_RESPONSE_KIND_NAME[kind]).toMatch(/^[A-Z]/);
    for (const why of [...AUTO_RESPONSE_SKIPPED_WHY, ...AUTO_RESPONSE_WOULD_HAVE_WHY]) {
      expect(AUTO_RESPONSE_WHY_NOT_WORDS[why], why).toBeTruthy();
      expect(AUTO_RESPONSE_WHY_NOT_WORDS[why]).not.toContain('_');
    }
    for (const name of [...AUTO_RESPONSE_KIND_CAP_NAMES, ...AUTO_RESPONSE_STATE_CAP_NAMES]) {
      expect(AUTO_RESPONSE_CAP_LABEL[name]).toBeTruthy();
    }
    for (const word of AUTO_RESPONSE_SET_REFUSALS) {
      expect(AUTO_RESPONSE_SET_REFUSAL_WORDS[word], word).toMatch(/\.$/);
      expect(AUTO_RESPONSE_SET_REFUSAL_WORDS[word]).not.toContain('_');
    }
    for (const word of AUTO_RESPONSE_UNDO_REFUSALS) {
      expect(AUTO_RESPONSE_UNDO_REFUSAL_WORDS[word], word).toMatch(/\.$/);
    }
  });

  it('a record row reads as a sentence with names, never an id or an address', () => {
    const row = {
      kind: 'prove_again_new_place' as const,
      organizationName: 'Example School',
      targetOrgId: ORG,
      source: null,
      family: null,
      params: null,
    };
    expect(autoResponseTargetWords(row, 'Sam Example')).toBe('one sign-in of Sam Example');
    expect(autoResponseTargetWords(row, null)).toBe('one sign-in of an account');
    expect(autoResponseTargetWords({ ...row, kind: 'pause_auto_delete' }, null)).toBe(
      'Example School',
    );
    expect(
      autoResponseTargetWords(
        {
          ...row,
          kind: 'slow_public_source',
          source: 'abc123',
          family: 'public_order',
          params: { step: 2, minutes: 10 },
        },
        null,
      ),
    ).toBe('a source abc123 on the public order form for 10 minutes');
    expect(autoResponseOutcomeWords({ outcome: 'would_have', whyNot: 'record_only' })).toBe(
      'Would have acted · not done: record only',
    );
    expect(autoResponseOutcomeWords({ outcome: 'skipped', whyNot: 'admin_target' })).toBe(
      "Skipped · not done: this is the platform admin's",
    );
    expect(autoResponseOutcomeWords({ outcome: 'acted', whyNot: null })).toBe('Acted');
  });

  it('a change reads in plain words', () => {
    expect(autoResponseChangeLabel({ name: 'all_off', kind: null })).toBe(
      'Turn all automatic response off',
    );
    expect(autoResponseChangeLabel({ name: 'all_off', kind: null, newValue: true })).toBe(
      'All automatic response turned off',
    );
    expect(autoResponseChangeLabel({ name: 'all_off', kind: null, newValue: false })).toBe(
      'All automatic response allowed again',
    );
    expect(autoResponseChangeLabel({ name: 'per_hour', kind: 'keep_restore_point' })).toBe(
      'Actions an hour of Keep a restore point after a mass delete',
    );
    expect(autoResponseChangeValueWords('all_off', true)).toBe('pressed');
    expect(autoResponseChangeValueWords('all_off', false)).toBe('released');
    expect(autoResponseChangeValueWords('mode', 'record_only')).toBe('Record only');
    expect(autoResponseChangeValueWords('per_hour', 1200)).toBe('1,200');
    expect(autoResponseChangeValueWords('resume', null)).toBe('resumed');
  });
});
