import { describe, expect, it, vi } from 'vitest';

import { toCsv } from '../csv';
import { getExportField, type InventoryExportFieldKey } from './field-registry';
import { toInventoryCsv } from './export-csv';
import { inventoryCsvHeadings, inventoryCsvRowLine } from './export-csv';
import { streamCsvPages, type CsvPage } from './csv-stream';
import type { InventoryExportSourceRow } from './source-row';

const KEYS: InventoryExportFieldKey[] = ['name', 'sku', 'barcode', 'quantity_on_hand', 'category', 'status'];
const fields = KEYS.map((k) => getExportField(k)!);

function makeRow(i: number, overrides: Partial<InventoryExportSourceRow> = {}): InventoryExportSourceRow {
  const n = String(i).padStart(5, '0');
  return {
    id: `id-${n}`,
    itemType: 'product',
    name: `Sample item ${n}, "quoted"`,
    sku: `SKU-${n}`,
    barcode: `4000${n}`,
    status: 'active',
    quantityOnHand: i % 13,
    reorderPoint: 0,
    reorderQuantity: 0,
    unitCost: 1.5,
    retailPrice: 3,
    category: 'Sample category',
    primaryLocation: '',
    supplier: '',
    warehouse: 'Main',
    charter: 'Generic',
    trackingType: 'none',
    author: '',
    isbn: '',
    grade: '',
    rackNumber: '',
    rackRow: '',
    crateColor: '',
    crateNumber: '',
    rackLabel: '',
    crateLabel: '',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-02T00:00:00Z',
    image: null,
    legacyRawBookFields: { grade: '', rackNumber: '', rackRow: '', crateColor: '', crateNumber: '' },
    ...overrides,
  };
}

const rowsOf = (n: number, mk: (i: number) => InventoryExportSourceRow = makeRow) =>
  Array.from({ length: n }, (_, i) => mk(i));

/** Pages of `size` rows with cursor = start index, the way a keyset read hands them over. */
function pager(all: InventoryExportSourceRow[], size = 1000) {
  const page = (from: number): CsvPage<InventoryExportSourceRow> => ({
    rows: all.slice(from, from + size),
    next: from + size < all.length || all.slice(from, from + size).length === size ? String(from + size) : null,
  });
  const readPage = vi.fn(async (cursor: string) => page(Number(cursor)));
  return { first: page(0), readPage };
}

const headings = inventoryCsvHeadings(fields, 'other');
const base = (all: InventoryExportSourceRow[], over: Record<string, unknown> = {}) => {
  const p = pager(all);
  return {
    p,
    opts: {
      headerLine: headings.join(','),
      rowLine: (r: InventoryExportSourceRow) => inventoryCsvRowLine(fields, headings, r),
      firstPage: p.first,
      readPage: p.readPage,
      total: all.length,
      limit: 100_000,
      deadlineAt: Date.now() + 60_000,
      ...over,
    },
  };
};

async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
  return await new Response(stream).text();
}

describe('streamCsvPages: a complete file is exactly what toInventoryCsv gives', () => {
  it.each([0, 1, 999, 1000])('byte-for-byte for %i rows (one page)', async (n) => {
    const all = rowsOf(n);
    const { opts } = base(all);
    const streamed = await readAll(streamCsvPages(opts));
    expect(streamed).toBe(toInventoryCsv({ fields, rows: all, itemTypeKind: 'other' }));
  });

  it('byte-for-byte for a 2,500-row walk against the buffered reference', async () => {
    const all = rowsOf(2500);
    const { opts, p } = base(all);
    const streamed = await readAll(streamCsvPages(opts));
    const reference = toCsv(
      headings,
      all.map((r) => Object.fromEntries(fields.map((f, i) => [headings[i]!, f.value(r) ?? '']))) as never,
    );
    expect(streamed).toBe(reference);
    expect(streamed).toBe(toInventoryCsv({ fields, rows: all, itemTypeKind: 'other' }));
    expect(p.readPage).toHaveBeenCalledTimes(2);
    expect(Buffer.byteLength(streamed)).toBe(Buffer.byteLength(reference));
  });

  it('a complete file has no trailer: its last line is its last row', async () => {
    const all = rowsOf(1500);
    const { opts } = base(all);
    const text = await readAll(streamCsvPages(opts));
    const lines = text.split('\n');
    expect(lines).toHaveLength(1501);
    expect(lines[1500]).toBe(inventoryCsvRowLine(fields, headings, all[1499]!));
    expect(text).not.toContain('INCOMPLETE');
  });

  it('keeps the formula guard on every streamed row, first page and later pages', async () => {
    const evil = (i: number) =>
      makeRow(i, { name: i % 3 === 0 ? `=HYPERLINK("x",${i})` : i % 3 === 1 ? `@cmd${i}` : `+1-${i}`, sku: `-${i}` });
    const all = rowsOf(2200, evil);
    const { opts } = base(all);
    const text = await readAll(streamCsvPages(opts));
    const dataLines = text.split('\n').slice(1);
    expect(dataLines).toHaveLength(2200);
    for (const line of dataLines) {
      expect(/^"?'[=@+]/.test(line)).toBe(true);
      expect(line.split(',').some((c) => /^-\d+$/.test(c))).toBe(false);
    }
  });

  it('reads the next page only when the reader asks for it', async () => {
    const all = rowsOf(3500);
    const { opts, p } = base(all);
    const reader = new Response(streamCsvPages(opts)).body!.getReader();
    await reader.read();
    await new Promise((r) => setTimeout(r, 20));
    expect(p.readPage.mock.calls.length).toBeLessThanOrEqual(1);
    await reader.cancel();
  });
});

describe('streamCsvPages: the stated limit', () => {
  const limitLine = (limit: number, total: number) =>
    `"# INCOMPLETE: stopped at ${limit.toLocaleString('en-US')} rows. ${total.toLocaleString('en-US')} rows matched. Narrow the filters and export again."`;

  it('stops at the limit with one line and closes normally', async () => {
    const all = rowsOf(2600);
    const { opts } = base(all, { limit: 1500 });
    const res = new Response(streamCsvPages(opts));
    const text = await res.text();
    const lines = text.split('\n');
    expect(lines).toHaveLength(1 + 1500 + 1);
    expect(lines[lines.length - 1]).toBe(limitLine(1500, 2600));
    expect(lines[1500]).toBe(inventoryCsvRowLine(fields, headings, all[1499]!));
  });

  it('a set of exactly the limit is complete: no line', async () => {
    const all = rowsOf(2000);
    const { opts } = base(all, { limit: 2000 });
    const text = await readAll(streamCsvPages(opts));
    expect(text).toBe(toInventoryCsv({ fields, rows: all, itemTypeKind: 'other' }));
  });

  it('one row over the limit says so', async () => {
    const all = rowsOf(2001);
    const { opts } = base(all, { limit: 2000 });
    const lines = (await readAll(streamCsvPages(opts))).split('\n');
    expect(lines).toHaveLength(1 + 2000 + 1);
    expect(lines[lines.length - 1]).toBe(limitLine(2000, 2001));
  });

  it('never writes more than the limit when rows were added after the count', async () => {
    const all = rowsOf(2600);
    const { opts } = base(all, { limit: 1500, total: 1200 });
    const lines = (await readAll(streamCsvPages(opts))).split('\n');
    expect(lines).toHaveLength(1 + 1500 + 1);
    expect(lines[lines.length - 1]).toContain('INCOMPLETE: stopped at 1,500 rows');
  });
});

describe('streamCsvPages: a read that does not finish', () => {
  const failLine = (written: number, total: number) =>
    `"# INCOMPLETE: this file stops after ${written.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} rows because the read did not finish. Export again."`;

  async function drain(stream: ReadableStream<Uint8Array>) {
    const reader = new Response(stream).body!.getReader();
    const dec = new TextDecoder();
    let text = '';
    let error: unknown = null;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        text += dec.decode(value, { stream: true });
      }
    } catch (e) {
      error = e;
    }
    return { text, error };
  }

  it('a later page fails: the line is written, then the reader REJECTS', async () => {
    const all = rowsOf(3000);
    const { opts, p } = base(all);
    p.readPage.mockImplementation(async (c: string) => {
      if (c === '2000') throw new Error('page read failed');
      return { rows: all.slice(Number(c), Number(c) + 1000), next: String(Number(c) + 1000) };
    });
    const { text, error } = await drain(streamCsvPages(opts));
    expect(error).toBeInstanceOf(Error);
    const lines = text.split('\n');
    expect(lines[lines.length - 1]).toBe(failLine(2000, 3000));
    expect(lines).toHaveLength(1 + 2000 + 1);
  });

  it('the browser read (blob) rejects, so no file is saved', async () => {
    const all = rowsOf(3000);
    const { opts, p } = base(all);
    p.readPage.mockRejectedValue(new Error('down'));
    await expect(new Response(streamCsvPages(opts)).blob()).rejects.toBeTruthy();
  });

  it('a deadline that has passed ends the file the same way and reads nothing more', async () => {
    const all = rowsOf(3000);
    let t = 1_000;
    const { opts, p } = base(all, { deadlineAt: 5_000, now: () => t });
    const reader = new Response(streamCsvPages(opts)).body!.getReader();
    const dec = new TextDecoder();
    let text = dec.decode((await reader.read()).value);
    t = 6_000;
    let error: unknown = null;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        text += dec.decode(value);
      }
    } catch (e) {
      error = e;
    }
    expect(error).toBeTruthy();
    expect(p.readPage).not.toHaveBeenCalled();
    expect(text.split('\n').pop()).toBe(failLine(1000, 3000));
  });

  it('cancel stops all further reads', async () => {
    const all = rowsOf(9000);
    const { opts, p } = base(all);
    const reader = new Response(streamCsvPages(opts)).body!.getReader();
    await reader.read();
    await reader.cancel();
    const calls = p.readPage.mock.calls.length;
    await new Promise((r) => setTimeout(r, 30));
    expect(p.readPage.mock.calls.length).toBe(calls);
  });

  it('an aborted request signal stops further reads', async () => {
    const all = rowsOf(9000);
    const ac = new AbortController();
    const { opts, p } = base(all, { signal: ac.signal });
    const reader = new Response(streamCsvPages(opts)).body!.getReader();
    await reader.read();
    ac.abort();
    try {
      for (let i = 0; i < 20; i++) if ((await reader.read()).done) break;
    } catch {
      /* closed or errored: either way the loop must stop */
    }
    expect(p.readPage.mock.calls.length).toBeLessThanOrEqual(1);
  });
});

describe('streamCsvPages: a client that goes away while a page is being read', () => {
  /** A page read that has not answered; settle it later with the returned functions. */
  function stalled() {
    let resolve!: (p: CsvPage<InventoryExportSourceRow>) => void;
    let reject!: (e: unknown) => void;
    const pending = new Promise<CsvPage<InventoryExportSourceRow>>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { pending, resolve, reject };
  }

  it('cancelling a reader that waits on a stalled page settles the wait at once', async () => {
    const all = rowsOf(3000);
    const s = stalled();
    const { opts } = base(all, { readPage: vi.fn(() => s.pending) });
    const reader = streamCsvPages(opts).getReader();
    await reader.read(); // header + first page
    const waiting = reader.read(); // the next page read is stalled
    await new Promise((r) => setTimeout(r, 5));
    await reader.cancel();
    const outcome = await Promise.race([
      waiting.then(() => 'settled', () => 'settled'),
      new Promise((r) => setTimeout(() => r('stuck'), 200)),
    ]);
    expect(outcome).toBe('settled');
  });

  it('an aborted request signal settles a read that waits on a stalled page and ends the stream', async () => {
    const all = rowsOf(3000);
    const s = stalled();
    const ac = new AbortController();
    const { opts } = base(all, { readPage: vi.fn(() => s.pending), signal: ac.signal });
    const reader = streamCsvPages(opts).getReader();
    await reader.read();
    const waiting = reader.read();
    await new Promise((r) => setTimeout(r, 5));
    ac.abort();
    const outcome = await Promise.race([
      waiting.then((r) => (r.done ? 'done' : 'chunk'), () => 'errored'),
      new Promise((r) => setTimeout(() => r('stuck'), 200)),
    ]);
    expect(outcome).toBe('done');
  });

  it('a page that fails or answers after the client left leaves no unhandled rejection', async () => {
    const seen: unknown[] = [];
    const onRejection = (e: unknown) => seen.push(e);
    process.on('unhandledRejection', onRejection);
    try {
      for (const settle of ['reject', 'resolve'] as const) {
        const all = rowsOf(3000);
        const s = stalled();
        const reportFailure = vi.fn();
        const { opts } = base(all, { readPage: vi.fn(() => s.pending), onFailure: reportFailure });
        const reader = streamCsvPages(opts).getReader();
        await reader.read();
        void reader.read().catch(() => {});
        await new Promise((r) => setTimeout(r, 5));
        await reader.cancel();
        if (settle === 'reject') s.reject(new Error('socket hang up'));
        else s.resolve({ rows: rowsOf(1000), next: '2000' });
        await new Promise((r) => setTimeout(r, 20));
        // the client left: a failed read is not a failure of the export
        expect(reportFailure).not.toHaveBeenCalled();
      }
      await new Promise((r) => setTimeout(r, 20));
      expect(seen).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });

  it('no page is read after the client left', async () => {
    const all = rowsOf(9000);
    const { opts, p } = base(all);
    const reader = streamCsvPages(opts).getReader();
    await reader.read();
    await reader.cancel();
    const calls = p.readPage.mock.calls.length;
    await new Promise((r) => setTimeout(r, 30));
    expect(p.readPage.mock.calls.length).toBe(calls);
  });
});
