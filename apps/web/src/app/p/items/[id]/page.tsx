import { Sparkles } from 'lucide-react';
import { headers } from 'next/headers';
import Image from 'next/image';
import { notFound } from 'next/navigation';
import { cache } from 'react';

import {
  ExternalEyebrow,
  ExternalShell,
  ExternalStatusCard,
} from '@/components/auth/external-shell';
import { KeyValueList, KeyValueRow } from '@/components/patterns/key-value-row';
import { Badge } from '@/components/ui/badge';
import { clientIpFromHeaders } from '@/lib/client-ip';
import { checkRateLimit } from '@/lib/rate-limit';
import { cn } from '@/lib/utils';
import { notFoundUnlessUuid } from '@/server/lib/path-id';
import { getPublicItem } from '@/server/services/public-items';
// Liquid Glass for the pages people open from a link (stage 4:
// styles/liquid-glass/pages/links.css): every rule is scoped to the inert
// data-glass-page="links" root on the external frame (ExternalShell glassPage="links") and to glass, so Classic never
// matches it (styles/liquid-glass/glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/links.css';

import { isUuid } from '@stockpilot/core';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Public, unauthenticated item view. Reachable from any QR code our
 * label printer generated — anyone with a phone camera can scan and
 * land here, no account required.
 *
 * The shaping function in server/services/public-items.ts is the
 * security boundary. It strips quantities, costs, supplier info,
 * locations, internal notes, and audit metadata before they ever
 * reach this component. Don't pull additional fields here without
 * adding tests in public-items.test.ts.
 */

/**
 * A per-address limit on the page, closed (a limiter that cannot count
 * refuses): an address over it is shown the busy card and nothing is read.
 * The title and the page share one count per request. An address that cannot
 * be resolved is not counted: one shared bucket would let a single such
 * visitor stop everyone else's scans.
 */
const PUBLIC_ITEM_VIEWS_PER_IP_PER_HOUR = 1200;
const viewAllowed = cache(async (): Promise<boolean> => {
  const ip = clientIpFromHeaders(await headers());
  if (ip === 'unknown') return true;
  const limit = await checkRateLimit(
    `public-item:ip:${ip}`,
    PUBLIC_ITEM_VIEWS_PER_IP_PER_HOUR,
    60 * 60 * 1000,
    'closed',
  );
  return limit.allowed;
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // A malformed id (a mistyped or cut-off link) is "Item not found" with no
  // read, so no null is cached under it either (B63).
  if (isUuid(id) && !(await viewAllowed())) {
    return { title: 'Too many requests', robots: { index: false, follow: false } };
  }
  const item = isUuid(id) ? await getPublicItem(id) : null;
  // F8: noindex the public item page. The page is intentionally public
  // (anyone with a QR scan can land here) but should NOT be a crawled,
  // search-indexable surface — quantity-on-hand and cover images
  // leaking into Google's index would broaden the threat model beyond
  // the labeled-item-in-the-building case we accept. Matches /r, /s,
  // /invite.
  // Titles get " · StockPilot" from the root layout's template (CONFLICTS D15).
  if (!item) {
    return {
      title: 'Item not found',
      robots: { index: false, follow: false },
    };
  }
  const subtitle = item.bookAuthor ?? item.category ?? 'Inventory item';
  return {
    title: item.name,
    description: subtitle,
    robots: { index: false, follow: false },
    openGraph: {
      title: item.name,
      description: subtitle,
      images: item.imageUrl ? [item.imageUrl] : undefined,
    },
  };
}

export default async function PublicItemPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // A malformed id (a mistyped or cut-off link) is Page not found before
  // anything is read with it (B63).
  notFoundUnlessUuid(id);
  if (!(await viewAllowed())) {
    return (
      <ExternalShell glassPage="links" width="md">
        <ExternalStatusCard
          eyebrow="Item details"
          title="Too many requests"
          body={
            <>
              This page was opened too many times from your network in the last hour. Wait a while
              and scan the label again.
            </>
          }
        />
      </ExternalShell>
    );
  }
  const item = await getPublicItem(id);
  if (!item) notFound();

  const typeLabel: Record<typeof item.itemType, string> = {
    product: 'Product',
    book: 'Book',
    asset: 'Asset',
    consumable: 'Consumable',
  };

  const book =
    item.itemType === 'book' &&
    (item.bookAuthor || item.bookPublisher || item.bookPublishedDate || item.bookGrade);

  return (
    <ExternalShell glassPage="links" width="md">
      {/* Header */}
      <ExternalEyebrow className="mb-6 flex items-center gap-2">
        <Sparkles className="h-3 w-3" aria-hidden />
        StockPilot · Item details
      </ExternalEyebrow>

      {/* Image — LCP element on this page; priority + AVIF/WebP via */}
      {/* next/image. width/height are required, but the actual layout */}
      {/* is fluid via the `h-auto w-full` className so they only act as */}
      {/* an aspect-ratio hint to reserve space and avoid CLS. The frame is */}
      {/* white in both themes, like every product photo in the app. */}
      {item.imageUrl ? (
        <div className="border-border mb-6 overflow-hidden rounded-lg border bg-white">
          <Image
            src={item.imageUrl}
            alt={item.name}
            width={800}
            height={800}
            priority
            sizes="(max-width: 640px) 100vw, 600px"
            className="h-auto w-full object-cover"
          />
        </div>
      ) : null}

      {/* Title + type */}
      <h1 className="text-foreground font-display text-[26px] font-medium leading-[1.2] tracking-[-0.025em] [overflow-wrap:anywhere]">
        {item.name}
      </h1>

      {/* A category name can run to 120 characters: its pill may wrap inside
          the column (the Badge never wraps by default), so a long one cannot
          push the public page wider than a phone. The type labels are short.
          An 11 px radius is half the one-line pill's 22 px height, so one line
          is the same pill, and wrapped lines keep their ends off the curve. */}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Badge variant="outline">{typeLabel[item.itemType]}</Badge>
        {item.category ? (
          <Badge
            variant="outline"
            data-slot="public-category"
            className="max-w-full whitespace-normal rounded-[11px] text-left [overflow-wrap:anywhere]"
          >
            {item.category}
          </Badge>
        ) : null}
      </div>

      {/* On-hand quantity — the main reason a warehouse staffer
          scans a label. The word says the state (Out of stock / Last one /
          In stock) and the wash colours it: red = 0, amber = 1, green = in
          stock. Each tone pairs its own ink with its own wash, which reads in
          both themes (the amber pair was 1.06:1 in dark). */}
      <div
        data-slot="public-on-hand"
        data-stock={item.quantityOnHand <= 0 ? 'out' : item.quantityOnHand === 1 ? 'last' : 'in'}
        className={cn(
          'mt-5 flex items-baseline justify-between rounded-lg px-5 py-4',
          item.quantityOnHand <= 0
            ? 'bg-destructive-wash text-destructive'
            : item.quantityOnHand === 1
              ? 'bg-warning-wash text-warning'
              : 'bg-success-wash text-success',
        )}
      >
        <div>
          <div className="text-[11px] font-medium uppercase tracking-[0.1em]">On hand</div>
          <div className="mt-0.5 font-display text-[32px] font-medium tabular-nums leading-none tracking-[-0.02em]">
            {item.quantityOnHand}
          </div>
        </div>
        <div className="text-[11px] font-medium uppercase tracking-[0.08em]">
          {item.quantityOnHand <= 0
            ? 'Out of stock'
            : item.quantityOnHand === 1
              ? 'Last one'
              : 'In stock'}
        </div>
      </div>

      {/* Book metadata */}
      {book ? (
        <div className="border-border bg-card mt-6 overflow-hidden rounded-lg border">
          <KeyValueList>
            {item.bookAuthor ? <KeyValueRow label="Author">{item.bookAuthor}</KeyValueRow> : null}
            {item.bookPublisher ? (
              <KeyValueRow label="Publisher">{item.bookPublisher}</KeyValueRow>
            ) : null}
            {item.bookPublishedDate ? (
              <KeyValueRow label="Published">{item.bookPublishedDate}</KeyValueRow>
            ) : null}
            {item.bookGrade ? <KeyValueRow label="Grade">{item.bookGrade}</KeyValueRow> : null}
          </KeyValueList>
        </div>
      ) : null}

      {/* Footer note */}
      <p className="text-muted-foreground mt-8 text-[12.5px] leading-relaxed">
        This is a public preview. Prices, suppliers, locations, and internal notes aren&apos;t
        shown. If you&apos;re part of the team,{' '}
        <a className="text-foreground underline underline-offset-2" href="/signin">
          sign in
        </a>{' '}
        to see full details and edit.
      </p>
    </ExternalShell>
  );
}
