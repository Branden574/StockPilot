/**
 * The pending "use Face ID next time?" offer (N116).
 *
 * A password sign-in marks it; RootGate's host (components/biometric-offer-host.tsx)
 * shows the sheet. It lives here, outside any screen, because the screen that
 * marks it is unmounted by the root redirect the moment the session exists.
 * In memory only: an offer never outlives the app launch it was marked in.
 */

/** The offer's place in the one-interruption lock (lib/tour-targets.ts). */
export const BIOMETRIC_OFFER_LOCK_ID = 'biometric-offer';

/** The account whose password sign-in marked the offer, or null. */
let pendingFor: string | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of [...listeners]) l();
}

/**
 * A password sign-in succeeded: offer biometric unlock to that account once the
 * app is in. The marker carries the account, so it is never another person's.
 */
export function offerBiometricOptIn(userId: string | null | undefined): void {
  if (!userId || pendingFor === userId) return;
  pendingFor = userId;
  emit();
}

export function clearBiometricOffer(): void {
  if (pendingFor === null) return;
  pendingFor = null;
  emit();
}

export function biometricOfferFor(): string | null {
  return pendingFor;
}

export function subscribeBiometricOffer(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * What the host does next. `cap` and `enabled` are null until read.
 * - none: nothing was marked.
 * - wait: marked, but the session or a read is not here yet.

 * - show: biometrics are available and not yet switched on for this user.
 * - drop: not available, or already on: the offer is cleared.
 */
export function offerDecision(input: {
  pendingFor: string | null;
  userId: string | null;
  cap: { hasHardware: boolean; isEnrolled: boolean } | null;
  enabled: boolean | null;
}): 'none' | 'wait' | 'show' | 'drop' {
  if (!input.pendingFor) return 'none';
  if (!input.userId) return 'wait';
  // Marked for another account: never theirs.
  if (input.pendingFor !== input.userId) return 'drop';
  if (!input.cap || input.enabled === null) return 'wait';
  if (!input.cap.hasHardware || !input.cap.isEnrolled || input.enabled) return 'drop';
  return 'show';
}
