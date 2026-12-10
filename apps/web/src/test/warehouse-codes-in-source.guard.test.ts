import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * No real warehouse code in source, comments, tests or fixtures.
 *
 * customer-names-in-copy.guard.test.ts reads only the copy people see and
 * leaves comments, tests and fixtures out. A customer's warehouse codes also
 * sat in comments and tests, and the repository is public. This guard reads
 * the raw text of every tracked source, test and fixture file of
 * packages/*, apps/web/src and apps/mobile (app, src) and fails on a
 * warehouse code in any spelling: letters then a digit, with an optional
 * hyphen, underscore or space between them, in upper, lower or title case,
 * also inside an identifier (a name such as renderWithXyz, a constant such as
 * XYZ_CATALOG, an id such as site-xyz).
 *
 * The code is built from pieces here so this file never holds it and a search
 * of the repository for it never lands here.
 *
 * A failure names the file and line only. IF THIS FAILS: use a made-up name
 * (Warehouse A, Warehouse B, Warehouse C) in the comment, test or fixture.
 */

const REPO_ROOT = join(__dirname, '..', '..', '..', '..');

const LETTERS = ['D', 'C'];
const DIGITS = '[49]';
const SEP = '[-_ ]?';

// Standalone (no letter or digit before), or glued to a lower-case letter
// before it (camelCase or an escape such as a newline), with no lower-case
// letter or digit after it (so a hex run such as "...dc4bba" is not a hit).
const PATTERN = new RegExp(
  [
    `(?<![A-Za-z0-9])(?:${LETTERS.join('')}|${LETTERS[0]!.toLowerCase()}${LETTERS[1]!.toLowerCase()}|${LETTERS[0]}${LETTERS[1]!.toLowerCase()})${SEP}${DIGITS}(?![a-z0-9])`,
    `[a-z](?:${LETTERS.join('')}|${LETTERS[0]}${LETTERS[1]!.toLowerCase()})${SEP}${DIGITS}(?![a-z0-9])`,
    // The Roman spelling of the same code (docket N81): the letters, a
    // separator, then I and V, in upper, lower or title case.
    `(?<![A-Za-z0-9])(?:${LETTERS.join('')}|${LETTERS[0]!.toLowerCase()}${LETTERS[1]!.toLowerCase()}|${LETTERS[0]}${LETTERS[1]!.toLowerCase()})${SEP}(?:IV|iv|Iv)(?![A-Za-z0-9])`,
    // The code inside a percent-encoded address (a "%20" or "%2520" space
    // right before it), where a digit stands before the letters.
    `%(?:25)?20(?:${LETTERS.join('')}|${LETTERS[0]}${LETTERS[1]!.toLowerCase()})${SEP}${DIGITS}(?![a-z0-9])`,
  ].join('|'),
);

// One persisted label stays as stored: the delivery-request audit label kept in
// audit_logs (renaming it would split the audit history). Built from pieces.
const KEPT_AUDIT_LABEL = [LETTERS.join('').toLowerCase() + '4', 'delivery', 'request'].join('-');

// Every other tracked text file (docket N81): docs, plans, handoffs, scripts
// and database tests, all but the applied migrations and the lock file.
const NOT_SCANNED = /^(?:supabase\/migrations\/|pnpm-lock\.yaml$)/;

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

describe('no real warehouse code in source text', () => {
  it('reads files', () => {
    expect(trackedSourceFiles().length).toBeGreaterThan(500);
  });

  it('finds none in packages, apps/web/src or apps/mobile, tests and comments included', () => {
    const hits: string[] = [];
    for (const file of trackedSourceFiles()) {
      const lines = readFileSync(join(REPO_ROOT, file), 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (PATTERN.test(line.split(KEPT_AUDIT_LABEL).join(''))) hits.push(`${file}:${i + 1}`);
      });
    }
    expect(hits).toEqual([]);
  });
});

describe('no real warehouse code in the other tracked files (docket N81)', () => {
  it('finds none in docs, plans, handoffs, scripts and database tests', () => {
    const hits: string[] = [];
    for (const file of trackedOtherFiles()) {
      const raw = readFileSync(join(REPO_ROOT, file));
      if (raw.includes(0)) continue; // binary
      raw
        .toString('utf8')
        .split('\n')
        .forEach((line, i) => {
          if (PATTERN.test(line.split(KEPT_AUDIT_LABEL).join(''))) hits.push(`${file}:${i + 1}`);
        });
    }
    expect(hits).toEqual([]);
  });
});
