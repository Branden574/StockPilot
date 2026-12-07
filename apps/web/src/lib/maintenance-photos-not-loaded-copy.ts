/**
 * What a maintenance request says above its photos when some of them could
 * not be loaded (B110). The request still opens and the other photos show.
 * Null when every photo loaded.
 */
export function photosNotLoadedCopy(count: number): string | null {
  if (!Number.isInteger(count) || count < 1) return null;
  return count === 1 ? '1 photo could not be loaded.' : `${count} photos could not be loaded.`;
}
