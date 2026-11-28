import { describe, expect, it, vi } from 'vitest';

import { ACK, HASH, policyAnswer, POL, VER } from './__fixtures__/policy-fixtures';
import { parsePolicyRead, type PolicyAcknowledgeOutcome } from './policies-api';
import {
  AGREE_START,
  agreeReducer,
  confirmedLine,
  COULD_NOT_REFRESH,
  readAgain,
  sendAgreement,
  type AgreeEvent,
  type AgreeState,
  type SendDeps,
} from './policy-agree';
import { policyDayLabel } from './policy-view';

vi.mock('./api', () => ({ api: vi.fn(), ApiError: class extends Error {} }));
vi.mock('./outbox-scope', () => ({ OutboxSessionChangedError: class extends Error {} }));

const policy = () => parsePolicyRead(policyAnswer())!.policy;

const SAVED_AT = '2026-11-27T18:00:00.000Z';
const savedOutcome: PolicyAcknowledgeOutcome = {
  kind: 'saved',
  acknowledgement: {
    acknowledgementId: ACK,
    policyId: POL,
    versionId: VER,
    versionNumber: 3,
    acknowledgedAt: SAVED_AT,
    method: 'phone',
    already: false,
  } as never,
};

/** A section's state, driven by the real reducer; every dependency is a stub the test controls. */
function harness(over: Partial<SendDeps> = {}) {
  let state: AgreeState = AGREE_START;
  const events: AgreeEvent[] = [];
  const deps: SendDeps = {
    policy: policy(),
    busy: { current: false },
    dispatch: (ev) => {
      events.push(ev);
      state = agreeReducer(state, ev);
    },
    acknowledge: vi.fn(async () => savedOutcome),
    reload: vi.fn(async () => true),
    notifyChanged: vi.fn(),
    announce: vi.fn(),
    stepUp: vi.fn(),
    ...over,
  };
  return { deps, events, get state() { return state; } };
}

describe('the double-tap guard', () => {
  it('two quick presses make ONE request', async () => {
    let finish!: (o: PolicyAcknowledgeOutcome) => void;
    const acknowledge = vi.fn(() => new Promise<PolicyAcknowledgeOutcome>((r) => (finish = r)));
    const h = harness({ acknowledge });
    const first = sendAgreement(h.deps);
    const second = await sendAgreement(h.deps);
    expect(second).toBe(false);
    finish(savedOutcome);
    expect(await first).toBe(true);
    expect(acknowledge).toHaveBeenCalledTimes(1);
  });

  it('sends exactly the version id, the hash that came with the words and false', async () => {
    const h = harness();
    await sendAgreement(h.deps);
    expect(h.deps.acknowledge).toHaveBeenCalledWith({ versionId: VER, textHash: HASH, cannotShowEveryCharacter: false });
  });

  it('the guard is released after a failure, so the member can press again', async () => {
    const acknowledge = vi
      .fn<SendDeps['acknowledge']>()
      .mockResolvedValueOnce({ kind: 'retry', why: 'busy' })
      .mockResolvedValueOnce(savedOutcome);
    const h = harness({ acknowledge });
    await sendAgreement(h.deps);
    expect(h.state.ack.phase).toBe('failed');
    await sendAgreement(h.deps);
    expect(h.state.ack.phase).toBe('saved');
    expect(acknowledge).toHaveBeenCalledTimes(2);
  });

  it('no request when the device cannot show every character', async () => {
    const h = harness({ policy: parsePolicyRead(policyAnswer({ body: `x${'͸'.repeat(31)}` }))!.policy });
    expect(await sendAgreement(h.deps)).toBe(false);
    expect(h.deps.acknowledge).not.toHaveBeenCalled();
  });
});

describe('a save shows the server\'s confirming answer at once', () => {
  it('the saved state carries the answer\'s date and version, before any re-read lands', async () => {
    let finishReload!: (ok: boolean) => void;
    const reload = vi.fn(() => new Promise<boolean>((r) => (finishReload = r)));
    const h = harness({ reload });
    const done = sendAgreement(h.deps);
    await Promise.resolve();
    await Promise.resolve();
    expect(h.state.ack.phase).toBe('saved');
    expect(h.state.confirmed).toBe(confirmedLine(savedOutcome.kind === 'saved' ? savedOutcome.acknowledgement : (null as never)));
    expect(h.state.confirmed).toContain(policyDayLabel(SAVED_AT));
    expect(h.deps.notifyChanged).toHaveBeenCalledTimes(1);
    finishReload(true);
    await done;
    expect(h.state.refreshFailed).toBe(false);
    expect(h.state.confirmed).not.toBeNull();
  });

  it('a failed re-read keeps the confirmed state and only marks the refresh', async () => {
    const h = harness({ reload: vi.fn(async () => false) });
    await sendAgreement(h.deps);
    expect(h.state.ack.phase).toBe('saved');
    expect(h.state.confirmed).not.toBeNull();
    expect(h.state.refreshFailed).toBe(true);
    expect(COULD_NOT_REFRESH).toMatch(/refresh/);
  });

  it('is never "saved" unless the route confirmed: every other answer leaves no confirmed line', async () => {
    const others: PolicyAcknowledgeOutcome[] = [
      { kind: 'answer_lost' },
      { kind: 'signed_out' },
      { kind: 'step_up' },
      { kind: 'not_sent', why: 'offline' },
      { kind: 'retry', why: 'could_not_check' },
      { kind: 'reload', refusal: 'policy_text_changed' },
      { kind: 'refused', why: 'not_allowed' },
    ];
    for (const outcome of others) {
      const h = harness({ acknowledge: vi.fn(async () => outcome) });
      await sendAgreement(h.deps);
      expect(h.state.ack.phase, outcome.kind).toBe('failed');
      expect(h.state.confirmed, outcome.kind).toBeNull();
      expect(h.deps.reload).not.toHaveBeenCalled();
    }
  });

  it('a re-read that fails with nothing confirmed changes nothing', () => {
    expect(agreeReducer(AGREE_START, { type: 'reread', ok: false })).toEqual(AGREE_START);
  });

  it('a lost answer asks the prompt to read again; a step-up re-reads the factors', async () => {
    const lost = harness({ acknowledge: vi.fn(async () => ({ kind: 'answer_lost' }) as const) });
    await sendAgreement(lost.deps);
    expect(lost.deps.notifyChanged).toHaveBeenCalledTimes(1);
    const step = harness({ acknowledge: vi.fn(async () => ({ kind: 'step_up' }) as const) });
    await sendAgreement(step.deps);
    expect(step.deps.stepUp).toHaveBeenCalledTimes(1);
  });
});

describe('the reload after a 409 and after a lost answer', () => {
  it('a changed text fails with "reload"; reading again goes back to the start and reads once', async () => {
    const h = harness({ acknowledge: vi.fn(async () => ({ kind: 'reload', refusal: 'policy_text_changed' }) as const) });
    await sendAgreement(h.deps);
    expect(h.state.ack).toMatchObject({ phase: 'failed', next: 'reload' });
    const reload = vi.fn(async () => true);
    await readAgain({ dispatch: h.deps.dispatch, reload });
    expect(h.state.ack.phase).toBe('idle');
    expect(h.state.confirmed).toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a lost answer offers "check"', async () => {
    const h = harness({ acknowledge: vi.fn(async () => ({ kind: 'answer_lost' }) as const) });
    await sendAgreement(h.deps);
    expect(h.state.ack).toMatchObject({ phase: 'failed', next: 'check' });
  });
});

describe('the confirm step', () => {
  it('opens, cancels and sends in order', () => {
    let s = agreeReducer(AGREE_START, { type: 'open_confirm' });
    expect(s.ack.phase).toBe('confirm');
    s = agreeReducer(s, { type: 'cancel' });
    expect(s.ack.phase).toBe('idle');
    s = agreeReducer(s, { type: 'sending' });
    expect(s.ack.phase).toBe('sending');
  });
});
