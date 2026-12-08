import { resolveOrgTimezone } from '@stockpilot/core';
import { useRouter } from 'expo-router';
import { Calendar, Plus } from 'lucide-react-native';
import * as React from 'react';
import { Linking, Pressable, View } from 'react-native';

import { Card } from '@/components/ui/card';
import { CutShortNote } from '@/components/cut-short-note';
import { DataListScreen } from '@/components/data-list-screen';
import { CUT_SHORT_LISTS, firstRows } from '@/lib/list-cut-short';
import { Pill } from '@/components/ui/pill';
import { IconChip } from '@/components/ui/row';
import { Body, Mono } from '@/components/ui/text';
import { showWriteCta } from '@/lib/cta-gating';
import { readOrgTimeZone } from '@/lib/order-readiness';
import { agendaDay } from '@/lib/org-zone-times';
import { nextKnownOrgZone, type KnownOrgZone } from '@/lib/receive-overdue';
import { useEffectivePermissions } from '@/lib/use-effective-permissions';
import { useOrg } from '@/lib/use-org';
import { supabase } from '@/lib/supabase';
import { FONT } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';
import { webLink } from '@/lib/web-links';

interface ScheduleRow {
  id: string;
  title: string;
  starts_at: string;
  ends_at: string | null;
  all_day: boolean;
  location_text: string | null;
  requester_name: string | null;
  warehouse: { name: string | null } | null;
}

/**
 * The schedule's failed read, in its own words (redesign defect D25: a failed
 * read used to show "No upcoming events."). Events an earlier read left on
 * screen stay, with the reload note above them.
 */
const SCHEDULE_LOAD_FAILED = {
  title: 'Could not load the schedule.',
  body: 'Check your connection and pull down to try again.',
  reloadNote:
    'Could not load the schedule again, so these events may be out of date. Pull down to try again.',
};

export default function ScheduleScreen() {
  const router = useRouter();
  const { orgId } = useOrg();
  const [rows, setRows] = React.useState<ScheduleRow[]>([]);
  // The read held more than the screen shows: said under the title.
  const [cut, setCut] = React.useState(false);
  // The last read failed (set by every read that answers).
  const [loadFailed, setLoadFailed] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  // The organization's time zone, read the way the Receive screen reads it;
  // until it is read the cards use the phone's own zone, as they did.
  const [knownZone, setKnownZone] = React.useState<KnownOrgZone | null>(null);
  const zone =
    knownZone !== null && knownZone.orgId === orgId ? resolveOrgTimezone(knownZone.zone) : null;
  // Write-CTA gate: adding an event requires schedule:manage. Cosmetic (the
  // API enforces server-side); while the effective set is loading (undefined)
  // the CTA shows — today's behavior.
  const perms = useEffectivePermissions();
  const canManageSchedule = showWriteCta(perms, 'schedule:manage');

  const load = React.useCallback(async () => {
    if (!orgId) return;
    // Upcoming events for the next 30 days (matches the web's default view).
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const until = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const [{ data, error }, zoneRead] = await Promise.all([
      supabase
        .from('schedule_events')
        .select(
          `id, title, starts_at, ends_at, all_day, location_text, requester_name,
           warehouse:warehouses!warehouse_id (name)`,
        )
        .eq('organization_id', orgId)
        .gte('starts_at', since)
        .lte('starts_at', until)
        .order('starts_at', { ascending: true })
        // One row more than shown, so a cut list is known (lib/list-cut-short.ts).
        .limit(CUT_SHORT_LISTS.events.limit + 1),
      readOrgTimeZone(supabase, orgId),
    ]);
    // A failed read on a refresh keeps the zone already read (nextKnownOrgZone).
    setKnownZone((prev) => nextKnownOrgZone(prev, orgId, zoneRead));
    if (error) {
      // Said, never shown as an empty schedule; earlier rows stay.
      setLoadFailed(true);
      setLoading(false);
      return;
    }
    setLoadFailed(false);
    const shown = firstRows(data, CUT_SHORT_LISTS.events);
    setCut(shown.cut);
    setRows(
      shown.rows.map((row) => {
        const r = row as Record<string, unknown>;
        const wh = r.warehouse as { name: string | null } | { name: string | null }[] | null;
        return {
          id: r.id as string,
          title: r.title as string,
          starts_at: r.starts_at as string,
          ends_at: (r.ends_at as string | null) ?? null,
          all_day: Boolean(r.all_day),
          location_text: (r.location_text as string | null) ?? null,
          requester_name: (r.requester_name as string | null) ?? null,
          warehouse: Array.isArray(wh) ? wh[0] ?? null : wh,
        };
      }),
    );
    setLoading(false);
  }, [orgId]);

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount: every set is post-await; the effect synchronizes with the server
    void load();
  }, [load]);

  async function refresh() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }

  return (
    <DataListScreen
      eyebrow={`SCHEDULE · NEXT 30 DAYS`}
      title="Team"
      italic="calendar."
      emptyTitle="No upcoming events."
      emptyBody="Schedule deliveries, pickups, and team work on the web — it shows here so you can check on the floor."
      emptyIcon={Calendar}
      failed={loadFailed ? SCHEDULE_LOAD_FAILED : null}
      data={rows}
      header={cut ? <CutShortNote line={CUT_SHORT_LISTS.events.line} /> : undefined}
      loading={loading}
      refreshing={refreshing}
      onRefresh={refresh}
      trailing={
        canManageSchedule ? (
          // marginRight -3: the chip's 44pt frame is 3pt wider each side, so
          // the chip stays at the bar's right padding.
          <View style={{ marginRight: -3 }}>
            <IconChip
              icon={Plus}
              onPress={() => router.push('/schedule/new')}
              accessibilityLabel="New event"
              minTap
            />
          </View>
        ) : undefined
      }
      keyExtractor={(e) => e.id}
      renderItem={(e) => <EventCard event={e} zone={zone} />}
    />
  );
}

function EventCard({ event, zone }: { event: ScheduleRow; zone: string | null }) {
  const { c } = useTheme();
  const when = agendaDay(new Date(event.starts_at), event.all_day, new Date(), zone);

  function openOnWeb() {
    Linking.openURL(webLink('/dashboard/schedule')).catch(() => undefined);
  }

  return (
    <Pressable
      onPress={openOnWeb}
      accessibilityRole="link"
      style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
    >
      <Card padding={14}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 14 }}>
          {/* minWidth, not width: the date and time are uncapped content and
              grow with the text size instead of being cut. 65 holds the
              widest time at the default size ("10:30 AM": 8 mono characters
              at 6.4pt = 51.2, plus the 12pt padding and the 1pt divider =
              64.2), so every card's divider lines up down the list. */}
          <View
            style={{
              minWidth: 65,
              alignItems: 'center',
              borderRightWidth: 1,
              borderRightColor: c.hair,
              paddingRight: 12,
            }}
          >
            <Mono size={9.5} tracking={0.18} upper color={c.ink3}>
              {when.month}
            </Mono>
            <Mono size={22} tracking={-0.022} color={c.ink} style={{ fontFamily: FONT.display, marginTop: 2 }}>
              {when.day}
            </Mono>
            <Mono size={10} tracking={0.04} color={c.ink3} style={{ marginTop: 2 }}>
              {when.time}
            </Mono>
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
              <Body size={15} color={c.ink} style={{ flex: 1, fontFamily: FONT.display }}>
                {event.title}
              </Body>
              {when.isToday ? <Pill status="ok">TODAY</Pill> : when.isTomorrow ? <Pill status="warn">TOMORROW</Pill> : null}
            </View>
            {event.location_text ? (
              <Mono size={11.5} tracking={0.04} color={c.ink3} style={{ marginTop: 4 }}>
                {event.location_text}
              </Mono>
            ) : null}
            {event.warehouse?.name || event.requester_name ? (
              <Mono size={11} tracking={0.04} color={c.ink3} style={{ marginTop: 2 }}>
                {[event.warehouse?.name, event.requester_name].filter(Boolean).join(' · ')}
              </Mono>
            ) : null}
          </View>
        </View>
      </Card>
    </Pressable>
  );
}
