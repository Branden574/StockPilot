import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AUTO_RESPONSE_KINDS,
  AUTO_RESPONSE_KIND_CAP_DEFAULTS,
  AUTO_RESPONSE_KIND_NAME,
  AUTO_RESPONSE_STATE_CAP_DEFAULTS,
  AUTO_RESPONSE_WORDS as W,
  type AutoResponseKind,
  type AutoResponseListKind,
  type AutoResponseListView,
  type AutoResponseRecordRow,
} from '@stockpilot/core';

/**
 * Automatic response on the console's Security page (part 5, stage 5).
 * Pinned: the state in plain words (all-off, the host setting, the database
 * epoch), each kind's mode and flags; "Turn all automatic response off" is
 * one press with no dialog and no code, and its answer is shown at once;
 * turning back on, switching a kind on and undoing everything each ask for
 * their typed word first and a fresh code in place when the press says so;
 * the one-tap and the code-needing controls are marked as such; the record
 * names people by name, never an address. Made-up ids and names only.
 */

const PERSON = '0c000000-0000-4000-8000-000000000001';
const ADMIN = '0c000000-0000-4000-8000-000000000002';
const ROW = '0d000000-0000-4000-8000-000000000001';

const h = vi.hoisted(() => ({
  read: vi.fn(),
  allOff: vi.fn(),
  release: vi.fn(),
  mode: vi.fn(),
  resume: vi.fn(),
  cap: vi.fn(),
  undo: vi.fn(),
  undoAll: vi.fn(),
  ensure: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('sonner', () => ({ toast: h.toast }));
vi.mock('@/components/auth/step-up-modal', () => ({
  useStepUp: () => ({ ensure: h.ensure, modal: null }),
}));
vi.mock('@/server/actions/platform/auto-response', () => ({
  readAutoResponseAction: (...a: unknown[]) => h.read(...a),
  turnAllAutoResponseOffAction: (...a: unknown[]) => h.allOff(...a),
  releaseAllOffAction: (...a: unknown[]) => h.release(...a),
  setAutoResponseModeAction: (...a: unknown[]) => h.mode(...a),
  resumeAutoResponseKindAction: (...a: unknown[]) => h.resume(...a),
  setAutoResponseCapAction: (...a: unknown[]) => h.cap(...a),
  undoAutoResponseAction: (...a: unknown[]) => h.undo(...a),
  undoEverythingInForceAction: (...a: unknown[]) => h.undoAll(...a),
}));

import type { AutoResponseConsoleView } from '@/server/services/platform/auto-response';

import { AutoResponsePanel } from './auto-response-panel';

function kind(k: AutoResponseKind, over: Partial<AutoResponseListKind> = {}): AutoResponseListKind {
  return {
    kind: k,
    mode: 'off',
    modeChangedAt: null,
    modeChangedBy: null,
    modeEpoch: null,
    reviewRef: null,
    recordOnlySince: null,
    recordOnlyDays: null,
    trippedAt: null,
    trippedCap: null,
    runawayAt: null,
    caps: { ...AUTO_RESPONSE_KIND_CAP_DEFAULTS[k] },
    inForce: 0,
    ...over,
  };
}

function record(over: Partial<AutoResponseRecordRow> = {}): AutoResponseRecordRow {
  return {
    id: ROW,
    decidedAt: '2026-11-27T12:00:00.000Z',
    origin: 'automatic',
    kind: 'require_code_after_not_me',
    signalReason: 'sign_in_not_me',
    targetKind: 'account',
    targetUserId: PERSON,
    targetOrgId: null,
    organizationName: null,
    targetObjectId: null,
    source: null,
    family: null,
    params: null,
    outcome: 'would_have',
    whyNot: 'record_only',
    modeAtDecision: 'record_only',
    armedAtDecision: false,
    expiresAt: '2026-12-04T12:00:00.000Z',
    inForce: false,
    appliedAt: null,
    applyFailures: 0,
    undoneAt: null,
    undoneBy: null,
    lapsedAt: null,
    ...over,
  };
}

function view(
  over: {
    allOff?: boolean;
    hostArmed?: boolean;
    epoch?: string | null;
    kinds?: Partial<Record<AutoResponseKind, Partial<AutoResponseListKind>>>;
    responses?: AutoResponseRecordRow[];
  } = {},
): AutoResponseConsoleView {
  const list: AutoResponseListView = {
    generatedAt: '2026-11-28T12:00:00.000Z',
    clusterEpoch: over.epoch === undefined ? '7000000000000000001:1' : over.epoch,
    state: {
      allOff: over.allOff ?? false,
      allOffAt: null,
      allOffBy: null,
      allOffVia: null,
      allOffReleasedAt: null,
      caps: { ...AUTO_RESPONSE_STATE_CAP_DEFAULTS },
      lastSweepAt: null,
      lastSweep: null,
    },
    kinds: AUTO_RESPONSE_KINDS.map((k) => kind(k, over.kinds?.[k])),
    evidence: [],
    responses: over.responses ?? [],
    responsesTruncated: false,
    changes: [
      {
        id: '0e000000-0000-4000-8000-000000000001',
        changedAt: '2026-11-27T10:00:00.000Z',
        via: 'console',
        actorUserId: ADMIN,
        name: 'mode',
        kind: 'require_code_after_not_me',
        oldValue: 'off',
        newValue: 'record_only',
        stepUpAt: null,
        reviewRef: null,
      },
    ],
    changesTruncated: false,
    latestChanges: [],
  };
  return {
    list,
    hostArmed: over.hostArmed ?? false,
    names: { [PERSON]: 'Pat Example', [ADMIN]: 'Sam Admin' },
  };
}

const pressed = (message: string, changedNow = true) => ({
  ok: true,
  data: { changed: changedNow, refused: null, message },
});

function rowOf(k: AutoResponseKind) {
  return screen.getAllByRole('row').find((r) => r.getAttribute('data-kind') === k)!;
}

beforeEach(() => {
  for (const f of [
    h.read,
    h.allOff,
    h.release,
    h.mode,
    h.resume,
    h.cap,
    h.undo,
    h.undoAll,
    h.ensure,
  ]) {
    f.mockReset();
  }
  h.read.mockResolvedValue({ ok: true, view: view() });
  h.ensure.mockResolvedValue(true);
  for (const t of Object.values(h.toast)) t.mockReset();
});

describe('the state in plain words', () => {
  it('says all-off, the host setting and the epoch', () => {
    render(<AutoResponsePanel initial={view()} timeZone={null} />);
    expect(screen.getByText(W.allOffOff)).toBeInTheDocument();
    expect(screen.getByText(W.hostNotArmed)).toBeInTheDocument();
    expect(screen.getByText(W.epochNotOn)).toBeInTheDocument();
  });

  it('says when all-off is pressed and the host is armed', () => {
    render(<AutoResponsePanel initial={view({ allOff: true, hostArmed: true })} timeZone={null} />);
    expect(screen.getByText(W.allOffOn)).toBeInTheDocument();
    expect(screen.getByText(W.hostArmed)).toBeInTheDocument();
  });

  it('says when the epoch changed since an on, or cannot be read', () => {
    const { unmount } = render(
      <AutoResponsePanel
        initial={view({
          kinds: { require_code_after_not_me: { mode: 'on', modeEpoch: '7000000000000000001:0' } },
        })}
        timeZone={null}
      />,
    );
    expect(screen.getByText(W.epochChanged)).toBeInTheDocument();
    unmount();
    render(
      <AutoResponsePanel
        initial={view({
          epoch: null,
          kinds: { require_code_after_not_me: { mode: 'on', modeEpoch: '7000000000000000001:1' } },
        })}
        timeZone={null}
      />,
    );
    expect(screen.getByText(W.epochUnreadable)).toBeInTheDocument();
  });

  it('shows a runaway under an hour old, one in the future, and a trip', () => {
    render(
      <AutoResponsePanel
        initial={view({
          kinds: {
            keep_restore_point: { runawayAt: '2026-11-28T11:30:00.000Z' },
            pause_auto_delete: { runawayAt: '2026-11-28T12:30:00.000Z' },
            slow_public_source: {
              mode: 'on',
              trippedAt: '2026-11-28T11:00:00.000Z',
              trippedCap: 'cap_kind_hour',
            },
          },
        })}
        timeZone={null}
      />,
    );
    expect(screen.getByText(W.runawayBanner)).toBeInTheDocument();
    expect(screen.getByText(W.runawayFuture)).toBeInTheDocument();
    expect(screen.getByText(W.trippedBanner)).toBeInTheDocument();
  });

  it('says each kind by name, its mode and its days of record only', () => {
    render(
      <AutoResponsePanel
        initial={view({
          kinds: {
            prove_again_new_place: {
              mode: 'record_only',
              recordOnlySince: '2026-11-25T12:00:00.000Z',
              recordOnlyDays: 3,
            },
          },
        })}
        timeZone={null}
      />,
    );
    const row = rowOf('prove_again_new_place');
    expect(
      within(row).getByText(AUTO_RESPONSE_KIND_NAME.prove_again_new_place),
    ).toBeInTheDocument();
    expect(within(row).getByText('Record only')).toBeInTheDocument();
    expect(within(row).getByText(W.dayOf(3))).toBeInTheDocument();
  });

  it('a read that failed says so, in words', () => {
    render(<AutoResponsePanel initial={null} timeZone={null} />);
    expect(screen.getByText(W.readFailed)).toBeInTheDocument();
  });
});

describe('turn all automatic response off', () => {
  it('is one press: no dialog, no code, and its answer is shown at once', async () => {
    let finish: (v: unknown) => void = () => undefined;
    h.allOff.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    // The list is read again after the press; here that read never answers.
    h.read.mockImplementation(() => new Promise(() => undefined));
    render(<AutoResponsePanel initial={view()} timeZone={null} />);
    const button = screen.getByRole('button', { name: W.turnAllOff });
    expect(button).toHaveAttribute('data-needs-code', 'no');
    await userEvent.click(button);
    expect(h.allOff).toHaveBeenCalledTimes(1);
    expect(h.allOff).toHaveBeenCalledWith();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    finish(pressed(W.turnAllOffDone));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(W.turnAllOffDone));
    // The state turns at once, before the list is read again.
    expect(screen.getByText(W.allOffOn)).toBeInTheDocument();
    expect(h.ensure).not.toHaveBeenCalled();
  });

  it('a press that did not answer says how else to turn it off', async () => {
    h.allOff.mockResolvedValue({
      ok: false,
      error: { code: 'internal_error', message: W.failedOff },
    });
    render(<AutoResponsePanel initial={view()} timeZone={null} />);
    await userEvent.click(screen.getByRole('button', { name: W.turnAllOff }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(W.failedOff));
    expect(screen.getByText(W.allOffOff)).toBeInTheDocument();
  });
});

describe('what asks first', () => {
  it('turning back on asks for ARM, and a fresh code in place', async () => {
    h.release
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'forbidden', message: W.stepUpAgain, details: { reason: 'aal2_required' } },
      })
      .mockResolvedValueOnce(pressed(W.recorded));
    render(<AutoResponsePanel initial={view({ allOff: true })} timeZone={null} />);
    const back = screen.getByRole('button', { name: W.turnBackOn });
    expect(back).toHaveAttribute('data-needs-code', 'yes');
    await userEvent.click(back);
    const dialog = screen.getByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: W.turnBackOn });
    expect(confirm).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText(W.typeWord('ARM')), 'arm');
    expect(confirm).toBeDisabled();
    await userEvent.clear(within(dialog).getByLabelText(W.typeWord('ARM')));
    await userEvent.type(within(dialog).getByLabelText(W.typeWord('ARM')), 'ARM');
    await userEvent.click(confirm);
    await waitFor(() => expect(h.release).toHaveBeenCalledTimes(2));
    expect(h.ensure).toHaveBeenCalledTimes(1);
    expect(h.release).toHaveBeenLastCalledWith({ confirm: 'ARM' });
  });

  it('a code that is not given sends nothing more', async () => {
    h.release.mockResolvedValue({
      ok: false,
      error: { code: 'forbidden', message: W.stepUpAgain, details: { reason: 'aal2_required' } },
    });
    h.ensure.mockResolvedValue(false);
    render(<AutoResponsePanel initial={view({ allOff: true })} timeZone={null} />);
    await userEvent.click(screen.getByRole('button', { name: W.turnBackOn }));
    const dialog = screen.getByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText(W.typeWord('ARM')), 'ARM');
    await userEvent.click(within(dialog).getByRole('button', { name: W.turnBackOn }));
    await waitFor(() => expect(h.ensure).toHaveBeenCalledTimes(1));
    expect(h.release).toHaveBeenCalledTimes(1);
  });

  it('switching a kind on asks for its name typed out and a review; the refusal is said in words', async () => {
    h.mode.mockResolvedValue({
      ok: true,
      data: {
        changed: false,
        refused: 'record_only_too_short',
        message: 'This kind has not been record only for 7 full days yet.',
      },
    });
    render(
      <AutoResponsePanel
        initial={view({
          kinds: {
            hold_invites_after_not_me: {
              mode: 'record_only',
              recordOnlySince: '2026-11-25T12:00:00.000Z',
              recordOnlyDays: 3,
            },
          },
        })}
        timeZone={null}
      />,
    );
    await userEvent.click(
      within(rowOf('hold_invites_after_not_me')).getByRole('button', { name: W.switchOn }),
    );
    const dialog = screen.getByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: W.switchOn });
    await userEvent.type(
      within(dialog).getByLabelText(`${W.typeKind}: hold_invites_after_not_me`),
      'hold_invites_after_not_me',
    );
    expect(confirm).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText(W.reviewRef), 'REVIEW-0001');
    await userEvent.click(confirm);
    await waitFor(() =>
      expect(h.mode).toHaveBeenCalledWith({
        kind: 'hold_invites_after_not_me',
        from: 'record_only',
        to: 'on',
        typedKind: 'hold_invites_after_not_me',
        reviewRef: 'REVIEW-0001',
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'This kind has not been record only for 7 full days yet.',
      ),
    );
  });

  it('offers no switch-on when the epoch cannot be read', () => {
    render(
      <AutoResponsePanel
        initial={view({
          epoch: null,
          kinds: { hold_invites_after_not_me: { mode: 'record_only' } },
        })}
        timeZone={null}
      />,
    );
    const row = rowOf('hold_invites_after_not_me');
    expect(within(row).queryByRole('button', { name: W.switchOn })).not.toBeInTheDocument();
    expect(within(row).getByText(W.noEpochForOn)).toBeInTheDocument();
  });

  it('undo everything asks for UNDO', async () => {
    h.undoAll.mockResolvedValue({
      ok: true,
      data: { changed: true, refused: null, message: W.recorded, undone: 2 },
    });
    render(
      <AutoResponsePanel
        initial={view({ kinds: { pause_auto_delete: { mode: 'record_only', inForce: 2 } } })}
        timeZone={null}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: W.undoAll }));
    const dialog = screen.getByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText(W.typeWord('UNDO')), 'UNDO');
    await userEvent.click(within(dialog).getByRole('button', { name: W.undoAll }));
    await waitFor(() => expect(h.undoAll).toHaveBeenCalledWith({ confirm: 'UNDO' }));
  });
});

describe('one tap, or a code', () => {
  it('off to record only, and lowering, are one tap; a preservation lowering is marked as needing a code', async () => {
    h.mode.mockResolvedValue(pressed(W.recorded));
    render(
      <AutoResponsePanel
        initial={view({
          kinds: {
            keep_restore_point: { mode: 'record_only' },
            prove_again_export_burst: { mode: 'record_only' },
          },
        })}
        timeZone={null}
      />,
    );
    const start = within(rowOf('slow_public_source')).getByRole('button', {
      name: W.startRecordOnly,
    });
    expect(start).toHaveAttribute('data-needs-code', 'no');
    expect(
      within(rowOf('prove_again_export_burst')).getByRole('button', { name: W.turnOff }),
    ).toHaveAttribute('data-needs-code', 'no');
    expect(
      within(rowOf('keep_restore_point')).getByRole('button', { name: W.turnOff }),
    ).toHaveAttribute('data-needs-code', 'yes');
    await userEvent.click(start);
    expect(h.mode).toHaveBeenCalledWith({
      kind: 'slow_public_source',
      from: 'off',
      to: 'record_only',
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('a tripped kind offers Resume, marked as needing a code', () => {
    render(
      <AutoResponsePanel
        initial={view({
          kinds: {
            slow_public_source: {
              mode: 'on',
              trippedAt: '2026-11-28T11:00:00.000Z',
              trippedCap: 'cap_pool',
            },
          },
        })}
        timeZone={null}
      />,
    );
    expect(
      within(rowOf('slow_public_source')).getByRole('button', { name: W.resume }),
    ).toHaveAttribute('data-needs-code', 'yes');
  });

  it('a limit says whether its change needs a code', async () => {
    render(<AutoResponsePanel initial={view()} timeZone={null} />);
    await userEvent.click(
      screen.getByRole('button', {
        name: `${W.raise} Actions an hour of ${AUTO_RESPONSE_KIND_NAME.slow_public_source}`,
      }),
    );
    const dialog = screen.getByRole('dialog');
    const input = within(dialog).getByLabelText('New value');
    await userEvent.clear(input);
    await userEvent.type(
      input,
      String(AUTO_RESPONSE_KIND_CAP_DEFAULTS.slow_public_source.per_hour + 1),
    );
    expect(within(dialog).getByText(new RegExp(W.stepUp))).toBeInTheDocument();
    await userEvent.clear(input);
    await userEvent.type(
      input,
      String(AUTO_RESPONSE_KIND_CAP_DEFAULTS.slow_public_source.per_hour - 1),
    );
    expect(within(dialog).getByText(new RegExp(W.noCode))).toBeInTheDocument();
  });

  it("undo on a row: a restriction's is one tap, a preservation's needs a code", () => {
    render(
      <AutoResponsePanel
        initial={view({
          responses: [
            record({ outcome: 'acted', whyNot: null, inForce: true }),
            record({
              id: '0d000000-0000-4000-8000-000000000002',
              kind: 'pause_auto_delete',
              targetKind: 'organization',
              targetUserId: null,
              targetOrgId: '0b000000-0000-4000-8000-000000000001',
              organizationName: 'Example School',
              outcome: 'acted',
              whyNot: null,
              inForce: true,
            }),
          ],
        })}
        timeZone={null}
      />,
    );
    const undos = screen.getAllByRole('button', { name: W.undo });
    expect(undos.map((b) => b.getAttribute('data-needs-code'))).toEqual(['no', 'yes']);
  });
});

describe('the record', () => {
  it('names people by their name now, and says the outcome in words', () => {
    render(<AutoResponsePanel initial={view({ responses: [record()] })} timeZone={null} />);
    const table = screen.getByRole('region', { name: W.record });
    expect(within(table).getByText('Pat Example')).toBeInTheDocument();
    expect(within(table).getByText('Would have acted · not done: record only')).toBeInTheDocument();
    expect(table.textContent).not.toMatch(/@/);
    expect(table.textContent).not.toContain(PERSON);
  });

  it("an account whose name cannot be read is 'an account'; the changes name the admin", () => {
    render(
      <AutoResponsePanel
        initial={{ ...view({ responses: [record()] }), names: { [ADMIN]: 'Sam Admin' } }}
        timeZone={null}
      />,
    );
    const table = screen.getByRole('region', { name: W.record });
    expect(within(table).getByText(W.anAccount)).toBeInTheDocument();
    expect(screen.getByRole('list', { name: W.changes }).textContent).toContain('by Sam Admin');
  });
});
