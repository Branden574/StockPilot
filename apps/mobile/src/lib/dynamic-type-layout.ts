/**
 * Pure layout decisions that depend on the user's Dynamic Type setting.
 *
 * Screens read the live scale from RN's `useWindowDimensions().fontScale` —
 * never a hardcoded breakpoint and never a stale module-level
 * `PixelRatio.getFontScale()`, which does not re-render when the user changes
 * the setting while the app is backgrounded. The *decision* lives here, as a
 * pure function, because mobile tests in this repo run pure modules only
 * (`vitest.config.ts` includes `src/**\/*.test.ts`; there is no component
 * harness), so a threshold buried in a screen is a threshold nothing can pin.
 */

/**
 * Past this fontScale a fixed multi-column control row must stack vertically.
 *
 * 1.4 sits in the gap between iOS's largest non-accessibility size (1.35x) and
 * its first accessibility size (AX1, 1.643x), so no ordinary Larger Text
 * setting changes the layout — only the AX ramp does. The concrete case is Add
 * Item's three-up ON HAND / REORDER AT / REORDER QTY row: three ~111pt columns
 * on a 353pt screen, where an 11pt eyebrow at AX1 already needs more than its
 * column and clips to "REORDER…".
 */
export const ROW_STACK_FONT_SCALE = 1.4;

/** Breathing room between the last scrollable field and a pinned footer. */
export const FOOTER_CLEARANCE = 24;

/**
 * Should a multi-column row of fixed-width controls stack into one column?
 *
 * Strictly greater than the threshold, so the threshold itself still means
 * "fits". Anything that is not a finite, positive scale is treated as the
 * default size: a stacked layout appearing for every default-size user because
 * a measurement came back NaN would be a far worse regression than a clipped
 * label at AX5.
 */
export function shouldStackRow(
  fontScale: number | null | undefined,
  threshold: number = ROW_STACK_FONT_SCALE,
): boolean {
  if (typeof fontScale !== 'number' || !Number.isFinite(fontScale) || fontScale <= 0) return false;
  return fontScale > threshold;
}

/**
 * Bottom padding a ScrollView must reserve so its last field scrolls clear of
 * an absolutely-positioned footer.
 *
 * `measured` is the footer's `onLayout` height — `null` on the first frame,
 * and it grows with Dynamic Type because the footer's button label wraps.
 * `fallback` is the screen's existing hand-tuned constant, kept as a FLOOR:
 * it was correct at default text size, so keeping it means this change can
 * only ever add room, never take it away, and there is no first-frame jump
 * before the measurement lands.
 */
export function footerReservation(
  measured: number | null | undefined,
  fallback: number,
  clearance: number = FOOTER_CLEARANCE,
): number {
  if (typeof measured !== 'number' || !Number.isFinite(measured) || measured <= 0) return fallback;
  return Math.max(fallback, measured + clearance);
}

/**
 * `ui/pill.tsx`'s fixed chrome, in points: a 1pt border and 9pt of padding a
 * side, the 6pt status dot and the 6pt gap after it. None of it scales with
 * text, so it is a constant in the width below rather than a multiplier.
 */
const PILL_CHROME_WIDTH = 2 * (1 + 9) + 6 + 6;
/** `ui/pill.tsx`'s label: JetBrains Mono at 10.5pt with 0.4pt of tracking. */
const PILL_FONT_SIZE = 10.5;
const PILL_TRACKING = 0.4;
/** A monospace face advances exactly 0.6em per glyph. */
const MONO_ADVANCE_EM = 0.6;
/**
 * `ui/pill.tsx`'s own label ceiling, `capTo(10.5, TYPE_CEILING.chrome)`.
 * Inlined rather than imported so this module stays dependency-free (and so a
 * change to the Pill's cap fails a test here instead of silently widening
 * every list row).
 */
const PILL_LABEL_CAP = 20 / PILL_FONT_SIZE;

/**
 * Width in points of a `ui/Pill` whose label is `chars` monospace characters,
 * at Dynamic Type scale `fontScale`.
 *
 * Only the glyph advances scale: `letterSpacing` is applied in UNSCALED points
 * on iOS (`NSKernAttributeName`), and the border, padding, dot and gap are all
 * fixed. The scale is clamped below at 1 (the pill can never be narrower than
 * its default-size width) and above at the Pill's own chrome ceiling, so this
 * never reserves width the label is not allowed to use.
 */
export function pillWidth(chars: number, fontScale: number | null | undefined): number {
  const raw =
    typeof fontScale === 'number' && Number.isFinite(fontScale) && fontScale > 0 ? fontScale : 1;
  const scale = Math.min(Math.max(1, raw), PILL_LABEL_CAP);
  return PILL_CHROME_WIDTH + chars * (PILL_FONT_SIZE * scale * MONO_ADVANCE_EM + PILL_TRACKING);
}

/**
 * The longest label the shared stock-pill ladder can produce — `EXPECTED` and
 * `ARCHIVED`, both 8 characters (`lib/expected-items.ts`'s `StockPill` union).
 *
 * Length is not the only reason they are the binding case: neither contains a
 * space, so neither has any break opportunity. Clamp the column below their
 * natural width and iOS does not wrap them, it breaks the glyph run INSIDE the
 * badge — `ARCHIVE / D`.
 */
export const LONGEST_STOCK_PILL_CHARS = 8;

/**
 * Point ceiling for an Items/Books row's trailing quantity + status-pill
 * column (`(tabs)/inventory.tsx` `rowStyles.trailingCol` and its twin in
 * `(tabs)/books.tsx`).
 *
 * It MUST be a point value. It used to be `maxWidth: '40%'` on a direct child
 * of the row, so the percentage resolved against the ROW's content box; giving
 * the name and the trailing column a shared `bodyRow` wrapper re-parented it,
 * and a percentage always resolves against its CURRENT parent — a box that
 * already excludes the thumb, the select-mode slot and the gaps. The same
 * literal '40%' therefore shrank, measured on the real files:
 *
 *   Books  393pt device  129 -> 87pt        375pt  122 -> 80pt
 *   Items  393pt device  128 -> 100pt       375pt  128 -> 92pt
 *   Items, select mode   128 ->  84pt       375pt  128 -> 77pt
 *
 * An 8-character pill needs 85.6pt at DEFAULT size, so 84/80/77 clamped it —
 * and since `Pill`'s label carries `flexShrink: 1, minWidth: 0`, a clamped
 * pill no longer overflows, it wraps, with no break opportunity to wrap at.
 *
 * The value is the widest that column can ever legitimately need below the
 * stack threshold: past `ROW_STACK_FONT_SCALE` the row stacks and
 * `trailingColStacked` hands it `maxWidth: '100%'` anyway. That lands under
 * even the tightest pre-wrapper ceiling (122pt), so the item NAME — content,
 * uncapped, and the thing a picker actually reads — gains width at every size
 * rather than losing it.
 */
export const TRAILING_COLUMN_MAX_WIDTH = Math.ceil(
  pillWidth(LONGEST_STOCK_PILL_CHARS, ROW_STACK_FONT_SCALE),
);

/**
 * The item screen's Overview / Movements / Activity tabs (`app/item/[id].tsx`,
 * styles `tabsRow` and `tab`): three equal segments in a recessed track. The
 * track keeps a 20pt screen margin, a 1pt border and 3pt of padding a side,
 * and a 4pt gap between segments; each tab a 1pt border and 8pt of padding a
 * side. None of it scales with text, so it is fixed points here.
 */
const ITEM_TAB_TRACK_SIDE = 20 + 1 + 3;
const ITEM_TAB_GAP = 4;
const ITEM_TAB_SIDE = 1 + 8;
/**
 * The tab label: 13pt chrome capped at the control ceiling, the screen's
 * `TAB_CAP = capTo(13, TYPE_CEILING.control)`. Inlined so this module stays
 * dependency-free; item-screens-structure.test.ts holds the two together.
 */
const ITEM_TAB_LABEL_SIZE = 13;
const ITEM_TAB_LABEL_CAP = 22 / ITEM_TAB_LABEL_SIZE;

/**
 * The widest tab label, Movements, in the open tab's face: InterTight
 * SemiBold advances 5.3311em (measured with fontkit on the bundled
 * InterTight_600SemiBold.ttf; Overview is 4.2866em, Activity 3.4189em). The
 * figure leaves out the label's negative tracking, which narrows it by about
 * 1.4pt, so the check below errs toward stacking, never toward a cut label.
 */
export const ITEM_TAB_WIDEST_LABEL_EM = 5.3311;

/** The room in points one tab gives its label, side by side, in a window `windowWidth` wide. */
export function itemTabLabelRoom(windowWidth: number): number {
  return (windowWidth - 2 * ITEM_TAB_TRACK_SIDE - 2 * ITEM_TAB_GAP) / 3 - 2 * ITEM_TAB_SIDE;
}

/** The room in points one tab gives its label once the tabs are stacked, one per line. */
export function itemTabStackedLabelRoom(windowWidth: number): number {
  return windowWidth - 2 * ITEM_TAB_TRACK_SIDE - 2 * ITEM_TAB_SIDE;
}

/**
 * The tab label's size in points: 13pt grown with the user's text size, up to
 * the 22pt ceiling. A scale that is not a finite, positive number is the
 * default size.
 */
export function itemTabLabelSize(fontScale: number | null | undefined): number {
  const raw =
    typeof fontScale === 'number' && Number.isFinite(fontScale) && fontScale > 0 ? fontScale : 1;
  return ITEM_TAB_LABEL_SIZE * Math.min(raw, ITEM_TAB_LABEL_CAP);
}

/**
 * Should the item screen's three tabs stack, one per line?
 *
 * They stack when the widest label, at the size the user's text setting gives
 * it, is wider than its segment. The label is never shrunk below that size
 * (the policy forbids adjustsFontSizeToFit) and never cut to "Moveme…" (docket
 * B10): one word has no place to wrap, so the fix is width. Stacked, each
 * label has the track's whole width (254pt on a 320pt screen, more than twice
 * what Movements needs at the ceiling).
 *
 * At the default size the tabs stay side by side on every phone, 320pt
 * included; at the 22pt ceiling they stack on every phone and stay side by
 * side on an iPad. A window width that is not a finite, positive number keeps
 * them side by side, as shouldStackRow does with a bad scale.
 */
export function shouldStackItemTabs(
  windowWidth: number | null | undefined,
  fontScale: number | null | undefined,
): boolean {
  if (typeof windowWidth !== 'number' || !Number.isFinite(windowWidth) || windowWidth <= 0) {
    return false;
  }
  return ITEM_TAB_WIDEST_LABEL_EM * itemTabLabelSize(fontScale) > itemTabLabelRoom(windowWidth);
}

/**
 * A key that changes when, and only when, the user's text size changes: for a
 * React `key` that remounts what was laid out at the old size.
 *
 * WHY (docket B10). After a live text-size change (Settings, with the app in
 * the background) the notifications list kept every row at its old height,
 * its text clipped, until the screen was opened again (simulator walk,
 * 2026-10-05, React Native 0.86.3). Nothing in the rows fixes a height: the
 * stale measurement is React Native's. A remount measures afresh, so the
 * shared list chrome keys its head and its list on this.
 *
 * Three decimals, so float noise in one reading never remounts a list and two
 * different text sizes never share a key (iOS steps differ by 0.05 or more).
 * A scale that is not a finite, positive number is the default size.
 */
export function fontScaleKey(fontScale: number | null | undefined): string {
  const scale =
    typeof fontScale === 'number' && Number.isFinite(fontScale) && fontScale > 0 ? fontScale : 1;
  return scale.toFixed(3);
}

/**
 * A Grid card's list key at one text size (docket N58). The Table keys each
 * row's element on `fontScaleKey`; the Grid keys its cells through the list's
 * keyExtractor instead, so a live text-size change mounts fresh cards that
 * measure at the new size (they kept the old size and clipped every line),
 * while the list keeps its place.
 */
export function gridCellKey(rowKey: string, scaleKey: string): string {
  return `${rowKey}@${scaleKey}`;
}

/**
 * fontScaleKey for a remount that must not happen until the text size really
 * changes: undefined while the size is the one the app started at, the new
 * size's key after a live change.
 *
 * WHY (A11Y-2, the same stale measurement as B10 above). The Appearance
 * screen in Liquid Glass kept its rows at their old height, the text cut,
 * after the text size changed while the app ran. Keying it on fontScaleKey
 * alone would give Liquid Glass a key and Classic none, so every Design
 * switch on that screen would remount it and lose its scroll and VoiceOver's
 * place. With no key until a change, a Design switch remounts nothing.
 */
export function liveFontScaleKey(
  launchFontScale: number | null | undefined,
  fontScale: number | null | undefined,
): string | undefined {
  const now = fontScaleKey(fontScale);
  return now === fontScaleKey(launchFontScale) ? undefined : now;
}

/**
 * Cycle count (Classic look): the pinned header is Back, the eyebrow, the
 * UNCAPPED reference title, the place and progress line, the progress bar and
 * the badge row. Measured at AX5 (fontScale about 3.1) it is about 540 of 874
 * points, so an in-progress count had no scroll area left and no line could be
 * entered. At default size it is about 175 points; it grows about linearly with
 * the font scale because the title is uncapped.
 */
export const COUNT_HEADER_POINTS_AT_DEFAULT = 175;
/** The most of the window a pinned count header may take before it scrolls with the page. */
export const COUNT_HEADER_MAX_WINDOW_SHARE = 0.35;

/**
 * Should the count's header scroll with the page instead of staying pinned?
 * True once the estimated pinned height passes 35 percent of the window, which
 * leaves the lines, the keyboard and the Post bar room. At 874 points that is
 * a font scale above about 1.75; on a 667 point phone it is about 1.33. In
 * the simulator the first accessibility size already reports about 1.8 on a
 * tall phone, so the header is pinned at the ordinary sizes and scrolls from
 * the first accessibility size up. A missing or invalid measurement keeps the
 * header pinned, the way it always was.
 */
export function shouldCountHeaderScroll(
  fontScale: number | null | undefined,
  windowHeight: number | null | undefined,
): boolean {
  if (typeof fontScale !== 'number' || !Number.isFinite(fontScale) || fontScale <= 0) return false;
  if (typeof windowHeight !== 'number' || !Number.isFinite(windowHeight) || windowHeight <= 0)
    return false;
  const scale = Math.max(fontScale, 1);
  return COUNT_HEADER_POINTS_AT_DEFAULT * scale > windowHeight * COUNT_HEADER_MAX_WINDOW_SHARE;
}

/**
 * Cycle count (newer look): where the pinned header ends, measured from the
 * top of the window (so it includes the status bar), on a 874pt phone:
 * about 289pt at default size, 347 at the third accessibility size, 364 at the
 * largest. Most of it (Back, the nav, the scan capsules) is capped, so it grows
 * far slower than Classic's 175 to 540: about 43pt per unit of scale.
 */
export const GLASS_COUNT_HEADER_POINTS_AT_DEFAULT = 289;
export const GLASS_COUNT_HEADER_POINTS_PER_SCALE = 43;
/** The most of the window the pinned newer-look header may take. */
export const GLASS_COUNT_HEADER_MAX_WINDOW_SHARE = 0.4;
/** Never scroll the header at or below this scale (the largest ordinary size is 1.35). */
export const GLASS_COUNT_HEADER_MIN_FONT_SCALE = ROW_STACK_FONT_SCALE;

/**
 * Should the newer look's open count scroll its header with the page? A sibling
 * of shouldCountHeaderScroll with its own constants: Classic's estimate (175pt
 * times the scale) would overshoot this header at every size. Ordinary sizes
 * (up to 1.4) and a missing or invalid measurement keep it pinned.
 */
export function shouldGlassCountHeaderScroll(
  fontScale: number | null | undefined,
  windowHeight: number | null | undefined,
): boolean {
  if (typeof fontScale !== 'number' || !Number.isFinite(fontScale) || fontScale <= 0) return false;
  if (typeof windowHeight !== 'number' || !Number.isFinite(windowHeight) || windowHeight <= 0)
    return false;
  if (fontScale <= GLASS_COUNT_HEADER_MIN_FONT_SCALE) return false;
  const points =
    GLASS_COUNT_HEADER_POINTS_AT_DEFAULT + (fontScale - 1) * GLASS_COUNT_HEADER_POINTS_PER_SCALE;
  return points > windowHeight * GLASS_COUNT_HEADER_MAX_WINDOW_SHARE;
}

/**
 * Cycle count (both looks): should the pinned footer's words scroll at the end
 * of the lines instead of staying pinned?
 *
 * WHY (walk E, iPhone SE, largest size). For someone who cannot post, the
 * pinned footer is only words ("A manager reviews and posts this count.", or
 * the checking and could-not-check notes with their Check again), and at the
 * accessibility sizes it covered about half the screen, leaving a strip of
 * lines to scroll. The owner chose to move the words to the end of the lines
 * there and keep only Post pinned. So: every footer but Post (`footerKind`
 * 'post'), only past ROW_STACK_FONT_SCALE (the first accessibility size and
 * up; shouldStackRow's rule), so every ordinary size keeps the footer exactly
 * as it was. An invalid scale is the default size: pinned.
 */
export function countFooterNoteScrolls(
  footerKind: string,
  fontScale: number | null | undefined,
): boolean {
  return footerKind !== 'post' && shouldStackRow(fontScale);
}

/**
 * Does the count screen's Post label take the control cap?
 *
 * WHY (docket N154, iPhone SE, largest size). The pinned Post bar's label is
 * uncapped 16pt text that wraps ("Post (3/5 counted)", "Sync pending edits to
 * post"), and at AX5 the bar was 193pt tall: 29 % of the screen, over the
 * Release and Reassign buttons, and a swipe that began on it did not scroll.
 * From the first accessibility size up (shouldStackRow's rule) the label takes
 * the control ceiling the shared Button's label takes, so the bar stays a
 * short strip and the page keeps its scroll area. Every ordinary size keeps
 * the label uncapped, so every frame there is as before. An invalid scale is
 * the default size.
 */
export function postLabelCapped(fontScale: number | null | undefined): boolean {
  return shouldStackRow(fontScale);
}

/**
 * Do the count header's scan buttons (AI Scan, Scan) leave the title's row for
 * a row of their own under it?
 *
 * WHY (docket N158, iPhone SE, largest size, a workspace with AI Scan on).
 * Classic drew the title column and both buttons in one row. At AX5 the two
 * buttons took 178pt of the 343pt row and left the title 166pt, so the count
 * number wrapped to three lines and the header grew by about 200pt: Release
 * and Reassign opened below the first screen (SE) or under the Post bar
 * (17 Pro). From the first accessibility size up (shouldStackRow's rule) the
 * buttons take their own row, as the newer look already draws them. Every
 * ordinary size keeps one row, so every frame there is as before. An invalid
 * scale is the default size.
 */
export function countScanRowStacked(fontScale: number | null | undefined): boolean {
  return shouldStackRow(fontScale);
}

/**
 * Should a screen's pinned chrome (the side menu's brand and account) scroll
 * with the content instead of standing still around it?
 *
 * Pinned chrome grows with the text while the screen does not: at AX5 the side
 * menu's header and account footer left its entries no visible height (docket
 * B115). Past the same threshold that stacks a row (only the accessibility
 * ramp, never an ordinary Larger Text size) the chrome takes its place in the
 * scroll, so every part of the screen can be reached. A scale that is not a
 * finite, positive number is the default size.
 */
export function scrollsPinnedChrome(fontScale: number | null | undefined): boolean {
  return shouldStackRow(fontScale);
}

/**
 * Should the Items and Books select bar fold its secondary actions (Clear,
 * Group, Ungroup, Start an order) into one More button?
 *
 * WHY (walk T9, row N9, iPhone SE, largest size). Five actions in a wrapping
 * bar stood four lines tall at AX5 and covered nearly the whole list and the
 * Table/Grid switch, leaving about 20pt of rows to tick. From the first
 * accessibility size up (shouldStackRow's rule) the bar keeps the count and
 * Review and puts the rest in a More menu, so it is two lines at most. Every
 * ordinary size keeps the bar as it was. A bad scale is the default size.
 */
export function selectBarCollapses(fontScale: number | null | undefined): boolean {
  return shouldStackRow(fontScale);
}

/**
 * Should the Group review's heading (title and intro) scroll with the records
 * instead of standing pinned above them? At AX5 on the iPhone SE the pinned
 * heading and the pinned footer left the scroll no height, so the Group name
 * field could not be reached (walk T9, row N9). Same threshold as a stacked
 * row; a bad scale is the default size.
 */
export function groupHeadScrolls(fontScale: number | null | undefined): boolean {
  return shouldStackRow(fontScale);
}
