'use client';

import { useRouter } from 'next/navigation';
import * as React from 'react';

import { isTypingTarget } from '@/components/dashboard/sidebar-pref';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

import {
  can,
  countStartAllowed,
  resolveSurface,
  type ModuleId,
  type Permission,
  type Role,
} from '@stockpilot/core';

/**
 * Who is looking, as the shell knows it (the values the sidebar is drawn
 * from): the role, the effective permissions and the organization's modules.
 * The g / n shortcuts and the command search (command-palette.tsx) list only
 * what this person can open.
 */
export interface ShellAccess {
  role: Role;
  /** Effective permissions. Omitted: the role's defaults, as in the sidebar. */
  permissions?: readonly string[];
  enabledModules: readonly string[];
}

interface ResolvedAccess {
  ctx: { role: Role; permissions?: ReadonlySet<Permission> };
  modules: ReadonlySet<ModuleId>;
  /** Every link the sidebar would draw for this person. */
  sidebar: ReadonlySet<string>;
}

type PageRule = (access: ResolvedAccess, href: string) => boolean;

const always: PageRule = () => true;
/** The page applies the sidebar link's own rule, so the two cannot drift. */
const asInSidebar: PageRule = (a, href) => a.sidebar.has(href);
const moduleOn =
  (id: ModuleId): PageRule =>
  (a) =>
    a.modules.has(id);

/**
 * One rule per destination: the rule the PAGE itself applies when it is
 * opened (named beside each), never a stricter one. A destination is listed
 * for exactly the people its page lets in.
 */
const PAGE_RULES: Record<string, PageRule> = {
  '/dashboard': always,
  '/dashboard/settings': always,
  // No rule of their own on the list page: listed for everyone.
  '/dashboard/inventory': always,
  '/dashboard/categories': always,
  '/dashboard/locations': always,
  // The page asks for its module only (ModuleUnavailable). Procedures is
  // read by every member, though its sidebar link is for editors.
  '/dashboard/books': moduleOn('books'),
  '/dashboard/suppliers': moduleOn('suppliers'),
  '/dashboard/orders': moduleOn('orders'),
  '/dashboard/procedures': moduleOn('procedures'),
  // movements/page.tsx: activity_logs:read.
  '/dashboard/movements': asInSidebar,
  // team/page.tsx: members:invite.
  '/dashboard/team': asInSidebar,
  // reports/layout.tsx: reports:read.
  '/dashboard/reports': asInSidebar,
  // cycle-counts/page.tsx: the module, and cycle_counts:read or stock:adjust.
  '/dashboard/cycle-counts': asInSidebar,
  // purchase-orders/layout.tsx and page.tsx: the module and purchase_orders:read.
  '/dashboard/purchase-orders': asInSidebar,
  // inventory/new/page.tsx: items:create.
  '/dashboard/inventory/new': (a) => can(a.ctx, 'items:create'),
  // purchase-orders/new/page.tsx under the section layout, and the module
  // the save asks for.
  '/dashboard/purchase-orders/new': (a) =>
    a.modules.has('purchase_orders') &&
    can(a.ctx, 'purchase_orders:read') &&
    can(a.ctx, 'purchase_orders:manage'),
  // The server's own start rule (assertCountStartFloors) as a yes or no.
  '/dashboard/cycle-counts/new': (a) =>
    countStartAllowed({
      role: a.ctx.role,
      permissions: a.ctx.permissions,
      cycleCountsEnabled: a.modules.has('cycle_counts'),
    }),
};

/**
 * Answers "can this person open that page?" for the destinations the
 * shortcuts and the command search offer. A destination with no rule here is
 * not offered (a test holds every listed href to a rule).
 */
export function shellAccessFilter(access: ShellAccess): (href: string) => boolean {
  const permissions = access.permissions ? new Set(access.permissions as Permission[]) : undefined;
  const modules = new Set(access.enabledModules as ModuleId[]);
  const resolved: ResolvedAccess = {
    ctx: { role: access.role, permissions },
    modules,
    sidebar: new Set(
      resolveSurface('web_sidebar', { role: access.role, enabledModules: modules, permissions })
        .flatMap((section) => section.items)
        .map((item) => item.href),
    ),
  };
  return (href) => PAGE_RULES[href]?.(resolved, href) ?? false;
}

// Shortcuts table — kept in one place so the listener and the overlay stay in
// sync. `keys` is what we render inside <kbd> chips; for two-key sequences we
// use a `prefix` + `key` pair so the state machine below can match against
// the canonical case-insensitive value.
type Section = 'Navigation' | 'New things' | 'Search' | 'View' | 'Help';

interface ShortcutRow {
  /** Visual key chips (in order). */
  keys: string[];
  description: string;
  section: Section;
  /** Where a g / n sequence leads. The row shows only to people who can open it. */
  href?: string;
  /**
   * The keys are pressed TOGETHER (⌘K, ⌘\), shown joined by "+". Without it
   * they are a sequence (g then i), shown with "then" between them.
   */
  chord?: boolean;
}

interface NavShortcut {
  prefix: 'g' | 'n';
  key: string; // canonical lowercase key — matched against e.key.toLowerCase()
  href: string;
}

const NAV_SHORTCUTS: NavShortcut[] = [
  { prefix: 'g', key: 'i', href: '/dashboard/inventory' },
  { prefix: 'g', key: 'b', href: '/dashboard/books' },
  { prefix: 'g', key: 'p', href: '/dashboard/purchase-orders' },
  { prefix: 'g', key: 'c', href: '/dashboard/cycle-counts' },
  { prefix: 'g', key: 'o', href: '/dashboard/orders' },
  { prefix: 'g', key: 'r', href: '/dashboard/reports' },
  { prefix: 'g', key: 't', href: '/dashboard/team' },
  { prefix: 'g', key: ',', href: '/dashboard/settings' },
  { prefix: 'n', key: 'i', href: '/dashboard/inventory/new' },
  { prefix: 'n', key: 'p', href: '/dashboard/purchase-orders/new' },
  { prefix: 'n', key: 'c', href: '/dashboard/cycle-counts/new' },
];

// Rendered in the overlay, grouped by `section`. Order matters.
const SHORTCUT_ROWS: ShortcutRow[] = [
  {
    keys: ['g', 'i'],
    description: 'Inventory items',
    section: 'Navigation',
    href: '/dashboard/inventory',
  },
  { keys: ['g', 'b'], description: 'Books', section: 'Navigation', href: '/dashboard/books' },
  {
    keys: ['g', 'p'],
    description: 'Purchase orders',
    section: 'Navigation',
    href: '/dashboard/purchase-orders',
  },
  {
    keys: ['g', 'c'],
    description: 'Cycle counts',
    section: 'Navigation',
    href: '/dashboard/cycle-counts',
  },
  { keys: ['g', 'o'], description: 'Orders', section: 'Navigation', href: '/dashboard/orders' },
  { keys: ['g', 'r'], description: 'Reports', section: 'Navigation', href: '/dashboard/reports' },
  { keys: ['g', 't'], description: 'Team', section: 'Navigation', href: '/dashboard/team' },
  { keys: ['g', ','], description: 'Settings', section: 'Navigation', href: '/dashboard/settings' },
  {
    keys: ['n', 'i'],
    description: 'New item',
    section: 'New things',
    href: '/dashboard/inventory/new',
  },
  {
    keys: ['n', 'p'],
    description: 'New purchase order',
    section: 'New things',
    href: '/dashboard/purchase-orders/new',
  },
  {
    keys: ['n', 'c'],
    description: 'New cycle count',
    section: 'New things',
    href: '/dashboard/cycle-counts/new',
  },
  {
    keys: ['⌘', '\\'],
    description: 'Hide/show the sidebar (Ctrl+\\ on Windows)',
    section: 'View',
    chord: true,
  },
  { keys: ['?'], description: 'Open this keyboard-shortcuts overlay', section: 'Help' },
  { keys: ['Esc'], description: 'Close the overlay', section: 'Help' },
  {
    keys: ['⌘', 'K'],
    description: 'Open command palette (Ctrl+K on Windows)',
    section: 'Search',
    chord: true,
  },
];

const SECTION_ORDER: Section[] = ['Navigation', 'New things', 'Search', 'View', 'Help'];

/** Key chips: mono 11 on the inset surface, a stronger hairline, radius 4. */
const KBD = cn(
  'bg-sunk text-foreground rounded border border-[var(--ed-line-strong)] px-[5px] py-px font-mono text-[11px] leading-4',
);

/**
 * Two-key sequence reset window. Long enough that a deliberate human chord
 * still lands ("press g, then press i") but short enough that a stray
 * earlier `g` doesn't surprise the user a second later.
 */
const PREFIX_RESET_MS = 1500;

export function KeyboardShortcutsProvider({ access }: { access: ShellAccess }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);

  // What this person can open. A sequence that leads somewhere they cannot
  // open does nothing and is left out of the overlay.
  const canOpen = React.useMemo(() => shellAccessFilter(access), [access]);
  const navShortcuts = React.useMemo(() => NAV_SHORTCUTS.filter((s) => canOpen(s.href)), [canOpen]);

  // We use a ref for the prefix so the keydown handler — which is registered
  // once on mount — always reads the latest value without re-binding the
  // listener on every keystroke (which would itself reset the prefix).
  const prefixRef = React.useRef<null | 'g' | 'n'>(null);
  const prefixTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearPrefix = React.useCallback(() => {
    prefixRef.current = null;
    if (prefixTimerRef.current) {
      clearTimeout(prefixTimerRef.current);
      prefixTimerRef.current = null;
    }
  }, []);

  const armPrefix = React.useCallback((p: 'g' | 'n') => {
    if (prefixTimerRef.current) clearTimeout(prefixTimerRef.current);
    prefixRef.current = p;
    prefixTimerRef.current = setTimeout(() => {
      prefixRef.current = null;
      prefixTimerRef.current = null;
    }, PREFIX_RESET_MS);
  }, []);

  React.useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // Never hijack chords with modifiers (⌘K, Ctrl+S, etc.) — those have
      // their own handlers (command palette, browser save, …).
      if (e.metaKey || e.ctrlKey || e.altKey) {
        clearPrefix();
        return;
      }

      // If the user is typing into a field, do nothing. Any pending prefix
      // should also be cleared so it doesn't fire after they tab out.
      if (isTypingTarget(document.activeElement)) {
        clearPrefix();
        return;
      }

      // `?` opens the overlay. shift+/ produces '?' on US layouts — check
      // e.key directly, not e.code, per the brief.
      if (e.key === '?') {
        e.preventDefault();
        clearPrefix();
        setOpen(true);
        return;
      }

      // Two-key sequence: prefix already armed → try to complete.
      if (prefixRef.current) {
        const prefix = prefixRef.current;
        const k = e.key.toLowerCase();
        // The comma key is the only non-letter target. e.key for "," is
        // already ",", so lowercase is a no-op there.
        const match = navShortcuts.find((s) => s.prefix === prefix && s.key === k);
        clearPrefix();
        if (match) {
          e.preventDefault();
          router.push(match.href);
        }
        return;
      }

      // Arm a new prefix on `g` or `n`. Pure letter keys only — Shift+G
      // already wouldn't reach here on most layouts (key would be 'G' upper),
      // but be explicit.
      if (e.key === 'g' || e.key === 'n') {
        armPrefix(e.key);
        return;
      }
    }

    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      clearPrefix();
    };
  }, [armPrefix, clearPrefix, navShortcuts, router]);

  // Group rows for rendering. Empty sections are dropped so the layout
  // doesn't show a "Help" heading with nothing under it.
  const grouped = React.useMemo(() => {
    const map = new Map<Section, ShortcutRow[]>();
    for (const row of SHORTCUT_ROWS) {
      if (row.href && !canOpen(row.href)) continue;
      const list = map.get(row.section) ?? [];
      list.push(row);
      map.set(row.section, list);
    }
    return SECTION_ORDER.map((s) => ({ section: s, rows: map.get(s) ?? [] })).filter(
      (g) => g.rows.length > 0,
    );
  }, [canOpen]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {/* p-0 at every width (the dialog pads itself from sm up): the header
          and the list carry their own 18px padding. */}
      <DialogContent
        data-glass-role="shell-dialog"
        className="gap-0 overflow-hidden p-0 sm:max-w-[560px] sm:p-0"
      >
        <div className="border-border border-b px-[18px] py-3.5">
          <DialogTitle className="font-display text-[17px] font-medium tracking-[-0.01em]">
            Keyboard shortcuts
          </DialogTitle>
          <DialogDescription className="mt-1 text-[12.5px]">
            Press <kbd className={KBD}>?</kbd> anywhere to open this. Sequences like
            <kbd className={cn(KBD, 'mx-1')}>g</kbd>
            then
            <kbd className={cn(KBD, 'mx-1')}>i</kbd>
            jump to a section.
          </DialogDescription>
        </div>

        <div className="max-h-[60vh] overflow-y-auto px-[18px] py-4">
          {grouped.map(({ section, rows }) => (
            <section key={section} className="mb-5 last:mb-0">
              <h3 className="text-muted-foreground mb-2 text-[11px] font-medium uppercase tracking-[0.06em]">
                {section}
              </h3>
              <ul className="space-y-1.5">
                {rows.map((row) => (
                  <li
                    key={`${section}-${row.keys.join('+')}-${row.description}`}
                    className="flex items-center justify-between gap-4 text-[13.5px]"
                  >
                    <span className="flex items-center gap-1">
                      {row.keys.map((k, idx) => (
                        <React.Fragment key={`${k}-${idx}`}>
                          {idx > 0 && (
                            <span className="text-muted-foreground text-[11px]">
                              {row.chord ? '+' : 'then'}
                            </span>
                          )}
                          <kbd className={KBD}>{k}</kbd>
                        </React.Fragment>
                      ))}
                    </span>
                    <span className="text-muted-foreground flex-1 text-right text-[13px]">
                      {row.description}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// Exposed for tests + the topbar trigger button. We dispatch a synthetic `?`
// keydown so we don't have to plumb a context through the layout — the
// provider's own listener picks it up and opens the overlay. This mirrors the
// trick the topbar already uses to open the command palette.
export function openKeyboardShortcutsOverlay() {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
}

// Test-only exports — left non-underscored to keep grep simple. Importing
// these from production code is fine but unintended.
export const __TEST__ = {
  NAV_SHORTCUTS,
  SHORTCUT_ROWS,
  PREFIX_RESET_MS,
};
