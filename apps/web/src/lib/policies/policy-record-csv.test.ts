import { describe, expect, it } from 'vitest';

import { POLICY_ACK_METHOD_LABELS, POLICY_ADMIN_COPY, POLICY_PAGE_COPY } from '@stockpilot/core';

import { csvCell, csvMetaLine, escapeForSpreadsheet, parseCsv } from '@/lib/csv';

import {
  POLICY_RECORD_CSV_HEADER,
  policyRecordCsv,
  policyRecordFilename,
  type PolicyRecordCsvRow,
} from './policy-record-csv';

/**
 * The record of a policy as a CSV (lib/policies/policy-record-csv.ts). People's
 * own text (names, emails, titles) is in every cell, so every cell goes through
 * csv.ts's formula guard: a cell that starts with =, +, -, @, a tab or a
 * carriage return gets a leading single quote. Made-up names only.
 */

const HASH = 'ab'.repeat(32);

function row(over: Partial<PolicyRecordCsvRow> = {}): PolicyRecordCsvRow {
  return {
    acknowledgementId: 'e0000000-0000-4000-8000-000000000001',
    versionNumber: 2,
    acknowledgementRound: 2,
    versionTitle: 'Example Use Policy',
    textHash: HASH,
    name: 'Avery Example',
    accountDeleted: false,
    currentMember: true,
    email: 'avery@example.test',
    memberSince: '2026-01-05T00:00:00Z',
    method: 'web',
    acknowledgedAt: '2026-11-22T09:00:00Z',
    currentVersionNumber: 2,
    sinceAcknowledged: 'unchanged',
    ...over,
  };
}

/** The data rows of a file (after the two meta lines and the header). */
function dataRows(csv: string): string[][] {
  const lines = csv.split('\n');
  // Two meta lines, then the table.
  return parseCsv(lines.slice(2).join('\n')).rows;
}

const col = (name: string) => POLICY_RECORD_CSV_HEADER.indexOf(name);

/** The second meta line: what an acknowledgement records, and what "where" is (review 8-web S1). */
const EXPLAIN = csvMetaLine(`${POLICY_ADMIN_COPY.whatItRecords} ${POLICY_PAGE_COPY.whereExplain}`);

describe('policyRecordCsv', () => {
  it('opens with the two meta lines, then the header, then one row per acknowledgement', () => {
    const csv = policyRecordCsv('Example Use Policy', [row(), row({ acknowledgementId: 'e0000000-0000-4000-8000-000000000002' })]);
    const lines = csv.split('\n');
    expect(lines[0]).toBe(csvMetaLine('Policy', 'Example Use Policy'));
    expect(lines[0]).toBe('"# Policy: Example Use Policy"');
    expect(lines[1]).toBe(EXPLAIN);
    expect(lines[2]).toBe(POLICY_RECORD_CSV_HEADER.join(','));
    expect(lines).toHaveLength(5);
  });

  it('says what the where column is: the kind of sign-in the server saw, not proof of the device', () => {
    const second = policyRecordCsv('Example Use Policy', []).split('\n')[1]!;
    expect(POLICY_PAGE_COPY.whereExplain).toMatch(/website/);
    expect(POLICY_PAGE_COPY.whereExplain).toMatch(/not proof of the device/);
    expect(second).toContain(POLICY_PAGE_COPY.whereExplain);
  });

  it('an empty record is the meta lines and the header only', () => {
    const lines = policyRecordCsv('Example Use Policy', []).split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe(POLICY_RECORD_CSV_HEADER.join(','));
  });

  it('a title with a comma, a quote or a line break stays one meta line', () => {
    const csv = policyRecordCsv('Use, "Quoted"\nSecond line\r\nThird', []);
    const [first, second] = csv.split('\n');
    expect(first!.startsWith('"# Policy: ')).toBe(true);
    expect(first!.endsWith('"')).toBe(true);
    expect(first).toContain('""Quoted""');
    expect(first).toContain('Second line');
    expect(second).toBe(EXPLAIN);
  });

  it('a title that starts with a formula character is still safe on its own line (the line starts with #)', () => {
    const first = policyRecordCsv('=HYPERLINK("x")', []).split('\n')[0]!;
    expect(first.startsWith('"# Policy: =HYPERLINK')).toBe(true);
  });

  it('writes each field in its column', () => {
    const [r] = dataRows(policyRecordCsv('T', [row()]));
    expect(r![col('acknowledged_at')]).toBe('2026-11-22T09:00:00Z');
    expect(r![col('person')]).toBe('Avery Example');
    expect(r![col('account_deleted')]).toBe('no');
    expect(r![col('current_member')]).toBe('yes');
    expect(r![col('email')]).toBe('avery@example.test');
    expect(r![col('member_since')]).toBe('2026-01-05T00:00:00Z');
    expect(r![col('version_number')]).toBe('2');
    expect(r![col('version_title')]).toBe('Example Use Policy');
    expect(r![col('acknowledgement_round')]).toBe('2');
    expect(r![col('text_hash')]).toBe(HASH);
    expect(r![col('where')]).toBe(POLICY_ACK_METHOD_LABELS.web);
    expect(r![col('since_acknowledged')]).toContain('unchanged');
    expect(r![col('current_version_number')]).toBe('2');
    expect(r![col('acknowledgement_id')]).toBe('e0000000-0000-4000-8000-000000000001');
  });

  it('missing values are empty cells; a deleted account is named as such; the phone is its own word', () => {
    const [r] = dataRows(
      policyRecordCsv('T', [
        row({
          name: null,
          accountDeleted: true,
          currentMember: false,
          email: null,
          memberSince: null,
          method: null,
          currentVersionNumber: null,
          sinceAcknowledged: 'new_version',
        }),
        row({ method: 'phone' }),
      ]),
    );
    expect(r![col('email')]).toBe('');
    expect(r![col('member_since')]).toBe('');
    expect(r![col('where')]).toBe('');
    expect(r![col('current_version_number')]).toBe('');
    expect(r![col('account_deleted')]).toBe('yes');
    expect(r![col('current_member')]).toBe('no');
    expect(r![col('person')]).toMatch(/deleted/i);
    expect(r![col('since_acknowledged')]).toContain('new_version');
    const second = dataRows(policyRecordCsv('T', [row({ method: 'phone' })]))[0]!;
    expect(second[col('where')]).toBe(POLICY_ACK_METHOD_LABELS.phone);
  });

  describe('spreadsheet formulas are guarded', () => {
    const leaders: Array<[string, string]> = [
      ['=', '=SUM(A1:A9)'],
      ['+', '+1+1'],
      ['-', '-2+3'],
      ['@', '@SUM(1)'],
      ['a tab', '\tcmd'],
      ['a carriage return', '\rcmd'],
    ];

    it.each(leaders)('csv.ts guards a cell that starts with %s with a leading single quote', (_n, value) => {
      expect(escapeForSpreadsheet(value)).toBe(`'${value}`);
      expect(csvCell(value).replace(/^"/, '').startsWith("'")).toBe(true);
    });

    it('a number, a name and an empty cell are left as they are', () => {
      expect(escapeForSpreadsheet('Avery Example')).toBe('Avery Example');
      expect(escapeForSpreadsheet('')).toBe('');
      expect(escapeForSpreadsheet(null)).toBe('');
      expect(csvCell(5)).toBe('5');
    });

    it.each(leaders)('a person name, email and version title that start with %s come out guarded', (_n, value) => {
      const csv = policyRecordCsv('T', [row({ name: value, email: value, versionTitle: value })]);
      const [r] = dataRows(csv);
      // The person label trims the name first, so a leading tab or CR is gone before the guard is needed.
      expect(r![col('person')]).toBe(value.trim() === value ? `'${value}` : value.trim());
      expect(r![col('email')]!.startsWith("'")).toBe(true);
      expect(r![col('version_title')]!.startsWith("'")).toBe(true);
      // No data cell of the file starts with a formula character.
      for (const cell of r!) {
        expect(/^[=+\-@\t\r]/.test(cell)).toBe(false);
      }
    });

    it('a deleted person with a formula name is labelled, not left as a formula', () => {
      const [r] = dataRows(policyRecordCsv('T', [row({ name: '=EVIL()', accountDeleted: true })]));
      expect(r![col('person')]).toContain('=EVIL()');
      expect(/^[=+\-@\t\r]/.test(r![col('person')]!)).toBe(false);
    });
  });

  it('a name with a comma and a quote is quoted as one cell (RFC 4180)', () => {
    const csv = policyRecordCsv('T', [row({ name: 'Example, "Avery"' })]);
    expect(csv).toContain('"Example, ""Avery"""');
    const [r] = dataRows(csv);
    expect(r![col('person')]).toBe('Example, "Avery"');
    expect(r).toHaveLength(POLICY_RECORD_CSV_HEADER.length);
  });
});

describe('policyRecordFilename', () => {
  const stamp = /-\d{4}-\d{2}-\d{2}\.csv$/;

  it('is policy-record-<slug>-<date>.csv, the slug lower-case in the file name', () => {
    const name = policyRecordFilename('Acceptable Use 2026');
    expect(name).toMatch(/^policy-record-acceptable-use-2026-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(name).toMatch(stamp);
  });

  it('keeps ASCII letters and digits only: everything else is a hyphen', () => {
    expect(policyRecordFilename('Data/Handling: Rules (v2)!')).toMatch(/^policy-record-data-handling-rules-v2-\d{4}/);
  });

  it('never normalises the title: an accented letter is a hyphen, not its base letter', () => {
    const name = policyRecordFilename('Café policy');
    expect(name).toMatch(/^policy-record-caf-policy-\d{4}/);
    // The decomposed spelling gives the same slug as the composed one would (no normalising either way).
    const decomposed = policyRecordFilename('Café policy');
    expect(decomposed).toMatch(/^policy-record-cafe-policy-\d{4}/);
  });

  it('an empty title is "policy"', () => {
    expect(policyRecordFilename('')).toMatch(/^policy-record-policy-\d{4}/);
  });

  it('a title with no ASCII letters or digits (Korean, "!!!") is "policy"', () => {
    for (const title of ['한국어 정책', '!!!', ' - ']) {
      expect(policyRecordFilename(title)).toMatch(/^policy-record-policy-\d{4}-\d{2}-\d{2}\.csv$/);
    }
    expect(policyRecordFilename('-- Data handling --')).toMatch(/^policy-record-data-handling-/);
  });

  it('is cut: at most 40 characters of slug, from the first 120 of the title', () => {
    const name = policyRecordFilename('a'.repeat(500));
    const slug = name.replace(/^policy-record-/, '').replace(stamp, '');
    expect(slug.length).toBeLessThanOrEqual(40);
    expect(slug.length).toBeGreaterThan(0);
  });

  it('never carries a path, a quote, a space or a non-ASCII character', () => {
    const name = policyRecordFilename('../../etc/passwd "x" ‮evil\u0000');
    expect(name).toMatch(/^[a-z0-9-]+-\d{4}-\d{2}-\d{2}\.csv$/);
  });
});
