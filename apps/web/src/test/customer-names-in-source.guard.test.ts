import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { CUSTOMER_NAMES } from './customer-identity';

/**
 * No real customer name or site name in source, comments, tests or fixtures
 * (docket N74).
 *
 * customer-names-in-copy.guard.test.ts reads only the copy people see, and
 * warehouse-codes-in-source.guard.test.ts only the warehouse codes. The
 * customer's name, its abbreviation, its site names and the cities of its
 * sites also sat in comments, tests and fixtures, and the repository is
 * public. This guard reads the raw text of every tracked source, test and
 * fixture file of packages/*, apps/web/src and apps/mobile (app, src) and
 * fails on any of them, in any case, also inside an identifier.
 *
 * Every name is built from pieces here so this file never holds one and a
 * search of the repository for one never lands here.
 *
 * The second test (docket N81) reads every other tracked text file the same
 * way: docs, plans, specs, runbooks, the storefront design handoff, scripts,
 * READMEs, database tests and repairs. Only supabase/migrations (applied
 * history, never edited) and pnpm-lock.yaml are left out.
 *
 * A failure names the file and line only. IF THIS FAILS: use a made-up name
 * (Acme, Springfield, Site A) in the comment, test or fixture.
 */

const REPO_ROOT = join(__dirname, '..', '..', '..', '..');

// Names 1-6, 9 and 10 of CUSTOMER_NAMES (the mail-domain labels, the site
// code and the warehouse's city). Names 7 and 8, the warehouse code, are the
// warehouse guard's.
const FROM_IDENTITY = CUSTOMER_NAMES.filter((_, i) => i !== 6 && i !== 7).map((p) => p.join(''));

// More names of the customer's sites and the cities they stand in.
const MORE: readonly (readonly string[])[] = [
  ['clo', 'vis'],
  ['man', 'chester'],
  ['vis', 'alia'],
  ['mad', 'era'],
  ['west', ' shaw'],
  ['sunny', 'side'],
  ['han', 'ford'],
  ['crescent', ' view'],
  ['cv', 's', 'ii'],
  ['cv', 'ly', 'ii'],
  // The region, district and campus names of the rollout plan (docket N81).
  ['central', ' valley', ' west'],
  ['kv', 'a'],
  ['m', 'la'],
  ['cv', 's'],
  ['amb', ' sanchez'],
  ['tul', 'are'],
  ['men', 'dota'],
  // Three people's names (docket N81): first and last name as a pair.
  ['maria', ' gutierrez'],
  ['alyssa', ' tran'],
  ['hern', 'andez'],
];

const ALL = [...FROM_IDENTITY, ...MORE.map((p) => p.join(''))];

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Between the words of a name: nothing, a space, a hyphen or an underscore.
function spelled(name: string): string {
  return name
    .split(/(?<=[a-z])(?=[0-9])|(?<=[0-9])(?=[a-z])| /)
    .filter(Boolean)
    .map(escape)
    .join('[-_ ]?');
}

// A short name (up to four letters) could sit inside a longer word or a hex
// run, so it must not follow a letter or digit unless it is written in
// capitals right after a lower-case letter (camelCase), and no lower-case
// letter may follow it. A longer name is a hit anywhere.
const SHORT = ALL.filter((n) => n.length <= 4);
const LONG = ALL.filter((n) => n.length > 4);

// A short name in capitals right after a lower-case letter is a camelCase hit,
// checked in its own case (a case-insensitive check would also land inside
// ordinary words).
const CAMEL = new RegExp(
  `(?<=[a-z0-9_])(?:${SHORT.map((n) => spelled(n.toUpperCase())).join('|')})(?![a-z])`,
);
const PLAIN = new RegExp(
  [
    `(?:${LONG.map(spelled).join('|')})`,
    `(?<![A-Za-z0-9])(?:${SHORT.map(spelled).join('|')})(?![a-z])`,
  ].join('|'),
  'i',
);

// Lines that must keep a name because the code matches the customer's own
// item-name prefix (the glyph of a photo-less item drops it): the line of the
// function and the line of each of its two tests. Each is the file and the text the line
// holds, built from pieces.
const KEPT: readonly { file: string; text: string }[] = [
  {
    file: 'packages/core/src/orders/storefront/logic.ts',
    text: ".replace(/^" + ['L4', 'L'].join('') + "\\s+/i, '')",
  },
  {
    file: 'packages/core/src/orders/storefront/logic.test.ts',
    text: "glyphFor('" + ['L4', 'L'].join('') + " Water Bottle')",
  },
  {
    file: 'apps/web/src/components/orders/storefront/storefront-logic.test.ts',
    text: "glyphFor('" + ['L4', 'L'].join('') + " Water Bottle')",
  },
  // An internationalized domain name (the punycode of a German word) in an
  // address-validation test; its last letters happen to spell one of the names.
  {
    file: 'packages/core/src/orders/place-order.test.ts',
    text: 'xn--bcher-' + ['kv', 'a'].join(''),
  },
];

const SOURCE_FILE = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/;
const SOURCE_ROOT = /^(?:packages\/[^/]+\/|apps\/web\/src\/|apps\/mobile\/(?:app|src)\/)/;

function trackedSourceFiles(): string[] {
  const out = execFileSync('git', ['ls-files', '-z'], {
    cwd: REPO_ROOT,
    maxBuffer: 256 * 1024 * 1024,
  }).toString('utf8');
  return out
    .split('\0')
    .filter((f) => f && SOURCE_FILE.test(f) && SOURCE_ROOT.test(f) && !f.includes('node_modules/'));
}

// Every other tracked text file: whatever is not in the source set above,
// minus the applied migrations, the lock file and binary files.
const NOT_SCANNED = /^(?:supabase\/migrations\/|pnpm-lock\.yaml$)/;

function trackedOtherFiles(): string[] {
  const out = execFileSync('git', ['ls-files', '-z'], {
    cwd: REPO_ROOT,
    maxBuffer: 256 * 1024 * 1024,
  }).toString('utf8');
  return out
    .split('\0')
    .filter(
      (f) =>
        f &&
        !f.includes('node_modules/') &&
        !NOT_SCANNED.test(f) &&
        !(SOURCE_FILE.test(f) && SOURCE_ROOT.test(f)),
    );
}

function hit(file: string, line: string): boolean {
  let rest = line;
  for (const k of KEPT) if (k.file === file) rest = rest.split(k.text).join('');
  return PLAIN.test(rest) || CAMEL.test(rest);
}

describe('no real customer or site name in source text', () => {
  it('reads files', () => {
    expect(trackedSourceFiles().length).toBeGreaterThan(500);
  });

  it('finds none in packages, apps/web/src or apps/mobile, tests and comments included', () => {
    const hits: string[] = [];
    for (const file of trackedSourceFiles()) {
      const lines = readFileSync(join(REPO_ROOT, file), 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (hit(file, line)) hits.push(`${file}:${i + 1}`);
      });
    }
    expect(hits).toEqual([]);
  });
});

describe('no real customer or site name in the other tracked files (docket N81)', () => {
  it('reads files', () => {
    expect(trackedOtherFiles().length).toBeGreaterThan(500);
  });

  it('finds none in docs, plans, specs, runbooks, handoffs, scripts, READMEs and database tests', () => {
    const hits: string[] = [];
    for (const file of trackedOtherFiles()) {
      const raw = readFileSync(join(REPO_ROOT, file));
      if (raw.includes(0)) continue; // binary
      raw
        .toString('utf8')
        .split('\n')
        .forEach((line, i) => {
          if (hit(file, line)) hits.push(`${file}:${i + 1}`);
        });
    }
    expect(hits).toEqual([]);
  });
});
