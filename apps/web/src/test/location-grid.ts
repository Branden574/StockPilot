import { screen, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';

/**
 * Test helpers for the rack grid picker (N64,
 * components/inventory/location-grid-picker.tsx), which replaced the
 * put-away and move dialogs' destination dropdowns.
 *
 * A tile is found by its VISIBLE name ("22-B", "Blue #4", "Unplaced"), the
 * text the old dropdown option showed, so the dialogs' tests keep naming
 * places the way the operator sees them. A string matches the name exactly; a
 * RegExp matches the visible name or the tile's accessible name ("Rack 22-B").
 * The "+ New rack" entry is a button beside the grid, found by its words.
 */
export function locationTiles(scope: HTMLElement = document.body): HTMLElement[] {
  return within(scope)
    .queryAllByRole('gridcell')
    .filter((c) => c.hasAttribute('aria-selected'));
}

/** The tile's visible name (its first line). */
export function tileText(tile: HTMLElement): string {
  return tile.firstElementChild?.textContent ?? '';
}

export function findLocationTile(
  name: string | RegExp,
  scope: HTMLElement = document.body,
): HTMLElement | null {
  return (
    locationTiles(scope).find((tile) =>
      typeof name === 'string'
        ? tileText(tile) === name
        : name.test(tileText(tile)) || name.test(tile.getAttribute('aria-label') ?? ''),
    ) ?? null
  );
}

export function getLocationTile(name: string | RegExp, scope: HTMLElement = document.body) {
  const tile = findLocationTile(name, scope);
  if (!tile) {
    throw new Error(
      `No location tile named ${String(name)}; tiles: ${locationTiles(scope).map(tileText).join(', ')}`,
    );
  }
  return tile;
}

/** Choose a place in the grid, or the "+ New ..." entry beside it. */
export async function pickLocation(
  user: UserEvent,
  name: string | RegExp,
  scope: HTMLElement = document.body,
) {
  const tile = findLocationTile(name, scope);
  if (tile) {
    await user.click(tile);
    return;
  }
  const button = within(scope).queryByRole('button', { name });
  if (button) {
    await user.click(button);
    return;
  }
  getLocationTile(name, scope);
}

/** The visible names of the tiles, in grid order. */
export function locationTileNames(scope: HTMLElement = document.body): string[] {
  return locationTiles(scope).map(tileText);
}

/** The chosen tile's visible name, or null. */
export function selectedLocation(scope: HTMLElement = document.body): string | null {
  const tile = locationTiles(scope).find((t) => t.getAttribute('aria-selected') === 'true');
  return tile ? tileText(tile) : null;
}

/** The grid named by a label ("To location"). */
export function locationGrid(name: string | RegExp) {
  return screen.getByRole('grid', { name });
}
