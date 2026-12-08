import {
  AUTHENTICATOR_SET_UP_OWED_COPY,
  CONTEXT_UNAVAILABLE_COPY,
  isRefusedBeforeAnyWrite,
} from '@stockpilot/core';

import { api } from './api';
import { SIGN_IN_AGAIN_COPY, statusSentence } from './api-error-body';
import { CONNECTION_FAILURE_COPY } from './connection-copy';
import { TOO_MANY_TRIES_COPY } from './too-many-tries-copy';

/**
 * A new Schedule event from the phone, over the route the website's Schedule
 * shares:
 *
 *   POST /api/v1/schedule  { title, startsAt, endsAt, allDay, locationText?,
 *                            warehouseId, requesterName? }
 *
 * The route makes the event with ScheduleService.create under the caller's
 * session and records it; it answers 201 `{ ok: true, id }`. The phone writes
 * no event row itself.
 *
 * ONLINE ONLY: nothing is queued. The request is sent under the organization
 * on screen and only under the account on screen (api()'s `orgId` and
 * `asUserId`): if the session read for the bearer is another account's, or
 * there is none, nothing is sent.
 *
 * The route takes no key that would make a second send of the same event
 * harmless, so a request that got no clear answer is never read as "not
 * saved": the person is told the event may be there, and to look before
 * adding it again.
 *
 * Every sentence a person reads is chosen here by the answer's status, code
 * and `details.reason`; the server's permission and module words are never
 * shown, and neither is a bare code or a body the app cannot read.
 */

export const SCHEDULE_CREATE_PATH = '/api/v1/schedule';

/** The alert's title, the New event screen's own. */
export const SCHEDULE_CREATE_FAILED_TITLE = 'Could not schedule';

/** The alert's title when the event may or may not be on the Schedule. */
export const SCHEDULE_CREATE_UNCONFIRMED_TITLE = 'Event not confirmed';

export const SCHEDULE_CREATE_COPY = {
  notAllowed: 'You do not have access to do that in this organization.',
  moduleOff: 'Schedule is turned off for this organization.',
  codeOwed: 'Enter your authenticator code, then try again.',
  sessionEnded: 'Your session has ended. Sign in again.',
  maybeSaved: 'This may not have been saved. Check the Schedule before adding it again.',
  tooMany: TOO_MANY_TRIES_COPY,
} as const;

/** The New event form as the screen holds it. */
export interface ScheduleEventForm {
  title: string;
  /** The instant the screen built for the start (org-zone-times.ts). */
  startsAt: Date;
  /** The instant the screen built for the end; null for none. */
  endsAt: Date | null;
  allDay: boolean;
  location: string;
  warehouseId: string | null;
  requesterName: string;
}

/**
 * The route's body for the form (core's createScheduleEventSchema reads it).
 * The two instants are sent as they are. An empty optional text is left out:
 * the schema reads a missing key as none and refuses null.
 */
export function scheduleCreateBody(form: ScheduleEventForm): Record<string, unknown> {
  const locationText = form.location.trim();
  const requesterName = form.requesterName.trim();
  return {
    title: form.title.trim(),
    startsAt: form.startsAt.toISOString(),
    endsAt: form.endsAt ? form.endsAt.toISOString() : null,
    allDay: form.allDay,
    ...(locationText ? { locationText } : {}),
    warehouseId: form.warehouseId,
    ...(requesterName ? { requesterName } : {}),
  };
}

export type ScheduleCreateOutcome =
  /** The server answered that the event is on the Schedule. */
  | { kind: 'saved'; id: string }
  /** The server answered that nothing was saved, or nothing was sent. */
  | { kind: 'refused'; message: string }
  /** No clear answer came: the event may or may not be on the Schedule. */
  | { kind: 'unconfirmed'; message: string };

/**
 * The alert for a try that did not end as saved. `earlierUnknown` is true
 * while an earlier try on this screen is still not known to be saved or not:
 * a refusal then says its own sentence and, as a second paragraph, that the
 * event may be there, under the not-known title, because the refusal is about
 * this try only.
 */
export function scheduleCreateAlert(
  outcome: Exclude<ScheduleCreateOutcome, { kind: 'saved' }>,
  earlierUnknown: boolean,
): { title: string; message: string } {
  if (outcome.kind === 'unconfirmed') {
    return { title: SCHEDULE_CREATE_UNCONFIRMED_TITLE, message: outcome.message };
  }
  if (earlierUnknown) {
    return {
      title: SCHEDULE_CREATE_UNCONFIRMED_TITLE,
      message: `${outcome.message}\n\n${SCHEDULE_CREATE_COPY.maybeSaved}`,
    };
  }
  return { title: SCHEDULE_CREATE_FAILED_TITLE, message: outcome.message };
}

/** A connection check that fails is not an answer: the request is tried. */
async function isOffline(isOnline: () => Promise<boolean>): Promise<boolean> {
  try {
    return !(await isOnline());
  } catch {
    return false;
  }
}

/**
 * Sends the event under `orgId` as `userId` and says what came of it. Never
 * throws. `isOnline` is the phone's connection check (sync.ts): with no
 * connection nothing is sent.
 */
export async function createScheduleEvent(
  form: ScheduleEventForm,
  orgId: string,
  userId: string,
  isOnline: () => Promise<boolean>,
): Promise<ScheduleCreateOutcome> {
  if (await isOffline(isOnline)) return { kind: 'refused', message: CONNECTION_FAILURE_COPY };
  // Set as the request is handed to the network: a failure before that sent nothing.
  let sent = false;
  let answer: unknown;
  try {
    answer = await api<unknown>(SCHEDULE_CREATE_PATH, {
      method: 'POST',
      body: scheduleCreateBody(form),
      orgId,
      asUserId: userId,
      onSend: () => {
        sent = true;
      },
    });
  } catch (e) {
    return scheduleCreateFailure(e, sent);
  }
  const a =
    answer !== null && typeof answer === 'object' && !Array.isArray(answer)
      ? (answer as { ok?: unknown; id?: unknown })
      : {};
  if (a.ok === true && typeof a.id === 'string' && a.id !== '') return { kind: 'saved', id: a.id };
  // A 2xx that is not the route's answer does not say the event was saved.
  return { kind: 'unconfirmed', message: SCHEDULE_CREATE_COPY.maybeSaved };
}

/** A sentence from the server, when it is one (api() puts a bare code in `message`). */
function serverSentence(e: unknown): string | null {
  if (!(e instanceof Error)) return null;
  const m = e.message.trim();
  if (!m || /^[a-z0-9_]+$/.test(m)) return null;
  return m;
}

/**
 * What a failed request means. `sent` is whether the request was handed to
 * the network. A 4xx is the route refusing before it writes; a server error,
 * or no answer once the request left, leaves the event's state unknown.
 */
export function scheduleCreateFailure(e: unknown, sent: boolean): ScheduleCreateOutcome {
  const refused = (message: string): ScheduleCreateOutcome => ({ kind: 'refused', message });
  const unconfirmed: ScheduleCreateOutcome = {
    kind: 'unconfirmed',
    message: SCHEDULE_CREATE_COPY.maybeSaved,
  };

  // The one 503 core marks as given before any work.
  if (isRefusedBeforeAnyWrite(e)) return refused(CONTEXT_UNAVAILABLE_COPY);

  const fields =
    e !== null && typeof e === 'object'
      ? (e as { status?: unknown; code?: unknown; details?: unknown })
      : {};
  const status = typeof fields.status === 'number' ? fields.status : null;
  const code = typeof fields.code === 'string' ? fields.code : undefined;
  const reason =
    fields.details !== null && typeof fields.details === 'object'
      ? (fields.details as { reason?: unknown }).reason
      : undefined;

  if (status === null) {
    // The session read for the bearer is another account's, or there is none:
    // api() sent nothing.
    if (e instanceof Error && e.name === 'OutboxSessionChangedError') {
      return refused(SIGN_IN_AGAIN_COPY);
    }
    if (!sent) return refused(CONNECTION_FAILURE_COPY);
    // A timeout, a dropped connection, or a 2xx body the app cannot read.
    return unconfirmed;
  }
  if (status === 401) return refused(SCHEDULE_CREATE_COPY.sessionEnded);
  if (status === 403) {
    if (reason === 'mfa_required') return refused(AUTHENTICATOR_SET_UP_OWED_COPY);
    if (reason === 'aal2_required' || code === 'aal2_required') {
      return refused(SCHEDULE_CREATE_COPY.codeOwed);
    }
    if (code === 'module_disabled') return refused(SCHEDULE_CREATE_COPY.moduleOff);
    // A missing permission, a warehouse outside the person's access, or a 403
    // with no body.
    return refused(SCHEDULE_CREATE_COPY.notAllowed);
  }
  if (status === 429) return refused(SCHEDULE_CREATE_COPY.tooMany);
  // Any other server error may come after the event was written. Only core's
  // predicate above says otherwise; a 503 without its mark is not read here
  // as "nothing saved".
  if (status >= 500 || status < 400) return unconfirmed;
  return refused(serverSentence(e) ?? statusSentence(status));
}
