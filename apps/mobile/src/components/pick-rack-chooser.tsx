import * as React from 'react';
import {
  AccessibilityInfo,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';

import {
  pickRackPlaceLabel,
  pickRacksUnlistedSentence,
  type PickRackOption,
} from '@stockpilot/core';

import { MIN_TAP } from '@/components/item-verification-card';
import { CHECKBOX_SIZE, CheckboxMark } from '@/components/ui/checkbox';
import { Body } from '@/components/ui/text';
import { PICK_RACK_CHOICE_DROPPED_COPY, PICK_RACK_SAME_ITEM_COPY } from '@/lib/proposed-copy';
import {
  chooserFocusAfter,
  chooserView,
  pickRackQty,
  restingRacks,
  setSplitQuantity,
  splitFrom,
  splitOffered,
  toggleSplitRack,
  totalAnnouncement,
  type PickRackLineState,
} from '@/lib/pick-racks';
import {
  PICK_QTY_FIELD_MIN_WIDTH,
  PICK_QTY_FONT_SIZE,
  PICK_QTY_MAX_FONT_SIZE_MULTIPLIER,
  PICK_QTY_PADDING_X,
} from '@/lib/pick-qty-field';
import { shouldStackRow } from '@/lib/dynamic-type-layout';
import { headingRowStyles, splitRowStyles } from '@/lib/pick-rack-layout';
import { FONT, TYPE_CEILING, capTo } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';

/**
 * Where a line of the digital pick is taken from (0495): the phone's twin of
 * the web PickRackChooser, word for word. The racks holding the item in the
 * order's warehouse, in the order the pick takes them, the suggested one
 * first.
 *
 *   - Nothing entered: the first four racks (what each holds, the first marked
 *     Suggested) and "and N more", with the one line saying what to do, as a
 *     plain list: no ring or box until a quantity is entered, since nothing
 *     here can be chosen yet (the web draws a faint ring; on a phone it read
 *     as a control).
 *   - A quantity entered: "Take N of <item> from", one rack as a radio per
 *     rack (the suggestion preselected; a rack that holds too little alone is
 *     offered but cannot be chosen), or "Split across racks" when the item is
 *     on more than one listed rack: a box and a quantity per rack in whole
 *     units, with the running total. "Use suggested" goes back to the
 *     automatic order.
 *
 * LARGEST TEXT: past shouldStackRow's scale the heading and each split row
 * become columns (lib/pick-rack-layout.ts, which says why flexWrap cannot do
 * it): the heading and a rack's name each get the full width, with the
 * actions and the quantity under them, so a word ("Suggested", an item's
 * name) moves whole to the next line instead of breaking inside.
 *
 * Nothing is sent for a line the picker leaves alone. When the automatic split
 * cannot be known here, nothing is preselected and the line, left alone, is
 * drawn in the usual order.
 *
 * NO CHOICE (`choice` false: the line's item is on another line of the order,
 * lib/pick-racks.ts sameItemLines): the list stays, whatever quantity is
 * entered, and is plain: the racks and what each holds, as read, without the
 * hint or "Suggested" (nothing can be chosen, and the suggestion was worked
 * out for this line alone). The line is taken in the usual order. The web
 * chooser's `choice={false}`; the phone says why under the list
 * (PICK_RACK_SAME_ITEM_COPY), where the web says nothing.
 *
 * A CHOICE DROPPED by a new read of the racks (a rack it named is no longer
 * listed; lib/pick-racks.ts PickRacksSession.dropped): the line is on the
 * suggestion again, and says so under its heading
 * (PICK_RACK_CHOICE_DROPPED_COPY) until the picker chooses on it again.
 *
 * TAP ONLY: the pick screen has no scan path, and no rack or location barcode
 * exists to scan (the web chooser says the same).
 *
 * VOICEOVER: "Split across racks" and "Use suggested" each remove the control
 * pressed, so VoiceOver is moved on as the web chooser moves keyboard focus
 * (lib/pick-racks.ts chooserFocusAfter): after a split, to the first rack
 * quantity that can be typed in (else the first rack's box); after "Use
 * suggested", to "Split across racks" (else the first rack's box). A rack's
 * quantity is announced as dimmed until its box is ticked. The running total
 * is a live region on Android and is said on iOS when it changes, in the words
 * on screen.
 *
 * One look in both appearances: it reads no Liquid Glass branch of its own
 * (Body takes the appearance's face; the place names stand out by colour,
 * never by a face of their own), so the Classic proof is unchanged.
 */
export function PickRackChooser({
  itemName,
  options,
  picking,
  state,
  onChange,
  disabled = false,
  splitInputRef,
  choice = true,
  choiceDropped = false,
}: {
  itemName: string;
  /** This line's rows of pick_rack_options, any order: shown in the pick's order. */
  options: readonly PickRackOption[];
  /** What the line will take at completion: min(entered, owed). */
  picking: number;
  state: PickRackLineState | undefined;
  onChange: (next: PickRackLineState | undefined) => void;
  disabled?: boolean;
  /** Hands over each split quantity field (by rack), so a refusal can land on it. */
  splitInputRef?: (locationId: string, el: TextInput | null) => void;
  /** False for a line whose item is on another line of the order: a plain list. Default true. */
  choice?: boolean;
  /** A new read of the racks dropped this line's choice (lib/pick-racks.ts choiceDropped). */
  choiceDropped?: boolean;
}) {
  const { c } = useTheme();
  const stacked = shouldStackRow(useWindowDimensions().fontScale);
  const headingRow = headingRowStyles(stacked);
  const splitRow = splitRowStyles(stacked, CHECKBOX_SIZE);
  const ordered = React.useMemo(
    () => [...options].sort((a, b) => a.listOrder - b.listOrder),
    [options],
  );
  const canSplit = splitOffered(ordered);
  // The chooser with a quantity entered (null at rest, and on a line with no
  // choice).
  const view =
    choice && ordered.length > 0 && picking > 0 ? chooserView(ordered, picking, state) : null;
  const totalWords =
    view?.effective?.mode === 'split'
      ? `${pickRackQty(view.total)} of ${pickRackQty(picking)} chosen`
      : null;

  // Where VoiceOver goes after a control removed itself (set by the two
  // buttons, read after the render that removed them).
  const focusAfter = React.useRef<'split' | 'suggested' | null>(null);
  const qtyFields = React.useRef<Record<string, TextInput | null>>({});
  const boxes = React.useRef<Record<string, View | null>>({});
  const splitButton = React.useRef<View | null>(null);
  React.useEffect(() => {
    const want = focusAfter.current;
    if (!want) return;
    focusAfter.current = null;
    const target = chooserFocusAfter(want, view?.effective, ordered, canSplit);
    const node =
      target === null
        ? null
        : target.kind === 'split'
          ? splitButton.current
          : target.kind === 'quantity'
            ? qtyFields.current[target.locationId]
            : boxes.current[target.locationId];
    if (node) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
  });

  // The running total, said on iOS when it changes (Android reads the live
  // region below).
  const lastTotal = React.useRef<string | null>(null);
  React.useEffect(() => {
    const say = totalAnnouncement(lastTotal.current, totalWords);
    lastTotal.current = totalWords;
    if (say && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(say);
  }, [totalWords]);

  if (ordered.length === 0) return null;

  const box = {
    marginTop: 2,
    borderWidth: 1,
    borderColor: c.hair,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 4,
  } as const;

  // Nothing entered yet: the same box, so the choice is seen before a
  // quantity is typed. One short row a rack, at most four, then "and N
  // more": a plain list, with no ring or box, since nothing here takes a tap.
  // A line with no choice keeps it whatever is entered, without the hint or
  // "Suggested".
  if (!choice || !(picking > 0)) {
    const plain = !choice;
    const { shown, more, firstSuggested } = restingRacks(ordered);
    return (
      <View style={box} testID={plain ? 'pick-rack-plain' : 'pick-rack-resting'}>
        {plain ? null : (
          <Body size={12} color={c.ink3}>
            Enter a quantity, then choose the rack to take it from.
          </Body>
        )}
        {shown.map((o, i) => (
          <Body key={o.locationId} size={12.5} testID="pick-rack-resting-row">
            <Text style={{ color: c.ink }}>{pickRackPlaceLabel(o)}</Text>
            {!plain && i === 0 && firstSuggested ? (
              <>
                {' '}
                <Text style={{ color: c.ink3 }}>Suggested</Text>
              </>
            ) : null}
            <Text style={{ color: c.ink3 }}> · holds {pickRackQty(o.quantity)}</Text>
          </Body>
        ))}
        {more > 0 ? (
          <Body size={12} color={c.ink3}>
            and {more} more
          </Body>
        ) : null}
        {plain ? (
          <Body size={12} color={c.ink3} testID="pick-rack-same-item">
            {PICK_RACK_SAME_ITEM_COPY}
          </Body>
        ) : null}
      </View>
    );
  }

  const { suggestion, suggestedIds, unlisted, effective, takes, total } = view!;

  const placeWords = (o: PickRackOption) => (
    <>
      <Text style={{ color: c.ink }}>{pickRackPlaceLabel(o)}</Text>
      {suggestedIds.has(o.locationId) ? (
        <>
          {' '}
          <Text style={{ color: c.ink3 }}>Suggested</Text>
        </>
      ) : null}
    </>
  );
  const spokenPlace = (o: PickRackOption) =>
    `${pickRackPlaceLabel(o)}${suggestedIds.has(o.locationId) ? ', Suggested' : ''}`;

  return (
    <View style={box} testID="pick-rack-chooser">
      <View style={headingRow.row}>
        <Body size={12.5} style={headingRow.heading}>
          Take {pickRackQty(picking)} of {itemName} from
        </Body>
        <View style={headingRow.actions}>
          {effective?.mode !== 'split' && canSplit ? (
            <ChooserAction
              ref={splitButton}
              label="Split across racks"
              disabled={disabled}
              onPress={() => {
                focusAfter.current = 'split';
                onChange(splitFrom(takes));
              }}
            />
          ) : null}
          {state ? (
            <ChooserAction
              label="Use suggested"
              disabled={disabled}
              onPress={() => {
                focusAfter.current = 'suggested';
                onChange(undefined);
              }}
            />
          ) : null}
        </View>
      </View>
      {choiceDropped ? (
        <Body size={12} color={c.ink3} testID="pick-rack-choice-dropped">
          {PICK_RACK_CHOICE_DROPPED_COPY}
        </Body>
      ) : null}

      {effective?.mode !== 'split' ? (
        <View accessibilityRole="radiogroup">
          {ordered.map((o) => {
            const on = effective?.locationId === o.locationId;
            const short = o.quantity < picking;
            const off = disabled || (short && !on);
            const holds = short
              ? `Holds ${pickRackQty(o.quantity)}, not enough on its own`
              : `Holds ${pickRackQty(o.quantity)}`;
            return (
              <Pressable
                key={o.locationId}
                ref={(el) => {
                  boxes.current[o.locationId] = el;
                }}
                onPress={() => onChange({ mode: 'single', locationId: o.locationId })}
                disabled={off}
                accessibilityRole="radio"
                accessibilityLabel={`${spokenPlace(o)}, ${holds}`}
                accessibilityState={{ checked: on, disabled: off }}
                testID="pick-rack-option"
                style={{
                  minHeight: MIN_TAP,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 10,
                  opacity: off && !disabled ? 0.5 : 1,
                }}
              >
                <Ring c={c} on={on} />
                <View style={{ flex: 1 }}>
                  <Body size={13}>{placeWords(o)}</Body>
                  <Body size={12} color={c.ink3}>
                    {holds}
                  </Body>
                </View>
              </Pressable>
            );
          })}
        </View>
      ) : (
        <>
          {ordered.map((o) => {
            const chosen = effective.takes[o.locationId];
            const selected = chosen !== undefined;
            const placeLabel = pickRackPlaceLabel(o);
            return (
              <View
                key={o.locationId}
                testID="pick-rack-split-row"
                style={splitRow.row}
              >
                <Pressable
                  ref={(el) => {
                    boxes.current[o.locationId] = el;
                  }}
                  onPress={() => onChange(toggleSplitRack(effective.takes, o, !selected, picking))}
                  disabled={disabled}
                  accessibilityRole="checkbox"
                  accessibilityLabel={`${spokenPlace(o)}, holds ${pickRackQty(o.quantity)}`}
                  accessibilityState={{ checked: selected, disabled }}
                  style={[
                    { minHeight: MIN_TAP, flexDirection: 'row', alignItems: 'center', gap: 10 },
                    splitRow.label,
                  ]}
                >
                  <CheckboxMark checked={selected} disabled={disabled} />
                  <Body size={13} style={{ flexShrink: 1 }}>
                    {placeWords(o)}
                    <Text style={{ color: c.ink3 }}> · holds {pickRackQty(o.quantity)}</Text>
                  </Body>
                </Pressable>
                <TextInput
                  ref={(el) => {
                    qtyFields.current[o.locationId] = el;
                    splitInputRef?.(o.locationId, el);
                  }}
                  accessibilityLabel={`Quantity from ${placeLabel}`}
                  // Dimmed until its rack is ticked (it cannot be typed in).
                  accessibilityState={{ disabled: disabled || !selected }}
                  value={selected && chosen > 0 ? pickRackQty(chosen) : ''}
                  onChangeText={(t) => onChange(setSplitQuantity(effective.takes, o.locationId, t))}
                  editable={!disabled && selected}
                  placeholder="Qty"
                  placeholderTextColor={c.ink3}
                  keyboardType="number-pad"
                  selectTextOnFocus
                  // The pick's own quantity field: its size, ceiling and width.
                  maxFontSizeMultiplier={PICK_QTY_MAX_FONT_SIZE_MULTIPLIER}
                  style={{
                    ...splitRow.field,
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
                    opacity: selected ? 1 : 0.5,
                  }}
                />
              </View>
            );
          })}
          <Body
            size={12}
            color={total === picking ? c.ink3 : c.critText}
            accessibilityLiveRegion="polite"
            testID="pick-rack-total"
          >
            {totalWords}
          </Body>
        </>
      )}

      {!state && unlisted > 0 ? (
        <Body size={12} color={c.ink3}>
          {pickRacksUnlistedSentence(pickRackQty(unlisted))}
        </Body>
      ) : null}
      {!state && suggestion === null ? (
        <Body size={12} color={c.ink3} testID="pick-rack-usual">
          Left alone, this line is taken in the usual order, which can include places not listed
          here. Choose a rack to take it from one you know.
        </Body>
      ) : null}
    </View>
  );
}

/** "Split across racks" and "Use suggested": a text action at the 44pt target. */
function ChooserAction({
  label,
  onPress,
  disabled,
  ref,
}: {
  label: string;
  onPress: () => void;
  disabled: boolean;
  ref?: React.Ref<View>;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      ref={ref}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      style={{
        minHeight: MIN_TAP,
        justifyContent: 'center',
        paddingHorizontal: 6,
        opacity: disabled ? 0.4 : 1,
      }}
    >
      <Text
        style={{ fontFamily: FONT.display, fontSize: 12.5, color: c.ink }}
        maxFontSizeMultiplier={ACTION_CAP}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** A radio's ring: filled at its centre when chosen. */
function Ring({ c, on }: { c: ReturnType<typeof useTheme>['c']; on: boolean }) {
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: 18,
        height: 18,
        borderRadius: 9,
        borderWidth: 1.5,
        borderColor: on ? c.ink : c.ink4,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {on ? <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: c.ink }} /> : null}
    </View>
  );
}

/** A text action's words are control chrome (the shared Button's ceiling). */
const ACTION_CAP = capTo(12.5, TYPE_CEILING.control);
