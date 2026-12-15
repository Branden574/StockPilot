import { Stack, useRouter } from 'expo-router';
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react-native';
import * as React from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ItemsLoadingLine } from '@/components/items-loading-line';
import { Card } from '@/components/ui/card';
import { SceneBackground } from '@/components/ui/glass/scene-background';
import {
  GLASS_NAV_CAPSULE,
  GLASS_NAV_CAPSULE_LABEL,
  GLASS_NAV_CIRCLE,
  GLASS_NAV_TITLE,
  GLASS_OPS,
  GLASS_OPS_NAV,
  GlassCapsuleBackdrop,
  GlassCircleLook,
} from '@/components/ui/glass/screens/ops';
import { useGlass } from '@/components/ui/glass/use-glass';
import { Body, Display, Mono } from '@/components/ui/text';
import { useAuth } from '@/lib/auth-context';
import { shouldStackRow } from '@/lib/dynamic-type-layout';
import { listBundles, type CachedBundle } from '@/lib/db-reads';
import { bundlesGateView } from '@/lib/bundles-gate-view';
import { syncNow } from '@/lib/sync';
import { FONT, space } from '@/lib/theme';
import { useNotSyncedPull } from '@/lib/use-not-synced-pull';
import { useOrg } from '@/lib/use-org';
import { retrySavedAccess, useDrawerEntryAccess } from '@/lib/use-screen-access';
import { useTheme } from '@/lib/use-theme';

/** Where the read of the offline cache is: not answered yet, read, or failed. */
type CacheRead = 'pending' | 'ok' | 'failed';

/** No kits: the rows drawn for an account or workspace the kits were not read for. */
const NO_BUNDLES: CachedBundle[] = [];

/**
 * What the list's body shows besides its rows. A cache read that failed is
 * never "No bundles synced yet." (CONFLICTS D25): with no rows the failure is
 * said in their place, and rows from an earlier read stay under a note that
 * says they could not be refreshed. Before the first read answers, nothing is
 * claimed: the spinner shows. A pull shows its own spinner, so the body's
 * stays away and one refresh never shows two.
 */
function bundlesListBody(
  read: CacheRead,
  rowCount: number,
  refreshing: boolean,
  pulling: boolean,
): { spinner: boolean; words: 'empty' | 'failed' | null; staleNote: boolean } {
  const empty = rowCount === 0;
  return {
    spinner: empty && !pulling && (refreshing || read === 'pending'),
    words:
      empty && !refreshing && read !== 'pending' ? (read === 'failed' ? 'failed' : 'empty') : null,
    staleNote: !empty && read === 'failed',
  };
}

/**
 * Bundles: the kits this phone holds in its offline cache (the sync
 * snapshot, RLS-scoped), each opening its bundle. Refresh (the button, or a
 * pull on the list) syncs and reads the cache again.
 *
 * Look (redesign P5.9): the device's mode on the per-mode palette (it was
 * drawn from the light-only legacy theme and stayed light in dark mode), the
 * reference's cards, and icons in place of the text glyphs (the refresh
 * arrow, the row chevron). "← Back" and "Refresh" keep their words, names
 * and 44pt frames.
 */
export default function BundlesList() {
  const { c } = useTheme();
  // Liquid Glass (an inferred extension of Routes-Gallery-1's bundles panel as
  // an iOS list): the scene, the glass nav with Back as a 44pt glass circle,
  // "Bundles" as its title and Refresh as a glass capsule, the bundles as
  // grouped glass cards. Every control, state and word stays.
  const lg = useGlass();
  const router = useRouter();
  // The kits saved on this phone are read and shown only for a member the
  // side menu offers Bundles to (screen-access.ts): a deep link or the Home
  // card opens nothing else. Nothing is read before it is known.
  const access = useDrawerEntryAccess('/bundles');
  const allowed = access === 'allowed';
  // The kits read, with whose they are: the account and the workspace they
  // were read for. A read that lands after either changed is dropped, and
  // kits read for another account or workspace are never drawn (a screen
  // left open under the sign-in screen sees another account sign in to the
  // same workspace); for those, nothing is read yet.
  const { user } = useAuth();
  const { orgId } = useOrg();
  const readFor = `${user?.id ?? ''}:${orgId ?? ''}`;
  const readForRef = React.useRef(readFor);
  React.useLayoutEffect(() => {
    readForRef.current = readFor;
  });
  const [held, setHeld] = React.useState<{
    key: string;
    rows: CachedBundle[];
    read: CacheRead;
  } | null>(null);
  const shownRows = held !== null && held.key === readFor ? held.rows : NO_BUNDLES;
  const shownRead: CacheRead = held !== null && held.key === readFor ? held.read : 'pending';
  const [refreshing, setRefreshing] = React.useState(false);
  // A pull's own spinner: the list's pull-to-refresh shows it, so the body's
  // spinner stays away and one refresh never shows two.
  const [pulling, setPulling] = React.useState(false);
  // Not synced yet for this member: a sync is asked for, with the spinner
  // while it is out (use-not-synced-pull.ts).
  const waitingForPull = useNotSyncedPull(access);
  const gate = bundlesGateView(access, waitingForPull || refreshing);

  // A cache read that throws is caught here and said on screen
  // (bundlesListBody): it used to escape as an unhandled rejection from the
  // first load, Refresh and a pull, and leave "No bundles synced yet." over a
  // read that had failed. The rows already shown stay.
  const load = React.useCallback(async () => {
    const forWhom = readFor;
    try {
      const list = await listBundles();
      if (readForRef.current !== forWhom) return;
      setHeld({ key: forWhom, rows: list, read: 'ok' });
    } catch (e) {
      if (readForRef.current !== forWhom) return;
      console.warn('[bundles] cache read failed:', e instanceof Error ? e.message : e);
      // This account's rows from an earlier read stay, under the note.
      setHeld((prev) => ({
        key: forWhom,
        rows: prev !== null && prev.key === forWhom ? prev.rows : NO_BUNDLES,
        read: 'failed',
      }));
    }
  }, [readFor]);

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount: every set is post-await; the effect synchronizes with the server
    if (allowed) void load();
  }, [load, allowed]);

  // The refreshing state ends when this refresh ends, whatever happened: a
  // cache read that threw used to leave Refresh busy for good. Neither step
  // rejects (syncNow and load catch their own failures), so neither does
  // this, from the button or from a pull.
  //
  // By the access (bundles-gate-view.ts): allowed, a sync and the kits read
  // again; not synced yet, a sync (the kits are read once it makes them this
  // member's); unreadable, the saved access read again; otherwise nothing.
  async function refresh() {
    if (gate.refresh === null) return;
    setRefreshing(true);
    try {
      if (gate.refresh === 'reread') {
        await retrySavedAccess();
      } else {
        await syncNow();
        if (allowed) await load();
      }
    } finally {
      setRefreshing(false);
    }
  }

  // The empty words say "Pull-to-refresh": the list now has the pull it
  // promises (before, only the Refresh button refreshed).
  async function pull() {
    setPulling(true);
    try {
      await refresh();
    } finally {
      setPulling(false);
    }
  }

  const body = allowed
    ? bundlesListBody(shownRead, shownRows.length, refreshing, pulling)
    : { spinner: gate.spinner && !pulling, words: null, staleNote: false };

  // N114: at the AX text sizes "← Back" and Refresh are together wider than a 375pt
  // phone, and the title (flex: 1) cannot shrink them, so Refresh ran off the edge.
  // Past the shared switch they share a row that wraps, and the title sits under it.
  const stacked = shouldStackRow(useWindowDimensions().fontScale);
  const backButton = (
    <Pressable
      onPress={() => router.back()}
      style={[styles.backBtn, lg && GLASS_NAV_CIRCLE, stacked && styles.stackedBtn]}
      accessibilityRole="button"
      accessibilityLabel="Back"
    >
      {lg ? (
        <GlassCircleLook icon={ChevronLeft} />
      ) : (
        <Text style={[styles.backText, { color: c.ink }]}>← Back</Text>
      )}
    </Pressable>
  );
  const titleText = (
    <Display
      size={lg ? 17 : 24}
      style={[styles.title, lg && GLASS_NAV_TITLE, stacked && styles.stackedTitle]}
      accessibilityRole={lg ? 'header' : undefined}
    >
      Bundles
    </Display>
  );
  const refreshButton =
    gate.refresh !== null ? (
      <Pressable
        onPress={refresh}
        style={[styles.refreshBtn, lg && GLASS_NAV_CAPSULE, stacked && styles.stackedBtn]}
        accessibilityRole="button"
        accessibilityLabel="Refresh"
        accessibilityState={{ busy: refreshing }}
      >
        {lg ? <GlassCapsuleBackdrop /> : null}
        {/* While it syncs, a spinner stands in for the arrow; the word
          stays, so the button keeps its name on screen. */}
        {refreshing ? (
          <ActivityIndicator size="small" color={c.ink} />
        ) : (
          <RefreshCw size={14} color={c.ink} strokeWidth={1.75} />
        )}
        <Text
          style={[
            styles.refreshLabel,
            { color: c.ink },
            lg && [lg.font.displaySemi, GLASS_NAV_CAPSULE_LABEL],
          ]}
        >
          Refresh
        </Text>
      </Pressable>
    ) : null;

  return (
    <SafeAreaView
      style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}
      edges={['top']}
    >
      {lg ? <SceneBackground /> : null}
      <Stack.Screen options={{ headerShown: false }} />
      <View
        style={[
          styles.header,
          { borderBottomColor: c.hair },
          lg && GLASS_OPS_NAV,
          stacked && styles.headerStacked,
        ]}
      >
        {stacked ? (
          <>
            <View style={styles.headerTopRow}>
              {backButton}
              {refreshButton}
            </View>
            {titleText}
          </>
        ) : (
          <>
            {backButton}
            {titleText}
            {refreshButton}
          </>
        )}
      </View>

      <ScrollView
        contentContainerStyle={lg ? [styles.body, GLASS_OPS.scroll] : styles.body}
        refreshControl={
          <RefreshControl refreshing={pulling} onRefresh={() => void pull()} tintColor={c.ink} />
        }
      >
        {body.spinner ? <ActivityIndicator color={c.ink} style={{ marginTop: space.xl }} /> : null}
        {body.spinner && waitingForPull ? <ItemsLoadingLine /> : null}
        {gate.words ? (
          <Body muted style={styles.empty}>
            {gate.words}
          </Body>
        ) : null}
        {body.words === 'failed' ? (
          <Body color={c.warnText} accessibilityRole="alert" style={styles.empty}>
            Could not read the bundles saved on this phone. Tap Refresh to try again.
          </Body>
        ) : body.words === 'empty' ? (
          <Body muted style={styles.empty}>
            No bundles synced yet. Pull-to-refresh or check back after the next sync.
          </Body>
        ) : null}
        {body.staleNote ? (
          <Body size={13} color={c.warnText} accessibilityRole="alert">
            Could not refresh the bundles. Tap Refresh to try again.
          </Body>
        ) : null}
        {(allowed ? shownRows : []).map((b) => (
          <Pressable
            key={b.id}
            onPress={() => router.push(`/bundles/${b.id}`)}
            // A button to VoiceOver (it read the row's words with no trait).
            accessibilityRole="button"
            accessibilityHint="Opens the bundle"
            style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
          >
            <Card padding={14}>
              <View style={styles.row}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Body size={15} color={c.ink} style={{ fontFamily: FONT.display }}>
                    {b.name}
                  </Body>
                  {b.sku ? (
                    <Mono size={11.5} color={c.ink3} style={{ marginTop: 3 }}>
                      {b.sku}
                    </Mono>
                  ) : null}
                  <Body size={12.5} muted style={{ marginTop: 4 }}>
                    {b.preassemblyEnabled ? `${b.phantomQty} pre-assembled` : 'Virtual recipe'}
                  </Body>
                </View>
                <ChevronRight size={16} color={c.ink4} strokeWidth={1.5} />
              </View>
            </Card>
          </Pressable>
        ))}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    paddingHorizontal: space.md,
    paddingTop: space.sm,
    paddingBottom: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
  },
  headerStacked: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: space.sm,
    paddingVertical: space.sm,
  },
  headerTopRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    columnGap: space.md,
    rowGap: space.xs,
  },
  stackedBtn: { marginVertical: 0 },
  stackedTitle: { flex: 0 },
  // "← Back" and Refresh are buttons in frames at least 44pt tall (they were
  // the ~25pt text). -9 top and bottom leaves each a 26pt slot, the title's
  // line, so the row keeps its height; the frames reach into the header's
  // padding above and below.
  backBtn: { minHeight: 44, minWidth: 44, justifyContent: 'center', marginVertical: -9 },
  backText: { fontFamily: FONT.display, fontSize: 14 },
  title: { flex: 1 },
  refreshBtn: {
    minHeight: 44,
    minWidth: 44,
    flexDirection: 'row',
    gap: 6,
    justifyContent: 'center',
    alignItems: 'center',
    marginVertical: -9,
    paddingHorizontal: space.sm,
  },
  refreshLabel: { fontFamily: FONT.display, fontSize: 13 },
  body: { padding: space.md, paddingBottom: 80, gap: space.sm },
  empty: { textAlign: 'center', marginTop: space.xl },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
});
