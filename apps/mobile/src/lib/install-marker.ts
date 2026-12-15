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
 * Release 2 (checkInstallationAtStart below) is the rule: a start with a
 * stored session and no installation record asks for sign-in, and the record
 * is written only after that check. The write never gates a start, and a
 * refusal is logged like the neighbouring start-up code does (install-id.ts)
 * and tried again at the next start. The key is outside the 'workspace.'
 * prefix, so no sign-out or eviction sweep removes it (account-eviction.ts).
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

/** What the start check found. */
export type StartCheckOutcome =
  /** The record is there: nothing to decide. */
  | 'kept'
  /** No record and no session: the record is written. */
  | 'no-session'
  /** No record and a stored session: the session was removed. */
  | 'session-removed'
  /** A read was refused or did not answer: nothing was changed. */
  | 'unreadable'
  /** The stored session could not be removed: nothing was changed. */
  | 'removal-failed';

export interface StoredSessionProbe {
  present: boolean;
  /** The stored tokens, read before the removal, for ending the session on the server. */
  accessToken: string | null;
  refreshToken: string | null;
}

export interface StartCheckDeps {
  readMarker(): Promise<InstallMarkerState>;
  /** Rejects when the session store cannot be read. */
  readSession(): Promise<StoredSessionProbe>;
  /** Removes the stored session locally; never depends on the network. */
  removeSession(): Promise<void>;
  /**
   * Ends the removed session on the server (end-stored-session.ts). Called
   * after the local removal succeeded, never awaited, never able to change the
   * outcome.
   */
  endOnServer(tokens: { accessToken: string | null; refreshToken: string | null }): void | Promise<void>;
  writeMarker(): Promise<void>;
  /** The bound on each read and on the removal. */
  timeoutMs: number;
}

export const START_CHECK_TIMEOUT_MS = 3000;

const TIMED_OUT: unique symbol = Symbol('timed out');

function bounded<T>(work: () => Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(TIMED_OUT), ms);
    let p: Promise<T>;
    try {
      p = Promise.resolve(work());
    } catch (e) {
      clearTimeout(timer);
      reject(e);
      return;
    }
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

let checking: Promise<StartCheckOutcome> | null = null;

/**
 * The rule. Once per JS runtime, never rejects. Reads the record and whether a
 * stored session exists, each bounded; with no record and a session it removes
 * the session locally, asks the server to end it (unawaited) and only then
 * writes the record. Everything that uses the stored session at start
 * waits for the answer (supabase.ts).
 *
 * Anything unclear changes nothing and writes nothing: a refused or unanswered
 * read of the record or of the session, or a removal that failed, keeps the
 * session and leaves the record as it was, so the next start checks again. The
 * record is written only after a clear answer: absent with no session, or
 * absent with the session removed. A present record needs no write.
 */
export function checkInstallationAtStart(deps: StartCheckDeps): Promise<StartCheckOutcome> {
  if (!checking) checking = runStartCheck(deps);
  return checking;
}

async function runStartCheck(deps: StartCheckDeps): Promise<StartCheckOutcome> {
  try {
    const [marker, session] = await Promise.all([
      bounded(() => deps.readMarker(), deps.timeoutMs).catch((): typeof TIMED_OUT => TIMED_OUT),
      bounded(() => deps.readSession(), deps.timeoutMs).catch((): typeof TIMED_OUT => TIMED_OUT),
    ]);
    const state: InstallMarkerState = marker === TIMED_OUT ? 'unreadable' : marker;
    if (state === 'present') return 'kept';
    if (state === 'unreadable') return 'unreadable';
    // The record is absent.
    if (session === TIMED_OUT) return 'unreadable';
    if (!session.present) {
      afterwards(deps);
      return 'no-session';
    }
    try {
      const done = await bounded(() => deps.removeSession(), deps.timeoutMs);
      if (done === TIMED_OUT) return 'removal-failed';
    } catch (e) {
      console.warn('[install-marker] the stored session could not be removed', e);
      return 'removal-failed';
    }
    console.info('[install-marker] no installation record: the stored session was removed');
    try {
      void Promise.resolve(
        deps.endOnServer({ accessToken: session.accessToken, refreshToken: session.refreshToken }),
      ).catch(() => undefined);
    } catch {
      // The local removal above already holds.
    }
    afterwards(deps);
    return 'session-removed';
  } catch (e) {
    console.warn('[install-marker] the start check failed', e);
    return 'unreadable';
  }
}

/** The write comes after the check and never delays the start. */
function afterwards(deps: StartCheckDeps): void {
  void Promise.resolve()
    .then(() => deps.writeMarker())
    .catch((e) => console.warn('[install-marker] the marker was not written', e));
}
