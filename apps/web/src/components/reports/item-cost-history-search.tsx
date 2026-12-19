'use client';

import { useRouter, useSearchParams } from 'next/navigation';

import { ServerItemPicker } from '@/components/inventory/server-item-picker';

interface ItemOption {
  id: string;
  sku: string;
  name: string;
}

interface ItemCostHistorySearchProps {
  /** The first rows of the items the report can be run for: the picker's empty-box list. */
  items: ItemOption[];
  /** How many items the report can be run for; the loaded rows may be fewer. */
  itemsTotal?: number;
  /** The item the page is open on, read by id (it may be past the loaded rows). */
  selectedItem: ItemOption | null;
}

/**
 * Client entry point for the item-cost-history report picker.
 * Renders the shared server-searching item picker; on selection navigates to
 * /dashboard/reports/item-cost-history?itemId=<id>, preserving any
 * existing since/until query params so switching items keeps the date window.
 */
export function ItemCostHistorySearch({
  items,
  itemsTotal,
  selectedItem,
}: ItemCostHistorySearchProps) {
  const router = useRouter();
  const searchParams = useSearchParams();

  function handleChange(id: string) {
    const params = new URLSearchParams();
    params.set('itemId', id);
    const since = searchParams.get('since');
    const until = searchParams.get('until');
    if (since) params.set('since', since);
    if (until) params.set('until', until);
    router.push(`/dashboard/reports/item-cost-history?${params.toString()}`);
  }

  return (
    <div className="max-w-xl">
      <ServerItemPicker
        set="cost-history"
        items={items}
        itemsTotal={itemsTotal}
        value={selectedItem?.id ?? null}
        valueLabel={selectedItem ? `${selectedItem.sku} · ${selectedItem.name}` : null}
        onPick={(item) => handleChange(item.id)}
        placeholder="Search by SKU or name…"
      />
    </div>
  );
}
