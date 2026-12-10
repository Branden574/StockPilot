import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { releaseRegistrySchema } from '@stockpilot/core';
import { registryFingerprint, visibleReleases } from './logic';
import { RELEASES } from './registry';

/**
 * Added by n77-n86-phone-signout (2026-12-10): the phone release `phone-sign-out-ends-this-phone-only-2026-12` is a DRAFT until the
 * phone update that carries N77 (and after the web deploy of the same change). A draft never leaves the server. When it is
 * published: status 'published', publishedAt the whole minute after the update, the placeholder to the same minute, and the
 * tests below that say "draft" edited, not loosened.
 */
const ID = 'phone-sign-out-ends-this-phone-only-2026-12';
const release = () => RELEASES.find((r) => r.id === ID)!;
const mobile = (path: string) =>
  readFileSync(resolve(__dirname, `../../../../mobile/${path}`), 'utf8');

// Re-pinned by n97-n98-print-and-notice (2026-12-10): the draft release notice-print-and-label-sheet-pages-2026-12 is now RELEASES[1], so every literal RELEASES index and slice from 1 up is one higher, and the draft lists take its id.
describe('the phone Sign out release (N77): a draft', () => {
  it('is one draft directly below the N85 web draft, with one entry and no link, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[6]?.id).toBe('notification-switches-stop-in-app-and-push-2026-12');
    expect(RELEASES[7]?.id).toBe(ID);
    expect(release().status).toBe('draft');
    expect(release().revision).toBe(1);
    expect(release().entries).toHaveLength(1);
    expect(release().entries[0]!.link).toBeUndefined();
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
  });

  it('never leaves the server: no viewer sees it and the fingerprint ignores it', () => {
    const viewer = { role: 'owner' as const, permissions: [], enabledModules: [] };
    expect(visibleReleases(RELEASES, viewer).map((r) => r.id)).not.toContain(ID);
    const without = RELEASES.filter((r) => r.id !== ID);
    expect(registryFingerprint(RELEASES)).toBe(registryFingerprint(without));
  });

  it('its sentences rest on the phone code: Sign out asks for scope local, only an account deletion for global', () => {
    const text = JSON.stringify(release());
    expect(text).toContain('ends the session on this phone only');
    expect(text).toContain('Deleting your account still ends every session');
    const auth = mobile('src/lib/auth-context.tsx').replace(/\s+/g, ' ');
    expect(auth).toContain("scope: afterAccountDeleted ? 'global' : 'local',");
    expect(mobile('src/lib/auth-notes.ts')).toContain("body: { scope: 'local' }");
  });
});
