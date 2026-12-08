import { notFound, redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY } from '@stockpilot/core';

import { AccountStatusUnavailableError } from '@/lib/auth/account-status';
import { PermissionsUnavailableError } from '@/lib/auth/effective-permissions';
import { MembershipUnavailableError } from '@/lib/auth/membership-unavailable';
import { OrganizationRowUnavailableError } from '@/lib/auth/organization-row-unavailable';
import { ForbiddenError } from '@/lib/auth/warehouse';
import { reportError } from '@/lib/error-reporter';
import { ModulesUnavailableError } from '@/lib/modules/module-state';

import {
  answerModuleState,
  forbiddenOrInternalResponse,
  internalErrorResponse,
  UNEXPECTED_ERROR_MESSAGE,
  UNREADABLE_REQUEST_MESSAGE,
  unreadableRequestResponse,
  VISION_FAILED_MESSAGE,
} from './api-error-response';

vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));

/**
 * The answer an API route gives for a failure it did not expect (S16).
 *
 * The routes' last catch used to answer `e instanceof Error ? e.message : ...`,
 * so the caller read whatever the error said: a TypeError naming the server's
 * property paths, a library's or an AI vendor's text, a Storage error with the
 * bucket's name, Postgres text with table and policy names. Several of those
 * branches reported nothing, so that answer was the only copy of the error.
 * Now the caller gets one fixed sentence and the error itself goes to
 * reportError with the route's tag.
 */

/** What a call that ends the work by throwing actually throws. */
function thrownBy(fn: () => never): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error('expected the call to throw');
}

describe('internalErrorResponse', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // S31 (LS1): a route that calls withApiContext inside its try answered these
  // two with "Something went wrong" since S16. Each carries one fixed sentence
  // the app wrote (lib/auth/effective-permissions.ts, account-status.ts), the
  // one routes answered before S16, and the check failing is not the route's
  // fault: a warning.
  it('answers a permission check that could not run with its own sentence and the route status, as a warning', async () => {
    const e = new PermissionsUnavailableError();
    const res = internalErrorResponse(e, 'api.test.route', {
      status: 503,
      organizationId: 'org-1',
      message: 'A route sentence.',
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: 'internal_error',
      message: 'Your permissions could not be checked. Please try again.',
    });
    expect(reportError).toHaveBeenCalledWith(e, {
      tag: 'api.test.route',
      organizationId: 'org-1',
      level: 'warning',
    });
  });

  it('answers an account status that could not be read with its own sentence, as a warning', async () => {
    const e = new AccountStatusUnavailableError();
    const res = internalErrorResponse(e, 'api.test.route');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'internal_error',
      message: 'Account status could not be verified. Please try again.',
    });
    expect(reportError).toHaveBeenCalledWith(e, { tag: 'api.test.route', level: 'warning' });
  });

  it('answers a membership read that did not answer with its own sentence and the route status, as a warning', async () => {
    const e = new MembershipUnavailableError();
    const res = internalErrorResponse(e, 'api.test.route', { status: 503 });
    // A 5xx the phone retries: never the 401 it words as signed out.
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: 'internal_error',
      message: 'Your access could not be checked. Please try again.',
    });
    expect(reportError).toHaveBeenCalledWith(e, { tag: 'api.test.route', level: 'warning' });
  });

  it('answers a module state that could not be read with its own sentence and the route status, as a warning', async () => {
    const e = new ModulesUnavailableError();
    const res = internalErrorResponse(e, 'api.test.route');
    // A 5xx: the phone's outbox sends it again. Never the 403 an off module gets.
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'internal_error',
      message: 'Your access could not be checked. Please try again.',
    });
    expect(reportError).toHaveBeenCalledWith(e, { tag: 'api.test.route', level: 'warning' });
  });

  it('answers an organization row that could not be read with the access sentence and the route status, as a warning', async () => {
    const e = new OrganizationRowUnavailableError();
    const res = internalErrorResponse(e, 'api.test.route', { status: 503 });
    // A 5xx the phone retries, with the sentence a module state that could
    // not be read gets: never "Something went wrong".
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: 'internal_error',
      message: 'Your access could not be checked. Please try again.',
    });
    expect(reportError).toHaveBeenCalledWith(e, { tag: 'api.test.route', level: 'warning' });
  });

  it('answerModuleState answers only a module state that could not be read, and throws anything else on', async () => {
    const e = new ModulesUnavailableError();
    const res = answerModuleState(e, 'api.test.route', {
      headers: { 'Cache-Control': 'no-store' },
    });
    expect(res.status).toBe(500);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({
      error: 'internal_error',
      message: 'Your access could not be checked. Please try again.',
    });
    expect(reportError).toHaveBeenCalledWith(e, { tag: 'api.test.route', level: 'warning' });

    const other = new Error('something else');
    expect(() => answerModuleState(other, 'api.test.route')).toThrow(other);
    const permissions = new PermissionsUnavailableError();
    expect(() => answerModuleState(permissions, 'api.test.route')).toThrow(permissions);
  });

  it("answers the fixed sentence, never the error's text", async () => {
    const res = internalErrorResponse(
      new TypeError("Cannot read properties of undefined (reading 'id')"),
      'api.test.route',
    );
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      error: 'internal_error',
      message: UNEXPECTED_ERROR_MESSAGE,
    });
    expect(text).not.toContain('Cannot read');
    expect(UNEXPECTED_ERROR_MESSAGE).toBe('Something went wrong. Please try again.');
  });

  it("reports the raw error with the route's tag and organization", () => {
    const err = new Error('relation "cycle_count_lines" does not exist');
    internalErrorResponse(err, 'api.v1.cycle_counts.clear', { organizationId: 'org-1' });
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(err, {
      tag: 'api.v1.cycle_counts.clear',
      organizationId: 'org-1',
    });
  });

  it('passes the level, the extra fields and the user to the report, and only those', () => {
    const err = new Error('quota exceeded for model x');
    internalErrorResponse(err, 'api.test.vision', {
      organizationId: null,
      userIdHash: 'u-1',
      level: 'warning',
      extra: { code: '42501', step: 'sign' },
      status: 502,
      code: 'vision_failed',
      message: VISION_FAILED_MESSAGE,
    });
    expect(reportError).toHaveBeenCalledWith(err, {
      tag: 'api.test.vision',
      organizationId: null,
      userIdHash: 'u-1',
      level: 'warning',
      extra: { code: '42501', step: 'sign' },
    });
  });

  it('keeps the status, code, message constant and headers the route asks for', async () => {
    const res = internalErrorResponse(
      new Error(
        '[GoogleGenerativeAI Error]: Error fetching from https://vendor.example.test/v1/models/m: [429 Too Many Requests] quota',
      ),
      'api.test.vision',
      {
        status: 502,
        code: 'vision_failed',
        message: VISION_FAILED_MESSAGE,
        headers: { 'Retry-After': '5', 'Cache-Control': 'no-store' },
      },
    );
    expect(res.status).toBe(502);
    expect(res.headers.get('Retry-After')).toBe('5');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'vision_failed', message: VISION_FAILED_MESSAGE });
    expect(text).not.toMatch(/vendor|quota|429/);
    expect(VISION_FAILED_MESSAGE).toBe('The photo could not be read. Try again.');
  });

  it('keeps the extra fields a route already answers, and they cannot replace the code or the sentence', async () => {
    const res = internalErrorResponse(new Error('socket hang up'), 'api.test.lookup', {
      status: 200,
      code: 'lookup_failed',
      body: {
        isbn: '9780000000002',
        metadata: null,
        error: 'socket hang up',
        message: 'socket hang up',
      },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      isbn: '9780000000002',
      metadata: null,
      error: 'lookup_failed',
      message: UNEXPECTED_ERROR_MESSAGE,
    });
  });

  // A supabase-js read returns its `error` as the parsed JSON object, not an
  // Error, and a helper that rethrows it as it is (recurring-pos.ts advErr)
  // throws that object: its message and code are what the report needs, not
  // "[object Object]" (the reporter's rule, lib/error-text.ts, docket C21).
  it.each([
    [
      'a thrown string',
      'permission denied for table inventory_items',
      'permission denied for table inventory_items',
    ],
    [
      'a thrown PostgREST error object',
      { message: 'new row violates row-level security policy for table "x"', code: '42501' },
      'new row violates row-level security policy for table "x" (code 42501)',
    ],
    ['a thrown null', null, 'null'],
    // String() of an object with no prototype throws: the answer used to
    // throw with it, so the route answered nothing it chose.
    ['a thrown object with no prototype', Object.create(null), 'Non-Error object with no message'],
  ])(
    '%s gets the same answer, and is reported as an Error with its text',
    async (_label, thrown, reportedText) => {
      const res = internalErrorResponse(thrown, 'api.test.route', { organizationId: 'org-1' });
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({
        error: 'internal_error',
        message: UNEXPECTED_ERROR_MESSAGE,
      });
      expect(text).not.toMatch(/permission denied|row-level/);
      expect(reportError).toHaveBeenCalledTimes(1);
      const [reported, context] = vi.mocked(reportError).mock.calls[0]!;
      expect(reported).toBeInstanceOf(Error);
      expect((reported as Error).message).toBe(reportedText);
      expect(context).toEqual({ tag: 'api.test.route', organizationId: 'org-1' });
    },
  );

  it.each([
    ['redirect() to sign-in', thrownBy(() => redirect('/signin'))],
    ['notFound()', thrownBy(() => notFound())],
  ])('Next control flow (%s) is rethrown, not answered or reported', (_label, flow) => {
    let thrown: unknown = null;
    try {
      internalErrorResponse(flow, 'api.test.route');
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBe(flow);
    expect(reportError).not.toHaveBeenCalled();
  });
});

describe('forbiddenOrInternalResponse', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("a warehouse refusal is 403 with its own words, which the phone's outbox treats as final", async () => {
    const res = forbiddenOrInternalResponse(
      new ForbiddenError('You cannot modify a count that includes items with no warehouse.'),
      'api.test.route',
      { organizationId: 'org-1' },
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: 'forbidden',
      message: 'You cannot modify a count that includes items with no warehouse.',
    });
    // An expected refusal, answered in full: nothing to report.
    expect(reportError).not.toHaveBeenCalled();
  });

  it('an access check that could not be read is a 503 with Retry-After (sent again), claims no scope, and is reported', async () => {
    const err = new ForbiddenError("You don't have access to this warehouse. Ask an admin to add you to it on the Team page.", {
      accessUnreadable: true,
    });
    const res = forbiddenOrInternalResponse(err, 'api.test.route', { organizationId: 'org-1' });
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('5');
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      error: 'check_failed',
      message: ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY,
    });
    expect(text).not.toContain('w-1');
    expect(reportError).toHaveBeenCalledWith(err, {
      tag: 'api.test.route',
      organizationId: 'org-1',
      level: 'warning',
    });
  });

  it('a read can ask for the read sentence: the same 503, Retry-After and code, other words', async () => {
    const err = new ForbiddenError('x', { accessUnreadable: true });
    const res = forbiddenOrInternalResponse(err, 'api.test.route', {
      accessUnreadableMessage: "We couldn't check your warehouse access. Try again in a moment.",
    });
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('5');
    expect(await res.json()).toEqual({
      error: 'check_failed',
      message: "We couldn't check your warehouse access. Try again in a moment.",
    });
  });

  it('anything else is the internal error answer', async () => {
    const err = new TypeError("Cannot read properties of null (reading 'warehouse_id')");
    const res = forbiddenOrInternalResponse(err, 'api.test.route', { organizationId: 'org-1' });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'internal_error',
      message: UNEXPECTED_ERROR_MESSAGE,
    });
    expect(reportError).toHaveBeenCalledWith(err, {
      tag: 'api.test.route',
      organizationId: 'org-1',
    });
  });

  it('Next control flow is rethrown here too', () => {
    const flow = thrownBy(() => redirect('/signin'));
    expect(() => forbiddenOrInternalResponse(flow, 'api.test.route')).toThrow();
    expect(reportError).not.toHaveBeenCalled();
  });
});

describe('unreadableRequestResponse', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('answers 400 with the fixed sentence and the code asked for, and reports nothing', async () => {
    const res = unreadableRequestResponse();
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'invalid_body',
      message: UNREADABLE_REQUEST_MESSAGE,
    });
    const named = unreadableRequestResponse('invalid_form');
    expect(await named.json()).toEqual({
      error: 'invalid_form',
      message: UNREADABLE_REQUEST_MESSAGE,
    });
    expect(UNREADABLE_REQUEST_MESSAGE).toBe('The request could not be read.');
    // A body the caller sent wrong is the caller's to fix, not ours to page on.
    expect(reportError).not.toHaveBeenCalled();
  });
});

describe('a busy server (ServerBusyError)', () => {
  it('answers 503 server_busy with Retry-After and the try-again sentence, keeping the route headers, reported as a warning', async () => {
    const { ServerBusyError } = await import('@/server/lib/server-busy');
    const e = new ServerBusyError();
    const res = forbiddenOrInternalResponse(e, 'api.test.busy', {
      organizationId: 'org-1',
      headers: { 'Cache-Control': 'no-store' },
    });
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('5');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({
      error: 'server_busy',
      message: 'Something went wrong. Please try again.',
    });
    expect(reportError).toHaveBeenCalledWith(
      e,
      expect.objectContaining({ tag: 'api.test.busy', level: 'warning', organizationId: 'org-1' }),
    );
    const direct = internalErrorResponse(new ServerBusyError(), 'api.test.busy');
    expect(direct.status).toBe(503);
  });
});
