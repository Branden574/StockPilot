import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * GUARD (S45, S63): sharp decodes image files in one place only, on the
 * bytes the bounded entry returns.
 *
 * lib/image-decode.ts is the decoder for PDFs, exports, logos, item photo
 * thumbnails and the re-encode of evidence, maintenance and shared photos
 * (lib/image-reencode.ts): boundedDecodeInput checks the format, the size and
 * the fixed limits of lib/image-decode-limits.ts in JavaScript before sharp
 * opens anything, and returns the bytes sharp may open with the cap of that
 * format. Before, more files called sharp themselves, so each fix had to be
 * made in each copy (pattern #26).
 *
 * The scan reads every production .ts and .tsx file under src through
 * TypeScript's syntax tree, so a comment or a string that mentions sharp is
 * not counted:
 *   (a) only lib/image-decode.ts loads the module 'sharp' (import, export
 *       from, import(), require());
 *   (b) every sharp(...) call there passes a second argument that is an
 *       object literal with limitInputPixels set to something other than 0,
 *       false or true, no `unlimited: true` and no spread;
 *   (c) there is exactly one sharp(...) call, inside withCappedImage, its
 *       first argument the identifier `input` that withCappedImage binds
 *       only by destructuring a call to boundedDecodeInput, and its options
 *       name ignoreIcc (the colour profile check);
 *   (d) the module's value reaches that call and nothing else: it is loaded
 *       once, inside loadSharp, which is not exported, holds exactly the
 *       three statements below, and is called once, as `const sharp = await
 *       loadSharp()` inside withCappedImage; the name sharp is used nowhere
 *       but there and as that one call, so no other name holds it;
 *   (e) `input` is declared with const and, inside withCappedImage, used only
 *       as that call's first argument and for its byteLength: never assigned
 *       again or written into;
 *   (f) no file that decodes through lib/image-decode.ts calls a sharp
 *       method that opens a second picture (composite, joinChannel,
 *       boolean), which would decode bytes outside the bounded entry;
 *   (g) no production file loads a module by a name it computes (import()
 *       of anything but a string literal) or makes its own require
 *       (createRequire), which could reach sharp unseen by (a).
 */
const SRC = path.resolve(__dirname, '..');

const MAY_LOAD_SHARP = ['lib/image-decode.ts'];

function productionFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === '__mocks__' || full === path.join(SRC, 'test')) continue;
      out.push(...productionFiles(full));
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

function parse(text: string, tsx = false): ts.SourceFile {
  return ts.createSourceFile(
    tsx ? 'file.tsx' : 'file.ts',
    text,
    ts.ScriptTarget.Latest,
    true,
    tsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}

function isSharpSpecifier(node: ts.Node | undefined): boolean {
  return !!node && ts.isStringLiteralLike(node) && node.text === 'sharp';
}

/** Each place the code loads the module 'sharp', by line. */
function sharpLoads(source: ts.SourceFile): number[] {
  const lines: number[] = [];
  const line = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  walk(source, (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      isSharpSpecifier(node.moduleSpecifier)
    ) {
      lines.push(line(node));
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      isSharpSpecifier(node.moduleReference.expression)
    ) {
      lines.push(line(node));
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
      isSharpSpecifier(node.arguments[0])
    ) {
      lines.push(line(node));
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      isSharpSpecifier(node.argument.literal)
    ) {
      lines.push(line(node));
    }
  });
  return lines;
}

/** Why one sharp(...) call's options do not hold a pixel limit, or null. */
function missingLimit(call: ts.CallExpression): string | null {
  const options = call.arguments[1];
  if (!options || !ts.isObjectLiteralExpression(options)) {
    return 'no options object literal';
  }
  let limit: ts.Expression | null = null;
  for (const prop of options.properties) {
    if (ts.isSpreadAssignment(prop)) return 'a spread in the options';
    const name = prop.name && ts.isIdentifier(prop.name) ? prop.name.text : prop.name?.getText();
    const value = ts.isPropertyAssignment(prop) ? prop.initializer : null;
    if (name === 'unlimited' && value?.kind !== ts.SyntaxKind.FalseKeyword) {
      return 'unlimited';
    }
    if (name === 'limitInputPixels') {
      limit = ts.isShorthandPropertyAssignment(prop) ? prop.name : value;
    }
  }
  if (!limit) return 'no limitInputPixels';
  if (
    limit.kind === ts.SyntaxKind.TrueKeyword ||
    limit.kind === ts.SyntaxKind.FalseKeyword ||
    (ts.isNumericLiteral(limit) && Number(limit.text) === 0)
  ) {
    return `limitInputPixels: ${limit.getText()}`;
  }
  return null;
}

/** Each sharp(...) call whose options do not hold a pixel limit. */
function unlimitedCalls(source: ts.SourceFile): string[] {
  const out: string[] = [];
  walk(source, (node) => {
    if (
      (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'sharp'
    ) {
      const reason = ts.isCallExpression(node) ? missingLimit(node) : 'new sharp(...)';
      if (reason) {
        const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        out.push(`:${line} ${reason}`);
      }
    }
  });
  return out;
}

/** The outermost named function declaration around `node`, or null. */
function outerFunction(node: ts.Node): ts.FunctionDeclaration | null {
  let found: ts.FunctionDeclaration | null = null;
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
    if (ts.isFunctionDeclaration(at) && at.name) found = at;
  }
  return found;
}

/** Every declaration of the name `name` inside `scope`: parameters,
 *  variables and destructured bindings. */
function declarationsOf(scope: ts.Node, name: string): ts.Node[] {
  const out: ts.Node[] = [];
  walk(scope, (node) => {
    if (
      (ts.isParameter(node) || ts.isVariableDeclaration(node) || ts.isBindingElement(node)) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name
    ) {
      out.push(node);
    }
  });
  return out;
}

/** Whether `declaration` is `{ input } = boundedDecodeInput(...)` (the name
 *  destructured from an object, with no other property name). */
function isFromBoundedEntry(declaration: ts.Node): boolean {
  if (!ts.isBindingElement(declaration) || declaration.propertyName) return false;
  const pattern = declaration.parent;
  const variable = pattern.parent;
  return (
    ts.isObjectBindingPattern(pattern) &&
    ts.isVariableDeclaration(variable) &&
    ts.isVariableDeclarationList(variable.parent) &&
    (variable.parent.flags & ts.NodeFlags.Const) !== 0 &&
    !!variable.initializer &&
    ts.isCallExpression(variable.initializer) &&
    ts.isIdentifier(variable.initializer.expression) &&
    variable.initializer.expression.text === 'boundedDecodeInput'
  );
}

/** Each sharp(...) call that does not open the bounded entry's bytes, and
 *  the number of calls. */
function unboundedCalls(source: ts.SourceFile): { calls: number; problems: string[] } {
  const problems: string[] = [];
  let calls = 0;
  walk(source, (node) => {
    if (
      !(ts.isCallExpression(node) || ts.isNewExpression(node)) ||
      !ts.isIdentifier(node.expression) ||
      node.expression.text !== 'sharp'
    ) {
      return;
    }
    calls += 1;
    const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    const fn = outerFunction(node);
    if (fn?.name?.text !== 'withCappedImage') {
      problems.push(`:${line} not inside withCappedImage`);
      return;
    }
    const first = node.arguments?.[0];
    if (!first || !ts.isIdentifier(first) || first.text !== 'input') {
      problems.push(`:${line} first argument is not input`);
      return;
    }
    const declarations = declarationsOf(fn, 'input');
    if (declarations.length !== 1 || !isFromBoundedEntry(declarations[0]!)) {
      problems.push(`:${line} input is not only the bounded entry's`);
      return;
    }
    for (const use of identifiersNamed(fn, 'input')) {
      if (use === (declarations[0] as ts.BindingElement).name) continue;
      const parent = use.parent;
      const isSharpBytes =
        ts.isCallExpression(parent) &&
        ts.isIdentifier(parent.expression) &&
        parent.expression.text === 'sharp' &&
        parent.arguments[0] === use;
      if (isSharpBytes) continue;
      const readsLength =
        ts.isPropertyAccessExpression(parent) &&
        parent.expression === use &&
        parent.name.text === 'byteLength' &&
        !(
          ts.isBinaryExpression(parent.parent) &&
          parent.parent.left === parent &&
          parent.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
        );
      if (!readsLength) {
        const at = source.getLineAndCharacterOfPosition(use.getStart()).line + 1;
        problems.push(`:${at} input used other than as the call's bytes`);
      }
    }
    const options = node.arguments?.[1];
    const names =
      options && ts.isObjectLiteralExpression(options)
        ? options.properties.map((p) => p.name?.getText())
        : [];
    if (!names.includes('ignoreIcc')) problems.push(`:${line} no ignoreIcc`);
  });
  return { calls, problems };
}

/** Every identifier named `name` inside `scope`. */
function identifiersNamed(scope: ts.Node, name: string): ts.Identifier[] {
  const out: ts.Identifier[] = [];
  walk(scope, (node) => {
    if (ts.isIdentifier(node) && node.text === name) out.push(node);
  });
  return out;
}

/** sharp methods that open a second picture from bytes they are given. */
const SECOND_INPUT_METHODS = new Set(['composite', 'joinChannel', 'boolean']);

/** Each call of a method in SECOND_INPUT_METHODS (not zod's z.boolean()), by line. */
function secondInputCalls(source: ts.SourceFile): number[] {
  const lines: number[] = [];
  walk(source, (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      SECOND_INPUT_METHODS.has(node.expression.name.text) &&
      !(ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'z')
    ) {
      lines.push(source.getLineAndCharacterOfPosition(node.getStart()).line + 1);
    }
  });
  return lines;
}

/** Each import() of anything but a string literal, and each createRequire, by line. */
function computedLoads(source: ts.SourceFile): number[] {
  const lines: number[] = [];
  walk(source, (node) => {
    const computedImport =
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      !(node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]));
    if (computedImport || (ts.isIdentifier(node) && node.text === 'createRequire')) {
      lines.push(source.getLineAndCharacterOfPosition(node.getStart()).line + 1);
    }
  });
  return lines;
}

/** Whether a file decodes through the capped decoder (it imports it). */
function decodesThroughCappedDecoder(text: string): boolean {
  return /from ['"](@\/lib\/image-decode|\.\/image-decode|\.\.\/image-decode)['"]/.test(text);
}

/** loadSharp's statements, exactly. */
const LOAD_SHARP_BODY = [
  "const { default: sharp } = await import('sharp');",
  'sharp.cache(false);',
  'return sharp;',
];

function isInside(node: ts.Node, fn: ts.Node): boolean {
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) if (at === fn) return true;
  return false;
}

/** Whether `node` loads the module 'sharp' as a value (not a type only). */
function loadsSharpValue(node: ts.Node): boolean {
  if (ts.isImportDeclaration(node)) {
    return isSharpSpecifier(node.moduleSpecifier) && !node.importClause?.isTypeOnly;
  }
  if (ts.isExportDeclaration(node)) return isSharpSpecifier(node.moduleSpecifier);
  if (ts.isImportEqualsDeclaration(node)) {
    return (
      ts.isExternalModuleReference(node.moduleReference) &&
      isSharpSpecifier(node.moduleReference.expression)
    );
  }
  return (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
    isSharpSpecifier(node.arguments[0])
  );
}

/**
 * Why the sharp constructor might reach a call other than the bounded one,
 * or [] when it cannot: one value load of the module, inside loadSharp;
 * loadSharp not exported, of exactly LOAD_SHARP_BODY, named only by its
 * declaration and by one `const sharp = await loadSharp()` inside
 * withCappedImage; and the identifier sharp only in loadSharp's three
 * statements, that declaration, and the callee of one call.
 */
function sharpBindingProblems(source: ts.SourceFile): string[] {
  const problems: string[] = [];
  const line = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const functions: ts.FunctionDeclaration[] = [];
  const loads: ts.Node[] = [];
  const named: Record<'loadSharp' | 'sharp', ts.Identifier[]> = { loadSharp: [], sharp: [] };
  walk(source, (node) => {
    if (ts.isFunctionDeclaration(node) && node.name) functions.push(node);
    if (loadsSharpValue(node)) loads.push(node);
    if (ts.isIdentifier(node) && (node.text === 'loadSharp' || node.text === 'sharp')) {
      named[node.text].push(node);
    }
  });
  const loader = functions.filter((f) => f.name!.text === 'loadSharp');
  const capped = functions.filter((f) => f.name!.text === 'withCappedImage');
  if (loader.length !== 1 || capped.length !== 1) {
    return [`${loader.length} loadSharp and ${capped.length} withCappedImage declarations`];
  }
  const [load, withCapped] = [loader[0]!, capped[0]!];
  if (load.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
    problems.push(`:${line(load)} loadSharp is exported`);
  }
  const body = load.body?.statements.map((st) => st.getText().replace(/\s+/g, ' ')) ?? [];
  if (JSON.stringify(body) !== JSON.stringify(LOAD_SHARP_BODY)) {
    problems.push(`:${line(load)} loadSharp holds other statements`);
  }
  for (const node of loads) {
    if (!isInside(node, load)) problems.push(`:${line(node)} sharp loaded outside loadSharp`);
  }
  if (loads.length !== 1) problems.push(`${loads.length} value loads of sharp`);

  const calls = named.loadSharp.filter((id) => id !== load.name);
  const binding = calls.length === 1 ? calls[0]!.parent : null;
  const awaited = binding && ts.isCallExpression(binding) ? binding.parent : null;
  const declaration = awaited && ts.isAwaitExpression(awaited) ? awaited.parent : null;
  const bound =
    !!declaration &&
    ts.isVariableDeclaration(declaration) &&
    ts.isIdentifier(declaration.name) &&
    declaration.name.text === 'sharp' &&
    isInside(declaration, withCapped);
  if (!bound) {
    problems.push(
      `loadSharp named ${calls.length} time(s) besides its declaration, not only as const sharp = await loadSharp() inside withCappedImage`,
    );
  }
  for (const id of named.sharp) {
    if (isInside(id, load)) continue;
    if (bound && id === (declaration as ts.VariableDeclaration).name) continue;
    const call = id.parent;
    if (ts.isCallExpression(call) && call.expression === id && isInside(id, withCapped)) continue;
    problems.push(`:${line(id)} sharp used other than as the one call`);
  }
  const callees = named.sharp.filter(
    (id) => ts.isCallExpression(id.parent) && id.parent.expression === id && !isInside(id, load),
  );
  if (callees.length !== 1) problems.push(`${callees.length} sharp(...) calls`);
  return problems;
}

const FILES = productionFiles(SRC);
const rel = (file: string) => path.relative(SRC, file).split(path.sep).join('/');

describe('sharp in the web app (S45, S63)', () => {
  it('scans the real tree', () => {
    expect(FILES.length).toBeGreaterThan(500);
    for (const file of MAY_LOAD_SHARP) expect(FILES).toContain(path.join(SRC, file));
    expect(FILES.some((f) => /\.test\.tsx?$/.test(f))).toBe(false);
  });

  it('only lib/image-decode.ts loads sharp', () => {
    const loading: Record<string, number[]> = {};
    for (const file of FILES) {
      const text = readFileSync(file, 'utf8');
      if (!text.includes('sharp')) continue;
      const lines = sharpLoads(parse(text, file.endsWith('.tsx')));
      if (lines.length > 0) loading[rel(file)] = lines;
    }
    expect(
      Object.keys(loading).sort(),
      'Decode images through lib/image-decode.ts (withCappedImage, pngFitInside), which checks ' +
        'the format and size first and gives sharp the cap of the format.',
    ).toEqual(MAY_LOAD_SHARP);
  });

  it('every sharp(...) call in them passes a pixel limit', () => {
    const found: Record<string, string[]> = {};
    for (const file of MAY_LOAD_SHARP) {
      const calls = unlimitedCalls(parse(readFileSync(path.join(SRC, file), 'utf8')));
      if (calls.length > 0) found[file] = calls;
    }
    expect(found).toEqual({});
  });

  it('sharp is called once, inside withCappedImage, on the bounded entry’s bytes', () => {
    const source = parse(readFileSync(path.join(SRC, 'lib/image-decode.ts'), 'utf8'));
    expect(unboundedCalls(source)).toEqual({ calls: 1, problems: [] });
  });

  it('the sharp constructor reaches that call only: loaded once, bound to one name, used once', () => {
    const source = parse(readFileSync(path.join(SRC, 'lib/image-decode.ts'), 'utf8'));
    expect(sharpBindingProblems(source)).toEqual([]);
  });

  it('no file that decodes through lib/image-decode.ts opens a second picture with sharp', () => {
    const found: Record<string, number[]> = {};
    for (const file of FILES) {
      const text = readFileSync(file, 'utf8');
      if (!MAY_LOAD_SHARP.includes(rel(file)) && !decodesThroughCappedDecoder(text)) continue;
      const lines = secondInputCalls(parse(text, file.endsWith('.tsx')));
      if (lines.length > 0) found[rel(file)] = lines;
    }
    expect(found).toEqual({});
  });

  it('no production file loads a module by a computed name or makes its own require', () => {
    const found: Record<string, number[]> = {};
    for (const file of FILES) {
      const text = readFileSync(file, 'utf8');
      if (!text.includes('import(') && !text.includes('createRequire')) continue;
      const lines = computedLoads(parse(text, file.endsWith('.tsx')));
      if (lines.length > 0) found[rel(file)] = lines;
    }
    expect(found).toEqual({});
  });

  it.each([
    ['a composite of other bytes', 'export const f = (img, b) => img.composite([{ input: b }]);'],
    ['a joinChannel', 'export const f = (img, b) => img.joinChannel(b);'],
    ['a boolean', "export const f = (img, b) => img.boolean(b, 'and');"],
  ])('catches %s', (_label, planted) => {
    expect(secondInputCalls(parse(planted))).toEqual([1]);
  });

  it('passes zod booleans (the control)', () => {
    expect(secondInputCalls(parse('export const s = z.boolean();'))).toEqual([]);
  });

  it.each([
    ['an import of a computed name', 'export const f = (name) => import(name);'],
    ['a createRequire', "export const r = createRequire(import.meta.url)('x');"],
  ])('catches %s', (_label, planted) => {
    expect(computedLoads(parse(planted))).toEqual([1]);
  });

  const BOUND = `
    import type { Sharp } from 'sharp';
    async function loadSharp() {
      const { default: sharp } = await import('sharp');
      sharp.cache(false);
      return sharp;
    }
    export async function withCappedImage(bytes, kinds, work) {
      const { header, input, cap } = boundedDecodeInput(bytes, kinds);
      const decode = async () => {
        const sharp = await loadSharp();
        const open = (ignoreIcc) => sharp(input, { limitInputPixels: cap, ignoreIcc });
        return work(open(false));
      };
      return decode();
    }`;

  it('passes the bound constructor (the control for the cases below)', () => {
    expect(sharpBindingProblems(parse(BOUND))).toEqual([]);
  });

  it.each([
    [
      'loadSharp called again under another name elsewhere',
      `${BOUND}\n    export async function thumb(bytes) { const open = await loadSharp(); return open(bytes); }`,
    ],
    [
      'loadSharp exported',
      BOUND.replace('async function loadSharp', 'export async function loadSharp'),
    ],
    ['loadSharp exported by name', `${BOUND}\n    export { loadSharp };`],
    [
      'the constructor copied to another name inside withCappedImage',
      BOUND.replace(
        'return work(open(false));',
        'const reopen = sharp;\n        return work(reopen(bytes, { limitInputPixels: cap }));',
      ),
    ],
    [
      'loadSharp handing the module to another name',
      BOUND.replace(
        'sharp.cache(false);',
        'sharp.cache(false);\n      globalThis.decoder = sharp;',
      ),
    ],
    ['sharp loaded a second time', `${BOUND}\n    const again = require('sharp');`],
    [
      'the call bound under another name',
      BOUND.replace('const sharp = await loadSharp();', 'const make = await loadSharp();'),
    ],
  ])('catches %s', (_label, planted) => {
    expect(sharpBindingProblems(parse(planted))).not.toEqual([]);
  });

  it('the decoder’s caps and limits are pinned', async () => {
    const decoder = await import('./image-decode');
    const limits = await import('./image-decode-limits');
    expect(decoder.DECODE_MAX_INPUT_PIXELS).toEqual({
      png: 50_000_000,
      jpeg: 50_000_000,
      webp: 50_000_000,
      gif: 4096 * 4096,
      avif: 4096 * 4096,
    });
    expect({
      DECODE_TIMEOUT_SECONDS: decoder.DECODE_TIMEOUT_SECONDS,
      SLOW_DECODE_WARN_MS: decoder.SLOW_DECODE_WARN_MS,
      PNG_PASS_THROUGH_MAX_ROW_BYTES: decoder.PNG_PASS_THROUGH_MAX_ROW_BYTES,
      LIGHT_MAX_PIXELS: decoder.LIGHT_MAX_PIXELS,
      HEAVY_MAX_WAITING: decoder.HEAVY_MAX_WAITING,
      HEAVY_MAX_WAIT_MS: decoder.HEAVY_MAX_WAIT_MS,
    }).toEqual({
      DECODE_TIMEOUT_SECONDS: 20,
      SLOW_DECODE_WARN_MS: 5000,
      PNG_PASS_THROUGH_MAX_ROW_BYTES: 1_280_400,
      LIGHT_MAX_PIXELS: 2048 * 2048,
      HEAVY_MAX_WAITING: 56,
      HEAVY_MAX_WAIT_MS: 30_000,
    });
    expect({
      PNG_MAX_CHUNKS: limits.PNG_MAX_CHUNKS,
      PNG_MAX_ICC_BYTES: limits.PNG_MAX_ICC_BYTES,
      PNG_MAX_EXIF_BYTES: limits.PNG_MAX_EXIF_BYTES,
      PNG_MAX_SMALL_CHUNK_BYTES: limits.PNG_MAX_SMALL_CHUNK_BYTES,
      JPEG_MAX_SCAN_MARKERS: limits.JPEG_MAX_SCAN_MARKERS,
      JPEG_MAX_APP_MARKERS: limits.JPEG_MAX_APP_MARKERS,
      WEBP_MAX_CHUNKS: limits.WEBP_MAX_CHUNKS,
      GIF_MAX_FRAMES: limits.GIF_MAX_FRAMES,
      AVIF_DECODE_MAX_ITEMS: limits.AVIF_DECODE_MAX_ITEMS,
      AVIF_MAX_PROPERTIES_PER_ITEM: limits.AVIF_MAX_PROPERTIES_PER_ITEM,
      AVIF_MAX_AV1C_BYTES: limits.AVIF_MAX_AV1C_BYTES,
      AVIF_GRID_MAX_CELL_PIXELS: limits.AVIF_GRID_MAX_CELL_PIXELS,
      AVIF_MAX_TOTAL_CODED_PIXELS: limits.AVIF_MAX_TOTAL_CODED_PIXELS,
      AVIF_MAX_REFERENCE_IDS: limits.AVIF_MAX_REFERENCE_IDS,
      AV1_MAX_METADATA_OBUS: limits.AV1_MAX_METADATA_OBUS,
      AV1_MAX_PADDING_OBUS: limits.AV1_MAX_PADDING_OBUS,
      AV1_MAX_TILE_GROUPS: limits.AV1_MAX_TILE_GROUPS,
      AV1_MAX_UVLC_LEADING_ZEROS: limits.AV1_MAX_UVLC_LEADING_ZEROS,
      ICC_MAX_BYTES: limits.ICC_MAX_BYTES,
      ICC_MAX_TAGS: limits.ICC_MAX_TAGS,
    }).toEqual({
      PNG_MAX_CHUNKS: 65_536,
      PNG_MAX_ICC_BYTES: 4 * 1024 * 1024,
      PNG_MAX_EXIF_BYTES: 4 * 1024 * 1024,
      PNG_MAX_SMALL_CHUNK_BYTES: 1024,
      JPEG_MAX_SCAN_MARKERS: 100,
      JPEG_MAX_APP_MARKERS: 4096,
      WEBP_MAX_CHUNKS: 64,
      GIF_MAX_FRAMES: 4096,
      AVIF_DECODE_MAX_ITEMS: 256,
      AVIF_MAX_PROPERTIES_PER_ITEM: 16,
      AVIF_MAX_AV1C_BYTES: 1024,
      AVIF_GRID_MAX_CELL_PIXELS: 2 * 4096 * 4096,
      AVIF_MAX_TOTAL_CODED_PIXELS: 3 * 4096 * 4096,
      AVIF_MAX_REFERENCE_IDS: 512,
      AV1_MAX_METADATA_OBUS: 64,
      AV1_MAX_PADDING_OBUS: 64,
      AV1_MAX_TILE_GROUPS: 4096,
      AV1_MAX_UVLC_LEADING_ZEROS: 20,
      ICC_MAX_BYTES: 4 * 1024 * 1024,
      ICC_MAX_TAGS: 100,
    });
  });

  const BOUNDED = `
    export async function withCappedImage(bytes, kinds, work) {
      const { header, input, cap } = boundedDecodeInput(bytes, kinds);
      const decode = async () => {
        const open = (ignoreIcc) => sharp(input, { limitInputPixels: cap, ignoreIcc });
        return work(open(false));
      };
      return decode();
    }`;

  it('passes the bounded call (the control for the cases below)', () => {
    expect(unboundedCalls(parse(BOUNDED))).toEqual({ calls: 1, problems: [] });
  });

  it.each([
    [
      'a second call',
      BOUNDED.replace(
        'return work(open(false));',
        'sharp(input, { limitInputPixels: cap, ignoreIcc: true });\n        return work(open(false));',
      ),
      { calls: 2, problems: [] },
    ],
    [
      'a call on the bytes as given',
      BOUNDED.replace('sharp(input,', 'sharp(bytes,'),
      { calls: 1, problems: [':5 first argument is not input'] },
    ],
    [
      'input bound again inside the function',
      BOUNDED.replace(
        'const open = (ignoreIcc)',
        'const input = bytes;\n        const open = (ignoreIcc)',
      ),
      { calls: 1, problems: [":6 input is not only the bounded entry's"] },
    ],
    [
      'input declared with let and assigned again',
      BOUNDED.replace('const { header, input, cap }', 'let { header, input, cap }').replace(
        'const open = (ignoreIcc)',
        'input = Buffer.from(bytes);\n        const open = (ignoreIcc)',
      ),
      {
        calls: 1,
        problems: [":6 input is not only the bounded entry's"],
      },
    ],
    [
      'the bounded bytes written into',
      BOUNDED.replace(
        'const open = (ignoreIcc)',
        'input.set(bytes);\n        const open = (ignoreIcc)',
      ),
      { calls: 1, problems: [":5 input used other than as the call's bytes"] },
    ],
    [
      'input from another call',
      BOUNDED.replace('= boundedDecodeInput(bytes, kinds)', '= readImageHeader(bytes)'),
      { calls: 1, problems: [":5 input is not only the bounded entry's"] },
    ],
    [
      'a call in another function',
      `function decodeElsewhere(input) { return sharp(input, { limitInputPixels: 1, ignoreIcc: false }); }`,
      { calls: 1, problems: [':1 not inside withCappedImage'] },
    ],
    [
      'no ignoreIcc',
      BOUNDED.replace('{ limitInputPixels: cap, ignoreIcc }', '{ limitInputPixels: cap }'),
      { calls: 1, problems: [':5 no ignoreIcc'] },
    ],
  ])('catches %s', (_label, planted, expected) => {
    expect(unboundedCalls(parse(planted))).toEqual(expected);
  });

  // The scan's own controls: each planted load or call is caught, and
  // nothing in a comment or a string is.
  it.each([
    ['a default import', "import sharp from 'sharp';"],
    ['a type import', "import type { Sharp } from 'sharp';"],
    ['an import()', "const { default: sharp } = await import('sharp');"],
    ['a require()', "const sharp = require('sharp');"],
    ['an export from', "export { default } from 'sharp';"],
    ['an import type', "type S = import('sharp').Sharp;"],
  ])('finds %s', (_label, planted) => {
    expect(sharpLoads(parse(planted))).toEqual([1]);
  });

  it.each([
    ['no options', 'sharp(bytes).png();', 'no options object literal'],
    ['options with no limit', 'sharp(bytes, { autoOrient: true });', 'no limitInputPixels'],
    ['a limit of 0', 'sharp(bytes, { limitInputPixels: 0 });', 'limitInputPixels: 0'],
    ['a limit of false', 'sharp(bytes, { limitInputPixels: false });', 'limitInputPixels: false'],
    ['a limit of true', 'sharp(bytes, { limitInputPixels: true });', 'limitInputPixels: true'],
    ['unlimited', 'sharp(bytes, { limitInputPixels: 10, unlimited: true });', 'unlimited'],
    ['a spread', 'sharp(bytes, { ...opts, limitInputPixels: 10 });', 'a spread in the options'],
    ['options in a variable', 'sharp(bytes, opts);', 'no options object literal'],
  ])('catches %s', (_label, planted, reason) => {
    expect(unlimitedCalls(parse(planted))).toEqual([`:1 ${reason}`]);
  });

  it.each([
    ['a limit', 'sharp(bytes, { limitInputPixels: cap, autoOrient: true });'],
    ['a shorthand limit', 'sharp(bytes, { limitInputPixels });'],
    ['a docblock', "/** sharp(bytes).png() and import('sharp') */\nexport const x = 1;"],
    ['a line comment', "// const sharp = require('sharp'); sharp(b)\nexport const x = 1;"],
    ['a string', 'const s = "sharp(bytes) from \'sharp\'";'],
  ])('passes %s', (_label, planted) => {
    expect(sharpLoads(parse(planted))).toEqual([]);
    expect(unlimitedCalls(parse(planted))).toEqual([]);
  });
});
