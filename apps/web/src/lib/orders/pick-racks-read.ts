import type { PickRackOption } from '@stockpilot/core';

import { reportError } from '@/lib/error-reporter';
import { ServiceError } from '@/server/services/context';

/**
 * How long the order page waits for the racks of its "Mark picking complete"
 * confirm (pick_rack_options) before it goes on without them.
 */
export const PICK_RACKS_READ_LIMIT_MS = 1500;

/**
 * The racks for the order page's completion confirm, as an optional read:
 * the rows, or 'failed' (the confirm then says the racks couldn't be loaded
 * and completion works as before) when the read refuses, faults or takes
 * longer than `limitMs`. It never rejects and never holds the page longer
 * than `limitMs`; a late answer is dropped. Only a fault is reported (a
 * refusal such as no access or the module off is an answer), as on the pick
 * page.
 */
export async function readPickRacksForConfirm(
  read: () => Promise<PickRackOption[]>,
  organizationId: string,
  limitMs: number = PICK_RACKS_READ_LIMIT_MS,
): Promise<PickRackOption[] | 'failed'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'failed'>((resolve) => {
    timer = setTimeout(() => resolve('failed'), limitMs);
  });
  let started: Promise<PickRackOption[]>;
  try {
    started = read();
  } catch (e) {
    started = Promise.reject(e);
  }
  const work = started.catch((e: unknown): 'failed' => {
    if (!(e instanceof ServiceError) || e.code === 'internal_error') {
      void reportError(e, { tag: 'orders.pick_racks_failed', level: 'warning', organizationId });
    }
    return 'failed';
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
