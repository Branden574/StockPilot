import { inventoryDefaultLifecycle, rentalItemsPredicate } from '@stockpilot/core';
import { useFocusEffect, useRouter } from 'expo-router';
import { Boxes, PackageOpen, Plus, TriangleAlert } from 'lucide-react-native';
import * as React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { CutShortNote } from '@/components/cut-short-note';
import { Card } from '@/components/ui/card';
import { DataListScreen } from '@/components/data-list-screen';
import { Pill } from '@/components/ui/pill';
import { IconChip } from '@/components/ui/row';
import { Thumb } from '@/components/ui/thumb';
import { Body, Mono } from '@/components/ui/text';
import { glassSegLabel, glassSegment, glassSegTrack } from '@/components/ui/glass/primitive-styles';
import { useGlass } from '@/components/ui/glass/use-glass';
import { showWriteCta } from '@/lib/cta-gating';
import { signListThumbnails } from '@/lib/image-cache';
import { CUT_SHORT_LISTS, firstRows } from '@/lib/list-cut-short';
import {
  RENTAL_ITEMS_LIMIT,
  loadRentalItemsView,
  rentalItemsViewEyebrow,
  type RentalItemRow,
  type RentalItemSource,
} from '@/lib/rental-items';
import {
  RENTAL_LIST_NO_WORKSPACE_TITLE,
  RENTAL_LIST_REMINDER_COLUMNS,
  loadRentalReminderContext,
  rentalDayLabel,
  rentalListReminderMark,
  rentalListStaleCopy,
  rentalReadErrorMessage,
  rentalStatusPill,
  settleRentalCheckouts,
  type RentalCheckoutsView,
  type RentalReminderContext,
} from '@/lib/rental-view';
import { useEffectivePermissions } from '@/lib/use-effective-permissions';
import { useOrg } from '@/lib/use-org';
import { retryWorkspace } from '@/lib/use-workspace';
import { supabase } from '@/lib/supabase';
import { FONT, TYPE_CEILING, capTo } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';

interface RentalRow {
  id: string;
  status: string;
  borrower_name: string;
  borrower_user_id: string | null;
  borrower_email: string | null;
  overdue_reminder_sent_at: string | null;
  checked_out_at: string;
  expected_return_at: string;
  returned_at: string | null;
  notes: string | null;
  warehouse: { name: string | null } | null;
}

/**
 * Rentals screen. Lives in src/screens (not inline in a route file) so
 * TWO thin routes can render the same component: the drawer destination
 * app/(drawer)/rentals.tsx and the optional bottom tab
 * app/(drawer)/(tabs)/rentals-tab.tsx (Settings → Customize tab bar). The
 * tab-bar content inset comes from DataListScreen, which reads
 * BottomTabBarHeightContext and pads only when rendered inside the tabs
 * navigator — the drawer rendering is unchanged. Extracted verbatim.
 *
 * TWO VIEWS, like web's Rentals tabs: Checkouts (the `rentals` table) and
 * Items (the rental inventory, see lib/rental-items.ts). Items is fetched the
 * first time it is opened, not on every visit to the screen.
 */
type RentalsView = 'checkouts' | 'items';

interface RentalItemsState {
  /** The org it was fetched for: a switch of organization makes it stale. */
  orgId: string;
  rows: RentalItemRow[];
  total: number | null;
  images: Map<string, string>;
  failed: boolean;
}

export default function RentalsScreen() {
  const { c } = useTheme();
  const router = useRouter();
  // New-rental is a WRITE — hidden for rentals:read-only viewers (cosmetic;
  // the server enforces). Loading fallback shows, matching other screens.
  const perms = useEffectivePermissions();
  const canCreate = showWriteCta(perms, 'rentals:create');
  const { orgId, loading: workspaceLoading } = useOrg();
  // The checkouts, the reminder context read with them and the clock they were
  // read at, TAGGED with the organization they were read for (see `shown`).
  // A failed first read is "Could not load rentals.", never "No rentals yet."
  // (settleRentalCheckouts).
  const [checkouts, setCheckouts] = React.useState<RentalCheckoutsView<RentalRow> | null>(null);
  const [refreshing, setRefreshing] = React.useState(false);
  const [view, setView] = React.useState<RentalsView>('checkouts');
  const [items, setItems] = React.useState<RentalItemsState | null>(null);
  // Only the latest read lands. The list reloads on focus, on pull and on a
  // switch of organization, and a slower, older read (another organization's
  // after a switch) used to land last and show its checkouts under the new
  // organization (review 2026-09-26), like the detail screen's seqRef.
  const loadSeqRef = React.useRef(0);

  const load = React.useCallback(async () => {
    if (!orgId) return;
    const seq = ++loadSeqRef.current;
    // Snapshot the clock with the data, not during render (compiler purity
    // rule): overdue badges refresh exactly when the list does - on focus and
    // pull-to-refresh - instead of whenever an unrelated re-render happens.
    const readAt = Date.now();
    // The reminder context rides along; it never fails the list (an
    // unreadable switch leaves only the marks that do not depend on it).
    const [{ data, error, status }, context] = await Promise.all([
      supabase
        .from('rentals')
        .select(
          `id, status, borrower_name, borrower_email, ${RENTAL_LIST_REMINDER_COLUMNS},
           checked_out_at, expected_return_at, returned_at, notes,
           warehouse:warehouses!warehouse_id (name)`,
        )
        .eq('organization_id', orgId)
        .order('checked_out_at', { ascending: false })
        .limit(CUT_SHORT_LISTS.rentals.limit + 1),
      loadRentalReminderContext(supabase, orgId),
    ]);
    if (seq !== loadSeqRef.current) return;
    // A refused read used to render "No rentals yet.", a claim about the
    // org's checkouts made from an error. A failed RELOAD keeps the rows this
    // organization already shows, with a banner (settleRentalCheckouts):
    // offline, coming back from a rental used to replace them with "Could not
    // load rentals.".
    if (error) {
      console.warn('rentals list', error);
      const reason = rentalReadErrorMessage(error, status);
      setCheckouts((prev) => settleRentalCheckouts(prev, orgId, { ok: false, reason, context, readAt }));
      return;
    }
    const shownRows = firstRows(data, CUT_SHORT_LISTS.rentals);
    const rows: RentalRow[] = shownRows.rows.map((row) => {
      const r = row as Record<string, unknown>;
      const wh = r.warehouse as { name: string | null } | { name: string | null }[] | null;
      return {
        id: r.id as string,
        status: r.status as string,
        borrower_name: r.borrower_name as string,
        borrower_user_id: (r.borrower_user_id as string | null) ?? null,
        borrower_email: (r.borrower_email as string | null) ?? null,
        overdue_reminder_sent_at: (r.overdue_reminder_sent_at as string | null) ?? null,
        checked_out_at: r.checked_out_at as string,
        expected_return_at: r.expected_return_at as string,
        returned_at: (r.returned_at as string | null) ?? null,
        notes: (r.notes as string | null) ?? null,
        warehouse: Array.isArray(wh) ? wh[0] ?? null : wh,
      };
    });
    setCheckouts((prev) => settleRentalCheckouts(prev, orgId, { ok: true, rows, context, readAt, cut: shownRows.cut }));
  }, [orgId]);

  // The rental inventory. Same rule as web's Rentals -> Items: the shared
  // rental predicate, the default lifecycle (active, not awaiting a first
  // receipt), every warehouse, most recently updated first. Errors are BOUND:
  // an unreadable list must say so, never pose as "no rental items".
  const loadItems = React.useCallback(async () => {
    if (!orgId) return;
    const { data, error, count } = await supabase
      .from('inventory_items')
      .select('id, name, sku, quantity_on_hand', { count: 'exact' })
      .eq('organization_id', orgId)
      .eq('is_rental', rentalItemsPredicate.isRental)
      .eq('status', inventoryDefaultLifecycle.status)
      .eq('awaiting_first_receipt', inventoryDefaultLifecycle.awaitingFirstReceipt)
      .is('deleted_at', null)
      .order('updated_at', { ascending: false })
      .order('id', { ascending: true })
      .limit(RENTAL_ITEMS_LIMIT);
    if (error) {
      setItems({ orgId, rows: [], total: null, images: new Map(), failed: true });
      return;
    }
    const sources = (data ?? []) as RentalItemSource[];
    // Out on rental = open reservations; the photo is the primary one. Both
    // batched (200 ids is right at the local URL limit for one `.in()`).
    // Reservations feed Available and OVER-LENT, so a failure fails the view
    // (it used to be ignored, and Available silently equalled On hand); a
    // failed photo read leaves glyphs. See loadRentalItemsView.
    const view = await loadRentalItemsView(supabase, orgId, sources);
    if (view.failed) {
      console.warn('rental items reservations', view.message);
      // failed: true, so the eyebrow quotes no count for a list that did not
      // load (never "0 ITEMS" or "SHOWING 0 OF N"; rentalItemsViewEyebrow).
      setItems({ orgId, rows: [], total: null, images: new Map(), failed: true });
      return;
    }
    // The stored ~200px thumbnail where there is one, never the master (see
    // signListThumbnails and the Items tab).
    let signed = new Map<string, string>();
    try {
      signed = view.photoByItem.size
        ? await signListThumbnails(Array.from(view.photoByItem.values()))
        : signed;
    } catch {
      // A glyph instead of a photo; the row itself is still true.
    }
    const images = new Map<string, string>();
    for (const [itemId, photo] of view.photoByItem) {
      const url = signed.get(photo.storage_path);
      if (url) images.set(itemId, url);
    }
    setItems({
      orgId,
      rows: view.rows,
      total: count ?? null,
      images,
      failed: false,
    });
  }, [orgId]);

  // Reload on FOCUS, not just mount, like the PO imports list: coming back
  // from New rental after a checkout (router.back()) showed the list from
  // before it, "0 OUT" and "No rentals yet.", until a pull to refresh
  // (simulator walk 2026-09-25). Coming back from a rental refreshes it too.
  useFocusEffect(
    React.useCallback(() => {
      void load();
    }, [load]),
  );

  // Rows fetched for another organization are not this one's rental items.
  const current = items && items.orgId === orgId ? items : null;
  // Nor its checkouts: until this organization's read lands, the list loads.
  const shown = checkouts && checkouts.orgId === orgId ? checkouts : null;
  // No workspace could be loaded (offline at launch): say so, and let a pull
  // load it again, never a spinner with nothing to do (review 2026-09-26).
  const noWorkspace = !orgId && !workspaceLoading;

  // First open of the Items view fetches it; after that pull-to-refresh does.
  React.useEffect(() => {
    if (view !== 'items' || current !== null) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-open: every set in loadItems is post-await; the effect synchronizes with the server
    void loadItems();
  }, [view, current, loadItems]);

  async function refresh() {
    setRefreshing(true);
    try {
      await (noWorkspace ? retryWorkspace() : view === 'items' ? loadItems() : load());
    } finally {
      setRefreshing(false);
    }
  }

  const viewSwitch = <ViewSwitch view={view} onChange={setView} />;

  if (view === 'items') {
    return (
      <DataListScreen<RentalItemRow>
        eyebrow={rentalItemsViewEyebrow(current)}
        title="Rental"
        italic="items."
        header={viewSwitch}
        emptyTitle="No rental items yet."
        emptyBody="Rental items are the canopies, supplies and equipment staff check out. Add them on the web under Rentals."
        emptyIcon={Boxes}
        // A read that failed, or no workspace, is said in its own words
        // (DataListScreen's failed panel, redesign defect D25), never "No
        // rental items yet.".
        failed={
          noWorkspace || current?.failed
            ? {
                title: noWorkspace
                  ? RENTAL_LIST_NO_WORKSPACE_TITLE
                  : 'Could not load rental items.',
                body: 'Check your connection and pull down to try again.',
              }
            : null
        }
        data={current?.rows ?? []}
        loading={current === null && !noWorkspace}
        refreshing={refreshing}
        onRefresh={refresh}
        keyExtractor={(r) => r.id}
        renderItem={(r) => (
          <RentalItemCard
            item={r}
            imageUrl={current?.images.get(r.id) ?? null}
            onPress={() => router.push(`/item/${r.id}`)}
          />
        )}
      />
    );
  }

  const rows = shown?.rows ?? [];
  const checkoutsFailed = shown?.failed ?? false;
  const now = shown?.readAt ?? 0;
  const reminderContext: RentalReminderContext = shown?.context ?? { remindersOn: null, timeZone: null };
  const out = rows.filter((r) => r.status === 'out').length;
  const overdue = rows.filter(
    (r) => r.status === 'out' && new Date(r.expected_return_at) < new Date(),
  ).length;

  return (
    <DataListScreen
      eyebrow={
        checkoutsFailed || !shown
          ? 'RENTALS · CHECKOUTS'
          : `RENTALS · ${out} OUT${overdue > 0 ? ` · ${overdue} OVERDUE` : ''}`
      }
      title="Rental"
      italic="checkouts."
      header={
        shown?.staleReason ? (
          <View style={{ gap: 12 }}>
            {viewSwitch}
            {shown.cut ? <CutShortNote line={CUT_SHORT_LISTS.rentals.line} /> : null}
            {/* The rows below are from before a reload that failed: said on
                the warning wash, with the warning glyph beside the words. */}
            <View style={[styles.stale, { backgroundColor: c.warnWash }]}>
              <TriangleAlert
                size={16}
                color={c.warnText}
                strokeWidth={1.75}
                style={{ marginTop: 2 }}
              />
              <Body size={13.5} color={c.warnText} accessibilityRole="alert" style={{ flex: 1 }}>
                {rentalListStaleCopy(shown.staleReason)}
              </Body>
            </View>
          </View>
        ) : shown?.cut ? (
          <View style={{ gap: 12 }}>
            {viewSwitch}
            <CutShortNote line={CUT_SHORT_LISTS.rentals.line} />
          </View>
        ) : (
          viewSwitch
        )
      }
      emptyTitle="No rentals yet."
      emptyBody="Check out reusable assets (canopies, supplies, equipment) on the web. Track returns and overdue items here."
      emptyIcon={PackageOpen}
      // A read that failed, or no workspace, is said in its own words
      // (DataListScreen's failed panel, redesign defect D25), never "No
      // rentals yet.". A failed RELOAD keeps its rows under the banner above.
      failed={
        noWorkspace || checkoutsFailed
          ? {
              title: noWorkspace ? RENTAL_LIST_NO_WORKSPACE_TITLE : 'Could not load rentals.',
              body: 'Check your connection and pull down to try again.',
            }
          : null
      }
      data={rows}
      loading={shown === null && !noWorkspace}
      refreshing={refreshing}
      onRefresh={refresh}
      trailing={
        canCreate ? (
          // marginRight -3: the chip's 44pt frame is 3pt wider each side, so
          // the chip stays at the bar's right padding.
          <View style={{ marginRight: -3 }}>
            <IconChip icon={Plus} onPress={() => router.push('/rentals/new')} accessibilityLabel="New rental" minTap />
          </View>
        ) : undefined
      }
      keyExtractor={(r) => r.id}
      renderItem={(r) => (
        <RentalCard
          rental={r}
          now={now}
          timeZone={reminderContext.timeZone}
          reminderMark={rentalListReminderMark(r, reminderContext, now)}
          onPress={() => router.push(`/rentals/${r.id}`)}
        />
      )}
    />
  );
}

/**
 * One checkout. A tap opens the rental on the phone (app/rentals/[id].tsx);
 * it used to open the web page in a browser. An overdue row carries its
 * reminder mark ("Reminder sent Sep 26", "No email on file", ...), decided by
 * the daily sweep's own rule (lib/rental-view.ts, @stockpilot/core). Its dates
 * are in the organization's zone, like that mark and the detail screen
 * (rentalDayLabel); they used to be in the device's.
 */
function RentalCard({
  rental,
  now,
  timeZone,
  reminderMark,
  onPress,
}: {
  rental: RentalRow;
  now: number;
  timeZone: string | null;
  reminderMark: string | null;
  onPress: () => void;
}) {
  const { c } = useTheme();
  const status = rentalStatusPill(rental, now);
  const pill = <Pill status={status.status}>{status.label}</Pill>;

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityHint="Opens the rental"
      style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
    >
      <Card padding={14}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            {rental.warehouse?.name ? (
              <Mono size={10.5} tracking={0.18} upper color={c.ink3}>
                — {rental.warehouse.name}
              </Mono>
            ) : null}
            <Body size={15} color={c.ink} style={{ marginTop: 6, fontFamily: FONT.display }}>
              {rental.borrower_name}
            </Body>
            <Mono size={11.5} tracking={0.04} color={c.ink3} style={{ marginTop: 4 }}>
              out {rentalDayLabel(rental.checked_out_at, timeZone)}
              {' · due '}
              {rentalDayLabel(rental.expected_return_at, timeZone)}
            </Mono>
            {reminderMark ? (
              <Body size={12} muted style={{ marginTop: 4 }}>
                {reminderMark}
              </Body>
            ) : null}
          </View>
          {pill}
        </View>
      </Card>
    </Pressable>
  );
}

function RentalItemCard({
  item,
  imageUrl,
  onPress,
}: {
  item: RentalItemRow;
  imageUrl: string | null;
  onPress: () => void;
}) {
  const { c } = useTheme();
  const pill = item.overReserved ? (
    <Pill status="crit">OVER-LENT</Pill>
  ) : item.onHand <= 0 ? (
    <Pill status="crit">NONE</Pill>
  ) : item.available <= 0 ? (
    <Pill status="warn">ALL OUT</Pill>
  ) : (
    <Pill status="ok">{`${item.available} FREE`}</Pill>
  );
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
    >
      <Card padding={14}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Thumb size={48} icon={Boxes} imageUrl={imageUrl} recyclingKey={item.id} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Body size={15} color={c.ink} style={{ fontFamily: FONT.display }}>
              {item.name}
            </Body>
            <Mono
              size={11.5}
              tracking={0.04}
              color={c.ink3}
              numberOfLines={1}
              style={{ marginTop: 4 }}
            >
              {item.sku ?? 'No SKU'}
              {' · '}
              {item.onHand} on hand
              {item.reserved > 0 ? ` · ${item.reserved} out` : ''}
            </Mono>
          </View>
          {pill}
        </View>
      </Card>
    </Pressable>
  );
}

/** The view switch's labels are control chrome (the shared Button's ceiling);
 *  each segment grows with its label (minHeight, never height). */
const SEGMENT_CAP = capTo(13, TYPE_CEILING.control);

/**
 * Checkouts / Items, web's Rentals tabs, as the reference's segmented switch:
 * a recessed track (sunk) with the chosen view on the card colour, its words
 * in ink and semibold, ringed in muted ink3 (3:1 or more against the track in
 * both modes; the reference's hairline ring is 1.4:1, so the choice never
 * rests on a faint fill or a colour alone). Each segment is a button that
 * says whether it is the one shown (the shared chips' semantics, kept) and a
 * 44pt target.
 */
function ViewSwitch({ view, onChange }: { view: RentalsView; onChange: (v: RentalsView) => void }) {
  const { c } = useTheme();
  // Liquid Glass: the iOS segmented control (.ios-seg), the chosen segment
  // keeping Classic's ink-3 ring so the choice never rests on a faint fill.
  const lg = useGlass();
  const segment = (value: RentalsView, label: string) => {
    const active = view === value;
    return (
      <Pressable
        onPress={() => onChange(value)}
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        style={({ pressed }) => [
          styles.segment,
          {
            borderColor: active ? c.ink3 : 'transparent',
            backgroundColor: active ? c.card : 'transparent',
            opacity: pressed ? 0.7 : 1,
          },
          lg && glassSegment(lg, active),
        ]}
      >
        <Body
          size={lg ? 14 : 13}
          // Liquid Glass: every segment's words in ink (.ios-seg > button).
          color={lg ? c.ink : active ? c.ink : c.ink3}
          maxFontSizeMultiplier={SEGMENT_CAP}
          style={[styles.segmentLabel, active && styles.segmentLabelOn, lg && glassSegLabel(lg)]}
        >
          {label}
        </Body>
      </Pressable>
    );
  };
  return (
    <View style={[styles.track, { backgroundColor: c.sunk }, lg && glassSegTrack(lg)]}>
      {segment('checkouts', 'Checkouts')}
      {segment('items', 'Items')}
    </View>
  );
}

const styles = StyleSheet.create({
  // The segmented track: padding 3, radius 10 (DESIGN-SPEC 6.5, the phone's
  // action segments), the two segments sharing its width.
  track: {
    flexDirection: 'row',
    gap: 4,
    padding: 3,
    borderRadius: 10,
  },
  segment: {
    flex: 1,
    minHeight: 44,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentLabel: {
    fontFamily: FONT.display,
    textAlign: 'center',
  },
  segmentLabelOn: { fontFamily: FONT.displaySemi },
  stale: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    padding: 12,
    borderRadius: 10,
  },
});
