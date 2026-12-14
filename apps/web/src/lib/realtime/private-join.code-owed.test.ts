import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/error-reporter-core', () => ({ reportError: vi.fn(async () => undefined) }));

import { forgetCodeAsked } from '@/lib/auth/code-owed-browser';

import { forgetNotedJoins, noteJoinStatus } from './private-join';

/**
 * A private channel that cannot be joined because the session owes its
 * authenticator code asks the server; the join note is written as before.
 */

beforeEach(() => {
  forgetNotedJoins();
  forgetCodeAsked();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('noteJoinStatus with the join error', () => {
  it('asks the server when the error says the code is owed', () => {
    const refresh = vi.fn();
    noteJoinStatus('perms', 'CHANNEL_ERROR', Object.assign(new Error('aal2_required'), { status: 403 }), refresh);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it('asks again only after the minute, however often the socket retries', () => {
    const refresh = vi.fn();
    const err = Object.assign(new Error('aal2_required'), { status: 403 });
    noteJoinStatus('perms', 'CHANNEL_ERROR', err, refresh);
    noteJoinStatus('perms', 'CHANNEL_ERROR', err, refresh);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does not ask for any other join failure, and the note is the same', () => {
    const refresh = vi.fn();
    noteJoinStatus('sessions', 'TIMED_OUT', new Error('timeout'), refresh);
    noteJoinStatus('sessions', 'CHANNEL_ERROR', undefined, refresh);
    expect(refresh).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it('a call with no refresh behaves as before', () => {
    expect(() => noteJoinStatus('perms', 'CHANNEL_ERROR')).not.toThrow();
    expect(() => noteJoinStatus('perms', 'SUBSCRIBED')).not.toThrow();
  });
});
