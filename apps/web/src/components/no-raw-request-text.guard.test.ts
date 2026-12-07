import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A SCREEN NEVER SHOWS AN ERROR'S OWN WORDS FOR A REQUEST OR A DEVICE THAT
 * FAILED (B107, C21 part 2).
 *
 * `e instanceof Error ? e.message : '...'` in a client module puts whatever
 * was thrown on screen: the browser's "Failed to fetch" or "Load failed",
 * Next's "Server Action ... was not found on the server", a camera's
 * "Permission denied". The converted screens say a fixed sentence instead
 * (lib/request-failure-copy.ts).
 *
 * This guard reads every 'use client' module under src and counts that shape.
 * A module not listed below must have none. A listed module may have exactly
 * the number written beside it, with the reason: either the text is the app's
 * own words, thrown on purpose, or the module is still to be converted. Lower
 * a number (or remove the line) in the commit that converts a site; never
 * raise one without a reason a reader can check.
 */

const SRC = join(__dirname, '..');

const RAW_MESSAGE = /instanceof\s+Error\s*\?\s*\w+\.message/g;

const ALLOWED: Readonly<Record<string, { count: number; why: string }>> = {
  'components/settings/email-routing-panel.tsx': {
    count: 1,
    why: "The app's own recipient check (brandDeliveryRecipients, brandMaintenanceRecipients), shown on purpose.",
  },
  'components/maintenance/maintenance-photos-panel.tsx': {
    count: 3,
    why: "The upload and the two remove endpoints throw only the app's own words (humanizeUploadError, PhotoRefusedError).",
  },
  'components/inventory/export-builder/export-builder-dialog.tsx': {
    count: 1,
    why: "Reached only after isNoAnswer: an answered export keeps the export's own words (download-export.ts errorFromResponse).",
  },
  'components/procedures/video-uploader.tsx': {
    count: 1,
    why: 'Still to convert (the video uploader change of draft #433 is not on main).',
  },
  'components/ai/chat-panel.tsx': { count: 4, why: 'Still to convert (C21 part 2).' },
  'components/books/bulk-isbn-import.tsx': { count: 2, why: 'Still to convert (C21 part 2).' },
  'components/inventory/item-form.tsx': { count: 2, why: 'Still to convert (C21 part 2).' },
};

function clientModules(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === 'node_modules' || name === '__classic__' || name === '__fixtures__') continue;
      clientModules(full, out);
    } else if (/\.tsx?$/.test(name) && !/\.(test|guard\.test)\.tsx?$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

/** True when the module's first statement is the 'use client' directive. */
export function isClientModule(source: string): boolean {
  const code = source.replace(/^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/, '');
  return /^['"]use client['"]/.test(code);
}

function found(): Map<string, number> {
  const counts = new Map<string, number>();
  for (const file of clientModules(SRC)) {
    const source = readFileSync(file, 'utf8');
    if (!isClientModule(source)) continue;
    const n = source.match(RAW_MESSAGE)?.length ?? 0;
    if (n > 0) counts.set(relative(SRC, file).split('\\').join('/'), n);
  }
  return counts;
}

describe("no client module shows an error's own words for a failed request", () => {
  const counts = found();

  it('reads the client modules', () => {
    expect(isClientModule("'use client';\nimport x from 'y';")).toBe(true);
    expect(isClientModule("// a note\n/* another */\n\"use client\";\n")).toBe(true);
    expect(isClientModule("import x from 'y';\n'use client';")).toBe(false);
    expect('e instanceof Error ? e.message : fallback'.match(RAW_MESSAGE)).toHaveLength(1);
    expect('err instanceof Error\n  ? err.message\n  : fallback'.match(RAW_MESSAGE)).toHaveLength(1);
  });

  it('no unlisted client module has the shape', () => {
    const unlisted = [...counts.keys()].filter((file) => !(file in ALLOWED)).sort();
    expect(unlisted).toEqual([]);
  });

  it('each listed module has exactly its written number', () => {
    const actual = Object.fromEntries(
      Object.keys(ALLOWED).map((file) => [file, counts.get(file) ?? 0]),
    );
    const written = Object.fromEntries(
      Object.entries(ALLOWED).map(([file, entry]) => [file, entry.count]),
    );
    expect(actual).toEqual(written);
  });

  it('the camera scanner and the converted screens have none (B107)', () => {
    for (const file of [
      'components/inventory/isbn-scanner.tsx',
      'components/inventory/barcode-display.tsx',
      'components/books/backfill-covers-button.tsx',
      'components/po-imports/po-scan-form.tsx',
      'components/procedures/procedure-form.tsx',
      'components/reports/lot-trace-search.tsx',
      'components/settings/sage50-import-wizard.tsx',
    ]) {
      expect(readFileSync(join(SRC, file), 'utf8').match(RAW_MESSAGE), file).toBeNull();
    }
  });
});
