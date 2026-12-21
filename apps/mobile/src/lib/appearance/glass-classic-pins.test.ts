import { readFileSync, readdirSync, statSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { classicHash, projectionLeaks } from '../__fixtures__/classic-projection';

/**
 * CLASSIC IS UNCHANGED WHERE LIQUID GLASS DRAWS SOMETHING ELSE (stage 4).
 *
 * Every phone file that draws a Liquid Glass difference reads the look once
 * as `const lg = useGlass();` and writes each difference as a branch on it.
 * For each such file, this pins the hash of its CLASSIC PROJECTION (every
 * `lg` branch folded to Classic; lib/__fixtures__/classic-projection.ts, with
 * its own tests in lib/classic-projection.test.ts) to the hash of the same
 * file before Liquid Glass, at b64bd37cc (feat/liquid-glass, stage 3 merged,
 * where this lane started). Equal hashes mean the code Classic runs is that
 * very code: the same elements, props, styles, strings and order, so Classic
 * (the Classic design under the rollout's default, and every phone under
 * EXPO_PUBLIC_LIQUID_GLASS=off) draws as it did.
 *
 * A pin changes only when Classic itself is meant to change (a fix that
 * lands on main and is merged here): recompute it then, with the reason in
 * the commit. Never to make a glass change pass.
 */

const MOBILE_ROOT = path.resolve(__dirname, '../../..');

/** File (from apps/mobile) -> classic-projection SHA-256 of that file at b64bd37cc. */
export const CLASSIC_PINS: Readonly<Record<string, string>> = {
  // Re-pinned by phone/lists-past-the-cap: inventory.tsx and books.tsx read a list past 1,000 rows in pages and end it with Load more; Classic code changes, no look changes.
  // Re-pinned by fix/charter-picker-s10
  // Re-pinned by phone/sitting-1215-c: po/[id].tsx's load error says "tap Try again" instead of "pull to retry"; Classic code changes, no look changes.
  // Re-pinned by phone/sitting-1215-b: po/[id].tsx reads every line of an order and po-import/[id].tsx says when a scan kept only part of the document; Classic code changes, no look changes.
  // Re-pinned by phone/sitting-1215: po-import/[id].tsx (every line of a long import is shown or said not to be, F9) and notifications.tsx (one read per burst of changes) change Classic code; no look changes.
  // Re-pinned for S75 (Classic is meant to change: the Bundles card shows only for a member the
  // side menu offers Bundles to). Before S75 the projection was c7144f5a...0f51, the pin it had.
  // Re-pinned for the list at a live text-size change (Classic is meant to change: after the text
  // size changes while the screen is open, its date line, greeting, workspace line, figures, scan
  // card and recent movements are laid out again at the new size instead of keeping the old size and
  // clipping; the list keeps its place). Before this the pin was 50b1e96f...3cd7.
  // Re-pinned again for walk G (Classic is meant to change: the avatar's initials in the top bar are
  // laid out again at a new text size too; its profile comes from the cache, so nothing is read).
  // Before this the pin was 7daad415...a83a.
  // Re-pinned with the owner's yes for the phone follow-up (Classic is meant to change: a member
  // in no workspace, the answer standing, sees one line saying so in place of the figures, the scan
  // card and the movements; the pull and Refresh also read the member's list of workspaces again,
  // so a workspace they were added back to returns to the switcher). Before this the pin was
  // b206594c...0585.
  // Re-pinned with the owner's yes for the phone follow-up (Classic is meant to change: a member
  // in no workspace no longer sees "Your workspace · All synced" under the greeting, over the line
  // that says they are in none; a member with a workspace is unchanged). Before this the pin was
  // 2d593dee...1a35.
  // Re-pinned with the owner's yes for B70 (Classic is meant to change: the four figures sit in
  // StatGrid's rows of two flex: 1 cells instead of one wrapping row of 48% columns, so on an iPad
  // they stay two to a row after landscape and back; the cards, words and gaps are the same).
  // Before this the pin was 40ef2f75...3eb5.
  // Re-pinned with the owner's yes for B71 (Classic is meant to change: Home shows no stand-in
  // words at launch: no name until the account's own name loads, no workspace name until the
  // workspace loads, and never the email address). Before this the pin was 49a69d65...9770.
  // Re-pinned for F6-2 (Classic is meant to change: Home shows an Orders card with Order supplies to a member who may place orders; reason = F6-2 Order this item and the Home card, owner's yes to the features decisions 2026-12-09). Before this the pin was ae281264...1015.
  // Re-pinned for N48 (Classic is meant to change: Home asks again for a profile whose read failed
  // when it comes into focus and when the app returns, so the name comes back without a restart;
  // nothing is drawn differently and no new words; owner's delegation 2026-12-08). Before this the pin
  // was b871abd4...6a33.
  // Re-pinned for N53 (Classic is meant to change: Home's Recent movements say a kit hand-out as
  // "Bundle distribution", the words the item history uses, and print no code as a reason; the words
  // for movement types now come from src/lib/home-movement.ts; owner's delegation 2026-12-08). Before
  // this the pin was 7b303e9a...7be9.
  'app/(drawer)/(tabs)/index.tsx': '8eb66bfecd2918b52299165929381f3a7237f218bfa285e1b5f78a8e22fa245f',
  // Re-pinned for B124 (Classic is meant to change: New item shows only for a member who holds
  // items:create, once the saved permissions are read). Before B124 the projection was
  // 42d3d7a1...9750, the pin it had.
  // Re-pinned again for B124 (Classic is meant to change: the Inventory tour leaves out its New
  // item step for a member who cannot create items). Before this the pin was 3e54e722...cc54.
  // Re-pinned again for B124 round 2 (Classic is meant to change: New item follows
  // createControlOffer, and the tour mounts only once that answer is settled and keeps its
  // definition while open). Before this the pin was fc38bb35...52b1.
  // Re-pinned again for S75 final round (Classic is meant to change: with no workspace known the
  // list says so over it instead of a skeleton that does not end, quotes no count, and a pull
  // asks for the workspace again). Before this the pin was 3d61fa51...8fa2.
  // Re-pinned for the list at a live text-size change (Classic is meant to change: after the text
  // size changes while the screen is open, its title, search area, rows, empty states, pager and
  // select bar are laid out again at the new size instead of keeping the old size and clipping; the
  // list keeps its place). Before this the pin was b7382825...6340.
  // Re-pinned again for walk G (Classic is meant to change: the select bar is no longer remounted at
  // a new text size, because its hooks started a workspace load, three reads, on every mount).
  // Before this the pin was a5728c01...27b8.
  // Re-pinned with the owner's yes for the phone follow-up (Classic is meant to change: a member
  // in no workspace, the answer standing, sees one line saying so in the list, in place of "Items
  // did not load." and the "Could not load your workspace" line over it). Before this the pin was
  // 04629fa4...2119.
  // Re-pinned with the owner's yes for B58 (Classic is meant to change: the list shows the group
  // that was just made). Before this the pin was ca68b1cf...4281.
  // Re-pinned with the owner's yes for B86 and B61 (Classic is meant to change: the lists show every
  // category and charter, and Books lays out again at a new text size). Before this the pin was
  // d6892c5d...4c950.
  // Re-pinned for F13-1 with the owner's yes to the features decisions 2026-12-09 (Classic is
  // meant to change: Items offers a Table / Grid choice under the search field, and the Grid shows
  // the same page of rows as photo cards; the Table is what it was and stays the default, and the
  // size run's count words now come from one helper the list header and the Grid card share).
  // Before this the pin was b1302442...9b15.
  // Re-pinned for F6-7 (Classic is meant to change: a member who may place orders is offered Select and a Start an order action on the select bar even when nothing else is on it; reason = F6-7 Start an order from the Items
  // select bar, owner's yes to the features decisions 2026-12-09). Before this the pin was 583433ae...b6b3.
  // Re-pinned for N54 (Classic is meant to change: in the Grid a size-run card and a same-SKU card
  // show the first picture among their records instead of the placeholder glyph; no new words;
  // reason = N54, owner's report 2026-12-09). Before this the pin was 76598bf8...6dd6e.
  // Re-pinned for N57 (Classic is meant to change: the Grid cards name where the stock sits, one
  // line "Rack A3 · North Warehouse" or "Unplaced · North Warehouse" under the SKU, and a grouped
  // card lists its racks, "Racks A3, B1 +2"; an expanded placement names its rack and site on
  // lines that wrap; the page's holdings are read in batches of up to 100 ids; owner's delegation
  // 2026-12-08). Before this the pin was 448826e0...2723.
  // Re-pinned again for N58 (Classic is meant to change: after a live text-size change the Grid's
  // cards are mounted afresh and measure at the new size, as the Table's rows already were; they
  // kept the old size and clipped every line; owner's delegation 2026-12-08). Before this the pin
  // was 23eb22e3...7f4f.
  // Re-pinned for N65 (Classic is meant to change: on the Items Grid a size-run card lists the
  // racks its sizes sit on, "Racks A3, B1 +2", the line the other group cards already show, and it
  // wraps at the largest text sizes; no new words; owner's delegation 2026-12-08). Before this the
  // pin was 2fcf89c1...826e.
  // Re-pinned for N66 (Classic is meant to change: after a live text-size change the Grid brings
  // back the cards that were on screen, instead of keeping its offset in points and showing other
  // cards; the Table is unchanged; no new words; owner's delegation 2026-12-08), on top of N65.
  // Before this the pin was 606df0f4...2461.
  // Re-pinned for N66 after simulator walk D (Classic is meant to change: the Grid's list is new
  // at each text size, so the jump back to the same cards measures only cards of the new size;
  // the kept list fell 6 to 9 rows short at the end of a page). Before this the pin was 6adc033c...2c24.
  // Re-pinned for N79 after N66 (Classic is meant to change: at the accessibility text sizes the eyebrow, the
  // title and the "Showing the first 1,000 of ..." note scroll with the list as its header instead of
  // staying pinned above it, where at the largest size they took the whole screen; the search field,
  // Table/Grid and the Tour stay pinned; below those sizes nothing changes; no new words; owner's
  // delegation 2026-12-08). Before this the pin was 11c04389...cdc2 (after N66).
  // Re-pinned for N93 (Classic is meant to change: at the accessibility text sizes the Grid takes one
  // full-width column instead of two, so words are not broken mid-word; below those sizes nothing
  // changes; no new words; owner's delegation 2026-12-10). Before this the pin was 35e48acf...d457.
  'app/(drawer)/(tabs)/inventory.tsx':
    '6314be53f41191b523748d3e0d706a9e00e6d16e025db2406199a0f7852f7877',
  // Re-pinned for the list at a live text-size change (Classic is meant to change: after the text
  // size changes while the screen is open, its title, scan card, section line, notes, empty states
  // and purchase orders are laid out again at the new size instead of keeping the old size and
  // clipping; the list keeps its place). Before this the pin was 6d32450d...43f6.
  // Re-pinned for B35 (Classic is meant to change: for staff limited to certain warehouses the open
  // and overdue counts leave out purchase orders with no destination, to match the web (B35, owner
  // 2026-12-08)). Before this the pin was 582d73bd...2040.
  'app/(drawer)/(tabs)/receive.tsx':
    'eb30228be151208ac13168bb089df0237574bf9b703b52645e5f91f6f2dc140a',
  // Re-pinned for B124 (Classic is meant to change: a code or photo that matches nothing opens
  // the add book or add item card only for a member who can create items; anyone else gets a
  // plain Not found). Before B124 the projection was 99ebd17a...50da, the pin it had.
  // Re-pinned again for B124 round 2 (Classic is meant to change: the add cards follow
  // createControlOffer; a lookup in the workspace that failed says Lookup failed; a photo, where
  // no create control is offered, is matched against the workspace's own items; an existing-item
  // card shows for everyone). Before this the pin was ea9a0ffb...2c08.
  // Re-pinned again for B124 round 3 (Classic is meant to change: a photo whose lookup in the
  // workspace failed has its own sentence, and both photo alerts go back to scanning on OK, as a
  // code's do). Before this the pin was 80ab8f33...9461.
  // Re-pinned again for S75 final round (Classic is meant to change: a lookup with no workspace
  // known is a failed lookup, said as one, never not found). Before this the pin was
  // ca635064...f401.
  // Re-pinned for stage 6c-1a (Classic is meant to change, behaviour only: a captured photo is
  // sent through the server's mint and finalize, which checks it, makes its thumbnail and writes
  // its row; the screen no longer writes the row itself). Before this the pin was
  // b0becc49...abb8.
  // Re-pinned for the stock entry guards (Classic is meant to change: the quick -1, +1, +5 and
  // +25 buttons open a sheet that shows the change and asks for a reason before saving, with a
  // notice when the item is on an open purchase order). Before this the pin was
  // 0571d71d...2b31.
  // Re-pinned for B52 and B129 (Classic is meant to change: the Scan tab says No rack set and names a
  // missing organization). Before this the pin was c7ac5d31...54f1.
  'app/(drawer)/(tabs)/scan.tsx':
    '8ec544324ccb26b732db010dcc4ed5e0851dba5dbf378fa3538540a6492424f7',
  // Re-pinned for S75 (Classic is meant to change: the count is read only for a member who may
  // see cycle counts, and the not-available state leaves out the catching-up sentence). Before
  // S75 the projection was 225237c6...e731e, the pin it had.
  // Re-pinned again for S75 (Classic is meant to change: a counted number the phone could not
  // store is said with Count not saved and never marked saved; OK loads the count again or
  // leaves). Before this the pin was e75dc5d0...09a4.
  // Re-pinned a third time for S75 (Classic is meant to change: not synced yet for this member
  // reads only a count this account fetched here, offline says so, and saved access that could
  // not be read is said with Retry; the not-available state has its own title and Back; Count not
  // saved shows one alert at a time and nothing after the screen closes). Before this the pin was
  // 594dacd1...d83d.
  // Re-pinned again for S75 round 2 (Classic is meant to change: when the phone finishes syncing
  // with a count on screen, the count is read again in place, with no spinner). Before this the
  // pin was f8e71e10...c3f5.
  // Re-pinned again for S75 round 3 (Classic is meant to change: the load key names the account,
  // and a full load for another count, workspace or account clears the header and lines first).
  // Before this the pin was 3f44ec8a...d683.
  // Re-pinned again for S75 final round (Classic is meant to change: online with no workspace and
  // no stored copy it says the phone has not finished syncing, with Retry; Reassign and count
  // entry follow the create-control rule; typed counts are cleared with the screen, their waiting
  // saves dropped for another account or workspace). Before this the pin was 4e13d65f...0935.
  // Re-pinned again for S75 last round (Classic is meant to change: every read, save and post
  // drops its answer when the count, workspace or account changed while it ran; the clear also
  // resets the linked exceptions, line locations, scope, conflict banner and Post gate; offline
  // drops the linked exceptions; the spinner stays while the workspace is still loading). Before
  // this the pin was 620a8103...2981.
  // Re-pinned again for S75 closing round (Classic is meant to change: the load follows only
  // whether the workspace is still loading with none known, so a workspace hook reload with a
  // workspace shown makes no new load; the clear closes the Reassign and Release sheets). Before
  // this the pin was 0bb4d9e1...e039.
  // Re-pinned for the finished-count notes (Classic is meant to change: a completed or canceled
  // count shows its notes, each line's reason and note, and Add a note for a member who may
  // adjust stock; the lines read also asks for reason and notes; the owner approved this re-pin).
  // Before this the pin was 995fb341...2506.
  // Re-pinned for the finished-count notes at the largest text size (Classic is meant to change:
  // on a completed or canceled count the tall header scrolls with the page, so the Add a note box
  // and button stay reachable with the keyboard open; an open count keeps its pinned header; the
  // owner approved this re-pin). Before this the pin was 19efa661...cc0.
  // Re-pinned for the in-progress count at the largest text sizes (Classic is meant to change: an
  // open count's tall header now scrolls with the page once the text is large enough that the
  // pinned header would take more than about a third of the window, so the lines can be counted
  // at the largest accessibility size; at ordinary sizes it stays pinned; the owner approved this
  // re-pin). Before this the pin was 09f1bf8a...1d16.
  // Re-pinned for the count at large text sizes (Classic is meant to change: after the text size
  // changes while a count is open, its header, rows, notes and footer are laid out again at the
  // new size instead of keeping the old size and clipping; and the count box being typed in is
  // scrolled whole above the keyboard, with room, when the keyboard shows and when its row grows;
  // the owner approved this re-pin). Before this the pin was da8ea12c...8bd0.
  // Re-pinned for the count's footer at the accessibility sizes (Classic is meant to change: for
  // someone who cannot post, the footer's words, with Check again when it has one, move from the
  // pinned footer to the end of the lines from the first accessibility size up; Post stays pinned
  // and every ordinary size is unchanged; the owner approved this). Before this the pin was
  // 730eb036...e373.
  // Re-pinned for B95 and B89 (Classic is meant to change: AI Scan follows the module and a failed scan
  // shows a plain sentence; the owner's yes of 2026-12-05, Group 2 row "Count screen and AI shelf scan
  // screen"). Before this the pin was 344200ee...df5b.
  // Re-pinned for F8-2 (Classic is meant to change: the Post confirm lists each counted line with a
  // difference and the place it lands, Staging, or Staging first then racks for a shortfall, when the count has no single rack, read again when Post is
  // pressed; owner's yes to the features decisions 2026-12-09). Before this the pin was c9b7b8dc...59d6.
  // Re-pinned for F14-6 (Classic is meant to change: the count reads the filter it was started from
  // with its header and says it under the title, "Warehouse A · Books only · Under 10 units at start", by the
  // filter's own warehouse; a row under the header offers Print count sheet (Variance report on a
  // closed count) through the iOS share sheet, with each part for a sheet past one part, and Android
  // reads "Print this count from the web."; New count's alert for a filtered start is said here with
  // Print count sheet beside OK; owner's delegation 2026-10-31, design F14 revision 2). Before this
  // the pin was 83aa1b5a...0c4a.
  // Re-pinned for the F14-6 review (Classic is meant to change: the filter line is cleared with the
  // scope when the count on screen changes account or workspace). Before this the pin was
  // b8c2e3a8...de3e.
  // Re-pinned by fix/n154-cycle-count-ax5 (N154: Classic is meant to change: from the first accessibility size the Post label takes the control cap so the pinned bar stays short; every ordinary size draws as before). Before this the pin was eca8c4b0...9cbb.
  // Re-pinned by fix/n158-count-header-ax5 (N158: Classic is meant to change: from the first accessibility size the AI Scan and Scan buttons take their own row under the title; every ordinary size draws as before). Before this the pin was 5fee218b...733d.
  // Re-pinned by phone/adjustments-retry-safely (Classic is meant to change: a count the server cut at 1,000 lines says so on the count screen, its Post confirm and the scan alert, in app/cycle-count/[id].tsx and app/cycle-count/scan/[id].tsx; every whole count draws as before). Before this the pins were 2590283f...5e20 and 9c93db12...3b8e.
  // Re-pinned by phone/long-counts-open-quickly
  // Re-pinned by phone/count-box-done-bar
  'app/cycle-count/[id].tsx': '287bc2e8461698fe4ebd46ca0d9fd01aeb5748d5b4f15c494e2988ca356c1c0d',
  // Re-pinned for B124 (Classic is meant to change: its web link is built by webLink from the
  // configured host; a production build opens the same address). Before B124 the projection was
  // 0e3f35aa...a3fa, the pin it had.
  // Re-pinned for stage 6c-1a (Classic is meant to change, behaviour only: Add photo and Replace
  // photo go through the server's mint and finalize, the server removes the earlier main photo
  // after the new one is saved, and New item's Add photo opens the add sheet once). Before this
  // the pin was 17972ab1...d2e7.
  // Re-pinned for the stock entry guards (Classic is meant to change: the quick -5, -1, +1 and
  // +5 buttons open the Adjust stock sheet instead of saving, the sheet asks for a reason, shows
  // a notice when the item is on an open purchase order, and scrolls at large text sizes).
  // Before this the pin was 14c76ee8...d371.
  // Re-pinned for B127 (Classic is meant to change: an item whose organization is not the
  // workspace shown is not drawn, so nothing is written from it; the screen says "This item is not
  // in this workspace." under its Not found title and leaves, draws nothing while no workspace is
  // known, and reads the item again when the workspace changes; the owner said yes to changing
  // this file for this change). Before this the pin was 005fc8bf...82ce.
  // Re-pinned for the review of B170 (Classic is meant to change: while no workspace is known the
  // spinner shows the screen's Back control, and when the account has no workspace, or none is
  // known within 20 seconds, the screen says "Could not load this item" and OK leaves it, Home at
  // a cold start; approved for this file). Before this the pin was 864998de...9922.
  // Re-pinned for walk N (Classic is meant to change: "Could not load this item" is raised once at
  // most, whether a failed first read or a workspace that never came raised it, and the wait for a
  // workspace does not give up while the stored session is still being read at a cold start from a
  // link; no new wording; the item screen is one of the two files this change may re-pin). Before
  // this the pin was 1ff820ae...a657.
  // Re-pinned with the owner's yes for S114 (Classic is meant to change: Schedule events and serial
  // changes are saved through the server). Before this the pin was 0502769d...fbc8.
  // Re-pinned with the owner's yes of 2026-12-08 (Classic is meant to change: an unknown result has
  // its own title and is remembered until it is confirmed). Before this the pin was
  // f51a4c75...290b.
  // Re-pinned again under the same yes (Classic is meant to change: an unknown result has its own
  // title and is remembered until it is confirmed; here, a pull whose read fails leaves the card as
  // it was, and a read begun before a status change or delete is not shown over its result). Before
  // this the pin was 50b36bb3...aad0.
  // Re-pinned for the serial-delete render fix (Classic is meant to change: reason = "serial delete
  // passes the new count up outside the state updater (no visible change); owner's yes 2026-12-08").
  // Before this the pin was 574cec2d...8568.
  // Re-pinned for B61 part 3 (Classic is meant to change: the open item tab is laid out again after a live
  // text-size change, with the movement note sheet moved up to the screen; the words, order and
  // look are the same; owner's delegation 2026-12-08). Before this the pin was 9a771e2c...1758.
  // Re-pinned for F6-2 (Classic is meant to change: an active item shows Order this item to a member who may place orders; reason = F6-2 Order this item and the Home card, owner's yes to the features decisions 2026-12-09). Before this the pin was 5403802d...4bf6.
  // Re-pinned for N26 (Classic is meant to change: a movement card on the item page opens with the
  // title the web item page and the history dialog use, such as "Stock added" and "Stock received",
  // where it said "Added" and "Received"; nothing else on the page moves; owner's delegation
  // 2026-12-08). Before this the pin was e55f3dce...33c4.
  'app/item/[id].tsx': 'df4ca6c262dac04003448d9abb43eabb8f1b4ba9c312d5d63ab78b48916c3029',
  // Re-pinned for F14 (Classic is meant to change: the RETURN REQUEST section
  // under each of the requester's own open requests). Before F14 the
  // projection was fe0632b2…04ce6f, the pin it had; the difference is that
  // section and its read, nothing else.
  // Re-pinned for the phone half of the approver cancel words (web #930) and for B30 6.4 / B170 row 2
  // (Classic is meant to change: the cancel confirm says delivered items are not restocked whenever
  // anything was delivered, and the open order is laid out again after a live text-size change;
  // owner's delegation 2026-12-08). Before this the pin was f7b16509...cb90.
  // Re-pinned by 0576
  'app/order/[id].tsx': '3e4e52824c194f599d2815edbf83153200139b051f7d615ec93c332159efe9f3',
  // Re-pinned when receiving began to follow the database's receipt rule (Classic is meant to
  // change: Scan, the quantities and Post receipt follow showReceiveCta, manager or above with
  // stock:adjust, and the notice says who receives). Before this the pin was ae76a1de...6e74.
  // Re-pinned for B56 (Classic is meant to change: a purchase order shows who it is billed to; the
  // owner's decision of 2026-12-08, C1). Before this the pin was 0213c026...3b43.
  'app/po/[id].tsx': '191a97438c6d109839fe6674e637b9c629357552f232cbf79d665d50f45734e4',
  // Re-pinned for N67 (Classic is meant to change: a Touch ID iPhone, now labelled "Touch ID", keeps
  // the fingerprint glyph that "Fingerprint" had; owner's delegation 2026-12-08). Before this the pin
  // was 2a1823f2...b30e.
  // Re-pinned by fix/n155-biometric-offer-read (N155: a failed capability read answers the sheet quietly instead of leaving it open). Before this the pin was 24f0b8b7...5423.
  'src/components/biometric-optin-sheet.tsx':
    'ce295695a8278123a980d78d6af41c860c6a94299f1ac33da47f91af960dc5e9',
  // Re-pinned for centring the access states' headings (Classic is meant to change: an opt-in
  // centerStateHeadings, off by default, centres the empty and failed headings, so a heading that
  // wraps at a large text size is centred like the glyph and words under it; with it off both
  // headings are drawn as before; the owner said yes on 2026-12-03). Before this the pin was
  // 63de1a32...2058.
  // Re-pinned by feat/admins-list-members-without-authenticator (Classic is meant to change: the Team screen shows the read-only Authenticator set-up list after its rows, to an owner or admin who holds Invite members, and the list screen takes an optional footer; data-list-screen was 1520810c...6ff7, team was ed5e5e4b...162a; owner's go 2026-12-14, 'finish all these').
  'src/components/data-list-screen.tsx':
    '4a5e32dba6444b5867c77942d6ca10d116abb2167b4e3d2aca2bb660dda933ee',
  // Re-pinned for the picker choosing the rack on the phone (Classic is meant to change: each
  // line shows the racks holding its item, the suggested one first, and once a quantity is entered
  // the picker may choose another rack or split the line across racks; Complete picking then always
  // asks first, listing where the stock will come from, with Change racks; a refused rack or a
  // warehouse that cannot cover a line is said in core's words and lands on the line; racks that
  // cannot be read say so and the pick works as before; approved for this one file). Before this
  // the pin was dddd6f27...b656.
  // Re-pinned for the review fixes to the rack choice: one reducer holds the racks and the
  // choices, so a failed re-read keeps them and a later read drops only a choice whose rack is
  // gone; a quantity cleared drops that line's choice; Complete cannot run twice; a split refusal
  // lands on its first ticked rack; a saved fraction reads as itself. Before this the pin was
  // 8d6af691...336f.
  // Re-pinned for the first simulator walk: a split refused for a rack that gives more than it
  // holds lands on that rack's quantity (a total that does not add up still lands on the first
  // ticked one). Before this the pin was b05f4a7e...74b8.
  // Re-pinned for the same-item rule (core sameItemLineIds, the web's #754): a line whose item is
  // on another line of the order shows the plain rack list, with no choice and nothing sent; the
  // screen reads each line's item_id as the web does. Before this the pin was 91ac383a...1f79.
  // Re-pinned with the owner's yes for the phone follow-up (Classic is meant to change: a refused
  // rack is said in the phone's words, never the web's "Reload the page", and says the racks shown
  // are up to date only once the re-read answered; a failed re-read over a kept choice says the
  // choice is kept; a line whose choice a new read dropped says so; no answer from the server at
  // Complete gives the app's connection sentence). Before this the pin was 79dbd06e...20cc.
  // Re-pinned with the owner's yes for the phone follow-up (review ruling: the phone's own check
  // before sending reads no racks, so its refusal is the first sentence alone, never "The racks
  // shown are up to date; choose again."). Before this the pin was 3d3686b0...6f9d.
  // Re-pinned with the owner's yes for the phone follow-up (Classic is meant to change: a line that
  // did not save, or lines that did not load, with no answer from the server give the app's
  // connection sentence, or its timeout sentence, never the network library's text; a server's own
  // sentence is kept). Before this the pin was 15036c3d...a962.
  'src/components/digital-pick.tsx':
    'fbe83fd1ba3c96e617b8d3141c3f0b8fd8f99d6982c03394020412a88896064d',
  'src/components/filter-sheet.tsx':
    '9c7be38b2ee7fe64a52b2928ef53f717683cfc2515fe7f08a95888018ceb29ce',
  'src/components/item-history-sheet.tsx':
    'f45c312e1ae17412cc7ae710614d90bfb53ec2e5e4ad4a9a67ba5d7e6482d239',
  // Re-pinned with the owner's yes for this one file (Classic is meant to change: tapping a rack
  // goes to the crate on that rack that already holds the item, with a line saying so; tapping
  // the rack again keeps it). Before this the pin was 442d384a...92f2.
  // Re-pinned again with the owner's yes for this one file (Classic is meant to change: the
  // quantity row wraps, so at the largest text size "N available" drops to its own line instead
  // of running into the label). Before this the pin was d456634b...3528.
  // Re-pinned a third time with the owner's yes for this one file (Classic is meant to change:
  // the Move stock / Put away button wraps its label, so it is no longer cut to "Move sto..." at
  // the larger text sizes). Before this the pin was fd7daa69...826a.
  // Re-pinned for N71 (Classic is meant to change: Move stock and put-away show the destination
  // chips in aisle rows in natural order, "3-A" before "29-C", as the web's rack grid does, with
  // Unplaced first, then the aisles, "Other" and "Crates"; the same chips, picks and words
  // otherwise; owner's delegation 2026-12-08). Before this the pin was df443d9b...c313.
  // Re-pinned for N78 (Classic is meant to change: the item screen's Move stock offers the racks,
  // crates and the one Unplaced of the warehouse the chosen FROM holding is in, instead of one
  // Unplaced per warehouse and other warehouses' racks; a pick outside the new holding's warehouse
  // is cleared when the FROM chip changes; no new words; owner's delegation 2026-12-08). Before
  // this the pin was e4072238...781d.
  // Re-pinned for N89 (Classic is meant to change: when the FROM chip moves a book to another
  // warehouse, the rack and crate boxes a chip filled in are cleared with the dropped pick, so
  // Move stock stays off until a place in the new warehouse is chosen; no new words; owner's
  // delegation 2026-12-08). Before this the pin was 21de7fb6...4aa8.
  'src/components/move-stock-modal.tsx':
    '80b449878a8d01efd2fe9275fe2100998605066d20c4a9952d4ab82b4761f9d1',
  'src/components/remove-from-rack-modal.tsx':
    '2dcc3e3ea4adda35b9d57f7f08ae469e87e80141bb06f2400202a7bff5f5ee6a',
  // Re-pinned for the live text-size fix only (Classic is meant to change: the chip's words are laid
  // out again at a new text size; the chip and its workspace hook stay mounted, so no workspace load
  // starts; the owner said yes on 2026-12-02). Before this the pin was 1c57753f...fcbb.
  // Re-pinned for B24 (Classic is meant to change: a warehouse list that could not be read says "The full list of warehouses has not loaded yet. It tries again on its own." in place of "No warehouses in this org yet."; owner's delegation 2026-12-08). Before this the pin was 315d4368...61bb.
  'src/components/workspace-switcher.tsx':
    '83ad6d4b11b54c425c0e290df6b870cea4ce05b1084263aedde4dfbd49c98b6c',
  // Re-pinned for B128 (Classic is meant to change: an item saved with zero on hand says so and opens: the alert is titled "Item saved with zero on hand" with the server's
  // sentence, OK opens the saved item, a second tap opens it instead of adding another; owner yes
  // 2026-12-05). Before this the pin was 9264f450...e372.
  'src/components/AddBookCard.tsx':
    'e8b953f256f75710972083e645956a342d1d76471658b5986d8bba3698b20e4e',
  // Re-pinned for B128 (same reason as AddBookCard). Before this the pin was 302328f5...a22f.
  'src/components/AddItemCard.tsx':
    '3b3182862317e87e9fa240cde4025983a1535068f4279039fbe9c0647ce34480',
  'src/components/SyncStatusBadge.tsx':
    '53583f6d432ac34382392a6a245bd86c1656130570935e7d37b1db3241031547',
  'src/components/ui/button.tsx':
    'd1936a64984533be2a5de3a9349c3c9e6f6f3ea2957dc35c13feb0afff95552a',
  'src/components/ui/card.tsx': 'f7bf1fb3df499eb495654304861a7369dba3ad1e2a9d5420b7a8028debd0f482',
  'src/components/ui/checkbox.tsx':
    '669b366ab3016eb0eef7ef4d9d384690ad64ee3e39a4fae068a0c0ab28d47c29',
  'src/components/ui/chip.tsx': '493ad4c5d9bbae50305e3f459bbdf3a8a85b80bb335ebb0907797f27e1272807',
  'src/components/ui/field.tsx': 'e599499010052ccf0a8fbc136f9287dd3049b5fdb16a1e9b6c73e932b2d189f7',
  'src/components/ui/pill.tsx': 'b2ca71fad4c7075e8b947cc598425e621c399cb48483b2eee0a118509f74427b',
  'src/components/ui/row.tsx': '8dcbe2c6f6ba5f7aebad5699c14dcd874012da27a075fd5fb5351d5a28a3afa9',
  'src/components/ui/stat-card.tsx':
    '025911e6aecd5bd96cb55761bb3a0d40503cfe80d521406b802a47768eb82deb',
  'src/components/ui/text.tsx': '334e3569741e110ad6d5ba6e2e1bf3a931c2677fa4a8a83a6c6901de9c3d43bc',
  'src/components/ui/thumb.tsx': 'f4d2621d886f4d549cb2cf539e5cbaad27d3cc8959a5e0cc0092a68892c617ae',
  'src/components/ui/toggle.tsx':
    '0f94a5d9eef3cc588556141111590fb16586e13b31dde062d0bb1b1b42aa2786',
  // Sign-in, welcome and the root gates (native-core).
  // Re-pinned for the passkey notice's AX5 walk (Classic is meant to change: the shell now scrolls
  // its content, and sign-in, which has its own ScrollView and keyboard-avoiding view, turns the
  // shell's off with scroll={false}; nothing it draws changes). Before this the pin was
  // 19ab14bb...efd6.
  // Re-pinned with the owner's yes for the phone follow-up (Classic is meant to change: after the
  // phone is signed out because the server said the account is disabled, the sign-in screen says
  // so in core's ACCOUNT_DISABLED_MESSAGE, where its errors are, until Sign in or Face ID is tried
  // or a session starts). Before this the pin was 3adad35f...608b.
  // Re-pinned with the owner's yes for the phone follow-up (review ruling: the sentence also ends
  // when the person taps Forgot password or leaves the screen, once it was there long enough to be
  // read). Before this the pin was 8e8ed0f8...42a6.
  // Re-pinned for N67 (Classic is meant to change: the two sentences of "Sign in with Touch ID / Face
  // ID" name the type the device has, Touch ID, Face ID or "biometric unlock", instead of always
  // Face ID; owner's delegation 2026-12-08). Before this the pin was 2e69fb5f...1d20.
  // Re-pinned for N67 review (Classic is meant to change: "Sign in with Touch ID" draws the
  // fingerprint glyph, as the lock screen does, instead of the face). Before this the pin was
  // 1fdc7ebf...8f10.
  // Re-pinned by fix/n116-n118-phone (N116: Classic is meant to change: the Face ID / Touch ID offer after a password sign-in is shown from the root, not inside this screen, which the redirect unmounts first; the offer is marked for the account that typed the password and each new sign-in attempt clears an older one (R2); nothing is drawn differently). Before this the pin was f65d5f3a...896d.
  // Re-pinned by fix/n112-n119-phone-text-sizes (N119: at the accessibility text sizes the line under the heading is its first sentence, so the form is on the first screen; no other change; Classic is meant to change). Before this the pin was f679cffa...6fc9.
  // prettier-ignore
  'app/(auth)/sign-in.tsx':
    'a27e8288d4d4ceed97911a0070e98d999ca649a438965b1397c139b4faef20f4',
  // prettier-ignore
  'app/(auth)/welcome.tsx':
    '84d2fa5ad3c05268760c3d9f1e111abf5b23053a875f31e2a72b45f1696ab93c',
  'src/components/account-disabled-screen.tsx':
    'f08b00bb93fdc3b740b2d2d6bb63fbe37ecb8fe557e74fe1fde26a3ff1fd483c',
  // Re-pinned for the passkey notice's AX5 walk (Classic is meant to change: under the brand bar
  // the content scrolls in a keyboard-avoiding view when it is taller than the screen, so every
  // button of the gates is reachable at AX3 to AX5 and above the number pad; at Large it fills the
  // same space and does not move). Before this the pin was d44a5716...1eb7.
  'src/components/auth/auth-shell.tsx':
    '598cf0d75e648f3ee734786d4314294befb8bd3da2f2d14e04a639328f5b62e0',
  // Re-pinned for N68 (Classic is meant to change: the system sheet's own "Use password instead"
  // now takes the lock screen's button of that name, signOutToFallback, instead of reading as a
  // failed check and saying "That didn't verify. Try again."; no new words; owner's delegation
  // 2026-12-08). Before this the pin was d422de3d...bcc1. Re-recorded for N68 after its security
  // review (Classic is meant to change: Unlock stays disabled until that sign-out has answered, and
  // a prompt that throws no longer leaves Unlock disabled). Before this the pin was 4febd2c5...fed75.
  // Re-pinned for N67 (Classic is meant to change: the lock's sentence names the type the device has,
  // "Look at your screen to unlock." for Face ID, "Use Touch ID to unlock." for Touch ID, "Confirm
  // it's you to unlock." otherwise, and Touch ID keeps the fingerprint glyph; owner's delegation
  // 2026-12-08), on top of N68. Before this the pin was 304f0825...3c6c79.
  'src/components/biometric-lock-screen.tsx':
    '78315916a0c354c7692ff45e24d7483ad010bf2816cff493053ca8e7010d838c',
  'src/components/mfa-challenge-screen.tsx':
    '636e013c36904f03910de06311115558d58471d4d4e77acb75cc07ecce34b49c',
  // The Books and Counts tabs (native-core).
  // Re-pinned for B124 (Classic is meant to change: New book shows only for a member who holds
  // items:create, once the saved permissions are read). Before B124 the projection was
  // 19ccb3b8...c46c, the pin it had.
  // Re-pinned again for B124 round 2 (Classic is meant to change: New book follows the one rule
  // for create controls, createControlOffer, so a phone not synced yet offers it by the role's
  // defaults once the role is known). Before this the pin was 0355c3b0...e67d.
  // Re-pinned again for S75 final round (Classic is meant to change: with no workspace known the
  // list says so over it instead of a skeleton that does not end, quotes no count, and a pull
  // asks for the workspace again). Before this the pin was 00460d67...d9cb.
  // Re-pinned with the owner's yes for the phone follow-up (Classic is meant to change: a member
  // in no workspace, the answer standing, sees one line saying so in the list, in place of "Books
  // did not load." and the "Could not load your workspace" line over it). Before this the pin was
  // 5bf35ff9...e014.
  // Re-pinned with the owner's yes for B58 (Classic is meant to change: the list shows the group
  // that was just made). Before this the pin was dc7952f9...57bb.
  // Re-pinned with the owner's yes for B86 and B61 (Classic is meant to change: the lists show every
  // category and charter, and Books lays out again at a new text size). Before this the pin was
  // 3e2a6d11...de23a.
  // Re-pinned for F13-2 with the owner's yes to the features decisions 2026-12-09 (Classic is
  // meant to change: Books offers a Table / Grid choice under the search field, and the Grid shows
  // the same page of books as photo cards; the Table is what it was and stays the default, and the
  // group header's count words now come from one helper the header and the Grid card share).
  // Before this the pin was e38c8919...1412.
  // Re-pinned for N57 (Classic is meant to change: the Grid cards name where the stock sits, one
  // line "Rack A3 · North Warehouse" or "Unplaced · North Warehouse" under the author, and a grouped
  // card lists its racks, "Racks A3, B1 +2"; the one holdings read per load now carries every
  // location kind, and the rack rule still reads only its rack and crate rows; owner's delegation
  // 2026-12-08). Before this the pin was bb89145b...fd7d.
  // Re-pinned again for N58 (Classic is meant to change: after a live text-size change the Grid's
  // cards are mounted afresh and measure at the new size, as the Table's rows already were; they
  // kept the old size and clipped every line; owner's delegation 2026-12-08). Before this the pin
  // was 1a316d3a...6a2d.
  // Re-pinned for N66 (Classic is meant to change: after a live text-size change the Grid brings
  // back the cards that were on screen, instead of keeping its offset in points and showing other
  // cards; the Table is unchanged; no new words; owner's delegation 2026-12-08). Before this the pin
  // was 54009ee4...e224.
  // Re-pinned for N66 after simulator walk D (Classic is meant to change: the Grid's list is new
  // at each text size, so the jump back to the same cards measures only cards of the new size;
  // the kept list fell 6 to 9 rows short at the end of a page). Before this the pin was c2a710c8...fbcd.
  // Re-pinned for N83 (Classic is meant to change: at the accessibility text sizes the eyebrow, the
  // title and the "Showing the first 1,000" note scroll with the list instead of filling the fixed
  // block, as Items does since N79; no new words, nothing capped; owner's delegation 2026-12-08).
  // Before this the pin was e00374a5...4f62.
  // Re-pinned for N93 (Classic is meant to change: at the accessibility text sizes the Grid takes one
  // full-width column instead of two, so words are not broken mid-word; below those sizes nothing
  // changes; no new words; owner's delegation 2026-12-10). Before this the pin was 37ddeb12...cbb8.
  'app/(drawer)/(tabs)/books.tsx':
    '4e9dee29ba48bee5dbc0637dde3b4d3df3f5df648fa70355779ce706039d0bee',
  // Re-pinned for S75 (Classic is meant to change: the counts downloaded to this phone are shown
  // only to a member who may see cycle counts, never in place of the server's refusal). Before
  // S75 the projection was 1c00180e...c412, the pin it had.
  // Re-pinned again for S75 (Classic is meant to change: not synced yet for this member shows
  // only the counts this account fetched here, or says the phone has not finished syncing; only a
  // 403 forbidden or module_disabled hides the downloaded counts; Refresh reads unreadable saved
  // access again). Before this the pin was b7905f8a...152b.
  // Re-pinned again for S75 final round (Classic is meant to change: with no workspace known the
  // tab says the phone has not finished syncing, with Try again offline too, and asks for the
  // workspace again; it loads in place when the workspace arrives or a sync lands). Before this
  // the pin was f5439c1c...3475.
  // Re-pinned again for S75 last round (Classic is meant to change: the spinner stays while the
  // workspace is still loading and the not-synced sentence shows only once that load has ended
  // without one; another account in the same workspace starts that account's own view). Before
  // this the pin was b73e7837...91ef.
  // Re-pinned for the list at a live text-size change (Classic is meant to change: after the text
  // size changes while the screen is open, its title, tiles, search and filters, empty states, count
  // cards and footer are laid out again at the new size instead of keeping the old size and
  // clipping; the list keeps its place). Before this the pin was c0b91151...af46.
  'app/(drawer)/(tabs)/cycle-counts.tsx':
    '3f7e7f0cb395ec072dadc969dae801bfe75561cab118aedf12ab59cb54751298',
  // The order storefront (native-core). checkout.tsx and catalog-screen.tsx
  // are pinned to main's own files at 778b42231 (Add all, #494, merged in
  // 2026-11-10): Classic changed on main, and the pin follows main's code.
  // Re-pinned for F6-3 (Classic is meant to change: Submit first asks, once, when the cart repeats an order the person placed in the last 24 hours: "You placed the same order at <time>. Place it again?" with Place again and Go back; reason = F6-3 identical-order check and method
  // default, owner's yes to the features decisions 2026-12-09). Before this the pin was 46e51a57...7118.
  // Re-pinned again for the F6-3 review fix (Submit ignores a second press while the check runs and sends anyway after about 3 seconds; owner's yes to the features decisions 2026-12-09).
  // Re-pinned for N46 (Classic is meant to change: the time in the same-order question is read on the
  // organization's clock, the zone the order review says its times are in, instead of the phone's
  // clock; same words, same form; owner's delegation 2026-12-08). Before this the pin was
  // a95af5c2...90e8.
  // Re-pinned again for N46 (the zone is read inside the same-order handler, not from the render's
  // value, so the lint rule on impure calls stays quiet; same words, same zone; owner's delegation
  // 2026-12-08). Before this the pin was 85618709...ea46.
  // Re-pinned again for N46 (the zone is read inside the same-order handler, not from the render's
  // value, so the lint rule on impure calls stays quiet; same words, same zone; owner's delegation
  // 2026-12-08). Before this the pin was 329e3f8a...b3a9.
  'app/order/new/checkout.tsx': '470af4a0559589d8905585966f0bb3346838e85e84e9a6fee90c4fa0d9105912',
  'app/order/new/placed.tsx': '38c0ca856081d4cd2035d7ed5c45a0eb1cc8783fb18cfdba8dd84e672130a959',
  // Re-pinned for F6-1 with the owner's yes to the features decisions 2026-12-09 (Classic is meant
  // to change: the storefront home lists Recent items and Order again, from the person's own
  // recent orders in the warehouse, and a press on Order again puts that order's lines in the
  // cart; nothing else on the screen moves). Before this the pin was cdc151c4...0e23.
  // Re-pinned for the F6-1 review fix (Classic is meant to change: Order again leaves out a line the
  // server refused, as the web does, and counts it as left out, instead of stopping partway; owner's
  // delegation 2026-12-08). Before this the pin was 4f40e8ff...7401.
  // Re-pinned for F6-3 (Classic is meant to change: a fresh cart starts on the method of the last order in the warehouse; reason = F6-3 identical-order check and method
  // default, owner's yes to the features decisions 2026-12-09). Before this the pin was ad4b59a1...73f4.
  // Re-pinned for F6-5 (Classic is meant to change: the storefront home shows Scan to add beside Manage items when online;
  // reason = F6-5 scan to add, owner's yes to the features decisions 2026-12-09). Before this the pin was 69660829...aba0.
  // Re-pinned for F6-7 (Classic is meant to change: the storefront opened with picked items adds those orderable here and says how many were added and left out; reason = F6-7 Start an order from the Items
  // select bar, owner's yes to the features decisions 2026-12-09). Before this the pin was ad4b59a1...73f4.
  // Re-pinned again for F6-7 (the left-out line now has its own true sentence, "N items you picked cannot be ordered here ..."; reason = F6-7 review fix, owner's yes to the features decisions 2026-12-09). Before this the pin was 9e0874dd...2de7. Re-recorded fresh after merging main (F6-3 and F6-5 are on main), 2026-12-09.
  // Re-pinned for F6-2 (Classic is meant to change: the storefront opened with a named item adds one when it is orderable now, else says it was not added; reason = F6-2 Order this item and the Home card, owner's yes to the features decisions 2026-12-09). Before this the pin was ad4b59a1...73f4.
  'src/components/order-storefront/catalog-screen.tsx':
    'e52924443b6b427927c0bec30d9920b6a12602a4c440b0f3dfb53ea25e3d333f',
  'src/components/order-storefront/storefront-state.tsx':
    'f9bee75bc78955389e5f40c9ae4c48ee644748570b7fec73b6b4c4d49a50fd7d',
  // New item, the count flows, Scan PO and Manage items (native-core).
  // Re-pinned for S75 (Classic is meant to change: the lines saved on this phone are read only
  // for a member who may see cycle counts, who is otherwise told so and taken back). Before S75
  // the projection was ce429361...4a5e, the pin it had.
  // Re-pinned again for S75 (Classic is meant to change: not synced yet for this member reads
  // only a count this account fetched here, and saved access that could not be read is said;
  // either way the member is taken back). Before this the pin was 3a8e4756...5fe0.
  // Re-pinned again for S75 final round (Classic is meant to change: one alert at a time for why
  // a count cannot be opened; its OK and Cancel leave to the Cycle counts tab when nothing is
  // under the screen; the lines and a review are cleared for another count, workspace or
  // account). Before this the pin was 0b652888...ef5f.
  // Re-pinned again for S75 last round (Classic is meant to change: a photo, read or upload the
  // count, workspace or account changed under is not sent and draws nothing; the review notes the
  // key it was built under and Confirm closes a review built under another or for another
  // signed-in account; any clear closes the review). Before this the pin was 07e96ffb...c803.
  // Re-pinned for B95 and B89 (Classic is meant to change: AI Scan follows the module and a failed scan
  // shows a plain sentence; the owner's yes of 2026-12-05, Group 2 row "Count screen and AI shelf scan
  // screen"). Before this the pin was 74960d4d...4b87.
  'app/cycle-count/ai-scan/[id].tsx':
    '43cac4f9601fbd1032bc7023508dc878b2529d30bc0dc1f90cb272ad436b43ec',
  // Re-pinned by phone/scan-camera-off-back
  // Re-pinned for B116 (Classic is meant to change: at the accessibility text sizes the existing
  // manager-only sentence scrolls with the list instead of sitting in the pinned footer, so the list
  // keeps its room; no new words; owner's yes 2026-12-08). Before this the pin was e0f0dcbd...0072.
  // Re-pinned for F5-3 (Classic is meant to change: New count offers a Counter, default Me, from the
  // reassign sheet's list, and sends it as assignedTo, as the web's Assign to does; at the accessibility
  // text sizes the introduction scrolls with the list so the list can be reached on a small phone; owner's
  // yes to the features decisions 2026-12-09). Before this the pin was b0bbacd8...22fc.
  // Re-pinned for the F5-3 review fix (Classic is meant to change: the Counter list gains an Unassigned
  // row, the web's word, that starts the count with no counter as the phone did before; Me stays the
  // default; owner's delegation 2026-12-08). Before this the pin was 98f1c5f8...51a4.
  // Re-pinned for N44 (Classic is meant to change only at the accessibility text sizes: the on hand
  // figure sits under the item name in the New count list instead of beside it; no new words, nothing
  // changes at other sizes; owner's delegation 2026-12-08). Before this the pin was 0fe0c047...4b26.
  // Re-pinned for N51 (Classic is meant to change only after a live text size change: the New count rows
  // are drawn again at the new size instead of keeping the old measured height; no new words, nothing
  // else differs; owner's delegation 2026-12-08). Before this the pin was 5d76ef4d...6af5.
  // Re-pinned for F14-6 (Classic is meant to change: New count offers Selected items and Filter
  // inventory to someone who can start a count; Filter inventory draws the warehouse, type and
  // quantity form with its preview in place of the picker, its own Notes example, and the record
  // total over Start count; the Counter also hands its name on for the start alert; owner's
  // delegation 2026-10-31, design F14 revision 2). Before this the pin was da6cf865...c46e.
  // Re-pinned for the F14-6 review (Classic is meant to change: someone who cannot start a count is
  // back on Selected items even if Filter inventory was chosen before their role was known).
  // Before this the pin was 3b55220e...5bb0.
  // Re-pinned for N75 (Classic is meant to change: the New count help under Counter says the assignee
  // is notified unless they turned off cycle count notifications; one sentence; owner's delegation
  // 2026-12-08). Before this the pin was cb6b7e33...1f7.
  'app/cycle-count/new.tsx': '4338a9ca8da77851ce0310a39cbb6624be9f9e8f97a29c1e05bfb0a757d43979',
  // Re-pinned for S75 (Classic is meant to change: the lines saved on this phone are read only for
  // a member who may see cycle counts, who is otherwise told so and taken back; a scanned count the
  // phone could not store is said with Count not saved and never marked counted, and OK reads the
  // count again or leaves). Before S75 the projection was 7990871c...00c2, the pin it had.
  // Re-pinned again for S75 (Classic is meant to change: not synced yet for this member reads
  // only a count this account fetched here, saved access that could not be read is said, and
  // Count not saved shows one alert at a time and nothing after the screen closes). Before this
  // the pin was b26f7e81...6047.
  // Re-pinned again for S75 round 2 (Classic is meant to change: a read of the lines merges into
  // the tally, so a count scanned on this screen stays). Before this the pin was 33f84bae...a54e.
  // Re-pinned again for S75 round 3 (Classic is meant to change: another count, workspace or
  // account clears the lines and the tally before the read). Before this the pin was
  // d5c5ef72...9199.
  // Re-pinned again for S75 final round (Classic is meant to change: one alert at a time for why
  // a count cannot be opened; its OK and Done leave to the Cycle counts tab when nothing is under
  // the screen; a confirm sheet typed for another account or workspace closes). Before this the
  // pin was fff043b1...b9ee.
  // Re-pinned again for S75 last round (Classic is meant to change: a read or save the count,
  // workspace or account changed under draws and says nothing, and frees the scanner). Before
  // this the pin was 49cdddb3...0ee8.
  // Re-pinned with the owner's recorded yes for B130 (Classic is meant to change: the count
  // scanner stops reading behind an alert and refuses a count assigned to someone else). Before
  // this the pin was f237e37f...fadf.
  'app/cycle-count/scan/[id].tsx':
    '0cd3cfed84ca557162a3df5c978bb7e6eff21c5d1d3b59c263ee37071bf1f207',
  // Re-pinned for B124 (Classic is meant to change: a member without items:create is told so
  // beside Create and refused before anything is sent). Before B124 the projection was
  // 1869d65f...7806, the pin it had.
  // Re-pinned for stage 6c-1a (Classic is meant to change, behaviour only: each photo goes
  // through the server's mint and finalize, and a photo that was not saved is told in an alert,
  // with Add photo to add it again on the item's page). Before this the pin was
  // fc818785...06b9.
  // Re-pinned for B128 (Classic is meant to change: an item saved with zero on hand says so and opens: a single item saved with zero on hand is titled "Item saved with zero
  // on hand" with the server's sentence, OK opens the saved item, a second tap opens it instead of
  // adding another; owner yes 2026-12-05). Before this the pin was a85fe7e3...3950.
  // Re-pinned for B128 second part (Classic is meant to change: a size run saved with its
  // quantities not recorded, or an item saved with its quantity not confirmed, says "Items saved,
  // quantity not recorded" or "Saved, quantity not confirmed" instead of "Could not add", and OK
  // goes to the list; owner's delegation 2026-12-08). Before this the pin was 684e1382...4d9c.
  // Re-pinned for N38a (Classic is meant to change: after "Items saved, quantity not recorded" or "Saved, quantity not confirmed" the photos picked on the form are attached to the one saved item, or an alert says none of a run's photos were saved, with the existing sizes sentence; owner's delegation 2026-12-08). Before this the pin was 26d5d634...ba97.
  // Re-pinned again for N38a after review (Classic is meant to change: the photo alert after a saved single item has the normal path's Later and Add photo buttons instead of a lone OK; owner's delegation 2026-12-08). Before this the pin was a239688a...5090.
  // Re-pinned for N47 (Classic is meant to change: a save refused for want of a warehouse says the
  // sentence that is true for the member, the web's no-assigned-warehouses sentence, Pick a warehouse
  // first. or No warehouses cached. Refresh and try again., not the schema's validation text; owner's
  // delegation 2026-12-08). Before this the pin was bc500d0e...9f03.
  'app/item/new.tsx': 'c40817553c884c945c1d03b2fb61923bdafdd3247f5f6546b555efaa3a6aa3ac',
  // Re-pinned for the list at a live text-size change (Classic is meant to change: after the text
  // size changes while the screen is open, its title, search line, rows, empty state, pager and
  // selection bar are laid out again at the new size instead of keeping the old size and clipping;
  // the list keeps its place). Before this the pin was b3ce102b...7e45.
  // Re-pinned with the owner's yes for B86 (Classic is meant to change: the list is read in full).
  // Before this the pin was 720d924c...9d2d.
  'app/order/manage-items.tsx': '48ad734f9765854b810cb6ab43706d59ad9230ac953804ad684cdd1247fb6161',
  // Re-pinned for the PO number (Classic is meant to change: the scan screen has an optional PO
  // number box). Before this the pin was 30b004eb...ee0c.
  'app/scan-po/index.tsx': '7e4d31233634618de1840be522ddda071d0729f6790a02a100adaa2718f30c37',
  // What's New, the scanner tip and the signature pad's frame (native-core).
  // Re-pinned for B30 (Classic is meant to change: a VoiceOver double tap on the dimmed background
  // closes What's New, as its X does; the background's existing label is unchanged; owner's yes
  // 2026-12-08). Before this the pin was 27fa3281...1c8e.
  // Re-pinned by fix/n116-n118-phone (N116 review R1: Classic is meant to change: What's New steps aside while the Face ID / Touch ID offer is on screen, as it does for the update pop-up, and comes back after; nothing is drawn differently and no new words). Before this the pin was 09a49a30...a53a.
  'src/components/onboarding/whats-new.tsx':
    '4ac4e2a1b59ad4ea55884f93e2934cfa0e7b7b67c6b2d7336611236f19de0774',
  // Re-pinned for B30 (Classic is meant to change: the VoiceOver two-finger scrub closes the scanner
  // tip, as its button does; no new label; owner's yes 2026-12-08). Before this the pin was
  // 0c4a16e8...f560.
  'src/components/scanner-tip.tsx':
    '5dcd49182615aaf69865eb65ba9b6f8b20b1321785bf1616795c511625d36779',
  'src/components/signature-pad-modal.tsx':
    '21f544d9257e4afb823fe7fb80376c32107a4f44c7763cce0ac211a023abdb61',
  // Re-pinned for the live text-size fix only (Classic is meant to change: the count and the actions
  // inside the bar are laid out again at a new text size; the bar, its hooks and its height report
  // stay mounted; the owner said yes on 2026-12-02). Before this the pin was 87b37fbb...7feb.
  // Re-pinned for F6-7 (Classic is meant to change: the select bar shows Start an order to a member who may place orders; reason = F6-7 Start an order from the Items
  // select bar, owner's yes to the features decisions 2026-12-09). Before this the pin was c14acc5f...192a.
  // Re-pinned by n105-select-bar-ax5 (N105: Classic is meant to change: every word in the bar is capped alike and, from the first accessibility size, Clear, Group, Ungroup and Start an order fold into a More menu). Before this the pin was f25c8a0f...d9c1.
  'src/components/count-select-bar.tsx':
    '99c6dcf7603c6ffc920a54a182879c828bf8a5b50b2c24c5586f916a94dc17f9',
  // Re-pinned for the live text-size fix only (Classic is meant to change: only the Tour launcher is
  // laid out again at a new text size; the tour's state, its started-from-a-link marker and its
  // Modal stay mounted; the owner said yes on 2026-12-02). Before this the pin was a101da67...b2f2.
  // Re-pinned with the owner's yes for the phone follow-up (Classic is meant to change: the tour is
  // not offered while offline, and a read of its saved state that fails offers nothing; the state
  // is read when the connection comes back, and an offer made before the connection went waits
  // off the screen until it returns). Before this the pin was 0cafe97a...241b.
  // Re-pinned with the owner's yes for the tour freeze (Classic is meant to change: Start tour no
  // longer lets go of the one-at-a-time lock for an instant, so a waiting What's New no longer
  // opens under it and leaves the app drawing nothing and taking no taps; the tour draws).
  // Before this the pin was 0b839ac4...dd75.
  // Re-pinned for B30 (Classic is meant to change: a VoiceOver double tap on the dimmed background
  // exits the tour, as a tap does; the background's existing label is unchanged; owner's yes
  // 2026-12-08). Before this the pin was d7d76676...c030.
  // Re-pinned for N69 (Classic is meant to change: the tour's saved answers are read again when the
  // account, its authenticator code or the lock changes, and an account not known yet is offered
  // nothing, so a tour finished or waved off is not offered again after a restart; nothing is drawn
  // differently and no new words; owner's delegation 2026-12-08). Before this the pin was
  // 2e060b84...9626.
  // Re-pinned by fix/n116-n118-phone (N116 review R1: Classic is meant to change: a tour's Modal steps aside while the Face ID / Touch ID offer is on screen and is offered again when it is answered; nothing is drawn differently and no new words). Before this the pin was d66a91f2...1d44.
  'src/components/onboarding/mobile-tour.tsx':
    'c929996c72d9bd99f18bdbd2b6f397b9c83e1ac52b8539414db7ce912a87cf40',
  // ---- Stage 4, native-ops lane (lg/s4-native-ops): the operations screens. ----
  // Re-pinned for the list at a live text-size change (Classic is meant to change: after the text
  // size changes while the screen is open, its buttons, title, tabs, notes, empty and error states,
  // rows and recount bar are laid out again at the new size instead of keeping the old size and
  // clipping; the list keeps its place). Before this the pin was ab2fd704...ea6d.
  'app/(drawer)/exceptions.tsx': 'cbd85f84acf7ed1495ece96ffbbc2a1181c62653a118e0510bf3219b3d7e2af4',
  // Re-pinned for the list at a live text-size change (Classic is meant to change: after the text
  // size changes while the screen is open, its New button, title, switch, chips, search box, notes,
  // empty and error states and rows are laid out again at the new size instead of keeping the old
  // size and clipping; the list keeps its place). Before this the pin was 9bf1602f...1557.
  // Re-pinned by fix/n111-segment-targets (Classic is meant to change: the My / All requests segments are a real 44pt target, the 38pt look unchanged). Before this the pin was 3f3094fc...5b4b.
  'app/(drawer)/maintenance.tsx':
    '1fb91a79bef01876b244e04aae5348fc5262b93e78e90cf03d53c75de085b3c3',
  // Re-pinned for the list at a live text-size change (Classic is meant to change: after the text
  // size changes while the screen is open, its title, filter chips, search box, notes, empty and
  // error states and rows are laid out again at the new size instead of keeping the old size and
  // clipping; the list keeps its place). Before this the pin was 2e39381f...16ec.
  // Re-pinned for B158k (Classic is meant to change: the Returns list stops after a failed load-more and offers a retry; owner's yes 2026-12-08). Before this the pin was
  // 77f40588...77db.
  // Re-pinned for the B158k race follow-up (REVIEW-DRAFTS-937-939 follow-up 1; Classic reads the same: a first-page read that lands clears a failure note left by a next page of the old list; owner's delegation 2026-12-08). Before this the pin was 20f8cbc1...27c4.
  // Re-pinned for N49 (Classic is meant to change: while the first page of a new filter or search is
  // being read, the old rows ask for no next page and a next page of the old list still out is let go;
  // nothing is drawn differently and no new words; owner's delegation 2026-12-08). Before this the pin
  // was 024fcd82...551f.
  'app/(drawer)/returns.tsx': 'c2058edb08c6198d82ccfd6aad1f50f3e87e2303d6b641ea563ed33377ab8c8c',
  // Re-pinned for the list at a live text-size change (Classic is meant to change: after the text
  // size changes while the screen is open, its title, order chip, switch, empty states and cards are
  // laid out again at the new size instead of keeping the old size and clipping; the list keeps its
  // place). Before this the pin was 52122f43...34d3.
  // Re-pinned for F5-5 (Classic is meant to change: Put away has a search box over the loaded rows, on item
  // name and SKU, with a clear button and the web's no-match sentence; owner's yes to the features decisions
  // 2026-12-09). Before this the pin was ef4ebe1f...4a61.
  'app/(drawer)/staging.tsx': '0d7d3a9366d8f3f33504e438229d28e833e632fd0bf23f4a843460b06fc14e13',
  // Re-pinned for S75 (Classic is meant to change: the bundle is read and shown only for a member
  // the side menu offers Bundles to, with a not-available state otherwise). Before S75 the
  // projection was 2cd32b50...e1c9, the pin it had.
  // Re-pinned again for S75 (Classic is meant to change: not synced yet for this member syncs
  // with a spinner and then says the phone has not finished syncing; saved access that could not
  // be read is said with Try again). Before this the pin was f873779c...8646.
  // Re-pinned again for S75 round 2 (Classic is meant to change: Try again sits space.md below
  // the sentence, the gap the file uses above Distribute). Before this the pin was
  // e9bb82a1...048a.
  // Re-pinned again for S75 last round (Classic is meant to change: the bundle is read again when
  // the account or workspace changes, and a read the account, workspace, bundle or access changed
  // under draws nothing; a distribution confirmed or answered after the account or workspace
  // changed is not sent, queued or said). Before this the pin was efb66e97...e1cd.
  // Re-pinned for B170 row 3 (Classic is meant to change: a kit handed out while the server cannot be reached says "Couldn't reach the server. The distribution is saved locally and will sync when you're back online." with no raw error text in brackets; owner's delegation 2026-12-08). Before this the pin was 492c0576...4b40.
  // Re-pinned for B162 (Classic is meant to change: when an open event names this kit from the chosen warehouse, Distribute shows "Linked event" with "Pick an event", the events and "Not for an event" as choices, sends the choice with the hand-out and refuses with "An open event names this kit from this warehouse. Pick the event, or choose Not for an event. Nothing was distributed." when none is chosen; nothing else on the screen moves; owner's delegation 2026-12-08). Before this the pin was 4aacd8b8...b3bc.
  // Re-pinned again for B162 review fix (Classic is meant to change: choosing another warehouse clears the event chosen for the first, so the question starts unanswered; owner's delegation 2026-12-08). Before this the pin was 2a8d1605...aeaf.
  // Re-pinned for N50 (Classic is meant to change: after the refusal "That event already has its hand-out. Nothing was distributed." the event chosen is cleared and the events are read again, so that event is no longer offered; no new sentence; owner's delegation 2026-12-08). Before this the pin was 6e9c81cf...9f73.
  'app/bundles/[id].tsx': '84ca9d7366c1b6e8d93b52f8c74324ebc12a2de5fdae864ceb9e3effd7a9aeab',
  // Re-pinned for S75 (Classic is meant to change: the list is read and shown, and Refresh
  // offered, only for a member the side menu offers Bundles to). Before S75 the projection was
  // edbf916d...8aff, the pin it had.
  // Re-pinned again for S75 (Classic is meant to change: not synced yet for this member syncs
  // with a spinner, then says the phone has not finished syncing, and Refresh and the pull sync
  // again; saved access that could not be read is said and Refresh reads it again). Before this
  // the pin was db3b960f...7979.
  // Re-pinned again for S75 last round (Classic is meant to change: the kits are kept with the
  // account and workspace they were read for, a read for another is dropped, and only this
  // account's kits in this workspace are drawn). Before this the pin was 3baa922e...68bd.
  // Re-pinned by fix/n112-n119-phone-text-sizes (N114: at the accessibility text sizes Back and Refresh share a wrapping row with the title under it; Classic is meant to change). Before this the pin was 742f56ff...2bbd.
  'app/bundles/index.tsx': '064925827f82b098f2f971e969efc35755af96337f1012386cff5f4742e073e0',
  'app/exceptions/[id].tsx': '7562d38c59ec2f655fabac8cf198bfabb9b367a436b0720a80c5916d62b0fa11',
  // Re-pinned with the owner's yes for B58 (Classic is meant to change: the list shows the group
  // that was just made). Before this the pin was a3ad2b67...9832.
  // Re-pinned by n105-select-bar-ax5 (N105: Classic is meant to change: at the accessibility sizes the heading scrolls with the records so the Group name field can be reached). Before this the pin was fd24adbc...47b9.
  'app/group-selected.tsx': '6da0d731539653acef3399244ab96053466d1db4ffcb52487f071a8a411b6a41',
  'app/location/[id].tsx': '9d56b6be06f47593d91058575d22894a50a7f6a43e7147e684ac3ad67409f13a',
  // Re-pinned for the maintenance photos link (Classic is meant to change, behaviour and words: Open
  // in Outlook, Open in Default Email App and Copy Email Details ask for the request's photos link
  // first, and the Photo share link button and notices say Get, Create or Replace). Before this the
  // pin was e6e53b7e...fc47. Re-pinned again (was 1ea00547...36ce): a draft carries only the
  // server's photos-link answer, the address is checked, and a switched-off notice replaces the button.
  // Re-pinned again (was 2190a63f...c5bd): a manager's Revoke button (also while links are off), and the
  // card's own link kept apart from the draft answer.
  // Re-pinned again (was 33c46728...f3b6, with the owner's yes for this file only): the request and
  // resolution-proof photo thumbnails come from MaintenancePhotoGrid and a tap opens the photo larger.
  // Re-pinned with the owner's yes for B110 (Classic is meant to change: a maintenance request says
  // when photos could not be loaded, "1 photo could not be loaded." / "N photos could not be loaded.",
  // above its photos; the photos that did load still show). Before this the pin was 55116cd5...3bdd.
  'app/maintenance/[id].tsx': 'c8e4a96022d391354b2e82786c4dffc115713e38e53d853c21e220b409dcd696',
  // Re-pinned for the required fields (Classic is meant to change: the category, building, room, department and
  // contact phone labels carry a required mark, the site's too when the organization has sites, and the form
  // gains an optional photos section before saving). Owner approved re-pinning this one file. Before this the
  // pin was e98d670b...5f67. Re-pinned again (was 67f03725...3e8): a failed save or photo says the
  // connection sentence instead of the network layer's text (owner's yes covers this file).
  // Re-pinned with the owner's yes for B86 (Classic is meant to change: the list is read in full).
  // Before this the pin was ed0998f4...778d.
  'app/maintenance/new.tsx': '01deb2157da9b043e0ccf3027c5a97ec2be6de8a6b5e6f1948e1e530ba7ec102',
  // Re-pinned for the PO number (Classic is meant to change: the approve sheet has a PO number
  // box with a focus edge, and the heading shows the typed number first). Before this the pin was
  // da091d81...db5d. Re-pinned again for the shared PO number check (a document number that
  // fails it is shown as unread, with a note) and an empty box meaning generate.
  // Re-pinned for B57 (Classic is meant to change: the date follows the organization's time zone).
  // Before B57 the projection was bef95c29...9d7, the pin it had.
  // Re-pinned with the owner's yes for B86 (Classic is meant to change: the list is read in full).
  // Before this the pin was 68c8b229...f562.
  'app/po-import/[id].tsx': '7ba6fccbd40432d013c8aacc3686492fae81de70ee593485992c25131a7fd034',
  // Re-pinned for B124 (Classic is meant to change: its web link is built by webLink from the
  // configured host; a production build opens the same address). Before B124 the projection was
  // a69061a2...b10c, the pin it had.
  'app/rentals/[id].tsx': '09b2e836f2ff72d824836e5a13fb152b5c2aea671c82be8768b59046bc6e33de',
  'app/rentals/new.tsx': 'e2dca591e7f9432b719cb9b3108d2fde791a675544faa9965addafe3c3056f65',
  'app/reports/book-order-totals/[itemId].tsx':
    'a8aadefce0a01a268c630eed737ba80d36164f256e1fb25175659f99fff7021d',
  // Re-pinned for the list at a live text-size change (Classic is meant to change: after the text
  // size changes while the screen is open, its title, search line, summary, empty states, rows and
  // pager are laid out again at the new size instead of keeping the old size and clipping; the list
  // keeps its place). Before this the pin was 26885e24...5257.
  'app/reports/book-order-totals/index.tsx':
    '6448c1fcc2f54ba12af504dc0f6cc0e4b67c4079518a0184eca510260f6c82ff',
  'app/returns/[id].tsx': '92e9db95b722388ef09f399cd2e85ca79ce850905d81b076fbc699143e4c0a3a',
  // Re-pinned with the owner's yes for B35 (Classic is meant to change: Schedule times follow the
  // organization's time zone; New event reads the typed day and time in it, saves them as that
  // zone's clock, and shows the start and end in it, and until the zone is read the phone's own
  // clock is used as before). Before this the pin was 835390cf...4058.
  // Re-pinned with the owner's yes for S114 (Classic is meant to change: Schedule events and serial
  // changes are saved through the server). Before this the pin was c36c83b3...fb57.
  // Re-pinned with the owner's yes of 2026-12-08 (Classic is meant to change: an unknown result has
  // its own title and is remembered until it is confirmed). Before this the pin was
  // 499ffa16...af91.
  'app/schedule/new.tsx': 'e42f0bac4454e9b7c0431162e49e0428a0e34ab990377dd21dc8f5bfcfdc214c',
  // Re-pinned by n105-select-bar-ax5 (N105: Classic is meant to change: at the accessibility sizes the heading scrolls with the records so the records and the choices can be reached). Before this the pin was ebec938e...d16e.
  'app/ungroup-selected.tsx': 'ab61d7dfa4f9799644fad76047690135de8d0a15978273b14579df7e3dbec819',
  'src/components/book-order-charter-sheet.tsx':
    '2b80357d987c5079ee2b3bd616ea59ada33b62c8288fa389364bfaa1d02ffeae',
  'src/components/book-order-dates-sheet.tsx':
    'd9e062eaf4d3ef5a02bb07ece9b198442e49ccacfbc826a259c6f0553df72511',
  'src/components/book-order-export-sheet.tsx':
    '960312aa5df81a417ce8ad2bd712e98a1fab8a6ece08a0cbaa6ddea96dfb6b63',
  'src/components/book-order-filters-sheet.tsx':
    'aa4cd670daebe13e14d7d96da4ea8b81d54912ad536bf93401dba68b9e40f1bb',
  'src/components/book-order-sheet-parts.tsx':
    'b6d2df1287549fc24fb6e6d4fb96db5e9ee7faf8a0cd42cc40a4223e79da9fbd',
  'src/components/exception-evidence-section.tsx':
    'fad393616ee434964bd68e49d49de87b95a9026ba48f9309d098d6ebf9a9d72f',
  'src/components/exception-evidence-sheets.tsx':
    'e9a6c4972a61660387bbafd72ac1fa42ebe66805f15dcd1d5d628adf62b4f016',
  'src/components/exception-note-sheet.tsx':
    '795e9cb2b8d3d5ab74ae4b8cf9221a5483b3d130f28861834406a3742eaf767d',
  // Re-pinned for N75 (Classic is meant to change: the recount sheet's Counter help says the assignee
  // is notified unless they turned off cycle count notifications; one sentence; owner's delegation
  // 2026-12-08). Before this the pin was f924ad9a...7b41.
  'src/components/exception-recount-sheet.tsx':
    '39021538ce88b586e1a86183953e6d2a23bdbcdd4cdc132516e67e3fb74d09a5',
  'src/components/release-replacement-sheet.tsx':
    '3362738fd397318103cbc206abd417a888f9505b3bfbfbf31aa7838dd83a1569',
  // Re-pinned for B21 with the owner's yes 2026-12-08 (Classic is meant to change: a replacement
  // action's reason box shows "Kept on the return. The requester is never shown it." as its help and
  // hint, Deny reads its help as the hint, the review's reason boxes keep their name above them and
  // read it once, and Release with no live replacement closes the sheet and reloads the return).
  // Before this the pin was 56f1685c...f0a4.
  'src/components/return-action-sheet.tsx':
    '16eeca21b7fecc5bc1fe120f9820b19d29afbdfb775489f50d2ade0efd9dbb4f',
  // Re-pinned for F14 (Classic is meant to change: the RETURN REQUEST section
  // and Report a problem above History). Before F14 the projection was
  // f8b2d3c8…b3932e, the pin it had.
  // Re-pinned for B21 with the owner's yes 2026-12-08 (Classic is meant to change: each earlier
  // replacement is a link that opens its order, under "Earlier replacements:").
  // Before this the pin was 8e20550b...c908.
  'src/components/return-workbench-view.tsx':
    '3595eb16fc99559446bdc1b6d8d476bf41919422abb320aba23893ea4c9a90ee',
  // Re-pinned with the owner's yes for B86 (Classic is meant to change: the list is read in full).
  // Before this the pin was 3c31c776...a9d6.
  // Re-pinned by fix/n112-n119-phone-text-sizes (N112: at the accessibility text sizes the count sits under the name; Classic is meant to change). Before this the pin was 779977b0...5568.
  'src/screens/categories.tsx': 'bcd4241f6bb440e4789a0debc2863641eb4b067030e528656663cc7fdd0a1f08',
  // Re-pinned by fix/n116-n118-phone (N118: Classic is meant to change: each location row names its warehouse under the name, so the Staging and Unplaced rows of two warehouses can be told apart). Before this the pin was 1555608e...1389.
  // Re-pinned by fix/n112-n119-phone-text-sizes (N112: at the accessibility text sizes the type chip sits under the name; Classic is meant to change). Before this the pin was c0128f18...6616.
  'src/screens/locations.tsx': 'b789bb6d7287000daa390b931409127d440671273f44b15cefb13cf761c9794a',
  // Re-pinned for B55 (Classic is meant to change: the list says when it shows only the first rows).
  // Before this the pin was 432d5df0...4a52.
  // Re-pinned for B61 part 2 (Classic is meant to change: at the accessibility text sizes a
  // Movements row puts the change and the day under its words instead of in a column beside them, so
  // words no longer break mid-word; no new words; owner's yes 2026-12-08). Before this the pin was
  // 5c874326...9b6b.
  'src/screens/movements.tsx': '79036df9467dc6dcd2363bb1dce94aa089ff4fa861bc853e8e7fe3b20ad7f499',
  // Re-pinned with the owner's yes for B55 (Classic is meant to change: the list says when it shows only the first rows). Before this the pin was
  // 109f59e6...3d4e.
  'src/screens/po-imports.tsx': '62c2fcaad133d6bee3d6ae771f368add3120f20255eb1565882de3693f7236ff',
  // Re-pinned for B35 (Classic is meant to change: Purchase orders has an Overdue view and dates
  // follow the organization's time zone). Before this the pin was 4430bcc0...05c6.
  // Re-pinned with the owner's yes for B55 and B35 (Classic is meant to change: the list says when it shows only the first rows, and the Overdue view says when it is
  // empty). Before this the pin was cb35e02f...87b7.
  // Re-pinned for N17 (Classic is meant to change: a cut Overdue view reads "At least 100 overdue", not "100 overdue", beside "Showing the first 100 purchase orders."; owner's delegation 2026-12-08). Before this the pin was 0dd9c577...a656.
  'src/screens/purchase-orders.tsx':
    'bf087e86ce71d04a7add92334a0c8290c32bbeee30885597e71aa2483e1ff856',
  // Re-pinned for B24 (Classic is meant to change: a Rentals list cut at its 100 rows says "Showing the 100 most recent rentals."; owner's delegation 2026-12-08). Before this the pin was a9b4f8ac...0559.
  'src/screens/rentals.tsx': 'db5b350c0c8e7573997286c36b7c8572870a006de96ae04cdb6c1e246a2d8ae3',
  // Re-pinned for B124 (Classic is meant to change: its web link is built by webLink from the
  // configured host; a production build opens the same address). Before B124 the projection was
  // d0f88aac...3074, the pin it had.
  // Re-pinned with the owner's yes for B70 (Classic is meant to change: the four figures sit in
  // StatGrid's rows of two flex: 1 cells instead of one wrapping row of 48% columns, so on an iPad
  // they stay two to a row after landscape and back). Before this the pin was 4f2902e3...e625.
  'src/screens/reports.tsx': '34437dbf49e8c4acba1eb2624c51038cd7491f2a15ecb56f7a699a70eac042da',
  // Re-pinned with the owner's yes for B86 (Classic is meant to change: the list is read in full).
  // Before this the pin was eb440f48...6ad6.
  'src/screens/suppliers.tsx': '5c1f1cb82aa682f7035b32511326079a9f64b4c4f2d7d6232ceeefcd686d8134',
  // ---- end native-ops lane ----
  // Stage 4, native-admin lane (admin, AI, notifications, settings, support,
  // team, Zendesk): each pinned to its file at b64bd37cc.
  // Re-pinned for B124 (Classic is meant to change: only rows read for the workspace on screen
  // are drawn, and an older read that lands last is dropped). Before B124 the projection was
  // 983e3696...b18f, the pin it had.
  // Re-pinned for the Admin screens following the permission (Classic is meant to change: the screen
  // opens for a member the side menu offers Audit log to (Activity logs), from what this account
  // saved, never by role and never before it is known; anyone else sees the restricted screen, whose
  // words name no role; not synced yet or unreadable access is said under the screen's title, with a
  // pull to try again; the owner said yes on 2026-12-03). Before this the pin was be422783...fbdd.
  // Re-pinned again for the simulator walk of the Admin screens (Classic is meant to change: the
  // restricted screen keeps the screen's own title, and asks someone who manages roles to grant
  // audit log access; the owner said yes on 2026-12-03). Before this the pin was 00935a0d...fe97.
  // Re-pinned again for centring the access states' headings (Classic is meant to change: its
  // restricted and not synced states pass centerStateHeadings, so a heading that wraps at a large
  // text size is centred like the glyph and words under it; its own list state does not; the owner
  // said yes on 2026-12-03, for this screen and for data-list-screen.tsx). Before this the pin was
  // 23976dcf...f0df.
  // Re-pinned for B55 (Classic is meant to change: the list says when it shows only the first rows).
  // Before this the pin was f9ab5542...34d3.
  'app/(drawer)/admin/audit.tsx':
    '71054ca54c9b6616aa4d7a88cc4552fb07d2bdb575fd4f84f0d9cd3addddac28',
  // Re-pinned for B124 (Classic is meant to change: only rows read for the workspace on screen
  // are drawn, and an older read that lands last is dropped). Before B124 the projection was
  // 38b01604...23a0, the pin it had.
  // Re-pinned for the Admin screens following the permission (Classic is meant to change: the screen
  // opens for a member who holds organization:update, the permission the web's Admin pages check,
  // from what this account saved, never by role; anyone else sees the restricted screen, whose words
  // name no role; access not known yet shows the spinner, and not synced yet or unreadable access is
  // said under the screen's title, with a pull to try again; the owner said yes on 2026-12-03).
  // Before this the pin was 666cfd3b...a09d.
  // Re-pinned again for the simulator walk of the Admin screens (Classic is meant to change: the
  // restricted screen keeps the screen's own title, under the heading No access. and words that name
  // the screen and no role, and not synced yet says to pull down to try again; the owner said yes on
  // 2026-12-03). Before this the pin was e8c7c404...b421.
  // Re-pinned again for centring the access states' headings (Classic is meant to change: its
  // restricted and not synced states pass centerStateHeadings, so a heading that wraps at a large
  // text size is centred like the glyph and words under it; its own list state does not; the owner
  // said yes on 2026-12-03, for this screen and for data-list-screen.tsx). Before this the pin was
  // 7fa9a3cf...de4f.
  // Re-pinned for B55 (Classic is meant to change: the list says when it shows only the first rows).
  // Before this the pin was 85f65459...395e.
  'app/(drawer)/admin/bins.tsx': 'ec346207cf23bacc4099258290b3548bb4cc02e354fd2de348bd61c4c19fb5cb',
  // Re-pinned for B124 (Classic is meant to change: only rows read for the workspace on screen
  // are drawn, and an older read that lands last is dropped). Before B124 the projection was
  // d71f8843...5524, the pin it had.
  // Re-pinned for the Admin screens following the permission (Classic is meant to change: the screen
  // opens for a member who holds organization:update, the permission the web's Admin pages check,
  // from what this account saved, never by role; anyone else sees the restricted screen, whose words
  // name no role; access not known yet shows the spinner, and not synced yet or unreadable access is
  // said under the screen's title, with a pull to try again; the owner said yes on 2026-12-03).
  // Before this the pin was 16b606d1...2fb3.
  // Re-pinned again for the simulator walk of the Admin screens (Classic is meant to change: the
  // restricted screen keeps the screen's own title, under the heading No access. and words that name
  // the screen and no role, and not synced yet says to pull down to try again; the owner said yes on
  // 2026-12-03). Before this the pin was cde44d18...5ef3.
  // Re-pinned again for centring the access states' headings (Classic is meant to change: its
  // restricted and not synced states pass centerStateHeadings, so a heading that wraps at a large
  // text size is centred like the glyph and words under it; its own list state does not; the owner
  // said yes on 2026-12-03, for this screen and for data-list-screen.tsx). Before this the pin was
  // d4e86e38...f8d4.
  // Re-pinned with the owner's yes for B86 (Classic is meant to change: the list is read in full).
  // Before this the pin was 9cc95174...6af7.
  'app/(drawer)/admin/charters.tsx':
    'e6edb96de11e61de95de6720fa88d8aa2b5eb643703adbce4251ee2042280d06',
  // Re-pinned for the Admin screens following the permission (Classic is meant to change: the screen
  // opens for a member who holds organization:update, the permission the web's Admin pages check,
  // from what this account saved, never by role; anyone else sees the restricted screen, whose words
  // name no role; access not known yet shows the spinner, and not synced yet or unreadable access is
  // said under the screen's title, with a pull to try again; it lists only the links the side menu
  // would open for the member, so Audit log and Count history follow their own permission and
  // module; the owner said yes on 2026-12-03). Before this the pin was 812d807e...31cd.
  // Re-pinned again for the simulator walk of the Admin screens (Classic is meant to change: the
  // restricted screen keeps the screen's own title, under the heading No access. and words that name
  // the screen and no role, and not synced yet says to pull down to try again; the owner said yes on
  // 2026-12-03). Before this the pin was bc346ea1...8093.
  // Re-pinned again for centring the access states' headings (Classic is meant to change: its
  // restricted and not synced states pass centerStateHeadings, so a heading that wraps at a large
  // text size is centred like the glyph and words under it; its own list state does not; the owner
  // said yes on 2026-12-03, for this screen and for data-list-screen.tsx). Before this the pin was
  // 10d37fd8...44b0.
  'app/(drawer)/admin/index.tsx':
    'ca2fcf16768b6212bd75ddc297ce82b993de03bc25a172cd2bc412ea3d1781a0',
  // Re-pinned for B124 (Classic is meant to change: only rows read for the workspace on screen
  // are drawn, and an older read that lands last is dropped). Before B124 the projection was
  // 8ee431a8...f564, the pin it had.
  // Re-pinned for the Admin screens following the permission (Classic is meant to change: the screen
  // opens for a member who holds organization:update, the permission the web's Admin pages check,
  // from what this account saved, never by role; anyone else sees the restricted screen, whose words
  // name no role; access not known yet shows the spinner, and not synced yet or unreadable access is
  // said under the screen's title, with a pull to try again; the owner said yes on 2026-12-03).
  // Before this the pin was bf5a6089...3efd.
  // Re-pinned again for the simulator walk of the Admin screens (Classic is meant to change: the
  // restricted screen keeps the screen's own title, under the heading No access. and words that name
  // the screen and no role, and not synced yet says to pull down to try again; the owner said yes on
  // 2026-12-03). Before this the pin was 2cb8683b...d8bf.
  // Re-pinned again for centring the access states' headings (Classic is meant to change: its
  // restricted and not synced states pass centerStateHeadings, so a heading that wraps at a large
  // text size is centred like the glyph and words under it; its own list state does not; the owner
  // said yes on 2026-12-03, for this screen and for data-list-screen.tsx). Before this the pin was
  // c0efbac9...7b6f.
  // Re-pinned for B55 (Classic is meant to change: the list says when it shows only the first rows).
  // Before this the pin was c024b426...9903.
  'app/(drawer)/admin/uom-conversions.tsx':
    'b5f4e02de94194f7448f6f396c5be10ea47bd5c9435d01b4718f59affab8ee4c',
  // Re-pinned for B124 (Classic is meant to change: only members read for the workspace on screen
  // are drawn, an older read that lands last is dropped, and a role sheet opened in another
  // workspace closes). Before B124 the projection was fa67ffef...f540, the pin it had.
  // Re-pinned again for S75 last round (Classic is meant to change: the rows and the open role
  // sheet are kept with the account as well as the workspace, drawn only for both, and read again
  // when the account changes; a role change answered after either changed says nothing). Before
  // this the pin was 9040e208...3854.
  // Re-pinned for the Admin screens following the permission (Classic is meant to change: the screen
  // opens for a member who holds organization:update, the permission the web's Admin pages check,
  // from what this account saved, never by role; anyone else sees the restricted screen, whose words
  // name no role; access not known yet shows the spinner, and not synced yet or unreadable access is
  // said under the screen's title, with a pull to try again; the role editor still follows
  // canChangeMemberRoles; the owner said yes on 2026-12-03). Before this the pin was
  // fa0aca05...d57d.
  // Re-pinned again for the simulator walk of the Admin screens (Classic is meant to change: the
  // restricted screen keeps the screen's own title, under the heading No access. and words that name
  // the screen and no role, and not synced yet says to pull down to try again; the owner said yes on
  // 2026-12-03). Before this the pin was 58f76b9d...131f.
  // Re-pinned again for centring the access states' headings (Classic is meant to change: its
  // restricted and not synced states pass centerStateHeadings, so a heading that wraps at a large
  // text size is centred like the glyph and words under it; its own list state does not; the owner
  // said yes on 2026-12-03, for this screen and for data-list-screen.tsx). Before this the pin was
  // 00d2d00f...5698.
  // Re-pinned with the owner's yes of 2026-12-05 for Settings > Team (Classic is meant to change:
  // Team asks before a role change and saves through the server). Before this the pin was
  // c33aa8c4...04c5.
  // Re-pinned with the owner's yes of 2026-12-08 (decision B2b; Classic is meant to change: an unknown result and a list that is too long have their own titles). Before this the pin was
  // c98b3f16...29f6.
  // Re-pinned by fix/n112-n119-phone-text-sizes (N112: at the accessibility text sizes the role pills sit under the email; Classic is meant to change). Before this the pin was fea25656...65c3.
  'app/(drawer)/admin/users.tsx':
    'ec85463effb8ad6a7ddcfe5f50a08e0d3a0ac0109dbb53d8bff21dbd4ba49968',
  // Re-pinned for B124 (Classic is meant to change: only rows read for the workspace on screen
  // are drawn, and an older read that lands last is dropped). Before B124 the projection was
  // e2c340ce...a6b3, the pin it had.
  // Re-pinned for the Admin screens following the permission (Classic is meant to change: the screen
  // opens for a member who holds organization:update, the permission the web's Admin pages check,
  // from what this account saved, never by role; anyone else sees the restricted screen, whose words
  // name no role; access not known yet shows the spinner, and not synced yet or unreadable access is
  // said under the screen's title, with a pull to try again; the owner said yes on 2026-12-03).
  // Before this the pin was 1d1d075b...175a.
  // Re-pinned again for the simulator walk of the Admin screens (Classic is meant to change: the
  // restricted screen keeps the screen's own title, under the heading No access. and words that name
  // the screen and no role, and not synced yet says to pull down to try again; the owner said yes on
  // 2026-12-03). Before this the pin was 317205e1...3a48.
  // Re-pinned again for centring the access states' headings (Classic is meant to change: its
  // restricted and not synced states pass centerStateHeadings, so a heading that wraps at a large
  // text size is centred like the glyph and words under it; its own list state does not; the owner
  // said yes on 2026-12-03, for this screen and for data-list-screen.tsx). Before this the pin was
  // 5f70475d...97ea.
  // Re-pinned with the owner's yes for B55 (Classic is meant to change: the list says when it shows only the first rows). Before this the pin was d605027a...acf7.
  // Re-pinned by fix/n112-n119-phone-text-sizes (N112: at the accessibility text sizes the match chip sits under the lines and the code, arrow and SKU row wraps, only at the accessibility text sizes; Classic is meant to change). Before this the pin was d7ff8b28...10f3.
  'app/(drawer)/admin/vendor-mappings.tsx':
    '1bf20e0eb4d3f9cd099f378983e891c857950b29c26901be384718cfec7778cd',
  // Re-pinned for B124 (Classic is meant to change: only rows read for the workspace on screen
  // are drawn, and an older read that lands last is dropped). Before B124 the projection was
  // 4fa3b12d...8a08, the pin it had.
  // Re-pinned for the Admin screens following the permission (Classic is meant to change: the screen
  // opens for a member who holds organization:update, the permission the web's Admin pages check,
  // from what this account saved, never by role; anyone else sees the restricted screen, whose words
  // name no role; access not known yet shows the spinner, and not synced yet or unreadable access is
  // said under the screen's title, with a pull to try again; the owner said yes on 2026-12-03).
  // Before this the pin was f126190b...999e.
  // Re-pinned again for the simulator walk of the Admin screens (Classic is meant to change: the
  // restricted screen keeps the screen's own title, under the heading No access. and words that name
  // the screen and no role, and not synced yet says to pull down to try again; the owner said yes on
  // 2026-12-03). Before this the pin was 91f2104f...78c9.
  // Re-pinned again for centring the access states' headings (Classic is meant to change: its
  // restricted and not synced states pass centerStateHeadings, so a heading that wraps at a large
  // text size is centred like the glyph and words under it; its own list state does not; the owner
  // said yes on 2026-12-03, for this screen and for data-list-screen.tsx). Before this the pin was
  // 00128b43...2d21.
  // Re-pinned with the owner's yes for B86 (Classic is meant to change: the list is read in full).
  // Before this the pin was 08261f44...4f24.
  'app/(drawer)/admin/warehouses.tsx':
    'fd9d5a4a60c438c4e00989e179ff5abcd20a4a197b26b5c947c35491305e98df',
  'app/(drawer)/ai.tsx': '1e1f6b6e86817bb952cd00ddaf5cd0eb32273ef8053b99fd32f15fd79e914371',
  // Re-pinned for B55 (Classic is meant to change: the list says when it shows only the first rows).
  // Before this the pin was 9d359357...439c.
  'app/(drawer)/notifications.tsx':
    'b694df8a171e32a690589b5baa54d67eba29a1f824e9751bca73cc2ddb2ce7d0',
  // Re-pinned for B124 (Classic is meant to change: its five web links are built by webLink from
  // the configured host; a production build opens the same addresses). Before B124 the projection
  // was ff6897c5...9d57, the pin it had.
  // Re-pinned for the Admin screens following the permission (Classic is meant to change: the
  // Integrations row shows with the module on and integrations:manage held, the permission the web's
  // Integrations page checks, from what this account saved, never by role; the owner said yes on
  // 2026-12-03). Before this the pin was 2416d17c...0d97.
  // Re-pinned with the owner's yes on 2026-12-06 (Classic is meant to change: Delete my account
  // opens the delete sheet, which confirms as the website does, with the password or an emailed
  // code and the typed word, or the typed word alone for an account whose session entered its
  // authenticator code; the two alerts and the typed-word prompt that sent the word alone are
  // gone). Before this the pin was fdb50fc4...afed7.
  // Re-pinned with the owner's yes for B158 (Classic is meant to change: Clear offline cache says
  // "Cleared, not yet refreshed" when the fresh copy did not download, instead of saying one was).
  // Before this the pin was ae41dc41...60f4.
  // Re-pinned for N67 review (Classic is meant to change: Security's unlock row reads "Biometric
  // unlock" while the device type is being read, instead of naming Face ID on a Touch ID phone).
  // Before this the pin was 4f6c75f3...e529.
  'app/(drawer)/settings.tsx': '9ad098c3dfc4fdc035b4d1335f97f54c23743417ae9aecc00b69b802eb83d872',
  'app/(drawer)/settings/appearance.tsx':
    '5be7c846e7321ca0bb6176b29f9374888e0ae3cc101f13c40c2b5a1ff94bafd8',
  // Re-pinned for S89 (Classic is meant to change: a pending email change the server calls expired shows as Expired, one that has no request time included). Before this the pin was 0b582f2e...bcc0.
  // Re-pinned for the Email screen at the largest text sizes (Classic is meant to change: the status pill sits under the address at the accessibility text sizes). Before this the pin was 5ec6b436...5de3.
  'app/(drawer)/settings/change-email.tsx':
    'a0439999c989fa779da7415119cada8665da9b981f4ee134fec529cc965063e1',
  'app/(drawer)/settings/customize-tabs.tsx':
    'a9c807b6b4c6ac952e4acbc4bb669e7bb5f0dfd915f1a658974af35a303295e3',
  // Re-pinned for the Admin screens following the permission (Classic is meant to change: the screen
  // opens with the module on and integrations:manage held, from what this account saved, never by
  // role; access not known yet shows the spinner, not synced yet or unreadable access is said with
  // Refresh to try again, and the not-available and server-refusal words name no role; the owner
  // said yes on 2026-12-03). Before this the pin was 4e9cfedc...d96f.
  // Re-pinned again for the simulator walk of the Admin screens (Classic is meant to change: not
  // synced yet and unreadable access are said before the module is looked at, so a phone that has
  // not synced is never told the module is off; then the module, then the permission, under No
  // access. with words that name no role; the owner said yes on 2026-12-03). Before this the pin was
  // bc783ca9...b41f.
  // Re-pinned by fix/n112-n119-phone-text-sizes (N115: the No access / not enabled / denied state scrolls; Classic is meant to change). Before this the pin was 18a53788...2dba.
  'app/(drawer)/settings/integrations.tsx':
    '25f7809115161da7bf2017275556d9ee55fe31a39ea37b778a71eb77a89bc055',
  // Re-pinned for the "Not sent" heading (Classic is meant to change: the group of changes that
  // were never applied is headed NOT SENT, as the Settings row and the sync badge count it; the
  // owner said yes to changing this file for this change). The Classic projection and the Liquid
  // Glass branch differ from before only by that heading. Before this the pin was 0cab0f20...139c.
  // Re-pinned for N70 (Classic is meant to change: Unsent work lists only the signed-in person's
  // own changes; changes another account saved on this phone are said in one line, "Changes saved
  // by another account on this phone are waiting for that account.", with no list and no Discard;
  // coordinator's delegated decision 2026-12-09). Before this the pin was 684fca88...cdf6.
  'app/(drawer)/settings/rejected-work.tsx':
    'f3f901ea8a5d8a9d8e3e592d0e242b6c0e30d310f4473eeb00316953e00d75bb',
  'app/(drawer)/support.tsx': '6816e88712a54644b3f57f13d490f1eab9fa587554f645e53b64f3a3ca5a847f',
  // Re-pinned for B124 (Classic is meant to change: only members read for the workspace on screen
  // are drawn, and an older read that lands last is dropped). Before B124 the projection was
  // 5c1cba9c...217d, the pin it had.
  // Re-pinned again for S75 final round (Classic is meant to change: with no workspace known the
  // list says so instead of a spinner that does not end, and a pull asks for the workspace
  // again). Before this the pin was 8011abcd...36cd.
  // Re-pinned again for S75 last round (Classic is meant to change: the rows are kept with the
  // account as well as the workspace they were read for, drawn only for both, and read again when
  // the account changes). Before this the pin was 5914a8f7...3063.
  'app/(drawer)/team.tsx': '1111c87aab4ff743112e6d4b706af57837415808351ab437bd43f270bff90618',
  'app/(drawer)/zendesk.tsx': '53a784e1a2119769e0669f9da86b2c22a782f4455b20aa04a347950dbb6464be',
  // Re-pinned for B83 (Classic is meant to change: the AI chat holds Send during an upload and shows
  // the approved sentences; owner's yes 2026-12-05, OWNER-DECISIONS Group 2 row "AI chat | B83").
  // Before this the pin was 112e04c2...e1be.
  // Re-pinned with the owner's yes of 2026-12-08 (decision B4; Classic is meant to change: an unknown result and a list that is too long have their own titles). Before this the pin was
  // da65159a...2db0.
  // Re-pinned for F5-4 (Classic is meant to change: the Paperclip also offers Choose a PDF, a PDF of a book list goes
  // to the same ISBN reader under the 10 MB limit, and its failures name the file; owner's yes to the features
  // decisions 2026-12-09). Before this the pin was 74db2c86...8772.
  'app/ai/chat.tsx': '9ef3e28c871346ecec2a69eb2ac687d21427a063a036b0d73a55ed1a2e59b60f',
  // S153: the support view reads the workspace's own account from the server, shows a failed read as the load error, and refuses plain http
  // (the look is unchanged). Before this the pin was 1d00e40d...a4e4.
  'app/zendesk/web.tsx': 'f7c251c26e3980b081740ec4c59db9ab1fcb9414dcd028fc8c1f04df9a7e76a0',
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

const rel = (f: string) => path.relative(MOBILE_ROOT, f).split(path.sep).join('/');
const code = (f: string) =>
  readFileSync(f, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

const SOURCES = [...walk(path.join(MOBILE_ROOT, 'app')), ...walk(path.join(MOBILE_ROOT, 'src'))]
  .filter((f) => !f.includes(`${path.sep}__fixtures__${path.sep}`))
  .map(rel);

describe('Classic projection pins', () => {
  it('every file that draws a Liquid Glass difference is pinned (none escapes the proof)', () => {
    const drawers = SOURCES.filter((f) => /\buseGlass\(\)/.test(code(path.join(MOBILE_ROOT, f))))
      .filter((f) => f !== 'src/components/ui/glass/use-glass.ts')
      // The glass primitives draw only glass; Classic never renders them.
      .filter((f) => !f.startsWith('src/components/ui/glass/'))
      .sort();
    expect(drawers).toEqual(Object.keys(CLASSIC_PINS).sort());
  });

  it('the look is read one way only: const lg = useGlass()', () => {
    for (const f of Object.keys(CLASSIC_PINS)) {
      const src = code(path.join(MOBILE_ROOT, f));
      const calls = src.match(/\buseGlass\(\)/g) ?? [];
      const bound = src.match(/\bconst lg = useGlass\(\);/g) ?? [];
      expect(bound.length, f).toBe(calls.length);
      expect(calls.length, f).toBeGreaterThan(0);
    }
  });

  for (const [file, pinned] of Object.entries(CLASSIC_PINS)) {
    it(`${file}: Classic is the code it was before Liquid Glass`, () => {
      const src = readFileSync(path.join(MOBILE_ROOT, file), 'utf8');
      expect(projectionLeaks(src, file)).toEqual([]);
      expect(classicHash(src, file)).toBe(pinned);
    });
  }
});
