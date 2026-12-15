import { Building2 } from 'lucide-react-native';
import * as React from 'react';
import { View } from 'react-native';

import { ItemsLoadingLine } from '@/components/items-loading-line';
import { Card } from '@/components/ui/card';
import { DataListScreen } from '@/components/data-list-screen';
import { GLASS_BARE_CARD, GlassJoinedRow } from '@/components/ui/glass/screens/admin';
import { useGlass } from '@/components/ui/glass/use-glass';
import { Pill } from '@/components/ui/pill';
import { Body, Mono } from '@/components/ui/text';
import { ADMIN_NOT_AVAILABLE, ADMIN_RESTRICTED_TITLE } from '@/lib/admin-gate-view';
import { createSequenceGuard } from '@/lib/debounced-list-load';
import { useOrg } from '@/lib/use-org';
import { useAdminGate } from '@/lib/use-screen-access';
import { type PageResult } from '@/lib/id-batches';
import { readAllLookupPages } from '@/lib/lookup-pages';
import { supabase } from '@/lib/supabase';
import { FONT } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';

interface CharterRow {
  id: string;
  name: string;
  code: string | null;
  description: string | null;
  status: string;
}

/** No rows yet (one array, so an empty list keeps one identity). */
const NO_ROWS: CharterRow[] = [];

/**
 * Admin · Charters, read only. A read that fails is said as a failure, never
 * "No charters yet." (D25): with no rows its words stand in for the list,
 * with rows from an earlier read they stay under "Could not refresh", and the
 * eyebrow quotes no count it did not read.
 */
export default function CharterAdmin() {
  // Liquid Glass (inferred: the iOS grouped list): the rows as one grouped
  // surface of iOS rows; every row, state and message Classic has stays.
  const lg = useGlass();
  const { orgId } = useOrg();
  // Opens for the member the side menu offers it to (organization:update,
  // the permission the web's Admin pages check), never by role
  // (use-screen-access.ts useAdminGate).
  const gate = useAdminGate('/admin/charters');
  const allowed = gate.view.kind === 'open';
  const waiting = gate.view.kind === 'wait';
  // The rows on screen and the workspace they were read for: a failed read
  // keeps them only when they are this workspace's (never the last
  // workspace's rows under "Could not refresh" after a switch).
  const [list, setList] = React.useState<{ orgId: string; rows: CharterRow[] } | null>(null);
  // Only rows read for the workspace on screen: after a switch, never the
  // previous workspace's while this one's read is out.
  const rows = list !== null && list.orgId === orgId ? list.rows : NO_ROWS;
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
      read = await readAllLookupPages<CharterRow>(
        (from, to) =>
          supabase
            .from('charters')
            .select('id, name, code, description, status')
            .eq('organization_id', orgId)
            .order('name', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to) as PromiseLike<PageResult<CharterRow>>,
      );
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
    setFailed(false);
    setList({ orgId: forOrg, rows: (read.data ?? []) as CharterRow[] });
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
        eyebrow={lg ? 'Admin · Charters' : 'ADMIN · CHARTERS'}
        title="Charters"
        italic="."
        emptyIcon={Building2}
        emptyTitle={ADMIN_RESTRICTED_TITLE}
        emptyBody={ADMIN_NOT_AVAILABLE['/admin/charters']}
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
        eyebrow={lg ? 'Admin · Charters' : 'ADMIN · CHARTERS'}
        title="Charters"
        italic="."
        emptyIcon={Building2}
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
            ? 'Admin · Charters'
            : `Admin · ${rows.length} ${rows.length === 1 ? 'charter' : 'charters'}`
          : failed && rows.length === 0
            ? 'ADMIN · CHARTERS'
            : `ADMIN · ${rows.length} CHARTERS`
      }
      title="Charters"
      italic="."
      emptyTitle="No charters yet."
      emptyBody="Charters group warehouses into cost centers for reporting and routing."
      emptyIcon={Building2}
      failed={
        failed
          ? {
              title: 'Could not load charters.',
              body: 'Check your connection and pull down to try again.',
              reloadNote: 'Could not refresh. Showing the last list.',
            }
          : null
      }
      data={rows}
      loading={loading || waiting}
      loadingNote={waiting ? <ItemsLoadingLine /> : undefined}
      refreshing={refreshing}
      onRefresh={refresh}
      keyExtractor={(c) => c.id}
      renderItem={
        lg
          ? (c, i) => (
              <GlassJoinedRow lg={lg} index={i} count={rows.length}>
                <CharterCard charter={c} />
              </GlassJoinedRow>
            )
          : (c) => <CharterCard charter={c} />
      }
    />
  );
}

function CharterCard({ charter }: { charter: CharterRow }) {
  const { c } = useTheme();
  const lg = useGlass();
  return (
    <Card padding={14} style={lg ? GLASS_BARE_CARD : undefined}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          {charter.code ? (
            <Mono size={9.5} tracking={0.18} upper color={c.ink3}>
              — {charter.code}
            </Mono>
          ) : null}
          <Body size={15} color={c.ink} style={{ marginTop: charter.code ? 6 : 0, fontFamily: FONT.display }}>
            {charter.name}
          </Body>
          {charter.description ? (
            <Body muted size={12.5} style={{ marginTop: 4 }}>
              {charter.description}
            </Body>
          ) : null}
        </View>
        <Pill status={charter.status === 'active' ? 'ok' : 'warn'}>
          {charter.status.toUpperCase()}
        </Pill>
      </View>
    </Card>
  );
}
