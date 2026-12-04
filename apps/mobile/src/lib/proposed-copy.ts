/**
 * EVERY NEW SENTENCE OF THE PHONE FOLLOW-UP (2026-12), IN ONE FILE.
 *
 * Proposed wording, not yet approved by the owner: kept here so a change of
 * wording is one edit in one place. The screens and lib/pick-racks.ts read
 * these constants and never spell the words themselves
 * (proposed-copy.test.ts holds them to that).
 *
 * Dependency-free on purpose: most tests mock ./api and the screens' native
 * modules, and these words must stay importable under every mock.
 */

// ── No workspace (Home, Inventory, the Books tab) ────────────────────────────

/**
 * Said instead of an empty or failed list when the signed-in member's own
 * membership answer, read this run with the account found live, lists no
 * workspace (lib/set-up-inputs.ts accountInNoWorkspace). Never for a read
 * that failed: that keeps "Could not load your workspace..." (NO_WORKSPACE_LINE).
 */
export const NOT_IN_WORKSPACE_COPY =
  "You're not in a workspace right now. Ask an admin to add you, then pull down to refresh.";

// ── Rack choice on the phone's pick screen ───────────────────────────────────

/**
 * The phone's second half for a refused rack, in place of the web's "Reload
 * the page ...": the phone reads the racks again itself, so there is no page
 * to reload. Used only after a server refusal whose re-read of the racks
 * answered and was still the newest; never in the phone's own check before
 * sending (no read happens there).
 */
const RACKS_SHOWN_FRESH = 'The racks shown are up to date; choose again.';

/** pick_rack_not_found, first half (the web's own words). */
export const PICK_RACK_NOT_FOUND_FIRST = 'A rack you chose no longer exists.';
/** pick_rack_not_holding, first half (the web's own words). */
export const PICK_RACK_NOT_HOLDING_FIRST = 'A rack you chose no longer holds this item.';
/** pick_rack_short with no numbers, first half (the web's own words). */
export const PICK_RACK_SHORT_FIRST = 'A rack you chose holds less than the quantity you chose from it.';
/** pick_rack_short with its numbers, first half (the web's own words). */
export function pickRackShortFirst(holds: string, chosen: string): string {
  return `A rack you chose holds ${holds}, less than the ${chosen} you chose from it.`;
}

/** pick_rack_not_found on the phone. */
export const PICK_RACK_NOT_FOUND_PHONE_COPY = `${PICK_RACK_NOT_FOUND_FIRST} ${RACKS_SHOWN_FRESH}`;
/** pick_rack_not_holding on the phone. */
export const PICK_RACK_NOT_HOLDING_PHONE_COPY = `${PICK_RACK_NOT_HOLDING_FIRST} ${RACKS_SHOWN_FRESH}`;
/** pick_rack_short on the phone, with no numbers. */
export const PICK_RACK_SHORT_PHONE_COPY = `${PICK_RACK_SHORT_FIRST} ${RACKS_SHOWN_FRESH}`;
/** pick_rack_short on the phone, with its numbers. */
export function pickRackShortPhoneSentence(holds: string, chosen: string): string {
  return `${pickRackShortFirst(holds, chosen)} ${RACKS_SHOWN_FRESH}`;
}

/**
 * pick_racks_invalid, pick_racks_duplicate_line and
 * pick_racks_line_not_on_order on the phone (the web says "Reload the page
 * and choose them again.").
 */
export const PICK_RACK_CHOICES_UNREADABLE_PHONE_COPY =
  'The rack choices could not be read. Choose them again.';

/**
 * Over the pick when a read of the racks failed AFTER a good one, and a rack
 * choice that will be sent was kept: in place of core's "...taken from its
 * racks in the usual order", which is not what happens to a kept choice.
 */
export const PICK_RACKS_REFRESH_FAILED_KEPT_COPY =
  "The racks couldn't be refreshed. Your rack choices are kept and will be checked when you complete picking.";

/** On a line whose choice a new read of the racks dropped (a rack it named is no longer listed). */
export const PICK_RACK_CHOICE_DROPPED_COPY =
  'A rack you chose for this line is no longer listed, so the suggested racks are shown again.';

/** Under the plain rack list of a line whose item is on another line of the order. */
export const PICK_RACK_SAME_ITEM_COPY =
  "This item is on more than one line of this order, so its racks can't be chosen here. Each of its lines is taken in the usual order, which can include places not listed here.";
