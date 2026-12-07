'use client';

import { Command, useCommandState } from 'cmdk';
import {
  BookOpen,
  Boxes,
  ClipboardList,
  Home,
  LayoutGrid,
  Loader2,
  Package,
  Plus,
  Receipt,
  Search,
  Settings,
  Tags,
  Truck,
  Users,
  Warehouse,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';

import { shellAccessFilter, type ShellAccess } from '@/components/dashboard/keyboard-shortcuts';
import { ItemThumb } from '@/components/items/item-thumb';
import { PoStatusBadge } from '@/components/po/po-status-badge';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

interface SearchResult {
  items: Array<{
    id: string;
    name: string;
    sku: string;
    quantity: number;
    imageUrl: string | null;
    previewUrl?: string | null;
  }>;
  purchaseOrders: Array<{ id: string; poNumber: string; status: string }>;
  suppliers: Array<{ id: string; name: string }>;
  warehouses: Array<{ id: string; name: string }>;
}

interface PaletteCommand {
  id: string;
  label: string;
  href: string;
  Icon: React.ComponentType<{ className?: string }>;
  keywords?: string;
}

const NAV_COMMANDS: PaletteCommand[] = [
  {
    id: 'nav-dashboard',
    label: 'Overview',
    href: '/dashboard',
    Icon: Home,
    keywords: 'home dashboard',
  },
  {
    id: 'nav-inventory',
    label: 'Inventory items',
    href: '/dashboard/inventory',
    Icon: Boxes,
    keywords: 'items stock',
  },
  {
    id: 'nav-books',
    label: 'Books',
    href: '/dashboard/books',
    Icon: Package,
    keywords: 'textbooks isbn',
  },
  { id: 'nav-categories', label: 'Categories', href: '/dashboard/categories', Icon: LayoutGrid },
  {
    id: 'nav-movements',
    label: 'Movements',
    href: '/dashboard/movements',
    Icon: Truck,
    keywords: 'stock movements log',
  },
  {
    id: 'nav-pos',
    label: 'Purchase orders',
    href: '/dashboard/purchase-orders',
    Icon: ClipboardList,
    keywords: 'po purchase orders',
  },
  {
    id: 'nav-suppliers',
    label: 'Suppliers',
    href: '/dashboard/suppliers',
    Icon: Truck,
    keywords: 'vendors',
  },
  { id: 'nav-locations', label: 'Locations', href: '/dashboard/locations', Icon: Warehouse },
  {
    id: 'nav-cycle-counts',
    label: 'Cycle counts',
    href: '/dashboard/cycle-counts',
    Icon: Receipt,
    keywords: 'count audit',
  },
  {
    id: 'nav-procedures',
    label: 'Procedures',
    href: '/dashboard/procedures',
    Icon: BookOpen,
    keywords: 'sop knowledge how-to guide procedure',
  },
  { id: 'nav-reports', label: 'Reports', href: '/dashboard/reports', Icon: Tags },
  {
    id: 'nav-team',
    label: 'Team',
    href: '/dashboard/team',
    Icon: Users,
    keywords: 'members invites',
  },
  { id: 'nav-settings', label: 'Settings', href: '/dashboard/settings', Icon: Settings },
];

// Action commands — direct shortcuts to "create new" flows. Only includes
// destinations backed by a real /new route; supplier and team creation
// happen via dialogs on the list page, so they live under "Jump to" and
// the user picks the affordance there.
const ACTION_COMMANDS: PaletteCommand[] = [
  {
    id: 'act-new-item',
    label: 'New item',
    href: '/dashboard/inventory/new',
    Icon: Plus,
    keywords: 'create add sku product',
  },
  {
    id: 'act-new-po',
    label: 'New purchase order',
    href: '/dashboard/purchase-orders/new',
    Icon: Plus,
    keywords: 'create add po order',
  },
  {
    id: 'act-new-cycle-count',
    label: 'New cycle count',
    href: '/dashboard/cycle-counts/new',
    Icon: Plus,
    keywords: 'create add count audit',
  },
];

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Who is looking. "Jump to" and "Quick actions" list only the pages this
   * person can open (the rules live beside the g / n shortcuts, which follow
   * them too).
   */
  access: ShellAccess;
}

/** The words the empty list shows, and the words a screen reader is told. */
const NO_MATCHES = 'No matches.';

/**
 * Says "No matches." aloud (B8). cmdk's own empty state is drawn only once
 * the list is empty, and it is not a live region, so a screen reader heard
 * nothing when a search found nothing. This region is always here, empty
 * until the list is, so the words are announced as they arrive. The visible
 * line below is hidden from assistive tech, so they are not read twice.
 */
function NoMatchesAnnouncement() {
  const empty = useCommandState((state) => state.filtered.count === 0);
  return (
    <div role="status" aria-live="polite" className="sr-only">
      {empty ? NO_MATCHES : ''}
    </div>
  );
}

/**
 * The palette itself, loaded on demand. It is controlled: the open state and
 * the ⌘K / Ctrl+K listener live in CommandPaletteLauncher, which ships in the
 * dashboard's first bundle and fetches THIS module (cmdk and everything below)
 * on the first open or when the browser goes idle. A listener registered in
 * here could not hear a press made before this module arrived.
 */
export function CommandPalette({ open, onOpenChange, access }: CommandPaletteProps) {
  const router = useRouter();
  const { navCommands, actionCommands } = React.useMemo(() => {
    const canOpen = shellAccessFilter(access);
    return {
      navCommands: NAV_COMMANDS.filter((c) => canOpen(c.href)),
      actionCommands: ACTION_COMMANDS.filter((c) => canOpen(c.href)),
    };
  }, [access]);
  const [value, setValue] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  const [results, setResults] = React.useState<SearchResult>({
    items: [],
    purchaseOrders: [],
    suppliers: [],
    warehouses: [],
  });

  // Debounced search. < 2 chars = nav-only mode.
  React.useEffect(() => {
    const trimmed = value.trim();
    if (trimmed.length < 2) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- async fetch lifecycle
      setResults({ items: [], purchaseOrders: [], suppliers: [], warehouses: [] });
      setLoading(false);
      return;
    }
    setLoading(true);
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`, {
          signal: ctrl.signal,
          cache: 'no-store',
        });
        if (!res.ok) {
          setResults({ items: [], purchaseOrders: [], suppliers: [], warehouses: [] });
          return;
        }
        const data = (await res.json()) as SearchResult;
        setResults(data);
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setResults({ items: [], purchaseOrders: [], suppliers: [], warehouses: [] });
        }
      } finally {
        setLoading(false);
      }
    }, 180);
    return () => {
      ctrl.abort();
      clearTimeout(t);
    };
  }, [value]);

  function go(href: string) {
    onOpenChange(false);
    setValue('');
    router.push(href);
  }

  const showSearchHits =
    value.trim().length >= 2 &&
    (results.items.length > 0 ||
      results.purchaseOrders.length > 0 ||
      results.suppliers.length > 0 ||
      results.warehouses.length > 0);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-glass-variant="command"
        data-glass-role="shell-dialog"
        className="gap-0 overflow-hidden p-0 sm:max-w-[640px] sm:p-0"
        aria-describedby={undefined}
      >
        <DialogTitle className="sr-only">Search</DialogTitle>
        {/* `label` is the search box's spoken name (B8): cmdk renders it as a
            visually hidden <label> and points the input's aria-labelledby at
            it, so an aria-label on the input itself would be ignored. A
            placeholder is a hint, not a name. */}
        <Command
          label="Search StockPilot"
          shouldFilter={value.trim().length < 2}
          className="flex h-full flex-col"
        >
          {/* The focus mark is the row's 2px ink underline, not a ring offset
              around the bare input. pr-12 leaves the dialog's close button
              its own corner. */}
          <div className="border-border flex items-center gap-2.5 border-b pl-4 pr-12 focus-within:shadow-[inset_0_-2px_0_hsl(var(--ring))]">
            <Search
              aria-hidden
              strokeWidth={1.8}
              className="text-muted-foreground size-4 shrink-0"
            />
            <Command.Input
              data-cmdk="true"
              placeholder="Search items, POs, suppliers, or jump to…"
              value={value}
              onValueChange={setValue}
              className="placeholder:text-muted-foreground flex h-12 w-full bg-transparent text-base outline-none focus-visible:ring-0 focus-visible:ring-offset-0 sm:text-[14px]"
            />
            {loading && <Loader2 className="text-muted-foreground h-3.5 w-3.5 animate-spin" />}
          </div>

          <Command.List className="max-h-[60vh] overflow-y-auto p-1.5">
            <Command.Empty className="text-muted-foreground py-10 text-center text-[13.5px]">
              <span aria-hidden="true">{NO_MATCHES}</span>
            </Command.Empty>

            {showSearchHits && results.items.length > 0 && (
              <Command.Group heading="Items" className={GROUP}>
                {results.items.map((i) => (
                  <Command.Item
                    key={`item-${i.id}`}
                    value={`item ${i.name} ${i.sku}`}
                    onSelect={() => go(`/dashboard/inventory/${i.id}`)}
                    className={ROW}
                  >
                    <ItemThumb
                      imageUrl={i.imageUrl}
                      previewUrl={i.previewUrl}
                      alt={i.name}
                      size="sm"
                      itemId={i.id}
                    />
                    <span className="flex-1 truncate">{i.name}</span>
                    <span className="text-muted-foreground font-mono text-[11px]">{i.sku}</span>
                    <span className="text-muted-foreground text-[11px] tabular-nums">
                      {i.quantity}
                    </span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {showSearchHits && results.purchaseOrders.length > 0 && (
              <Command.Group heading="Purchase orders" className={GROUP}>
                {results.purchaseOrders.map((p) => (
                  <Command.Item
                    key={`po-${p.id}`}
                    value={`po ${p.poNumber}`}
                    onSelect={() => go(`/dashboard/purchase-orders/${p.id}`)}
                    className={ROW}
                  >
                    <ClipboardList className="text-muted-foreground h-3.5 w-3.5" />
                    <span className="flex-1 truncate font-mono text-[12.5px]">{p.poNumber}</span>
                    {/* The status in the words the PO list uses ("Expected",
                        "Partial"), never the raw key ("Expected_inbound"). */}
                    <PoStatusBadge status={p.status} />
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {showSearchHits && results.suppliers.length > 0 && (
              <Command.Group heading="Suppliers" className={GROUP}>
                {results.suppliers.map((s) => (
                  <Command.Item
                    key={`sup-${s.id}`}
                    value={`supplier ${s.name}`}
                    onSelect={() => go(`/dashboard/suppliers`)}
                    className={ROW}
                  >
                    <Truck className="text-muted-foreground h-3.5 w-3.5" />
                    <span className="flex-1 truncate">{s.name}</span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {showSearchHits && results.warehouses.length > 0 && (
              <Command.Group heading="Warehouses" className={GROUP}>
                {results.warehouses.map((w) => (
                  <Command.Item
                    key={`wh-${w.id}`}
                    value={`warehouse ${w.name}`}
                    onSelect={() => go(`/dashboard/warehouses/${w.id}`)}
                    className={ROW}
                  >
                    <Warehouse className="text-muted-foreground h-3.5 w-3.5" />
                    <span className="flex-1 truncate">{w.name}</span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {/* No heading over nothing: someone who can create none of these
                sees no "Quick actions" group. */}
            {actionCommands.length > 0 && (
              <Command.Group heading="Quick actions" className={GROUP}>
                {actionCommands.map((c) => (
                  <Command.Item
                    key={c.id}
                    value={`${c.label} ${c.keywords ?? ''}`}
                    onSelect={() => go(c.href)}
                    className={ROW}
                  >
                    <c.Icon className="text-muted-foreground h-3.5 w-3.5" />
                    <span className="flex-1 truncate">{c.label}</span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            <Command.Group heading="Jump to" className={GROUP}>
              {navCommands.map((c) => (
                <Command.Item
                  key={c.id}
                  value={`${c.label} ${c.keywords ?? ''}`}
                  onSelect={() => go(c.href)}
                  className={ROW}
                >
                  <c.Icon className="text-muted-foreground h-3.5 w-3.5" />
                  <span className="flex-1 truncate">{c.label}</span>
                </Command.Item>
              ))}
            </Command.Group>
          </Command.List>
          <NoMatchesAnnouncement />

          <div className="border-border bg-sunk text-muted-foreground flex items-center justify-between border-t px-4 py-2 text-[12px]">
            <span>
              <kbd className={KBD}>↑</kbd> <kbd className={KBD}>↓</kbd> navigate
            </span>
            <span>
              <kbd className={KBD}>↵</kbd> open · <kbd className={KBD}>esc</kbd> close
            </span>
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

/** Group headings: the table-header voice (11px, uppercase, +0.06em, ink-3). */
const GROUP = cn(
  '[&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.06em]',
);

/** 32px rows; the highlighted one takes the neutral hover fill. */
const ROW = cn(
  'flex min-h-8 cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-[13.5px] outline-none',
  'data-[selected=true]:bg-muted data-[selected=true]:text-foreground',
);

const KBD = cn(
  'bg-card rounded border border-[var(--ed-line-strong)] px-[5px] py-px font-mono text-[11px] leading-4',
);
