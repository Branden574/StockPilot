import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The known-malware scan's card on the console's Security page (stage 6e-2,
 * record only): each state of the settings, the seven days by verdict, the
 * ceilings called out, and the newest virus library with its warning past
 * three days. Made-up counts and dates only.
 */

const h = vi.hoisted(() => ({ env: { UPLOAD_SCANNER_URL: '', UPLOAD_SCANNER_SECRET: '' }, rpc: vi.fn() }));
vi.mock('@/lib/env', () => ({ env: h.env }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    rpc: (...args: unknown[]) => ({ abortSignal: () => h.rpc(...args) }),
  }),
}));

import { reportError } from '@/lib/error-reporter';
import {
  readUploadScanCard,
  readUploadScanSummary,
  type UploadScanCardView,
  type UploadScanSummary,
} from '@/server/services/platform/upload-scans';

import { UPLOAD_SCAN_CARD_WORDS, UploadScanCardBody } from './platform-upload-scan-card';

const NOW = Date.parse('2026-11-30T12:00:00Z');
/** A dull made-up value under a neutral name (secret-shaped-fixtures.guard.test.ts). */
const SHARED_VALUE = 'abcdefghijklmnopqrstuvwxyz0123456789';

function summary(extra: Partial<UploadScanSummary> = {}): UploadScanSummary {
  return {
    verdicts: { clean: 140, found: 1, unscannable: 12, not_scanned: 9 },
    reasons: [
      { verdict: 'unscannable', reason: 'type_not_supported', count: 10 },
      { verdict: 'not_scanned', reason: 'global_ceiling', count: 5 },
      { verdict: 'not_scanned', reason: 'organization_ceiling', count: 4 },
      { verdict: 'unscannable', reason: 'macros', count: 2 },
    ],
    newestLibraryDate: '2026-11-29T08:51:00.000Z',
    ...extra,
  };
}

const show = (view: UploadScanCardView) => render(<UploadScanCardBody view={view} now={NOW} />);
const slot = (name: string) => document.querySelector(`[data-slot="${name}"]`);

afterEach(() => {
  cleanup();
  h.env.UPLOAD_SCANNER_URL = '';
  h.env.UPLOAD_SCANNER_SECRET = '';
});

describe('the card', () => {
  it('always says it only records', () => {
    show({ state: 'off' });
    expect(screen.getByRole('heading', { name: 'Known-malware scan' })).toBeTruthy();
    expect(screen.getByText(UPLOAD_SCAN_CARD_WORDS.recordOnly)).toBeTruthy();
  });

  it('not configured: says so, and nothing else', () => {
    show({ state: 'off' });
    expect(slot('upload-scan-state')?.textContent).toBe(UPLOAD_SCAN_CARD_WORDS.off);
    expect(slot('upload-scan-verdicts')).toBeNull();
    expect(slot('upload-scan-library')).toBeNull();
  });

  it('misconfigured: what is wrong in words (never a value), and the record below', () => {
    show({ state: 'misconfigured', problem: 'address_not_https', summary: summary() });
    expect(slot('upload-scan-state')?.textContent).toBe(
      'Set, but not usable: the address is not https. Each file is recorded as not scanned until this is fixed.',
    );
    expect(slot('upload-scan-verdicts')).not.toBeNull();
  });

  it('on: the seven days by verdict', () => {
    show({ state: 'on', summary: summary() });
    const text = slot('upload-scan-verdicts')?.textContent ?? '';
    expect(text).toBe('Clean140Found1Unscannable12Not scanned9');
  });

  it('the ceilings are called out, everyone’s as a status', () => {
    show({ state: 'on', summary: summary() });
    expect(slot('upload-scan-global-ceiling')?.textContent).toBe(
      'The daily ceiling for everyone was reached: 5 files were not scanned.',
    );
    expect(slot('upload-scan-global-ceiling')?.getAttribute('role')).toBe('status');
    expect(slot('upload-scan-organization-ceiling')?.textContent).toBe(
      'An organization reached its own daily ceiling: 4 files were not scanned.',
    );
    const reasons = [...(slot('upload-scan-reasons')?.querySelectorAll('li') ?? [])].map((li) => li.textContent);
    expect(reasons).toEqual([
      'Unscannable, type_not_supported: 10',
      'Not scanned, the daily ceiling for everyone was reached: 5',
      'Not scanned, one organization’s daily ceiling was reached: 4',
      'Unscannable, macros: 2',
    ]);
  });

  it('no ceiling reached: no ceiling line', () => {
    show({ state: 'on', summary: summary({ reasons: [] }) });
    expect(slot('upload-scan-global-ceiling')).toBeNull();
    expect(slot('upload-scan-organization-ceiling')).toBeNull();
    expect(slot('upload-scan-reasons')).toBeNull();
  });

  it('the newest library: its date and age, and no warning up to three days', () => {
    show({ state: 'on', summary: summary() });
    expect(slot('upload-scan-library')?.textContent).toBe('Newest virus library: 2026-11-29 (1 day old).');
    expect(slot('upload-scan-library-old')).toBeNull();
    cleanup();
    show({ state: 'on', summary: summary({ newestLibraryDate: '2026-11-27T12:00:00.000Z' }) });
    expect(slot('upload-scan-library-old')).toBeNull();
  });

  it('a library older than three days: a plain warning', () => {
    show({ state: 'on', summary: summary({ newestLibraryDate: '2026-11-26T08:00:00.000Z' }) });
    expect(slot('upload-scan-library')?.textContent).toBe('Newest virus library: 2026-11-26 (4 days old).');
    expect(slot('upload-scan-library-old')?.textContent).toMatch(/^The virus library is more than 3 days old/);
    expect(slot('upload-scan-library-old')?.getAttribute('role')).toBe('status');
  });

  it('nothing scanned yet, and no library date yet', () => {
    show({
      state: 'on',
      summary: { verdicts: { clean: 0, found: 0, unscannable: 0, not_scanned: 0 }, reasons: [], newestLibraryDate: null },
    });
    expect(slot('upload-scan-none')?.textContent).toBe(UPLOAD_SCAN_CARD_WORDS.none);
    expect(slot('upload-scan-library')?.textContent).toBe(UPLOAD_SCAN_CARD_WORDS.noLibrary);
  });

  it('a record that could not be read says so', () => {
    show({ state: 'on', summary: null });
    expect(slot('upload-scan-unreadable')?.textContent).toBe(UPLOAD_SCAN_CARD_WORDS.unreadable);
  });

  it('the card has no link, no button and no picture: nothing that leads to a file', () => {
    show({ state: 'on', summary: summary() });
    const card = slot('platform-upload-scan')!;
    expect(card.querySelectorAll('a, button, img, form, input').length).toBe(0);
  });
});

describe('its read', () => {
  it('not configured: reads nothing', async () => {
    expect(await readUploadScanCard()).toEqual({ state: 'off' });
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it('configured: the summary of the last seven days, read strictly', async () => {
    h.env.UPLOAD_SCANNER_URL = 'https://scanner.example.com';
    h.env.UPLOAD_SCANNER_SECRET = SHARED_VALUE;
    h.rpc.mockResolvedValueOnce({
      data: {
        rows: [
          { verdict: 'clean', reason: null, count: 3 },
          { verdict: 'not_scanned', reason: 'global_ceiling', count: 2 },
        ],
        newest_library_date: '2026-11-29T08:51:00+00:00',
      },
      error: null,
    });
    expect(await readUploadScanCard()).toEqual({
      state: 'on',
      summary: {
        verdicts: { clean: 3, found: 0, unscannable: 0, not_scanned: 2 },
        reasons: [{ verdict: 'not_scanned', reason: 'global_ceiling', count: 2 }],
        newestLibraryDate: '2026-11-29T08:51:00.000Z',
      },
    });
    expect(h.rpc).toHaveBeenCalledWith('upload_scan_summary', { p_days: 7 });
  });

  it('a failed read or a shape it does not take: null, and one warning', async () => {
    h.env.UPLOAD_SCANNER_URL = 'https://scanner.example.com';
    h.env.UPLOAD_SCANNER_SECRET = SHARED_VALUE;
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: '42883', message: 'no such function' } });
    expect(await readUploadScanCard()).toEqual({ state: 'on', summary: null });
    h.rpc.mockResolvedValueOnce({ data: { rows: [{ verdict: 'safe', reason: null, count: 1 }] }, error: null });
    expect(await readUploadScanCard()).toEqual({ state: 'on', summary: null });
    expect(vi.mocked(reportError)).toHaveBeenCalledTimes(2);
  });

  it('the reader refuses what is not the contract', () => {
    expect(readUploadScanSummary(null)).toBeNull();
    expect(readUploadScanSummary({ rows: 'x' })).toBeNull();
    expect(readUploadScanSummary({ rows: [{ verdict: 'clean', reason: null, count: -1 }] })).toBeNull();
    expect(readUploadScanSummary({ rows: [{ verdict: 'clean', reason: 'Bad Reason', count: 1 }] })).toBeNull();
    expect(readUploadScanSummary({ rows: [], newest_library_date: 'yesterday' })).toBeNull();
    expect(readUploadScanSummary({ rows: [] })).toEqual({
      verdicts: { clean: 0, found: 0, unscannable: 0, not_scanned: 0 },
      reasons: [],
      newestLibraryDate: null,
    });
  });
});
