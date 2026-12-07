import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * PHOTO PATHS ARE CHECKED AGAINST THE REQUEST'S OWN FOLDER.
 *
 * Every module that reads a maintenance photo row's stored path goes through
 * maintenancePhotoFolder (lib/maintenance-photo-paths.ts) before the path is
 * signed, served or deleted, so all of them agree on which rows are photos of
 * a request. This guard reads the source: a new reader of the stored path, or
 * a new module that names the bucket, has to be added here on purpose.
 */

const SRC = join(__dirname, '..');

function modules(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === 'node_modules' || name.startsWith('__')) continue;
      modules(full, out);
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

const sources = modules(SRC).map((file) => ({
  file: relative(SRC, file).split('\\').join('/'),
  source: readFileSync(file, 'utf8'),
}));

/** A select on the attachments table that reads a stored path. */
const READS_STORED_PATH =
  /from\('maintenance_request_attachments'\)\s*\.select\(\s*'[^']*\b(?:storage_path|thumbnail_path)\b/;

describe('maintenance photo paths', () => {
  it('every module that reads a stored photo path uses the shared folder check', () => {
    const readers = sources.filter((m) => READS_STORED_PATH.test(m.source));
    expect(readers.map((m) => m.file).sort()).toEqual([
      'server/services/maintenance-attachments.ts',
      'server/services/maintenance-share-links.ts',
    ]);
    for (const reader of readers) {
      expect(reader.source, reader.file).toContain('maintenancePhotoFolder(');
    }
  });

  it('only these modules make a storage call on the photo bucket', () => {
    const named = sources
      .filter((m) => /=\s*'maintenance-photos'/.test(m.source))
      .map((m) => m.file)
      .sort();
    expect(named).toEqual([
      'app/m/[token]/photo/[n]/route.ts',
      'server/services/maintenance-attachments.ts',
    ]);
  });

  it('the photo route serves only a path the share-link resolver returned', () => {
    const route = sources.find((m) => m.file === 'app/m/[token]/photo/[n]/route.ts')!.source;
    const calls = route.match(/\.from\(BUCKET\)\.\w+\([^)]*\)/g) ?? [];
    expect(calls).toEqual(['.from(BUCKET).download(photo.storagePath)']);
    expect(route).toContain('resolveMaintenanceSharePhoto(');
  });

  it('in the attachments service, a stored path reaches storage only after the folder check', () => {
    const service = sources.find((m) => m.file === 'server/services/maintenance-attachments.ts')!.source;
    const start = service.indexOf('  async remove(');
    expect(start).toBeGreaterThan(-1);
    // remove() and viewPhotos(), the two methods that act on a stored path.
    const tail = service.slice(start);
    const storageCalls = [...tail.matchAll(/\.from\(BUCKET\)\s*\.(\w+)\(/g)];
    expect(storageCalls.map((c) => c[1])).toEqual(['remove', 'createSignedUrls']);
    for (const call of storageCalls) {
      const before = tail.slice(0, call.index);
      expect(before.lastIndexOf('maintenancePhotoFolder(')).toBeGreaterThan(-1);
    }
    expect(tail).not.toMatch(/att\.storage_path as string|r\.storage_path as string/);
  });
});
