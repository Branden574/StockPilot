/**
 * Which mapping the portal opens for an account, and whether it may store an
 * acceptance (docket S84). Pure: no reads, no writes, no clock.
 *
 * THE RULE. A customer-portal person lands in the workspace whose invitation
 * they pressed. An acceptance is stored only through a mapping's own invitation
 * (the pass its link leaves, lib/auth/portal-invite-pass.ts), and only for an
 * account that has no accepted mapping at an active customer yet. A person's
 * only mapping opens for the visit without being stored: acceptance is a press.
 *
 * `candidates` are the account's mappings at ACTIVE customers, already in the
 * resolver's order (an accepted mapping before a pending one). `totalMappings`
 * counts every mapping of the account, archived customers included, so
 * archiving never turns another workspace's invitation into "the only one".
 *   accepted mapping exists: it opens; a pass naming a pending mapping stores
 *       nothing and the person is told that invite was not opened;
 *   else a pass names a pending candidate: it opens and is the one to store;
 *   else the account's single mapping in total, pending, opens and stores
 *       nothing;
 *   else nothing opens (several pending, or one beside an archived mapping):
 *       the person is asked to open the invite they want.
 */
export type PortalMappingChoice<T> =
  | { kind: 'open'; chosen: T; store: boolean; pressedNotOpened: boolean }
  | { kind: 'none' };

export function choosePortalMapping<T extends { accepted_at: string | null; customer: { id: string } }>(
  candidates: readonly T[],
  args: { passCustomerId: string | null; totalMappings: number },
): PortalMappingChoice<T> {
  const named = args.passCustomerId
    ? candidates.find((c) => c.customer.id === args.passCustomerId)
    : undefined;
  const accepted = candidates.find((c) => c.accepted_at);
  if (accepted) {
    return { kind: 'open', chosen: accepted, store: false, pressedNotOpened: !!named && !named.accepted_at };
  }
  if (named) return { kind: 'open', chosen: named, store: true, pressedNotOpened: false };
  if (candidates.length === 1 && args.totalMappings === 1) {
    return { kind: 'open', chosen: candidates[0]!, store: false, pressedNotOpened: false };
  }
  return { kind: 'none' };
}
