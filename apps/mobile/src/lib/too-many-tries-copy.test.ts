/**
 * The one sentence the phone says when the server refuses a request for too
 * many tries (owner decision 2026-12-08). It lives in one constant, and no
 * phone source file says the old words ("Too many requests") to a person.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { TOO_MANY_TRIES_COPY } from './too-many-tries-copy';

const MOBILE_ROOT = path.resolve(__dirname, '../..');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '__fixtures__') continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

describe('too many tries', () => {
  it('says the approved sentence, character for character', () => {
    expect(TOO_MANY_TRIES_COPY).toBe('Too many tries. Wait a moment and try again.');
  });

  it('is the sentence every site that says it uses', () => {
    const sites = [
      'src/components/add-order-items.ts',
      'src/components/edit-order-line.ts',
      'src/lib/book-order-totals-api.ts',
      'src/lib/customer-status.ts',
      'src/lib/exception-evidence.ts',
      'src/lib/exceptions-api.ts',
      'src/lib/order-hold.ts',
      'src/lib/order-needed-by.ts',
      'src/lib/returns-api.ts',
      'src/lib/schedule-create.ts',
      'src/lib/serials-api.ts',
      'src/lib/verification-api.ts',
    ];
    for (const site of sites) {
      expect(readFileSync(path.join(MOBILE_ROOT, site), 'utf8'), site).toMatch(
        /import \{ TOO_MANY_TRIES_COPY \} from '[./]+\/(lib\/)?too-many-tries-copy';/,
      );
    }
  });

  it('no phone source file says "Too many requests" to a person', () => {
    const offenders = [
      ...sourceFiles(path.join(MOBILE_ROOT, 'src')),
      ...sourceFiles(path.join(MOBILE_ROOT, 'app')),
    ].filter((f) => /Too many requests/.test(readFileSync(f, 'utf8')));
    expect(offenders.map((f) => path.relative(MOBILE_ROOT, f))).toEqual([]);
  });
});
