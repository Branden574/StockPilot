// Re-pinned by feat/private-realtime-channels-web: the sent topics are read from the topic literals of lib/realtime/broadcast.ts.
// Re-pinned by phone/private-session-channels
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

/** Topics the server still sends for earlier app versions; no current client joins them. */
const KEPT_FOR_EARLIER_APP_VERSIONS: string[] = ['perms:*'];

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
  // Sends now live only in lib/realtime/broadcast.ts (the guard in
  // broadcast.private-channels.guard.test.ts pins that), so the sent topics are
  // the topic template literals found there.
  const sent = new Set<string>();
  const broadcastSource = readFileSync(path.join(WEB_SRC, 'lib', 'realtime', 'broadcast.ts'), 'utf8');
  for (const m of broadcastSource.matchAll(/`((?:user|perms):\$\{[^}]*\}(?::\w+)?)`/g)) {
    sent.add(normalize(m[1]!));
  }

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

  it.each([...sent].filter((topic) => !KEPT_FOR_EARLIER_APP_VERSIONS.includes(topic)))(
    '%s is joined by a client',
    (topic) => {
      expect(joined.has(topic)).toBe(true);
    },
  );

  // The topics the server still sends for earlier app versions; no current client joins them.
  it('lists exactly the one topic kept for earlier app versions', () => {
    expect(KEPT_FOR_EARLIER_APP_VERSIONS).toEqual(['perms:*']);
  });

  it.each(KEPT_FOR_EARLIER_APP_VERSIONS)(
    '%s is still sent by the server (remove it from KEPT_FOR_EARLIER_APP_VERSIONS when the server stops sending it)',
    (topic) => {
      expect(sent.has(topic)).toBe(true);
    },
  );

  it.each(KEPT_FOR_EARLIER_APP_VERSIONS)(
    '%s is joined by no current client (a topic a client joins does not belong in KEPT_FOR_EARLIER_APP_VERSIONS)',
    (topic) => {
      expect(joined.has(topic)).toBe(false);
    },
  );
});
