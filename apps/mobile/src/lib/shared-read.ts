/**
 * ONE READ IN FLIGHT PER KEY (simulator walk N, 2026-12-03). Every screen
 * that uses the workspace runs a workspace load when it mounts
 * (use-workspace.ts useWorkspace), so a start that mounts ten of them sent
 * ten identical membership reads, nine identical default-workspace reads and
 * up to nine warehouse reads in the same few milliseconds, and a member
 * removed from their only workspace sent about twenty more when the screens
 * under the side menu started again.
 *
 * `shared(key, read)` starts `read` when no read under `key` is out, and
 * otherwise answers with the one that is: the same answer, or the same
 * failure. Once it settles the key is free, so the next ask reads again;
 * nothing is kept. Callers put in the key everything the answer depends on
 * (the account, and the account epoch so that a read sent before a sign-out
 * never answers for the next sign-in).
 *
 * A LEAF: no imports.
 */
export function createSharedReads(): <T>(key: string, read: () => Promise<T>) => Promise<T> {
  const inFlight = new Map<string, Promise<unknown>>();
  return function shared<T>(key: string, read: () => Promise<T>): Promise<T> {
    const running = inFlight.get(key);
    if (running) return running as Promise<T>;
    const sent: Promise<T> = read().finally(() => {
      if (inFlight.get(key) === sent) inFlight.delete(key);
    });
    inFlight.set(key, sent);
    return sent;
  };
}
