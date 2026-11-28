import {
  parsePolicyText,
  policyAcknowledgedLine,
  policyAgreedVersionNote,
  policyCannotShowEveryCharacter,
  policyConfirmLine,
  policyCorrectedOnLine,
  policyOwedBanner,
  policyPublishedLine,
  policyVersionLabel,
  policyYouAcknowledgedVersion,
  policyRefusalWords,
  POLICY_KIND_LABELS,
  POLICY_MEMBER_COPY,
  POLICY_PAGE_COPY,
  POLICY_PHONE_COPY,
  POLICY_STATUS_LABELS,
  type PolicyAckMethod,
  type PolicyBlock,
} from '@stockpilot/core';

import type {
  MobilePolicyList,
  MobilePolicyListEntry,
  MobilePolicyText,
  PolicyAcknowledgeBody,
  PolicyAcknowledgeOutcome,
  PolicyReadFailure,
} from './policies-api';

/**
 * POLICY SIGN-OFF ON THE PHONE: every decision the two screens and the prompt
 * make, as pure functions node can run (the screens import react-native).
 *
 * THE RENDERER CONTRACT (core policy-text.ts, PHONE-BRIEF.md): the body is
 * drawn ONLY from core's parsePolicyText blocks, each as plain text (a
 * heading, a paragraph whose lines are joined by line breaks, bullet rows
 * whose glyph is not part of the text). Never a link made from the text,
 * never HTML, never a WebView. The title is the stored string, untouched.
 *
 * WORDS THIS DEVICE CANNOT SHOW (review round 3, S2): before "I have read and
 * agree" is offered, core's policyCannotShowEveryCharacter runs HERE, on the
 * phone that draws the words, on the title and body exactly as served. When
 * it is true there is no button, the screen says so, and no acknowledgement
 * body can be built (acknowledgeBody answers null).
 */

/* ───────────────────────────── the connection ───────────────────────────── */

/**
 * The network state from expo-network, read defensively: only a definite "not
 * connected" or "not reachable" counts as offline (the rule of sync.ts
 * isOnline and exceptions-api.ts isOfflineState). Unknown reads as online:
 * the request then succeeds or fails on its own.
 */
export function networkSaysOffline(
  state: { isConnected?: boolean | null; isInternetReachable?: boolean | null } | null | undefined,
): boolean {
  if (!state) return false;
  return state.isConnected === false || state.isInternetReachable === false;
}

/* ───────────────────────────── dates ───────────────────────────── */

const UNKNOWN_DATE = 'an unknown date';

/**
 * "Nov 27, 2026", in this phone's time zone (the routes send no organization
 * time zone). An instant that cannot be read is "an unknown date", never a
 * guess, as on the web.
 */
export function policyDayLabel(iso: string | null | undefined): string {
  if (typeof iso !== 'string' || iso.length === 0) return UNKNOWN_DATE;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return UNKNOWN_DATE;
  try {
    return new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric' }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

/* ───────────────────────────── the list ───────────────────────────── */

export type PolicyListItem =
  | { key: string; kind: 'heading'; text: string }
  | { key: string; kind: 'note'; text: string }
  | { key: string; kind: 'policy'; entry: MobilePolicyListEntry };

/**
 * The list screen's rows, in the web's order: owed first, then acknowledged,
 * then published ones neither owed nor acknowledged, then retired ones the
 * member agreed to; each group under its heading. An empty list is the empty
 * state (no rows), never a guess.
 */
export function policyListItems(list: MobilePolicyList): PolicyListItem[] {
  const rows = list.policies;
  const owed = rows.filter((r) => r.owed);
  const acknowledged = rows.filter((r) => !r.owed && r.status === 'published' && r.acknowledged);
  const other = rows.filter((r) => !r.owed && r.status === 'published' && !r.acknowledged);
  const retired = rows.filter((r) => r.status === 'retired');
  const out: PolicyListItem[] = [];
  const group = (key: string, title: string, entries: MobilePolicyListEntry[]) => {
    if (entries.length === 0) return;
    out.push({ key: `h:${key}`, kind: 'heading', text: title });
    for (const entry of entries) out.push({ key: `p:${entry.policyId}`, kind: 'policy', entry });
  };
  group('owed', POLICY_PAGE_COPY.listHeadingOwed, owed);
  if (owed.length === 0 && acknowledged.length > 0 && other.length === 0) {
    out.push({ key: 'n:none-owed', kind: 'note', text: POLICY_MEMBER_COPY.noneOwed });
  }
  group('done', POLICY_PAGE_COPY.listHeadingDone, acknowledged);
  group('other', POLICY_STATUS_LABELS.published, other);
  group('retired', POLICY_PAGE_COPY.listHeadingRetired, retired);
  return out;
}

/** The badges of one list row, in the web's order. */
export function policyRowBadges(entry: MobilePolicyListEntry): { text: string; tone: 'warn' | 'ok' | 'default' }[] {
  const out: { text: string; tone: 'warn' | 'ok' | 'default' }[] = [];
  if (entry.owed) out.push({ text: POLICY_MEMBER_COPY.owedBadge, tone: 'warn' });
  if (entry.acknowledged) out.push({ text: POLICY_PAGE_COPY.acknowledgedBadge, tone: 'ok' });
  if (entry.status === 'retired') out.push({ text: POLICY_PAGE_COPY.retiredBadge, tone: 'default' });
  if (entry.correctedSinceAcknowledged) out.push({ text: POLICY_PAGE_COPY.correctedBadge, tone: 'default' });
  return out;
}

/** "Acceptable use · Version 2, published Nov 3, 2026." */
export function policyRowMeta(entry: MobilePolicyListEntry): string {
  return `${POLICY_KIND_LABELS[entry.kind]} · ${policyPublishedLine(entry.versionNumber, policyDayLabel(entry.publishedAt))}`;
}

/** The member's state under a list row (the web's MemberState). */
export function policyRowState(entry: MobilePolicyListEntry): string {
  if (entry.status === 'retired') return POLICY_MEMBER_COPY.retiredNote;
  if (entry.acknowledged && entry.acknowledgedAt && entry.acknowledgedMethod) {
    let line = policyAcknowledgedLine(policyDayLabel(entry.acknowledgedAt), entry.acknowledgedMethod);
    if (entry.acknowledgedVersionNumber !== null) {
      line += ` ${policyYouAcknowledgedVersion(entry.acknowledgedVersionNumber)}`;
    }
    if (entry.correctedSinceAcknowledged && entry.lastCorrectedAt) {
      line += ` ${policyCorrectedOnLine(policyDayLabel(entry.lastCorrectedAt))}`;
    }
    return line;
  }
  return POLICY_PAGE_COPY.notAcknowledgedYet;
}

/** What VoiceOver reads for one row: the title, its badges, the meta line and the state, in that order. */
export function policyRowSpoken(entry: MobilePolicyListEntry): string {
  return [entry.title, ...policyRowBadges(entry).map((b) => b.text), policyRowMeta(entry), policyRowState(entry)].join(
    ', ',
  );
}

/* ───────────────────────────── one policy ───────────────────────────── */

/** A note above the words, with an optional way to the other text (`version` null: the current one). */
export interface PolicyNote {
  lines: string[];
  action: { label: string; version: number | null } | null;
}

/** What the text a policy screen draws is made of, top to bottom. */
export type PolicyTextItem =
  | { key: string; kind: 'heading'; text: string }
  | { key: string; kind: 'paragraph'; text: string }
  | { key: string; kind: 'bullets'; items: string[] };

/**
 * The body's items, from core's parser ONLY. A paragraph's lines are joined by
 * line feeds into one text; each item holds plain strings and nothing else
 * (no link, no markup), exactly the parser's words.
 */
export function policyTextItems(body: string): PolicyTextItem[] {
  return parsePolicyText(body).map((block: PolicyBlock, i): PolicyTextItem => {
    if (block.kind === 'heading') return { key: `b${i}`, kind: 'heading', text: block.text };
    if (block.kind === 'bullets') return { key: `b${i}`, kind: 'bullets', items: [...block.items] };
    return { key: `b${i}`, kind: 'paragraph', text: block.lines.join('\n') };
  });
}

/** "Acceptable use · Version 3 · Nov 27, 2026": the kind, the version and the date, under the title. */
export function policyMetaLine(p: MobilePolicyText): string {
  return `${POLICY_KIND_LABELS[p.kind]} · ${policyVersionLabel(p.versionNumber, p.needsAcknowledgement)} · ${policyDayLabel(p.publishedAt)}`;
}

/** The same, as VoiceOver reads it (commas, not dots). */
export function policyMetaSpoken(p: MobilePolicyText): string {
  return `${POLICY_KIND_LABELS[p.kind]}, ${policyVersionLabel(p.versionNumber, p.needsAcknowledgement)}, ${policyDayLabel(p.publishedAt)}`;
}

/** Whether the screen shows the version the member agreed to rather than the current one. */
function showingAgreed(p: MobilePolicyText): boolean {
  return !p.isCurrent || (p.status === 'retired' && p.myAcknowledgementOfThisVersion !== null);
}

/**
 * The notes above the words (the web's member page): retired; the version the
 * member agreed to, with the way to the current text; a correction since they
 * acknowledged, with its date and the way to the words they agreed to.
 */
export function policyNotes(p: MobilePolicyText): PolicyNote[] {
  const out: PolicyNote[] = [];
  if (p.status === 'retired') out.push({ lines: [POLICY_MEMBER_COPY.retiredNote], action: null });
  if (showingAgreed(p) && p.myAcknowledgementOfThisVersion) {
    out.push({
      lines: [policyAgreedVersionNote(p.versionNumber)],
      action: p.status === 'published' ? { label: POLICY_PAGE_COPY.readCurrent, version: null } : null,
    });
  }
  if (!showingAgreed(p) && p.correctedSinceAcknowledged) {
    const lines: string[] = [POLICY_MEMBER_COPY.correctedSince];
    if (p.lastCorrectedAt) lines.push(policyCorrectedOnLine(policyDayLabel(p.lastCorrectedAt)));
    out.push({
      lines,
      action:
        p.acknowledgedVersionNumber !== null
          ? { label: POLICY_MEMBER_COPY.readAgain, version: p.acknowledgedVersionNumber }
          : null,
    });
  }
  return out;
}

/**
 * What sits under the words:
 *   acknowledged     when and which version ("You acknowledged this on ..., in the phone app. You acknowledged version 2.")
 *   button           "I have read and agree" (with its confirm step)
 *   cannot_show_all  this device cannot show every character: no button, the words say why
 *   not_current      an older version: it cannot be acknowledged
 *   none             nothing (a retired policy the member did not agree to, or one not owed)
 *
 * The button is offered ONLY when the route says the member can acknowledge
 * (owed, current, published) AND this device's own check finds every
 * character showable (review round 3, S2): `canAcknowledge` alone is not the
 * answer.
 */
export type PolicyAgreeOffer =
  | { kind: 'acknowledged'; line: string }
  | { kind: 'button' }
  | { kind: 'cannot_show_all'; words: string }
  | { kind: 'not_current'; words: string }
  | { kind: 'none' };

// The device's check walks the whole body (up to 30,000 characters): once per
// words on screen, not once per render.
let lastShowCheck: { title: string; body: string; cannot: boolean } | null = null;
function cannotShowEveryCharacter(title: string, body: string): boolean {
  if (lastShowCheck && lastShowCheck.title === title && lastShowCheck.body === body) return lastShowCheck.cannot;
  const cannot = policyCannotShowEveryCharacter(title, body);
  lastShowCheck = { title, body, cannot };
  return cannot;
}

/** "You acknowledged this on <date> ..." from an acknowledgement the server returned. */
export function policyAcknowledgedLineFor(a: {
  acknowledgedAt: string;
  method: PolicyAckMethod;
  versionNumber: number;
}): string {
  return `${policyAcknowledgedLine(policyDayLabel(a.acknowledgedAt), a.method)} ${policyYouAcknowledgedVersion(a.versionNumber)}`;
}

export function policyAgreeOffer(p: MobilePolicyText): PolicyAgreeOffer {
  const mine = p.myAcknowledgementOfThisVersion;
  if (p.acknowledgedInCurrentRound || mine) {
    const when = mine?.acknowledgedAt ?? p.acknowledgedAt;
    const method = mine?.method ?? p.acknowledgedMethod;
    const version = mine ? p.versionNumber : (p.acknowledgedVersionNumber ?? p.versionNumber);
    const head = when && method ? `${policyAcknowledgedLine(policyDayLabel(when), method)} ` : '';
    return { kind: 'acknowledged', line: `${head}${policyYouAcknowledgedVersion(version)}` };
  }
  if (p.canAcknowledge && p.owed && p.isCurrent && p.status === 'published') {
    // ON THIS DEVICE, on the strings exactly as served.
    if (cannotShowEveryCharacter(p.title, p.body)) {
      return { kind: 'cannot_show_all', words: POLICY_PAGE_COPY.cannotShowAllPhone };
    }
    return { kind: 'button' };
  }
  if (!p.isCurrent && p.status === 'published') return { kind: 'not_current', words: POLICY_MEMBER_COPY.notCurrent };
  return { kind: 'none' };
}

/**
 * The acknowledgement for the words on screen: the version id and the text
 * hash that came WITH them (never a hash made here), and this device's own
 * answer to "can every character be shown", which must be false. Null when
 * the button is not offered, so a screen that has no button cannot send one,
 * and never a body with `cannotShowEveryCharacter: false` when the device's
 * check is true.
 */
export function acknowledgeBody(p: MobilePolicyText): PolicyAcknowledgeBody | null {
  if (policyAgreeOffer(p).kind !== 'button') return null;
  const cannot = cannotShowEveryCharacter(p.title, p.body);
  if (cannot) return null;
  return { versionId: p.versionId, textHash: p.textHash, cannotShowEveryCharacter: cannot };
}

/** The confirm step's words: its title, which version of what, and what the record is. */
export function policyConfirmWords(p: MobilePolicyText): { title: string; line: string; records: string } {
  return {
    title: POLICY_PAGE_COPY.confirmTitle,
    line: policyConfirmLine(p.title, p.versionNumber),
    records: POLICY_PAGE_COPY.whatItRecordsMember,
  };
}

/**
 * What the screen says after "I have read and agree" did not save, and what it
 * offers next: `reload` reads the policy again and shows the new words (the
 * old hash is never sent again); `check` reads it again to see whether the
 * acknowledgement was saved; `again` presses the button again (nothing was
 * saved). `stepUp`: the session must give its second sign-in step first.
 * Words by status and reason only, never the server's message.
 */
export function acknowledgeOutcomeWords(
  outcome: Exclude<PolicyAcknowledgeOutcome, { kind: 'saved' }>,
): { words: string; next: 'reload' | 'check' | 'again' | null; stepUp: boolean } {
  switch (outcome.kind) {
    case 'not_sent':
      return outcome.why === 'offline'
        ? { words: POLICY_PHONE_COPY.offlineAgree, next: 'again', stepUp: false }
        : { words: POLICY_PHONE_COPY.otherAccount, next: null, stepUp: false };
    case 'answer_lost':
      return { words: POLICY_PHONE_COPY.answerLost, next: 'check', stepUp: false };
    case 'reload':
      return { words: policyRefusalWords(outcome.refusal), next: 'reload', stepUp: false };
    case 'step_up':
      return { words: POLICY_MEMBER_COPY.secondStepNeeded, next: 'again', stepUp: true };
    case 'signed_out':
      return { words: POLICY_PHONE_COPY.sessionEnded, next: null, stepUp: false };
    case 'retry':
      return {
        words:
          outcome.why === 'busy'
            ? POLICY_PAGE_COPY.busy
            : outcome.why === 'rate_limited'
              ? POLICY_PHONE_COPY.rateLimited
              : POLICY_PAGE_COPY.nothingSaved,
        next: 'again',
        stepUp: false,
      };
    case 'refused':
      switch (outcome.why) {
        case 'act_as_read_only':
          return { words: POLICY_PAGE_COPY.supportCannotAcknowledge, next: null, stepUp: false };
        case 'authenticator':
          return { words: POLICY_PHONE_COPY.authenticatorNeeded, next: null, stepUp: false };
        case 'retired':
          return { words: POLICY_PHONE_COPY.retiredWhileReading, next: 'reload', stepUp: false };
        case 'not_published':
          return { words: POLICY_PAGE_COPY.notFound, next: null, stepUp: false };
        case 'cannot_show_all':
          return { words: POLICY_PAGE_COPY.cannotShowAllPhone, next: null, stepUp: false };
        case 'bad_request':
          return { words: POLICY_PHONE_COPY.badRequest, next: null, stepUp: false };
        case 'not_allowed':
        default:
          return { words: POLICY_MEMBER_COPY.notAllowed, next: null, stepUp: false };
      }
  }
}

/** The words for a read that failed (the list or one policy). */
export function readFailureWords(state: PolicyReadFailure['state'], subject: 'list' | 'policy'): string {
  switch (state) {
    case 'offline':
      return subject === 'list' ? POLICY_PHONE_COPY.offlineList : POLICY_PHONE_COPY.offlinePolicy;
    case 'not_found':
      // The list route missing (an old server) is not "this policy is not available".
      return subject === 'list' ? POLICY_PAGE_COPY.couldNotCheck : POLICY_PAGE_COPY.notFound;
    case 'signed_out':
      return POLICY_PHONE_COPY.sessionEnded;
    case 'authenticator':
      return POLICY_PHONE_COPY.authenticatorNeeded;
    case 'could_not_check':
    default:
      return POLICY_PAGE_COPY.couldNotCheck;
  }
}

/** The native path of one policy (`version` null: the current text). */
export function policyScreenPath(policyId: string, version: number | null = null): string {
  return version === null ? `/policies/${policyId}` : `/policies/${policyId}?version=${version}`;
}

/* ───────────────────────────── the prompt ───────────────────────────── */

/**
 * The quiet prompt after sign-in: shown when the list read for this account
 * and workspace answered with something owed and the member has not hidden it
 * this session. "Read the policy" opens the one owed policy, or the list when
 * more are owed. A read that failed (401, 403, 503, no answer) shows nothing.
 */
export function policyPromptFor(
  list: MobilePolicyList | null,
  activeOrgId: string | null,
): { title: string; body: string; action: string; hide: string; href: string } | null {
  if (!list || !activeOrgId || list.organizationId !== activeOrgId) return null;
  const owed = list.policies.filter((p) => p.owed);
  const count = Math.max(list.owedCount, owed.length);
  if (count <= 0) return null;
  const words = policyOwedBanner(count);
  const href = count === 1 && owed.length === 1 ? policyScreenPath(owed[0]!.policyId) : '/policies';
  return { ...words, hide: POLICY_PAGE_COPY.hideBanner, href };
}

/**
 * How far above the bottom edge the prompt's card sits. On a screen of the
 * bottom tab bar (the (drawer)/(tabs) group) the card sits ABOVE the bar, so
 * every tab stays in reach while the prompt is up (it never blocks); the bar's
 * height is the footprint it reports (lib/appearance/tab-bar.ts). Elsewhere it
 * clears the home indicator.
 */
export function policyPromptFootGap(
  segments: readonly string[],
  tabBarHeight: number,
  bottomInset: number,
): number {
  const onTabs = segments[0] === '(drawer)' && segments[1] === '(tabs)';
  return onTabs ? tabBarHeight + 8 : Math.max(bottomInset, 12) + 8;
}

/**
 * The side-menu (top-level) screens the prompt may be drawn over: the bottom
 * tabs (except Scan, which has a pinned control at the foot) and the menu's
 * own screens listed here. Every other route is a pushed screen, often with a
 * pinned action footer (Post receipt, the count's Post, the AI composer): the
 * prompt would cover it. A route this function does not know is NOT shown on.
 */
const PROMPT_DRAWER_SCREENS: ReadonlySet<string> = new Set([
  'ai',
  'bundles',
  'categories',
  'customers',
  'exceptions',
  'locations',
  'maintenance',
  'movements',
  'notifications',
  'orders',
  'po-imports',
  'procedures',
  'purchase-orders',
  'recurring-pos',
  'rentals',
  'reports',
  'returns',
  'schedule',
  'settings',
  'staging',
  'suppliers',
  'support',
  'tags',
  'team',
  'zendesk',
]);

export function policyPromptShownOn(segments: readonly string[]): boolean {
  if (segments[0] !== '(drawer)') return false;
  const second = segments[1];
  if (second === '(tabs)') return segments[2] !== 'scan' && segments.length <= 3;
  if (second === undefined) return false;
  // A menu screen itself, not a screen pushed from it (settings/appearance, admin/users...).
  return PROMPT_DRAWER_SCREENS.has(second) && (segments.length === 2 || (segments.length === 3 && segments[2] === 'index'));
}
