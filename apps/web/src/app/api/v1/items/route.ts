import { NextResponse, type NextRequest } from 'next/server';

import { bodyAnswersNewRack, createItemSchema } from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { ModulesUnavailableError } from '@/lib/modules/module-state';
import { checkRateLimit } from '@/lib/rate-limit';
import { answerModuleState } from '@/server/lib/api-error-response';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import { revalidateInventoryList } from '@/server/loaders/inventory-list';
import { InventoryService } from '@/server/services/inventory';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Create one inventory item.
 *
 * The mobile app has no server actions, so item creation goes through here
 * with the standard Bearer-token auth. Mirrors createItemAction on the web and
 * shares its EXACT zod schema, so a payload valid on one surface is valid on
 * the other. Everything the raw-PostgREST mobile path used to skip —
 * permission, plan limit, custom-field validation, warehouse resolution and
 * access, charter/warehouse pairing, the sports tracking profile, the audit
 * event and the search embedding — is enforced here by InventoryService.
 * This route does NOT duplicate any of those rules itself; it only parses,
 * rate-limits, delegates to InventoryService.create(), and maps errors.
 *
 * `variant_key`/`group_key` are never accepted from a client: createItemSchema
 * has no such fields (Task 7), and InventoryService computes both
 * server-side from the caller's variant attributes (Task 8) — a forged value
 * in the body is silently ignored, never trusted.
 */
export async function POST(req: NextRequest) {
  const ctx = await withApiContext(req);
  if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' });

  // Per-user throttle — defense-in-depth on top of the service's items:create
  // permission gate and plan-limit check. 60/min mirrors the other
  // item-mutation routes (remove-stock, transfer, restore).
  const rl = await checkRateLimit(`items-create:${ctx.userId}`, 60, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', message: 'Too many requests — slow down.' },
      {
        status: 429,
        headers: {
          'retry-after': String(Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))),
        },
      },
    );
  }

  const json = await req.json().catch(() => null);
  const parsed = createItemSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'validation_error',
        message: parsed.error.issues[0]?.message ?? 'Invalid input',
        // The field path lets the native form highlight the offending input
        // instead of showing a bare alert.
        path: parsed.error.issues[0]?.path ?? [],
      },
      { status: 400 },
    );
  }

  try {
    const svc = new InventoryService(ctx);
    // ═══ THE PHONE IN THE FIELD ASKS ON ITS OWN SCREEN (2026-10-24) ═══
    // create() now refuses a new rack the request does not confirm
    // (`confirmNewRack`). The phone build in the field asks "Create new rack
    // 1-B?" before it sends (apps/mobile/app/item/new.tsx, confirmRackForCreate)
    // and sends no answer at all. So a body WITHOUT the key is that phone,
    // which has already asked: its create keeps creating the rack, as before.
    // A body WITH the key, whatever its value, gets the server's question.
    const item = await svc.create(parsed.data, {
      // Nothing in this request has written before the create, so a failed
      // read of the caller's own access may answer the retryable 503.
      retryableWhenAccessUnreadable: true,
      ...(bodyAnswersNewRack(json) ? {} : { allowUnconfirmedNewRack: true }),
    });

    // A new item changes the org's cached Items/Books list — invalidate so
    // the next dashboard view sees it (mirrors remove-stock/transfer/restore).
    revalidateInventoryList(ctx.organizationId);

    // `placementFailed` is ADDITIVE and omitted when the stock reached the
    // rack, so a phone on the shipped build keeps reading `{ id }` unchanged.
    // Still 201: the item was created; only its auto-place fell short.
    return NextResponse.json(
      {
        id: item.id,
        ...(item.placementFailed ? { placementFailed: item.placementFailed } : {}),
      },
      { status: 201 },
    );
  } catch (e) {
    // A module state that could not be read (docket S81): the fixed try-again
    // answer at warning level, still a 500, under its own tag.
    if (e instanceof ModulesUnavailableError) {
      return answerModuleState(e, 'api.v1.items.create.module_state', {
        organizationId: ctx.organizationId,
      });
    }
    // A refusal keeps its status and words, with the `details` the service
    // set (the SPORTS_* code or the required field the phone's alert names);
    // no `details` key when it set none. A warehouse refusal is a 403. When
    // the caller's own access could not be read (the chosen warehouse's
    // check, or, for a warehouse-scoped member, the forced warehouse, which
    // this route lets answer as retryable) it is the retryable 503; both come
    // before the create writes anything. Any other fault is reported and
    // answered with the fixed sentence.
    return serviceErrorResponse(e, 'api.v1.items.create', {
      organizationId: ctx.organizationId,
    });
  }
}
