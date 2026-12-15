import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import ts from 'typescript';

/**
 * Helper for the stated-key tests of the cached signed-address functions.
 *
 * The source text of the named top-level declarations of one file, joined, and
 * its sha256: the pin a test holds so that an edit to a cached callback, or to
 * the constants it states, asks in the same commit whether the key must be
 * bumped (the same idea as PHONE_THUMB_MAP_PIN in orders-phone-catalog.test.ts).
 */
export function declarationText(file: string, names: readonly string[]): string {
  const src = readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true);
  const out: Record<string, string> = {};
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name) out[st.name.text] = st.getText(sf);
    if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) out[d.name.text] = st.getText(sf);
      }
    }
  }
  return names
    .map((n) => {
      const text = out[n];
      if (text === undefined) throw new Error(`declaration ${n} not found in ${file}`);
      return text;
    })
    .join('\n');
}

export function declarationPin(file: string, names: readonly string[]): string {
  return createHash('sha256').update(declarationText(file, names)).digest('hex');
}
