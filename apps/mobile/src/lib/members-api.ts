import { AUTHENTICATOR_SET_UP_OWED_COPY, isRefusedBeforeAnyWrite } from '@stockpilot/core';

import { api } from './api';
import { SIGN_IN_AGAIN_COPY, statusSentence } from './api-error-body';
import { describeNoAnswer } from './connection-copy';
import {
  fetchAllPages,
  idReadSelect,
  type IdReadClient,
  type PageResult,
} from './id-batches';

/**
 * Settings > Team on the phone saves a member's role and a viewer's category
 * access through the routes the website's Team page shares:
 *
 *   PATCH /api/v1/members/[id]/role             { role }
 *   POST  /api/v1/members/[id]/category-access  { categoryId, granted }
 *
 * `[id]` is the membership's own id (organization_members.id), not the
 * account's. The server checks who may make the change, makes it and records
 * it; the phone writes neither table itself.
 *
 * ONLINE ONLY: nothing is queued. Each request is sent under the workspace
 * whose list is on screen and only under the account that list was read for
 * (api()'s `orgId` and `asUserId`): if the session read for the bearer is
 * another account's, or there is none, nothing is sent.
 *
 * The reads this screen needs beside them are here too: a member's role as
 * the database has it now, every category of the workspace (paged, so a long
 * list is whole), and a member's category grants.
 */

export type AssignableMemberRole = 'admin' | 'manager' | 'staff' | 'viewer';

/** The route's address for one member's role; the id is one path segment. */
export function memberRolePath(memberId: string): string {
  return `/api/v1/members/${encodeURIComponent(memberId)}/role`;
}

/** The route's address for one member's category access. */
export function memberCategoryAccessPath(memberId: string): string {
  return `/api/v1/members/${encodeURIComponent(memberId)}/category-access`;
}

/**
 * An answer of 2xx that is not the route's shape: the app cannot tell from it
 * whether the change was saved.
 */
export class MemberAnswerUnreadError extends Error {
  override readonly name = 'MemberAnswerUnreadError';
  constructor() {
    super(statusSentence(500));
  }
}

/**
 * Asks the server to change the member's role. Resolves with the role the
 * server says it saved; throws api()'s error for a refusal or a request with
 * no answer, and MemberAnswerUnreadError for an answer it cannot read.
 */
export async function saveMemberRole(
  memberId: string,
  role: AssignableMemberRole,
  orgId: string,
  userId: string,
): Promise<{ role: AssignableMemberRole }> {
  const answer = await api<unknown>(memberRolePath(memberId), {
    method: 'PATCH',
    body: { role },
    orgId,
    asUserId: userId,
  });
  const a = answer !== null && typeof answer === 'object' ? (answer as Record<string, unknown>) : {};
  if (a.ok !== true || a.role !== role) throw new MemberAnswerUnreadError();
  return { role };
}

/**
 * Asks the server to grant (`granted: true`) or remove one category for one
 * member. Resolves with what the server says that category now is for the
 * member; throws as saveMemberRole does.
 */
export async function saveMemberCategoryGrant(
  memberId: string,
  categoryId: string,
  granted: boolean,
  orgId: string,
  userId: string,
): Promise<{ granted: boolean; changed: boolean }> {
  const answer = await api<unknown>(memberCategoryAccessPath(memberId), {
    method: 'POST',
    body: { categoryId, granted },
    orgId,
    asUserId: userId,
  });
  const a = answer !== null && typeof answer === 'object' ? (answer as Record<string, unknown>) : {};
  if (a.ok !== true || a.granted !== granted || typeof a.changed !== 'boolean') {
    throw new MemberAnswerUnreadError();
  }
  return { granted, changed: a.changed };
}

export interface MemberWriteFailure {
  /** The one sentence to show. */
  message: string;
  /**
   * True when the server answered that it saved nothing. False when no answer
   * came, or the answer does not say (a server error, an answer the app cannot
   * read): the change may or may not be saved, so the caller reads the
   * database again before it shows either result.
   */
  refused: boolean;
  /** True when the member or the grant is no longer what the screen shows. */
  stale: boolean;
}

/** A sentence from the server, when it is one (api() puts a bare code in `message`). */
function serverSentence(e: unknown): string | null {
  if (!(e instanceof Error)) return null;
  const m = e.message.trim();
  if (!m || /^[a-z0-9_]+$/.test(m)) return null;
  return m;
}

/**
 * What a failed save says. A refusal is said in the server's own sentence,
 * with two exceptions: an account that must set up an authenticator first
 * reads core's sentence for that (chosen by the answer's reason, never its
 * words), and a 401, whose answer carries no sentence, reads the app's
 * sign-in-again sentence. A request that got no answer reads the app's one
 * connection sentence, never the network layer's text.
 */
export function describeMemberWriteFailure(e: unknown): MemberWriteFailure {
  if (e instanceof MemberAnswerUnreadError) {
    return { message: e.message, refused: false, stale: false };
  }
  const fields =
    e !== null && typeof e === 'object' ? (e as { status?: unknown; details?: unknown }) : {};
  const status = typeof fields.status === 'number' ? fields.status : null;
  if (status === null) {
    // Sent under another account's session, or none: api() sent nothing.
    if (e instanceof Error && e.name === 'OutboxSessionChangedError') {
      return { message: SIGN_IN_AGAIN_COPY, refused: true, stale: false };
    }
    // A 2xx whose body is not JSON: an answer came that the app cannot read.
    if (e instanceof SyntaxError) {
      return { message: statusSentence(500), refused: false, stale: false };
    }
    return { message: describeNoAnswer(e), refused: false, stale: false };
  }
  const reason =
    fields.details !== null && typeof fields.details === 'object'
      ? (fields.details as { reason?: unknown }).reason
      : undefined;
  const message =
    status === 403 && reason === 'mfa_required'
      ? AUTHENTICATOR_SET_UP_OWED_COPY
      : status === 401
        ? SIGN_IN_AGAIN_COPY
        : (serverSentence(e) ?? statusSentence(status));
  // A server error may come after the change was made. The one exception is
  // the answer core marks as given before any work.
  const refused = status < 500 || isRefusedBeforeAnyWrite(e);
  return { message, refused, stale: status === 404 || status === 409 };
}

/** A read that answered, or the reason it did not. Never an empty value standing in for an error. */
export type MemberRead<T> = { data: T; error: null } | { data: null; error: { message: string } };

function readFailure(e: unknown): { data: null; error: { message: string } } {
  return { data: null, error: { message: e instanceof Error && e.message ? e.message : 'read failed' } };
}

/**
 * The member's role as the database has it now, by membership id; `role` is
 * null when the member is no longer in the workspace.
 */
export async function readMemberRole(
  client: IdReadClient,
  orgId: string,
  memberId: string,
): Promise<MemberRead<{ role: string | null }>> {
  try {
    const rows = await fetchAllPages<{ id: string; role: string }>(
      (from, to) =>
        idReadSelect(client, 'organization_members', 'id, role')
          .eq('organization_id', orgId)
          .eq('id', memberId)
          .order('id', { ascending: true })
          .range(from, to) as PromiseLike<PageResult<{ id: string; role: string }>>,
    );
    return { data: { role: rows[0]?.role ?? null }, error: null };
  } catch (e) {
    return readFailure(e);
  }
}

/** What came of a role change, after the database was read again where the answer did not say. */
export type MemberRoleChange =
  /** The member has the new role. */
  | { kind: 'saved'; role: string }
  /** The server answered that it saved nothing; `stale` when the member is no longer as shown. */
  | { kind: 'refused'; message: string; stale: boolean }
  /**
   * No clear answer came, and the member's row, read again, does not have the
   * new role: `role` is what it has (null when the member is gone).
   */
  | { kind: 'not-saved'; message: string; role: string | null }
  /** No clear answer came and the row could not be read either: the role is not known. */
  | { kind: 'unconfirmed'; message: string };

/**
 * Sends the role change and says what came of it. Never throws.
 *
 * An answered success or refusal is the result. After a request that got no
 * clear answer the change may or may not be saved, so the member's row is
 * read again first, and the result is what the row says.
 */
export async function changeMemberRole(
  input: { memberId: string; role: AssignableMemberRole; orgId: string; userId: string },
  client: IdReadClient,
): Promise<MemberRoleChange> {
  let failure: MemberWriteFailure;
  try {
    const saved = await saveMemberRole(input.memberId, input.role, input.orgId, input.userId);
    return { kind: 'saved', role: saved.role };
  } catch (e) {
    failure = describeMemberWriteFailure(e);
  }
  if (failure.refused) return { kind: 'refused', message: failure.message, stale: failure.stale };
  const read = await readMemberRole(client, input.orgId, input.memberId);
  if (read.error) return { kind: 'unconfirmed', message: failure.message };
  if (read.data.role === input.role) return { kind: 'saved', role: input.role };
  return { kind: 'not-saved', message: failure.message, role: read.data.role };
}

export interface CategoryOption {
  id: string;
  name: string;
}

/**
 * Every category of the workspace that is not deleted, by name: read page by
 * page, so a workspace with more categories than one page holds lists them
 * all.
 */
export async function readAllCategories(
  client: IdReadClient,
  orgId: string,
): Promise<MemberRead<CategoryOption[]>> {
  try {
    const rows = await fetchAllPages<CategoryOption>(
      (from, to) =>
        idReadSelect(client, 'categories', 'id, name')
          .eq('organization_id', orgId)
          // A deleted category is kept as a row; it is not listed.
          .is('deleted_at', null)
          .order('name', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to) as PromiseLike<PageResult<CategoryOption>>,
    );
    return { data: rows, error: null };
  } catch (e) {
    return readFailure(e);
  }
}

/** The ids of the categories granted to one member (by account id), read in full. */
export async function readMemberCategoryGrants(
  client: IdReadClient,
  orgId: string,
  memberUserId: string,
): Promise<MemberRead<string[]>> {
  try {
    const rows = await fetchAllPages<{ category_id: string }>(
      (from, to) =>
        idReadSelect(client, 'user_category_assignments', 'category_id')
          .eq('organization_id', orgId)
          .eq('user_id', memberUserId)
          .order('category_id', { ascending: true })
          .range(from, to) as PromiseLike<PageResult<{ category_id: string }>>,
    );
    return { data: rows.map((r) => r.category_id), error: null };
  } catch (e) {
    return readFailure(e);
  }
}
