import { describe, expect, it } from 'vitest';

import { reportedMessage } from '@/lib/error-text';
import { ServiceError } from '@/server/services/context';

import {
  isDefiniteRefusal,
  isPermanentRefusal,
  postgrestErrorText,
  postgrestMessageText,
} from './postgrest-error';

describe('postgrestErrorText', () => {
  it('returns a non-empty message unchanged', () => {
    expect(postgrestErrorText({ message: 'duplicate key', code: '23505' }, { status: 409 })).toBe(
      'duplicate key',
    );
  });

  it('names the status, code and hint when the message is empty, never the details', () => {
    expect(
      postgrestErrorText(
        {
          message: '',
          code: '23505',
          details: 'Key (email)=(pat.example@example.test) already exists.',
          hint: 'retry',
        },
        { status: 409, statusText: 'Conflict' },
      ),
    ).toBe('HTTP 409 Conflict, code 23505, hint: retry (empty error message)');
  });

  it("keeps a check violation's failing row out of the text", () => {
    const text = postgrestErrorText(
      { message: '', code: '23514', details: 'Failing row contains (Sample Person, 555-0100).' },
      { status: 400, statusText: 'Bad Request' },
    );
    expect(text).toBe('HTTP 400 Bad Request, code 23514 (empty error message)');
    expect(text).not.toContain('Sample Person');
  });

  it('keeps only the first "Caused by:" line of postgrest-js\'s own no-answer details', () => {
    expect(
      postgrestErrorText(
        {
          message: '',
          code: '',
          details:
            'TypeError: fetch failed\n    at node:internal/x\n\nCaused by: ECONNRESET (read)\nError: read\n    at y',
        },
        { status: 0 },
      ),
    ).toBe('no HTTP response, cause: ECONNRESET (read) (empty error message)');
  });

  it('a ServiceError built from it reports no row values', () => {
    const e = new ServiceError(
      'internal_error',
      postgrestErrorText(
        { message: '', code: '23505', details: 'Key (sku)=(SAMPLE-SKU-1) already exists.' },
        { status: 409 },
      ),
    );
    expect(reportedMessage(e)).toBe('HTTP 409, code 23505 (empty error message)');
  });

  it('says there was no HTTP answer for status 0', () => {
    expect(postgrestErrorText({ message: '  ' }, { status: 0 })).toBe(
      'no HTTP response (empty error message)',
    );
  });

  // The text is kept where the reporter does not see it first (a console
  // line, a row's last_error), so it is redacted and cut here, by the
  // reporter's own rule, and the same text comes out wherever it is kept.
  describe('redacts and cuts every piece itself', () => {
    const SIGNED_URL =
      'https://example.test/storage/v1/object/sign/sample/a.png?token=sample-signed-token';
    // Built at run time, as lib/redact-urls.test.ts builds its sample, so no
    // token-shaped literal sits in the source; no key material anywhere.
    const b64url = (value: string) => Buffer.from(value, 'utf8').toString('base64url');
    const JWT = [
      b64url('{"alg":"HS256","typ":"JWT"}'),
      b64url('{"sub":"sample-user"}'),
      b64url('SampleSignatureText'),
    ].join('.');

    it("redacts a credential URL and a token in a no-answer request's cause", () => {
      const text = postgrestErrorText(
        {
          message: '',
          code: '',
          details: `TypeError: fetch failed\nCaused by: connect ECONNREFUSED ${SIGNED_URL} ${JWT}`,
        },
        { status: 0 },
      );
      expect(text).not.toContain('sample-signed-token');
      expect(text).not.toContain(JWT);
      expect(text).toContain(
        'cause: connect ECONNREFUSED https://example.test/storage/v1/object/sign/sample/a.png?[redacted] [redacted]',
      );
    });

    it('redacts a credential URL and a token in a hint', () => {
      const text = postgrestErrorText(
        { message: '', code: 'PGRST000', hint: `see ${SIGNED_URL} with ${JWT}` },
        { status: 503 },
      );
      expect(text).not.toContain('sample-signed-token');
      expect(text).not.toContain(JWT);
      expect(text).toContain(
        'hint: see https://example.test/storage/v1/object/sign/sample/a.png?[redacted] with [redacted]',
      );
    });

    it('redacts a credential URL and a token in a message', () => {
      const text = postgrestErrorText({ message: `request to ${SIGNED_URL} failed (${JWT})` });
      expect(text).toBe(
        'request to https://example.test/storage/v1/object/sign/sample/a.png?[redacted] failed ([redacted])',
      );
    });

    it('cuts a hint or a cause to 200 characters and a message to 500, after redacting', () => {
      const long = 'x'.repeat(1000);
      expect(postgrestErrorText({ message: long })).toBe(`${'x'.repeat(500)}…`);
      const text = postgrestErrorText({ message: '', code: 'P0001', hint: long }, { status: 400 });
      expect(text).toBe(`HTTP 400, code P0001, hint: ${'x'.repeat(200)}… (empty error message)`);
    });

    it('a blank hint is left out', () => {
      expect(postgrestErrorText({ message: '', code: 'P0001', hint: '   ' }, { status: 400 })).toBe(
        'HTTP 400, code P0001 (empty error message)',
      );
    });
  });

  it('never returns an empty string', () => {
    expect(postgrestErrorText({ message: '' })).toBe(
      'PostgREST error with an empty message and no status',
    );
  });
});

describe('postgrestMessageText (B85 review: text stored where an organization reads it)', () => {
  it('is the message alone: never the code, hint, details or network cause', () => {
    expect(
      postgrestMessageText({
        message: 'permission denied for table example_table',
        code: '42501',
        hint: 'Grant SELECT on example_table to the role.',
        details: 'Role example_role has no SELECT privilege.',
      }),
    ).toBe('permission denied for table example_table');
  });

  it('an empty message is a fixed sentence, even where postgrestErrorText would name the cause', () => {
    const noAnswer = {
      message: '',
      code: '',
      hint: '',
      details: 'TypeError: fetch failed\nCaused by: Error: connect ECONNREFUSED 192.0.2.10:443',
    };
    expect(postgrestErrorText(noAnswer)).toContain('ECONNREFUSED');
    expect(postgrestMessageText(noAnswer)).toBe('PostgREST error with an empty message');
    expect(postgrestMessageText({ message: null, code: '57014', hint: 'Example hint.' })).toBe(
      'PostgREST error with an empty message',
    );
  });

  it('is redacted and cut as postgrestErrorText is', () => {
    const long = 'x'.repeat(2_000);
    expect(postgrestMessageText({ message: long })).toBe(postgrestErrorText({ message: long }));
  });
});

describe('isDefiniteRefusal (F1-5: did the call surely not commit?)', () => {
  it('a SQLSTATE or a PGRST code is a definite answer: the transaction did not commit', () => {
    for (const code of ['P0001', '42501', '55P03', '23505', 'P0002', 'PGRST116', 'PGRST000']) {
      expect(isDefiniteRefusal({ message: 'x', code })).toBe(true);
    }
  });

  it('no code (a dropped connection, a gateway 502 or 504) is NOT: the statement may have committed', () => {
    for (const error of [
      { message: 'TypeError: fetch failed', code: '' },
      { message: 'Bad Gateway' },
      { message: '', code: null },
      { message: 'x', code: 'ECONNRESET' },
      null,
      undefined,
    ]) {
      expect(isDefiniteRefusal(error)).toBe(false);
    }
  });
});

describe('isPermanentRefusal (B82, integrator R4b: will the same request be refused again?)', () => {
  it('bad data, a constraint, or PostgREST refusing the request itself', () => {
    for (const code of ['22P02', '22001', '23502', '23503', '23505', 'PGRST100', 'PGRST116']) {
      expect(isPermanentRefusal({ message: 'x', code })).toBe(true);
    }
  });

  it('class 42 and PGRST2xx/3xx are not: they can be brief here (a migration push, a schema cache miss, pooling, a credential change)', () => {
    for (const code of [
      '42501',
      '42P01',
      '42P05',
      '42703',
      'PGRST202',
      'PGRST204',
      'PGRST205',
      'PGRST300',
      'PGRST301',
    ]) {
      expect(isDefiniteRefusal({ message: 'x', code })).toBe(true);
      expect(isPermanentRefusal({ message: 'x', code })).toBe(false);
    }
  });

  it('a brief failure is not, though isDefiniteRefusal counts it: a retry is what it needs', () => {
    for (const code of [
      '40001',
      '40P01',
      '57014',
      '08006',
      '53300',
      'PGRST000',
      'PGRST001',
      'PGRST002',
      'PGRST003',
    ]) {
      expect(isDefiniteRefusal({ message: 'x', code })).toBe(true);
      expect(isPermanentRefusal({ message: 'x', code })).toBe(false);
    }
  });

  it('no code, or one that is not a SQLSTATE or a PGRST code, is not', () => {
    for (const error of [
      { message: 'TypeError: fetch failed', code: '' },
      { message: 'Bad Gateway' },
      { message: '', code: null },
      { message: 'x', code: 'ECONNRESET' },
      { message: 'x', code: '2350' },
      { message: 'x', code: 'PGRST10' },
    ]) {
      expect(isPermanentRefusal(error)).toBe(false);
    }
    expect(isPermanentRefusal(null)).toBe(false);
    expect(isPermanentRefusal(undefined)).toBe(false);
  });
});
