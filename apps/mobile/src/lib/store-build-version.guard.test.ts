import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import config, { STORE_VERSION, resolveAppVersion } from '../../app.config';

/**
 * GUARD: a store binary always carries the store version.
 *
 * app.config.ts resolves `version` to an older runtime while
 * OTA_LEGACY_RUNTIME is set, so `pnpm release:ota` can publish the same
 * JavaScript for the phones still on the 1.4.0 binary. In a store build that
 * would produce a 1.5.0 binary that calls itself 1.4.0 and is served 1.4.0
 * updates. app.config.ts refuses the name under EAS_BUILD; this pins that no
 * build profile, and no build script, ever sets it, and that the config the
 * tests import (no OTA_LEGACY_RUNTIME in the environment) is the store
 * version.
 */

const MOBILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

interface Profile {
  extends?: string;
  env?: Record<string, string>;
}
const eas = JSON.parse(readFileSync(path.join(MOBILE, 'eas.json'), 'utf8')) as {
  build: Record<string, Profile>;
};

describe('store builds carry the store version', () => {
  it('the test environment does not set OTA_LEGACY_RUNTIME, so the imported config is the store build', () => {
    expect(process.env.OTA_LEGACY_RUNTIME).toBeUndefined();
    expect(config.version).toBe(STORE_VERSION);
    expect(config.version).toBe('1.5.0');
  });

  it.each(Object.keys(eas.build))('eas.json build profile %s does not set OTA_LEGACY_RUNTIME', (name) => {
    // Its own env and every profile it extends.
    const seen = new Set<string>();
    for (let profile: string | undefined = name; profile; profile = eas.build[profile]?.extends) {
      expect(seen.has(profile), `extends loop at ${profile}`).toBe(false);
      seen.add(profile);
      expect(Object.keys(eas.build[profile]?.env ?? {})).not.toContain('OTA_LEGACY_RUNTIME');
    }
  });

  it('eas.json does not mention the name anywhere', () => {
    expect(readFileSync(path.join(MOBILE, 'eas.json'), 'utf8')).not.toContain('OTA_LEGACY_RUNTIME');
  });

  it('no package.json script sets it; only release-ota.sh does, for the legacy publish', () => {
    const pkg = JSON.parse(readFileSync(path.join(MOBILE, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    for (const [name, command] of Object.entries(pkg.scripts)) {
      expect(command, name).not.toContain('OTA_LEGACY_RUNTIME');
    }
    expect(pkg.scripts['release:ota']).toBe('bash scripts/release-ota.sh');
    const script = readFileSync(path.join(MOBILE, 'scripts', 'release-ota.sh'), 'utf8');
    const sets = script.split('\n').filter((l) => /OTA_LEGACY_RUNTIME="\$/.test(l));
    expect(sets.length).toBeGreaterThan(0);
    for (const line of sets) expect(line).toMatch(/OTA_LEGACY_RUNTIME="\$(LEGACY_RUNTIME|legacy)" pnpm /);
  });

  it('the legacy runtime release-ota.sh publishes for has a native record and is older than the store version', () => {
    const script = readFileSync(path.join(MOBILE, 'scripts', 'release-ota.sh'), 'utf8');
    const legacy = /^readonly LEGACY_RUNTIME="([^"]*)"$/m.exec(script)?.[1];
    expect(legacy).toBe('1.4.0');
    expect(existsSync(path.join(MOBILE, 'scripts', 'ota-legacy', `runtime-${legacy}.json`))).toBe(true);
    // resolveAppVersion throws for a runtime that is not older.
    expect(resolveAppVersion({ OTA_LEGACY_RUNTIME: legacy })).toBe(legacy);
  });

  it('the production store build embeds Liquid Glass opt-in (owner 2026-12-06), and the 1.5.0 build is production', () => {
    expect(eas.build.production?.env?.EXPO_PUBLIC_LIQUID_GLASS).toBe('opt-in');
    const pkg = JSON.parse(readFileSync(path.join(MOBILE, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts['release:ios']).toContain('--profile production');
  });
});
