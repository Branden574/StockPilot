import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  POST_LANDING_MAX_LINES,
  postConfirmMessage,
  postLandingLines,
  readLandingPlaces,
  type LandingLine,
} from './count-post-landing';

const L = (id: string, itemName: string, expected: number, counted: number | null): LandingLine => ({
  id,
  itemName,
  expected,
  counted,
});

describe('postLandingLines', () => {
  it('names each line with a difference, signed, and where it lands', () => {
    const lines = [L('a', 'Example Notebook', 10, 13), L('b', 'Sample Marker Set', 5, 3), L('c', 'Demo Folder', 4, 4), L('d', 'Sample Lamp', 1, 2)];
    const places = new Map<string, string | null>([
      ['a', 'Rack A-1'],
      ['b', null],
      ['c', 'Rack B-2'],
      ['d', null],
    ]);
    expect(postLandingLines(lines, places)).toEqual([
      'Example Notebook: +3, Rack A-1',
      'Sample Marker Set: -2, Staging first, then racks',
      'Sample Lamp: +1, Staging',
    ]);
  });

  it('leaves out uncounted lines and lines that match', () => {
    expect(postLandingLines([L('a', 'X', 2, null), L('b', 'Y', 2, 2)], new Map())).toEqual([]);
  });

  it('names a line without a place when the read did not give one, never a made-up place', () => {
    expect(postLandingLines([L('a', 'Example Notebook', 1, 2)], new Map())).toEqual([
      'Example Notebook: +1',
    ]);
  });

  it('stops at the limit and says how many more', () => {
    const lines = Array.from({ length: POST_LANDING_MAX_LINES + 3 }, (_, i) => L(`l${i}`, `Item ${i}`, 1, 2));
    const out = postLandingLines(lines, new Map());
    expect(out).toHaveLength(POST_LANDING_MAX_LINES + 1);
    expect(out.at(-1)).toBe('and 3 more with a difference.');
  });
});

describe('postConfirmMessage', () => {
  it('keeps the sentence it always had when there is nothing to add', () => {
    expect(postConfirmMessage('All lines will be applied as adjustments to inventory.', [])).toBe(
      'All lines will be applied as adjustments to inventory.',
    );
  });
  it('adds the lines under it', () => {
    expect(postConfirmMessage('Base.', ['A: +1, Staging', 'B: -2, Rack 1'])).toBe(
      'Base.\n\nA: +1, Staging\nB: -2, Rack 1',
    );
  });
});

/** A client answering the count's lines and the places' names. */
function fakeClient(opts: { lines: unknown[]; locations?: unknown[]; linesError?: boolean; locError?: boolean }) {
  return {
    from(table: string) {
      return {
        select() {
          const chain: Record<string, unknown> = {
            eq: () => chain,
            in: () => chain,
            order: () => chain,
            range: async () => {
              if (table === 'cycle_count_lines') {
                return opts.linesError
                  ? { data: null, error: { message: 'no' } }
                  : { data: opts.lines, error: null };
              }
              return opts.locError
                ? { data: null, error: { message: 'no' } }
                : { data: opts.locations ?? [], error: null };
            },
          };
          return chain;
        },
      };
    },
  };
}

describe('readLandingPlaces', () => {
  it('does not name an archived rack', async () => {
    const places = await readLandingPlaces(
      fakeClient({
        lines: [{ id: 'a', counted_location_id: 'r1' }],
        locations: [{ id: 'r1', name: 'Rack A-1', kind: 'rack', deleted_at: '2026-01-01T00:00:00Z' }],
      }),
      'cc1',
    );
    expect(places?.get('a')).toBeNull();
  });

  it('reads the place of each line, naming only a live rack; Staging and archived places are not named', async () => {
    const client = fakeClient({
      lines: [
        { id: 'a', counted_location_id: 'r1' },
        { id: 'b', counted_location_id: null },
        { id: 'c', counted_location_id: 'u1' },
      ],
      locations: [
        { id: 'r1', name: 'Rack A-1', kind: 'rack', deleted_at: null },
        { id: 'u1', name: 'Staging', kind: 'staging', deleted_at: null },
      ],
    });
    const places = await readLandingPlaces(client, 'cc1');
    expect(places?.get('a')).toBe('Rack A-1');
    expect(places?.get('b')).toBeNull();
    expect(places?.get('c')).toBeNull();
  });

  it('answers null, never a guess, when a read fails', async () => {
    expect(await readLandingPlaces(fakeClient({ lines: [], linesError: true }), 'cc1')).toBeNull();
    expect(
      await readLandingPlaces(
        fakeClient({ lines: [{ id: 'a', counted_location_id: 'r1' }], locError: true }),
        'cc1',
      ),
    ).toBeNull();
  });

  it('does not claim a place it could not name', async () => {
    const places = await readLandingPlaces(
      fakeClient({ lines: [{ id: 'a', counted_location_id: 'gone' }], locations: [] }),
      'cc1',
    );
    expect(places?.has('a')).toBe(false);
  });
});

describe('the Post confirm on the count screen', () => {
  const src = readFileSync(path.resolve(__dirname, '../../app/cycle-count/[id].tsx'), 'utf8');
  it('reads where the differences land and shows them in the confirm', () => {
    expect(src).toContain('const places = await readLandingPlaces(supabase, header.id);');
    expect(src).toContain('postConfirmMessage(');
    expect(src).toContain('postLandingLines(lines, places)');
  });
});
