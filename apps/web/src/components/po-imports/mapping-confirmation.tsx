'use client';

import { AlertTriangle, Check, Loader2 } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';

import {
  AMBIGUOUS_COLUMN_MEANINGS,
  AMBIGUOUS_COLUMN_MEANING_LABELS,
  flaggedSportsMappings,
  lineNeedsMappingConfirmation,
  type AmbiguousColumnMeaning,
} from '@stockpilot/core';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { isControlFlow } from '@/lib/control-flow';
import { requestFailedMessage } from '@/lib/request-failure';
import { confirmPoImportMappingsAction } from '@/server/actions/po-imports';

import type { PoImportLineRow } from '@/server/services/po-imports';

/**
 * The AI mapping confirmation step.
 *
 * Requirements: "Never silently guess: show candidate mappings + confidence,
 * require confirmation, preserve source values, block import until required
 * mappings resolved."
 *
 * A bare "Number" column is the canonical case — it could be a jersey number,
 * a quantity, a serial, a style number, or a PO line number. The extractor is
 * instructed to LOWER its mapping confidence rather than guess, and every line
 * it flagged lands here with its source values shown beside the choice.
 *
 * EVERY FLAGGED VALUE IS SHOWN (final-review fix). The screen used to print
 * `jersey_number` alone while the predicate flags a line on any of the ten
 * mapped sports fields, so a low-confidence size, colour or style hint was
 * decided about without ever being seen — and then survived "Ignore". The row
 * now lists each flagged field with its label, and the choice governs all of
 * them: Ignore clears them, anything else keeps them.
 *
 * Nothing is pre-selected. There is no "accept all" and no default meaning:
 * the whole point of the step is that a human states what the column is.
 */
/**
 * Re-exported from core rather than reimplemented: this component and
 * `approve()` must agree exactly on which lines are flagged, or the screen
 * shows a block with no control (or hides one the server will refuse).
 */
export const needsMappingConfirmation = lineNeedsMappingConfirmation;

interface Props {
  poImportId: string;
  /** Every line of the import; the flagged ones are picked out here. */
  lines: PoImportLineRow[];
  /** False once the import is approved or canceled — then this is read-only. */
  editable: boolean;
  onConfirmed: () => void;
}

export function MappingConfirmation({ poImportId, lines, editable, onConfirmed }: Props) {
  const flagged = React.useMemo(() => lines.filter(needsMappingConfirmation), [lines]);
  const [choices, setChoices] = React.useState<Record<string, AmbiguousColumnMeaning>>({});
  const [busy, setBusy] = React.useState(false);

  if (flagged.length === 0) return null;

  const allAnswered = flagged.every((l) => choices[l.id] != null);

  async function submit() {
    setBusy(true);
    let r: Awaited<ReturnType<typeof confirmPoImportMappingsAction>>;
    try {
      r = await confirmPoImportMappingsAction({
        poImportId,
        decisions: Object.fromEntries(flagged.map((l) => [l.id, choices[l.id]!])),
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. Confirming again is safe: each line's fields
      // are set to what the answer means, and a value already moved is not
      // moved again (PoImportsService.confirmLineMappings). The answers stay.
      toast.error(requestFailedMessage(e, 'confirm the mappings'));
      return;
    } finally {
      setBusy(false);
    }
    if (!r.ok) {
      toast.error(r.error.message);
      return;
    }
    toast.success(
      `Confirmed ${r.data.confirmed} column mapping${r.data.confirmed === 1 ? '' : 's'}.`,
    );
    onConfirmed();
  }

  return (
    // A caution card (DESIGN-SPEC 6.7 on the warning wash): the question and
    // why it is asked, one row per flagged line with its values and the
    // meaning select, then the one confirm button.
    <section className="bg-warning-wash space-y-3 rounded-lg p-4">
      <div className="flex items-start gap-2.5">
        <AlertTriangle aria-hidden className="text-warning mt-0.5 h-4 w-4 shrink-0" />
        <div className="space-y-1">
          <h2 className="text-foreground text-[13.5px] font-medium">
            Confirm what {flagged.length} ambiguous column
            {flagged.length === 1 ? '' : 's'} mean
            {flagged.length === 1 ? 's' : ''}
          </h2>
          <p className="text-muted-foreground text-[12.5px] leading-[18.75px]">
            A column headed something like &ldquo;Number&rdquo; could be a jersey number, a
            quantity, a serial, a style number or a PO line number. Rather than guess, the extractor
            flagged these lines. Every value it read is listed below, exactly as printed. Answering
            keeps those values; choosing <span className="font-medium">Ignore</span> clears them, so
            nothing the extractor guessed is ever applied unconfirmed. Approval stays blocked until
            every row here is answered.
          </p>
        </div>
      </div>

      <div className="divide-border border-border bg-card divide-y rounded-lg border">
        {flagged.map((l) => {
          const pct = Math.round((l.mapping_confidence ?? 0) * 100);
          const fields = flaggedSportsMappings(l);
          // The column-meaning answers only mean anything when there IS a
          // number column to reinterpret. A line flagged on its size or colour
          // alone gets the two answers that apply to the whole line, so the
          // step never asks a question the row cannot answer truthfully.
          const meanings = l.jersey_number
            ? AMBIGUOUS_COLUMN_MEANINGS
            : (['confirm', 'ignore'] as const);
          return (
            <div
              key={l.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 text-[12.5px]"
            >
              <span className="text-foreground font-mono">Line {l.line_number}</span>
              <span className="text-muted-foreground min-w-0 max-w-[260px] truncate">
                {l.description ?? '—'}
              </span>
              <Badge
                variant="warning"
                title="How confident the extractor was that it put these values in the right fields"
              >
                {pct}% mapping confidence
              </Badge>
              <span className="text-muted-foreground flex flex-wrap gap-x-2 gap-y-1">
                {fields.length === 0 ? (
                  <span>no values read</span>
                ) : (
                  fields.map((f) => (
                    <span key={f.field} data-testid={`flagged-${f.field}`}>
                      {f.label}: <span className="text-foreground font-mono">{f.value}</span>
                    </span>
                  ))
                )}
              </span>
              <div className="ml-auto w-full min-w-[200px] sm:w-auto">
                <Select
                  value={choices[l.id] ?? ''}
                  onValueChange={(v) =>
                    setChoices((m) => ({ ...m, [l.id]: v as AmbiguousColumnMeaning }))
                  }
                  disabled={busy || !editable}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="What are these values?" />
                  </SelectTrigger>
                  <SelectContent>
                    {meanings.map((m) => (
                      <SelectItem key={m} value={m}>
                        {AMBIGUOUS_COLUMN_MEANING_LABELS[m]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          );
        })}
      </div>

      {editable && (
        <div className="flex items-center justify-end gap-2">
          {!allAnswered && (
            <span className="text-muted-foreground text-[12.5px]">
              Answer every row to continue.
            </span>
          )}
          <Button size="sm" onClick={submit} disabled={busy || !allAnswered}>
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Check className="h-3.5 w-3.5" />
            )}
            Confirm mappings
          </Button>
        </div>
      )}
    </section>
  );
}
