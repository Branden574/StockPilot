// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ send: vi.fn(), report: vi.fn(async () => undefined) }));
vi.mock('@/lib/email/resend', () => ({ sendEmail: h.send }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_APP_URL: 'https://app.example.test' } }));

import { sendPlatformAccessRecoveredEmail } from './platform-recovery-email';

const USER = '0f100000-0000-4000-8000-0000000000c3';

beforeEach(() => vi.clearAllMocks());

describe('sendPlatformAccessRecoveredEmail', () => {
  it('sends one email to the account address, in plain words', async () => {
    h.send.mockResolvedValue({ ok: true });
    expect(await sendPlatformAccessRecoveredEmail('riley@example.test', USER, { signedOutEverywhere: true })).toBe(true);
    expect(h.send).toHaveBeenCalledTimes(1);
    const mail = h.send.mock.calls[0]![0];
    expect(mail.to).toBe('riley@example.test');
    expect(mail.subject).toBe('A StockPilot administrator cleared the authenticators on your account');
    for (const part of [mail.text, mail.html]) {
      expect(part).toContain('cleared the authenticators on your account');
      expect(part).toContain('You were signed out everywhere.');
      expect(part).toContain('Sign in with your password and set up your authenticator again.');
      expect(part).toContain('If you did not ask for this');
      expect(part).toContain('contact support');
    }
    expect(mail.text).toContain('https://app.example.test/signin');
  });

  it('does not say every device was signed out when that is not so', async () => {
    h.send.mockResolvedValue({ ok: true });
    await sendPlatformAccessRecoveredEmail('riley@example.test', USER, { signedOutEverywhere: false });
    const mail = h.send.mock.calls[0]![0];
    expect(mail.text).not.toContain('signed out everywhere');
    expect(mail.text).toContain('We could not sign out all of your devices.');
  });

  it('answers false and reports (no address, no id) when the send fails', async () => {
    h.send.mockResolvedValue({ ok: false, error: 'x' });
    expect(await sendPlatformAccessRecoveredEmail('riley@example.test', USER, { signedOutEverywhere: true })).toBe(false);
    expect(h.report).toHaveBeenCalledTimes(1);
    const text = JSON.stringify(h.report.mock.calls);
    expect(text).not.toContain('riley@example.test');
    expect(text).not.toContain(USER);
  });

  it('never throws: a send that throws answers false', async () => {
    h.send.mockRejectedValue(new Error('network'));
    expect(await sendPlatformAccessRecoveredEmail('riley@example.test', USER, { signedOutEverywhere: true })).toBe(false);
    expect(h.report).toHaveBeenCalledTimes(1);
  });
});
