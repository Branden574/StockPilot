import { Suspense } from 'react';

import { DetailSection } from '@/components/patterns/detail-section';
import { readAutoResponseConsole } from '@/server/services/platform/auto-response';

import { AUTO_RESPONSE_WORDS } from '@stockpilot/core';

import { AutoResponseOffControl } from './auto-response/auto-response-off-control';
import { AutoResponsePanel } from './auto-response/auto-response-panel';

const W = AUTO_RESPONSE_WORDS;

/**
 * AUTOMATIC RESPONSE on the console's Security page (part 5, stage 5, release
 * S5-R1), below the held files. Rendered only by the gated page
 * /platform/security, after requirePlatformAdmin() has answered.
 *
 * THE OFF SWITCH FIRST, OUTSIDE THE READ (review M1): "Turn all automatic
 * response off" is at the top of the section, drawn with the page shell and
 * outside the record's <Suspense>. It takes nothing the read answers, so it
 * is there while the record is loading, when the read fails or is slow, and
 * when a row could not be read. Beside it, the one line an operator needs
 * after a restore (the runbook's).
 *
 * Then THE RECORD, in a <Suspense> of its own: one read of the state, the
 * kinds, the record and the changes (server/services/platform/auto-response.ts,
 * the service client; never throwing), handed to the client panel as its first
 * values. What leaves the server is core's view of the database's answer, the
 * host setting's state and the names of the people on the page: never an
 * email, an address, a source hash or a signature.
 */
export function PlatformAutoResponseSection({
  timeZone = null,
}: { timeZone?: string | null } = {}) {
  return (
    <section
      aria-label={W.title}
      data-slot="platform-auto-response"
      className="min-w-0 max-w-full space-y-4 overflow-x-clip"
    >
      <DetailSection title={W.title}>
        <div className="space-y-3">
          <p className="text-muted-foreground max-w-3xl text-[12.5px]">{W.subline}</p>
          <AutoResponseOffControl />
          <p
            className="text-muted-foreground max-w-3xl text-[12.5px]"
            data-slot="auto-response-restore"
          >
            {W.restoreFirst}
          </p>
        </div>
      </DetailSection>
      <Suspense fallback={<p className="text-muted-foreground text-[13px]">{W.loading}</p>}>
        <AutoResponseRecord timeZone={timeZone} />
      </Suspense>
    </section>
  );
}

/** The record and the switches the read answers: streamed in on its own. */
async function AutoResponseRecord({ timeZone }: { timeZone: string | null }) {
  const initial = await readAutoResponseConsole({ kind: null, outcome: null, limit: 50 });
  return <AutoResponsePanel initial={initial.ok ? initial.view : null} timeZone={timeZone} />;
}
