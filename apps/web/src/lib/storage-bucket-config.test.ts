import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { SNIFFER_GATED_BUCKET_MIME_ALLOWLISTS } from './image-signature';

// The local and CI stack reads supabase/config.toml; production gets its
// buckets from migrations only (0046 mime lists, 0047 sizes). These checks
// keep the local buckets the same as production so lab walks and stack tests
// behave the way production does.
const REPO_ROOT = join(__dirname, '..', '..', '..', '..');
const config = readFileSync(join(REPO_ROOT, 'supabase', 'config.toml'), 'utf8');

const bucketKey = (bucket: string, key: string): string | null => {
  const re = new RegExp(`^buckets\\.${bucket}\\.${key}\\s*=\\s*(.+?)\\s*$`, 'm');
  return config.match(re)?.[1] ?? null;
};

const mimes = (bucket: string): string[] => {
  const raw = bucketKey(bucket, 'allowed_mime_types');
  return raw ? [...raw.matchAll(/"([^"]+)"/g)].map((m) => m[1]!) : [];
};

describe('local storage buckets match production', () => {
  it('org-logos allows the same formats as the sniffer allowlist', () => {
    expect([...mimes('org-logos')].sort()).toEqual(
      [...SNIFFER_GATED_BUCKET_MIME_ALLOWLISTS['org-logos']].sort(),
    );
  });

  it('item-images allows the same formats as the sniffer allowlist', () => {
    expect([...mimes('item-images')].sort()).toEqual(
      [...SNIFFER_GATED_BUCKET_MIME_ALLOWLISTS['item-images']].sort(),
    );
  });

  it('org-logos is capped at 5 MiB, as migration 0047 sets in production', () => {
    expect(bucketKey('org-logos', 'file_size_limit')).toBe('"5MiB"');
  });

  it('item-images is capped at 10 MiB, as migration 0047 sets in production', () => {
    expect(bucketKey('item-images', 'file_size_limit')).toBe('"10MiB"');
  });
});
