import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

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
 * call to CONVERTED in the commit that converts it.
 */

const SRC = join(__dirname, '..');

/** Every converted call: the file (from apps/web/src) and the awaited action. */
const CONVERTED: ReadonlyArray<{ file: string; action: string }> = [
  { file: 'components/inventory/inventory-table.tsx', action: 'createSavedViewAction' },
  { file: 'components/inventory/inventory-table.tsx', action: 'deleteSavedViewAction' },
];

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
export function problemWith(source: string, action: string): string | null {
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
    const after = rest.slice(caught[0].length - 1 + catchBody.length);
    if (!/^\s*finally \{/.test(after)) return 'the busy state is not cleared in a finally';
  }
  return null;
}

describe('converted calls keep the try / catch / finally shape (B40)', () => {
  it.each(CONVERTED)('$file awaits $action inside it', ({ file, action }) => {
    const source = readFileSync(join(SRC, file), 'utf8');
    expect(source).toContain("from '@/lib/control-flow'");
    expect(problemWith(source, action)).toBeNull();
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
  });
});
