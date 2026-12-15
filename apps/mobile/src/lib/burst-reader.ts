/**
 * ONE READ PER BURST of realtime events (realtime ruling 2a).
 *
 * The web bell's rule (components/dashboard/notification-bell requestRefresh):
 * the first event reads at once (leading), events inside the next 500 ms owe
 * ONE trailing read at the end of the window, so the last state always
 * arrives. Added here: at most one read in flight. An event that comes while a
 * read is out owes one read, which starts when that read ends (and not before
 * the window has passed since the last start).
 *
 * A burst of 100 events therefore costs 2 reads. cancel() (unmount) drops the
 * owed read; a read already out is left to end, and nothing starts after it.
 * While the screen is not the focused one (setActive(false)) nothing is
 * read for events; one read runs on return if anything changed. now() is for the person's own pull: it reads at once, joining a read that is
 * already out instead of starting a second.
 */
export const BURST_READ_WINDOW_MS = 500;

export interface BurstReader {
  /** A realtime event happened: a read is owed. */
  request(): void;
  /** Read at once (pull to refresh); resolves when that read has ended. */
  now(): Promise<void>;
  /**
   * Whether the screen is the focused one. While it is not, events read
   * nothing: the change is remembered, and ONE read runs when it is focused
   * again (the web bell's rule for a hidden tab). A read already out ends;
   * nothing starts after it. Starts focused.
   */
  setActive(active: boolean): void;
  /** Drop the owed read and start nothing more. */
  cancel(): void;
}

export function createBurstReader(
  read: () => Promise<unknown>,
  windowMs: number = BURST_READ_WINDOW_MS,
): BurstReader {
  let lastStartAt = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<void> | null = null;
  let owed = false;
  let cancelled = false;
  let active = true;

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function start(): Promise<void> {
    owed = false;
    lastStartAt = Date.now();
    const run = (async () => {
      try {
        await read();
      } catch {
        // A failed read is the caller's to say; the slot is freed below.
      }
    })().finally(() => {
      if (inFlight === run) inFlight = null;
      if (owed) tryStart();
    });
    inFlight = run;
    return run;
  }

  function tryStart() {
    if (cancelled || !active || !owed || inFlight || timer !== null) return;
    const since = Date.now() - lastStartAt;
    if (since >= windowMs) {
      start();
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      tryStart();
    }, windowMs - since);
  }

  return {
    request() {
      if (cancelled) return;
      owed = true;
      tryStart();
    },
    now() {
      if (cancelled) return Promise.resolve();
      if (inFlight) return inFlight;
      clearTimer();
      return start();
    },
    setActive(next) {
      if (cancelled || next === active) return;
      active = next;
      if (active) tryStart();
      else clearTimer();
    },
    cancel() {
      cancelled = true;
      owed = false;
      clearTimer();
    },
  };
}
