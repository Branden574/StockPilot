import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * EVERY REQUEST A DASHBOARD PAGE SENDS TO THE APP GOES THROUGH fetch.
 *
 * A dashboard page tells the server which organization it was drawn for by
 * one wrapper around `window.fetch` (lib/page-organization/client.ts), so no
 * call site passes it by hand. That only holds while browser code reaches the
 * app's own routes through the global `fetch`. A request sent another way
 * carries no organization, and the server answers one without it exactly as
 * it did before the check existed: for whichever organization is active.
 *
 * So, over the source a browser can load (everything but server-only code,
 * the API routes and the tests), read on the syntax tree (a comment or a
 * string never counts):
 *
 *   1. NO OTHER TRANSPORT: no XMLHttpRequest, navigator.sendBeacon or
 *      EventSource, except the reviewed uses below.
 *   2. NO OTHER fetch: nothing reaches `fetch` through `window`, `globalThis`
 *      or `self` (a reference kept from before the wrapper was installed
 *      would go around it), except the wrapper itself.
 *   3. ONE MOUNT: the dashboard layout mounts <PageOrganization>, first, with
 *      its own context's organization, and nothing else mounts it, sets the
 *      organization or installs the wrapper.
 *
 * Not something this can see: a link or a form the browser loads itself (a
 * download, a print page). Those are listed in the module's own comment.
 * Plants prove each rule can fail.
 */

const WEB_SRC = path.resolve(__dirname, '../..');

/** Reviewed uses of another transport: file -> why it never reaches the app's own routes. */
const REVIEWED_TRANSPORTS: Readonly<Record<string, { names: string[]; reason: string }>> = {
  'lib/upload-with-progress.ts': {
    names: ['XMLHttpRequest'],
    reason:
      "PUTs a file to a presigned address on the file store (another origin), for upload progress fetch cannot report. It is never given one of the app's own routes.",
  },
};

const OTHER_TRANSPORTS = new Set(['XMLHttpRequest', 'sendBeacon', 'EventSource']);
const GLOBAL_OBJECTS = new Set(['window', 'globalThis', 'self']);

const WRAPPER = 'lib/page-organization/client.ts';
const MOUNT = 'components/dashboard/page-organization.tsx';
const LAYOUT = 'app/(dashboard)/layout.tsx';
/** The switcher pauses the organization for its own call (pausePageOrganization); it sets none. */
const WRAPPER_API = new Set([
  'setPageOrganization',
  'clearPageOrganization',
  'installPageOrganizationFetch',
]);

const SOURCE_FILE = /\.(ts|tsx)$/;
const TEST_FILE = /\.(test|spec)\.(ts|tsx)$/;

/** Not loaded by a browser: server code, the API routes, the proxy and the test helpers. */
function serverOnly(rel: string, source: string): boolean {
  return (
    rel.startsWith('server/') ||
    rel.startsWith('app/api/') ||
    rel.startsWith('test/') ||
    rel === 'proxy.ts' ||
    rel === 'instrumentation.ts' ||
    /^import 'server-only';$/m.test(source)
  );
}

function browserSources(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name === 'node_modules' || name === '__mocks__') continue;
        walk(full);
        continue;
      }
      if (!SOURCE_FILE.test(name) || TEST_FILE.test(name)) continue;
      const rel = path.relative(WEB_SRC, full).split(path.sep).join('/');
      const source = readFileSync(full, 'utf8');
      if (!serverOnly(rel, source)) out.set(rel, source);
    }
  };
  walk(WEB_SRC);
  return out;
}

function parse(file: string, source: string): ts.SourceFile {
  return ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

function visitAll(node: ts.Node, visit: (n: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => visitAll(child, visit));
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

/** Rule 1 and rule 2. */
function transportFindings(web: Map<string, string>): string[] {
  const found: string[] = [];
  for (const [file, source] of web) {
    if (!/XMLHttpRequest|sendBeacon|EventSource|fetch/.test(source)) continue;
    const sf = parse(file, source);
    visitAll(sf, (n) => {
      if (ts.isIdentifier(n) && OTHER_TRANSPORTS.has(n.text)) {
        // A type position (`let x: XMLHttpRequest`) sends nothing.
        if (ts.isTypeReferenceNode(n.parent)) return;
        if (REVIEWED_TRANSPORTS[file]?.names.includes(n.text)) return;
        found.push(`${file}:${lineOf(sf, n)}: uses ${n.text}`);
      }
      if (
        ts.isPropertyAccessExpression(n) &&
        n.name.text === 'fetch' &&
        ts.isIdentifier(n.expression) &&
        GLOBAL_OBJECTS.has(n.expression.text) &&
        file !== WRAPPER
      ) {
        found.push(`${file}:${lineOf(sf, n)}: reaches fetch through ${n.expression.text}`);
      }
    });
  }
  return found.sort();
}

/** Rule 3. */
function mountFindings(web: Map<string, string>): string[] {
  const found: string[] = [];
  let mounts = 0;
  for (const [file, source] of web) {
    if (!/PageOrganization/.test(source)) continue;
    const sf = parse(file, source);
    visitAll(sf, (n) => {
      if (
        (ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) &&
        n.tagName.getText(sf) === 'PageOrganization'
      ) {
        if (file === LAYOUT) mounts += 1;
        else found.push(`${file}:${lineOf(sf, n)}: mounts PageOrganization`);
      }
      if (
        ts.isCallExpression(n) &&
        ts.isIdentifier(n.expression) &&
        WRAPPER_API.has(n.expression.text) &&
        file !== MOUNT &&
        file !== WRAPPER
      ) {
        found.push(`${file}:${lineOf(sf, n)}: calls ${n.expression.text}`);
      }
    });
  }
  if (web.has(LAYOUT) && mounts !== 1)
    found.push(`${LAYOUT}: mounts PageOrganization ${mounts} times`);
  return found.sort();
}

/** The layout's returned tree starts with <PageOrganization organizationId={ctx.organizationId} />. */
function layoutMountsItFirst(source: string): boolean {
  const flat = source.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\s+/g, ' ');
  return /return \( <> <PageOrganization organizationId=\{ctx\.organizationId\} \/>/.test(flat);
}

describe('every request a dashboard page sends to the app goes through fetch', () => {
  const WEB = browserSources();

  it('the scan reads the real tree', () => {
    expect(WEB.size).toBeGreaterThan(500);
    for (const file of [WRAPPER, MOUNT, LAYOUT, ...Object.keys(REVIEWED_TRANSPORTS)]) {
      expect(WEB.has(file), file).toBe(true);
    }
    // Server code is not in it.
    expect([...WEB.keys()].some((f) => f.startsWith('server/') || f.startsWith('app/api/'))).toBe(
      false,
    );
  });

  it('rule 1 and 2: no other transport, and no fetch kept from the global object', () => {
    expect(transportFindings(WEB)).toEqual([]);
  });

  it('every reviewed transport is still used where it was reviewed', () => {
    for (const [file, { names, reason }] of Object.entries(REVIEWED_TRANSPORTS)) {
      expect(reason.length, file).toBeGreaterThan(40);
      const sf = parse(file, WEB.get(file)!);
      for (const name of names) {
        let used = false;
        visitAll(sf, (n) => {
          if (ts.isIdentifier(n) && n.text === name) used = true;
        });
        expect(used, `${file} ${name}`).toBe(true);
      }
    }
  });

  it('rule 3: the dashboard layout is the one mount, and it comes first', () => {
    expect(mountFindings(WEB)).toEqual([]);
    expect(layoutMountsItFirst(WEB.get(LAYOUT)!)).toBe(true);
  });

  it('plants: each rule fails on what it exists to catch', () => {
    const web = new Map<string, string>([
      [
        'components/plant/uploader.tsx',
        `'use client';
         // XMLHttpRequest in a comment is nothing, and so is 'sendBeacon' in a string.
         export function send() {
           const xhr = new XMLHttpRequest();
           xhr.open('POST', '/api/v1/items');
           navigator.sendBeacon('/api/v1/me/seen');
           const stream = new EventSource('/api/v1/stream');
           return [xhr, stream, 'sendBeacon'];
         }`,
      ],
      [
        'lib/plant/kept-fetch.ts',
        `const kept = window.fetch;
         export const load = () => kept('/api/v1/locations');
         export const other = () => globalThis.fetch('/api/v1/locations');`,
      ],
      ['lib/plant/plain.ts', `export const load = () => fetch('/api/v1/locations');`],
      [
        'components/plant/second-mount.tsx',
        `export function Panel() {
           setPageOrganization('made-up');
           return <PageOrganization organizationId="made-up" />;
         }`,
      ],
    ]);
    expect(transportFindings(web)).toEqual([
      'components/plant/uploader.tsx:4: uses XMLHttpRequest',
      'components/plant/uploader.tsx:6: uses sendBeacon',
      'components/plant/uploader.tsx:7: uses EventSource',
      'lib/plant/kept-fetch.ts:1: reaches fetch through window',
      'lib/plant/kept-fetch.ts:3: reaches fetch through globalThis',
    ]);
    expect(mountFindings(web)).toEqual([
      'components/plant/second-mount.tsx:2: calls setPageOrganization',
      'components/plant/second-mount.tsx:3: mounts PageOrganization',
    ]);
  });

  it('plant: a layout that does not mount it, or mounts it after something else, fails rule 3', () => {
    expect(
      mountFindings(new Map([[LAYOUT, `export default function L() { return <><Shell /></>; }`]])),
    ).toEqual([`${LAYOUT}: mounts PageOrganization 0 times`]);
    expect(
      layoutMountsItFirst(
        `return ( <> <Shell /> <PageOrganization organizationId={ctx.organizationId} /> </> );`,
      ),
    ).toBe(false);
    expect(
      layoutMountsItFirst(`return ( <> <PageOrganization organizationId={other.id} /> </> );`),
    ).toBe(false);
  });
});
