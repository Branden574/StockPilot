/**
 * StockPilot email system — the email registry.
 *
 * Typed port of `ES.EMAILS` from `docs/design/email-system/es-tokens.js`.
 * Every subject / preheader / badge label / CTA string is byte-identical
 * to the registry; the sample-world merge values (WO-04292026, Sample
 * Org, ...) become builder parameters. Do NOT reword any string here —
 * the registry is normative. Where the design lists a `rec:` refined
 * subject it is kept as a comment for product sign-off, not implemented.
 *
 * SAMPLE VALUES (docket S17, 2026-10-31): the sample organization,
 * warehouse and destination (ES_SAMPLE) and the two "<org> via StockPilot"
 * senders below are synthetic. They no longer mirror es-tokens.js, whose
 * samples named a real customer; no sender reads either of those two
 * `from` values (the portal invite and the partial receipt build theirs
 * from the organization's own name).
 *
 * FLAG (count): the design package consistently says "28 templates"
 * (IMPLEMENTATION_PROMPT.md "ALL 24 live emails, 2 latent templates, and
 * 2 proposed concepts"), but ES.EMAILS in es-tokens.js contains 29 rows
 * (25 live + 2 latent + 2 concept), and the prompt's own family list also
 * sums to 29. The operative instruction is "implement every row of
 * ES.EMAILS", so all 29 rows are here; the 28-vs-29 miscount is surfaced
 * for the owner rather than silently resolved.
 *
 * COUNT (2026-08-06, Maintenance Resolved program): a 30th row,
 * `maintenance-resolved`, is added outside the original 29-row design
 * package — the resolution email for the maintenance-requests module
 * (docs/superpowers/plans/2026-08-06-maintenance-resolved.md, spec §6.1).
 * 29 -> 30 total; 25 -> 26 live; the `maintenance` family is new.
 *
 * COUNTS (2026-10-24, B9): a count's noun (and the verb after it) follows the
 * number, so one unit or line reads "1 unit", "1 line is", "The remaining
 * unit" instead of "1 units", "1 lines are". Every count above one is
 * byte-identical to the design package (registry.test.ts feeds the sample
 * world: 46 units, 5 lines, 8 units).
 */

import { countOf } from './count';

import type { EsStatusVariant } from './tokens';

export type EsEmailFamily =
  | 'security'
  | 'invites'
  | 'orders'
  | 'fulfillment'
  | 'rentals'
  | 'schedule'
  | 'digest'
  | 'support'
  | 'maintenance';

export type EsEmailStatus = 'live' | 'latent' | 'concept';

/**
 * cat: ess = essential transactional · pref = preference-controlled ·
 * ext = external recipient · int = internal.
 */
export type EsEmailCategory = 'ess' | 'pref' | 'ext' | 'int';

/** Footer variant — mirrors the registry's `foot` field (equals `cat` on every row). */
export type EsFooterKind = EsEmailCategory;

/**
 * Production motion asset ids (MOTION registry + the clock-arc overdue
 * variant E2 renders + `tick`, produced 2026-07-20 for the received email's
 * "L2 · Timeline tick" — an 11px inline timeline dot, not a hero).
 */
export type EsMotionAssetId =
  | 'lock'
  | 'pulse'
  | 'tiles'
  | 'route'
  | 'reverse'
  | 'scanner'
  | 'settle'
  | 'check'
  | 'pin'
  | 'tag'
  | 'clock'
  | 'clock-arc'
  | 'calendar'
  | 'bars'
  | 'tick';

export interface EsEmailDefinition {
  id: string;
  family: EsEmailFamily;
  name: string;
  status: EsEmailStatus;
  category: EsEmailCategory;
  /** Header mono tag (top-right of the brand strip). */
  tag: string;
  /** When this email fires (registry `trig`, documentation only). */
  trigger: string;
  /** Who receives it (registry `to`, documentation only). */
  to: string;
  /** RFC-5322 sender, verbatim from the registry. */
  from: string;
  /** Reply-to INTENT, verbatim from the registry (routing is a family/dispatch concern). */
  replyTo: string;
  /** Subject builder. Static text byte-identical to the registry. */
   
  subject: (params: any) => string;
  /** Preheader builder. Static text byte-identical to the registry. */
   
  preheader: (params: any) => string;
  badge: {
    variant: EsStatusVariant;
    /** Label builder — static labels ignore the params. */
     
    label: (params: any) => string;
  };
  /** Primary CTA label, verbatim. */
  cta: string;
  /** Secondary CTA label, verbatim (absent on some emails). */
  cta2?: string;
  /** Registry motion note, verbatim (e.g. "L1 · Lock + ring", "None"). */
  motionNote: string;
  /** Production asset id this email embeds, or null for static emails. */
  motionAsset: EsMotionAssetId | null;
  footer: EsFooterKind;
}

// Sample-world values (ES.W) used by the registry strings — exported so
// tests can assert byte-identical reproduction of the registry copy.
// Synthetic since S17 (see the header): they no longer mirror ES.W.
export const ES_SAMPLE = {
  org: 'Sample Org',
  wo: 'WO-04292026',
  po: '#7741-2205',
  warehouse: 'Main Warehouse',
  destination: 'Site 1',
} as const;

const d = <T extends EsEmailDefinition>(def: T): T => def;

export const ES_EMAILS: readonly EsEmailDefinition[] = [
  // ── Security ──────────────────────────────────────────────────────
  d({
    id: 'pw-reset',
    family: 'security',
    name: 'Password Reset',
    status: 'live',
    category: 'ess',
    tag: 'Security',
    trigger: 'User requests a password reset',
    to: 'Account holder',
    from: 'StockPilot Security <security@stockpilotusa.com>',
    replyTo: 'Not monitored — support link inside',
    subject: () => 'Reset your StockPilot password',
    preheader: (p: { linkExpiry: string }) =>
      `This link works for ${p.linkExpiry}. If you didn’t ask for it, you can safely ignore this email.`,
    badge: { variant: 'sec', label: () => 'Security' },
    cta: 'Reset password',
    cta2: 'Contact support',
    motionNote: 'L1 · Lock + ring',
    motionAsset: 'lock',
    footer: 'ess',
  }),
  d({
    id: 'signin',
    family: 'security',
    name: 'New Sign-In Alert',
    status: 'live',
    category: 'ess',
    tag: 'Security',
    trigger: 'Successful sign-in from an unrecognized device or location',
    to: 'Account holder',
    from: 'StockPilot Security <security@stockpilotusa.com>',
    replyTo: 'Not monitored — support link inside',
    // FLAG (registry `flag`): current production copy claims sign-in
    // alerts can be managed in preferences — no such preference exists.
    // The claim is removed in this design; adding a real control is a
    // product/security decision. Do not reintroduce the old copy.
    subject: () => 'New sign-in to your StockPilot account',
    preheader: (p: { summary: string; time: string }) =>
      `${p.summary} · ${p.time}. Wasn’t you? Secure your account now.`,
    badge: { variant: 'sec', label: () => 'New sign-in' },
    cta: 'Secure my account',
    cta2: 'Reset password',
    motionNote: 'L1 · Device pulse',
    motionAsset: 'pulse',
    footer: 'ess',
  }),

  // Verified self-service email change (2026-08-25, mig 0345). Three rows
  // outside the original design package: the two confirmation links secure
  // email change requires (one per address) and the after-the-fact notice
  // GoTrue no longer sends for us.
  d({
    id: 'email-change-new',
    family: 'security',
    name: 'Email Change — Confirm New Address',
    status: 'live',
    category: 'ess',
    tag: 'Security',
    trigger: 'User requests to change their sign-in email (sent to the NEW address)',
    to: 'The new address',
    from: 'StockPilot Security <security@stockpilotusa.com>',
    replyTo: 'Not monitored — support link inside',
    subject: () => 'Confirm your new StockPilot email',
    preheader: (p: { linkExpiry: string }) =>
      `Confirm this address to finish changing your sign-in email. This link works for ${p.linkExpiry}.`,
    badge: { variant: 'sec', label: () => 'Confirm email' },
    cta: 'Confirm new email',
    cta2: 'Contact support',
    motionNote: 'L1 · Lock + ring',
    motionAsset: 'lock',
    footer: 'ess',
  }),
  d({
    id: 'email-change-current',
    family: 'security',
    name: 'Email Change — Approve From Current Address',
    status: 'live',
    category: 'ess',
    tag: 'Security',
    trigger: 'User requests to change their sign-in email (sent to the CURRENT address)',
    to: 'Account holder (current address)',
    from: 'StockPilot Security <security@stockpilotusa.com>',
    replyTo: 'Not monitored — support link inside',
    subject: (p: { newEmail: string }) => `Approve changing your StockPilot email to ${p.newEmail}`,
    preheader: (p: { linkExpiry: string }) =>
      `A request was made to change your sign-in email. Approve it only if that was you — ${p.linkExpiry} to act.`,
    badge: { variant: 'sec', label: () => 'Approve change' },
    cta: 'Approve email change',
    cta2: 'Reset password',
    motionNote: 'L1 · Lock + ring',
    motionAsset: 'lock',
    footer: 'ess',
  }),
  d({
    id: 'email-changed',
    family: 'security',
    name: 'Email Changed Notice',
    status: 'live',
    category: 'ess',
    tag: 'Security',
    trigger: 'Both confirmations completed and the sign-in email changed (sent to the OLD address)',
    to: 'Account holder (previous address)',
    from: 'StockPilot Security <security@stockpilotusa.com>',
    replyTo: 'Not monitored — support link inside',
    subject: () => 'Your StockPilot email was changed',
    preheader: (p: { newEmail: string }) =>
      `This account now signs in as ${p.newEmail}. If that wasn’t you, contact your administrator right away.`,
    badge: { variant: 'sec', label: () => 'Email changed' },
    cta: 'Contact support',
    motionNote: 'L1 · Device pulse',
    motionAsset: 'pulse',
    footer: 'ess',
  }),
  // Outside the design package (2026-11-21, sign-in alerts): what follows a
  // member's "This was not me". The member is told every session ended and
  // asked to reset the password; the owners and admins of each organization
  // the member belongs to are told who reported it and on which kind of
  // device (the family, never the member's own label). No motion: a plain
  // record of what was done. Neither subject says "signed out everywhere" (a
  // device already open keeps its pass until it expires), and the admins'
  // subject is fixed words: the member's own name is in the body only.
  d({
    id: 'signin-signed-out',
    family: 'security',
    name: 'Sessions Ended',
    status: 'live',
    category: 'ess',
    tag: 'Security',
    trigger: 'The member said a sign-in alert was not them; every session of the account was ended',
    to: 'Account holder',
    from: 'StockPilot Security <security@stockpilotusa.com>',
    replyTo: 'Not monitored — support link inside',
    subject: () => 'We ended every session of your StockPilot account',
    preheader: () =>
      'You said a sign-in was not you, so every session of your account has been ended. Reset your password now.',
    badge: { variant: 'sec', label: () => 'Sessions ended' },
    cta: 'Reset my password',
    motionNote: 'None',
    motionAsset: null,
    footer: 'ess',
  }),
  d({
    id: 'signin-reported',
    family: 'security',
    name: 'Sign-In Reported',
    status: 'live',
    category: 'ess',
    tag: 'Security',
    trigger: 'A member said a sign-in alert was not them (sent to the owners and admins of each organization they belong to)',
    to: 'Organization owners and admins',
    from: 'StockPilot Security <security@stockpilotusa.com>',
    replyTo: 'Not monitored — support link inside',
    subject: () => 'A member reported a sign-in they did not make',
    preheader: () =>
      'Every session of their account has been ended. See the sign-in alerts of your organization.',
    badge: { variant: 'sec', label: () => 'Reported sign-in' },
    cta: 'Review sign-in alerts',
    motionNote: 'None',
    motionAsset: null,
    footer: 'ess',
  }),
  // Outside the design package (2026-11-15): the code that confirms deleting
  // an account with no authenticator. The code is in the body only, never in
  // the subject or the preheader (a dry-run send logs the subject).
  d({
    id: 'account-delete-code',
    family: 'security',
    name: 'Account Deletion Code',
    status: 'live',
    category: 'ess',
    tag: 'Security',
    trigger: 'A person with no authenticator asks for a code to confirm deleting their account',
    to: 'Account holder (current address)',
    from: 'StockPilot Security <security@stockpilotusa.com>',
    replyTo: 'Not monitored — support link inside',
    subject: () => 'Your code to delete your StockPilot account',
    preheader: (p: { codeExpiry: string }) =>
      `Enter this code to confirm deleting your account. It works for ${p.codeExpiry}. If you did not ask, nothing happens unless the code is used.`,
    badge: { variant: 'sec', label: () => 'Delete account' },
    cta: 'Contact support',
    motionNote: 'None',
    motionAsset: null,
    footer: 'ess',
  }),
  // Outside the design package (2026-12-14): the code that confirms an invite
  // sign-up, sent to the invited address. The code is in the body only, never
  // in the subject or the preheader (a dry-run send logs the subject).
  d({
    id: 'invite-signup-code',
    family: 'security',
    name: 'Invite Sign-up Code',
    status: 'live',
    category: 'ess',
    tag: 'Security',
    trigger: 'A person with an invite asks for the code that confirms creating their account',
    to: 'The invited address',
    from: 'StockPilot Security <security@stockpilotusa.com>',
    replyTo: 'Not monitored — support link inside',
    subject: () => 'Your StockPilot sign-up code',
    preheader: (p: { codeExpiry: string }) =>
      `Enter this code to create your account. It works for ${p.codeExpiry}. If you did not ask to join, ignore this email.`,
    badge: { variant: 'sec', label: () => 'Sign-up code' },
    cta: 'Contact support',
    motionNote: 'None',
    motionAsset: null,
    footer: 'ess',
  }),
  // Outside the design package (2026-11-21, passkeys, plan 2.8): a passkey
  // added to or removed from the account. Never the member's name for the
  // passkey (review 1 F5): "a passkey" and the kind of device our server read.
  d({
    id: 'passkey-added',
    family: 'security',
    name: 'Passkey Added',
    status: 'live',
    category: 'ess',
    tag: 'Security',
    trigger: 'A passkey was added to the account (Settings, Security)',
    to: 'Account holder (current address)',
    from: 'StockPilot Security <security@stockpilotusa.com>',
    replyTo: 'Not monitored — support link inside',
    subject: () => 'A passkey was added to your StockPilot account',
    preheader: (p: { device: string }) =>
      `A passkey was added from ${p.device}. If this was not you, remove it in Settings, Security, and change your password.`,
    badge: { variant: 'sec', label: () => 'Passkey added' },
    cta: 'Contact support',
    motionNote: 'None',
    motionAsset: null,
    footer: 'ess',
  }),
  d({
    id: 'passkey-removed',
    family: 'security',
    name: 'Passkey Removed',
    status: 'live',
    category: 'ess',
    tag: 'Security',
    trigger: 'A passkey was removed from the account (Settings, Security)',
    to: 'Account holder (current address)',
    from: 'StockPilot Security <security@stockpilotusa.com>',
    replyTo: 'Not monitored — support link inside',
    subject: () => 'A passkey was removed from your StockPilot account',
    preheader: () =>
      'A passkey was removed and your other devices were signed out. If this was not you, change your password now.',
    badge: { variant: 'sec', label: () => 'Passkey removed' },
    cta: 'Contact support',
    motionNote: 'None',
    motionAsset: null,
    footer: 'ess',
  }),
  // A sign-in ended by the hourly passkey check (integrator decision C,
  // 2026-11-21): its second step was answered by a code our server did not
  // send. At most one a day per account (server/security/passkey-detector.ts).
  // Sent only when the check really ended the sign-in, which it does only
  // while platform_settings.passkey_check_ends_sessions is on (off by
  // default: report only, review 3 A7).
  d({
    id: 'passkey-sign-in-ended',
    family: 'security',
    name: 'Sign-in Ended',
    status: 'live',
    category: 'ess',
    tag: 'Security',
    trigger:
      'The hourly passkey check ended a sign-in whose second step did not come from the member\'s passkey (at most one a day)',
    to: 'Account holder (current address)',
    from: 'StockPilot Security <security@stockpilotusa.com>',
    replyTo: 'Not monitored — support link inside',
    subject: () => 'We ended a sign-in to your StockPilot account',
    preheader: () =>
      'We could not confirm a sign-in to your account was you, so we ended it. Reset your password now.',
    badge: { variant: 'sec', label: () => 'Sign-in ended' },
    cta: 'Reset your password',
    motionNote: 'None',
    motionAsset: null,
    footer: 'ess',
  }),
  // The database recorded an authenticator added to or removed from an
  // account (migration 0572); sent by the notifier
  // (server/security/authenticator-change-mails.ts), once per recorded row.
  // No link that signs anyone in, no secret, no detail beyond the type.
  d({
    id: 'authenticator-changed',
    family: 'security',
    name: 'Authenticator Added or Removed',
    status: 'live',
    category: 'ess',
    tag: 'Security',
    trigger: 'The database recorded an authenticator added to or removed from the account',
    to: 'Account holder (current address)',
    from: 'StockPilot Security <security@stockpilotusa.com>',
    replyTo: 'Not monitored — support link inside',
    subject: (p: { change: 'added' | 'removed' }) =>
      p.change === 'added'
        ? 'An authenticator was added to your StockPilot account'
        : 'An authenticator was removed from your StockPilot account',
    preheader: (p: { change: 'added' | 'removed' }) =>
      `An authenticator was ${p.change} ${p.change === 'added' ? 'to' : 'from'} your account. If this was not you, contact your administrator or StockPilot support right away.`,
    badge: {
      variant: 'sec',
      label: (p: { change: 'added' | 'removed' }) =>
        p.change === 'added' ? 'Authenticator added' : 'Authenticator removed',
    },
    cta: 'Contact support',
    motionNote: 'None',
    motionAsset: null,
    footer: 'ess',
  }),
  // To the owners and admins of the account's organization when the database
  // recorded an added authenticator and the app has no record of its own set-up.
  d({
    id: 'authenticator-added-unrecorded',
    family: 'security',
    name: 'Authenticator Added, No Set-up Record',
    status: 'live',
    category: 'ess',
    tag: 'Security',
    trigger:
      'The database recorded an authenticator added to a member\'s account and the app has no record of its own set-up for it (sent to the owners and admins)',
    to: 'Organization owners and admins',
    from: 'StockPilot Security <security@stockpilotusa.com>',
    replyTo: 'Not monitored — support link inside',
    subject: () => 'An authenticator was added to a member\'s account',
    preheader: () =>
      'StockPilot has no record of its own set-up for it. If the member did not do this, contact StockPilot support.',
    badge: { variant: 'sec', label: () => 'No set-up record' },
    cta: 'Contact support',
    motionNote: 'None',
    motionAsset: null,
    footer: 'ess',
  }),
  // A recovery code was used (2026-11-21, answers Q6 and Q7 of the passkey
  // plan): every authenticator app (and passkey) of the account was removed
  // and its other sessions ended. Sent to every account that spends a code.
  // The subject takes two flags only, so nothing a member typed reaches it:
  // when a method could not be removed (the review of stage 5, finding 1),
  // or the code removed nothing (REVIEW-STAGE-6B finding 2), it says only
  // that a code was used.
  d({
    id: 'recovery-code-used',
    family: 'security',
    name: 'Sign-in Methods Removed',
    status: 'live',
    category: 'ess',
    tag: 'Security',
    trigger: 'A recovery code was used on the code page or in Settings, Security',
    to: 'Account holder (current address)',
    from: 'StockPilot Security <security@stockpilotusa.com>',
    replyTo: 'Not monitored — support link inside',
    subject: (p: { methodsLeft?: boolean; nothingRemoved?: boolean } = {}) =>
      p.methodsLeft || p.nothingRemoved
        ? 'A recovery code was used on your StockPilot account'
        : 'Your StockPilot sign-in methods were removed',
    preheader: () =>
      'A recovery code was used on your account. If this was not you, reset your password now.',
    badge: {
      variant: 'sec',
      label: (p: { methodsLeft?: boolean; nothingRemoved?: boolean } = {}) =>
        p.methodsLeft || p.nothingRemoved ? 'Recovery code used' : 'Methods removed',
    },
    cta: 'Reset your password',
    motionNote: 'None',
    motionAsset: null,
    footer: 'ess',
  }),

  // A platform administrator cleared the authenticators of an account whose
  // person could no longer pass the code step. Sent to that person, after
  // the recovery; the sentences about devices are only the true ones.
  d({
    id: 'platform-access-recovered',
    family: 'security',
    name: 'Authenticators Cleared By An Administrator',
    status: 'live',
    category: 'ess',
    tag: 'Security',
    trigger:
      "A platform administrator cleared the account's authenticators from the platform console",
    to: 'Account holder (current address)',
    from: 'StockPilot Security <security@stockpilotusa.com>',
    replyTo: 'Not monitored — support link inside',
    subject: () => 'A StockPilot administrator cleared the authenticators on your account',
    preheader: () =>
      'Sign in with your password and set up your authenticator again. If you did not ask for this, contact support.',
    badge: { variant: 'sec', label: () => 'Authenticators cleared' },
    cta: 'Sign in',
    motionNote: 'None',
    motionAsset: null,
    footer: 'ess',
  }),

  // ── Invitations ───────────────────────────────────────────────────
  d({
    id: 'team-invite',
    family: 'invites',
    name: 'Team Invite',
    status: 'live',
    category: 'ess',
    tag: 'Workspace Invite',
    trigger: 'Admin invites a member to a workspace',
    to: 'Invitee (may be new to StockPilot)',
    from: 'StockPilot <hello@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: (p: { org: string }) =>
      `You’re invited to join ${p.org} on StockPilot`,
    // `roleWithArticle` carries its article ("an Operator") so the static
    // registry text stays byte-identical without baking in "an".
    preheader: (p: { inviterFirst: string; roleWithArticle: string; window: string }) =>
      `${p.inviterFirst} added you as ${p.roleWithArticle}. Accept within ${p.window} to keep the seat.`,
    badge: {
      variant: 'warn',
      label: (p: { window: string }) => `Pending · expires in ${p.window}`,
    },
    cta: 'Accept invitation',
    cta2: 'What is StockPilot?',
    motionNote: 'None · static workspace card',
    motionAsset: null,
    footer: 'ess',
  }),
  d({
    id: 'invite-reminder',
    family: 'invites',
    name: 'Invite Reminder',
    status: 'live',
    category: 'ess',
    tag: 'Workspace Invite',
    trigger: 'Invite unaccepted after 4 days',
    to: 'Invitee',
    from: 'StockPilot <hello@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: (p: { org: string }) =>
      `Reminder: you’re invited to join ${p.org} on StockPilot`,
    preheader: (p: { expiresOn: string }) =>
      `Your original invitation is still open — it now expires ${p.expiresOn}.`,
    badge: { variant: 'warn', label: () => 'Reminder · still pending' },
    cta: 'Accept invitation',
    motionNote: 'None',
    motionAsset: null,
    footer: 'ess',
  }),
  d({
    id: 'ws-ready',
    family: 'invites',
    name: 'Workspace Ready',
    status: 'live',
    category: 'ess',
    tag: 'Workspace',
    trigger: 'Workspace provisioning completes',
    to: 'Workspace owner',
    from: 'StockPilot <hello@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: (p: { org: string }) =>
      `Your ${p.org} workspace on StockPilot is ready`,
    preheader: () =>
      'Inventory, orders, and scheduling are live. Two quick steps finish setup.',
    badge: { variant: 'ok', label: () => 'Ready' },
    cta: 'Open workspace',
    cta2: 'Invite your team',
    motionNote: 'L3 · Tiles settle + check',
    motionAsset: 'tiles',
    footer: 'ess',
  }),
  d({
    id: 'portal-invite',
    family: 'invites',
    name: 'Portal Invite (Magic Link)',
    status: 'live',
    category: 'ext',
    tag: 'Supplier Portal',
    trigger: 'Supplier invites a B2B customer to their portal',
    to: 'External customer contact — may not know StockPilot',
    from: 'Sample Org via StockPilot <portal@stockpilotusa.com>',
    replyTo: 'Replies go to the supplier',
    subject: (p: { org: string }) =>
      `You’re invited to order from ${p.org}’s supplier portal`,
    preheader: () =>
      'Browse the catalog and place orders. This secure link signs you in — no password needed.',
    badge: { variant: 'purple', label: () => 'Portal access' },
    cta: 'Open the portal',
    // FLAG: registry motion "L2 · Catalog tiles" has NO corresponding row
    // in the MOTION asset registry (es-tokens.js MOTION covers 13 assets;
    // 'tiles' is assigned to Workspace Ready only). Until the motion board
    // gains a catalog-tiles asset, this email has no producible asset.
    motionNote: 'L2 · Catalog tiles',
    motionAsset: null,
    footer: 'ext',
  }),

  // ── Orders ────────────────────────────────────────────────────────
  d({
    id: 'confirm',
    family: 'orders',
    name: 'Confirm Request',
    status: 'live',
    category: 'ess',
    tag: 'Order Update',
    trigger: 'Order request created — double opt-in required',
    to: 'Requester',
    from: 'StockPilot <orders@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: (p: { orderId: string }) =>
      `Confirm ${p.orderId} to send it to the warehouse`,
    preheader: (p: { warehouse: string; window: string }) =>
      `One tap sends this request to ${p.warehouse}. Unconfirmed requests expire in ${p.window}.`,
    badge: { variant: 'warn', label: () => 'Awaiting confirmation' },
    cta: 'Confirm request',
    cta2: 'Didn’t create this?',
    motionNote: 'None · static hold state',
    motionAsset: null,
    footer: 'ess',
  }),
  d({
    id: 'received',
    family: 'orders',
    name: 'Request Received',
    status: 'live',
    category: 'pref',
    tag: 'Order Update',
    trigger: 'Confirmed request lands at the warehouse',
    to: 'Requester',
    from: 'StockPilot <orders@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: (p: { orderId: string }) => `${p.orderId} received — we’re on it`,
    preheader: (p: { submittedAt: string; warehouse: string }) =>
      `Submitted ${p.submittedAt} to ${p.warehouse}. Approval is the next step.`,
    badge: { variant: 'info', label: () => 'Received' },
    cta: 'View request',
    // The MOTION board has no timeline-tick row, so this asset was produced
    // in-house (2026-07-20): `tick` — an 11px animated dot that replaces
    // the active timeline glyph (orderTimeline currentDotImgSrc), not a
    // hero-slot asset.
    motionNote: 'L2 · Timeline tick',
    motionAsset: 'tick',
    footer: 'pref',
  }),
  d({
    id: 'approved',
    family: 'orders',
    name: 'Order Approved',
    status: 'live',
    category: 'pref',
    tag: 'Order Update',
    trigger: 'Approver approves the request',
    to: 'Requester',
    from: 'StockPilot <orders@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: (p: { orderId: string }) =>
      `${p.orderId} is approved — packing has started`,
    preheader: (p: { units: number; lines: number; shipDate: string; warehouse: string }) =>
      `Reserved ${countOf(p.units, 'unit')} across ${countOf(p.lines, 'line')}. Ships ${p.shipDate} from ${p.warehouse}.`,
    badge: { variant: 'ok', label: () => 'Approved' },
    cta: 'Track this order',
    motionNote: 'L3 · Boxes settle',
    motionAsset: 'settle',
    footer: 'pref',
  }),
  d({
    id: 'denied',
    family: 'orders',
    name: 'Order Denied',
    status: 'live',
    category: 'pref',
    tag: 'Order Update',
    trigger: 'Approver denies the request',
    to: 'Requester',
    from: 'StockPilot <orders@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: (p: { orderId: string }) => `${p.orderId} wasn’t approved`,
    preheader: (p: { reasonSummary: string }) =>
      `Reason: ${p.reasonSummary}. You can revise and resubmit.`,
    badge: { variant: 'err', label: () => 'Not approved' },
    cta: 'View request',
    cta2: 'Contact approver',
    motionNote: 'None — intentionally static',
    motionAsset: null,
    footer: 'pref',
  }),
  d({
    id: 'transit',
    family: 'orders',
    name: 'Order In Transit',
    status: 'live',
    category: 'pref',
    tag: 'Order Update',
    trigger: 'Shipment dispatched from warehouse',
    to: 'Requester',
    from: 'StockPilot <orders@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: (p: { orderId: string }) => `${p.orderId} is on the way`,
    preheader: (p: { warehouse: string; departedAt: string; eta: string; destination: string }) =>
      `Left ${p.warehouse} ${p.departedAt} · estimated ${p.eta} at ${p.destination}.`,
    badge: { variant: 'info', label: () => 'In transit' },
    cta: 'Track shipment',
    motionNote: 'L2 · Route progress',
    motionAsset: 'route',
    footer: 'pref',
  }),
  d({
    id: 'delivered',
    family: 'orders',
    name: 'Order Delivered',
    status: 'live',
    category: 'pref',
    tag: 'Order Update',
    trigger: 'Delivery confirmed / signed',
    to: 'Requester',
    from: 'StockPilot <orders@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: (p: { orderId: string }) => `${p.orderId} was delivered — thanks`,
    preheader: (p: { signer: string; destination: string; signedAt: string }) =>
      `Signed by ${p.signer} at ${p.destination}, ${p.signedAt}. Receipt inside.`,
    badge: { variant: 'ok', label: () => 'Delivered' },
    cta: 'View receipt',
    motionNote: 'L3 · Check draw',
    motionAsset: 'check',
    footer: 'pref',
  }),
  d({
    id: 'cancelled',
    family: 'orders',
    name: 'Order Cancelled',
    status: 'live',
    category: 'pref',
    tag: 'Order Update',
    trigger: 'Request cancelled by requester or ops',
    to: 'Requester',
    from: 'StockPilot <orders@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: (p: { orderId: string }) => `${p.orderId} was cancelled`,
    // `by` carries "the requester" in the sample world (may be ops).
    preheader: (p: { cancelledOn: string; by: string }) =>
      `Cancelled ${p.cancelledOn} by ${p.by}. Reserved units returned to stock.`,
    badge: { variant: 'neutral', label: () => 'Cancelled' },
    cta: 'View request',
    cta2: 'Start a new request',
    motionNote: 'None — neutral treatment',
    motionAsset: null,
    footer: 'pref',
  }),
  d({
    // LATENT: dispatch decision pending (see policy audit). Template
    // exists in code but nothing dispatches it; wiring a trigger is an
    // engineering decision — designed and ready either way.
    id: 'packing',
    family: 'orders',
    name: 'Packing Slip Generated',
    status: 'latent',
    category: 'pref',
    tag: 'Order Update',
    trigger: 'Packing slip generated (no dispatch path today)',
    to: 'Requester',
    from: 'StockPilot <orders@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: (p: { orderId: string }) => `${p.orderId} is being packaged`,
    preheader: (p: { lines: number; warehouse: string }) =>
      `${countOf(p.lines, 'line')} ${p.lines === 1 ? 'is' : 'are'} being picked and packed at ${p.warehouse}. Next: staged for delivery.`,
    badge: { variant: 'info', label: () => 'Packing' },
    cta: 'View request',
    motionNote: 'L2 · Scanner sweep',
    motionAsset: 'scanner',
    footer: 'pref',
  }),
  d({
    // LATENT: dispatch decision pending (see policy audit). Template
    // exists in code but nothing dispatches it; wiring a trigger is an
    // engineering decision — designed and ready either way.
    id: 'staged',
    family: 'orders',
    name: 'Staged for Delivery',
    status: 'latent',
    category: 'pref',
    tag: 'Order Update',
    trigger: 'Order staged / ready for pickup (no dispatch path today)',
    to: 'Requester',
    from: 'StockPilot <orders@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: (p: { orderId: string }) => `${p.orderId} is ready`,
    preheader: (p: { location: string; window: string }) =>
      `Staged at ${p.location}. Pickup window: ${p.window}.`,
    badge: { variant: 'ok', label: () => 'Ready' },
    cta: 'View pickup details',
    motionNote: 'L2 · Pin pulse',
    motionAsset: 'pin',
    footer: 'pref',
  }),

  // ── Fulfillment & returns ─────────────────────────────────────────
  d({
    id: 'partial',
    family: 'fulfillment',
    name: 'Partially Fulfilled',
    status: 'live',
    category: 'pref',
    tag: 'Order Update',
    trigger: 'Delivery signed with backordered lines outstanding',
    to: 'Requester',
    from: 'StockPilot <orders@stockpilotusa.com>',
    replyTo: 'Not monitored',
    // FLAG (registry `flag`): public order emails carry different
    // suppression behavior than account emails — unify or document
    // before launch. Surfacing for product; not solved in HTML.
    subject: (p: { orderNumber: string }) =>
      `Order ${p.orderNumber}: partially fulfilled`,
    preheader: (p: { delivered: number; total: number; back: number; eta: string }) =>
      `${p.delivered} of ${countOf(p.total, 'unit')} delivered. ${p.back} backordered — expected ${p.eta}.`,
    badge: { variant: 'warn', label: () => 'Partially fulfilled' },
    cta: 'View order',
    // FLAG: registry motion "L2 · Split progress" has NO corresponding
    // row in the MOTION asset registry — no producible asset today.
    motionNote: 'L2 · Split progress',
    motionAsset: null,
    footer: 'pref',
  }),
  d({
    id: 'back-shipped',
    family: 'fulfillment',
    name: 'Backordered Items Shipped',
    status: 'live',
    category: 'pref',
    tag: 'Order Update',
    trigger: 'Backordered lines dispatched',
    to: 'Requester',
    from: 'StockPilot <orders@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: (p: { orderNumber: string }) =>
      `Order ${p.orderNumber}: backordered items shipped`,
    preheader: (p: { units: number; warehouse: string; shipDate: string; method: string }) =>
      `The remaining ${p.units === 1 ? 'unit' : `${p.units} units`} left ${p.warehouse} ${p.shipDate} via ${p.method}.`,
    badge: { variant: 'info', label: () => 'Backorder shipped' },
    cta: 'Track shipment',
    motionNote: 'L2 · Route progress',
    motionAsset: 'route',
    footer: 'pref',
  }),
  d({
    id: 'partial-receipt',
    family: 'fulfillment',
    name: 'Partial Delivery Receipt',
    status: 'live',
    category: 'ext',
    tag: 'Delivery Receipt',
    trigger: 'Signature captured on a partial delivery',
    to: 'Signer — may not be the requester or a StockPilot user',
    from: 'Sample Org via StockPilot <orders@stockpilotusa.com>',
    replyTo: 'Replies go to the supplier',
    subject: (p: { orderNumber: string }) =>
      `Order ${p.orderNumber}: partial delivery receipt`,
    preheader: (p: { units: number; destination: string; date: string }) =>
      `Receipt for ${countOf(p.units, 'unit')} received and signed at ${p.destination}, ${p.date}.`,
    badge: { variant: 'neutral', label: () => 'Receipt' },
    cta: 'View receipt',
    motionNote: 'None — receipt is static',
    motionAsset: null,
    footer: 'ext',
  }),
  d({
    id: 'return-prompt',
    family: 'fulfillment',
    name: 'Return Prompt',
    status: 'live',
    category: 'pref',
    tag: 'Order Update',
    trigger: '3 days after delivery, if return window open',
    to: 'Requester',
    from: 'StockPilot <orders@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: () => 'Need to return anything from your order?',
    // rec: 'Order #7741-2205 — returns open through May 27'
    // (refined subject awaiting product sign-off — do not implement yet)
    preheader: (p: { orderNumber: string; returnBy: string }) =>
      `Order ${p.orderNumber} · unused items accepted through ${p.returnBy}. Takes about a minute.`,
    badge: {
      variant: 'neutral',
      label: (p: { deliveredOn: string }) => `Delivered ${p.deliveredOn}`,
    },
    cta: 'Start a return',
    cta2: 'Return policy',
    motionNote: 'L2 · Reverse route',
    motionAsset: 'reverse',
    footer: 'pref',
  }),
  // Returns RX-1 (2026-10-05): the requester's progress on a return they
  // asked for, outside the original design package (like maintenance-
  // resolved). One template, five events; the words come from core's
  // returns copy, which never names a rack, a disposition or a reason.
  // Returns RX-2 adds the exchange's events and the replacement order's
  // reworded ones (server/email/replacement-update.ts and the return
  // prompt's replacement branch). Two other button words: "Start a return"
  // (the replacement's completion, its own return page) and "View your
  // replacement" (a member's button, opening the replacement order). A
  // signer who is not the requester gets the hand-over receipt, no button.
  d({
    id: 'return-update',
    family: 'fulfillment',
    name: 'Return Update',
    status: 'live',
    category: 'pref',
    tag: 'Return Update',
    trigger:
      'A requester-sourced return is received, approved, received in, declined or cancelled; an exchange is approved, or its replacement is changed, cancelled, ready, on the way, partly handed over, handed over or closed',
    to: "Requester (a replacement's hand-over receipt: a signer who is not the requester)",
    from: 'StockPilot <orders@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: (p: { returnNumber: string; summary: string }) => `Return ${p.returnNumber}: ${p.summary}`,
    preheader: (p: { sentence: string }) => p.sentence,
    badge: { variant: 'info', label: (p: { label: string }) => p.label },
    cta: 'View your return',
    motionNote: 'None',
    motionAsset: null,
    footer: 'pref',
  }),

  // ── Rentals ───────────────────────────────────────────────────────
  d({
    id: 'rental-out',
    family: 'rentals',
    name: 'Rental Checked Out',
    status: 'live',
    category: 'pref',
    tag: 'Rental',
    trigger: 'Equipment checked out to a borrower',
    to: 'Borrower',
    from: 'StockPilot <rentals@stockpilotusa.com>',
    replyTo: 'Not monitored',
    // FLAG (registry `flag`): rental emails currently ship with no
    // unsubscribe or preference mechanism. Product must classify each
    // as essential vs. preference-controlled before this footer goes
    // live ("rental classification decision" — see policy flags).
    subject: () => 'Your rental is checked out',
    // rec: 'Scanner Z-220 checked out — due back Jun 9'
    // (refined subject awaiting product sign-off — do not implement yet)
    preheader: (p: { item: string; qty: number; due: string; location: string }) =>
      `${p.item} ×${p.qty} · due ${p.due} at ${p.location}.`,
    badge: { variant: 'info', label: () => 'Checked out' },
    cta: 'View rental',
    motionNote: 'L2 · Tag swing',
    motionAsset: 'tag',
    footer: 'pref',
  }),
  d({
    id: 'rental-returned',
    family: 'rentals',
    name: 'Rental Returned',
    status: 'live',
    category: 'pref',
    tag: 'Rental',
    trigger: 'Equipment checked back in',
    to: 'Borrower',
    from: 'StockPilot <rentals@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: () => 'Thanks — your rental has been returned',
    preheader: (p: { item: string; qty: number; at: string }) =>
      `${p.item} ×${p.qty} checked in ${p.at}. All set.`,
    badge: { variant: 'ok', label: () => 'Returned' },
    cta: 'View record',
    motionNote: 'L3 · Check draw',
    motionAsset: 'check',
    footer: 'pref',
  }),
  d({
    id: 'rental-overdue',
    family: 'rentals',
    name: 'Rental Overdue',
    status: 'live',
    category: 'pref',
    tag: 'Rental',
    trigger: 'Daily check finds rental past due',
    to: 'Borrower',
    from: 'StockPilot <rentals@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: () => 'Reminder: your rental is overdue',
    // rec: 'Scanner Z-220 was due Jun 9 — please return it'
    // (refined subject awaiting product sign-off — do not implement yet)
    preheader: (p: { due: string; overdueFor: string }) =>
      `Due ${p.due} — ${p.overdueFor} ago. Others are waiting on this equipment.`,
    badge: {
      variant: 'err',
      // Owner-approved amendment 2026-07-20: the design's verbatim builder
      // said "· N days" flat, but 1 day is the COMMON case (the cron nudges
      // on the first overdue day) and "Overdue · 1 days" led the email.
      label: (p: { overdueDays: number }) =>
        `Overdue · ${p.overdueDays} ${p.overdueDays === 1 ? 'day' : 'days'}`,
    },
    cta: 'Review rental',
    cta2: 'Contact equipment desk',
    motionNote: 'L1 · Clock arc (restrained)',
    motionAsset: 'clock-arc',
    footer: 'pref',
  }),

  // ── Schedule ──────────────────────────────────────────────────────
  d({
    id: 'sched-tmrw',
    family: 'schedule',
    name: 'Schedule Reminder — Tomorrow',
    status: 'live',
    category: 'pref',
    tag: 'Schedule',
    trigger: '24h before an assigned event',
    to: 'Assignee',
    from: 'StockPilot <schedule@stockpilotusa.com>',
    replyTo: 'Not monitored',
    // `when` is the day word the SENDER computed ("today" / "tomorrow" / a
    // weekday). It defaults to 'tomorrow' so the catalog preview and every
    // existing content pin render unchanged, but the cron always passes the
    // real one — this template covers any event inside the day-ahead window,
    // and a good share of those are later the same day.
    subject: (p: { event: string; when?: string }) =>
      `Reminder: ${p.event} — ${p.when ?? 'tomorrow'}`,
    preheader: (p: { when: string; where: string }) =>
      `${p.when} · ${p.where}. Assigned to you.`,
    badge: { variant: 'info', label: (p: { day?: string } = {}) => p.day ?? 'Tomorrow' },
    cta: 'Open schedule',
    motionNote: 'L2 · Calendar tile',
    motionAsset: 'calendar',
    footer: 'pref',
  }),
  d({
    id: 'sched-hour',
    family: 'schedule',
    name: 'Schedule Reminder — 1 Hour',
    status: 'live',
    category: 'pref',
    tag: 'Schedule',
    trigger: '60 min before an assigned event',
    to: 'Assignee',
    from: 'StockPilot <schedule@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: (p: { event: string }) => `Reminder: ${p.event} — in 1 hour`,
    // `note` carries its own trailing period ("Scanners staged at the equipment cage.").
    preheader: (p: { start: string; where: string; note: string }) =>
      `Starts ${p.start} · ${p.where}. ${p.note}`,
    badge: { variant: 'warn', label: () => 'Starts in 1 hour' },
    cta: 'Open schedule',
    motionNote: 'L2 · Clock hand',
    motionAsset: 'clock',
    footer: 'pref',
  }),

  // ── Digest ────────────────────────────────────────────────────────
  d({
    id: 'digest',
    family: 'digest',
    name: 'Weekly Digest',
    status: 'live',
    category: 'pref',
    tag: 'Weekly Digest',
    // vercel.json runs the cron at 14:00 UTC for every org; the footer states
    // that instant in the workspace's time zone (digestScheduleLabel).
    trigger: 'Scheduled — Monday 14:00 UTC',
    to: 'Subscribed workspace members',
    from: 'StockPilot <digest@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: (p: { date: string }) => `StockPilot weekly digest — ${p.date}`,
    preheader: (p: { actions: number; orders: number; overdue: number }) =>
      `${p.actions} things need action · ${p.orders} orders received · ${p.overdue} overdue rental. Two-minute read.`,
    badge: { variant: 'info', label: (p: { range: string }) => p.range },
    cta: 'Open dashboard',
    motionNote: 'L2 · Bars rise',
    motionAsset: 'bars',
    footer: 'pref',
  }),
  d({
    id: 'digest-preview',
    family: 'digest',
    name: 'Digest Preview',
    status: 'live',
    category: 'pref',
    tag: 'Weekly Digest',
    trigger: 'User clicks “Send me a preview” in settings',
    to: 'Requesting user only',
    from: 'StockPilot <digest@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: (p: { date: string }) =>
      `[Preview] StockPilot weekly digest — ${p.date}`,
    preheader: () => 'Test render sent only to you — not the scheduled digest.',
    badge: { variant: 'purple', label: () => 'Preview' },
    cta: 'Open dashboard',
    motionNote: 'None in preview banner',
    motionAsset: null,
    footer: 'pref',
  }),

  // ── Support ───────────────────────────────────────────────────────
  d({
    id: 'support-ticket',
    family: 'support',
    name: 'Support Ticket Notification',
    status: 'live',
    category: 'int',
    tag: 'Internal',
    trigger: 'Customer submits a support request',
    to: 'StockPilot support staff',
    from: 'StockPilot Support <tickets@stockpilotusa.com>',
    replyTo: 'Reply-to set to the customer',
    // FLAG (registry `flag`): submitters get no acknowledgment and no
    // resolution email today. Two recommended concepts are designed
    // alongside (support-received / support-resolved) — not currently live.
    subject: (p: { subject: string }) => `[StockPilot support] ${p.subject}`,
    preheader: (p: { priority: string; category: string; org: string; source: string }) =>
      `${p.priority} · ${p.category} · ${p.org} · ${p.source}. Full message inside.`,
    badge: {
      variant: 'err',
      label: (p: { priority: string }) => `${p.priority} priority`,
    },
    cta: 'Open ticket',
    cta2: 'Reply to customer',
    motionNote: 'None — triage speed',
    motionAsset: null,
    footer: 'int',
  }),
  d({
    // CONCEPT: not a live production email until product signs off.
    // Build behind a disabled flag; do NOT dispatch.
    id: 'support-received',
    family: 'support',
    name: 'Support Request Received',
    status: 'concept',
    category: 'ess',
    tag: 'Support',
    trigger: 'PROPOSED — on ticket submission',
    to: 'Submitter',
    from: 'StockPilot Support <support@stockpilotusa.com>',
    replyTo: 'Replies append to the ticket',
    subject: (p: { summary: string }) => `We got your request — ${p.summary}`,
    preheader: (p: { ticketId: string; sla: string }) =>
      `Ticket ${p.ticketId} is in the queue. Typical first response: within ${p.sla}.`,
    badge: { variant: 'info', label: () => 'In the queue' },
    cta: 'View ticket',
    motionNote: 'None',
    motionAsset: null,
    footer: 'ess',
  }),
  d({
    // CONCEPT: not a live production email until product signs off.
    // Build behind a disabled flag; do NOT dispatch.
    id: 'support-resolved',
    family: 'support',
    name: 'Support Request Resolved',
    status: 'concept',
    category: 'ess',
    tag: 'Support',
    trigger: 'PROPOSED — on ticket resolution',
    to: 'Submitter',
    from: 'StockPilot Support <support@stockpilotusa.com>',
    replyTo: 'Replies reopen the ticket',
    subject: (p: { subject: string }) => `Resolved: ${p.subject}`,
    preheader: (p: { ticketId: string; closedOn: string; window: string }) =>
      `${p.ticketId} closed ${p.closedOn}. Reply within ${p.window} to reopen it.`,
    badge: { variant: 'ok', label: () => 'Resolved' },
    cta: 'View resolution',
    motionNote: 'None',
    motionAsset: null,
    footer: 'ess',
  }),

  // ── Maintenance (2026-08-06, Maintenance Resolved program) ─────────
  d({
    id: 'maintenance-resolved',
    family: 'maintenance',
    name: 'Maintenance Request Resolved',
    status: 'live',
    category: 'ess',
    tag: 'Maintenance',
    trigger: 'A manage-holder marks a maintenance request resolved',
    to: 'Requester',
    from: 'StockPilot <maintenance@stockpilotusa.com>',
    replyTo: 'Not monitored',
    subject: (p: { handle: string }) =>
      `Maintenance request ${p.handle} marked resolved`,
    preheader: (p: { resolverName: string }) =>
      `Recorded by ${p.resolverName} in StockPilot. The resolution note and any proof photos are inside.`,
    badge: { variant: 'ok', label: () => 'Marked resolved' },
    cta: 'View request',
    motionNote: 'L3 · Check draw',
    motionAsset: 'check',
    footer: 'ess',
  }),
];

export type EsEmailId = (typeof ES_EMAILS)[number]['id'];

const BY_ID = new Map(ES_EMAILS.map((e) => [e.id, e]));

/** Look up a registry entry; throws on unknown ids (a template bug, not a runtime state). */
export function esEmailById(id: string): EsEmailDefinition {
  const def = BY_ID.get(id);
  if (!def) throw new Error(`[es] unknown email id: ${id}`);
  return def;
}
