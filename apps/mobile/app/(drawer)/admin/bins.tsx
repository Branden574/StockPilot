import { MapPin } from 'lucide-react-native';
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

interface BinRow {
  id: string;
  code: string;
  name: string;
  bin_type: string;
  is_default: boolean;
  status: string;
  warehouse: { name: string | null; code: string | null } | null;
}

/** No rows yet (one array, so an empty list keeps one identity). */
const NO_ROWS: BinRow[] = [];

/**
 * Admin · Bins (latest 200 by code), read only. A read that fails is said as
 * a failure, never "No bins yet." (D25): with no rows its words stand in for
 * the list, with rows from an earlier read they stay under "Could not
 * refresh", and the eyebrow quotes no count it did not read.
 */
export default function BinsAdmin() {
  // Liquid Glass (inferred: the iOS grouped list): the rows as one grouped
  // surface of iOS rows; every row, state and message Classic has stays.
  const lg = useGlass();
  const { orgId } = useOrg();
  // Opens for the member the side menu offers it to (organization:update,
  // the permission the web's Admin pages check), never by role
  // (use-screen-access.ts useAdminGate).
  const gate = useAdminGate('/admin/bins');
  const allowed = gate.view.kind === 'open';
  const waiting = gate.view.kind === 'wait';
  // The rows on screen and the workspace they were read for: a failed read
  // keeps them only when they are this workspace's (never the last
  // workspace's rows under "Could not refresh" after a switch).
  const [list, setList] = React.useState<{ orgId: string; rows: BinRow[]; cut: boolean } | null>(null);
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
        .from('bins')
        .select(
          `id, code, name, bin_type, is_default, status,
         warehouse:warehouses!warehouse_id (name, code)`,
        )
        .eq('organization_id', orgId)
        .order('code', { ascending: true })
        // One row more than shown, so a cut list is known (lib/list-cut-short.ts).
        .limit(CUT_SHORT_LISTS.racks.limit + 1);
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
    const { rows: shown, cut: wasCut } = firstRows(read.data, CUT_SHORT_LISTS.racks);
    setFailed(false);
    setList({
      orgId: forOrg,
      rows: shown.map((row) => {
        const r = row as Record<string, unknown>;
        const wh = r.warehouse as { name: string | null; code: string | null } | { name: string | null; code: string | null }[] | null;
        return {
          id: r.id as string,
          code: r.code as string,
          name: r.name as string,
          bin_type: r.bin_type as string,
          is_default: Boolean(r.is_default),
          status: r.status as string,
          warehouse: Array.isArray(wh) ? wh[0] ?? null : wh,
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
        eyebrow={lg ? 'Admin · Bins' : 'ADMIN · BINS'}
        title="Bins"
        italic="& putaway."
        emptyIcon={MapPin}
        emptyTitle={ADMIN_RESTRICTED_TITLE}
        emptyBody={ADMIN_NOT_AVAILABLE['/admin/bins']}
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
        eyebrow={lg ? 'Admin · Bins' : 'ADMIN · BINS'}
        title="Bins"
        italic="& putaway."
        emptyIcon={MapPin}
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
            ? 'Admin · Bins'
            : `Admin · ${rows.length} ${rows.length === 1 ? 'bin' : 'bins'}`
          : failed && rows.length === 0
            ? 'ADMIN · BINS'
            : `ADMIN · ${rows.length} BINS`
      }
      title="Bins"
      italic="& putaway."
      emptyTitle="No bins yet."
      emptyBody="Bins live inside warehouses for pick paths and damage holds."
      emptyIcon={MapPin}
      failed={
        failed
          ? {
              title: 'Could not load bins.',
              body: 'Check your connection and pull down to try again.',
              reloadNote: 'Could not refresh. Showing the last list.',
            }
          : null
      }
      data={rows}
      header={cut ? <CutShortNote line={CUT_SHORT_LISTS.racks.line} /> : undefined}
      loading={loading || waiting}
      loadingNote={waiting ? <ItemsLoadingLine /> : undefined}
      refreshing={refreshing}
      onRefresh={refresh}
      keyExtractor={(b) => b.id}
      renderItem={
        lg
          ? (b, i) => (
              <GlassJoinedRow lg={lg} index={i} count={rows.length}>
                <BinCard bin={b} />
              </GlassJoinedRow>
            )
          : (b) => <BinCard bin={b} />
      }
    />
  );
}

function BinCard({ bin }: { bin: BinRow }) {
  const { c } = useTheme();
  const lg = useGlass();
  return (
    <Card padding={14} style={lg ? GLASS_BARE_CARD : undefined}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Mono size={9.5} tracking={0.18} upper color={c.ink3}>
            — {bin.warehouse?.code ?? '—'} · {bin.bin_type}
          </Mono>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, marginTop: 6 }}>
            <Mono size={16} tracking={0.01} color={c.ink}>
              {bin.code}
            </Mono>
            <Body size={13} color={c.ink3} style={{ fontFamily: FONT.displayRegular }}>
              {bin.name}
            </Body>
          </View>
        </View>
        <View style={{ alignItems: 'flex-end', gap: 6 }}>
          <Pill status={bin.status === 'active' ? 'ok' : 'warn'}>{bin.status.toUpperCase()}</Pill>
          {bin.is_default ? <Pill>DEFAULT</Pill> : null}
        </View>
      </View>
    </Card>
  );
}
