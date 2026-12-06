'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { confirmLinkUrl } from '@/lib/auth/confirm-link';
import { accountIdHash } from '@/lib/auth/passkey-bridge';
import { checkPlatformAdmin, isPlatformAdmin } from '@/lib/auth/platform-admin';
import { hashPassphrase, verifyPassphrase } from '@/lib/auth/platform-passphrase';
import { renderWorkspaceReadyEmail } from '@/lib/email/es/families/invites';
import { sendEmail } from '@/lib/email/resend';
import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import { createAdminClient } from '@/lib/supabase/admin';
import { slugify } from '@/lib/utils';
import {
  checkAccountDeletable,
  readAuthEmail,
  removeAvatarObjects,
  settleFailedDelete,
} from '@/server/lib/account-deletion';
import { NOT_SET_UP_MESSAGE, unexpectedActionError } from '@/server/lib/action-error-result';
import { recordPlatformAudit } from '@/server/services/platform/audit';
import { insertAuditRowReported } from '@/server/services/audit';

import { err, ok, storableOrgTimezoneSchema, type ActionResult } from '@stockpilot/core';

const createOrgForSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  name: z.string().trim().min(2).max(120),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(60)
    .regex(/^[a-z0-9-]+$/, 'lowercase letters, numbers, and dashes only')
    .optional(),
  // The create check onboarding uses (B41): a zone the app and the Book Order
  // Totals report both use, or the request is refused before the invite.
  timezone: storableOrgTimezoneSchema('America/Los_Angeles'),
  industry: z.string().trim().max(64).optional().nullable(),
  size: z.string().trim().max(32).optional().nullable(),
});

export type CreateOrgForInput = z.infer<typeof createOrgForSchema>;

/**
 * Platform-admin action — provision a brand-new tenant org for a customer
 * in one shot. Creates the Supabase auth user (which triggers a magic-link
 * invite email), creates the organization, makes the new user the owner,
 * sets it as their default org, and seeds a default warehouse so they
 * land directly on a usable dashboard on first sign-in (skipping
 * /onboarding because the org already exists).
 *
 * Gated by `checkPlatformAdmin({ requireStepUp: true })` — the VERIFIED auth
 * email (auth.getUser, NOT the user-writable profile column) checked against
 * the STOCKPILOT_PLATFORM_ADMIN_EMAILS env var allowlist, plus a fresh MFA
 * step-up. Non-admins get a generic `forbidden` result so the surface area of
 * the check isn't
 * leaked.
 */
export async function createOrgForCustomerAction(
  input: CreateOrgForInput,
): Promise<ActionResult<{ organizationId: string; slug: string; userId: string }>> {
  // Gated on the VERIFIED auth email + a fresh AAL2 step-up: provisioning
  // creates a real auth user + org via the service role, so it's as sensitive
  // as billing/act-as and gets the same step-up.
  const gate = await checkPlatformAdmin({ requireStepUp: true });
  if (!gate.ok) {
    return gate.reason === 'aal2_required'
      ? err('forbidden', 'Re-authenticate with MFA to provision an organization.', {
          reason: 'aal2_required',
        })
      : err('forbidden', 'Not authorized.');
  }
  const session = gate.session;

  const parsed = createOrgForSchema.safeParse(input);
  if (!parsed.success) {
    return err('validation_error', parsed.error.issues[0]?.message ?? 'Invalid input');
  }

  let admin;
  try {
    admin = createAdminClient();
  } catch (e) {
    // Only a server without the service-role key throws here: never the
    // setting's name to the operator (S31); the report names it.
    return unexpectedActionError(e, 'actions.platform_admin.create_org_for_customer', {
      message: NOT_SET_UP_MESSAGE,
      level: 'warning',
    });
  }

  // 1. Invite the user. generateLink({type:'invite'}) creates the auth row
  //    and returns the magic link WITHOUT sending mail — we deliver it via
  //    the app's own Resend transport below. (inviteUserByEmail sends
  //    through Supabase's BUILT-IN mailer, which is capped at ~2 emails/hr
  //    project-wide — the same cap that silently broke password resets,
  //    see requestPasswordResetAction.)
  //
  //    If the email already has an auth account, we fail loudly rather
  //    than silently re-inviting — the operator should pick a different
  //    flow (e.g. inviting them to an existing org).
  const redirectTo = `${env.NEXT_PUBLIC_APP_URL}/dashboard`;
  const { data: invited, error: inviteErr } = await admin.auth.admin.generateLink({
    type: 'invite',
    email: parsed.data.email,
    options: { redirectTo },
  });

  if (inviteErr || !invited?.user) {
    await reportError(inviteErr ?? new Error('invite_user_no_data'), {
      tag: 'platform-admin.invite',
    });
    const msg = inviteErr?.message ?? 'Failed to invite user';
    // Surface "already exists" cleanly so the operator knows to use a
    // different onboarding path; everything else is a generic internal.
    if (/registered|already|exist/i.test(msg)) {
      return err(
        'conflict',
        'An account already exists for this email. Use the regular member-invite flow on an existing org instead.',
      );
    }
    return err('internal_error', 'Failed to invite user.');
  }

  const newUserId = invited.user.id;

  // 2. Ensure the user_profiles row exists. There may be a trigger
  //    handling this already; upsert is the safe shape either way.
  await admin
    .from('user_profiles')
    .upsert({ id: newUserId, email: parsed.data.email }, { onConflict: 'id' });

  // 3. Pick a unique slug — same shape as the self-serve org create.
  const candidateSlug = parsed.data.slug?.length
    ? parsed.data.slug
    : slugify(parsed.data.name);
  const slug = await ensureUniqueSlug(candidateSlug, admin);

  // 4. Create the org. Admin client bypasses RLS — same pattern as
  //    createOrganizationAction in apps/web/src/server/actions/organization.ts.
  const { data: org, error: orgErr } = await admin
    .from('organizations')
    .insert({
      name: parsed.data.name,
      slug,
      industry: parsed.data.industry ?? null,
      size: parsed.data.size ?? null,
      timezone: parsed.data.timezone,
      currency: 'USD',
    })
    .select('id, slug')
    .single();

  if (orgErr || !org) {
    await reportError(orgErr ?? new Error('org_insert_no_data'), {
      tag: 'platform-admin.org-insert',
      extra: { slug },
    });
    return err('internal_error', 'Failed to create organization.');
  }

  const orgId = org.id as string;
  const orgSlug = org.slug as string;

  // 5. Make the new user the owner. If this fails, roll back the org so
  //    the operator can retry cleanly (matches createOrganizationAction's
  //    behavior).
  const { error: memberErr } = await admin.from('organization_members').insert({
    organization_id: orgId,
    user_id: newUserId,
    role: 'owner',
    accepted_at: new Date().toISOString(),
  });
  if (memberErr) {
    await admin.from('organizations').delete().eq('id', orgId);
    await reportError(memberErr, {
      tag: 'platform-admin.member-insert',
      userIdHash: accountIdHash(newUserId),
      extra: { orgId },
    });
    return err('internal_error', 'Failed to assign ownership; org rolled back.');
  }

  // 6. Set as the new user's default org. Skips /onboarding on first
  //    sign-in (middleware sees they have an org already and routes them
  //    to /dashboard).
  await admin
    .from('user_profiles')
    .update({ default_organization_id: orgId })
    .eq('id', newUserId);

  // 7. Seed a default location so they can add items immediately.
  await admin.from('locations').insert({
    organization_id: orgId,
    name: 'Main Warehouse',
    type: 'warehouse',
  });

  // 8. Audit log — write directly to audit_logs because the standard
  //    audit() helper assumes single-org context; this is a cross-org
  //    event (the actor is in their own org, the action targets a new
  //    org). Scope to the NEW org so it appears in that org's audit
  //    feed, with the platform admin as the recorded actor.
  //    insertAuditRowReported reads the INSERT's own result: supabase-js
  //    returns a refused write as { error } rather than throwing, so the
  //    try/catch that used to wrap it never reported one.
  await insertAuditRowReported({
    organization_id: orgId,
    user_id: session.userId,
    event: 'organization.provisioned_by_platform_admin',
    metadata: {
      entity_type: 'organization',
      entity_id: orgId,
      provisioned_for_email: parsed.data.email,
      provisioned_for_user_id: newUserId,
      platform_admin_email: session.email,
    },
  });
  // And the platform console's own trail: Platform > Audit lists this row as
  // "Provisioned org". The action was defined for it but nothing wrote it
  // until docket S20; createOrganizationAction writes the same action for a
  // platform admin's own workspace (via 'onboarding').
  await recordPlatformAudit({
    actorUserId: session.userId,
    actorEmail: session.email,
    action: 'org_provisioned',
    targetOrganizationId: orgId,
    targetUserId: newUserId,
    detail: { slug: orgSlug, via: 'provision' },
  });

  // 9. Deliver the sign-in link via the app's Resend transport (see step 1
  //    — generateLink minted the link but sent nothing). If the send fails,
  //    the org is still provisioned; surface the failure to the operator
  //    instead of rolling back.
  // Same /auth/confirm construction as the password-reset email, and NEVER
  // the raw action_link: that returns the session in a URL fragment, which
  // the server-side callback can't read and the browser client refuses
  // (PKCE-only, lib/supabase/client.test.ts), so the owner would land on
  // /signin, not signed in, with live tokens in the address bar. With no
  // hashed token there is no link of ours to send.
  //
  // next=/reset/complete, NOT /dashboard: the invite creates a
  // PASSWORD-LESS auth user. Landing them on the dashboard leaves them
  // with no credential — once that session expires, their only way back
  // in is guessing to use "Forgot password". Force the set-a-password
  // form while the invite session is live.
  //
  // The link names the new owner's account (`r`, docket S25), so the page
  // shows whose invite it is before anyone presses. One that cannot be
  // signed (no key, or no usable id from GoTrue) is not sent either.
  const inviteHashedToken = invited.properties?.hashed_token;
  const inviteUrl = inviteHashedToken
    ? confirmLinkUrl({
        tokenHash: inviteHashedToken,
        type: 'invite',
        next: '/reset/complete',
        userId: newUserId,
      })
    : null;
  if (!inviteUrl) {
    await reportError(
      new Error(
        inviteHashedToken
          ? 'the invite link could not be signed for its account'
          : 'generateLink(invite) returned no hashed_token',
      ),
      { tag: 'platform-admin.invite-link', extra: { orgId } },
    );
    return err(
      'internal_error',
      'Org created, but no invite link could be made, so no email was sent. Open the org in the platform console and choose Send password reset for the owner.',
    );
  }
  // ws-ready (es invitations family) — previously reused the generic
  // invite template; now renders the dedicated workspace-ready design.
  const message = renderWorkspaceReadyEmail({
    email: parsed.data.email,
    org: parsed.data.name,
    openUrl: inviteUrl,
    appUrl: env.NEXT_PUBLIC_APP_URL,
  });
  const sent = await sendEmail({
    to: parsed.data.email,
    subject: message.subject,
    html: message.html,
    text: message.text,
    from: message.from,
  });
  if (!sent.ok) {
    await reportError(new Error(sent.error ?? 'invite email send failed'), {
      tag: 'platform-admin.invite-email',
      extra: { orgId },
    });
    return err(
      'internal_error',
      'Org created, but the invite email failed to send. Re-send it manually or check Resend.',
    );
  }

  revalidatePath('/platform');
  return ok({ organizationId: orgId, slug: orgSlug, userId: newUserId });
}

async function ensureUniqueSlug(
  base: string,
  admin: ReturnType<typeof createAdminClient>,
): Promise<string> {
  let candidate = base || `org-${Date.now()}`;
  let suffix = 0;
  while (true) {
    const { data } = await admin
      .from('organizations')
      .select('id')
      .eq('slug', candidate)
      .maybeSingle();
    if (!data) return candidate;
    suffix += 1;
    candidate = `${base}-${suffix}`;
    if (suffix > 50) {
      return `${base}-${Math.random().toString(36).slice(2, 7)}`;
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Org-deletion passphrase + passphrase-gated hard delete
// ─────────────────────────────────────────────────────────────────────────────

const setPassphraseSchema = z.object({
  passphrase: z.string().min(12).max(200),
  /** Required to ROTATE an existing passphrase (ignored on the first-ever set). */
  currentPassphrase: z.string().max(200).optional(),
});

/**
 * Set/rotate the platform org-deletion passphrase. A SECOND factor beyond the
 * platform-admin allowlist + AAL2: no org can be hard-deleted without it. Stored
 * as a scrypt hash — never retrievable. Gated by a fresh MFA step-up.
 *
 * CRITICAL: rotating an existing passphrase REQUIRES the current one. Without
 * that, a compromised platform-admin session could simply overwrite the
 * passphrase with a known value and then delete — defeating the whole point of
 * the second factor. The first-ever set (bootstrap, no passphrase yet) is open.
 */
export async function setOrgDeletionPassphraseAction(
  input: z.input<typeof setPassphraseSchema>,
): Promise<ActionResult<void>> {
  const gate = await checkPlatformAdmin({ requireStepUp: true });
  if (!gate.ok) {
    return gate.reason === 'aal2_required'
      ? err('forbidden', 'Re-authenticate with MFA to set the deletion passphrase.', {
          reason: 'aal2_required',
        })
      : err('forbidden', 'Not authorized.');
  }
  const parsed = setPassphraseSchema.safeParse(input);
  if (!parsed.success) {
    return err('validation_error', 'Passphrase must be at least 12 characters.');
  }
  let admin;
  try {
    admin = createAdminClient();
  } catch (e) {
    return unexpectedActionError(e, 'actions.platform_admin.set_org_deletion_passphrase', {
      message: NOT_SET_UP_MESSAGE,
      level: 'warning',
    });
  }
  // Fail-closed brute-force guard: the currentPassphrase check below is a secret
  // oracle, so throttle rotate attempts per-actor exactly like the delete path —
  // otherwise a hijacked session could hammer guesses at the current passphrase.
  const rlRotate = await checkRateLimit(
    `org-passphrase-rotate:${gate.session.userId}`,
    5,
    60_000,
    'closed',
  );
  if (!rlRotate.allowed) {
    return err('rate_limited', 'Too many attempts — wait a minute and try again.');
  }
  // If a passphrase already exists, the caller must prove they know it before
  // rotating it — a stolen session cannot silently swap it out. A read that
  // answers an error refuses: only a read that succeeded and found no
  // passphrase is the first-ever set.
  const { data: existing, error: readErr } = await admin
    .from('platform_settings')
    .select('org_deletion_passphrase_hash, org_deletion_passphrase_salt')
    .eq('id', true)
    .maybeSingle();
  if (readErr) {
    await reportError(new Error(readErr.message), { tag: 'platform-admin.passphrase-read' });
    return err(
      'internal_error',
      'Could not read the current deletion passphrase, so it was not changed. Try again.',
    );
  }
  const cur = existing as
    | { org_deletion_passphrase_hash: string | null; org_deletion_passphrase_salt: string | null }
    | null;
  if (cur?.org_deletion_passphrase_hash && cur?.org_deletion_passphrase_salt) {
    if (
      !verifyPassphrase(
        parsed.data.currentPassphrase ?? '',
        cur.org_deletion_passphrase_hash,
        cur.org_deletion_passphrase_salt,
      )
    ) {
      return err('forbidden', 'Enter the current deletion passphrase to change it.');
    }
  }
  const { hash, salt } = hashPassphrase(parsed.data.passphrase);
  const { error } = await admin.from('platform_settings').upsert({
    id: true,
    org_deletion_passphrase_hash: hash,
    org_deletion_passphrase_salt: salt,
    updated_at: new Date().toISOString(),
    updated_by: gate.session.userId,
  });
  if (error) return err('internal_error', 'Could not save the passphrase.');
  await recordPlatformAudit({
    actorUserId: gate.session.userId,
    actorEmail: gate.session.email,
    action: 'deletion_passphrase_set',
  });
  return ok(undefined);
}

const removeOrgSchema = z.object({
  orgId: z.string().uuid(),
  passphrase: z.string().min(1).max(200),
  /** The operator must retype the org's exact name — a second, human confirm. */
  confirmName: z.string().min(1).max(200),
  /** Also delete members whose ONLY org is this one (onboarding-mistake accounts). */
  alsoDeleteOrphanedUsers: z.boolean().optional(),
});

/**
 * Hard-delete an organization (cascade). Requires: platform-admin + fresh AAL2,
 * the correct deletion passphrase (scrypt-verified, rate-limited), AND the
 * operator re-typing the org's exact name. Audited. Irreversible.
 */
export async function removeOrgAction(
  input: z.input<typeof removeOrgSchema>,
): Promise<ActionResult<{ deletedUsers: number; keptUsers: number; failedUsers: number }>> {
  const gate = await checkPlatformAdmin({ requireStepUp: true });
  if (!gate.ok) {
    return gate.reason === 'aal2_required'
      ? err('forbidden', 'Re-authenticate with MFA to remove an organization.', {
          reason: 'aal2_required',
        })
      : err('forbidden', 'Not authorized.');
  }
  const parsed = removeOrgSchema.safeParse(input);
  if (!parsed.success) return err('validation_error', 'Invalid input.');

  // Brute-force guard on the passphrase — 5 attempts/min per admin. FAIL CLOSED:
  // on this irreversible action a rate-limiter error must block, not wave through.
  const rl = await checkRateLimit(`org-delete:${gate.session.userId}`, 5, 60_000, 'closed');
  if (!rl.allowed) {
    return err('rate_limited', 'Too many attempts — wait a minute and try again.');
  }

  let admin;
  try {
    admin = createAdminClient();
  } catch (e) {
    return unexpectedActionError(e, 'actions.platform_admin.remove_org', {
      message: NOT_SET_UP_MESSAGE,
      level: 'warning',
    });
  }

  // 1. A passphrase must be configured, and it must match. A read that
  //    answers an error says so; it is never "no passphrase set".
  const { data: settings, error: settingsErr } = await admin
    .from('platform_settings')
    .select('org_deletion_passphrase_hash, org_deletion_passphrase_salt')
    .eq('id', true)
    .maybeSingle();
  if (settingsErr) {
    await reportError(new Error(settingsErr.message), { tag: 'platform-admin.remove-org-passphrase-read' });
    return err('internal_error', 'Could not read the deletion passphrase, so nothing was removed. Try again.');
  }
  const s = settings as
    | { org_deletion_passphrase_hash: string | null; org_deletion_passphrase_salt: string | null }
    | null;
  if (!s?.org_deletion_passphrase_hash || !s?.org_deletion_passphrase_salt) {
    return err(
      'validation_error',
      'Set an org-deletion passphrase (Platform → Settings) before removing any organization.',
    );
  }
  if (
    !verifyPassphrase(parsed.data.passphrase, s.org_deletion_passphrase_hash, s.org_deletion_passphrase_salt)
  ) {
    return err('forbidden', 'Incorrect deletion passphrase.');
  }

  // 2. Load the org + require an exact name re-type. A read that answers an
  //    error says so; it is never "not found".
  const { data: org, error: orgErr } = await admin
    .from('organizations')
    .select('id, name, slug')
    .eq('id', parsed.data.orgId)
    .maybeSingle();
  if (orgErr) {
    await reportError(new Error(orgErr.message), {
      tag: 'platform-admin.remove-org-read',
      extra: { orgId: parsed.data.orgId },
    });
    return err('internal_error', 'Could not read the organization, so nothing was removed. Try again.');
  }
  const o = org as { id: string; name: string; slug: string } | null;
  if (!o) return err('not_found', 'Organization not found.');
  if (o.name !== parsed.data.confirmName.trim()) {
    return err('validation_error', 'The typed organization name does not match.');
  }

  // 3. Collect members whose ONLY membership is this org BEFORE the cascade
  //    removes the membership rows (so we can optionally delete those orphan
  //    accounts — the common "created under the wrong email" case).
  //    A read that answers an error (or a count with no number) is never "no
  //    other organization": a member list or a member's count that could not
  //    be read removes nothing, so the operator can simply try again (once the
  //    cascade runs, that list is gone).
  const orphanUserIds: string[] = [];
  if (parsed.data.alsoDeleteOrphanedUsers) {
    const { data: members, error: membersErr } = await admin
      .from('organization_members')
      .select('user_id')
      .eq('organization_id', parsed.data.orgId);
    if (membersErr) {
      await reportError(new Error(membersErr.message), {
        tag: 'platform-admin.orphan-members-read',
        extra: { orgId: parsed.data.orgId },
      });
      return err(
        'internal_error',
        "Could not read the organization's members, so nothing was removed. Try again.",
      );
    }
    for (const m of (members ?? []) as Array<{ user_id: string }>) {
      // NEVER delete the acting admin's own account, even if they happen to be
      // the sole member of a throwaway org.
      if (m.user_id === gate.session.userId) continue;
      const { count, error: countErr } = await admin
        .from('organization_members')
        .select('organization_id', { count: 'exact', head: true })
        .eq('user_id', m.user_id)
        .neq('organization_id', parsed.data.orgId);
      if (countErr || typeof count !== 'number') {
        await reportError(new Error(countErr?.message ?? 'membership count answered no count'), {
          tag: 'platform-admin.orphan-membership-read',
          userIdHash: accountIdHash(m.user_id),
          extra: { orgId: parsed.data.orgId },
        });
        return err(
          'internal_error',
          'Could not read whether each member belongs to another organization, so nothing was removed. Try again.',
        );
      }
      if (count === 0) orphanUserIds.push(m.user_id);
    }
  }

  // 4. Hard delete the org (FK cascades its data + memberships).
  const { error: delErr } = await admin.from('organizations').delete().eq('id', parsed.data.orgId);
  if (delErr) return err('internal_error', 'Could not delete the organization.');

  // 5. Delete the now-orphaned accounts (best-effort; failure doesn't undo the
  //    org delete, which already succeeded). RE-VERIFY zero memberships right
  //    before each delete: the org cascade has already removed this org's
  //    membership rows, so any remaining row means the user was added to another
  //    org after our pre-delete snapshot — close that TOCTOU race and skip them.
  //    Then ask the database whether the account can go (0388's dry run,
  //    always undone). Since 0393 every member is deletable, so KEPT means: a
  //    platform admin's account while its email is on the allowlist (O-A3-7,
  //    read from GoTrue, reported), or the rare integrity refusal or last
  //    owner (no membership is left here, so neither is expected). A check
  //    that could not answer (a row lock, a fault), an email that could not be
  //    read, or a delete that failed is counted as FAILED, apart from kept, so
  //    the dialog never calls a transient fault a refusal (review R8). A
  //    deleteUser `{ error }` is read and settled: if GoTrue no longer has the
  //    user, the delete happened and only its reply failed (review R7). An
  //    account already gone is neither. After each deleted orphan its avatar
  //    files are removed (O-A3-9). A count that could not be read here keeps
  //    the account and counts it as FAILED, reported.
  let deletedUsers = 0;
  let keptUsers = 0;
  let failedUsers = 0;
  for (const uid of orphanUserIds) {
    try {
      const { count, error: countErr } = await admin
        .from('organization_members')
        .select('organization_id', { count: 'exact', head: true })
        .eq('user_id', uid);
      if (countErr || typeof count !== 'number') {
        failedUsers += 1;
        await reportError(new Error(countErr?.message ?? 'membership count answered no count'), {
          tag: 'platform-admin.orphan-membership-read',
          userIdHash: accountIdHash(uid),
        });
        continue;
      }
      if (count > 0) continue; // gained another org in the meantime — keep
      const orphanAuth = await readAuthEmail(admin, uid);
      if (orphanAuth.kind === 'gone') continue; // already deleted elsewhere: neither
      if (orphanAuth.kind === 'failed') {
        failedUsers += 1;
        await reportError(new Error(orphanAuth.message), {
          tag: 'platform-admin.orphan-user-email',
          userIdHash: accountIdHash(uid),
        });
        continue;
      }
      if (isPlatformAdmin(orphanAuth.email)) {
        keptUsers += 1;
        await reportError(new Error('orphan account kept: platform admin'), {
          tag: 'platform-admin.orphan-platform-admin-kept',
          level: 'info',
          userIdHash: accountIdHash(uid),
        });
        continue;
      }
      const check = await checkAccountDeletable(admin, uid, 'platform');
      if (!check.ok) {
        if (check.kind === 'blocked' || check.kind === 'last_owner') keptUsers += 1;
        else if (check.kind !== 'gone') failedUsers += 1;
        continue;
      }
      const { error: delUserErr } = await admin.auth.admin.deleteUser(uid);
      if (delUserErr) {
        const settled = await settleFailedDelete(admin, uid, delUserErr);
        await reportError(new Error(delUserErr.message), {
          tag: 'platform-admin.orphan-user-delete',
          ...(settled === 'not_deleted' ? {} : { level: 'warning' as const }),
          userIdHash: accountIdHash(uid),
          extra: { settled },
        });
        if (settled === 'deleted') {
          deletedUsers += 1;
          await removeAvatarObjects(admin, uid);
        } else if (settled === 'not_deleted') failedUsers += 1;
        continue;
      }
      deletedUsers += 1;
      await removeAvatarObjects(admin, uid);
    } catch (e) {
      failedUsers += 1;
      await reportError(e, { tag: 'platform-admin.orphan-user-delete', userIdHash: accountIdHash(uid) });
    }
  }

  await recordPlatformAudit({
    actorUserId: gate.session.userId,
    actorEmail: gate.session.email,
    action: 'org_deleted',
    targetOrganizationId: null, // the org row is gone; keep name/slug in detail
    detail: {
      orgId: o.id,
      name: o.name,
      slug: o.slug,
      deletedOrphanUsers: deletedUsers,
      keptOrphanUsers: keptUsers,
      failedOrphanUsers: failedUsers,
    },
  });
  revalidatePath('/platform');
  return ok({ deletedUsers, keptUsers, failedUsers });
}
