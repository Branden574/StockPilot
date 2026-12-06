/**
 * The stat cards' rows (components/ui/stat-grid.tsx StatGrid): two cards to a
 * row, in order, an odd last card alone. Rows of two `flex: 1` cells replace
 * one wrapping row of percentage-basis columns, whose basis Yoga kept from
 * the width it was first laid out at (docket B70; see stat-grid.test.ts).
 * Pure, so the pairing is tested without a renderer.
 */
export function statGridRows<T>(cells: readonly T[]): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < cells.length; i += 2) rows.push(cells.slice(i, i + 2));
  return rows;
}
