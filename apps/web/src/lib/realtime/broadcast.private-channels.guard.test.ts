import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * The per-person channels (`user:<id>:sessions`, `user:<id>:perms`) are private.
 *
 * Sending: only lib/realtime/broadcast.ts builds one of these topics (or the
 * organization channel kept for earlier app versions) on the server, so every
 * send uses its private copy with the service role key. A new server module
 * that spells such a topic fails here.
 *
 * Listening: a web client that joins one of them passes
 * `{ config: { private: true } }`; a join without it would listen on a channel
 * anyone can join.
 */

const SRC = path.resolve(__dirname, '..', '..');
const BROADCAST = path.join('lib', 'realtime', 'broadcast.ts');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules') return [];
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return files(full);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}

const isClientModule = (source: string) => /^\s*(?:\/\/.*\n|\/\*[\s\S]*?\*\/\s*)*\s*['"]use client['"]/.test(source);

/** Code without comments, so prose that names a topic is not code. */
function code(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ''))
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const SERVER_TOPIC = /`(?:user:\$\{[^}]*\}:(?:sessions|perms)|perms:\$\{[^}]*\})`|['"](?:user:[^'"]*:(?:sessions|perms)|perms:[^'"]*)['"]/;

/** Server modules (not the sender, not browser modules) that spell a per-person or organization permission topic. */
export function senderViolations(sources: Array<[string, string]>): string[] {
  return sources
    .filter(([file, source]) => !file.endsWith(BROADCAST) && !isClientModule(source))
    .filter(([, source]) => SERVER_TOPIC.test(code(source)))
    .map(([file]) => file);
}

/** Browser joins of a per-person channel that do not ask for a private channel. */
export function listenerViolations(sources: Array<[string, string]>): string[] {
  const out: string[] = [];
  for (const [file, source] of sources) {
    const body = code(source);
    const joins = [...body.matchAll(/\.channel\(\s*`user:\$\{[^}]*\}:(?:sessions|perms)`\s*([^)]*)\)/g)];
    for (const m of joins) {
      if (!/^\s*,\s*\{\s*config:\s*\{\s*private:\s*true\s*\}\s*\}\s*$/.test(m[1]!)) out.push(file);
    }
  }
  return out;
}

const sources = files(SRC).map((f) => [path.relative(SRC, f), readFileSync(f, 'utf8')] as [string, string]);

describe('the per-person channels are private', () => {
  it('only lib/realtime/broadcast.ts sends on them', () => {
    expect(senderViolations(sources)).toEqual([]);
  });

  it('every browser join of one asks for a private channel', () => {
    expect(listenerViolations(sources)).toEqual([]);
  });

  it('the two listeners exist and are what the guard looks at', () => {
    const joined = sources
      .filter(([, s]) => /\.channel\(\s*`user:\$\{[^}]*\}:(?:sessions|perms)`/.test(code(s)))
      .map(([f]) => f)
      .sort();
    expect(joined).toEqual([
      path.join('components', 'realtime', 'permissions-realtime.tsx'),
      path.join('components', 'realtime', 'session-revocation-listener.tsx'),
    ]);
  });

  it('control: it finds a sender, a public join and a join with the option off, and passes the allowed shapes', () => {
    const planted: Array<[string, string]> = [
      ['server/a.ts', 'await post(`user:${id}:sessions`, "revoked");'],
      ['server/b.ts', "const t = `perms:${org}`;"],
      ['server/c.ts', "// user:${id}:sessions is private\nconst x = 1;"],
      ['components/d.tsx', "'use client';\nsupabase.channel(`user:${id}:sessions`);"],
      ['components/e.tsx', "'use client';\nsupabase.channel(`user:${id}:perms`, { config: { private: false } });"],
      ['components/f.tsx', "'use client';\nsupabase.channel(`user:${id}:perms`, { config: { private: true } });"],
      ['lib/realtime/broadcast.ts', 'const t = `user:${id}:sessions`;'],
    ];
    expect(senderViolations(planted)).toEqual(['server/a.ts', 'server/b.ts']);
    expect(listenerViolations(planted)).toEqual(['components/d.tsx', 'components/e.tsx']);
  });
});
