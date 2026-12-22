import { describe, expect, it } from 'vitest';

import { ES_EMAILS, esEmailById } from './registry';

/**
 * Registry fidelity — subjects, preheaders, badges, senders, and
 * category/footer mapping reproduce docs/design/email-system/es-tokens.js
 * byte-for-byte when fed the sample-world values.
 *
 * NOTE ON COUNT: the design prose says "28 templates" everywhere, but
 * ES.EMAILS in es-tokens.js contains 29 rows (25 live + 2 latent +
 * 2 concept) and the implementation prompt's own family list also sums
 * to 29. The registry array is the operative source of truth
 * ("implement every row of ES.EMAILS"), so 29 it is — the 28-vs-29
 * miscount is flagged to the owner in registry.ts.
 *
 * COUNT UPDATE (2026-08-06, Maintenance Resolved program): a 30th row,
 * `maintenance-resolved`, ships outside the original 29-row design
 * package (docs/superpowers/plans/2026-08-06-maintenance-resolved.md,
 * spec §6.1) — the counts below move 29 -> 30 and 25 -> 26 live; the
 * `maintenance` family is new (1 row).
 */

interface Expected {
  id: string;
  subject: string;
  subjectParams?: Record<string, unknown>;
  preheader: string;
  preheaderParams?: Record<string, unknown>;
  badge?: string;
  badgeParams?: Record<string, unknown>;
}

// Byte-identical strings from the EMAILS registry (note the typographic
// apostrophes, em dashes, middle dots, en dashes, and multiplication signs).
const EXPECTED: Expected[] = [
  {
    id: 'pw-reset',
    subject: 'Reset your StockPilot password',
    preheader:
      'This link works for 60 minutes. If you didn’t ask for it, you can safely ignore this email.',
    preheaderParams: { linkExpiry: '60 minutes' },
    badge: 'Security',
  },
  {
    id: 'signin',
    subject: 'New sign-in to your StockPilot account',
    preheader:
      'Chrome on macOS near Ashton, CA · Jun 12, 2:41 PM PT. Wasn’t you? Secure your account now.',
    preheaderParams: {
      summary: 'Chrome on macOS near Ashton, CA',
      time: 'Jun 12, 2:41 PM PT',
    },
    badge: 'New sign-in',
  },
  {
    id: 'team-invite',
    subject: 'You’re invited to join ACE North Region on StockPilot',
    subjectParams: { org: 'ACE North Region' },
    preheader: 'Carsten added you as an Operator. Accept within 7 days to keep the seat.',
    preheaderParams: {
      inviterFirst: 'Carsten',
      roleWithArticle: 'an Operator',
      window: '7 days',
    },
    badge: 'Pending · expires in 7 days',
    badgeParams: { window: '7 days' },
  },
  {
    id: 'invite-reminder',
    subject: 'Reminder: you’re invited to join ACE North Region on StockPilot',
    subjectParams: { org: 'ACE North Region' },
    preheader: 'Your original invitation is still open — it now expires Wed, Jun 3.',
    preheaderParams: { expiresOn: 'Wed, Jun 3' },
    badge: 'Reminder · still pending',
  },
  {
    id: 'ws-ready',
    subject: 'Your ACE North Region workspace on StockPilot is ready',
    subjectParams: { org: 'ACE North Region' },
    preheader: 'Inventory, orders, and scheduling are live. Two quick steps finish setup.',
    badge: 'Ready',
  },
  {
    id: 'portal-invite',
    subject: 'You’re invited to order from ACE North Region’s supplier portal',
    subjectParams: { org: 'ACE North Region' },
    preheader:
      'Browse the catalog and place orders. This secure link signs you in — no password needed.',
    badge: 'Portal access',
  },
  {
    id: 'confirm',
    subject: 'Confirm WO-04292026 to send it to the warehouse',
    subjectParams: { orderId: 'WO-04292026' },
    preheader:
      'One tap sends this request to WHA — Ashton. Unconfirmed requests expire in 48 hours.',
    preheaderParams: { warehouse: 'WHA — Ashton', window: '48 hours' },
    badge: 'Awaiting confirmation',
  },
  {
    id: 'received',
    subject: 'WO-04292026 received — we’re on it',
    subjectParams: { orderId: 'WO-04292026' },
    preheader: 'Submitted Apr 24, 11:32 AM to WHA — Ashton. Approval is the next step.',
    preheaderParams: { submittedAt: 'Apr 24, 11:32 AM', warehouse: 'WHA — Ashton' },
    badge: 'Received',
  },
  {
    id: 'approved',
    subject: 'WO-04292026 is approved — packing has started',
    subjectParams: { orderId: 'WO-04292026' },
    preheader: 'Reserved 46 units across 5 lines. Ships Apr 29 from WHA — Ashton.',
    preheaderParams: { units: 46, lines: 5, shipDate: 'Apr 29', warehouse: 'WHA — Ashton' },
    badge: 'Approved',
  },
  {
    id: 'denied',
    subject: 'WO-04292026 wasn’t approved',
    subjectParams: { orderId: 'WO-04292026' },
    preheader:
      'Reason: quarterly budget cap for ALP — Brookfield. You can revise and resubmit.',
    preheaderParams: { reasonSummary: 'quarterly budget cap for ALP — Brookfield' },
    badge: 'Not approved',
  },
  {
    id: 'transit',
    subject: 'WO-04292026 is on the way',
    subjectParams: { orderId: 'WO-04292026' },
    preheader:
      'Left WHA — Ashton Apr 28, 7:15 AM · estimated Apr 29 by 5 PM at ALP — Brookfield.',
    preheaderParams: {
      warehouse: 'WHA — Ashton',
      departedAt: 'Apr 28, 7:15 AM',
      eta: 'Apr 29 by 5 PM',
      destination: 'ALP — Brookfield',
    },
    badge: 'In transit',
  },
  {
    id: 'delivered',
    subject: 'WO-04292026 was delivered — thanks',
    subjectParams: { orderId: 'WO-04292026' },
    preheader: 'Signed by M. Okafor at ALP — Brookfield, Apr 29, 2:12 PM. Receipt inside.',
    preheaderParams: {
      signer: 'M. Okafor',
      destination: 'ALP — Brookfield',
      signedAt: 'Apr 29, 2:12 PM',
    },
    badge: 'Delivered',
  },
  {
    id: 'cancelled',
    subject: 'WO-04292026 was cancelled',
    subjectParams: { orderId: 'WO-04292026' },
    preheader: 'Cancelled Apr 26 by the requester. Reserved units returned to stock.',
    preheaderParams: { cancelledOn: 'Apr 26', by: 'the requester' },
    badge: 'Cancelled',
  },
  {
    id: 'packing',
    subject: 'WO-04292026 is being packaged',
    subjectParams: { orderId: 'WO-04292026' },
    preheader:
      '5 lines are being picked and packed at WHA — Ashton. Next: staged for delivery.',
    preheaderParams: { lines: 5, warehouse: 'WHA — Ashton' },
    badge: 'Packing',
  },
  {
    id: 'staged',
    subject: 'WO-04292026 is ready',
    subjectParams: { orderId: 'WO-04292026' },
    preheader: 'Staged at WHA — Ashton, Dock 3. Pickup window: Apr 28, 6–9 AM.',
    preheaderParams: { location: 'WHA — Ashton, Dock 3', window: 'Apr 28, 6–9 AM' },
    badge: 'Ready',
  },
  {
    id: 'partial',
    subject: 'Order #7741-2205: partially fulfilled',
    subjectParams: { orderNumber: '#7741-2205' },
    preheader: '38 of 46 units delivered. 8 backordered — expected within 2 weeks.',
    preheaderParams: { delivered: 38, total: 46, back: 8, eta: 'within 2 weeks' },
    badge: 'Partially fulfilled',
  },
  {
    id: 'back-shipped',
    subject: 'Order #7741-2205: backordered items shipped',
    subjectParams: { orderNumber: '#7741-2205' },
    preheader: 'The remaining 8 units left WHA — Ashton May 8 via ground.',
    preheaderParams: {
      units: 8,
      warehouse: 'WHA — Ashton',
      shipDate: 'May 8',
      method: 'ground',
    },
    badge: 'Backorder shipped',
  },
  {
    id: 'partial-receipt',
    subject: 'Order #7741-2205: partial delivery receipt',
    subjectParams: { orderNumber: '#7741-2205' },
    preheader: 'Receipt for 38 units received and signed at ALP — Brookfield, Apr 29.',
    preheaderParams: { units: 38, destination: 'ALP — Brookfield', date: 'Apr 29' },
    badge: 'Receipt',
  },
  {
    id: 'return-prompt',
    subject: 'Need to return anything from your order?',
    preheader: 'Order #7741-2205 · unused items accepted through May 27. Takes about a minute.',
    preheaderParams: { orderNumber: '#7741-2205', returnBy: 'May 27' },
    badge: 'Delivered Apr 29',
    badgeParams: { deliveredOn: 'Apr 29' },
  },
  {
    id: 'rental-out',
    subject: 'Your rental is checked out',
    preheader: 'Handheld Scanner Z-220 ×2 · due Jun 9 at WHA — Ashton equipment cage.',
    preheaderParams: {
      item: 'Handheld Scanner Z-220',
      qty: 2,
      due: 'Jun 9',
      location: 'WHA — Ashton equipment cage',
    },
    badge: 'Checked out',
  },
  {
    id: 'rental-returned',
    subject: 'Thanks — your rental has been returned',
    preheader: 'Scanner Z-220 ×2 checked in Jun 8, 4:05 PM. All set.',
    preheaderParams: { item: 'Scanner Z-220', qty: 2, at: 'Jun 8, 4:05 PM' },
    badge: 'Returned',
  },
  {
    id: 'rental-overdue',
    subject: 'Reminder: your rental is overdue',
    preheader: 'Due Jun 9 — 4 days ago. Others are waiting on this equipment.',
    preheaderParams: { due: 'Jun 9', overdueFor: '4 days' },
    badge: 'Overdue · 4 days',
    badgeParams: { overdueDays: 4 },
  },
  {
    id: 'sched-tmrw',
    subject: 'Reminder: Cycle count — Aisle 4 — tomorrow',
    subjectParams: { event: 'Cycle count — Aisle 4' },
    preheader: 'Thu, Jun 11 · 9:00–11:00 AM PT · WHA — Ashton. Assigned to you.',
    preheaderParams: { when: 'Thu, Jun 11 · 9:00–11:00 AM PT', where: 'WHA — Ashton' },
    badge: 'Tomorrow',
  },
  {
    id: 'sched-hour',
    subject: 'Reminder: Cycle count — Aisle 4 — in 1 hour',
    subjectParams: { event: 'Cycle count — Aisle 4' },
    preheader: 'Starts 9:00 AM PT · WHA — Ashton. Scanners staged at the equipment cage.',
    preheaderParams: {
      start: '9:00 AM PT',
      where: 'WHA — Ashton',
      note: 'Scanners staged at the equipment cage.',
    },
    badge: 'Starts in 1 hour',
  },
  {
    id: 'digest',
    subject: 'StockPilot weekly digest — Jun 15, 2026',
    subjectParams: { date: 'Jun 15, 2026' },
    preheader: '3 things need action · 14 orders received · 1 overdue rental. Two-minute read.',
    preheaderParams: { actions: 3, orders: 14, overdue: 1 },
    badge: 'Jun 8 – 14',
    badgeParams: { range: 'Jun 8 – 14' },
  },
  {
    id: 'digest-preview',
    subject: '[Preview] StockPilot weekly digest — Jun 15, 2026',
    subjectParams: { date: 'Jun 15, 2026' },
    preheader: 'Test render sent only to you — not the scheduled digest.',
    badge: 'Preview',
  },
  {
    id: 'support-ticket',
    subject: '[StockPilot support] Barcode labels misprinting from bulk export',
    subjectParams: { subject: 'Barcode labels misprinting from bulk export' },
    preheader: 'High · Bug report · Meridian Supply Co · in-app. Full message inside.',
    preheaderParams: {
      priority: 'High',
      category: 'Bug report',
      org: 'Meridian Supply Co',
      source: 'in-app',
    },
    badge: 'High priority',
    badgeParams: { priority: 'High' },
  },
  {
    id: 'support-received',
    subject: 'We got your request — barcode labels misprinting',
    subjectParams: { summary: 'barcode labels misprinting' },
    preheader:
      'Ticket SUP-1187 is in the queue. Typical first response: within 4 business hours.',
    preheaderParams: { ticketId: 'SUP-1187', sla: '4 business hours' },
    badge: 'In the queue',
  },
  {
    id: 'support-resolved',
    subject: 'Resolved: barcode labels misprinting from bulk export',
    subjectParams: { subject: 'barcode labels misprinting from bulk export' },
    preheader: 'SUP-1187 closed Jun 13. Reply within 7 days to reopen it.',
    preheaderParams: { ticketId: 'SUP-1187', closedOn: 'Jun 13', window: '7 days' },
    badge: 'Resolved',
  },
  {
    id: 'email-change-new',
    subject: 'Confirm your new StockPilot email',
    preheader:
      'Confirm this address to finish changing your sign-in email. This link works for 60 minutes.',
    preheaderParams: { linkExpiry: '60 minutes' },
    badge: 'Confirm email',
  },
  {
    id: 'email-change-current',
    subject: 'Approve changing your StockPilot email to carsten@example.com',
    subjectParams: { newEmail: 'carsten@example.com' },
    preheader:
      'A request was made to change your sign-in email. Approve it only if that was you — 60 minutes to act.',
    preheaderParams: { linkExpiry: '60 minutes' },
    badge: 'Approve change',
  },
  {
    id: 'email-changed',
    subject: 'Your StockPilot email was changed',
    preheader:
      'This account now signs in as carsten@example.com. If that wasn’t you, contact your administrator right away.',
    preheaderParams: { newEmail: 'carsten@example.com' },
    badge: 'Email changed',
  },
  {
    id: 'signin-signed-out',
    subject: 'We ended every session of your StockPilot account',
    preheader:
      'You said a sign-in was not you, so every session of your account has been ended. Reset your password now.',
    badge: 'Sessions ended',
  },
  {
    // Fixed words: the member's own name is never in the subject.
    id: 'signin-reported',
    subject: 'A member reported a sign-in they did not make',
    preheader:
      'Every session of their account has been ended. See the sign-in alerts of your organization.',
    badge: 'Reported sign-in',
  },
  {
    id: 'account-delete-code',
    subject: 'Your code to delete your StockPilot account',
    preheader:
      'Enter this code to confirm deleting your account. It works for 10 minutes. If you did not ask, nothing happens unless the code is used.',
    preheaderParams: { codeExpiry: '10 minutes' },
    badge: 'Delete account',
  },
  {
    id: 'invite-signup-code',
    subject: 'Your StockPilot sign-up code',
    preheader:
      'Enter this code to create your account. It works for 10 minutes. If you did not ask to join, ignore this email.',
    preheaderParams: { codeExpiry: '10 minutes' },
    badge: 'Sign-up code',
  },
  {
    id: 'passkey-added',
    subject: 'A passkey was added to your StockPilot account',
    preheader:
      'A passkey was added from Chrome on macOS. If this was not you, remove it in Settings, Security, and change your password.',
    preheaderParams: { device: 'Chrome on macOS' },
    badge: 'Passkey added',
  },
  {
    id: 'passkey-removed',
    subject: 'A passkey was removed from your StockPilot account',
    preheader:
      'A passkey was removed and your other devices were signed out. If this was not you, change your password now.',
    badge: 'Passkey removed',
  },
  {
    id: 'passkey-sign-in-ended',
    subject: 'We ended a sign-in to your StockPilot account',
    preheader:
      'We could not confirm a sign-in to your account was you, so we ended it. Reset your password now.',
    badge: 'Sign-in ended',
  },
  {
    id: 'recovery-code-used',
    subject: 'Your StockPilot sign-in methods were removed',
    preheader:
      'A recovery code was used on your account. If this was not you, reset your password now.',
    badge: 'Methods removed',
  },
  {
    id: 'platform-access-recovered',
    subject: 'A StockPilot administrator cleared the authenticators on your account',
    preheader:
      'Sign in with your password and set up your authenticator again. If you did not ask for this, contact support.',
    badge: 'Authenticators cleared',
  },
  {
    id: 'return-update',
    subject: 'Return RMA-20261005-ABC123: approved',
    subjectParams: { returnNumber: 'RMA-20261005-ABC123', summary: 'approved' },
    preheader: 'Your return was approved. Bring or send the item back as arranged with the warehouse.',
    preheaderParams: { sentence: 'Your return was approved. Bring or send the item back as arranged with the warehouse.' },
    badge: 'Approved',
    badgeParams: { label: 'Approved' },
  },
  {
    id: 'authenticator-changed',
    subject: 'An authenticator was added to your StockPilot account',
    subjectParams: { change: 'added' },
    preheader:
      'An authenticator was added to your account. If this was not you, contact your administrator or StockPilot support right away.',
    preheaderParams: { change: 'added' },
    badge: 'Authenticator added',
    badgeParams: { change: 'added' },
  },
  {
    id: 'authenticator-added-unrecorded',
    subject: "An authenticator was added to a member's account",
    preheader:
      'StockPilot has no record of its own set-up for it. If the member did not do this, contact StockPilot support.',
    badge: 'No set-up record',
  },
  {
    id: 'maintenance-resolved',
    subject: 'Maintenance request MR-2026-000123 marked resolved',
    subjectParams: { handle: 'MR-2026-000123' },
    preheader:
      'Recorded by Dana Keeler in StockPilot. The resolution note and any proof photos are inside.',
    preheaderParams: { resolverName: 'Dana Keeler' },
    badge: 'Marked resolved',
  },
];

describe('es registry — shape', () => {
  it('carries every row of ES.EMAILS (45 — 29 design-package rows + Maintenance Resolved 2026-08-06 + the 3 email-change rows 2026-08-25 + Return Update 2026-10-05 + Account Deletion Code 2026-11-15 + the 2 sign-in alert answers 2026-11-21 + the passkey emails + Invite Sign-up Code 2026-12-14 + the 2 authenticator change emails)', () => {
    // + the recovery code email (stage 5 of the passkeys, 2026-11-21).
    // Re-pinned by web/platform-account-recovery
    expect(ES_EMAILS).toHaveLength(45);
    expect(EXPECTED).toHaveLength(45);
    expect(new Set(ES_EMAILS.map((e) => e.id)).size).toBe(45);
  });

  it('splits into 41 live + 2 latent + 2 concept', () => {
    const by = (st: string) => ES_EMAILS.filter((e) => e.status === st).length;
    expect(by('live')).toBe(41);
    expect(by('latent')).toBe(2);
    expect(by('concept')).toBe(2);
  });

  it('matches the family counts from the design package', () => {
    const by = (fam: string) => ES_EMAILS.filter((e) => e.family === fam).length;
    // 2 design-package rows + 3 email-change rows (2026-08-25) + the
    // account deletion code (2026-11-15) + the member's "every session
    // ended" and the admins' "reported a sign-in" (2026-11-21) + the passkey
    // emails + the invite sign-up code (2026-12-14).
    expect(by('security')).toBe(16);
    expect(by('invites')).toBe(4);
    expect(by('orders')).toBe(9);
    // 4 design-package rows + Return Update (returns RX-1, 2026-10-05).
    expect(by('fulfillment')).toBe(5);
    expect(by('rentals')).toBe(3);
    expect(by('schedule')).toBe(2);
    expect(by('digest')).toBe(2);
    expect(by('support')).toBe(3);
    // 2026-08-06 Maintenance Resolved program — outside the original
    // 29-row design package (see the COUNT UPDATE flag above).
    expect(by('maintenance')).toBe(1);
  });

  it('maps footer type to category exactly (registry foot === cat on every row)', () => {
    for (const e of ES_EMAILS) {
      expect(e.footer, e.id).toBe(e.category);
    }
    // Spot-check the category semantics the families rely on.
    expect(esEmailById('confirm').category).toBe('ess'); // double opt-in is essential
    expect(esEmailById('received').category).toBe('pref');
    expect(esEmailById('portal-invite').category).toBe('ext');
    expect(esEmailById('partial-receipt').category).toBe('ext');
    expect(esEmailById('support-ticket').category).toBe('int');
  });

  it('keeps the registry senders verbatim', () => {
    expect(esEmailById('pw-reset').from).toBe(
      'StockPilot Security <security@stockpilotusa.com>',
    );
    expect(esEmailById('approved').from).toBe('StockPilot <orders@stockpilotusa.com>');
    expect(esEmailById('rental-out').from).toBe('StockPilot <rentals@stockpilotusa.com>');
    expect(esEmailById('sched-tmrw').from).toBe('StockPilot <schedule@stockpilotusa.com>');
    expect(esEmailById('digest').from).toBe('StockPilot <digest@stockpilotusa.com>');
    expect(esEmailById('portal-invite').from).toBe(
      'Sample Org via StockPilot <portal@stockpilotusa.com>',
    );
    expect(esEmailById('support-ticket').from).toBe(
      'StockPilot Support <tickets@stockpilotusa.com>',
    );
    expect(esEmailById('support-ticket').replyTo).toBe('Reply-to set to the customer');
    expect(esEmailById('maintenance-resolved').from).toBe(
      'StockPilot <maintenance@stockpilotusa.com>',
    );
  });

  it('assigns motion assets only where the MOTION registry has one', () => {
    const asset = (id: string) => esEmailById(id).motionAsset;
    expect(asset('pw-reset')).toBe('lock');
    expect(asset('signin')).toBe('pulse');
    expect(asset('ws-ready')).toBe('tiles');
    expect(asset('approved')).toBe('settle');
    expect(asset('transit')).toBe('route');
    expect(asset('back-shipped')).toBe('route');
    expect(asset('return-prompt')).toBe('reverse');
    expect(asset('packing')).toBe('scanner');
    expect(asset('staged')).toBe('pin');
    expect(asset('delivered')).toBe('check');
    expect(asset('rental-returned')).toBe('check');
    expect(asset('rental-out')).toBe('tag');
    expect(asset('rental-overdue')).toBe('clock-arc');
    expect(asset('sched-hour')).toBe('clock');
    expect(asset('sched-tmrw')).toBe('calendar');
    expect(asset('digest')).toBe('bars');
    expect(asset('maintenance-resolved')).toBe('check');
    // received "Timeline tick": produced in-house (11px inline dot).
    expect(asset('received')).toBe('tick');
    // No motion on denied / cancelled / receipts / support ticket
    // (prompt rule), and none where the MOTION board has no asset
    // (portal-invite "Catalog tiles", partial "Split progress" —
    // flagged in registry.ts).
    for (const id of [
      'team-invite',
      'invite-reminder',
      'portal-invite',
      'confirm',
      'denied',
      'cancelled',
      'partial',
      'partial-receipt',
      'digest-preview',
      'support-ticket',
      'support-received',
      'support-resolved',
      'account-delete-code',
      'invite-signup-code',
      'signin-signed-out',
      'signin-reported',
      'passkey-added',
      'passkey-removed',
      'passkey-sign-in-ended',
      'recovery-code-used',
      'platform-access-recovered',
    ]) {
      expect(asset(id), id).toBeNull();
    }
  });
});

describe('es registry — subjects, preheaders, badges (byte-identical)', () => {
  for (const exp of EXPECTED) {
    it(exp.id, () => {
      const def = esEmailById(exp.id);
      expect(def.subject(exp.subjectParams ?? {})).toBe(exp.subject);
      expect(def.preheader(exp.preheaderParams ?? {})).toBe(exp.preheader);
      if (exp.badge) {
        expect(def.badge.label(exp.badgeParams ?? {})).toBe(exp.badge);
      }
    });
  }
});

describe('recovery-code-used when a method could not be removed (the review of stage 5, finding 1)', () => {
  it('the subject and the badge never say the methods were removed', () => {
    const def = esEmailById('recovery-code-used');
    expect(def.subject({ methodsLeft: true })).toBe(
      'A recovery code was used on your StockPilot account',
    );
    expect(def.badge.label({ methodsLeft: true })).toBe('Recovery code used');
    // Nothing a member typed reaches the subject: it takes only the flag.
    expect(def.subject({ methodsLeft: false })).toBe(
      'Your StockPilot sign-in methods were removed',
    );
  });

  it('a code that removed nothing (REVIEW-STAGE-6B finding 2): only that a code was used', () => {
    const def = esEmailById('recovery-code-used');
    expect(def.subject({ nothingRemoved: true })).toBe(
      'A recovery code was used on your StockPilot account',
    );
    expect(def.badge.label({ nothingRemoved: true })).toBe('Recovery code used');
    expect(def.subject({ nothingRemoved: false })).toBe(
      'Your StockPilot sign-in methods were removed',
    );
  });
});
