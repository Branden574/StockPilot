/**
 * Policy sign-off: the words the website's pages and the phone's screens add
 * around core's words (policy-copy.ts): the states a page can be in (could not
 * check, a support session, nothing yet), the confirm step before "I have read
 * and agree", the note for a text the member agreed to before a correction,
 * the publish confirmation that says who will be asked, and the editor's
 * counter.
 *
 * Added beside policy-copy.ts (which pins its own objects whole) so nothing
 * there changes. The same rules (policy-page-copy.test.ts): plain words, no
 * emojis, no exclamation marks, never "book"; no claim the app cannot back
 * (an acknowledgement records that a signed-in person pressed the button, not
 * that they read or understood it; nothing here is legal advice); never says a
 * notice or an email was sent unless the caller passes the count it knows.
 *
 * PURE: strings and small functions, no platform imports.
 */

import { POLICY_BODY_MAX, POLICY_BODY_MAX_LINES, POLICY_TITLE_MAX } from './policy-text';

/** "1,234" (no locale tables: the same on every engine, Hermes included). */
function grouped(n: number): string {
  const s = String(Math.max(0, Math.trunc(Number.isFinite(n) ? n : 0)));
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    if (i > 0 && (s.length - i) % 3 === 0) out += ',';
    out += s[i];
  }
  return out;
}

const count = (n: number, one: string, many: string): string => `${grouped(n)} ${n === 1 ? one : many}`;

export const POLICY_PAGE_COPY = {
  /** A read that failed or a function that is not there yet: never "no policies". */
  couldNotCheck: 'Policies could not be checked just now. Try again in a minute.',
  /** A write that could not reach the database: nothing happened. */
  nothingSaved: 'Policies could not be reached just now. Nothing was saved. Try again in a minute.',
  /**
   * A write whose answer never reached the page (the connection dropped, the
   * request was cut off): it may have been saved, so the page never says
   * "nothing was saved" for it (review 8-web S2).
   */
  answerLost: 'The answer did not arrive, so this page cannot tell whether it was saved. Reload the page to see.',
  /** The caller's own membership could not be read before a write. */
  seatUnknown:
    'We could not check whether this session may change policies. Nothing was saved. Try again in a minute.',
  /** 55P03 twice: a publish and an acknowledgement at the same moment. */
  busy: 'Someone else is changing this policy at this moment. Nothing was saved. Try again.',
  /** A support (act-as) session on a member's page: it reads and never acknowledges. */
  supportCannotAcknowledge:
    'A support session can read policies but cannot acknowledge them. Only the members of this workspace can.',
  tryAgain: 'Try again',
  notFound: 'This policy is not available. It may have been retired, or the link may be wrong.',

  /* the member's list and page */
  listHeadingOwed: 'Needs your acknowledgement',
  listHeadingDone: 'Acknowledged',
  listHeadingRetired: 'Retired',
  notAcknowledgedYet: 'You have not acknowledged this policy yet.',
  acknowledgedBadge: 'Acknowledged',
  retiredBadge: 'Retired',
  correctedBadge: 'Corrected since you acknowledged it',
  readPolicy: 'Read the policy',
  backToPolicies: 'Back to policies',
  readCurrent: 'Read the current text',
  hideBanner: 'Hide for now',
  /**
   * Review round 3, S2: the screen found a run that its own reader shows as one
   * replacement character (findPolicyMarkRun on the stored title or body, on the
   * device that renders it), so it offers no "I have read and agree". The web
   * draws the words on the server, so another browser would show the same.
   */
  cannotShowAllWeb:
    'This page cannot show every character of this policy, so it cannot be acknowledged here. Ask an administrator to check the policy text.',
  cannotShowAllPhone:
    'This device cannot show every character of this policy. Open it on the web to read and agree.',

  /* the confirm step */
  confirmTitle: 'Confirm your acknowledgement',
  confirmCancel: 'Cancel',
  confirmDone: 'Your acknowledgement was saved.',
  whatItRecordsMember:
    'This records that you pressed “I have read and agree” while signed in as yourself, for this version of the policy. It is kept as a record your organization can see.',

  /* the admin's pages */
  adminLinkTitle: 'Policies',
  adminLinkDescription:
    'Publish a policy, such as acceptable use or data handling, and see who has acknowledged it.',
  adminLinkButton: 'Manage policies',
  memberLinkDescription: 'The policies your organization asked you to read and acknowledge.',
  memberLinkButton: 'View your policies',
  starterBadge: 'A starting point, not legal advice',
  starterPick: 'Start from an example',
  blank: 'Start from a blank page',
  noPoliciesAdmin: 'No policies yet. Start one from a blank page or from an example.',
  draftBadge: 'Draft',
  unsavedChanges: 'You have changes that are not saved. Publish uses the saved draft.',
  saved: 'Draft saved.',
  previewHeading: 'Preview',
  previewEmpty: 'The preview shows here as you type.',
  formatHelp:
    'Plain text. A line that starts with “# ” is a heading, and a line that starts with “- ” is a bullet. Leave an empty line between paragraphs. Nothing else is formatting: links and other marks show as typed.',
  historyHeading: 'Versions',
  recordHeading: 'The full record',
  recordExplain:
    'Every acknowledgement of every version, oldest first, also of people who have left. The download holds the same rows.',
  recordEmpty: 'Nobody has acknowledged this policy yet.',
  /**
   * Beside the record and in its CSV (review 8-web S1): the method is the kind
   * of session the server saw (the phone app's sign-in or the website's), not
   * an attested device.
   */
  whereExplain:
    'Where says which sign-in pressed the button: the website, or the phone app. It is the kind of session the server saw, not proof of the device.',
  /** The record's "now" column: the acknowledged version is the current one. */
  sinceUnchanged: 'This is the current version.',
  /** The record's "now" column: a later version asked everyone again. */
  sinceNewVersion: 'A later version asked everyone again.',
  /** The record: a living account that is no longer a current member of the organization. */
  notCurrentMember: 'No longer a member',
  invitedNone: 'No open invitations.',
  everyoneAcknowledged: 'Every current member has acknowledged it.',
  nobodyYet: 'No current member has acknowledged it yet.',
  retireConfirmTitle: 'Retire this policy?',
  retireConfirmButton: 'Retire',
  retired: 'This policy is retired. Its versions and the record of who acknowledged it are kept.',
  reminded: 'Reminders sent.',
  readOnlyNotice:
    'A support session can read policies but cannot change them. Ask an owner or admin of this workspace.',
  discardConfirmTitle: 'Discard this draft?',
  deleteConfirmTitle: 'Delete this draft policy?',
  discardConfirmBody: 'The saved draft is removed. Published versions are not changed.',
  deleteConfirmBody: 'This policy was never published, so it is removed with its draft.',
} as const;

/** "You are confirming version 3 of “Acceptable use”." */
export function policyConfirmLine(title: string, versionNumber: number): string {
  return `You are confirming version ${versionNumber} of “${title}”.`;
}

/** "Version 2, published Nov 3, 2026." The caller formats the date. */
export function policyPublishedLine(versionNumber: number, when: string): string {
  return `Version ${versionNumber}, published ${when}.`;
}

/** "You acknowledged version 2. This is version 2, the text you agreed to." */
export function policyAgreedVersionNote(versionNumber: number): string {
  return `This is version ${versionNumber}, the text you agreed to.`;
}

/** "Corrected on Nov 5, 2026." The caller formats the date. */
export function policyCorrectedOnLine(when: string): string {
  return `Corrected on ${when}.`;
}

/** "Joined Nov 3, 2026." The caller formats the date (a record row's member_since). */
export function policyJoinedLine(when: string): string {
  return `Joined ${when}.`;
}

/** "You acknowledged version 2." Beside policyAcknowledgedLine, which says when and where. */
export function policyYouAcknowledgedVersion(versionNumber: number): string {
  return `You acknowledged version ${versionNumber}.`;
}

/** The editor's counter: "1,204 of 30,000 characters, 18 of 600 lines." */
export function policyBodyCounter(characters: number, lines: number): string {
  return `${grouped(characters)} of ${grouped(POLICY_BODY_MAX)} characters, ${grouped(lines)} of ${grouped(POLICY_BODY_MAX_LINES)} lines.`;
}

/** The title's counter: "14 of 120 characters." */
export function policyTitleCounter(characters: number): string {
  return `${grouped(characters)} of ${grouped(POLICY_TITLE_MAX)} characters.`;
}

/**
 * The counter for a text over the size the website will even check (the raw
 * limit, before tidying): says which limit it is, in plain words, instead of
 * "100,001 of 30,000 characters".
 */
export function policyRawTooLongCounter(typed: number, rawLimit: number): string {
  return `${grouped(typed)} characters typed, more than the ${grouped(rawLimit)} the page can check at once. Shorten the text.`;
}

/** A count the page could not read: said without a number (review 8-web M2). */
export type PolicyCount = number | 'unknown';

/**
 * Who a publish asks, said in the confirm step before it is pressed.
 * New version (and the first publish): every current member, invited people
 * once they join. A correction: nobody again; those who acknowledged an
 * earlier text get one notice that it was corrected.
 *
 * A count the page could not read is passed as 'unknown' and said without a
 * number (never as 0: the status of a policy never published answers 0, and
 * the publish then asks every current member).
 */
export function policyPublishWho(input: {
  change: 'new_version' | 'correction';
  members: PolicyCount;
  invited: PolicyCount;
  acknowledged: PolicyCount;
}): string {
  if (input.change === 'correction') {
    if (input.acknowledged === 'unknown') {
      return 'Nobody is asked to acknowledge it again. Those who have acknowledged it each get one notice that it was corrected.';
    }
    if (input.acknowledged <= 0) return 'Nobody is asked to acknowledge it again.';
    return input.acknowledged === 1
      ? 'Nobody is asked to acknowledge it again. The 1 member who has acknowledged it gets one notice that it was corrected.'
      : `Nobody is asked to acknowledge it again. The ${grouped(input.acknowledged)} members who have acknowledged it each get one notice that it was corrected.`;
  }
  const asked =
    input.members === 'unknown'
      ? 'Every current member of the organization will be asked. Each gets a notice now to read it and press “I have read and agree”.'
      : input.members <= 0
        ? 'No current member is asked yet.'
        : input.members === 1
          ? 'The 1 current member is asked to read it and press “I have read and agree”, and gets a notice now.'
          : `All ${grouped(input.members)} current members are asked to read it and press “I have read and agree”, and each gets a notice now.`;
  const invited =
    input.invited === 'unknown'
      ? ' Invited people are asked once they join.'
      : input.invited <= 0
        ? ''
        : input.invited === 1
          ? ' The 1 invited person is asked once they join.'
          : ` The ${grouped(input.invited)} invited people are asked once they join.`;
  return `${asked}${invited}`;
}

/** After a publish: how many of the asked members the notice reached (the count the server knows). */
export function policyPublishedNoticeLine(sent: number, asked: number): string {
  if (asked <= 0) return 'Published.';
  return `Published. ${grouped(sent)} of ${count(asked, 'member was', 'members were')} sent a notice.`;
}

/** After Remind now: how many of the recipients the reminder reached (the count the server knows). */
export function policyRemindedNowLine(sent: number, recipients: number): string {
  return `${grouped(sent)} of ${count(recipients, 'member was', 'members were')} sent a reminder.`;
}

/**
 * The answer after a publish (review 8-web S2), from the counts the server
 * knows when it answers: notices written, notices that wrote nothing (a send
 * that failed, or someone no longer a member), and notices still going out
 * after the answer (the publish's time for sending ran out). A member a
 * notice missed still owes the policy, and the daily reminder asks every
 * current member who owes it (from day 3 after the publish).
 */
export function policyPublishOutcomeLine(input: {
  asked: number;
  sent: number;
  failed: number;
  pending: number;
}): string {
  if (input.asked <= 0) return 'Published.';
  if (input.pending <= 0 && input.failed <= 0) return policyPublishedNoticeLine(input.sent, input.asked);
  const parts = ['Published.'];
  if (input.pending > 0) parts.push('Notices are still being sent.');
  if (input.failed > 0) parts.push('Some notices could not be sent. Anyone who has not read the policy is reminded from the third day.');
  return parts.join(' ');
}

/**
 * The answer after Remind now (review 8-web S2), from the counts the server
 * knows. A reminder that could not be sent is lost, never repeated (0482): it
 * claims no more than that.
 */
export function policyRemindOutcomeLine(input: {
  recipients: number;
  sent: number;
  failed: number;
  pending: number;
}): string {
  const first =
    input.pending > 0 ? 'Reminders are still being sent.' : policyRemindedNowLine(input.sent, input.recipients);
  return input.failed > 0 ? `${first} Some reminders could not be sent.` : first;
}
