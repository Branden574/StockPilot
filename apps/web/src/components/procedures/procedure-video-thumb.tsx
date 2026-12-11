'use client';

import * as React from 'react';

import { ProcedureFallbackBand } from './procedure-fallback-band';

/**
 * The procedures-grid thumbnail. Two modes:
 *   - kind="poster": a small JPEG captured at upload — a plain <img>, the
 *     cheap path (~30 KB instead of range-fetching the full video file).
 *   - kind="video" (legacy rows without a poster): the muted
 *     <video preload="metadata"> first-frame trick.
 * Either way, an expired signed URL or decode failure falls back to the same
 * flat band the no-video card uses — never a silent gray tile.
 *
 * It fills its frame: the card's media box is `relative` with a 16:9 ratio.
 */
export function ProcedureVideoThumb({
  src,
  kind,
  fallbackColor,
}: {
  src: string;
  kind: 'poster' | 'video';
  fallbackColor: string;
}) {
  const [failed, setFailed] = React.useState(false);
  // A server-rendered poster can fail before hydration attaches onError (an
  // expired signed URL), and React never hears about it. When the element is
  // attached, a finished request with no pixels means exactly that: set the
  // same source again so the browser retries and reports to the handler now
  // listening (the shared photo pattern does the same).
  const retryMissedError = React.useCallback((img: HTMLImageElement | null) => {
    const current = img?.getAttribute('src');
    if (img && current && img.complete && img.naturalWidth === 0) img.src = current;
  }, []);
  // The same missed-error window for the video thumbnail (N140): a clip that
  // cannot be decoded can fail before onError is attached, so read the element's
  // `error` once it is mounted (not networkState: 3 is also a new element whose
  // load has not started, which would drop good thumbnails to the band).
  const videoRef = React.useRef<HTMLVideoElement>(null);
  React.useEffect(() => {
    const el = videoRef.current;
    if (el?.error) setFailed(true);
  }, [kind, src]);
  if (failed) {
    return <ProcedureFallbackBand color={fallbackColor} />;
  }
  if (kind === 'poster') {
    return (
      // Signed URL to a private bucket object — plain img, not next/image.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        ref={retryMissedError}
        onError={() => setFailed(true)}
        className="absolute inset-0 h-full w-full object-cover"
      />
    );
  }
  return (
    <video
      ref={videoRef}
      src={src}
      preload="metadata"
      playsInline
      muted
      onError={() => setFailed(true)}
      className="absolute inset-0 h-full w-full object-cover"
    />
  );
}
