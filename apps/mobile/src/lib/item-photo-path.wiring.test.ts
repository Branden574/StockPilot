import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { itemPhotoPath, itemPhotoThumbPath } from '@stockpilot/core';
import { describe, expect, it } from 'vitest';

/**
 * GUARD (stage 6c-1a): the phone writes NOTHING to the item-images bucket and
 * no item_images row. Every item photo goes through the server.
 *
 * Until 6c-1a the three phone uploaders (new item, replace photo on the item
 * screen, scan capture) wrote the photo and a thumbnail they made into the
 * item-images bucket, and inserted (and, for Replace, deleted) item_images
 * rows themselves (B31, SP-078). Now each calls ONE helper,
 * lib/item-photo-upload.ts, which asks the server for a signed upload URL,
 * PUTs the photo there, and asks the server to finalize it: the server checks
 * the stored bytes with the website's own upload check, makes the thumbnail,
 * and writes (and for Replace, removes) the rows itself.
 *
 * This guard holds the CURRENT source to that rule, so no fourth uploader
 * (or a revert) brings a write of its own back:
 *   - each uploader calls uploadItemPhoto and nothing else for the upload;
 *   - no phone source writes to the bucket (upload, update, move, copy,
 *     remove, or a signed upload URL of its own), by its name or a constant;
 *   - no phone source inserts, updates, upserts or deletes an item_images row;
 *   - no phone source builds an item-images path itself;
 *   - the helper talks to the two server routes only.
 * And the paths the SERVER mints for the phone (a uuid name, one of four
 * extensions, and the `-thumb.webp` it derives) pass the database's own
 * parser, read from the migrations.
 *
 * It reads source text without comments (a comment that names the old calls
 * is not a call). Reading the bucket (signed read URLs for display,
 * image-cache.ts) and reading rows stay allowed.
 *
 * THE STRICT RULES (review of 6c-1a, S7) do not look for a write spelled one
 * way; they allow the two names only where they are READ:
 *   - the bucket's name may appear in code only in src/lib/image-cache.ts,
 *     and there only as `.from(BUCKET)` followed by a signed-URL read;
 *   - the table's name may appear only in the files that read it, each time
 *     as `.from('item_images').select(` or `idReadSelect(client, 'item_images'`;
 *   - neither name may be built from pieces;
 *   - every call of the generic upload helper names one of its two document
 *     buckets (and the helper itself refuses any other, at run time).
 * So a write through the generic helper, a bucket handle kept in a variable,
 * a bucket name held in a constant or built in code, and a table handle kept
 * in a variable all fail, whichever way they are spelled.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MOBILE = path.resolve(HERE, '../..');
const MIGRATIONS = path.resolve(MOBILE, '../../supabase/migrations');

const UPLOADERS = ['app/item/new.tsx', 'app/item/[id].tsx', 'app/(drawer)/(tabs)/scan.tsx'];
const HELPER = 'src/lib/item-photo-upload.ts';

function databasePhotoPathPattern(): { re: RegExp; maxLength: number } {
  let found: { re: RegExp; maxLength: number } | null = null;
  for (const file of readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    const sql = readFileSync(path.join(MIGRATIONS, file), 'utf8');
    const at = sql.search(/create or replace function public\.item_image_path_item_id\(/i);
    if (at < 0) continue;
    const body = sql.slice(at, sql.indexOf('$$;', at));
    const len = body.match(/length\(p_name\)\s*<=\s*(\d+)/);
    const expr = body.match(/p_name\s*~\s*\(([\s\S]*?)\)\s*\n\s*then/);
    if (!len || !expr) throw new Error(`cannot read item_image_path_item_id in ${file}`);
    const literals = [...(expr[1] ?? '').matchAll(/'((?:[^']|'')*)'/g)].map((m) =>
      (m[1] ?? '').replace(/''/g, "'"),
    );
    found = { re: new RegExp(literals.join('')), maxLength: Number(len[1]) };
  }
  if (!found) throw new Error('no migration defines public.item_image_path_item_id');
  return found;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === 'node_modules' || name === '__fixtures__') continue;
      out.push(...sourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

const PHONE_SOURCES = (): string[] => [
  ...sourceFiles(path.join(MOBILE, 'app')),
  ...sourceFiles(path.join(MOBILE, 'src')),
];

/** `src` without its comments (block, and line comments not inside a URL), so a
 *  commented-out call is never counted. */
function withoutComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

/** The constants `code` declares that hold the bucket's name. */
function bucketConstants(code: string): string[] {
  return [
    ...code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*['"`]item-images['"`]/g),
  ].map((m) => m[1]!);
}

/** The names `code` imports (`import { A, B as C } from '...'`: A and C). */
function importedNames(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from/g)) {
    for (const part of (m[1] ?? '').split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name) out.push(name);
    }
  }
  return out;
}

/**
 * The names a file gives the bucket: its literal, a constant it declares, and
 * a constant it imports that some phone module declares (the old helper
 * imported ITEM_IMAGES_BUCKET from the replace helper).
 */
function bucketNames(code: string, exported: ReadonlySet<string> = new Set()): string[] {
  return [
    `'item-images'`,
    `"item-images"`,
    '`item-images`',
    ...bucketConstants(code),
    ...importedNames(code).filter((n) => exported.has(n)),
  ];
}

/** Every constant any phone source declares holding the bucket's name. */
const BUCKET_CONSTANTS = (): ReadonlySet<string> =>
  new Set(PHONE_SOURCES().flatMap((f) => bucketConstants(withoutComments(readFileSync(f, 'utf8')))));

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Each write to the item-images bucket in `code` (by its literal or a constant holding it). */
function bucketWrites(code: string, exported: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = [];
  for (const name of bucketNames(code, exported)) {
    const re = new RegExp(
      `\\.from\\(\\s*${escape(name)}\\s*\\)\\s*\\.(upload|update|move|copy|remove|createSignedUploadUrl|uploadToSignedUrl)\\(`,
      'g',
    );
    for (const m of code.matchAll(re)) out.push(m[1]!);
  }
  return out;
}

/** Each write to the item_images table in `code`. */
function rowWrites(code: string): string[] {
  return [
    ...code.matchAll(/\.from\(\s*['"`]item_images['"`]\s*\)\s*\.(insert|update|upsert|delete)\(/g),
  ].map((m) => m[1]!);
}

// ── The strict rules (S7): the two names may appear only where they are read ──

/** The only phone files that name the bucket (to sign photos for display). */
const BUCKET_READ_FILES = ['src/lib/image-cache.ts'];
/** The only phone files that name the table (to read photo rows). */
const TABLE_READ_FILES = ['app/(drawer)/(tabs)/scan.tsx', 'app/item/[id].tsx', 'src/lib/id-reads.ts'];
/** The two buckets the generic upload helper may write to (storage-upload.ts DIRECT_UPLOAD_BUCKETS). */
const DIRECT_UPLOAD_BUCKETS = ['po-attachments', 'order-attachments'];

/** A name built from its pieces, instead of written out. */
const NAME_PIECES: RegExp[] = [
  /['"`]item[-_]['"`]/, // the first half on its own
  /['"`]item[-_]\$\{/, // a template that starts with it
  /['"`][-_]images['"`]/, // the second half on its own
  /\[\s*['"`]item['"`]\s*,\s*['"`]images['"`]\s*\]/, // both pieces, to be joined
  /['"`]item['"`]\s*\+\s*['"`][-_]/, // 'item' + '-...'
];

/** Every way `code` breaks the strict rules, for the phone file at `rel`. */
function strictViolations(rel: string, source: string): string[] {
  const code = withoutComments(source);
  const out: string[] = [];

  for (const re of NAME_PIECES) {
    if (re.test(code)) out.push(`builds a bucket or table name from pieces (${re.source})`);
  }

  // The bucket: named only where it is read.
  if (!BUCKET_READ_FILES.includes(rel)) {
    if (code.includes('item-images')) out.push('names the item-images bucket');
  } else {
    for (const m of code.matchAll(/\bBUCKET\b/g)) {
      const before = code.slice(0, m.index);
      const after = code.slice(m.index! + m[0].length);
      const declared = /\b(?:const|let|var)\s+$/.test(before);
      const signedRead =
        /\.from\(\s*$/.test(before) && /^\s*\)\s*\.createSignedUrls?\(/.test(after);
      if (!declared && !signedRead) out.push('uses the bucket handle for something other than a signed read');
    }
    for (const m of code.matchAll(/item-images/g)) {
      const before = code.slice(0, m.index);
      if (!/\bBUCKET\s*(?::[^=]+)?=\s*['"`]$/.test(before)) out.push('names the item-images bucket outside its constant');
    }
  }

  // The table: named only where it is read, and only as a select.
  for (const m of code.matchAll(/item_images/g)) {
    if (!TABLE_READ_FILES.includes(rel)) {
      out.push('names the item_images table');
      continue;
    }
    const before = code.slice(0, m.index);
    const after = code.slice(m.index! + m[0].length);
    const fromSelect = /\.from\(\s*['"`]$/.test(before) && /^['"`]\s*\)\s*\.select\(/.test(after);
    const readerHelper = /\bidReadSelect\(\s*\w+\s*,\s*['"`]$/.test(before) && /^['"`]\s*,/.test(after);
    if (!fromSelect && !readerHelper) out.push('names the item_images table other than as a select');
  }

  // The generic upload helper: only for its two document buckets.
  for (const m of code.matchAll(/(?<!function\s)\buploadFileToBucket\s*\(/g)) {
    const call = code.slice(m.index!, m.index! + 400);
    const bucket = call.match(/\bbucket\s*:\s*([^,\n}]+)/)?.[1]?.trim() ?? '';
    const literal = bucket.match(/^['"`]([^'"`]+)['"`]$/)?.[1];
    const constant = /^[A-Za-z_$][\w$]*$/.test(bucket)
      ? code.match(new RegExp(`\\b(?:const|let|var)\\s+${escape(bucket)}\\s*(?::[^=]+)?=\\s*['"\`]([^'"\`]+)['"\`]`))?.[1]
      : undefined;
    const named = literal ?? constant;
    if (!named || !DIRECT_UPLOAD_BUCKETS.includes(named)) {
      out.push('calls uploadFileToBucket with a bucket that is not one of its two document buckets');
    }
  }
  return out;
}

describe('the phone writes nothing to the item-images bucket or the item_images table (stage 6c-1a)', () => {
  it('the walk reads the phone source (a walk that reads nothing proves nothing)', () => {
    const files = PHONE_SOURCES().map((f) => path.relative(MOBILE, f));
    expect(files.length).toBeGreaterThan(100);
    for (const f of [...UPLOADERS, HELPER, 'src/lib/image-cache.ts']) expect(files).toContain(f);
  });

  it('the detectors can fail: they see each old write, by literal and by constant, and skip a comment', () => {
    const old = `
      const BUCKET = 'item-images';
      await supabase.storage.from(ITEM_IMAGES_BUCKET).upload(p, b);
      await supabase.storage.from('item-images').upload(p, b);
      await supabase.storage.from(BUCKET).remove([p]);
      await supabase.storage.from('item-images').createSignedUploadUrl(p);
      await supabase.from('item_images').insert({ storage_path: p });
      await supabase.from('item_images').delete().eq('id', i);
    `;
    expect(bucketWrites(withoutComments(old)).sort()).toEqual(
      ['createSignedUploadUrl', 'remove', 'upload'].sort(),
    );
    // The old helper's way: the constant imported from another phone module.
    const imported = `import { ITEM_IMAGES_BUCKET } from './item-photo-replace';\n${old}`;
    expect(bucketWrites(withoutComments(imported), new Set(['ITEM_IMAGES_BUCKET'])).sort()).toEqual(
      ['createSignedUploadUrl', 'remove', 'upload', 'upload'].sort(),
    );
    // Another bucket's constant of the same kind of name is not this bucket.
    expect(
      bucketWrites("const BUCKET = 'po-attachments';\nsupabase.storage.from(BUCKET).upload(p, b);", new Set(['BUCKET'])),
    ).toEqual([]);
    expect(rowWrites(old)).toEqual(['insert', 'delete']);
    expect(bucketWrites(withoutComments("// supabase.storage.from('item-images').upload(p, b);"))).toEqual([]);
    // A read is not a write.
    expect(bucketWrites("supabase.storage.from('item-images').createSignedUrl(p, 60)")).toEqual([]);
    expect(rowWrites("supabase.from('item_images').select('id')")).toEqual([]);
  });

  it('the strict rules hold for every phone source: the two names appear only where they are read', () => {
    const offenders = PHONE_SOURCES()
      .map((f) => {
        const rel = path.relative(MOBILE, f);
        return { file: rel, violations: strictViolations(rel, readFileSync(f, 'utf8')) };
      })
      .filter((o) => o.violations.length > 0);
    expect(offenders).toEqual([]);
  });

  it('the allowlists name files that exist and really read the names (a list that matches nothing proves nothing)', () => {
    const files = new Set(PHONE_SOURCES().map((f) => path.relative(MOBILE, f)));
    for (const f of [...BUCKET_READ_FILES, ...TABLE_READ_FILES]) expect(files).toContain(f);
    for (const f of BUCKET_READ_FILES) {
      expect(withoutComments(readFileSync(path.join(MOBILE, f), 'utf8'))).toContain('item-images');
    }
    for (const f of TABLE_READ_FILES) {
      expect(withoutComments(readFileSync(path.join(MOBILE, f), 'utf8'))).toContain('item_images');
    }
  });

  describe('the strict rules fail on each way round them', () => {
    const OTHER = 'src/lib/some-new-uploader.ts';

    it('the generic upload helper pointed at the bucket, by its name or by a constant', () => {
      const byName = `await uploadFileToBucket({ bucket: 'item-images', path: p, fileUri: u, contentType: 'image/jpeg' });`;
      const byConstant = `const PHOTOS = 'item-images';\nawait uploadFileToBucket({\n  bucket: PHOTOS,\n  path: p,\n});`;
      for (const code of [byName, byConstant]) {
        const v = strictViolations(OTHER, code);
        expect(v).toContain('names the item-images bucket');
        expect(v).toContain('calls uploadFileToBucket with a bucket that is not one of its two document buckets');
      }
      // A bucket the helper does not take is refused even when it is not this one.
      expect(
        strictViolations(OTHER, `await uploadFileToBucket({ bucket: 'support-attachments', path: p });`),
      ).toContain('calls uploadFileToBucket with a bucket that is not one of its two document buckets');
      // Its own two buckets pass, by name and by constant.
      expect(strictViolations(OTHER, `await uploadFileToBucket({ bucket: 'po-attachments', path: p });`)).toEqual([]);
      expect(
        strictViolations(OTHER, `const BUCKET = 'order-attachments';\nawait uploadFileToBucket({ bucket: BUCKET, path: p });`),
      ).toEqual([]);
      // A bucket the call does not name outright (a variable of unknown value) is refused too.
      expect(strictViolations(OTHER, `await uploadFileToBucket({ bucket: pick(), path: p });`)).toContain(
        'calls uploadFileToBucket with a bucket that is not one of its two document buckets',
      );
    });

    it('a bucket handle kept in a variable, in a new file and in the one file that may name the bucket', () => {
      expect(
        strictViolations(
          OTHER,
          `const handle = supabase.storage.from('item-images');\nawait handle.upload(p, bytes);`,
        ),
      ).toContain('names the item-images bucket');
      expect(
        strictViolations(
          'src/lib/image-cache.ts',
          `const BUCKET = 'item-images';\nconst handle = supabase.storage.from(BUCKET);\nawait handle.upload(p, bytes);`,
        ),
      ).toContain('uses the bucket handle for something other than a signed read');
      expect(
        strictViolations(
          'src/lib/image-cache.ts',
          `const BUCKET = 'item-images';\nawait supabase.storage.from(BUCKET).remove([p]);`,
        ),
      ).toContain('uses the bucket handle for something other than a signed read');
      // The real thing: signed reads, as image-cache.ts does them.
      expect(
        strictViolations(
          'src/lib/image-cache.ts',
          `const BUCKET = 'item-images';\nconst { data } = await supabase.storage\n  .from(BUCKET)\n  .createSignedUrl(path, 60);\nawait supabase.storage.from(BUCKET).createSignedUrls(paths, 60);`,
        ),
      ).toEqual([]);
    });

    it('a bucket or table name built in code', () => {
      for (const code of [
        `const b = ['item', 'images'].join('-');`,
        `const b = 'item-' + 'images';`,
        'const b = `item-${suffix}`;',
        `const t = 'item_' + kind;`,
        `const t = prefix + '_images';`,
      ]) {
        expect(strictViolations(OTHER, code).join()).toMatch(/builds a bucket or table name from pieces/);
      }
    });

    it('a table handle kept in a variable, or a write after it', () => {
      const handle = `const t = supabase.from('item_images');\nawait t.insert({ storage_path: p });`;
      expect(strictViolations(OTHER, handle)).toContain('names the item_images table');
      // Even in a file that may read the table: the name must be followed by a select.
      for (const rel of TABLE_READ_FILES) {
        expect(strictViolations(rel, handle)).toContain('names the item_images table other than as a select');
        expect(strictViolations(rel, `await supabase.from('item_images').delete().eq('id', i);`)).toContain(
          'names the item_images table other than as a select',
        );
        expect(strictViolations(rel, `const T = 'item_images';`)).toContain(
          'names the item_images table other than as a select',
        );
      }
      // The reads the three files do pass.
      expect(
        strictViolations(
          'app/item/[id].tsx',
          `const { data } = await supabase\n  .from('item_images')\n  .select('storage_path');`,
        ),
      ).toEqual([]);
      expect(
        strictViolations('src/lib/id-reads.ts', `idReadSelect(client, 'item_images', 'item_id, storage_path')`),
      ).toEqual([]);
    });

    it('a comment that names them is not a use', () => {
      expect(strictViolations(OTHER, `// the item-images bucket and the item_images table\nconst a = 1;`)).toEqual([]);
    });
  });

  it('no phone source writes to the item-images bucket', () => {
    const exported = BUCKET_CONSTANTS();
    const offenders = PHONE_SOURCES()
      .map((f) => ({
        file: path.relative(MOBILE, f),
        writes: bucketWrites(withoutComments(readFileSync(f, 'utf8')), exported),
      }))
      .filter((o) => o.writes.length > 0);
    expect(offenders).toEqual([]);
  });

  it('no phone source inserts, updates, upserts or deletes an item_images row', () => {
    const offenders = PHONE_SOURCES()
      .map((f) => ({ file: path.relative(MOBILE, f), writes: rowWrites(withoutComments(readFileSync(f, 'utf8'))) }))
      .filter((o) => o.writes.length > 0);
    expect(offenders).toEqual([]);
  });

  it.each(UPLOADERS)('%s uploads through uploadItemPhoto, and never on its own', (file) => {
    const code = withoutComments(readFileSync(path.join(MOBILE, file), 'utf8'));
    expect(code).toMatch(/import \{[^}]*\buploadItemPhoto\b[^}]*\} from '@\/lib\/item-photo-upload';/);
    expect(code).toMatch(/await uploadItemPhoto\(\{/);
    // No storage client of its own for photos.
    expect(code).not.toMatch(/\.storage\s*\.from\(/);
  });

  it('the helper talks to the two server routes only: no Supabase client, no direct storage call', () => {
    const code = withoutComments(readFileSync(path.join(MOBILE, HELPER), 'utf8'));
    expect(code).toContain('/images/upload-url');
    expect(code).toMatch(/`\/api\/v1\/items\/\$\{encodeURIComponent\(itemId\)\}\/images`/);
    expect(code).not.toMatch(/from '\.\/supabase'|from '@\/lib\/supabase'|SupabaseClient/);
    expect(code).not.toMatch(/\.storage\b/);
    // The phone makes no thumbnail: the server does.
    expect(code).not.toMatch(/thumbUploadUrl|manipulateAsync|itemPhotoThumbPath/);
  });

  it('no phone source builds an item-images path itself (the server names every object)', () => {
    const offenders = PHONE_SOURCES()
      .filter((f) => {
        const src = withoutComments(readFileSync(f, 'utf8'));
        return (
          /\$\{[^}]+\}\/items\/\$\{[^}]+\}\/\$\{/.test(src) ||
          /\$\{[^}]+\}\/\$\{[^}]+\}\/cover\./.test(src) ||
          /\bitemPhotoPath\(|\bitemPhotoThumbPath\(|\brandomPhotoFileBase\(/.test(src)
        );
      })
      .map((f) => path.relative(MOBILE, f));
    expect(offenders).toEqual([]);
  });

  it('the paths the server mints for the phone, and the thumbnail it derives, pass the database parser', () => {
    const db = databasePhotoPathPattern();
    for (let i = 0; i < 200; i += 1) {
      const org = crypto.randomUUID();
      const item = crypto.randomUUID();
      const name = crypto.randomUUID();
      for (const ext of ['jpg', 'jpeg', 'png', 'webp']) {
        const p = itemPhotoPath(org, item, `${name}.${ext}`);
        expect(p.length <= db.maxLength && db.re.test(p)).toBe(true);
      }
      const t = itemPhotoThumbPath(org, item, name);
      expect(t.endsWith('-thumb.webp')).toBe(true);
      expect(t.length <= db.maxLength && db.re.test(t)).toBe(true);
    }
  });
});
