import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * The installation marker (S156, release 1).
 *
 * One small entry in AsyncStorage, written at every start of the app. On iOS
 * AsyncStorage keeps its files in the app's own container
 * (Application Support/<bundle id>/RCTAsyncLocalStorage_V1), which goes away
 * with the app; the Keychain does not. The marker therefore tells a first
 * start of an install from a later one.
 *
 * This release only WRITES the marker. Nothing reads it yet, nothing is
 * signed out, nothing is drawn. The next release asks for it through
 * readInstallationMarker().
 *
 * The write never gates a start: the root layout starts it without waiting,
 * and a refusal is logged like the neighbouring start-up code does
 * (app/_layout.tsx, install-id.ts) and tried again at the next start. The key
 * is outside the 'workspace.' prefix, so no sign-out or eviction sweep
 * removes it (account-eviction.ts).
 */
export const INSTALL_MARKER_KEY = 'sp.installation.v1';
export const INSTALL_MARKER_VALUE = '1';

export type InstallMarkerState = 'present' | 'absent' | 'unreadable';

/** The pure part of the read: what a stored value says. */
export function markerStateFromValue(value: string | null | undefined): 'present' | 'absent' {
  return value === INSTALL_MARKER_VALUE ? 'present' : 'absent';
}

/**
 * Whether this install holds the marker. 'unreadable' (the store refused) is
 * its own answer: it says nothing about the install, and the caller must not
 * treat it as 'absent'.
 */
export async function readInstallationMarker(): Promise<InstallMarkerState> {
  try {
    return markerStateFromValue(await AsyncStorage.getItem(INSTALL_MARKER_KEY));
  } catch (e) {
    console.warn('[install-marker] the marker could not be read', e);
    return 'unreadable';
  }
}

let pending: Promise<void> | null = null;

/**
 * Writes the marker unless it is there. Idempotent, once per JS runtime, and
 * never rejects.
 */
export function recordInstallation(): Promise<void> {
  if (!pending) pending = write();
  return pending;
}

async function write(): Promise<void> {
  try {
    let present = false;
    try {
      present = markerStateFromValue(await AsyncStorage.getItem(INSTALL_MARKER_KEY)) === 'present';
    } catch (e) {
      console.warn('[install-marker] the marker could not be read', e);
    }
    if (!present) await AsyncStorage.setItem(INSTALL_MARKER_KEY, INSTALL_MARKER_VALUE);
  } catch (e) {
    console.warn('[install-marker] the marker was not written', e);
  }
}
