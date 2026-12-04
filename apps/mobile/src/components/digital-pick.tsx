import { Landmark } from 'lucide-react-native';
import * as React from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import {
  digitalPickCompletionConfirm,
  lineOwedUnits,
  orderLineItemName,
  READINESS_NEEDS_CONNECTION_COPY,
  type OrderReadinessResult,
} from '@stockpilot/core';

import { MIN_TAP } from '@/components/item-verification-card';
import { PickRackChooser } from '@/components/pick-rack-chooser';
import {
  GlassPickHead,
  glassOrderStyles,
  glassPickRing,
} from '@/components/ui/glass/screens/order';
import { useGlass } from '@/components/ui/glass/use-glass';
import { Body, Eyebrow, Mono } from '@/components/ui/text';
import { BUTTON_RADIUS } from '@/components/ui/tones';
import {
  getOrderDetail,
  getPickRackOptions,
  recordPickedLine,
  transitionOrder,
  type OrderDetailLine,
} from '@/lib/orders-api';
import { completionConfirmButtons, completionConfirmMessage } from '@/lib/pick-completion';
import {
  choiceDropped,
  chosenPickRacks,
  createCompleteGate,
  PICK_RACKS_SESSION_START,
  pickCompleteBody,
  pickCompleteRefusal,
  pickCompletionRacks,
  pickingFor,
  pickRacksReducer,
  rackChoiceHoldsUpdate,
  racksByLine,
  racksForConfirm,
  racksOnScreen,
  racksUnavailable,
  racksUnavailableSentence,
  rackToLandOn,
  rereadOnReconnect,
  sameItemLines,
  withPickRacks,
  type CompleteGate,
  type PickRackChoices,
  type PickRackLine,
  type PickRefusalFocus,
} from '@/lib/pick-racks';
import {
  mergePickQuantities,
  pickedFromText,
  seedSavedQuantities,
} from '@/lib/pick-quantities';
import {
  PICK_QTY_FIELD_MIN_WIDTH,
  PICK_QTY_FONT_SIZE,
  PICK_QTY_MAX_FONT_SIZE_MULTIPLIER,
  PICK_QTY_PADDING_X,
} from '@/lib/pick-qty-field';
import { FONT, RADIUS, TYPE_CEILING, capTo } from '@/lib/theme';
import { useHoldUpdatePrompt } from '@/lib/update-prompt-holds';
import { useTheme } from '@/lib/use-theme';

/**
 * Native line-by-line digital picking — the mobile parity for the web
 * DigitalPick workspace. Previously the app could only "mark all complete"
 * (every line at its full requested qty). Here a picker enters the ACTUAL
 * quantity picked per line (supporting partial picks), saves each, then
 * completes — which decrements stock by the picked amounts.
 *
 * Invariant carried over from web: before completing we FLUSH any typed-but-
 * unsaved line quantities, because complete_picking only decrements stock for
 * lines whose quantity_picked was persisted (a NULL line falls back to its
 * requested qty only when EVERY line is NULL — the old bulk path).
 *
 * F2-2 (SO-000100): Complete asks first, in core's words, whenever a line
 * will come up short, the pick would fail (units in Staging are never
 * picked), or stock could not be checked: core digitalPickCompletionConfirm
 * decides (the web digital pick's own), lib/pick-completion.ts makes it an
 * Alert.
 * "Review short lines" puts the cursor in the first short line's quantity
 * here, as the web digital pick does: the confirm's line comes from what the
 * picker typed, so the count is what to check first. The line's own fixes
 * (lower, remove) stay on the order screen, where a line short by readiness
 * offers them.
 *
 * Racks (0495/0496, the web pick screen's): each line shows the racks holding
 * its item in the order's warehouse, the suggested one first
 * (components/pick-rack-chooser.tsx); once a quantity is entered the picker
 * may take it from another rack or split it across racks, by tap (there is no
 * scan path here). A line left alone sends nothing and is drawn by the
 * server's rule, as before. Complete then always asks first, listing where the
 * stock will come from, with "Change racks" to go back. The racks are read
 * beside the lines; when they cannot be read (offline, refused, a fault) the
 * screen says so in core's sentence and the pick works as before, with no
 * rack choice. Nothing is queued: Complete needs a connection, and the server
 * checks every chosen rack against the stock at that moment
 * (lib/pick-racks.ts).
 *
 * The redesign look: each line on the reference's card (DESIGN-SPEC 6.7), its
 * SKU and figures in muted mono (ink3, AA), the charter on the accent wash,
 * the quantity in the reference's count input (the recessed fill, the
 * stronger border). Complete picking is the one ink button (it commits the
 * pick: 52pt, the shared Button's corner and label); a line's Save is an
 * outline whose edge turns ink while the line has unsaved changes, so the
 * screen never shows a column of ink buttons. Every word, gate and the
 * flush-before-complete rule are unchanged.
 */
export function DigitalPick({
  orderId,
  onCompleted,
  canPick = true,
  reloadToken = 0,
  offline = false,
  readiness = null,
}: {
  orderId: string;
  /** Called after a successful complete so the parent screen can reload. */
  onCompleted: () => void;
  /**
   * Bump to pull fresh lines in WITHOUT discarding work in progress — the
   * parent uses it after items are added mid-pick.
   *
   * This exists because the parent used to remount the workspace with a
   * changing `key`. That threw away every typed-but-unsaved quantity: they live
   * in local `qty` state and only reach the server on Save or Complete, so a
   * picker who had entered 3 and 5 lost both, and a following "Complete
   * picking" saw no dirty lines and shipped those lines at zero. A merging
   * reload keeps the typed values and seeds only the lines that are new.
   */
  reloadToken?: number;
  /**
   * Whether the viewer may actually pick this order. The parent screen decides
   * this from the picking claim/lock rules (assigned picker or a manager). When
   * false we render a muted notice instead of the pick inputs — defense-in-depth
   * so the workspace can never be shown to a non-claimant even if mis-rendered
   * (the server also rejects the write).
   */
  canPick?: boolean;
  /**
   * No connection: Save and Complete are disabled with the reason ("Needs a
   * connection."). The inputs stay, and so does everything typed in them:
   * the workspace is never unmounted for a dropped connection, because the
   * typed quantities live only here until Save or Complete.
   */
  offline?: boolean;
  /**
   * F2-2: the order screen's readiness (core's assessment), which the
   * completion confirm projects what the picker entered against. Null when
   * it was not read or failed: the confirm then says stock couldn't be
   * checked, and is never skipped.
   */
  readiness?: OrderReadinessResult | null;
}) {
  const { c } = useTheme();
  const lg = useGlass();
  const inkAction = [styles.textAction, { color: c.ink }];
  const completeText = [styles.completeLabel, { color: c.paper }];
  const [lines, setLines] = React.useState<OrderDetailLine[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  // Current text in each line's input, and the last-persisted qty per line.
  const [qty, setQty] = React.useState<Record<string, string>>({});
  const [saved, setSaved] = React.useState<Record<string, number>>({});
  const [savingLine, setSavingLine] = React.useState<string | null>(null);
  const [completing, setCompleting] = React.useState(false);
  // Each line's quantity field, so "Review short lines" can take the picker
  // straight to it.
  const inputs = React.useRef<Record<string, TextInput | null>>({});
  // The racks for this pick and what the picker chose per line (0495), as
  // one state (lib/pick-racks.ts pickRacksReducer, tested on its own). A
  // choice lives only here until Complete sends it.
  const [racksSession, dispatchRacks] = React.useReducer(
    pickRacksReducer,
    PICK_RACKS_SESSION_START,
  );
  const rackChoice = racksSession.choices;
  // Each line's split quantity fields, by line then rack, so a refused rack
  // lands on the line's racks.
  const rackInputs = React.useRef<Record<string, Record<string, TextInput | null>>>({});
  // Only the newest read of the racks is kept (a reload after an add can
  // overtake the first read).
  const racksRead = React.useRef(0);
  // Complete picking runs once: one confirmation, one request (lib/pick-racks.ts).
  const gateRef = React.useRef<CompleteGate | null>(null);
  function completeGate(): CompleteGate {
    return (gateRef.current ??= createCompleteGate());
  }

  // Resolves true when this read answered and was still the newest, so the
  // racks on screen are the ones it read (a refusal may then say so).
  const loadRacks = React.useCallback(async (): Promise<boolean> => {
    const seq = ++racksRead.current;
    try {
      const options = await getPickRackOptions(orderId);
      if (seq !== racksRead.current) return false;
      // A choice whose racks are all still listed is kept; one naming a rack
      // no longer listed goes back to the suggestion, and its line says so.
      dispatchRacks({ type: 'read_ok', options });
      return true;
    } catch {
      if (seq !== racksRead.current) return false;
      // Not readable: the screen says so. Racks read well before stay, with
      // the choices made on them (the server re-checks them at Complete);
      // with none read yet, every line is drawn by the server's rule.
      dispatchRacks({ type: 'read_failed' });
      return false;
    }
  }, [orderId]);

  const load = React.useCallback(
    async (preserveTyped = false) => {
      setError(null);
      // The racks are read beside the lines; their failure never stops the pick.
      void loadRacks();
      try {
        const detail = await getOrderDetail(orderId);
        setLines(detail.lines);
        // `saved` is always re-seeded from the server: it is the persisted
        // truth and what isDirty() compares against. `qty` is the picker's
        // in-progress input, so on a merging reload it is kept for every line
        // already on screen and seeded only for lines that are new. Both rules
        // live in lib/pick-quantities.ts so they are testable on their own.
        setQty((prev) => mergePickQuantities(prev, detail.lines, preserveTyped));
        setSaved(seedSavedQuantities(detail.lines));
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load order lines.');
      }
    },
    [orderId, loadRacks],
  );

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount: load()'s only pre-await set clears a stale error (a no-op on mount, load-bearing for the reloadToken path); every result set is post-await
    void load();
  }, [load]);

  // Refresh on demand (a line was added while the workspace was open). The ref
  // makes the first render a no-op, so this never double-fetches on mount.
  const seenToken = React.useRef(reloadToken);
  React.useEffect(() => {
    if (seenToken.current === reloadToken) return;
    seenToken.current = reloadToken;
    void load(true);
  }, [reloadToken, load]);

  // Racks that could not be read are read again when the connection comes
  // back (or on "Tap to retry"). Only on the change from offline to online: a
  // read that fails while online is not retried here, so it cannot loop.
  const wasOffline = React.useRef(offline);
  React.useEffect(() => {
    const reread = rereadOnReconnect(wasOffline.current, offline, racksSession.read);
    wasOffline.current = offline;
    if (reread) void loadRacks();
  }, [offline, racksSession.read, loadRacks]);

  // A line's picked quantity from its field (lib/pick-quantities.ts: a saved
  // fractional quantity is read as saved, typed digits as whole units).
  function clampFor(line: OrderDetailLine, raw: string): number {
    return pickedFromText(raw, Number(line.quantity_requested) || 0);
  }

  function isDirty(line: OrderDetailLine): boolean {
    return clampFor(line, qty[line.id] ?? '0') !== (saved[line.id] ?? 0);
  }

  /**
   * What a line takes at completion: complete_picking's min(entered, owed)
   * (core lineOwedUnits, the one definition of owed, pattern #26).
   */
  function linePicking(line: OrderDetailLine): number {
    return pickingFor(
      clampFor(line, qty[line.id] ?? '0'),
      lineOwedUnits({
        quantityRequested: line.quantity_requested,
        quantityFulfilled: line.quantity_fulfilled,
      }),
    );
  }

  /** Each line as the rack helpers read it. */
  function pickLines(): PickRackLine[] {
    return (lines ?? []).map((l) => ({
      id: l.id,
      // The line's item_id (as the web reads it), even when the item is not readable.
      itemId: l.item_id ?? l.item?.id ?? null,
      itemName: orderLineItemName(l.item),
      picking: linePicking(l),
    }));
  }

  const optionsByLine = React.useMemo(
    () => racksByLine(racksOnScreen(racksSession)),
    [racksSession],
  );
  // Lines whose item is on another line of the order (all its lines): no rack
  // choice, a plain list (sameItemLines; the send check, the update hold and
  // the confirmation apply the same rule).
  const sameItem = sameItemLines(pickLines());

  // A picked quantity not yet saved, or a rack chosen on a line that picks
  // something and not yet sent: the phone update pop-up waits (B44).
  useHoldUpdatePrompt((lines ?? []).some(isDirty) || rackChoiceHoldsUpdate(rackChoice, pickLines()), 'pick');

  /** A line's quantity typed: a quantity cleared (or 0) drops its rack choice. */
  function typeQuantity(line: OrderDetailLine, text: string) {
    setQty((q) => ({ ...q, [line.id]: text }));
    dispatchRacks({
      type: 'quantity',
      lineId: line.id,
      picking: pickingFor(
        clampFor(line, text),
        lineOwedUnits({
          quantityRequested: line.quantity_requested,
          quantityFulfilled: line.quantity_fulfilled,
        }),
      ),
    });
  }

  /**
   * After a refusal: the line's quantity, or its racks: the first ticked
   * rack's quantity of a split (one that can be typed in). A single rack:
   * nothing to type in; the alert names the item.
   */
  function landOn(focus: PickRefusalFocus | null, choices: PickRackChoices) {
    if (!focus) return;
    if (focus.on === 'quantity') {
      inputs.current[focus.lineId]?.focus();
      return;
    }
    // A split lands on the rack that gives more than it holds, else its first
    // ticked rack (rackToLandOn).
    const rack = rackToLandOn(
      choices[focus.lineId],
      optionsByLine.get(focus.lineId) ?? [],
      focus.locationId,
    );
    if (rack) rackInputs.current[focus.lineId]?.[rack]?.focus();
  }

  async function saveLine(line: OrderDetailLine) {
    const n = clampFor(line, qty[line.id] ?? '0');
    setSavingLine(line.id);
    try {
      await recordPickedLine(orderId, line.id, n);
      setSaved((s) => ({ ...s, [line.id]: n }));
      setQty((q) => ({ ...q, [line.id]: String(n) }));
    } catch (e) {
      Alert.alert('Could not save pick', e instanceof Error ? e.message : 'Please try again.');
    } finally {
      setSavingLine(null);
    }
  }

  // Runs with the screen as it was when the confirmation opened (this
  // render's lines, quantities, racks and choices): what is sent is what the
  // confirmation showed. The server re-checks every rack.
  async function complete() {
    const gate = completeGate();
    if (!gate.send()) return;
    if (!lines) {
      gate.done();
      return;
    }
    const picks = pickLines();
    const chosen = chosenPickRacks(picks, rackChoice, optionsByLine, racksSession.read === 'ok');
    if (!chosen.ok) {
      gate.done();
      Alert.alert('Could not complete picking', chosen.message, [
        {
          text: 'OK',
          onPress: () =>
            landOn({ lineId: chosen.lineId, on: 'racks', locationId: chosen.locationId }, rackChoice),
        },
      ]);
      return;
    }
    setCompleting(true);
    try {
      // Flush any typed-but-unsaved quantities first so complete_picking sees
      // accurate per-line numbers (see the invariant note above).
      for (const l of lines) {
        if (isDirty(l)) {
          const n = clampFor(l, qty[l.id] ?? '0');
          await recordPickedLine(orderId, l.id, n);
          setSaved((s) => ({ ...s, [l.id]: n }));
        }
      }
      await transitionOrder(orderId, pickCompleteBody(chosen.racks));
      // Sent: nothing is left to hold the update pop-up for.
      dispatchRacks({ type: 'sent' });
      onCompleted();
    } catch (e) {
      // A refused rack names its line's item and lands on its racks; this
      // warehouse short (0496) lands on the line's quantity; both read the
      // racks again (stock moved) before saying so. The words that say the
      // racks shown are up to date are used only when that read answered.
      // No answer from the server: the app's connection sentence, never the
      // network library's own text. Anything else: its message, as before.
      const refusal = pickCompleteRefusal(e, picks);
      const refreshed = refusal.rereadRacks ? await loadRacks() : false;
      Alert.alert(
        'Could not complete picking',
        refreshed ? refusal.message : refusal.unrefreshedMessage,
        [{ text: 'OK', onPress: () => landOn(refusal.focus, rackChoice) }],
      );
    } finally {
      setCompleting(false);
      gate.done();
    }
  }

  // The completion confirm (F2-2, the SO-000100 fix): core's words, over
  // what the picker entered. Shown whenever a line comes up short, the pick
  // would fail, or stock could not be checked (never skipped then). With the
  // racks (0495) it also says where the stock will come from, so it is shown
  // every time; a rack choice that does not add up is refused first, in the
  // server's words, before anything is asked or saved. One confirmation at a
  // time: a second tap while one is open (or the request is out) does
  // nothing; closing it without completing lets Complete be tapped again.
  function onCompleteClick() {
    if (!lines) return;
    const gate = completeGate();
    if (!gate.ask()) return;
    const picks = pickLines();
    const chosen = chosenPickRacks(picks, rackChoice, optionsByLine, racksSession.read === 'ok');
    if (!chosen.ok) {
      gate.close();
      Alert.alert('Could not complete picking', chosen.message, [
        {
          text: 'OK',
          onPress: () =>
            landOn({ lineId: chosen.lineId, on: 'racks', locationId: chosen.locationId }, rackChoice),
        },
      ]);
      return;
    }
    const core = digitalPickCompletionConfirm(
      lines.map((l) => {
        // The one definition of owed (core lineOwedUnits, pattern #26).
        const owedBefore = lineOwedUnits({
          quantityRequested: l.quantity_requested,
          quantityFulfilled: l.quantity_fulfilled,
        });
        return {
          id: l.id,
          itemName: l.item?.name ?? null,
          owed: owedBefore,
          picking: clampFor(l, qty[l.id] ?? '0'),
        };
      }),
      readiness,
    );
    const confirm = withPickRacks(
      core,
      pickCompletionRacks(picks, racksForConfirm(racksSession), rackChoice),
    );
    if (confirm) {
      Alert.alert(
        confirm.title,
        completionConfirmMessage(confirm),
        completionConfirmButtons(confirm, {
          onReview: reviewLine,
          onComplete: () => void complete(),
          onClose: gate.close,
        }),
        { onDismiss: gate.close },
      );
      return;
    }
    void complete();
  }

  // "Review short lines": the first short line's quantity takes the focus so
  // the count can be checked (the web digital pick's behaviour). Never the
  // order-line editor: a mistyped count is fixed here, not by changing the
  // customer's order.
  function reviewLine(lineId: string | null) {
    if (lineId) inputs.current[lineId]?.focus();
  }

  if (!canPick) {
    // Locked to another picker — show a muted notice, never the pick inputs.
    return (
      <View
        style={[
          styles.card,
          { borderColor: c.hair, backgroundColor: c.card, padding: 14 },
          lg && glassOrderStyles(lg).lockedCard,
        ]}
      >
        <Body size={13} color={c.ink3}>
          Being picked by another picker.
        </Body>
      </View>
    );
  }
  if (error) {
    return (
      <View style={{ gap: 8 }}>
        <Body size={13} color={c.critText} accessibilityRole="alert">
          {error}
        </Body>
        <Pressable
          onPress={() => void load()}
          accessibilityRole="button"
          style={{ minHeight: MIN_TAP, justifyContent: 'center', alignSelf: 'flex-start' }}
        >
          <Text style={inkAction} maxFontSizeMultiplier={ACTION_CAP}>
            Tap to retry
          </Text>
        </Pressable>
      </View>
    );
  }
  if (!lines) {
    return <ActivityIndicator color={c.ink} />;
  }

  const anyPicked = lines.some((l) => clampFor(l, qty[l.id] ?? '0') > 0);
  const allPicked = lines.every((l) => clampFor(l, qty[l.id] ?? '0') > 0);

  function fillAll() {
    setQty((q) => {
      const next = { ...q };
      for (const l of lines!) next[l.id] = String(Number(l.quantity_requested) || 0);
      return next;
    });
  }

  return (
    <View style={{ gap: 12 }}>
      {lg ? (
        <GlassPickHead
          lg={lg}
          lines={lines.map((l) => ({
            requested: Number(l.quantity_requested) || 0,
            picked: clampFor(l, qty[l.id] ?? '0'),
          }))}
        />
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Eyebrow>DIGITAL PICKING</Eyebrow>
        <View style={{ flex: 1 }} />
        {/* Quick path: set every line to its requested qty (still Save/Complete). */}
        <Pressable
          onPress={fillAll}
          accessibilityRole="button"
          style={
            lg ? glassOrderStyles(lg).fillAll : { minHeight: MIN_TAP, justifyContent: 'center' }
          }
        >
          <Text
            style={lg ? glassOrderStyles(lg).fillAllLabel : inkAction}
            maxFontSizeMultiplier={ACTION_CAP}
          >
            Fill all as requested
          </Text>
        </Pressable>
      </View>
      {racksUnavailable(racksSession) ? (
        <View style={{ gap: 2 }}>
          <Body size={12.5} muted>
            {racksUnavailableSentence(racksSession, pickLines())}
          </Body>
          <Pressable
            onPress={() => void loadRacks()}
            accessibilityRole="button"
            style={{ minHeight: MIN_TAP, justifyContent: 'center', alignSelf: 'flex-start' }}
          >
            <Text style={inkAction} maxFontSizeMultiplier={ACTION_CAP}>
              Tap to retry
            </Text>
          </Pressable>
        </View>
      ) : null}
      {lines.map((line) => {
        const requested = Number(line.quantity_requested) || 0;
        const dirty = isDirty(line);
        const lineRacks = optionsByLine.get(line.id) ?? [];
        return (
          <View
            key={line.id}
            style={[
              styles.card,
              { borderColor: c.hair, backgroundColor: c.card, padding: 12, gap: 8 },
              lg && glassOrderStyles(lg).pickCard,
              lg && glassPickRing(lg, dirty ? 0 : (saved[line.id] ?? 0), requested),
            ]}
          >
            <Body
              size={lg ? 16 : 14}
              color={c.ink}
              style={lg ? glassOrderStyles(lg).pickName : { fontFamily: FONT.display }}
            >
              {line.item?.name ?? 'Item'}
            </Body>
            <Mono size={lg ? 13 : 11.5} color={c.ink3}>
              {line.item?.sku ?? '—'} · requested {requested}
            </Mono>
            {line.item?.charter_name ? (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  alignSelf: 'flex-start',
                  // maxWidth + flexShrink are BOTH required for numberOfLines
                  // to ellipsize in RN (default flexShrink is 0; a flex-start
                  // chip is otherwise measured at max-content and overflows).
                  maxWidth: '100%',
                  gap: 3,
                  paddingHorizontal: 6,
                  paddingVertical: 1,
                  borderRadius: 999,
                  // The accent tone's pill (tones.ts pillTone 'ok'): the
                  // per-mode accent on its wash, AA in both modes.
                  backgroundColor: c.accentWash,
                }}
              >
                <Landmark size={10} color={c.accent} />
                <Mono size={10} color={c.accent} numberOfLines={1} style={{ flexShrink: 1 }}>
                  {line.item.charter_code
                    ? `${line.item.charter_name} (${line.item.charter_code})`
                    : line.item.charter_name}
                </Mono>
              </View>
            ) : null}
            {/* Wraps at the largest text sizes, where the field, "of 30" and
                Save no longer fit on one line of a phone, instead of pushing
                Save past the card. One line at every other size. */}
            <View
              style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 10,
              }}
            >
              <TextInput
                ref={(el) => {
                  inputs.current[line.id] = el;
                }}
                accessibilityLabel={`Picked, ${line.item?.name ?? 'Item'}, of ${requested}`}
                value={qty[line.id] ?? '0'}
                onChangeText={(t) => typeQuantity(line, t)}
                onBlur={() =>
                  setQty((q) => ({ ...q, [line.id]: String(clampFor(line, q[line.id] ?? '0')) }))
                }
                keyboardType="number-pad"
                selectTextOnFocus
                // The typed quantity stops growing at the input ceiling (24pt)
                // and the box is wide enough for three digits at that size: it
                // was a fixed 84pt box with uncapped text, so at AX5 "30" showed
                // as "3" (lib/pick-qty-field.ts).
                maxFontSizeMultiplier={PICK_QTY_MAX_FONT_SIZE_MULTIPLIER}
                style={[
                  {
                    minWidth: PICK_QTY_FIELD_MIN_WIDTH,
                    minHeight: MIN_TAP,
                    borderWidth: 1,
                    borderColor: c.hair2,
                    backgroundColor: c.sunk,
                    borderRadius: 10,
                    paddingVertical: 8,
                    paddingHorizontal: PICK_QTY_PADDING_X,
                    color: c.ink,
                    fontFamily: FONT.mono,
                    fontSize: PICK_QTY_FONT_SIZE,
                    textAlign: 'center',
                  },
                  lg && glassOrderStyles(lg).pickQty,
                ]}
              />
              <Mono
                size={lg ? 15 : 11.5}
                color={c.ink3}
                style={lg ? glassOrderStyles(lg).pickOf : undefined}
              >
                of {requested}
              </Mono>
              <View style={{ flex: 1 }} />
              <Pressable
                onPress={() => void saveLine(line)}
                disabled={!dirty || savingLine === line.id || offline}
                accessibilityRole="button"
                accessibilityState={{ disabled: !dirty || savingLine === line.id || offline }}
                style={[
                  {
                    minHeight: MIN_TAP,
                    justifyContent: 'center',
                    borderWidth: 1,
                    // Unsaved changes: the ink edge (an outline, not a second
                    // ink fill on the screen); saved: the stronger border.
                    borderColor: dirty ? c.ink : c.hair2,
                    borderRadius: 10,
                    paddingVertical: 8,
                    paddingHorizontal: 16,
                    opacity: !dirty || savingLine === line.id || offline ? 0.4 : 1,
                    backgroundColor: c.card,
                  },
                  lg && glassOrderStyles(lg).saveCapsule,
                  lg && (dirty ? glassOrderStyles(lg).saveCapsuleDirty : null),
                ]}
              >
                <Text
                  style={
                    lg
                      ? dirty
                        ? glassOrderStyles(lg).saveLabelDirty
                        : glassOrderStyles(lg).saveLabel
                      : inkAction
                  }
                  maxFontSizeMultiplier={ACTION_CAP}
                >
                  {savingLine === line.id ? 'Saving…' : dirty ? 'Save' : 'Saved'}
                </Text>
              </Pressable>
            </View>
            {lineRacks.length > 0 ? (
              <PickRackChooser
                itemName={orderLineItemName(line.item)}
                options={lineRacks}
                picking={linePicking(line)}
                state={rackChoice[line.id]}
                onChange={(next) => dispatchRacks({ type: 'choose', lineId: line.id, state: next })}
                disabled={completing}
                splitInputRef={(locationId, el) => {
                  (rackInputs.current[line.id] ??= {})[locationId] = el;
                }}
                choice={!sameItem.has(line.id)}
                choiceDropped={choiceDropped(racksSession, line.id)}
              />
            ) : null}
          </View>
        );
      })}

      <Pressable
        onPress={onCompleteClick}
        disabled={!anyPicked || completing || offline}
        accessibilityRole="button"
        accessibilityState={{ disabled: !anyPicked || completing || offline }}
        style={[
          {
            minHeight: Math.max(MIN_TAP, 52),
            justifyContent: 'center',
            borderRadius: BUTTON_RADIUS.md,
            paddingVertical: 8,
            paddingHorizontal: 20,
            alignItems: 'center',
            backgroundColor: c.ink,
            opacity: !anyPicked || completing || offline ? 0.4 : 1,
          },
          lg && glassOrderStyles(lg).complete,
        ]}
      >
        <Text
          style={lg ? glassOrderStyles(lg).completeLabel : completeText}
          maxFontSizeMultiplier={COMPLETE_CAP}
        >
          {completing
            ? 'Completing…'
            : allPicked
              ? 'Complete picking'
              : 'Complete picking (partial)'}
        </Text>
      </Pressable>
      {offline ? (
        <Body size={12.5} muted>
          {READINESS_NEEDS_CONNECTION_COPY}
        </Body>
      ) : null}
    </View>
  );
}

/** A text action's words are control chrome (the shared Button's ceiling). */
const ACTION_CAP = capTo(13, TYPE_CEILING.control);
/** Complete picking: the 52pt ink button's 15.5pt label, at the same ceiling. */
const COMPLETE_CAP = capTo(15.5, TYPE_CEILING.control);

const styles = StyleSheet.create({
  // The reference's card (DESIGN-SPEC 6.7): the card fill in the hairline.
  card: { borderWidth: 1, borderRadius: RADIUS.card },
  textAction: { fontFamily: FONT.display, fontSize: 13 },
  completeLabel: { fontFamily: FONT.display, fontSize: 15.5, textAlign: 'center' },
});
