/**
 * ONE READ IN FLIGHT PER KEY (simulator walk N, 2026-12-03). Every screen
 * that uses the workspace runs a workspace load when it mounts
 * (use-workspace.ts useWorkspace), so a start that mounts ten of them sent
 * ten identical membership reads, nine identical default-workspace reads and
 * up to nine warehouse reads in the same few milliseconds, and a member
 * removed from their only workspace sent about twenty more when the screens
 * under the side menu started again.
 *
 * `read(key, start)` calls `start` when no read under `key` is out, and
 * otherwise answers with the one that is: the same answer, or the same
 * failure. Once it settles the key is free, so the next ask reads again;
 * nothing is kept. Callers put in the key everything the answer depends on
 * (the account, and the account epoch so that a read sent before a sign-out
 * never answers for the next sign-in).
 *
 * A READ THAT NEVER ANSWERS IS LET GO. React Native's fetch has no timeout,
 * so a read on a stalled link can stay out for good, and every later ask
 * would join it and wait for nothing. A caller that stops waiting (its own
 * bound, use-workspace.ts) calls `abandon(key, sent)` with the read it
 * joined: the key is freed when that read is still the one under it, and the
 * next ask sends a new read. A late answer of the abandoned read, or its
 * failure, never frees or replaces a newer read under the same key.
 *
 * A LEAF: no imports.
 */
export interface SharedReads {
  read<T>(key: string, start: () => Promise<T>): Promise<T>;
  abandon(key: string, sent: Promise<unknown>): void;
}

export function createSharedReads(): SharedReads {
  const inFlight = new Map<string, Promise<unknown>>();
  const free = (key: string, sent: Promise<unknown>) => {
    if (inFlight.get(key) === sent) inFlight.delete(key);
  };
  return {
    read<T>(key: string, start: () => Promise<T>): Promise<T> {
      const running = inFlight.get(key);
      if (running) return running as Promise<T>;
      // A start that throws before it returns a promise fails like one that
      // rejects, and frees the key the same way.
      const sent: Promise<T> = new Promise<T>((resolve) => resolve(start())).finally(() =>
        free(key, sent),
      );
      inFlight.set(key, sent);
      return sent;
    },
    abandon(key: string, sent: Promise<unknown>): void {
      free(key, sent);
    },
  };
}
