import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The organization tools' dialogs on an organization's security details
 * (S5-R2b part 2): which buttons each key and the rule offer, what each
 * dialog says (the key named by its name and display prefix only; what a
 * pause, a release, a revoke, the raise and the restore do, in the code's
 * own terms), the typed confirmation armed by the server's own rule and sent
 * AS TYPED, the step-up asked in place and the press made once more, and the
 * page read again after a press that changed something or found it out of
 * date. The actions are stubs here; their services and the real gate have
 * their own tests. Made-up organizations and keys only.
 */

const h = vi.hoisted(() => ({
  refresh: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  ensure: vi.fn(async () => true),
  pause: vi.fn(),
  release: vi.fn(),
  revoke: vi.fn(),
  require: vi.fn(),
  restore: vi.fn(),
}));

// The real unstable_rethrow, so a sign-in redirect is told from a failure.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: h.refresh }),
}));
vi.mock('sonner', () => ({ toast: { success: h.success, error: h.error } }));
vi.mock('@/components/auth/step-up-modal', () => ({
  useStepUp: () => ({ ensure: h.ensure, modal: null }),
}));
vi.mock('@/server/actions/platform/organization-tools', () => ({
  pauseOrgApiKeyAction: (...a: unknown[]) => h.pause(...a),
  releaseOrgApiKeyAction: (...a: unknown[]) => h.release(...a),
  revokeOrgApiKeyAction: (...a: unknown[]) => h.revoke(...a),
  requireOrgAuthenticatorAction: (...a: unknown[]) => h.require(...a),
  restoreOrgAuthenticatorRuleAction: (...a: unknown[]) => h.restore(...a),
}));

import { ApiKeyTools, AuthenticatorRuleTools, type KeyToolTarget } from './organization-tools';

const ORG = '0d100000-0000-4000-8000-000000000001';
const KEY = '0d100000-0000-4000-8000-0000000000a1';
const PREFIX = 'sk_live_0d1a0001';
const NAME = 'Example Learning Co';

const STEP_UP = {
  ok: false,
  error: {
    code: 'forbidden',
    message: 'Enter your authenticator code to continue.',
    details: { code: 'not_authorized', reason: 'aal2_required' },
  },
};

const DONE = (message: string) => ({ ok: true, data: { message, complete: true } });

beforeEach(() => {
  vi.clearAllMocks();
  h.ensure.mockResolvedValue(true);
  h.pause.mockResolvedValue(DONE('Key paused.'));
  h.release.mockResolvedValue(DONE('Key released.'));
  h.revoke.mockResolvedValue(DONE('Key revoked.'));
  h.require.mockResolvedValue(DONE('The rule is now Required for everyone.'));
  h.restore.mockResolvedValue(DONE('The rule is back to Optional.'));
});

function key(over: Partial<KeyToolTarget> = {}): KeyToolTarget {
  return {
    id: KEY,
    name: 'Warehouse sync',
    prefix: PREFIX,
    status: 'active',
    expiresAt: null,
    platformHold: null,
    platformPause: null,
    ...over,
  };
}

function renderKey(over: Partial<KeyToolTarget> = {}) {
  return render(
    <ApiKeyTools
      organizationId={ORG}
      organizationName={NAME}
      apiKey={key(over)}
      timeZone="America/Los_Angeles"
    />,
  );
}

/** Paused on the key row (0486), until released. */
const HELD: Partial<KeyToolTarget> = {
  status: 'paused',
  expiresAt: null,
  platformHold: { since: '2026-11-29T20:00:01.000Z', until: null, releaseOverdue: false },
};

/** Paused the earlier way (by its expiry). */
const PAUSED: Partial<KeyToolTarget> = {
  status: 'paused',
  expiresAt: '2026-11-29T20:00:00.000Z',
  platformPause: {
    since: '2026-11-29T20:00:01.000Z',
    previousExpiresAt: null,
    previousPassed: false,
  },
};

describe('the key tools: which buttons each key offers', () => {
  it('active: Pause and Revoke; paused by the platform (on the row, or the earlier way): Release and Revoke; expired: Revoke; revoked: none', () => {
    const names = () => screen.queryAllByRole('button').map((b) => b.textContent);
    const a = renderKey();
    expect(names()).toEqual(['Pause key', 'Revoke key']);
    a.unmount();
    const held = renderKey(HELD);
    expect(names()).toEqual(['Release key', 'Revoke key']);
    held.unmount();
    const p = renderKey(PAUSED);
    expect(names()).toEqual(['Release key', 'Revoke key']);
    p.unmount();
    const e = renderKey({ status: 'expired', expiresAt: '2026-11-01T00:00:00.000Z' });
    expect(names()).toEqual(['Revoke key']);
    e.unmount();
    renderKey({ status: 'revoked' });
    expect(names()).toEqual([]);
  });

  it('every button wraps its words (390 px)', () => {
    renderKey(PAUSED);
    for (const b of screen.getAllByRole('button'))
      expect(b.className).toContain('whitespace-normal');
  });
});

describe('Pause key (T4)', () => {
  it('names the key by name and prefix; says when it stops working, how long, that its expiry is kept, webhooks, and what the organization sees', async () => {
    const user = userEvent.setup();
    renderKey({ expiresAt: '2027-01-01T08:00:00.000Z' });
    await user.click(screen.getByRole('button', { name: 'Pause key' }));
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByRole('heading', { name: 'Pause this API key?' }),
    ).toBeInTheDocument();
    expect(dialog).toHaveTextContent(`This pauses Warehouse sync (${PREFIX}…) of ${NAME}.`);
    expect(dialog).toHaveTextContent(
      'The public API reads the key on every request and keeps no copy, so from its next request it answers "API key expired." A request already under way finishes.',
    );
    expect(within(dialog).getByRole('radiogroup', { name: 'How long' })).toBeInTheDocument();
    expect(
      within(dialog)
        .getAllByRole('radio')
        .map((r) => r.closest('label')?.textContent),
    ).toEqual(['Until released', '1 hour', '24 hours', '7 days']);
    expect(within(dialog).getByRole('radio', { name: 'Until released' })).toBeChecked();
    expect(dialog).toHaveTextContent(
      'A pause with an end is released automatically within about 5 minutes after it; until then the key stays refused. You can release it earlier here.',
    );
    expect(dialog).toHaveTextContent(
      'Its own expiry, 1 Jan 2027, 12:00 AM PST (1 Jan 2027, 08:00 UTC), is not changed.',
    );
    expect(dialog).toHaveTextContent(
      'Webhook subscriptions made with this key keep receiving events; this does not stop them.',
    );
    expect(dialog).toHaveTextContent(
      'The organization\'s admins are not told. Their own API keys list shows this key as "Paused by StockPilot", with when the pause started and when it ends, but not who paused it. They cannot lift the pause; they can still revoke the key.',
    );
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    expect(dialog.className).toContain('overflow-y-auto');
  });

  it('presses with the two ids and the length chosen (until released by default), then reads the page again', async () => {
    const user = userEvent.setup();
    renderKey();
    await user.click(screen.getByRole('button', { name: 'Pause key' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      'It has no expiry of its own, and the pause does not set one.',
    );
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Pause key' }));
    await waitFor(() =>
      expect(h.pause).toHaveBeenCalledWith({
        organizationId: ORG,
        keyId: KEY,
        length: 'until_released',
      }),
    );
    await waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1));
    expect(h.success).toHaveBeenCalledWith('Key paused.');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a length chosen: sent as its name, never a time', async () => {
    const user = userEvent.setup();
    renderKey();
    await user.click(screen.getByRole('button', { name: 'Pause key' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('radio', { name: '24 hours' }));
    await user.click(within(dialog).getByRole('button', { name: 'Pause key' }));
    await waitFor(() =>
      expect(h.pause).toHaveBeenCalledWith({ organizationId: ORG, keyId: KEY, length: '24h' }),
    );
  });

  it('a stale code: asks for it in place and presses once more', async () => {
    h.pause.mockResolvedValueOnce(STEP_UP);
    const user = userEvent.setup();
    renderKey();
    await user.click(screen.getByRole('button', { name: 'Pause key' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Pause key' }),
    );
    await waitFor(() => expect(h.pause).toHaveBeenCalledTimes(2));
    expect(h.ensure).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1));
  });

  it('a page that was out of date (the key changed meanwhile): said, the dialog closes and the page is read again', async () => {
    h.pause.mockResolvedValueOnce({
      ok: false,
      error: { code: 'conflict', message: 'It changed.', details: { code: 'changed' } },
    });
    const user = userEvent.setup();
    renderKey();
    await user.click(screen.getByRole('button', { name: 'Pause key' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Pause key' }),
    );
    await waitFor(() => expect(h.error).toHaveBeenCalledWith('It changed.'));
    await waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a refusal that is not about the page: said, the dialog stays, nothing refreshed', async () => {
    h.pause.mockResolvedValueOnce({
      ok: false,
      error: {
        code: 'internal_error',
        message: 'The database refused.',
        details: { code: 'write_failed' },
      },
    });
    const user = userEvent.setup();
    renderKey();
    await user.click(screen.getByRole('button', { name: 'Pause key' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Pause key' }),
    );
    await waitFor(() => expect(h.error).toHaveBeenCalledWith('The database refused.'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('a press that never got an answer: said', async () => {
    h.pause.mockRejectedValueOnce(new Error('Failed to fetch'));
    const user = userEvent.setup();
    renderKey();
    await user.click(screen.getByRole('button', { name: 'Pause key' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Pause key' }),
    );
    await waitFor(() =>
      expect(h.error).toHaveBeenCalledWith(
        'Could not reach the server. Reload this page to see whether anything changed.',
      ),
    );
  });
});

describe('Release key (T4): a pause on the key row', () => {
  it('says since when and until when (or until released, or overdue), and that its own expiry is kept', async () => {
    const user = userEvent.setup();
    const first = renderKey(HELD);
    await user.click(screen.getByRole('button', { name: 'Release key' }));
    let dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(
      `Warehouse sync (${PREFIX}…) of ${NAME} has been paused by the platform since 29 Nov 2026, 12:00 PM PST (29 Nov 2026, 20:00 UTC), until released.`,
    );
    expect(dialog).toHaveTextContent(
      'Releasing clears the pause. The key has no expiry of its own, so it works again from its next request.',
    );
    expect(dialog).toHaveTextContent(
      'If the organization revoked the key, nothing is changed and you are told.',
    );
    first.unmount();
    renderKey({
      ...HELD,
      expiresAt: '2027-02-01T08:00:00.000Z',
      platformHold: {
        since: '2026-11-29T20:00:01.000Z',
        until: '2026-11-29T21:00:00.000Z',
        releaseOverdue: true,
      },
    });
    await user.click(screen.getByRole('button', { name: 'Release key' }));
    dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(
      'until 29 Nov 2026, 1:00 PM PST (29 Nov 2026, 21:00 UTC) (that time has passed; release overdue).',
    );
    expect(dialog).toHaveTextContent(
      'Its own expiry, 1 Feb 2027, 12:00 AM PST (1 Feb 2027, 08:00 UTC), is not changed, so the key works again from its next request unless that time has passed.',
    );
  });

  it('presses with the two ids only, then reads the page again', async () => {
    const user = userEvent.setup();
    renderKey(HELD);
    await user.click(screen.getByRole('button', { name: 'Release key' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Release key' }),
    );
    await waitFor(() =>
      expect(h.release).toHaveBeenCalledWith({ organizationId: ORG, keyId: KEY }),
    );
    await waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1));
  });
});

describe('Release key (T4): a pause made the earlier way', () => {
  it('says since when, and what is put back: none, a time ahead, a time that has passed', async () => {
    const user = userEvent.setup();
    const { unmount } = renderKey(PAUSED);
    await user.click(screen.getByRole('button', { name: 'Release key' }));
    let dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(
      `Warehouse sync (${PREFIX}…) of ${NAME} has been paused by the platform the earlier way (by its expiry) since 29 Nov 2026, 12:00 PM PST (29 Nov 2026, 20:00 UTC).`,
    );
    expect(dialog).toHaveTextContent(
      'Releasing puts back the expiry it had before the pause: none. The key works again from its next request.',
    );
    expect(dialog).toHaveTextContent(
      'If the organization revoked the key or changed its expiry after the pause, nothing is changed and you are told.',
    );
    unmount();
    const ahead = renderKey({
      ...PAUSED,
      platformPause: {
        since: '2026-11-29T20:00:01.000Z',
        previousExpiresAt: '2027-02-01T08:00:00.000Z',
        previousPassed: false,
      },
    });
    await user.click(screen.getByRole('button', { name: 'Release key' }));
    dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(
      'Releasing puts back the expiry it had before the pause: 1 Feb 2027, 12:00 AM PST (1 Feb 2027, 08:00 UTC). The key works again from its next request, until then.',
    );
    ahead.unmount();
    renderKey({
      ...PAUSED,
      platformPause: {
        since: '2026-11-29T20:00:01.000Z',
        previousExpiresAt: '2026-11-29T21:00:00.000Z',
        previousPassed: true,
      },
    });
    await user.click(screen.getByRole('button', { name: 'Release key' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      'That time has already passed, so the key will remain expired.',
    );
  });

  it('presses with the two ids only, then reads the page again', async () => {
    const user = userEvent.setup();
    renderKey(PAUSED);
    await user.click(screen.getByRole('button', { name: 'Release key' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Release key' }),
    );
    await waitFor(() =>
      expect(h.release).toHaveBeenCalledWith({ organizationId: ORG, keyId: KEY }),
    );
    await waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1));
  });
});

describe('Revoke key (T5)', () => {
  it('cannot be undone, a new key, the typed prefix armed by the trimmed exact rule, and what was TYPED is sent', async () => {
    const user = userEvent.setup();
    renderKey();
    await user.click(screen.getByRole('button', { name: 'Revoke key' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(
      `This revokes Warehouse sync (${PREFIX}…) of ${NAME}. This cannot be undone: the organization must make a new key for anything that uses this one.`,
    );
    expect(dialog).toHaveTextContent('it answers "API key revoked."');
    expect(dialog).toHaveTextContent(
      "The organization's admins are not told, and nothing is added to their audit log; their own API keys list shows the key as Revoked.",
    );
    const confirm = within(dialog).getByRole('button', { name: 'Revoke key' });
    expect(confirm).toBeDisabled();
    const input = within(dialog).getByLabelText(`Type the key prefix ${PREFIX} to confirm`);
    await user.type(input, PREFIX.toUpperCase());
    expect(confirm).toBeDisabled();
    await user.clear(input);
    await user.type(input, `  ${PREFIX} `);
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() =>
      expect(h.revoke).toHaveBeenCalledWith({
        organizationId: ORG,
        keyId: KEY,
        confirmPrefix: `  ${PREFIX} `,
      }),
    );
    await waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1));
  });

  it('a half-typed prefix does not carry over to the next opening', async () => {
    const user = userEvent.setup();
    renderKey();
    await user.click(screen.getByRole('button', { name: 'Revoke key' }));
    await user.type(within(await screen.findByRole('dialog')).getByRole('textbox'), 'sk_live');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Revoke key' }));
    expect(within(await screen.findByRole('dialog')).getByRole('textbox')).toHaveValue('');
  });

  it('the key is never named by anything but its name and prefix', () => {
    const { container } = renderKey(PAUSED);
    expect(container.innerHTML).not.toMatch(/hash/i);
  });
});

describe('the authenticator rule (T6)', () => {
  function renderRule(
    policy: 'optional' | 'admins_required' | 'all_required',
    raise:
      | { state: 'none' }
      | {
          state: 'open' | 'changed_by_org';
          since: string;
          previousPolicy: 'optional' | 'admins_required';
        } = {
      state: 'none',
    },
  ) {
    return render(
      <AuthenticatorRuleTools
        organizationId={ORG}
        organizationName={NAME}
        policy={policy}
        raise={raise}
        timeZone="America/Los_Angeles"
      />,
    );
  }
  const OPEN = {
    state: 'open' as const,
    since: '2026-11-29T20:00:00.000Z',
    previousPolicy: 'optional' as const,
  };

  it('which button: Require while it is anything else; Restore (named) while the raise is open; none otherwise', () => {
    const names = () => screen.queryAllByRole('button').map((b) => b.textContent);
    const a = renderRule('admins_required');
    expect(names()).toEqual(['Require authenticator for everyone']);
    a.unmount();
    const b = renderRule('all_required', OPEN);
    expect(names()).toEqual(['Restore previous rule (Optional)']);
    b.unmount();
    const c = renderRule('all_required', { ...OPEN, state: 'changed_by_org' });
    expect(names()).toEqual([]);
    c.unmount();
    renderRule('all_required');
    expect(names()).toEqual([]);
  });

  it("Require: what happens to members, from the code; nobody locked out; the organization's own log; the TYPED name is sent", async () => {
    const user = userEvent.setup();
    renderRule('optional');
    await user.click(screen.getByRole('button', { name: 'Require authenticator for everyone' }));
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByRole('heading', {
        name: `Require an authenticator for everyone in ${NAME}?`,
      }),
    ).toBeInTheDocument();
    expect(dialog).toHaveTextContent('changes from Optional to Required for everyone.');
    expect(dialog).toHaveTextContent(
      'Members who already have an authenticator: nothing changes; they keep entering their code.',
    );
    expect(dialog).toHaveTextContent('Members without one are not signed out and not locked out.');
    expect(dialog).toHaveTextContent(
      'they are sent to Settings, Security to set one up (with their password and a code from an authenticator app) before any other page opens; they can still sign out, switch organization or delete their account.',
    );
    expect(dialog).toHaveTextContent('"Set up an authenticator to continue"');
    expect(dialog).toHaveTextContent(
      'Once a member sets one up, every sign-in to their account asks for the code, in every organization they belong to. API keys are not affected.',
    );
    expect(dialog).toHaveTextContent(
      'The organization\'s audit log records the change as made by "System" (no person is named)',
    );
    const confirm = within(dialog).getByRole('button', { name: 'Require authenticator' });
    expect(confirm).toBeDisabled();
    const input = within(dialog).getByLabelText(`Type the organization's name ${NAME} to confirm`);
    await user.type(input, 'Example Learning');
    expect(confirm).toBeDisabled();
    await user.type(input, ' co ');
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() =>
      expect(h.require).toHaveBeenCalledWith({
        organizationId: ORG,
        confirmName: 'Example Learning co ',
      }),
    );
    await waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('status')).toHaveTextContent('The rule is now Required for everyone.');
  });

  it('Restore: since when, back to what, and what it means for members; presses with the id only', async () => {
    const user = userEvent.setup();
    renderRule('all_required', OPEN);
    await user.click(screen.getByRole('button', { name: 'Restore previous rule (Optional)' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(
      `The platform raised the rule of ${NAME} to Required for everyone on 29 Nov 2026, 12:00 PM PST (29 Nov 2026, 20:00 UTC). Restoring puts it back to Optional, as it was before.`,
    );
    expect(dialog).toHaveTextContent(
      'Members without an authenticator are no longer sent to set one up. Members who set one up keep it, and keep entering their code.',
    );
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Restore rule' }));
    await waitFor(() => expect(h.restore).toHaveBeenCalledWith({ organizationId: ORG }));
    await waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1));
  });

  it('a raise from Required for admins says only owners and admins are held again', async () => {
    const user = userEvent.setup();
    renderRule('all_required', { ...OPEN, previousPolicy: 'admins_required' });
    await user.click(
      screen.getByRole('button', { name: 'Restore previous rule (Required for admins)' }),
    );
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      'Only owners and admins must have an authenticator again; other members without one are no longer sent to set one up.',
    );
  });

  it('a stale code on the typed raise: asks in place and presses once more with the same typed text', async () => {
    h.require.mockResolvedValueOnce(STEP_UP);
    const user = userEvent.setup();
    renderRule('optional');
    await user.click(screen.getByRole('button', { name: 'Require authenticator for everyone' }));
    await user.type(within(await screen.findByRole('dialog')).getByRole('textbox'), NAME);
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Require authenticator' }),
    );
    await waitFor(() => expect(h.require).toHaveBeenCalledTimes(2));
    expect(h.require.mock.calls[0]).toEqual(h.require.mock.calls[1]);
    expect(h.ensure).toHaveBeenCalledTimes(1);
  });

  it('the organization changed its rule meanwhile: said, the dialog closes and the page is read again', async () => {
    h.restore.mockResolvedValueOnce({
      ok: false,
      error: {
        code: 'conflict',
        message: 'The rule was changed.',
        details: { code: 'policy_changed' },
      },
    });
    const user = userEvent.setup();
    renderRule('all_required', OPEN);
    await user.click(screen.getByRole('button', { name: 'Restore previous rule (Optional)' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Restore rule' }),
    );
    await waitFor(() => expect(h.error).toHaveBeenCalledWith('The rule was changed.'));
    await waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('status')).toHaveTextContent('The rule was changed.');
  });
});
