import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A private channel that cannot be joined is said once per kind of channel per
 * launch (one console.warn, one warning-level report), however often the
 * socket retries. Nothing here ever throws.
 */

const sentry = vi.hoisted(() => ({
  captureMessage: vi.fn(),
  withScope: vi.fn((fn: (scope: unknown) => void) =>
    fn({ addEventProcessor: vi.fn(), setTag: vi.fn() }),
  ),
}));
vi.mock('./sentry', () => ({ Sentry: sentry }));

import { forgetNotedJoins, noteJoinStatus } from './private-channel-join';

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  forgetNotedJoins();
  sentry.captureMessage.mockReset();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('noteJoinStatus', () => {
  it('says nothing for a joined, closed or joining channel', () => {
    for (const status of ['SUBSCRIBED', 'CLOSED', 'JOINING']) noteJoinStatus('sessions', status);
    expect(warn).not.toHaveBeenCalled();
    expect(sentry.captureMessage).not.toHaveBeenCalled();
  });

  it('reports a failed join once per kind, however often the socket retries', () => {
    for (let i = 0; i < 5; i++) noteJoinStatus('sessions', 'CHANNEL_ERROR');
    noteJoinStatus('sessions', 'TIMED_OUT');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(sentry.captureMessage).toHaveBeenCalledTimes(1);
    expect(sentry.captureMessage.mock.calls[0]![1]).toMatchObject({ level: 'warning' });
  });

  it('keeps a count per kind: perms is reported once as well', () => {
    noteJoinStatus('sessions', 'CHANNEL_ERROR');
    noteJoinStatus('perms', 'TIMED_OUT');
    noteJoinStatus('perms', 'CHANNEL_ERROR');
    expect(sentry.captureMessage).toHaveBeenCalledTimes(2);
  });

  it('carries the kind and status only, never a user id or topic', () => {
    noteJoinStatus('perms', 'CHANNEL_ERROR');
    const text = JSON.stringify(sentry.captureMessage.mock.calls) + JSON.stringify(warn.mock.calls);
    expect(text).toContain('perms');
    expect(text).not.toMatch(/user:/);
  });

  it('never throws when reporting fails', () => {
    sentry.captureMessage.mockImplementation(() => {
      throw new Error('no sentry');
    });
    expect(() => noteJoinStatus('sessions', 'CHANNEL_ERROR')).not.toThrow();
  });
});
