import { type Href, useNavigation, useRouter } from 'expo-router';
import { ArrowLeft, Menu, Plus, Wrench } from 'lucide-react-native';
import * as React from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { formatMaintenanceRequestNumber, MAINTENANCE_STATUS_LABELS } from '@stockpilot/core';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { IconChip } from '@/components/ui/row';
import { Pill } from '@/components/ui/pill';
import { Body, Display, Em, Eyebrow, Mono } from '@/components/ui/text';
import { GlassSubline } from '@/components/ui/glass/parts';
import {
  glassChip,
  glassChipLabel,
  glassSegLabel,
  glassSegment,
  glassSegTrack,
} from '@/components/ui/glass/primitive-styles';
import { SceneBackground } from '@/components/ui/glass/scene-background';
import { GLASS_LIST } from '@/components/ui/glass/screens/list';
import {
  GLASS_OPS,
  glassNavPrimary,
  glassNavPrimaryLabel,
} from '@/components/ui/glass/screens/ops';
import { useGlass } from '@/components/ui/glass/use-glass';
import { showWriteCta } from '@/lib/cta-gating';
import { createDebouncedScheduler, createSequenceGuard } from '@/lib/debounced-list-load';
import { fontScaleKey } from '@/lib/dynamic-type-layout';
import { useEnabledModules } from '@/lib/enabled-modules';
import {
  listMaintenanceRequests,
  type MobileMaintenanceListRow,
} from '@/lib/maintenance-api';
import { MAINTENANCE_STATUS_CHIPS, statusPillTone, statusQueryParam } from '@/lib/maintenance-filters';
import { FONT, TYPE_CEILING, capTo } from '@/lib/theme';
import { useEffectivePermissions } from '@/lib/use-effective-permissions';
import { useTheme } from '@/lib/use-theme';

/**
 * Maintenance requests — mobile twin of the web /dashboard/maintenance list
 * (Task 11's `/api/v1/maintenance-requests` route). Module + permission
 * gating go through the shared registry mechanisms mobile already uses
 * (useEnabledModules / useEffectivePermissions), never a bespoke check — the
 * placement itself (MODULE_REGISTRY.maintenance_requests, mobile_drawer at
 * '/maintenance') shipped in Task 3, so this file is the last piece needed
 * for a tap on "Maintenance" in the drawer to land anywhere at all.
 *
 * Brief §22 (mirrored verbatim from the web page, page.tsx): search + the
 * all-org scope are a read_all/manage affordance only — a submit-only
 * requester sees just their own list with no search box, and the list
 * itself carries the same informational note the web page does, saying
 * plainly that ticket state lives in Outlook/Zendesk and is not
 * synchronized here.
 *
 * Route contract (Task 11, fixed): the list route accepts no limit/offset,
 * so this always shows the newest 50 rows — there is no "load more" to
 * build, and this screen does not pretend otherwise.
 */
const SECTION_22_NOTE =
  'Ticket updates and replies are handled through the Outlook/Zendesk email conversation and are not synchronized into StockPilot.';

// Same 250ms window inventory.tsx / books.tsx already debounce their own
// search effects by — a scope toggle rides the same delay too (masked by the
// loading skeleton), matching how those screens also debounce a filter tap,
// not just typed characters.
const SEARCH_DEBOUNCE_MS = 250;

export default function MaintenanceListScreen() {
  const { c } = useTheme();
  // Liquid Glass (an inferred extension of Routes-Gallery-2's maintenance rows
  // as an iOS list): the scene, the glass nav with New as the small accent
  // button, the large title over its line, My / All as the iOS segmented
  // control, the status chips as iOS capsules, the rows as grouped glass
  // cards. Every control, filter, state and word stays.
  const lg = useGlass();
  const router = useRouter();
  const navigation = useNavigation();
  const enabledModules = useEnabledModules();
  const enabled = enabledModules.has('maintenance_requests');
  const perms = useEffectivePermissions();
  const canReadAll =
    showWriteCta(perms, 'maintenance_requests:read_all') ||
    showWriteCta(perms, 'maintenance_requests:manage');
  const canSubmit = showWriteCta(perms, 'maintenance_requests:submit');
  // A live text-size change left New, the title, the switch, the chips, the
  // search box and the rows at their old measured size with the text drawn
  // at the new one, so they clipped until the screen was opened again (the
  // same stale measurement as docket B10, React Native's). What is laid out
  // at one size carries this key, so a new size remounts and measures it
  // afresh. The list keeps its place; the scope, the chip and the search
  // words are this screen's state, and nothing is read again.
  const { fontScale } = useWindowDimensions();
  const scaleKey = fontScaleKey(fontScale);

  const [scope, setScope] = React.useState<'mine' | 'all'>('mine');
  const [q, setQ] = React.useState('');
  const [statusLabel, setStatusLabel] = React.useState('All');
  const status = statusQueryParam(statusLabel);
  const [rows, setRows] = React.useState<MobileMaintenanceListRow[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [loadError, setLoadError] = React.useState<string | null>(null);

  // `q` changes on every keystroke; without the debounce below that fires a
  // fresh GET per character. The sequence guard is a second, independent
  // safeguard the debounce alone does not provide: even with debouncing, a
  // slow response for an older call can still land after a fast response for
  // a newer one, and only the guard — not timing — stops it from overwriting
  // rows a newer call already owns. Same two idioms this app already uses
  // inline elsewhere (see debounced-list-load.ts's own doc comment).
  // Lazy useState initializers, not refs: reading .current during render is
  // a React Compiler violation, and these are create-once instances anyway.
  const [scheduler] = React.useState(() => createDebouncedScheduler(SEARCH_DEBOUNCE_MS));
  const [guard] = React.useState(() => createSequenceGuard());

  const load = React.useCallback(async () => {
    // Invisible when off, not just unreachable: a disabled org never fires
    // the request at all, matching the drawer entry that never appears.
    if (!enabled) {
      setLoading(false);
      setRefreshing(false);
      return;
    }
    const seq = guard.next();
    setLoadError(null);
    try {
      const res = await listMaintenanceRequests({ scope, q: q.trim() || undefined, status });
      if (!guard.isCurrent(seq)) return; // stale — a newer load owns the list now
      setRows(res);
    } catch (e) {
      if (!guard.isCurrent(seq)) return;
      setLoadError(
        e instanceof Error ? e.message : "Couldn't load maintenance requests. Try again.",
      );
    } finally {
      if (guard.isCurrent(seq)) {
        setLoading(false);
        setRefreshing(false);
      }
    }
    // `status` is included so a chip tap re-runs this same debounce +
    // sequence-guard machinery `q`/`scope` already ride — a chip tap while a
    // slower earlier request is still in flight must not let that stale
    // response overwrite the rows the new filter now owns (Task 18 guard).
  }, [enabled, scope, q, status, guard]);

  React.useEffect(() => {
    scheduler.schedule(() => void load());
    return () => scheduler.cancel();
  }, [load, scheduler]);

  function onRefresh() {
    setRefreshing(true);
    void load();
  }

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };
  const openDrawer = () => (navigation as { openDrawer?: () => void }).openDrawer?.();

  return (
    <View style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}>
      {lg ? <SceneBackground /> : null}
      <SafeAreaView edges={['top']} style={{ backgroundColor: lg ? 'transparent' : c.paper }}>
        <View style={lg ? GLASS_LIST.nav : styles.topbar}>
          <View style={lg ? GLASS_LIST.navGroup : styles.chips}>
            <IconChip icon={ArrowLeft} onPress={goBack} accessibilityLabel="Back" minTap />
            <IconChip icon={Menu} onPress={openDrawer} accessibilityLabel="Open menu" minTap />
          </View>
          {enabled && canSubmit ? (
            // The page's create action: the accent button, drawn in a 44pt
            // frame (it took hitSlop before). The frame is 3pt taller than the
            // 38pt button, as the chips' frames are.
            <Pressable
              key={`new-${scaleKey}`}
              onPress={() => router.push('/maintenance/new' as Href)}
              accessibilityRole="button"
              accessibilityLabel="New maintenance request"
              style={({ pressed }) => [styles.newFrame, { opacity: pressed ? 0.7 : 1 }]}
            >
              <View style={[styles.newBtn, { backgroundColor: c.accent }, lg && glassNavPrimary(lg)]}>
                <Plus size={14} color={c.accentInk} strokeWidth={1.8} />
                <Text
                  style={[styles.newLabel, { color: c.accentInk }, lg && glassNavPrimaryLabel(lg)]}
                  maxFontSizeMultiplier={CONTROL_CAP}
                >
                  New
                </Text>
              </View>
            </Pressable>
          ) : null}
        </View>
        <View key={`head-${scaleKey}`} style={lg ? GLASS_LIST.head : styles.head}>
          {/* Liquid Glass says the eyebrow's words under the title (.ios-sub). */}
          {lg ? null : (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Wrench size={16} color={c.ink3} strokeWidth={1.5} />
              <Eyebrow>MAINTENANCE · {scope === 'all' ? 'ALL REQUESTS' : 'MY REQUESTS'}</Eyebrow>
            </View>
          )}
          <Display
            size={lg ? 34 : 32}
            style={lg ? GLASS_LIST.title : { marginTop: 12 }}
            accessibilityRole={lg ? 'header' : undefined}
          >
            Maintenance {lg ? 'requests' : <Em>requests.</Em>}
          </Display>
          {lg ? (
            <GlassSubline style={GLASS_LIST.sub}>
              {scope === 'all' ? 'Maintenance · All requests' : 'Maintenance · My requests'}
            </GlassSubline>
          ) : null}
        </View>
      </SafeAreaView>

      {!enabled ? (
        <View key={`off-${scaleKey}`} style={{ paddingHorizontal: lg ? 16 : 20, marginTop: 8 }}>
          <Card padding={16}>
            <Body size={14.5}>
              Maintenance requests aren’t enabled for this workspace. Ask an admin to enable it in
              Settings → Modules.
            </Body>
          </Card>
        </View>
      ) : (
        <>
          <View
            key={`toolbar-${scaleKey}`}
            style={lg ? [styles.toolbar, GLASS_OPS.controls] : styles.toolbar}
          >
            {/* My / All requests: the reference's segmented control (DESIGN-SPEC
                6.5), each segment a button that says it is selected. */}
            <View
              style={[
                styles.segmentTrack,
                { backgroundColor: c.sunk, borderColor: c.hair },
                lg && glassSegTrack(lg),
              ]}
            >
              <ScopeSegment
                label="My requests"
                selected={scope === 'mine'}
                onPress={() => setScope('mine')}
              />
              {canReadAll ? (
                <ScopeSegment
                  label="All requests"
                  selected={scope === 'all'}
                  onPress={() => setScope('all')}
                />
              ) : null}
            </View>
            {/* Status: the reference's filter chips (DESIGN-SPEC 6.6) in 44pt
                frames, so the rows sit a little apart and every chip is a
                full target. */}
            <View style={styles.chipRow}>
              {MAINTENANCE_STATUS_CHIPS.map((chip) => (
                <StatusChip
                  key={chip.label}
                  label={chip.label}
                  selected={statusLabel === chip.label}
                  onPress={() => setStatusLabel(chip.label)}
                />
              ))}
            </View>
            {scope === 'all' ? (
              <Field
                label="SEARCH"
                value={q}
                onChangeText={setQ}
                placeholder="Search request #, subject, description, requester…"
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
                style={{ marginTop: 12 }}
              />
            ) : null}
          </View>

          {loadError ? (
            <View
              key={`error-${scaleKey}`}
              style={{ paddingHorizontal: lg ? 16 : 20, marginTop: 8 }}
            >
              <Card padding={16}>
                <Body size={14.5} accessibilityRole="alert">
                  {loadError}
                </Body>
                <View style={{ marginTop: 14, alignSelf: 'flex-start' }}>
                  <Button variant="outline" size="sm" onPress={() => void load()}>
                    Try again
                  </Button>
                </View>
              </Card>
            </View>
          ) : loading ? (
            <ActivityIndicator color={c.ink} style={{ marginTop: 32 }} />
          ) : (
            <FlatList
              data={rows}
              keyExtractor={(r) => r.id}
              contentContainerStyle={lg ? [styles.list, GLASS_LIST.list] : styles.list}
              refreshControl={
                <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={c.ink} />
              }
              ListHeaderComponent={
                <Body key={`header-${scaleKey}`} muted size={12.5} style={{ marginBottom: 12 }}>
                  {SECTION_22_NOTE}
                </Body>
              }
              ListEmptyComponent={
                <View key={`empty-${scaleKey}`} style={styles.empty}>
                  <Wrench size={32} color={c.ink4} strokeWidth={1.3} style={{ marginBottom: 12 }} />
                  <Display size={18}>No maintenance requests</Display>
                  <Body muted style={{ marginTop: 6, textAlign: 'center', maxWidth: 320 }}>
                    {canSubmit
                      ? 'Report a facilities or equipment issue and StockPilot will prepare the email for you.'
                      : 'Nothing to show yet.'}
                  </Body>
                </View>
              }
              renderItem={({ item }) => (
                <MaintenanceRow
                  key={`row-${scaleKey}`}
                  row={item}
                  showRequester={scope === 'all'}
                  onPress={() => router.push(`/maintenance/${item.id}` as Href)}
                />
              )}
            />
          )}
        </>
      )}
    </View>
  );
}

/** One half of the My / All requests switch. */
function ScopeSegment({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  // Liquid Glass: an iOS segment, the chosen one ringed in ink-3.
  const lg = useGlass();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      style={({ pressed }) => [styles.segmentFrame, { opacity: pressed ? 0.7 : 1 }]}
    >
      <View
        style={[
          styles.segment,
          selected
            ? { backgroundColor: c.ink, borderColor: c.ink }
            : { backgroundColor: 'transparent', borderColor: 'transparent' },
          lg && [glassSegment(lg, selected), { borderColor: selected ? c.ink3 : 'transparent' }],
        ]}
      >
        <Text
          style={[
            styles.segmentLabel,
            { color: selected ? c.paper : c.ink3 },
            // Liquid Glass: every segment's words in ink (.ios-seg > button).
            lg && [glassSegLabel(lg), { color: c.ink }],
          ]}
          maxFontSizeMultiplier={CONTROL_CAP}
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

/** A status filter chip: ink fill when chosen, an outline when not. */
function StatusChip({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  // Liquid Glass: the iOS capsule (the chosen one in ink).
  const lg = useGlass();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      style={({ pressed }) => [styles.chipFrame, { opacity: pressed ? 0.7 : 1 }]}
    >
      <View
        style={[
          styles.chip,
          selected
            ? { backgroundColor: c.ink, borderColor: c.ink }
            : { backgroundColor: 'transparent', borderColor: c.hair2 },
          lg && glassChip(lg, selected),
        ]}
      >
        <Text
          style={[
            styles.chipLabel,
            { color: selected ? c.paper : c.ink2 },
            lg && glassChipLabel(lg, selected),
          ]}
          maxFontSizeMultiplier={CONTROL_CAP}
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

function MaintenanceRow({
  row,
  showRequester,
  onPress,
}: {
  row: MobileMaintenanceListRow;
  showRequester: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  const handle = formatMaintenanceRequestNumber(row.requestNumber, row.createdAt) ?? `#${row.requestNumber}`;
  const pillStatus = statusPillTone(row.status);

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
    >
      <Card padding={16}>
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 12,
          }}
        >
          <View style={{ flex: 1, minWidth: 0 }}>
            <Mono size={9.5} tracking={0.2} upper color={c.ink3}>
              {handle}
            </Mono>
            <Body
              size={15.5}
              color={c.ink}
              numberOfLines={2}
              style={{ marginTop: 6, fontFamily: FONT.display }}
            >
              {row.subject}
            </Body>
          </View>
          <Pill status={pillStatus} dot={false}>
            {MAINTENANCE_STATUS_LABELS[row.status]}
          </Pill>
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 12 }}>
          <Mono size={11} tracking={0.04} upper color={c.ink3}>
            {row.priority}
          </Mono>
          {row.category ? (
            <Mono size={11} tracking={0.04} color={c.ink3}>
              {row.category}
            </Mono>
          ) : null}
          {row.siteName ? (
            <Mono size={11} tracking={0.04} color={c.ink3}>
              {row.siteName}
            </Mono>
          ) : null}
          {showRequester ? (
            <Mono size={11} tracking={0.04} color={c.ink3}>
              {row.requesterName}
            </Mono>
          ) : null}
          <Mono size={11} tracking={0.04} color={c.ink3}>
            {row.photoCount} photo{row.photoCount === 1 ? '' : 's'}
          </Mono>
        </View>
      </Card>
    </Pressable>
  );
}

/** Button-like labels (New, the segments, the chips): the control ceiling. */
const CONTROL_CAP = capTo(13, TYPE_CEILING.control);

const styles = StyleSheet.create({
  root: { flex: 1 },
  // The chips' 44pt frames (IconChip minTap) are 3pt wider than the 38pt chip
  // on every side: the chip group takes 3pt off the bar's left padding
  // (marginLeft; the right padding stays 12 for the New button), the gap
  // between the chips 6pt (8 -> 2), the bar and the head 3pt off their tops,
  // so the chips, the New button and the title sit where they did.
  topbar: {
    paddingHorizontal: 12,
    paddingTop: 5,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  chips: { flexDirection: 'row', alignItems: 'center', gap: 2, marginLeft: -3 },
  // The frame is the target (44pt tall); the 38pt button sits in it, the
  // chips' height, with the small button's radius 10.
  newFrame: {
    minHeight: 44,
    minWidth: 44,
    justifyContent: 'center',
  },
  newBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 38,
    paddingHorizontal: 14,
    paddingVertical: 4,
    borderRadius: 10,
  },
  newLabel: {
    fontFamily: FONT.display,
    fontWeight: '500',
    fontSize: 13,
  },
  head: {
    paddingHorizontal: 20,
    paddingTop: 9,
    paddingBottom: 4,
  },
  toolbar: {
    paddingHorizontal: 20,
    paddingTop: 16,
  },
  // DESIGN-SPEC 6.5 (the phone's action segmented control): a recessed track
  // with a hairline edge. The chosen segment takes the ink fill, as a chosen
  // chip does, so which scope is on reads at 3:1 or more (the reference's
  // raised white segment is 1.1:1 on its track). Each segment looks 38pt and
  // sits in a real 44pt frame (segmentFrame, never hitSlop), whose 3pt top and
  // bottom padding is the track's, so the track is still 44pt and the target
  // is the whole frame.
  segmentTrack: {
    flexDirection: 'row',
    alignSelf: 'flex-start',
    gap: 2,
    paddingHorizontal: 3,
    borderRadius: 10,
    borderWidth: 1,
  },
  segmentFrame: {
    minHeight: 44,
    paddingVertical: 3,
    justifyContent: 'center',
  },
  segment: {
    minHeight: 38,
    paddingHorizontal: 14,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentLabel: {
    fontFamily: FONT.display,
    fontWeight: '500',
    fontSize: 13,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: 8,
    marginTop: 6,
  },
  // The 44pt target; the 32pt chip sits in its middle.
  chipFrame: {
    minHeight: 44,
    minWidth: 44,
    justifyContent: 'center',
  },
  chip: {
    minHeight: 32,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipLabel: {
    fontFamily: FONT.displayRegular,
    fontSize: 13,
  },
  list: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 24,
    gap: 10,
  },
  empty: {
    paddingTop: 40,
    paddingHorizontal: 24,
    alignItems: 'center',
  },
});
