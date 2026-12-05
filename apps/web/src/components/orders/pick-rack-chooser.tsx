'use client';

import * as React from 'react';

import {
  pickRackPlaceLabel,
  pickRacksTotal,
  pickRacksUnlistedSentence,
  roundPickQuantity,
  suggestedPickRacks,
  type PickRackOption,
  type PickRackTake,
} from '@stockpilot/core';

import { BlankZeroNumberInput } from '@/components/ui/blank-zero-number-input';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';

/**
 * What the picker chose for one line (0495). Undefined is "left alone": the
 * line sends nothing and is drawn in the automatic order, as before.
 *   - single: the whole line from one rack (the quantity follows the line's);
 *   - split: a quantity per rack.
 */
export type PickRackLineState =
  | { mode: 'single'; locationId: string }
  | { mode: 'split'; takes: Record<string, number> };

/**
 * The racks a line's choice takes for `picking` units, as the server reads
 * them: at four decimal places, as the database compares them (1 - 0.7 is
 * 0.30000000000000004 in floating point, which it would refuse).
 */
export function pickRackTakes(state: PickRackLineState, picking: number): PickRackTake[] {
  if (state.mode === 'single') {
    const q = roundPickQuantity(picking);
    return q > 0 ? [{ locationId: state.locationId, quantity: q }] : [];
  }
  return Object.entries(state.takes)
    .map(([locationId, quantity]) => ({ locationId, quantity: roundPickQuantity(quantity) }))
    .filter((t) => t.quantity > 0);
}

/** The DOM id of a line's rack group (a refused choice lands on it). */
export function pickRackGroupId(lineId: string): string {
  return `pick-racks-${lineId}`;
}

interface PickRackChooserProps {
  lineId: string;
  itemName: string;
  /** This line's places (pick_rack_options), any order: shown by listOrder. */
  options: readonly PickRackOption[];
  /** What the line will take at completion: min(entered, owed). */
  picking: number;
  state: PickRackLineState | undefined;
  onChange: (next: PickRackLineState | undefined) => void;
  disabled?: boolean;
  /**
   * False for a line whose item is on another line of the order (core
   * sameItemLineIds): only what each rack holds, whatever quantity is entered,
   * and nothing to choose. Default true.
   */
  choice?: boolean;
}

/** Racks a line lists before a quantity is entered; the rest are "and N more". */
export const RESTING_RACKS_SHOWN = 4;

function qty(n: number): string {
  return String(Math.round(n * 10_000) / 10_000);
}

/**
 * Where a line is taken from: the racks holding the item in the order's
 * warehouse, in the order the pick takes them, the suggested one first and
 * preselected. One rack: a radio per rack (one that holds too little alone is
 * offered but disabled). "Split across racks": a box and a quantity per rack,
 * with the running total; offered only when the line lists more than one rack
 * (with one there is nothing to split across; the phone's rule). "Use
 * suggested" goes back to the automatic order.
 * Nothing is sent for a line the picker leaves alone. When the automatic
 * split cannot be known here (a partial pick while places not listed are
 * involved; the database works it out for the full quantity only), nothing
 * is preselected and the line, left alone, is drawn in the usual order.
 *
 * Tap only: no rack or location barcode exists to scan (the item scan reads
 * item barcodes and SKUs).
 *
 * Keyboard: "Split across racks" and "Use suggested" each remove the button
 * that was pressed, which would drop focus onto the page. Focus goes on to
 * the first rack quantity that can be typed in (or the first rack's box when
 * none is chosen yet) after a split, and to "Split across racks" (or the
 * line's rack group) after "Use suggested".
 */
export function PickRackChooser({
  lineId,
  itemName,
  options,
  picking,
  state,
  onChange,
  disabled = false,
  choice = true,
}: PickRackChooserProps) {
  const headingId = React.useId();
  const hintId = React.useId();
  const ordered = React.useMemo(
    () => [...options].sort((a, b) => a.listOrder - b.listOrder),
    [options],
  );
  const groupRef = React.useRef<HTMLDivElement>(null);
  // Set by the two buttons that remove themselves, read after the render
  // that removed them.
  const focusAfter = React.useRef<'split' | 'suggested' | null>(null);
  React.useEffect(() => {
    const want = focusAfter.current;
    const group = groupRef.current;
    if (!want || !group) return;
    focusAfter.current = null;
    const target =
      want === 'split'
        ? (group.querySelector<HTMLElement>('[data-pick-rack-qty]:not(:disabled)') ??
          group.querySelector<HTMLElement>('[data-pick-rack-take]:not(:disabled)'))
        : group.querySelector<HTMLElement>('[data-pick-rack-split]:not(:disabled)');
    (target ?? group).focus();
  });
  if (ordered.length === 0) return null;

  // Nothing entered yet: the same box, so the choice is seen before a
  // quantity is typed (the owner looked for it and found only a grey line).
  // The first racks in the order the pick takes them, what each holds, and
  // the one line saying what to do. One short row a rack, at most
  // RESTING_RACKS_SHOWN of them and then "and N more" (an item can sit in
  // dozens of crates; the whole list comes once a quantity is entered), and
  // no empty controls, so an order of many lines stays short. Nothing here
  // can be chosen yet, so nothing here takes focus: the rings are drawings.
  // Screen readers hear the hint once, as the group's description (its
  // visible text is hidden from them). "Suggested" marks the first rack when
  // the automatic draw of the owed quantity takes from it (places not listed
  // can cover it all first).
  //
  // A line without a choice (`choice` false: its item is on another line of
  // the order) keeps this list whatever quantity is entered, plain: the racks
  // and what each holds, as read, without the hint, the rings or "Suggested"
  // (nothing here can be chosen, and the suggestion was worked out for this
  // line alone). The line is taken in the usual order.
  if (!choice || !(picking > 0)) {
    const plain = !choice;
    const firstSuggested = !plain && (ordered[0]?.suggestedTake ?? 0) > 0;
    const shown = ordered.slice(0, RESTING_RACKS_SHOWN);
    const more = ordered.length - shown.length;
    return (
      <div
        role="group"
        aria-label={`Racks holding ${itemName}`}
        aria-describedby={plain ? undefined : hintId}
        className="border-border mt-2.5 rounded-md border px-3 py-2"
        data-testid={plain ? 'pick-rack-plain' : 'pick-rack-resting'}
      >
        {plain ? null : (
          <p
            id={hintId}
            aria-hidden="true"
            className="text-muted-foreground text-[12px] leading-[18px]"
          >
            Enter a quantity, then choose the rack to take it from.
          </p>
        )}
        <ul className={plain ? 'grid gap-0.5' : 'mt-1 grid gap-0.5'}>
          {shown.map((o, i) => (
            <li
              key={o.locationId}
              className="flex items-center gap-2.5 text-[12.5px] leading-[18px]"
              data-testid="pick-rack-resting-row"
            >
              {plain ? null : (
                <span
                  aria-hidden="true"
                  className="size-3.5 shrink-0 rounded-full border border-[var(--ed-ink-4)] opacity-50"
                />
              )}
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="font-medium">{pickRackPlaceLabel(o)}</span>
                {i === 0 && firstSuggested ? (
                  <>
                    {' '}
                    <span className="text-muted-foreground ml-1 text-[11.5px]">Suggested</span>
                  </>
                ) : null}
                <span className="text-muted-foreground"> · holds {qty(o.quantity)}</span>
              </span>
            </li>
          ))}
          {more > 0 ? (
            <li
              className={
                plain
                  ? 'text-muted-foreground text-[12px] leading-[18px]'
                  : 'text-muted-foreground pl-6 text-[12px] leading-[18px]'
              }
              data-testid="pick-rack-resting-more"
            >
              and {more} more
            </li>
          ) : null}
        </ul>
      </div>
    );
  }

  // null: the automatic split for this quantity is not known here.
  const suggestion = suggestedPickRacks(ordered, picking);
  const suggestedIds = new Set((suggestion?.takes ?? []).map((t) => t.locationId));
  const unlisted = suggestion?.unlisted ?? 0;
  const effective: PickRackLineState | undefined =
    state ??
    (suggestion === null
      ? undefined
      : suggestion.takes.length === 1 && unlisted === 0
        ? { mode: 'single', locationId: suggestion.takes[0]!.locationId }
        : { mode: 'split', takes: Object.fromEntries(suggestion.takes.map((t) => [t.locationId, t.quantity])) });
  const takes = effective ? pickRackTakes(effective, picking) : [];
  const total = pickRacksTotal(takes);

  function label(o: PickRackOption): React.ReactNode {
    return (
      <>
        {pickRackPlaceLabel(o)}
        {suggestedIds.has(o.locationId) ? (
          <>
            {' '}
            <span className="text-muted-foreground ml-1 text-[11.5px] font-normal">Suggested</span>
          </>
        ) : null}
      </>
    );
  }

  function splitFromHere(): void {
    focusAfter.current = 'split';
    onChange({
      mode: 'split',
      takes: Object.fromEntries(takes.map((t) => [t.locationId, t.quantity])),
    });
  }

  return (
    <div
      ref={groupRef}
      id={pickRackGroupId(lineId)}
      role="group"
      aria-labelledby={headingId}
      tabIndex={-1}
      className="border-border mt-2.5 rounded-md border px-3 py-2.5 focus-visible:outline-none"
      data-testid="pick-rack-chooser"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span id={headingId} className="text-[12.5px] font-medium leading-[18px]">
          Take {qty(picking)} of {itemName} from
        </span>
        <div className="flex items-center gap-1">
          {effective?.mode !== 'split' && ordered.length > 1 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[12px] max-sm:h-11"
              disabled={disabled}
              onClick={splitFromHere}
              data-pick-rack-split=""
            >
              Split across racks
            </Button>
          ) : null}
          {state ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[12px] max-sm:h-11"
              disabled={disabled}
              onClick={() => {
                focusAfter.current = 'suggested';
                onChange(undefined);
              }}
            >
              Use suggested
            </Button>
          ) : null}
        </div>
      </div>

      {effective?.mode !== 'split' ? (
        <RadioGroup
          aria-labelledby={headingId}
          value={effective?.locationId ?? ''}
          onValueChange={(v) => onChange({ mode: 'single', locationId: v })}
          disabled={disabled}
          className="mt-1.5"
        >
          {ordered.map((o) => (
            <RadioGroupItem
              key={o.locationId}
              value={o.locationId}
              label={label(o)}
              description={
                o.quantity < picking
                  ? `Holds ${qty(o.quantity)}, not enough on its own`
                  : `Holds ${qty(o.quantity)}`
              }
              disabled={o.quantity < picking && effective?.locationId !== o.locationId}
              data-testid="pick-rack-option"
            />
          ))}
        </RadioGroup>
      ) : (
        <>
          <ul className="mt-1.5 grid gap-1.5">
            {ordered.map((o) => {
              const chosen = effective.takes[o.locationId];
              const selected = chosen !== undefined;
              const placeLabel = pickRackPlaceLabel(o);
              return (
                <li
                  key={o.locationId}
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1"
                  data-testid="pick-rack-split-row"
                >
                  <Checkbox
                    checked={selected}
                    disabled={disabled}
                    data-pick-rack-take=""
                    onCheckedChange={(on) => {
                      const next = { ...effective.takes };
                      if (on) {
                        const others = pickRacksTotal(
                          Object.entries(next).map(([locationId, quantity]) => ({ locationId, quantity })),
                        );
                        next[o.locationId] = roundPickQuantity(Math.min(o.quantity, Math.max(0, picking - others)));
                      } else {
                        delete next[o.locationId];
                      }
                      onChange({ mode: 'split', takes: next });
                    }}
                  >
                    <span>
                      {label(o)}
                      <span className="text-muted-foreground"> · holds {qty(o.quantity)}</span>
                    </span>
                  </Checkbox>
                  <BlankZeroNumberInput
                    aria-label={`Quantity from ${placeLabel}`}
                    min={0}
                    max={o.quantity}
                    step="any"
                    value={chosen ?? 0}
                    disabled={disabled || !selected}
                    onValueChange={(n) =>
                      onChange({
                        mode: 'split',
                        takes: { ...effective.takes, [o.locationId]: Math.max(0, n) },
                      })
                    }
                    placeholder="Qty"
                    data-pick-rack-qty=""
                    className="bg-sunk h-8 w-[72px] text-right font-mono tabular-nums max-sm:h-11"
                  />
                </li>
              );
            })}
          </ul>
          <p
            aria-live="polite"
            className={
              total === picking
                ? 'text-muted-foreground mt-1.5 text-[12px] leading-[18px]'
                : 'text-destructive mt-1.5 text-[12px] leading-[18px]'
            }
            data-testid="pick-rack-total"
          >
            {qty(total)} of {qty(picking)} chosen
          </p>
        </>
      )}

      {!state && unlisted > 0 ? (
        <p className="text-muted-foreground mt-1.5 text-[12px] leading-[18px]">
          {pickRacksUnlistedSentence(qty(unlisted))}
        </p>
      ) : null}
      {!state && suggestion === null ? (
        <p className="text-muted-foreground mt-1.5 text-[12px] leading-[18px]" data-testid="pick-rack-usual">
          Left alone, this line is taken in the usual order, which can include places not listed
          here. Choose a rack to take it from one you know.
        </p>
      ) : null}
    </div>
  );
}
