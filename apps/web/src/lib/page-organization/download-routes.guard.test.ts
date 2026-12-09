import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * EVERY FILE THE APP'S /api SENDS AS A DOWNLOAD IS ANSWERED THROUGH THE ONE
 * COMPARISON.
 *
 * A link or a window a dashboard page opens to /api (a report file, an export,
 * a print page) names the organization the page was drawn for in its address
 * (lib/page-organization/client.ts, installPageOrganizationLinks), and
 * withApiContext compares it with the organization the request resolves to
 * (lib/auth/api-context.ts). That only holds for a route that builds its
 * context there: one that resolved the organization another way would answer
 * a link from a page drawn for another organization with that organization's
 * file, as every link did before.
 *
 * So every route under app/api that answers with a file (it sets
 * Content-Disposition) builds its context through withApiContext, directly or
 * through apiReadContext, which calls it first. A plant proves the rule fails.
 */

const API = path.resolve(__dirname, '../../app/api');

/** The context builders that compare the page organization (they call withApiContext first). */
const COMPARING = /\b(apiReadContext|withApiContext)\(/;

function routeFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) routeFiles(full, out);
    else if (/^route\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

/** Routes that answer with a file and do not build their context through the comparison. */
function uncompared(files: Map<string, string>): string[] {
  const found: string[] = [];
  for (const [rel, source] of files) {
    if (!/content-disposition/i.test(source)) continue;
    if (!COMPARING.test(source)) found.push(rel);
  }
  return found.sort();
}

describe('every /api file download is answered through the page organization comparison', () => {
  const files = new Map(
    routeFiles(API).map((full) => [
      path.relative(API, full).split(path.sep).join('/'),
      readFileSync(full, 'utf8'),
    ]),
  );

  it('the scan reads the real tree, and finds the download routes', () => {
    const downloads = [...files].filter(([, s]) => /content-disposition/i.test(s)).map(([f]) => f);
    expect(downloads.length).toBeGreaterThanOrEqual(18);
    for (const known of [
      'reports/[slug]/csv/route.ts',
      'reports/[slug]/pdf/route.tsx',
      'orders/export.csv/route.ts',
      'orders/[id]/pick-slip.pdf/route.tsx',
      'purchase-orders/[id]/attachments.zip/route.ts',
    ]) {
      expect(downloads, known).toContain(known);
    }
  });

  it('each builds its context through withApiContext', () => {
    expect(uncompared(files)).toEqual([]);
  });

  it('apiReadContext still calls withApiContext first', () => {
    const source = readFileSync(
      path.resolve(__dirname, '../../server/lib/api-read-context.ts'),
      'utf8',
    );
    expect(source).toMatch(
      /export async function apiReadContext\([\s\S]*?\{\s*const ctx = await withApiContext\(req\);/,
    );
  });

  it('plant: a download route that resolves the organization another way fails', () => {
    expect(
      uncompared(
        new Map([
          [
            'plant/export.csv/route.ts',
            `export async function GET() {
               const ctx = await requireOrgContext();
               return new Response('a,b', { headers: { 'Content-Disposition': 'attachment' } });
             }`,
          ],
          [
            'plant/fine.csv/route.ts',
            `export async function GET(req: Request) {
               const read = await apiReadContext(req);
               return new Response('a,b', { headers: { 'Content-Disposition': 'attachment' } });
             }`,
          ],
        ]),
      ),
    ).toEqual(['plant/export.csv/route.ts']);
  });
});
