'use server';

import { revalidatePath, revalidateTag } from 'next/cache';
import { z } from 'zod';

import { checkPlatformAdmin } from '@/lib/auth/platform-admin';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { ORG_TIMEZONE_OPTIONS } from '@/lib/timezone-options';
import { audit, insertAuditRowReported } from '@/server/services/audit';
import { assertPermission, ServiceError, withContext } from '@/server/services/context';
import { recordPlatformAudit } from '@/server/services/platform/audit';
import { slugify } from '@/lib/utils';
import {
  actionErrorResult,
  NOT_SET_UP_MESSAGE,
  unexpectedActionError,
} from '@/server/lib/action-error-result';

import {
  createOrganizationSchema,
  err,
  ok,
  type ActionResult,
  type CreateOrganizationInput,
} from '@stockpilot/core';

/**
 * Bootstraps a new organization, owned by the caller. PLATFORM ADMINS ONLY
 * (owner decision b.9, docket S20), with the same gate as Platform > Provision:
 * `checkPlatformAdmin({ requireStepUp: true })`, the VERIFIED sign-in email on
 * the STOCKPILOT_PLATFORM_ADMIN_EMAILS allowlist plus an authenticator code from
 * the last 15 minutes. It used to check only that the caller was signed in, and
 * a Server Action is a public POST endpoint, so any account (a member of any
 * workspace included) could create workspaces without the /onboarding form.
 * The gate runs first, before the input is read or the service-role client is
 * made, and outside any try: it redirects a signed-out caller to sign-in.
 *
 * Uses the admin (service-role) client because:
 *   - The current user can't be an org member of an org that doesn't exist yet,
 *     so RLS would reject the INSERT.
 *   - We bind the membership to `session.userId` taken from the validated
 *     server session, NOT from any client input — so this remains safe.
 *
 * Every workspace made here is recorded twice, once the owner membership
 * exists (never for an organization rolled back): in the new organization's
 * own audit log, and on Platform > Audit as "Provisioned org".
 */
export async function createOrganizationAction(
  input: CreateOrganizationInput,
): Promise<ActionResult<{ organizationId: string; slug: string }>> {
  const gate = await checkPlatformAdmin({ requireStepUp: true });
  if (!gate.ok) {
    return gate.reason === 'aal2_required'
      ? err('forbidden', 'Re-authenticate with MFA to create an organization.', {
          reason: 'aal2_required',
        })
      : err('forbidden', 'Not authorized.');
  }
  const session = gate.session;

  const parsed = createOrganizationSchema.safeParse(input);
  if (!parsed.success) {
    return err('validation_error', parsed.error.issues[0]?.message ?? 'Invalid input');
  }

  let admin;
  try {
    admin = createAdminClient();
  } catch (e) {
    // Only a server without the service-role key throws here (a local or
    // preview server). The person reads that the feature is not set up, never
    // the setting's name (S31); the report names it.
    return unexpectedActionError(e, 'actions.organization.create', {
      message: NOT_SET_UP_MESSAGE,
      level: 'warning',
    });
  }

  const candidateSlug = parsed.data.slug?.length ? parsed.data.slug : slugify(parsed.data.name);
  const slug = await ensureUniqueSlug(candidateSlug, admin);

  // 1) Insert the org.
  const { data: org, error: orgError } = await admin
    .from('organizations')
    .insert({
      name: parsed.data.name,
      slug,
      industry: parsed.data.industry ?? null,
      size: parsed.data.size ?? null,
      timezone: parsed.data.timezone,
      currency: parsed.data.currency,
    })
    .select('id, slug')
    .single();

  if (orgError || !org) {
    return unexpectedActionError(
      orgError ?? new Error('organization insert returned no row'),
      'actions.organization.create',
    );
  }

  const orgId = org.id as string;
  const orgSlug = org.slug as string;

  // 2) Add the creator as owner.
  const { error: memberError } = await admin.from('organization_members').insert({
    organization_id: orgId,
    user_id: session.userId,
    role: 'owner',
    accepted_at: new Date().toISOString(),
  });

  if (memberError) {
    // Best-effort cleanup — try to roll back the org so the user can retry.
    await admin.from('organizations').delete().eq('id', orgId);
    return unexpectedActionError(memberError, 'actions.organization.create', {
      organizationId: orgId,
    });
  }

  // 3) Set as default org on the user profile.
  await admin
    .from('user_profiles')
    .update({ default_organization_id: orgId })
    .eq('id', session.userId);

  // 4) Seed a default location so the user can immediately add items.
  await admin.from('locations').insert({
    organization_id: orgId,
    name: 'Main Warehouse',
    type: 'warehouse',
  });

  // 5) Audit, awaited: the new organization's own row (the event Provision
  //    writes, with via 'onboarding'), then the platform console's
  //    org_provisioned. Neither writer throws; a lost row is reported.
  await insertAuditRowReported({
    organization_id: orgId,
    user_id: session.userId,
    event: 'organization.provisioned_by_platform_admin',
    metadata: { entity_type: 'organization', entity_id: orgId, via: 'onboarding' },
  });
  await recordPlatformAudit({
    actorUserId: session.userId,
    actorEmail: session.email,
    action: 'org_provisioned',
    targetOrganizationId: orgId,
    targetUserId: session.userId,
    detail: { via: 'onboarding', slug: orgSlug },
  });

  revalidatePath('/dashboard');
  return ok({ organizationId: orgId, slug: orgSlug });
}

const terminologySchema = z.object({
  charter_singular: z.string().min(1).max(40).trim(),
  charter_plural: z.string().min(1).max(40).trim(),
  warehouse_singular: z.string().min(1).max(40).trim(),
  warehouse_plural: z.string().min(1).max(40).trim(),
});

export type TerminologyInput = z.infer<typeof terminologySchema>;

export async function updateTerminologyAction(
  input: TerminologyInput,
): Promise<ActionResult<void>> {
  const parsed = terminologySchema.safeParse(input);
  if (!parsed.success) {
    return err('validation_error', parsed.error.issues[0]?.message ?? 'Invalid input');
  }
  try {
    const ctx = await withContext();
    if (ctx.mfaRequired && !ctx.mfaSatisfied) {
      return err(
        'forbidden',
        'Multi-factor authentication required. Enroll in MFA before performing this action.',
      );
    }
    if (ctx.role !== 'owner' && ctx.role !== 'admin') {
      return err('forbidden', 'Only admins can change terminology.');
    }
    assertPermission(ctx, 'organization:update');

    const supabase = await createClient();
    const { data: prev } = await supabase
      .from('organizations')
      .select('terminology')
      .eq('id', ctx.organizationId)
      .maybeSingle();

    const { data: updatedRow, error } = await supabase
      .from('organizations')
      .update({ terminology: parsed.data })
      .eq('id', ctx.organizationId)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    // Fail CLOSED on a 0-row UPDATE (RLS no-match): no error + no row means
    // nothing persisted, so don't report ok / audit a change that never landed.
    if (!updatedRow) {
      throw new ServiceError(
        'internal_error',
        'updateTerminologyAction did not persist: organization row was not updated (0 rows).',
      );
    }

    await audit({
      event: 'warehouse.updated',
      entityType: 'organization',
      entityId: ctx.organizationId,
      before: { terminology: prev?.terminology ?? null },
      after: { terminology: parsed.data },
    });

    // Bust the cached-org row (lib/dashboard/cached-org.ts). Tag is
    // static cross-org — invalidates every org's cache, but org
    // settings change rarely so the cost of refreshing siblings is
    // negligible. Was per-org (`dashboard-org:<id>`) until that
    // pattern broke Server Action POSTs in Next.js 16.
    revalidateTag('dashboard-org', 'max');
    revalidatePath('/dashboard', 'layout');
    return ok(undefined);
  } catch (e) {
    return actionErrorResult(e, 'actions.organization.update_terminology');
  }
}

const poTermsSchema = z.object({
  // Empty string is allowed — we coerce it to null so the PDF skips the
  // terms block. 2000 chars matches the zod schema in @stockpilot/core.
  poTerms: z.string().max(2000).nullable(),
});

export type UpdatePoTermsInput = z.infer<typeof poTermsSchema>;

export async function updateOrgPoTermsAction(
  input: UpdatePoTermsInput,
): Promise<ActionResult<void>> {
  const parsed = poTermsSchema.safeParse(input);
  if (!parsed.success) {
    return err(
      'validation_error',
      parsed.error.issues[0]?.message ?? 'Invalid PO terms',
    );
  }
  try {
    const ctx = await withContext();
    if (ctx.mfaRequired && !ctx.mfaSatisfied) {
      return err(
        'forbidden',
        'Multi-factor authentication required. Enroll in MFA before performing this action.',
      );
    }
    if (ctx.role !== 'owner' && ctx.role !== 'admin') {
      return err('forbidden', 'Only owners and admins can edit PO terms.');
    }
    assertPermission(ctx, 'organization:update');
    const supabase = await createClient();
    const { data: prev } = await supabase
      .from('organizations')
      .select('po_terms')
      .eq('id', ctx.organizationId)
      .maybeSingle();

    // Trim + collapse-empty so a textarea full of whitespace clears the
    // terms block rather than rendering a hollow heading on every PO.
    const next =
      parsed.data.poTerms === null
        ? null
        : parsed.data.poTerms.trim().length === 0
          ? null
          : parsed.data.poTerms;

    if (((prev as { po_terms?: string | null } | null)?.po_terms ?? null) === next) {
      return ok(undefined);
    }

    const { data: updatedRow, error } = await supabase
      .from('organizations')
      .update({ po_terms: next })
      .eq('id', ctx.organizationId)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    // Fail CLOSED on a 0-row UPDATE (RLS no-match): no error + no row means
    // nothing persisted, so don't report ok / audit a change that never landed.
    if (!updatedRow) {
      throw new ServiceError(
        'internal_error',
        'updateOrgPoTermsAction did not persist: organization row was not updated (0 rows).',
      );
    }

    await audit({
      event: 'warehouse.updated',
      entityType: 'organization',
      entityId: ctx.organizationId,
      before: { po_terms: (prev as { po_terms?: string | null } | null)?.po_terms ?? null },
      after: { po_terms: next },
    });

    revalidatePath('/dashboard/settings/organization');
    return ok(undefined);
  } catch (e) {
    return actionErrorResult(e, 'actions.organization.update_org_po_terms');
  }
}

const timezoneSchema = z.object({
  timezone: z.enum(ORG_TIMEZONE_OPTIONS),
});

export type UpdateTimezoneInput = z.infer<typeof timezoneSchema>;

export async function updateOrgTimezoneAction(
  input: UpdateTimezoneInput,
): Promise<ActionResult<void>> {
  const parsed = timezoneSchema.safeParse(input);
  if (!parsed.success) {
    return err(
      'validation_error',
      parsed.error.issues[0]?.message ?? 'Invalid timezone',
    );
  }
  try {
    const ctx = await withContext();
    if (ctx.mfaRequired && !ctx.mfaSatisfied) {
      return err(
        'forbidden',
        'Multi-factor authentication required. Enroll in MFA before performing this action.',
      );
    }
    if (ctx.role !== 'owner' && ctx.role !== 'admin') {
      return err('forbidden', 'Only owners and admins can change the timezone.');
    }
    assertPermission(ctx, 'organization:update');
    const supabase = await createClient();
    const { data: prev } = await supabase
      .from('organizations')
      .select('timezone')
      .eq('id', ctx.organizationId)
      .maybeSingle();

    if ((prev as { timezone?: string | null } | null)?.timezone === parsed.data.timezone) {
      return ok(undefined);
    }

    const { data: updatedRow, error } = await supabase
      .from('organizations')
      .update({ timezone: parsed.data.timezone })
      .eq('id', ctx.organizationId)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    // Fail CLOSED on a 0-row UPDATE (RLS no-match): no error + no row means
    // nothing persisted, so don't report ok / audit a change that never landed.
    if (!updatedRow) {
      throw new ServiceError(
        'internal_error',
        'updateOrgTimezoneAction did not persist: organization row was not updated (0 rows).',
      );
    }

    await audit({
      event: 'organization.updated',
      entityType: 'organization',
      entityId: ctx.organizationId,
      before: { timezone: (prev as { timezone?: string | null } | null)?.timezone ?? null },
      after: { timezone: parsed.data.timezone },
    });

    // Bust the cached org row so PDFs / server pages pick up the new
    // tz on the next request (lib/dashboard/cached-org.ts).
    revalidateTag('dashboard-org', 'max');
    revalidatePath('/dashboard', 'layout');
    return ok(undefined);
  } catch (e) {
    return actionErrorResult(e, 'actions.organization.update_org_timezone');
  }
}

const renameSchema = z.object({ name: z.string().min(1).max(80).trim() });

export async function renameOrganizationAction(input: {
  name: string;
}): Promise<ActionResult<void>> {
  const parsed = renameSchema.safeParse(input);
  if (!parsed.success) {
    return err(
      'validation_error',
      parsed.error.issues[0]?.message ?? 'Invalid name',
    );
  }
  try {
    const ctx = await withContext();
    if (ctx.mfaRequired && !ctx.mfaSatisfied) {
      return err(
        'forbidden',
        'Multi-factor authentication required. Enroll in MFA before performing this action.',
      );
    }
    if (ctx.role !== 'owner' && ctx.role !== 'admin') {
      return err('forbidden', 'Only owners and admins can rename the org.');
    }
    assertPermission(ctx, 'organization:update');
    const supabase = await createClient();
    const { data: prev } = await supabase
      .from('organizations')
      .select('name')
      .eq('id', ctx.organizationId)
      .maybeSingle();

    if ((prev?.name as string | undefined) === parsed.data.name) {
      return ok(undefined);
    }

    const { data: updatedRow, error } = await supabase
      .from('organizations')
      .update({ name: parsed.data.name })
      .eq('id', ctx.organizationId)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    // Fail CLOSED on a 0-row UPDATE (RLS no-match): no error + no row means
    // nothing persisted, so don't report ok / audit a change that never landed.
    if (!updatedRow) {
      throw new ServiceError(
        'internal_error',
        'renameOrganizationAction did not persist: organization row was not updated (0 rows).',
      );
    }

    await audit({
      event: 'warehouse.updated',
      entityType: 'organization',
      entityId: ctx.organizationId,
      before: { name: prev?.name ?? null },
      after: { name: parsed.data.name },
    });

    // The org name shows in the topbar/sidebar via DashboardShell,
    // which is rendered from the (dashboard) layout — revalidate at
    // layout level so the change appears everywhere immediately.
    revalidatePath('/dashboard', 'layout');
    return ok(undefined);
  } catch (e) {
    return actionErrorResult(e, 'actions.organization.rename_organization');
  }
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
      candidate = `${base}-${Math.random().toString(36).slice(2, 7)}`;
      return candidate;
    }
  }
}
