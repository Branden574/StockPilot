import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { ItemDetail } from '@/components/inventory/item-detail';
import { requireOrgContext } from '@/lib/auth/session';
import { safeReturnPath } from '@/lib/safe-return-path';
import { notFoundUnlessUuid } from '@/server/lib/path-id';

import { can } from '@stockpilot/core';

// The Liquid Glass item page (Item-Detail.dc.html, Book-Detail.dc.html): every
// rule is scoped to ItemDetail's [data-glass-page] root and to glass, so classic
// never matches it (styles/liquid-glass/glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/item-detail.css';

// The browser tab's title (CONFLICTS D16: book detail had none, so it read
// "Dashboard · StockPilot"). A fixed word, as the Exception and Location pages
// have: the book's title would cost a read of its own before the page renders.
export const metadata: Metadata = { title: 'Book' };

const DEFAULT_BACK = '/dashboard/books';

export default async function BookDetailPage({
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
  // The page asks what the Items and Books lists ask (items:read), however it
  // was reached (a list, a scan, an order line, a notification), before
  // ItemDetail starts its reads. The context is the request-cached one the
  // dashboard layout already read.
  if (!can(await requireOrgContext(), 'items:read')) redirect('/dashboard');
  const { tab, return: returnParam } = await searchParams;
  // Mirror of /dashboard/inventory/[id]/page.tsx — validate the back
  // link target, fall back to the books list root if absent or
  // invalid. Pass the validated value as `returnParam` so the
  // ItemDetail "Edit" link can carry it forward.
  const validated = safeReturnPath(returnParam);
  const backHref = validated ?? DEFAULT_BACK;
  return (
    <ItemDetail
      id={id}
      backHref={backHref}
      backLabel="Back to books"
      editHref={`/dashboard/books/${id}/edit`}
      tab={tab}
      returnParam={validated ?? undefined}
    />
  );
}
