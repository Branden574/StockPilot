// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * N131 (walk T11 pass 2): the image uploader's file input is `sr-only` (1 x 1 px)
 * inside the drop-zone label, and it was a Tab stop. Focus landed on it and nothing
 * on screen showed it; the next stop, the visible "Choose files" button, does the
 * same job. A visually hidden control must not take a Tab stop that draws nothing
 * (WCAG 2.4.7): where a visible button opens the picker the input leaves the tab
 * order, and where the input is the only way in (CSV import) its label shows the
 * focus.
 */

const WEB_ROOT = join(__dirname, '..', '..', '..');
const SRC = join(WEB_ROOT, 'src');
const read = (p: string) => readFileSync(join(WEB_ROOT, p), 'utf8');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx$/.test(name) && !/\.test\.tsx$/.test(name)) out.push(full);
  }
  return out;
}

/** Every <input type="file" ...> element's source text, by file. */
function fileInputs(): { file: string; tag: string }[] {
  const found: { file: string; tag: string }[] = [];
  for (const full of walk(SRC)) {
    const text = readFileSync(full, 'utf8');
    for (const m of text.matchAll(/<(?:input|Input)\b[\s\S]*?\/>/g)) {
      if (/type="file"/.test(m[0])) found.push({ file: relative(WEB_ROOT, full), tag: m[0] });
    }
  }
  return found;
}

describe('a visually hidden file input never takes a Tab stop that shows nothing (N131)', () => {
  it('finds the file inputs it audits', () => {
    expect(fileInputs().length).toBe(17);
  });

  it('every sr-only file input is either out of the tab order or has a label that shows its focus', () => {
    const srOnly = fileInputs().filter((i) => /\bsr-only\b/.test(i.tag));
    expect(srOnly.map((i) => i.file).sort()).toEqual([
      'src/components/inventory/csv-import.tsx',
      'src/components/inventory/image-uploader.tsx',
      'src/components/inventory/item-form.tsx',
      'src/components/procedures/video-uploader.tsx',
    ]);
    for (const i of srOnly) {
      if (i.file.endsWith('csv-import.tsx')) continue;
      expect(i.tag, i.file).toMatch(/tabIndex=\{-1\}/);
    }
  });

  it.each([
    'src/components/inventory/image-uploader.tsx',
    'src/components/inventory/item-form.tsx',
    'src/components/procedures/video-uploader.tsx',
  ])('%s: the Choose files button stays a Tab stop and opens the picker', (file) => {
    const text = read(file);
    expect(text).toMatch(/onClick=\{\(\) => (?:inputRef|fileInputRef)\.current\?\.click\(\)\}/);
    expect(text).toContain('Choose files');
  });

  it('CSV import has no button, so the input stays a Tab stop and its drop zone shows the focus', () => {
    const text = read('src/components/inventory/csv-import.tsx');
    const at = text.indexOf('id="csv-upload"');
    const input = text.slice(text.lastIndexOf('<input', at), text.indexOf('/>', at));
    expect(input).not.toMatch(/tabIndex/);
    const label = text.slice(text.lastIndexOf('<label', at), at);
    expect(label).toContain('has-[:focus-visible]:ring-2');
  });

  it('every drop-zone label around an sr-only input is positioned, so the input stays inside the zone (it was the Glass pane shifting)', () => {
    for (const file of [
      'src/components/inventory/csv-import.tsx',
      'src/components/inventory/image-uploader.tsx',
      'src/components/inventory/item-form.tsx',
      'src/components/procedures/video-uploader.tsx',
    ]) {
      const text = read(file);
      const at = text.indexOf('className="sr-only"');
      const label = text.slice(text.lastIndexOf('<label', at), at);
      expect(label, file).toMatch(/'[^']*\brelative\b[^']*'/);
    }
  });

  it('the other file inputs are hidden with the hidden attribute or class (never a Tab stop) or are visible inputs', () => {
    const others = fileInputs().filter((i) => !/\bsr-only\b/.test(i.tag));
    for (const i of others) {
      const hiddenOrVisible =
        /className="hidden"|\bhidden\b\s*$|\n\s*hidden\n|file:/.test(i.tag) ||
        /id="po-file"/.test(i.tag);
      expect(hiddenOrVisible, i.file).toBe(true);
    }
  });
});
