import { FileLock } from 'lucide-react-native';
import * as React from 'react';
import { View } from 'react-native';

import { ItemsLoadingLine } from '@/components/items-loading-line';
import { Card } from '@/components/ui/card';
import { CutShortNote } from '@/components/cut-short-note';
import { DataListScreen } from '@/components/data-list-screen';
import { CUT_SHORT_LISTS, firstRows } from '@/lib/list-cut-short';
import { glassRowSub } from '@/components/ui/glass/primitive-styles';
import { GLASS_BARE_CARD, GlassJoinedRow } from '@/components/ui/glass/screens/admin';
import { useGlass } from '@/components/ui/glass/use-glass';
import { Body, Mono } from '@/components/ui/text';
import { actorText, isRowPersonDeleted } from '@/lib/deleted-user-labels';
import { createSequenceGuard } from '@/lib/debounced-list-load';
import { useOrg } from '@/lib/use-org';
import { useAdminGate } from '@/lib/use-screen-access';
import { supabase } from '@/lib/supabase';
import { FONT } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';

interface AuditRow {
  id: string;
  event: string;
  metadata: Record<string, unknown> | null;
  ip: string | null;
  user_agent: string | null;
  created_at: string;
  actor: { full_name: string | null; email: string | null } | null;
  /** The actor deleted their account (0393: user_id null and stamped). */
  actor_deleted: boolean;
}

/** No rows yet (one array, so an empty list keeps one identity). */
const NO_ROWS: AuditRow[] = [];

export default function AuditLogAdmin() {
  // Liquid Glass (inferred: the iOS grouped list): the rows as one grouped
  // surface of iOS rows; every row, state and message Classic has stays.
  const lg = useGlass();
  const { orgId } = useOrg();
  // Opens for the member the side menu offers it to: activity_logs:read
  // (managers hold it by default; Auditor-preset viewers gain it), from what
  // this account saved, never by role and never before it is known
  // (use-screen-access.ts useAdminGate). audit_logs SELECT RLS (mig 0279)
  // still decides every read.
  const gate = useAdminGate('/admin/audit');
  const canView = gate.view.kind === 'open';
  const waiting = gate.view.kind === 'wait';
  // The rows on screen and the workspace they were read for: a failed read
  // keeps them only when they are this workspace's (never the last
  // workspace's rows under "Could not refresh" after a switch).
  const [list, setList] = React.useState<{ orgId: string; rows: AuditRow[]; cut: boolean } | null>(null);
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
  // The last read failed (set by every read that completes): said as a
  // failure, never "No audit events yet." (D25); rows from an earlier read
  // stay under "Could not refresh", and the eyebrow quotes no count it did
  // not read.
  const [failed, setFailed] = React.useState(false);

  const load = React.useCallback(async () => {
    const token = guard.current.next();
    if (!orgId || !canView) {
      setLoading(false);
      return;
    }
    const forOrg = orgId;
    let read;
    try {
      read = await supabase
        .from('audit_logs')
        .select(
          `id, event, metadata, ip, user_agent, created_at, user_id, deleted_users,
         actor:user_profiles!user_id (full_name, email)`,
        )
        .eq('organization_id', orgId)
        .order('created_at', { ascending: false })
        // One row more than shown, so a cut list is known (lib/list-cut-short.ts).
        .limit(CUT_SHORT_LISTS.audit.limit + 1);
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
    const { rows: shown, cut: wasCut } = firstRows(read.data, CUT_SHORT_LISTS.audit);
    setFailed(false);
    setList({
      orgId: forOrg,
      rows: shown.map((row) => {
        const r = row as Record<string, unknown>;
        const a = r.actor as AuditRow['actor'] | AuditRow['actor'][] | null;
        return {
          id: r.id as string,
          event: r.event as string,
          metadata: (r.metadata as Record<string, unknown> | null) ?? null,
          ip: (r.ip as string | null) ?? null,
          user_agent: (r.user_agent as string | null) ?? null,
          created_at: r.created_at as string,
          actor: Array.isArray(a) ? a[0] ?? null : a,
          actor_deleted: isRowPersonDeleted(r),
        };
      }),
      cut: wasCut,
    });
    setLoading(false);
  }, [orgId, canView]);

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
        eyebrow={lg ? 'Admin · Audit log' : 'ADMIN · AUDIT LOG'}
        title="Audit"
        italic="log."
        emptyIcon={FileLock}
        emptyTitle="Requires audit log access."
        emptyBody="Ask someone who manages roles in this workspace to grant audit log access."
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
        eyebrow={lg ? 'Admin · Audit log' : 'ADMIN · AUDIT LOG'}
        title="Audit"
        italic="log."
        emptyIcon={FileLock}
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
            ? 'Admin · Audit log'
            : `Admin · ${rows.length} ${rows.length === 1 ? 'event' : 'events'}`
          : failed && rows.length === 0
            ? 'ADMIN · AUDIT LOG'
            : `ADMIN · ${rows.length} EVENTS`
      }
      title="Audit"
      italic="log."
      emptyTitle="No audit events yet."
      emptyBody="Privileged actions (role changes, invites, PO approvals, admin edits) log here."
      emptyIcon={FileLock}
      failed={
        failed
          ? {
              title: 'Could not load audit events.',
              body: 'Check your connection and pull down to try again.',
              reloadNote: 'Could not refresh. Showing the last list.',
            }
          : null
      }
      data={rows}
      header={cut ? <CutShortNote line={CUT_SHORT_LISTS.audit.line} /> : undefined}
      loading={loading || waiting}
      loadingNote={waiting ? <ItemsLoadingLine /> : undefined}
      refreshing={refreshing}
      onRefresh={refresh}
      keyExtractor={(a) => a.id}
      renderItem={
        lg
          ? (a, i) => (
              <GlassJoinedRow lg={lg} index={i} count={rows.length}>
                <AuditCard row={a} />
              </GlassJoinedRow>
            )
          : (a) => <AuditCard row={a} />
      }
    />
  );
}

function AuditCard({ row }: { row: AuditRow }) {
  const { c } = useTheme();
  const lg = useGlass();
  const actor = actorText(row.actor, row.actor_deleted);
  const when = new Date(row.created_at);
  return (
    <Card padding={12} style={lg ? GLASS_BARE_CARD : undefined}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Mono size={11} tracking={0.04} color={c.ink} style={{ fontFamily: FONT.mono }}>
            {row.event}
          </Mono>
          <Body size={12.5} color={c.ink3} style={{ marginTop: 3, fontFamily: FONT.displayRegular }}>
            {actor}
            {row.ip ? ` · ${row.ip}` : ''}
          </Body>
        </View>
        <Mono size={10} tracking={0.04} color={c.ink3} style={lg ? glassRowSub(lg) : undefined}>
          {when.toLocaleString(undefined, {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
          })}
        </Mono>
      </View>
    </Card>
  );
}
