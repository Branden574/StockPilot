// Scenario 11: the cadence workload. EVERY seeded account does one action every
// LOADTEST_CADENCE_S seconds (30 s: 500 accounts make 1,000 actions a minute; 10 s:
// 3,000 a minute). This is not scenario 10: there an "actor" thinks 3-8 s between
// actions and makes about 0.26 requests a second, which is not "a person who does
// one thing every 30 s".
//
// The account of each iteration comes from a seeded shuffled round robin (not from
// the VU), so each account acts exactly once per cadence tick. Stock writes (adjust,
// receive, pick completion) are LOADTEST_STOCK_WRITE_SHARE of the actions (default
// 10%); orders and cycle counts are counted apart. Writes spread over the warehouses
// (LOADTEST_HOT_WAREHOUSE_SHARE puts a share on the first), with one hot item. The
// phone's background sync and the web tab's version poll run beside the actions as
// scenarios of their own and are not actions (LOADTEST_BACKGROUND=0 leaves them out).
//
// Seed it with tools/seed.mjs --accounts N ... and run it through run-scale.mjs
// (--steps), which passes the cadence, the round each run starts at and the rest.
//
// LOCAL ONLY: run-scale.mjs starts the app under the outbound guard and refuses
// every address but this machine.
import { localTarget } from '../lib/safety.js';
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
