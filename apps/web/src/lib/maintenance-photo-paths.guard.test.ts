import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * PHOTO PATHS ARE CHECKED AGAINST THE REQUEST'S OWN FOLDER.
 *
 * Every module that reads a maintenance photo row's stored path goes through
 * maintenancePhotoFolder (lib/maintenance-photo-paths.ts) before the path is
 * signed, served or deleted, so all of them agree on which rows are photos of
 * a request. This guard reads the source and pins three lists:
 *   - the modules that mention the attachments table together with one of its
 *     two path columns, however the read is written;
 *   - the modules that name the bucket, in any quotes;
 *   - every storage call on the bucket in the attachments service and in the
 *     photo route, with the method it sits in.
 * A new entry in any of them has to be added here on purpose.
 */

const SRC = join(__dirname, '..');

interface Module {
  file: string;
  source: string;
}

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

const sources: Module[] = modules(SRC).map((file) => ({
  file: relative(SRC, file).split('\\').join('/'),
  source: readFileSync(file, 'utf8'),
}));

const SERVICE = 'server/services/maintenance-attachments.ts';
const SHARE_LINKS = 'server/services/maintenance-share-links.ts';
const PHOTO_ROUTE = 'app/m/[token]/photo/[n]/route.ts';
const TYPE_LISTS = 'lib/image-signature.ts';

/** Modules that mention the attachments table and one of its path columns. */
function storedPathReaders(all: Module[]): Module[] {
  return all.filter(
    (m) =>
      /\bmaintenance_request_attachments\b/.test(m.source) &&
      /\b(?:storage_path|thumbnail_path)\b/.test(m.source),
  );
}

/** Modules that name the bucket as a string, in any quotes. */
function bucketNamers(all: Module[]): string[] {
  return all
    .filter((m) => /['"`]maintenance-photos['"`]/.test(m.source))
    .map((m) => m.file)
    .sort();
}

interface StorageCall {
  /** The class method the call sits in. */
  method: string;
  /** What the call's bucket argument is, as written. */
  bucket: string;
  /** The storage method called on the bucket, or null when it is kept in a variable. */
  call: string | null;
  /** Whether the method runs the folder check before this call. */
  afterFolderCheck: boolean;
}

/** Every `storage.from(...)` in a module, in source order. */
function storageCalls(source: string): StorageCall[] {
  const methods = [...source.matchAll(/^ {2}(?:(?:private|static|public) )*(?:async )?(\w+)\(/gm)];
  return [...source.matchAll(/\bstorage\s*\.from\(\s*([^)]*?)\s*\)(?:\s*\.(\w+)\()?/g)].map((c) => {
    const at = c.index ?? 0;
    const owner = methods.filter((m) => (m.index ?? 0) < at).pop();
    const body = source.slice(owner?.index ?? 0, at);
    return {
      method: owner?.[1] ?? '(module)',
      bucket: c[1] ?? '',
      call: c[2] ?? null,
      afterFolderCheck: body.includes('maintenancePhotoFolder('),
    };
  });
}

const READERS = [SERVICE, SHARE_LINKS];
const NAMERS = [PHOTO_ROUTE, TYPE_LISTS, SERVICE].sort();
const SERVICE_CALLS: StorageCall[] = [
  // The two upload addresses: paths built on the server from the caller's ids.
  { method: 'createUploadUrl', bucket: 'BUCKET', call: 'createSignedUploadUrl', afterFolderCheck: false },
  { method: 'createUploadUrl', bucket: 'BUCKET', call: 'createSignedUploadUrl', afterFolderCheck: false },
  // finalize keeps the bucket in a variable; its path is checked by validateFinalizePath.
  { method: 'finalize', bucket: 'BUCKET', call: null, afterFolderCheck: false },
  // The two methods that act on a stored path.
  { method: 'remove', bucket: 'BUCKET', call: 'remove', afterFolderCheck: true },
  { method: 'viewPhotos', bucket: 'BUCKET', call: 'createSignedUrls', afterFolderCheck: true },
];

function sourceOf(all: Module[], file: string): string {
  const found = all.find((m) => m.file === file);
  if (!found) throw new Error(`missing module ${file}`);
  return found.source;
}

/** The sources with one module added or replaced, in memory only. */
function withModule(file: string, source: string): Module[] {
  return [...sources.filter((m) => m.file !== file), { file, source }];
}

describe('maintenance photo paths', () => {
  it('every module that reads a stored photo path uses the shared folder check', () => {
    const readers = storedPathReaders(sources);
    expect(readers.map((m) => m.file).sort()).toEqual(READERS);
    for (const reader of readers) {
      expect(reader.source, reader.file).toContain('maintenancePhotoFolder(');
    }
  });

  it('only these modules name the photo bucket', () => {
    expect(bucketNamers(sources)).toEqual(NAMERS);
    // The type list names the bucket as a key and makes no storage call.
    expect(storageCalls(sourceOf(sources, TYPE_LISTS))).toEqual([]);
  });

  it('the photo route serves only a path the share-link resolver returned', () => {
    const route = sourceOf(sources, PHOTO_ROUTE);
    expect(storageCalls(route).map((c) => `${c.bucket}.${c.call}`)).toEqual(['BUCKET.download']);
    const calls = route.match(/\.from\(BUCKET\)\.\w+\([^)]*\)/g) ?? [];
    expect(calls).toEqual(['.from(BUCKET).download(photo.storagePath)']);
    expect(route).toContain('resolveMaintenanceSharePhoto(');
  });

  it('in the attachments service, every storage call on the bucket is listed with its method', () => {
    const service = sourceOf(sources, SERVICE);
    expect(storageCalls(service)).toEqual(SERVICE_CALLS);
    // Every mention of the bucket constant as a call argument is one of those.
    expect(service.match(/\(\s*BUCKET\s*\)/g) ?? []).toHaveLength(SERVICE_CALLS.length);
    expect(service).not.toMatch(/att\.storage_path as string|r\.storage_path as string/);
  });
});

/**
 * The lists above notice a change however it is written. Each case adds or
 * replaces one module in memory (nothing is written to disk) and expects the
 * list it belongs to to come out different.
 */
describe('maintenance photo paths: the lists follow the source', () => {
  it.each([
    [
      'a read of every column',
      `const { data } = await db.from('maintenance_request_attachments').select('*');\n` +
        `export const paths = (data ?? []).map((row) => row.storage_path);\n`,
    ],
    [
      'a read written in double quotes',
      `const { data } = await db.from("maintenance_request_attachments").select("id, storage_path");\n`,
    ],
    [
      'a read written in a template string',
      'const { data } = await db.from(`maintenance_request_attachments`).select(`id, thumbnail_path`);\n',
    ],
    [
      'a read through the parent table',
      `const { data } = await db\n  .from('maintenance_requests')\n` +
        `  .select('id, maintenance_request_attachments(storage_path)');\n`,
    ],
  ])('a new module with %s is one of the readers', (_label, source) => {
    const readers = storedPathReaders(withModule('server/services/example-reader.ts', source));
    expect(readers.map((m) => m.file).sort()).not.toEqual(READERS);
    expect(readers.map((m) => m.file)).toContain('server/services/example-reader.ts');
  });

  it.each([
    ['inline in single quotes', `export const open = (db) => db.storage.from('maintenance-photos');\n`],
    ['in double quotes', `const NAME = "maintenance-photos";\n`],
    ['in a template string', 'const NAME = `maintenance-photos`;\n'],
    ['as a key', `export const SIZES = { 'maintenance-photos': 10 };\n`],
  ])('a new module that names the bucket %s is one of the namers', (_label, source) => {
    const named = bucketNamers(withModule('server/services/example-bucket.ts', source));
    expect(named).not.toEqual(NAMERS);
    expect(named).toContain('server/services/example-bucket.ts');
  });

  it('a module that only mentions the bucket in a comment is not a namer', () => {
    const named = bucketNamers(
      withModule('server/services/example-comment.ts', '// 10 MB for maintenance-photos\nexport {};\n'),
    );
    expect(named).toEqual(NAMERS);
  });

  const service = sourceOf(sources, SERVICE);
  const removeAt = service.indexOf('  async remove(');
  const insertAboveRemove = (method: string) =>
    withModule(SERVICE, `${service.slice(0, removeAt)}${method}\n${service.slice(removeAt)}`);

  it.each([
    [
      'above remove()',
      insertAboveRemove(
        `  async example(row: { storage_path: string }) {\n` +
          `    return createAdminClient().storage.from(BUCKET).createSignedUrl(row.storage_path, 60);\n  }\n`,
      ),
    ],
    [
      'above remove(), split over lines',
      insertAboveRemove(
        `  private async example(row: { storage_path: string }) {\n` +
          `    return createAdminClient()\n      .storage.from(BUCKET)\n      .download(row.storage_path);\n  }\n`,
      ),
    ],
    [
      'above remove(), after a folder check of its own',
      insertAboveRemove(
        `  async example(requestId: string, row: { storage_path: string }) {\n` +
          `    const own = maintenancePhotoFolder(this.ctx.organizationId, requestId).photo(row.storage_path);\n` +
          `    return createAdminClient().storage.from(BUCKET).download(own ?? '');\n  }\n`,
      ),
    ],
    [
      'at the end of the file',
      withModule(
        SERVICE,
        `${service}\nexport function example(admin: AdminClient, path: string) {\n` +
          `  return admin.storage.from(BUCKET).download(path);\n}\n`,
      ),
    ],
    [
      'with the bucket named inline',
      insertAboveRemove(
        `  async example(path: string) {\n` +
          `    return createAdminClient().storage.from('maintenance-photos').download(path);\n  }\n`,
      ),
    ],
  ])('a new storage call in the service %s changes the list', (_label, mutated) => {
    expect(removeAt).toBeGreaterThan(-1);
    expect(storageCalls(sourceOf(mutated, SERVICE))).not.toEqual(SERVICE_CALLS);
  });

  it('remove() without the folder check before its storage call changes the list', () => {
    const mutated = service.replace(
      /(\n {2}async remove\([\s\S]*?)maintenancePhotoFolder\(/,
      '$1otherCheck(',
    );
    expect(mutated).not.toBe(service);
    expect(storageCalls(mutated)).not.toEqual(SERVICE_CALLS);
  });

  it('a second storage call in the photo route changes its list', () => {
    const route = sourceOf(sources, PHOTO_ROUTE);
    const mutated = `${route}\nexport const example = (admin, path) => admin.storage.from(BUCKET).download(path);\n`;
    expect(storageCalls(mutated).map((c) => `${c.bucket}.${c.call}`)).not.toEqual(['BUCKET.download']);
  });
});
