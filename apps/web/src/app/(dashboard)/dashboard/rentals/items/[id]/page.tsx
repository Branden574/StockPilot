import { redirect } from 'next/navigation';

import { ItemDetail } from '@/components/inventory/item-detail';
import { requireOrgContext } from '@/lib/auth/session';
import { isNextControlFlowError } from '@/lib/error-reporter';
import { safeReturnPath } from '@/lib/safe-return-path';
import { notFoundUnlessUuid } from '@/server/lib/path-id';
import { InventoryService } from '@/server/services/inventory';

import { can } from '@stockpilot/core';

// The Liquid Glass item composition (Item-Detail.dc.html): ItemDetail draws
// its [data-glass-page] root, and every rule is scoped to it and to glass, so
// Classic never matches it (styles/liquid-glass/glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/item-detail.css';

const DEFAULT_BACK = '/dashboard/rentals/items';

export default async function RentalItemDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string; return?: string }>;
}) {
  const { id } = await params;
  // A malformed id (a mistyped or cut-off link) is Page not found before
  // anything is read with it (B63).
  notFoundUnlessUuid(id);
  // The page asks what the item and book pages ask (items:read), before the
  // reserved read below and before ItemDetail starts its own. The context is
  // the request-cached one the dashboard layout already read.
  if (!can(await requireOrgContext(), 'items:read')) redirect('/dashboard');
  const { tab, return: returnParam } = await searchParams;
  const validated = safeReturnPath(returnParam);
  const backHref = validated ?? DEFAULT_BACK;

  // Rentals reserve stock instead of decrementing on-hand, so the detail
  // page surfaces out-on-rental + available. Same active-reservation sum
  // the /rentals/new catalog uses. Best-effort: a read failure leaves the
  // prop undefined and the detail renders exactly like inventory/books.
  let reservedQuantity: number | undefined;
  try {
    const inventorySvc = await InventoryService.forCurrentUser();
    const reservedByItem = await inventorySvc.reservedQuantityByItemIds([id]);
    reservedQuantity = reservedByItem.get(id) ?? 0;
  } catch (e) {
    // A redirect (sign-in, the authenticator code) is not a failed read.
    if (isNextControlFlowError(e)) throw e;
    reservedQuantity = undefined;
  }

  return (
    <ItemDetail
      id={id}
      backHref={backHref}
      backLabel="Back to rental items"
      tab={tab}
      returnParam={validated ?? undefined}
      reservedQuantity={reservedQuantity}
    />
  );
}
