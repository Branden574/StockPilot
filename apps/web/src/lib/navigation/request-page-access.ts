import 'server-only';
import { unstable_rethrow } from 'next/navigation';

import type { OrgContext } from '@/lib/auth/session';
import { getModulesForRequest } from '@/lib/dashboard/request-cache';
import { moduleSetUnreadable } from '@/lib/modules/module-state';
import { shellAccessFilter } from '@/lib/navigation/shell-access';

import type { ModuleId } from '@stockpilot/core';

/**
 * "Can this member open that page?" for a server page that lists
 * destinations (Help & Learning's tours, the demo scenarios on Overview).
 * The answer is the shell's own (lib/navigation/shell-access), from the
 * values the dashboard layout hands the shell: the role, the effective
 * permissions and the organization's modules.
 */
export async function pageAccessForRequest(
  ctx: Pick<OrgContext, 'role' | 'permissions' | 'organizationId'>,
): Promise<(href: string) => boolean> {
  return shellAccessFilter({
    role: ctx.role,
    permissions: ctx.permissions ? [...ctx.permissions] : undefined,
    enabledModules: await modulesKnownOn(ctx.organizationId),
  });
}

/**
 * The organization's modules as the dashboard layout lists them: a module
 * state that could not be read lists none, so only the pages that ask for no
 * module are offered until it can be read.
 */
async function modulesKnownOn(organizationId: string): Promise<ModuleId[]> {
  try {
    const modules = await getModulesForRequest(organizationId);
    return moduleSetUnreadable(modules) ? [] : Array.from(modules);
  } catch (e) {
    unstable_rethrow(e);
    return [];
  }
}
