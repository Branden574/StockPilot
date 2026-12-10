import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { xlsxBufferToCsv } from '@/lib/xlsx-to-csv';

/**
 * exceljs 4.4.0 asks for unzipper ^0.10.11; the root override takes
 * unzipper 0.12 (N95, Dependabot #177, zip slip). Only exceljs's STREAMING
 * reader (`stream.xlsx.WorkbookReader`) calls unzipper. With 0.12.5 that
 * reader fails on a workbook exceljs itself wrote about 6 times in 10
 * ("Cannot read properties of undefined (reading 'sheets')"; 0.10.14 failed
 * about 1 time in 20), so the app must keep to `workbook.xlsx.load`,
 * `workbook.xlsx.read` and `writeBuffer`, which use jszip. Made-up data only.
 */
async function makeWorkbook(): Promise<Buffer> {
  const ExcelJS = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Items');
  ws.addRow(['sku', 'name', 'qty']);
  ws.addRow(['TST-001', 'Sample widget', 4]);
  ws.addRow(['TST-002', 'Sample gadget', 9]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.next',
  '.expo',
  '.turbo',
  'dist',
  'build',
  'coverage',
  'ios',
  'android',
  '.git',
]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return SKIP_DIRS.has(name) ? [] : sourceFiles(p);
    return /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(name) && !/\.test\.[cm]?[jt]sx?$/.test(name)
      ? [p]
      : [];
  });
}

describe('xlsx read and write with unzipper 0.12 under exceljs', () => {
  it('writes a workbook and reads it back with the app reader', async () => {
    const buf = await makeWorkbook();
    expect(buf.subarray(0, 2).toString('latin1')).toBe('PK');
    const csv = await xlsxBufferToCsv(buf);
    expect(csv).toContain('TST-001');
    expect(csv).toContain('Sample gadget');
    expect(csv).toContain('9');
  });

  it('round-trips through workbook.xlsx.read on a stream too', async () => {
    const ExcelJS = await import('exceljs');
    const { Readable } = await import('node:stream');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.read(Readable.from([await makeWorkbook()]));
    const ws = wb.getWorksheet('Items');
    expect(ws?.getRow(2).getCell(2).value).toBe('Sample widget');
    expect(ws?.getRow(3).getCell(3).value).toBe(9);
  });

  it("does not use exceljs's streaming reader (the only code that calls unzipper)", () => {
    // Every app and package in the repository, not only the web source: a
    // phone, script or shared-package caller would reach unzipper too. Any
    // quote style, and dynamic import() or require() of unzipper.
    const repo = join(__dirname, '..', '..', '..', '..');
    const roots = ['apps', 'packages', 'scripts']
      .map((d) => join(repo, d))
      .filter((d) => {
        try {
          return statSync(d).isDirectory();
        } catch {
          return false;
        }
      });
    expect(roots.length).toBeGreaterThan(0);
    const users = roots
      .flatMap((r) => sourceFiles(r))
      .filter((f) =>
        /WorkbookReader|stream\s*\.\s*xlsx|['"`]unzipper(\/[^'"`]*)?['"`]/.test(
          readFileSync(f, 'utf8'),
        ),
      );
    expect(users).toEqual([]);
  });
});

describe('the web build leaves exceljs to Node (N95)', () => {
  // unzipper 0.12 (under exceljs) has an S3 helper that requires
  // @aws-sdk/client-s3 inside a function nobody calls. Bundled, the build
  // still had to resolve it and failed (CI Build on #1065, 2026-12-10).
  // Loaded by Node at run time, the require only runs if the helper is called.
  it('next.config.ts lists exceljs in serverExternalPackages', () => {
    const config = readFileSync(join(__dirname, '..', '..', 'next.config.ts'), 'utf8');
    expect(config).toMatch(/serverExternalPackages:\s*\[[^\]]*'exceljs'[^\]]*\]/);
  });
});
