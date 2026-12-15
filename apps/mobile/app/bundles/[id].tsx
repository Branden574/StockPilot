import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronLeft, TriangleAlert } from 'lucide-react-native';
import * as React from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ItemsLoadingLine } from '@/components/items-loading-line';
import { Button } from '@/components/ui/button';
import { Card, Hair } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Pill } from '@/components/ui/pill';
import { Body, Display, Mono } from '@/components/ui/text';
import { GlassHeading } from '@/components/ui/glass/parts';
import { glassChip, glassChipLabel } from '@/components/ui/glass/primitive-styles';
import { SceneBackground } from '@/components/ui/glass/scene-background';
import {
  GLASS_OPS,
  GLASS_RECORD_BACK,
  GLASS_RECORD_HEADER,
  GLASS_SECTION_HEADING,
  GlassCircleLook,
} from '@/components/ui/glass/screens/ops';
import { useGlass } from '@/components/ui/glass/use-glass';
import { api, ApiError } from '@/lib/api';
import {
  distributeKeyFor,
  distributeNotSavedAlert,
  distributeQueuedAlert,
  distributeSignature,
  type DistributeKey,
} from '@/lib/bundle-distribute-attempt';
import {
  computeDistributionPreview,
  defaultDistributeWarehouseId,
  type DistributionPreview,
} from '@/lib/bundle-distribute-preview';
import { useAuth } from '@/lib/auth-context';
import {
  HAND_OUT_EVENT_CHOICE_REQUIRED,
  eventFollowUpAfterRefusal,
  HAND_OUT_EVENT_LABEL,
  HAND_OUT_EVENT_PLACEHOLDER,
  HAND_OUT_NOT_FOR_AN_EVENT,
  NOT_FOR_AN_EVENT,
  handOutEventState,
  readOpenKitEvents,
  type KitEventCandidate,
} from '@/lib/bundle-hand-out-events';
import { showDistributeCta } from '@/lib/cta-gating';
import { bundlesGateView } from '@/lib/bundles-gate-view';
import { useNotSyncedPull } from '@/lib/use-not-synced-pull';
import { retrySavedAccess, useDrawerEntryAccess } from '@/lib/use-screen-access';
import { useEffectivePermissions } from '@/lib/use-effective-permissions';
import { useOrg } from '@/lib/use-org';
import { useRole } from '@/lib/use-role';
import {
  getBundleComponents,
  getItemById,
  listBundles,
  listWarehouses,
  type CachedBundle,
  type CachedBundleComponent,
  type CachedItem,
  type CachedWarehouse,
} from '@/lib/db-reads';
import { reportPhoneSaveFailure } from '@/lib/phone-save-report';
import { enqueue, newIdempotencyKey } from '@/lib/queue';
import { supabase } from '@/lib/supabase';
import { syncNow } from '@/lib/sync';
import { FONT, space } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';

/**
 * Where the screen is before the distribute form: still reading the cache
 * ('loading'), the read of the cached bundles threw ('failed': the phone could
 * not say whether it holds the bundle), done reading with no such bundle on
 * this phone ('missing': a link to a bundle that has not synced yet, or one
 * taken off the cache), or the bundle ('ready'). It used to spin for good when
 * the bundle was not cached, with no way back on screen, and a read that threw
 * was then said as "not on this phone".
 */
function bundleScreenState(
  bundle: CachedBundle | null,
  looked: boolean,
  failed: boolean,
): 'loading' | 'failed' | 'missing' | 'ready' {
  if (bundle) return 'ready';
  if (failed) return 'failed';
  return looked ? 'missing' : 'loading';
}

/** The cache read that threw: the cached bundles, or a part of the bundle found. */
type FailedRead = 'bundle' | 'components' | 'warehouses';

/**
 * One bundle: its components and, for a manager who may, distributing kits
 * from one warehouse, offline-capable through the outbox with the same
 * idempotency key.
 *
 * Look (redesign P5.9): the device's mode on the per-mode palette (it was
 * drawn from the light-only legacy theme and stayed light in dark mode), the
 * reference's cards and chips, Distribute as the ink button that commits the
 * work (keeping its words beside the spinner while it sends), and a warning
 * icon in place of the warning-sign glyph. Every word, gate, preview rule,
 * confirm and the queue path are unchanged.
 */
export default function BundleDetail() {
  const { c } = useTheme();
  // Liquid Glass (an inferred extension of iOS-Item.dc.html: its cards with a
  // components list): the scene, Back as a 44pt glass circle over the name,
  // the cards on the grouped glass surface, the sections under iOS headings,
  // the warehouse choices as iOS capsules. Every control, state and word stays.
  const lg = useGlass();
  const router = useRouter();
  // Distribute is a WRITE the server accepts from managers and above holding
  // bundles:distribute (0101). Staff hold the permission by default and were
  // shown a section whose Distribute the server refused; it now appears only
  // once the role is known to be manager or above (showDistributeCta, the web
  // bundle page's rule). Read-only visitors never see it.
  const perms = useEffectivePermissions();
  const { role } = useRole();
  const canDistribute = showDistributeCta(role, perms);
  const { id } = useLocalSearchParams<{ id: string }>();
  // Read and shown only for a member the side menu offers Bundles to
  // (screen-access.ts): a deep link opens nothing else, and nothing is read
  // before it is known.
  const access = useDrawerEntryAccess('/bundles');
  // Whose read it is: a read the account, the workspace, the bundle or the
  // access changed under is dropped (the effect below reads again).
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const { orgId } = useOrg();
  // The same, for Distribute: one confirmed, sent or answered after the
  // account or the workspace changed is not sent, queued or said for the
  // next one.
  const shownFor = `${userId ?? ''}:${orgId ?? ''}`;
  const shownForRef = React.useRef(shownFor);
  React.useLayoutEffect(() => {
    shownForRef.current = shownFor;
  });
  // Not synced yet for this member: a sync is asked for, with the spinner
  // while it is out (use-not-synced-pull.ts).
  const waitingForPull = useNotSyncedPull(access);
  const [bundle, setBundle] = React.useState<CachedBundle | null>(null);
  // The cache has been read for this bundle (found or not).
  const [looked, setLooked] = React.useState(false);
  // Which read threw, if one did: said on screen, never as a bundle that is
  // not on this phone, an empty Components card or a Distribute that is off
  // for no reason.
  const [failedRead, setFailedRead] = React.useState<FailedRead | null>(null);
  const [components, setComponents] = React.useState<CachedBundleComponent[]>([]);
  const [items, setItems] = React.useState<Map<string, CachedItem>>(new Map());
  const [warehouses, setWarehouses] = React.useState<CachedWarehouse[]>([]);

  const [qty, setQty] = React.useState('1');
  const [warehouseId, setWarehouseId] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  // The key of a distribution whose outcome is unknown and that is in no
  // queue (the server was not reached and the phone could not queue it):
  // trying the same request again sends the same key, so the server makes it
  // once (bundle-distribute-attempt.ts).
  const keptKey = React.useRef<DistributeKey | null>(null);

  // B162: the open events that name this kit and have no hand-out yet (null:
  // not read, or a read that did not answer), what the person chose, and
  // whether the server said an event exists that the phone had not read.
  const [eventCandidates, setEventCandidates] = React.useState<KitEventCandidate[] | null>(null);
  const [eventChoice, setEventChoice] = React.useState<string | null>(null);
  const [askedByServer, setAskedByServer] = React.useState(false);
  const loadKitEvents = React.useCallback(async () => {
    if (!id || !orgId) return;
    const readFor = `${userId ?? ''}:${orgId}:${id}`;
    const read = await readOpenKitEvents(supabase, orgId, id);
    // Another account, workspace or kit by now: not this screen's to show.
    if (readFor !== `${shownForRef.current}:${id}`) return;
    setEventCandidates(read);
  }, [id, orgId, userId]);
  React.useEffect(() => {
    if (access !== 'allowed' || !canDistribute) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a read for another kit, account or workspace starts from nothing chosen
    setEventChoice(null);
    setAskedByServer(false);
    setEventCandidates(null);
    void loadKitEvents();
  }, [access, canDistribute, loadKitEvents]);
  // The event question depends on the warehouse: a choice made for another is
  // not carried over.
  function chooseWarehouse(next: string) {
    if (next !== warehouseId) setEventChoice(null);
    setWarehouseId(next);
  }
  function askAboutEvent() {
    setAskedByServer(true);
    setEventChoice(null);
    void loadKitEvents();
  }
  const handOut = React.useMemo(
    () =>
      handOutEventState({
        candidates: eventCandidates,
        warehouseId,
        choice: eventChoice,
        askedByServer,
      }),
    [eventCandidates, warehouseId, eventChoice, askedByServer],
  );

  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!id || access !== 'allowed') return;
      // The read under way, so a throw says which one failed.
      let reading: FailedRead = 'bundle';
      try {
        const all = await listBundles();
        if (cancelled) return;
        const b = all.find((x) => x.id === id) ?? null;
        setBundle(b);
        if (!b) return;
        reading = 'components';
        const comps = await getBundleComponents(b.id);
        const itemMap = new Map<string, CachedItem>();
        for (const c of comps) {
          const item = await getItemById(c.itemId);
          if (item) itemMap.set(c.itemId, item);
        }
        if (cancelled) return;
        // The components show with their items, once every item is read: a
        // read that threw part way showed the components whose items it had
        // not read as "(deleted)".
        setComponents(comps);
        setItems(itemMap);
        reading = 'warehouses';
        const whs = await listWarehouses();
        if (cancelled) return;
        setWarehouses(whs);
        // Start on the warehouse the kit can actually be handed out from: the
        // pre-assembled kits' warehouse, else the one warehouse every component
        // sits in, else the first listed (0365 draws only from the chosen one).
        setWarehouseId(
          defaultDistributeWarehouseId({
            phantomWarehouseId: b.phantomWarehouseId,
            componentWarehouseIds: comps.map((c) => itemMap.get(c.itemId)?.warehouseId),
            warehouseIds: whs.map((w) => w.id),
          }),
        );
      } catch (e) {
        if (cancelled) return;
        console.warn('[bundle] cache read failed:', e instanceof Error ? e.message : e);
        setFailedRead(reading);
      } finally {
        if (!cancelled) setLooked(true);
      }
    })();
    return () => {
      cancelled = true;
    };
    // The account and the workspace too: a read for one is never drawn for
    // the next (the effect runs again, and this one's answer is dropped).
  }, [id, access, userId, orgId]);

  // Local preview: the same rule as distribute_bundle() since 0365 (see
  // bundle-distribute-preview.ts). Only stock in the CHOSEN warehouse counts,
  // for components and for pre-assembled kits alike, so it is recomputed
  // whenever the warehouse changes.
  const preview: DistributionPreview | null = React.useMemo(() => {
    if (!bundle) return null;
    return computeDistributionPreview({
      quantity: Number(qty),
      warehouseId,
      // The snapshot does not send the kit item's deleted_at, so a deleted
      // kit item's count still shows here; the server then builds the run
      // from components instead, or refuses it as short.
      phantom: { quantityOnHand: bundle.phantomQty, warehouseId: bundle.phantomWarehouseId },
      components: components.map((c) => {
        const item = items.get(c.itemId);
        return {
          itemId: c.itemId,
          perBundleQty: c.quantity,
          isOptional: c.isOptional,
          item: item
            ? {
                name: item.name,
                sku: item.sku,
                quantityOnHand: item.quantityOnHand,
                warehouseId: item.warehouseId,
              }
            : null,
        };
      }),
    });
  }, [bundle, components, items, qty, warehouseId]);

  async function distribute() {
    if (!bundle || !preview || !warehouseId) return;
    const n = Number(qty);
    if (!Number.isFinite(n) || n <= 0) {
      Alert.alert('Invalid quantity', 'Enter a positive number.');
      return;
    }
    // B162: an open event names this kit from this warehouse, and none is
    // chosen: the same sentence as the server's, and nothing is sent.
    if (handOut.missing) {
      Alert.alert('Could not distribute', HAND_OUT_EVENT_CHOICE_REQUIRED);
      return;
    }
    const startedFor = shownForRef.current;
    const stillHere = () => shownForRef.current === startedFor;
    const allowShortage = preview.hasShortage;
    if (allowShortage) {
      const proceed = await new Promise<boolean>((resolve) => {
        Alert.alert(
          'Distribute with shortage?',
          `${preview.totalShortageUnits} unit${preview.totalShortageUnits === 1 ? '' : 's'} short — these will be logged as shortage markers.`,
          [
            { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
            { text: 'Distribute', style: 'destructive', onPress: () => resolve(true) },
          ],
        );
      });
      if (!proceed || !stillHere()) return;
    }

    // ═══ ONE KEY FOR EVERY ATTEMPT OF THIS DISTRIBUTION (0347) ═══
    //
    // Minted BEFORE the first request and reused by the outbox replay, so the
    // server can recognise a retry. Without it, a response lost after the
    // server committed (or api()'s own 20 s timeout) meant the queued replay
    // distributed AGAIN: components drawn twice, two distribution rows. A try
    // that may have reached the server and could not be queued keeps its key
    // for the next try of the same request (docket B10).
    const signature = distributeSignature({
      bundleId: bundle.id,
      quantity: n,
      warehouseId,
      allowShortage,
      event: handOut.fields,
    });
    keptKey.current = distributeKeyFor(keptKey.current, signature, newIdempotencyKey);
    const idempotencyKey = keptKey.current.key;
    let outcomeUnknown = false;
    setBusy(true);
    try {
      // Try direct send first; fall back to queue if offline.
      await api(`/api/v1/bundles/${bundle.id}/distribute`, {
        method: 'POST',
        body: {
          quantity: n,
          warehouseId,
          allowShortage,
          notes: 'Mobile distribute',
          idempotencyKey,
          ...handOut.fields,
        },
      });
      if (!stillHere()) return;
      Alert.alert('Distributed', `Shipped ${n} kit${n === 1 ? '' : 's'}.`, [
        { text: 'OK', onPress: () => router.back() },
      ]);
    } catch (e) {
      // Another account or workspace by now: nothing is said, and nothing is
      // queued, since the queue would hold it as the account signed in now.
      if (!stillHere()) return;
      // A 4xx is the server REFUSING this request (shortage, permission,
      // archived bundle, conflict). Queueing it would replay a refusal every
      // minute forever while the operator was told it was saved — and a
      // shortage refusal would then silently distribute later once stock was
      // topped up. Show the server's message and stop.
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
        Alert.alert('Could not distribute', e.message);
        // An event was made after this phone read them: ask from now on.
        const followUp = eventFollowUpAfterRefusal(e.message);
        if (followUp === 'ask') askAboutEvent();
        // N50: that event has its hand-out now: clear the choice, read again.
        if (followUp === 'reread') {
          setEventChoice(null);
          void loadKitEvents();
        }
        return;
      }
      // Transport failure, timeout or 5xx: the server may or may not have
      // committed. Queue the SAME key so the replay is absorbed if it did.
      try {
        await enqueue(
          'distribute_bundle',
          {
            bundleId: bundle.id,
            quantity: n,
            warehouseId,
            allowShortage,
            notes: 'Mobile distribute (offline)',
            ...handOut.fields,
          },
          { idempotencyKey },
        );
      } catch (queueError) {
        // The outbox refused it (no account, or the workspace still loading)
        // or the phone's store failed. Said, where it used to escape unseen;
        // the key is kept, so trying again sends this same request. A store
        // failure is reported to the team (phone-save-report.ts).
        reportPhoneSaveFailure(queueError, 'bundle.distribute.queue');
        if (!stillHere()) return;
        outcomeUnknown = true;
        const { title, message } = distributeNotSavedAlert(e, queueError);
        Alert.alert(title, message);
        return;
      }
      void syncNow();
      if (!stillHere()) return;
      const queued = distributeQueuedAlert();
      Alert.alert(queued.title, queued.message, [{ text: 'OK', onPress: () => router.back() }]);
    } finally {
      // Sent, refused by the server, or queued: the next tap is a new request.
      if (!outcomeUnknown) keptKey.current = null;
      setBusy(false);
    }
  }

  if (!bundle || access !== 'allowed') {
    // No id at all is a bundle this phone cannot hold either. Not allowed:
    // the gate's words in place of the bundle (bundles-gate-view.ts), or its
    // spinner.
    const gate = bundlesGateView(access, waitingForPull);
    const state =
      access === 'allowed'
        ? bundleScreenState(bundle, looked || !id, failedRead === 'bundle')
        : gate.words !== null
          ? 'gate'
          : 'loading';
    return (
      <SafeAreaView
        style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}
        edges={['top']}
      >
        {lg ? <SceneBackground /> : null}
        <Stack.Screen options={{ headerShown: false }} />
        <View style={[styles.header, { borderBottomColor: c.hair }, lg && GLASS_RECORD_HEADER]}>
          <BackLink onPress={() => router.back()} />
        </View>
        {state === 'gate' ? (
          <View style={[styles.body, lg && GLASS_OPS.scroll]}>
            <Card padding={16}>
              <Body size={14.5} accessibilityRole="alert">
                {gate.words}
              </Body>
              {gate.refresh === 'reread' ? (
                <Button
                  variant="outline"
                  onPress={() => void retrySavedAccess()}
                  style={{ marginTop: space.md }}
                >
                  Try again
                </Button>
              ) : null}
            </Card>
          </View>
        ) : state === 'failed' ? (
          <View style={[styles.body, lg && GLASS_OPS.scroll]}>
            <Card padding={16}>
              <Body size={14.5} color={c.warnText} accessibilityRole="alert">
                Could not read this bundle on this phone. Go back and try again.
              </Body>
            </Card>
          </View>
        ) : state === 'missing' ? (
          <View style={[styles.body, lg && GLASS_OPS.scroll]}>
            <Card padding={16}>
              <Body size={14.5} accessibilityRole="alert">
                This bundle is not on this phone. Go back to Bundles and tap Refresh, or check back
                after the next sync.
              </Body>
            </Card>
          </View>
        ) : (
          <View style={styles.center}>
            <ActivityIndicator color={c.ink} />
            {waitingForPull ? <ItemsLoadingLine /> : null}
          </View>
        )}
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView
      style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}
      edges={['top']}
    >
      {lg ? <SceneBackground /> : null}
      <Stack.Screen options={{ headerShown: false }} />
      <View style={[styles.header, { borderBottomColor: c.hair }, lg && GLASS_RECORD_HEADER]}>
        <BackLink onPress={() => router.back()} />
        {/* The bundle's name is content: no Dynamic Type cap, as before. */}
        <Display
          size={26}
          maxFontSizeMultiplier={0}
          style={{ marginTop: lg ? 0 : 4 }}
          accessibilityRole={lg ? 'header' : undefined}
        >
          {bundle.name}
        </Display>
        {bundle.sku ? (
          <Mono size={12} color={c.ink3} style={{ marginTop: 4 }}>
            {bundle.sku}
          </Mono>
        ) : null}
      </View>

      <ScrollView
        contentContainerStyle={[styles.body, lg && GLASS_OPS.scroll, { paddingBottom: 120 }]}
      >
        {bundle.preassemblyEnabled && (
          <Card padding={16} style={{ marginBottom: space.md }}>
            <Mono size={10.5} tracking={0.12} upper color={c.ink3}>
              Pre-assembled kits
            </Mono>
            <Display size={28} maxFontSizeMultiplier={0} style={{ marginTop: 6 }}>
              {bundle.phantomQty}
            </Display>
          </Card>
        )}

        <SectionLabel>Components</SectionLabel>
        {failedRead === 'components' ? (
          <Body size={13} color={c.warnText} accessibilityRole="alert">
            Could not read this bundle&apos;s components on this phone. Go back and try again.
          </Body>
        ) : null}
        {/* One card, a hairline between components (the reference's list). */}
        {components.length > 0 ? (
          <Card>
            {components.map((comp, i) => {
              const item = items.get(comp.itemId);
              return (
                <View key={comp.itemId}>
                  {i > 0 ? <Hair /> : null}
                  <View style={styles.compRow}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Body size={14} color={c.ink} style={{ fontFamily: FONT.display }}>
                        {item?.name ?? '(deleted)'}
                      </Body>
                      <Mono size={11.5} color={c.ink3} style={{ marginTop: 2 }}>
                        {item?.sku ?? '—'}
                      </Mono>
                    </View>
                    <Mono size={14} color={c.ink}>
                      ×{comp.quantity}
                    </Mono>
                    {comp.isOptional ? <Pill dot={false}>opt</Pill> : null}
                  </View>
                </View>
              );
            })}
          </Card>
        ) : null}

        {canDistribute ? (
          <>
            <SectionLabel>Distribute</SectionLabel>
            <Card padding={16}>
              {/* What is typed is content, so it grows with the text size as
                  this box always did: 0 lifts the shared Field's 24pt cap. */}
              <Field
                label="Quantity"
                accessibilityLabel="Quantity"
                keyboardType="numeric"
                value={qty}
                onChangeText={setQty}
                maxFontSizeMultiplier={0}
              />

              <Mono size={10} tracking={0.12} upper color={c.ink3} style={{ marginTop: space.md }}>
                Warehouse
              </Mono>
              {/* No warehouse to choose, so Distribute stays off: say why. */}
              {failedRead === 'warehouses' ? (
                <Body
                  size={13}
                  color={c.warnText}
                  accessibilityRole="alert"
                  style={{ marginTop: 6 }}
                >
                  Could not read the warehouses on this phone. Go back and try again.
                </Body>
              ) : null}
              <View style={styles.whRow}>
                {warehouses.map((w) => {
                  const active = w.id === warehouseId;
                  return (
                    <Pressable
                      key={w.id}
                      onPress={() => chooseWarehouse(w.id)}
                      // A choice: VoiceOver hears its name and whether it is
                      // the one chosen (it heard neither).
                      accessibilityRole="button"
                      accessibilityLabel={w.name}
                      accessibilityState={{ selected: active }}
                      style={({ pressed }) => [
                        styles.whBtn,
                        {
                          borderColor: active ? c.ink : c.hair2,
                          backgroundColor: active ? c.ink : c.sunk,
                          opacity: pressed ? 0.85 : 1,
                        },
                        // Liquid Glass: the iOS capsule (the chosen one in ink).
                        lg && glassChip(lg, active),
                      ]}
                    >
                      <Text
                        style={[
                          styles.whLabel,
                          { color: active ? c.paper : c.ink },
                          lg && glassChipLabel(lg, active),
                        ]}
                      >
                        {w.name}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {handOut.asked ? (
                <>
                  {/* B162: which event this hand-out is for. A choice, so
                      VoiceOver hears each name and which one is chosen. */}
                  <Mono size={10} tracking={0.12} upper color={c.ink3} style={{ marginTop: space.md }}>
                    {HAND_OUT_EVENT_LABEL}
                  </Mono>
                  {eventChoice === null || handOut.missing ? (
                    <Body size={13} color={c.ink3} style={{ marginTop: 6 }}>
                      {HAND_OUT_EVENT_PLACEHOLDER}
                    </Body>
                  ) : null}
                  <View style={styles.whRow}>
                    {[
                      ...handOut.events.map((ev) => ({
                        value: ev.id,
                        label: `${ev.title} — ${new Date(ev.startsAt).toLocaleDateString(undefined, {
                          month: 'short',
                          day: 'numeric',
                        })}`,
                      })),
                      { value: NOT_FOR_AN_EVENT, label: HAND_OUT_NOT_FOR_AN_EVENT },
                    ].map((opt) => {
                      const active = !handOut.missing && opt.value === eventChoice;
                      return (
                        <Pressable
                          key={opt.value}
                          onPress={() => setEventChoice(opt.value)}
                          accessibilityRole="button"
                          accessibilityLabel={opt.label}
                          accessibilityState={{ selected: active }}
                          style={({ pressed }) => [
                            styles.whBtn,
                            {
                              borderColor: active ? c.ink : c.hair2,
                              backgroundColor: active ? c.ink : c.sunk,
                              opacity: pressed ? 0.85 : 1,
                            },
                            lg && glassChip(lg, active),
                          ]}
                        >
                          <Text
                            style={[
                              styles.whLabel,
                              { color: active ? c.paper : c.ink },
                              lg && glassChipLabel(lg, active),
                            ]}
                          >
                            {opt.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </>
              ) : null}

              {preview && (
                <View
                  style={[
                    styles.preview,
                    preview.hasShortage
                      ? { backgroundColor: c.warnWash, borderColor: c.warnWash }
                      : { backgroundColor: c.sunk, borderColor: c.hair },
                  ]}
                >
                  {preview.fromPhantom > 0 && (
                    <Body size={13} color={c.ink}>
                      {preview.fromPhantom} kit{preview.fromPhantom === 1 ? '' : 's'} from
                      pre-assembled stock
                    </Body>
                  )}
                  {preview.fromComponents > 0 && (
                    <Body size={13} color={c.ink}>
                      {preview.fromComponents} kit{preview.fromComponents === 1 ? '' : 's'} from
                      individual components
                    </Body>
                  )}
                  {preview.hasShortage && (
                    <View style={styles.shortRow}>
                      <TriangleAlert size={14} color={c.warnText} strokeWidth={2} />
                      <Body size={13} color={c.warnText} style={styles.shortText}>
                        {preview.totalShortageUnits} unit
                        {preview.totalShortageUnits === 1 ? '' : 's'} short
                      </Body>
                    </View>
                  )}
                </View>
              )}

              {/* Distributing commits the work: the ink button (the
                  redesign's button rule). Its words stay beside the spinner
                  while it sends, so VoiceOver still hears what it is. */}
              <Button
                block
                onPress={distribute}
                disabled={busy || !warehouseId}
                leading={busy ? <ActivityIndicator color={c.paper} /> : undefined}
                style={{ marginTop: space.md }}
              >
                {preview?.hasShortage ? 'Distribute with shortage' : 'Distribute'}
              </Button>
            </Card>
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

/** "← Back": a button named Back in a frame at least 44pt tall, the one Back
 *  every state of this screen draws (it used to show only a spinner while the
 *  cache was read). */
function BackLink({ onPress }: { onPress: () => void }) {
  const { c } = useTheme();
  // Liquid Glass: Back as the 44pt glass circle (the same button and name).
  const lg = useGlass();
  return (
    <Pressable
      onPress={onPress}
      style={[styles.backBtn, lg && GLASS_RECORD_BACK]}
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
}

/** A section's label: the reference's muted uppercase line. */
function SectionLabel({ children }: { children: React.ReactNode }) {
  const { c } = useTheme();
  // Liquid Glass: an iOS section heading (.ios-h, 20/25 700), 4pt in.
  const lg = useGlass();
  if (lg) return <GlassHeading style={GLASS_SECTION_HEADING}>{children}</GlassHeading>;
  return (
    <Mono size={11} tracking={0.12} upper color={c.ink3} style={styles.section}>
      {children}
    </Mono>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  header: {
    paddingHorizontal: space.md,
    paddingTop: space.sm,
    paddingBottom: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  // "← Back" is a button in a frame at least 44pt tall (it was the 25pt
  // text). The frame takes the header's 8pt top padding and the title's 4pt
  // gap (marginBottom -4), so the title sits about 7pt lower, nothing overlaps.
  backBtn: {
    minHeight: 44,
    minWidth: 44,
    justifyContent: 'center',
    alignSelf: 'flex-start',
    marginTop: -space.sm,
    marginBottom: -4,
  },
  backText: { fontFamily: FONT.display, fontSize: 14 },
  body: { padding: space.md },
  section: { marginTop: space.md, marginBottom: space.sm },
  compRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
  },
  whRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: 6 },
  // A warehouse choice: the reference's chip (radius 8), at least the 44pt
  // iOS minimum and growing with its words (minHeight, never height).
  whBtn: {
    minHeight: 44,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    justifyContent: 'center',
  },
  whLabel: { fontFamily: FONT.display, fontSize: 13 },
  preview: {
    marginTop: space.md,
    padding: space.md,
    borderRadius: 10,
    borderWidth: 1,
    gap: 2,
  },
  shortRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  shortText: { flexShrink: 1, fontFamily: FONT.displaySemi },
});
