/**
 * Keeping a focused field whole above the iOS keyboard, as a pure decision.
 *
 * WHY (cycle count, walk E 2026-12-02). React Native's
 * `automaticallyAdjustKeyboardInsets` scrolls a ScrollView only once, when the
 * keyboard's frame changes, and only far enough to put the CARET (plus 15pt)
 * at the keyboard's reported top edge, with no margin
 * (RCTScrollViewComponentView.mm `_keyboardWillChangeFrame:`,
 * RCTTextInputComponentView.mm `reactUpdateResponderOffsetForScrollView:`).
 * A count box is vertically centred in its row and grows with the text, so
 * whatever of it lies more than 15pt below its caret stays past that edge, and
 * typing then grows the row (at the third accessibility size the Expected line
 * gains "unsynced" and wraps from one line to two), moving the box down by
 * half of that with nothing scrolling it back. On iOS 26 the keyboard's glass is also drawn about
 * 24pt above its first row of keys (iPhone 17 Pro: glass from 566pt, keys from
 * 590pt), and the reported frame holds its keys, so its top is at most the key
 * row. A box placed exactly at that edge is therefore under the glass.
 */

/**
 * Room, in points, a focused field keeps between its bottom edge and the
 * keyboard's reported top. More than the ~24pt of glass iOS 26 draws above the
 * keys, so the field ends clear of what the person sees as the keyboard even
 * when the reported top is the key row.
 */
export const FIELD_KEYBOARD_CLEARANCE = 32;

/**
 * How far, in points, to scroll the content up so a field whose bottom edge is
 * at `fieldBottom` (window coordinates) ends `clearance` above a keyboard whose
 * top is at `keyboardTop` (window coordinates). Zero when it is already clear:
 * the page never moves a field the person can see. Anything that is not a
 * finite number (a measurement that failed, no keyboard) is zero too: a bad
 * reading must never throw the page around.
 */
export function scrollToClearKeyboard(
  fieldBottom: number | null | undefined,
  keyboardTop: number | null | undefined,
  clearance: number = FIELD_KEYBOARD_CLEARANCE,
): number {
  if (typeof fieldBottom !== 'number' || !Number.isFinite(fieldBottom)) return 0;
  if (typeof keyboardTop !== 'number' || !Number.isFinite(keyboardTop) || keyboardTop <= 0) {
    return 0;
  }
  const room = Number.isFinite(clearance) && clearance > 0 ? clearance : 0;
  return Math.max(0, fieldBottom + room - keyboardTop);
}
