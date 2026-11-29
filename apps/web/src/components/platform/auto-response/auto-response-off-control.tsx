'use client';

import { Loader2 } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';

import {
  AUTO_RESPONSE_ALL_OFF_EVENT,
  AUTO_RESPONSE_OFF_CLIENT_WAIT_MS,
  AUTO_RESPONSE_OFF_HEADER,
  AUTO_RESPONSE_OFF_ROUTE,
  AUTO_RESPONSE_WORDS,
  readAutoResponseOffAnswer,
} from '@stockpilot/core';

const W = AUTO_RESPONSE_WORDS;

/**
 * "TURN ALL AUTOMATIC RESPONSE OFF" (part 5, stage 5; review M1), at the top
 * of the console's automatic response section and outside its read: it is
 * drawn with the page and needs nothing the read answers, so it is there
 * while the record is loading, when the read failed and when a row could not
 * be read.
 *
 * One tap: no dialog, no code. A plain request to its own route
 * (AUTO_RESPONSE_OFF_ROUTE), never a Server Action, so it never waits behind
 * a read or another press still in flight. The server bounds the whole press
 * (AUTO_RESPONSE_OFF_DEADLINE_MS); this waits AUTO_RESPONSE_OFF_CLIENT_WAIT_MS
 * at most, then stops waiting and says the runbook's words ("turn it off from
 * the database"), and the button can be pressed again. A pressed switch is
 * announced on the window (AUTO_RESPONSE_ALL_OFF_EVENT) so the section's
 * state line turns at once.
 */
export function AutoResponseOffControl() {
  const [pressing, setPressing] = React.useState(false);
  const [said, setSaid] = React.useState<string | null>(null);
  const live = React.useRef<AbortController | null>(null);

  React.useEffect(() => () => live.current?.abort(), []);

  async function press() {
    if (live.current !== null) return;
    const controller = new AbortController();
    live.current = controller;
    setPressing(true);
    setSaid(null);
    const timer = setTimeout(() => controller.abort(), AUTO_RESPONSE_OFF_CLIENT_WAIT_MS);
    let words: string = W.failedOff;
    let pressed = false;
    try {
      const res = await fetch(AUTO_RESPONSE_OFF_ROUTE, {
        method: 'POST',
        headers: { [AUTO_RESPONSE_OFF_HEADER]: '1' },
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
      const answer = res.ok ? readAutoResponseOffAnswer(await res.json()) : null;
      if (answer !== null) {
        words = answer.message;
        pressed = answer.ok;
      } else if (res.status === 403) {
        words = W.offRefused;
      }
    } catch {
      // The wait passed, or no network: the runbook's words.
    } finally {
      clearTimeout(timer);
      live.current = null;
    }
    setPressing(false);
    setSaid(words);
    if (pressed) {
      toast.success(words);
      window.dispatchEvent(new CustomEvent(AUTO_RESPONSE_ALL_OFF_EVENT));
    } else {
      toast.error(words);
    }
  }

  return (
    <div className="space-y-1.5" data-slot="auto-response-off">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="destructive"
          className="max-sm:h-11"
          onClick={() => void press()}
          disabled={pressing}
          data-needs-code="no"
        >
          {pressing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
          {W.turnAllOff}
        </Button>
        <span className="text-muted-foreground text-[12px]">{W.noCode}</span>
      </div>
      <p
        role="status"
        aria-live="polite"
        className="text-foreground text-[13px]"
        data-slot="auto-response-off-said"
      >
        {said ?? ''}
      </p>
    </div>
  );
}
