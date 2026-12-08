import {
  PLAN_IDS,
  resolveEffectivePlan,
  type OrgBillingState,
  type PlanId,
} from '@stockpilot/core';

/**
 * A module's minimum plan, asked the one way the Modules switch asks it.
 *
 * Two callers: setModuleEnabledAction (switching a module on) and
 * CustomersService.setPricingMode (saving a setting on a module row that is
 * on). Both answer the question the write rules on organization_modules ask
 * of a row that ends up on (org_can_enable_module, migration 0219): does the
 * organization's effective plan reach the module's minimum, or does the
 * organization have every module included (`all_modules_comp`)? Kept in one
 * place so the two cannot drift, and so a person below the plan reads the same
 * sentence from both.
 *
 * PURE. Callers read the organization row themselves and pass what they got;
 * a row that could not be read (`null`) counts as the free plan with nothing
 * included, so an unreadable row allows nothing.
 */

/** The billing columns the effective plan is resolved from, plus the comp flag. */
export type ModulePlanOrgRow = OrgBillingState & { all_modules_comp?: boolean | null };

export function planCoversModule(org: ModulePlanOrgRow | null | undefined, minPlan: PlanId): boolean {
  const row: ModulePlanOrgRow = org ?? { plan: null };
  // "Every module included" is a separate grant from the plan: it passes
  // whatever the plan is.
  if (row.all_modules_comp) return true;
  return PLAN_IDS.indexOf(resolveEffectivePlan(row).tier) >= PLAN_IDS.indexOf(minPlan);
}

/** What a person reads when the plan does not reach the module's minimum. */
export function modulePlanRefusalMessage(title: string, minPlan: PlanId): string {
  return `${title} requires the ${minPlan} plan or higher. Upgrade to enable it.`;
}
