'use client';

import { ArrowDown, ArrowUp, Eye, EyeOff, Trash2 } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';

import { NAV_ICONS } from '@/components/dashboard/icons';
import { SettingsPanel } from '@/components/settings/settings-nav';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DestructiveConfirm } from '@/components/ui/destructive-confirm';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { isControlFlow } from '@/lib/control-flow';
import { requestFailedMessage } from '@/lib/request-failure';
import { SERVER_UNREACHABLE_COPY } from '@/lib/request-failure-copy';
import { cn } from '@/lib/utils';
import { setNavOverridesAction } from '@/server/actions/nav-settings';

import {
  isSafeNavHref,
  orderNavSectionItems,
  SECTION_ORDER,
  type NavOverrides,
  type NavSectionKey,
} from '@stockpilot/core';

// ---------------------------------------------------------------------------
// Types passed from the server page.
// ---------------------------------------------------------------------------

interface BaseItem {
  href: string;
  label: string;
  iconName: string;
  /**
   * The registry module behind the item. It tells the order rule which old
   * section a link sat in before the 2026-10-19 regroup, so an order saved
   * then opens here as the sidebar draws it.
   */
  moduleId: string;
}

interface BaseSection {
  section: NavSectionKey;
  items: BaseItem[];
}

interface NavCustomizerProps {
  /** The resolved base nav (admin role + enabled modules), grouped by section. */
  baseSections: BaseSection[];
  /** Currently-saved overrides (v1) or null. */
  initialOverrides: NavOverrides | null;
}

const SECTION_LABELS: Record<NavSectionKey, string> = {
  overview: 'Overview',
  inventory: 'Inventory',
  fulfillment: 'Fulfillment',
  purchasing: 'Purchasing',
  insights: 'Insights',
  workspace: 'Workspace',
  tools: 'Tools',
  admin: 'Admin',
};

/**
 * Every section, in the sidebar's order: core's own list, so a section added
 * there is offered for custom links and saved here without a change. (Saving
 * walks this list; a section missing from it would drop its order, hides and
 * renames on the next save.)
 */
const SECTION_OPTIONS: readonly NavSectionKey[] = SECTION_ORDER;

const ICON_NAMES = Object.keys(NAV_ICONS).sort();

/** The native select in the input's look (32 px; 44 px and 16 px text on phones). */
const NATIVE_SELECT =
  'border-line-strong bg-card focus-visible:ring-ring focus-visible:ring-offset-background h-8 w-full rounded-md border px-2.5 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 max-sm:h-11 max-sm:text-base';
const LABEL_MAX = 60;
const MAX_CUSTOM_LINKS = 50;

// ---------------------------------------------------------------------------
// Local editor state. We keep an ordered, per-section view that mirrors what
// `applyNavOverrides` will produce, then serialize it back into a NavOverrides
// payload on save.
// ---------------------------------------------------------------------------

interface EditableItem {
  href: string;
  /** Resolved default label from the registry. */
  defaultLabel: string;
  /** Current (possibly renamed) label. */
  label: string;
  iconName: string;
  moduleId: string;
  hidden: boolean;
}

type SectionState = Record<NavSectionKey, EditableItem[]>;

interface CustomLink {
  id: string;
  label: string;
  href: string;
  section: NavSectionKey;
  iconName: string;
}

function buildInitialState(
  baseSections: BaseSection[],
  overrides: NavOverrides | null,
): SectionState {
  const hidden = new Set(overrides?.hidden ?? []);
  const labels = overrides?.labels ?? {};

  const state = {} as SectionState;
  for (const sec of SECTION_OPTIONS) state[sec] = [];

  for (const base of baseSections) {
    const items: EditableItem[] = base.items.map((it) => {
      const override = labels[it.href];
      return {
        href: it.href,
        defaultLabel: it.label,
        label: typeof override === 'string' ? override : it.label,
        iconName: it.iconName,
        moduleId: it.moduleId,
        hidden: hidden.has(it.href),
      };
    });

    // The sidebar's own order rule (applyNavOverrides step (c)): the hrefs in
    // order[section] first, in that order, the rest after; a section the
    // 2026-10-19 regroup created follows the old lists it came from until a
    // save here writes its own. So the editor opens on the order members see,
    // and saving without moving anything keeps it.
    state[base.section] = orderNavSectionItems(base.section, items, overrides?.order);
  }

  return state;
}

export function NavCustomizer({ baseSections, initialOverrides }: NavCustomizerProps) {
  const [sections, setSections] = React.useState<SectionState>(() =>
    buildInitialState(baseSections, initialOverrides),
  );
  const [custom, setCustom] = React.useState<CustomLink[]>(() =>
    (initialOverrides?.custom ?? []).map((c) => ({ ...c })),
  );
  const [saving, startTransition] = React.useTransition();
  // Reset to default asks first (B54); a refusal shows inside the question.
  const [resetOpen, setResetOpen] = React.useState(false);
  const [resetError, setResetError] = React.useState<string | null>(null);

  // New-custom-link form state.
  const [newLabel, setNewLabel] = React.useState('');
  const [newHref, setNewHref] = React.useState('');
  const [newSection, setNewSection] = React.useState<NavSectionKey>('tools');
  const [newIcon, setNewIcon] = React.useState<string>(ICON_NAMES[0] ?? 'Boxes');

  // The sections with base items or custom links (so we don't render empty
  // groups, and a custom link put in any section, Tools or a section whose
  // modules are off, can be seen and removed).
  const presentSections = SECTION_OPTIONS.filter(
    (s) => sections[s].length > 0 || custom.some((c) => c.section === s),
  );

  function toggleHidden(section: NavSectionKey, href: string) {
    setSections((prev) => ({
      ...prev,
      [section]: prev[section].map((it) => (it.href === href ? { ...it, hidden: !it.hidden } : it)),
    }));
  }

  function rename(section: NavSectionKey, href: string, label: string) {
    setSections((prev) => ({
      ...prev,
      [section]: prev[section].map((it) => (it.href === href ? { ...it, label } : it)),
    }));
  }

  function move(section: NavSectionKey, index: number, dir: -1 | 1) {
    setSections((prev) => {
      const arr = [...prev[section]];
      const target = index + dir;
      if (target < 0 || target >= arr.length) return prev;
      const a = arr[index];
      const b = arr[target];
      if (!a || !b) return prev;
      arr[index] = b;
      arr[target] = a;
      return { ...prev, [section]: arr };
    });
  }

  function removeCustom(id: string) {
    setCustom((prev) => prev.filter((c) => c.id !== id));
  }

  function addCustom() {
    const label = newLabel.trim();
    const href = newHref.trim();
    if (label.length === 0) {
      toast.error('Enter a label for the link.');
      return;
    }
    if (label.length > LABEL_MAX) {
      toast.error(`Label must be ${LABEL_MAX} characters or fewer.`);
      return;
    }
    if (!isSafeNavHref(href)) {
      toast.error('Enter a valid internal path (starts with /) or an http(s):// URL.');
      return;
    }
    if (custom.length >= MAX_CUSTOM_LINKS) {
      toast.error(`You can add at most ${MAX_CUSTOM_LINKS} custom links.`);
      return;
    }
    const id = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    setCustom((prev) => [...prev, { id, label, href, section: newSection, iconName: newIcon }]);
    setNewLabel('');
    setNewHref('');
  }

  /** Serialize the editor state into a NavOverrides payload (or null if empty). */
  function buildOverrides(): NavOverrides | null {
    const hidden: string[] = [];
    const labels: Record<string, string> = {};
    const order: Partial<Record<NavSectionKey, string[]>> = {};

    for (const sec of SECTION_OPTIONS) {
      const items = sections[sec];
      if (items.length === 0) continue;

      // Record renames + hidden flags.
      for (const it of items) {
        if (it.hidden) hidden.push(it.href);
        const renamed = it.label.trim();
        if (renamed.length > 0 && renamed !== it.defaultLabel) labels[it.href] = renamed;
      }

      // Record order only if it differs from the resolved (base) order. The base
      // order is the order in `baseSections`; compare against current href order.
      const base = baseSections.find((b) => b.section === sec);
      const baseHrefs = base ? base.items.map((i) => i.href) : [];
      const currentHrefs = items.map((i) => i.href);
      const changed =
        currentHrefs.length !== baseHrefs.length || currentHrefs.some((h, i) => h !== baseHrefs[i]);
      if (changed) order[sec] = currentHrefs;
    }

    const customLinks = custom.map((c, i) => ({
      id: c.id,
      label: c.label.trim(),
      href: c.href.trim(),
      section: c.section,
      iconName: c.iconName,
      sortOrder: i,
    }));

    const hasAny =
      hidden.length > 0 ||
      Object.keys(labels).length > 0 ||
      Object.keys(order).length > 0 ||
      customLinks.length > 0;
    if (!hasAny) return null;

    return {
      v: 1,
      ...(hidden.length > 0 ? { hidden } : {}),
      ...(Object.keys(labels).length > 0 ? { labels } : {}),
      ...(Object.keys(order).length > 0 ? { order } : {}),
      ...(customLinks.length > 0 ? { custom: customLinks } : {}),
    };
  }

  function save() {
    // An empty setting, never null: null is Reset to default, which also
    // clears the stored entries of links this editor does not list. The
    // listed hrefs tell the server which links this save answers for; it
    // keeps the stored entries of every other link (a module that is off).
    const overrides = buildOverrides() ?? { v: 1 };
    const listed = baseSections.flatMap((s) => s.items.map((it) => it.href));
    startTransition(async () => {
      let res: Awaited<ReturnType<typeof setNavOverridesAction>>;
      try {
        res = await setNavOverridesAction(overrides, listed);
      } catch (e) {
        // The redirect to sign-in is already under way: say nothing.
        if (isControlFlow(e)) return;
        // No answer came back. The server sets the listed links to what is on
        // screen and keeps the rest, so saving again changes nothing more.
        // The editor keeps the menu as arranged.
        toast.error(requestFailedMessage(e, 'save the navigation'));
        return;
      }
      if (res.ok) {
        toast.success('Navigation saved.');
      } else {
        toast.error(res.error.message);
      }
    });
  }

  function askReset() {
    setResetError(null);
    setResetOpen(true);
  }

  function reset() {
    setResetError(null);
    startTransition(async () => {
      try {
        const res = await setNavOverridesAction(null);
        if (res.ok) {
          setResetOpen(false);
          setSections(buildInitialState(baseSections, null));
          setCustom([]);
          toast.success('Navigation reset to default.');
        } else {
          // Shown inside the open dialog: a toast would sit behind it.
          setResetError(res.error.message);
        }
      } catch (e) {
        // A redirect (the session ended): the router is already navigating.
        if (isControlFlow(e)) return;
        // The action answers every refusal with a result: a rejection is no
        // answer, never words to show (B107).
        setResetError(SERVER_UNREACHABLE_COPY);
      }
    });
  }

  return (
    <div className="flex flex-col gap-4">
      {presentSections.map((sec) => {
        const items = sections[sec];
        const customInSection = custom.filter((c) => c.section === sec);
        return (
          <SettingsPanel key={sec} title={SECTION_LABELS[sec]} flush>
            <div className="divide-border divide-y">
              {items.map((it, idx) => {
                const Icon = NAV_ICONS[it.iconName];
                return (
                  <div
                    key={it.href}
                    className={cn(
                      'flex min-h-[52px] items-center gap-3 px-[18px] py-2.5',
                      it.hidden && 'opacity-50',
                    )}
                  >
                    {Icon && (
                      <Icon aria-hidden className="text-muted-foreground h-4 w-4 shrink-0" />
                    )}
                    <Input
                      value={it.label}
                      maxLength={LABEL_MAX}
                      onChange={(e) => rename(sec, it.href, e.target.value)}
                      aria-label={`Rename ${it.defaultLabel}`}
                      className="h-8 flex-1"
                      disabled={it.hidden}
                    />
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label={`Move ${it.defaultLabel} up`}
                        disabled={idx === 0}
                        onClick={() => move(sec, idx, -1)}
                      >
                        <ArrowUp className="h-4 w-4" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label={`Move ${it.defaultLabel} down`}
                        disabled={idx === items.length - 1}
                        onClick={() => move(sec, idx, 1)}
                      >
                        <ArrowDown className="h-4 w-4" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label={
                          it.hidden ? `Show ${it.defaultLabel}` : `Hide ${it.defaultLabel}`
                        }
                        aria-pressed={it.hidden}
                        onClick={() => toggleHidden(sec, it.href)}
                      >
                        {it.hidden ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </Button>
                    </div>
                  </div>
                );
              })}
              {customInSection.map((c) => {
                const Icon = NAV_ICONS[c.iconName];
                return (
                  <div
                    key={c.id}
                    className="bg-sunk flex min-h-[52px] items-center gap-3 px-[18px] py-2.5"
                  >
                    {Icon && (
                      <Icon aria-hidden className="text-muted-foreground h-4 w-4 shrink-0" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13.5px] font-medium">{c.label}</div>
                      <div className="text-muted-foreground truncate font-mono text-[12px]">
                        {c.href}
                      </div>
                    </div>
                    <Badge variant="outline" className="shrink-0">
                      Custom
                    </Badge>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 shrink-0"
                      aria-label={`Remove ${c.label}`}
                      onClick={() => removeCustom(c.id)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                );
              })}
            </div>
          </SettingsPanel>
        );
      })}

      {/* Add custom link */}
      <SettingsPanel
        title="Add custom link"
        description={
          <>
            Link to an internal page (path starting with <code>/</code>) or an external{' '}
            <code>https://</code> URL.
          </>
        }
        bodyClassName="space-y-4"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="nav-new-label">Label</Label>
            <Input
              id="nav-new-label"
              value={newLabel}
              maxLength={LABEL_MAX}
              onChange={(e) => setNewLabel(e.target.value)}
              placeholder="Help center"
              className="h-8"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="nav-new-href">URL</Label>
            <Input
              id="nav-new-href"
              value={newHref}
              onChange={(e) => setNewHref(e.target.value)}
              placeholder="/dashboard/reports or https://…"
              className="h-8"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="nav-new-section">Section</Label>
            <select
              id="nav-new-section"
              value={newSection}
              onChange={(e) => setNewSection(e.target.value as NavSectionKey)}
              className={NATIVE_SELECT}
            >
              {SECTION_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {SECTION_LABELS[s]}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="nav-new-icon">Icon</Label>
            <select
              id="nav-new-icon"
              value={newIcon}
              onChange={(e) => setNewIcon(e.target.value)}
              className={NATIVE_SELECT}
            >
              {ICON_NAMES.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={addCustom}>
          Add link
        </Button>
      </SettingsPanel>

      <div data-tour="nav-actions" className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={save} disabled={saving}>
          {saving ? 'Saving…' : 'Save changes'}
        </Button>
        <Button type="button" variant="outline" onClick={askReset} disabled={saving}>
          Reset to default
        </Button>
      </div>

      <DestructiveConfirm
        open={resetOpen}
        onOpenChange={setResetOpen}
        title="Reset navigation to default?"
        description="Your saved menu is replaced with the standard one."
        confirmLabel="Reset"
        cancelLabel="Keep my menu"
        pending={saving}
        error={resetError}
        onConfirm={reset}
      />
    </div>
  );
}
