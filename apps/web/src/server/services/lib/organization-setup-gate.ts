import { isAdminRole, type Permission } from '@stockpilot/core';

import { reportError } from '@/lib/error-reporter';

import { assertPermission, mfaGateError, ServiceError, type ServiceContext } from '../context';

/**
 * The organization's setup: its warehouses, its charters and their links, and
 * the public request settings. Every write policy on these rows asks the admin
 * role (organizations_update, charters_admin_write and warehouses_admin_write
 * in 0140, wc_admin_write in 0321), while organization:update can be given to
 * a member below admin. Such a member's UPDATE or DELETE changed no row with no
 * error, and the screen said it was saved; an INSERT was refused and they read
 * "An internal error occurred" (B99). The screens offer these changes through
 * core canEditOrganizationSetup; the services check the same before any read or
 * write.
 */

/** W1: a member below admin, up front. */
export const WAREHOUSE_SETUP_OWNER_ADMIN_ONLY_COPY =
  'Only owners and admins can change warehouses and charters. Nothing was saved.';

/** W2: a member below admin, up front (Settings > Public requests). */
export const PUBLIC_REQUEST_SETTINGS_OWNER_ADMIN_ONLY_COPY =
  'Only owners and admins can change the public request settings. Nothing was saved.';

/**
 * W3: the check passed, but the save's first write was refused or changed no
 * row. Not role words: once the check has passed, a tab left on another
 * organization (the active organization is shared by every tab) or an expired
 * act-as seat refuses the same way.
 */
export const SETUP_NOTHING_SAVED_COPY = 'Nothing was saved. Reload the page and try again.';

/** W4: a later write of the save failed after an earlier one landed. */
export const SETUP_PARTLY_SAVED_COPY =
  'Part of this change was not saved. Reload the page to see what was saved.';

/**
 * Owner or admin who holds organization:update, in this order: the MFA
 * step-up first (as assertPermission does), then the role, with `refusal` (W1
 * or W2), then the permission, so an admin whose organization:update was
 * revoked keeps "Missing permission: organization:update". A service with a
 * module check runs that first.
 */
export function assertCanEditOrganizationSetup(ctx: ServiceContext, refusal: string): void {
  if (ctx.mfaRequired && !ctx.mfaSatisfied) throw mfaGateError(ctx);
  if (!isAdminRole(ctx.role)) throw new ServiceError('forbidden', refusal);
  assertPermission(ctx, 'organization:update');
}

/**
 * Said to an owner-or-admin-only write by a member below admin who holds the
 * permission: the procedure category rules ask the admin role beside
 * organization:update.
 */
export const PROCEDURE_CATEGORIES_OWNER_ADMIN_ONLY_COPY =
  'Only owners and admins can change procedure categories. Nothing was saved.';

/**
 * A write whose row rule asks the admin role and a permission (the Team
 * member and invite rules, the procedure category rules). The permission is
 * asked first, as assertPermission does with the MFA step-up before it, so a
 * member without it keeps "Missing permission: ..."; a member who holds it
 * below admin is refused with `refusal`, before any read or write.
 */
export function assertOwnerOrAdminHolding(
  ctx: ServiceContext,
  permission: Permission,
  refusal: string,
): void {
  assertPermission(ctx, permission);
  if (!isAdminRole(ctx.role)) throw new ServiceError('forbidden', refusal);
}

/** W3 as the error a service throws. */
export function setupNothingSaved(): ServiceError {
  return new ServiceError('conflict', SETUP_NOTHING_SAVED_COPY);
}

/** W4 as the error a service throws. */
export function setupPartlySaved(): ServiceError {
  return new ServiceError('conflict', SETUP_PARTLY_SAVED_COPY);
}

/** Whether an error is W3 or W4: a refusal whose cause its thrower already reported. */
export function isSetupRefusal(e: unknown): boolean {
  return (
    e instanceof ServiceError &&
    e.code === 'conflict' &&
    (e.message === SETUP_NOTHING_SAVED_COPY || e.message === SETUP_PARTLY_SAVED_COPY)
  );
}

/**
 * The server report for a write that failed after the owner-or-admin check
 * passed, sent before the person is answered W3 or W4. Past that check a
 * refused or failed write is not the expected member below admin: it is a
 * missing grant, a changed policy, a bad id or a lost connection, and W3 and
 * W4 are conflicts, which the actions do not report. It carries the step and
 * the error's code only: never the database's text, which can quote a row's
 * values, and no id.
 */
export function reportSetupWriteFailure(step: string, code: string | null | undefined): void {
  const known = code ? code : 'none';
  void reportError(new Error(`${step} failed: code ${known}`), {
    tag: 'organization_setup.write',
    level: 'warning',
    extra: { step, code: known },
  });
}

/** A write the row policy refused (an INSERT, or an UPDATE's new row). */
export function isPolicyRefusal(error: { code?: string | null } | null | undefined): boolean {
  return error?.code === '42501';
}
