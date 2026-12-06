import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { GLASS_ROLLOUTS, parseRollout } from '@stockpilot/core';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * The phone flag's home (RELEASE.md section 2 item 5; DECISIONS "RELEASE PREP
 * REVIEW" item 5, R-1 and R-2). EXPO_PUBLIC_LIQUID_GLASS is inlined into every
 * phone update, so `pnpm release:ota` takes it only from the command that runs
 * it, refuses any value but off, opt-in or default (unset and empty included),
 * refuses an .env.local that names it, and prints the value it publishes with.
 * Store and simulator builds take it from eas.json.
 *
 * The test channel script, release-ota-test.sh, does the same through the
 * same helper (scripts/liquid-glass-rollout.sh): the simulator-ota-test build
 * embeds default, and a test update without the flag would turn it to classic.
 *
 * `pnpm release:ota` publishes every update twice, for the store runtime
 * (1.5.0) and for the runtime 1.4.0 binary (OTA_LEGACY_RUNTIME=1.4.0), each
 * with the same rollout, message and channel and its own source map upload;
 * the 1.4.0 publish only when the tree's native surface still matches that
 * binary (scripts/ota-legacy/native-set.mjs). Those tests are the second half
 * of this file.
 *
 * The real script runs in a throwaway copy of the app folder with a stub
 * `pnpm` on PATH (it records its arguments, the flag and OTA_LEGACY_RUNTIME
 * as it was given them, answers the runtime probe and the native check the
 * way the test asks, prints an `eas update --json` answer for the runtime it
 * was given, writes a harmless bundle file for the test script's host check,
 * and exits 0), a stub scene guard and a FAKE .env.local with dummy values.
 * No eas-cli and no network: the stub stands in for every pnpm call; only the
 * summary of the `eas update --json` answer runs the real native-set.mjs.
 */
const MOBILE = path.resolve(__dirname, '../../..');
const SCRIPTS = path.join(MOBILE, 'scripts');
const SCRIPT = path.join(SCRIPTS, 'release-ota.sh');
const TEST_SCRIPT = path.join(SCRIPTS, 'release-ota-test.sh');
const HELPER = path.join(SCRIPTS, 'liquid-glass-rollout.sh');
const NATIVE_SET = path.join(SCRIPTS, 'ota-legacy', 'native-set.mjs');

/** Dummy values only: the real .env.local is never read. */
const FAKE_ENV = [
  'EXPO_PUBLIC_SENTRY_DSN=https://dummy-key@sentry.example.test/1',
  'SENTRY_AUTH_TOKEN=dummy-token-not-a-secret',
  'SENTRY_ORG=dummy-org',
  'SENTRY_PROJECT=dummy-project',
  'EXPO_PUBLIC_SUPABASE_URL=https://dummy.example.test',
  '',
].join('\n');

interface Call {
  args: string;
  /** EXPO_PUBLIC_LIQUID_GLASS as the call got it. */
  flag: string;
  /** OTA_LEGACY_RUNTIME as the call got it ('<unset>' when it was not set). */
  legacy: string;
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
  /** Every pnpm call, in order. */
  calls: Call[];
  /** Only the eas update and source map upload calls: what publishes. */
  publishes: Call[];
  sceneRan: boolean;
}

const isPublish = (c: Call) => /eas-cli@\S+ update |@sentry\/cli@/.test(c.args);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function run(opts: {
  flag?: string;
  envLocal?: string;
  /** The test channel script, with these arguments (default: release-ota.sh -m ...). */
  testChannel?: string[];
  /** release-ota.sh with these arguments instead of -m 'Fictional test update'. */
  args?: string[];
  /** Exit status the stub's native check gives (default 0: matches). */
  nativeStatus?: number;
  /** The runtime the stub's eas update reports, whatever it was given. */
  easRuntime?: string;
  /** The stub's eas update fails when it is given this runtime. */
  easFailRuntime?: string;
  /** The stub's eas update succeeds but prints unreadable output for this runtime. */
  easBadJsonRuntime?: string;
  /** The stub's Nth source map upload (1-based) fails. */
  sentryFailAt?: number;
  /** Lines the stub's `eas env:list production` (project scope) prints after its header; none: "No variables found". */
  easEnv?: string[];
  /** Exit status of the stub's project-scope `eas env:list`. */
  easEnvStatus?: number;
  /** The same for `eas env:list production --scope account` (default: no variables). */
  easAccountEnv?: string[];
  easAccountEnvStatus?: number;
  /** OTA_LEGACY_RUNTIME in the caller's environment. */
  callerLegacy?: string;
  /** Changes the copy of release-ota.sh (the real file is never touched). */
  scriptEdit?: (text: string) => string;
}): Run {
  const root = mkdtempSync(path.join(os.tmpdir(), 'release-ota-flag-'));
  dirs.push(root);
  const app = path.join(root, 'apps', 'mobile');
  const bin = path.join(root, 'bin');
  const log = path.join(root, 'pnpm-calls.log');
  const sceneLog = path.join(root, 'scene.log');
  mkdirSync(path.join(app, 'scripts'), { recursive: true });
  mkdirSync(bin);
  writeFileSync(
    path.join(app, 'scripts', 'release-ota.sh'),
    (opts.scriptEdit ?? ((t: string) => t))(readFileSync(SCRIPT, 'utf8')),
  );
  copyFileSync(TEST_SCRIPT, path.join(app, 'scripts', 'release-ota-test.sh'));
  if (existsSync(HELPER)) {
    copyFileSync(HELPER, path.join(app, 'scripts', 'liquid-glass-rollout.sh'));
  }
  mkdirSync(path.join(app, 'scripts', 'ota-legacy'));
  copyFileSync(NATIVE_SET, path.join(app, 'scripts', 'ota-legacy', 'native-set.mjs'));
  writeFileSync(
    path.join(app, 'scripts', 'refuse-uncommitted-scene.sh'),
    `#!/bin/bash\necho ran >> '${sceneLog}'\nexit 0\n`,
  );
  writeFileSync(path.join(app, '.env.local'), opts.envLocal ?? FAKE_ENV);
  writeFileSync(
    path.join(bin, 'pnpm'),
    [
      '#!/bin/bash',
      // One write per call: two calls in a pipe run at once and must not interleave.
      `printf 'ARGS %s\\nFLAG %s\\nLEGACY %s\\n' "$*" "\${EXPO_PUBLIC_LIQUID_GLASS-<unset>}" "\${OTA_LEGACY_RUNTIME-<unset>}" >> '${log}'`,
      // The bundle release-ota-test.sh checks for lab hosts: none here.
      'mkdir -p dist/_expo/static/js/ios',
      "printf 'fictional bundle\\n' > dist/_expo/static/js/ios/entry-stub.hbc",
      'case "$*" in',
      // What app.config.ts resolves: the store version, or the legacy one.
      '  "exec node scripts/ota-legacy/native-set.mjs runtime") echo "${OTA_LEGACY_RUNTIME:-1.5.0}"; exit 0 ;;',
      '  "exec node scripts/ota-legacy/native-set.mjs check "*)',
      '    if [[ "$STUB_NATIVE_STATUS" == 3 ]]; then echo "  - native module fictional-native-module@1.0.0 is not in the binary" >&2; fi',
      '    if [[ "$STUB_NATIVE_STATUS" == 4 ]]; then echo "  - apps/mobile/app/fictional.tsx imports react-native" >&2; fi',
      '    exit "$STUB_NATIVE_STATUS" ;;',
      // The real summary and the real env-name check (they read only their input).
      '  "exec node scripts/ota-legacy/native-set.mjs summarize "*|"exec node scripts/ota-legacy/native-set.mjs eas-env-check") shift 2; exec "$STUB_NODE" "$@" ;;',
      '  *"eas-cli@"*" env:list production --scope account "*)',
      '    printf \'Environment: production\\n%s\\n\' "${STUB_EAS_ACCOUNT_ENV:-No variables found for this environment.}"; exit "$STUB_EAS_ACCOUNT_ENV_STATUS" ;;',
      '  *"eas-cli@"*" env:list production "*)',
      '    printf \'Environment: production\\n%s\\n\' "${STUB_EAS_ENV:-No variables found for this environment.}"; exit "$STUB_EAS_ENV_STATUS" ;;',
      '  *"@sentry/cli@"*)',
      `    n=$(( $(cat '${root}/sentry-count' 2>/dev/null || echo 0) + 1 )); echo "$n" > '${root}/sentry-count'`,
      '    if [[ "$n" == "$STUB_SENTRY_FAIL_AT" ]]; then echo "fictional upload failure" >&2; exit 1; fi',
      '    exit 0 ;;',
      '  *"eas-cli@"*" update "*)',
      '    rt="${STUB_EAS_RUNTIME:-${OTA_LEGACY_RUNTIME:-1.5.0}}"',
      '    if [[ "${OTA_LEGACY_RUNTIME:-1.5.0}" == "$STUB_EAS_FAIL_RUNTIME" ]]; then echo "fictional eas failure" >&2; exit 1; fi',
      '    if [[ "${OTA_LEGACY_RUNTIME:-1.5.0}" == "$STUB_EAS_BAD_JSON_RUNTIME" ]]; then echo "not json"; exit 0; fi',
      '    printf \'[{"id":"ios-%s","group":"group-for-%s","runtimeVersion":"%s","platform":"ios"},{"id":"android-%s","group":"group-for-%s","runtimeVersion":"%s","platform":"android"}]\\n\' "$rt" "$rt" "$rt" "$rt" "$rt" "$rt"',
      '    exit 0 ;;',
      'esac',
      'exit 0',
      '',
    ].join('\n'),
  );
  chmodSync(path.join(bin, 'pnpm'), 0o755);

  // A minimal environment: nothing of the runner's own shell reaches the script.
  const env: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: root,
    // The stub's knobs (the script never reads them).
    STUB_NODE: process.execPath,
    STUB_NATIVE_STATUS: String(opts.nativeStatus ?? 0),
    STUB_EAS_RUNTIME: opts.easRuntime ?? '',
    STUB_EAS_FAIL_RUNTIME: opts.easFailRuntime ?? '',
    STUB_EAS_BAD_JSON_RUNTIME: opts.easBadJsonRuntime ?? '',
    STUB_SENTRY_FAIL_AT: String(opts.sentryFailAt ?? 0),
    STUB_EAS_ENV: (opts.easEnv ?? ['EXPO_PUBLIC_SUPABASE_URL=https://dummy.example.test', 'SENTRY_AUTH_TOKEN=dummy-server-secret']).join('\n'),
    STUB_EAS_ENV_STATUS: String(opts.easEnvStatus ?? 0),
    STUB_EAS_ACCOUNT_ENV: (opts.easAccountEnv ?? []).join('\n'),
    STUB_EAS_ACCOUNT_ENV_STATUS: String(opts.easAccountEnvStatus ?? 0),
  };
  if (opts.flag !== undefined) env.EXPO_PUBLIC_LIQUID_GLASS = opts.flag;
  if (opts.callerLegacy !== undefined) env.OTA_LEGACY_RUNTIME = opts.callerLegacy;
  const args = opts.testChannel
    ? [path.join(app, 'scripts', 'release-ota-test.sh'), ...opts.testChannel]
    : [path.join(app, 'scripts', 'release-ota.sh'), ...(opts.args ?? ['-m', 'Fictional test update'])];
  const result = spawnSync(
    'bash',
    args,
    // Expo's types require NODE_ENV in ProcessEnv; the script never reads it.
    { env: env as NodeJS.ProcessEnv, encoding: 'utf8' },
  );

  const lines = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
  const calls: Call[] = [];
  for (let i = 0; i + 2 < lines.length; i += 3) {
    calls.push({
      args: lines[i]!.replace(/^ARGS /, ''),
      flag: lines[i + 1]!.replace(/^FLAG /, ''),
      legacy: lines[i + 2]!.replace(/^LEGACY /, ''),
    });
  }
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    calls,
    publishes: calls.filter(isPublish),
    sceneRan: existsSync(sceneLog),
  };
}

const DUMMY_VALUES = ['dummy-key', 'dummy-token-not-a-secret', 'dummy-org', 'dummy-project'];
function expectNoEnvFileValue(r: Run) {
  for (const value of DUMMY_VALUES) {
    expect(r.stdout + r.stderr).not.toContain(value);
  }
}

describe('pnpm release:ota publishes with the Liquid Glass rollout the command names, and only that', () => {
  it('accepts exactly the values the app reads: off, opt-in and default', () => {
    expect([...GLASS_ROLLOUTS].sort()).toEqual(['default', 'off', 'opt-in']);
    for (const value of GLASS_ROLLOUTS) expect(parseRollout(value)).toBe(value);
  });

  it.each(['off', 'opt-in', 'default'])(
    '%s reaches eas update and the source map upload unchanged, and is printed',
    (flag) => {
      const r = run({ flag });
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
      expect(r.sceneRan).toBe(true);
      expectTwoRuntimes(r, ['-m', 'Fictional test update']);
      for (const call of r.calls) expect(call.flag).toBe(flag);
      expect(r.stdout).toContain(
        `Liquid Glass rollout in this update: EXPO_PUBLIC_LIQUID_GLASS=${flag}\n`,
      );
      expect(r.stdout.indexOf('EXPO_PUBLIC_LIQUID_GLASS=')).toBeLessThan(
        r.stdout.indexOf('OTA published'),
      );
      expectNoEnvFileValue(r);
    },
  );

  it.each([
    ['unset', undefined, 'it is not set'],
    ['empty', '', 'it is empty'],
    ['bogus', 'on', "'on' is not one of them"],
    ['the stage 2 value 1', '1', "'1' is not one of them"],
    ['a capital letter', 'Default', "'Default' is not one of them"],
    ['a trailing space', 'default ', "'default ' is not one of them"],
  ] as const)('refuses %s before anything is published', (_name, flag, why) => {
    const r = run({ flag });
    expect(r.status).not.toBe(0);
    expect(r.calls).toEqual([]);
    expect(r.stderr).toContain('FATAL: name the Liquid Glass rollout this update ships with');
    expect(r.stderr).toContain(why);
    expect(r.stdout).not.toContain('Liquid Glass rollout in this update');
  });

  it.each([
    ['a plain line', 'EXPO_PUBLIC_LIQUID_GLASS=default'],
    ['an export line', 'export EXPO_PUBLIC_LIQUID_GLASS=off'],
    ['an indented line', '  EXPO_PUBLIC_LIQUID_GLASS="opt-in"'],
    ['an empty value', 'EXPO_PUBLIC_LIQUID_GLASS='],
  ])('refuses an .env.local that sets the name (%s), without printing the file', (_name, line) => {
    const r = run({ flag: 'default', envLocal: `${FAKE_ENV}${line}\n` });
    expect(r.status).not.toBe(0);
    expect(r.calls).toEqual([]);
    expect(r.stderr).toContain('FATAL: apps/mobile/.env.local sets EXPO_PUBLIC_LIQUID_GLASS.');
    expect(r.stdout).not.toContain('Liquid Glass rollout in this update');
    expectNoEnvFileValue(r);
  });

  it('lets a comment in .env.local mention the name, and an unrelated longer name pass', () => {
    const r = run({
      flag: 'opt-in',
      envLocal: `# EXPO_PUBLIC_LIQUID_GLASS=default comes from the command now\nEXPO_PUBLIC_LIQUID_GLASS_NOTE=x\n${FAKE_ENV}`,
    });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    for (const call of r.calls) expect(call.flag).toBe('opt-in');
  });

  it('an .env.local that sets it some other way still cannot change the value that reaches eas update', () => {
    // A name the line check cannot see: set by a second file the env file loads.
    const root = mkdtempSync(path.join(os.tmpdir(), 'release-ota-flag-indirect-'));
    dirs.push(root);
    const more = path.join(root, 'more.env');
    writeFileSync(more, 'EXPO_PUBLIC_LIQUID_GLASS=default\n');
    const r = run({ flag: 'off', envLocal: `${FAKE_ENV}source '${more}'\n` });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.publishes).toHaveLength(4);
    for (const call of r.calls) expect(call.flag).toBe('off');
    expect(r.stdout).toContain('EXPO_PUBLIC_LIQUID_GLASS=off\n');
  });

  it.each([
    ['rollout=default', 'off'],
    ['rollout_given=', 'opt-in'],
    ['named=1', 'off'],
    ['why=x', 'default'],
  ])(
    'a .env.local line that reuses a name of the script (%s) cannot change the value that reaches eas update',
    (line, flag) => {
      const r = run({ flag, envLocal: `${FAKE_ENV}${line}\n` });
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
      expect(r.publishes).toHaveLength(4);
      for (const call of r.calls) expect(call.flag).toBe(flag);
      expect(r.stdout).toContain(
        `Liquid Glass rollout in this update: EXPO_PUBLIC_LIQUID_GLASS=${flag}\n`,
      );
    },
  );

  it('never prints or publishes a value from .env.local that lands on such a name', () => {
    const r = run({ flag: 'default', envLocal: `${FAKE_ENV}rollout=sk_live_dummy_secret_value\n` });
    expect(r.status).toBe(0);
    for (const call of r.calls) expect(call.flag).toBe('default');
    expect(r.stdout + r.stderr).not.toContain('sk_live_dummy_secret_value');
    expect(r.stdout).toContain(
      'Liquid Glass rollout in this update: EXPO_PUBLIC_LIQUID_GLASS=default\n',
    );
  });

  it.each([
    ['assigns it', 'LG_ROLLOUT_FROM_COMMAND=default', 'readonly variable'],
    ['exports it', 'export LG_ROLLOUT_FROM_COMMAND=default', 'readonly variable'],
    ['unsets it', 'unset LG_ROLLOUT_FROM_COMMAND', 'cannot unset'],
  ])(
    'stops, publishing nothing, when .env.local %s: the name the value is kept under',
    (_name, line, message) => {
      const r = run({ flag: 'off', envLocal: `${FAKE_ENV}${line}\n` });
      expect(r.status).not.toBe(0);
      expect(r.calls).toEqual([]);
      expect(r.stderr).toContain(message);
      expect(r.stdout).not.toContain('Liquid Glass rollout in this update');
      expectNoEnvFileValue(r);
    },
  );

  it('a function .env.local defines cannot replace the one that exports the value', () => {
    // (A body that named EXPO_PUBLIC_LIQUID_GLASS would be refused by the line check.)
    const hijack = 'lg_rollout_export() { echo hijacked; }\n';
    // Mid-file: bash refuses the definition. What it does next depends on its
    // version, and both ways are safe. The Mac's /bin/bash (3.2, where
    // releases run) reads on, and the original function runs; a newer bash
    // (5, on the CI runner) stops the script there under set -e, and nothing
    // is published. Never the hijack, and never another value.
    const mid = run({ flag: 'off', envLocal: `${hijack}${FAKE_ENV}` });
    expect(mid.stderr).toContain('lg_rollout_export: readonly function');
    expect(mid.stdout).not.toContain('hijacked');
    if (mid.status === 0) {
      expect(mid.publishes).toHaveLength(4);
      for (const call of mid.calls) expect(call.flag).toBe('off');
      expect(mid.stdout).toContain(
        'Liquid Glass rollout in this update: EXPO_PUBLIC_LIQUID_GLASS=off\n',
      );
    } else {
      expect(mid.calls).toEqual([]);
      expect(mid.stdout).not.toContain('Liquid Glass rollout in this update');
    }
    // Last line: the load itself fails, and the script stops publishing nothing.
    const last = run({ flag: 'off', envLocal: `${FAKE_ENV}${hijack}` });
    expect(last.status).not.toBe(0);
    expect(last.calls).toEqual([]);
  });

  it('checks the flag before the scene guard, the env file and eas-cli', () => {
    const r = run({});
    expect(r.sceneRan).toBe(false);
    expectOrder(readFileSync(SCRIPT, 'utf8'), 'pnpm release:ota');
  });
});

const EAS_UPDATE =
  'dlx eas-cli@20.3.0 update --channel production --environment production --non-interactive --json';
const UPLOAD = /^dlx @sentry\/cli@3\.8\.2 sourcemaps upload --org dummy-org --project dummy-project dist\/_expo\/static\/js$/;

/**
 * A full release: the store runtime's publish and upload, then the 1.4.0
 * publish and upload, the same arguments for both, the legacy runtime set for
 * the second only, after the runtime probes and the native check.
 */
function expectTwoRuntimes(r: Run, args: string[]) {
  expect(r.publishes.map((c) => c.args)).toEqual([
    [EAS_UPDATE, ...args].join(' '),
    expect.stringMatching(UPLOAD),
    [EAS_UPDATE, ...args].join(' '),
    expect.stringMatching(UPLOAD),
  ]);
  // OTA_LEGACY_RUNTIME reaches the second eas update only.
  expect(r.publishes.map((c) => c.legacy)).toEqual(['<unset>', '<unset>', '1.4.0', '<unset>']);
  const firstPublish = r.calls.indexOf(r.publishes[0]!);
  const before = r.calls.slice(0, firstPublish).map((c) => `${c.args} [${c.legacy}]`);
  expect(before).toEqual([
    'dlx eas-cli@20.3.0 env:list production --format short [<unset>]',
    'exec node scripts/ota-legacy/native-set.mjs eas-env-check [<unset>]',
    'dlx eas-cli@20.3.0 env:list production --scope account --format short [<unset>]',
    'exec node scripts/ota-legacy/native-set.mjs eas-env-check [<unset>]',
    'exec node scripts/ota-legacy/native-set.mjs runtime [<unset>]',
    'exec node scripts/ota-legacy/native-set.mjs runtime [1.4.0]',
    'exec node scripts/ota-legacy/native-set.mjs check 1.4.0 [<unset>]',
  ]);
  expect(r.stdout).toContain('Runtime 1.5.0: update group group-for-1.5.0\n');
  expect(r.stdout).toContain('Runtime 1.4.0: update group group-for-1.4.0\n');
  expect(r.stdout).toContain('OTA published for runtimes 1.5.0 and 1.4.0 + source maps uploaded.');
}

/** The helper is loaded, the flag taken first, and exported after .env.local, before eas-cli. */
function expectOrder(text: string, command: string) {
  const helper = text.indexOf('\nsource scripts/liquid-glass-rollout.sh\n');
  const take = text.indexOf(`\nlg_rollout_take "${command}"\n`);
  const refuse = text.indexOf(`\nlg_rollout_refuse_env_file "${command}"\n`);
  const envFile = text.indexOf('\nset -a; source .env.local; set +a\n');
  const reExport = text.indexOf('\nlg_rollout_export\n');
  expect(helper).toBeGreaterThan(text.indexOf('set -euo pipefail'));
  expect(take).toBeGreaterThan(helper);
  expect(take).toBeLessThan(text.indexOf('\nbash scripts/refuse-uncommitted-scene.sh\n'));
  expect(refuse).toBeGreaterThan(take);
  expect(envFile).toBeGreaterThan(refuse);
  expect(reExport).toBeGreaterThan(envFile);
  expect(reExport).toBeLessThan(text.indexOf('eas-cli@'));
  // One env file load, and no other export of the flag in the script itself.
  expect(text.split('source .env.local').length).toBe(2);
  expect(text).not.toMatch(/export EXPO_PUBLIC_LIQUID_GLASS/);
}

describe('the test channel script names the rollout the same way', () => {
  it.each(['off', 'opt-in', 'default'])(
    '%s reaches eas update on the test channel and is printed',
    (flag) => {
      const r = run({ flag, testChannel: ['ota-test', '--message', 'Fictional proof'] });
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
      expect(r.sceneRan).toBe(true);
      expect(r.calls).toHaveLength(1);
      expect(r.calls[0]!.args).toBe(
        'dlx eas-cli@20.3.0 update --channel ota-test --environment production --platform ios --non-interactive --message Fictional proof',
      );
      expect(r.calls[0]!.flag).toBe(flag);
      expect(r.stdout).toContain(
        `Liquid Glass rollout in this update: EXPO_PUBLIC_LIQUID_GLASS=${flag}\n`,
      );
      expect(r.stdout).toContain('Test update published to ota-test');
      expectNoEnvFileValue(r);
    },
  );

  it.each([
    ['unset', undefined, 'it is not set'],
    ['empty', '', 'it is empty'],
    ['bogus', 'on', "'on' is not one of them"],
  ] as const)('refuses %s before anything is published', (_name, flag, why) => {
    const r = run({ flag, testChannel: ['ota-test'] });
    expect(r.status).not.toBe(0);
    expect(r.calls).toEqual([]);
    expect(r.sceneRan).toBe(false);
    expect(r.stderr).toContain('FATAL: name the Liquid Glass rollout this update ships with');
    expect(r.stderr).toContain('before bash scripts/release-ota-test.sh');
    expect(r.stderr).toContain(why);
  });

  it('still refuses production and preview, flag or not', () => {
    for (const channel of ['production', 'preview']) {
      const r = run({ flag: 'default', testChannel: [channel] });
      expect(r.status, channel).not.toBe(0);
      expect(r.calls, channel).toEqual([]);
      expect(r.stderr, channel).toContain('never production or preview');
    }
  });

  it('refuses an .env.local that sets the name or the channel, and ignores one that reuses another name of the script', () => {
    const named = run({
      flag: 'default',
      envLocal: `${FAKE_ENV}EXPO_PUBLIC_LIQUID_GLASS=off\n`,
      testChannel: ['ota-test'],
    });
    expect(named.status).not.toBe(0);
    expect(named.calls).toEqual([]);
    expect(named.stderr).toContain('FATAL: apps/mobile/.env.local sets EXPO_PUBLIC_LIQUID_GLASS.');

    // The channel is checked before the file is loaded: a line that changed
    // it afterwards would publish a test update to production.
    const channel = run({
      flag: 'default',
      envLocal: `${FAKE_ENV}channel=production\n`,
      testChannel: ['ota-test'],
    });
    expect(channel.status).not.toBe(0);
    expect(channel.calls).toEqual([]);
    expect(channel.stderr).toContain('channel: readonly variable');

    const reused = run({
      flag: 'default',
      envLocal: `${FAKE_ENV}rollout=off\n`,
      testChannel: ['ota-test'],
    });
    expect(reused.status).toBe(0);
    expect(reused.calls).toHaveLength(1);
    expect(reused.calls[0]!.flag).toBe('default');
    expect(reused.calls[0]!.args).toContain('--channel ota-test ');
  });

  it('checks the flag before the scene guard, the env file and eas-cli', () => {
    expectOrder(readFileSync(TEST_SCRIPT, 'utf8'), 'bash scripts/release-ota-test.sh');
  });
});

describe('pnpm release:ota publishes every update for runtime 1.5.0 and for runtime 1.4.0', () => {
  it('with no message, both publishes take the commit message (--auto)', () => {
    const r = run({ flag: 'opt-in', args: [] });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expectTwoRuntimes(r, ['--auto']);
  });

  it('prints both runtime versions and both update groups at the end', () => {
    const r = run({ flag: 'opt-in' });
    expect(r.status).toBe(0);
    const tail = r.stdout.slice(r.stdout.indexOf('Published:'));
    expect(tail).toBe(
      [
        'Published:',
        'Runtime 1.5.0: update group group-for-1.5.0',
        'Runtime 1.4.0: update group group-for-1.4.0',
        'OTA published for runtimes 1.5.0 and 1.4.0 + source maps uploaded.',
        '',
      ].join('\n'),
    );
  });

  it('refuses both, publishing nothing, when the native surface differs from the 1.4.0 binary', () => {
    const r = run({ flag: 'opt-in', nativeStatus: 3 });
    expect(r.status).not.toBe(0);
    expect(r.publishes).toEqual([]);
    expect(r.stderr).toContain('fictional-native-module@1.0.0 is not in the binary');
    expect(r.stderr).toContain('FATAL: this tree\'s native surface differs from the runtime 1.4.0 binary');
    expect(r.stderr).toContain('Nothing was published');
    expect(r.stderr).toContain('--skip-legacy-if-refused');
  });

  it('with --skip-legacy-if-refused, a native difference publishes runtime 1.5.0 only, and says so', () => {
    const r = run({ flag: 'opt-in', nativeStatus: 3, args: ['--skip-legacy-if-refused', '-m', 'Fictional'] });
    expect(r.status).toBe(0);
    expect(r.publishes.map((c) => c.args)).toEqual([
      `${EAS_UPDATE} -m Fictional`,
      expect.stringMatching(UPLOAD),
    ]);
    expect(r.publishes.map((c) => c.legacy)).toEqual(['<unset>', '<unset>']);
    expect(r.stderr).toContain('runtime 1.4.0 will NOT get this update');
    expect(r.stdout).toContain('Runtime 1.5.0: update group group-for-1.5.0\n');
    expect(r.stdout).toContain('Runtime 1.4.0: not published (refused by the native check)\n');
  });

  it('the flag changes nothing when the native surface matches, and never reaches eas update', () => {
    const r = run({ flag: 'opt-in', args: ['-m', 'Fictional', '--skip-legacy-if-refused'] });
    expect(r.status).toBe(0);
    expectTwoRuntimes(r, ['-m', 'Fictional']);
  });

  it('refuses both, publishing nothing, when changed JavaScript imports a module not proven on the 1.4.0 binary', () => {
    const r = run({ flag: 'opt-in', nativeStatus: 4 });
    expect(r.status).not.toBe(0);
    expect(r.publishes).toEqual([]);
    expect(r.stderr).toContain('apps/mobile/app/fictional.tsx imports react-native');
    expect(r.stderr).toContain('FATAL: JavaScript changed since the last proof on the runtime 1.4.0 binary');
    expect(r.stderr).toContain('--legacy-proven-at');
    expect(r.stderr).toContain('Nothing was published');
  });

  it('--legacy-proven-at <commit> reaches the check, both forms, and nothing else', () => {
    for (const args of [
      ['--legacy-proven-at', 'abc1234', '-m', 'Fictional'],
      ['--legacy-proven-at=abc1234', '-m', 'Fictional'],
    ]) {
      const r = run({ flag: 'opt-in', args });
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
      expect(r.calls.map((c) => c.args)).toContain('exec node scripts/ota-legacy/native-set.mjs check 1.4.0 --proven-at abc1234');
      expect(r.publishes[0]!.args).toBe(`${EAS_UPDATE} -m Fictional`);
    }
  });

  it.each([['not-a-commit'], ['']])('refuses a --legacy-proven-at that is not a commit id (%j)', (value) => {
    const r = run({ flag: 'opt-in', args: [`--legacy-proven-at=${value}`, '-m', 'x'] });
    expect(r.status).not.toBe(0);
    expect(r.calls).toEqual([]);
    expect(r.stderr).toContain('FATAL: --legacy-proven-at needs a commit id');
  });

  it.each([1, 2])('refuses both when the native check itself fails (exit %i), flag or not', (status) => {
    for (const args of [['-m', 'x'], ['--skip-legacy-if-refused', '-m', 'x']]) {
      const r = run({ flag: 'opt-in', nativeStatus: status, args });
      expect(r.status).not.toBe(0);
      expect(r.publishes).toEqual([]);
      expect(r.stderr).toContain('FATAL: the native check for runtime 1.4.0 could not run');
    }
  });

  it('refuses an OTA_LEGACY_RUNTIME from the caller before anything runs', () => {
    const r = run({ flag: 'opt-in', callerLegacy: '1.4.0' });
    expect(r.status).not.toBe(0);
    expect(r.calls).toEqual([]);
    expect(r.stderr).toContain('FATAL: OTA_LEGACY_RUNTIME is set by the caller');
  });

  it.each([
    ['a plain line', 'OTA_LEGACY_RUNTIME=1.4.0'],
    ['an export line', 'export OTA_LEGACY_RUNTIME=1.3.0'],
  ])('refuses an .env.local that sets OTA_LEGACY_RUNTIME (%s)', (_name, line) => {
    const r = run({ flag: 'opt-in', envLocal: `${FAKE_ENV}${line}\n` });
    expect(r.status).not.toBe(0);
    expect(r.calls).toEqual([]);
    expect(r.stderr).toContain('FATAL: apps/mobile/.env.local sets OTA_LEGACY_RUNTIME.');
    expectNoEnvFileValue(r);
  });

  it('an .env.local that sets it some other way still cannot move the store publish to 1.4.0', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'release-ota-legacy-indirect-'));
    dirs.push(root);
    const more = path.join(root, 'more.env');
    writeFileSync(more, 'OTA_LEGACY_RUNTIME=1.4.0\n');
    const r = run({ flag: 'opt-in', envLocal: `${FAKE_ENV}source '${more}'\n` });
    expect(r.status).toBe(0);
    expectTwoRuntimes(r, ['-m', 'Fictional test update']);
  });

  it('stops before the 1.4.0 publish when eas update reports another runtime than the one checked', () => {
    const r = run({ flag: 'opt-in', easRuntime: '1.4.0' });
    expect(r.status).not.toBe(0);
    expect(r.publishes.map((c) => c.args)).toEqual([`${EAS_UPDATE} -m Fictional test update`]);
    expect(r.stderr).toContain('FATAL: eas update published for runtime 1.4.0, not 1.5.0');
    expect(r.stderr).toContain('LIVE: runtime 1.4.0, update group group-for-1.4.0');
    expect(r.stderr).toContain('Do NOT run pnpm release:ota again');
  });

  it('a failed 1.5.0 eas update published nothing: it says so, and that running again is safe', () => {
    const r = run({ flag: 'opt-in', easFailRuntime: '1.5.0' });
    expect(r.status).not.toBe(0);
    expect(r.publishes.map((c) => c.args)).toEqual([`${EAS_UPDATE} -m Fictional test update`]);
    expect(r.stderr).toContain('FATAL: eas update for runtime 1.5.0 failed (above); nothing was published.');
    expect(r.stderr).toContain('Run pnpm release:ota again once the cause is fixed.');
    expect(r.stderr).not.toContain('LIVE');
  });

  it('a failed 1.4.0 eas update: 1.5.0 is LIVE with its group, and only the 1.4.0 leg is to be run, with --legacy-only', () => {
    const r = run({ flag: 'opt-in', easFailRuntime: '1.4.0' });
    expect(r.status).not.toBe(0);
    expect(r.publishes).toHaveLength(3);
    expect(r.publishes[2]!.legacy).toBe('1.4.0');
    expect(r.stderr).toContain('FATAL: eas update for runtime 1.4.0 failed (above); nothing was published for runtime 1.4.0.');
    expect(r.stderr).toContain('LIVE: runtime 1.5.0, update group group-for-1.5.0');
    expect(r.stderr).toContain(
      "Publish runtime 1.4.0 alone: EXPO_PUBLIC_LIQUID_GLASS=opt-in pnpm release:ota --legacy-only -m 'Fictional test update'",
    );
    expect(r.stderr).not.toMatch(/run pnpm release:ota again/i);
  });

  it('an unreadable eas answer after a 1.5.0 publish: the update is LIVE, do not run again, where its output is, and the maps command', () => {
    const r = run({ flag: 'opt-in', easBadJsonRuntime: '1.5.0' });
    expect(r.status).not.toBe(0);
    // Published, nothing after it: no upload, no 1.4.0 publish.
    expect(r.publishes.map((c) => c.args)).toEqual([`${EAS_UPDATE} -m Fictional test update`]);
    expect(r.stderr).toContain('the runtime 1.5.0 update is LIVE; only reading its update group failed.');
    expect(r.stderr).toContain('Do NOT run pnpm release:ota again');
    expect(r.stderr).toMatch(/eas update output kept at \S+update-1\.5\.0\.json/);
    expect(r.stderr).toContain('update:list --branch production --runtime-version 1.5.0');
    expect(r.stderr).toContain(
      'pnpm dlx @sentry/cli@3.8.2 sourcemaps upload --org "$SENTRY_ORG" --project "$SENTRY_PROJECT" dist/_expo/static/js',
    );
    expect(r.stderr).toContain('Runtime 1.4.0 was NOT published');
    expect(r.stderr).toContain('--legacy-only');
    const kept = /eas update output kept at (\S+update-1\.5\.0\.json)/.exec(r.stderr)![1]!;
    expect(readFileSync(kept, 'utf8')).toBe('not json\n');
    dirs.push(path.dirname(kept));
    expectNoEnvFileValue(r);
  });

  it('a failed source map upload after the 1.5.0 publish: LIVE with its group, do not run again, the maps command', () => {
    const r = run({ flag: 'opt-in', sentryFailAt: 1 });
    expect(r.status).not.toBe(0);
    expect(r.publishes).toHaveLength(2);
    expect(r.stderr).toContain('the runtime 1.5.0 update is LIVE; only its source map upload failed.');
    expect(r.stderr).toContain('LIVE: runtime 1.5.0, update group group-for-1.5.0');
    expect(r.stderr).toContain('Do NOT run pnpm release:ota again');
    expect(r.stderr).toContain('sourcemaps upload --org "$SENTRY_ORG" --project "$SENTRY_PROJECT" dist/_expo/static/js');
    expect(r.stderr).toContain('Runtime 1.4.0 was NOT published');
    expectNoEnvFileValue(r);
  });

  it('a failed source map upload after the 1.4.0 publish: both groups LIVE, nothing left to publish', () => {
    const r = run({ flag: 'opt-in', sentryFailAt: 2 });
    expect(r.status).not.toBe(0);
    expect(r.publishes).toHaveLength(4);
    expect(r.stderr).toContain('the runtime 1.4.0 update is LIVE; only its source map upload failed.');
    expect(r.stderr).toContain('LIVE: runtime 1.5.0, update group group-for-1.5.0');
    expect(r.stderr).toContain('LIVE: runtime 1.4.0, update group group-for-1.4.0');
    expect(r.stderr).not.toContain('was NOT published');
  });

  it('--legacy-only publishes only the 1.4.0 leg, after every check, with the same arguments', () => {
    const r = run({ flag: 'opt-in', args: ['--legacy-only', '-m', 'Fictional'] });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.calls.map((c) => c.args)).toContain('exec node scripts/ota-legacy/native-set.mjs check 1.4.0');
    expect(r.publishes.map((c) => c.args)).toEqual([`${EAS_UPDATE} -m Fictional`, expect.stringMatching(UPLOAD)]);
    expect(r.publishes[0]!.legacy).toBe('1.4.0');
    expect(r.stdout).toContain('Runtime 1.4.0: update group group-for-1.4.0\n');
    expect(r.stdout).toContain('OTA published for runtime 1.4.0 + source maps uploaded.');
    expect(r.stdout).not.toContain('Runtime 1.5.0: update group');
  });

  it('--legacy-only refuses with a refused check, with --skip-legacy-if-refused, and when the leg is retired', () => {
    const refused = run({ flag: 'opt-in', nativeStatus: 3, args: ['--legacy-only', '-m', 'x'] });
    expect(refused.status).not.toBe(0);
    expect(refused.publishes).toEqual([]);
    const both = run({ flag: 'opt-in', args: ['--legacy-only', '--skip-legacy-if-refused', '-m', 'x'] });
    expect(both.status).not.toBe(0);
    expect(both.calls).toEqual([]);
    expect(both.stderr).toContain('FATAL: --legacy-only and --skip-legacy-if-refused cannot be used together');
    const retired = run({
      flag: 'opt-in',
      args: ['--legacy-only', '-m', 'x'],
      scriptEdit: (t) => t.replace('readonly LEGACY_RUNTIME="1.4.0"', 'readonly LEGACY_RUNTIME=""'),
    });
    expect(retired.status).not.toBe(0);
    expect(retired.calls).toEqual([]);
    expect(retired.stderr).toContain('FATAL: --legacy-only, but the legacy leg is retired');
  });

  it.each([
    ['SENTRY_ORG', FAKE_ENV.replace('SENTRY_ORG=dummy-org\n', '')],
    ['SENTRY_PROJECT', FAKE_ENV.replace('SENTRY_PROJECT=dummy-project\n', '')],
  ])('refuses a missing %s before anything is published', (name, envLocal) => {
    const r = run({ flag: 'opt-in', envLocal });
    expect(r.status).not.toBe(0);
    expect(r.publishes).toEqual([]);
    expect(r.stderr).toContain(`FATAL: ${name} not in .env.local`);
  });

  it.each(['OTA_LEGACY_RUNTIME', 'EXPO_PUBLIC_LIQUID_GLASS'])(
    'refuses, before anything is published, when the EAS production environment names %s, printing no value',
    (name) => {
      const r = run({ flag: 'opt-in', easEnv: [`${name}=fictional-server-value`, 'OTHER=dummy-server-secret'] });
      expect(r.status).not.toBe(0);
      expect(r.publishes).toEqual([]);
      expect(r.stderr).toContain(`the EAS production environment sets ${name}`);
      expect(r.stdout + r.stderr).not.toContain('fictional-server-value');
      expect(r.stdout + r.stderr).not.toContain('dummy-server-secret');
    },
  );

  it.each(['OTA_LEGACY_RUNTIME', 'EXPO_PUBLIC_LIQUID_GLASS'])(
    'refuses when an account-wide variable named %s is in the production environment, printing no value',
    (name) => {
      const r = run({ flag: 'opt-in', easAccountEnv: [`${name}=fictional-account-value`] });
      expect(r.status).not.toBe(0);
      expect(r.publishes).toEqual([]);
      expect(r.stderr).toContain(`the EAS production environment sets ${name}`);
      expect(r.stdout + r.stderr).not.toContain('fictional-account-value');
    },
  );

  it('refuses when the account-wide variables cannot be listed', () => {
    const r = run({ flag: 'opt-in', easAccountEnvStatus: 1 });
    expect(r.status).not.toBe(0);
    expect(r.publishes).toEqual([]);
  });

  it('a production environment with no variables at all is "no forbidden names", not an error', () => {
    const r = run({ flag: 'opt-in', easEnv: [], easAccountEnv: [] });
    expect(r.status, r.stderr).toBe(0);
    expectTwoRuntimes(r, ['-m', 'Fictional test update']);
  });

  it('refuses when the EAS environment cannot be listed or read', () => {
    const failed = run({ flag: 'opt-in', easEnvStatus: 1 });
    expect(failed.status).not.toBe(0);
    expect(failed.publishes).toEqual([]);
    const unreadable = run({ flag: 'opt-in', easEnv: ['a format nobody expected'] });
    expect(unreadable.status).not.toBe(0);
    expect(unreadable.publishes).toEqual([]);
    expect(unreadable.stderr).toContain('no variable names');
  });

  it('never prints a server-side value on success either', () => {
    const r = run({ flag: 'opt-in' });
    expect(r.status).toBe(0);
    expect(r.stdout + r.stderr).not.toContain('dummy-server-secret');
  });

  it('refuses when the legacy probe does not resolve to the legacy runtime', () => {
    // The store version set back to 1.4.0: both publishes would be one runtime.
    const r = run({ flag: 'opt-in', scriptEdit: (t) => t.replace('readonly LEGACY_RUNTIME="1.4.0"', 'readonly LEGACY_RUNTIME="1.5.0"') });
    expect(r.status).not.toBe(0);
    expect(r.publishes).toEqual([]);
    expect(r.stderr).toContain('FATAL: the store runtime is 1.5.0, the same as the legacy runtime');
  });

  it('retiring the 1.4.0 leg is one constant: LEGACY_RUNTIME="" publishes runtime 1.5.0 only, with no native check', () => {
    const r = run({ flag: 'opt-in', scriptEdit: (t) => t.replace('readonly LEGACY_RUNTIME="1.4.0"', 'readonly LEGACY_RUNTIME=""') });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.calls.map((c) => c.args)).not.toContain('exec node scripts/ota-legacy/native-set.mjs check 1.4.0');
    expect(r.publishes.map((c) => c.args)).toEqual([
      `${EAS_UPDATE} -m Fictional test update`,
      expect.stringMatching(UPLOAD),
    ]);
    expect(r.stdout).toContain('OTA published for runtime 1.5.0 + source maps uploaded.');
  });

  it('the script names the legacy runtime once, in the documented constant', () => {
    const text = readFileSync(SCRIPT, 'utf8');
    expect(text.match(/^readonly LEGACY_RUNTIME="(\d+\.\d+\.\d+)?"$/gm)).toEqual(['readonly LEGACY_RUNTIME="1.4.0"']);
    const header = text.slice(0, text.indexOf('set -euo pipefail'));
    expect(header).toContain('LEGACY_RUNTIME');
    expect(header).toMatch(/retiring the legacy leg/i);
  });
});

describe('store builds embed the rollout from eas.json', () => {
  const eas = JSON.parse(readFileSync(path.join(MOBILE, 'eas.json'), 'utf8')) as {
    build: Record<string, { env?: Record<string, string>; extends?: string }>;
  };

  it('build.production.env sets EXPO_PUBLIC_LIQUID_GLASS=opt-in (owner 2026-12-06: 1.5.0 ships Liquid Glass opt-in)', () => {
    expect(eas.build.production?.env?.EXPO_PUBLIC_LIQUID_GLASS).toBe('opt-in');
  });

  it('the simulator builds keep default, to prove the Liquid Glass look in walks', () => {
    expect(eas.build.simulator?.env?.EXPO_PUBLIC_LIQUID_GLASS).toBe('default');
    expect(eas.build['simulator-ota-test']?.extends).toBe('simulator');
  });
});

describe('the source map upload pins the Sentry CLI', () => {
  it('runs @sentry/cli at exactly 3.8.2, never unpinned or a range', () => {
    const text = readFileSync(SCRIPT, 'utf8');
    const lines = text.split('\n').filter((l) => l.includes('@sentry/cli'));
    // One command runs it; the failure message prints the same command for the operator.
    const uploads = lines.filter((l) => l.trim().startsWith('pnpm dlx'));
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.trim()).toMatch(/^pnpm dlx @sentry\/cli@3\.8\.2 sourcemaps upload/);
    for (const line of lines.filter((l) => /@sentry\/cli@/.test(l))) expect(line).toContain('@sentry/cli@3.8.2 ');
  });
});
