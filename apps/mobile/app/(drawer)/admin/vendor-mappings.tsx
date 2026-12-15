import { Layers } from 'lucide-react-native';
import * as React from 'react';
import { useWindowDimensions, View } from 'react-native';

import { ItemsLoadingLine } from '@/components/items-loading-line';
import { Card } from '@/components/ui/card';
import { DataListScreen } from '@/components/data-list-screen';
import { GLASS_BARE_CARD, GlassJoinedRow } from '@/components/ui/glass/screens/admin';
import { useGlass } from '@/components/ui/glass/use-glass';
import { Pill } from '@/components/ui/pill';
import { Body, Mono } from '@/components/ui/text';
import { ADMIN_NOT_AVAILABLE, ADMIN_RESTRICTED_TITLE } from '@/lib/admin-gate-view';
import { createSequenceGuard } from '@/lib/debounced-list-load';
import { shouldStackRow } from '@/lib/dynamic-type-layout';
import { useOrg } from '@/lib/use-org';
import { useAdminGate } from '@/lib/use-screen-access';
import { supabase } from '@/lib/supabase';
import { FONT } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';

interface MappingRow {
  id: string;
  vendor_item_number: string | null;
  vendor_product_number: string | null;
  vendor_description: string | null;
  vendor_uom: string | null;
  pack_qty: number | null;
  conversion_factor: number | null;
  match_source: string;
  confidence_score: number | null;
  vendor: { name: string | null } | null;
  item: { name: string | null; sku: string | null } | null;
}

/** Rows shown. The read asks for one more, so a cut list is known by that row. */
const ROW_LIMIT = 200;

/** No rows yet (one array, so an empty list keeps one identity). */
const NO_ROWS: MappingRow[] = [];

/**
 * Admin · Vendor mappings (latest 200 by approval), read only. A read that
 * fails is said as a failure, never "No mappings yet." (D25): with no rows
 * its words stand in for the list, with rows from an earlier read they stay
 * under "Could not refresh", and the eyebrow quotes no count it did not read.
 */
export default function VendorMappingsAdmin() {
  // Liquid Glass (inferred: the iOS grouped list): the rows as one grouped
  // surface of iOS rows; every row, state and message Classic has stays.
  const lg = useGlass();
  const { orgId } = useOrg();
  // Opens for the member the side menu offers it to (organization:update,
  // the permission the web's Admin pages check), never by role
  // (use-screen-access.ts useAdminGate).
  const gate = useAdminGate('/admin/vendor-mappings');
  const allowed = gate.view.kind === 'open';
  const waiting = gate.view.kind === 'wait';
  // The rows on screen and the workspace they were read for: a failed read
  // keeps them only when they are this workspace's (never the last
  // workspace's rows under "Could not refresh" after a switch).
  const [list, setList] = React.useState<{ orgId: string; rows: MappingRow[] } | null>(null);
  // Only rows read for the workspace on screen: after a switch, never the
  // previous workspace's while this one's read is out.
  const rows = list !== null && list.orgId === orgId ? list.rows : NO_ROWS;
  // Only the newest read changes the list: an older one that lands last
  // (the previous workspace's, or a slow refresh) is dropped.
  const guard = React.useRef(createSequenceGuard());
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  // The organization whose last good read was cut at ROW_LIMIT (null: none was).
  const [cutFor, setCutFor] = React.useState<string | null>(null);
  // The last read failed (set by every read that completes).
  const [failed, setFailed] = React.useState(false);

  const load = React.useCallback(async () => {
    const token = guard.current.next();
    if (!orgId || !allowed) {
      setLoading(false);
      return;
    }
    const forOrg = orgId;
    let read;
    try {
      read = await supabase
        .from('vendor_item_mappings')
        .select(
          `id, vendor_item_number, vendor_product_number, vendor_description,
         vendor_uom, pack_qty, conversion_factor, match_source, confidence_score,
         vendor:suppliers!vendor_id (name),
         item:inventory_items!item_id (name, sku)`,
        )
        .eq('organization_id', orgId)
        .order('approved_at', { ascending: false })
        .limit(ROW_LIMIT + 1);
    } catch {
      read = null;
    }
    if (!guard.current.isCurrent(token)) return;
    if (!read || read.error) {
      setList((prev) => (prev !== null && prev.orgId === forOrg ? prev : null));
      setFailed(true);
      setLoading(false);
      return;
    }
    const { data: readRows } = read;
    const cut = (readRows ?? []).length > ROW_LIMIT;
    const data = (readRows ?? []).slice(0, ROW_LIMIT);
    setFailed(false);
    setCutFor(cut ? forOrg : null);
    setList({
      orgId: forOrg,
      rows: (data ?? []).map((row) => {
        const r = row as Record<string, unknown>;
        const v = r.vendor as { name: string | null } | { name: string | null }[] | null;
        const i = r.item as { name: string | null; sku: string | null } | { name: string | null; sku: string | null }[] | null;
        return {
          id: r.id as string,
          vendor_item_number: (r.vendor_item_number as string | null) ?? null,
          vendor_product_number: (r.vendor_product_number as string | null) ?? null,
          vendor_description: (r.vendor_description as string | null) ?? null,
          vendor_uom: (r.vendor_uom as string | null) ?? null,
          pack_qty: r.pack_qty != null ? Number(r.pack_qty) : null,
          conversion_factor: r.conversion_factor != null ? Number(r.conversion_factor) : null,
          match_source: r.match_source as string,
          confidence_score: r.confidence_score != null ? Number(r.confidence_score) : null,
          vendor: Array.isArray(v) ? v[0] ?? null : v,
          item: Array.isArray(i) ? i[0] ?? null : i,
        };
      }),
    });
    setLoading(false);
  }, [orgId, allowed]);

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount: every set is post-await except the pre-await guard that resolves loading for the unauthorized; the effect synchronizes with the server
    if (!waiting) void load();
  }, [load, waiting]);

  async function refresh() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }

  const cut = orgId !== null && !(failed && rows.length === 0) && cutFor === orgId;

  if (gate.view.kind === 'restricted') {
    return (
      <DataListScreen
        eyebrow={lg ? 'Admin · Vendor mappings' : 'ADMIN · VENDOR MAPPINGS'}
        title="Vendor"
        italic="mappings."
        emptyIcon={Layers}
        emptyTitle={ADMIN_RESTRICTED_TITLE}
        emptyBody={ADMIN_NOT_AVAILABLE['/admin/vendor-mappings']}
        centerStateHeadings
        data={[]}
        loading={false}
        keyExtractor={() => ''}
        renderItem={() => <View />}
      />
    );
  }

  // Not synced yet for this member, or the saved access could not be read:
  // said under the screen's own title; a pull syncs or reads it again.
  if (gate.view.kind === 'message') {
    return (
      <DataListScreen
        eyebrow={lg ? 'Admin · Vendor mappings' : 'ADMIN · VENDOR MAPPINGS'}
        title="Vendor"
        italic="mappings."
        emptyIcon={Layers}
        emptyTitle=""
        emptyBody=""
        failed={{ title: gate.view.title, body: gate.view.body }}
        centerStateHeadings
        data={[]}
        loading={false}
        refreshing={gate.retrying}
        onRefresh={gate.retry}
        keyExtractor={() => ''}
        renderItem={() => <View />}
      />
    );
  }

  return (
    <DataListScreen
      eyebrow={
        lg
          ? failed && rows.length === 0
            ? 'Admin · Vendor mappings'
            : `Admin · ${rows.length} ${rows.length === 1 ? 'mapping' : 'mappings'}`
          : failed && rows.length === 0
            ? 'ADMIN · VENDOR MAPPINGS'
            : `ADMIN · ${rows.length} MAPPINGS`
      }
      title="Vendor"
      italic="mappings."
      emptyTitle="No mappings yet."
      emptyBody="Vendor item numbers learn the mapping to your internal items the first time a PO is imported. Manual mappings can be added on the web."
      emptyIcon={Layers}
      failed={
        failed
          ? {
              title: 'Could not load mappings.',
              body: 'Check your connection and pull down to try again.',
              reloadNote: 'Could not refresh. Showing the last list.',
            }
          : null
      }
      header={
        cut ? (
          <Body size={12.5} muted>
            Showing the first 200 vendor mappings.
          </Body>
        ) : null
      }
      data={rows}
      loading={loading || waiting}
      loadingNote={waiting ? <ItemsLoadingLine /> : undefined}
      refreshing={refreshing}
      onRefresh={refresh}
      keyExtractor={(m) => m.id}
      renderItem={
        lg
          ? (m, i) => (
              <GlassJoinedRow lg={lg} index={i} count={rows.length}>
                <MappingCard mapping={m} />
              </GlassJoinedRow>
            )
          : (m) => <MappingCard mapping={m} />
      }
    />
  );
}

function MappingCard({ mapping }: { mapping: MappingRow }) {
  const { c } = useTheme();
  const lg = useGlass();
  // N112: at the AX text sizes the match chip beside the column left it little width and
  // the arrow's target SKU ran past the edge; past the shared switch the chip sits under
  // the lines, and the code, arrow and SKU wrap.
  const stacked = shouldStackRow(useWindowDimensions().fontScale);
  const matchPill = (
    <Pill status={mapping.match_source === 'manual' ? 'ok' : 'default'}>
      {mapping.match_source.toUpperCase()}
    </Pill>
  );
  return (
    <Card padding={14} style={lg ? GLASS_BARE_CARD : undefined}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Mono size={9.5} tracking={0.18} upper color={c.ink3}>
            — {mapping.vendor?.name ?? 'Unknown vendor'}
          </Mono>
          <View style={[{ flexDirection: 'row', alignItems: 'baseline', gap: 8, marginTop: 6 }, stacked && { flexWrap: 'wrap' }]}>
            <Mono size={14} tracking={0.01} color={c.ink}>
              {mapping.vendor_item_number ?? mapping.vendor_product_number ?? '?'}
            </Mono>
            <Body size={12} color={c.ink4}>
              →
            </Body>
            <Mono size={12} tracking={0.01} color={c.ink3}>
              {mapping.item?.sku ?? '—'}
            </Mono>
          </View>
          <Body size={13} color={c.ink2} style={{ marginTop: 4, fontFamily: FONT.displayRegular }} numberOfLines={2}>
            {mapping.item?.name ?? mapping.vendor_description ?? 'Unmapped'}
          </Body>
          {mapping.vendor_uom || mapping.pack_qty ? (
            <Mono size={10.5} tracking={0.04} color={c.ink3} style={{ marginTop: 4 }}>
              {[mapping.vendor_uom, mapping.pack_qty ? `pack ${mapping.pack_qty}` : null]
                .filter(Boolean)
                .join(' · ')}
              {mapping.conversion_factor ? ` · ×${mapping.conversion_factor}` : ''}
            </Mono>
          ) : null}
          {stacked ? <View style={{ alignSelf: 'flex-start', marginTop: 8 }}>{matchPill}</View> : null}
        </View>
        {!stacked ? matchPill : null}
      </View>
    </Card>
  );
}
