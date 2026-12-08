/**
 * The line a maintenance request shows when the server could not load some of
 * its photos (the detail route's `photosNotLoaded`, a count). The request and
 * the photos that did load still show; zero, absent, or anything that is not a
 * whole positive number shows nothing (a server from before this answer never
 * sends it).
 */
export function photosNotLoadedLine(count: unknown): string | null {
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) return null;
  return count === 1 ? '1 photo could not be loaded.' : `${count} photos could not be loaded.`;
}
