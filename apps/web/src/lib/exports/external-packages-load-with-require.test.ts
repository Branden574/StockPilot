// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

// RULE: every package named in next.config's serverExternalPackages is loaded by
// Node at run time with require(), not bundled. A package that is CommonJS and
// requires a dependency that is an ES module only (no CommonJS build) then fails
// with ERR_REQUIRE_ESM wherever require() of an ES module is not available.
// Production hit this on exceljs (2026-12): both Excel export routes answered 500.
// Local Node 22+ allows require of an ES module by default, so the build, the dev
// server and every test passed. This test turns that off for a child process.

const WEB_DIR = path.resolve(__dirname, '../../..');
const NO_REQUIRE_ESM = '--no-experimental-require-module';

function externalPackages(): string[] {
  const source = readFileSync(path.join(WEB_DIR, 'next.config.ts'), 'utf8');
  const match = /serverExternalPackages:\s*\[([^\]]*)\]/.exec(source);
  if (!match) throw new Error('serverExternalPackages not found in next.config.ts');
  return [...match[1]!.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]!);
}

function run(code: string) {
  return spawnSync(process.execPath, [NO_REQUIRE_ESM, '-e', code], {
    cwd: WEB_DIR,
    encoding: 'utf8',
    timeout: 30_000,
  });
}

describe('packages loaded by Node at run time load with require() when require of an ES module is off', () => {
  it('this Node knows the flag the checks below rely on', () => {
    const probe = run('process.exit(0)');
    // A Node that does not know the flag exits 9 ("bad option"): fail, never skip.
    expect(probe.stderr).not.toMatch(/bad option/);
    expect(probe.status).toBe(0);
  });

  it('serverExternalPackages is read from the config and is not empty', () => {
    expect(externalPackages().length).toBeGreaterThan(0);
  });

  for (const pkg of externalPackages()) {
    it(`require('${pkg}') succeeds`, () => {
      const r = run(`require(${JSON.stringify(pkg)})`);
      expect(r.stderr).not.toMatch(/ERR_REQUIRE_ESM/);
      expect(r.status).toBe(0);
    }, 35_000);
  }

  it('exceljs writes a workbook with a conditional-formatting rule (the path that uses uuid)', () => {
    const r = run(`
      const ExcelJS = require('exceljs');
      (async () => {
        const wb = new ExcelJS.Workbook();
        const ws = wb.addWorksheet('Items');
        ws.addRow(['Name', 'Qty']);
        ws.addRow(['Widget', 3]);
        ws.addConditionalFormatting({
          ref: 'B2:B2',
          rules: [{ type: 'dataBar', priority: 1, cfvo: [{ type: 'min' }, { type: 'max' }], color: { argb: 'FF638EC6' }, gradient: false }],
        });
        const buf = await wb.xlsx.writeBuffer();
        if (!buf || buf.byteLength < 100) throw new Error('empty workbook');
      })().catch((e) => { console.error(e); process.exit(1); });
    `);
    expect(r.stderr).not.toMatch(/ERR_REQUIRE_ESM/);
    expect(r.status).toBe(0);
  }, 35_000);
});
