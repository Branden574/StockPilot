'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { audit } from '@/server/services/audit';
import { assertPermission, ServiceError, withContext } from '@/server/services/context';
import { actionErrorResult } from '@/server/lib/action-error-result';

import {
  DEFAULT_TERMINOLOGY,
  MODULE_REGISTRY,
  err,
  modulesForPack,
  ok,
  presetForPack,
  type ActionResult,
  type DomainPack,
  type ModuleId,
  type OrgTerminology,
} from '@stockpilot/core';

// ---------------------------------------------------------------------------
// One-click INDUSTRY TEMPLATE apply (Phase 3 T3).
//
// Mirrors the canonical org-config write action EXACTLY (nav-settings,
// module-settings, order-status-settings): validate input cheaply BEFORE
// touching context, then withContext() (so the org MFA policy is honored) →
// MFA gate (fail CLOSED) → owner/admin gate → mutate via ctx.supabase →
// audit(before/after) → revalidatePath. It writes existing columns only
// (organization_modules rows, organizations.domain_pack, and
// organizations.terminology).
//
// ONE TRANSACTION (migration 0526, docket B9): the writes go through the
// database function apply_industry_pack, which runs as the signed-in caller
// under the same row level security and keeps either all of them or none. A
// database that does not have the function yet answers 42883 or PGRST202; the
// action then makes the same writes as two separate requests, as it did
// before the function existed, so the web build works before and after the
// migration. Nothing the person reads differs between the two paths.
//
// NON-DESTRUCTIVE by design: applying a pack ENABLES the pack's module set and
// SETS organizations.domain_pack, but it NEVER disables modules the org turned
// on outside the pack — modules not in the pack are left exactly as-is. This is
// a "set up as" template, not a "reset to". Terminology is MERGED: only the
// terminology keys the org has NOT already customized get the preset's
// defaults, so an org's existing labels are never clobbered.
//
// Idempotent: re-applying the same pack writes no new module rows (every pack
// module is already enabled), re-sets domain_pack to the same value, and the
// terminology merge is a fixed point once applied.
// ---------------------------------------------------------------------------

const VALID_PACKS: readonly DomainPack[] = [
  'charter_school',
  'distribution',
  'agriculture_food',
  'retail_backroom',
  'light_3pl',
];

const schema = z.object({
  pack: z.enum(VALID_PACKS as unknown as [string, ...string[]]),
});

const TERMINOLOGY_KEYS: ReadonlyArray<keyof OrgTerminology> = [
  'charter_singular',
  'charter_plural',
  'warehouse_singular',
  'warehouse_plural',
];

/**
 * Merge a preset's terminology defaults over the org's EXISTING terminology
 * WITHOUT clobbering any value the org already customized. A key is considered
 * "already customized" when the org's stored value is a non-empty string that
 * differs from the platform default. Returns the merged map plus whether any
 * key actually changed (so we skip the write when nothing changes).
 */
function mergeTerminology(
  existing: Partial<OrgTerminology> | null | undefined,
  presetTerms: Partial<OrgTerminology> | undefined,
): { merged: Partial<OrgTerminology>; changed: boolean } {
  const current: Partial<OrgTerminology> =
    existing && typeof existing === 'object' ? { ...existing } : {};
  const merged: Partial<OrgTerminology> = { ...current };
  let changed = false;
  if (presetTerms) {
    for (const key of TERMINOLOGY_KEYS) {
      const presetValue = presetTerms[key];
      if (typeof presetValue !== 'string' || presetValue.length === 0) continue;
      const orgValue = current[key];
      const orgCustomized =
        typeof orgValue === 'string' &&
        orgValue.length > 0 &&
        orgValue !== DEFAULT_TERMINOLOGY[key];
      // Only fill keys the org has NOT customized. If the org already set a
      // distinct, non-empty label, keep it.
      if (!orgCustomized && merged[key] !== presetValue) {
        merged[key] = presetValue;
        changed = true;
      }
    }
  }
  return { merged, changed };
}

const APPLY_FN = 'apply_industry_pack';

/** What either path reports back: the state before and after, for the audit row and the answer. */
interface AppliedPack {
  before: { domainPack: string | null; terminology?: unknown; enabled: string[] };
  after: { terminology?: unknown; enabled: string[]; modulesEnabled: string[] };
}

/**
 * The function's answer (0526): { before, after }, camelCase keys as the audit row carries them.
 * The lists are bounded far above what the database can answer for a real
 * organization: the module catalog has a few dozen modules, and the function
 * takes at most 64 per call.
 */
const MAX_ENABLED_MODULES = 5000;
const MAX_MODULES_PER_APPLY = 64;
const appliedSchema = z.object({
  before: z.object({
    domainPack: z.string().nullable(),
    terminology: z.unknown(),
    enabled: z.array(z.string()).max(MAX_ENABLED_MODULES),
  }),
  after: z.object({
    terminology: z.unknown(),
    enabled: z.array(z.string()).max(MAX_ENABLED_MODULES + MAX_MODULES_PER_APPLY),
    modulesEnabled: z.array(z.string()).max(MAX_MODULES_PER_APPLY),
  }),
});

/**
 * True when the database does not have apply_industry_pack yet: PostgREST's
 * schema cache answers PGRST202, Postgres 42883 naming it (the house rule:
 * mfa-recovery.ts). A 42883 that names another function is a real failure.
 */
function isApplyFunctionMissing(error: { code?: string | null; message?: string | null }): boolean {
  if (error.code === 'PGRST202') return true;
  return error.code === '42883' && (error.message ?? '').includes(APPLY_FN);
}

type ActionContext = Awaited<ReturnType<typeof withContext>>;

/**
 * The whole apply as one database transaction (0526). Returns null when the
 * database does not have the function yet, and the caller falls back to the
 * two separate writes. Any other failure throws: the function undid
 * everything it had written.
 */
async function applyInOneTransaction(
  ctx: ActionContext,
  pack: DomainPack,
  packModules: ModuleId[],
): Promise<AppliedPack | null> {
  const { data, error } = await ctx.supabase.rpc('apply_industry_pack', {
    p_org_id: ctx.organizationId,
    p_pack: pack,
    p_modules: packModules.map((id) => ({ module_id: id, tier: MODULE_REGISTRY[id].tier })),
    p_terminology: presetForPack(pack).terminology ?? {},
  });
  if (error) {
    if (isApplyFunctionMissing(error)) return null;
    throw new ServiceError('internal_error', error.message);
  }
  const parsed = appliedSchema.safeParse(data);
  if (!parsed.success) {
    throw new ServiceError(
      'internal_error',
      'applyIndustryPackAction: apply_industry_pack answered in a shape the action does not know.',
    );
  }
  return parsed.data;
}

/**
 * The apply as two separate requests, exactly as before 0526: for a database
 * that does not have apply_industry_pack yet. A failure of the second write
 * leaves the first one in place; the function is what closes that.
 */
async function applyInTwoWrites(
  ctx: ActionContext,
  pack: DomainPack,
  packModules: ModuleId[],
): Promise<AppliedPack> {
  const { supabase } = ctx;
  // --- Read current state (org row + enabled modules) for merge + audit. ---
  const { data: orgRow, error: orgError } = await supabase
    .from('organizations')
    .select('domain_pack, terminology')
    .eq('id', ctx.organizationId)
    .maybeSingle();
  if (orgError) throw new ServiceError('internal_error', orgError.message);

  const { data: moduleRows, error: selectError } = await supabase
    .from('organization_modules')
    .select('module_id, enabled')
    .eq('organization_id', ctx.organizationId);
  // Fail CLOSED: if the read fails we can't know what's already enabled. Bail
  // rather than re-stamp provenance on rows we'd otherwise think are off
  // (mirrors module-settings.ts read guard).
  if (selectError) throw new ServiceError('internal_error', selectError.message);

  const currentEnabled = new Set<ModuleId>(
    ((moduleRows ?? []) as Array<{ module_id: string; enabled: boolean }>)
      .filter((r) => r.enabled)
      .map((r) => r.module_id as ModuleId),
  );
  const beforeDomainPack = (orgRow as { domain_pack?: string } | null)?.domain_pack ?? null;
  const beforeTerminology =
    (orgRow as { terminology?: Partial<OrgTerminology> } | null)?.terminology ?? null;

  // --- 1) Module set: enable every non-core pack module not already on. ---
  // NON-DESTRUCTIVE: modules outside the pack are untouched.
  const toEnable = packModules.filter((id) => !currentEnabled.has(id));

  if (toEnable.length > 0) {
    const stamp = { enabled_at: new Date().toISOString(), enabled_by: ctx.userId };
    const upserts = toEnable.map((id) => ({
      organization_id: ctx.organizationId,
      module_id: id,
      enabled: true,
      tier: MODULE_REGISTRY[id].tier,
      ...stamp,
    }));
    const { error: upsertError } = await supabase
      .from('organization_modules')
      .upsert(upserts, { onConflict: 'organization_id,module_id' });
    if (upsertError) throw new ServiceError('internal_error', upsertError.message);
  }

  // --- 2 & 3) Org row: domain_pack + merged terminology. -------------------
  const preset = presetForPack(pack);
  const { merged: mergedTerminology, changed: terminologyChanged } = mergeTerminology(
    beforeTerminology,
    preset.terminology,
  );

  const orgUpdate: { domain_pack: DomainPack; terminology?: Partial<OrgTerminology> } = {
    domain_pack: pack,
  };
  if (terminologyChanged) orgUpdate.terminology = mergedTerminology;

  const { data: updatedRow, error: updateError } = await supabase
    .from('organizations')
    .update(orgUpdate)
    .eq('id', ctx.organizationId)
    .select('id')
    .maybeSingle();
  if (updateError) throw new ServiceError('internal_error', updateError.message);
  // Fail CLOSED on a 0-row UPDATE: a row-count-0 update (RLS no-match) comes
  // back with no error AND no row. Without this guard the action would return
  // ok, the UI would show the industry template as Active, and audit would
  // log it — but domain_pack never changed.
  if (!updatedRow) {
    throw new ServiceError(
      'internal_error',
      'applyIndustryPackAction did not persist: organization row was not updated (0 rows).',
    );
  }

  const afterEnabled = new Set(currentEnabled);
  for (const id of toEnable) afterEnabled.add(id);

  return {
    before: {
      domainPack: beforeDomainPack,
      terminology: beforeTerminology,
      enabled: [...currentEnabled],
    },
    after: {
      terminology: terminologyChanged ? mergedTerminology : beforeTerminology,
      enabled: [...afterEnabled],
      modulesEnabled: toEnable,
    },
  };
}

/**
 * Owner/admin only. Apply an industry template:
 *   1. ENABLE every (non-core) module the pack turns on by default — additive,
 *      stamping enabled_at/enabled_by like module-settings. Core modules are
 *      always-on via the registry, so they are not written.
 *   2. SET organizations.domain_pack = pack.
 *   3. MERGE the preset's terminology defaults over the org's existing
 *      terminology (only keys the org hasn't customized).
 */
export async function applyIndustryPackAction(input: {
  pack: DomainPack;
}): Promise<ActionResult<{ pack: DomainPack; enabled: ModuleId[] }>> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    return err('validation_error', parsed.error.issues[0]?.message ?? 'Unknown industry pack.');
  }
  const pack = parsed.data.pack as DomainPack;

  try {
    // `withContext()` (not `requireOrgContext()`) so the org's MFA policy is
    // honored — re-shaping the whole org's modules + identity is a privileged
    // mutation. Fail CLOSED for an AAL1 session in an mfa-required org.
    const ctx = await withContext();
    if (ctx.mfaRequired && !ctx.mfaSatisfied) {
      return err(
        'forbidden',
        'Multi-factor authentication required. Enroll in MFA before performing this action.',
      );
    }
    if (ctx.role !== 'owner' && ctx.role !== 'admin') {
      return err('forbidden', 'Only owners and admins can apply an industry template.');
    }
    // The database rules on the module rows ask organization:update as well.
    assertPermission(ctx, 'organization:update');

    // Core modules are always-on via the registry; we deliberately do NOT write
    // rows for them (avoids noise + matches module-settings, which forbids
    // toggling core).
    const packModules = modulesForPack(pack).filter((id) => MODULE_REGISTRY[id].tier !== 'core');

    // One transaction when the database has the function (0526); the two
    // separate writes when it does not have it yet.
    const applied =
      (await applyInOneTransaction(ctx, pack, packModules)) ??
      (await applyInTwoWrites(ctx, pack, packModules));

    // --- Audit (before/after) ------------------------------------------------
    await audit({
      event: 'industry_pack.applied',
      entityType: 'organization',
      entityId: ctx.organizationId,
      before: {
        domainPack: applied.before.domainPack,
        terminology: applied.before.terminology,
        enabled: applied.before.enabled,
      },
      after: {
        domainPack: pack,
        terminology: applied.after.terminology,
        enabled: applied.after.enabled,
        modulesEnabled: applied.after.modulesEnabled,
      },
    });

    revalidatePath('/dashboard', 'layout');
    revalidatePath('/dashboard/settings/industry');

    return ok({ pack, enabled: applied.after.enabled as ModuleId[] });
  } catch (e) {
    return actionErrorResult(e, 'actions.industry_pack.apply_industry_pack');
  }
}
