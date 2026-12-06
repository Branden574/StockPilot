'use client';

import { useState } from 'react';

import { ImageLightbox } from '@/components/inventory/image-lightbox';
import { PatternPhoto } from '@/components/patterns/photo';

export interface ViewerPhoto {
  id: string;
  /** The full-size photo: the same signed link the page already holds. */
  url: string;
  thumbUrl: string | null;
  originalFilename: string;
}

/**
 * A read-only grid of request photos (a closed request, the resolution proof):
 * the small rendition in a fixed tile, the missing-photo hatch when a signed
 * link has expired. Each tile is a button that opens the photo large in the
 * shared image viewer, within this grid's own set. No add or remove here.
 */
export function PhotoViewerGrid({
  photos,
  label = 'photo',
}: {
  photos: ViewerPhoto[];
  /** Names a tile for assistive tech: "Open <label> 1 of 3 larger". */
  label?: string;
}) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  return (
    <>
      <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4">
        {photos.map((p, i) => (
          <li key={p.id}>
            <button
              type="button"
              aria-label={`Open ${label} ${i + 1} of ${photos.length} larger`}
              onClick={() => setOpenIndex(i)}
              className="border-border focus-visible:ring-ring relative block h-24 w-full cursor-pointer overflow-hidden rounded-md border bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
            >
              <PatternPhoto src={p.thumbUrl ?? p.url} alt={p.originalFilename} />
            </button>
          </li>
        ))}
      </ul>
      <ImageLightbox
        images={photos.map((p) => ({ id: p.id, url: p.url, alt: p.originalFilename }))}
        startIndex={openIndex ?? 0}
        open={openIndex !== null}
        onClose={() => setOpenIndex(null)}
      />
    </>
  );
}
