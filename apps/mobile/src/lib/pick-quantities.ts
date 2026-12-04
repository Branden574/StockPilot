/**
 * Pure quantity bookkeeping for the native digital-pick workspace
 * (components/digital-pick.tsx). Kept out of the component so the merge rule —
 * the part that decides whether a picker's typed work survives — is unit-tested
 * without a React Native renderer, exactly like count-picker.ts.
 */

/** The fields of an order line these helpers care about. */
export interface PickLineLike {
  id: string;
  /** order_request_lines.quantity_picked — null until the line is saved. */
  quantity_picked: number | null;
}

/**
 * Rebuild the per-line input map after lines are (re)loaded.
 *
 * `preserveTyped` is the whole point. The workspace holds each line's entered
 * quantity in local state and only persists it on Save or on Complete, so a
 * refresh that re-seeds every line from the server silently destroys work in
 * progress — and because Complete flushes only lines it considers DIRTY, a
 * wiped input then ships that line at zero rather than at what the picker
 * counted. When items are added to the order mid-pick we therefore keep every
 * value the picker has already entered and seed ONLY the lines that are new.
 *
 * A line that has disappeared from the order drops out of the map; its typed
 * value has nowhere to go and keeping it would leak across reloads.
 */
export function mergePickQuantities(
  typed: Readonly<Record<string, string>>,
  lines: readonly PickLineLike[],
  preserveTyped: boolean,
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const line of lines) {
    const persisted = line.quantity_picked != null ? Number(line.quantity_picked) : 0;
    const entered = typed[line.id];
    next[line.id] = preserveTyped && entered !== undefined ? entered : String(persisted);
  }
  return next;
}

/**
 * The last-persisted quantity per line. Always taken from the server: it is the
 * baseline `isDirty` compares the typed value against, so preserving a stale
 * copy of it would mark a saved line dirty (or a dirty line saved).
 */
export function seedSavedQuantities(lines: readonly PickLineLike[]): Record<string, number> {
  const saved: Record<string, number> = {};
  for (const line of lines) {
    saved[line.id] = line.quantity_picked != null ? Number(line.quantity_picked) : 0;
  }
  return saved;
}

/**
 * Whole units from typed text (the number pad has no decimal point): the
 * digits before any decimal point, so a pasted "2.5" is 2, never 25; anything
 * else that is not a digit is dropped. Empty is 0. The rack quantities of a
 * split read their text this way (lib/pick-racks.ts parseRackQuantity).
 */
export function wholeUnitsFromText(text: string): number {
  const whole = text.trim().split(/[.,]/)[0] ?? '';
  return Math.floor(Number(whole.replace(/[^0-9]/g, '')) || 0);
}

/** A well-formed quantity with or without parts: "30", "2.5". */
const PLAIN_QUANTITY = /^\d+(?:\.\d+)?$/;

/**
 * A line's picked quantity from its field's text, held to 0..requested (the
 * digital pick's clampFor).
 *
 * The field is seeded with the saved quantity_picked as text (String(2.5) is
 * "2.5": a unit of measure with parts, saved on the web). That text is read
 * as the number it is, at four decimals as the database holds it, so a saved
 * fractional quantity is shown and kept unchanged unless the picker edits it,
 * and loading never marks the line dirty. It used to be read by dropping
 * every non-digit, so "2.5" was 25: the line looked unsaved, and Complete's
 * flush would have saved 25 (or the requested quantity) over the 2.5. What the
 * picker types on the number pad is whole units, read as wholeUnitsFromText.
 */
export function pickedFromText(raw: string, requested: number): number {
  const t = raw.trim();
  const n = PLAIN_QUANTITY.test(t)
    ? Math.round(Number(t) * 10_000) / 10_000
    : wholeUnitsFromText(t);
  return Math.max(0, Math.min(n, requested));
}

/** Whether a line's field differs from its last-saved quantity (the digital pick's isDirty). */
export function isPickLineDirty(raw: string, saved: number, requested: number): boolean {
  return pickedFromText(raw, requested) !== saved;
}
