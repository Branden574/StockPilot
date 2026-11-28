import { readHeldUploads } from '@/server/services/platform/held-uploads';

import { HELD_UPLOADS_WORDS } from '@stockpilot/core';

import { HeldUploadsPanel } from './held-uploads-panel';

/**
 * HELD FILES on the console's Security page (part 6, stage 6b): one read of
 * the held files now and their summary (server/services/platform/
 * held-uploads.ts, the service client; never throwing), handed to the client
 * panel as its first values. Rendered only by the gated page
 * /platform/security, inside its own <Suspense>, after requirePlatformAdmin()
 * has answered. What leaves the server is core's view of each held file (no
 * original key, no object reference, no claim) and the names of the people
 * on the page; never a byte, a path or a link of a held file.
 */
export async function PlatformHeldUploadsSection({
  timeZone = null,
}: { timeZone?: string | null } = {}) {
  const initial = await readHeldUploads({ state: 'held', cursor: null, withCounts: true });
  return (
    <section
      aria-label={HELD_UPLOADS_WORDS.title}
      data-slot="platform-held-uploads"
      className="min-w-0"
    >
      <HeldUploadsPanel initial={initial.ok ? initial.view : null} timeZone={timeZone} />
    </section>
  );
}
