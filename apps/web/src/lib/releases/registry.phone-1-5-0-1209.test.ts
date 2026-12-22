import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';
// Re-pinned by whatsnew/phone-count-done-and-scan-back
// Re-pinned by whatsnew/phone-long-counts
// Re-pinned by docs/whats-new-phone-lists-and-retry
// Re-pinned by docs/whats-new-report-pdfs
// Re-pinned by docs/whats-new-reports-count-every-row
// Re-pinned by docs/whats-new-charter-lists
// Re-pinned by docs/whats-new-phone-reinstall-sign-in
// Re-pinned by docs/whats-new-long-lists-load-more (2026-12-20; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-19T18:32:00Z): the published release long-lists-load-more-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release below it is one place lower, the placeholder takes its minute 2026-12-20T18:25:00Z, and a reader without Items read keeps the public order lists release or an older one as the newest notice. Nothing is loosened.
// Re-pinned by docs/whats-new-public-order-lists-rentals (2026-12-19; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-19T09:00:00Z): the published release public-order-lists-and-rental-orders-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release below it is one place lower, the placeholder takes its stand-in minute 2026-12-19T09:30:00Z, and a reader who may neither approve orders nor manage public links keeps the purchase order status or an older release as the newest notice. Nothing is loosened.
// Re-pinned by docs/whats-new-purchase-order-status (2026-12-19; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T21:56:00Z): the published release purchase-order-received-line-by-line-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release below it is one place lower, the placeholder takes its stand-in minute 2026-12-19T09:00:00Z, and a reader without Purchase orders read keeps the authenticator change emails release as the newest notice. Nothing is loosened.
// Re-pinned by whatsnew/authenticator-change-emails (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T18:33:00Z): the published release authenticator-changes-are-emailed-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T21:56:00Z. Nothing is loosened.
// Re-pinned by whatsnew/tracking-page-return-button-2026-12 (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T17:56:00Z): the published release tracking-page-return-button-for-older-orders-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T18:33:00Z. Nothing is loosened.
// Re-pinned by whatsnew/assign-delivery-list-2026-12 (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T13:26:00Z): the published release assign-delivery-list-skips-disabled-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T17:56:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-order-load-error (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T11:17:00Z): the published release phone-order-load-error-try-again-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T13:26:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-receive-lines-and-scan-notice (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T10:56:00Z): the published release phone-receive-every-line-and-scan-notice-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T11:17:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-purchase-order-lines-and-import-re-parse (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T10:15:00Z): the published release purchase-order-lines-and-import-re-parse-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T10:56:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-photos-and-import-lines (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T09:49:00Z): the published release phone-order-photos-and-import-review-lines-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T10:15:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-long-lists-imports-order-form (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T07:44:00Z): the published release long-lists-imports-and-the-public-order-form-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T09:49:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-export-photos-counts-tabs (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T06:08:00Z): the published release exports-photos-accounts-counts-and-background-tabs-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T07:44:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-item-pickers (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T02:30:00Z): the published release item-boxes-on-five-screens-search-all-items-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T06:08:00Z. Nothing is loosened.
// Re-pinned by release-notes/tonight-1210b (2026-12-10; was: every pinned position one place higher, the lists of newer releases, reads and drafts without the release of printed PDF dates and count sheet parts, and the Liquid Glass placeholder minute 2026-12-10T05:03:00Z): that release is published at the top, below the Liquid Glass draft, so every position below it moves down by one, every list of newer releases takes it, and the placeholder takes 2026-12-10T06:28:00Z. Nothing is loosened.
// Re-pinned by release-notes/tonight-1210 (2026-12-10; was: every pinned position two places higher, the lists of newer releases, reads and drafts without the release of Edit item, Receive items, link removal and count sheet speed and the phone draft of Touch ID, lock, tour, Unsent work and rack rows, and the Liquid Glass placeholder minute 2026-12-10T03:17:00Z): the web release is published at the top, below the Liquid Glass draft, with the phone draft under it, so every position below them moves down by two, every list of newer releases takes the published one (a draft is in no list), and the placeholder takes 2026-12-10T05:03:00Z. Nothing is loosened.
// Re-pinned by release-notes/whats-new-f14-7 (2026-12-10; was: every pinned position two places higher, the lists of newer releases, reads and drafts without the filtered cycle counts release, and the Liquid Glass placeholder minute 2026-12-10T01:47:00Z): that release is published at the top, below the Liquid Glass draft, with the phone filtered counts draft between them, so every position below them moves down by two, every list of newer releases takes the published one (a draft is in no list), and the placeholder takes 2026-12-10T03:17:00Z.
// Re-pinned by fix/n75-assign-help-line (2026-12-09; was: "The assignee gets a notification to start the count."): the New count help under Counter, and this entry's quote of it, now say "The assignee is notified to start the count, unless they turned off cycle count notifications.", because the assignment trigger (0358 _notify_cycle_count_assigned) sends nothing to an assignee with cycle count notifications off (N75).
// Re-pinned by release-notes/whats-new-n64 (2026-12-10; was: every pinned position one place higher, the lists of newer releases, reads and drafts without the rack grid release, and the Liquid Glass placeholder minute 2026-12-09T23:16:00Z): that release is published at the top, below the Liquid Glass draft, so every position below it moves down by one, every list of newer releases takes it, and the placeholder takes 2026-12-10T01:47:00Z.
// Re-pinned by release-notes/whats-new-phone-1209b (2026-12-09; was: every pinned position one place higher, the lists of newer releases and reads without the phone release of the Grid racks update, and the Liquid Glass placeholder minute 2026-12-09T19:38:00Z): that release is published at the top, below the Liquid Glass draft, so every position below it moves down by one, every list of newer releases takes it, and the placeholder takes 2026-12-09T23:16:00Z, the minute the update was published (group b76bc9da).

/**
 * Added by release-notes/whats-new-phone-1209 (2026-12-09): the phone release for the phone update of 2026-12-09
 * (19:37Z, runtime 1.5.0, update group fc1ac139, from main b386cbee9). Every sentence an entry quotes is pinned to the
 * phone or core file that shows it. No visible change, so no entry: #940, #973, #971 and #983.
 */
const ID = 'phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12';
const AT = '2026-12-09T19:38:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;
const entry = (id: string) => release().entries.find((e) => e.id === id)!;
const repo = (path: string) => readFileSync(resolve(__dirname, `../../../../../${path}`), 'utf8');
const mobile = (path: string) => repo(`apps/mobile/${path}`);
const core = (path: string) => repo(`packages/core/src/${path}`);

/** Each quoted sentence: [entry, sentence as quoted in the entry, file, text the file holds]. */
const PINS: Array<[string, string, string, string]> = [
  ['phone-items-and-books-table-or-grid', '"Table"', mobile('src/lib/list-view-mode.ts'), "list: 'Table'"],
  ['phone-items-and-books-table-or-grid', '"Grid"', mobile('src/lib/list-view-mode.ts'), "grid: 'Grid'"],
  ['phone-order-from-recent-items-a-barcode-or-an-item', '"Recent items"', core('orders/storefront/recent.ts'), "RECENT_ITEMS_TITLE_COPY = 'Recent items'"],
  ['phone-order-from-recent-items-a-barcode-or-an-item', '"Order again"', core('orders/storefront/recent.ts'), "ORDER_AGAIN_TITLE_COPY = 'Order again'"],
  ['phone-order-from-recent-items-a-barcode-or-an-item', '"Scan to add"', mobile('src/lib/order-storefront/scan-add.ts'), "SCAN_ADD_COPY = 'Scan to add'"],
  ['phone-order-from-recent-items-a-barcode-or-an-item', '"Order this item"', mobile('src/lib/order-storefront/order-this-item.ts'), "ORDER_THIS_ITEM_COPY = 'Order this item'"],
  ['phone-order-from-recent-items-a-barcode-or-an-item', '"Order supplies"', mobile('src/lib/order-storefront/order-this-item.ts'), "ORDER_SUPPLIES_COPY = 'Order supplies'"],
  ['phone-order-from-recent-items-a-barcode-or-an-item', '"Start an order"', mobile('src/components/count-select-bar.tsx'), 'Start an order'],
  ['phone-order-from-recent-items-a-barcode-or-an-item', '"1 item you picked cannot be ordered here, so it was left out of your cart."', mobile('src/lib/order-storefront/start-order-items.ts'), "'1 item you picked cannot be ordered here, so it was left out of your cart.'"],
  ['phone-order-from-recent-items-a-barcode-or-an-item', '"That item cannot be ordered here."', mobile('src/lib/order-storefront/scan-add.ts'), "SCAN_NOT_ORDERABLE_COPY = 'That item cannot be ordered here.'"],
  ['phone-same-order-question-and-last-method', '"You placed the same order at 3:42 PM. Place it again?"', core('orders/storefront/recent.ts'), 'You placed the same order at ${timeLabel}. Place it again?'],
  ['phone-same-order-question-and-last-method', '"Place again"', core('orders/storefront/recent.ts'), "SAME_ORDER_PLACE_AGAIN_COPY = 'Place again'"],
  ['phone-same-order-question-and-last-method', '"Go back"', core('orders/storefront/recent.ts'), "SAME_ORDER_GO_BACK_COPY = 'Go back'"],
  ['phone-new-count-counter-and-large-text', '"Counter"', mobile('src/lib/count-counter.ts'), "COUNTER_LABEL = 'Counter'"],
  ['phone-new-count-counter-and-large-text', '"Me"', mobile('src/lib/count-counter.ts'), "COUNTER_ME_LABEL = 'Me'"],
  ['phone-new-count-counter-and-large-text', '"Change"', mobile('app/cycle-count/new.tsx'), "'Change'"],
  ['phone-new-count-counter-and-large-text', '"Unassigned"', mobile('src/lib/count-counter.ts'), "COUNTER_UNASSIGNED_LABEL = 'Unassigned'"],
  ['phone-new-count-counter-and-large-text', '"The assignee is notified to start the count, unless they turned off cycle count notifications."', mobile('app/cycle-count/new.tsx'), 'The assignee is notified to start the count, unless they turned off cycle count notifications.'],
  ['phone-new-count-counter-and-large-text', '"on hand"', mobile('app/cycle-count/new.tsx'), '{row.quantity_on_hand} on hand'],
  ['phone-new-count-counter-and-large-text', '"It was started unassigned and nobody was notified. Assign it from the count."', core('cycle-counts/start-summary.ts'), "'It was started unassigned and nobody was notified. Assign it from the count.'"],
  ['phone-count-post-confirm-lists-differences', '"Staging"', mobile('src/lib/count-post-landing.ts'), "'Staging'"],
  ['phone-count-post-confirm-lists-differences', '"Staging first, then racks"', mobile('src/lib/count-post-landing.ts'), "'Staging first, then racks'"],
  ['phone-count-post-confirm-lists-differences', '"and N more with a difference."', mobile('src/lib/count-post-landing.ts'), '`and ${diff.length - max} more with a difference.`'],
  ['phone-put-away-search', '"Search item or SKU..."', mobile('app/(drawer)/staging.tsx'), 'placeholder="Search item or SKU..."'],
  ['phone-put-away-search', '"No staging items match these filters."', mobile('src/lib/staging-worklist.ts'), "STAGING_SEARCH_NO_MATCH_COPY = 'No staging items match these filters.'"],
  ['phone-ai-assistant-takes-a-pdf-book-list', '"Choose a PDF"', mobile('app/ai/chat.tsx'), "text: 'Choose a PDF'"],
  ['phone-ai-assistant-takes-a-pdf-book-list', '"Take photo"', mobile('app/ai/chat.tsx'), "text: 'Take photo'"],
  ['phone-ai-assistant-takes-a-pdf-book-list', '"Choose from library"', mobile('app/ai/chat.tsx'), "text: 'Choose from library'"],
  ['phone-ai-assistant-takes-a-pdf-book-list', '"File is too large (X MB). Max is 10 MB."', mobile('src/lib/ai-chat-photo-list.ts'), 'File is too large (${(size / 1024 / 1024).toFixed(1)} MB). Max is 10 MB.'],
  ['phone-kit-hand-out-asks-which-event', '"Linked event"', mobile('src/lib/bundle-hand-out-events.ts'), "HAND_OUT_EVENT_LABEL = 'Linked event'"],
  ['phone-kit-hand-out-asks-which-event', '"Pick an event"', mobile('src/lib/bundle-hand-out-events.ts'), "HAND_OUT_EVENT_PLACEHOLDER = 'Pick an event'"],
  ['phone-kit-hand-out-asks-which-event', '"Not for an event"', mobile('src/lib/bundle-hand-out-events.ts'), "HAND_OUT_NOT_FOR_AN_EVENT = 'Not for an event'"],
  ['phone-kit-hand-out-asks-which-event', '"An open event names this kit from this warehouse. Pick the event, or choose Not for an event. Nothing was distributed."', mobile('src/lib/bundle-hand-out-events.ts'), "'An open event names this kit from this warehouse. Pick the event, or choose Not for an event. Nothing was distributed.'"],
  ['phone-kit-hand-out-asks-which-event', '"That event already has its hand-out. Nothing was distributed."', mobile('src/lib/bundle-hand-out-events.ts'), "HAND_OUT_EVENT_TAKEN = 'That event already has its hand-out. Nothing was distributed.'"],
  ['phone-kit-hand-out-asks-which-event', "\"Couldn't reach the server. The distribution is saved locally and will sync when you're back online.\"", mobile('src/lib/bundle-distribute-attempt.ts'), "Couldn't reach the server. The distribution is saved locally and will sync when you're back online."],
  ['phone-new-item-says-what-was-saved', '"Items saved, quantity not recorded"', mobile('src/lib/item-create.ts'), "'Items saved, quantity not recorded'"],
  ['phone-new-item-says-what-was-saved', '"Saved, quantity not confirmed"', mobile('src/lib/item-create.ts'), "UNCONFIRMED_TITLE = 'Saved, quantity not confirmed'"],
  ['phone-new-item-says-what-was-saved', '"Open each size to add its photos again."', mobile('src/lib/item-photo-upload.ts'), 'Open each size to add its photos again.'],
  ['phone-new-item-says-what-was-saved', '"You have no assigned warehouses. An admin can adjust warehouse access from the Team page."', mobile('src/lib/item-create.ts'), "'You have no assigned warehouses. An admin can adjust warehouse access from the Team page.'"],
  ['phone-new-item-says-what-was-saved', '"No warehouses cached. Refresh and try again."', mobile('src/lib/item-create.ts'), "NO_WAREHOUSE_COPY = 'No warehouses cached. Refresh and try again.'"],
  ['phone-new-item-says-what-was-saved', '"Pick a warehouse first."', mobile('src/lib/item-create.ts'), "PICK_WAREHOUSE_FIRST_COPY = 'Pick a warehouse first.'"],
  ['phone-new-item-says-what-was-saved', '"Could not add"', mobile('src/lib/item-create.ts'), 'Could not add'],
  ['phone-sign-in-says-the-connection-sentence', '"Could not reach the server. Check your connection and try again."', mobile('src/lib/connection-copy.ts'), 'Could not reach the server. Check your connection and try again.'],
  ['phone-overdue-and-rentals-say-when-cut', '"At least 100 overdue"', mobile('src/lib/po-overdue.ts'), "${cut ? 'At least ' : ''}${count} overdue"],
  ['phone-overdue-and-rentals-say-when-cut', '"Showing the 100 most recent rentals."', mobile('src/lib/list-cut-short.ts'), "line: 'Showing the 100 most recent rentals.'"],
  ['phone-sign-in-says-the-connection-sentence', '"The full list of warehouses has not loaded yet. It tries again on its own."', mobile('src/components/workspace-switcher.tsx'), 'The full list of warehouses has not loaded yet. It tries again on its own.'],
  ['phone-put-away-search', '"Cycle count posted"', core('inventory/movement-history.ts'), "cycle_count: 'Cycle count posted'"],
  ['phone-put-away-search', '"Stock adjusted"', core('inventory/movement-history.ts'), 'Stock adjusted'],
  ['phone-open-order-add-items-and-cancel-say-more', '"N available"', mobile('src/components/add-order-items.ts'), '${available} available'],
  ['phone-open-order-add-items-and-cancel-say-more', '"Already-delivered items are NOT restocked."', mobile('src/lib/order-cancel-action.ts'), 'Already-delivered items are NOT restocked.'],
];

// Re-pinned by release-notes/tonight-1210c (2026-12-10; was: every pinned position one place higher, the lists of newer releases, reads and drafts without the cost history, portal order and count alerts release, and, where pinned, the Liquid Glass placeholder minute 2026-12-10T06:28:00Z): that release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
// Re-pinned by wn/phone-1210-n83-n89 (2026-12-10; was: the phone release a draft below the web release, and the lists of newer releases, reads and drafts without it): that release is published at 2026-12-10T10:05:00Z, directly below the Liquid Glass placeholder and above the cost history release, so every list of newer releases, reads or published ones takes it first, the lists of drafts lose it, and the Liquid Glass placeholder minute is 2026-12-10T10:05:00Z where pinned.
// Re-pinned by n97-n98-print-and-notice (2026-12-10): the draft release notice-print-and-label-sheet-pages-2026-12 is now RELEASES[1], so every literal RELEASES index and slice from 1 up is one higher, and the draft lists take its id.
// Re-pinned by wn/permissions-and-charters-1212 (2026-12-12; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the View items permission and charter saves release, and the Liquid Glass placeholder minute 2026-12-12T00:10:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-12T03:15:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the status and draft lists without the new draft): the draft release phone-email-status-workspace-removal-and-proof-of-delivery-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower and the draft lists take its id. Nothing is loosened.
// Re-pinned by docs/whats-new-limits-and-public-link-access (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T02:38:00Z): the published release invitation-limits-photo-identification-limit-and-public-link-access-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T04:19:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-invited-sign-up-code (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T04:19:00Z): the published release joining-from-an-invitation-confirms-an-emailed-code-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T06:39:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1214 (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new phone release, and the Liquid Glass placeholder minute 2026-12-14T06:39:00Z): the published release phone-sign-in-notice-help-desk-view-and-export-files-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one. Nothing is loosened.
// Re-pinned by web/whats-new-gate-release (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T13:45:00Z): the published release authenticator-code-asked-before-any-organization-data-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T19:32:00Z. Nothing is loosened.
// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T19:32:00Z): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T22:17:00Z. The release has an audience (the owner and admin roles, with or without Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T22:17:00Z): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-15T02:30:00Z. The release has an audience (the owner and admin roles who hold Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
describe('the phone release of 2026-12-09', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft and above the sports sizes release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[9]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    // Re-pinned by wn/whats-new-1210f (2026-12-10; was: every pinned RELEASES index and slice, the id, status, draft and read lists, and the Liquid Glass placeholder minute 2026-12-10T17:32:00Z): five releases are published directly below the Liquid Glass placeholder (the What's New notice and label sheet release at 1, the phone Sign out release at 2, the rack counts and warehouses release at 3, the notification switches release at 4 and the portal access release at 5), so the Grid one-column phone release to the filtered counts phone release are at 6 to 9, every release from the old index 8 is two places lower, the lists of newer releases take the five ids, the Liquid Glass placeholder is the only draft and takes 2026-12-10T21:25:00Z. Nothing is loosened.
    // Re-pinned by wn/phone-n105-published (2026-12-10; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T21:25:00Z): the phone select bar More release (N105) is published at 1, directly below the Liquid Glass placeholder, so the What's New notice and label sheet release and every release below it are one place lower, the lists of newer releases take the new id, and the placeholder takes 2026-12-10T22:37:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211a (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T22:37:00Z): 4 releases are published at 1 to 4, directly below the Liquid Glass placeholder, so the phone select bar More release and every release below it are 4 places lower, the lists of newer releases take the 4 new ids, and the placeholder takes 2026-12-11T03:36:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211b (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-11T03:36:00Z): 5 releases are published at 1 to 5, directly below the Liquid Glass placeholder, so the single label release and every release below it are 5 places lower, the lists of newer releases take the 5 new ids, and the placeholder takes 2026-12-11T16:43:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211c (2026-12-11; was: every pinned RELEASES index of 1 and up, the slices and reads of the newest releases, the id, status, draft, read and seen lists, and the Liquid Glass placeholder minute): one phone release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release below it is one place lower, the placeholder takes its minute from it, and every list of the newest releases, reads and drafts takes it. Nothing is loosened.
    // Re-pinned by wn/whats-new-security-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the web release of 2026-12-12 and 2026-12-13 (return links, signature photos, QuickBooks connecting, warehouse limits), and the Liquid Glass placeholder minute 2026-12-12T03:15:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-13T19:00:00Z. Nothing is loosened.
    expect(RELEASES[56]?.id).toBe(ID);
    expect(RELEASES[57]?.id).toBe('sports-size-fields-and-stale-tab-downloads-2026-12');
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
    expect(release().audience).toBeUndefined();
  });

  it('is dated after the phone update went out (19:37Z), in the past, and the Liquid Glass placeholder takes the same minute', () => {
    expect(release().publishedAt).toBe(AT);
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: '2026-12-10T10:05:00Z'): the PO import review release (N91) is published at 2026-12-10T11:02:00Z, so the Liquid Glass placeholder takes that minute.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: 2026-12-10T11:02:00Z): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so the placeholder takes that minute.
    expect(RELEASES[0]!.publishedAt).toBe(RELEASES[1]!.publishedAt);
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse('2026-12-09T19:37:00Z'));
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[10]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse(RELEASES[57]!.publishedAt));
  });

  it('says in its summary and in every entry that it is for version 1.5.0, and reaches older versions after the App Store update', () => {
    expect(release().summary).toContain('version 1.5.0 and later');
    expect(release().summary).toContain('after updating from the App Store');
    for (const e of release().entries) expect(e.whatChanged).toContain('version 1.5.0 and later');
  });

  it('carries twelve entries (the registry limit) in order, none with a web link', () => {
    expect(release().entries.map((e) => [e.id, e.category])).toEqual([
      ['phone-items-and-books-table-or-grid', 'new'],
      ['phone-order-from-recent-items-a-barcode-or-an-item', 'new'],
      ['phone-same-order-question-and-last-method', 'improved'],
      ['phone-new-count-counter-and-large-text', 'improved'],
      ['phone-count-post-confirm-lists-differences', 'improved'],
      ['phone-put-away-search', 'new'],
      ['phone-ai-assistant-takes-a-pdf-book-list', 'new'],
      ['phone-kit-hand-out-asks-which-event', 'improved'],
      ['phone-new-item-says-what-was-saved', 'improved'],
      ['phone-sign-in-says-the-connection-sentence', 'improved'],
      ['phone-overdue-and-rentals-say-when-cut', 'fixed'],
      ['phone-open-order-add-items-and-cancel-say-more', 'fixed'],
    ]);
    expect(release().entries).toHaveLength(12);
    expect(release().entries.some((e) => e.link)).toBe(false);
  });

  it('names who is told: the permission and the module the screen checks', () => {
    const aud = (id: string) => entry(id).audience;
    expect(aud('phone-items-and-books-table-or-grid')).toEqual({ anyPermission: ['items:read'] });
    expect(aud('phone-order-from-recent-items-a-barcode-or-an-item')).toEqual({ anyPermission: ['orders:request'], modules: ['orders'] });
    expect(aud('phone-same-order-question-and-last-method')).toEqual({ anyPermission: ['orders:request'], modules: ['orders'] });
    const managers = ['owner', 'admin', 'manager'];
    expect(aud('phone-new-count-counter-and-large-text')).toEqual({ roles: managers, anyPermission: ['cycle_counts:assign'], modules: ['cycle_counts'] });
    expect(aud('phone-count-post-confirm-lists-differences')).toEqual({ roles: managers, anyPermission: ['stock:adjust'], modules: ['cycle_counts'] });
    expect(aud('phone-put-away-search')).toEqual({ anyPermission: ['items:read'] });
    expect(aud('phone-ai-assistant-takes-a-pdf-book-list')).toEqual({ anyPermission: ['items:update'], modules: ['ai'] });
    expect(aud('phone-kit-hand-out-asks-which-event')).toEqual({ roles: managers, anyPermission: ['bundles:distribute'], modules: ['bundles'] });
    expect(aud('phone-new-item-says-what-was-saved')).toEqual({ anyPermission: ['items:create'] });
    expect(aud('phone-sign-in-says-the-connection-sentence')).toBeUndefined();
    expect(aud('phone-overdue-and-rentals-say-when-cut')).toEqual({ anyPermission: ['purchase_orders:read', 'rentals:read', 'rentals:create'], modules: ['purchase_orders', 'rentals'] });
    expect(aud('phone-open-order-add-items-and-cancel-say-more')).toEqual({ modules: ['orders'] });
  });

  it('says nothing about how access could be got round, and sign-in is told in outcome words only', () => {
    const all = JSON.stringify(release());
    expect(all).not.toMatch(/exploit|attack|bypass|leak|forge|spoof|raw JSON|gateway|token|session|vulnerab|weak/i);
    expect(entry('phone-sign-in-says-the-connection-sentence').howItAffectsYou).toBe(
      'Who can sign in, and how, has not changed.',
    );
  });

  it('keeps to the words: no "workspace" or "book" for a recorded quantity, and no emoji', () => {
    const all = JSON.stringify(release());
    expect(all).not.toMatch(/workspace/i);
    expect(all).not.toMatch(/\bbook (quantity|figure|count)\b|\bon the book\b/i);
    expect(all).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});

describe('the phone release of 2026-12-09: every quoted sentence is on screen, pinned to its source', () => {
  it('quotes each pinned sentence in its entry and finds it in the file that shows it', () => {
    for (const [id, quote, file, needle] of PINS) {
      const e = entry(id);
      const text = [e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo].join(' ');
      expect(text, `${id}: ${quote}`).toContain(quote);
      expect(file, `${id}: ${needle}`).toContain(needle);
    }
  });

  it('every double-quoted sentence in an entry is one of the pinned ones', () => {
    const pinned = new Set(PINS.map((p) => p[1]));
    for (const e of release().entries) {
      const text = [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo].join(' ');
      for (const m of text.match(/"[^"]+"/g) ?? []) {
        expect(pinned.has(m), `${e.id}: ${m}`).toBe(true);
      }
    }
  });

  it('Table and Grid: two columns on an iPhone, three or four on an iPad', () => {
    const t = mobile('src/lib/list-view-mode.ts');
    expect(t).toMatch(/if \(short >= LARGER_IPAD_SHORT_SIDE\) return 4;/);
    expect(t).toMatch(/if \(short >= IPAD_MINI_SHORT_SIDE\) return 3;/);
    expect(t).toMatch(/return 2;/);
    expect(entry('phone-items-and-books-table-or-grid').whatChanged).toContain('two columns on an iPhone, three or four on an iPad');
  });

  it('the plain sign-in sentence is the one both steps use', () => {
    const copy = mobile('src/lib/sign-in-error-copy.ts');
    expect(copy).toContain('CONNECTION_FAILURE_COPY');
    const auth = mobile('src/lib/auth-context.tsx');
    // Re-pinned by mobile/followup-2026-12-c: the code step words a wrong code itself and passes every other answer to signInErrorMessage.
    expect(auth.match(/signInErrorMessage\(/g)?.length).toBeGreaterThanOrEqual(2);
    expect(auth).toContain('return { error: codeCheckErrorMessage(verifyErr) };');
    expect(copy).toContain("return error.code === 'mfa_verification_failed' ? MFA_CODE_REFUSED : signInErrorMessage(error);");
  });
});
