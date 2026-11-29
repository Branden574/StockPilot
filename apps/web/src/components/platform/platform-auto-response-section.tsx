import { readAutoResponseConsole } from '@/server/services/platform/auto-response';

import { AUTO_RESPONSE_WORDS } from '@stockpilot/core';

import { AutoResponsePanel } from './auto-response/auto-response-panel';

/**
 * AUTOMATIC RESPONSE on the console's Security page (part 5, stage 5, release
 * S5-R1): one read of the state, the kinds, the record and the changes
 * (server/services/platform/auto-response.ts, the service client; never
 * throwing), handed to the client panel as its first values. Rendered only by
 * the gated page /platform/security, inside its own <Suspense>, below the
 * held files, after requirePlatformAdmin() has answered. What leaves the
 * server is core's view of the database's answer, the host setting's state
 * and the names of the people on the page: never an email, an address, a
 * source hash or a signature.
 */
export async function PlatformAutoResponseSection({
  timeZone = null,
}: { timeZone?: string | null } = {}) {
  const initial = await readAutoResponseConsole({ kind: null, outcome: null, limit: 50 });
  return (
    <section
      aria-label={AUTO_RESPONSE_WORDS.title}
      data-slot="platform-auto-response"
      className="min-w-0 space-y-4"
    >
      <AutoResponsePanel initial={initial.ok ? initial.view : null} timeZone={timeZone} />
    </section>
  );
}
