import type { BiometricCapability } from './biometric';

/**
 * The words that name the phone's biometric (N67). A Touch ID iPhone was told
 * "Look at your screen to unlock." and "...then enable Face ID in Settings.":
 * the sentences now follow the type the device reports
 * (getBiometricCapability, from expo-local-authentication's supported types).
 * Face ID and Touch ID are named; any other type, or none known yet, gets a
 * neutral sentence. Pure: words only, nothing here decides what unlocks.
 */

type Label = BiometricCapability['label'] | null | undefined;

/** "Face ID" or "Touch ID" when the device has one of them, else null. */
export function biometricName(label: Label): 'Face ID' | 'Touch ID' | null {
  return label === 'Face ID' || label === 'Touch ID' ? label : null;
}

/** The lock screen's sentence before its emphasised "unlock.". */
export function lockSentenceLead(label: Label): string {
  const name = biometricName(label);
  if (name === 'Face ID') return 'Look at your screen to';
  if (name === 'Touch ID') return 'Use Touch ID to';
  return 'Confirm it’s you to';
}

/** Sign-in's "Sign in with ..." tapped with no session on this phone yet. */
export function signInFirstMessage(label: Label): string {
  return `Sign in with your password first, then enable ${biometricName(label) ?? 'biometric unlock'} in Settings.`;
}

/** Sign-in's "Sign in with ..." tapped for an account that has not turned it on. */
export function enableFirstMessage(label: Label): string {
  return `Enable ${biometricName(label) ?? 'biometric unlock'} for this account in Settings · Security first.`;
}
