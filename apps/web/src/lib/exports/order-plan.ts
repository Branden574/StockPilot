/**
 * Puts rows in a planned order without changing which rows there are.
 *
 * The plan is a list of ids in the order the list shows them. The rows are
 * what the complete read returned. Every row is written once, in plan order;
 * a row the plan does not hold (added, or moved out of the walked view since
 * the plan) follows the planned rows, in the order it was read; a planned id
 * the read did not return (archived meanwhile) is skipped.
 */
export function orderByPlan<Row extends { id: string }>(plan: readonly string[], rows: readonly Row[]): Row[] {
  const byId = new Map<string, Row>();
  for (const row of rows) if (!byId.has(row.id)) byId.set(row.id, row);
  const out: Row[] = [];
  for (const id of plan) {
    const row = byId.get(id);
    if (row === undefined) continue;
    out.push(row);
    byId.delete(id);
  }
  for (const row of byId.values()) out.push(row);
  return out;
}
