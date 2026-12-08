'use client';

import { Check, Copy, ExternalLink, Loader2, RefreshCw, Search, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';

import { FilterBar } from '@/components/patterns/filter-bar';
import { StatePanel } from '@/components/patterns/state-panel';
import { SettingsPanel } from '@/components/settings/settings-nav';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { DestructiveConfirm } from '@/components/ui/destructive-confirm';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Pagination } from '@/components/ui/pagination';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { isControlFlow } from '@/lib/control-flow';
import { requestFailedMessage } from '@/lib/request-failure';
import { Textarea } from '@/components/ui/textarea';
import {
  addPublicLinkEntriesAction,
  deletePublicLinkAction,
  getPublicLinkEffectiveCountAction,
  removePublicLinkEntriesAction,
  rotatePublicLinkTokenAction,
  searchPublicLinkCandidatesAction,
  setPublicLinkEntryMaxQtyAction,
  updatePublicLinkAction,
} from '@/server/actions/public-links';
import type {
  EffectiveCatalogCount,
  PublicLinkCandidateRow,
  PublicLinkRow,
} from '@/server/services/public-links';

const PAGE_SIZE = 25;

interface NamedRow {
  id: string;
  name: string;
}

// ── datetime-local <-> ISO helpers ──────────────────────────────────────────

function isoToLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}`;
}

function localInputToIso(value: string): string | null {
  if (!value.trim()) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function VisibilityBadge({
  visibility,
}: {
  visibility: PublicLinkCandidateRow['public_visibility'];
}) {
  if (visibility === 'public') {
    return (
      <Badge variant="success" dot>
        Public
      </Badge>
    );
  }
  if (visibility === 'hidden') {
    return (
      <Badge
        variant="destructive"
        dot
        title="Hidden items never appear publicly — even with an entry on this link."
      >
        Hidden
      </Badge>
    );
  }
  return (
    <Badge variant="outline" dot>
      Internal only
    </Badge>
  );
}

/**
 * Per-link editor for /dashboard/settings/public-requests/[linkId]:
 * link settings form, the searchable catalog editor with checkbox
 * multi-select + confirmed bulk add/remove, per-entry qty caps, and the
 * read-only "what the public sees" count sourced from the eligibility RPC.
 * All mutations go through the public-links server actions (never raw
 * supabase from here).
 */
export function PublicLinkEditor({
  appUrl,
  link,
  categories,
  warehouses,
  initialEffective,
  initialRows,
  initialTotal,
}: {
  appUrl: string;
  link: PublicLinkRow;
  categories: NamedRow[];
  warehouses: NamedRow[];
  initialEffective: EffectiveCatalogCount;
  initialRows: PublicLinkCandidateRow[];
  initialTotal: number;
}) {
  const router = useRouter();
  const base = appUrl.replace(/\/$/, '');

  const categoryNameById = React.useMemo(
    () => new Map(categories.map((c) => [c.id, c.name])),
    [categories],
  );
  const warehouseNameById = React.useMemo(
    () => new Map(warehouses.map((w) => [w.id, w.name])),
    [warehouses],
  );

  // ── Link header (URL / status / rotate / delete) ──────────────────────────
  // Mig 0330: the token is hashed at rest, so the URL of an EXISTING link
  // is not re-displayable. `freshToken` holds a plaintext token minted by
  // Regenerate THIS session — the only state a URL can ever be shown from,
  // and it is gone on reload (show-once).
  const [freshToken, setFreshToken] = React.useState<string | null>(null);
  const [copied, setCopied] = React.useState(false);
  const [headerError, setHeaderError] = React.useState<string | null>(null);
  const [rotateOpen, setRotateOpen] = React.useState(false);
  const [rotating, setRotating] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const publicUrl = freshToken ? `${base}/r/${freshToken}` : null;

  async function copyUrl() {
    if (!publicUrl) return;
    try {
      await navigator.clipboard.writeText(publicUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setHeaderError("Couldn't copy the link. Copy it manually from the field above.");
    }
  }

  async function performRotate() {
    setRotating(true);
    setHeaderError(null);
    let res: Awaited<ReturnType<typeof rotatePublicLinkTokenAction>>;
    try {
      res = await rotatePublicLinkTokenAction({ id: link.id });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. If the URL was regenerated, the new one was
      // never shown to anyone, so regenerating again only replaces it
      // (rotateToken, server/services/public-links.ts). The confirm stays
      // open for the retry.
      setHeaderError(requestFailedMessage(e, 'regenerate the URL'));
      return;
    } finally {
      setRotating(false);
    }
    if (!res.ok) {
      setHeaderError(res.error.message);
      return;
    }
    setFreshToken(res.data.token);
    setCopied(false);
    setRotateOpen(false);
    router.refresh();
  }

  async function performDelete() {
    setDeleting(true);
    setHeaderError(null);
    let res: Awaited<ReturnType<typeof deletePublicLinkAction>>;
    try {
      res = await deletePublicLinkAction({ id: link.id });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. A link that was deleted cannot be deleted a
      // second time: the server answers that it is gone.
      setHeaderError(requestFailedMessage(e, 'delete the link'));
      return;
    } finally {
      setDeleting(false);
    }
    if (!res.ok) {
      setHeaderError(res.error.message);
      return;
    }
    router.push('/dashboard/settings/public-requests');
  }

  // ── Settings form ──────────────────────────────────────────────────────────
  const [name, setName] = React.useState(link.name);
  const [purpose, setPurpose] = React.useState(link.purpose ?? '');
  const [instructions, setInstructions] = React.useState(link.instructions ?? '');
  const [active, setActive] = React.useState(link.active);
  const [expiresAt, setExpiresAt] = React.useState(isoToLocalInput(link.expires_at));
  const [availableFrom, setAvailableFrom] = React.useState(isoToLocalInput(link.available_from));
  const [availableUntil, setAvailableUntil] = React.useState(isoToLocalInput(link.available_until));
  const [availabilityDisplay, setAvailabilityDisplay] = React.useState<'exact' | 'bucket' | 'none'>(
    link.availability_display,
  );
  const [booksEnabled, setBooksEnabled] = React.useState(link.books_enabled);
  const [itemsEnabled, setItemsEnabled] = React.useState(link.items_enabled);
  const [includePublicPool, setIncludePublicPool] = React.useState(link.include_public_pool);
  const [defaultMaxQty, setDefaultMaxQty] = React.useState(
    link.default_max_qty != null ? String(link.default_max_qty) : '',
  );
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const [savedAt, setSavedAt] = React.useState<number | null>(null);

  async function saveSettings() {
    setSaveError(null);
    setSavedAt(null);
    if (!name.trim()) {
      setSaveError('The link needs a name.');
      return;
    }
    const qtyTrimmed = defaultMaxQty.trim();
    const qty = qtyTrimmed === '' ? null : Number(qtyTrimmed);
    if (qty !== null && (!Number.isInteger(qty) || qty <= 0)) {
      setSaveError('Default max quantity must be a positive whole number (or blank for no limit).');
      return;
    }
    setSaving(true);
    let res: Awaited<ReturnType<typeof updatePublicLinkAction>>;
    try {
      res = await updatePublicLinkAction({
        id: link.id,
        name: name.trim(),
        purpose: purpose.trim() ? purpose.trim() : null,
        instructions: instructions.trim() ? instructions.trim() : null,
        active,
        expiresAt: localInputToIso(expiresAt),
        availableFrom: localInputToIso(availableFrom),
        availableUntil: localInputToIso(availableUntil),
        availabilityDisplay,
        booksEnabled,
        itemsEnabled,
        includePublicPool,
        defaultMaxQty: qty,
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. The settings are set to what is on screen, so
      // saving them again changes nothing more.
      setSaveError(requestFailedMessage(e, 'save the settings'));
      return;
    } finally {
      setSaving(false);
    }
    if (!res.ok) {
      setSaveError(res.error.message);
      return;
    }
    setSavedAt(Date.now());
    router.refresh();
    void refreshEffective();
  }

  // ── Effective ("what the public sees") count ──────────────────────────────
  const [effective, setEffective] = React.useState<EffectiveCatalogCount>(initialEffective);
  const [effectiveLoading, setEffectiveLoading] = React.useState(false);
  const [effectiveError, setEffectiveError] = React.useState<string | null>(null);

  const refreshEffective = React.useCallback(async () => {
    setEffectiveLoading(true);
    setEffectiveError(null);
    let res: Awaited<ReturnType<typeof getPublicLinkEffectiveCountAction>>;
    try {
      res = await getPublicLinkEffectiveCountAction({ linkId: link.id });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // A read: asking again changes nothing.
      setEffectiveError(requestFailedMessage(e, 'load the item count'));
      return;
    } finally {
      setEffectiveLoading(false);
    }
    if (!res.ok) {
      setEffectiveError(res.error.message);
      return;
    }
    setEffective(res.data);
  }, [link.id]);

  // ── Catalog editor state ──────────────────────────────────────────────────
  const [rows, setRows] = React.useState<PublicLinkCandidateRow[]>(initialRows);
  const [total, setTotal] = React.useState(initialTotal);
  const [page, setPage] = React.useState(1);
  const [listLoading, setListLoading] = React.useState(false);
  const [listError, setListError] = React.useState<string | null>(null);

  const [searchInput, setSearchInput] = React.useState('');
  const [search, setSearch] = React.useState('');
  const [categoryFilter, setCategoryFilter] = React.useState('all');
  const [typeFilter, setTypeFilter] = React.useState<'all' | 'book' | 'item'>('all');
  const [warehouseFilter, setWarehouseFilter] = React.useState('all');
  const [membershipFilter, setMembershipFilter] = React.useState<'all' | 'on'>('all');
  const [sortKey, setSortKey] = React.useState<
    'name-asc' | 'name-desc' | 'sku-asc' | 'created-desc'
  >('name-asc');

  const [selected, setSelected] = React.useState<Set<string>>(new Set());

  // Debounce the free-text search.
  React.useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadRows = React.useCallback(async () => {
    setListLoading(true);
    setListError(null);
    const [sort, sortDir] =
      sortKey === 'name-desc'
        ? (['name', 'desc'] as const)
        : sortKey === 'sku-asc'
          ? (['sku', 'asc'] as const)
          : sortKey === 'created-desc'
            ? (['created', 'desc'] as const)
            : (['name', 'asc'] as const);
    let res: Awaited<ReturnType<typeof searchPublicLinkCandidatesAction>>;
    try {
      res = await searchPublicLinkCandidatesAction({
        linkId: link.id,
        search: search || undefined,
        categoryId: categoryFilter === 'all' ? undefined : categoryFilter,
        itemType: typeFilter === 'all' ? undefined : typeFilter,
        warehouseId: warehouseFilter === 'all' ? undefined : warehouseFilter,
        onLinkOnly: membershipFilter === 'on' ? true : undefined,
        page,
        pageSize: PAGE_SIZE,
        sort,
        sortDir,
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // A read: asking again changes nothing.
      setListError(requestFailedMessage(e, 'load the items'));
      return;
    } finally {
      setListLoading(false);
    }
    if (!res.ok) {
      setListError(res.error.message);
      return;
    }
    setRows(res.data.rows);
    setTotal(res.data.total);
  }, [
    link.id,
    search,
    categoryFilter,
    typeFilter,
    warehouseFilter,
    membershipFilter,
    page,
    sortKey,
  ]);

  // Refetch on any filter/page/sort change. The first render uses the
  // server-provided page, so skip the initial run.
  const firstLoad = React.useRef(true);
  React.useEffect(() => {
    if (firstLoad.current) {
      firstLoad.current = false;
      return;
    }
    void loadRows();
  }, [loadRows]);

  function resetToFirstPage() {
    setPage(1);
  }

  const pageAllSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));

  function togglePageSelection() {
    setSelected((cur) => {
      const next = new Set(cur);
      if (pageAllSelected) {
        for (const r of rows) next.delete(r.id);
      } else {
        for (const r of rows) next.add(r.id);
      }
      return next;
    });
  }

  function toggleRow(id: string) {
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  // ── Bulk add / remove with confirmation summary ───────────────────────────
  const [addOpen, setAddOpen] = React.useState(false);
  const [removeOpen, setRemoveOpen] = React.useState(false);
  const [bulkPending, setBulkPending] = React.useState(false);
  const [bulkError, setBulkError] = React.useState<string | null>(null);
  const [addMaxQty, setAddMaxQty] = React.useState('');

  async function afterBulkChange() {
    setSelected(new Set());
    await Promise.all([loadRows(), refreshEffective()]);
    router.refresh();
  }

  async function confirmBulkAdd() {
    const qtyTrimmed = addMaxQty.trim();
    const qty = qtyTrimmed === '' ? null : Number(qtyTrimmed);
    if (qty !== null && (!Number.isInteger(qty) || qty <= 0)) {
      setBulkError('Max quantity must be a positive whole number (or blank for the link default).');
      return;
    }
    setBulkPending(true);
    setBulkError(null);
    let res: Awaited<ReturnType<typeof addPublicLinkEntriesAction>>;
    try {
      res = await addPublicLinkEntriesAction({
        linkId: link.id,
        itemIds: [...selected],
        maxQtyPerRequest: qty,
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. An item already on the link is not added a
      // second time (addEntries upserts on link and item,
      // server/services/public-links.ts), so adding again is safe. The
      // dialog and the selection stay.
      setBulkError(requestFailedMessage(e, 'add the items'));
      return;
    } finally {
      setBulkPending(false);
    }
    if (!res.ok) {
      setBulkError(res.error.message);
      return;
    }
    setAddOpen(false);
    setAddMaxQty('');
    await afterBulkChange();
  }

  async function confirmBulkRemove() {
    setBulkPending(true);
    setBulkError(null);
    let res: Awaited<ReturnType<typeof removePublicLinkEntriesAction>>;
    try {
      res = await removePublicLinkEntriesAction({
        linkId: link.id,
        itemIds: [...selected],
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. Removing an item that is already off the link
      // changes nothing, so removing again is safe. The dialog and the
      // selection stay.
      setBulkError(requestFailedMessage(e, 'remove the items'));
      return;
    } finally {
      setBulkPending(false);
    }
    if (!res.ok) {
      setBulkError(res.error.message);
      return;
    }
    // Up to 1000 items are removed 100 at a time, stopping at the first
    // failed batch; the ones before it are gone (audited, and the public
    // catalog revalidated). Say how many were left, refresh the rows so the
    // removals show, and keep the dialog and the selection so "Remove" again
    // finishes the rest.
    if (res.data.failed > 0) {
      const { removed, failed } = res.data;
      setBulkError(
        `Removed ${removed} item${removed === 1 ? '' : 's'}. ${failed} item${
          failed === 1 ? ' was' : 's were'
        } not removed because of an error. Run it again to finish.`,
      );
      await Promise.all([loadRows(), refreshEffective()]);
      router.refresh();
      return;
    }
    setRemoveOpen(false);
    await afterBulkChange();
  }

  // ── Per-entry max qty edit ────────────────────────────────────────────────
  const [capDrafts, setCapDrafts] = React.useState<Record<string, string>>({});
  const [capPendingId, setCapPendingId] = React.useState<string | null>(null);
  const [capError, setCapError] = React.useState<string | null>(null);

  async function commitCap(row: PublicLinkCandidateRow) {
    const draft = capDrafts[row.id];
    if (draft === undefined) return;
    const trimmed = draft.trim();
    const next = trimmed === '' ? null : Number(trimmed);
    if (next !== null && (!Number.isInteger(next) || next <= 0)) {
      setCapError(
        'Quantity limit must be a positive whole number (or blank for the link default).',
      );
      return;
    }
    if (next === row.max_qty_per_request) {
      setCapDrafts((d) => {
        const { [row.id]: _gone, ...rest } = d;
        return rest;
      });
      return;
    }
    setCapPendingId(row.id);
    setCapError(null);
    let res: Awaited<ReturnType<typeof setPublicLinkEntryMaxQtyAction>>;
    try {
      res = await setPublicLinkEntryMaxQtyAction({
        linkId: link.id,
        itemId: row.id,
        maxQtyPerRequest: next,
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. The limit is set to the number typed, so saving
      // it again changes nothing more. The typed number stays in the box.
      setCapError(requestFailedMessage(e, 'save the quantity limit'));
      return;
    } finally {
      setCapPendingId(null);
    }
    if (!res.ok) {
      setCapError(res.error.message);
      return;
    }
    setRows((cur) => cur.map((r) => (r.id === row.id ? { ...r, max_qty_per_request: next } : r)));
    setCapDrafts((d) => {
      const { [row.id]: _gone, ...rest } = d;
      return rest;
    });
  }

  const selectedCount = selected.size;

  const pageSomeSelected = !pageAllSelected && rows.some((r) => selected.has(r.id));

  return (
    <div className="flex flex-col gap-4">
      {/* The URL and the live count side by side when the column has room
          for two 320 px cards; stacked otherwise (sub-nav, phones). */}
      <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr))]">
        {/* ── Link URL + status ───────────────────────────────────────────── */}
        <SettingsPanel
          title="Public URL"
          aside={
            <div className="flex flex-wrap items-center gap-2">
              {active ? (
                <Badge variant="success" dot>
                  Active
                </Badge>
              ) : (
                <Badge variant="outline" dot>
                  Disabled
                </Badge>
              )}
            </div>
          }
          bodyClassName="space-y-3"
        >
          {publicUrl ? (
            <>
              <p className="text-[12.5px] font-medium">
                New URL generated — copy it now. For security it is shown only this once;
                regenerating replaces it.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  value={publicUrl}
                  readOnly
                  aria-label="Public URL"
                  className="min-w-0 flex-1 basis-56 font-mono text-[12.5px]"
                />
                <Button type="button" variant="outline" onClick={copyUrl}>
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? 'Copied' : 'Copy'}
                </Button>
                <Button asChild type="button" variant="outline">
                  <a href={publicUrl} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="h-3.5 w-3.5" />
                    Preview
                  </a>
                </Button>
              </div>
            </>
          ) : (
            <p className="text-muted-foreground text-[12.5px]">
              For security the URL of this link is not stored and cannot be shown again. Use
              “Regenerate URL” to mint a new one — it is shown once for copying, and the old URL
              stops working immediately.
            </p>
          )}
          {/* 8 px apart: the 28 px buttons' 44 px touch areas (coarse
              pointers) must not overlap. */}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setRotateOpen(true)}>
              <RefreshCw className="h-3.5 w-3.5" />
              Regenerate URL
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="text-destructive"
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete link
            </Button>
          </div>
          {headerError ? (
            <p role="alert" className="text-destructive text-[12.5px]">
              {headerError}
            </p>
          ) : null}
        </SettingsPanel>

        {/* ── What the public sees ────────────────────────────────────────── */}
        <SettingsPanel
          title="What the public sees"
          description={
            <>
              Live count from the same eligibility check the public page and submit API use:
              explicit entries plus the public pool, minus hidden or archived items, disabled types,
              closed warehouses, and the link&apos;s own window.
            </>
          }
          aside={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void refreshEffective()}
              disabled={effectiveLoading}
            >
              {effectiveLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Refresh
            </Button>
          }
        >
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="font-display text-[24px] font-medium tabular-nums leading-9 tracking-[-0.02em]">
              {effective.total}
            </span>
            <span className="text-muted-foreground text-[13px]">
              item{effective.total === 1 ? '' : 's'} visible right now
              {link.entry_count !== effective.total
                ? ` (${link.entry_count} explicit entr${link.entry_count === 1 ? 'y' : 'ies'} on this link)`
                : ''}
            </span>
          </div>
          {effective.byWarehouse.length > 1 ? (
            <ul className="divide-border mt-2 divide-y border-t text-[12.5px]">
              {effective.byWarehouse.map((w) => (
                <li key={w.warehouseId} className="flex justify-between gap-3 py-1.5">
                  <span className="text-muted-foreground">
                    {warehouseNameById.get(w.warehouseId) ?? 'Warehouse'}:
                  </span>{' '}
                  <span className="font-mono tabular-nums">{w.count}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {effective.total === 0 ? (
            <p className="text-muted-foreground mt-2 text-[12.5px]">
              Nothing is publicly visible. Check that the link is active and in its date window, at
              least one warehouse is public-orderable, the right item types are enabled, and the
              catalog below has entries.
            </p>
          ) : null}
          {effectiveError ? (
            <p role="alert" className="text-destructive mt-2 text-[12.5px]">
              {effectiveError}
            </p>
          ) : null}
        </SettingsPanel>
      </div>

      {/* ── Link settings ─────────────────────────────────────────────────── */}
      <SettingsPanel
        title="Link settings"
        description="Name and purpose are internal; instructions are shown to public requesters at the top of the page."
        bodyClassName="space-y-4"
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="link-name">Name</Label>
            <Input
              id="link-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={160}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="link-purpose">Purpose (internal)</Label>
            <Input
              id="link-purpose"
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
              maxLength={500}
              placeholder="e.g. Teacher requests for the fall term"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="link-instructions">Instructions for requesters</Label>
          <Textarea
            id="link-instructions"
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            rows={3}
            maxLength={4000}
            placeholder="Shown on the public page. Explain who may order and how fulfillment works."
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="link-expires">Expires</Label>
            <Input
              id="link-expires"
              type="datetime-local"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
            />
            <p className="text-muted-foreground text-[12px]">Blank = never expires.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="link-from">Available from</Label>
            <Input
              id="link-from"
              type="datetime-local"
              value={availableFrom}
              onChange={(e) => setAvailableFrom(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="link-until">Available until</Label>
            <Input
              id="link-until"
              type="datetime-local"
              value={availableUntil}
              onChange={(e) => setAvailableUntil(e.target.value)}
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>Stock shown to the public</Label>
            <Select
              value={availabilityDisplay}
              onValueChange={(v) => setAvailabilityDisplay(v as 'exact' | 'bucket' | 'none')}
            >
              <SelectTrigger aria-label="Stock shown to the public">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="exact">Exact counts</SelectItem>
                <SelectItem value="bucket">Buckets (in stock / low / out)</SelectItem>
                <SelectItem value="none">No stock signal</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="link-default-qty">Default max quantity per request</Label>
            <Input
              id="link-default-qty"
              type="number"
              min={1}
              inputMode="numeric"
              value={defaultMaxQty}
              onChange={(e) => setDefaultMaxQty(e.target.value)}
              placeholder="No limit"
            />
            <p className="text-muted-foreground text-[12px]">
              Per line. Individual catalog entries can override it below.
            </p>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <SettingCheckbox
            checked={active}
            onCheckedChange={setActive}
            title="Link is active"
            hint="Turning this off hides the page and blocks submissions immediately."
          />
          <SettingCheckbox
            checked={includePublicPool}
            onCheckedChange={setIncludePublicPool}
            title="Include the public pool"
            hint="Also show every item marked “Public” (in public categories) without adding it here explicitly."
          />
          <SettingCheckbox
            checked={booksEnabled}
            onCheckedChange={setBooksEnabled}
            title="Books"
            hint="Allow book requests on this link."
          />
          <SettingCheckbox
            checked={itemsEnabled}
            onCheckedChange={setItemsEnabled}
            title="Items"
            hint="Allow non-book item requests on this link."
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" onClick={() => void saveSettings()} disabled={saving}>
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save settings
          </Button>
          {saveError ? (
            <p role="alert" className="text-destructive text-[12.5px]">
              {saveError}
            </p>
          ) : savedAt ? (
            <p className="text-muted-foreground text-[12.5px]">Saved.</p>
          ) : null}
        </div>
      </SettingsPanel>

      {/* ── Catalog editor ────────────────────────────────────────────────── */}
      {/* The table's scroll region takes the card title as its name (while it
          loads, or when no item matches, the disabled select-all is its only
          control, so it can be a Tab stop), and the card itself goes unnamed,
          so the page lists Catalog once. */}
      <SettingsPanel
        headingId="public-link-catalog-heading"
        landmark={false}
        title="Catalog"
        description="Pick exactly which items and books this link exposes. Select rows, then add or remove them in bulk — nothing changes until you confirm."
        flush
      >
        <FilterBar className="px-[18px] py-3">
          <div className="relative min-w-52 flex-1">
            <Search className="text-muted-foreground pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2" />
            <Input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search name or SKU…"
              className="pl-8"
              aria-label="Search items by name or SKU"
            />
          </div>
          <Select
            value={categoryFilter}
            onValueChange={(v) => {
              setCategoryFilter(v);
              resetToFirstPage();
            }}
          >
            <SelectTrigger className="w-44" aria-label="Filter by category">
              <SelectValue placeholder="Category" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All categories</SelectItem>
              <SelectItem value="none">Uncategorized</SelectItem>
              {categories.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={typeFilter}
            onValueChange={(v) => {
              setTypeFilter(v as 'all' | 'book' | 'item');
              resetToFirstPage();
            }}
          >
            <SelectTrigger className="w-32" aria-label="Filter by type">
              <SelectValue placeholder="Type" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All types</SelectItem>
              <SelectItem value="book">Books</SelectItem>
              <SelectItem value="item">Items</SelectItem>
            </SelectContent>
          </Select>
          <Select
            value={warehouseFilter}
            onValueChange={(v) => {
              setWarehouseFilter(v);
              resetToFirstPage();
            }}
          >
            <SelectTrigger className="w-44" aria-label="Filter by warehouse">
              <SelectValue placeholder="Warehouse" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All warehouses</SelectItem>
              {warehouses.map((w) => (
                <SelectItem key={w.id} value={w.id}>
                  {w.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={membershipFilter}
            onValueChange={(v) => {
              setMembershipFilter(v as 'all' | 'on');
              resetToFirstPage();
            }}
          >
            <SelectTrigger className="w-40" aria-label="Filter by link membership">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All items</SelectItem>
              <SelectItem value="on">On this link</SelectItem>
            </SelectContent>
          </Select>
          <Select
            value={sortKey}
            onValueChange={(v) => {
              setSortKey(v as typeof sortKey);
              resetToFirstPage();
            }}
          >
            <SelectTrigger className="w-40" aria-label="Sort by">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="name-asc">Name A→Z</SelectItem>
              <SelectItem value="name-desc">Name Z→A</SelectItem>
              <SelectItem value="sku-asc">SKU</SelectItem>
              <SelectItem value="created-desc">Newest first</SelectItem>
            </SelectContent>
          </Select>
        </FilterBar>

        {/* The selection bar (DESIGN-SPEC 6.21's bulk bar): it stays in view
            while the table scrolls, so the count is always visible. The
            selection itself is one set of ids that survives page and filter
            changes; only a finished bulk change or Clear selection empties it. */}
        {selectedCount > 0 ? (
          <div className="bg-card sticky top-0 z-10 px-[18px] pb-3">
            <div className="bg-card flex min-h-9 flex-wrap items-center gap-2 rounded-lg border px-3 py-1">
              <span className="text-foreground mr-1 font-mono text-[12.5px] tabular-nums">
                {selectedCount} selected
              </span>
              <Button type="button" size="sm" onClick={() => setAddOpen(true)}>
                Add to link
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setRemoveOpen(true)}>
                Remove from link
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="text-muted-foreground ml-auto"
                onClick={() => setSelected(new Set())}
              >
                Clear selection
              </Button>
            </div>
          </div>
        ) : null}

        {listError ? (
          <p role="alert" className="text-destructive px-[18px] pb-2 text-[12.5px]">
            {listError}
          </p>
        ) : null}
        {capError ? (
          <p role="alert" className="text-destructive px-[18px] pb-2 text-[12.5px]">
            {capError}
          </p>
        ) : null}

        <Table scrollLabelledBy="public-link-catalog-heading" className="min-w-[860px] border-t">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-10">
                <Checkbox
                  label="Select all items on this page"
                  checked={pageAllSelected}
                  indeterminate={pageSomeSelected}
                  disabled={rows.length === 0}
                  onCheckedChange={() => togglePageSelection()}
                />
              </TableHead>
              <TableHead>Item</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Category</TableHead>
              <TableHead>Warehouse</TableHead>
              <TableHead>Visibility</TableHead>
              <TableHead>On this link</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {listLoading && rows.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell
                  colSpan={7}
                  className="text-muted-foreground py-8 text-center text-[13px]"
                >
                  <Loader2 className="mr-2 inline h-4 w-4 animate-spin" />
                  Loading items…
                </TableCell>
              </TableRow>
            ) : rows.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={7} className="p-0">
                  <StatePanel
                    kind="no-match"
                    surface="plain"
                    headingLevel={null}
                    icon={null}
                    title="No items match these filters."
                  />
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row) => {
                const isSelected = selected.has(row.id);
                return (
                  <TableRow
                    key={row.id}
                    data-state={isSelected ? 'selected' : undefined}
                    className={listLoading ? 'opacity-60' : undefined}
                  >
                    <TableCell>
                      <Checkbox
                        label={`Select ${row.name}`}
                        checked={isSelected}
                        onCheckedChange={() => toggleRow(row.id)}
                      />
                    </TableCell>
                    <TableCell>
                      <p className="font-medium">{row.name}</p>
                      <p className="text-muted-foreground text-[12px]">
                        <span className="font-mono text-[11.5px]">{row.sku ?? 'No SKU'}</span>
                        {row.status !== 'active' ? ' · not active (never public)' : ''}
                      </p>
                    </TableCell>
                    <TableCell className="text-[12.5px] capitalize">
                      {row.item_type ?? 'product'}
                    </TableCell>
                    <TableCell className="text-muted-foreground text-[12.5px]">
                      {row.category_id
                        ? (categoryNameById.get(row.category_id) ?? '—')
                        : 'Uncategorized'}
                    </TableCell>
                    <TableCell className="text-muted-foreground text-[12.5px]">
                      {row.warehouse_id ? (warehouseNameById.get(row.warehouse_id) ?? '—') : '—'}
                    </TableCell>
                    <TableCell>
                      <VisibilityBadge visibility={row.public_visibility} />
                    </TableCell>
                    <TableCell>
                      {row.on_link ? (
                        <div className="flex items-center gap-2">
                          <Badge variant="success" dot>
                            On link
                          </Badge>
                          <Input
                            type="number"
                            min={1}
                            inputMode="numeric"
                            aria-label={`Max quantity per request for ${row.name}`}
                            className="h-7 w-24 text-[12.5px]"
                            placeholder={
                              link.default_max_qty != null
                                ? `Default (${link.default_max_qty})`
                                : 'No limit'
                            }
                            value={
                              capDrafts[row.id] ??
                              (row.max_qty_per_request != null
                                ? String(row.max_qty_per_request)
                                : '')
                            }
                            disabled={capPendingId === row.id}
                            onChange={(e) =>
                              setCapDrafts((d) => ({ ...d, [row.id]: e.target.value }))
                            }
                            onBlur={() => void commitCap(row)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void commitCap(row);
                              }
                            }}
                          />
                          {capPendingId === row.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : null}
                        </div>
                      ) : (
                        <span className="text-muted-foreground text-[12.5px]">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>

        <div className="border-border border-t px-[18px] py-2.5">
          <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} />
        </div>
      </SettingsPanel>

      {/* ── Bulk add confirmation ─────────────────────────────────────────── */}
      <Dialog
        open={addOpen}
        onOpenChange={(open) => {
          setAddOpen(open);
          if (!open) setBulkError(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader data-glass="dialog-header">
            <DialogTitle>Add items to this link?</DialogTitle>
            <DialogDescription>
              You are about to make {selectedCount} item
              {selectedCount === 1 ? '' : 's'} available on “{link.name}”. Anyone with the link can
              request them while it is active. Items marked Hidden stay hidden even with an entry.
            </DialogDescription>
          </DialogHeader>
          <div data-glass="dialog-body" className="space-y-2">
            <Label htmlFor="bulk-max-qty">Max quantity per request (optional)</Label>
            <Input
              id="bulk-max-qty"
              type="number"
              min={1}
              inputMode="numeric"
              value={addMaxQty}
              onChange={(e) => setAddMaxQty(e.target.value)}
              placeholder={
                link.default_max_qty != null
                  ? `Link default (${link.default_max_qty})`
                  : 'Link default (no limit)'
              }
            />
            {bulkError ? (
              <p role="alert" className="text-destructive text-xs">
                {bulkError}
              </p>
            ) : null}
          </div>
          <DialogFooter data-glass="dialog-footer">
            <Button
              type="button"
              variant="outline"
              onClick={() => setAddOpen(false)}
              disabled={bulkPending}
            >
              Cancel
            </Button>
            <Button type="button" onClick={() => void confirmBulkAdd()} disabled={bulkPending}>
              {bulkPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Add {selectedCount} item{selectedCount === 1 ? '' : 's'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Bulk remove confirmation ──────────────────────────────────────── */}
      <Dialog
        open={removeOpen}
        onOpenChange={(open) => {
          setRemoveOpen(open);
          if (!open) setBulkError(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader data-glass="dialog-header">
            <DialogTitle>Remove items from this link?</DialogTitle>
            <DialogDescription>
              You are about to remove {selectedCount} item
              {selectedCount === 1 ? '' : 's'} from “{link.name}”. Public visitors will no longer
              see or be able to request them here (unless they remain visible through the public
              pool).
            </DialogDescription>
          </DialogHeader>
          {bulkError ? (
            <p role="alert" className="text-destructive text-xs">
              {bulkError}
            </p>
          ) : null}
          <DialogFooter data-glass="dialog-footer">
            <Button
              type="button"
              variant="outline"
              onClick={() => setRemoveOpen(false)}
              disabled={bulkPending}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => void confirmBulkRemove()}
              disabled={bulkPending}
            >
              {bulkPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Remove {selectedCount} item{selectedCount === 1 ? '' : 's'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DestructiveConfirm
        open={rotateOpen}
        onOpenChange={setRotateOpen}
        title="Regenerate this link's URL?"
        description="The current public URL stops working immediately — anyone using the old link (bookmarks, emails, printed flyers) will see a 404. The catalog and settings are kept; only the URL changes."
        confirmLabel="Regenerate URL"
        pending={rotating}
        onConfirm={performRotate}
      />

      <DestructiveConfirm
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Delete “${link.name}”?`}
        description="The public page stops working immediately and this link's catalog configuration is permanently removed. Past orders submitted through it are kept."
        confirmLabel="Delete link"
        pending={deleting}
        onConfirm={performDelete}
      />
    </div>
  );
}

/**
 * A link setting's checkbox: the shared box with its title and the hint
 * under it, all one control (the whole block toggles), as the native label
 * that wrapped both did.
 */
function SettingCheckbox({
  checked,
  onCheckedChange,
  title,
  hint,
}: {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  title: string;
  hint: string;
}) {
  return (
    <Checkbox
      checked={checked}
      onCheckedChange={onCheckedChange}
      className="flex w-full items-start gap-2.5"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[13.5px]">{title}</span>
        <span className="text-muted-foreground block text-[12.5px]">{hint}</span>
      </span>
    </Checkbox>
  );
}
