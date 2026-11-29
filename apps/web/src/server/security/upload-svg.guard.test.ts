import { readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { gzipSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { uploadKindsForIsbnFile, type SupportedFileKind } from '@/lib/books/isbn-extract';
import { DOCUMENT_BUCKET_MIME_ALLOWLISTS } from '@/lib/file-signature';
import { SNIFFER_GATED_BUCKET_MIME_ALLOWLISTS, sniffImage } from '@/lib/image-signature';
import { PO_SCAN_KINDS, poImportFileCheck } from '@/lib/po-imports/file-check';
import { PO_IMPORT_SCAN_MIME_TYPES, PO_IMPORT_UPLOAD_MIME_EXTENSIONS } from '@/lib/po-imports/mime';
import {
  inspectUpload,
  MIME_FOR_UPLOAD_KIND,
  uploadKindsForMimes,
  type UploadKind,
} from '@/lib/upload-inspect';

/**
 * Security invariant (part 6, stage 6d): NO UPLOAD PATH TAKES AN SVG. An SVG
 * is a picture that can carry script, so it is no kind the checks know, no
 * bucket pin or path MIME set names it, and its bytes are refused by every
 * accept list a path passes to the check. A path that reads text (a CSV or a
 * text list of ISBNs, parsed and never stored as a picture) may take its
 * bytes as text, never as a picture.
 *
 * The lists are read where they are kept (the bucket pins, the path MIME
 * sets, the ISBN and PO import kinds), and every literal `accept: [...]` in
 * the website's sources is found by a walk, so a new path is covered too.
 *
 * Fixtures are tiny made-up SVGs built here (the repository is public).
 */

const WEB_SRC = path.resolve(__dirname, '../..');
const REPO = path.resolve(WEB_SRC, '../../..');

const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>';
const SVGS: Record<string, Uint8Array> = {
  'an SVG': Buffer.from(svg),
  'an SVG with an XML declaration': Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n${svg}`),
  'an SVG with a byte order mark and a doctype': Buffer.from(
    `﻿<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x">${svg}`,
  ),
  'an SVG in capitals after white space and a comment': Buffer.from(
    `\n  <!-- drawn -->\n${svg.toUpperCase()}`,
  ),
  'a gzipped SVG': gzipSync(Buffer.from(svg)),
  'an SVG whose first bytes read as an AVIF brand': Buffer.from(`<!--ftypavif-->${svg}`),
  'a gzipped SVG whose header reads as an AVIF brand': Buffer.concat([
    Buffer.from([0x1f, 0x8b, 0x08, 0x04]),
    Buffer.from('ftypavif', 'latin1'),
    Buffer.alloc(0x6669),
    gzipSync(Buffer.from(svg)).subarray(10),
  ]),
};

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== 'test') out.push(...sourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/** Every literal `accept: [...]` list of kinds in the website's sources. */
function literalAcceptLists(): Array<{ file: string; kinds: UploadKind[] }> {
  const known = new Set(Object.keys(MIME_FOR_UPLOAD_KIND));
  const lists: Array<{ file: string; kinds: UploadKind[] }> = [];
  for (const file of sourceFiles(WEB_SRC)) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\baccept:\s*\[([^\]]*)\]/g)) {
      const kinds = [...m[1]!.matchAll(/'([a-z0-9]+)'/g)].map((k) => k[1]!);
      if (kinds.length > 0 && kinds.every((k) => known.has(k))) {
        lists.push({ file: path.relative(REPO, file), kinds: kinds as UploadKind[] });
      }
    }
  }
  return lists;
}

function everyAcceptList(): Array<{ from: string; kinds: readonly UploadKind[] }> {
  return [
    ...Object.entries(SNIFFER_GATED_BUCKET_MIME_ALLOWLISTS).map(([bucket, mimes]) => ({
      from: `bucket ${bucket}`,
      kinds: uploadKindsForMimes(mimes),
    })),
    ...Object.entries(DOCUMENT_BUCKET_MIME_ALLOWLISTS).map(([bucket, mimes]) => ({
      from: `bucket ${bucket}`,
      kinds: uploadKindsForMimes(mimes),
    })),
    { from: 'PO scan', kinds: PO_SCAN_KINDS },
    ...['scan', 'pdf', 'csv'].map((source) => ({
      from: `PO import ${source}`,
      kinds: poImportFileCheck(source).accept,
    })),
    ...(['pdf', 'docx', 'xlsx', 'csv', 'txt', 'image'] as SupportedFileKind[]).map((kind) => ({
      from: `ISBN file ${kind}`,
      kinds: uploadKindsForIsbnFile(kind),
    })),
    ...literalAcceptLists().map(({ file, kinds }) => ({ from: file, kinds })),
  ];
}

describe('no upload path takes an SVG', () => {
  it('no kind the checks know is an SVG, and no SVG type maps to one', () => {
    for (const mime of Object.values(MIME_FOR_UPLOAD_KIND)) expect(mime).not.toMatch(/svg/i);
    expect(uploadKindsForMimes(['image/svg+xml'])).toEqual([]);
  });

  it('no bucket pin or path MIME set names an SVG type', () => {
    const named = [
      ...Object.values(SNIFFER_GATED_BUCKET_MIME_ALLOWLISTS).flat(),
      ...Object.values(DOCUMENT_BUCKET_MIME_ALLOWLISTS).flat(),
      ...Object.keys(PO_IMPORT_UPLOAD_MIME_EXTENSIONS),
      ...PO_IMPORT_SCAN_MIME_TYPES,
    ];
    for (const mime of named) expect(mime).not.toMatch(/svg/i);
  });

  it('the walk finds the literal accept lists (so an empty walk cannot pass)', () => {
    expect(literalAcceptLists().length).toBeGreaterThanOrEqual(8);
  });

  it('no picture sniffer names an SVG a picture', () => {
    for (const [label, bytes] of Object.entries(SVGS)) {
      const sniffed = sniffImage(bytes);
      // The sniffer may read a lookalike's first bytes as a brand; the check
      // below is what refuses it.
      if (sniffed) expect(['avif', 'heic'], label).toContain(sniffed.kind);
    }
  });

  it('every accept list refuses SVG bytes, and a text path takes them only as text', () => {
    for (const { from, kinds } of everyAcceptList()) {
      for (const [label, bytes] of Object.entries(SVGS)) {
        for (const pdfHeader of ['at_start', 'in_first_kilobyte'] as const) {
          const out = inspectUpload(bytes, { accept: kinds, pdfHeader });
          if (kinds.includes('text') && out.ok) {
            expect(out, `${from}: ${label}`).toMatchObject({ kind: 'text', mime: 'text/plain' });
          } else {
            expect(out.ok, `${from}: ${label}`).toBe(false);
          }
        }
      }
    }
  });

  it('no migration lets a bucket take an SVG type', () => {
    const dir = path.join(REPO, 'supabase/migrations');
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql'));
    expect(files.length).toBeGreaterThan(400);
    for (const f of files)
      expect(readFileSync(path.join(dir, f), 'utf8'), f).not.toMatch(/image\/svg\+xml/i);
  });

  it('the local stack config names an SVG type nowhere but the one org-logos line still to be removed', () => {
    // The local stack (supabase/config.toml) lists image/svg+xml for org-logos,
    // which the hosted bucket (migration 0046) and the pin above do not. That
    // one line is to be removed; until then it is the only one allowed, and
    // after it is gone none is.
    const KNOWN =
      'buckets.org-logos.allowed_mime_types = ["image/png", "image/jpeg", "image/webp", "image/svg+xml"]';
    const lines = readFileSync(path.join(REPO, 'supabase/config.toml'), 'utf8')
      .split('\n')
      .filter((line) => /svg/i.test(line));
    for (const line of lines) expect(line.trim()).toBe(KNOWN);
  });
});
