// Cadence arithmetic for the load tests: how many accounts each persona has,
// which account acts at which iteration, and how the action weights are
// scaled so stock writes are a stated share of the ACTIONS. Pure functions, no
// k6 import and no request: lib/workload.js uses them inside k6 and the web
// test suite imports the same file.
//
// A "cadence" is the time between two actions of ONE account: 30 s means each
// of 500 accounts does one action every 30 s, 1,000 actions a minute in all.
// This is not the November mode, where an "actor" thinks 3-8 s between actions
// and makes about 0.26 requests a second.

/** The seven personas: the six of November's mix plus a viewer limited to one warehouse. */
export const PERSONAS = [
  'owner',
  'admin',
  'manager',
  'staff',
  'staff_one_warehouse',
  'viewer',
  'viewer_one_warehouse',
];

/** The plan's head-count for 500 accounts (5/25/60/120/160/80/50), also the shares for any other total. */
export const HEADCOUNT_500 = {
  owner: 5,
  admin: 25,
  manager: 60,
  staff: 120,
  staff_one_warehouse: 160,
  viewer: 80,
  viewer_one_warehouse: 50,
};

/** Accounts per persona for `total` accounts: largest remainder, at least one of each persona. */
export function headcounts(total, shares = HEADCOUNT_500) {
  if (!Number.isInteger(total) || total < PERSONAS.length)
    throw new Error(`--accounts must be a whole number of at least ${PERSONAS.length}.`);
  const sum = PERSONAS.reduce((a, p) => a + shares[p], 0);
  const exact = {};
  const out = {};
  for (const p of PERSONAS) {
    exact[p] = (total * shares[p]) / sum;
    out[p] = Math.max(1, Math.floor(exact[p]));
  }
  let have = PERSONAS.reduce((a, p) => a + out[p], 0);
  while (have > total) {
    const p = PERSONAS.filter((q) => out[q] > 1).sort((a, b) => out[b] - exact[b] - (out[a] - exact[a]))[0];
    out[p] -= 1;
    have -= 1;
  }
  while (have < total) {
    const p = [...PERSONAS].sort((a, b) => exact[b] - out[b] - (exact[a] - out[a]))[0];
    out[p] += 1;
    have += 1;
  }
  return out;
}

/** "5,25,60,120,160,80,50" (the order of PERSONAS) to a head-count. */
export function parseHeadcounts(text) {
  const parts = String(text)
    .split(',')
    .map((s) => Number(s.trim()));
  if (parts.length !== PERSONAS.length || parts.some((n) => !Number.isInteger(n) || n < 1))
    throw new Error(`The head-count needs seven whole numbers of at least 1 (${PERSONAS.join(', ')}).`);
  return Object.fromEntries(PERSONAS.map((p, i) => [p, parts[i]]));
}

/** Actions a minute for `accounts` accounts, one action each every `cadenceS` seconds. */
export function ratePerMinute(accounts, cadenceS) {
  return (accounts * 60) / cadenceS;
}

/** A small seeded generator (mulberry32). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Mixes whole numbers into one 32-bit number. */
export function hash32(...ints) {
  let h = 0x811c9dc5;
  for (const v of ints) {
    h ^= (v | 0) >>> 0;
    h = Math.imul(h, 0x01000193) >>> 0;
    h ^= h >>> 15;
    h = Math.imul(h, 0x2c1b3c6d) >>> 0;
  }
  return h >>> 0;
}

/** A number in [0, 1) that depends only on its three whole-number inputs. */
export function uniform(seed, a, b) {
  return mulberry32(hash32(seed, a, b))();
}

/** A seeded shuffle of 0..n-1 for one round (Fisher-Yates). */
export function shuffledOrder(n, seed, round) {
  const rnd = mulberry32(hash32(seed, round, 0x9e3779b1));
  const order = Array.from({ length: n }, (_v, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const t = order[i];
    order[i] = order[j];
    order[j] = t;
  }
  return order;
}

let cached = { key: '', order: [] };

/**
 * The account that runs iteration `n`: round = roundBase + floor(n / accounts),
 * and within a round every account once, in that round's seeded order. So each
 * account acts exactly once per cadence tick (the arrival rate is accounts per
 * cadence), whatever number of VUs k6 happens to use.
 */
export function accountForIteration(n, accounts, seed, roundBase) {
  const round = roundBase + Math.floor(n / accounts);
  const key = `${accounts}/${seed}/${round}`;
  if (cached.key !== key) cached = { key, order: shuffledOrder(accounts, seed, round) };
  return { round, account: cached.order[n % accounts] };
}

/**
 * Scales the stock-write actions' weights so stock writes are `target` of all
 * actions. `base` maps persona to { action: weight }, `persona` maps persona to
 * its share of the accounts (each account does one action a round, so that is
 * its share of the actions), `writeActions` names the stock-write actions.
 * Returns { multiplier, weights, share }. Refuses a share the personas cannot
 * reach rather than approximating it.
 */
export function actionWeights(base, persona, writeActions, target) {
  const parts = {};
  let reach = 0;
  for (const [p, s] of Object.entries(persona)) {
    let w = 0;
    let o = 0;
    for (const [a, wt] of Object.entries(base[p] || {})) {
      if (writeActions.includes(a)) w += wt;
      else o += wt;
    }
    parts[p] = { s, w, o };
    if (w > 0) reach += s;
  }
  if (reach === 0) throw new Error('No persona has a stock-write action: the share cannot be set.');
  if (!(target > 0 && target < reach))
    throw new Error(
      `A stock-write share of ${target} cannot reach (the personas that write are ${(reach * 100).toFixed(1)}% of the accounts).`,
    );
  const shareAt = (m) =>
    Object.values(parts).reduce((a, q) => a + (q.w > 0 ? (q.s * m * q.w) / (m * q.w + q.o) : 0), 0);
  let lo = 0;
  let hi = 1;
  while (shareAt(hi) < target && hi < 1e12) hi *= 2;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (shareAt(mid) < target) lo = mid;
    else hi = mid;
  }
  const multiplier = (lo + hi) / 2;
  const weights = {};
  for (const [p, acts] of Object.entries(base)) {
    weights[p] = {};
    for (const [a, wt] of Object.entries(acts)) weights[p][a] = writeActions.includes(a) ? wt * multiplier : wt;
  }
  return { multiplier, weights, share: shareAt(multiplier) };
}

/** The action for a roll `u` in [0, 1) over weights. */
export function chooseAction(weights, u) {
  let total = 0;
  for (const w of Object.values(weights)) total += w;
  let roll = u * total;
  let last = null;
  for (const [name, w] of Object.entries(weights)) {
    if (w <= 0) continue;
    last = name;
    roll -= w;
    if (roll < 0) return name;
  }
  return last;
}

/**
 * The warehouse index (0-based) of a stock write, from a roll `u`. With no hot
 * share, even over the warehouses; with one, that share goes to warehouse 0 and
 * the rest is shared evenly by the others.
 */
export function warehouseFor(u, warehouses, hotShare) {
  if (hotShare === null || hotShare === undefined || warehouses < 2)
    return Math.min(warehouses - 1, Math.floor(u * warehouses));
  if (u < hotShare) return 0;
  const rest = (u - hotShare) / (1 - hotShare);
  return Math.min(warehouses - 1, 1 + Math.floor(rest * (warehouses - 1)));
}

/** The warehouse (0-based) of the k-th account limited to one warehouse: evenly over all of them. */
export function restrictedWarehouse(ordinal, warehouses) {
  return ordinal % warehouses;
}

/** Rounds a run uses: the warm-up and every step, one extra each for a ragged end. */
export function roundsNeeded(steps, warmupS) {
  let n = 0;
  if (warmupS > 0 && steps.length > 0) n += Math.ceil(warmupS / steps[0].cadenceS) + 1;
  for (const s of steps) n += Math.ceil(s.durationS / s.cadenceS) + 1;
  return n;
}
