import 'server-only';

import { err, type ActionResult } from '@stockpilot/core';

import {
  PAGE_ORGANIZATION_CHANGED_COPY,
  PAGE_ORGANIZATION_CHANGED_REASON,
} from '@/lib/page-organization/header';
import { ServiceError } from '@/server/services/context';

/**
 * FOR A SERVER ACTION THAT ASKS FOR ITS CONTEXT OUTSIDE A try.
 *
 * A request from a page drawn for another organization is refused where the
 * context is resolved (lib/auth/page-organization.ts), with a ServiceError.
 * An action that asks for its context inside a try answers that refusal from
 * its catch like any other. One that asks outside a try lets it reject the
 * call, and the page then shows its sentence for a call that got no answer
 * ("couldn't confirm", "check your connection"), which is not what happened.
 *
 * This resolves the context and hands back THAT ONE refusal as an action
 * result with its sentence, so the action can answer it:
 *
 *   const held = await contextOrPageRefusal(withContext);
 *   if (held.refused !== null) return held.refused;
 *   const ctx = held.ctx;
 *
 * Everything else `resolve` can throw is thrown on unchanged (a redirect to
 * sign-in, a check of the caller's access that could not be read, a fault),
 * so nothing else about the action moves. The answer is built from the fixed
 * constants, never from the error's own text.
 */
export type ContextOrPageRefusal<T> =
  { ctx: T; refused: null } | { ctx: null; refused: ActionResult<never> };

export async function contextOrPageRefusal<T>(
  resolve: () => Promise<T>,
): Promise<ContextOrPageRefusal<T>> {
  try {
    return { ctx: await resolve(), refused: null };
  } catch (e) {
    if (
      e instanceof ServiceError &&
      e.code === 'conflict' &&
      e.details?.reason === PAGE_ORGANIZATION_CHANGED_REASON
    ) {
      return {
        ctx: null,
        refused: err('conflict', PAGE_ORGANIZATION_CHANGED_COPY, {
          reason: PAGE_ORGANIZATION_CHANGED_REASON,
        }),
      };
    }
    throw e;
  }
}
