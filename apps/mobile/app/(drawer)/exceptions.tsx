import { useNetworkState } from 'expo-network';
import { type Href, useFocusEffect, useNavigation, useRouter } from 'expo-router';
import { AlertTriangle, ArrowLeft, Menu } from 'lucide-react-native';
import * as React from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
  ActivityIndicator,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  EXCEPTION_ALL_CLEAR_BODY,
  EXCEPTION_ALL_CLEAR_TITLE,
  EXCEPTION_FIRST_CHECK_PENDING_COPY,
  EXCEPTION_LIST_UNAVAILABLE_COPY,
  EXCEPTION_NONE_RESOLVED_COPY,
  EXCEPTION_RESOLVED_WINDOW_DAYS,
  EXCEPTION_RULES,
  exceptionCheckedAtCopy,
  describeOccurrence,
  exceptionCheckNowCopy,
  exceptionUncheckedRulesCopy,
  exceptionUnrecognizedCopy,
  groupOccurrences,
  occurrenceState,
  occurrenceStateLabel,
  RECOUNT_OFFLINE_COPY,
  recountOutcomeCopy,
  recountSelectedLabel,
  recountSelectionProblem,
  escalationBadgeCopy,
  recurrenceBadge,
  type ExceptionRuleMeta,
  type OccurrenceState,
} from '@stockpilot/core';

import { ExceptionRecountSheet } from '@/components/exception-recount-sheet';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { CheckboxMark } from '@/components/ui/checkbox';
import { Pill } from '@/components/ui/pill';
import { IconChip } from '@/components/ui/row';
import { Body, Display, Em, Eyebrow, Mono } from '@/components/ui/text';
import { GlassSubline } from '@/components/ui/glass/parts';
import { glassSegLabel, glassSegment, glassSegTrack } from '@/components/ui/glass/primitive-styles';
import { SceneBackground } from '@/components/ui/glass/scene-background';
import { GLASS_LIST } from '@/components/ui/glass/screens/list';
import { GLASS_FOOT_BAR, GLASS_TABS_WRAP, GlassFootBackdrop } from '@/components/ui/glass/screens/ops';
import { useGlass } from '@/components/ui/glass/use-glass';
import { useAuth } from '@/lib/auth-context';
import { fontScaleKey } from '@/lib/dynamic-type-layout';
import {
  EXCEPTIONS_OFFLINE_NOTHING_LOADED_COPY,
  describeExceptionsRequestError,
  exceptionTimeLabel,
  isOfflineState,
  listExceptions,
  offlineAsOfCopy,
  recalledList,
  rememberList,
  requestExceptionCheck,
  type ExceptionListStatus,
  type MobileExceptionList,
  type MobileExceptionOccurrence,
} from '@/lib/exceptions-api';
import { FONT, TYPE_CEILING, capTo } from '@/lib/theme';
import { useOrg } from '@/lib/use-org';
import { useTheme } from '@/lib/use-theme';

/** The iOS minimum tap target, in points. */
const MIN_TAP = 44;

/**
 * Exceptions: the native twin of the web /dashboard/exceptions page (F1-1).
 *
 * What it shows is STORED state: the system checks every organization every
 * 15 minutes and after each posted or cancelled count, and this screen reads
 * the result through GET /api/v1/exceptions (the same service the web page
 * renders). It never runs a check itself. "Checked at" says when the last one
 * ran; before the first one it says so, and it never shows the all-clear
 * state for a check that has not run or could not complete.
 *
 * A failed read is an error on screen, never an empty list. Offline, the list
 * this app session last loaded is shown "as of" the time it arrived; with none
 * loaded, the screen says it needs a connection. Words come from core
 * (describeOccurrence, occurrenceStateLabel, the EXCEPTION_* copy), so the phone
 * and the browser read the same for the same row, and times are printed in the
 * org's time zone (the server sends it), as the web prints them.
 *
 * Rows of a rule this build cannot word (a newer server's rule, while this
 * bundle waits for its OTA) are counted, never silently dropped: while any
 * exist, or any check could not complete, the all-clear state is withheld.
 *
 * RECOUNT SELECTED (F1-2). A reader the server says may start recounts
 * (list.canRecount) gets Select on the Open tab; only rows whose own
 * canRecount is true can be picked, and "Recount selected (n)" opens the
 * recount sheet. Starting one needs a connection: offline the button is
 * disabled with the reason. The selection belongs to the workspace and tab it
 * was made on, so switching either never carries it over.
 */

/** What the screen shows. `key` is the workspace and tab it answers for: a
 *  view for any other key is never shown (the screen shows loading until the
 *  current key's answer lands), so switching tab or workspace can never
 *  flash the previous list under the new heading. */
type View_ =
  | { kind: 'loading'; key: string }
  | { kind: 'live'; key: string; list: MobileExceptionList; receivedAt: string }
  | { kind: 'remembered'; key: string; list: MobileExceptionList; receivedAt: string; banner: string }
  | { kind: 'error'; key: string; message: string };

type ListItem =
  | { type: 'group'; key: string; meta: ExceptionRuleMeta; count: number }
  | { type: 'row'; key: string; occurrence: MobileExceptionOccurrence; title: string; detail: string };

export default function ExceptionsScreen() {
  const { c } = useTheme();
  // Liquid Glass (an inferred extension of Routes-Gallery-1's exceptions panel
  // as an iOS list): the scene, the glass nav, the large title over its line,
  // Open / Resolved as the iOS segmented control, the rows as grouped glass
  // cards and the recount bar floating on glass. Every control and word stays.
  const lg = useGlass();
  const router = useRouter();
  const navigation = useNavigation();
  const { orgId } = useOrg();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const offline = isOfflineState(useNetworkState());
  // A live text-size change left the buttons, the title, the tabs, the notes,
  // the rows and the recount bar at their old measured size with the text
  // drawn at the new one, so they clipped until the screen was opened again
  // (the same stale measurement as docket B10, React Native's). What is laid
  // out at one size carries this key, so a new size remounts and measures it
  // afresh. The list keeps its place; the tab and the selection are this
  // screen's state, and nothing is read again.
  const { fontScale } = useWindowDimensions();
  const scaleKey = fontScaleKey(fontScale);

  const [status, setStatus] = React.useState<ExceptionListStatus>('open');
  const [stored, setView] = React.useState<View_>({ kind: 'loading', key: '' });
  const viewKey = `${orgId ?? ''}:${status}`;
  const [refreshing, setRefreshing] = React.useState(false);
  const [checkNote, setCheckNote] = React.useState<string | null>(null);
  const [checking, setChecking] = React.useState(false);
  const seqRef = React.useRef(0);
  // The recount selection, for the workspace and tab it was made on only.
  const [selection, setSelection] = React.useState<{ key: string; selecting: boolean; ids: ReadonlySet<string> }>(
    { key: '', selecting: false, ids: new Set() },
  );
  const selecting = selection.key === viewKey && selection.selecting;
  const picked: ReadonlySet<string> = selection.key === viewKey ? selection.ids : new Set();
  const [recountOpen, setRecountOpen] = React.useState(false);

  const load = React.useCallback(async () => {
    // Offline there is nothing to ask; the view below is derived instead.
    if (!orgId || offline) return;
    const key = `${orgId}:${status}`;
    const seq = ++seqRef.current;
    try {
      const list = await listExceptions(status);
      if (seq !== seqRef.current) return;
      if (list.organizationId !== orgId) {
        setView({
          kind: 'error',
          key,
          message:
            'The server answered for a different workspace. Pull down to refresh, or switch workspace from the menu.',
        });
        return;
      }
      const receivedAt = new Date();
      rememberList(userId, orgId, list, receivedAt);
      setView({ kind: 'live', key, list, receivedAt: receivedAt.toISOString() });
    } catch (e) {
      if (seq !== seqRef.current) return;
      // Worded by status for a 429 or 5xx, so a bare code never shows.
      const message = describeExceptionsRequestError(e, 'Pull down to try again.');
      // A failed read is never an empty list. A list this session loaded
      // earlier stays readable under the failure, labelled with its time.
      const kept = recalledList(userId, orgId, status);
      setView(
        kept
          ? {
              kind: 'remembered',
              key,
              list: kept.list,
              receivedAt: kept.receivedAt,
              banner: `${EXCEPTION_LIST_UNAVAILABLE_COPY} Showing the list as of ${exceptionTimeLabel(kept.receivedAt, kept.list.timeZone)}.`,
            }
          : { kind: 'error', key, message: `${EXCEPTION_LIST_UNAVAILABLE_COPY} ${message}` },
      );
    }
  }, [orgId, userId, status, offline]);

  // Runs on focus (coming back from an exception after acknowledging it shows
  // the new state) and again on a tab, workspace or network change while
  // focused: reconnecting refreshes the list, and going offline switches to
  // the remembered one. One read; it never runs a check.
  useFocusEffect(
    React.useCallback(() => {
      void load();
    }, [load]),
  );

  // What the screen shows. Offline it is DERIVED, never fetched: the list this
  // screen last loaded (or, on a fresh open, the one this session remembered)
  // "as of" its time, or a plain "needs a connection". Never an empty list.
  let view: View_;
  if (offline) {
    const own =
      (stored.kind === 'live' || stored.kind === 'remembered') && stored.key === viewKey
        ? { list: stored.list, receivedAt: stored.receivedAt }
        : null;
    const kept = own ?? recalledList(userId, orgId, status);
    view = kept
      ? {
          kind: 'remembered',
          key: viewKey,
          list: kept.list,
          receivedAt: kept.receivedAt,
          banner: offlineAsOfCopy(kept.receivedAt, kept.list.timeZone),
        }
      : { kind: 'error', key: viewKey, message: EXCEPTIONS_OFFLINE_NOTHING_LOADED_COPY };
  } else {
    view = stored.key === viewKey ? stored : { kind: 'loading', key: viewKey };
  }

  async function refresh() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }

  async function checkNow() {
    setChecking(true);
    setCheckNote(null);
    try {
      const res = await requestExceptionCheck();
      // Core words it, so the phone and the web say the same thing.
      setCheckNote(exceptionCheckNowCopy(res));
    } catch (e) {
      setCheckNote(describeExceptionsRequestError(e, 'Could not start a check. Try again.'));
    } finally {
      setChecking(false);
    }
  }

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };
  const openDrawer = () => (navigation as { openDrawer?: () => void }).openDrawer?.();

  const list = view.kind === 'live' || view.kind === 'remembered' ? view.list : null;
  const items = list ? listItems(list) : [];
  const timeZone = list?.timeZone ?? null;
  // The same sentence the web banner shows (core). Null when every check
  // completed; a rule this build cannot name counts as not completed.
  const unchecked = list?.syncState
    ? exceptionUncheckedRulesCopy(
        [...new Set([...list.syncState.failedRules, ...list.syncState.truncatedRules])].map(
          (r) => EXCEPTION_RULES[r].label,
        ),
        list.syncState.unrecognizedUncheckedRules,
      )
    : null;
  // Open rows this build cannot word: shown as a count, never as all clear.
  const unrecognized = list && list.status === 'open' ? exceptionUnrecognizedCopy(list.unrecognized) : null;
  // Multi-select recount: a reader who may start recounts, on the Open tab,
  // with at least one row a recount can settle.
  const canSelect =
    !!list && list.status === 'open' && list.canRecount && list.occurrences.some((o) => o.canRecount);
  const pickedCount = picked.size;
  const recountReason = recountSelectionProblem(pickedCount) ?? (offline ? RECOUNT_OFFLINE_COPY : null);

  function toggleSelecting() {
    setSelection((prev) =>
      prev.key === viewKey && prev.selecting
        ? { key: viewKey, selecting: false, ids: new Set() }
        : { key: viewKey, selecting: true, ids: new Set() },
    );
  }

  function togglePicked(id: string) {
    setSelection((prev) => {
      const ids = new Set(prev.key === viewKey ? prev.ids : []);
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      return { key: viewKey, selecting: true, ids };
    });
  }

  return (
    <View style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}>
      {lg ? <SceneBackground /> : null}
      <SafeAreaView edges={['top']} style={{ backgroundColor: lg ? 'transparent' : c.paper }}>
        <View style={lg ? GLASS_LIST.nav : styles.topbar}>
          <View style={lg ? GLASS_LIST.navGroup : styles.chips}>
            <IconChip icon={ArrowLeft} onPress={goBack} accessibilityLabel="Back" minTap />
            <IconChip icon={Menu} onPress={openDrawer} accessibilityLabel="Open menu" minTap />
          </View>
          <View
            key={`actions-${scaleKey}`}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
          >
            {canSelect ? (
              <Button size="sm" variant="outline" onPress={toggleSelecting}>
                {selecting ? 'Done' : 'Select'}
              </Button>
            ) : null}
            {list?.canCheckNow ? (
              <Button
                size="sm"
                variant="outline"
                disabled={checking || offline}
                onPress={() => void checkNow()}
              >
                {checking ? 'Starting...' : 'Check now'}
              </Button>
            ) : null}
          </View>
        </View>
        <View key={`head-${scaleKey}`} style={lg ? GLASS_LIST.head : styles.head}>
          {/* Liquid Glass says the eyebrow's words under the title (.ios-sub). */}
          {lg ? null : (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <AlertTriangle size={16} color={c.ink3} strokeWidth={1.5} />
              <Eyebrow>INVENTORY · EXCEPTIONS</Eyebrow>
            </View>
          )}
          <Display
            size={lg ? 34 : 32}
            style={lg ? GLASS_LIST.title : { marginTop: 12 }}
            accessibilityRole={lg ? 'header' : undefined}
          >
            Exceptions{lg ? null : <Em>.</Em>}
          </Display>
          {lg ? <GlassSubline style={GLASS_LIST.sub}>Inventory · Exceptions</GlassSubline> : null}
        </View>
        {/* Open / Resolved as the reference's segmented switch: a recessed
            track with the chosen tab on the card colour, ringed in muted ink
            (3:1 or more on the track in both modes), its words in ink. Each
            tab is a 44pt target (they were 22pt pills); the same buttons,
            words and selected state. */}
        <View key={`tabs-${scaleKey}`} style={lg ? GLASS_TABS_WRAP : styles.tabsWrap}>
          <View style={[styles.tabs, { backgroundColor: c.sunk }, lg && glassSegTrack(lg)]}>
            <StatusTab label="Open" active={status === 'open'} onPress={() => setStatus('open')} />
            <StatusTab
              label={`Resolved, last ${EXCEPTION_RESOLVED_WINDOW_DAYS} days`}
              active={status === 'resolved'}
              onPress={() => setStatus('resolved')}
            />
          </View>
        </View>
      </SafeAreaView>

      {view.kind === 'loading' ? (
        <ActivityIndicator color={c.ink3} style={{ marginTop: 32 }} />
      ) : view.kind === 'error' ? (
        <View
          key={`error-${scaleKey}`}
          style={{ paddingHorizontal: lg ? 16 : 20, marginTop: 12 }}
        >
          <Card padding={16}>
            <Body size={14.5} accessibilityRole="alert">
              {view.message}
            </Body>
            <View style={{ marginTop: 14, alignSelf: 'flex-start' }}>
              <Button variant="outline" size="sm" onPress={() => void refresh()}>
                Try again
              </Button>
            </View>
          </Card>
        </View>
      ) : (
        <FlatList
          data={list!.syncState === null ? [] : items}
          keyExtractor={(i) => i.key}
          contentContainerStyle={lg ? [styles.list, GLASS_LIST.list] : styles.list}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={c.ink} />}
          ListHeaderComponent={
            <View key={`header-${scaleKey}`} style={{ gap: 10, marginBottom: 6 }}>
              {view.kind === 'remembered' ? (
                <Card padding={12}>
                  <Body size={13.5} accessibilityRole="alert">
                    {view.banner}
                  </Body>
                </Card>
              ) : null}
              {checkNote ? (
                <Body size={13} muted>
                  {checkNote}
                </Body>
              ) : null}
              {list!.syncState === null ? (
                <Card padding={14}>
                  <Body size={14}>{EXCEPTION_FIRST_CHECK_PENDING_COPY}</Body>
                </Card>
              ) : (
                <Body size={12.5} muted>
                  {exceptionCheckedAtCopy(exceptionTimeLabel(list!.syncState.lastSyncedAt, timeZone))}
                </Body>
              )}
              {unchecked ? (
                <Card padding={12}>
                  <Body size={13.5} accessibilityRole="alert">
                    {unchecked}
                  </Body>
                </Card>
              ) : null}
              {list!.syncState !== null && unrecognized ? (
                <Card padding={12}>
                  <Body size={13.5}>{unrecognized}</Body>
                </Card>
              ) : null}
              {list!.truncated ? (
                <Body size={12.5} muted>
                  {`Showing the first ${list!.occurrences.length} exceptions. There are more; the web page lists the same set.`}
                </Body>
              ) : null}
            </View>
          }
          ListEmptyComponent={
            // Never the all-clear while a check could not complete or an
            // open row could not be shown: either way something is unknown
            // or open.
            list!.syncState === null || unchecked !== null || unrecognized !== null ? null : (
              <View key={`empty-${scaleKey}`} style={styles.empty}>
                <Display size={18}>
                  {status === 'open' ? EXCEPTION_ALL_CLEAR_TITLE : 'Nothing resolved'}
                </Display>
                <Body muted style={{ marginTop: 6, textAlign: 'center', maxWidth: 320 }}>
                  {status === 'open' ? EXCEPTION_ALL_CLEAR_BODY : EXCEPTION_NONE_RESOLVED_COPY}
                </Body>
              </View>
            )
          }
          renderItem={({ item }) =>
            item.type === 'group' ? (
              <GroupHeader key={`row-${scaleKey}`} meta={item.meta} count={item.count} />
            ) : (
              <OccurrenceRow
                key={`row-${scaleKey}`}
                occurrence={item.occurrence}
                title={item.title}
                detail={item.detail}
                state={occurrenceState(
                  {
                    resolvedAt: item.occurrence.resolvedAt,
                    resolvedReason: item.occurrence.resolvedReason,
                    confirmedAs: item.occurrence.confirmation?.as ?? null,
                    acknowledgedAt: item.occurrence.acknowledgedAt,
                    acknowledgedBy: item.occurrence.acknowledgedBy?.id ?? null,
                    recount: item.occurrence.recount,
                  },
                  list!.syncState?.lastEvaluatedAt ?? null,
                )}
                timeZone={timeZone}
                selecting={selecting && canSelect && item.occurrence.canRecount}
                picked={picked.has(item.occurrence.id)}
                onPress={() =>
                  selecting && canSelect && item.occurrence.canRecount
                    ? togglePicked(item.occurrence.id)
                    : router.push(`/exceptions/${item.occurrence.id}` as Href)
                }
              />
            )
          }
        />
      )}

      {selecting && canSelect ? (
        <SafeAreaView
          key={`select-bar-${scaleKey}`}
          edges={['bottom']}
          style={[
            styles.selectBar,
            { backgroundColor: c.card, borderTopColor: c.hair },
            // Liquid Glass: the floating glass bar (.item-actions), 16 in.
            lg && GLASS_FOOT_BAR,
          ]}
        >
          {lg ? <GlassFootBackdrop /> : null}
          <Body size={13.5} muted>
            {pickedCount === 0
              ? 'Tap the exceptions a count can settle to recount them together.'
              : `${pickedCount} selected`}
          </Body>
          {pickedCount > 0 && recountReason ? (
            <Body size={13} color={c.ink3}>
              {recountReason}
            </Body>
          ) : null}
          <Button block disabled={recountReason !== null} onPress={() => setRecountOpen(true)}>
            {recountSelectedLabel(pickedCount)}
          </Button>
        </SafeAreaView>
      ) : null}

      <ExceptionRecountSheet
        visible={recountOpen}
        title={`Recount ${pickedCount} exception${pickedCount === 1 ? '' : 's'}`}
        occurrenceIds={[...picked]}
        orgId={orgId ?? null}
        online={!offline}
        timeZone={timeZone}
        onClose={() => setRecountOpen(false)}
        onDone={() => {
          setRecountOpen(false);
          setSelection({ key: viewKey, selecting: false, ids: new Set() });
          // Re-read, so the rows show their recount.
          void load();
        }}
        onOpenCount={(cycleCountId) => {
          setRecountOpen(false);
          setSelection({ key: viewKey, selecting: false, ids: new Set() });
          router.push(`/cycle-count/${cycleCountId}` as Href);
        }}
      />
    </View>
  );
}

/** The Open list grouped like the web page (core groupOccurrences); the
 *  Resolved list newest first, as the server ordered it. */
function listItems(list: MobileExceptionList): ListItem[] {
  if (list.status === 'resolved') {
    return list.occurrences.map((o) => {
      const d = describeOccurrence(o.rule, o.facts, {
        itemName: o.item?.name ?? null,
        conditionSince: o.conditionSince,
        asOf: o.resolvedAt ?? new Date(),
      });
      return { type: 'row', key: o.id, occurrence: o, title: d.title, detail: d.detail };
    });
  }
  const out: ListItem[] = [];
  for (const g of groupOccurrences(list.occurrences)) {
    out.push({ type: 'group', key: `group:${g.meta.rule}`, meta: g.meta, count: g.rows.length });
    for (const r of g.rows) {
      out.push({
        type: 'row',
        key: r.occurrence.id,
        occurrence: r.occurrence,
        title: r.description.title,
        detail: r.description.detail,
      });
    }
  }
  return out;
}

function GroupHeader({ meta, count }: { meta: ExceptionRuleMeta; count: number }) {
  return (
    <View style={{ marginTop: 10, gap: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <Body size={15} style={{ fontFamily: FONT.display, flexShrink: 1 }}>
          {meta.label}
        </Body>
        <Pill status={meta.severity === 'critical' ? 'crit' : 'warn'} dot={false}>
          {meta.severity === 'critical' ? 'Critical' : 'Warning'}
        </Pill>
        <Mono size={12}>{String(count)}</Mono>
      </View>
      <Body size={13} muted>
        {meta.action}
      </Body>
    </View>
  );
}

/** The tabs' words are control chrome: the shared Button's ceiling, with the
 *  tab growing with them (minHeight, never height). */
const TAB_LABEL_CAP = capTo(13, TYPE_CEILING.control);

function StatusTab({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  // Liquid Glass: an iOS segment; the chosen one keeps Classic's ink-3 ring.
  const lg = useGlass();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      style={({ pressed }) => [
        styles.tab,
        {
          backgroundColor: active ? c.card : 'transparent',
          borderColor: active ? c.ink3 : 'transparent',
          opacity: pressed ? 0.7 : 1,
        },
        lg && glassSegment(lg, active),
      ]}
    >
      <Body
        size={lg ? 14 : 13}
        // Liquid Glass: every segment's words in ink (.ios-seg > button).
        color={lg ? c.ink : active ? c.ink : c.ink3}
        maxFontSizeMultiplier={TAB_LABEL_CAP}
        style={[
          { fontFamily: active ? FONT.displaySemi : FONT.display, textAlign: 'center' },
          lg && glassSegLabel(lg),
        ]}
      >
        {label}
      </Body>
    </Pressable>
  );
}

function statePillTone(state: OccurrenceState): 'default' | 'ok' | 'warn' {
  if (state.kind === 'resolved') return 'ok';
  if (state.kind === 'open') return 'warn';
  return 'default';
}

function OccurrenceRow({
  occurrence: o,
  title,
  detail,
  state,
  timeZone,
  selecting = false,
  picked = false,
  onPress,
}: {
  occurrence: MobileExceptionOccurrence;
  title: string;
  detail: string;
  state: OccurrenceState;
  timeZone: string | null;
  /** In select mode and this row can be recounted: a tap picks it. */
  selecting?: boolean;
  picked?: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  const lg = useGlass();
  const recurred = recurrenceBadge(o.recurrenceIndex);
  // What the linked recount has come to so far.
  const recountNote =
    o.recount && (state.kind === 'recount_in_progress' || state.kind === 'rechecking')
      ? recountOutcomeCopy(o.recount.outcome)
      : null;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole={selecting ? 'checkbox' : 'button'}
      accessibilityState={selecting ? { checked: picked } : undefined}
      style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
    >
      {/* A picked card takes the accent wash, as a picked Items or Books row
          does (DESIGN-SPEC 6.21); the box is the cue that is not colour. */}
      <Card
        padding={14}
        style={
          picked && selecting
            ? // Liquid Glass: a picked row on the selection fill (--sel-fill).
              { backgroundColor: lg ? lg.g.selFill : c.accentWash }
            : undefined
        }
      >
        {selecting ? (
          // The shared checkbox (P2.5b), drawn only while selecting: the card
          // is the press target and VoiceOver's checkbox, so it draws the
          // mark alone. Its clear edge is ink4 (3:1 or more on the card in
          // both modes; the hand-drawn box's hairline edge was 1.1 to 1.3:1).
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 }}>
            <CheckboxMark checked={picked} />
            <Body size={13} muted>
              {picked ? 'Selected for a recount' : 'Tap to select for a recount'}
            </Body>
          </View>
        ) : null}
        {o.reference ? (
          <Mono size={11} color={c.ink3}>
            {o.reference}
          </Mono>
        ) : null}
        <Body size={15.5} color={c.ink} style={{ marginTop: 4, fontFamily: FONT.display }}>
          {title}
        </Body>
        <Body size={13.5} muted style={{ marginTop: 2 }}>
          {detail}
        </Body>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
          <Pill status={statePillTone(state)} dot={false}>
            {occurrenceStateLabel(state)}
          </Pill>
          {recurred ? (
            <Pill status="default" dot={false}>
              {recurred}
            </Pill>
          ) : null}
          {/* F1-5: every reader of an escalated exception sees its request's
              handle, and "(request cancelled)" once it is (the server tells
              every reader that). Nothing else about the request. */}
          {o.escalation ? (
            <Pill status="default" dot={false}>
              {escalationBadgeCopy(o.escalation.reference, o.escalation.requestCancelled)}
            </Pill>
          ) : null}
        </View>
        {recountNote ? (
          <Body size={13} muted style={{ marginTop: 6 }}>
            {recountNote}
          </Body>
        ) : null}
        <Mono size={11} color={c.ink3} style={{ marginTop: 8 }}>
          {o.resolvedAt
            ? `Resolved ${exceptionTimeLabel(o.resolvedAt, timeZone)}`
            : o.presentWhenTrackingBegan
              ? 'Already present when tracking began'
              : `First seen ${exceptionTimeLabel(o.firstSeenAt, timeZone)}`}
        </Mono>
      </Card>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  // The chips' 44pt frames (IconChip minTap) are 3pt wider than the 38pt chip
  // on every side: the chip group takes 3pt off the bar's left padding
  // (marginLeft; the right padding stays 12 for Select and Check now), the gap
  // between the chips 6pt (8 -> 2), the bar and the head 3pt off their tops,
  // so the chips, the buttons and the title sit where they did.
  topbar: {
    paddingHorizontal: 12,
    paddingTop: 5,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  chips: { flexDirection: 'row', alignItems: 'center', gap: 2, marginLeft: -3 },
  head: { paddingHorizontal: 20, paddingTop: 9, paddingBottom: 4 },
  tabsWrap: { paddingHorizontal: 20, paddingTop: 14 },
  // The segmented track: padding 3, radius 10 (DESIGN-SPEC 6.5, the phone's
  // segments), the tabs sharing its width.
  tabs: {
    flexDirection: 'row',
    gap: 4,
    padding: 3,
    borderRadius: 10,
  },
  tab: {
    flex: 1,
    minHeight: MIN_TAP,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  list: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 32, gap: 10 },
  empty: { paddingTop: 36, paddingHorizontal: 24, alignItems: 'center' },
  // Pinned under the list in select mode. Its height follows its text (it is
  // not absolutely positioned), so larger text sizes push the list up instead
  // of covering it.
  selectBar: {
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 12,
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
