import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * After Clear offline cache, the screen says when the fresh copy is still owed
 * (B158 j). The signal: the wipe deletes the pull's `last_synced_at` mark and a
 * pull writes it only together with the rows it downloaded (sync.ts), so after
 * the forced pull the mark is still missing exactly when no fresh copy landed.
 */
const src = readFileSync(path.resolve(__dirname, '../../app/(drawer)/settings.tsx'), 'utf8');
const at = src.indexOf('title="Offline cache"');
const block = src.slice(at, at + 4000);

describe('Settings > Offline cache > Clear, after the pull', () => {
  it('reads the pull mark after clearing, before saying anything was downloaded', () => {
    const call = block.indexOf('clearOfflineCache(');
    const mark = block.indexOf("getMeta('last_synced_at')");
    const downloaded = block.indexOf("'A fresh copy was downloaded from the server.");
    expect(call).toBeGreaterThan(-1);
    expect(mark).toBeGreaterThan(call);
    expect(downloaded).toBeGreaterThan(mark);
  });

  it('says the approved words when no fresh copy landed', () => {
    expect(block).toContain("'Cleared, not yet refreshed'");
    expect(block).toContain(
      "'The saved copy was cleared, but a fresh one could not be downloaded. It will download when the phone is back online. Unsynced changes were kept.'",
    );
  });

  it('keeps the existing success words for a pull that landed', () => {
    expect(block).toContain(
      "Alert.alert('Cleared', 'A fresh copy was downloaded from the server. Unsynced changes were kept.')",
    );
  });
});
