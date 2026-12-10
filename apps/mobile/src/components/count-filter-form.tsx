import { useNetworkState } from 'expo-network';
import { useRouter } from 'expo-router';
import * as React from 'react';
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  Pressable,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';

import { countFilterTypesLabel, randomRequestUuid, type CountFilterTypes } from '@stockpilot/core';

import { Button } from '@/components/ui/button';
import { Card, Hair } from '@/components/ui/card';
import { Body, Mono } from '@/components/ui/text';
import { api } from '@/lib/api';
import {
  COUNT_FILTER_ANY_QUANTITY_LABEL,
  COUNT_FILTER_ITEMS_ONLY_HELP,
  COUNT_FILTER_LESS_THAN_LABEL,
  COUNT_FILTER_NO_WAREHOUSES_COPY,
  COUNT_FILTER_QUANTITY_HELP,
  COUNT_FILTER_QUANTITY_LABEL,
  COUNT_FILTER_SHOW_MORE_LABEL,
  COUNT_FILTER_TYPES_LABEL,
  COUNT_FILTER_UNITS_LABEL,
  COUNT_FILTER_WAREHOUSES_FAILED_COPY,
  COUNT_FILTER_WAREHOUSES_LOADING_COPY,
  COUNT_FILTER_WAREHOUSE_HELP,
  COUNT_FILTER_WAREHOUSE_LABEL,
  appendCountFilterRows,
  countFilterCanStart,
  countFilterFooterText,
  countFilterNextOffset,
  countFilterOnHandText,
  countFilterPlan,
  countFilterPreviewPath,
  countFilterPreviewView,
  countFilterStartBody,
  countFilterStartFailure,
  countFilterStartKey,
  countFilterStartSignature,
  countFilterThresholdAlert,
  describeCountFilterPreviewError,
  filterStartNotice,
  initialCountFilterDraft,
  preselectCountWarehouse,
  rememberFilterStartNotice,
  type CountFilterDraft,
  type CountFilterPreviewAnswer,
  type CountFilterPreviewRow,
  type CountFilterPreviewStored,
  type CountFilterPreviewView,
  type CountFilterStartKey,
  type FilterStartResult,
} from '@/lib/count-filter';
import { fontScaleKey, shouldStackRow } from '@/lib/dynamic-type-layout';
import { useEnabledModulesState } from '@/lib/enabled-modules';
import { isOfflineState } from '@/lib/exceptions-api';
import { FONT, RADIUS } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';
import { retryWorkspace, useWorkspace } from '@/lib/use-workspace';

/** The iOS minimum tap target, in points. */
const MIN_TAP = 44;

/** How long typing in the threshold waits before the preview asks again. */
const PREVIEW_DEBOUNCE_MS = 300;

const TYPE_CHOICES: CountFilterTypes[] = ['both', 'items', 'books'];

/**
 * New count's FILTER mode (F14-6): its state, its preview read and its
 * start, as one hook the screen calls (so the form in the scroll and Start
 * count in the pinned footer share it), and the form and the footer that
 * draw it. Every decision is made in lib/count-filter.ts; this file reads,
 * sends and draws.
 *
 * The look comes from the shared primitives (Card, Button, Body, Mono), which
 * carry Classic and Liquid Glass themselves, so this file reads no look.
 */
export function useCountFilter({ enabled, managerOnly }: { enabled: boolean; managerOnly: boolean }) {
  const router = useRouter();
  const ws = useWorkspace();
  const orgId = ws.activeOrgId;
  const warehouses = ws.warehouses;
  const modules = useEnabledModulesState();
  const booksOffered = modules.modules.has('books');
  const offline = isOfflineState(useNetworkState());

  // The draft belongs to the workspace it was made in: another workspace
  // starts from a fresh one. The warehouse follows the drawer's active one
  // (or the only one) until the person chooses, and never names a warehouse
  // the list no longer holds.
  const [own, setOwn] = React.useState<{ orgId: string | null; draft: CountFilterDraft; chosen: boolean }>(
    () => ({ orgId, draft: initialCountFilterDraft(null), chosen: false }),
  );
  const base = own.orgId === orgId ? own : { orgId, draft: initialCountFilterDraft(null), chosen: false };
  const chosenStillListed =
    base.draft.warehouseId !== null &&
    (ws.warehousesUnread || warehouses.some((w) => w.id === base.draft.warehouseId));
  const warehouseId = base.chosen
    ? chosenStillListed
      ? base.draft.warehouseId
      : null
    : preselectCountWarehouse(ws.activeWarehouseId, warehouses);
  const draft: CountFilterDraft = { ...base.draft, warehouseId };
  const setDraft = (patch: Partial<CountFilterDraft>) =>
    setOwn({ orgId, draft: { ...draft, ...patch }, chosen: base.chosen || 'warehouseId' in patch });

  const plan = enabled && !managerOnly ? countFilterPlan(draft, { booksOffered, offline }) : null;
  // What the read asks, as plain values: the read below runs again only when they change.
  const request = plan?.kind === 'request' ? plan : null;
  const reqKey = request?.key ?? null;
  const reqWarehouseId = request?.filter.warehouseId ?? null;
  const reqTypes = request?.filter.types ?? null;
  const reqBelow = request?.filter.below ?? null;
  const warehouseNameById = (id: string) => warehouses.find((w) => w.id === id)?.name ?? null;
  const warehouseName = (warehouseId && warehouseNameById(warehouseId)) || 'this warehouse';

  const [stored, setStored] = React.useState<CountFilterPreviewStored | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  // Each read's id: an answer for older filters (or an older try) is dropped.
  const seqRef = React.useRef(0);

  React.useEffect(() => {
    if (!reqKey || !reqWarehouseId || !reqTypes || !orgId) return;
    const seq = ++seqRef.current;
    const key = reqKey;
    const filter = { warehouseId: reqWarehouseId, types: reqTypes, below: reqBelow };
    const t = setTimeout(() => {
      void (async () => {
        setStored({ key, kind: 'loading' });
        try {
          const answer = await api<CountFilterPreviewAnswer>(countFilterPreviewPath(filter, 0));
          if (seq !== seqRef.current) return;
          // A late answer from a workspace this phone has left.
          if (answer.organizationId !== orgId) return;
          setStored({
            key,
            kind: 'ready',
            answer: answerTotals(answer),
            rows: answer.rows,
            loadingMore: false,
            moreError: null,
          });
        } catch (e) {
          if (seq !== seqRef.current) return;
          setStored({ key, kind: 'failed', error: describeCountFilterPreviewError(e) });
        }
      })();
    }, PREVIEW_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [reqKey, reqWarehouseId, reqTypes, reqBelow, orgId, attempt]);

  const view = plan
    ? countFilterPreviewView(plan, stored, { warehouseName, booksOffered })
    : ({ kind: 'notice', text: '' } as CountFilterPreviewView);

  /** Try again: a tap, never on its own. */
  const retry = () => {
    setStored((s) => (s ? { key: s.key, kind: 'loading' } : s));
    setAttempt((n) => n + 1);
  };

  async function showMore() {
    if (!plan || plan.kind !== 'request' || !orgId) return;
    if (!stored || stored.kind !== 'ready' || stored.key !== plan.key || stored.loadingMore) return;
    const seq = seqRef.current;
    const key = stored.key;
    const offset = countFilterNextOffset(stored.rows.length);
    setStored({ ...stored, loadingMore: true, moreError: null });
    try {
      const answer = await api<CountFilterPreviewAnswer>(countFilterPreviewPath(plan.filter, offset));
      if (seq !== seqRef.current) return;
      if (answer.organizationId !== orgId) return;
      setStored((s) =>
        s && s.kind === 'ready' && s.key === key
          ? {
              ...s,
              answer: answerTotals(answer),
              rows: appendCountFilterRows(s.rows, answer.rows),
              loadingMore: false,
            }
          : s,
      );
    } catch (e) {
      if (seq !== seqRef.current) return;
      const text = describeCountFilterPreviewError(e).text;
      setStored((s) =>
        s && s.kind === 'ready' && s.key === key ? { ...s, loadingMore: false, moreError: text } : s,
      );
    }
  }

  // One key per start, kept across retries of the same start (lib/count-filter.ts).
  const keyRef = React.useRef<CountFilterStartKey | null>(null);
  // A second tap before the first answers does nothing (the state would come too late).
  const busyRef = React.useRef(false);
  const [busy, setBusy] = React.useState(false);

  async function start(o: {
    notes: string;
    asked: string | null;
    askedName: string | null;
    meId: string | null;
  }) {
    if (busyRef.current) return;
    if (!orgId || !plan || plan.kind !== 'request') return;
    if (!countFilterCanStart(view, { busy: false, managerOnly })) return;
    busyRef.current = true;
    setBusy(true);
    Keyboard.dismiss();
    const sig = countFilterStartSignature(orgId, plan.filter, o.notes);
    const k = countFilterStartKey(keyRef.current, sig, randomRequestUuid);
    keyRef.current = k;
    const previewTotal = view.kind === 'results' ? view.total : null;
    try {
      const res = await api<FilterStartResult>('/api/v1/cycle-counts', {
        method: 'POST',
        body: countFilterStartBody({
          filter: plan.filter,
          notes: o.notes,
          assignedTo: o.asked,
          idempotencyKey: k.key,
        }),
      });
      keyRef.current = null;
      rememberFilterStartNotice(
        filterStartNotice(res, {
          asked: o.asked,
          askedName: o.askedName,
          meId: o.meId,
          previewTotal,
          warehouseNameById,
        }),
      );
      router.replace({ pathname: '/cycle-count/[id]', params: { id: res.id } });
    } catch (e) {
      // Only a failure gives Start count back. After a success New count is being replaced by
      // the count: a tap in those frames would make a new key and a second count.
      busyRef.current = false;
      setBusy(false);
      const failure = countFilterStartFailure(e);
      Alert.alert('Could not start count', failure.message);
      if (failure.reloadPreview) retry();
    }
  }

  const warehousesState: 'loading' | 'failed' | 'none' | 'ready' =
    warehouses.length > 0
      ? 'ready'
      : ws.loading
        ? 'loading'
        : ws.warehousesUnread
          ? 'failed'
          : 'none';

  return {
    draft,
    setDraft,
    booksOffered,
    warehouses,
    warehousesState,
    warehousesUnread: ws.warehousesUnread && !ws.loading,
    view,
    thresholdAlert: countFilterThresholdAlert(draft),
    retry,
    showMore,
    start,
    busy,
    canStart: countFilterCanStart(view, { busy, managerOnly }),
    footerText: countFilterFooterText(view),
  };
}

export type CountFilterState = ReturnType<typeof useCountFilter>;

function answerTotals(a: CountFilterPreviewAnswer) {
  return {
    total: Number(a.total) || 0,
    books: Number(a.books) || 0,
    items: Number(a.items) || 0,
    maxOffset: Number(a.maxOffset) || 0,
  };
}

/** The form: warehouse, types, quantity, and the preview of what will be counted. */
export function CountFilterForm({ filter }: { filter: CountFilterState }) {
  const { c } = useTheme();
  const { draft, setDraft } = filter;
  const belowOn = draft.quantity === 'below';

  return (
    <View style={{ gap: 16 }}>
      <View style={styles.section}>
        <SectionLabel>{COUNT_FILTER_WAREHOUSE_LABEL}</SectionLabel>
        {filter.warehousesState === 'loading' ? (
          <Body muted size={13}>
            {COUNT_FILTER_WAREHOUSES_LOADING_COPY}
          </Body>
        ) : filter.warehousesState === 'none' ? (
          <Body muted size={13}>
            {COUNT_FILTER_NO_WAREHOUSES_COPY}
          </Body>
        ) : (
          <View style={styles.chips}>
            {filter.warehouses.map((w) => (
              <Chip
                key={w.id}
                label={w.name}
                selected={draft.warehouseId === w.id}
                onPress={() => setDraft({ warehouseId: w.id })}
              />
            ))}
          </View>
        )}
        {filter.warehousesUnread ? (
          <View style={styles.inlineFailed}>
            <Body muted size={13} style={{ flexShrink: 1 }}>
              {COUNT_FILTER_WAREHOUSES_FAILED_COPY}
            </Body>
            <Button variant="outline" size="sm" onPress={() => void retryWorkspace()}>
              Try again
            </Button>
          </View>
        ) : null}
        <Body muted size={13}>
          {COUNT_FILTER_WAREHOUSE_HELP}
        </Body>
      </View>

      <View style={styles.section}>
        <SectionLabel>{COUNT_FILTER_TYPES_LABEL}</SectionLabel>
        {filter.booksOffered ? (
          <View style={styles.chips}>
            {TYPE_CHOICES.map((t) => (
              <Chip
                key={t}
                label={countFilterTypesLabel(t)}
                selected={draft.types === t}
                onPress={() => setDraft({ types: t })}
              />
            ))}
          </View>
        ) : (
          <Body muted size={13}>
            {COUNT_FILTER_ITEMS_ONLY_HELP}
          </Body>
        )}
      </View>

      <View style={styles.section}>
        <SectionLabel>{COUNT_FILTER_QUANTITY_LABEL}</SectionLabel>
        <View style={styles.chips}>
          <Chip
            label={COUNT_FILTER_ANY_QUANTITY_LABEL}
            selected={!belowOn}
            onPress={() => setDraft({ quantity: 'any' })}
          />
          <Chip
            label={COUNT_FILTER_LESS_THAN_LABEL}
            selected={belowOn}
            onPress={() => setDraft({ quantity: 'below' })}
          />
        </View>
        <View style={styles.thresholdRow}>
          <TextInput
            value={draft.belowText}
            onChangeText={(t) => setDraft({ belowText: t })}
            editable={belowOn}
            keyboardType="number-pad"
            inputMode="numeric"
            returnKeyType="done"
            maxLength={9}
            accessibilityLabel="Units"
            accessibilityState={{ disabled: !belowOn }}
            style={[
              styles.thresholdInput,
              {
                backgroundColor: c.card,
                borderColor: filter.thresholdAlert ? c.critText : c.hair2,
                color: belowOn ? c.ink : c.ink3,
                fontFamily: FONT.mono,
              },
            ]}
          />
          <Body size={14.5} color={belowOn ? c.ink : c.ink3}>
            {COUNT_FILTER_UNITS_LABEL}
          </Body>
        </View>
        {filter.thresholdAlert ? (
          <Body size={13} color={c.critText} accessibilityRole="alert">
            {filter.thresholdAlert}
          </Body>
        ) : null}
        <Body muted size={13}>
          {COUNT_FILTER_QUANTITY_HELP}
        </Body>
      </View>

      <FilterPreview filter={filter} />
    </View>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  const { c } = useTheme();
  return (
    <Mono size={11} tracking={0.14} upper color={c.ink3} accessibilityRole="header">
      {children}
    </Mono>
  );
}

/** One choice: a radio button that says whether it is chosen, a 44pt target. */
function Chip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  const { c } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      accessibilityLabel={label}
      style={({ pressed }) => [
        styles.chip,
        {
          backgroundColor: selected ? c.accentWash : c.card,
          borderColor: selected ? c.ink3 : c.hair2,
          opacity: pressed ? 0.7 : 1,
        },
      ]}
    >
      <Body size={14} color={c.ink} style={{ fontFamily: selected ? FONT.displaySemi : FONT.display }}>
        {label}
      </Body>
    </Pressable>
  );
}

function FilterPreview({ filter }: { filter: CountFilterState }) {
  const { c } = useTheme();
  // Rows measured at one text size keep that height after a live change; keyed on the size, they
  // are drawn again (the count picker's rule, docket B10).
  const scaleKey = fontScaleKey(useWindowDimensions().fontScale);
  const view = filter.view;

  return (
    <Card padding={0} style={styles.previewCard}>
      <View accessibilityLiveRegion="polite" style={styles.previewHead}>
        {view.kind === 'notice' ? (
          <Body muted size={13.5}>
            {view.text}
          </Body>
        ) : view.kind === 'loading' ? (
          <View style={styles.loadingRow}>
            <ActivityIndicator color={c.ink} />
            <Body muted size={13.5} style={{ flexShrink: 1 }}>
              {view.text}
            </Body>
          </View>
        ) : view.kind === 'step-up' ? (
          <Body size={13.5} color={c.ink} accessibilityRole="alert">
            {view.text}
          </Body>
        ) : view.kind === 'failed' ? (
          <View style={{ gap: 12, alignItems: 'flex-start' }}>
            <Body size={13.5} color={c.ink} accessibilityRole="alert">
              {view.text}
            </Body>
            <Button variant="outline" size="sm" onPress={filter.retry}>
              Try again
            </Button>
          </View>
        ) : view.kind === 'zero' ? (
          <View style={{ gap: 6 }}>
            <Body size={15} color={c.ink} style={{ fontFamily: FONT.displaySemi }}>
              {view.title}
            </Body>
            <Body muted size={13.5}>
              {view.text}
            </Body>
          </View>
        ) : (
          <Body size={14.5} color={c.ink} style={{ fontFamily: FONT.displaySemi }}>
            {view.headline}
          </Body>
        )}
      </View>

      {view.kind === 'results' ? (
        <>
          {view.rows.map((row) => (
            <React.Fragment key={`${row.id}-${scaleKey}`}>
              <Hair inset={16} />
              <PreviewRow row={row} />
            </React.Fragment>
          ))}
          {view.more === 'more' ? (
            <>
              <Hair inset={16} />
              <Pressable
                onPress={() => void filter.showMore()}
                disabled={view.loadingMore}
                accessibilityRole="button"
                accessibilityLabel={COUNT_FILTER_SHOW_MORE_LABEL}
                accessibilityState={{ disabled: view.loadingMore, busy: view.loadingMore }}
                style={({ pressed }) => [
                  styles.showMore,
                  { opacity: view.loadingMore ? 0.5 : pressed ? 0.7 : 1 },
                ]}
              >
                {view.loadingMore ? (
                  <ActivityIndicator color={c.ink} size="small" />
                ) : (
                  <Mono size={11} tracking={0.12} upper color={c.ink}>
                    {COUNT_FILTER_SHOW_MORE_LABEL}
                  </Mono>
                )}
              </Pressable>
            </>
          ) : view.more === 'stop' ? (
            <>
              <Hair inset={16} />
              <Body muted size={13} style={styles.previewNote}>
                {view.stopText}
              </Body>
            </>
          ) : null}
          {view.moreError ? (
            <Body size={13} color={c.ink} accessibilityRole="alert" style={styles.previewNote}>
              {view.moreError}
            </Body>
          ) : null}
          <Hair inset={16} />
          <Body muted size={12.5} style={styles.previewNote}>
            {view.footnote}
          </Body>
        </>
      ) : null}
    </Card>
  );
}

/** Name, SKU, on hand and location; at the largest sizes the figure goes under the name. */
const PreviewRow = React.memo(function PreviewRow({ row }: { row: CountFilterPreviewRow }) {
  const { c } = useTheme();
  const stacked = shouldStackRow(useWindowDimensions().fontScale);
  const onHand = (
    <Mono
      size={11.5}
      color={c.ink3}
      style={stacked ? { marginTop: 2, fontVariant: ['tabular-nums'] } : { fontVariant: ['tabular-nums'] }}
    >
      {countFilterOnHandText(row.quantityOnHand)}
    </Mono>
  );
  return (
    <View style={styles.row}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Body size={14.5} color={c.ink} numberOfLines={2}>
          {row.name}
        </Body>
        {row.sku ? (
          <Mono size={11} tracking={0.04} color={c.ink3} numberOfLines={1} style={{ marginTop: 2 }}>
            {row.sku}
          </Mono>
        ) : null}
        {row.location ? (
          <Body muted size={12.5} style={{ marginTop: 2 }}>
            {row.location}
          </Body>
        ) : null}
        {stacked ? onHand : null}
      </View>
      {stacked ? null : onHand}
    </View>
  );
});

/**
 * The footer in filter mode: how many records will be counted, over Start
 * count (the shared ink Button), on only with results for these filters.
 */
export function CountFilterStartBar({
  filter,
  managerOnly,
  onStart,
}: {
  filter: CountFilterState;
  managerOnly: boolean;
  onStart: () => void;
}) {
  const { c } = useTheme();
  return (
    <View>
      {filter.footerText && !managerOnly ? (
        <Body size={13.5} color={c.ink} style={{ marginBottom: 10, fontVariant: ['tabular-nums'] }}>
          {filter.footerText}
        </Body>
      ) : null}
      <Button
        block
        onPress={onStart}
        disabled={!filter.canStart}
        leading={filter.busy ? <ActivityIndicator color={c.paper} /> : undefined}
      >
        Start count
      </Button>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  // minHeight, never height: the words grow with the text size and the chip with them.
  chip: {
    minHeight: MIN_TAP,
    maxWidth: '100%',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: RADIUS.tile,
    borderWidth: 1,
    justifyContent: 'center',
  },
  thresholdRow: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  thresholdInput: {
    minHeight: MIN_TAP,
    minWidth: 96,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: RADIUS.tile,
    borderWidth: 1,
    fontSize: 16,
  },
  inlineFailed: { flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap' },
  previewCard: { overflow: 'hidden' },
  previewHead: { paddingHorizontal: 16, paddingVertical: 14 },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    minHeight: MIN_TAP,
  },
  showMore: { minHeight: MIN_TAP, alignItems: 'center', justifyContent: 'center', paddingVertical: 13 },
  previewNote: { paddingHorizontal: 16, paddingVertical: 12 },
});
