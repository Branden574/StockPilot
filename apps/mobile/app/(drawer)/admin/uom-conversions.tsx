import { ArrowLeftRight } from 'lucide-react-native';
import * as React from 'react';
import { View } from 'react-native';

import { ItemsLoadingLine } from '@/components/items-loading-line';
import { Card } from '@/components/ui/card';
import { CutShortNote } from '@/components/cut-short-note';
import { DataListScreen } from '@/components/data-list-screen';
import { CUT_SHORT_LISTS, firstRows } from '@/lib/list-cut-short';
import { GLASS_BARE_CARD, GlassJoinedRow } from '@/components/ui/glass/screens/admin';
import { useGlass } from '@/components/ui/glass/use-glass';
import { Pill } from '@/components/ui/pill';
import { Body, Mono } from '@/components/ui/text';
import { ADMIN_NOT_AVAILABLE, ADMIN_RESTRICTED_TITLE } from '@/lib/admin-gate-view';
import { createSequenceGuard } from '@/lib/debounced-list-load';
import { useOrg } from '@/lib/use-org';
import { useAdminGate } from '@/lib/use-screen-access';
import { supabase } from '@/lib/supabase';
import { FONT } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';

interface ConversionRow {
  id: string;
  from_uom: string;
  to_uom: string;
  numerator: number;
  denominator: number;
  rounding_rule: string;
  item: { name: string | null; sku: string | null } | null;
}

/** No rows yet (one array, so an empty list keeps one identity). */
const NO_ROWS: ConversionRow[] = [];

/**
 * Admin · UoM conversions (latest 200), read only (defined on the web). A
 * read that fails is said as a failure, never "No conversions yet." (D25):
 * with no rows its words stand in for the list, with rows from an earlier
 * read they stay under "Could not refresh", and the eyebrow quotes no count
 * it did not read.
 */
export default function UoMConversionsAdmin() {
  // Liquid Glass (inferred: the iOS grouped list): the rows as one grouped
  // surface of iOS rows; every row, state and message Classic has stays.
  const lg = useGlass();
  const { orgId } = useOrg();
  // Opens for the member the side menu offers it to (organization:update,
  // the permission the web's Admin pages check), never by role
  // (use-screen-access.ts useAdminGate).
  const gate = useAdminGate('/admin/uom-conversions');
  const allowed = gate.view.kind === 'open';
  const waiting = gate.view.kind === 'wait';
  // The rows on screen and the workspace they were read for: a failed read
  // keeps them only when they are this workspace's (never the last
  // workspace's rows under "Could not refresh" after a switch).
  const [list, setList] = React.useState<{ orgId: string; rows: ConversionRow[]; cut: boolean } | null>(null);
  // Only rows read for the workspace on screen: after a switch, never the
  // previous workspace's while this one's read is out.
  const rows = list !== null && list.orgId === orgId ? list.rows : NO_ROWS;
  // The read held more than the screen shows: said under the title.
  const cut = list !== null && list.orgId === orgId && list.cut;
  // Only the newest read changes the list: an older one that lands last
  // (the previous workspace's, or a slow refresh) is dropped.
  const guard = React.useRef(createSequenceGuard());
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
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
        .from('uom_conversions')
        .select(
          `id, from_uom, to_uom, numerator, denominator, rounding_rule,
         item:inventory_items!item_id (name, sku)`,
        )
        .eq('organization_id', orgId)
        .order('created_at', { ascending: false })
        // One row more than shown, so a cut list is known (lib/list-cut-short.ts).
        .limit(CUT_SHORT_LISTS.unitsOfMeasure.limit + 1);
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
    const { rows: shown, cut: wasCut } = firstRows(read.data, CUT_SHORT_LISTS.unitsOfMeasure);
    setFailed(false);
    setList({
      orgId: forOrg,
      rows: shown.map((row) => {
        const r = row as Record<string, unknown>;
        const i = r.item as { name: string | null; sku: string | null } | { name: string | null; sku: string | null }[] | null;
        return {
          id: r.id as string,
          from_uom: r.from_uom as string,
          to_uom: r.to_uom as string,
          numerator: Number(r.numerator) || 1,
          denominator: Number(r.denominator) || 1,
          rounding_rule: r.rounding_rule as string,
          item: Array.isArray(i) ? i[0] ?? null : i,
        };
      }),
      cut: wasCut,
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

  if (gate.view.kind === 'restricted') {
    return (
      <DataListScreen
        eyebrow={lg ? 'Admin · UoM' : 'ADMIN · UOM'}
        title="UoM"
        italic="conversions."
        emptyIcon={ArrowLeftRight}
        emptyTitle={ADMIN_RESTRICTED_TITLE}
        emptyBody={ADMIN_NOT_AVAILABLE['/admin/uom-conversions']}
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
        eyebrow={lg ? 'Admin · UoM' : 'ADMIN · UOM'}
        title="UoM"
        italic="conversions."
        emptyIcon={ArrowLeftRight}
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
            ? 'Admin · UoM'
            : `Admin · ${rows.length} ${rows.length === 1 ? 'conversion' : 'conversions'}`
          : failed && rows.length === 0
            ? 'ADMIN · UOM'
            : `ADMIN · ${rows.length} CONVERSIONS`
      }
      title="UoM"
      italic="conversions."
      emptyTitle="No conversions yet."
      emptyBody="Define per-item PK → EA, CT → EA, dozens → EA conversions on the web so receiving knows how to fan out vendor packs."
      emptyIcon={ArrowLeftRight}
      failed={
        failed
          ? {
              title: 'Could not load conversions.',
              body: 'Check your connection and pull down to try again.',
              reloadNote: 'Could not refresh. Showing the last list.',
            }
          : null
      }
      data={rows}
      header={cut ? <CutShortNote line={CUT_SHORT_LISTS.unitsOfMeasure.line} /> : undefined}
      loading={loading || waiting}
      loadingNote={waiting ? <ItemsLoadingLine /> : undefined}
      refreshing={refreshing}
      onRefresh={refresh}
      keyExtractor={(c) => c.id}
      renderItem={
        lg
          ? (c, i) => (
              <GlassJoinedRow lg={lg} index={i} count={rows.length}>
                <ConversionCard conv={c} />
              </GlassJoinedRow>
            )
          : (c) => <ConversionCard conv={c} />
      }
    />
  );
}

function ConversionCard({ conv }: { conv: ConversionRow }) {
  const { c } = useTheme();
  const lg = useGlass();
  const ratio =
    conv.denominator === 1
      ? `1 ${conv.from_uom} = ${conv.numerator} ${conv.to_uom}`
      : `${conv.denominator} ${conv.from_uom} = ${conv.numerator} ${conv.to_uom}`;
  return (
    <Card padding={14} style={lg ? GLASS_BARE_CARD : undefined}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Mono size={9.5} tracking={0.18} upper color={c.ink3}>
            — {conv.item?.sku ?? 'unknown'}
          </Mono>
          <Body size={14} color={c.ink} style={{ marginTop: 6, fontFamily: FONT.display }} numberOfLines={2}>
            {conv.item?.name ?? 'Unknown item'}
          </Body>
          <Mono size={13} tracking={0.02} color={c.ink2} style={{ marginTop: 6 }}>
            {ratio}
          </Mono>
        </View>
        <Pill>{conv.rounding_rule.toUpperCase()}</Pill>
      </View>
    </Card>
  );
}
