/**
 * The pending "use Face ID next time?" offer (N116).
 *
 * A password sign-in marks it; RootGate's host (components/biometric-offer-host.tsx)
 * shows the sheet. It lives here, outside any screen, because the screen that
 * marks it is unmounted by the root redirect the moment the session exists.
 * In memory only: an offer never outlives the app launch it was marked in.
 */

let pending = false;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of [...listeners]) l();
}

/** A password sign-in succeeded: offer biometric unlock once the app is in. */
export function offerBiometricOptIn(): void {
  if (pending) return;
  pending = true;
  emit();
}

export function clearBiometricOffer(): void {
  if (!pending) return;
  pending = false;
  emit();
}

export function biometricOfferPending(): boolean {
  return pending;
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
  pending: boolean;
  userId: string | null;
  cap: { hasHardware: boolean; isEnrolled: boolean } | null;
  enabled: boolean | null;
}): 'none' | 'wait' | 'show' | 'drop' {
  if (!input.pending) return 'none';
  if (!input.userId || !input.cap || input.enabled === null) return 'wait';
  if (!input.cap.hasHardware || !input.cap.isEnrolled || input.enabled) return 'drop';
  return 'show';
}
