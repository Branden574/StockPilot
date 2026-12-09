'use client';

import * as React from 'react';

import {
  ORDER_AGAIN_SHOWN,
  ORDER_AGAIN_SUBTITLE_COPY,
  ORDER_AGAIN_TITLE_COPY,
  formatOrderNumber,
  recentItemsFrom,
  storefrontItemCountCopy,
  type RecentOrder,
} from '@stockpilot/core';

import type { CatalogItem } from '../v2/types';

import type { FreqEntry } from './storefront-cards';

/**
 * Recent items and Order again on the New order page (F6-6). The strip is the
 * Frequently ordered strip with its own words (storefront-cards FreqCarousel);
 * this file holds what is new: the pure shaping of the person's recent orders
 * against the catalog the page already holds, and the Order again list. Which
 * items can be ordered now is the catalog: an item it does not hold is left
 * out. Nothing here reads data.
 */

/** The last 20 distinct items, newest first, only items in the catalog. */
export function toRecentEntries(orders: readonly RecentOrder[], itemMap: Map<string, CatalogItem>): FreqEntry[] {
  return recentItemsFrom(orders).flatMap((r) => {
    const item = itemMap.get(r.itemId);
    return item ? [{ item, count: 0 }] : [];
  });
}

export interface OrderAgainEntry {
  order: RecentOrder;
  label: string;
  /** Lines that can be ordered now. */
  orderable: number;
}

/** The newest orders with at least one line that can be ordered now. */
export function orderAgainEntries(orders: readonly RecentOrder[], itemMap: Map<string, CatalogItem>): OrderAgainEntry[] {
  const newestFirst = [...orders].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  const out: OrderAgainEntry[] = [];
  for (const order of newestFirst) {
    const orderable = order.lines.filter((l) => itemMap.has(l.itemId)).length;
    if (orderable === 0) continue;
    out.push({ order, label: formatOrderNumber(order.orderNumber) ?? 'Order', orderable });
    if (out.length === ORDER_AGAIN_SHOWN) break;
  }
  return out;
}

export function OrderAgainList({
  orders,
  itemMap,
  onOrderAgain,
}: {
  orders: readonly RecentOrder[];
  itemMap: Map<string, CatalogItem>;
  onOrderAgain: (orderId: string) => void;
}) {
  const entries = React.useMemo(() => orderAgainEntries(orders, itemMap), [orders, itemMap]);
  if (entries.length === 0) return null;
  return (
    <section className="sf-feat" aria-label={ORDER_AGAIN_TITLE_COPY}>
      <div className="sf-sec-head">
        <h3>{ORDER_AGAIN_TITLE_COPY}</h3>
        <span className="sub">{ORDER_AGAIN_SUBTITLE_COPY}</span>
      </div>
      <ul className="sf-again-list">
        {entries.map((e) => (
          <li className="sf-again-row" key={e.order.id}>
            <span className="nm">{e.label}</span>
            <span className="ct">{storefrontItemCountCopy(e.orderable)}</span>
            <span className="spacer" />
            <button
              type="button"
              className="sf-again-btn"
              aria-label={`${ORDER_AGAIN_TITLE_COPY}, ${e.label}`}
              onClick={() => onOrderAgain(e.order.id)}
            >
              {ORDER_AGAIN_TITLE_COPY}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
