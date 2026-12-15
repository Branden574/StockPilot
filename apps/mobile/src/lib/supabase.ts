import * as SecureStore from 'expo-secure-store';
import { createClient } from '@supabase/supabase-js';
import 'react-native-url-polyfill/auto';

import {
  authStorageKeyFor,
  readStoredAuthSession,
  storedSessionTokens,
  type StoredAuthSession,
  type StoredSessionTokens,
} from './auth-storage';
import {
  createSessionRefusalFetch,
  SESSION_REFUSAL_CHECK_TIMEOUT_MS,
  type SessionRefusalCheck,
} from './session-refusal';
import {
  checkInstallationAtStart,
  readInstallationMarker,
  recordInstallation,
  START_CHECK_TIMEOUT_MS,
} from './install-marker';
import { writeTrackingFetch } from './update-prompt-holds';

import type { Database } from '@stockpilot/core';

// Thrown at module load on purpose, before React draws anything: an error
// before the first root view render makes expo-updates fall back to the last
// phone update that worked (see error-boundary.tsx's scope note). Never make
// this fail-soft.
const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
const anon = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
if (!url || !anon) {
  throw new Error(
    'Missing EXPO_PUBLIC_SUPABASE_URL or EXPO_PUBLIC_SUPABASE_ANON_KEY. Set them in apps/mobile/.env.local',
  );
}

/**
 * SecureStore-backed storage adapter for the Supabase auth session.
 *
 * SecureStore has a 2 KB per-key cap (a Keychain attribute limit on
 * iOS). Supabase's modern session JSON (refresh token + access token
 * + user payload) now sits around 2.5–3 KB, which trips the SDK's
 * "Value being stored in SecureStore is larger than 2048 bytes…"
 * warning and is documented to throw in a future expo-secure-store
 * release.
 *
 * We chunk values >1900 bytes into `<key>.0`, `<key>.1`, … entries
 * and stamp the original key with a tiny manifest (`__chunked:N`)
 * that tells `getItem` how many chunks to reassemble. Reads stay
 * compatible with sessions written by the legacy single-key adapter:
 * if the stamp isn't present, the raw value is returned as-is.
 */
const CHUNK_SIZE = 1900;
const CHUNK_PREFIX = '__chunked:';

// Sweeps any previously-written chunk entries for `key` so a shrinking
// rewrite doesn't leave orphan tail chunks. We stop at the first
// missing index — chunk writes are sequential so a gap means no more.
async function clearChunks(key: string): Promise<void> {
  for (let i = 0; i < 64; i++) {
    const k = `${key}.${i}`;
    const v = await SecureStore.getItemAsync(k);
    if (v === null) break;
    await SecureStore.deleteItemAsync(k);
  }
}

const ExpoSecureStoreAdapter = {
  async getItem(key: string): Promise<string | null> {
    const head = await SecureStore.getItemAsync(key);
    if (head === null) return null;
    if (!head.startsWith(CHUNK_PREFIX)) return head;
    const count = Number.parseInt(head.slice(CHUNK_PREFIX.length), 10);
    if (!Number.isFinite(count) || count <= 0) return null;
    const parts: string[] = [];
    for (let i = 0; i < count; i++) {
      const piece = await SecureStore.getItemAsync(`${key}.${i}`);
      if (piece === null) return null;
      parts.push(piece);
    }
    return parts.join('');
  },
  async setItem(key: string, value: string): Promise<void> {
    if (value.length <= CHUNK_SIZE) {
      await clearChunks(key);
      await SecureStore.setItemAsync(key, value);
      return;
    }
    const chunks: string[] = [];
    for (let i = 0; i < value.length; i += CHUNK_SIZE) {
      chunks.push(value.slice(i, i + CHUNK_SIZE));
    }
    await clearChunks(key);
    await SecureStore.setItemAsync(key, `${CHUNK_PREFIX}${chunks.length}`);
    for (let i = 0; i < chunks.length; i++) {
      await SecureStore.setItemAsync(`${key}.${i}`, chunks[i]);
    }
  },
  async removeItem(key: string): Promise<void> {
    await clearChunks(key);
    await SecureStore.deleteItemAsync(key);
  },
};

/**
 * The key the session is persisted under. Exactly supabase-js's own default
 * for this URL (auth-storage.test.ts pins that), passed explicitly so the
 * client and readDeviceAuthSession() below read and write the same entry by
 * construction rather than by coincidence.
 */
const AUTH_STORAGE_KEY = authStorageKeyFor(url);

// The project's addresses, resolved as supabase-js resolves them
// (SupabaseClient: new URL('auth/v1' or 'rest/v1', the URL with a trailing
// slash)), and its public key, for the requests made outside the client below.
const PROJECT_BASE_URL = url.trim().endsWith('/') ? url.trim() : `${url.trim()}/`;
const AUTH_URL = new URL('auth/v1', PROJECT_BASE_URL).href;
const AUTH_USER_URL = new URL('auth/v1/user', PROJECT_BASE_URL).href;
const OWN_PROFILE_URL = new URL('rest/v1/user_profiles', PROJECT_BASE_URL).href;
const PROJECT_PUBLIC_KEY: string = anon;

/**
 * What is done when the auth server refuses the session, before auth-js
 * signs the phone out (session-refusal.ts). Set by the AuthProvider
 * (auth-context.tsx: account-disabled-sign-out.ts
 * checkDisabledAtSessionRefusal); none, nothing is held back.
 */
let sessionRefusalCheck: SessionRefusalCheck | null = null;

export function setSessionRefusalCheck(check: SessionRefusalCheck | null): void {
  sessionRefusalCheck = check;
}

/**
 * The start check (install-marker.ts): a start that finds a stored session and
 * no installation record asks for sign-in; the record is written after the
 * check. It runs once, here, before the client exists, and every use of the
 * stored session below waits for its answer (bounded, never rejects). It acts
 * on the storage itself, not through the client: the client's own sign-out
 * waits on this storage, and it keeps the session when the network is down.
 */
const SESSION_KEY_SUFFIXES = ['', '-code-verifier', '-user'];
const SERVER_END_TIMEOUT_MS = 5000;

const installationCheck = checkInstallationAtStart({
  readMarker: readInstallationMarker,
  readSession: async () => {
    // Rejects when the Keychain cannot be read: the check then changes nothing.
    const head = await SecureStore.getItemAsync(AUTH_STORAGE_KEY);
    if (head === null) return { present: false, accessToken: null };
    let accessToken: string | null = null;
    try {
      accessToken = storedSessionTokens(await ExpoSecureStoreAdapter.getItem(AUTH_STORAGE_KEY))?.accessToken ?? null;
    } catch {
      accessToken = null;
    }
    return { present: true, accessToken };
  },
  // The entries auth-js removes when a session ends, by the same adapter.
  removeSession: async () => {
    for (const suffix of SESSION_KEY_SUFFIXES) {
      await ExpoSecureStoreAdapter.removeItem(`${AUTH_STORAGE_KEY}${suffix}`);
    }
  },
  // Ends that session on the server, the request auth-js sends for a local
  // sign-out. Never awaited; the answer, or none, changes nothing.
  endOnServer: async (accessToken) => {
    if (!accessToken) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), SERVER_END_TIMEOUT_MS);
    try {
      await fetch(`${AUTH_URL}/logout?scope=local`, {
        method: 'POST',
        headers: { apikey: PROJECT_PUBLIC_KEY, Authorization: `Bearer ${accessToken}` },
        redirect: 'error',
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  },
  writeMarker: recordInstallation,
  timeoutMs: START_CHECK_TIMEOUT_MS,
});

/** The storage the client gets: every call waits for the start check first. */
const SessionStorageAfterCheck = {
  async getItem(key: string): Promise<string | null> {
    await installationCheck;
    return ExpoSecureStoreAdapter.getItem(key);
  },
  async setItem(key: string, value: string): Promise<void> {
    await installationCheck;
    return ExpoSecureStoreAdapter.setItem(key, value);
  },
  async removeItem(key: string): Promise<void> {
    await installationCheck;
    return ExpoSecureStoreAdapter.removeItem(key);
  },
};

export const supabase = createClient<Database>(url, anon, {
  auth: {
    storage: SessionStorageAfterCheck as never,
    storageKey: AUTH_STORAGE_KEY,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
  // Every request but a GET or a HEAD (row and storage writes, RPC calls, a
  // token refresh) counts as a write in flight: the phone update's Restart
  // now waits for it, since a restart cancels it (update-prompt-holds.ts).
  // The auth server's refusal of the session is checked before auth-js signs
  // the phone out on it, for at most SESSION_REFUSAL_CHECK_TIMEOUT_MS
  // (session-refusal.ts).
  global: {
    fetch: createSessionRefusalFetch(writeTrackingFetch, {
      authUrl: AUTH_URL,
      check: () => sessionRefusalCheck,
      timeoutMs: SESSION_REFUSAL_CHECK_TIMEOUT_MS,
    }),
  },
});

/**
 * The session persisted on this device and whose it is, WITHOUT a refresh
 * (auth-storage.ts explains why getSession() cannot answer this offline).
 * Rejects when SecureStore cannot be read.
 */
export function readDeviceAuthSession(): Promise<StoredAuthSession> {
  return installationCheck.then(() =>
    readStoredAuthSession(
      { head: (key) => SecureStore.getItemAsync(key), full: (key) => ExpoSecureStoreAdapter.getItem(key) },
      AUTH_STORAGE_KEY,
    ),
  );
}

/**
 * The session persisted on this device with its tokens, WITHOUT the auth
 * lock or a refresh, or null when none is stored or it names no account
 * (auth-storage.ts storedSessionTokens). Rejects when SecureStore cannot be
 * read. Read while auth-js holds its lock (session-refusal.ts), so never
 * through the client.
 */
export async function readDeviceSessionTokens(): Promise<StoredSessionTokens | null> {
  return storedSessionTokens(await SessionStorageAfterCheck.getItem(AUTH_STORAGE_KEY));
}

/**
 * The account's own profile row (`id, disabled_at`), read with `accessToken`
 * as the bearer and no other: OUTSIDE the client, which would wait on the
 * auth lock that auth-js holds while the refused request is checked
 * (session-refusal.ts), and would send the public key once the session is
 * gone. The same row the account check reads (set-up-inputs-source.ts).
 */
export function fetchOwnProfile(
  userId: string,
  accessToken: string,
  signal: AbortSignal,
): Promise<Response> {
  const query = `?select=id,disabled_at&id=eq.${encodeURIComponent(userId)}`;
  return fetch(`${OWN_PROFILE_URL}${query}`, {
    method: 'GET',
    headers: {
      apikey: PROJECT_PUBLIC_KEY,
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
    // The token goes to this address and no other: a redirect is refused
    // (expo/fetch passes it to the native request, which fails it).
    redirect: 'error',
    signal,
  });
}

/**
 * Ask the Auth server whether it still accepts an access token: GET
 * /auth/v1/user, OUTSIDE auth-js, so the answer changes nothing on this device
 * (session-check.ts). auth-js's own getUser() removes the session from the
 * device when the server answers session_not_found, even with the token passed
 * in (auth-js 2.105.1 GoTrueClient.js:2480-2511), and the caller has to keep
 * it there for what it does next.
 *
 * The request auth-js itself makes for getUser(): the project's public key,
 * the token as the bearer, and the API version that makes the server name its
 * error codes (auth-js lib/fetch.js _request). Rejects when the request cannot
 * be made or is aborted.
 */
export function fetchAuthUser(accessToken: string, signal: AbortSignal): Promise<Response> {
  return fetch(AUTH_USER_URL, {
    method: 'GET',
    headers: {
      apikey: PROJECT_PUBLIC_KEY,
      Authorization: `Bearer ${accessToken}`,
      'X-Supabase-Api-Version': '2024-01-01',
    },
    signal,
  });
}
