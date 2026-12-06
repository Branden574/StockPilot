import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';

import type { RequesterExchangeOptionsAnswer, RequesterReturnSheet } from '@stockpilot/core';

import { ItemImagesService } from './item-images';
import {
  loadMemberReturnContext,
  loadPortalReturnContext,
  resolveMemberOrder,
  resolvePortalOrder,
  resolveRequesterOrder,
} from './returns';
import {
  exchangeOptionsForOrder,
  requesterReturnSheet,
  type RequesterPhotoSigner,
} from './returns-requester';

/**
 * The requester reads whose photos are signed by ItemImagesService, with its
 * per-path cache (the shared data cache): the exchange-sizes POST (the token
 * travels in the body, never the address), the B2B portal and a member's own
 * order. They live apart from returns-requester.ts so that the token page,
 * which signs without that cache, imports no cached signer at all
 * (app/token-route-cache.guard.test.ts follows imports). Never import this
 * module from a page or route under a link's own address.
 */

/** ItemImagesService's cached signer. */
const signPhotosWithSharedCache: RequesterPhotoSigner = (ctx, itemIds) =>
  new ItemImagesService(ctx).primaryImagesWithThumbsForItems(itemIds);

/** The token page's options (POST /api/v1/public/returns/options). Null on
 *  every closed door (unknown token, not returnable, module off). */
export async function exchangeOptionsForToken(
  admin: SupabaseClient,
  token: string,
): Promise<RequesterExchangeOptionsAnswer | null> {
  const order = await resolveRequesterOrder(admin, token);
  return order ? exchangeOptionsForOrder(admin, order, signPhotosWithSharedCache) : null;
}

/** A portal customer's own order's options (the portal's options action). */
export async function exchangeOptionsForPortal(
  admin: SupabaseClient,
  scope: { organizationId: string; customerId: string; orderRequestId: string },
): Promise<RequesterExchangeOptionsAnswer | null> {
  const order = await resolvePortalOrder(admin, scope);
  return order ? exchangeOptionsForOrder(admin, order, signPhotosWithSharedCache) : null;
}

/** A member's own order's options (POST /api/v1/orders/[id]/return-request/options). */
export async function exchangeOptionsForMember(
  admin: SupabaseClient,
  scope: { organizationId: string; userId: string; orderRequestId: string },
): Promise<RequesterExchangeOptionsAnswer | null> {
  const order = await resolveMemberOrder(admin, scope);
  return order ? exchangeOptionsForOrder(admin, order, signPhotosWithSharedCache) : null;
}

/** A portal customer's own order's sheet (the portal's sheet action). */
export async function loadPortalReturnSheet(
  admin: SupabaseClient,
  scope: { organizationId: string; customerId: string; orderRequestId: string },
): Promise<RequesterReturnSheet | null> {
  const ctx = await loadPortalReturnContext(admin, scope);
  return ctx ? requesterReturnSheet(admin, ctx, signPhotosWithSharedCache) : null;
}

/** A member's own order's sheet (GET /api/v1/orders/[id]/return-request). */
export async function loadMemberReturnSheet(
  admin: SupabaseClient,
  scope: { organizationId: string; userId: string; orderRequestId: string },
): Promise<RequesterReturnSheet | null> {
  const ctx = await loadMemberReturnContext(admin, scope);
  return ctx ? requesterReturnSheet(admin, ctx, signPhotosWithSharedCache) : null;
}
