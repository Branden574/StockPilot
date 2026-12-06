// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Who writes an organization's authenticator rule. The console's Restore
 * (readAuthenticatorRule) sets aside exactly ONE database audit row for the
 * platform's own raise, recognised as made by the service role with no actor.
 * That is only safe while the console's Require is the single place that
 * writes the rule with the service client; the organization's own save goes
 * through the member's client. A new writer of `mfa_policy` must be added
 * here on purpose, after thinking about that rule.
 */

const SRC = join(__dirname, '..', '..', '..');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/u.test(entry.name) && !/\.(test|spec)\.[a-z]+$/u.test(entry.name))
      out.push(full);
  }
  return out;
}

describe('writers of organizations.mfa_policy', () => {
  it('are the organization-facing save and the console tools only', () => {
    const writers = walk(SRC)
      .filter((f) => /\.update\(\s*\{[^}]*\bmfa_policy\b/u.test(readFileSync(f, 'utf8')))
      .map((f) => relative(SRC, f).split(sep).join('/'))
      .sort();
    expect(writers).toEqual([
      'server/actions/mfa.ts',
      'server/services/platform/organization-tools.ts',
    ]);
  });

  it('the console is the only one of them that uses the service client', () => {
    const mfa = readFileSync(join(SRC, 'server/actions/mfa.ts'), 'utf8');
    expect(mfa).not.toMatch(/createAdminClient/u);
  });
});
