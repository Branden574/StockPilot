import 'server-only';

import { revalidateTag } from 'next/cache';

import { withContext } from '@/server/services/context';

import { ordersPhotoMapTag } from './orders-photo-map-tag';

/**
 * AFTER ANY WRITE THAT CHANGES WHICH PHOTO AN ITEM SHOWS: expire, now, the
 * organization's two Place an Order photo maps (web and phone), and no other
 * organization's. Their entries live four hours, so without this a photo that
 * was added, replaced or removed reached the order catalog only when the
 * entry aged out, and a replaced or removed photo's cached address pointed at
 * a file that had been removed.
 *
 * `{ expire: 0 }`: the next read builds the map again instead of serving the
 * entry from before the write once more (the 'max' profile is
 * stale-while-revalidate). The rebuild is one image-row read and one batched
 * sign call per 1000 photographed items, for each of the two maps.
 *
 * Never throws. The write has committed by the time this runs; outside a
 * request scope (a script, a test) there is nothing to record the tag in, and
 * the entry's four hours bound the staleness. A committed write must never
 * turn into an error the person retries.
 */
export function expireOrdersPhotoMaps(organizationId: string, label: string): void {
  try {
    revalidateTag(ordersPhotoMapTag(organizationId), { expire: 0 });
  } catch (err) {
    console.warn(
      `[orders-photo-map] refresh skipped after ${label}:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}

/** The same, for a Server Action: the organization is the session's. Never throws. */
export async function expireOrdersPhotoMapsForCurrentOrg(label: string): Promise<void> {
  try {
    const { organizationId } = await withContext();
    expireOrdersPhotoMaps(organizationId, label);
  } catch (err) {
    console.warn(
      `[orders-photo-map] refresh skipped after ${label}:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}
