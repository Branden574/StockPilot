import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AUTHENTICATOR_SET_UP_OWED_COPY,
  CONTEXT_UNAVAILABLE_COPY,
  contextUnavailableBody,
  createScheduleEventSchema,
} from '@stockpilot/core';

import { SIGN_IN_AGAIN_COPY } from './api-error-body';
import { CONNECTION_FAILURE_COPY, REQUEST_TIMED_OUT_COPY } from './connection-copy';
import {
  SCHEDULE_CREATE_COPY,
  SCHEDULE_CREATE_FAILED_TITLE,
  SCHEDULE_CREATE_PATH,
  SCHEDULE_CREATE_UNCONFIRMED_TITLE,
  createScheduleEvent,
  scheduleCreateAlert,
  scheduleCreateBody,
  type ScheduleEventForm,
} from './schedule-create';

/**
 * A new Schedule event from the phone, over POST /api/v1/schedule: the body
 * the route's schema reads, and what each answer says to the person. api() is
 * replaced here; schedule-serials-server.wiring.test.ts runs the screen.
 */

const apiMock = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('./api', () => apiMock);

const ORG = 'a0000000-0000-4000-8000-00000000000a';
const USER = 'b0000000-0000-4000-8000-00000000000b';
const WAREHOUSE = 'c0000000-0000-4000-8000-00000000000c';
const EVENT = 'd0000000-0000-4000-8000-00000000000d';

const FORM: ScheduleEventForm = {
  title: '  Delivery to the main office ',
  startsAt: new Date('2026-12-09T17:00:00.000Z'),
  endsAt: new Date('2026-12-09T18:00:00.000Z'),
  allDay: false,
  location: ' Dock 2 ',
  warehouseId: WAREHOUSE,
  requesterName: ' Dana Example ',
};

const online = async () => true;

/** What api() throws for an answered refusal: its message, status, code and details. */
function refusal(status: number, body: { error?: string; message?: string; details?: unknown }) {
  return Object.assign(new Error(body.message ?? body.error ?? `Request failed (${status}).`), {
    name: 'ApiError',
    status,
    code: body.error,
    details: body.details,
  });
}

/** api() that marks the request as handed to fetch, then answers or throws. */
function sends(result: { answer: unknown } | { error: unknown }) {
  apiMock.api.mockImplementationOnce(async (_path: string, opts: { onSend?: () => void }) => {
    opts.onSend?.();
    if ('error' in result) throw result.error;
    return result.answer;
  });
}

beforeEach(() => {
  apiMock.api.mockReset();
});

describe('the body', () => {
  it('carries the form under the names the route reads, the instants as given', () => {
    const body = scheduleCreateBody(FORM);
    expect(body).toEqual({
      title: 'Delivery to the main office',
      startsAt: '2026-12-09T17:00:00.000Z',
      endsAt: '2026-12-09T18:00:00.000Z',
      allDay: false,
      locationText: 'Dock 2',
      warehouseId: WAREHOUSE,
      requesterName: 'Dana Example',
    });
    const parsed = createScheduleEventSchema.safeParse(body);
    expect(parsed.success).toBe(true);
    expect(parsed.data).toMatchObject(body);
  });

  it('an all-day event with nothing else filled in is still a body the route reads', () => {
    const body = scheduleCreateBody({
      title: 'Inventory day',
      startsAt: new Date('2026-12-10T08:00:00.000Z'),
      endsAt: null,
      allDay: true,
      location: '   ',
      warehouseId: null,
      requesterName: '',
    });
    expect(body).toEqual({
      title: 'Inventory day',
      startsAt: '2026-12-10T08:00:00.000Z',
      endsAt: null,
      allDay: true,
      warehouseId: null,
    });
    expect(createScheduleEventSchema.safeParse(body).success).toBe(true);
  });
});

describe('the request', () => {
  it('is one POST to the route under the organization and the account given', async () => {
    sends({ answer: { ok: true, id: EVENT } });
    await expect(createScheduleEvent(FORM, ORG, USER, online)).resolves.toEqual({
      kind: 'saved',
      id: EVENT,
    });
    expect(apiMock.api).toHaveBeenCalledTimes(1);
    const [path, opts] = apiMock.api.mock.calls[0] as [string, Record<string, unknown>];
    expect(path).toBe('/api/v1/schedule');
    expect(path).toBe(SCHEDULE_CREATE_PATH);
    expect(opts).toMatchObject({
      method: 'POST',
      body: scheduleCreateBody(FORM),
      orgId: ORG,
      asUserId: USER,
    });
  });

  it('with no connection nothing is sent, and the connection sentence is said', async () => {
    await expect(createScheduleEvent(FORM, ORG, USER, async () => false)).resolves.toEqual({
      kind: 'refused',
      message: CONNECTION_FAILURE_COPY,
    });
    expect(apiMock.api).not.toHaveBeenCalled();
  });

  it('a connection check that fails is not read as offline', async () => {
    sends({ answer: { ok: true, id: EVENT } });
    const broken = async () => {
      throw new Error('no network module');
    };
    await expect(createScheduleEvent(FORM, ORG, USER, broken)).resolves.toEqual({
      kind: 'saved',
      id: EVENT,
    });
  });
});

describe('an answer that is not the route’s', () => {
  it.each([
    ['null', null],
    ['a string', 'ok'],
    ['no id', { ok: true }],
    ['an empty id', { ok: true, id: '' }],
    ['ok false', { ok: false, id: EVENT }],
    ['an id that is not text', { ok: true, id: 7 }],
    ['a list', [{ ok: true, id: EVENT }]],
  ])('%s is not read as saved', async (_label, answer) => {
    sends({ answer });
    await expect(createScheduleEvent(FORM, ORG, USER, online)).resolves.toEqual({
      kind: 'unconfirmed',
      message: SCHEDULE_CREATE_COPY.maybeSaved,
    });
  });
});

describe('a request with no clear answer', () => {
  it.each([
    ['the request timed out', new Error(REQUEST_TIMED_OUT_COPY)],
    ['the connection dropped', new TypeError('Network request failed')],
    ['a 2xx body that is not JSON', new SyntaxError('Unexpected token < in JSON')],
    ['a server error', refusal(500, { error: 'internal_error', message: 'Something went wrong. Please try again.' })],
    ['a gateway error with no body', refusal(502, {})],
    ['a 503 with no body', refusal(503, {})],
    [
      'a check that could not run, without the mark that nothing was written',
      refusal(503, {
        error: 'check_failed',
        message: "Your warehouse access couldn't be checked just now, so nothing was changed. Try again.",
      }),
    ],
  ])('%s: the event may be saved, and the person is told to check', async (_label, error) => {
    sends({ error });
    await expect(createScheduleEvent(FORM, ORG, USER, online)).resolves.toEqual({
      kind: 'unconfirmed',
      message: 'This may not have been saved. Check the Schedule before adding it again.',
    });
  });

  it('a failure before the request left saved nothing', async () => {
    apiMock.api.mockRejectedValueOnce(new Error('session storage could not be read'));
    await expect(createScheduleEvent(FORM, ORG, USER, online)).resolves.toEqual({
      kind: 'refused',
      message: CONNECTION_FAILURE_COPY,
    });
  });

  it('a session that is no longer this account’s sends nothing', async () => {
    apiMock.api.mockRejectedValueOnce(
      Object.assign(new Error('session changed'), { name: 'OutboxSessionChangedError' }),
    );
    await expect(createScheduleEvent(FORM, ORG, USER, online)).resolves.toEqual({
      kind: 'refused',
      message: SIGN_IN_AGAIN_COPY,
    });
  });
});

describe('a refusal', () => {
  const cases: [string, unknown, string][] = [
    [
      'the access check could not run',
      refusal(503, contextUnavailableBody()),
      CONTEXT_UNAVAILABLE_COPY,
    ],
    ['no session', refusal(401, { error: 'unauthenticated' }), 'Your session has ended. Sign in again.'],
    [
      'an authenticator not set up',
      refusal(403, {
        error: 'forbidden',
        message: 'Missing permission: schedule:manage',
        details: { reason: 'mfa_required' },
      }),
      AUTHENTICATOR_SET_UP_OWED_COPY,
    ],
    [
      'a code not entered (reason)',
      refusal(403, { error: 'forbidden', message: 'aal2', details: { reason: 'aal2_required' } }),
      'Enter your authenticator code, then try again.',
    ],
    [
      'a code not entered (code)',
      refusal(403, { error: 'aal2_required' }),
      'Enter your authenticator code, then try again.',
    ],
    [
      'the module turned off',
      refusal(403, { error: 'module_disabled', message: 'Module schedule is disabled' }),
      'Schedule is turned off for this organization.',
    ],
    [
      'a missing permission',
      refusal(403, { error: 'forbidden', message: 'Missing permission: schedule:manage' }),
      'You do not have access to do that in this organization.',
    ],
    ['a 403 with no body', refusal(403, {}), 'You do not have access to do that in this organization.'],
    [
      'too many requests',
      refusal(429, { error: 'rate_limited', message: 'Too many requests. Wait a moment and try again.' }),
      'Too many requests. Wait a moment and try again.',
    ],
    ['too many requests, no body', refusal(429, {}), 'Too many requests. Wait a moment and try again.'],
    [
      'a field the route refuses',
      refusal(400, { error: 'validation_error', message: 'End time must be on or after the start time' }),
      'End time must be on or after the start time',
    ],
    ['a refusal with only a code', refusal(400, { error: 'validation_error' }), 'Request failed (400).'],
    [
      'a server without the route',
      refusal(404, {
        message: 'That is not available on this version of the app. Update the app and try again.',
      }),
      'That is not available on this version of the app. Update the app and try again.',
    ],
  ];

  it.each(cases)('%s', async (_label, error, message) => {
    sends({ error });
    await expect(createScheduleEvent(FORM, ORG, USER, online)).resolves.toEqual({
      kind: 'refused',
      message,
    });
  });

  it('never says a permission name, a module id or a bare code', async () => {
    for (const [, error] of cases) {
      sends({ error });
      const outcome = await createScheduleEvent(FORM, ORG, USER, online);
      const said = 'message' in outcome ? outcome.message : '';
      expect(said).not.toMatch(/Missing permission|schedule:manage|Module schedule|aal2/);
      expect(said).not.toMatch(/^[a-z0-9_]+$/);
    }
  });
});

describe('what the alert says', () => {
  const REFUSED = { kind: 'refused', message: SCHEDULE_CREATE_COPY.moduleOff } as const;
  const UNCONFIRMED = { kind: 'unconfirmed', message: SCHEDULE_CREATE_COPY.maybeSaved } as const;

  it('the two titles are these words', () => {
    expect(SCHEDULE_CREATE_FAILED_TITLE).toBe('Could not schedule');
    expect(SCHEDULE_CREATE_UNCONFIRMED_TITLE).toBe('Event not confirmed');
  });

  it('a refusal has the screen’s title and its own sentence', () => {
    expect(scheduleCreateAlert(REFUSED, false)).toEqual({
      title: 'Could not schedule',
      message: 'Schedule is turned off for this organization.',
    });
  });

  it('a result that is not known has its own title', () => {
    expect(scheduleCreateAlert(UNCONFIRMED, false)).toEqual({
      title: 'Event not confirmed',
      message: 'This may not have been saved. Check the Schedule before adding it again.',
    });
  });

  it('a refusal after a try that is still not known says both, under the not-known title', () => {
    expect(scheduleCreateAlert(REFUSED, true)).toEqual({
      title: 'Event not confirmed',
      message:
        'Schedule is turned off for this organization.\n\nThis may not have been saved. Check the Schedule before adding it again.',
    });
  });

  it('a refusal with no full stop is still its own paragraph', () => {
    expect(
      scheduleCreateAlert({ kind: 'refused', message: 'End time must be on or after the start time' }, true)
        .message,
    ).toBe(
      'End time must be on or after the start time\n\nThis may not have been saved. Check the Schedule before adding it again.',
    );
  });

  it('a second result that is not known says the sentence once', () => {
    expect(scheduleCreateAlert(UNCONFIRMED, true)).toEqual({
      title: 'Event not confirmed',
      message: 'This may not have been saved. Check the Schedule before adding it again.',
    });
  });
});
