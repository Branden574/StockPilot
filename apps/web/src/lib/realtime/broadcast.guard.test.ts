import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * No code sends a Realtime message on a channel that nothing in the
 * repository subscribes to. Every topic passed to broadcastToChannel() in the
 * web server code must be one a client of the web app or the phone app joins
 * with `.channel(...)`. A topic is compared with each `${...}` part replaced
 * by `*`.
 */

const WEB_SRC = path.resolve(__dirname, '..', '..');
const MOBILE = path.resolve(WEB_SRC, '..', '..', 'mobile');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name === '.expo' || name === 'ios' || name === 'android') return [];
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return files(full);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}

const normalize = (topic: string) => topic.replace(/\$\{[^}]*\}/g, '*');

/** The first argument of each `<callee>(` call that is a string or template literal. */
export function topicsOf(source: string, callee: RegExp): string[] {
  const re = new RegExp(`${callee.source}\\(\\s*([\`'"])([^\`'"]*)\\1`, 'g');
  return [...source.matchAll(re)].map((m) => normalize(m[2]!));
}

describe('topicsOf', () => {
  it('reads template and plain topics', () => {
    expect(topicsOf("x.channel(`user:${id}:sessions`); y.channel('a:b')", /\.channel/)).toEqual([
      'user:*:sessions',
      'a:b',
    ]);
  });
});

describe('every channel the web server sends on is joined by a client', () => {
  const sent = new Set<string>();
  for (const f of files(WEB_SRC)) {
    if (f.endsWith(path.join('lib', 'realtime', 'broadcast.ts'))) continue;
    for (const t of topicsOf(readFileSync(f, 'utf8'), /\bbroadcastToChannel/)) sent.add(t);
  }
  const broadcastSource = readFileSync(path.join(WEB_SRC, 'lib', 'realtime', 'broadcast.ts'), 'utf8');
  for (const t of topicsOf(broadcastSource, /\bbroadcastToChannel/)) sent.add(t);

  const joined = new Set<string>();
  for (const dir of [WEB_SRC, path.join(MOBILE, 'src'), path.join(MOBILE, 'app')]) {
    for (const f of files(dir)) {
      for (const t of topicsOf(readFileSync(f, 'utf8'), /\.channel/)) joined.add(t);
    }
  }

  it('finds the sends and the joins it reasons about', () => {
    expect(sent.size).toBeGreaterThan(0);
    expect(joined.size).toBeGreaterThan(0);
  });

  it.each([...sent])('%s is joined by a client', (topic) => {
    expect(joined.has(topic)).toBe(true);
  });
});
