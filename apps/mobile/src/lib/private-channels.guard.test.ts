import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The phone's per-person session and permission channels are private. These
 * checks read the source: every join of a `user:<id>:sessions` or
 * `user:<id>:perms` topic passes `config.private: true`, the earlier
 * organization-wide permission topic is not joined at all, and a join is made
 * only after the token is on the socket and reports a failure once.
 */

const root = join(__dirname, '..', '..');
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}
const sources = [...walk(join(root, 'src')), ...walk(join(root, 'app'))];
const read = (f: string) => readFileSync(f, 'utf8');
const rel = (f: string) => f.slice(root.length + 1);

describe('private per-person channels', () => {
  it('no source joins the organization-wide permission topic', () => {
    const hits = sources.filter((f) => /`perms:\$\{|['"]perms:/.test(read(f)));
    expect(hits.map(rel)).toEqual([]);
  });

  it('every join of a per-person topic is private, with the token placed first', () => {
    const joiners = sources.filter((f) => /\.channel\(\s*`user:\$\{[^}]+\}:(sessions|perms)`/.test(read(f)));
    expect(joiners.map(rel).sort()).toEqual([
      'src/lib/use-permissions-realtime.ts',
      'src/lib/use-session-revocation.ts',
    ]);
    for (const f of joiners) {
      const text = read(f);
      const join = text.match(/\.channel\(\s*`user:\$\{[^}]+\}:(?:sessions|perms)`([^)]*\)?[^)]*)\)/s);
      expect(join, rel(f)).not.toBeNull();
      expect(join![1], rel(f)).toMatch(/config:\s*\{\s*private:\s*true\s*\}/);
      expect(text.indexOf('startRealtimeAuthSync()'), rel(f)).toBeGreaterThan(-1);
      expect(text.indexOf('startRealtimeAuthSync()'), rel(f)).toBeLessThan(text.indexOf('.channel('));
      expect(text, rel(f)).toMatch(/noteJoinStatus\(/);
    }
  });

  it('the other realtime channel (notifications) is a postgres_changes channel, not a broadcast one', () => {
    const f = sources.find((s) => rel(s) === 'app/(drawer)/notifications.tsx')!;
    const text = read(f);
    expect(text).toMatch(/postgres_changes/);
    expect(text).not.toMatch(/'broadcast'/);
  });

  it('these two files are the only ones that listen for broadcasts', () => {
    const hits = sources.filter((f) => /\.on\(\s*'broadcast'/.test(read(f)));
    expect(hits.map(rel).sort()).toEqual([
      'src/lib/use-permissions-realtime.ts',
      'src/lib/use-session-revocation.ts',
    ]);
  });
});
