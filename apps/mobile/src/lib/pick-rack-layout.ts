import type { TextStyle, ViewStyle } from 'react-native';

/**
 * The rack chooser's two shared rows (0495), at every text size: the heading
 * ("Take N of <item> from" beside "Split across racks" / "Use suggested") and
 * a split row (a rack's box and name beside its quantity). Pure, so the
 * stacked layout is pinned by a test (pick-rack-layout.test.ts), not only the
 * flag that chooses it.
 *
 * WHY A COLUMN, AND NOT flexWrap OR flexBasis (the second simulator walk,
 * N1). In a row of exact width, Yoga (React Native 0.86.3,
 * ReactCommon/yoga/yoga/algorithm/CalculateLayout.cpp,
 * computeFlexBasisForChildren) gives the row's only child with both flexGrow
 * and flexShrink a flex basis of 0, without reading its flexBasis. Here that
 * child is the name (the quantity field and the actions have no flex), so the
 * row breaks its line as if the name were empty: flexWrap wraps only when the
 * field alone no longer fits, flexBasis '100%' is never read, and the name is
 * squeezed into what the field leaves (184pt of 310 at AX5, where "Suggested"
 * broke as "Sugges / ted"; the heading got 144pt beside "Use suggested").
 * Stacked, the row is a column, so the name is measured against the full width
 * and the field sits under it: the Settings identity card's rule
 * (app/(drawer)/settings.tsx, identityStacked), on the same shouldStackRow
 * threshold.
 */

/** Between a rack's box and its name, and between the name and its quantity. */
export const SPLIT_ROW_GAP = 10;
/** Between the chooser's heading and its actions. */
export const HEADING_ROW_GAP = 8;

export interface SplitRowStyles {
  /** The row: the box-and-name control, then the quantity field. */
  row: ViewStyle;
  /** The box-and-name control (a Pressable laid out as a row). */
  label: ViewStyle;
  /** The quantity field (a TextInput). */
  field: TextStyle;
}

/**
 * A split row. Not stacked: one line, the name taking what the field leaves.
 * Stacked: the name on a line of the full width, the quantity under it, set
 * in past the box so it lines up with the name.
 */
export function splitRowStyles(stacked: boolean, boxSize: number): SplitRowStyles {
  if (stacked) {
    return {
      row: { flexDirection: 'column', alignItems: 'flex-start', rowGap: 4 },
      // In a column `flex` would divide height; stretch gives the full width.
      label: { alignSelf: 'stretch', minWidth: 0 },
      field: { marginLeft: boxSize + SPLIT_ROW_GAP },
    };
  }
  return {
    // Unchanged from before the walk (flexWrap kept: it still wraps a field
    // that no longer fits beside an empty name).
    row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: SPLIT_ROW_GAP },
    label: { flexGrow: 1, flexShrink: 1 },
    field: {},
  };
}

export interface HeadingRowStyles {
  row: ViewStyle;
  /** The heading's text. */
  heading: TextStyle;
  /** "Split across racks" and "Use suggested". */
  actions: ViewStyle;
}

/**
 * The chooser's heading. Not stacked: the heading takes what the actions
 * leave. Stacked: the heading on a line of the full width (an item's name can
 * be one long word), the actions under it, wrapping onto a second line when
 * both are shown (they have no flex, so this wrap is real).
 */
export function headingRowStyles(stacked: boolean): HeadingRowStyles {
  if (stacked) {
    return {
      row: { flexDirection: 'column', alignItems: 'flex-start' },
      heading: { alignSelf: 'stretch', minWidth: 0 },
      actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
    };
  }
  return {
    // Unchanged from before the walk.
    row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: HEADING_ROW_GAP },
    heading: { flexGrow: 1, flexShrink: 1 },
    actions: { flexDirection: 'row', alignItems: 'center' },
  };
}
