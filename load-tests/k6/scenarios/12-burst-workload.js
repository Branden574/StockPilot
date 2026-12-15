// Scenario 12: the burst. The cadence workload of scenario 11 at the fast cadence
// (every account one action every 10 s), with 40% of the actions stock writes and
// 70% of the writes of all-warehouse accounts on the first (hot) warehouse, a fifth
// of the hot warehouse's adjusts on one hot item (lib/burst.js). Run it for 5
// minutes through run-scale.mjs (--steps "...,burst=10:5m,recovery=30:5m"): the step
// after it, at the steady cadence again, is the recovery. Every setting is only a
// default: the LOADTEST_* variables of scenario 11 still override it.
//
// LOCAL ONLY, like every scenario: run-scale.mjs is the only way to run it.
import { localTarget } from '../lib/safety.js';
import '../lib/burst.js';
import {
  buildCadenceOptions,
  cadenceTick as runCadenceTick,
  pollTick as runPollTick,
  setupCadence,
  summarize,
  syncTick as runSyncTick,
} from '../lib/workload.js';

localTarget(__ENV);

export const options = { ...buildCadenceOptions(), maxRedirects: 0 };

export function setup() {
  return setupCadence();
}

export function cadenceTick(data) {
  runCadenceTick(data);
}

export function syncTick(data) {
  runSyncTick(data);
}

export function pollTick(data) {
  runPollTick(data);
}

export function handleSummary(data) {
  return summarize(data);
}
