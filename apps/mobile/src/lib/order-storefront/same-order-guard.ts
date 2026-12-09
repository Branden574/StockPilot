/**
 * The identical-order check is a courtesy before Submit (F6-3): it must never
 * hold the order. The recent-orders read gets this long; past it, or when it
 * fails, the order is sent without the question.
 */
export const SAME_ORDER_READ_TIMEOUT_MS = 3000;

/** The read's answer, or null when it fails or does not answer within `ms`. A late answer is ignored. */
export function readWithin<T>(read: () => Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, ms);
    read().then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}
