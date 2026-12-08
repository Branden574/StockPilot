import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { AREAS, type Site } from '@/test/pending-flag-catch';

/**
 * A BUSY STATE MUST END WHEN THE REQUEST GETS NO ANSWER (B40).
 *
 * A client handler that sets a busy state, awaits a Server Action and only
 * then clears the state leaves its spinner on for good when the call is
 * rejected (offline, a dropped connection), and says nothing. The converted
 * shape is: the await inside a try, a catch whose FIRST statement lets Next.js
 * control flow through (isControlFlow, lib/control-flow.ts), and the busy
 * state cleared in a finally.
 *
 * This guard reads the source of the calls already converted, so a later edit
 * cannot take the shape away. B40 is converted a slice at a time: add each
 * call to its area's `converted` list in the commit that converts it.
 *
 * THE LISTS LIVE IN src/test/pending-flag-catch/, ONE FILE PER AREA
 * (inventory.ts, books.ts, orders.ts, settings.ts and so on), so slices built
 * side by side edit different files. This file holds the rules only.
 *
 * An area converted as a whole (`whole: true`: Items and Books since slice 2)
 * has every awaited Server Action accounted for: it is in `converted`, in
 * `unconverted` (still to do, with why it waits) or in `ownShape` (it handles
 * a rejected call another way, with how). A new awaited action in those
 * folders fails the guard until it is put in one of the three.
 */

const SRC = join(__dirname, '..');

/** Every converted call, from every area. */
const CONVERTED = AREAS.flatMap((area) => area.converted);

/** Every call still in the old shape, each with why it waits. */
const UNCONVERTED = AREAS.flatMap((area) => area.unconverted);

/** Every call that handles a rejected call another way, each with how. */
const OWN_SHAPE = AREAS.flatMap((area) => area.ownShape);

/** The folders where every awaited Server Action is accounted for. */
const WHOLE_AREAS = AREAS.filter((area) => area.whole).flatMap((area) => area.folders);

/** Every `await someAction(` in the source files of a folder (and below). */
function awaitedActions(folder: string): Site[] {
  const found: Site[] = [];
  for (const entry of readdirSync(join(SRC, folder), { withFileTypes: true })) {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) {
      found.push(...awaitedActions(path));
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      const source = readFileSync(join(SRC, path), 'utf8');
      const actions = new Set([...source.matchAll(/await (\w+Action)\(/g)].map((m) => m[1]!));
      for (const action of actions) found.push({ file: path, action });
    }
  }
  return found;
}

const key = (site: Site) => `${site.file} ${site.action}`;

/** The text of the block whose opening brace is at `open`. */
function block(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(open, i + 1);
  }
  throw new Error('unbalanced braces');
}

/** Why the awaited call is not in the converted shape, or null when it is. */
export function problemWith(
  source: string,
  action: string,
  busy: 'finally' | 'none' = 'finally',
): string | null {
  const calls = [...source.matchAll(new RegExp(`await ${action}\\(`, 'g'))];
  if (calls.length === 0) return `no "await ${action}(" found`;
  for (const call of calls) {
    const at = call.index;
    // The nearest `try {` before the call must still be open at the call.
    const tryAt = source.lastIndexOf('try {', at);
    if (tryAt === -1) return 'the await is not inside a try';
    const tried = block(source, tryAt + 'try '.length);
    const tryEnd = tryAt + 'try '.length + tried.length;
    if (at > tryEnd) return 'the await is not inside a try';
    const rest = source.slice(tryEnd);
    const caught = /^\s*catch \((\w+)\) \{/.exec(rest);
    if (!caught) return 'the try has no catch';
    const catchBody = block(rest, caught[0].length - 1);
    const first = catchBody
      .slice(1)
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '' && !line.startsWith('//'));
    if (!first?.startsWith(`if (isControlFlow(${caught[1]}))`)) {
      return 'the catch does not let control flow through first';
    }
    if (busy === 'none') continue;
    const after = rest.slice(caught[0].length - 1 + catchBody.length);
    if (!/^\s*finally \{/.test(after)) return 'the busy state is not cleared in a finally';
  }
  return null;
}

describe('converted calls keep the try / catch / finally shape (B40)', () => {
  it.each(CONVERTED)('$file awaits $action inside it', ({ file, action, busy }) => {
    const source = readFileSync(join(SRC, file), 'utf8');
    expect(source).toContain("from '@/lib/control-flow'");
    expect(problemWith(source, action, busy ?? 'finally')).toBeNull();
  });

  it('accounts for every awaited Server Action in the areas converted as a whole', () => {
    const listed = new Set([...CONVERTED, ...UNCONVERTED, ...OWN_SHAPE].map(key));
    const unlisted = WHOLE_AREAS.flatMap(awaitedActions)
      .map(key)
      .filter((site) => !listed.has(site));
    expect(unlisted).toEqual([]);
  });

  it('lists as unconverted only calls that are still in the old shape', () => {
    const done = UNCONVERTED.filter(
      ({ file, action }) => problemWith(readFileSync(join(SRC, file), 'utf8'), action) === null,
    ).map(key);
    expect(done).toEqual([]);
  });

  it('lists each call once, and only calls that are still in the source', () => {
    const all = [...CONVERTED, ...UNCONVERTED, ...OWN_SHAPE];
    expect(all.map(key).filter((site, i, sites) => sites.indexOf(site) !== i)).toEqual([]);
    const gone = [...UNCONVERTED, ...OWN_SHAPE]
      .filter(
        ({ file, action }) => !readFileSync(join(SRC, file), 'utf8').includes(`await ${action}(`),
      )
      .map(key);
    expect(gone).toEqual([]);
  });

  it("keeps each area's entries in that area's own folders, and each folder in one area", () => {
    const misplaced = AREAS.flatMap((area) =>
      [...area.converted, ...area.unconverted, ...area.ownShape]
        .filter(({ file }) => !area.folders.some((folder) => file.startsWith(`${folder}/`)))
        .map((site) => `${area.area}: ${key(site)}`),
    );
    expect(misplaced).toEqual([]);
    const folders = AREAS.flatMap((area) => area.folders);
    expect(folders.filter((folder, i) => folders.indexOf(folder) !== i)).toEqual([]);
  });

  it('refuses the old shape and each half-converted one', () => {
    const old = 'setBusy(true);\nconst res = await saveAction(input);\nsetBusy(false);';
    expect(problemWith(old, 'saveAction')).toBe('the await is not inside a try');

    const afterTry = 'try {\n  prepare();\n} catch (e) {\n}\nconst res = await saveAction(input);';
    expect(problemWith(afterTry, 'saveAction')).toBe('the await is not inside a try');

    const noControlFlow =
      'try {\n  res = await saveAction(input);\n} catch (e) {\n  toast.error(m);\n  return;\n} finally {\n  setBusy(false);\n}';
    expect(problemWith(noControlFlow, 'saveAction')).toBe(
      'the catch does not let control flow through first',
    );

    const noFinally =
      'try {\n  res = await saveAction(input);\n} catch (e) {\n  if (isControlFlow(e)) return;\n  toast.error(m);\n}';
    expect(problemWith(noFinally, 'saveAction')).toBe('the busy state is not cleared in a finally');

    const converted =
      'try {\n  res = await saveAction(input);\n} catch (e) {\n  // On the way to sign-in.\n  if (isControlFlow(e)) return;\n  toast.error(m);\n  return;\n} finally {\n  setBusy(false);\n}';
    expect(problemWith(converted, 'saveAction')).toBeNull();
    expect(problemWith(converted, 'otherAction')).toBe('no "await otherAction(" found');

    // A transition clears its own pending flag: the try and the catch are
    // still required, the finally is not.
    expect(problemWith(noFinally, 'saveAction', 'none')).toBeNull();
    expect(problemWith(noControlFlow, 'saveAction', 'none')).toBe(
      'the catch does not let control flow through first',
    );
    expect(problemWith(old, 'saveAction', 'none')).toBe('the await is not inside a try');
  });
});
