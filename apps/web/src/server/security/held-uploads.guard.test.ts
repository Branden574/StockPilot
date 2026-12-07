// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Security invariant (part 6, stage 6b): HELD FILES HAVE TWO DOORS, AND NONE
 * OF THEM OPENS A FILE.
 *
 * WHAT THIS GUARD IS: A TRIPWIRE, NOT A PROOF. It reads the source under
 * apps/web/src and fails when a change adds a caller or a way out that it
 * recognises. It reads text and names, not what runs; a reviewer still reads
 * every change to these modules and to this guard.
 *
 * WHAT IT HOLDS:
 *   1. CALLERS. Each function of migration 0483 is named (in a string literal
 *      of code, or a concatenation or template whose parts are all written
 *      out; comments aside) in exactly one module: the record of a hold in
 *      the upload check (server/security/upload-checks.ts), every other one
 *      in the held files' module (server/services/platform/held-uploads.ts:
 *      the console's reads and presses, and the retention job's step). A
 *      held_upload_* name this guard does not know is a new door and fails.
 *      Anywhere under src, an .rpc( whose function is not one plain literal,
 *      and could be one of them, fails.
 *   2. THE BUCKET. Its name (the literal 'held-uploads', or core's
 *      HELD_UPLOADS_BUCKET) is named in the upload check only: every read,
 *      write, delete and listing of a held copy is that module's. Inside it
 *      (review S2), the name is used only by heldBucket() itself and in an
 *      equality test of a database answer (never the literal), and every
 *      heldBucket(...) is at once the receiver of .upload, .remove,
 *      .download or .list, or handed to removeObjects(: never kept in a
 *      variable, never handed to anything that could sign a link. Anywhere
 *      under src, no shared fetch helper (fetchObjectWindow, fetchObjectWhole,
 *      fetchObjectPrefix, each of which signs a link to read) and no link
 *      mint is handed the held bucket or its name.
 *   3. NO WAY OUT. The modules of held files never mint a signed or public
 *      link (createSignedUrl, createSignedUrls, getPublicUrl,
 *      createSignedUploadUrl), never copy or move an object, and every
 *      .upload( in the upload check is written with `upsert: false` (never
 *      overwriting). The console's client panel and its section render no
 *      link, picture, frame, player or download of anything (no <a>, <img>,
 *      <iframe>, <video>, <object>, <embed>, href, download, window.open,
 *      URL.createObjectURL).
 * The self-tests at the bottom plant each kind of breach, and each must be
 * found, so this cannot pass by reading nothing.
 */

const WEB_SRC = path.resolve(__dirname, '../..');
const rel = (file: string) => path.relative(WEB_SRC, file).split(path.sep).join('/');

const UPLOAD_CHECK = 'server/security/upload-checks.ts';
const HELD_MODULE = 'server/services/platform/held-uploads.ts';
const HELD_ACTIONS = 'server/actions/platform/held-uploads.ts';
const HELD_PANEL = 'components/platform/held-uploads-panel.tsx';
const HELD_SECTION = 'components/platform/platform-held-uploads-section.tsx';

/** Where each of 0483's functions may be named. */
const CALLERS: Record<string, string[]> = {
  held_upload_record: [UPLOAD_CHECK],
  held_upload_list: [HELD_MODULE],
  held_upload_counts: [HELD_MODULE],
  held_upload_history: [HELD_MODULE],
  held_upload_claim: [HELD_MODULE],
  held_upload_mark_released: [HELD_MODULE],
  held_upload_mark_removed: [HELD_MODULE],
  held_upload_abandon: [HELD_MODULE],
  held_upload_purge_claim: [HELD_MODULE],
  held_upload_purge_confirm: [HELD_MODULE],
  held_upload_unheld: [HELD_MODULE],
};

/** The modules of held files: none mints a link, copies or moves. */
const HELD_MODULES = [UPLOAD_CHECK, HELD_MODULE, HELD_ACTIONS, HELD_PANEL, HELD_SECTION];
/** The console's rendered half: nothing in it can show or hand over a file. */
const RENDERED = [HELD_PANEL, HELD_SECTION];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

const parse = (name: string, text: string) =>
  ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

/** The parts of a name built by + or a template (null: a part not written out). */
function partsOf(e: ts.Expression): Array<string | null> {
  if (ts.isStringLiteralLike(e) || ts.isNumericLiteral(e)) return [e.text];
  if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) {
    return partsOf(e.expression);
  }
  if (ts.isSatisfiesExpression(e)) return partsOf(e.expression);
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return [...partsOf(e.left), ...partsOf(e.right)];
  }
  if (ts.isTemplateExpression(e)) {
    return [
      e.head.text,
      ...e.templateSpans.flatMap((span) => [...partsOf(span.expression), span.literal.text]),
    ];
  }
  return [null];
}

const joinedText = (e: ts.Expression): string | null => {
  const parts = partsOf(e);
  return parts.every((p) => p !== null) ? parts.join('') : null;
};

/** Every string a file's code writes out: literals, template parts, and whole concatenations. */
function stringsOf(name: string, text: string): string[] {
  const strings: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      strings.push(node.text);
    } else if (ts.isTemplateExpression(node)) {
      strings.push(node.head.text, ...node.templateSpans.map((s) => s.literal.text));
    }
    if (
      (ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
        !(
          ts.isBinaryExpression(node.parent) &&
          node.parent.operatorToken.kind === ts.SyntaxKind.PlusToken
        )) ||
      ts.isTemplateExpression(node)
    ) {
      const joined = joinedText(node as ts.Expression);
      if (joined !== null) strings.push(joined);
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(name, text));
  return strings;
}

/** Which files name each of 0483's functions (and any held_upload_* name this guard does not know). */
function callersOf(files: Array<{ name: string; text: string }>): Record<string, string[]> {
  const found: Record<string, string[]> = Object.fromEntries(
    Object.keys(CALLERS).map((fn) => [fn, [] as string[]]),
  );
  for (const { name, text } of files) {
    if (!text.includes('held_') && !text.includes('_upload')) continue;
    for (const literal of stringsOf(name, text)) {
      for (const m of literal.matchAll(/\bheld_upload_[a-z_]+\b/g)) {
        const list = (found[m[0]] ??= []);
        if (!list.includes(name)) list.push(name);
      }
    }
  }
  for (const fn of Object.keys(found)) found[fn]!.sort();
  return found;
}

const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Anywhere: an .rpc( whose function is not one plain literal, and could be one of 0483's. */
function builtRpcNames(files: Array<{ name: string; text: string }>): string[] {
  const problems: string[] = [];
  for (const { name, text } of files) {
    if (!text.includes('rpc')) continue;
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const c = node.expression;
        const isRpc =
          (ts.isPropertyAccessExpression(c) && c.name.text === 'rpc') ||
          (ts.isElementAccessExpression(c) &&
            ts.isStringLiteralLike(c.argumentExpression) &&
            c.argumentExpression.text === 'rpc');
        if (isRpc) {
          const arg = node.arguments[0];
          const plain =
            arg !== undefined &&
            (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg));
          if (!plain) {
            const parts = arg === undefined ? [null] : partsOf(arg);
            const re = new RegExp(
              `^${parts.map((p) => (p === null ? '.*' : escapeRe(p))).join('')}$`,
            );
            if ([...Object.keys(CALLERS), 'held_upload_something_new'].some((fn) => re.test(fn))) {
              problems.push(
                `${name}: .rpc( with a name built from parts, which could be one of 0483's`,
              );
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(parse(name, text));
  }
  return problems;
}

/** Files that name the held bucket: the literal, or core's constant. */
function bucketNamers(files: Array<{ name: string; text: string }>): string[] {
  const out: string[] = [];
  for (const { name, text } of files) {
    if (
      !text.includes('held-uploads') &&
      !text.includes('HELD_UPLOADS_BUCKET') &&
      !text.includes('held-')
    )
      continue;
    let names = stringsOf(name, text).some((s) => s === 'held-uploads');
    const visit = (node: ts.Node) => {
      if (ts.isIdentifier(node) && node.text === 'HELD_UPLOADS_BUCKET') names = true;
      ts.forEachChild(node, visit);
    };
    visit(parse(name, text));
    if (names) out.push(name);
  }
  return out.sort();
}

const LINK_MINTS = new Set([
  'createSignedUrl',
  'createSignedUrls',
  'getPublicUrl',
  'createSignedUploadUrl',
]);

/** In one module: links minted, objects copied or moved, and writes not plainly `upsert: false`. */
function wayOutProblems(name: string, text: string): string[] {
  const problems: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAccessExpression(node) && LINK_MINTS.has(node.name.text)) {
      problems.push(`${name}: ${node.name.text} (a link to an object)`);
    }
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
      if (LINK_MINTS.has(node.argumentExpression.text)) {
        problems.push(`${name}: ${node.argumentExpression.text} (a link to an object)`);
      }
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      if ((method === 'copy' || method === 'move') && node.arguments.length >= 2) {
        problems.push(`${name}: .${method}( (a copy of an object)`);
      }
      if (method === 'upload') {
        const options = node.arguments[2];
        const plainNoUpsert =
          options !== undefined &&
          ts.isObjectLiteralExpression(options) &&
          options.properties.some(
            (p) =>
              ts.isPropertyAssignment(p) &&
              ts.isIdentifier(p.name) &&
              p.name.text === 'upsert' &&
              p.initializer.kind === ts.SyntaxKind.FalseKeyword,
          ) &&
          !options.properties.some((p) => ts.isSpreadAssignment(p));
        if (!plainNoUpsert) problems.push(`${name}: .upload( without a plain upsert: false`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(name, text));
  return problems;
}

const SHOWS_A_FILE_TAGS = new Set([
  'a',
  'img',
  'iframe',
  'video',
  'audio',
  'object',
  'embed',
  'source',
  'picture',
]);
const SHOWS_A_FILE_ATTRS = new Set(['href', 'download', 'src', 'srcSet']);

/** In a rendered module: anything that could show, link or hand over a file. */
function showsAFile(name: string, text: string): string[] {
  const problems: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText();
      if (SHOWS_A_FILE_TAGS.has(tag)) problems.push(`${name}: <${tag}>`);
      if (tag === 'Link' || tag.endsWith('.Link')) problems.push(`${name}: <${tag}> (a link)`);
      for (const attr of node.attributes.properties) {
        if (ts.isJsxAttribute(attr) && SHOWS_A_FILE_ATTRS.has(attr.name.getText())) {
          problems.push(`${name}: ${attr.name.getText()}=`);
        }
      }
    }
    if (ts.isPropertyAccessExpression(node)) {
      const whole = node.getText();
      if (/(^|\.)open$/.test(whole) && /\bwindow\b/.test(whole))
        problems.push(`${name}: window.open`);
      if (node.name.text === 'createObjectURL') problems.push(`${name}: URL.createObjectURL`);
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(name, text));
  return problems;
}

/** What may be done with heldBucket(...) at once: these methods on it, or removeObjects( of it. */
const HELD_BUCKET_METHODS = new Set(['upload', 'remove', 'download', 'list']);
const isNamed = (e: ts.Node, id: string) => ts.isIdentifier(e) && e.text === id;

/** In the upload check: every use of heldBucket( and of HELD_UPLOADS_BUCKET is one it may make (S2). */
function heldBucketUses(name: string, text: string): string[] {
  const problems: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && isNamed(node.expression, 'heldBucket')) {
      const up = node.parent;
      const asReceiver =
        ts.isPropertyAccessExpression(up) &&
        up.expression === node &&
        HELD_BUCKET_METHODS.has(up.name.text) &&
        ts.isCallExpression(up.parent) &&
        up.parent.expression === up;
      const toRemoveObjects =
        ts.isCallExpression(up) &&
        isNamed(up.expression, 'removeObjects') &&
        up.arguments.some((a) => a === node);
      if (!asReceiver && !toRemoveObjects) {
        problems.push(
          `${name}: heldBucket( used other than at once by .upload/.remove/.download/.list or removeObjects(`,
        );
      }
    }
    if (isNamed(node, 'HELD_UPLOADS_BUCKET')) {
      const up = node.parent;
      const imported = ts.isImportSpecifier(up);
      const compared =
        ts.isBinaryExpression(up) &&
        (up.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
          up.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken);
      let inHeldBucket = false;
      for (let at: ts.Node | undefined = up; at; at = at.parent) {
        if (ts.isFunctionDeclaration(at) && at.name?.text === 'heldBucket') inHeldBucket = true;
      }
      const opened =
        inHeldBucket &&
        ts.isCallExpression(up) &&
        ts.isPropertyAccessExpression(up.expression) &&
        up.expression.name.text === 'from' &&
        up.arguments.length === 1;
      if (!imported && !compared && !opened) {
        problems.push(
          `${name}: HELD_UPLOADS_BUCKET used other than in heldBucket() or an equality test`,
        );
      }
    }
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      node.text === 'held-uploads'
    ) {
      problems.push(
        `${name}: the held bucket's name written out (only core's constant, in heldBucket())`,
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(name, text));
  return problems;
}

/** The calls that sign a link to read an object, or mint one. */
const SIGNS_A_LINK = new Set([
  'fetchObjectWindow',
  'fetchObjectWhole',
  'fetchObjectPrefix',
  ...LINK_MINTS,
]);

/** Anywhere: a fetch helper or a link mint handed the held bucket, heldBucket(...) or the bucket's name (S2). */
function heldBucketToALink(files: Array<{ name: string; text: string }>): string[] {
  const problems: string[] = [];
  for (const { name, text } of files) {
    if (![...SIGNS_A_LINK].some((fn) => text.includes(fn))) continue;
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const c = node.expression;
        const fn = ts.isIdentifier(c)
          ? c.text
          : ts.isPropertyAccessExpression(c)
            ? c.name.text
            : null;
        if (fn !== null && SIGNS_A_LINK.has(fn)) {
          const touched = [
            ...node.arguments,
            ...(ts.isPropertyAccessExpression(c) ? [c.expression] : []),
          ];
          const namesHeld = (n: ts.Node): boolean =>
            (ts.isCallExpression(n) && isNamed(n.expression, 'heldBucket')) ||
            isNamed(n, 'HELD_UPLOADS_BUCKET') ||
            ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) &&
              n.text === 'held-uploads') ||
            (ts.forEachChild(n, (child) => (namesHeld(child) ? true : undefined)) ?? false);
          if (touched.some(namesHeld)) problems.push(`${name}: ${fn}( handed the held bucket`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(parse(name, text));
  }
  return problems;
}

const readSrc = (file: string) => readFileSync(path.join(WEB_SRC, file), 'utf8');
const allFiles = () =>
  sourceFiles(WEB_SRC).map((file) => ({ name: rel(file), text: readFileSync(file, 'utf8') }));

describe('held files have two doors (part 6, stage 6b)', () => {
  it("each of 0483's functions is named in its one module only, and no other held_upload_* name exists", () => {
    expect(callersOf(allFiles())).toEqual(CALLERS);
  });

  it("anywhere under src, no .rpc( builds a name that could be one of 0483's functions", () => {
    expect(builtRpcNames(allFiles())).toEqual([]);
  });

  it('the held bucket is named by the upload check only', () => {
    expect(bucketNamers(allFiles())).toEqual([UPLOAD_CHECK]);
  });

  it('inside the upload check, the held bucket is opened only by heldBucket() and used only at once (S2)', () => {
    expect(heldBucketUses(UPLOAD_CHECK, readSrc(UPLOAD_CHECK))).toEqual([]);
  });

  it('anywhere under src, no fetch helper or link mint is handed the held bucket (S2)', () => {
    expect(heldBucketToALink(allFiles())).toEqual([]);
  });

  it.each(HELD_MODULES)(
    '%s mints no link, copies or moves nothing, and never writes with an overwrite',
    (file) => {
      expect(wayOutProblems(file, readSrc(file))).toEqual([]);
    },
  );

  it('the upload check writes exactly two objects: the held copy and a put-back, both upsert false', () => {
    const text = readSrc(UPLOAD_CHECK);
    expect(text.match(/\.upload\(/g)).toHaveLength(2);
    expect(text.match(/upsert: false/g)?.length).toBeGreaterThanOrEqual(2);
    expect(text).not.toMatch(/upsert: true/);
  });

  it.each(RENDERED)('%s renders no link, picture, frame, player or download', (file) => {
    expect(showsAFile(file, readSrc(file))).toEqual([]);
  });
});

describe('the guard reads what it says it reads', () => {
  it('a caller in another module is found, a new held_upload_* name is found, a name in a comment is not', () => {
    const found = callersOf([
      { name: 'server/x.ts', text: "admin.rpc('held_upload_claim', {});" },
      { name: 'server/y.ts', text: "// held_upload_purge_claim is the job's\nconst a = 1;" },
      { name: 'server/z.ts', text: "const fn = 'held_upload_' + 'record';" },
      { name: 'server/w.ts', text: 'rpc(`held_upload_download`)' },
    ]);
    expect(found.held_upload_claim).toEqual(['server/x.ts']);
    expect(found.held_upload_purge_claim).toEqual([]);
    expect(found.held_upload_record).toEqual(['server/z.ts']);
    expect(found.held_upload_download).toEqual(['server/w.ts']);
  });

  it('the two modules as they are name exactly their functions', () => {
    const found = callersOf([
      { name: UPLOAD_CHECK, text: readSrc(UPLOAD_CHECK) },
      { name: HELD_MODULE, text: readSrc(HELD_MODULE) },
    ]);
    expect(found).toEqual(CALLERS);
  });

  it('an .rpc( built from parts that could be a held function is found; a plain literal and an unrelated build are not', () => {
    const planted = [
      { name: 'server/a.ts', text: "await admin.rpc('held_upload_' + step, {});" },
      { name: 'server/b.ts', text: 'await admin.rpc(fn, {});' },
      { name: 'server/c.ts', text: "await admin['rpc'](`held_${what}`);" },
      { name: 'server/d.ts', text: "await admin.rpc('held_upload_list', {});" },
      { name: 'server/e.ts', text: "await admin.rpc('inventory_' + kind, {});" },
    ];
    expect(builtRpcNames(planted).map((p) => p.slice(0, p.indexOf(':')))).toEqual([
      'server/a.ts',
      'server/b.ts',
      'server/c.ts',
    ]);
  });

  it("the bucket's name is found as a literal, a build or core's constant; a longer name and an import path are not", () => {
    expect(
      bucketNamers([
        { name: 'server/a.ts', text: "admin.storage.from('held-uploads');" },
        { name: 'server/b.ts', text: "const b = 'held-' + 'uploads';" },
        { name: 'server/c.ts', text: "import { HELD_UPLOADS_BUCKET } from '@stockpilot/core';" },
        { name: 'server/d.ts', text: "const slot = 'platform-held-uploads';" },
        {
          name: 'server/e.ts',
          text: "import { x } from '@/server/services/platform/held-uploads';",
        },
      ]),
    ).toEqual(['server/a.ts', 'server/b.ts', 'server/c.ts']);
  });

  it('a held bucket kept, handed to a fetch helper, signed or written out is found; the allowed shapes are not (S2)', () => {
    const allowed = [
      "import { HELD_UPLOADS_BUCKET } from '@stockpilot/core';",
      'function heldBucket(admin: A) {',
      '  return admin.storage.from(HELD_UPLOADS_BUCKET);',
      '}',
      "await heldBucket(admin).upload(k, b, { contentType: 'x', upsert: false });",
      'await settleInTime(1, () => heldBucket(admin).remove([k]));',
      'await heldBucket(admin).download(k, undefined, { signal });',
      "await heldBucket(admin).list('', { limit: 1 });",
      'await removeObjects(heldBucket(admin), [k]);',
      'const ok = data.held_bucket === HELD_UPLOADS_BUCKET;',
    ].join('\n');
    expect(heldBucketUses('server/x.ts', allowed)).toEqual([]);
    expect(heldBucketToALink([{ name: 'server/x.ts', text: allowed }])).toEqual([]);

    const kept = heldBucketUses(
      'server/x.ts',
      'const b = heldBucket(admin);\nawait fetchObjectWhole(b, k, n);',
    );
    expect(kept).toHaveLength(1);
    expect(
      heldBucketUses('server/x.ts', 'await heldBucket(admin).createSignedUrl(k, 60);'),
    ).toHaveLength(1);
    expect(
      heldBucketUses('server/x.ts', 'const b = admin.storage.from(HELD_UPLOADS_BUCKET);'),
    ).toHaveLength(1);
    expect(
      heldBucketUses('server/x.ts', "admin.storage.from('held-uploads').list();"),
    ).toHaveLength(1);

    const handed = heldBucketToALink([
      { name: 'server/a.ts', text: 'await fetchObjectWhole(heldBucket(admin), k, n);' },
      {
        name: 'server/b.ts',
        text: 'await fetchObjectWindow(admin.storage.from(HELD_UPLOADS_BUCKET), k, fetch, {});',
      },
      {
        name: 'server/c.ts',
        text: "await fetchObjectPrefix(admin.storage.from('held-uploads'), k);",
      },
      {
        name: 'server/d.ts',
        text: "await admin.storage.from('held-uploads').createSignedUrl(k, 60);",
      },
      { name: 'server/e.ts', text: 'await fetchObjectWhole(store, k, n);' },
    ]);
    expect(handed.map((p) => p.slice(0, p.indexOf(':')))).toEqual([
      'server/a.ts',
      'server/b.ts',
      'server/c.ts',
      'server/d.ts',
    ]);
  });

  it('a link, a copy, a move and an overwriting or unplain write are found', () => {
    const text = [
      "store.createSignedUrl('k', 60);",
      "store['getPublicUrl']('k');",
      "store.copy('a', 'b');",
      "store.move('a', 'b');",
      "store.upload('k', bytes, { upsert: true });",
      "store.upload('k', bytes, { ...opts, upsert: false });",
      "store.upload('k', bytes);",
      "store.upload('k', bytes, { contentType: 'x', upsert: false });",
    ].join('\n');
    const problems = wayOutProblems('server/x.ts', text);
    expect(problems).toEqual([
      'server/x.ts: createSignedUrl (a link to an object)',
      'server/x.ts: getPublicUrl (a link to an object)',
      'server/x.ts: .copy( (a copy of an object)',
      'server/x.ts: .move( (a copy of an object)',
      'server/x.ts: .upload( without a plain upsert: false',
      'server/x.ts: .upload( without a plain upsert: false',
      'server/x.ts: .upload( without a plain upsert: false',
    ]);
  });

  it('a link, a picture, a player, a download and an opened window are found in a rendered module', () => {
    const text = [
      'export function P() {',
      '  return (<div>',
      '    <a href="/x">x</a>',
      '    <img src={u} alt="" />',
      '    <video src={u} />',
      '    <Link href="/y">y</Link>',
      '    <button download="f" onClick={() => window.open(u)} />',
      '  </div>);',
      '}',
      'const u = URL.createObjectURL(blob);',
    ].join('\n');
    const problems = showsAFile('components/x.tsx', text);
    for (const want of [
      '<a>',
      'href=',
      '<img>',
      'src=',
      '<video>',
      '<Link> (a link)',
      'download=',
      'window.open',
      'URL.createObjectURL',
    ]) {
      expect(
        problems.some((p) => p.endsWith(want)),
        want,
      ).toBe(true);
    }
  });
});
