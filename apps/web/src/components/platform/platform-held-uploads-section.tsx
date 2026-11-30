import { Suspense } from 'react';

import { readHeldUploads } from '@/server/services/platform/held-uploads';

import { HELD_UPLOADS_WORDS } from '@stockpilot/core';

import { HeldUploadsPanel } from './held-uploads-panel';
import { PlatformUploadScanCard } from './platform-upload-scan-card';

/**
 * HELD FILES on the console's Security page (part 6, stage 6b): one read of
 * the held files now and their summary (server/services/platform/
 * held-uploads.ts, the service client; never throwing), handed to the client
 * panel as its first values. Rendered only by the gated page
 * /platform/security, inside its own <Suspense>, after requirePlatformAdmin()
 * has answered. What leaves the server is core's view of each held file (no
 * original key, no object reference, no claim) and the names of the people
 * on the page; never a byte, a path or a link of a held file.
 *
 * Below the held files, THE KNOWN-MALWARE SCAN's card (stage 6e-2, record
 * only; platform-upload-scan-card.tsx), streamed in its own <Suspense> so the
 * held files never wait for it. It sits here, with the other upload card, so
 * the Security page itself is unchanged.
 */
export async function PlatformHeldUploadsSection({
  timeZone = null,
}: { timeZone?: string | null } = {}) {
  const initial = await readHeldUploads({ state: 'held', cursor: null, withCounts: true });
  return (
    <>
      <section
        aria-label={HELD_UPLOADS_WORDS.title}
        data-slot="platform-held-uploads"
        className="min-w-0"
      >
        <HeldUploadsPanel initial={initial.ok ? initial.view : null} timeZone={timeZone} />
      </section>
      <Suspense
        fallback={<p className="text-muted-foreground text-[13px]">Checking the malware scan record...</p>}
      >
        <PlatformUploadScanCard />
      </Suspense>
    </>
  );
}
