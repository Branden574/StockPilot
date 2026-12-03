import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A DISABLED ACCOUNT'S 401, AS THE WEB API REALLY SENDS IT, forces the
 * session refresh (review of docket #598 A25). The bodies are read from the
 * web routes themselves, not written here: a route answers a null
 * withApiContext (apps/web lib/auth/api-context.ts, which returns null for a
 * disabled account) with `{ error: 'unauthenticated' }` or `{ error:
 * 'unauthorized' }`, the same body it sends for every other reason. It goes
 * through the real api() and the real 401 bus to the real answer; only the
 * network, the session read and the refresh itself are faked.
 */

vi.hoisted(() => {
  (globalThis as Record<string, unknown>).__DEV__ = true;
});
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(async () => null) },
}));
vi.mock('expo-constants', () => ({ default: { expoConfig: { extra: {} } } }));
vi.mock('./supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({
        data: { session: { access_token: 'token-u1', user: { id: 'u1' } } },
      })),
    },
  },
}));
vi.mock('./request-cancellation', () => ({ registerInFlight: vi.fn(() => vi.fn()) }));

import {
  __resetSessionEndedForTests,
  __resetUnauthorizedBusForTests,
  answerUnauthorized,
  AUTH_SIGN_IN_ROUTE,
  setUnauthorizedHandler,
  signedOutRoute,
} from './account-eviction';
import { api, ApiError } from './api';
import { resetForcedRefreshBudgetsForTests } from './forced-refresh-budget';

const WEB_SRC = path.resolve(__dirname, '../../../web/src');
const webFile = (rel: string) => readFileSync(path.join(WEB_SRC, rel), 'utf8');

/**
 * The body a web route answers a null context with, read from the route:
 * the object literal in `if (!ctx) return NextResponse.json({ ... }, {
 * status: 401 });`, turned into the JSON it sends.
 */
function unauthorizedBodyOf(route: string): string {
  const match = webFile(route).match(
    /if \(!ctx\) return NextResponse\.json\((\{[^{}]*\}), \{ status: 401 \}\);/,
  );
  if (!match) throw new Error(`no 401 for a null context in ${route}`);
  const json = match[1].replace(/'/g, '"').replace(/([{,]\s*)([A-Za-z_]\w*)\s*:/g, '$1"$2":');
  return JSON.stringify(JSON.parse(json));
}

const ROUTES = [
  // A queued stock adjustment from the phone.
  'app/api/v1/items/[id]/adjust/route.ts',
  // The permissions read every screen makes.
  'app/api/v1/me/permissions/route.ts',
];

function respondWith(status: number, body: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: status >= 200 && status < 300,
      status,
      text: async () => body,
      json: async () => JSON.parse(body),
    })),
  );
}

/** What auth-js answers a disabled (banned) account's refresh with. */
const BANNED = {
  data: { session: null, user: null },
  error: { name: 'AuthApiError', status: 400, code: 'user_banned' },
};

beforeEach(() => {
  __resetUnauthorizedBusForTests();
  __resetSessionEndedForTests();
  resetForcedRefreshBudgetsForTests();
});
afterEach(() => {
  __resetUnauthorizedBusForTests();
  vi.unstubAllGlobals();
});

describe("a disabled account's 401, in the body the web API sends, forces the refresh", () => {
  it('the web API answers a disabled account with a null context, so with these bodies', () => {
    expect(webFile('lib/auth/api-context.ts')).toContain(
      'if (accountIsDisabledOrThrow(status)) return null;',
    );
    expect(ROUTES.map(unauthorizedBodyOf)).toEqual([
      JSON.stringify({ error: 'unauthenticated' }),
      JSON.stringify({ error: 'unauthorized' }),
    ]);
  });

  it.each(ROUTES)(
    '%s: the refresh runs, and its refusal signs the phone out to sign-in',
    async (route) => {
      const refresh = vi.fn(async () => BANNED);
      const signOutLocal = vi.fn(async () => {});
      setUnauthorizedHandler(() => {
        void answerUnauthorized({
          // The user read still answers for a banned user while the token lives.
          probe: async () => 'active',
          current: () => 'ok',
          refresh,
          signOutLocal,
          storedSession: async () => ({ present: true, userId: 'u1' }),
          applyGate: () => {},
        });
      });
      respondWith(401, unauthorizedBodyOf(route));
      const err = await api('/api/v1/items/item-1/adjust', { method: 'POST', body: {} }).catch(
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(401);
      await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(signOutLocal).toHaveBeenCalledTimes(1));
      expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
    },
  );
});
