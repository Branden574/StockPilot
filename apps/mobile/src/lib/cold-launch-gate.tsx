import * as React from 'react';

/**
 * Cold-launch gate. While the branded ColdLaunchSplash is on screen, the
 * BiometricLockScreen (rendered UNDERNEATH the splash for a blank-frame-free
 * crossfade) must NOT auto-fire Face ID — otherwise the system prompt scans
 * behind the splash and is already done by the time it fades. The splash flips
 * `splashActive` to false at hand-off, which releases the lock's auto-prompt.
 *
 * `splashOnScreen` stays true a little longer, until the splash's dissolve
 * has ended and it is unmounted. The shared Modal (components/ui/modal.tsx)
 * presents no sheet while it is true: a Modal is a native view above the
 * root view, so a sheet that opens by itself at launch (the app tour's offer,
 * What's New) was drawn over the animation, its backdrop darkening it
 * (docket B152). The sheet keeps its own state and is presented the moment
 * the splash has gone.
 *
 * Both default to `false` so a WARM re-lock (no splash) auto-prompts
 * immediately and presents sheets at once, exactly as before. Only the
 * cold-launch path holds them true.
 */
export interface ColdLaunchGate {
  /** From the cold start to the splash's hand-off (the dissolve begins). */
  splashActive: boolean;
  /** From the cold start until the splash has dissolved and is gone. */
  splashOnScreen: boolean;
}

const ColdLaunchGateContext = React.createContext<ColdLaunchGate>({
  splashActive: false,
  splashOnScreen: false,
});

export function ColdLaunchGateProvider({
  splashActive,
  splashOnScreen,
  children,
}: {
  splashActive: boolean;
  splashOnScreen: boolean;
  children: React.ReactNode;
}) {
  const value = React.useMemo(
    () => ({ splashActive, splashOnScreen }),
    [splashActive, splashOnScreen],
  );
  return <ColdLaunchGateContext.Provider value={value}>{children}</ColdLaunchGateContext.Provider>;
}

export function useColdLaunchGate(): ColdLaunchGate {
  return React.useContext(ColdLaunchGateContext);
}
