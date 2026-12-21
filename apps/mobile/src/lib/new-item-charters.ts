import { chartersMemberMayPick, type CharterScopeAssignment, type Role } from '@stockpilot/core';

/**
 * The charters a screen that saves new items offers one member: New item, and
 * the PO import's "charter for items" choice. The same rule the server and
 * the database apply to every item save (@stockpilot/core canWorkInCharter,
 * through chartersMemberMayPick), so the screen does not offer a charter the
 * save then refuses.
 *
 * `warehouseId` is the warehouse the item will be saved in; null (none chosen
 * yet) offers what the member works in at any warehouse they are assigned to.
 * A role or an assignment read that is not known (null) narrows nothing: the
 * server's own check still answers a charter that is not theirs, in a
 * sentence, before anything is written.
 */
export function chartersForNewItem<C extends { id: string }>(input: {
  charters: readonly C[];
  role: Role | null;
  assignments: readonly CharterScopeAssignment[] | null;
  warehouseId: string | null;
}): C[] {
  if (input.role === null || input.assignments === null) return [...input.charters];
  return chartersMemberMayPick(
    input.charters,
    { role: input.role, assignments: input.assignments },
    input.warehouseId,
  );
}
