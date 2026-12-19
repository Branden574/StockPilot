import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub, type MockCall, type QueryResult } from '@/test/supabase-mock';

/**
 * A PARSE STARTS ONLY FROM AN IMPORT THAT IS STILL OPEN, AND SAYS SO WHEN IT CANNOT.
 *
 * parseImport reads the import, refuses an approved or cancelled one, and then
 * marks it 'parsing'. An approval (or a cancel) that commits between that read
 * and that write must not be overwritten: the mark is a conditional claim that
 * names the statuses a parse may start from (every one except approved and
 * cancelled, the same set the read refuses and cancel() leaves alone), its
 * result is read, and when no row was claimed the parse stops before it
 * touches a line. The parse's other status writes are read too: the closing
 * write only lands on an import that is still 'parsing', and a write that
 * fails is reported to the person in words, with the import put back to
 * 'failed' when it can be.
 */

const { mockAudit, mockParsePoFile, reportError } = vi.hoisted(() => ({
  mockAudit: vi.fn(async (_event: unknown, _ctx?: unknown) => {}),
  mockParsePoFile: vi.fn(),
  reportError: vi.fn(async (_error: unknown, _context?: unknown) => {}),
}));
vi.mock('./audit', () => ({ audit: mockAudit }));
vi.mock('@/lib/po-parser', () => ({ parsePoFile: mockParsePoFile }));
vi.mock('@/lib/po-scan/extract', () => ({ extractPoFromMedia: vi.fn(), SCAN_MODEL_NAME: 'mock' }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError }));

import { ServiceError } from './context';
import { PoImportsService } from './po-imports';

const IMPORT_ID = 'imp-claim-1';

const CHANGED = 'This import just changed (it may have been approved or cancelled). Reload it to see where it stands.';
const GENERIC = 'An internal error occurred. Please try again.';
const NOT_SAVED = 'The file was read but the result could not be saved. Re-parse the import to try again.';

type Kind = 'claim' | 'failed' | 'closing';
type Answer = QueryResult | 'row';

function kindOf(call: MockCall): Kind {
  const u = call.args[call.methods.indexOf('update')]![0] as Record<string, unknown>;
  if (u.status === 'parsing') return 'claim';
  if (u.status === 'failed') return 'failed';
  return 'closing';
}

const ROW: QueryResult = { data: { id: IMPORT_ID }, error: null };
const MISSED: QueryResult = { data: null, error: null };
const FAILED_WRITE: QueryResult = { data: null, error: { message: 'connection reset by peer' } };

function canonical(lines: unknown[]) {
  return {
    poNumber: 'ABC-000123',
    vendorName: 'Acme',
    poDate: null,
    description: null,
    preparedBy: null,
    workflow: null,
    reason: null,
    comments: null,
    shippingAddress: null,
    contactName: null,
    contactPhone: null,
    totalAmount: null,
    lines,
  };
}

const LINE = {
  lineNumber: 1,
  lineType: 'inventory',
  qtyOrderedOriginal: 2,
  uomOriginal: 'EA',
  description: 'Test Widget',
  unitCost: 5,
  lineTotal: 10,
  vendorItemNumber: 'TW-1',
  vendorProductNumber: null,
  auxiliaryNumber: null,
  coaCode: null,
};

function setup(
  answers: Partial<Record<Kind, Answer>>,
  header: Record<string, unknown> = {},
  download: () => Promise<{ data: unknown; error: unknown }> = async () => ({
    data: bytes('a,b\n1,2\n'),
    error: null,
  }),
) {
  const stub = makeSupabaseStub({
    'po_imports.select': {
      data: {
        id: IMPORT_ID,
        status: 'parsed',
        source_type: 'csv',
        storage_path: 'org-test/po-imports/imp.csv',
        vendor_id: null,
        parsed_json: null,
        ...header,
      },
      error: null,
    },
    'po_imports.update': (call) => {
      const a = answers[kindOf(call)];
      return a === undefined || a === 'row' ? ROW : a;
    },
    'po_import_lines.delete': { data: null, error: null },
    'po_import_lines.insert': { data: null, error: null },
  });
  const downloadSpy = vi.fn(download);
  stub.client.storage.from = vi.fn(() => ({ download: downloadSpy })) as never;
  return { stub, downloadSpy };
}

function bytes(text: string) {
  const buf = Buffer.from(text);
  return {
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  };
}

async function parse(stub: ReturnType<typeof setup>['stub']) {
  return new PoImportsService(makeServiceContext(stub.client) as never).parseImport(IMPORT_ID);
}

async function refusal(stub: ReturnType<typeof setup>['stub']): Promise<ServiceError> {
  try {
    await parse(stub);
  } catch (e) {
    return e as ServiceError;
  }
  throw new Error('the parse did not refuse');
}

/** Every update of po_imports, in order, with the chain that carried it. */
function updates(stub: ReturnType<typeof setup>['stub']) {
  const chains = stub.chainsAll.get('po_imports.update') ?? [];
  const args = stub.chainArgsAll.get('po_imports.update') ?? [];
  return chains.map((methods, i) => {
    const payload = args[i]![methods.indexOf('update')]![0] as Record<string, unknown>;
    return { methods, args: args[i]!, payload, kind: payload.status === 'parsing' ? 'claim' : payload.status === 'failed' ? 'failed' : 'closing' };
  });
}

function filterArgs(u: { methods: string[]; args: unknown[][] }, method: string) {
  return u.methods.flatMap((m, i) => (m === method ? [u.args[i]!] : []));
}

const touchedLines = (stub: ReturnType<typeof setup>['stub']) =>
  (stub.chainsAll.get('po_import_lines.delete') ?? []).length +
  (stub.chainsAll.get('po_import_lines.insert') ?? []).length;

beforeEach(() => {
  vi.clearAllMocks();
  mockParsePoFile.mockReset();
  mockParsePoFile.mockResolvedValue(canonical([LINE]));
});

describe('the claim that starts a parse names the statuses it may start from', () => {
  it('is conditional on the import not being approved or cancelled, and it reads its result', async () => {
    const { stub } = setup({});
    await parse(stub);
    const claim = updates(stub).find((u) => u.kind === 'claim')!;
    expect(filterArgs(claim, 'eq')).toContainEqual(['id', IMPORT_ID]);
    expect(filterArgs(claim, 'not')).toContainEqual(['status', 'in', '(approved,canceled)']);
    expect(claim.methods).toContain('select');
  });

  it.each(['uploaded', 'parsing', 'parsed', 'needs_review', 'failed', 'duplicate'])(
    'an honest parse of an import in %s still runs: the old lines go, the new lines come, the import is parsed again',
    async (status) => {
      const { stub } = setup({}, { status });
      await parse(stub);
      expect(stub.chainsAll.get('po_import_lines.delete')).toHaveLength(1);
      expect(stub.chainsAll.get('po_import_lines.insert')).toHaveLength(1);
      const closing = updates(stub).find((u) => u.kind === 'closing')!;
      expect(closing.payload.status).toBe('needs_review');
      expect(mockAudit).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'po_import.parsed' }),
        expect.anything(),
      );
    },
  );

  it.each(['approved', 'canceled'])('an import already %s is refused before any write', async (status) => {
    const { stub, downloadSpy } = setup({}, { status });
    const e = await refusal(stub);
    expect(e.code).toBe('conflict');
    expect(updates(stub)).toHaveLength(0);
    expect(touchedLines(stub)).toBe(0);
    expect(downloadSpy).not.toHaveBeenCalled();
  });
});

describe('a claim that landed on no row stops the parse before it touches a line', () => {
  it('an approval that committed after the read: a plain sentence, nothing deleted, nothing read, nothing audited', async () => {
    const { stub, downloadSpy } = setup({ claim: MISSED });
    const e = await refusal(stub);
    expect(e).toBeInstanceOf(ServiceError);
    expect(e.code).toBe('conflict');
    expect(e.message).toBe(CHANGED);
    expect(touchedLines(stub)).toBe(0);
    expect(downloadSpy).not.toHaveBeenCalled();
    expect(mockParsePoFile).not.toHaveBeenCalled();
    // The only write is the claim itself: no later status write, so the
    // import is left exactly as the other request left it.
    expect(updates(stub).map((u) => u.kind)).toEqual(['claim']);
    expect(mockAudit).not.toHaveBeenCalled();
  });
});

describe('the opening write reports its error', () => {
  it('a claim the database refused: a try-again answer, the cause kept server-side, nothing deleted', async () => {
    const { stub, downloadSpy } = setup({ claim: FAILED_WRITE });
    const e = await refusal(stub);
    expect(e.code).toBe('internal_error');
    expect(e.message).toBe(GENERIC);
    expect(e.internalDetail).toContain('connection reset');
    expect(touchedLines(stub)).toBe(0);
    expect(downloadSpy).not.toHaveBeenCalled();
    expect(updates(stub).map((u) => u.kind)).toEqual(['claim']);
  });
});

describe('the closing write reports its error and only lands on an import still being parsed', () => {
  it('lands only on an import that is still parsing, and reads its result', async () => {
    const { stub } = setup({});
    await parse(stub);
    const closing = updates(stub).find((u) => u.kind === 'closing')!;
    expect(filterArgs(closing, 'eq')).toContainEqual(['status', 'parsing']);
    expect(closing.methods).toContain('select');
  });

  it('a closing write the database refused: the import is put back to failed with a sentence, and the person is told', async () => {
    const { stub } = setup({ closing: FAILED_WRITE });
    const e = await refusal(stub);
    expect(e.code).toBe('internal_error');
    expect(e.internalDetail).toContain('connection reset');
    const writes = updates(stub);
    expect(writes.map((u) => u.kind)).toEqual(['claim', 'closing', 'failed']);
    expect(writes[2]!.payload).toEqual({ status: 'failed', parse_error: NOT_SAVED });
    expect(filterArgs(writes[2]!, 'eq')).toContainEqual(['status', 'parsing']);
    expect(mockAudit).not.toHaveBeenCalledWith(
      expect.objectContaining({ event: 'po_import.parsed' }),
      expect.anything(),
    );
  });

  it('when that put-back fails too, the parse still reports the failure and the import is left parsing', async () => {
    const { stub } = setup({ closing: FAILED_WRITE, failed: FAILED_WRITE });
    const e = await refusal(stub);
    expect(e.code).toBe('internal_error');
    expect(e.internalDetail).toContain('connection reset');
    expect(updates(stub).map((u) => u.kind)).toEqual(['claim', 'closing', 'failed']);
  });

  it('an import cancelled while it was being read stays cancelled: no parsed status, no audit of a parse, the changed sentence', async () => {
    const { stub } = setup({ closing: MISSED });
    const e = await refusal(stub);
    expect(e.code).toBe('conflict');
    expect(e.message).toBe(CHANGED);
    expect(updates(stub).map((u) => u.kind)).toEqual(['claim', 'closing']);
    expect(mockAudit).not.toHaveBeenCalled();
  });
});

describe('the failed marks of a parse land only on an import still being parsed', () => {
  it('a file that could not be read does not turn a cancelled import into a failed one', async () => {
    const { stub } = setup({}, {}, async () => ({ data: null, error: { message: 'not found' } }));
    await parse(stub);
    const failed = updates(stub).find((u) => u.kind === 'failed')!;
    expect(filterArgs(failed, 'eq')).toContainEqual(['status', 'parsing']);
  });
});
