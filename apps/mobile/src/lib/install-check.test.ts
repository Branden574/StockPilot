import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The start check (install-marker.ts checkInstallationAtStart): a start that
 * finds a stored session and no installation record asks for sign-in. Every
 * effect is injected here; a fresh module is a new JS runtime.
 */

const storage = vi.hoisted(() => ({
  getItem: vi.fn(),
  setItem: vi.fn(),
}));

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: (...a: unknown[]) => storage.getItem(...a),
    setItem: (...a: unknown[]) => storage.setItem(...a),
  },
}));

type Session = { present: boolean; accessToken: string | null; refreshToken: string | null };

async function runtime() {
  vi.resetModules();
  return import('./install-marker');
}

function fakes(opts: {
  marker?: 'present' | 'absent' | 'unreadable' | 'hang';
  session?: Session | 'reject' | 'hang';
  removeFails?: boolean | 'hang';
}) {
  const calls: string[] = [];
  const deps = {
    readMarker: vi.fn(async () => {
      calls.push('readMarker');
      if (opts.marker === 'hang') return new Promise<never>(() => undefined);
      return opts.marker ?? 'present';
    }),
    readSession: vi.fn(async (): Promise<Session> => {
      calls.push('readSession');
      if (opts.session === 'reject') throw new Error('keychain locked');
      if (opts.session === 'hang') return new Promise<never>(() => undefined);
      return opts.session ?? NONE;
    }),
    endOnServer: vi.fn((_tokens: { accessToken: string | null; refreshToken: string | null }) => {
      calls.push('endOnServer');
    }),
    removeSession: vi.fn(async () => {
      calls.push('removeSession');
      if (opts.removeFails === 'hang') return new Promise<void>(() => undefined);
      if (opts.removeFails) throw new Error('keychain refused');
    }),
    writeMarker: vi.fn(async () => {
      calls.push('writeMarker');
    }),
    timeoutMs: 20,
  };
  return { deps, calls };
}

afterEach(() => {
  vi.restoreAllMocks();
});

const SESSION: Session = { present: true, accessToken: 'access-1', refreshToken: 'refresh-1' };
const NONE: Session = { present: false, accessToken: null, refreshToken: null };

beforeEach(() => {
  storage.getItem.mockReset();
  storage.setItem.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});

describe('checkInstallationAtStart: the decision table', () => {
  it('record present, session present: unchanged, nothing removed, nothing written', async () => {
    const m = await runtime();
    const { deps } = fakes({ marker: 'present', session: SESSION });
    await expect(m.checkInstallationAtStart(deps)).resolves.toBe('kept');
    expect(deps.removeSession).not.toHaveBeenCalled();
    expect(deps.writeMarker).not.toHaveBeenCalled();
  });

  it('record present, no session: unchanged', async () => {
    const m = await runtime();
    const { deps } = fakes({ marker: 'present', session: NONE });
    await expect(m.checkInstallationAtStart(deps)).resolves.toBe('kept');
    expect(deps.removeSession).not.toHaveBeenCalled();
    expect(deps.writeMarker).not.toHaveBeenCalled();
  });

  it('record absent, no session: unchanged, the record is written', async () => {
    const m = await runtime();
    const { deps } = fakes({ marker: 'absent', session: NONE });
    await expect(m.checkInstallationAtStart(deps)).resolves.toBe('no-session');
    expect(deps.removeSession).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(deps.writeMarker).toHaveBeenCalledTimes(1));
  });

  it('record absent, session present: the session is removed, then the record is written', async () => {
    const m = await runtime();
    const { deps, calls } = fakes({ marker: 'absent', session: SESSION });
    await expect(m.checkInstallationAtStart(deps)).resolves.toBe('session-removed');
    expect(deps.removeSession).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(deps.writeMarker).toHaveBeenCalledTimes(1));
    expect(calls.indexOf('removeSession')).toBeGreaterThan(calls.indexOf('readMarker'));
    expect(calls.indexOf('removeSession')).toBeGreaterThan(calls.indexOf('readSession'));
    expect(calls.indexOf('writeMarker')).toBeGreaterThan(calls.indexOf('removeSession'));
  });

  it('record unreadable, session present: unchanged, never signs anyone out, nothing written', async () => {
    const m = await runtime();
    const { deps } = fakes({ marker: 'unreadable', session: SESSION });
    await expect(m.checkInstallationAtStart(deps)).resolves.toBe('unreadable');
    expect(deps.removeSession).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 10));
    expect(deps.writeMarker).not.toHaveBeenCalled();
  });

  it('record unreadable, no session: unchanged, and nothing is written', async () => {
    const m = await runtime();
    const { deps } = fakes({ marker: 'unreadable', session: NONE });
    await expect(m.checkInstallationAtStart(deps)).resolves.toBe('unreadable');
    expect(deps.removeSession).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 10));
    expect(deps.writeMarker).not.toHaveBeenCalled();
  });

  it('record read that never answers: same as unreadable, bounded, session kept, nothing written', async () => {
    const m = await runtime();
    const { deps } = fakes({ marker: 'hang', session: SESSION });
    await expect(m.checkInstallationAtStart(deps)).resolves.toBe('unreadable');
    expect(deps.removeSession).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 10));
    expect(deps.writeMarker).not.toHaveBeenCalled();
  });

  it('record absent, session read refused: unchanged and the record is NOT written', async () => {
    const m = await runtime();
    const { deps } = fakes({ marker: 'absent', session: 'reject' });
    await expect(m.checkInstallationAtStart(deps)).resolves.toBe('unreadable');
    expect(deps.removeSession).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 10));
    expect(deps.writeMarker).not.toHaveBeenCalled();
  });

  it('record absent, session read that never answers: unchanged, bounded, no write', async () => {
    const m = await runtime();
    const { deps } = fakes({ marker: 'absent', session: 'hang' });
    await expect(m.checkInstallationAtStart(deps)).resolves.toBe('unreadable');
    expect(deps.removeSession).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 10));
    expect(deps.writeMarker).not.toHaveBeenCalled();
  });

  it('record absent, session present, removal refused: the session stays, no write, no server step', async () => {
    const m = await runtime();
    const { deps } = fakes({ marker: 'absent', session: SESSION, removeFails: true });
    await expect(m.checkInstallationAtStart(deps)).resolves.toBe('removal-failed');
    await new Promise((r) => setTimeout(r, 10));
    expect(deps.writeMarker).not.toHaveBeenCalled();
  });

  it('record absent, session present, removal that never answers: bounded, no write', async () => {
    const m = await runtime();
    const { deps } = fakes({ marker: 'absent', session: SESSION, removeFails: 'hang' });
    await expect(m.checkInstallationAtStart(deps)).resolves.toBe('removal-failed');
    await new Promise((r) => setTimeout(r, 10));
    expect(deps.writeMarker).not.toHaveBeenCalled();
  });
});

describe('checkInstallationAtStart: the server step', () => {
  it('runs only after a removal, with the stored tokens, and after the local removal', async () => {
    const m = await runtime();
    const { deps, calls } = fakes({ marker: 'absent', session: SESSION });
    await expect(m.checkInstallationAtStart(deps)).resolves.toBe('session-removed');
    expect(deps.endOnServer).toHaveBeenCalledTimes(1);
    expect(deps.endOnServer).toHaveBeenCalledWith({ accessToken: 'access-1', refreshToken: 'refresh-1' });
    expect(calls.indexOf('endOnServer')).toBeGreaterThan(calls.indexOf('removeSession'));
  });

  it.each([
    ['present, session', { marker: 'present', session: SESSION }],
    ['present, no session', { marker: 'present', session: NONE }],
    ['absent, no session', { marker: 'absent', session: NONE }],
    ['unreadable record', { marker: 'unreadable', session: SESSION }],
    ['record read that hangs', { marker: 'hang', session: SESSION }],
    ['session read refused', { marker: 'absent', session: 'reject' }],
    ['session read that hangs', { marker: 'absent', session: 'hang' }],
    ['removal refused', { marker: 'absent', session: SESSION, removeFails: true }],
    ['removal that hangs', { marker: 'absent', session: SESSION, removeFails: 'hang' }],
  ] as const)('no request: %s', async (_name, opts) => {
    const m = await runtime();
    const { deps } = fakes({ ...opts } as Parameters<typeof fakes>[0]);
    await m.checkInstallationAtStart(deps);
    await new Promise((r) => setTimeout(r, 10));
    expect(deps.endOnServer).not.toHaveBeenCalled();
  });

  it('a step that throws or rejects changes nothing and the record is still written', async () => {
    const m = await runtime();
    const { deps } = fakes({ marker: 'absent', session: SESSION });
    deps.endOnServer.mockImplementation(() => {
      throw new Error('offline');
    });
    await expect(m.checkInstallationAtStart(deps)).resolves.toBe('session-removed');
    await vi.waitFor(() => expect(deps.writeMarker).toHaveBeenCalledTimes(1));
    const two = fakes({ marker: 'absent', session: SESSION });
    two.deps.endOnServer.mockRejectedValue(new Error('offline'));
    const m2 = await runtime();
    await expect(m2.checkInstallationAtStart(two.deps)).resolves.toBe('session-removed');
    await vi.waitFor(() => expect(two.deps.writeMarker).toHaveBeenCalledTimes(1));
  });

  it('the answer does not wait for a step that never finishes', async () => {
    const m = await runtime();
    const { deps } = fakes({ marker: 'absent', session: SESSION });
    deps.endOnServer.mockImplementation(() => new Promise<void>(() => undefined));
    await expect(m.checkInstallationAtStart(deps)).resolves.toBe('session-removed');
    await vi.waitFor(() => expect(deps.writeMarker).toHaveBeenCalledTimes(1));
  });
});

describe('checkInstallationAtStart: once per runtime, never rejects, bounded', () => {
  it('a second call in the same runtime reads nothing and removes nothing again', async () => {
    const m = await runtime();
    const { deps } = fakes({ marker: 'absent', session: SESSION });
    const first = m.checkInstallationAtStart(deps);
    const second = m.checkInstallationAtStart(deps);
    expect(second).toBe(first);
    await first;
    await m.checkInstallationAtStart(deps);
    expect(deps.readMarker).toHaveBeenCalledTimes(1);
    expect(deps.readSession).toHaveBeenCalledTimes(1);
    expect(deps.removeSession).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(deps.writeMarker).toHaveBeenCalledTimes(1));
  });

  it('a new runtime asks again', async () => {
    const a = await runtime();
    const one = fakes({ marker: 'present', session: SESSION });
    await a.checkInstallationAtStart(one.deps);
    const b = await runtime();
    const two = fakes({ marker: 'present', session: SESSION });
    await b.checkInstallationAtStart(two.deps);
    expect(two.deps.readMarker).toHaveBeenCalledTimes(1);
  });

  it('never rejects, whatever throws', async () => {
    const m = await runtime();
    const { deps } = fakes({ marker: 'absent', session: SESSION });
    deps.readMarker.mockImplementation(() => {
      throw new Error('sync throw');
    });
    await expect(m.checkInstallationAtStart(deps)).resolves.toBe('unreadable');
  });

  it('a marker write that throws does not reject', async () => {
    const m = await runtime();
    const { deps } = fakes({ marker: 'absent', session: NONE });
    deps.writeMarker.mockRejectedValue(new Error('storage full'));
    await expect(m.checkInstallationAtStart(deps)).resolves.toBe('no-session');
    await new Promise((r) => setTimeout(r, 5));
  });

  it('the answer comes back within the bounds when both reads hang', async () => {
    const m = await runtime();
    const { deps } = fakes({ marker: 'hang', session: 'hang' });
    const t0 = Date.now();
    await expect(m.checkInstallationAtStart(deps)).resolves.toBe('unreadable');
    expect(Date.now() - t0).toBeLessThan(500);
  });

  it('logs the removal once, as info, not as an error or a warning', async () => {
    const m = await runtime();
    const { deps } = fakes({ marker: 'absent', session: SESSION });
    await m.checkInstallationAtStart(deps);
    expect(console.info).toHaveBeenCalledTimes(1);
    expect(console.warn).not.toHaveBeenCalled();
  });
});

describe('checkInstallationAtStart: nothing writes the record before the check has answered', () => {
  it('the write comes after the record read, the session read and the removal', async () => {
    const m = await runtime();
    const { deps, calls } = fakes({ marker: 'absent', session: SESSION });
    await m.checkInstallationAtStart(deps);
    await vi.waitFor(() => expect(deps.writeMarker).toHaveBeenCalledTimes(1));
    expect(calls.indexOf('writeMarker')).toBe(calls.length - 1);
  });

  it('the check needs its steps: no default that could write the record', async () => {
    const m = await runtime();
    expect(m.checkInstallationAtStart.length).toBe(1);
  });
});

describe('checkInstallationAtStart: the default marker write', () => {
  it('writes through AsyncStorage only after the read, when the record is absent and there is no session', async () => {
    storage.getItem.mockResolvedValue(null);
    storage.setItem.mockResolvedValue(undefined);
    const m = await runtime();
    const { deps } = fakes({ marker: 'absent', session: NONE });
    await m.checkInstallationAtStart({
      ...deps,
      readMarker: m.readInstallationMarker,
      writeMarker: m.recordInstallation,
    });
    await vi.waitFor(() => expect(storage.setItem).toHaveBeenCalledWith(m.INSTALL_MARKER_KEY, m.INSTALL_MARKER_VALUE));
    expect(storage.getItem.mock.invocationCallOrder[0]).toBeLessThan(storage.setItem.mock.invocationCallOrder[0]);
  });
});
