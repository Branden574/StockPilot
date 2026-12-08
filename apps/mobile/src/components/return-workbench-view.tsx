import { useNetworkState } from 'expo-network';
import { type Href, useRouter } from 'expo-router';
import { TriangleAlert, WifiOff, Wrench } from 'lucide-react-native';
import * as React from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';

import {
  exchangeRailAccessibilityLabel,
  formatOrderNumber,
  qtyReturningLabel,
  READINESS_NEEDS_CONNECTION_COPY,
  RETURNS_COPY,
  returnReasonLabel,
  returnStatusLabel,
  type ReturnAction,
} from '@stockpilot/core';

import { MIN_TAP } from '@/components/item-verification-card';
import { ReturnActionSheet, type ReturnSheetMode } from '@/components/return-action-sheet';
import { ReturnRequestSection } from '@/components/return-request-section';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Pill } from '@/components/ui/pill';
import { Body, Display, Eyebrow, Mono } from '@/components/ui/text';
import { GlassHeading } from '@/components/ui/glass/parts';
import { glassCardStyle } from '@/components/ui/glass/primitive-styles';
import { sentenceCase } from '@/components/ui/glass/screens/item';
import { GLASS_NOTE, GLASS_WORKBENCH } from '@/components/ui/glass/screens/ops';
import { useGlass } from '@/components/ui/glass/use-glass';
import { PHOTO_BACKGROUND } from '@/components/ui/tones';
import { showWriteCta } from '@/lib/cta-gating';
import { createSequenceGuard } from '@/lib/debounced-list-load';
import { shouldStackRow } from '@/lib/dynamic-type-layout';
import { useEnabledModules } from '@/lib/enabled-modules';
import { isOfflineState } from '@/lib/exceptions-api';
import {
  RETURN_PROBLEM_LABEL,
  RETURN_REQUEST_COPY,
  returnProblemLaunchParams,
  returnRequestContentForWorkbench,
  returnRequestEmailFromWorkbench,
  type ReturnRequestEmailForReturn,
} from '@/lib/return-request-actions';
import {
  describeReturnError,
  getReturnWorkbench,
  prepareReturnReplacement,
  returnErrorReason,
  runReturnSteps,
  type MobileReturnWorkbench,
} from '@/lib/returns-api';
import {
  actionHelp,
  actionLabel,
  exchangeForLine,
  exchangeOf,
  exchangeRailText,
  prepareOutcomeMessage,
  refusalRefreshesWorkbench,
  replacementCardLabel,
  replacementCardStatus,
  replacementOrderHref,
  replacementPhotoUrl,
  earlierReplacementLinks,
  replacementOrderLines,
  replacementSideLines,
  returnStatusTone,
  stepOutcomeMessage,
  workbenchActionHint,
  workbenchActions,
  workbenchStillWaiting,
} from '@/lib/returns-view';
import { FONT } from '@/lib/theme';
import { useEffectivePermissions } from '@/lib/use-effective-permissions';
import { useTheme } from '@/lib/use-theme';

/**
 * The RMA workbench body on the phone and the iPad (returns RX-1, graft G3):
 * the header (RMA, original SO, requester, warehouse, reason, the return
 * status), the RETURNING cards (photo, name, size, SKU, quantity, inbound
 * state), one next-step bar from core's availableReturnActions (fed by the
 * server-computed viewer booleans, never a role), and the chain.
 *
 * Every action needs a connection: offline each is disabled with "Needs a
 * connection." (no outbox kind exists for a return). Receive is one tap (one
 * step, one transaction); Approve, Process, Change destination, Deny and
 * Cancel open the action sheet. After any answer the screen redraws from the
 * server (the steps route returns the whole workbench).
 *
 * The look (redesign P5.7b): the per-mode palette; statuses on the shared
 * pill tones; photos on the white photo ground (DESIGN-SPEC 6.14); the
 * offline and unreadable-destination notes on the warning wash with their
 * glyphs; the order links and every button a 44pt target.
 */
export function ReturnWorkbenchView({
  returnId,
  compact = false,
  onChanged,
}: {
  returnId: string;
  compact?: boolean;
  /** Called after an action the server answered, so the iPad split view's
   *  list (beside this view, never re-focused) reloads the RMA's status. */
  onChanged?: () => void;
}) {
  const { c } = useTheme();
  // Liquid Glass (an inferred extension of Return-Detail.dc.html stacked for
  // the phone; beside the list on iPad): 16 from the sides, the cards on the
  // grouped glass surface, the sections under iOS headings, the held-step
  // notes on the boards' status line; the action sheets take the glass sheet.
  // Every action, gate, note and word stays.
  const lg = useGlass();
  // Simulator fault F-B (2026-10-06): at AX5 on the iPhone the 72 pt photo
  // beside each card's words broke them mid-word. Past the AX threshold both
  // cards put the photo above their words (the orders card's rule).
  const { fontScale } = useWindowDimensions();
  const cardsStacked = shouldStackRow(fontScale);
  const router = useRouter();
  const offline = isOfflineState(useNetworkState());
  const [wb, setWb] = React.useState<MobileReturnWorkbench | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [sheet, setSheet] = React.useState<ReturnSheetMode | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  // F14: the mailboxes and the link for "Email return request", as the
  // workbench READ answered them (GET /api/v1/returns/[id]
  // `returnRequestEmail`). Remembered apart from `wb` because an action's
  // answer (the steps route) is a workbench without that field, and adopting
  // it must not take the section away: the last answer that carried the
  // field stays, adjusted during render like the returnId reset below (no
  // effect, no cascading render). An older server sends no field: no
  // mailboxes, no section (lib/return-request-actions.ts).
  const [requestEmailSource, setRequestEmailSource] = React.useState<unknown>(undefined);
  if (wb && wb.returnRequestEmail !== undefined && wb.returnRequestEmail !== requestEmailSource) {
    setRequestEmailSource(wb.returnRequestEmail);
  }
  const requestEmail = React.useMemo<ReturnRequestEmailForReturn>(
    () => returnRequestEmailFromWorkbench(requestEmailSource),
    [requestEmailSource],
  );
  // F14, "Report a problem": the item screen's two-part gate (the maintenance
  // module on, and maintenance_requests:submit). Cosmetic: the form and the
  // server check both again.
  const enabledModules = useEnabledModules();
  const permissions = useEffectivePermissions();
  const canReportProblem =
    enabledModules.has('maintenance_requests') && showWriteCta(permissions, 'maintenance_requests:submit');

  // Every read is numbered (the list's sequence guard): only the newest one
  // paints the screen, and an action's answer takes a number too (adopt), so
  // a pull to refresh sent before Receive can never paint the RMA back to how
  // it was before (it offered Receive again until the next read).
  const [reads] = React.useState(() => createSequenceGuard());
  const load = React.useCallback(async () => {
    const seq = reads.next();
    setLoadError(null);
    try {
      const next = await getReturnWorkbench(returnId);
      if (reads.isCurrent(seq)) setWb(next);
    } catch (e) {
      if (reads.isCurrent(seq)) setLoadError(describeReturnError(e));
    } finally {
      if (reads.isCurrent(seq)) setLoading(false);
      setRefreshing(false);
    }
  }, [returnId, reads]);

  /** An action's answer is the newest workbench: it outranks every read still on its way. */
  function adopt(next: MobileReturnWorkbench) {
    reads.next();
    setWb(next);
  }

  // A new returnId (the iPad split view picks another row) starts from a
  // clean slate: reset during render, not in the effect (no cascading render).
  const [seenId, setSeenId] = React.useState(returnId);
  if (seenId !== returnId) {
    setSeenId(returnId);
    setLoading(true);
    setWb(null);
    setSheet(null);
    setNotice(null);
    setRequestEmailSource(undefined);
  }

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount: every set is post-await except the pre-await error reset; the effect synchronizes with the server
    void load();
  }, [load]);

  React.useEffect(() => {
    if (notice) AccessibilityInfo.announceForAccessibility(notice);
  }, [notice]);

  if (loading && !wb) return <ActivityIndicator color={c.ink} style={{ marginTop: 32 }} />;
  if (!wb) {
    // Nothing could be read: the words, with the no-connection glyph offline
    // and the warning glyph otherwise (the shared list's failed panel).
    return (
      <View style={lg ? [styles.failed, glassCardStyle(lg), GLASS_WORKBENCH.failed] : styles.failed}>
        {offline ? (
          <WifiOff size={32} color={c.ink3} strokeWidth={1.3} style={{ marginBottom: 12 }} />
        ) : (
          <TriangleAlert
            size={32}
            color={c.warnText}
            strokeWidth={1.3}
            style={{ marginBottom: 12 }}
          />
        )}
        <Body size={14.5} style={{ textAlign: 'center', maxWidth: 320 }}>
          {offline
            ? READINESS_NEEDS_CONNECTION_COPY
            : (loadError ?? "This return isn't available.")}
        </Body>
        <View style={{ marginTop: 14 }}>
          <Button
            variant="outline"
            size="sm"
            disabled={offline}
            style={{ minHeight: MIN_TAP }}
            onPress={() => void load()}
          >
            Try again
          </Button>
        </View>
      </View>
    );
  }

  const r = wb.return;
  const ex = exchangeOf(wb);
  const hasExchange = ex.kind === 'exchange';
  // F14: what the draft says, or null (no section): the mailboxes are
  // missing, or the return is closed, denied, cancelled or has no number.
  // Core's mapping of this workbench, the website's too; it never reads the
  // notes or the denial reason.
  const requestContent = returnRequestContentForWorkbench({ ...wb, exchange: ex }, requestEmail);
  const actions = workbenchActions(wb, { itemIsHere: wb.createdOnCounter, online: !offline, busy });
  const disabled = actions.disabledReason !== null;
  // Review fix P18: what "Get replacement ready" does, under it and as its
  // hint, when it is one of the secondary buttons.
  const secondaryHelp = actions.secondary.map((a) => actionHelp(a)).find((h) => h !== null) ?? null;
  // RX-2 review fix P17 (built in RX-3): from 14 days waiting for the
  // returned item, the two buttons that end the wait, under the bar.
  const stillWaiting = workbenchStillWaiting(wb, actions);

  // Review fix S2: after a refusal that means the screen is behind the
  // server, read the RMA again (and the iPad list beside it).
  function refresh() {
    void load();
    onChanged?.();
  }

  // RX-2: "Get replacement ready" is one tap (the server runs the order's own
  // steps, each with its gates, and stops before the signature).
  async function prepare() {
    if (!wb || disabled) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await prepareReturnReplacement(wb.return.id);
      adopt(res.workbench);
      setNotice(prepareOutcomeMessage(res.answer));
      onChanged?.();
    } catch (e) {
      setNotice(describeReturnError(e));
      if (refusalRefreshesWorkbench(returnErrorReason(e))) refresh();
    } finally {
      setBusy(false);
    }
  }

  async function receive() {
    if (!wb || disabled) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await runReturnSteps(wb.return.id, { steps: ['receive'], expectedRevision: wb.revision, expectedPlanSeq: wb.planSeq });
      adopt(res.workbench);
      const step = res.ran[0];
      setNotice(step ? stepOutcomeMessage(step, res.workbench, false) : null);
      onChanged?.();
    } catch (e) {
      setNotice(describeReturnError(e));
      if (refusalRefreshesWorkbench(returnErrorReason(e))) refresh();
    } finally {
      setBusy(false);
    }
  }

  function onAction(a: ReturnAction) {
    switch (a) {
      case 'approve':
      case 'approve_and_receive':
        setSheet('approve');
        return;
      case 'process':
        setSheet('process');
        return;
      case 'change_destination':
        setSheet('destination');
        return;
      case 'deny':
        setSheet('deny');
        return;
      case 'cancel':
        setSheet('cancel');
        return;
      case 'receive':
        void receive();
        return;
      // RX-2: the replacement.
      case 'release_early':
        setSheet('release');
        return;
      case 'cancel_replacement':
        setSheet('cancel_replacement');
        return;
      case 'change_replacement':
        setSheet('change_replacement');
        return;
      case 'issue_replacement':
        setSheet('issue_replacement');
        return;
      // Desk check F9: the exchange ends for good after a replacement cancel.
      case 'close_as_return_only':
        setSheet('close_as_return_only');
        return;
      case 'close_replacement_rest':
        setSheet('close_replacement_rest');
        return;
      case 'get_replacement_ready':
        void prepare();
        return;
      case 'open_replacement':
      case 'hand_over':
        // The replacement's own order screen: its signature is the one
        // hand-over. Hand over opens it with the paper signature ready.
        if (ex.replacement) router.push(replacementOrderHref(ex.replacement.orderId, a) as Href);
        return;
    }
  }

  const so = formatOrderNumber(r.orderNumber) ?? r.orderRequestId.slice(0, 8).toUpperCase();

  return (
    <>
      <ScrollView
        contentContainerStyle={[
          styles.content,
          compact ? { paddingTop: 12 } : null,
          lg && GLASS_WORKBENCH.content,
        ]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void load();
            }}
            tintColor={c.ink}
          />
        }
      >
        <View style={{ gap: 6 }}>
          <Eyebrow>RMA · {(hasExchange ? RETURNS_COPY.typeExchange : RETURNS_COPY.typeReturn).toUpperCase()}</Eyebrow>
          <Display size={compact ? 24 : 30} accessibilityRole="header">
            {r.returnNumber ?? 'Return'}
          </Display>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <Pill status={returnStatusTone(r.status)} dot={false}>
              {returnStatusLabel(r.status)}
            </Pill>
            <Pill dot={false}>{r.source === 'requester' ? RETURNS_COPY.requestedByRequester : RETURNS_COPY.createdByStaff}</Pill>
            {hasExchange ? (
              <Pill dot={false} status={ex.status === 'unavailable' ? 'crit' : 'default'}>
                {ex.statusLabel}
              </Pill>
            ) : null}
          </View>
          {/* A 44pt frame, the whole frame the target (it took hitSlop before). */}
          <Pressable
            onPress={() => router.push(`/order/${r.orderRequestId}` as Href)}
            accessibilityRole="link"
            accessibilityLabel={`Against order ${so}`}
            style={({ pressed }) => [styles.link, { opacity: pressed ? 0.7 : 1 }]}
          >
            <Body size={14} color={c.ink}>
              Against order <Body size={14} color={c.ink} style={{ textDecorationLine: 'underline' }}>{so}</Body>
            </Body>
          </Pressable>
          <Body size={13} muted>
            {[r.requesterName ?? r.requesterEmail, r.warehouseName, r.reasonCode ? returnReasonLabel(r.reasonCode) : null]
              .filter(Boolean)
              .join(' · ')}
          </Body>
        </View>

        {/* Notes that hold the actions back: on the warning wash, each with
            its glyph beside the words (never the colour alone). */}
        {offline ? (
          <View style={[styles.banner, { backgroundColor: c.warnWash }, lg && GLASS_NOTE]}>
            <WifiOff size={16} color={c.warnText} strokeWidth={1.75} style={{ marginTop: 2 }} />
            <Body size={13.5} color={c.warnText} style={{ flex: 1 }}>
              {RETURNS_COPY.offlineActionsWait}
            </Body>
          </View>
        ) : null}
        {wb.destinationsUnavailable && wb.viewer.canManageReturns && (actions.primary || actions.secondary.length > 0) ? (
          <View style={[styles.banner, { backgroundColor: c.warnWash }, lg && GLASS_NOTE]}>
            <TriangleAlert
              size={16}
              color={c.warnText}
              strokeWidth={1.75}
              style={{ marginTop: 2 }}
            />
            <Body size={13.5} color={c.warnText} accessibilityRole="alert" style={{ flex: 1 }}>
              {RETURNS_COPY.destinationsUnavailable}
            </Body>
          </View>
        ) : null}

        <Card padding={14}>
          <View style={{ gap: 8 }}>
            {actions.primary ? (
              <Button
                block
                wrap
                disabled={disabled}
                accessibilityHint={workbenchActionHint(actions.primary, { disabledReason: actions.disabledReason, stillWaiting })}
                onPress={() => onAction(actions.primary!)}
              >
                {busy && (actions.primary === 'receive' || actions.primary === 'get_replacement_ready')
                  ? 'Saving…'
                  : actionLabel(actions.primary, { hasExchange, canApproveOrders: wb.viewer.canApproveOrders })}
              </Button>
            ) : null}
            {actionHelp(actions.primary) ? (
              <Body size={12.5} muted>
                {actionHelp(actions.primary)}
              </Body>
            ) : null}
            {actions.secondary.length > 0 ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {actions.secondary.map((a) => (
                  <Button
                    key={a}
                    size="sm"
                    variant={a === 'deny' ? 'destructive' : 'outline'}
                    wrap
                    disabled={disabled}
                    style={{ minHeight: MIN_TAP }}
                    accessibilityHint={workbenchActionHint(a, { disabledReason: actions.disabledReason, stillWaiting })}
                    onPress={() => onAction(a)}
                  >
                    {actionLabel(a, { hasExchange, canApproveOrders: wb.viewer.canApproveOrders })}
                  </Button>
                ))}
              </View>
            ) : null}
            {secondaryHelp ? (
              <Body size={12.5} muted>
                {secondaryHelp}
              </Body>
            ) : null}
            {stillWaiting ? (
              <Body size={13} color={c.ink}>
                {stillWaiting}
              </Body>
            ) : null}
            {actions.disabledReason ? (
              <Body size={12.5} muted>
                {actions.disabledReason}
              </Body>
            ) : null}
            {actions.readOnlyReason ? (
              <Body size={13} muted>
                {actions.readOnlyReason}
              </Body>
            ) : null}
            {!actions.primary && actions.secondary.length === 0 && !actions.readOnlyReason ? (
              <Body size={13} muted>
                No further steps for this return.
              </Body>
            ) : null}
            {notice ? (
              <Body size={13} color={c.ink} accessibilityRole="alert">
                {notice}
              </Body>
            ) : null}
          </View>
        </Card>

        {hasExchange ? (
          <>
            {lg ? (
              <GlassHeading>{sentenceCase(RETURNS_COPY.exchangeStatusHeading)}</GlassHeading>
            ) : (
              <Eyebrow accessibilityRole="header">{RETURNS_COPY.exchangeStatusHeading}</Eyebrow>
            )}
            <Card padding={14}>
              <View style={{ gap: 6 }}>
                {ex.rail.length > 0 ? (
                  // Review fixes P4 and P21: every step's state in core's words
                  // on screen and in one VoiceOver label (after a stop nothing
                  // reads "next"; a part never sent ends Partly handed over).
                  <Body size={13} color={c.ink} accessibilityLabel={exchangeRailAccessibilityLabel(ex.rail)}>
                    {exchangeRailText(ex.rail)}
                  </Body>
                ) : null}
                {replacementOrderLines(wb, wb.viewer.canReadDecisions).map((t) =>
                  t.key === 'so' && ex.replacement ? (
                    <Pressable
                      key={t.key}
                      onPress={() => router.push(`/order/${ex.replacement!.orderId}` as Href)}
                      accessibilityRole="link"
                      accessibilityLabel={t.text}
                      style={({ pressed }) => [styles.link, { opacity: pressed ? 0.7 : 1 }]}
                    >
                      <Body size={14} color={c.ink} style={{ textDecorationLine: 'underline' }}>
                        {t.text}
                      </Body>
                    </Pressable>
                  ) : (
                    <Body key={t.key} size={13} muted={t.key !== 'short'} color={t.key === 'short' ? c.ink : undefined}>
                      {t.text}
                    </Body>
                  ),
                )}
                {earlierReplacementLinks(ex.history).length > 0 ? (
                  <View style={{ gap: 6 }}>
                    <Body size={13} muted>
                      {`${RETURNS_COPY.earlierReplacements}:`}
                    </Body>
                    {earlierReplacementLinks(ex.history).map((link) => (
                      <Pressable
                        key={link.key}
                        onPress={() => router.push(link.href as Href)}
                        accessibilityRole="link"
                        accessibilityLabel={link.text}
                        style={({ pressed }) => [styles.link, { opacity: pressed ? 0.7 : 1 }]}
                      >
                        <Body size={14} color={c.ink} style={{ textDecorationLine: 'underline' }}>
                          {link.text}
                        </Body>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
              </View>
            </Card>
          </>
        ) : null}

        {lg ? (
          <GlassHeading>{sentenceCase(RETURNS_COPY.returning)}</GlassHeading>
        ) : (
          <Eyebrow accessibilityRole="header">{RETURNS_COPY.returning}</Eyebrow>
        )}
        <View style={compact ? { gap: 10 } : styles.cards}>
          {wb.lines.map((l) => {
            const name = l.item.name ?? 'Deleted item';
            const sub = [l.item.variant, l.item.sku].filter(Boolean).join(' · ');
            const x = exchangeForLine(wb, l.id);
            // Review fix P11: the replacement's photo, as the returned item's.
            const photo = x ? replacementPhotoUrl(x) : null;
            return (
              <View key={l.id} style={compact ? { gap: 10 } : styles.pair}>
                <Card padding={14} style={compact ? undefined : styles.card}>
                  <View
                    style={{ flexDirection: cardsStacked ? 'column' : 'row', gap: 12 }}
                    accessible
                    accessibilityLabel={`${name}${sub ? `, ${sub}` : ''}, ${qtyReturningLabel(l.quantity)}, ${l.inboundState}`}
                  >
                    {/* The photo on the white photo ground in both modes; none, a
                        recessed square in its place (DESIGN-SPEC 6.14). */}
                    {l.item.thumbUrl || l.item.imageUrl ? (
                      <Image
                        source={{ uri: l.item.thumbUrl ?? l.item.imageUrl ?? '' }}
                        style={[
                          styles.photo,
                          { backgroundColor: PHOTO_BACKGROUND, borderColor: c.hair },
                        ]}
                        accessibilityIgnoresInvertColors
                      />
                    ) : (
                      <View
                        style={[styles.photo, { backgroundColor: c.sunk, borderColor: c.hair }]}
                      />
                    )}
                    <View style={cardsStacked ? { gap: 4 } : { flex: 1, minWidth: 0, gap: 4 }}>
                      {/* An item's name is never capped (the app's policy). */}
                      <Body size={15} color={c.ink} style={{ fontFamily: FONT.display }}>
                        {name}
                      </Body>
                      {sub ? (
                        <Body size={12.5} muted>
                          {sub}
                        </Body>
                      ) : null}
                      <Body size={13.5}>{qtyReturningLabel(l.quantity)}</Body>
                      <View style={{ alignSelf: 'flex-start' }}>
                        <Pill status={l.applied ? 'ok' : 'default'} dot={false}>
                          {l.inboundState}
                        </Pill>
                      </View>
                    </View>
                  </View>
                </Card>
                {x ? (
                  // The REPLACEMENT side: stacked on the phone, beside the
                  // returning card on the iPad; a text label and an arrow, never
                  // colour alone.
                  <Card
                    padding={14}
                    style={{
                      ...(compact ? {} : styles.card),
                      borderLeftWidth: 4,
                      borderLeftColor: c.ink,
                    }}
                  >
                    <View
                      style={{ flexDirection: cardsStacked ? 'column' : 'row', gap: 12 }}
                      accessible
                      accessibilityLabel={replacementCardLabel(name, x, ex.replacement)}
                    >
                      {photo ? (
                        <Image
                          source={{ uri: photo }}
                          style={[
                            styles.photo,
                            { backgroundColor: PHOTO_BACKGROUND, borderColor: c.hair },
                          ]}
                          accessibilityIgnoresInvertColors
                        />
                      ) : (
                        <View
                          style={[styles.photo, { backgroundColor: c.sunk, borderColor: c.hair }]}
                        />
                      )}
                      <View style={cardsStacked ? { gap: 4 } : { flex: 1, minWidth: 0, gap: 4 }}>
                        <Eyebrow>→ {RETURNS_COPY.replacement}</Eyebrow>
                        {replacementSideLines(x, ex.replacement).map((t) => (
                          <Body
                            key={t.key}
                            size={t.tone === 'ink' ? 14.5 : 13}
                            color={
                              t.tone === 'ink' ? c.ink : t.tone === 'crit' ? c.critText : undefined
                            }
                            muted={t.tone === 'muted'}
                          >
                            {t.text}
                          </Body>
                        ))}
                        <View style={{ alignSelf: 'flex-start' }}>
                          <Pill dot={false}>{replacementCardStatus(x, ex.replacement)}</Pill>
                        </View>
                      </View>
                    </View>
                  </Card>
                ) : null}
              </View>
            );
          })}
        </View>

        {r.denialReason && r.status === 'denied' ? (
          <Card padding={14}>
            <Eyebrow>DENIED</Eyebrow>
            <Body size={14} style={{ marginTop: 6 }}>
              {r.denialReason}
            </Body>
          </Card>
        ) : null}

        {/* F14: write to the warehouse about this return (a prefilled draft
            to the saved delivery-request mailboxes), and report a problem
            with it (the maintenance request form, with this return's order
            attached and the return named in the subject). Both are open to
            every member this screen opens for, like the website's header. */}
        {requestContent && requestEmail.recipients ? (
          <ReturnRequestSection
            orderId={r.orderRequestId}
            surface="return"
            content={requestContent}
            recipients={requestEmail.recipients}
            heading={
              lg ? (
                <GlassHeading>{sentenceCase(RETURN_REQUEST_COPY.eyebrow)}</GlassHeading>
              ) : (
                <Eyebrow accessibilityRole="header">{RETURN_REQUEST_COPY.eyebrow}</Eyebrow>
              )
            }
          />
        ) : null}
        {canReportProblem ? (
          <Button
            block
            wrap
            variant="outline"
            onPress={() =>
              router.push({
                pathname: '/maintenance/new',
                // Hints only: the form's server side re-derives the order
                // against this organization before attaching it.
                params: returnProblemLaunchParams(r),
              } as unknown as Href)
            }
            leading={<Wrench size={16} color={c.ink} strokeWidth={1.5} />}
          >
            {RETURN_PROBLEM_LABEL}
          </Button>
        ) : null}

        {lg ? (
          <GlassHeading>History</GlassHeading>
        ) : (
          <Eyebrow accessibilityRole="header">HISTORY</Eyebrow>
        )}
        <Card padding={14}>
          <View style={{ gap: 10 }}>
            {wb.chain.length === 0 ? (
              <Body size={13} muted>
                No history yet.
              </Body>
            ) : (
              wb.chain.map((e, i) => (
                <View key={`${e.at}-${i}`} accessible accessibilityLabel={`${e.label}${e.actorName ? `, ${e.actorName}` : ''}`}>
                  <Body size={13.5} color={c.ink}>
                    {e.label}
                  </Body>
                  <Mono size={11} color={c.ink3}>
                    {new Date(e.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                    {e.actorName ? ` · ${e.actorName}` : ''}
                  </Mono>
                </View>
              ))
            )}
          </View>
        </Card>
      </ScrollView>

      {sheet ? (
        <ReturnActionSheet
          visible
          mode={sheet}
          workbench={wb}
          online={!offline}
          onClose={() => setSheet(null)}
          onDone={(done) => {
            setSheet(null);
            setNotice(done.message);
            if (done.workbench) adopt(done.workbench);
            else void load();
            onChanged?.();
          }}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 32, gap: 14 },
  cards: { gap: 10 },
  // RX-2: a returning card and its REPLACEMENT side by side on the iPad.
  pair: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  card: { flexGrow: 1, flexBasis: 320 },
  photo: { width: 72, height: 72, borderRadius: 10, borderWidth: 1 },
  // An order link: a frame at least 44pt tall around its words.
  link: { minHeight: MIN_TAP, justifyContent: 'center', alignSelf: 'flex-start' },
  // The warning wash's note (the Rentals list's stale banner recipe).
  banner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    padding: 12,
    borderRadius: 10,
  },
  failed: { paddingTop: 40, paddingHorizontal: 24, alignItems: 'center' },
});
