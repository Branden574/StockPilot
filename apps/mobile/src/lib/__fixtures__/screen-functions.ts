import * as path from 'node:path';

import ts from 'typescript';

import { parseTsx, readSource } from './jsx-touch-audit';

/**
 * A screen's own code, RUN. The mobile suite has no React Native renderer and
 * does not collect app/, so a screen's handlers are read from the
 * repository's source, compiled, and built with `deps` bound to the names they
 * read: state setters, module functions and native modules become stubs the
 * test controls, and everything else is the screen's code as written. Built
 * with `new Function` in the test's own realm, so an `instanceof` check in the
 * screen sees the same classes the test throws. The only text ever compiled
 * is a file of this repository named by the test, never input (the same
 * idiom as the structure tests' screenFunctions and runFunction).
 */

const MOBILE_ROOT = path.resolve(__dirname, '../../..');

/**
 * Each screen is parsed once per test file. The screens run to thousands of
 * lines and every `orderScreen().render()` asks for seven of its pieces, so
 * parsing afresh each time spent about 50 ms of CPU per render; a loop of
 * renders then ran past vitest's 5 s limit on a loaded CI runner. The tree
 * is only read, and the source file never changes during a run.
 */
const parsed = new Map<string, ts.SourceFile>();

function sourceFile(file: string): ts.SourceFile {
  let sf = parsed.get(file);
  if (!sf) {
    sf = parseTsx(readSource(path.join(MOBILE_ROOT, file)), file);
    parsed.set(file, sf);
  }
  return sf;
}

const compiled = new Map<string, string>();

/** Transpiled once per distinct text (the result is a string; `build` still makes fresh closures). */
function compile(text: string): string {
  let js = compiled.get(text);
  if (js === undefined) {
    js = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
      .outputText;
    compiled.set(text, js);
  }
  return js;
}

function build<T>(js: string, deps: Record<string, unknown>): T {
  const names = Object.keys(deps);
  return new Function(...names, js)(...names.map((n) => deps[n])) as T;
}

/** The function `name` a screen declares, at its top level or inside its component. */
export function screenFunction<T>(file: string, name: string, deps: Record<string, unknown>): T {
  const sf = sourceFile(file);
  let decl: ts.FunctionDeclaration | undefined;
  const visit = (n: ts.Node): void => {
    if (decl) return;
    if (ts.isFunctionDeclaration(n) && n.name?.text === name) decl = n;
    else ts.forEachChild(n, visit);
  };
  visit(sf);
  if (!decl) throw new Error(`function ${name} not found in ${file}`);
  return build<T>(`${compile(decl.getText(sf))}\nreturn ${name};`, deps);
}

/** The initializer a screen passes to `React.useState(...)` for the state `name`. */
export function stateInitializer<T>(file: string, name: string, deps: Record<string, unknown>): T {
  const sf = sourceFile(file);
  let init: ts.Expression | undefined;
  const visit = (n: ts.Node): void => {
    if (init) return;
    if (
      ts.isVariableDeclaration(n) &&
      ts.isArrayBindingPattern(n.name) &&
      n.name.elements.some(
        (el) => ts.isBindingElement(el) && ts.isIdentifier(el.name) && el.name.text === name,
      ) &&
      n.initializer &&
      ts.isCallExpression(n.initializer) &&
      n.initializer.expression.getText(sf) === 'React.useState'
    ) {
      init = n.initializer.arguments[0];
    } else {
      ts.forEachChild(n, visit);
    }
  };
  visit(sf);
  if (!init) throw new Error(`React.useState for ${name} not found in ${file}`);
  return build<T>(
    `return ${compile(`(${init.getText(sf)});`)
      .trim()
      .replace(/;$/, '')};`,
    deps,
  );
}

/**
 * The function a screen passes to `React.useCallback(...)` for the const
 * `name` (a screen's `load`, say), built with `deps` bound to the names it
 * reads: the screen's own code as written, run without React.
 */
export function screenCallback<T>(file: string, name: string, deps: Record<string, unknown>): T {
  const sf = sourceFile(file);
  let fn: ts.Expression | undefined;
  const visit = (n: ts.Node): void => {
    if (fn) return;
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.name.text === name &&
      n.initializer &&
      ts.isCallExpression(n.initializer) &&
      n.initializer.expression.getText(sf) === 'React.useCallback'
    ) {
      fn = n.initializer.arguments[0];
    } else {
      ts.forEachChild(n, visit);
    }
  };
  visit(sf);
  if (!fn) throw new Error(`React.useCallback for ${name} not found in ${file}`);
  return build<T>(
    `return ${compile(`(${fn.getText(sf)});`)
      .trim()
      .replace(/;$/, '')};`,
    deps,
  );
}

/**
 * The callback a screen passes to `useFocusEffect(React.useCallback(...))`,
 * built with `deps`: what the screen runs each time it comes into focus and
 * each time that callback changes (a new `load`) while it is in focus. The
 * screen must have exactly one.
 */
export function focusEffectCallback<T>(file: string, deps: Record<string, unknown>): T {
  const sf = sourceFile(file);
  const found: ts.Expression[] = [];
  const visit = (n: ts.Node): void => {
    if (
      ts.isCallExpression(n) &&
      n.expression.getText(sf) === 'useFocusEffect' &&
      n.arguments[0] &&
      ts.isCallExpression(n.arguments[0]) &&
      n.arguments[0].expression.getText(sf) === 'React.useCallback' &&
      n.arguments[0].arguments[0]
    ) {
      found.push(n.arguments[0].arguments[0]);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (found.length !== 1) {
    throw new Error(
      `${file}: expected one useFocusEffect(React.useCallback(...)), found ${found.length}`,
    );
  }
  return build<T>(
    `return ${compile(`(${found[0]!.getText(sf)});`)
      .trim()
      .replace(/;$/, '')};`,
    deps,
  );
}

/**
 * The callback a screen passes to `React.useEffect(...)` whose code contains
 * `marker` (a line only that effect has), built with `deps`: what React runs
 * after a render in which one of its dependencies changed. The screen must
 * have exactly one such effect.
 */
export function effectCallback<T>(file: string, marker: string, deps: Record<string, unknown>): T {
  const sf = sourceFile(file);
  const found: ts.Expression[] = [];
  const visit = (n: ts.Node): void => {
    if (
      ts.isCallExpression(n) &&
      n.expression.getText(sf) === 'React.useEffect' &&
      n.arguments[0] &&
      n.arguments[0].getText(sf).includes(marker)
    ) {
      found.push(n.arguments[0]);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (found.length !== 1) {
    throw new Error(
      `${file}: expected one React.useEffect containing ${marker}, found ${found.length}`,
    );
  }
  return build<T>(
    `return ${compile(`(${found[0]!.getText(sf)});`)
      .trim()
      .replace(/;$/, '')};`,
    deps,
  );
}

/**
 * The callback a screen passes to `React.useLayoutEffect(...)`, built with
 * `deps`: what React runs after a render commits, before the screen's other
 * effects. The screen must have exactly one.
 */
export function layoutEffectCallback<T>(file: string, deps: Record<string, unknown>): T {
  const sf = sourceFile(file);
  const found: ts.Expression[] = [];
  const visit = (n: ts.Node): void => {
    if (
      ts.isCallExpression(n) &&
      n.expression.getText(sf) === 'React.useLayoutEffect' &&
      n.arguments[0]
    ) {
      found.push(n.arguments[0]);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (found.length === 0) throw new Error(`React.useLayoutEffect not found in ${file}`);
  if (found.length > 1) {
    throw new Error(`${file}: expected one React.useLayoutEffect, found ${found.length}`);
  }
  return build<T>(
    `return ${compile(`(${found[0]!.getText(sf)});`)
      .trim()
      .replace(/;$/, '')};`,
    deps,
  );
}
