import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  PERMISSIONS,
  PERMISSION_META,
  hasPermission,
  isPlatformManagedPermission,
  type Permission,
} from '@stockpilot/core';

// B40, slice 9: a permission box saves as it is clicked. When the save got no
// answer (offline, a dropped connection, a server that failed before
// answering) the box kept its spinner and the "Saving…" toast stayed up, and
// nothing was said. The save may have reached the server, so the screen cannot
// say which value is held: it says so in the owner's sentence, and the box is
// shown TICKED when either the value it had or the value just chosen was
// ticked, so the screen never shows less access than the server may hold.

// The real unstable_rethrow is kept so isControlFlow recognises a redirect.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
}));
vi.mock('sonner', () => ({
  toast: { loading: vi.fn(), success: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
}));
vi.mock('@/server/actions/permissions', () => ({
  setRolePermissionOverrideAction: vi.fn(),
  setUserPermissionOverrideAction: vi.fn(),
  applyAuditorPresetAction: vi.fn(),
}));

import { toast } from 'sonner';

import { AUDITOR_PRESET_PERMISSIONS } from '@/lib/auditor-preset';
import {
  applyAuditorPresetAction,
  setRolePermissionOverrideAction,
  setUserPermissionOverrideAction,
} from '@/server/actions/permissions';
import {
  offline,
  outOfDate,
  recordEscapedRejections,
  signInRedirect,
} from '@/test/rejected-request';

import { RolePermissionMatrix } from './role-permission-matrix';

const UNCONFIRMED =
  "We couldn't confirm that the permission was saved. Reload the page to see the permissions before trying again.";
const OUT_OF_DATE =
  'StockPilot was updated since this page was opened, so nothing was changed. Reload the page, then try again.';
/** The save toast every box shares ("Saving…", "Saved", a refusal). */
const TOAST = { id: 'perm-save' };
/** The sentence has a toast of its own, so a later save does not replace it. */
const SAID = { id: 'perm-unconfirmed' };

const editable = PERMISSIONS.filter((p) => !isPlatformManagedPermission(p));
/** A permission a viewer does not hold by default: its box starts unticked. */
const NOT_HELD = editable.find((p) => !hasPermission('viewer', p))!;
/** A permission a viewer holds by default: its box starts ticked. */
const HELD = editable.find((p) => hasPermission('viewer', p))!;

const roleBox = (perm: Permission) =>
  screen.getByRole('checkbox', { name: `Viewer — ${PERMISSION_META[perm].label}` });
const userBox = (perm: Permission) =>
  within(screen.getByRole('region', { name: 'Permissions for Vera Example' })).getByRole(
    'checkbox',
    { name: `Vera Example — ${PERMISSION_META[perm].label}` },
  );

function renderMatrix() {
  return render(
    <RolePermissionMatrix
      roleOverrides={[]}
      userOverrides={[]}
      members={[{ userId: 'u-9', name: 'Vera Example', role: 'viewer' }]}
    />,
  );
}

/** The box is no longer saving: no spinner, and it can be pressed again. */
async function expectNotBusy(box: HTMLElement) {
  await waitFor(() => expect(box).not.toHaveAttribute('aria-busy'));
  expect(screen.queryByLabelText(/^Saving /u)).toBeNull();
}

/** A timer turn, so a rejection nobody handled has been reported. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const escaped = recordEscapedRejections();

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a role permission box when the save gets no answer', () => {
  it('ticking: says the save could not be confirmed, and the box is shown ticked', async () => {
    vi.mocked(setRolePermissionOverrideAction).mockRejectedValueOnce(offline());
    renderMatrix();
    const box = roleBox(NOT_HELD);
    expect(box).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(box);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(UNCONFIRMED, SAID));
    await expectNotBusy(box);
    expect(box).toHaveAttribute('aria-checked', 'true');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('unticking: says the save could not be confirmed, and the box is still shown ticked', async () => {
    vi.mocked(setRolePermissionOverrideAction).mockRejectedValueOnce(offline());
    renderMatrix();
    const box = roleBox(HELD);
    expect(box).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(box);
    expect(setRolePermissionOverrideAction).toHaveBeenCalledWith({
      role: 'viewer',
      permission: HELD,
      granted: false,
    });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(UNCONFIRMED, SAID));
    await expectNotBusy(box);
    expect(box).toHaveAttribute('aria-checked', 'true');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('the sentence has its own toast: the Saving toast comes down, and a later save of another box leaves the sentence up', async () => {
    vi.mocked(setRolePermissionOverrideAction)
      .mockRejectedValueOnce(offline())
      .mockResolvedValueOnce({ ok: true, data: null } as never);
    renderMatrix();
    const first = roleBox(NOT_HELD);
    fireEvent.click(first);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(UNCONFIRMED, SAID));
    await expectNotBusy(first);
    // "Saving…" is on the shared toast, which the sentence no longer replaces.
    expect(toast.dismiss).toHaveBeenCalledTimes(1);
    expect(toast.dismiss).toHaveBeenCalledWith('perm-save');

    const second = roleBox(HELD);
    fireEvent.click(second);
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Saved', { id: 'perm-save', duration: 1500 }),
    );
    await expectNotBusy(second);
    // Nothing since has used the sentence's toast or taken it down.
    const ids = [toast.loading, toast.success, toast.error].flatMap((fn) =>
      vi.mocked(fn).mock.calls.map((call) => (call[1] as { id?: string } | undefined)?.id),
    );
    expect(ids.filter((id) => id === 'perm-unconfirmed')).toHaveLength(1);
    expect(toast.dismiss).toHaveBeenCalledTimes(1);
    expect(toast.dismiss).not.toHaveBeenCalledWith('perm-unconfirmed');
    expect(toast.dismiss).not.toHaveBeenCalledWith();
    // The first box is still shown ticked.
    expect(first).toHaveAttribute('aria-checked', 'true');
  });

  it('on a page older than the server: says nothing was changed and to reload, and the box is as it was', async () => {
    vi.mocked(setRolePermissionOverrideAction).mockRejectedValueOnce(outOfDate());
    renderMatrix();
    const box = roleBox(NOT_HELD);
    fireEvent.click(box);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(OUT_OF_DATE, SAID));
    await expectNotBusy(box);
    expect(box).toHaveAttribute('aria-checked', 'false');
  });

  it('on the way to sign-in: says nothing, takes the Saving toast down, and the spinner ends', async () => {
    vi.mocked(setRolePermissionOverrideAction).mockRejectedValueOnce(signInRedirect());
    renderMatrix();
    const box = roleBox(HELD);
    fireEvent.click(box);
    expect(toast.loading).toHaveBeenCalledWith('Saving…', TOAST);
    await waitFor(() => expect(toast.dismiss).toHaveBeenCalledWith('perm-save'));
    await expectNotBusy(box);
    // Never less than the server may hold, here too.
    expect(box).toHaveAttribute('aria-checked', 'true');
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    await settle();
    expect(escaped).toEqual([]);
  });

  it('a refused save still shows the server’s words and puts the box back', async () => {
    vi.mocked(setRolePermissionOverrideAction).mockResolvedValueOnce({
      ok: false,
      error: { code: 'forbidden', message: 'Only an owner or admin can change permissions.' },
    } as never);
    renderMatrix();
    const box = roleBox(NOT_HELD);
    fireEvent.click(box);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Only an owner or admin can change permissions.',
        TOAST,
      ),
    );
    await expectNotBusy(box);
    expect(box).toHaveAttribute('aria-checked', 'false');
    expect(toast.dismiss).not.toHaveBeenCalled();
  });
});

describe('a member’s permission box when the save gets no answer', () => {
  it('ticking: says the save could not be confirmed, and the box is shown ticked', async () => {
    vi.mocked(setUserPermissionOverrideAction).mockRejectedValueOnce(offline());
    renderMatrix();
    const box = userBox(NOT_HELD);
    expect(box).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(box);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(UNCONFIRMED, SAID));
    await expectNotBusy(box);
    expect(box).toHaveAttribute('aria-checked', 'true');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('unticking: says the save could not be confirmed, and the box is still shown ticked', async () => {
    vi.mocked(setUserPermissionOverrideAction).mockRejectedValueOnce(offline());
    renderMatrix();
    const box = userBox(HELD);
    expect(box).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(box);
    expect(setUserPermissionOverrideAction).toHaveBeenCalledWith({
      userId: 'u-9',
      permission: HELD,
      granted: false,
    });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(UNCONFIRMED, SAID));
    await expectNotBusy(box);
    expect(box).toHaveAttribute('aria-checked', 'true');
  });

  it('on a page older than the server: says nothing was changed and to reload, and the box is as it was', async () => {
    vi.mocked(setUserPermissionOverrideAction).mockRejectedValueOnce(outOfDate());
    renderMatrix();
    const box = userBox(HELD);
    fireEvent.click(box);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(OUT_OF_DATE, SAID));
    await expectNotBusy(box);
    expect(box).toHaveAttribute('aria-checked', 'true');
  });

  it('on the way to sign-in: says nothing, takes the Saving toast down, and the spinner ends', async () => {
    vi.mocked(setUserPermissionOverrideAction).mockRejectedValueOnce(signInRedirect());
    renderMatrix();
    const box = userBox(NOT_HELD);
    fireEvent.click(box);
    await waitFor(() => expect(toast.dismiss).toHaveBeenCalledWith('perm-save'));
    await expectNotBusy(box);
    expect(toast.error).not.toHaveBeenCalled();
    await settle();
    expect(escaped).toEqual([]);
  });
});

describe('Apply Auditor preset when the request gets no answer', () => {
  /** The viewer column, one value per permission. */
  const viewerColumn = () => PERMISSIONS.map((p) => roleBox(p).getAttribute('aria-checked'));
  const presetButton = () => screen.getByRole('button', { name: 'Apply Auditor preset' });

  beforeEach(() => {
    // The test DOM has no window.confirm; the button asks before it sends.
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    );
  });

  it('says the save could not be confirmed, shows every preset box ticked, and can be pressed again', async () => {
    vi.mocked(applyAuditorPresetAction).mockRejectedValueOnce(offline());
    renderMatrix();
    // The preset would tick at least one box that is not ticked now.
    expect(AUDITOR_PRESET_PERMISSIONS.some((p) => !hasPermission('viewer', p))).toBe(true);
    const before = viewerColumn();
    fireEvent.click(presetButton());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(UNCONFIRMED, SAID));
    await waitFor(() => expect(presetButton()).toBeEnabled());
    // The preset may have been applied, so the boxes it grants are shown
    // ticked (never less than the server may hold); the others are as before.
    const preset = new Set<Permission>(AUDITOR_PRESET_PERMISSIONS);
    expect(viewerColumn()).toEqual(PERMISSIONS.map((p, i) => (preset.has(p) ? 'true' : before[i])));
    expect(toast.dismiss).toHaveBeenCalledWith('perm-save');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('on a page older than the server: says nothing was changed and to reload', async () => {
    vi.mocked(applyAuditorPresetAction).mockRejectedValueOnce(outOfDate());
    renderMatrix();
    const before = viewerColumn();
    fireEvent.click(presetButton());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(OUT_OF_DATE, SAID));
    await waitFor(() => expect(presetButton()).toBeEnabled());
    // Nothing was sent, so the boxes are as they were.
    expect(viewerColumn()).toEqual(before);
  });

  it('on the way to sign-in: says nothing, takes the toast down, and the button is free', async () => {
    vi.mocked(applyAuditorPresetAction).mockRejectedValueOnce(signInRedirect());
    renderMatrix();
    fireEvent.click(presetButton());
    await waitFor(() => expect(toast.dismiss).toHaveBeenCalledWith('perm-save'));
    await waitFor(() => expect(presetButton()).toBeEnabled());
    expect(toast.error).not.toHaveBeenCalled();
    await settle();
    expect(escaped).toEqual([]);
  });
});
