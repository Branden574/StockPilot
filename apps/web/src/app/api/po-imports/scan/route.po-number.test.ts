import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModuleId } from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { PoImportsService } from '@/server/services/po-imports';

import { POST } from './route';

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/server/services/po-imports', () => ({ PoImportsService: vi.fn() }));

const ctx = {
  organizationId: 'org-1',
  userId: 'u-1',
  role: 'admin' as const,
  supabase: {} as never,
  mfaRequired: false,
  mfaSatisfied: true,
  enabledModules: new Set<ModuleId>(),
};

function pdf(name: string): File {
  return new File([new Uint8Array(16)], name, { type: 'application/pdf' });
}

let createFromScan: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(withApiContext).mockResolvedValue(ctx as never);
  vi.mocked(checkRateLimit).mockResolvedValue({
    allowed: true,
    count: 1,
    resetAt: Date.now() + 60_000,
  });
  let n = 0;
  createFromScan = vi.fn(async () => ({
    id: `imp-${(n += 1)}`,
    duplicateOf: null,
    lowConfidenceLines: 0,
  }));
  vi.mocked(PoImportsService).mockImplementation(function () {
    return { createFromScan } as never;
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(withApiContext).mockResolvedValue(ctx as never);
  vi.mocked(checkRateLimit).mockResolvedValue({
    allowed: true,
    count: 1,
    resetAt: Date.now() + 60_000,
  });
  let n = 0;
  createFromScan = vi.fn(async () => ({
    id: `imp-${(n += 1)}`,
    duplicateOf: null,
    lowConfidenceLines: 0,
  }));
  vi.mocked(PoImportsService).mockImplementation(function () {
    return { createFromScan } as never;
  });
});

function req(files: File[], fields: Record<string, string>): Request {
  const fd = new FormData();
  for (const f of files) fd.append('file', f);
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return new Request('https://test.local/api/po-imports/scan', { method: 'POST', body: fd });
}

describe('scan route: the typed PO number', () => {
  it('passes a trimmed typed number to the service', async () => {
    const res = await POST(req([pdf('a.pdf')], { poNumber: '  XYZ-777 ' }) as never);
    expect(res.status).toBe(200);
    expect((createFromScan.mock.calls[0]![0] as { poNumber: string | null }).poNumber).toBe('XYZ-777');
  });

  it('passes null when the field is absent or blank', async () => {
    await POST(req([pdf('a.pdf')], { poNumber: '   ' }) as never);
    expect((createFromScan.mock.calls[0]![0] as { poNumber: string | null }).poNumber).toBeNull();
  });

  it('refuses a number over 64 characters or with a hidden character, with a plain 400', async () => {
    for (const bad of ['N'.repeat(65), 'AB\u200BC']) {
      const res = await POST(req([pdf('a.pdf')], { poNumber: bad }) as never);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { message: string }).message).toMatch(/at most 64|hidden/);
    }
    expect(createFromScan).not.toHaveBeenCalled();
  });

  it('collapses inner whitespace before it reaches the service', async () => {
    await POST(req([pdf('a.pdf')], { poNumber: 'ABC   123' }) as never);
    expect((createFromScan.mock.calls[0]![0] as { poNumber: string | null }).poNumber).toBe('ABC 123');
  });

  it('refuses one typed number for several separate imports', async () => {
    const res = await POST(
      req([pdf('a.pdf'), pdf('b.pdf')], { poNumber: 'XYZ-777', mode: 'separate', displayNames: '[null,null]' }) as never,
    );
    expect(res.status).toBe(400);
    expect(createFromScan).not.toHaveBeenCalled();
  });
});
