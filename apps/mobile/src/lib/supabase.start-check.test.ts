import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The start check wired into supabase.ts, on the real client this module
 * creates (only the Keychain and AsyncStorage are faked): a start with a
 * stored session and no installation record asks for sign-in, and nothing
 * reads the stored session before the check has answered.
 */

const project = vi.hoisted(() => {
  const address = 'https://project-ref.example.test';
  process.env.EXPO_PUBLIC_SUPABASE_URL = address;
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = 'public-value-for-tests';
  return { address };
});

const keychain = vi.hoisted(() => ({
  values: new Map<string, string>(),
  log: [] as string[],
}));
const asyncStore = vi.hoisted(() => ({
  values: new Map<string, string>(),
  log: [] as string[],
  getItem: vi.fn(),
  setItem: vi.fn(),
}));

vi.mock('expo-secure-store', () => ({
  getItemAsync: vi.fn(async (k: string) => {
    keychain.log.push(`get:${k}`);
    return keychain.values.get(k) ?? null;
  }),
  setItemAsync: vi.fn(async (k: string, v: string) => {
    keychain.log.push(`set:${k}`);
    keychain.values.set(k, v);
  }),
  deleteItemAsync: vi.fn(async (k: string) => {
    keychain.log.push(`delete:${k}`);
    keychain.values.delete(k);
  }),
}));
vi.mock('react-native-url-polyfill/auto', () => ({}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: (...a: unknown[]) => asyncStore.getItem(...a),
    setItem: (...a: unknown[]) => asyncStore.setItem(...a),
  },
}));

const SESSION_KEY = 'sb-project-ref-auth-token';
const MARKER_KEY = 'sp.installation.v1';

function storedSession(): string {
  const now = Math.floor(Date.now() / 1000);
  return JSON.stringify({
    access_token: 'access-token-1',
    refresh_token: 'refresh-token-1',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: now + 3600,
    user: { id: 'user-1', aud: 'authenticated', email: 'someone@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
  });
}

let logoutCalls: { url: string; auth: string | null }[];

async function startApp() {
  vi.resetModules();
  return import('./supabase');
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  keychain.values.clear();
  keychain.log.length = 0;
  asyncStore.values.clear();
  asyncStore.log.length = 0;
  asyncStore.getItem.mockReset();
  asyncStore.setItem.mockReset();
  asyncStore.getItem.mockImplementation(async (k: string) => {
    asyncStore.log.push(`get:${k}`);
    return asyncStore.values.get(k) ?? null;
  });
  asyncStore.setItem.mockImplementation(async (k: string, v: string) => {
    asyncStore.log.push(`set:${k}`);
    asyncStore.values.set(k, v);
  });
  logoutCalls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      logoutCalls.push({
        url: String(input),
        auth: new Headers(init?.headers).get('authorization'),
      });
      return new Response(null, { status: 204 });
    }),
  );
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('supabase.ts start check', () => {
  it('record present, session stored: the session is kept and the client is signed in', async () => {
    asyncStore.values.set(MARKER_KEY, '1');
    keychain.values.set(SESSION_KEY, storedSession());
    const { supabase } = await startApp();
    const { data } = await supabase.auth.getSession();
    expect(data.session?.user.id).toBe('user-1');
    expect(keychain.values.has(SESSION_KEY)).toBe(true);
    expect(logoutCalls).toEqual([]);
  });

  it('record present, no session: signed out, nothing written', async () => {
    asyncStore.values.set(MARKER_KEY, '1');
    const { supabase } = await startApp();
    const { data } = await supabase.auth.getSession();
    expect(data.session).toBeNull();
    expect(asyncStore.setItem).not.toHaveBeenCalled();
  });

  it('record absent, no session: signed out, the record is written', async () => {
    const { supabase } = await startApp();
    const { data } = await supabase.auth.getSession();
    expect(data.session).toBeNull();
    await vi.waitFor(() => expect(asyncStore.values.get(MARKER_KEY)).toBe('1'));
  });

  it('record absent, session stored: the first read of the client finds no session, the stored entries are gone, the record is written after', async () => {
    keychain.values.set(SESSION_KEY, storedSession());
    keychain.values.set(`${SESSION_KEY}-code-verifier`, 'verifier');
    const { supabase } = await startApp();
    const { data } = await supabase.auth.getSession();
    expect(data.session).toBeNull();
    expect([...keychain.values.keys()]).toEqual([]);
    await vi.waitFor(() => expect(asyncStore.values.get(MARKER_KEY)).toBe('1'));
    // The record is written after the session's removal, not before.
    const secure = await import('expo-secure-store');
    const lastRemoval = Math.max(...vi.mocked(secure.deleteItemAsync).mock.invocationCallOrder);
    expect(asyncStore.setItem.mock.invocationCallOrder[0]).toBeGreaterThan(lastRemoval);
  });

  it('record absent, session stored: the server is asked to end that session, with its token, after the local removal', async () => {
    keychain.values.set(SESSION_KEY, storedSession());
    await startApp();
    await vi.waitFor(() => expect(logoutCalls).toHaveLength(1));
    expect(logoutCalls[0]).toEqual({
      url: `${project.address}/auth/v1/logout?scope=local`,
      auth: 'Bearer access-token-1',
    });
    expect(keychain.values.has(SESSION_KEY)).toBe(false);
  });

  it('record absent, session stored, no network: the session is removed all the same', async () => {
    keychain.values.set(SESSION_KEY, storedSession());
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Network request failed');
      }),
    );
    const { supabase } = await startApp();
    const { data } = await supabase.auth.getSession();
    expect(data.session).toBeNull();
    expect(keychain.values.has(SESSION_KEY)).toBe(false);
  });

  it('record unreadable, session stored: the session is kept', async () => {
    keychain.values.set(SESSION_KEY, storedSession());
    asyncStore.getItem.mockRejectedValue(new Error('data protection'));
    const { supabase } = await startApp();
    const { data } = await supabase.auth.getSession();
    expect(data.session?.user.id).toBe('user-1');
    expect(keychain.values.has(SESSION_KEY)).toBe(true);
    expect(logoutCalls).toEqual([]);
  });

  it('record read that never answers: the start is released after the bound, the session is kept', async () => {
    vi.useFakeTimers();
    keychain.values.set(SESSION_KEY, storedSession());
    asyncStore.getItem.mockImplementation(() => new Promise(() => undefined));
    const { supabase } = await startApp();
    const asked = supabase.auth.getSession();
    let settled = false;
    void asked.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    const { data } = await asked;
    expect(data.session?.user.id).toBe('user-1');
    expect(keychain.values.has(SESSION_KEY)).toBe(true);
  });

  it('nothing reads or removes the stored session through the client before the record read has answered', async () => {
    keychain.values.set(SESSION_KEY, storedSession());
    const marker = deferred<string | null>();
    asyncStore.getItem.mockImplementation(() => marker.promise);
    const { supabase, readDeviceAuthSession, readDeviceSessionTokens } = await startApp();
    const viaClient = supabase.auth.getSession();
    const viaDevice = readDeviceAuthSession();
    const viaTokens = readDeviceSessionTokens();
    const settled: string[] = [];
    void viaClient.then(() => settled.push('client'));
    void viaDevice.then(() => settled.push('device'));
    void viaTokens.then(() => settled.push('tokens'));
    await new Promise((r) => setTimeout(r, 25));
    expect(settled).toEqual([]);
    expect(keychain.values.has(SESSION_KEY)).toBe(true);
    marker.resolve(null);
    const [clientAnswer, deviceAnswer, tokensAnswer] = await Promise.all([viaClient, viaDevice, viaTokens]);
    expect(clientAnswer.data.session).toBeNull();
    expect(deviceAnswer.present).toBe(false);
    expect(tokensAnswer).toBeNull();
  });

  it('record absent, session stored: the answer to a device read after the check is the empty one', async () => {
    keychain.values.set(SESSION_KEY, storedSession());
    const { readDeviceAuthSession } = await startApp();
    await expect(readDeviceAuthSession()).resolves.toMatchObject({ present: false, userId: null });
  });
});
