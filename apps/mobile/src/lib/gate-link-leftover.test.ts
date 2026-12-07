import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';

import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CommonActions, StackRouter } from 'expo-router/build/react-navigation/routers';
import { getActionFromState } from 'expo-router/build/react-navigation/core/getActionFromState';

import { effectCallback } from './__fixtures__/screen-functions';
import { parseTsx, readSource, tagOf } from './__fixtures__/jsx-touch-audit';
import {
  __resetSessionEndedForTests,
  AUTH_SIGN_IN_ROUTE,
  clearSessionEnded,
  markSessionEnded,
  signedOutRoute,
} from './account-eviction';
import { rewriteWebPath } from './web-path-rewrite';

/**
 * A LINK'S LEFTOVER ON THE ROOT ROUTE, AND THE GATES (walk F3, B1 and B2).
 *
 * A link that arrives while the app runs (stockpilot://welcome, a push tap,
 * a universal link) is dispatched by expo-router 57's useLinking.native.js to
 * the navigation container as a NAVIGATE to its one route, `__root` (the app's
 * root layout), carrying the link's screens as that route's params:
 * { screen: '(auth)', params: { screen: 'welcome' } }. The RootGate Stack
 * mounted under it takes them and opens the screen. The params stay on
 * `__root` for the rest of the process, marked as taken.
 *
 * When a gate (disabled screen, code or passkey screen, Face ID lock, set-up
 * hold) replaces RootGate's Stack, the Stack's state goes with it. When the
 * Stack mounts again, useNavigationBuilder hands the leftover `params.params`
 * to the route the leftover names as that route's initial params, taken or
 * not, so `(auth)`, the Stack's first screen, opens on Welcome. The auth group
 * is then already shown, the redirect does nothing, and signedOutRoute() is
 * never read.
 *
 * Run here: the real routers and getActionFromState from the installed
 * expo-router, the real redirect effect read from app/_layout.tsx, and
 * whatever RootGate mounts beside its Stack, run as it mounts and unmounts.
 * What is modelled is the one rule of useNavigationBuilder a navigator mounts
 * with (stackFirstState below); the last describe pins the installed source
 * it is modelled on, so an expo-router upgrade stops here first.
 *
 * Made-up data only (the repository is public).
 */

const MOBILE_ROOT = path.resolve(__dirname, '../..');
const LAYOUT = 'app/_layout.tsx';
const RESET_FILE = 'src/components/auth-link-leftover-reset.tsx';

const ORDER_ID = '0e000000-0000-4000-8000-0000000000a1';
const ITEM_ID = '0e000000-0000-4000-8000-0000000000b2';

// ── What RootGate renders beside its Stack ───────────────────────────────

/** The tags of the elements in RootGate's last return: the Stack and what sits beside it. */
function stackBranchTags(): string[] {
  const sf = parseTsx(readSource(path.join(MOBILE_ROOT, LAYOUT)), LAYOUT);
  let fragment: ts.JsxFragment | undefined;
  const visit = (n: ts.Node): void => {
    if (
      ts.isJsxFragment(n) &&
      n.children.some(
        (c) => (ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c)) && tagOf(c, sf) === 'Stack',
      )
    ) {
      fragment = n;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (!fragment) throw new Error(`${LAYOUT}: no fragment holding the Stack`);
  return fragment.children
    .filter((c): c is ts.JsxElement | ts.JsxSelfClosingElement =>
      ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c),
    )
    .map((c) => tagOf(c, sf));
}

/** The names of RootGate's Stack.Screen children, in order: the first is the Stack's first screen. */
function stackScreenNames(): string[] {
  const src = readFileSync(path.join(MOBILE_ROOT, LAYOUT), 'utf8');
  return [...src.matchAll(/<Stack\.Screen name="([^"]+)"/g)].map((m) => m[1]!);
}

/**
 * The (auth) group's screens in expo-router's order. No link: its first
 * screen, Sign in (walk F3 A1 to A4: every remount after a gate with no link
 * landed on Sign in, the redirect not running).
 */
const AUTH_SCREENS = ['sign-in', 'welcome'];

// ── The navigation container, on the real routers ────────────────────────

type Params = Record<string, unknown> | undefined;
type Route = { key: string; name: string; params?: Params };
type State = { key: string; index: number; routes: Route[]; routeNames: string[] };

const LINKING = {
  screens: {
    __root: {
      screens: {
        '(auth)': { screens: { 'sign-in': 'sign-in', welcome: 'welcome' } },
        'order/[id]': 'order/:id',
        'item/[id]': 'item/:id',
      },
    },
  },
};

const rootRouter = StackRouter({});
const ROOT_OPTS = { routeNames: ['__root'], routeParamList: {}, routeGetIdList: {} };
let rootState: State;
/** Params objects a mounted Stack has already taken (useNavigationBuilder's CONSUMED_PARAMS mark). */
let taken: WeakSet<object>;

const rootRoute = (): Route => rootState.routes[0]!;
const dispatch = (action: object) => {
  rootState = (rootRouter.getStateForAction(rootState as never, action as never, ROOT_OPTS as never) ??
    rootState) as State;
};

/** The `__root` route's navigation, as RootGate's useNavigation() hands it out. */
const rootNavigation = {
  getState: () => rootState,
  setParams: (params: object) =>
    dispatch({ source: rootRoute().key, ...CommonActions.setParams(params as never) }),
};

/** A path as useLinking.native.js receives it (after +native-intent.ts), as the state getStateFromPath gives. */
function stateForPath(p: string): object {
  const order = p.match(/^\/order\/([^/?]+)$/);
  const item = p.match(/^\/item\/([^/?]+)$/);
  const leaf = order
    ? { name: 'order/[id]', params: { id: order[1] }, path: p }
    : item
      ? { name: 'item/[id]', params: { id: item[1] }, path: p }
      : p === '/welcome' || p === '/sign-in'
        ? { name: '(auth)', state: { routes: [{ name: p.slice(1), path: p }] } }
        : null;
  if (!leaf) throw new Error(`no route for ${p} in this test`);
  return { routes: [{ name: '__root', state: { routes: [leaf] } }] };
}

/** useLinking.native.js's listener: a link that arrives while the app runs. */
function linkArrives(p: string): void {
  const action = getActionFromState(stateForPath(p) as never, LINKING as never);
  expect(action?.type).toBe('NAVIGATE');
  dispatch(action!);
  if (stack.shown) taken.add(rootRoute().params as object);
}

/**
 * useNavigationBuilder (expo-router 57.0.21), the state a navigator mounts
 * with when it holds none: params not yet taken become the state; taken or
 * not, `params.params` become the initial params of the route `params.screen`
 * names; otherwise the router's initial state, the first screen.
 */
function stackFirstState(routeNames: string[], params: Params, alreadyTaken: boolean) {
  const router = StackRouter({});
  const routeParamList = Object.fromEntries(
    routeNames.map((curr) => {
      const fromParams =
        params?.state == null && params?.initial !== false && params?.screen === curr
          ? (params.params as Params)
          : undefined;
      return [curr, fromParams !== undefined ? { ...fromParams } : undefined];
    }),
  );
  const opts = { routeNames, routeParamList, routeGetIdList: {} };
  const fromParams =
    !alreadyTaken && typeof params?.screen === 'string' && params.initial !== false
      ? { routes: [{ name: params.screen, params: params.params, path: params.path }] }
      : undefined;
  const s = (
    fromParams
      ? router.getRehydratedState(fromParams as never, opts as never)
      : router.getInitialState(opts as never)
  ) as unknown as { index: number; routes: Route[] };
  return s.routes[s.index]!;
}

// ── RootGate's redirect, and the Stack's life ────────────────────────────

const replaced: string[] = [];
const router = { replace: (to: string) => replaced.push(to) };

function redirect(session: object | null, segments: string[]): void {
  effectCallback<() => void>(LAYOUT, "const inAuthGroup = segments[0] === '(auth)';", {
    loading: false,
    accountGate: { state: 'ok' },
    mfaRequired: false,
    setUpHold: null,
    session,
    segments,
    router,
    signedOutRoute,
    clearSessionEnded,
  })();
}

type Landing = { route: string; params?: Params };

const stack = {
  shown: false,
  cleanups: [] as (() => void)[],
};

/** What RootGate mounts beside its Stack, with its effects run (and their clean-ups kept). */
async function mountBesideStack(): Promise<void> {
  for (const tag of stackBranchTags()) {
    if (tag !== 'AuthLinkLeftoverReset') continue;
    const { clearAuthLinkLeftover } = await import('./link-leftover');
    const effect = effectCallback<() => (() => void) | void>(RESET_FILE, 'clearAuthLinkLeftover', {
      navigation: rootNavigation,
      key: rootRoute().key,
      clearAuthLinkLeftover,
    });
    const cleanup = effect();
    if (cleanup) stack.cleanups.push(cleanup);
  }
}

/** RootGate returns its Stack: it mounts, takes the root route's params, and the redirect runs. */
async function stackMounts(session: object | null): Promise<Landing> {
  const params = rootRoute().params;
  const top = stackFirstState(stackScreenNames(), params, params ? taken.has(params) : false);
  if (params) taken.add(params);
  stack.shown = true;
  await mountBesideStack();
  let landing: Landing;
  let segments: string[];
  if (top.name === '(auth)') {
    const auth = stackFirstState(AUTH_SCREENS, top.params, false);
    segments = ['(auth)', auth.name];
    landing = { route: `/(auth)/${auth.name}` };
  } else {
    segments = top.name.split('/');
    landing = { route: top.name, params: top.params };
  }
  replaced.length = 0;
  redirect(session, segments);
  return replaced.length ? { route: replaced.at(-1)! } : landing;
}

/** A gate (disabled screen, code or passkey screen, lock, set-up hold) replaces the Stack. */
function gateReplacesStack(): void {
  for (const cleanup of stack.cleanups.splice(0)) cleanup();
  stack.shown = false;
}

const SESSION = { user: { id: '0d000000-0000-0000-0000-0000000000c1' } };

beforeEach(() => {
  rootState = rootRouter.getInitialState(ROOT_OPTS as never) as unknown as State;
  taken = new WeakSet();
  stack.shown = false;
  stack.cleanups = [];
  replaced.length = 0;
  __resetSessionEndedForTests();
});

afterEach(() => {
  __resetSessionEndedForTests();
});

// ── The walk F3 sequence ─────────────────────────────────────────────────

describe('a link to Welcome earlier in the run, then a gate, then a disabled sign-out (walk F3 B1, B2)', () => {
  it('lands on the sign-in screen signedOutRoute() names, not Welcome', async () => {
    // Signed out at launch: Welcome. The walk's link to it, then Sign in.
    await stackMounts(null);
    linkArrives('/welcome');
    expect(rootRoute().params).toMatchObject({ screen: '(auth)', params: { screen: 'welcome' } });
    // Signed in: the redirect sends the phone into the app.
    // The account is disabled: a gate replaces the Stack (the walk's set-up
    // hold, "Your access could not be checked"), and the phone is signed out.
    gateReplacesStack();
    markSessionEnded();
    expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
    // The gate lets go with no session: the Stack mounts again.
    expect(await stackMounts(null)).toEqual({ route: AUTH_SIGN_IN_ROUTE });
  });

  it('a link to Sign in leaves nothing that changes where the Stack opens, either', async () => {
    await stackMounts(null);
    linkArrives('/sign-in');
    gateReplacesStack();
    markSessionEnded();
    expect(await stackMounts(null)).toEqual({ route: AUTH_SIGN_IN_ROUTE });
  });
});

// ── Links that must still take effect ────────────────────────────────────

describe('links that should take effect still do', () => {
  it('a push tap while a gate is up opens its order once the gate lets go, after an earlier link to Welcome', async () => {
    await stackMounts(null);
    linkArrives('/welcome');
    gateReplacesStack();
    // use-push-notifications.ts: a web path, through the one rewriter.
    const native = rewriteWebPath(`/dashboard/orders/${ORDER_ID}`);
    expect(native).toBe(`/order/${ORDER_ID}`);
    linkArrives(native);
    expect(await stackMounts(SESSION)).toEqual({
      route: 'order/[id]',
      params: { id: ORDER_ID },
    });
  });

  it('a push tap while a gate is up, with no earlier link: its order opens once the gate lets go', async () => {
    await stackMounts(SESSION);
    gateReplacesStack();
    linkArrives(rewriteWebPath(`/dashboard/orders/${ORDER_ID}`));
    expect(await stackMounts(SESSION)).toEqual({
      route: 'order/[id]',
      params: { id: ORDER_ID },
    });
  });

  it('a signed-in deep link that arrives while a gate is up opens once one gate gives way to another and then to the app', async () => {
    await stackMounts(SESSION);
    gateReplacesStack();
    linkArrives(`/item/${ITEM_ID}`);
    // The lock gives way to the set-up hold: the Stack never mounts between.
    expect(await stackMounts(SESSION)).toEqual({ route: 'item/[id]', params: { id: ITEM_ID } });
  });

  it('a link to Welcome that arrives while a gate is up, signed out, still opens Welcome after it', async () => {
    await stackMounts(null);
    gateReplacesStack();
    linkArrives('/welcome');
    expect(await stackMounts(null)).toEqual({ route: '/(auth)/welcome' });
  });

  it("a signed-in deep link taken while the Stack showed: a later gate leaves the root route's params as they are", async () => {
    await stackMounts(SESSION);
    linkArrives(`/item/${ITEM_ID}`);
    const before = rootRoute().params;
    gateReplacesStack();
    expect(rootRoute().params).toBe(before);
    // As on main: the Stack opens on its first screen and the redirect sends the session home.
    expect(await stackMounts(SESSION)).toEqual({ route: '/' });
  });
});

// ── The clear itself ─────────────────────────────────────────────────────

describe('clearAuthLinkLeftover', () => {
  const nav = (params: object | undefined) => {
    const sets: object[] = [];
    return {
      sets,
      navigation: {
        getState: () => ({ routes: [{ key: 'root-key', params }] }),
        setParams: (p: object) => sets.push(p),
      },
    };
  };

  it("clears the four keys a link's navigate leaves, and only for the auth group", async () => {
    const { clearAuthLinkLeftover, LINK_LEFTOVER_CLEARED } = await import('./link-leftover');
    const auth = nav({ initial: true, screen: '(auth)', params: { screen: 'welcome' }, pop: true });
    expect(clearAuthLinkLeftover(auth.navigation, 'root-key')).toBe(true);
    expect(auth.sets).toEqual([LINK_LEFTOVER_CLEARED]);
    expect(Object.keys(LINK_LEFTOVER_CLEARED).sort()).toEqual(['initial', 'params', 'screen', 'state']);

    for (const params of [
      undefined,
      { screen: 'order/[id]', params: { id: ORDER_ID } },
      { screen: '(drawer)' },
      { state: { routes: [] } },
    ]) {
      const other = nav(params);
      expect(clearAuthLinkLeftover(other.navigation, 'root-key')).toBe(false);
      expect(other.sets).toEqual([]);
    }
    const elsewhere = nav({ screen: '(auth)' });
    expect(clearAuthLinkLeftover(elsewhere.navigation, 'another-key')).toBe(false);
  });

  it('never throws: a navigator that fails leaves things as they were', async () => {
    const { clearAuthLinkLeftover } = await import('./link-leftover');
    const broken = {
      getState: () => {
        throw new Error('not ready');
      },
      setParams: () => undefined,
    };
    expect(clearAuthLinkLeftover(broken, 'root-key')).toBe(false);
  });
});

// ── What RootGate mounts, and the rule it is modelled on ─────────────────

describe('the reset beside the Stack, and the installed expo-router it relies on', () => {
  it('RootGate mounts the reset once, beside its Stack, after every gate', () => {
    const tags = stackBranchTags();
    expect(tags.filter((t) => t === 'AuthLinkLeftoverReset')).toHaveLength(1);
    expect(tags[0]).toBe('Stack');
    expect(stackScreenNames()[0]).toBe('(auth)');
  });

  it('is modelled on expo-router 57.0.21 as installed', () => {
    const req = createRequire(path.join(MOBILE_ROOT, 'package.json'));
    const pkg = req.resolve('expo-router/package.json');
    expect(JSON.parse(readFileSync(pkg, 'utf8')).version).toBe('57.0.21');
    const dir = path.dirname(pkg);
    const builder = readFileSync(
      path.join(dir, 'build/react-navigation/core/useNavigationBuilder.js'),
      'utf8',
    );
    expect(builder).toContain(
      'const initialParamsFromParams = route?.params?.state == null &&\n                route?.params?.initial !== false &&\n                route?.params?.screen === curr\n                ? route.params.params\n                : undefined;',
    );
    expect(builder).toContain(
      'const paramsForState = isNestedParamsConsumed ? undefined : route?.params;',
    );
    const linking = readFileSync(path.join(dir, 'build/fork/useLinking.native.js'), 'utf8');
    expect(linking).toContain('const action = getActionFromStateRef.current(state, configRef.current);');
    expect(linking).toContain('navigation.dispatch(action);');
  });
});
