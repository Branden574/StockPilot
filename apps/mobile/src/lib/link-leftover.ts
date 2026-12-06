/**
 * A LINK'S LEFTOVER ON THE ROOT ROUTE (walk F3, B1 and B2).
 *
 * A link that arrives while the app runs (stockpilot://welcome, a push tap, a
 * universal link) reaches the navigation container as a navigate to its one
 * route, the app's root layout, with the link's screens as that route's
 * params: { screen: '(auth)', params: { screen: 'welcome' } }. RootGate's
 * Stack opens the screen and the params stay on the root route for the rest
 * of the process.
 *
 * When a gate replaces the Stack and the Stack later mounts again, expo-router
 * (57, useNavigationBuilder) hands that leftover to the screen it names as its
 * initial params, already taken or not. For the auth group, the Stack's first
 * screen, that opens Welcome, the redirect in RootGate sees the auth group
 * already shown, and signedOutRoute() (Sign in, after a disabled sign-out) is
 * never read.
 *
 * So when the Stack leaves (gate-link-leftover.test.ts), an auth-group
 * leftover is cleared and the Stack mounts again on its first screen, as it
 * does with no link. Only then: a link that arrives while the gate is up comes
 * after the clear and opens once the gate lets go. Only the auth group: the
 * leftover of a link to any other screen changes nothing where the Stack opens
 * and is left as it is.
 */

/**
 * The keys a link's navigate leaves, set to undefined: the same four
 * getActionFromState itself resets when it merges a link's params.
 */
export const LINK_LEFTOVER_CLEARED = Object.freeze({
  initial: undefined,
  screen: undefined,
  params: undefined,
  state: undefined,
});

/** The root route's navigation, as RootGate's useNavigation() hands it out. */
export interface RootRouteNavigation {
  getState(): { routes: readonly { key: string; params?: object }[] } | undefined;
  setParams(params: typeof LINK_LEFTOVER_CLEARED): void;
}

/** True when the params are a link's leftover for the auth group. */
export function isAuthLinkLeftover(params: unknown): boolean {
  return (
    typeof params === 'object' &&
    params !== null &&
    (params as { screen?: unknown }).screen === '(auth)'
  );
}

/**
 * Clears an auth-group leftover from the root route `routeKey`, read from the
 * navigator's state now. Returns whether it cleared one. Never throws: a
 * failure leaves the landing as it was before this fix.
 */
export function clearAuthLinkLeftover(navigation: RootRouteNavigation, routeKey: string): boolean {
  try {
    const route = navigation.getState()?.routes.find((r) => r.key === routeKey);
    if (!isAuthLinkLeftover(route?.params)) return false;
    navigation.setParams(LINK_LEFTOVER_CLEARED);
    return true;
  } catch {
    return false;
  }
}
