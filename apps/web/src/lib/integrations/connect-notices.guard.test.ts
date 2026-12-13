/**
 * RECURRENCE GUARD (docket S35): every outcome an accounting callback sends to
 * the Integrations page is decided in lib/integrations/connect-notices.ts.
 *
 * Reads the two callbacks from the AST for every code they pass to
 * redirectWithError(...), the provider each puts on the redirect, and the
 * `connected` value, and fails until each has an entry for each provider, and
 * on an entry nothing sends.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { CONNECT_ERROR_CODES, CONNECT_PROVIDERS, connectNotice } from './connect-notices';

const CALLBACKS = path.resolve(__dirname, '../../app/api/integrations');

function sent(provider: string) {
  const source = readFileSync(path.join(CALLBACKS, provider, 'callback/route.ts'), 'utf8');
  const sf = ts.createSourceFile('route.ts', source, ts.ScriptTarget.Latest, true);
  const codes = new Set<string>();
  const searchParamSets: Array<[string, string]> = [];
  const nonLiteral: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n)) {
      if (ts.isIdentifier(n.expression) && n.expression.text === 'redirectWithError') {
        const arg = n.arguments[0];
        if (arg && ts.isStringLiteralLike(arg)) codes.add(arg.text);
        else if (arg && ts.isConditionalExpression(arg)) {
          for (const branch of [arg.whenTrue, arg.whenFalse]) {
            if (ts.isStringLiteralLike(branch)) codes.add(branch.text);
            else nonLiteral.push(branch.getText(sf));
          }
        } else if (arg) nonLiteral.push(arg.getText(sf));
      }
      if (
        ts.isPropertyAccessExpression(n.expression) &&
        n.expression.name.text === 'set' &&
        ts.isPropertyAccessExpression(n.expression.expression) &&
        n.expression.expression.name.text === 'searchParams'
      ) {
        const [k, v] = n.arguments;
        if (k && v && ts.isStringLiteralLike(k) && ts.isStringLiteralLike(v)) {
          searchParamSets.push([k.text, v.text]);
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { codes, searchParamSets, nonLiteral };
}

describe('every outcome the accounting callbacks send is decided for the Integrations page', () => {
  const providers = ['quickbooks', 'sage_intacct'];

  it('the table covers exactly these providers', () => {
    expect([...CONNECT_PROVIDERS].sort()).toEqual([...providers].sort());
  });

  it.each(providers)('%s: every code it sends has a sentence, and every sentence is sent', (provider) => {
    const { codes, searchParamSets, nonLiteral } = sent(provider);
    // A code the guard cannot read as a fixed word cannot be decided.
    expect(nonLiteral).toEqual([]);
    for (const code of codes) {
      expect(CONNECT_ERROR_CODES, `${provider} sends ${code}`).toContain(code);
      expect(connectNotice({ error: code, provider }), `${provider} ${code}`).not.toBeNull();
    }
    expect([...codes].sort()).toEqual([...CONNECT_ERROR_CODES].sort());
    expect(searchParamSets).toContainEqual(['provider', provider]);
    expect(searchParamSets).toContainEqual(['connected', provider]);
    expect(connectNotice({ connected: provider })?.tone).toBe('success');
  });
});
