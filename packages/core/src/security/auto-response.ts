/**
 * AUTOMATIC RESPONSE (security tools part 5, stage 5), the pure half of the
 * foundation (release S5-R1). NOTHING ACTS IN THIS RELEASE.
 *
 * The database half is migration 0484 (platform_auto_response_*). This module
 * holds what the website and its tests share and what does no I/O: the eight
 * kinds of action as the migration seeds them (their pools, longest lives,
 * signal words, target shapes, default caps and ranges), the mode names and
 * every fixed word the functions answer with, the text an "on" is signed over
 * (version 2, with the database's epoch), what each console change needs (a
 * fresh code, a typed word), the readers that check the database's answers
 * against the contract's shape, and the console's plain words.
 *
 * auto-response.parity.test.ts reads the newest definition of each function
 * across every migration and holds these facts equal to the database's, so
 * the two cannot drift.
 *
 * Never an email, an address, a name or typed words: the record keeps none,
 * and nothing here builds one.
 */

/* ───────────────────────────────── the kinds ───────────────────────────────── */

/** The eight kinds, in the design's order (the order kinds_read and list answer in). */
export const AUTO_RESPONSE_KINDS = [
  'end_unexplained_session',
  'slow_public_source',
  'prove_again_new_place',
  'prove_again_export_burst',
  'keep_restore_point',
  'pause_auto_delete',
  'hold_invites_after_not_me',
  'require_code_after_not_me',
] as const;
export type AutoResponseKind = (typeof AUTO_RESPONSE_KINDS)[number];

export function isAutoResponseKind(value: unknown): value is AutoResponseKind {
  return typeof value === 'string' && (AUTO_RESPONSE_KINDS as readonly string[]).includes(value);
}

/** source: D1; people: I2, I1, I5; preserve: R1, R2; own: E4, H2 (in no pool). */
export type AutoResponsePool = 'source' | 'people' | 'preserve' | 'own';
export type AutoResponseTarget =
  'session' | 'source' | 'account' | 'restore_point' | 'organization' | 'invite_set';
export type AutoResponseAction =
  | 'end_session'
  | 'slow_public_source'
  | 'prove_again'
  | 'keep_restore_point'
  | 'pause_auto_delete'
  | 'hold_invites'
  | 'require_code_7d';

export interface AutoResponseKindFacts {
  /** The design's label (I2, D1, I1, I5, R1, R2, E4, H2). */
  label: string;
  action: AutoResponseAction;
  target: AutoResponseTarget;
  pool: AutoResponsePool;
  /** The longest life in seconds, written in the decide function (a migration raises it, nothing else). */
  maxLifeSeconds: number;
  /** The fixed words that fire it (decide refuses any other: not_a_signal). */
  reasons: readonly string[];
  /** A preservation stays in force whatever the mode, all-off, the host setting or the signature. */
  preservation: boolean;
  /** Never in force: it acts once (end_unexplained_session). */
  singleAct: boolean;
  /**
   * The web always names the organization (CONTRACT 4, requirement 5): the
   * organization cap of I1 and I5 counts only what is passed, and E4's and
   * H2's hour is the reporting account's organization's.
   */
  organizationRequired: boolean;
  /**
   * Its action asks the account for its authenticator code (design 4.2: I1,
   * I5, H2). An account with no second step cannot answer one, so the web
   * passes the skip `no_second_factor` for it and the record counts it.
   */
  secondStepOnly: boolean;
}

/** The kinds as 0484's decide constant (c_kinds) holds them. */
export const AUTO_RESPONSE_KIND_FACTS: Readonly<Record<AutoResponseKind, AutoResponseKindFacts>> = {
  end_unexplained_session: {
    label: 'I2',
    action: 'end_session',
    target: 'session',
    pool: 'people',
    maxLifeSeconds: 0,
    reasons: ['passkey_unexplained_sign_in'],
    preservation: false,
    singleAct: true,
    organizationRequired: false,
    secondStepOnly: false,
  },
  slow_public_source: {
    label: 'D1',
    action: 'slow_public_source',
    target: 'source',
    pool: 'source',
    maxLifeSeconds: 900,
    reasons: [
      'public_order_paused',
      'public_return_paused',
      'public_catalog_paused',
      'share_link_paused',
      'unsubscribe_paused',
      'support_paused',
      'isbn_lookup_paused',
    ],
    preservation: false,
    singleAct: false,
    organizationRequired: false,
    secondStepOnly: false,
  },
  prove_again_new_place: {
    label: 'I1',
    action: 'prove_again',
    target: 'session',
    pool: 'people',
    maxLifeSeconds: 86_400,
    reasons: ['sign_in_new_device', 'sign_in_new_country'],
    preservation: false,
    singleAct: false,
    organizationRequired: true,
    secondStepOnly: true,
  },
  prove_again_export_burst: {
    label: 'I5',
    action: 'prove_again',
    target: 'account',
    pool: 'people',
    maxLifeSeconds: 3_600,
    reasons: ['security.export_rate_limited'],
    preservation: false,
    singleAct: false,
    organizationRequired: true,
    secondStepOnly: true,
  },
  keep_restore_point: {
    label: 'R1',
    action: 'keep_restore_point',
    target: 'restore_point',
    pool: 'preserve',
    maxLifeSeconds: 2_592_000,
    reasons: ['mass_mutation'],
    preservation: true,
    singleAct: false,
    organizationRequired: true,
    secondStepOnly: false,
  },
  pause_auto_delete: {
    label: 'R2',
    action: 'pause_auto_delete',
    target: 'organization',
    pool: 'preserve',
    maxLifeSeconds: 604_800,
    reasons: ['mass_mutation'],
    preservation: true,
    singleAct: false,
    organizationRequired: true,
    secondStepOnly: false,
  },
  hold_invites_after_not_me: {
    label: 'E4',
    action: 'hold_invites',
    target: 'invite_set',
    pool: 'own',
    maxLifeSeconds: 604_800,
    reasons: ['sign_in_not_me'],
    preservation: false,
    singleAct: false,
    organizationRequired: true,
    secondStepOnly: false,
  },
  require_code_after_not_me: {
    label: 'H2',
    action: 'require_code_7d',
    target: 'account',
    pool: 'own',
    maxLifeSeconds: 604_800,
    reasons: ['sign_in_not_me'],
    preservation: false,
    singleAct: false,
    organizationRequired: true,
    secondStepOnly: true,
  },
};

export function isAutoResponsePreservation(kind: AutoResponseKind): boolean {
  return AUTO_RESPONSE_KIND_FACTS[kind].preservation;
}

/**
 * The public form families a source may be slowed on (0484's c_families):
 * never password_reset or sign_in_alert, the platform admin's own way back
 * in, nor the public API or webhooks.
 */
export const AUTO_RESPONSE_FAMILIES = [
  'public_order',
  'public_return',
  'public_catalog',
  'share_link',
  'unsubscribe',
  'support',
  'isbn_lookup',
] as const;
export type AutoResponseFamily = (typeof AUTO_RESPONSE_FAMILIES)[number];

/** A source's chain: 5, then 10, then 15 minutes. */
export const AUTO_RESPONSE_SOURCE_STEPS = [
  { step: 1, minutes: 5 },
  { step: 2, minutes: 10 },
  { step: 3, minutes: 15 },
] as const;

/** What the in-force read takes for each kind (0484's in_force; R1 also with object_id). */
export const AUTO_RESPONSE_IN_FORCE_KEYS: Readonly<
  Record<AutoResponseKind, ReadonlyArray<readonly string[]>>
> = {
  end_unexplained_session: [['session_id']],
  slow_public_source: [['family', 'source_hash']],
  prove_again_new_place: [['session_id']],
  prove_again_export_burst: [['user_id']],
  keep_restore_point: [['organization_id'], ['object_id', 'organization_id']],
  pause_auto_delete: [['organization_id']],
  hold_invites_after_not_me: [['user_id']],
  require_code_after_not_me: [['user_id']],
};

/* ───────────────────────────────── the caps ───────────────────────────────── */

export const AUTO_RESPONSE_KIND_CAP_NAMES = [
  'per_hour',
  'per_target_day',
  'life_seconds',
  'rows_per_hour',
] as const;
export type AutoResponseKindCapName = (typeof AUTO_RESPONSE_KIND_CAP_NAMES)[number];

export const AUTO_RESPONSE_STATE_CAP_NAMES = [
  'source_per_hour',
  'people_per_hour',
  'org_people_per_day',
  'preserve_runaway_per_hour',
] as const;
export type AutoResponseStateCapName = (typeof AUTO_RESPONSE_STATE_CAP_NAMES)[number];
export type AutoResponseCapName = AutoResponseKindCapName | AutoResponseStateCapName;

export function isAutoResponseKindCapName(value: unknown): value is AutoResponseKindCapName {
  return (
    typeof value === 'string' && (AUTO_RESPONSE_KIND_CAP_NAMES as readonly string[]).includes(value)
  );
}
export function isAutoResponseStateCapName(value: unknown): value is AutoResponseStateCapName {
  return (
    typeof value === 'string' &&
    (AUTO_RESPONSE_STATE_CAP_NAMES as readonly string[]).includes(value)
  );
}

type KindCaps = Readonly<Record<AutoResponseKindCapName, number>>;
type Range = readonly [number, number];

/** Each kind's caps as 0484 seeds them. */
export const AUTO_RESPONSE_KIND_CAP_DEFAULTS: Readonly<Record<AutoResponseKind, KindCaps>> = {
  end_unexplained_session: { per_hour: 3, per_target_day: 1, life_seconds: 0, rows_per_hour: 200 },
  slow_public_source: { per_hour: 100, per_target_day: 3, life_seconds: 900, rows_per_hour: 60 },
  prove_again_new_place: {
    per_hour: 20,
    per_target_day: 3,
    life_seconds: 86_400,
    rows_per_hour: 200,
  },
  prove_again_export_burst: {
    per_hour: 10,
    per_target_day: 2,
    life_seconds: 3_600,
    rows_per_hour: 200,
  },
  keep_restore_point: {
    per_hour: 3,
    per_target_day: 1,
    life_seconds: 2_592_000,
    rows_per_hour: 200,
  },
  pause_auto_delete: { per_hour: 3, per_target_day: 1, life_seconds: 604_800, rows_per_hour: 200 },
  hold_invites_after_not_me: {
    per_hour: 50,
    per_target_day: 1,
    life_seconds: 604_800,
    rows_per_hour: 200,
  },
  require_code_after_not_me: {
    per_hour: 50,
    per_target_day: 1,
    life_seconds: 604_800,
    rows_per_hour: 200,
  },
};

/** The ranges the setter holds each kind's caps to (0484's c_kind_ranges). */
export const AUTO_RESPONSE_KIND_CAP_RANGES: Readonly<
  Record<AutoResponseKind, Readonly<Record<AutoResponseKindCapName, Range>>>
> = {
  end_unexplained_session: {
    per_hour: [0, 10],
    per_target_day: [0, 3],
    life_seconds: [0, 0],
    rows_per_hour: [10, 1000],
  },
  slow_public_source: {
    per_hour: [0, 200],
    per_target_day: [0, 3],
    life_seconds: [60, 900],
    rows_per_hour: [10, 1000],
  },
  prove_again_new_place: {
    per_hour: [0, 200],
    per_target_day: [0, 5],
    life_seconds: [600, 86_400],
    rows_per_hour: [10, 1000],
  },
  prove_again_export_burst: {
    per_hour: [0, 50],
    per_target_day: [0, 5],
    life_seconds: [300, 3_600],
    rows_per_hour: [10, 1000],
  },
  keep_restore_point: {
    per_hour: [0, 10],
    per_target_day: [0, 2],
    life_seconds: [86_400, 2_592_000],
    rows_per_hour: [10, 1000],
  },
  pause_auto_delete: {
    per_hour: [0, 10],
    per_target_day: [0, 2],
    life_seconds: [86_400, 604_800],
    rows_per_hour: [10, 1000],
  },
  hold_invites_after_not_me: {
    per_hour: [0, 100],
    per_target_day: [0, 2],
    life_seconds: [3_600, 604_800],
    rows_per_hour: [10, 1000],
  },
  require_code_after_not_me: {
    per_hour: [0, 100],
    per_target_day: [0, 2],
    life_seconds: [3_600, 604_800],
    rows_per_hour: [10, 1000],
  },
};

/** The pools' caps as 0484 seeds the state row. */
export const AUTO_RESPONSE_STATE_CAP_DEFAULTS: Readonly<Record<AutoResponseStateCapName, number>> =
  {
    source_per_hour: 250,
    people_per_hour: 20,
    org_people_per_day: 10,
    preserve_runaway_per_hour: 100,
  };

/** The ranges the setter holds the pools' caps to (0484's c_state_ranges). */
export const AUTO_RESPONSE_STATE_CAP_RANGES: Readonly<Record<AutoResponseStateCapName, Range>> = {
  source_per_hour: [250, 1000],
  people_per_hour: [0, 100],
  org_people_per_day: [0, 50],
  preserve_runaway_per_hour: [50, 200],
};

/** The decide constants for the two "not me" kinds: the flag (acts) and the ceiling (stops the hour). */
export const AUTO_RESPONSE_OWN_FLAG = 200;
export const AUTO_RESPONSE_OWN_CEILING = 1000;

/** How long a kind must be record only before it may go on, and the gap between two switch-ons. */
export const AUTO_RESPONSE_RECORD_ONLY_DAYS = 7;
export const AUTO_RESPONSE_ONE_AT_A_TIME_HOURS = 72;
/** The most allowlist addresses decide and in_force read, and admin network hashes decide takes. */
export const AUTO_RESPONSE_ADMIN_EMAILS_MOST = 20;
export const AUTO_RESPONSE_ADMIN_NETWORKS_MOST = 50;
/** A runaway flag is alerted on while it is less than this old. */
export const AUTO_RESPONSE_RUNAWAY_ALERT_MS = 60 * 60 * 1000;

/* ───────────────────────────────── modes and words ───────────────────────────────── */

export const AUTO_RESPONSE_MODES = ['off', 'record_only', 'on'] as const;
export type AutoResponseMode = (typeof AUTO_RESPONSE_MODES)[number];
export function isAutoResponseMode(value: unknown): value is AutoResponseMode {
  return typeof value === 'string' && (AUTO_RESPONSE_MODES as readonly string[]).includes(value);
}
const MODE_RANK: Readonly<Record<AutoResponseMode, number>> = { off: 0, record_only: 1, on: 2 };

export const AUTO_RESPONSE_OUTCOMES = ['acted', 'would_have', 'skipped'] as const;
export type AutoResponseOutcome = (typeof AUTO_RESPONSE_OUTCOMES)[number];

/** decide's refusals: nothing written. */
export const AUTO_RESPONSE_DECIDE_REFUSALS = [
  'not_an_ask',
  'not_a_kind',
  'not_a_signal',
  'not_a_target',
  'not_params',
  'not_a_life',
  'not_web',
  'no_state',
  'no_kind',
] as const;
export type AutoResponseDecideRefusal = (typeof AUTO_RESPONSE_DECIDE_REFUSALS)[number];

/** Why a decision was skipped (kind_off is an answer only, never a row). */
export const AUTO_RESPONSE_SKIPPED_WHY = [
  'kind_off',
  'admin_target',
  'cannot_tell',
  'duplicate',
  'cap_target',
  'cap_org',
  'no_second_factor',
  'not_eligible',
  'org_mismatch',
] as const;
/** Why a decision would have acted and did not: the caps, then the four gates. */
export const AUTO_RESPONSE_WOULD_HAVE_WHY = [
  'record_only',
  'all_off',
  'not_armed',
  'signature_invalid',
  'kind_tripped',
  'cap_kind_hour',
  'cap_pool',
  'cap_runaway',
  'shadow_cap_kind_hour',
  'shadow_cap_pool',
  'shadow_cap_runaway',
] as const;
export type AutoResponseWhyNot =
  (typeof AUTO_RESPONSE_SKIPPED_WHY)[number] | (typeof AUTO_RESPONSE_WOULD_HAVE_WHY)[number];

/** The setter's refusals. */
export const AUTO_RESPONSE_SET_REFUSALS = [
  'no_actor',
  'not_a_name',
  'not_a_kind',
  'not_a_value',
  'out_of_range',
  'unknown_actor',
  'no_state',
  'no_kind',
  'changed_by_someone_else',
  'unchanged',
  'not_tripped',
  'step_up_stale',
  'all_off',
  'record_only_too_short',
  'no_review',
  'one_at_a_time',
  'no_signature',
  'not_a_signature',
  'not_a_change',
  'no_epoch',
] as const;
export type AutoResponseSetRefusal = (typeof AUTO_RESPONSE_SET_REFUSALS)[number];

export const AUTO_RESPONSE_UNDO_REFUSALS = [
  'no_actor',
  'unknown_actor',
  'step_up_stale',
  'not_a_response',
  'not_acted',
  'already_undone',
] as const;
export type AutoResponseUndoRefusal = (typeof AUTO_RESPONSE_UNDO_REFUSALS)[number];

export const AUTO_RESPONSE_FOLLOWUP_REFUSALS = [
  'not_a_response',
  'not_a_step',
  'not_detail',
  'not_acted',
  'already_undone',
  'expired',
  'already_applied',
  'too_many_failures',
] as const;
export type AutoResponseFollowupRefusal = (typeof AUTO_RESPONSE_FOLLOWUP_REFUSALS)[number];

/** The fixed words a follow-up's detail may hold beside booleans and counts. */
export const AUTO_RESPONSE_FOLLOWUP_WORDS = [
  'timeout',
  'not_found',
  'gone',
  'refused',
  'unavailable',
  'conflict',
  'error',
] as const;

export const AUTO_RESPONSE_IN_FORCE_REFUSALS = ['not_a_kind', 'not_a_target'] as const;
export const AUTO_RESPONSE_IN_FORCE_WHY_NOT = [
  'single_act',
  'no_state',
  'no_kind',
  'kind_not_on',
  'epoch_changed',
  'all_off',
  'cannot_tell',
  'admin_target',
  'none',
] as const;
export type AutoResponseInForceWhyNot = (typeof AUTO_RESPONSE_IN_FORCE_WHY_NOT)[number];

export const AUTO_RESPONSE_LIST_REFUSALS = ['not_a_kind', 'not_an_outcome', 'no_state'] as const;

/** A review is named REVIEW-<four digits>, with an optional sequence (never a name or a host). */
export const AUTO_RESPONSE_REVIEW_REF = /^REVIEW-[0-9]{4}(-[0-9]{1,3})?$/;
/** The database's epoch: system identifier and timeline, digits:digits. */
export const AUTO_RESPONSE_CLUSTER_EPOCH = /^[0-9]{1,20}:[0-9]{1,10}$/;
/** The server's signature of an on: 64 lowercase hex digits. */
export const AUTO_RESPONSE_SIGNATURE = /^[0-9a-f]{64}$/;
const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ANY_UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const SOURCE_HASH = /^[0-9a-f]{32}$/;
/** The time an on is signed at: UTC, whole milliseconds, as the database's to_char writes it. */
const SIGNED_AT = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/;

/** The words typed to release all-off and to undo everything in force. */
export const AUTO_RESPONSE_ARM_WORD = 'ARM';
export const AUTO_RESPONSE_UNDO_ALL_WORD = 'UNDO';

/* ───────────────────────────────── the signature ───────────────────────────────── */

/** The version the signed text names; the database writes the same prefix. */
export const AUTO_RESPONSE_SIGNED_PREFIX = 'auto-response/mode/v2';
/** The label the signing key is derived under (HMAC of CRON_SECRET over it): its own purpose. */
export const AUTO_RESPONSE_MODE_KEY_LABEL = 'auto-response/mode-key/v1';

export interface AutoResponseSignedFields {
  kind: string;
  /** The time the on was signed at: UTC, whole milliseconds (YYYY-MM-DDTHH:MM:SS.mmmZ). */
  changedAt: string;
  actorUserId: string;
  changeId: string;
  /** The database's epoch NOW (kinds_read's cluster_epoch): a restore changes it. */
  clusterEpoch: string;
}

/**
 * The text an on is signed over, exactly as the database's kinds_read and
 * in_force write it (their kind_signed_payload), or null when a field is not
 * of its shape. Version 2 ends with the database's current epoch, so after a
 * restore into another cluster or a point-in-time recovery the stored
 * signature no longer verifies (CONTRACT section 5).
 */
export function autoResponseSignedPayload(fields: AutoResponseSignedFields): string | null {
  const { kind, changedAt, actorUserId, changeId, clusterEpoch } = fields;
  if (!isAutoResponseKind(kind)) return null;
  if (typeof changedAt !== 'string' || !SIGNED_AT.test(changedAt)) return null;
  if (!LOWER_UUID.test(actorUserId) || !LOWER_UUID.test(changeId)) return null;
  if (typeof clusterEpoch !== 'string' || !AUTO_RESPONSE_CLUSTER_EPOCH.test(clusterEpoch)) {
    return null;
  }
  return [
    AUTO_RESPONSE_SIGNED_PREFIX,
    kind,
    'on',
    changedAt,
    actorUserId,
    changeId,
    clusterEpoch,
  ].join('|');
}

/** The parts of a signed text, or null when it is not version 2 of its exact shape. */
export function parseAutoResponseSignedPayload(text: unknown): AutoResponseSignedFields | null {
  if (typeof text !== 'string' || text.length > 300) return null;
  const parts = text.split('|');
  if (parts.length !== 7) return null;
  const [prefix, kind, mode, changedAt, actorUserId, changeId, clusterEpoch] = parts as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  if (prefix !== AUTO_RESPONSE_SIGNED_PREFIX || mode !== 'on') return null;
  const fields = { kind, changedAt, actorUserId, changeId, clusterEpoch };
  return autoResponseSignedPayload(fields) === text ? fields : null;
}

/**
 * A timestamp from the database (a timestamptz as PostgREST writes it) as the
 * signed text's form, or null when it does not carry whole milliseconds.
 */
export function autoResponseSignedTime(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  // The fraction as written: more than three digits must be zeros past the third.
  const fraction = /\.(\d+)(?=[Z+-]|$)/.exec(value)?.[1] ?? '';
  if (fraction.length > 3 && !/^0+$/.test(fraction.slice(3))) return null;
  return new Date(ms).toISOString();
}

/* ───────────────────────────────── what a change needs ───────────────────────────────── */

export interface AutoResponseChangeNeeds {
  /** False: the console does not offer it (the same mode, or on from anything but record only). */
  offered: boolean;
  /** A fresh authenticator code (the setter's step-up: 15 minutes). */
  freshCode: boolean;
  /** The kind's name typed out (an on). */
  typedKind: boolean;
  /** A review reference REVIEW-nnnn (an on). */
  review: boolean;
}

/**
 * What a mode change needs, by the setter's rules: an on needs a fresh code,
 * the typed kind name and a review, and only from record only; off to record
 * only is one tap; lowering is one tap, except for a preservation, whose
 * lowering is the data-loss direction and needs a fresh code (R2-S2).
 */
export function autoResponseModeChangeNeeds(
  kind: AutoResponseKind,
  from: AutoResponseMode,
  to: AutoResponseMode,
): AutoResponseChangeNeeds {
  const none = { offered: false, freshCode: false, typedKind: false, review: false };
  if (from === to) return none;
  if (to === 'on') {
    return from === 'record_only'
      ? { offered: true, freshCode: true, typedKind: true, review: true }
      : none;
  }
  if (MODE_RANK[to] > MODE_RANK[from]) {
    // off to record_only: one tap (the setter takes it under its lock, no code).
    return { offered: true, freshCode: false, typedKind: false, review: false };
  }
  return {
    offered: true,
    freshCode: isAutoResponsePreservation(kind),
    typedKind: false,
    review: false,
  };
}

/**
 * Whether a cap change needs a fresh code: raising any cap does (the unsafe
 * direction); lowering does only for a preservation's caps and the
 * preservations' runaway bound (R2-S2). Equal values are not a change.
 */
export function autoResponseCapChangeNeedsCode(
  kind: AutoResponseKind | null,
  name: AutoResponseCapName,
  from: number,
  to: number,
): boolean {
  if (to > from) return true;
  if (to === from) return false;
  return (
    name === 'preserve_runaway_per_hour' || (kind !== null && isAutoResponsePreservation(kind))
  );
}

/** Undoing a preservation lets a deletion go ahead: a fresh code. Lifting a restriction: none. */
export function autoResponseUndoNeedsCode(kind: AutoResponseKind): boolean {
  return isAutoResponsePreservation(kind);
}

/** The cap's range, or null for a name the kind (or the state) does not have. */
export function autoResponseCapRange(
  kind: AutoResponseKind | null,
  name: AutoResponseCapName,
): Range | null {
  if (kind === null) {
    return isAutoResponseStateCapName(name) ? AUTO_RESPONSE_STATE_CAP_RANGES[name] : null;
  }
  return isAutoResponseKindCapName(name) ? AUTO_RESPONSE_KIND_CAP_RANGES[kind][name] : null;
}

/* ───────────────────────────────── the ask ───────────────────────────────── */

/** What a detector asks the decision module (the web's names; decide.ts maps them). */
export interface AutoResponseAsk {
  kind: AutoResponseKind;
  signalReason: string;
  /** A row id (uuid), or `<reason>|YYYY-MM-DDTHH:MMZ` (autoResponseMinuteRef). */
  signalRef: string;
  targetUserId?: string | null;
  targetSessionId?: string | null;
  targetOrgId?: string | null;
  targetObjectId?: string | null;
  targetSourceHash?: string | null;
  family?: string | null;
  /** A source's step of its chain; every other kind none. */
  params?: { step: number; minutes: number } | null;
  lifeSeconds: number;
  /** The web found the target not eligible (no authenticator, not on a plan that has it). */
  skip?: 'no_second_factor' | 'not_eligible' | null;
}

const ASK_KEYS = new Set([
  'kind',
  'signalReason',
  'signalRef',
  'targetUserId',
  'targetSessionId',
  'targetOrgId',
  'targetObjectId',
  'targetSourceHash',
  'family',
  'params',
  'lifeSeconds',
  'skip',
]);

/** `<reason>|YYYY-MM-DDTHH:MMZ`, the whole UTC minute of `at`. */
export function autoResponseMinuteRef(reason: string, at: Date): string {
  return `${reason}|${at.toISOString().slice(0, 16)}Z`;
}

const MINUTE_REF =
  /^([a-z][a-z0-9_.]{0,63})[|]([0-9]{4}-[0-9]{2}-[0-9]{2})T([0-9]{2}:[0-5][0-9])Z$/;

/** The minute a minute ref names (ms), or null when it is not one. */
function minuteOfRef(ref: string, reason: string): number | null {
  const m = MINUTE_REF.exec(ref);
  if (!m || m[1] !== reason) return null;
  const ms = Date.parse(`${m[2]}T${m[3]}:00Z`);
  if (!Number.isFinite(ms)) return null;
  // Read back and written again (no 30 February, no 24:00).
  if (new Date(ms).toISOString().slice(0, 16) !== `${m[2]}T${m[3]}`) return null;
  return ms;
}

export type AutoResponseAskCheck =
  | {
      ok: true;
      /** decide's p_ask, in the database's names. */
      ask: Record<string, unknown>;
      skip: 'no_second_factor' | 'not_eligible' | null;
    }
  | { ok: false; refused: AutoResponseDecideRefusal };

export interface AutoResponseAskCheckOptions {
  /**
   * The decision module read the target account's current accepted
   * memberships when the decision ran (an invitation not accepted and an
   * act-as seat do not count) and found none. A kind whose organization is
   * the account's may then go without one: the database counts it with the
   * other decisions that name none (CONTRACT 3, R3-D1). Never a preservation
   * (its organization is its target), and never together with an
   * organization.
   */
  organizationReadNone?: boolean;
}

/**
 * Step 1 of a decision (design 2.6): the ask's shape against the kind's
 * table, by fixed formats only, as the database checks it, and more strictly
 * in one place: the organization is required where CONTRACT 4 requirement 5
 * says the web always passes it, unless the account was read and belongs to
 * none (options.organizationReadNone). A bad ask is refused with the
 * database's own word and nothing is sent.
 */
export function checkAutoResponseAsk(
  raw: unknown,
  nowMs: number,
  options: AutoResponseAskCheckOptions = {},
): AutoResponseAskCheck {
  const refuse = (refused: AutoResponseDecideRefusal) => ({ ok: false as const, refused });
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return refuse('not_an_ask');
  const a = raw as Record<string, unknown>;
  if (Object.keys(a).some((k) => !ASK_KEYS.has(k))) return refuse('not_an_ask');
  if (!isAutoResponseKind(a.kind)) return refuse('not_a_kind');
  const kind = a.kind;
  const facts = AUTO_RESPONSE_KIND_FACTS[kind];

  // The signal: one of the kind's words; a row id, or the reason and a whole minute never ahead of now.
  if (typeof a.signalReason !== 'string' || typeof a.signalRef !== 'string') {
    return refuse('not_a_signal');
  }
  const reason = a.signalReason;
  const ref = a.signalRef;
  if (!facts.reasons.includes(reason)) return refuse('not_a_signal');
  let refMinute: number | null = null;
  if (!LOWER_UUID.test(ref)) {
    refMinute = minuteOfRef(ref, reason);
    if (refMinute === null || refMinute > nowMs + 60_000) return refuse('not_a_signal');
  }

  // The target: ids of a uuid's shape (lowercased), the hash, the family; then exactly the kind's fields.
  const ids: Record<string, string | null> = {};
  for (const [key, field] of [
    ['targetUserId', 'target_user_id'],
    ['targetSessionId', 'target_session_id'],
    ['targetOrgId', 'target_org_id'],
    ['targetObjectId', 'target_object_id'],
  ] as const) {
    const v = a[key];
    if (v === undefined || v === null) {
      ids[field] = null;
      continue;
    }
    if (typeof v !== 'string' || !ANY_UUID.test(v)) return refuse('not_a_target');
    ids[field] = v.toLowerCase();
  }
  let hash: string | null = null;
  if (a.targetSourceHash !== undefined && a.targetSourceHash !== null) {
    if (typeof a.targetSourceHash !== 'string' || !SOURCE_HASH.test(a.targetSourceHash)) {
      return refuse('not_a_target');
    }
    hash = a.targetSourceHash;
  }
  let family: string | null = null;
  if (a.family !== undefined && a.family !== null) {
    if (
      typeof a.family !== 'string' ||
      !(AUTO_RESPONSE_FAMILIES as readonly string[]).includes(a.family)
    ) {
      return refuse('not_a_target');
    }
    family = a.family;
  }
  const user = ids.target_user_id ?? null;
  const session = ids.target_session_id ?? null;
  const org = ids.target_org_id ?? null;
  const object = ids.target_object_id ?? null;
  const shapeOk = (() => {
    switch (facts.target) {
      case 'session':
        return (
          user !== null && session !== null && object === null && hash === null && family === null
        );
      case 'account':
      case 'invite_set':
        return (
          user !== null && session === null && object === null && hash === null && family === null
        );
      case 'source':
        return (
          hash !== null &&
          family !== null &&
          user === null &&
          session === null &&
          org === null &&
          object === null
        );
      case 'organization':
        return (
          org !== null &&
          user === null &&
          session === null &&
          object === null &&
          hash === null &&
          family === null
        );
      case 'restore_point':
        return (
          org !== null &&
          object !== null &&
          user === null &&
          session === null &&
          hash === null &&
          family === null
        );
    }
  })();
  if (!shapeOk) return refuse('not_a_target');
  if (options.organizationReadNone === true) {
    // Only an account's own organization can be read as none, and then none is named.
    if (facts.preservation || facts.target === 'source' || org !== null) {
      return refuse('not_a_target');
    }
  } else if (facts.organizationRequired && org === null) {
    return refuse('not_a_target');
  }
  if (facts.target === 'source' && (reason !== `${family}_paused` || refMinute === null)) {
    return refuse('not_a_signal');
  }

  // The params: a source's step exactly; every other kind none.
  let params: Record<string, number> = {};
  if (a.params !== undefined && a.params !== null) {
    if (typeof a.params !== 'object' || Array.isArray(a.params)) return refuse('not_params');
    params = a.params as Record<string, number>;
  }
  if (kind === 'slow_public_source') {
    const keys = Object.keys(params).sort().join(',');
    const step = AUTO_RESPONSE_SOURCE_STEPS.find(
      (s) => s.step === params.step && s.minutes === params.minutes,
    );
    if (keys !== 'minutes,step' || !step) return refuse('not_params');
    params = { step: step.step, minutes: step.minutes };
  } else if (Object.keys(params).length > 0) {
    return refuse('not_params');
  }

  // The life: whole seconds, never past the kind's longest; a source's the minutes of its step.
  const life = a.lifeSeconds;
  if (typeof life !== 'number' || !Number.isSafeInteger(life) || life < 0 || life > 99_999_999) {
    return refuse('not_a_life');
  }
  if (life > facts.maxLifeSeconds) return refuse('not_a_life');
  if (kind === 'slow_public_source' && life !== (params.minutes ?? -1) * 60) {
    return refuse('not_a_life');
  }

  let skip: 'no_second_factor' | 'not_eligible' | null = null;
  if (a.skip !== undefined && a.skip !== null) {
    if (a.skip !== 'no_second_factor' && a.skip !== 'not_eligible') return refuse('not_web');
    skip = a.skip;
  }

  const ask: Record<string, unknown> = {
    kind,
    signal_reason: reason,
    signal_ref: ref,
  };
  for (const [field, value] of Object.entries(ids)) if (value !== null) ask[field] = value;
  if (hash !== null) ask.target_source_hash = hash;
  if (family !== null) ask.family = family;
  ask.params = params;
  ask.life_seconds = life;
  return { ok: true, ask, skip };
}

/* ───────────────────────────────── reading the answers ───────────────────────────────── */

class ShapeError extends Error {
  constructor(readonly where: string) {
    super(where);
  }
}
type Obj = Record<string, unknown>;

function obj(v: unknown, where: string): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new ShapeError(where);
  return v as Obj;
}
function arr(v: unknown, where: string): unknown[] {
  if (!Array.isArray(v)) throw new ShapeError(where);
  return v;
}
function bool(o: Obj, k: string): boolean {
  if (typeof o[k] !== 'boolean') throw new ShapeError(k);
  return o[k] as boolean;
}
function boolOrNull(o: Obj, k: string): boolean | null {
  return o[k] === null || o[k] === undefined ? null : bool(o, k);
}
function count(o: Obj, k: string): number {
  const v = o[k];
  const n = typeof v === 'string' && /^\d{1,16}$/.test(v) ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw new ShapeError(k);
  return n;
}
function countOrNull(o: Obj, k: string): number | null {
  return o[k] === null || o[k] === undefined ? null : count(o, k);
}
function time(o: Obj, k: string): string {
  const v = o[k];
  if (typeof v !== 'string' || !Number.isFinite(Date.parse(v))) throw new ShapeError(k);
  return v;
}
function timeOrNull(o: Obj, k: string): string | null {
  return o[k] === null || o[k] === undefined ? null : time(o, k);
}
function uuidOrNull(o: Obj, k: string): string | null {
  const v = o[k];
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string' || !LOWER_UUID.test(v)) throw new ShapeError(k);
  return v;
}
function wordOrNull<T extends string>(o: Obj, k: string, words: readonly T[]): T | null {
  const v = o[k];
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string' || !(words as readonly string[]).includes(v)) throw new ShapeError(k);
  return v as T;
}
/** Characters as the database counts them (code points), never UTF-16 units. */
function chars(v: string): number {
  return Array.from(v).length;
}
function textOrNull(o: Obj, k: string, max: number, re?: RegExp): string | null {
  const v = o[k];
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string' || chars(v) > max || (re && !re.test(v))) throw new ShapeError(k);
  return v;
}
/**
 * Free text someone else typed (an organization's name): its first `max`
 * characters, never a refusal of the row for its length. Cleaning for the
 * screen is the console's (the web strips hidden and direction characters).
 */
function shownTextOrNull(o: Obj, k: string, max: number): string | null {
  const v = o[k];
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string') throw new ShapeError(k);
  return chars(v) > max ? Array.from(v).slice(0, max).join('') : v;
}

function attempt<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch {
    return null;
  }
}

function kindCaps(v: unknown): Record<AutoResponseKindCapName, number> {
  const o = obj(v, 'caps');
  const out = {} as Record<AutoResponseKindCapName, number>;
  for (const name of AUTO_RESPONSE_KIND_CAP_NAMES) out[name] = count(o, name);
  return out;
}
function stateCaps(v: unknown): Record<AutoResponseStateCapName, number> {
  const o = obj(v, 'caps');
  const out = {} as Record<AutoResponseStateCapName, number>;
  for (const name of AUTO_RESPONSE_STATE_CAP_NAMES) out[name] = count(o, name);
  return out;
}

/** One kind as platform_auto_response_kinds_read gives it. */
export interface AutoResponseKindState {
  kind: AutoResponseKind;
  mode: AutoResponseMode;
  modeChangedAt: string | null;
  modeChangedBy: string | null;
  modeChangeId: string | null;
  modeSignature: string | null;
  modeEpoch: string | null;
  /** The text the on's signature covers, with the epoch now (null unless on and the epoch readable). */
  signedPayload: string | null;
  reviewRef: string | null;
  recordOnlySince: string | null;
  trippedAt: string | null;
  trippedCap: 'cap_kind_hour' | 'cap_pool' | null;
  runawayAt: string | null;
  caps: Record<AutoResponseKindCapName, number>;
}

export interface AutoResponseKindsRead {
  generatedAt: string;
  clusterEpoch: string | null;
  state: {
    allOff: boolean;
    allOffAt: string | null;
    allOffVia: 'console' | 'database' | null;
    allOffReleasedAt: string | null;
    caps: Record<AutoResponseStateCapName, number>;
    lastSweepAt: string | null;
  };
  /** The eight kinds, in AUTO_RESPONSE_KINDS's order. */
  kinds: AutoResponseKindState[];
}

/**
 * platform_auto_response_kinds_read's answer, or null when it refused or is
 * not of the contract's shape (the caller then takes nothing as on).
 */
export function readAutoResponseKindsRead(data: unknown): AutoResponseKindsRead | null {
  return attempt(() => {
    const o = obj(data, 'answer');
    if (o.refused !== null) throw new ShapeError('refused');
    const state = obj(o.state, 'state');
    const kinds = arr(o.kinds, 'kinds').map((raw) => {
      const k = obj(raw, 'kind');
      const kind = wordOrNull(k, 'kind', AUTO_RESPONSE_KINDS);
      const mode = wordOrNull(k, 'mode', AUTO_RESPONSE_MODES);
      if (kind === null || mode === null) throw new ShapeError('kind');
      return {
        kind,
        mode,
        modeChangedAt: timeOrNull(k, 'mode_changed_at'),
        modeChangedBy: uuidOrNull(k, 'mode_changed_by'),
        modeChangeId: uuidOrNull(k, 'mode_change_id'),
        modeSignature: textOrNull(k, 'mode_signature', 64, AUTO_RESPONSE_SIGNATURE),
        modeEpoch: textOrNull(k, 'mode_epoch', 31, AUTO_RESPONSE_CLUSTER_EPOCH),
        signedPayload: textOrNull(k, 'signed_payload', 300),
        reviewRef: textOrNull(k, 'review_ref', 20, AUTO_RESPONSE_REVIEW_REF),
        recordOnlySince: timeOrNull(k, 'record_only_since'),
        trippedAt: timeOrNull(k, 'tripped_at'),
        trippedCap: wordOrNull(k, 'tripped_cap', ['cap_kind_hour', 'cap_pool'] as const),
        runawayAt: timeOrNull(k, 'runaway_at'),
        caps: kindCaps(k.caps),
      };
    });
    if (kinds.map((k) => k.kind).join() !== AUTO_RESPONSE_KINDS.join()) {
      throw new ShapeError('kinds');
    }
    return {
      generatedAt: time(o, 'generated_at'),
      clusterEpoch: textOrNull(o, 'cluster_epoch', 31, AUTO_RESPONSE_CLUSTER_EPOCH),
      state: {
        allOff: bool(state, 'all_off'),
        allOffAt: timeOrNull(state, 'all_off_at'),
        allOffVia: wordOrNull(state, 'all_off_via', ['console', 'database'] as const),
        allOffReleasedAt: timeOrNull(state, 'all_off_released_at'),
        caps: stateCaps(state.caps),
        lastSweepAt: timeOrNull(state, 'last_sweep_at'),
      },
      kinds,
    };
  });
}

export interface AutoResponseDecideAnswer {
  refused: AutoResponseDecideRefusal | null;
  responseId: string | null;
  outcome: AutoResponseOutcome | null;
  whyNot: AutoResponseWhyNot | null;
  expiresAt: string | null;
  tookSlot: boolean;
  tripped: 'kind' | 'pool' | null;
  runaway: boolean;
  written: boolean;
  overflow: boolean;
  mode: AutoResponseMode | null;
  shadow: boolean | null;
}

/**
 * platform_auto_response_decide's answer, or null when it is not of the
 * contract's shape. An outcome must carry its own words: acted with no
 * why_not and a response id; would_have and skipped each with theirs.
 */
export function readAutoResponseDecideAnswer(data: unknown): AutoResponseDecideAnswer | null {
  return attempt(() => {
    const o = obj(data, 'answer');
    const refused = wordOrNull(o, 'refused', AUTO_RESPONSE_DECIDE_REFUSALS);
    const outcome = wordOrNull(o, 'outcome', AUTO_RESPONSE_OUTCOMES);
    const whyNot = wordOrNull(o, 'why_not', [
      ...AUTO_RESPONSE_SKIPPED_WHY,
      ...AUTO_RESPONSE_WOULD_HAVE_WHY,
    ] as AutoResponseWhyNot[]);
    const responseId = uuidOrNull(o, 'response_id');
    const answer: AutoResponseDecideAnswer = {
      refused,
      responseId,
      outcome,
      whyNot,
      expiresAt: timeOrNull(o, 'expires_at'),
      tookSlot: bool(o, 'took_slot'),
      tripped: wordOrNull(o, 'tripped', ['kind', 'pool'] as const),
      runaway: bool(o, 'runaway'),
      written: bool(o, 'written'),
      overflow: bool(o, 'overflow'),
      mode: wordOrNull(o, 'mode', AUTO_RESPONSE_MODES),
      shadow: boolOrNull(o, 'shadow'),
    };
    if (refused !== null) {
      if (outcome !== null || responseId !== null) throw new ShapeError('refused');
      return answer;
    }
    if (outcome === null) throw new ShapeError('outcome');
    if (outcome === 'acted') {
      if (whyNot !== null || responseId === null || answer.expiresAt === null) {
        throw new ShapeError('acted');
      }
    } else if (outcome === 'would_have') {
      if (!(AUTO_RESPONSE_WOULD_HAVE_WHY as readonly string[]).includes(whyNot ?? '')) {
        throw new ShapeError('why_not');
      }
    } else if (!(AUTO_RESPONSE_SKIPPED_WHY as readonly string[]).includes(whyNot ?? '')) {
      throw new ShapeError('why_not');
    }
    return answer;
  });
}

export interface AutoResponseInForceRow {
  responseId: string;
  decidedAt: string;
  expiresAt: string;
  objectId: string | null;
}

export interface AutoResponseInForceAnswer {
  refused: (typeof AUTO_RESPONSE_IN_FORCE_REFUSALS)[number] | null;
  inForce: boolean;
  whyNot: AutoResponseInForceWhyNot | null;
  preservation: boolean | null;
  rows: AutoResponseInForceRow[];
  kindModeChangeId: string | null;
  kindModeSignature: string | null;
  kindSignedPayload: string | null;
}

/** platform_auto_response_in_force's answer, or null when it is not of the contract's shape. */
export function readAutoResponseInForceAnswer(data: unknown): AutoResponseInForceAnswer | null {
  return attempt(() => {
    const o = obj(data, 'answer');
    const rows = arr(o.rows, 'rows').map((raw) => {
      const r = obj(raw, 'row');
      const responseId = uuidOrNull(r, 'response_id');
      if (responseId === null) throw new ShapeError('row');
      return {
        responseId,
        decidedAt: time(r, 'decided_at'),
        expiresAt: time(r, 'expires_at'),
        objectId: uuidOrNull(r, 'object_id'),
      };
    });
    const answer: AutoResponseInForceAnswer = {
      refused: wordOrNull(o, 'refused', AUTO_RESPONSE_IN_FORCE_REFUSALS),
      inForce: bool(o, 'in_force'),
      whyNot: wordOrNull(o, 'why_not', AUTO_RESPONSE_IN_FORCE_WHY_NOT),
      preservation: boolOrNull(o, 'preservation'),
      rows,
      kindModeChangeId: uuidOrNull(o, 'kind_mode_change_id'),
      kindModeSignature: textOrNull(o, 'kind_mode_signature', 64, AUTO_RESPONSE_SIGNATURE),
      kindSignedPayload: textOrNull(o, 'kind_signed_payload', 300),
    };
    if (answer.inForce && (answer.whyNot !== null || rows.length === 0)) {
      throw new ShapeError('in_force');
    }
    if (!answer.inForce && answer.refused === null && answer.whyNot === null) {
      throw new ShapeError('why_not');
    }
    return answer;
  });
}

export interface AutoResponseSetAnswer {
  changed: boolean;
  refused: AutoResponseSetRefusal | null;
  name: string | null;
  kind: AutoResponseKind | null;
  oldValue: unknown;
  newValue: unknown;
  changedAt: string | null;
  changeId: string | null;
}

/** platform_auto_response_set's answer, or null when it is not of the contract's shape. */
export function readAutoResponseSetAnswer(data: unknown): AutoResponseSetAnswer | null {
  return attempt(() => {
    const o = obj(data, 'answer');
    const answer: AutoResponseSetAnswer = {
      changed: bool(o, 'changed'),
      refused: wordOrNull(o, 'refused', AUTO_RESPONSE_SET_REFUSALS),
      name: textOrNull(o, 'name', 40),
      kind: wordOrNull(o, 'kind', AUTO_RESPONSE_KINDS),
      oldValue: o.old_value ?? null,
      newValue: o.new_value ?? null,
      changedAt: timeOrNull(o, 'changed_at'),
      changeId: uuidOrNull(o, 'change_id'),
    };
    if (answer.changed === (answer.refused !== null)) throw new ShapeError('changed');
    return answer;
  });
}

export interface AutoResponseUndoAnswer {
  undone: number;
  refused: AutoResponseUndoRefusal | null;
  responseId: string | null;
  kind: AutoResponseKind | null;
  preservation: boolean | null;
  wasInForce: boolean | null;
}

/** platform_auto_response_undo's answer, or null when it is not of the contract's shape. */
export function readAutoResponseUndoAnswer(data: unknown): AutoResponseUndoAnswer | null {
  return attempt(() => {
    const o = obj(data, 'answer');
    return {
      undone: count(o, 'undone'),
      refused: wordOrNull(o, 'refused', AUTO_RESPONSE_UNDO_REFUSALS),
      responseId: uuidOrNull(o, 'response_id'),
      kind: wordOrNull(o, 'kind', AUTO_RESPONSE_KINDS),
      preservation: boolOrNull(o, 'preservation'),
      wasInForce: boolOrNull(o, 'was_in_force'),
    };
  });
}

export interface AutoResponseFollowupAnswer {
  recorded: boolean;
  refused: AutoResponseFollowupRefusal | null;
}

/** platform_auto_response_followup's answer, or null when it is not of the contract's shape. */
export function readAutoResponseFollowupAnswer(data: unknown): AutoResponseFollowupAnswer | null {
  return attempt(() => {
    const o = obj(data, 'answer');
    return {
      recorded: bool(o, 'recorded'),
      refused: wordOrNull(o, 'refused', AUTO_RESPONSE_FOLLOWUP_REFUSALS),
    };
  });
}

export interface AutoResponseSweepAnswer {
  lapsed: number;
  hashesCleared: number;
  networksPurged: number;
  more: boolean;
  busy: boolean;
}

/** platform_auto_response_sweep's answer (counts only), or null. */
export function readAutoResponseSweepAnswer(data: unknown): AutoResponseSweepAnswer | null {
  return attempt(() => {
    const o = obj(data, 'answer');
    return {
      lapsed: count(o, 'lapsed'),
      hashesCleared: count(o, 'hashes_cleared'),
      networksPurged: count(o, 'networks_purged'),
      more: bool(o, 'more'),
      busy: bool(o, 'busy'),
    };
  });
}

export interface AutoResponsePurgeAnswer {
  deleted: number;
  overflowDeleted: number;
  more: boolean;
  busy: boolean;
}

/** platform_auto_response_purge's answer (counts only), or null. */
export function readAutoResponsePurgeAnswer(data: unknown): AutoResponsePurgeAnswer | null {
  return attempt(() => {
    const o = obj(data, 'answer');
    return {
      deleted: count(o, 'deleted'),
      overflowDeleted: count(o, 'overflow_deleted'),
      more: bool(o, 'more'),
      busy: bool(o, 'busy'),
    };
  });
}

/** platform_admin_network_note's answer: whether it was noted, or null when unreadable. */
export function readAdminNetworkNoteAnswer(data: unknown): { noted: boolean } | null {
  return attempt(() => ({ noted: bool(obj(data, 'answer'), 'noted') }));
}

/* ───────────────────────────────── the console's read ───────────────────────────────── */

export interface AutoResponseListKind {
  kind: AutoResponseKind;
  mode: AutoResponseMode;
  modeChangedAt: string | null;
  modeChangedBy: string | null;
  modeEpoch: string | null;
  reviewRef: string | null;
  recordOnlySince: string | null;
  recordOnlyDays: number | null;
  trippedAt: string | null;
  trippedCap: 'cap_kind_hour' | 'cap_pool' | null;
  runawayAt: string | null;
  caps: Record<AutoResponseKindCapName, number>;
  inForce: number;
}

export interface AutoResponseEvidence {
  kind: AutoResponseKind;
  rows: number;
  acted: number;
  wouldHave: number;
  skipped: number;
  byWhyNot: Record<string, number>;
  targets: number;
  people: number;
  busiestHour: { hour: string; rows: number } | null;
  firstCapAt: string | null;
  wouldHaveTrippedAt: string | null;
  overflowDecisions: number;
}

export interface AutoResponseRecordRow {
  id: string;
  decidedAt: string;
  origin: 'automatic' | 'one_tap';
  kind: AutoResponseKind;
  signalReason: string;
  targetKind: string;
  targetUserId: string | null;
  targetOrgId: string | null;
  /** The organization's name as the database read it now (at most 200 characters). */
  organizationName: string | null;
  targetObjectId: string | null;
  /** A source as the first 6 characters of its hash while it is kept. */
  source: string | null;
  family: string | null;
  params: { step: number; minutes: number } | null;
  outcome: AutoResponseOutcome;
  whyNot: AutoResponseWhyNot | null;
  modeAtDecision: AutoResponseMode;
  armedAtDecision: boolean;
  expiresAt: string;
  inForce: boolean;
  appliedAt: string | null;
  applyFailures: number;
  undoneAt: string | null;
  undoneBy: string | null;
  lapsedAt: string | null;
}

export interface AutoResponseChange {
  id: string;
  changedAt: string;
  via: 'console' | 'database';
  actorUserId: string | null;
  name: string;
  kind: AutoResponseKind | null;
  oldValue: unknown;
  newValue: unknown;
  stepUpAt: string | null;
  reviewRef: string | null;
}

/**
 * One row of the record or of the changes that could not be read (a field of
 * a shape this build does not read). The rest of the list still shows; the
 * console says this row could not be read. Its id when that much was readable.
 */
export interface AutoResponseUnreadableRow {
  unreadable: true;
  id: string | null;
}

/** True for a row the reader could not read. */
export function isAutoResponseUnreadableRow(row: unknown): row is AutoResponseUnreadableRow {
  return (
    typeof row === 'object' && row !== null && (row as { unreadable?: unknown }).unreadable === true
  );
}

/** The most characters of an organization's name the list carries (0484 sends left(name, 200)). */
export const AUTO_RESPONSE_ORGANIZATION_NAME_MOST = 200;

export interface AutoResponseListView {
  generatedAt: string;
  clusterEpoch: string | null;
  state: {
    allOff: boolean;
    allOffAt: string | null;
    allOffBy: string | null;
    allOffVia: 'console' | 'database' | null;
    allOffReleasedAt: string | null;
    caps: Record<AutoResponseStateCapName, number>;
    lastSweepAt: string | null;
    lastSweep: { lapsed: number; hashesCleared: number; networksPurged: number } | null;
  };
  kinds: AutoResponseListKind[];
  evidence: AutoResponseEvidence[];
  /** Newest first; a row that could not be read stands in its place. */
  responses: Array<AutoResponseRecordRow | AutoResponseUnreadableRow>;
  responsesTruncated: boolean;
  changes: Array<AutoResponseChange | AutoResponseUnreadableRow>;
  changesTruncated: boolean;
  latestChanges: Array<AutoResponseChange | AutoResponseUnreadableRow>;
}

/**
 * One row read on its own: a row of a shape this build does not read is
 * that row only ("could not be read"), never the whole list. Something
 * typed by people outside the platform reaches these rows (an organization's
 * name), so one row can never blind the section.
 */
function eachRow<T>(raw: unknown, read: (row: unknown) => T): T | AutoResponseUnreadableRow {
  try {
    return read(raw);
  } catch {
    const id =
      typeof raw === 'object' && raw !== null && !Array.isArray(raw)
        ? (attempt(() => uuidOrNull(raw as Obj, 'id')) ?? null)
        : null;
    return { unreadable: true, id };
  }
}

function readChange(raw: unknown): AutoResponseChange {
  const c = obj(raw, 'change');
  const id = uuidOrNull(c, 'id');
  const via = wordOrNull(c, 'via', ['console', 'database'] as const);
  const name = textOrNull(c, 'name', 40, /^[a-z_]+$/);
  if (id === null || via === null || name === null) throw new ShapeError('change');
  return {
    id,
    changedAt: time(c, 'changed_at'),
    via,
    actorUserId: uuidOrNull(c, 'actor_user_id'),
    name,
    kind: wordOrNull(c, 'kind', AUTO_RESPONSE_KINDS),
    oldValue: c.old_value ?? null,
    newValue: c.new_value ?? null,
    stepUpAt: timeOrNull(c, 'step_up_at'),
    reviewRef: textOrNull(c, 'review_ref', 20, AUTO_RESPONSE_REVIEW_REF),
  };
}

function readRecordRow(raw: unknown): AutoResponseRecordRow {
  const r = obj(raw, 'response');
  const id = uuidOrNull(r, 'id');
  const kind = wordOrNull(r, 'kind', AUTO_RESPONSE_KINDS);
  const outcome = wordOrNull(r, 'outcome', AUTO_RESPONSE_OUTCOMES);
  const origin = wordOrNull(r, 'origin', ['automatic', 'one_tap'] as const);
  const mode = wordOrNull(r, 'mode_at_decision', AUTO_RESPONSE_MODES);
  const reason = textOrNull(r, 'signal_reason', 64, /^[a-z][a-z0-9_.]{0,63}$/);
  const targetKind = textOrNull(r, 'target_kind', 20, /^[a-z_]+$/);
  if (!id || !kind || !outcome || !origin || !mode || !reason || !targetKind) {
    throw new ShapeError('response');
  }
  let params: { step: number; minutes: number } | null = null;
  const p = obj(r.params ?? {}, 'params');
  if (Object.keys(p).length > 0) params = { step: count(p, 'step'), minutes: count(p, 'minutes') };
  const family = textOrNull(r, 'family', 32, /^[a-z_]+$/);
  return {
    id,
    decidedAt: time(r, 'decided_at'),
    origin,
    kind,
    signalReason: reason,
    targetKind,
    targetUserId: uuidOrNull(r, 'target_user_id'),
    targetOrgId: uuidOrNull(r, 'target_org_id'),
    organizationName: shownTextOrNull(r, 'organization_name', AUTO_RESPONSE_ORGANIZATION_NAME_MOST),
    targetObjectId: uuidOrNull(r, 'target_object_id'),
    source: textOrNull(r, 'source', 6, /^[0-9a-f]{1,6}$/),
    family,
    params,
    outcome,
    whyNot: wordOrNull(r, 'why_not', [
      ...AUTO_RESPONSE_SKIPPED_WHY,
      ...AUTO_RESPONSE_WOULD_HAVE_WHY,
    ] as AutoResponseWhyNot[]),
    modeAtDecision: mode,
    armedAtDecision: bool(r, 'armed_at_decision'),
    expiresAt: time(r, 'expires_at'),
    inForce: bool(r, 'in_force'),
    appliedAt: timeOrNull(r, 'applied_at'),
    applyFailures: count(r, 'apply_failures'),
    undoneAt: timeOrNull(r, 'undone_at'),
    undoneBy: uuidOrNull(r, 'undone_by'),
    lapsedAt: timeOrNull(r, 'lapsed_at'),
  };
}

/** platform_auto_response_list's answer for the console, or null when refused or unreadable. */
export function readAutoResponseList(data: unknown): AutoResponseListView | null {
  return attempt(() => {
    const o = obj(data, 'answer');
    if (o.refused !== null) throw new ShapeError('refused');
    const state = obj(o.state, 'state');
    const lastSweepRaw = state.last_sweep;
    const lastSweep =
      lastSweepRaw === null || lastSweepRaw === undefined
        ? null
        : (() => {
            const s = obj(lastSweepRaw, 'last_sweep');
            return {
              lapsed: count(s, 'lapsed'),
              hashesCleared: count(s, 'hashes_cleared'),
              networksPurged: count(s, 'networks_purged'),
            };
          })();
    const kinds = arr(o.kinds, 'kinds').map((raw) => {
      const k = obj(raw, 'kind');
      const kind = wordOrNull(k, 'kind', AUTO_RESPONSE_KINDS);
      const mode = wordOrNull(k, 'mode', AUTO_RESPONSE_MODES);
      if (kind === null || mode === null) throw new ShapeError('kind');
      return {
        kind,
        mode,
        modeChangedAt: timeOrNull(k, 'mode_changed_at'),
        modeChangedBy: uuidOrNull(k, 'mode_changed_by'),
        modeEpoch: textOrNull(k, 'mode_epoch', 31, AUTO_RESPONSE_CLUSTER_EPOCH),
        reviewRef: textOrNull(k, 'review_ref', 20, AUTO_RESPONSE_REVIEW_REF),
        recordOnlySince: timeOrNull(k, 'record_only_since'),
        recordOnlyDays: countOrNull(k, 'record_only_days'),
        trippedAt: timeOrNull(k, 'tripped_at'),
        trippedCap: wordOrNull(k, 'tripped_cap', ['cap_kind_hour', 'cap_pool'] as const),
        runawayAt: timeOrNull(k, 'runaway_at'),
        caps: kindCaps(k.caps),
        inForce: count(k, 'in_force'),
      };
    });
    if (kinds.map((k) => k.kind).join() !== AUTO_RESPONSE_KINDS.join()) {
      throw new ShapeError('kinds');
    }
    // An evidence row that cannot be read is left out: its kind shows "—".
    const evidence = (o.evidence === null ? [] : arr(o.evidence, 'evidence')).flatMap((raw) => {
      const one = attempt(() => readEvidence(raw));
      return one === null ? [] : [one];
    });
    return {
      generatedAt: time(o, 'generated_at'),
      clusterEpoch: textOrNull(o, 'cluster_epoch', 31, AUTO_RESPONSE_CLUSTER_EPOCH),
      state: {
        allOff: bool(state, 'all_off'),
        allOffAt: timeOrNull(state, 'all_off_at'),
        allOffBy: uuidOrNull(state, 'all_off_by'),
        allOffVia: wordOrNull(state, 'all_off_via', ['console', 'database'] as const),
        allOffReleasedAt: timeOrNull(state, 'all_off_released_at'),
        caps: stateCaps(state.caps),
        lastSweepAt: timeOrNull(state, 'last_sweep_at'),
        lastSweep,
      },
      kinds,
      evidence,
      responses: arr(o.responses, 'responses').map((raw) => eachRow(raw, readRecordRow)),
      responsesTruncated: bool(o, 'responses_truncated'),
      changes: arr(o.changes, 'changes').map((raw) => eachRow(raw, readChange)),
      changesTruncated: bool(o, 'changes_truncated'),
      latestChanges: arr(o.latest_changes, 'latest_changes').map((raw) => eachRow(raw, readChange)),
    };
  });
}

function readEvidence(raw: unknown): AutoResponseEvidence {
  const e = obj(raw, 'evidence');
  const kind = wordOrNull(e, 'kind', AUTO_RESPONSE_KINDS);
  if (kind === null) throw new ShapeError('evidence');
  const by = obj(e.by_why_not ?? {}, 'by_why_not');
  const byWhyNot: Record<string, number> = {};
  for (const key of Object.keys(by)) {
    if (!/^[a-z_]{1,32}$/.test(key)) throw new ShapeError('by_why_not');
    byWhyNot[key] = count(by, key);
  }
  const busy = e.busiest_hour;
  const busiestHour =
    busy === null || busy === undefined
      ? null
      : (() => {
          const b = obj(busy, 'busiest_hour');
          return { hour: time(b, 'hour'), rows: count(b, 'rows') };
        })();
  return {
    kind,
    rows: count(e, 'rows'),
    acted: count(e, 'acted'),
    wouldHave: count(e, 'would_have'),
    skipped: count(e, 'skipped'),
    byWhyNot,
    targets: count(e, 'targets'),
    people: count(e, 'people'),
    busiestHour,
    firstCapAt: timeOrNull(e, 'first_cap_at'),
    wouldHaveTrippedAt: timeOrNull(e, 'would_have_tripped_at'),
    overflowDecisions: count(e, 'overflow_decisions'),
  };
}

/* ───────────────────────────────── runaway, epoch ───────────────────────────────── */

/**
 * A kind's runaway flag, judged against the database's own now (the read's
 * generated_at): none; recent (under an hour old: alert); old; or future,
 * which is an error (the guard refuses one: R3-S1) and is alerted as such.
 */
export function autoResponseRunawayState(
  runawayAt: string | null,
  nowMs: number,
): 'none' | 'recent' | 'old' | 'future' {
  if (runawayAt === null) return 'none';
  const at = Date.parse(runawayAt);
  if (!Number.isFinite(at) || at > nowMs) return 'future';
  return nowMs - at < AUTO_RESPONSE_RUNAWAY_ALERT_MS ? 'recent' : 'old';
}

/**
 * Whether a kind that is on was set under the database's epoch now: match,
 * changed (a restore or a failover since: every on is in effect record only),
 * or unreadable (a standby, or no right to read it).
 */
export function autoResponseEpochState(
  modeEpoch: string | null,
  clusterEpoch: string | null,
): 'match' | 'changed' | 'unreadable' | 'not_on' {
  if (modeEpoch === null) return 'not_on';
  if (clusterEpoch === null) return 'unreadable';
  return modeEpoch === clusterEpoch ? 'match' : 'changed';
}

/* ───────────────────────────────── the console's words ───────────────────────────────── */

export const AUTO_RESPONSE_KIND_NAME: Readonly<Record<AutoResponseKind, string>> = {
  end_unexplained_session: 'End an unexplained sign-in',
  slow_public_source: 'Slow a public source',
  prove_again_new_place: 'Ask for the code again after a new device or country',
  prove_again_export_burst: 'Ask for the code again after many exports',
  keep_restore_point: 'Keep a restore point after a mass delete',
  pause_auto_delete: 'Pause the archive clean-up after a mass delete',
  hold_invites_after_not_me: 'Hold invites after "this was not me"',
  require_code_after_not_me: 'Ask for the code for 7 days after "this was not me"',
};

export const AUTO_RESPONSE_MODE_LABEL: Readonly<Record<AutoResponseMode, string>> = {
  off: 'Off',
  record_only: 'Record only',
  on: 'On',
};

export const AUTO_RESPONSE_FAMILY_WORDS: Readonly<Record<AutoResponseFamily, string>> = {
  public_order: 'the public order form',
  public_return: 'the public return form',
  public_catalog: 'the public catalog',
  share_link: 'a share link',
  unsubscribe: 'the unsubscribe link',
  support: 'the support form',
  isbn_lookup: 'the ISBN lookup',
};

export const AUTO_RESPONSE_WHY_NOT_WORDS: Readonly<Record<AutoResponseWhyNot, string>> = {
  kind_off: 'this kind is off',
  admin_target: "this is the platform admin's",
  cannot_tell: "could not tell whether this is the platform admin's",
  duplicate: 'already in force on this target',
  cap_target: "this target's daily limit was reached",
  cap_org: "this organization's daily limit was reached",
  no_second_factor: 'the account has no authenticator',
  not_eligible: 'the target is not eligible',
  org_mismatch: "the organization named is not the account's",
  record_only: 'record only',
  all_off: 'all automatic response is off',
  not_armed: 'the host setting is not armed',
  signature_invalid: 'the switch-on did not verify',
  kind_tripped: 'this kind is stopped: its limit was reached',
  cap_kind_hour: "this kind's hourly limit was reached",
  cap_pool: 'the shared hourly limit was reached',
  cap_runaway: 'the runaway limit across organizations was reached',
  shadow_cap_kind_hour: "would have reached this kind's hourly limit",
  shadow_cap_pool: 'would have reached the shared hourly limit',
  shadow_cap_runaway: 'would have reached the runaway limit',
};

export const AUTO_RESPONSE_CAP_LABEL: Readonly<Record<AutoResponseCapName, string>> = {
  per_hour: 'Actions an hour',
  per_target_day: 'On one target in 24 hours',
  life_seconds: 'Longest life (seconds)',
  rows_per_hour: 'Rows written an hour',
  source_per_hour: 'Source slow-downs an hour, all kinds',
  people_per_hour: 'Actions on people an hour, all kinds',
  org_people_per_day: 'Code requests in one organization a day',
  preserve_runaway_per_hour: 'Preservations an hour across organizations',
};

/** The setter's refusals in the console's words. */
export const AUTO_RESPONSE_SET_REFUSAL_WORDS: Readonly<Record<AutoResponseSetRefusal, string>> = {
  no_actor: 'Your account could not be confirmed. Nothing changed.',
  unknown_actor: 'Your account could not be confirmed. Nothing changed.',
  not_a_name: 'That is not a setting this console changes. Nothing changed.',
  not_a_kind: 'That is not a kind of automatic response. Nothing changed.',
  not_a_value: 'That value is not one this setting takes. Nothing changed.',
  out_of_range: 'That number is outside the allowed range. Nothing changed.',
  no_state: 'The automatic response settings could not be read. Nothing changed.',
  no_kind: 'That kind could not be read. Nothing changed.',
  changed_by_someone_else: 'Someone else changed this first. Nothing changed; check the page.',
  unchanged: 'It was already set that way.',
  not_tripped: 'This kind is not stopped. There is nothing to resume.',
  step_up_stale: 'This needs a fresh authenticator code.',
  all_off: 'All automatic response is off. Turn it back on first.',
  record_only_too_short: 'This kind has not been record only for 7 full days yet.',
  no_review: 'A review reference of the form REVIEW-0000 is needed.',
  one_at_a_time: 'Another kind was switched on in the last 72 hours. Switch on one kind at a time.',
  no_signature: 'The switch-on could not be signed. Nothing changed.',
  not_a_signature: 'The switch-on could not be signed. Nothing changed.',
  not_a_change: 'The switch-on could not be signed in time. Nothing changed; try again.',
  no_epoch: 'The database epoch could not be read. No kind can be switched on now.',
};

/** The undo's refusals in the console's words. */
export const AUTO_RESPONSE_UNDO_REFUSAL_WORDS: Readonly<Record<AutoResponseUndoRefusal, string>> = {
  no_actor: 'Your account could not be confirmed. Nothing was undone.',
  unknown_actor: 'Your account could not be confirmed. Nothing was undone.',
  step_up_stale: 'This needs a fresh authenticator code.',
  not_a_response: 'That action was not found.',
  not_acted: 'That decision did not act. There is nothing to undo.',
  already_undone: 'It was already undone.',
};

export const AUTO_RESPONSE_WORDS = {
  title: 'Automatic response',
  subline:
    'What the automation decided, would have done, or skipped, and the switches that control it. In this release nothing acts: no kind can be applied.',
  loading: 'Loading automatic response...',
  readFailed: 'Automatic response could not be loaded just now. Refresh to try again.',
  allOffOn: 'All automatic response: off (the switch is pressed)',
  allOffOff: 'All automatic response: not turned off',
  turnAllOff: 'Turn all automatic response off',
  turnAllOffDone: 'All automatic response is off.',
  turnAllOffAlready: 'All automatic response was already off.',
  turnBackOn: 'Turn automatic response back on',
  turnBackOnTitle: 'Turn automatic response back on?',
  turnBackOnBody:
    'Kinds that are on could act again. Actions that ended when it was turned off stay ended. Needs a fresh authenticator code.',
  hostArmed: 'Host setting: armed',
  hostNotArmed: 'Host setting: not armed',
  epochMatch: 'Database epoch: matches the switch-on',
  epochChanged:
    'Database epoch: changed since the switch-on (a restore or a failover). Every kind that is on acts as record only until it is set on again.',
  epochUnreadable: 'Database epoch: could not be read. No kind can act or be switched on.',
  epochNotOn: 'Database epoch: no kind is on',
  runawayBanner:
    'A runaway limit was met in the last hour. Check the record below; turn all automatic response off if this is not expected.',
  runawayFuture:
    'A runaway time is in the future, which should never happen. Treat it as an error and check the database.',
  trippedBanner:
    'A kind is stopped because its limit was reached. Resume it only after checking why.',
  recordOnlySince: 'Record only since',
  dayOf: (day: number) => `day ${day} of ${AUTO_RESPONSE_RECORD_ONLY_DAYS}`,
  inForceCount: (n: number) => (n === 1 ? '1 in force' : `${n} in force`),
  startRecordOnly: 'Start record only',
  turnOff: 'Turn off',
  toRecordOnly: 'Back to record only',
  switchOn: 'Switch on',
  resume: 'Resume',
  undo: 'Undo',
  undoAll: 'Undo everything in force',
  undoAllTitle: 'Undo everything in force?',
  undoAllBody:
    'Every action in force is undone, restrictions and preservations alike. Needs a fresh authenticator code.',
  raise: 'Change',
  stepUp: 'Needs a fresh authenticator code.',
  noCode: 'One tap. No code needed.',
  typeWord: (word: string) => `Type ${word} to confirm`,
  typeKind: 'Type the kind exactly to confirm',
  reviewRef: 'Review reference (REVIEW-0000)',
  switchOnBody:
    'The database refuses unless the kind has been record only for 7 days, no other kind went on in the last 72 hours, and the review reference is given. Nothing acts in this release while the host setting is not armed.',
  recorded: 'Recorded in the automatic response history.',
  nothingToUndo: 'Nothing was in force, so nothing was undone.',
  notAuthorized: 'Only a platform admin can do this.',
  stepUpAgain: 'Enter a fresh authenticator code to do this.',
  invalid: 'Something in the request was not right. Refresh and try again.',
  wrongWord: 'The word you typed does not match.',
  failed: 'That could not be done just now. Try again.',
  failedOff:
    'The switch did not answer in time. Press again, or turn it off from the database (see the runbook).',
  offRefused:
    'This session cannot turn it off. Sign in again with your authenticator, or turn it off from the database (see the runbook).',
  restoreFirst:
    'After any database restore or failover, press "Turn all automatic response off" first, then check each kind before turning it back on.',
  rowUnreadable: 'This decision could not be read.',
  changeUnreadable: 'A change that could not be read.',
  stateTitle: 'Switches and state',
  tryAgain: 'Try again',
  noEpochForOn: 'The database epoch cannot be read, so no kind can be switched on now.',
  record: 'Record',
  recordEmpty: 'Nothing recorded yet.',
  more: 'Show more',
  moreDone: 'This is the newest 200; filter by kind or outcome to see others.',
  allKinds: 'All kinds',
  allOutcomes: 'All outcomes',
  changes: 'Changes',
  changesEmpty: 'No changes yet.',
  followUps: 'Follow-ups',
  lastSweep: 'Last sweep',
  never: 'never',
  sevenDays: 'Last 7 days',
  noOrganization: 'no organization',
  anAccount: 'an account',
  aSource: 'a source',
  caps: 'Limits',
  poolCaps: 'Shared limits',
} as const;

/* ───────────────────────────────── the off press ───────────────────────────────── */

/**
 * THE ALL-OFF PRESS travels on its own route, a plain request: never a
 * Server Action, which the browser's router runs one at a time behind any
 * read still in flight. The console sends AUTO_RESPONSE_OFF_HEADER, which a
 * form, a link or an image cannot.
 */
export const AUTO_RESPONSE_OFF_ROUTE = '/api/platform/auto-response/off';
export const AUTO_RESPONSE_OFF_HEADER = 'x-sp-auto-response-off';
/** Sent on the window when the switch was pressed, so the state line turns at once. */
export const AUTO_RESPONSE_ALL_OFF_EVENT = 'stockpilot:auto-response-all-off';
/** The server's limit for the whole press, its gate included. */
export const AUTO_RESPONSE_OFF_DEADLINE_MS = 8_000;
/** How long the console waits for an answer before it shows the runbook's words. */
export const AUTO_RESPONSE_OFF_CLIENT_WAIT_MS = 10_000;

export type AutoResponseOffAnswer =
  | { ok: true; changed: boolean; message: string }
  | { ok: false; reason: 'refused' | 'failed'; message: string };

const OFF_MESSAGES: readonly string[] = [
  AUTO_RESPONSE_WORDS.turnAllOffDone,
  AUTO_RESPONSE_WORDS.turnAllOffAlready,
  AUTO_RESPONSE_WORDS.offRefused,
  AUTO_RESPONSE_WORDS.failedOff,
];

/** The off route's answer, or null when it is not one (the console then shows the runbook's words). */
export function readAutoResponseOffAnswer(data: unknown): AutoResponseOffAnswer | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const o = data as Obj;
  if (typeof o.message !== 'string' || !OFF_MESSAGES.includes(o.message)) return null;
  if (o.ok === true && typeof o.changed === 'boolean') {
    return { ok: true, changed: o.changed, message: o.message };
  }
  if (o.ok === false && (o.reason === 'refused' || o.reason === 'failed')) {
    return { ok: false, reason: o.reason, message: o.message };
  }
  return null;
}

export const AUTO_RESPONSE_OUTCOME_LABEL: Readonly<Record<AutoResponseOutcome, string>> = {
  acted: 'Acted',
  would_have: 'Would have acted',
  skipped: 'Skipped',
};

/**
 * What a decision is about, in plain words: the account's or the
 * organization's name as read at display time, a source as "a source" and
 * the first characters of its hash. Never an address, an email or a device.
 */
export function autoResponseTargetWords(
  row: Pick<
    AutoResponseRecordRow,
    'kind' | 'organizationName' | 'targetOrgId' | 'source' | 'family' | 'params'
  >,
  accountName: string | null,
): string {
  const account = accountName ?? AUTO_RESPONSE_WORDS.anAccount;
  const org =
    row.organizationName ??
    (row.targetOrgId === null ? AUTO_RESPONSE_WORDS.noOrganization : 'an organization');
  switch (AUTO_RESPONSE_KIND_FACTS[row.kind].target) {
    case 'session':
      return `one sign-in of ${account}`;
    case 'account':
      return account;
    case 'invite_set':
      return `the invites ${account} sent`;
    case 'organization':
      return org;
    case 'restore_point':
      return `a restore point of ${org}`;
    case 'source': {
      const where =
        row.family !== null && (AUTO_RESPONSE_FAMILIES as readonly string[]).includes(row.family)
          ? AUTO_RESPONSE_FAMILY_WORDS[row.family as AutoResponseFamily]
          : 'a public form';
      const shown = row.source === null ? '' : ` ${row.source}`;
      const minutes = row.params === null ? '' : ` for ${row.params.minutes} minutes`;
      return `${AUTO_RESPONSE_WORDS.aSource}${shown} on ${where}${minutes}`;
    }
  }
}

/** One record row's outcome in plain words: "Would have acted · not done: record only". */
export function autoResponseOutcomeWords(
  row: Pick<AutoResponseRecordRow, 'outcome' | 'whyNot'>,
): string {
  if (row.outcome === 'acted') return AUTO_RESPONSE_OUTCOME_LABEL.acted;
  const why = row.whyNot === null ? '' : ` · not done: ${AUTO_RESPONSE_WHY_NOT_WORDS[row.whyNot]}`;
  return `${AUTO_RESPONSE_OUTCOME_LABEL[row.outcome]}${why}`;
}

/** A change row's value in plain words (a mode's label, on or off, a number, a resume). */
export function autoResponseChangeValueWords(name: string, value: unknown): string {
  if (value === null || value === undefined) return name === 'resume' ? 'resumed' : 'none';
  if (name === 'all_off') return value === true ? 'pressed' : 'released';
  if (name === 'mode' && isAutoResponseMode(value)) return AUTO_RESPONSE_MODE_LABEL[value];
  if (typeof value === 'number' && Number.isFinite(value)) return value.toLocaleString('en-US');
  if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return 'stopped';
  return 'a value';
}

/** A change row's setting in plain words. */
export function autoResponseChangeLabel(
  change: Pick<AutoResponseChange, 'name' | 'kind'> & { newValue?: unknown },
): string {
  const of = change.kind === null ? '' : ` of ${AUTO_RESPONSE_KIND_NAME[change.kind]}`;
  if (change.name === 'all_off') {
    if (change.newValue === true) return 'All automatic response turned off';
    if (change.newValue === false) return 'All automatic response allowed again';
    return 'Turn all automatic response off';
  }
  if (change.name === 'mode') return `Mode${of}`;
  if (change.name === 'resume') return `Resume${of}`;
  const label = AUTO_RESPONSE_CAP_LABEL[change.name as AutoResponseCapName] ?? 'A limit';
  return `${label}${of}`;
}
