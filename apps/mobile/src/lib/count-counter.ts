/**
 * The Counter choice on New count (F5-3): who the count is assigned to when it
 * starts. The phone's twin of the web's "Assign to" on the selection confirm,
 * with the owner's 2026-12-09 words: the label "Counter" and the default "Me".
 * The list is the reassign sheet's (buildReassignCandidates); who is eligible
 * is the server's rule (it refuses the rest with its own sentences), never a
 * second rule here. No React Native import, so it runs under vitest.
 */

import { countStartedUnassignedNotice } from '@stockpilot/core';

import type { ReassignCandidate } from './org-members';

export const COUNTER_LABEL = 'Counter';
export const COUNTER_ME_LABEL = 'Me';

export interface CounterOption {
  userId: string;
  name: string;
  /** The member's role, shown under the name; null for Me. */
  detail: string | null;
  isMe: boolean;
}

/** Me first, then everyone else the reassign sheet lists; the reader appears once. */
export function counterOptions(
  meId: string | null,
  candidates: readonly ReassignCandidate[],
): CounterOption[] {
  const rest = candidates
    .filter((m) => m.userId !== meId)
    .map((m) => ({ userId: m.userId, name: m.name, detail: m.role, isMe: false }));
  if (!meId) return rest;
  return [{ userId: meId, name: COUNTER_ME_LABEL, detail: null, isMe: true }, ...rest];
}

/** `choice` null is the default, Me. Null out when the reader is not known yet. */
export function counterAssignedTo(choice: string | null, meId: string | null): string | null {
  return choice ?? meId;
}

/** The notice to add after a start when the chosen counter was not kept, or null. */
export function counterStartNotice(
  asked: string | null,
  assignedTo: string | null | undefined,
): string | null {
  return countStartedUnassignedNotice(asked !== null, assignedTo);
}
