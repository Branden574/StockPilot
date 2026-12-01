'use server';

import { revalidatePath } from 'next/cache';

import { uuidSchema } from '@stockpilot/core';

import { rethrowControlFlow } from '@/lib/control-flow';
import { uncheckedAccessMessage } from '@/server/lib/action-error-result';
import { ServiceError, withContext } from '@/server/services/context';
import { MaintenanceRequestsService } from '@/server/services/maintenance-requests';
import { MaintenanceShareLinksService } from '@/server/services/maintenance-share-links';

type ActionResult<T> = ({ ok: true } & T) | { error: { message: string } };

function fail(e: unknown): { error: { message: string } } {
  rethrowControlFlow(e);
  // A check of the caller's access that could not be read: its own sentence.
  const unchecked = uncheckedAccessMessage(e, 'actions.maintenance_requests');
  if (unchecked) return { error: { message: unchecked } };
  if (e instanceof ServiceError) return { error: { message: e.message } };
  return { error: { message: 'Something went wrong. Please try again.' } };
}

/**
 * M6: every action below takes an `id` straight off a URL segment or a
 * client call — untyped, un-narrowed. Without this, a malformed value (a
 * truncated paste, a hand-edited URL) reaches `.eq('id', id)` in the
 * service and comes back from Postgres as an opaque 22P02 internal_error
 * instead of a clear, actionable validation_error. Checked at THIS
 * boundary (not inside the service) because the service's own test suite
 * exercises every method with short mock ids ('r1', 'note1', ...) that
 * are valid stand-ins for a row id but not valid UUIDs — pushing the
 * check into the service would mean rewriting that entire fixture set for
 * a concern that only ever originates here, at the untrusted edge.
 */
function assertValidId(id: string): void {
  if (!uuidSchema.safeParse(id).success) {
    throw new ServiceError('validation_error', 'That request id is not valid.');
  }
}

export async function createMaintenanceRequestAction(
  values: unknown,
): Promise<ActionResult<{ id: string; requestNumber: number; createdAt: string }>> {
  try {
    const ctx = await withContext();
    const res = await new MaintenanceRequestsService(ctx).create(values, { webForm: true });
    revalidatePath('/dashboard/maintenance');
    return { ok: true, ...res };
  } catch (e) {
    return fail(e);
  }
}

export async function updateMaintenanceRequestAction(
  id: string,
  values: unknown,
): Promise<ActionResult<object>> {
  try {
    assertValidId(id);
    const ctx = await withContext();
    await new MaintenanceRequestsService(ctx).update(id, values, { webForm: true });
    // M8: the list view (status/subject columns) can go stale after an
    // edit too, not just the detail page — every other mutating action in
    // this file already revalidates both paths.
    revalidatePath('/dashboard/maintenance');
    revalidatePath(`/dashboard/maintenance/${id}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function archiveMaintenanceRequestAction(id: string): Promise<ActionResult<object>> {
  try {
    assertValidId(id);
    const ctx = await withContext();
    await new MaintenanceRequestsService(ctx).archive(id);
    revalidatePath('/dashboard/maintenance');
    revalidatePath(`/dashboard/maintenance/${id}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function cancelMaintenanceRequestAction(id: string): Promise<ActionResult<object>> {
  try {
    assertValidId(id);
    const ctx = await withContext();
    await new MaintenanceRequestsService(ctx).cancel(id);
    revalidatePath('/dashboard/maintenance');
    revalidatePath(`/dashboard/maintenance/${id}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** manage-only (service-enforced). `values` is the resolve-dialog's raw
 *  input — the service re-parses it with maintenanceResolveSchema; this
 *  action never validates the shape itself, matching every other
 *  values-pass-through action in this file. */
export async function resolveMaintenanceRequestAction(
  id: string,
  values: unknown,
): Promise<ActionResult<object>> {
  try {
    assertValidId(id);
    const ctx = await withContext();
    await new MaintenanceRequestsService(ctx).resolve(id, values);
    revalidatePath('/dashboard/maintenance');
    revalidatePath(`/dashboard/maintenance/${id}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function assignMaintenanceOwnerAction(
  id: string,
  userId: string | null,
): Promise<ActionResult<object>> {
  try {
    assertValidId(id);
    const ctx = await withContext();
    await new MaintenanceRequestsService(ctx).assignLocalOwner(id, userId);
    revalidatePath(`/dashboard/maintenance/${id}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function addMaintenanceNoteAction(
  id: string,
  body: string,
): Promise<ActionResult<{ id: string }>> {
  try {
    assertValidId(id);
    const ctx = await withContext();
    const res = await new MaintenanceRequestsService(ctx).addNote(id, body);
    revalidatePath(`/dashboard/maintenance/${id}`);
    return { ok: true, ...res };
  } catch (e) {
    return fail(e);
  }
}

/**
 * The request's live share link (made when there is none) and its URL — the
 * Photo share link card's explicit button. The same URL every time while the
 * link is live: asking again ends nothing. After a manager's revoke, a
 * manager's press makes a new link (turns links back on); anyone else is
 * refused.
 */
export async function issueMaintenanceShareLinkAction(
  id: string,
): Promise<ActionResult<{ url: string; expiresAt: string }>> {
  try {
    assertValidId(id);
    const ctx = await withContext();
    const link = await new MaintenanceShareLinksService(ctx).issueLink(id, { restoreAfterRevoke: true });
    revalidatePath(`/dashboard/maintenance/${id}`);
    return { ok: true, url: link.url, expiresAt: link.expiresAt };
  } catch (e) {
    return fail(e);
  }
}

/**
 * The photos link for an email draft, asked for at the moment the person
 * opens the draft or copies its text (Open in Outlook, Open in Default Email
 * App, Copy Email Details). May make the request's live link when there is
 * none; never rotates or extends it, never makes one after a manager's
 * revoke. `url: null` means the draft goes out with today's text. Nothing is
 * revalidated: the page shows no address.
 */
export async function prepareMaintenanceDraftLinkAction(
  id: string,
): Promise<ActionResult<{ url: string | null }>> {
  try {
    assertValidId(id);
    const ctx = await withContext();
    const link = await new MaintenanceShareLinksService(ctx).ensureDraftLink(id);
    return { ok: true, url: link?.url ?? null };
  } catch (e) {
    return fail(e);
  }
}

/** manage-only (service-enforced). Ends the request's live share link and
 *  keeps links off for the request until a manager makes a new one. */
export async function revokeMaintenanceShareLinkAction(id: string): Promise<ActionResult<object>> {
  try {
    assertValidId(id);
    const ctx = await withContext();
    await new MaintenanceShareLinksService(ctx).revoke(id);
    revalidatePath(`/dashboard/maintenance/${id}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Called AFTER window.open succeeds (R3 ordering — never before, so a
 *  popup-blocked draft is never mistakenly recorded as opened). Returns the
 *  new count so the duplicate-draft dialog can arm itself. */
export async function recordMaintenanceDraftOpenedAction(
  id: string,
): Promise<ActionResult<{ openCount: number }>> {
  try {
    assertValidId(id);
    const ctx = await withContext();
    const res = await new MaintenanceRequestsService(ctx).recordDraftOpened(id);
    return { ok: true, ...res };
  } catch (e) {
    return fail(e);
  }
}
