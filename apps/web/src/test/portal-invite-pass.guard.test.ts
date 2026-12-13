import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Guard (docket S84): the pass a pressed portal invitation leaves is written
 * by /auth/confirm, read only by the portal's resolver, and asked for only by
 * the portal page. The portal's actions never ask for it, so an action can
 * never store an acceptance, and no other file reads the cookie.
 */

const SRC = path.resolve(__dirname, '..');

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.|\.guard\./.test(name)) out.push(full);
  }
  return out;
}

const FILES = sources(SRC).map((f) => [path.relative(SRC, f), readFileSync(f, 'utf8')] as const);
const naming = (needle: string) => FILES.filter(([, s]) => s.includes(needle)).map(([f]) => f).sort();

describe('the portal invite pass', () => {
  it('its cookie is named only by the pass module, the confirm route that sets it and the resolver that reads it', () => {
    expect(naming('PORTAL_INVITE_PASS_COOKIE')).toEqual([
      'app/auth/confirm/route.ts',
      'lib/auth/portal-invite-pass.ts',
      'server/services/portal.ts',
    ]);
  });

  it('only the portal page asks the resolver to read it', () => {
    expect(naming('readInvitePass')).toEqual(['app/portal/page.tsx', 'server/services/portal.ts']);
  });

  it('the portal actions call the resolver with nothing', () => {
    const actions = FILES.find(([f]) => f === 'server/actions/portal.ts')![1];
    const calls = [...actions.matchAll(/resolvePortalContext\(([^)]*)\)/g)].map((m) => m[1]);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((a) => a === '')).toBe(true);
  });

  it('the confirm route never stores an acceptance: it does not touch customer_users', () => {
    const route = FILES.find(([f]) => f === 'app/auth/confirm/route.ts')![1];
    expect(route).not.toContain('customer_users');
    expect(route).not.toContain('accepted_at');
  });
});
