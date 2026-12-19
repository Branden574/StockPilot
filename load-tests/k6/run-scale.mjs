#!/usr/bin/env node
// One command: start the app, seed a scale point, run a ladder of load steps,
// check the data, write the report, tear down, stop the app. LOCAL ONLY.
//
//   node --env-file=<loadtest env file> load-tests/k6/run-scale.mjs --app-env <app env file> \
//     --items 10001 --users-per-role 40 --ladder 25,50,100,250 --duration 5m --warmup 60s \
//     --out load-tests/results/<name>
//
// The loadtest env file (outside the repository, never printed) sets:
//   LOADTEST_BASE_URL                  where the app will listen (http://127.0.0.1:3600)
//   LOADTEST_SUPABASE_URL              the local Supabase API (http://127.0.0.1:<port>)
//   LOADTEST_SUPABASE_ANON_KEY         its anon key
//   LOADTEST_SUPABASE_SERVICE_ROLE_KEY its service key (seeding, and minting sessions in k6 setup())
//   LOADTEST_DB_URL                    its database (postgresql://...@127.0.0.1:<port>/postgres)
// Every one of them must name this machine (127.0.0.1 or [::1]); anything
// else is refused before any connection is made. Node's environment proxy
// must be off (tools/local.mjs refuses NODE_USE_ENV_PROXY and
// --use-env-proxy), and no child process gets a proxy setting or NODE_OPTIONS.
//
// The app: build it first in this worktree with the app env file
// (README). The runner then starts it ITSELF, from this worktree's apps/web,
// as `node --require tools/outbound-guard.cjs next start -p <port> -H <host>`
// with an environment made only of the app env file plus PATH and HOME. It
// refuses to start when the port is already taken, uses only the server it
// started, and stops it at the end. The outbound guard refuses every
// connection the server tries to make to anything but this machine. Any
// refusal fails the RUN, whenever it happens: in a step (which also stops the
// ladder at once), while seeding, between steps, after the last step or while
// the server shuts down. Each one is reported with its phase
// (outbound-refusals.json and the report).
//
// It also refuses:
//   - an apps/web/.env* file (other than *.example) in this checkout: Next.js
//     reads those files, and a checkout's env file may hold real keys;
//   - an app env file that does not name LOADTEST_SUPABASE_URL, or that does
//     not set every outside-service key, proxy setting and pinned switch
//     (tools/app-env.mjs) to empty, or has no NEXT_PUBLIC_LIQUID_GLASS value;
//   - an app whose Content-Security-Policy connect-src names any Supabase
//     address other than LOADTEST_SUPABASE_URL (a build made with another
//     NEXT_PUBLIC_SUPABASE_URL, or with none, which falls back to the
//     production project).
//
// Options:
//   --app-env FILE        the app env file local-env.mjs wrote (required)
//   --items N             1000 | 10001 | 50000 ... (default 1000)
//   --users-per-role N    accounts per role (default 20; 40-50 for the 250 step)
//   --ladder a,b,c        concurrent people per step (default 25,50,100,250)
//   --duration D          steady time per step, e.g. 3m (default 3m)
//   --warmup D            one run at the first rate before the ladder, not reported (default 30s; 0 to skip)
//   --all-scenarios       instead of a ladder: run-all.sh (the single-purpose
//                         scenarios one after another, LOADTEST_ACTORS = the first
//                         ladder value), then one data check over all of them.
//                         run-all.sh refuses to run unless this runner started it.
//   --scenario F          k6 scenario, a file in load-tests/k6/scenarios/
//                         (default scenarios/10-roles-workload.js; scenarios/11-cadence-workload.js
//                         with --steps)
//
// The cadence mode (scenarios 11 and 12; see load-tests/README.md): instead of --ladder,
//   --steps "steady=30s:5m,fast=10s:2m,burst=10s:5m,recovery=30s:5m"
//                         name=cadence:duration, in order. Each account does one action every
//                         cadence; a step named burst runs scenario 12. --warmup runs at the
//                         first step's cadence. Needs --accounts N (seeding) or a --manifest of
//                         the cadence layout; --headcount, --warehouses, --movements-per-item and
//                         --photos go to the seeder, which also seeds the picking orders and
//                         cycle counts the rounds of all the runs use.
//   --manifest M          reuse an organization seeded earlier instead of seeding
//   --keep                do not tear down at the end
//   --continue-on-fail    run the next step even when a step failed its thresholds
//   --out DIR             the run folder (default load-tests/results/<timestamp>)
//
// Each step: database time -> pg_stat_statements snapshot -> connection
// sampler -> k6 -> wait for the database to go quiet -> snapshot ->
// correctness check. A step whose sign-in, authenticator, scope, outbound or
// correctness checks failed stops the ladder.
import { spawn, spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { roundsNeeded } from './lib/cadence.js';
import { isLoopbackUrl, localTarget } from './lib/safety.js';
import { assignPhases, parseRefusals } from './tools/outbound-phases.mjs';
import {
  isAppEnvFile,
  LIQUID_GLASS_VALUES,
  OUTSIDE_SERVICE_ENV,
  PINNED_DEFAULT_ENV,
} from './tools/app-env.mjs';
import {
  assertNoEnvProxy,
  childEnv,
  localDb,
  localSupabase,
  parseArgs,
  PROXY_ENV,
  psql,
  readJson,
} from './tools/local.mjs';

// Also done when local.mjs loads; stated here so the runner never depends on it.
assertNoEnvProxy();

const HERE = dirname(fileURLToPath(import.meta.url));
const TOOLS = join(HERE, 'tools');
const SCENARIOS = join(HERE, 'scenarios');
const CHECKOUT = resolve(HERE, '..', '..');
const WEB = join(CHECKOUT, 'apps', 'web');
const GUARD = join(TOOLS, 'outbound-guard.cjs');

/** apps/web/.env* files (not *.example) in this checkout. */
function appEnvFilesInCheckout() {
  const found = [];
  for (const dir of [CHECKOUT, WEB]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) if (isAppEnvFile(name)) found.push(join(dir, name));
  }
  return found;
}

/**
 * The app env file: NAME=value lines (local-env.mjs writes them unquoted), read
 * without printing a value, and checked.
 */
function readAppEnv(file, target) {
  if (!file)
    throw new Error('--app-env <file> is required (the app env file local-env.mjs wrote).');
  const real = realpathSync(resolve(String(file)));
  if (real.startsWith(`${realpathSync(CHECKOUT)}${sep}`))
    throw new Error('The app env file must be outside the repository.');
  const env = {};
  for (const line of readFileSync(real, 'utf8').split('\n')) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (m) env[m[1]] = m[2];
  }
  if (env.NEXT_PUBLIC_SUPABASE_URL !== target.supabaseUrl)
    throw new Error(
      'The app env file does not name LOADTEST_SUPABASE_URL as NEXT_PUBLIC_SUPABASE_URL.',
    );
  const notEmpty = [
    ...OUTSIDE_SERVICE_ENV,
    ...PINNED_DEFAULT_ENV,
    ...PROXY_ENV,
    'NODE_OPTIONS',
  ].filter((n) => env[n] !== '');
  if (notEmpty.length)
    throw new Error(
      `The app env file must set these to empty: ${notEmpty.join(', ')}. Write it again with local-env.mjs.`,
    );
  if (!LIQUID_GLASS_VALUES.includes(env.NEXT_PUBLIC_LIQUID_GLASS))
    throw new Error(
      `The app env file must pin NEXT_PUBLIC_LIQUID_GLASS to one of ${LIQUID_GLASS_VALUES.join(', ')}.`,
    );
  if (env.NODE_ENV !== 'production')
    throw new Error('The app env file must set NODE_ENV=production.');
  return env;
}

/** Process ids listening on `port` on this machine (lsof). */
function listeners(port) {
  const res = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], {
    encoding: 'utf8',
  });
  return String(res.stdout || '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^\d+$/.test(l))
    .map(Number);
}

/** The process and its children (pgrep -P). */
function familyOf(pid) {
  const kids = String(spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).stdout || '')
    .split('\n')
    .filter((l) => /^\d+$/.test(l.trim()))
    .map(Number);
  return new Set([pid, ...kids]);
}

/** Lines in the outbound guard's log: one per refused connection. */
function refusals(file) {
  if (!existsSync(file)) return 0;
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).length;
}

/**
 * Starts the built app from this worktree under the outbound guard, with an
 * environment made only of the app env file plus PATH and HOME, and waits until
 * it answers. Refuses a port that is already taken.
 */
async function startServer(target, appEnv, out) {
  const url = new URL(target.baseUrl);
  const port = url.port;
  if (!port) throw new Error('LOADTEST_BASE_URL must name its port (http://127.0.0.1:3600).');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (listeners(port).length)
    throw new Error(
      `Port ${port} is already taken. Stop whatever listens there: the runner starts the app itself.`,
    );
  if (!existsSync(join(WEB, '.next', 'BUILD_ID')))
    throw new Error(
      'apps/web has no production build. Build it first with the app env file (README).',
    );
  const nextBin = join(WEB, 'node_modules', 'next', 'dist', 'bin', 'next');
  if (!existsSync(nextBin)) throw new Error('apps/web/node_modules has no next: install first.');
  const outboundLog = join(out, 'outbound-refused.log');
  writeFileSync(outboundLog, '');
  const logFd = openSync(join(out, 'server.log'), 'a');
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    ...appEnv,
    LOADTEST_OUTBOUND_LOG: outboundLog,
  };
  const child = spawn(
    process.execPath,
    ['--require', GUARD, nextBin, 'start', '-p', port, '-H', host],
    { cwd: WEB, env, stdio: ['ignore', logFd, logFd] },
  );
  closeSync(logFd);
  let exited = null;
  child.on('exit', (code, signal) => {
    exited = signal || String(code);
  });
  const kill = () => {
    if (exited === null) child.kill('SIGTERM');
  };
  /** Stops the server and waits until it has exited (SIGKILL after 20 s). */
  const stop = () =>
    new Promise((done) => {
      if (exited !== null) return done();
      child.once('exit', () => done());
      child.kill('SIGTERM');
      setTimeout(() => {
        if (exited === null) child.kill('SIGKILL');
      }, 20_000).unref();
    });
  process.once('exit', kill);
  for (const sig of ['SIGINT', 'SIGTERM'])
    process.once(sig, () => {
      kill();
      process.exit(130);
    });
  const deadline = Date.now() + 120_000;
  for (;;) {
    if (exited !== null)
      throw new Error(`The app exited while starting (${exited}); see ${join(out, 'server.log')}.`);
    const res = await fetch(`${target.baseUrl}/signin`, { redirect: 'error' }).catch(() => null);
    if (res && res.status === 200) break;
    if (Date.now() > deadline) {
      kill();
      throw new Error(
        `The app did not answer /signin within 120 s; see ${join(out, 'server.log')}.`,
      );
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  // Only the server this run started may be the one answering.
  const family = familyOf(child.pid);
  const strangers = listeners(port).filter((pid) => !family.has(pid));
  if (strangers.length) {
    kill();
    throw new Error(`Another process also listens on port ${port}; refusing to measure it.`);
  }
  return { stop, outboundLog, pid: child.pid };
}

/** Refuses an app built for anything but the local stack (its CSP connect-src). */
async function checkBuildIsLocal(target) {
  const res = await fetch(`${target.baseUrl}/signin`, { redirect: 'error' });
  if (res.status !== 200) throw new Error(`The app answered /signin with ${res.status}.`);
  const csp = res.headers.get('content-security-policy') || '';
  const connect = /(?:^|;)\s*connect-src\s+([^;]*)/.exec(csp);
  if (!connect) throw new Error('The app sent no Content-Security-Policy connect-src.');
  const sources = connect[1].trim().split(/\s+/);
  const local = new URL(target.supabaseUrl);
  const wantHttp = local.origin;
  const wantWs = `ws://${local.host}`;
  for (const src of sources) {
    if (/supabase/i.test(src))
      throw new Error(
        `The app's connect-src names ${src}: it was built for another Supabase project. Rebuild it with the local env file.`,
      );
    if (
      /^(https?|wss?):\/\//i.test(src) &&
      /:\d+$/.test(src) &&
      !isLoopbackUrl(src.replace(/^ws/i, 'http'))
    )
      throw new Error(`The app's connect-src names ${src}, which is not on this machine.`);
  }
  if (!sources.includes(wantHttp) || !sources.includes(wantWs))
    throw new Error(
      "The app's connect-src does not name LOADTEST_SUPABASE_URL: it was built for another Supabase address. Rebuild it with the local env file.",
    );
}

/** The scenario file, which must be a .js file in load-tests/k6/scenarios/. */
function scenarioFile(arg) {
  const file = resolve(HERE, String(arg ?? 'scenarios/10-roles-workload.js'));
  const real = existsSync(file) ? realpathSync(file) : file;
  if (!real.startsWith(realpathSync(SCENARIOS) + sep) || !real.endsWith('.js') || !existsSync(real))
    throw new Error('--scenario must be a .js file in load-tests/k6/scenarios/.');
  return real;
}

/**
 * Waits until no request from the app is still running in the database (k6
 * has stopped, but the server may still be finishing a request it was sent),
 * so the snapshot and the correctness check see every committed write.
 */
function waitForQuietDatabase(maxSeconds = 60) {
  const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const deadline = Date.now() + maxSeconds * 1000;
  let quietReads = 0;
  while (Date.now() < deadline) {
    const busy = Number(
      psql(
        "select count(*) from pg_stat_activity where backend_type = 'client backend' " +
          "and pid <> pg_backend_pid() and usename in ('authenticator', 'supabase_auth_admin') " +
          "and state <> 'idle';",
      ).trim(),
    );
    quietReads = busy === 0 ? quietReads + 1 : 0;
    if (quietReads >= 3) return true;
    pause(1000);
  }
  console.log(`!! the database was still busy after ${maxSeconds} s; checking anyway.`);
  return false;
}

/** Runs a child to the end, with the proxy settings and NODE_OPTIONS removed. */
function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { stdio: 'inherit', env: childEnv(), ...opts });
  if (res.error) throw res.error;
  return res.status;
}

/** "90s", "3m" or "1h" in seconds. */
function seconds(d) {
  const m = /^(\d+(?:\.\d+)?)(s|m|h)$/.exec(String(d));
  if (!m) return 0;
  return Number(m[1]) * { s: 1, m: 60, h: 3600 }[m[2]];
}

/** "steady=30s:5m,burst=10s:5m" to [{ name, cadenceS, duration }]. */
function parseSteps(text) {
  const out = [];
  for (const part of text.split(',')) {
    const m = /^([a-z][a-z0-9-]*)=(\d+(?:\.\d+)?)s:(\d+(?:\.\d+)?[smh])$/.exec(part.trim());
    if (!m) throw new Error(`--steps entries look like name=30s:5m (got "${part}").`);
    if (out.some((s) => s.name === m[1])) throw new Error(`--steps names "${m[1]}" twice.`);
    const cadenceS = Number(m[2]);
    if (!(cadenceS > 0)) throw new Error('A step cadence must be above 0 s.');
    if (seconds(m[3]) > 50 * 60) throw new Error('A step is limited to 50m (sessions last 1 h).');
    out.push({ name: m[1], cadenceS, duration: m[3], durationS: seconds(m[3]) });
  }
  if (out.length === 0) throw new Error('--steps is empty.');
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  // Only the suite's own scenarios, before anything else.
  const scenario = scenarioFile(args.scenario ?? (args.steps ? 'scenarios/11-cadence-workload.js' : undefined));
  if (args['all-scenarios'] && args.scenario)
    throw new Error("--all-scenarios runs run-all.sh's list: give it or --scenario, not both.");
  // Every address, checked before anything connects.
  const target = localTarget(process.env);
  localSupabase();
  localDb();
  if (!process.env.LOADTEST_SUPABASE_ANON_KEY)
    throw new Error('LOADTEST_SUPABASE_ANON_KEY is not set.');
  const appEnv = readAppEnv(args['app-env'], target);
  const own = appEnvFilesInCheckout();
  if (own.length)
    throw new Error(
      `This checkout has app env files (${own.map((f) => f.slice(CHECKOUT.length + 1)).join(', ')}). ` +
        'Build and run load tests only in a worktree with no apps/web/.env* file.',
    );
  if (spawnSync('k6', ['version'], { encoding: 'utf8', env: childEnv() }).status !== 0)
    throw new Error('k6 is not installed (brew install k6).');

  const cadenceSteps = args.steps ? parseSteps(String(args.steps)) : null;
  if (cadenceSteps && args.ladder) throw new Error('--steps and --ladder are two modes: give one.');
  if (cadenceSteps && args['all-scenarios']) throw new Error('--steps does not combine with --all-scenarios.');
  const ladder = cadenceSteps
    ? cadenceSteps.map((s) => s.cadenceS)
    : String(args.ladder ?? '25,50,100,250')
        .split(',')
        .map((s) => Number(s.trim()));
  if (ladder.some((n) => !Number.isFinite(n) || n <= 0))
    throw new Error('--ladder must be positive numbers');
  const duration = String(args.duration ?? '3m');
  const warmup = String(args.warmup ?? '30s');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const out = resolve(String(args.out ?? join(HERE, '..', 'results', stamp)));
  mkdirSync(join(out, 'steps'), { recursive: true });

  // Phases, for placing each outbound refusal (tools/outbound-phases.mjs).
  const phases = [];
  const mark = (name) => phases.push({ name, at: Date.now() });

  // The app: started here, under the outbound guard, and checked.
  console.log(`== starting the app (${target.baseUrl}, outbound guard on)`);
  mark('start-up');
  const server = await startServer(target, appEnv, out);
  let code = 1;
  let error = null;
  try {
    await checkBuildIsLocal(target);
    if (refusals(server.outboundLog) > 0)
      throw new Error(
        `The app tried to reach outside this machine while starting; see ${server.outboundLog}.`,
      );
    code = await runLadder({
      args,
      target,
      appEnv,
      scenario,
      ladder,
      duration,
      warmup,
      out,
      server,
      mark,
      cadenceSteps,
    });
  } catch (e) {
    error = e;
  } finally {
    mark('shutdown');
    await server.stop();
  }

  // Every refusal the guard logged, from start-up to shutdown, fails the run.
  const refused = assignPhases(parseRefusals(readFileSync(server.outboundLog, 'utf8')), phases);
  writeFileSync(
    join(out, 'outbound-refusals.json'),
    JSON.stringify({ phases, refusals: refused }, null, 1),
  );
  if (refused.length) {
    code = 1;
    console.log(`\n!! the app tried to reach outside this machine ${refused.length} time(s):`);
    for (const r of refused) console.log(`   ${r.phase}: ${r.kind} to ${r.target} at ${r.at}`);
  }
  if (error) throw error;

  console.log('\n== report');
  run('node', [join(TOOLS, 'report.mjs'), '--dir', out]);
  console.log(`\nReport: ${join(out, 'report.md')}`);
  process.exitCode = code;
}

async function runLadder({
  args,
  target,
  appEnv,
  scenario,
  ladder,
  duration,
  warmup,
  out,
  server,
  mark,
  cadenceSteps,
}) {
  const manifestPath = args.manifest ? resolve(String(args.manifest)) : join(out, 'manifest.json');
  if (!args.manifest) {
    mark('seeding');
    const seedArgs = [
      join(TOOLS, 'seed.mjs'),
      '--items',
      String(args.items ?? 1000),
      '--users-per-role',
      String(args['users-per-role'] ?? 20),
      '--out',
      manifestPath,
    ];
    if (cadenceSteps) {
      if (args.accounts === undefined) throw new Error('--steps needs --accounts N (or a --manifest of the cadence layout).');
      // The orders and counts the rounds of every run use: one per round slot, and a margin.
      const slots = Math.min(400, roundsNeeded(cadenceSteps, seconds(warmup)) + 4);
      seedArgs.push('--accounts', String(args.accounts), '--pick-orders-per-account', String(slots), '--count-slots', String(slots));
      for (const name of ['headcount', 'warehouses', 'movements-per-item', 'photos', 'pos'])
        if (args[name] !== undefined) seedArgs.push(`--${name}`, String(args[name]));
    }
    const code = run('node', seedArgs);
    if (code !== 0) throw new Error('seeding failed');
  }
  const manifest = readJson(manifestPath);
  writeFileSync(
    join(out, 'run.json'),
    JSON.stringify(
      {
        startedAt: new Date().toISOString(),
        label: args.label || null,
        baseUrl: target.baseUrl,
        server: 'started by run-scale.mjs from this worktree, outbound guard on',
        // Baked into the build; the runner cannot tell which file the build
        // used, so this is the value the app env file intends.
        liquidGlass: {
          intended: appEnv.NEXT_PUBLIC_LIQUID_GLASS,
          note: 'NEXT_PUBLIC_LIQUID_GLASS is baked in at build time; this is the app env value the build was meant to use, not verified',
        },
        organizationId: manifest.organizationId,
        items: manifest.scale.items,
        usersPerRole: manifest.scale.usersPerRole,
        ladder,
        duration,
        // --all-scenarios runs no warm-up.
        warmup: args['all-scenarios'] ? '0s' : warmup,
        scenario: scenario.split('/load-tests/')[1] || scenario,
        // Cadence mode only (undefined, so left out, in November's mode).
        cadence: cadenceSteps
          ? {
              steps: cadenceSteps,
              accounts: manifest.scale.accounts,
              headcount: manifest.scale.headcount,
              warehouses: manifest.scale.warehouses,
              movementsPerItem: manifest.scale.movementsPerItem,
              photos: manifest.scale.photos,
              pickSlots: manifest.scale.pickSlots,
              countSlots: manifest.scale.countSlots,
            }
          : undefined,
      },
      null,
      1,
    ),
  );

  const k6Env = (actors, dur, summaryOut, extra = {}) =>
    childEnv({
      LOADTEST_MANIFEST: manifestPath,
      LOADTEST_ACTORS: String(actors),
      LOADTEST_DURATION: dur,
      LOADTEST_SUMMARY_OUT: summaryOut,
      K6_NO_USAGE_REPORT: 'true',
      // Each adjust's token, sent and answered, into the console output.
      LOADTEST_WRITE_LOG: '1',
      ...extra,
    });

  // The steps: November's ladder of actors, or the cadence steps.
  const steps = cadenceSteps
    ? cadenceSteps.map((c) => ({
        name: c.name,
        cadenceS: c.cadenceS,
        duration: c.duration,
        scenario: c.name === 'burst' ? scenarioFile('scenarios/12-burst-workload.js') : scenario,
        label: `${c.name}: every account one action every ${c.cadenceS} s, for ${c.duration}`,
      }))
    : ladder.map((actors) => ({
        name: String(actors),
        actors,
        duration,
        scenario,
        label: `${actors} actors for ${duration}`,
      }));
  if (cadenceSteps) {
    const m = manifest.scale;
    if (!m.cadenceFile) throw new Error('--steps needs a manifest seeded with --accounts (the cadence layout).');
    const need = roundsNeeded(cadenceSteps, seconds(warmup));
    if (m.pickSlots < need || m.countSlots < need)
      throw new Error(
        `The manifest has ${m.pickSlots} picking-order and ${m.countSlots} count slots and these runs use ${need} rounds: seed again with more.`,
      );
  }
  // The first round of the next k6 run: each run takes new rounds, so a picking order or a count
  // is never used twice across the warm-up and the steps.
  let roundBase = 0;

  if (args['all-scenarios']) {
    const code = runAllScenarios({ args, manifestPath, ladder, duration, out, server, mark });
    teardownAtEnd(args, manifestPath, mark);
    return code;
  }

  let failed = false;
  if (warmup !== '0' && warmup !== '0s') {
    console.log(
      cadenceSteps
        ? `\n== warm-up: every account one action every ${ladder[0]} s for ${warmup} (not reported)`
        : `\n== warm-up: ${ladder[0]} actors for ${warmup} (not reported)`,
    );
    mark('warm-up');
    mkdirSync(join(out, 'warmup'), { recursive: true });
    const before = refusals(server.outboundLog);
    run('k6', ['run', '-q', '--console-output', join(out, 'warmup', 'k6-console.log'), scenario], {
      env: k6Env(
        ladder[0],
        warmup,
        join(out, 'warmup', 'summary.json'),
        cadenceSteps ? { LOADTEST_CADENCE_S: String(ladder[0]), LOADTEST_ROUND_BASE: '0' } : {},
      ),
    });
    if (cadenceSteps) roundBase += Math.ceil(seconds(warmup) / ladder[0]) + 1;
    if (refusals(server.outboundLog) > before) {
      console.log(
        `!! the app tried to reach outside this machine during the warm-up (${server.outboundLog}).`,
      );
      failed = true;
    }
  }

  for (const step of failed ? [] : steps) {
    const dir = join(out, 'steps', step.name);
    mkdirSync(dir, { recursive: true });
    console.log(`\n== step: ${step.label}`);
    mark(`step ${step.name}`);
    if (cadenceSteps)
      writeFileSync(
        join(dir, 'step.json'),
        JSON.stringify(
          {
            name: step.name,
            cadenceS: step.cadenceS,
            duration: step.duration,
            roundBase,
            scenario: step.scenario.split('/load-tests/')[1] || step.scenario,
          },
          null,
          1,
        ),
      );
    const since = psql('select now();').trim();
    writeFileSync(join(dir, 'since.txt'), since);
    const refusedBefore = refusals(server.outboundLog);
    run('node', [join(TOOLS, 'pgstat.mjs'), 'snapshot', '--out', join(dir, 'pg-before.json')]);
    const sampler = spawn(
      'node',
      [
        join(TOOLS, 'pgstat.mjs'),
        'sample',
        '--out',
        join(dir, 'connections.jsonl'),
        '--every',
        '2',
      ],
      { stdio: 'ignore', env: childEnv() },
    );
    const stopSampler = () => sampler.kill('SIGTERM');
    process.once('exit', stopSampler);
    const consoleLog = join(dir, 'k6-console.log');
    const code = run('k6', ['run', '-q', '--console-output', consoleLog, step.scenario], {
      env: k6Env(
        step.actors ?? 0,
        step.duration,
        join(dir, 'summary.json'),
        cadenceSteps
          ? { LOADTEST_CADENCE_S: String(step.cadenceS), LOADTEST_ROUND_BASE: String(roundBase) }
          : {},
      ),
    });
    if (cadenceSteps) roundBase += Math.ceil(seconds(step.duration) / step.cadenceS) + 1;
    stopSampler();
    process.removeListener('exit', stopSampler);
    writeFileSync(join(dir, 'k6-exit.txt'), String(code));
    writeFileSync(join(dir, 'settled.txt'), String(waitForQuietDatabase()));
    const refused = refusals(server.outboundLog) - refusedBefore;
    writeFileSync(join(dir, 'outbound-refused.txt'), String(refused));
    // From here (snapshot, correctness, the next step's start) the run-level
    // check still counts every refusal.
    mark(`after step ${step.name}`);
    run('node', [join(TOOLS, 'pgstat.mjs'), 'snapshot', '--out', join(dir, 'pg-after.json')]);
    let correctnessOk = false;
    if (existsSync(join(dir, 'summary.json'))) {
      console.log('-- correctness');
      correctnessOk =
        run('node', [
          join(TOOLS, 'check-correctness.mjs'),
          '--manifest',
          manifestPath,
          '--summary',
          join(dir, 'summary.json'),
          '--console',
          consoleLog,
          '--since',
          since,
          '--out',
          join(dir, 'correctness.json'),
        ]) === 0;
    }
    const summary = existsSync(join(dir, 'summary.json'))
      ? JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8'))
      : null;
    const count = (n) => (summary && summary.metrics[n] ? summary.metrics[n].values.count : 0);
    if (refused > 0)
      console.log(
        `!! the app tried to reach outside this machine ${refused} time(s) in this step (${server.outboundLog}).`,
      );
    const hardFail =
      !summary ||
      !correctnessOk ||
      refused > 0 ||
      count('signin_redirects') > 0 ||
      count('mfa_required') > 0 ||
      count('scope_violations') > 0 ||
      count('viewer_write_allowed') > 0 ||
      (summary.metrics.auth_ok && summary.metrics.auth_ok.values.rate < 1);
    if (code !== 0) failed = true;
    if (hardFail) {
      failed = true;
      console.log('!! sign-in, scope, outbound or correctness failed: the ladder stops here.');
      break;
    }
    if (code !== 0 && !args['continue-on-fail']) {
      console.log(
        `!! k6 exited ${code} (a threshold failed): the ladder stops here (--continue-on-fail runs on).`,
      );
      break;
    }
  }

  teardownAtEnd(args, manifestPath, mark);
  return failed ? 1 : 0;
}

function teardownAtEnd(args, manifestPath, mark) {
  if (!args.keep && !args.manifest) {
    console.log('\n== teardown');
    mark('teardown');
    run('node', [join(TOOLS, 'teardown.mjs'), '--manifest', manifestPath]);
  } else {
    console.log(
      `\nKept the organization. Remove it with: node --env-file=<env> ${join('load-tests', 'k6', 'tools', 'teardown.mjs')} --manifest ${manifestPath}`,
    );
  }
}

/**
 * --all-scenarios: run-all.sh, started by this process (it refuses any other
 * parent), against the app this run started; then one data check over every
 * scenario's answers, and the outbound count for the whole run.
 */
function runAllScenarios({ args, manifestPath, ladder, duration, out, server, mark }) {
  const dir = join(out, 'scenarios');
  mkdirSync(dir, { recursive: true });
  console.log(`\n== single-purpose scenarios (run-all.sh), ${ladder[0]} actors, ${duration} each`);
  mark('single-purpose scenarios');
  const since = psql('select now();').trim();
  const refusedBefore = refusals(server.outboundLog);
  const code = run(join(HERE, 'run-all.sh'), [], {
    env: childEnv({
      LOADTEST_MANIFEST: manifestPath,
      LOADTEST_ACTORS: String(ladder[0]),
      LOADTEST_DURATION: duration,
      LOADTEST_RESULTS_DIR: dir,
      LOADTEST_WRITE_LOG: '1',
      // What run-all.sh checks: this process is its parent.
      LOADTEST_RUNNER_PID: String(process.pid),
    }),
  });
  waitForQuietDatabase();
  const refused = refusals(server.outboundLog) - refusedBefore;
  mark('after single-purpose scenarios');
  // One summary and one console log over all the scenarios, for the data check.
  const files = readdirSync(dir);
  const merged = { metrics: {} };
  for (const f of files.filter((n) => n.endsWith('.json') && !n.endsWith('.export.json'))) {
    const one = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    for (const [name, m] of Object.entries(one.metrics || {})) {
      if (!m.values || typeof m.values.count !== 'number') continue;
      merged.metrics[name] = merged.metrics[name] || { values: { count: 0 } };
      merged.metrics[name].values.count += m.values.count;
    }
  }
  writeFileSync(join(out, 'summary-all.json'), JSON.stringify(merged, null, 1));
  writeFileSync(
    join(out, 'k6-console-all.log'),
    files
      .filter((n) => n.endsWith('.console'))
      .map((n) => readFileSync(join(dir, n), 'utf8'))
      .join('\n'),
  );
  console.log('-- correctness over every scenario');
  const correctnessOk =
    run('node', [
      join(TOOLS, 'check-correctness.mjs'),
      '--manifest',
      manifestPath,
      '--summary',
      join(out, 'summary-all.json'),
      '--console',
      join(out, 'k6-console-all.log'),
      '--since',
      since,
      '--out',
      join(out, 'correctness-all.json'),
    ]) === 0;
  writeFileSync(
    join(out, 'single-purpose.json'),
    JSON.stringify({ runAllExit: code, correctnessOk, outboundRefused: refused }, null, 1),
  );
  if (code !== 0)
    console.log(`!! run-all.sh exited ${code}: a scenario failed a threshold or stopped.`);
  if (refused > 0)
    console.log(
      `!! the app tried to reach outside this machine ${refused} time(s) during the scenarios.`,
    );
  if (!correctnessOk) console.log('!! the data check after the scenarios failed.');
  return code === 0 && correctnessOk && refused === 0 ? 0 : 1;
}

main().catch((e) => {
  console.error(`[run-scale] ${e.message}`);
  process.exit(1);
});
