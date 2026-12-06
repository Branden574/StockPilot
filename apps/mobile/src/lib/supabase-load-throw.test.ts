import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * B152 (4 in the item, 3 in the brief): supabase.ts throws at module load
 * when its two build values are missing, while the error boundary's scope note
 * said "supabase.ts is made fail-soft separately". It is not, and it is kept
 * that way on purpose: the throw happens before React draws anything, and an
 * error before the first root view render is what makes expo-updates fall
 * back to the last update that worked (expo-updates ios ErrorRecovery.swift).
 * A fail-soft client would launch a phone update built without its values
 * into an app that cannot sign anyone in, with nothing to roll it back. The
 * note now says so.
 */

const MOBILE_ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => readFileSync(path.join(MOBILE_ROOT, rel), 'utf8');
const squeeze = (s: string) => s.replace(/\s+/g, ' ');

describe('the Supabase client throws at load without its build values', () => {
  it('supabase.ts throws at module load when either value is missing', () => {
    const code = squeeze(read('src/lib/supabase.ts'));
    expect(code).toContain(
      'const url = process.env.EXPO_PUBLIC_SUPABASE_URL; const anon = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY; if (!url || !anon) { throw new Error(',
    );
  });

  it("the error boundary's note says what happens, not that it is fail-soft", () => {
    const note = squeeze(read('src/components/error-boundary.tsx'));
    expect(note).not.toMatch(/made fail-soft/);
    expect(note).toContain('supabase.ts throws at load on purpose');
    expect(note).toContain('expo-updates');
  });
});
