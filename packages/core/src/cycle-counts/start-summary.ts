/**
 * What a person is told after starting a cycle count from a selection (web
 * selection-confirm and the phone's new-count screen say the same thing).
 *
 * `skipped` is how many picked items the start left out. Since 0369 (owner
 * default D8) that is not only archived or deleted items: rental equipment
 * and kit phantoms are never counted either, so a counter who ticked a rental
 * canopy or a kit is told why it is not on the count instead of looking for a
 * line that does not exist.
 */
export function cycleCountStartedMessage(lineCount: number, skipped: number): string {
  const items = `${lineCount} item${lineCount === 1 ? '' : 's'}`;
  if (skipped <= 0) return `Cycle count started · ${items}.`;
  const verb = skipped === 1 ? 'was' : 'were';
  return `Started with ${items}; ${skipped} ${verb} left out. Archived or removed items, rental equipment and kits are not counted.`;
}

/**
 * Said after a count was started with a chosen assignee but nobody was
 * assigned (the database refused the person after the count was made). The
 * same sentence the Exception recount already shows, so the two flows agree.
 */
export const COUNT_STARTED_UNASSIGNED_COPY =
  'It was started unassigned and nobody was notified. Assign it from the count.';

/** The notice to add after a start, or null when nothing needs saying. */
export function countStartedUnassignedNotice(
  askedForAssignee: boolean,
  assignedTo: string | null | undefined,
): string | null {
  return askedForAssignee && !assignedTo ? COUNT_STARTED_UNASSIGNED_COPY : null;
}
