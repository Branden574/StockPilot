/** What the folded select bar's More menu offers (N105): Clear always, then
 *  Group, Ungroup and Start an order, each only for the member who is offered
 *  that action on the unfolded bar, in the bar's own order. */
export type SelectBarMoreChoice = 'clear' | 'group' | 'ungroup' | 'startOrder';

export function selectBarMoreChoices(offers: {
  canGroup: boolean;
  canUngroup: boolean;
  canStartOrder: boolean;
}): SelectBarMoreChoice[] {
  const out: SelectBarMoreChoice[] = ['clear'];
  if (offers.canGroup) out.push('group');
  if (offers.canUngroup) out.push('ungroup');
  if (offers.canStartOrder) out.push('startOrder');
  return out;
}
