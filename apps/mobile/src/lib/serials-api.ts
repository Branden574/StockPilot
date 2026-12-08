import {
  AUTHENTICATOR_SET_UP_OWED_COPY,
  CONTEXT_UNAVAILABLE_COPY,
  isRefusedBeforeAnyWrite,
} from '@stockpilot/core';

import { api } from './api';
import { SIGN_IN_AGAIN_COPY, statusSentence } from './api-error-body';
import { CONNECTION_FAILURE_COPY, describeNoAnswer } from './connection-copy';
import {
  fetchAllPages,
  fetchAllRowsByIds,
  idReadSelect,
  type IdReadClient,
  type PageResult,
} from './id-batches';
import type { SerialStatus } from './serials';
import { TOO_MANY_TRIES_COPY } from './too-many-tries-copy';

/**
 * Serial numbers on the phone's item screen are added, given a status and
 * deleted through the routes the website's item page shares:
 *
 *   POST   /api/v1/items/[id]/serials  { warehouseId, serials }   201 { ok, added }
 *   PATCH  /api/v1/serials/[id]        { status }                 200 { ok, id, itemId, serialNumber, status }
 *   DELETE /api/v1/serials/[id]                                   200 { ok, itemId }
 *
 * The server checks who may make the change, makes it and records it; the
 * phone writes no serial number row itself. It still reads them.
 *
 * ONLINE ONLY: nothing is queued. Each request is sent under the organization
 * on screen and only under the account on screen (api()'s `orgId` and
 * `asUserId`): if the session read for the bearer is another account's, or
 * there is none, nothing is sent.
 *
 * Only an answered success counts as saved. After a request that got no clear
 * answer (no answer at all, a server error, a 2xx that is not the route's
 * answer) the change may or may not be saved, so the rows are read again
 * first, and the result is what they say. When that read fails too, the
 * result is not known, and it is said so.
 *
 * Every sentence a person reads is chosen here by the answer's status, code
 * and details; the server's permission words are never shown, and neither is
 * a bare code, the network layer's text or a body the app cannot read.
 */

/** The route's address for one item's serial numbers; the id is one path segment. */
export function itemSerialsPath(itemId: string): string {
  return `/api/v1/items/${encodeURIComponent(itemId)}/serials`;
}

/** The route's address for one serial number. */
export function serialPath(serialId: string): string {
  return `/api/v1/serials/${encodeURIComponent(serialId)}`;
}

export const SERIAL_CHANGE_COPY = {
  notAllowed: 'You do not have access to do that in this organization.',
  codeOwed: 'Enter your authenticator code, then try again.',
  sessionEnded: 'Your session has ended. Sign in again.',
  tooMany: TOO_MANY_TRIES_COPY,
  duplicate: (serial: string) =>
    `Serial ${serial} already exists for this item. Remove it and try again.`,
  duplicateUnnamed: 'One of these serials already exists for this item.',
  fromReceipt: 'This serial was captured at a purchase order receipt. Change its status instead.',
  numberTaken: 'That serial number is already on this item.',
  updateGone: (serial: string) =>
    `Could not update ${serial} — it may have been removed or you may not have access.`,
  deleteGone: (serial: string) =>
    `Could not delete ${serial} — it may be receipt-linked or already removed.`,
} as const;

/** What the read after an unclear answer needs, and the phone's connection check (sync.ts). */
export interface SerialChangeDeps {
  client: IdReadClient;
  isOnline: () => Promise<boolean>;
}

type SerialChange = 'add' | 'status' | 'delete';

interface SerialFailure {
  /** The one sentence to show. */
  message: string;
  /**
   * True when the server answered that it saved nothing, or nothing was sent.
   * False when the change may or may not be saved.
   */
  refused: boolean;
  /** True when the server answered that the serial number is not there. */
  gone: boolean;
}

/** A connection check that fails is not an answer: the request is tried. */
async function isOffline(isOnline: () => Promise<boolean>): Promise<boolean> {
  try {
    return !(await isOnline());
  } catch {
    return false;
  }
}

/** A sentence from the server, when it is one (api() puts a bare code in `message`). */
function serverSentence(e: unknown): string | null {
  if (!(e instanceof Error)) return null;
  const m = e.message.trim();
  if (!m || /^[a-z0-9_]+$/.test(m)) return null;
  return m;
}

/** The first serial number a conflict names, when it names one. */
function firstDuplicate(details: unknown): string | null {
  if (details === null || typeof details !== 'object') return null;
  const list = (details as { duplicates?: unknown }).duplicates;
  if (!Array.isArray(list)) return null;
  const first: unknown = list[0];
  return typeof first === 'string' && first !== '' ? first : null;
}

/**
 * What a failed request means for one kind of change. `sent` is whether the
 * request was handed to the network; `serial` is the number the sentences
 * about one serial number name.
 */
function serialFailure(e: unknown, sent: boolean, change: SerialChange, serial: string): SerialFailure {
  const refused = (message: string, gone = false): SerialFailure => ({ message, refused: true, gone });
  const unclear = (message: string): SerialFailure => ({ message, refused: false, gone: false });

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
    // A 2xx whose body is not JSON: an answer came that the app cannot read.
    if (e instanceof SyntaxError) return unclear(statusSentence(500));
    // No answer: the app's own sentence, never the network layer's text.
    return unclear(describeNoAnswer(e));
  }
  if (status === 401) return refused(SERIAL_CHANGE_COPY.sessionEnded);
  if (status === 403) {
    if (reason === 'mfa_required') return refused(AUTHENTICATOR_SET_UP_OWED_COPY);
    if (reason === 'aal2_required' || code === 'aal2_required') {
      return refused(SERIAL_CHANGE_COPY.codeOwed);
    }
    return refused(SERIAL_CHANGE_COPY.notAllowed);
  }
  if (status === 404 && code === 'not_found') {
    if (change === 'status') return refused(SERIAL_CHANGE_COPY.updateGone(serial), true);
    if (change === 'delete') return refused(SERIAL_CHANGE_COPY.deleteGone(serial), true);
  }
  if (status === 409) {
    if (change === 'add') {
      const duplicate = firstDuplicate(fields.details);
      return refused(
        duplicate ? SERIAL_CHANGE_COPY.duplicate(duplicate) : SERIAL_CHANGE_COPY.duplicateUnnamed,
      );
    }
    if (change === 'delete') return refused(SERIAL_CHANGE_COPY.fromReceipt);
    return refused(SERIAL_CHANGE_COPY.numberTaken);
  }
  if (status === 429) return refused(SERIAL_CHANGE_COPY.tooMany);
  // Any other server error may come after the change was made. Only core's
  // predicate above says otherwise.
  if (status >= 500 || status < 400) return unclear(serverSentence(e) ?? statusSentence(status));
  return refused(serverSentence(e) ?? statusSentence(status));
}

/** A 2xx that is not the route's answer: the app cannot tell from it whether the change was saved. */
const ANSWER_UNREAD: SerialFailure = { message: statusSentence(500), refused: false, gone: false };

const NOT_SENT: SerialFailure = { message: CONNECTION_FAILURE_COPY, refused: true, gone: false };

function asRecord(answer: unknown): Record<string, unknown> {
  return answer !== null && typeof answer === 'object' && !Array.isArray(answer)
    ? (answer as Record<string, unknown>)
    : {};
}

/** A read that answered, or one that did not. Never an empty value standing in for a failure. */
type SerialRead<T> = { ok: true; value: T } | { ok: false };

/**
 * One serial number's status as the database has it now, by row id in the
 * organization; null when the row is not there.
 */
export async function readSerialStatus(
  client: IdReadClient,
  orgId: string,
  serialId: string,
): Promise<SerialRead<string | null>> {
  try {
    const rows = await fetchAllPages<{ id: string; current_status: string }>(
      (from, to) =>
        idReadSelect(client, 'serial_registry', 'id, current_status')
          .eq('organization_id', orgId)
          .eq('id', serialId)
          .order('id', { ascending: true })
          .range(from, to) as PromiseLike<PageResult<{ id: string; current_status: string }>>,
    );
    return { ok: true, value: rows[0]?.current_status ?? null };
  } catch {
    return { ok: false };
  }
}

/** Whether every one of `serials` is on the item now, in the organization. */
export async function readSerialsAllOnItem(
  client: IdReadClient,
  orgId: string,
  itemId: string,
  serials: readonly string[],
): Promise<SerialRead<boolean>> {
  try {
    const rows = await fetchAllRowsByIds<{ id: string; serial_number: string }>(
      [...serials],
      (batch) => (from, to) =>
        idReadSelect(client, 'serial_registry', 'id, serial_number')
          .eq('organization_id', orgId)
          .eq('item_id', itemId)
          .in('serial_number', batch)
          .order('id', { ascending: true })
          .range(from, to) as PromiseLike<PageResult<{ id: string; serial_number: string }>>,
    );
    const found = new Set(rows.map((r) => r.serial_number));
    return { ok: true, value: serials.length > 0 && serials.every((s) => found.has(s)) };
  } catch {
    return { ok: false };
  }
}

export type SerialAddOutcome =
  /** The serial numbers are on the item. */
  | { kind: 'saved'; added: number }
  /** The server answered that it saved nothing, or nothing was sent. */
  | { kind: 'refused'; message: string }
  /** No clear answer came, and the item, read again, does not hold them all. */
  | { kind: 'not-saved'; message: string }
  /** No clear answer came and the item could not be read either. */
  | { kind: 'unconfirmed'; message: string };

/**
 * Adds `serials` (trimmed, one each, as the sheet lists them) to the item at
 * the warehouse and says what came of it. Never throws.
 *
 * `recheck` is for a try after one whose result is not known: the earlier
 * request may have saved them, so even an answered refusal is followed by the
 * read, and only the read decides. A refusal alone never stands in for it.
 */
export async function addItemSerials(
  input: {
    itemId: string;
    warehouseId: string;
    serials: readonly string[];
    orgId: string;
    userId: string;
    recheck?: boolean;
  },
  deps: SerialChangeDeps,
): Promise<SerialAddOutcome> {
  let failure: SerialFailure;
  if (await isOffline(deps.isOnline)) {
    failure = NOT_SENT;
  } else {
    let sent = false;
    try {
      const answer = asRecord(
        await api<unknown>(itemSerialsPath(input.itemId), {
          method: 'POST',
          body: { warehouseId: input.warehouseId, serials: [...input.serials] },
          orgId: input.orgId,
          asUserId: input.userId,
          onSend: () => {
            sent = true;
          },
        }),
      );
      if (answer.ok === true && typeof answer.added === 'number') {
        return { kind: 'saved', added: answer.added };
      }
      failure = ANSWER_UNREAD;
    } catch (e) {
      failure = serialFailure(e, sent, 'add', '');
    }
  }
  if (failure.refused && !input.recheck) return { kind: 'refused', message: failure.message };
  const read = await readSerialsAllOnItem(deps.client, input.orgId, input.itemId, input.serials);
  if (!read.ok) return { kind: 'unconfirmed', message: failure.message };
  if (read.value) return { kind: 'saved', added: input.serials.length };
  return failure.refused
    ? { kind: 'refused', message: failure.message }
    : { kind: 'not-saved', message: failure.message };
}

export type SerialStatusOutcome =
  /** The serial number has the new status. */
  | { kind: 'saved'; status: SerialStatus }
  /** The server answered that it saved nothing; `gone` when the serial number is not there. */
  | { kind: 'refused'; message: string; gone: boolean }
  /**
   * No clear answer came, and the row, read again, does not have the new
   * status: `status` is what it has (null when the row is gone).
   */
  | { kind: 'not-saved'; message: string; status: string | null }
  /** No clear answer came and the row could not be read either. */
  | { kind: 'unconfirmed'; message: string };

/** Sets one serial number's status and says what came of it. Never throws. */
export async function changeSerialStatus(
  input: {
    serialId: string;
    serialNumber: string;
    status: SerialStatus;
    orgId: string;
    userId: string;
  },
  deps: SerialChangeDeps,
): Promise<SerialStatusOutcome> {
  if (await isOffline(deps.isOnline)) {
    return { kind: 'refused', message: NOT_SENT.message, gone: false };
  }
  let failure: SerialFailure;
  let sent = false;
  try {
    const answer = asRecord(
      await api<unknown>(serialPath(input.serialId), {
        method: 'PATCH',
        body: { status: input.status },
        orgId: input.orgId,
        asUserId: input.userId,
        onSend: () => {
          sent = true;
        },
      }),
    );
    if (
      answer.ok === true &&
      typeof answer.id === 'string' &&
      answer.id.toLowerCase() === input.serialId.toLowerCase() &&
      answer.status === input.status
    ) {
      return { kind: 'saved', status: input.status };
    }
    failure = ANSWER_UNREAD;
  } catch (e) {
    failure = serialFailure(e, sent, 'status', input.serialNumber);
  }
  if (failure.refused) return { kind: 'refused', message: failure.message, gone: failure.gone };
  const read = await readSerialStatus(deps.client, input.orgId, input.serialId);
  if (!read.ok) return { kind: 'unconfirmed', message: failure.message };
  if (read.value === input.status) return { kind: 'saved', status: input.status };
  if (read.value === null) {
    return {
      kind: 'not-saved',
      message: SERIAL_CHANGE_COPY.updateGone(input.serialNumber),
      status: null,
    };
  }
  return { kind: 'not-saved', message: failure.message, status: read.value };
}

export type SerialDeleteOutcome =
  /** The serial number is no longer on the item. */
  | { kind: 'saved' }
  /** The server answered that it deleted nothing; `gone` when the serial number was not there. */
  | { kind: 'refused'; message: string; gone: boolean }
  /** No clear answer came, and the row, read again, is still there. */
  | { kind: 'not-saved'; message: string }
  /** No clear answer came and the row could not be read either. */
  | { kind: 'unconfirmed'; message: string };

/** Deletes one serial number that was added by hand and says what came of it. Never throws. */
export async function deleteSerial(
  input: { serialId: string; serialNumber: string; orgId: string; userId: string },
  deps: SerialChangeDeps,
): Promise<SerialDeleteOutcome> {
  if (await isOffline(deps.isOnline)) {
    return { kind: 'refused', message: NOT_SENT.message, gone: false };
  }
  let failure: SerialFailure;
  let sent = false;
  try {
    const answer = asRecord(
      await api<unknown>(serialPath(input.serialId), {
        method: 'DELETE',
        orgId: input.orgId,
        asUserId: input.userId,
        onSend: () => {
          sent = true;
        },
      }),
    );
    if (answer.ok === true && typeof answer.itemId === 'string') return { kind: 'saved' };
    failure = ANSWER_UNREAD;
  } catch (e) {
    failure = serialFailure(e, sent, 'delete', input.serialNumber);
  }
  if (failure.refused) return { kind: 'refused', message: failure.message, gone: failure.gone };
  const read = await readSerialStatus(deps.client, input.orgId, input.serialId);
  if (!read.ok) return { kind: 'unconfirmed', message: failure.message };
  if (read.value === null) return { kind: 'saved' };
  return { kind: 'not-saved', message: failure.message };
}
