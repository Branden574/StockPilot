import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Totals of the storage signing work done inside one run of a job (the
 * warm-up route): batch calls with the paths asked and answered, and the
 * single signing calls with the ones that failed. Counted outside every
 * cached function, so no cache key moves. Counts nothing outside a run.
 */
export interface SignTally {
  batchCalls: number;
  batchAsked: number;
  batchAnswered: number;
  singleCalls: number;
  singleFailed: number;
}

export function newSignTally(): SignTally {
  return { batchCalls: 0, batchAsked: 0, batchAnswered: 0, singleCalls: 0, singleFailed: 0 };
}

const signTallyStorage = new AsyncLocalStorage<SignTally>();

export function runWithSignTally<T>(tally: SignTally, fn: () => Promise<T>): Promise<T> {
  return signTallyStorage.run(tally, fn);
}

export function tallyAdd(field: keyof SignTally, n = 1): void {
  const tally = signTallyStorage.getStore();
  if (tally) tally[field] += n;
}
