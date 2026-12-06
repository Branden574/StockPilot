import { POLICY_PAGE_COPY } from '@stockpilot/core';

import type { MobilePolicyAcknowledgement, MobilePolicyText, PolicyAcknowledgeBody, PolicyAcknowledgeOutcome } from './policies-api';
import {
  acknowledgeBody,
  acknowledgeOutcomeWords,
  policyAcknowledgedLineFor,
} from './policy-view';

/**
 * "I HAVE READ AND AGREE" as plain state and plain functions (no
 * react-native import: node runs them, policy-agree.test.ts), used by the
 * policy screen (app/policies/[id].tsx):
 *
 *   - the reducer of what the section shows (idle, the confirm step, sending,
 *     a failure, saved);
 *   - the double-tap guard (one request however many quick presses);
 *   - the save: the screen shows the SERVER's confirming answer at once (its
 *     date and version, no button) and keeps it if the re-read that follows
 *     fails (a small "could not refresh" line, never the failure panel);
 *   - the reload after words changed (409) or after an answer that was lost.
 *
 * "Saved" exists only after the route's own answer said so.
 */

export type Ack =
  | { phase: 'idle' }
  | { phase: 'confirm' }
  | { phase: 'sending' }
  | { phase: 'failed'; words: string; next: 'reload' | 'check' | 'again' | null }
  | { phase: 'saved' };

export interface AgreeState {
  ack: Ack;
  /** The line the server's confirming answer gives (set only by a 200 that parsed). */
  confirmed: string | null;
  /** The re-read after the save did not answer: the confirmed state stays. */
  refreshFailed: boolean;
}

export const AGREE_START: AgreeState = { ack: { phase: 'idle' }, confirmed: null, refreshFailed: false };

export const COULD_NOT_REFRESH = 'Could not refresh this page. Pull down to try again.';

export type AgreeEvent =
  | { type: 'open_confirm' }
  | { type: 'cancel' }
  | { type: 'sending' }
  | { type: 'saved'; line: string }
  | { type: 'failed'; words: string; next: 'reload' | 'check' | 'again' | null }
  | { type: 'reread'; ok: boolean }
  | { type: 'read_again' };

export function agreeReducer(state: AgreeState, ev: AgreeEvent): AgreeState {
  switch (ev.type) {
    case 'open_confirm':
      return { ...state, ack: { phase: 'confirm' } };
    case 'cancel':
      return { ...state, ack: { phase: 'idle' } };
    case 'sending':
      return { ...state, ack: { phase: 'sending' } };
    case 'saved':
      return { ack: { phase: 'saved' }, confirmed: ev.line, refreshFailed: false };
    case 'failed':
      return { ...state, ack: { phase: 'failed', words: ev.words, next: ev.next } };
    case 'reread':
      // Only meaningful after a save: it keeps what the server confirmed.
      return state.confirmed === null ? state : { ...state, refreshFailed: !ev.ok };
    case 'read_again':
      return { ...state, ack: { phase: 'idle' }, refreshFailed: false };
  }
}

/** The saved line, from the server's answer: "You acknowledged this on <date>. ..." */
export function confirmedLine(a: MobilePolicyAcknowledgement): string {
  return policyAcknowledgedLineFor({ acknowledgedAt: a.acknowledgedAt, method: a.method, versionNumber: a.versionNumber });
}

export interface SendDeps {
  policy: MobilePolicyText;
  /** The double-tap guard: a ref shared by every press. */
  busy: { current: boolean };
  dispatch: (ev: AgreeEvent) => void;
  acknowledge: (body: PolicyAcknowledgeBody) => Promise<PolicyAcknowledgeOutcome>;
  /** Reads the policy again; true when the read answered and is on screen. */
  reload: () => Promise<boolean>;
  notifyChanged: () => void;
  announce: (words: string) => void;
  stepUp: () => void;
}

/** One press of the confirm step's button. Returns whether a request was made. */
export async function sendAgreement(d: SendDeps): Promise<boolean> {
  if (d.busy.current) return false;
  // The device's own check, again, at the moment of sending: no body, no request.
  const body = acknowledgeBody(d.policy);
  if (!body) {
    d.dispatch({ type: 'cancel' });
    return false;
  }
  d.busy.current = true;
  d.dispatch({ type: 'sending' });
  try {
    const outcome = await d.acknowledge(body);
    if (outcome.kind === 'saved') {
      d.notifyChanged();
      d.dispatch({ type: 'saved', line: confirmedLine(outcome.acknowledgement) });
      d.announce(POLICY_PAGE_COPY.confirmDone);
      d.dispatch({ type: 'reread', ok: await d.reload() });
      return true;
    }
    const said = acknowledgeOutcomeWords(outcome);
    if (said.stepUp) d.stepUp();
    // It may have been saved: the prompt and the list read again.
    if (outcome.kind === 'answer_lost') d.notifyChanged();
    d.dispatch({ type: 'failed', words: said.words, next: said.next });
    d.announce(said.words);
    return true;
  } finally {
    d.busy.current = false;
  }
}

/** "Read the current words" / "Check again": back to the start, and the policy read again. */
export function readAgain(d: Pick<SendDeps, 'dispatch' | 'reload'>): Promise<boolean> {
  d.dispatch({ type: 'read_again' });
  return d.reload();
}
