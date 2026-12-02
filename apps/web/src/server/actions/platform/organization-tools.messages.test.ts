// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * What the console's organization tools tell the admin (S5-R2b part 2):
 * each success in plain words (a released key whose own expiry has passed
 * says it stays expired; a timed pause says it is released automatically),
 * a record that could not be written is said, a
 * REFUSAL says nothing was changed, and a press that got NO ANSWER says it
 * may or may not have happened (never "nothing was changed"). No sentence
 * carries a key, a hash or a time. The services are stubs here; their own
 * tests hold what they do. Made-up organizations only.
 */

const h = vi.hoisted(() => ({
  pause: vi.fn(),
  release: vi.fn(),
  revoke: vi.fn(),
  require: vi.fn(),
  restore: vi.fn(),
}));

vi.mock('@/server/services/platform/organization-tools', () => ({
  pauseOrgApiKey: h.pause,
  releaseOrgApiKey: h.release,
  revokeOrgApiKey: h.revoke,
  requireOrgAuthenticator: h.require,
  restoreOrgAuthenticatorRule: h.restore,
}));

import {
  pauseOrgApiKeyAction,
  releaseOrgApiKeyAction,
  requireOrgAuthenticatorAction,
  restoreOrgAuthenticatorRuleAction,
  revokeOrgApiKeyAction,
} from './organization-tools';

const ORG = '0e100000-0000-4000-8000-000000000001';
const KEY = '0e100000-0000-4000-8000-0000000000a1';
const KEY_INPUT = { organizationId: ORG, keyId: KEY };

beforeEach(() => vi.clearAllMocks());

async function message(
  p: Promise<{
    ok: boolean;
    data?: { message: string; complete: boolean };
    error?: { message: string };
  }>,
) {
  const res = await p;
  if (!res.ok) throw new Error(`expected ok, got ${res.error?.message}`);
  return res.data!;
}

async function refusal(p: Promise<unknown>) {
  const res = (await p) as {
    ok: boolean;
    error?: { code: string; message: string; details?: Record<string, unknown> };
  };
  if (res.ok) throw new Error('expected a refusal');
  return res.error!;
}

describe('successes', () => {
  it('pause: refused as expired from its next request; until released, or released automatically after its end', async () => {
    h.pause.mockResolvedValue({ ok: true, recorded: true, pausedUntil: null });
    const done = await message(pauseOrgApiKeyAction(KEY_INPUT));
    expect(done).toEqual({
      message:
        'Key paused. The public API answers "API key expired." to it from its next request, until you release it.',
      complete: true,
    });
    // The service gets exactly what the page sent.
    expect(h.pause).toHaveBeenCalledWith(KEY_INPUT);
    h.pause.mockResolvedValue({
      ok: true,
      recorded: true,
      pausedUntil: '2026-11-30T12:00:00+00:00',
    });
    const input = { ...KEY_INPUT, length: '24h' as const };
    const timed = await message(pauseOrgApiKeyAction(input));
    expect(timed.message).toBe(
      'Key paused. The public API answers "API key expired." to it from its next request. It is released automatically within about 5 minutes after the end shown on this page, or earlier if you release it.',
    );
    expect(timed.message).not.toContain('2026');
    expect(h.pause).toHaveBeenLastCalledWith(input);
  });

  it('release (a pause on the key row): works again, or stays expired by its own expiry', async () => {
    h.release.mockResolvedValueOnce({
      ok: true,
      recorded: true,
      earlierPause: false,
      expiresAt: null,
      stillExpired: false,
    });
    expect((await message(releaseOrgApiKeyAction(KEY_INPUT))).message).toBe(
      'Key released. It works again from its next request.',
    );
    h.release.mockResolvedValueOnce({
      ok: true,
      recorded: true,
      earlierPause: false,
      expiresAt: '2026-11-01T00:00:00+00:00',
      stillExpired: true,
    });
    const passed = await message(releaseOrgApiKeyAction(KEY_INPUT));
    expect(passed.message).toBe(
      'Key released. Its own expiry has already passed, so the key remains expired: the organization must make a new key.',
    );
    expect(passed.message).not.toContain('2026');
  });

  it('release (a pause made the earlier way): no expiry, an expiry ahead, and an expiry that has passed (stays expired)', async () => {
    h.release.mockResolvedValueOnce({
      ok: true,
      recorded: true,
      earlierPause: true,
      expiresAt: null,
      stillExpired: false,
    });
    expect((await message(releaseOrgApiKeyAction(KEY_INPUT))).message).toBe(
      'Key released. It works again, with no expiry, as before the pause.',
    );
    h.release.mockResolvedValueOnce({
      ok: true,
      recorded: true,
      earlierPause: true,
      expiresAt: '2027-01-01T00:00:00.000Z',
      stillExpired: false,
    });
    expect((await message(releaseOrgApiKeyAction(KEY_INPUT))).message).toBe(
      'Key released. It works again until its own expiry, as before the pause.',
    );
    h.release.mockResolvedValueOnce({
      ok: true,
      recorded: true,
      earlierPause: true,
      expiresAt: '2026-11-01T00:00:00.000Z',
      stillExpired: true,
    });
    const passed = await message(releaseOrgApiKeyAction(KEY_INPUT));
    expect(passed.message).toBe(
      'Key released, and its expiry from before the pause was put back. That expiry has already passed, so the key remains expired: the organization must make a new key.',
    );
    expect(passed.message).not.toContain('2026');
  });

  it('revoke: cannot be undone, the organization makes a new key; the TYPED prefix goes to the service', async () => {
    h.revoke.mockResolvedValue({ ok: true, recorded: true });
    const input = { ...KEY_INPUT, confirmPrefix: ' sk_live_0a1b2c3d ' };
    expect((await message(revokeOrgApiKeyAction(input))).message).toBe(
      'Key revoked. The public API answers "API key revoked." to it from its next request. This cannot be undone: the organization must make a new key for anything that used it.',
    );
    expect(h.revoke).toHaveBeenCalledWith(input);
  });

  it("require: the rule now and before, in the settings page's words; nobody signed out; the TYPED name goes to the service", async () => {
    h.require.mockResolvedValue({ ok: true, recorded: true, previousPolicy: 'admins_required' });
    const input = { organizationId: ORG, confirmName: 'example learning co' };
    expect((await message(requireOrgAuthenticatorAction(input))).message).toBe(
      'The rule is now Required for everyone (it was Required for admins). Members without an authenticator are sent to set one up on their next page; nobody was signed out.',
    );
    expect(h.require).toHaveBeenCalledWith(input);
  });

  it('restore: back to the previous rule', async () => {
    h.restore.mockResolvedValue({ ok: true, recorded: true, restoredPolicy: 'optional' });
    expect(
      (await message(restoreOrgAuthenticatorRuleAction({ organizationId: ORG }))).message,
    ).toBe('The rule is back to Optional, as it was before the platform raised it.');
  });

  it('a record that could not be written is said, and the press is not complete', async () => {
    h.revoke.mockResolvedValue({ ok: true, recorded: false });
    const done = await message(revokeOrgApiKeyAction({ ...KEY_INPUT, confirmPrefix: 'x' }));
    expect(done.complete).toBe(false);
    expect(done.message).toMatch(
      /The key IS revoked, but the record of it could not be written to the platform audit trail\. Press nothing again\.$/,
    );
  });

  it('a pause, a release or a restore that acted but whose record failed says the change stands and not to press again', async () => {
    h.pause.mockResolvedValue({ ok: true, recorded: false, pausedUntil: null });
    const paused = await message(pauseOrgApiKeyAction(KEY_INPUT));
    expect(paused.complete).toBe(false);
    expect(paused.message).toMatch(
      /The key IS paused, but the record of it could not be written to the platform audit trail\. Press nothing again: the pause stands\.$/,
    );
    h.release.mockResolvedValue({
      ok: true,
      recorded: false,
      earlierPause: false,
      expiresAt: null,
      stillExpired: false,
    });
    const released = await message(releaseOrgApiKeyAction(KEY_INPUT));
    expect(released.complete).toBe(false);
    expect(released.message).toMatch(/Press nothing again: the change stands\.$/);
    h.restore.mockResolvedValue({ ok: true, recorded: false, restoredPolicy: 'optional' });
    const restored = await message(restoreOrgAuthenticatorRuleAction({ organizationId: ORG }));
    expect(restored.message).toMatch(/Press nothing again: the change stands\.$/);
  });

  it('a record whose answer never came back (it may have landed) is said as possibly not written, never pressed again', async () => {
    h.pause.mockResolvedValue({
      ok: true,
      recorded: false,
      recordUnconfirmed: true,
      pausedUntil: null,
    });
    const paused = await message(pauseOrgApiKeyAction(KEY_INPUT));
    expect(paused.complete).toBe(false);
    expect(paused.message).toMatch(
      /No answer came back from the platform audit trail, so the record of it may not have been written\. Press nothing again: the pause stands\.$/,
    );
    h.release.mockResolvedValue({
      ok: true,
      recorded: false,
      recordUnconfirmed: true,
      earlierPause: false,
      bothPauses: false,
      earlierPauseLeft: null,
      expiresAt: null,
      stillExpired: false,
    });
    const released = await message(releaseOrgApiKeyAction(KEY_INPUT));
    expect(released.complete).toBe(false);
    expect(released.message).toMatch(
      /may not have been written\. Press nothing again: the change stands\.$/,
    );
  });

  it('release of a key carrying BOTH pauses: both released in one press, or what is left said', async () => {
    const both = {
      ok: true,
      recorded: true,
      recordUnconfirmed: false,
      earlierPause: true,
      bothPauses: true,
      earlierPauseLeft: null,
      expiresAt: null,
      stillExpired: false,
    };
    h.release.mockResolvedValueOnce(both);
    const done = await message(releaseOrgApiKeyAction(KEY_INPUT));
    expect(done).toEqual({
      message:
        'Key released. It works again, with no expiry, as before the pause. It also carried a pause made the earlier way (by its expiry); both were released.',
      complete: true,
    });
    for (const [left, says] of [
      [
        'changed',
        /changed while this ran and was left as it is: the key stays refused\. Reload and press Release again\.$/,
      ],
      ['write_failed', /could not be undone: the key stays refused\. Press Release again\.$/],
      ['release_unknown', /no answer came back on undoing that one\./],
    ] as const) {
      h.release.mockResolvedValueOnce({ ...both, earlierPause: false, earlierPauseLeft: left });
      const partial = await message(releaseOrgApiKeyAction(KEY_INPUT));
      expect(partial.complete).toBe(false);
      expect(partial.message.startsWith('The pause on the key was released. It also carried')).toBe(
        true,
      );
      expect(partial.message).toMatch(says);
    }
  });

  it('a raise that is reported done always has its record (it is written first)', async () => {
    h.require.mockResolvedValue({ ok: true, recorded: true, previousPolicy: 'optional' });
    expect(
      (await message(requireOrgAuthenticatorAction({ organizationId: ORG, confirmName: 'x' })))
        .complete,
    ).toBe(true);
  });
});

describe('refusals and no answer', () => {
  it('a stale code: the step-up answer, so the dialog asks for the code', async () => {
    h.pause.mockResolvedValue({ ok: false, code: 'not_authorized', stepUp: true });
    expect(await refusal(pauseOrgApiKeyAction(KEY_INPUT))).toEqual({
      code: 'forbidden',
      message: 'Enter your authenticator code to continue.',
      details: { code: 'not_authorized', reason: 'aal2_required' },
    });
  });

  it('every REFUSAL says nothing was changed, and names its code', async () => {
    const codes = [
      'not_checked',
      'key_not_found',
      'org_not_found',
      'key_revoked',
      'key_expired',
      'already_paused',
      'not_paused',
      'revoked_since_pause',
      'expiry_changed',
      'prefix_mismatch',
      'already_revoked',
      'name_mismatch',
      'already_required',
      'not_raised',
      'policy_changed',
      'changed',
      'busy',
      'write_failed',
      'not_available',
      'record_refused',
      'record_no_answer',
    ];
    for (const code of codes) {
      h.revoke.mockResolvedValueOnce({ ok: false, code });
      const e = await refusal(revokeOrgApiKeyAction({ ...KEY_INPUT, confirmPrefix: 'x' }));
      expect(e.message).toMatch(/nothing was changed/i);
      expect(e.details).toEqual({ code });
    }
  });

  it('the words of the ones the admin acts on', async () => {
    const said = async (code: string) => {
      h.release.mockResolvedValueOnce({ ok: false, code });
      return (await refusal(releaseOrgApiKeyAction(KEY_INPUT))).message;
    };
    expect(await said('revoked_since_pause')).toBe(
      'This key was revoked after it was paused, so it stays revoked, and the pause stays on it as the record of it. Nothing was changed. The page has been reloaded.',
    );
    expect(await said('expiry_changed')).toBe(
      "This key's expiry was changed after the platform paused it, so the earlier expiry was not put back. Nothing was changed. The page has been reloaded.",
    );
    expect(await said('changed')).toBe(
      'It changed while you were pressing, so nothing was changed. The page has been reloaded. Check it, and press again if it is still needed.',
    );
    expect(await said('record_refused')).toBe(
      'The platform audit trail refused the record of this change, so nothing was changed. Try again.',
    );
    expect(await said('record_no_answer')).toBe(
      'No answer came back from the platform audit trail, so nothing was changed. A record of the attempt may exist. Try again.',
    );
    expect(await said('not_available')).toBe(
      'This tool is not available: the database update it needs is not in place. Nothing was changed.',
    );
    expect(await said('busy')).toBe(
      'The key was being changed by something else at the same moment, so nothing was changed. Wait a few seconds and press again.',
    );
    expect(await said('key_expired')).toBe(
      "This key's expiry has already passed (it expired, or the platform paused it the earlier way), so it was not paused. Nothing was changed. The page has been reloaded.",
    );
    expect(await said('prefix_mismatch')).toBe(
      "That is not this key's prefix. Nothing was changed.",
    );
    expect(await said('name_mismatch')).toBe(
      "That is not this organization's name. Nothing was changed.",
    );
    expect(await said('policy_changed')).toBe(
      'The rule was changed in the organization after the platform raised it, so it was not restored. Nothing was changed. The page has been reloaded.',
    );
  });

  it('NO ANSWER: may or may not have happened, never "nothing was changed"; an unwritten attempt is said', async () => {
    const cases: Array<[string, () => Promise<unknown>, RegExp]> = [
      ['pause_unknown', () => pauseOrgApiKeyAction(KEY_INPUT), /whether the key was paused/],
      ['release_unknown', () => releaseOrgApiKeyAction(KEY_INPUT), /whether the key was released/],
      [
        'revoke_unknown',
        () => revokeOrgApiKeyAction({ ...KEY_INPUT, confirmPrefix: 'x' }),
        /whether the key was revoked/,
      ],
      [
        'require_unknown',
        () => requireOrgAuthenticatorAction({ organizationId: ORG, confirmName: 'x' }),
        /whether the rule was raised/,
      ],
      [
        'restore_unknown',
        () => restoreOrgAuthenticatorRuleAction({ organizationId: ORG }),
        /whether the rule was restored/,
      ],
    ];
    for (const [code, run, words] of cases) {
      for (const fn of [h.pause, h.release, h.revoke, h.require, h.restore]) {
        fn.mockResolvedValueOnce({ ok: false, code, recorded: true });
      }
      const e = await refusal(run());
      expect(e.message).toMatch(/^No answer came back/);
      expect(e.message).toMatch(words);
      expect(e.message).toContain('It may or may not have been.');
      expect(e.message).not.toMatch(/nothing was changed/i);
      expect(e.message).not.toContain('platform audit trail');
      for (const fn of [h.pause, h.release, h.revoke, h.require, h.restore]) fn.mockReset();
      for (const fn of [h.pause, h.release, h.revoke, h.require, h.restore]) {
        fn.mockResolvedValueOnce({ ok: false, code, recorded: false });
      }
      const unwritten = await refusal(run());
      expect(unwritten.message).toMatch(
        / The attempt could not be written to the platform audit trail\.$/,
      );
      for (const fn of [h.pause, h.release, h.revoke, h.require, h.restore]) fn.mockReset();
    }
  });
});
