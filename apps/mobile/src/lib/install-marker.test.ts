import { readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { accountScopedStorageKeys } from './account-eviction';

/**
 * The installation marker (S156, release 1): one small AsyncStorage entry the
 * app writes at every start. AsyncStorage sits in the app's own container, so
 * it goes away with the app; the Keychain does not. This release only writes
 * it: nothing reads it yet, nothing is signed out, nothing is drawn.
 *
 * AsyncStorage is a native module, mocked; a fresh module is a relaunch.
 */

const storage = vi.hoisted(() => ({
  values: new Map<string, string>(),
  getFails: false,
  setFails: false,
  getItem: vi.fn(),
  setItem: vi.fn(),
}));

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: (...a: unknown[]) => storage.getItem(...a),
    setItem: (...a: unknown[]) => storage.setItem(...a),
  },
}));

async function relaunch() {
  vi.resetModules();
  return import('./install-marker');
}

beforeEach(() => {
  storage.values.clear();
  storage.getFails = false;
  storage.setFails = false;
  storage.getItem.mockReset();
  storage.setItem.mockReset();
  storage.getItem.mockImplementation(async (k: string) => {
    if (storage.getFails) throw new Error('read refused');
    return storage.values.get(k) ?? null;
  });
  storage.setItem.mockImplementation(async (k: string, v: string) => {
    if (storage.setFails) throw new Error('write refused');
    storage.values.set(k, v);
  });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('recordInstallation', () => {
  it('writes the marker at a start with no session', async () => {
    const m = await relaunch();
    await m.recordInstallation();
    expect(storage.values.get(m.INSTALL_MARKER_KEY)).toBe(m.INSTALL_MARKER_VALUE);
    expect(storage.setItem).toHaveBeenCalledTimes(1);
  });

  it('writes the marker at a start that holds a session, and leaves the session entry alone', async () => {
    storage.values.set('sb-example-auth-token', 'stored-session');
    const m = await relaunch();
    await m.recordInstallation();
    expect(storage.values.get(m.INSTALL_MARKER_KEY)).toBe(m.INSTALL_MARKER_VALUE);
    expect(storage.values.get('sb-example-auth-token')).toBe('stored-session');
  });

  it('a second start finds the marker and does not write again', async () => {
    const first = await relaunch();
    await first.recordInstallation();
    const second = await relaunch();
    await expect(second.recordInstallation()).resolves.toBeUndefined();
    expect(storage.setItem).toHaveBeenCalledTimes(1);
  });

  it('asked twice in one start, writes once', async () => {
    const m = await relaunch();
    await Promise.all([m.recordInstallation(), m.recordInstallation()]);
    expect(storage.setItem).toHaveBeenCalledTimes(1);
  });

  it('a refused write does not throw and is tried again at the next start', async () => {
    storage.setFails = true;
    const first = await relaunch();
    await expect(first.recordInstallation()).resolves.toBeUndefined();
    expect(storage.values.size).toBe(0);
    storage.setFails = false;
    const second = await relaunch();
    await second.recordInstallation();
    expect(storage.values.get(second.INSTALL_MARKER_KEY)).toBe(second.INSTALL_MARKER_VALUE);
  });

  it('a refused read does not throw and still tries to write', async () => {
    storage.getFails = true;
    const m = await relaunch();
    await expect(m.recordInstallation()).resolves.toBeUndefined();
    expect(storage.setItem).toHaveBeenCalledTimes(1);
  });

  it('returns before a slow storage answers when not awaited (never gates start-up)', () => {
    storage.getItem.mockImplementation(() => new Promise(() => undefined));
    return relaunch().then((m) => {
      const started = m.recordInstallation();
      expect(started).toBeInstanceOf(Promise);
      // Nothing here awaits it: the caller's next line runs at once.
      expect(storage.setItem).not.toHaveBeenCalled();
    });
  });

  it('keeps its key out of the sign-out and eviction sweeps', async () => {
    const m = await relaunch();
    expect(accountScopedStorageKeys([m.INSTALL_MARKER_KEY])).toEqual([]);
  });
});

describe('installationMarkerState (the read side, for the next release)', () => {
  it('truth table of the pure part', async () => {
    const m = await relaunch();
    expect(m.markerStateFromValue(m.INSTALL_MARKER_VALUE)).toBe('present');
    expect(m.markerStateFromValue(null)).toBe('absent');
    expect(m.markerStateFromValue(undefined)).toBe('absent');
    expect(m.markerStateFromValue('')).toBe('absent');
    expect(m.markerStateFromValue('something else')).toBe('absent');
  });

  it('reads present after a write', async () => {
    const m = await relaunch();
    await m.recordInstallation();
    await expect(m.readInstallationMarker()).resolves.toBe('present');
  });

  it('reads absent on a store with no marker', async () => {
    const m = await relaunch();
    await expect(m.readInstallationMarker()).resolves.toBe('absent');
  });

  it('reads unreadable (not absent) when the store refuses', async () => {
    storage.getFails = true;
    const m = await relaunch();
    await expect(m.readInstallationMarker()).resolves.toBe('unreadable');
  });
});

// Re-pinned by feat/phone-start-checks-its-installation-record
describe('wiring', () => {
  const root = path.resolve(__dirname, '..', '..');
  const layout = readFileSync(path.join(root, 'app', '_layout.tsx'), 'utf8');

  it('the root layout no longer starts the write (the start check writes it, after reading)', () => {
    expect(layout).not.toMatch(/recordInstallation/);
  });

  it('nothing but the client module and its own test uses the module', () => {
    const used: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== 'node_modules') walk(p);
        } else if (/\.(ts|tsx)$/.test(e.name) && !e.name.endsWith('.test.ts')) {
          if (/install-marker/.test(readFileSync(p, 'utf8'))) used.push(path.relative(root, p));
        }
      }
    };
    walk(path.join(root, 'src'));
    walk(path.join(root, 'app'));
    expect(used.sort()).toEqual(['src/lib/install-marker.ts', 'src/lib/supabase.ts']);
  });
});
