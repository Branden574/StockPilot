/**
 * Lists that stop at a limit say so (B55). Each line shows only when the list
 * really holds more than it shows, never for a list that merely fills its
 * limit.
 */

/** The most rows an admin list reads in one go: the Data API answers at most
 *  this many rows to one read, so the lists below ask for exactly that many
 *  and count the rest. */
export const ADMIN_LIST_LIMIT = 1000;

/** Admin > Units of measure. */
export const UOM_LIST_LIMIT_COPY = 'Showing the first 1,000 units of measure.';

/** Admin > Vendor mappings. */
export const VENDOR_MAPPINGS_LIST_LIMIT_COPY = 'Showing the first 1,000 vendor mappings.';

/** Admin > Racks. */
export const RACKS_LIST_LIMIT_COPY = 'Showing the first 1,000 racks.';

/** The most customers the Accounts page reads, newest first. */
export const CUSTOMERS_LIST_LIMIT = 500;

/** The most price lists the Accounts page reads, by name. */
export const PRICE_LISTS_LIST_LIMIT = 200;

/** Accounts, when more customers exist than the page reads. */
export const CUSTOMERS_LIST_LIMIT_COPY = 'Showing the 500 newest customers.';

/** Accounts, when more price lists exist than the page reads. */
export const PRICE_LISTS_LIST_LIMIT_COPY = 'Showing the first 200 price lists by name.';

/** The most ungrouped items one pass of Suggested families can read. */
export const FAMILY_SCAN_LIMIT = 1000;

/** Review product families, when more ungrouped items exist than one pass reads. */
export const FAMILY_SCAN_LIMIT_COPY =
  'These suggestions were worked out from the first 1,000 ungrouped items by name only. Families among the other items are not suggested here.';

/** The most events the team calendar reads for one month's grid. */
export const CALENDAR_EVENTS_LIMIT = 500;

/** The team calendar, when the month's grid holds more events than it reads. */
export const CALENDAR_EVENTS_LIMIT_COPY =
  'This month has more than 500 events. Only the first 500 are shown.';

/**
 * An item picker's empty-box list, when it holds the first rows of more
 * (docket F11 piece 1). Null when the list is every item the picker offers.
 */
export function itemPickerCutCopy(shown: number, total: number): string | null {
  if (!(total > shown) || shown <= 0) return null;
  return `Showing the first ${shown.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} items. Type 2 or more characters to search all of them.`;
}

/**
 * A parent's rows (an account's catalog, a price list's prices) when the page
 * shows the first rows of more (docket F11 piece 2). `total` is the count the
 * database holds; null when every entry is shown.
 */
export function entriesCutCopy(shown: number, total: number): string | null {
  if (!(total > shown) || shown <= 0) return null;
  return `Showing the first ${shown.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} entries.`;
}

/**
 * The public order page, when its link holds more items than the page shows
 * (the page shows the first 500 by name). `total` is every item the link
 * offers in the warehouse; null when the page shows them all.
 */
export function publicCatalogCutCopy(total: number): string | null {
  const shown = 500;
  if (!(total > shown)) return null;
  return `Showing the first ${shown.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} items.`;
}
