import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The known-malware scan's card on the console's Security page (stage 6e-2,
 * record only): each state of the settings, the seven days by verdict, the
 * ceilings called out, the record's own daily bound, the newest engine and
 * virus library with its warning past three days, and the record not
 * available yet (migration 0488 not applied). Made-up counts and dates only.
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
    days: 7,
    verdicts: { clean: 140, found: 1, unscannable: 12, not_scanned: 9 },
    reasons: [
      { verdict: 'unscannable', reason: 'type_not_supported', count: 10 },
      { verdict: 'not_scanned', reason: 'global_ceiling', count: 5 },
      { verdict: 'not_scanned', reason: 'organization_ceiling', count: 4 },
      { verdict: 'unscannable', reason: 'macros', count: 2 },
    ],
    newestLibraryDate: '2026-11-29T08:51:00.000Z',
    newestEngine: 'ClamAV 1.4.6',
    organizationsAtCeiling: 2,
    recordCapDays: 0,
    ...extra,
  };
}

const read = (s: UploadScanSummary = summary()) => ({ state: 'read' as const, summary: s });

/** 0488's summary answer for the made-up week (the database's own form of dates). */
function answer(extra: Record<string, unknown> = {}) {
  return {
    days: 7,
    since: '2026-11-23T12:00:00.123456+00:00',
    verdicts: { clean: 3, found: 0, unscannable: 0, not_scanned: 2 },
    rows: [
      { verdict: 'clean', reason: null, count: 3 },
      { verdict: 'not_scanned', reason: 'global_ceiling', count: 2 },
    ],
    newest_library_date: '2026-11-29T08:51:00+00:00',
    newest_engine: 'ClamAV 1.4.6',
    organizations_at_ceiling: 0,
    record_cap_days: 0,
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

  it('an address refused for its host: says so as a status, treated as not configured, nothing else', () => {
    show({ state: 'refused', refusal: 'address_host_not_public' });
    expect(slot('upload-scan-state')?.textContent).toBe(
      'Set, but the address is refused: its host is not a public name (an IP address, localhost, a single word, or a name under .internal or .local). Treated as not configured: no file is sent or recorded until it is a public name.',
    );
    expect(slot('upload-scan-state')?.getAttribute('role')).toBe('status');
    expect(slot('upload-scan-verdicts')).toBeNull();
    expect(slot('upload-scan-unreadable')).toBeNull();
  });

  it('misconfigured: what is wrong in words (never a value), and the record below', () => {
    show({ state: 'misconfigured', problem: 'address_not_https', record: read() });
    expect(slot('upload-scan-state')?.textContent).toBe(
      'Set, but not usable: the address is not https. Each file is recorded as not scanned until this is fixed.',
    );
    expect(slot('upload-scan-verdicts')).not.toBeNull();
  });

  it('on: the seven days by verdict', () => {
    show({ state: 'on', record: read() });
    const text = slot('upload-scan-verdicts')?.textContent ?? '';
    expect(text).toBe('Clean140Found1Unscannable12Not scanned9');
  });

  it('the ceilings are called out, everyone’s as a status', () => {
    show({ state: 'on', record: read() });
    expect(slot('upload-scan-global-ceiling')?.textContent).toBe(
      'The daily ceiling for everyone was reached: 5 files were not scanned.',
    );
    expect(slot('upload-scan-global-ceiling')?.getAttribute('role')).toBe('status');
    expect(slot('upload-scan-organization-ceiling')?.textContent).toBe(
      '2 organizations reached their own daily ceiling: 4 files were not scanned.',
    );
    const reasons = [...(slot('upload-scan-reasons')?.querySelectorAll('li') ?? [])].map((li) => li.textContent);
    expect(reasons).toEqual([
      'Unscannable, type_not_supported: 10',
      'Not scanned, the daily ceiling for everyone was reached: 5',
      'Not scanned, one organization’s daily ceiling was reached: 4',
      'Unscannable, macros: 2',
    ]);
  });

  it('one organization, or none the summary could count (its organization gone): plain words', () => {
    show({ state: 'on', record: read(summary({ organizationsAtCeiling: 1 })) });
    expect(slot('upload-scan-organization-ceiling')?.textContent).toBe(
      '1 organization reached its own daily ceiling: 4 files were not scanned.',
    );
    cleanup();
    show({ state: 'on', record: read(summary({ organizationsAtCeiling: 0 })) });
    expect(slot('upload-scan-organization-ceiling')?.textContent).toBe(
      'An organization reached its own daily ceiling: 4 files were not scanned.',
    );
  });

  it('the record’s own daily bound reached: a plain warning that some scans were not recorded', () => {
    show({ state: 'on', record: read() });
    expect(slot('upload-scan-record-cap')).toBeNull();
    cleanup();
    show({ state: 'on', record: read(summary({ recordCapDays: 2 })) });
    expect(slot('upload-scan-record-cap')?.textContent).toBe(
      'The record reached its own daily limit on 2 days: some scans were not recorded.',
    );
    expect(slot('upload-scan-record-cap')?.getAttribute('role')).toBe('status');
  });

  it('a row the database had to correct is named in words', () => {
    show({
      state: 'on',
      record: read(summary({ reasons: [{ verdict: 'not_scanned', reason: 'record_invalid', count: 1 }] })),
    });
    expect(slot('upload-scan-reasons')?.textContent).toBe('Not scanned, the record was not in the expected form: 1');
  });

  it('the newest engine, when an answer named one', () => {
    show({ state: 'on', record: read() });
    expect(slot('upload-scan-engine')?.textContent).toBe('Newest engine: ClamAV 1.4.6.');
    cleanup();
    show({ state: 'on', record: read(summary({ newestEngine: null })) });
    expect(slot('upload-scan-engine')).toBeNull();
  });

  it('no ceiling reached: no ceiling line', () => {
    show({ state: 'on', record: read(summary({ reasons: [] })) });
    expect(slot('upload-scan-global-ceiling')).toBeNull();
    expect(slot('upload-scan-organization-ceiling')).toBeNull();
    expect(slot('upload-scan-reasons')).toBeNull();
  });

  it('the newest library: its date and age, and no warning up to three days', () => {
    show({ state: 'on', record: read() });
    expect(slot('upload-scan-library')?.textContent).toBe('Newest virus library: 2026-11-29 (1 day old).');
    expect(slot('upload-scan-library-old')).toBeNull();
    cleanup();
    show({ state: 'on', record: read(summary({ newestLibraryDate: '2026-11-27T12:00:00.000Z' })) });
    expect(slot('upload-scan-library-old')).toBeNull();
  });

  it('a library older than three days: a plain warning', () => {
    show({ state: 'on', record: read(summary({ newestLibraryDate: '2026-11-26T08:00:00.000Z' })) });
    expect(slot('upload-scan-library')?.textContent).toBe('Newest virus library: 2026-11-26 (4 days old).');
    expect(slot('upload-scan-library-old')?.textContent).toMatch(/^The virus library is more than 3 days old/);
    expect(slot('upload-scan-library-old')?.getAttribute('role')).toBe('status');
  });

  it('nothing scanned yet, and no library date yet', () => {
    show({
      state: 'on',
      record: read({
        days: 7,
        verdicts: { clean: 0, found: 0, unscannable: 0, not_scanned: 0 },
        reasons: [],
        newestLibraryDate: null,
        newestEngine: null,
        organizationsAtCeiling: 0,
        recordCapDays: 0,
      }),
    });
    expect(slot('upload-scan-none')?.textContent).toBe(UPLOAD_SCAN_CARD_WORDS.none);
    expect(slot('upload-scan-library')?.textContent).toBe(UPLOAD_SCAN_CARD_WORDS.noLibrary);
  });

  it('a record that could not be read says so', () => {
    show({ state: 'on', record: { state: 'unreadable' } });
    expect(slot('upload-scan-unreadable')?.textContent).toBe(UPLOAD_SCAN_CARD_WORDS.unreadable);
  });

  it('BEFORE 0488: the record is not available yet, said plainly, set or misconfigured', () => {
    show({ state: 'on', record: { state: 'not_available_yet' } });
    expect(slot('upload-scan-not-available')?.textContent).toBe(UPLOAD_SCAN_CARD_WORDS.notAvailableYet);
    expect(slot('upload-scan-not-available')?.getAttribute('role')).toBe('status');
    expect(slot('upload-scan-unreadable')).toBeNull();
    expect(slot('upload-scan-verdicts')).toBeNull();
    cleanup();
    show({ state: 'misconfigured', problem: 'secret_missing', record: { state: 'not_available_yet' } });
    expect(slot('upload-scan-not-available')).not.toBeNull();
  });

  it('the card has no link, no button and no picture: nothing that leads to a file', () => {
    show({ state: 'on', record: read() });
    const card = slot('platform-upload-scan')!;
    expect(card.querySelectorAll('a, button, img, form, input').length).toBe(0);
  });
});

describe('its read', () => {
  it('not configured: reads nothing', async () => {
    expect(await readUploadScanCard()).toEqual({ state: 'off' });
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it('an address refused for its host: the card says so, and reads nothing (nothing is recorded)', async () => {
    h.env.UPLOAD_SCANNER_URL = 'https://169.254.169.254';
    h.env.UPLOAD_SCANNER_SECRET = SHARED_VALUE;
    expect(await readUploadScanCard()).toEqual({ state: 'refused', refusal: 'address_host_not_public' });
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it('configured: the summary of the last seven days, read strictly', async () => {
    h.env.UPLOAD_SCANNER_URL = 'https://scanner.example.com';
    h.env.UPLOAD_SCANNER_SECRET = SHARED_VALUE;
    h.rpc.mockResolvedValueOnce({ data: answer({ organizations_at_ceiling: 1, record_cap_days: 1 }), error: null });
    expect(await readUploadScanCard()).toEqual({
      state: 'on',
      record: {
        state: 'read',
        summary: {
          days: 7,
          verdicts: { clean: 3, found: 0, unscannable: 0, not_scanned: 2 },
          reasons: [{ verdict: 'not_scanned', reason: 'global_ceiling', count: 2 }],
          newestLibraryDate: '2026-11-29T08:51:00.000Z',
          newestEngine: 'ClamAV 1.4.6',
          organizationsAtCeiling: 1,
          recordCapDays: 1,
        },
      },
    });
    expect(h.rpc).toHaveBeenCalledWith('upload_scan_summary', { p_days: 7 });
  });

  it('the totals are the summary’s exact verdicts, not the sum of its rows (which stop at 200)', async () => {
    h.env.UPLOAD_SCANNER_URL = 'https://scanner.example.com';
    h.env.UPLOAD_SCANNER_SECRET = SHARED_VALUE;
    h.rpc.mockResolvedValueOnce({
      data: answer({ verdicts: { clean: 9000, found: 1, unscannable: 5, not_scanned: 2 } }),
      error: null,
    });
    const view = await readUploadScanCard();
    expect(view.state === 'on' && view.record.state === 'read' && view.record.summary.verdicts).toEqual({
      clean: 9000,
      found: 1,
      unscannable: 5,
      not_scanned: 2,
    });
  });

  it.each(['42883', 'PGRST202'])(
    'BEFORE 0488 (%s, the function missing): the card says not available yet, and the read reports nothing',
    async (code) => {
      h.env.UPLOAD_SCANNER_URL = 'https://scanner.example.com';
      h.env.UPLOAD_SCANNER_SECRET = SHARED_VALUE;
      h.rpc.mockResolvedValueOnce({ data: null, error: { code, message: 'Could not find the function' } });
      expect(await readUploadScanCard()).toEqual({ state: 'on', record: { state: 'not_available_yet' } });
      expect(vi.mocked(reportError)).not.toHaveBeenCalled();
    },
  );

  it('a failed read or a shape it does not take: unreadable, and one warning each', async () => {
    h.env.UPLOAD_SCANNER_URL = 'https://scanner.example.com';
    h.env.UPLOAD_SCANNER_SECRET = SHARED_VALUE;
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: '57014', message: 'canceling statement' } });
    expect(await readUploadScanCard()).toEqual({ state: 'on', record: { state: 'unreadable' } });
    h.rpc.mockResolvedValueOnce({ data: answer({ rows: [{ verdict: 'safe', reason: null, count: 1 }] }), error: null });
    expect(await readUploadScanCard()).toEqual({ state: 'on', record: { state: 'unreadable' } });
    h.rpc.mockRejectedValueOnce(new Error('fetch failed'));
    expect(await readUploadScanCard()).toEqual({ state: 'on', record: { state: 'unreadable' } });
    expect(vi.mocked(reportError)).toHaveBeenCalledTimes(3);
  });

  it('the reader refuses what is not 0488’s contract', () => {
    expect(readUploadScanSummary(null)).toBeNull();
    expect(readUploadScanSummary([])).toBeNull();
    // The shape before 0488's contract: no days, verdicts or counts.
    expect(readUploadScanSummary({ rows: [], newest_library_date: null })).toBeNull();
    for (const [key, bad] of [
      ['days', 0],
      ['days', 32],
      ['days', '7'],
      ['since', 'last week'],
      ['since', null],
      ['verdicts', { clean: 1, found: 0, unscannable: 0 }],
      ['verdicts', { clean: -1, found: 0, unscannable: 0, not_scanned: 0 }],
      ['verdicts', [1, 0, 0, 0]],
      ['rows', 'x'],
      ['rows', Array.from({ length: 201 }, () => ({ verdict: 'clean', reason: null, count: 1 }))],
      ['rows', [{ verdict: 'clean', reason: null, count: -1 }]],
      ['rows', [{ verdict: 'clean', reason: 'Bad Reason', count: 1 }]],
      ['newest_library_date', 'yesterday'],
      ['newest_library_date', undefined],
      ['newest_engine', 'clamav'],
      ['newest_engine', undefined],
      ['organizations_at_ceiling', 1.5],
      ['organizations_at_ceiling', null],
      ['record_cap_days', -1],
      ['record_cap_days', undefined],
    ] as const) {
      expect(readUploadScanSummary(answer({ [key]: bad })), `${key}: ${JSON.stringify(bad)}`).toBeNull();
    }
    expect(readUploadScanSummary(answer({ newest_library_date: null, newest_engine: null, rows: [] }))).toEqual({
      days: 7,
      verdicts: { clean: 3, found: 0, unscannable: 0, not_scanned: 2 },
      reasons: [],
      newestLibraryDate: null,
      newestEngine: null,
      organizationsAtCeiling: 0,
      recordCapDays: 0,
    });
  });
});
