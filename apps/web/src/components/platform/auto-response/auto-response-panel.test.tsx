import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AUTO_RESPONSE_ALL_OFF_EVENT,
  AUTO_RESPONSE_KINDS,
  AUTO_RESPONSE_KIND_CAP_DEFAULTS,
  AUTO_RESPONSE_KIND_NAME,
  AUTO_RESPONSE_STATE_CAP_DEFAULTS,
  AUTO_RESPONSE_WORDS as W,
  type AutoResponseChange,
  type AutoResponseKind,
  type AutoResponseListKind,
  type AutoResponseListView,
  type AutoResponseRecordRow,
  type AutoResponseUnreadableRow,
} from '@stockpilot/core';

/**
 * Automatic response on the console's Security page (part 5, stage 5).
 * Pinned: the state in plain words (all-off, the host setting, the database
 * epoch), each kind's mode and flags; "Turn all automatic response off" is NOT
 * here (it is above, outside the read: auto-response-off-control.tsx), and
 * when it is pressed the state line turns at once; a read that fails keeps the
 * filters (applied in the database's read) and a Try again; a row that could
 * not be read says so in its place and the rest shows; turning back on, switching a kind on and undoing everything each ask for
 * their typed word first and a fresh code in place when the press says so;
 * the one-tap and the code-needing controls are marked as such; the record
 * names people by name, never an address. Made-up ids and names only.
 */

const PERSON = '0c000000-0000-4000-8000-000000000001';
const ADMIN = '0c000000-0000-4000-8000-000000000002';
const ROW = '0d000000-0000-4000-8000-000000000001';

const h = vi.hoisted(() => ({
  read: vi.fn(),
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
    responses?: Array<AutoResponseRecordRow | AutoResponseUnreadableRow>;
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
  for (const f of [h.read, h.release, h.mode, h.resume, h.cap, h.undo, h.undoAll, h.ensure]) {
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

  it('a read that failed says so, keeps the filters, and offers Try again', async () => {
    h.read.mockResolvedValue({ ok: false });
    render(<AutoResponsePanel initial={null} timeZone={null} />);
    expect(screen.getByText(W.readFailed)).toBeInTheDocument();
    // The filters are there, applied in the database's read.
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Kind' }),
      'slow_public_source',
    );
    await waitFor(() =>
      expect(h.read).toHaveBeenCalledWith({ kind: 'slow_public_source', outcome: null, limit: 50 }),
    );
    expect(screen.getByRole('combobox', { name: 'Kind' })).toHaveValue('slow_public_source');
    h.read.mockResolvedValue({ ok: true, view: view() });
    await userEvent.click(screen.getByRole('button', { name: W.tryAgain }));
    await waitFor(() => expect(screen.getByText(W.allOffOff)).toBeInTheDocument());
  });

  it('a flood of one kind in the newest rows: the outcome filter asks the database, so an older row of another kind is found', async () => {
    const flood = Array.from({ length: 50 }, (_, i) =>
      record({
        id: `0d000000-0000-4000-8000-${String(i + 100).padStart(12, '0')}`,
        kind: 'slow_public_source',
        targetKind: 'source',
        targetUserId: null,
        source: 'a'.repeat(64),
      }),
    );
    const older = record({
      id: '0d000000-0000-4000-8000-000000000999',
      kind: 'pause_auto_delete',
      decidedAt: '2026-11-20T12:00:00.000Z',
      outcome: 'acted',
      whyNot: null,
      inForce: true,
    });
    h.read.mockResolvedValue({ ok: true, view: view({ responses: [older] }) });
    render(<AutoResponsePanel initial={view({ responses: flood })} timeZone={null} />);
    // The kind's name shows in the kinds' table; in the record, not yet.
    const named = () => screen.getAllByText(AUTO_RESPONSE_KIND_NAME.pause_auto_delete).length;
    const before = named();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Outcome' }), 'acted');
    await waitFor(() =>
      expect(h.read).toHaveBeenCalledWith({ kind: null, outcome: 'acted', limit: 50 }),
    );
    await waitFor(() => expect(named()).toBe(before + 1));
  });

  it('does not hold the off switch: it is drawn above, outside this read', () => {
    render(<AutoResponsePanel initial={view()} timeZone={null} />);
    expect(screen.queryByRole('button', { name: W.turnAllOff })).not.toBeInTheDocument();
  });
});

describe('when the off switch above is pressed', () => {
  it('the state line turns at once, then the list is read again', async () => {
    h.read.mockImplementation(() => new Promise(() => undefined));
    render(<AutoResponsePanel initial={view()} timeZone={null} />);
    expect(screen.getByText(W.allOffOff)).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(new CustomEvent(AUTO_RESPONSE_ALL_OFF_EVENT));
    });
    expect(screen.getByText(W.allOffOn)).toBeInTheDocument();
    await waitFor(() => expect(h.read).toHaveBeenCalledTimes(1));
  });
});

describe('a row that cannot be read', () => {
  it('says so in its place; the rest of the record shows', () => {
    render(
      <AutoResponsePanel
        initial={view({
          responses: [
            { unreadable: true, id: '0d000000-0000-4000-8000-0000000000aa' },
            record(),
            { unreadable: true, id: null },
          ],
        })}
        timeZone={null}
      />,
    );
    expect(screen.getAllByText(W.rowUnreadable)).toHaveLength(2);
    expect(screen.getByText('Pat Example')).toBeInTheDocument();
  });

  it("an organization's name of 150 emoji shows, isolated in <bdi>", () => {
    const name = '\u{1F600}'.repeat(150);
    render(
      <AutoResponsePanel
        initial={view({
          responses: [
            record({
              kind: 'hold_invites_after_not_me',
              targetKind: 'invite_set',
              targetOrgId: '0e000000-0000-4000-8000-0000000000b1',
              organizationName: name,
            }),
            record({
              id: '0d000000-0000-4000-8000-0000000000b2',
              kind: 'pause_auto_delete',
              targetKind: 'organization',
              targetUserId: null,
              targetOrgId: '0e000000-0000-4000-8000-0000000000b1',
              organizationName: name,
            }),
          ],
        })}
        timeZone={null}
      />,
    );
    const cell = screen.getByText(name);
    expect(cell.tagName).toBe('BDI');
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

  it('each direction of the all-off switch has its own title in the changes list', () => {
    const base = view();
    const change = (id: string, oldValue: boolean, newValue: boolean): AutoResponseChange => ({
      changedAt: '2026-11-27T10:00:00.000Z',
      via: 'console',
      actorUserId: ADMIN,
      stepUpAt: null,
      reviewRef: null,
      id,
      name: 'all_off',
      kind: null,
      oldValue,
      newValue,
    });
    render(
      <AutoResponsePanel
        initial={{
          ...base,
          list: {
            ...base.list,
            changes: [
              change('0e000000-0000-4000-8000-000000000011', false, true),
              change('0e000000-0000-4000-8000-000000000012', true, false),
            ],
          },
        }}
        timeZone={null}
      />,
    );
    const text = screen.getByRole('list', { name: W.changes }).textContent ?? '';
    expect(text).toContain('All automatic response turned off, by');
    expect(text).toContain('All automatic response allowed again, by');
    expect(text).not.toContain('pressed');
    expect(text).not.toContain('released');
  });
});
