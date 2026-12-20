import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  refresh: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  recover: vi.fn(),
  ensure: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: h.refresh, push: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { success: h.success, error: h.error } }));
vi.mock('@/components/auth/step-up-modal', () => ({
  useStepUp: () => ({ ensure: h.ensure, modal: null }),
}));
vi.mock('@/server/actions/platform/users', () => ({
  disableUserAccountAction: vi.fn(),
  reenableUserAccountAction: vi.fn(),
  sendUserPasswordResetAction: vi.fn(),
}));
vi.mock('@/server/actions/platform/permission-exceptions', () => ({
  setOrderItemsAccessAction: vi.fn(),
}));
vi.mock('@/server/actions/platform/account-recovery', () => ({
  recoverAccountAccessAction: (...a: unknown[]) => h.recover(...a),
}));

import { UserActionsMenu } from './user-actions-menu';

const USER_ID = '11111111-1111-1111-1111-111111111111';
const EMAIL = 'target@example.test';

beforeAll(() => {
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false;
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {};
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {};
});

beforeEach(() => {
  vi.clearAllMocks();
  h.ensure.mockResolvedValue(true);
});

function renderMenu(over: { email?: string | null; protectedAdmin?: boolean } = {}) {
  return render(
    <UserActionsMenu
      userId={USER_ID}
      email={over.email === undefined ? EMAIL : over.email}
      disabledAt={null}
      protectedAdmin={over.protectedAdmin ?? false}
    />,
  );
}

async function openDialog() {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  await user.click(screen.getByRole('button', { name: /user actions/i }));
  await user.click(await screen.findByRole('menuitem', { name: /recover account access/i }));
  await screen.findByRole('dialog');
  return user;
}

describe('Recover account access on the Users tab', () => {
  it('is offered for an ordinary account', async () => {
    renderMenu();
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByRole('button', { name: /user actions/i }));
    expect(await screen.findByRole('menuitem', { name: /recover account access/i })).toBeTruthy();
  });

  it('is not offered for a platform administrator or an account with no address', async () => {
    const { unmount } = renderMenu({ protectedAdmin: true });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByRole('button', { name: /user actions/i }));
    await screen.findByRole('menu');
    expect(screen.queryByRole('menuitem', { name: /recover account access/i })).toBeNull();
    unmount();
    renderMenu({ email: null });
    await user.click(screen.getByRole('button', { name: /user actions/i }));
    await screen.findByRole('menu');
    expect(screen.queryByRole('menuitem', { name: /recover account access/i })).toBeNull();
  });

  it('says exactly what will happen', async () => {
    renderMenu();
    await openDialog();
    const dialog = screen.getByRole('dialog');
    const text = dialog.textContent ?? '';
    expect(text).toContain(EMAIL);
    expect(text).toContain('across every organization');
    expect(text).toContain('Remove every authenticator app and passkey');
    expect(text).toContain('Delete the account');
    expect(text).toContain('Sign the account out of every device');
    expect(text).toContain('Email the person');
    expect(text).toContain('audit');
    expect(text).toContain('The password is not changed');
    expect(text).toContain(
      'The email goes to this address, so check with the person that it is theirs before pressing.',
    );
  });

  it('arms the button only when the typed address is exact, and sends it with the account', async () => {
    h.recover.mockResolvedValue({
      ok: true,
      data: { message: 'Removed 1 authenticator.', complete: true, changed: true },
    });
    renderMenu();
    const user = await openDialog();
    const button = screen.getByRole('button', { name: 'Recover access' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    const field = screen.getByLabelText(/to confirm/i);
    await user.type(field, 'target@example');
    expect((button as HTMLButtonElement).disabled).toBe(true);
    await user.type(field, '.test');
    expect((button as HTMLButtonElement).disabled).toBe(false);
    await user.click(button);
    await waitFor(() =>
      expect(h.recover).toHaveBeenCalledWith({ targetUserId: USER_ID, confirmEmail: EMAIL }),
    );
    await waitFor(() => expect(h.success).toHaveBeenCalledWith('Removed 1 authenticator.'));
    expect(h.refresh).toHaveBeenCalled();
  });

  it('asks for the code in place on a stale second step, then presses once more', async () => {
    h.recover
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'forbidden', message: 'x', details: { reason: 'aal2_required' } },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { message: 'Done.', complete: true, changed: true },
      });
    renderMenu();
    const user = await openDialog();
    await user.type(screen.getByLabelText(/to confirm/i), EMAIL);
    await user.click(screen.getByRole('button', { name: 'Recover access' }));
    await waitFor(() => expect(h.recover).toHaveBeenCalledTimes(2));
    expect(h.ensure).toHaveBeenCalledTimes(1);
  });

  it('shows a refusal and keeps the dialog open', async () => {
    h.recover.mockResolvedValue({
      ok: false,
      error: { code: 'validation_error', message: 'That is not the address.' },
    });
    renderMenu();
    const user = await openDialog();
    await user.type(screen.getByLabelText(/to confirm/i), EMAIL);
    await user.click(screen.getByRole('button', { name: 'Recover access' }));
    await waitFor(() => expect(h.error).toHaveBeenCalledWith('That is not the address.'));
    expect(screen.queryByRole('dialog')).not.toBeNull();
  });

  it('a recovery that did not finish is shown as an error that names each gap', async () => {
    h.recover.mockResolvedValue({
      ok: true,
      data: { message: 'Removed 1 authenticator. The sessions could NOT be ended.', complete: false, changed: true },
    });
    renderMenu();
    const user = await openDialog();
    await user.type(screen.getByLabelText(/to confirm/i), EMAIL);
    await user.click(screen.getByRole('button', { name: 'Recover access' }));
    await waitFor(() =>
      expect(h.error).toHaveBeenCalledWith('Removed 1 authenticator. The sessions could NOT be ended.'),
    );
    expect(h.success).not.toHaveBeenCalled();
  });
});
